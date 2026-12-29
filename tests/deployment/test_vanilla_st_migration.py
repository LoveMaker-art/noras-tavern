"""Automated tests for US-002: single-process vanilla ST replacement, migration, rollback & hook."""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import importlib.util
import json
import os
import stat
import struct
import sys
import tempfile
import zlib
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import yaml


ROOT = Path(__file__).resolve().parents[2]
UPDATER = ROOT / "ops/updater"


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Missing module at {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def tree_hashes(root: Path) -> dict[str, str]:
    result = {}
    for item in sorted(root.rglob("*")):
        if item.is_file():
            result[item.relative_to(root).as_posix()] = hashlib.sha256(item.read_bytes()).hexdigest()
    return result


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def make_card_png(chara_payload: dict | None = None, *, ccv3_payload: dict | None = None) -> bytes:
    """Build a valid minimal 1x1 RGBA PNG with optional chara/ccv3 tEXt chunks."""
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"\x00\x00\x00\x00\xff")
    parts = [b"\x89PNG\r\n\x1a\n", _png_chunk(b"IHDR", ihdr), _png_chunk(b"IDAT", idat)]
    if chara_payload is not None:
        encoded = base64.b64encode(json.dumps(chara_payload, ensure_ascii=False).encode("utf-8"))
        parts.append(_png_chunk(b"tEXt", b"chara\x00" + encoded))
    if ccv3_payload is not None:
        encoded = base64.b64encode(json.dumps(ccv3_payload, ensure_ascii=False).encode("utf-8"))
        parts.append(_png_chunk(b"tEXt", b"ccv3\x00" + encoded))
    parts.append(_png_chunk(b"IEND", b""))
    return b"".join(parts)


def verify_and_extract_card_png(raw: bytes) -> dict[str, dict]:
    """Validate PNG signature and every chunk CRC-32 checksum, returning decoded chara/ccv3 dicts."""
    assert raw.startswith(b"\x89PNG\r\n\x1a\n"), "invalid PNG signature"
    offset = 8
    chunks = {}
    saw_iend = False
    while offset < len(raw):
        assert offset + 12 <= len(raw), "truncated PNG chunk"
        length = struct.unpack(">I", raw[offset:offset + 4])[0]
        chunk_type = raw[offset + 4:offset + 8]
        chunk_end = offset + 8 + length
        assert chunk_end + 4 <= len(raw), "truncated PNG chunk payload"
        chunk_data = raw[offset + 8:chunk_end]
        stored_crc = struct.unpack(">I", raw[chunk_end:chunk_end + 4])[0]
        calc_crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        assert stored_crc == calc_crc, f"CRC mismatch on chunk {chunk_type!r}"
        if chunk_type == b"tEXt":
            sep = chunk_data.index(b"\x00")
            keyword = chunk_data[:sep].decode("latin-1").lower()
            if keyword in ("chara", "ccv3"):
                decoded = base64.b64decode(chunk_data[sep + 1:]).decode("utf-8")
                chunks[keyword] = json.loads(decoded)
        if chunk_type == b"IEND":
            saw_iend = True
            offset = chunk_end + 4
            break
        offset = chunk_end + 4
    assert saw_iend and offset == len(raw), "PNG did not terminate cleanly at IEND"
    return chunks


class VanillaStMigrationTests(unittest.TestCase):
    def _build_fixture(self, base: Path):
        install_root = base / "opt/data"
        hermes_home = base / "hermes"
        source_root = base / "source"
        vanilla_st_root = install_root / "apps/sillytavern-vanilla"
        legacy_native = install_root / "tavern-state/native"
        legacy_user = legacy_native / "default-user"
        vanilla_data = install_root / "tavern-state/vanilla-st"

        # Seed source extensions & offline vanilla ST bundle
        for rel in (
            "app/native-extensions/JS-Slash-Runner-vanilla",
            "app/native-extensions/ST-Prompt-Template",
            "app/native-extensions/advanced-preset",
            "app/native-extensions/nora-story-ledger",
        ):
            (source_root / rel).mkdir(parents=True, exist_ok=True)
            (source_root / rel / "manifest.json").write_text(
                json.dumps({"display_name": Path(rel).name, "js": "index.js"}), encoding="utf-8"
            )
        vanilla_st_root.mkdir(parents=True, exist_ok=True)
        (vanilla_st_root / "package.json").write_text(
            json.dumps({"name": "sillytavern", "version": "1.20.1"}), encoding="utf-8"
        )
        (vanilla_st_root / "server.js").write_text("// vanilla st 1.20.1\n", encoding="utf-8")

        # Seed legacy 1.x user assets
        (legacy_user / "characters").mkdir(parents=True, exist_ok=True)
        (legacy_user / "chats/Hero").mkdir(parents=True, exist_ok=True)
        (legacy_user / "worlds").mkdir(parents=True, exist_ok=True)
        (legacy_user / "User Avatars").mkdir(parents=True, exist_ok=True)
        (legacy_user / "backgrounds").mkdir(parents=True, exist_ok=True)
        (legacy_user / "OpenAI Settings").mkdir(parents=True, exist_ok=True)
        (legacy_user / "nora-worlds").mkdir(parents=True, exist_ok=True)

        (legacy_user / "characters/Hero.png").write_bytes(b"PNG-HERO-CARD")
        (legacy_user / "chats/Hero/same.jsonl").write_text('{"mes":"identical"}\n', encoding="utf-8")
        (legacy_user / "chats/Hero/conflict.jsonl").write_text('{"mes":"from-legacy-8799"}\n', encoding="utf-8")
        (legacy_user / "worlds/Realm.json").write_text('{"entries":{}}', encoding="utf-8")
        (legacy_user / "User Avatars/me.png").write_bytes(b"AVATAR")
        (legacy_user / "backgrounds/bg.jpg").write_bytes(b"BG")
        (legacy_user / "OpenAI Settings/OldPreset.json").write_text('{"temperature":0.9}', encoding="utf-8")
        (legacy_user / "nora-worlds/world-1.json").write_text('{"world_id":"w1"}', encoding="utf-8")

        (legacy_user / "settings.json").write_text(json.dumps({
            "main_api": "openai",
            "power_user": {"theme": "OldBrokenTheme", "chat_width": 50},
            "extension_settings": {
                "nora_ui": {"globalTheme": "old", "lastWorldId": "w1"},
                "disabledExtensions": ["third-party/JS-Slash-Runner"],
            },
            "oai_settings": {
                "chat_completion_source": "custom",
                "custom_url": "https://relay.example.test/v1",
                "custom_model": "claude-sonnet-test",
                "deepseek_model": "deepseek-chat",
                "openai_max_context": 32768,
                "openai_max_tokens": 2048,
            },
        }), encoding="utf-8")
        (legacy_user / "secrets.json").write_text(json.dumps({
            "api_key_custom": [{"id": "old-1", "value": "sk-old-custom-key", "label": "Old", "active": True}],
            "api_key_deepseek": [{"id": "old-ds", "value": "sk-old-deepseek-key", "label": "DS", "active": True}],
            "api_key_nora_mvu": [{"id": "old-mvu", "value": "sk-mvu-only", "label": "MVU", "active": True}],
        }), encoding="utf-8")

        # Pre-seed target vanilla_data with 1 identical chat, 1 conflicting chat, and 1 newer custom secret
        target_user = vanilla_data / "default-user"
        (target_user / "chats/Hero").mkdir(parents=True, exist_ok=True)
        (target_user / "chats/Hero/same.jsonl").write_text('{"mes":"identical"}\n', encoding="utf-8")
        (target_user / "chats/Hero/conflict.jsonl").write_text('{"mes":"already-in-target"}\n', encoding="utf-8")
        (target_user / "secrets.json").write_text(json.dumps({
            "api_key_custom": [{"id": "new-1", "value": "sk-new-custom-key", "label": "New", "active": True}],
        }), encoding="utf-8")

        # Seed Hermes home protected files + legacy config pointing to 8799
        (hermes_home / "clawchat").mkdir(parents=True, exist_ok=True)
        (hermes_home / "SOUL.md").write_text("# Custom Nora Soul\nKeep me intact.\n", encoding="utf-8")
        (hermes_home / "USER.md").write_text("# Custom User Preferences\nKeep me intact.\n", encoding="utf-8")
        (hermes_home / "clawchat/greeting.md").write_text("Hi from custom greeting!\n", encoding="utf-8")
        (hermes_home / "config.yaml").write_text(yaml.safe_dump({
            "model": {"provider": "custom:nora-launcher", "default": "hermes-main-model"},
            "nora_tavern": {
                "installRoot": str(install_root),
                "stateRoot": str(install_root / "tavern-state"),
                "port": 8799,
            },
            "mcp_servers": {
                "nora": {
                    "command": "/usr/bin/node",
                    "args": [str(install_root / "apps/nora-mcp/dist/server.js")],
                    "env": {
                        "NORA_MCP_BASE_URL": "http://127.0.0.1:8799",
                        "NORA_MCP_STATE_ROOT": str(install_root / "tavern-state"),
                    },
                }
            },
        }), encoding="utf-8")
        (hermes_home / "nora-instance.json").write_text(json.dumps({
            "schema": 1,
            "deployment": "core",
            "noraHome": str(hermes_home),
            "hermesHome": str(hermes_home),
            "installRoot": str(install_root),
            "port": 8799,
        }), encoding="utf-8")

        # Supervisor config file
        sup_file = base / "etc/supervisor/conf.d/tavern.conf"
        sup_file.parent.mkdir(parents=True, exist_ok=True)
        sup_file.write_text(
            "[program:tavern]\n"
            f"command=/usr/bin/node {install_root / 'apps/tavern-runtime/server.js'} --port 8799\n"
            f"directory={install_root / 'apps/tavern-runtime'}\n"
            "autostart=true\n"
            "autorestart=true\n",
            encoding="utf-8",
        )

        return {
            "install_root": install_root,
            "hermes_home": hermes_home,
            "source_root": source_root,
            "vanilla_st_root": vanilla_st_root,
            "legacy_native": legacy_native,
            "vanilla_data": vanilla_data,
            "sup_file": sup_file,
        }

    def test_refuses_without_explicit_authorization(self):
        mod = load_module("nora_vanilla_migration_auth", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            result = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=False,
            )
            self.assertFalse(result["ok"])
            self.assertEqual(result["code"], "AUTHORIZATION_REQUIRED")
            self.assertEqual(len(result["disclosures"]), 4)
            # Nothing modified
            instance = json.loads((fx["hermes_home"] / "nora-instance.json").read_text(encoding="utf-8"))
            self.assertEqual(instance["port"], 8799)

    def test_successful_migration_dedupes_renames_whitelists_and_switches_entry(self):
        mod = load_module("nora_vanilla_migration_ok", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_before = tree_hashes(fx["legacy_native"])
            soul_before = (fx["hermes_home"] / "SOUL.md").read_bytes()
            user_before = (fx["hermes_home"] / "USER.md").read_bytes()
            greeting_before = (fx["hermes_home"] / "clawchat/greeting.md").read_bytes()

            events = []
            sup_state = {"text": fx["sup_file"].read_text(encoding="utf-8")}

            class FakeSupervisor:
                def snapshot(self):
                    return {"text": sup_state["text"], "mode": 0o600}

                def stop(self):
                    events.append("sup:stop")

                def start(self):
                    events.append("sup:start")
                    return 4242

                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\nautostart=true\nautorestart=true\n"

                def install_text(self, text, **_kw):
                    events.append("sup:install")
                    sup_state["text"] = text
                    fx["sup_file"].write_text(text, encoding="utf-8")

                def restore(self, snap):
                    events.append("sup:restore")
                    sup_state["text"] = snap["text"]
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            liveware_calls = []

            def fake_switch_liveware(*, action, **kwargs):
                liveware_calls.append((action, kwargs))
                if action == "unregister_legacy":
                    return {"ok": True, "unregistered": ["Tavern", "Story Profile"], "snapshot": [{"app_id": "app-old1", "name": "Tavern"}]}
                if action == "register_vanilla":
                    return {"ok": True, "status": "updated", "entry": {"name": "SillyTavern", "url": "https://app-st.apps.clawling.io/"}}
                raise AssertionError(action)

            result = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                service_manager=FakeSupervisor(),
                port_check_fn=lambda _port: True,
                health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.19.0", "csrf": True} if port == 8000 else {"ok": True},
                liveware_fn=fake_switch_liveware,
            )
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["status"], "completed")
            self.assertEqual(result["modelMigrationStatus"], "merged")
            self.assertEqual(result["migratedCounts"]["duplicatesSkipped"], 1)
            self.assertEqual(result["migratedCounts"]["conflictsRenamed"], 1)

            # 1. Legacy directory read-only preserved (zero modifications)
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)

            # 2. Conflict file kept as both target & -legacy-<YYYYMMDD>
            today = dt.date.today().strftime("%Y%m%d")
            target_user = fx["vanilla_data"] / "default-user"
            self.assertEqual((target_user / "chats/Hero/conflict.jsonl").read_text(encoding="utf-8"), '{"mes":"already-in-target"}\n')
            legacy_copy = target_user / f"chats/Hero/conflict-legacy-{today}.jsonl"
            self.assertTrue(legacy_copy.is_file())
            self.assertEqual(legacy_copy.read_text(encoding="utf-8"), '{"mes":"from-legacy-8799"}\n')
            self.assertFalse((target_user / "nora-worlds").exists())

            # 3. settings.json whitelist merge preserves mobile theme & excludes dirty nora_ui
            new_settings = json.loads((target_user / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(new_settings["main_api"], "openai")
            self.assertEqual(new_settings["oai_settings"]["custom_url"], "https://relay.example.test/v1")
            self.assertEqual(new_settings["oai_settings"]["custom_model"], "claude-sonnet-test")
            self.assertEqual(new_settings["oai_settings"]["deepseek_model"], "deepseek-chat")
            self.assertEqual(new_settings["power_user"]["theme"], "Nora Mobile Comfort")
            self.assertNotIn("nora_ui", new_settings.get("extension_settings", {}))
            self.assertNotIn("third-party/JS-Slash-Runner", new_settings["extension_settings"]["disabledExtensions"])
            self.assertTrue((target_user / "extensions/advanced-preset/manifest.json").is_file())
            self.assertNotIn("third-party/advanced-preset", new_settings["extension_settings"]["disabledExtensions"])
            self.assertTrue((target_user / "extensions/nora-story-ledger/manifest.json").is_file())
            self.assertNotIn("third-party/nora-story-ledger", new_settings["extension_settings"]["disabledExtensions"])

            # 4. secrets.json union merge keeps existing target key, adds missing legacy key, strips nora_mvu, mode 0600
            secrets_path = target_user / "secrets.json"
            self.assertEqual(stat.S_IMODE(secrets_path.stat().st_mode), 0o600)
            merged_secrets = json.loads(secrets_path.read_text(encoding="utf-8"))
            self.assertEqual(merged_secrets["api_key_custom"][0]["value"], "sk-new-custom-key")
            self.assertEqual(merged_secrets["api_key_deepseek"][0]["value"], "sk-old-deepseek-key")
            self.assertNotIn("api_key_nora_mvu", merged_secrets)

            # 5. Protected Hermes files & main model untouched; MCP switched to 8000
            self.assertEqual((fx["hermes_home"] / "SOUL.md").read_bytes(), soul_before)
            self.assertEqual((fx["hermes_home"] / "USER.md").read_bytes(), user_before)
            self.assertEqual((fx["hermes_home"] / "clawchat/greeting.md").read_bytes(), greeting_before)
            hermes_cfg = yaml.safe_load((fx["hermes_home"] / "config.yaml").read_text(encoding="utf-8"))
            self.assertEqual(hermes_cfg["model"], {"provider": "custom:nora-launcher", "default": "hermes-main-model"})
            self.assertEqual(hermes_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(hermes_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_RUNTIME_MODE"], "vanilla-st")
            self.assertEqual(hermes_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_HERMES_HOME"], str(fx["hermes_home"].resolve()))

            # 6. Instance record & supervisor switched to 8000 vanilla-st
            inst = json.loads((fx["hermes_home"] / "nora-instance.json").read_text(encoding="utf-8"))
            self.assertEqual(inst["runtimeMode"], "vanilla-st")
            self.assertEqual(inst["port"], 8000)
            self.assertIn("sillytavern-vanilla", fx["sup_file"].read_text(encoding="utf-8"))
            self.assertNotIn("8799", fx["sup_file"].read_text(encoding="utf-8"))

            # 7. Liveware unregistered legacy & registered SillyTavern
            self.assertEqual([c[0] for c in liveware_calls], ["unregister_legacy", "register_vanilla"])

            # 8. Task state file exists and contains zero secret leakage
            task_file = fx["install_root"] / "tavern-state/vanilla-st-migration-task.json"
            task_text = task_file.read_text(encoding="utf-8")
            self.assertNotIn("sk-new-custom-key", task_text)
            self.assertNotIn("sk-old-deepseek-key", task_text)
            task = json.loads(task_text)
            self.assertEqual(task["taskId"], result["taskId"])
            self.assertEqual(task["status"], "completed")

    def test_duplicate_trigger_returns_existing_task_id(self):
        mod = load_module("nora_vanilla_migration_dup", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            state_dir = fx["install_root"] / "tavern-state"
            state_dir.mkdir(parents=True, exist_ok=True)
            task_file = state_dir / "vanilla-st-migration-task.json"
            task_file.write_text(json.dumps({
                "taskId": "mig-active-999",
                "status": "running",
                "stage": "migrating-assets",
            }), encoding="utf-8")

            with mod.migration_lock(state_dir) as acquired:
                self.assertTrue(acquired)
                res = mod.migrate_to_vanilla_st(
                    install_root=fx["install_root"],
                    hermes_home=fx["hermes_home"],
                    source_root=fx["source_root"],
                    vanilla_st_root=fx["vanilla_st_root"],
                    authorized=True,
                )
            self.assertTrue(res["ok"])
            self.assertTrue(res["alreadyRunning"])
            self.assertEqual(res["taskId"], "mig-active-999")
            self.assertEqual(res["stage"], "migrating-assets")

    def test_health_failure_triggers_automatic_rollback_to_legacy_8799(self):
        mod = load_module("nora_vanilla_migration_rb", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_before = tree_hashes(fx["legacy_native"])
            sup_before = fx["sup_file"].read_text(encoding="utf-8")
            inst_before = (fx["hermes_home"] / "nora-instance.json").read_text(encoding="utf-8")
            cfg_before = (fx["hermes_home"] / "config.yaml").read_text(encoding="utf-8")

            events = []

            class FakeSupervisor:
                def snapshot(self):
                    return {"text": sup_before, "mode": 0o600}

                def stop(self):
                    events.append("sup:stop")

                def start(self):
                    events.append("sup:start")
                    return 9999

                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\nautostart=true\n"

                def install_text(self, text, **_kw):
                    events.append("sup:install")
                    fx["sup_file"].write_text(text, encoding="utf-8")

                def restore(self, snap):
                    events.append("sup:restore")
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            liveware_actions = []

            def fake_liveware(*, action, **kwargs):
                liveware_actions.append(action)
                if action == "unregister_legacy":
                    return {"ok": True, "snapshot": [{"app_id": "app-old", "name": "Tavern"}]}
                if action == "restore_legacy":
                    return {"ok": True, "status": "updated"}
                raise AssertionError(action)

            def failing_health(port, **_kw):
                if port == 8000:
                    return {"ok": False, "error": "timeout waiting for /csrf-token with Bearer sk-leak999"}
                if port == 8799:
                    return {"ok": True, "version": "1.19.0"}
                return {"ok": False}

            result = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                health_timeout_seconds=1,
                service_manager=FakeSupervisor(),
                port_check_fn=lambda _port: True,
                health_check_fn=failing_health,
                liveware_fn=fake_liveware,
            )

            self.assertFalse(result["ok"])
            self.assertEqual(result["status"], "rolled_back")
            self.assertTrue(result["rollback"]["triggered"])
            self.assertTrue(result["rollback"]["restored"])
            self.assertTrue(result["rollback"]["legacyHealthy"])
            # Redacted error
            self.assertNotIn("sk-leak999", json.dumps(result))
            # All snapshots restored & legacy data untouched
            self.assertEqual(fx["sup_file"].read_text(encoding="utf-8"), sup_before)
            self.assertEqual((fx["hermes_home"] / "nora-instance.json").read_text(encoding="utf-8"), inst_before)
            self.assertEqual((fx["hermes_home"] / "config.yaml").read_text(encoding="utf-8"), cfg_before)
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)
            self.assertIn("sup:restore", events)
            self.assertEqual(liveware_actions, ["unregister_legacy", "restore_legacy"])

    def test_startup_hook_and_liveware_vanilla_mode_never_revive_8799_or_story_profile(self):
        integration = load_module("liveware_vanilla_test", UPDATER / "liveware_integration.py")
        nora_instance = load_module("nora_instance_vanilla_test", ROOT / "ops/scripts/nora-instance.py")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            hermes = root / "hermes"
            install_root = root / "tavern"
            hermes.mkdir()
            (install_root / "tavern-state").mkdir(parents=True)

            # 1. nora-instance.py startup in vanilla-st mode passes --mode vanilla-st --port 8000
            binding = {
                "installRoot": str(install_root),
                "port": 8000,
                "stateRoot": str(install_root / "tavern-state"),
                "appRoot": str(install_root / "apps/sillytavern-vanilla"),
                "desktopManaged": False,
                "runtimeMode": "vanilla-st",
            }
            with patch.dict(os.environ, {"HERMES_HOME": str(hermes)}), \
                 patch.object(nora_instance, "configuration", return_value=binding), \
                 patch.object(sys, "argv", ["nora-instance.py", "startup"]), \
                 patch.object(nora_instance.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
                self.assertEqual(nora_instance.main(), 0)
            cmd = run.call_args.args[0]
            self.assertIn("--mode", cmd)
            self.assertIn("vanilla-st", cmd)
            self.assertIn("8000", cmd)
            self.assertNotIn("8799", cmd)

            # 2. liveware_integration vanilla mode registers ONLY SillyTavern and unregisters legacy Tavern & Story Profile
            registrations = [
                {"app_id": "app-old-tavern", "name": "Tavern", "url": "https://old1.apps.clawling.io/?release=aaa"},
                {"app_id": "app-old-profile", "name": "Story Profile", "url": "https://old2.apps.clawling.io/?release=aaa"},
            ]
            liveware_apps = [
                {"appId": "app-old-tavern", "name": "Tavern", "domain": "old1.apps.clawling.io", "status": "active"},
                {"appId": "app-old-profile", "name": "Story Profile", "domain": "old2.apps.clawling.io", "status": "active"},
                {"appId": "app-st", "name": "SillyTavern", "domain": "app-st.apps.clawling.io", "status": "active"},
            ]
            bound = []
            deleted_platform = []

            def fake_cli(_home, *args, hermes_home=None):
                if args == ("app", "list", "--json"):
                    return json.dumps(liveware_apps)
                if args[:2] == ("app", "delete"):
                    deleted_platform.append(args[2])
                    return "deleted"
                if args[:2] == ("tunnel", "bind"):
                    bound.append((args[2], args[3]))
                    return ""
                raise AssertionError(args)

            def fake_launcher(_home, operation, *, hermes_home=None, **params):
                if operation == "list_apps":
                    return {"apps": [r.copy() for r in registrations]}
                if operation == "unregister_app":
                    registrations[:] = [r for r in registrations if r["app_id"] != params["app_id"]]
                    return {"ok": True}
                if operation == "register_app":
                    registrations.append(params.copy())
                    return {"ok": True}
                raise AssertionError(operation)

            with patch.object(integration, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.19.0", "csrf": True}), \
                 patch.object(integration, "authenticate", return_value={"user_id": "u1", "instance_id": "i1"}), \
                 patch.object(integration, "cli", side_effect=fake_cli), \
                 patch.object(integration, "launcher", side_effect=fake_launcher), \
                 patch.object(integration, "start_runtime", side_effect=AssertionError("Must never start legacy 8799")):
                res = integration.reconcile(install_root, port=8000, create_missing=True, hermes_home=hermes, mode="vanilla-st")

            self.assertEqual(res["status"], "updated")
            self.assertEqual(bound, [("app-st", "http://127.0.0.1:8000")])
            self.assertEqual(set(deleted_platform), {"app-old-tavern", "app-old-profile"})
            self.assertEqual(len(registrations), 1)
            self.assertEqual(registrations[0]["name"], "SillyTavern")
            self.assertEqual(registrations[0]["url"], "https://app-st.apps.clawling.io/")

            # 3. Non-dedicated hook checks vanilla-st-mode.json so reboot never revives 8799
            (install_root / "tavern-state/vanilla-st-mode.json").write_text(
                json.dumps({"mode": "vanilla-st", "port": 8000}), encoding="utf-8"
            )
            with patch.dict(os.environ, {"HERMES_HOME": str(hermes), "TAVERN_DATA_ROOT": str(install_root)}):
                hook = load_module("hook_vanilla_reboot_test", ROOT / "ops/hooks/tavern-liveware-register/handler.py")
                with patch.object(hook.subprocess, "Popen") as spawn:
                    hook.handle("gateway:startup", {})
                    spawned = spawn.call_args.args[0]
                    self.assertIn("--mode", spawned)
                    self.assertIn("vanilla-st", spawned)
                    self.assertIn("8000", spawned)

    def test_preflight_blocks_port_conflict_and_inflight_update_without_stopping_legacy(self):
        mod = load_module("nora_vanilla_migration_preflight", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            stopped = []

            class GuardedSupervisor:
                def snapshot(self):
                    return {"text": "", "mode": 0o600}

                def stop(self):
                    stopped.append(True)

            # 1. Occupied port aborts in preflight without stopping legacy 8799
            res_port = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                service_manager=GuardedSupervisor(),
                port_check_fn=lambda _p: False,
            )
            self.assertFalse(res_port["ok"])
            self.assertEqual(res_port["status"], "failed")
            self.assertEqual(res_port["failureStage"], "preflight")
            self.assertEqual(stopped, [])
            task = json.loads((fx["install_root"] / "tavern-state/vanilla-st-migration-task.json").read_text(encoding="utf-8"))
            self.assertEqual(task["status"], "failed")

            # 2. Active in-flight update transaction aborts in preflight
            tx_path = fx["install_root"] / "tavern-updates/transaction.json"
            tx_path.parent.mkdir(parents=True, exist_ok=True)
            tx_path.write_text(json.dumps({"status": "applying"}), encoding="utf-8")
            res_tx = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                service_manager=GuardedSupervisor(),
                port_check_fn=lambda _p: True,
            )
            self.assertFalse(res_tx["ok"])
            self.assertEqual(res_tx["failureStage"], "preflight")
            self.assertEqual(stopped, [])

    def test_model_degradation_flags_needs_reselect_when_only_nora_profiles_exist(self):
        mod = load_module("nora_vanilla_migration_reselect", UPDATER / "vanilla_st_migration.py")
        template = {"main_api": "openai", "oai_settings": {"chat_completion_source": "custom"}, "power_user": {"theme": "Nora Mobile Comfort"}}
        legacy = {
            "main_api": "openai",
            "extension_settings": {"nora_ui": {"modelProfiles": [{"id": "p1", "name": "MyRelay"}], "activeModel": "p1"}},
        }
        merged, status = mod.merge_model_settings_whitelist(template, legacy)
        self.assertEqual(status, "needs-reselect")
        self.assertNotIn("nora_ui", merged.get("extension_settings", {}))
        self.assertEqual(merged["power_user"]["theme"], "Nora Mobile Comfort")

    def test_live_http_vanilla_health_verifies_version_and_csrf(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from threading import Thread

        mod = load_module("nora_vanilla_migration_http", UPDATER / "vanilla_st_migration.py")
        integration = load_module("liveware_vanilla_http_test", UPDATER / "liveware_integration.py")
        state = {"csrf_ok": True}

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/version":
                    body = json.dumps({"pkgVersion": "1.19.0"}).encode()
                    self.send_response(200)
                elif self.path == "/csrf-token":
                    if state["csrf_ok"]:
                        body = json.dumps({"token": "csrf-valid-token"}).encode()
                        self.send_response(200)
                    else:
                        body = json.dumps({}).encode()
                        self.send_response(200)
                else:
                    self.send_response(404)
                    body = b""
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            ok = mod.verify_vanilla_st_health(server.server_port, timeout_seconds=2)
            self.assertEqual(ok, {"ok": True, "version": "1.19.0", "csrf": True})
            lw_ok = integration.verify_vanilla_st_health(server.server_port)
            self.assertEqual(lw_ok, {"ok": True, "version": "1.19.0", "csrf": True})

            state["csrf_ok"] = False
            bad = mod.verify_vanilla_st_health(server.server_port, timeout_seconds=0.3, poll_interval=0.1)
            self.assertFalse(bad["ok"])
            with self.assertRaises(RuntimeError):
                integration.verify_vanilla_st_health(server.server_port)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_legacy_mcp_project_root_compatible_with_nora_instance_and_restored_on_rollback(self):
        import io
        from contextlib import redirect_stdout

        mod = load_module("nora_vanilla_migration_project_root", UPDATER / "vanilla_st_migration.py")
        nora_instance = load_module("nora_instance_project_root_test", ROOT / "ops/scripts/nora-instance.py")

        def make_fake_supervisor(sup_file: Path):
            initial = sup_file.read_text(encoding="utf-8")

            class FakeSupervisor:
                def snapshot(self):
                    return {"text": initial, "mode": 0o600}

                def stop(self):
                    pass

                def start(self):
                    return 4242

                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\nautostart=true\n"

                def install_text(self, text, **_kw):
                    sup_file.write_text(text, encoding="utf-8")

                def restore(self, snap):
                    sup_file.write_text(snap["text"], encoding="utf-8")

            return FakeSupervisor()

        # 1. Successful migration with realistic 1.x NORA_MCP_PROJECT_ROOT
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_project_root = str((fx["install_root"] / "apps/tavern-runtime").resolve())
            cfg_path = fx["hermes_home"] / "config.yaml"
            cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"] = legacy_project_root
            cfg_path.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")

            res = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                service_manager=make_fake_supervisor(fx["sup_file"]),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.19.0", "csrf": True},
                liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
            )
            self.assertTrue(res["ok"], res)

            # Verify NORA_MCP_PROJECT_ROOT synced to vanilla_st_root
            updated_cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            self.assertEqual(
                updated_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"],
                str(fx["vanilla_st_root"].resolve()),
            )

            # Real nora-instance.py configuration() must NOT raise "实例程序入口冲突"
            resolved = nora_instance.configuration(fx["hermes_home"])
            self.assertEqual(resolved["runtimeMode"], "vanilla-st")
            self.assertEqual(resolved["port"], 8000)
            self.assertEqual(resolved["appRoot"], str(fx["vanilla_st_root"].resolve()))

            # Original 1.x path-conflict guard must remain enforced when appRoot and NORA_MCP_PROJECT_ROOT disagree
            bad_cfg_path = fx["hermes_home"] / "config-conflict.yaml"
            bad_cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            bad_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"] = legacy_project_root
            bad_cfg_path.write_text(yaml.safe_dump(bad_cfg, sort_keys=False), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "实例程序入口冲突"):
                nora_instance.configuration(fx["hermes_home"], config_path=bad_cfg_path)
            bad_cfg_path.unlink()

            # Also verify runtimeMode survives even if nora-instance.json is absent (read from config.yaml/MCP)
            (fx["hermes_home"] / "nora-instance.json").unlink()
            resolved_without_record = nora_instance.configuration(fx["hermes_home"])
            self.assertEqual(resolved_without_record["runtimeMode"], "vanilla-st")
            self.assertEqual(resolved_without_record["port"], 8000)
            self.assertEqual(resolved_without_record["appRoot"], str(fx["vanilla_st_root"].resolve()))

            # And when nora_tavern block is absent, MCP env alone resolves runtimeMode='vanilla-st' cleanly
            mcp_only_cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            mcp_only_cfg.pop("nora_tavern", None)
            mcp_only_path = fx["hermes_home"] / "config-mcp-only.yaml"
            mcp_only_path.write_text(yaml.safe_dump(mcp_only_cfg, sort_keys=False), encoding="utf-8")
            resolved_mcp_only = nora_instance.configuration(fx["hermes_home"], config_path=mcp_only_path)
            self.assertEqual(resolved_mcp_only["runtimeMode"], "vanilla-st")
            self.assertEqual(resolved_mcp_only["port"], 8000)
            self.assertEqual(resolved_mcp_only["appRoot"], str(fx["vanilla_st_root"].resolve()))
            mcp_only_path.unlink()

            # CLI `check` succeeds and reports runtimeMode='vanilla-st' and port=8000
            buf = io.StringIO()
            with patch.dict(os.environ, {"HERMES_HOME": str(fx["hermes_home"])}), \
                 patch.object(sys, "argv", ["nora-instance.py", "check"]), \
                 redirect_stdout(buf):
                self.assertEqual(nora_instance.main(), 0)
            check_out = json.loads(buf.getvalue())
            self.assertEqual(check_out, {"ok": True, "port": 8000, "runtimeMode": "vanilla-st"})

            # CLI `startup` passes --mode vanilla-st --port 8000
            with patch.dict(os.environ, {"HERMES_HOME": str(fx["hermes_home"])}), \
                 patch.object(sys, "argv", ["nora-instance.py", "startup"]), \
                 patch.object(nora_instance.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
                self.assertEqual(nora_instance.main(), 0)
            cmd = run.call_args.args[0]
            self.assertIn("--mode", cmd)
            self.assertIn("vanilla-st", cmd)
            self.assertIn("8000", cmd)
            self.assertNotIn("8799", cmd)

        # 2. Rollback restores original NORA_MCP_PROJECT_ROOT and legacy 8799 config cleanly
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_project_root = str((fx["install_root"] / "apps/tavern-runtime").resolve())
            cfg_path = fx["hermes_home"] / "config.yaml"
            cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"] = legacy_project_root
            cfg_path.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")

            res_rb = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                health_timeout_seconds=0.5,
                service_manager=make_fake_supervisor(fx["sup_file"]),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: {"ok": False, "error": "boom"} if port == 8000 else {"ok": True},
                liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
            )
            self.assertFalse(res_rb["ok"])
            self.assertEqual(res_rb["status"], "rolled_back")
            restored_cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            self.assertEqual(
                restored_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"],
                legacy_project_root,
            )
            resolved_legacy = nora_instance.configuration(fx["hermes_home"])
            self.assertEqual(resolved_legacy["port"], 8799)
            self.assertEqual(resolved_legacy["appRoot"], legacy_project_root)

    def test_auto_discovers_managed_service_preserves_mode_and_rolls_back_via_supervisor(self):
        mod = load_module("nora_vanilla_migration_autodiscover", UPDATER / "vanilla_st_migration.py")

        # 1. Success path: discovers ManagedService with (install_root, install_root/'apps/tavern-runtime'),
        #    executes snapshot -> stop -> node_text -> install_text(mode=0o644) -> start
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            events = []
            discover_calls = []
            installed_modes = []
            initial_snap = {"text": fx["sup_file"].read_text(encoding="utf-8"), "mode": 0o644}

            class StubManagedService:
                @classmethod
                def discover(cls, home, app):
                    discover_calls.append((Path(home), Path(app)))
                    return cls()

                def snapshot(self):
                    events.append("snapshot")
                    return dict(initial_snap)

                def stop(self):
                    events.append("stop")

                def node_text(self, command, directory):
                    events.append("node_text")
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"

                def install_text(self, text, *, mode=0o600, **_kw):
                    events.append("install_text")
                    installed_modes.append(mode)
                    fx["sup_file"].write_text(text, encoding="utf-8")

                def start(self):
                    events.append("start")
                    return 5150

                def restore(self, snap):
                    events.append(("restore", snap))
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            fake_sm_mod = SimpleNamespace(ManagedService=StubManagedService)
            with patch.object(mod, "_load_service_manager_module", return_value=fake_sm_mod):
                res = mod.migrate_to_vanilla_st(
                    install_root=fx["install_root"],
                    hermes_home=fx["hermes_home"],
                    source_root=fx["source_root"],
                    vanilla_st_root=fx["vanilla_st_root"],
                    authorized=True,
                    target_port=8000,
                    legacy_port=8799,
                    port_check_fn=lambda _p: True,
                    health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.19.0", "csrf": True},
                    liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
                )
            self.assertTrue(res["ok"], res)
            self.assertEqual(
                discover_calls,
                [(fx["install_root"].resolve(), (fx["install_root"] / "apps/tavern-runtime").resolve())],
            )
            self.assertEqual(events, ["snapshot", "stop", "node_text", "install_text", "start"])
            self.assertEqual(installed_modes, [0o644])

        # 2. Failure path: rollback executes stop -> restore(sup_snapshot) -> start
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            events = []
            initial_snap = {"text": fx["sup_file"].read_text(encoding="utf-8"), "mode": 0o644}

            class StubManagedServiceFail:
                @classmethod
                def discover(cls, home, app):
                    return cls()

                def snapshot(self):
                    events.append("snapshot")
                    return dict(initial_snap)

                def stop(self):
                    events.append("stop")

                def node_text(self, command, directory):
                    events.append("node_text")
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"

                def install_text(self, text, *, mode=0o600, **_kw):
                    events.append(("install_text", mode))
                    fx["sup_file"].write_text(text, encoding="utf-8")

                def start(self):
                    events.append("start")
                    return 5151

                def restore(self, snap):
                    events.append(("restore", snap))
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            fake_sm_mod = SimpleNamespace(ManagedService=StubManagedServiceFail)
            with patch.object(mod, "_load_service_manager_module", return_value=fake_sm_mod):
                res_fail = mod.migrate_to_vanilla_st(
                    install_root=fx["install_root"],
                    hermes_home=fx["hermes_home"],
                    source_root=fx["source_root"],
                    vanilla_st_root=fx["vanilla_st_root"],
                    authorized=True,
                    target_port=8000,
                    legacy_port=8799,
                    health_timeout_seconds=0.5,
                    port_check_fn=lambda _p: True,
                    health_check_fn=lambda port, **_kw: {"ok": False, "error": "unhealthy"} if port == 8000 else {"ok": True},
                    liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
                )
            self.assertFalse(res_fail["ok"])
            self.assertEqual(res_fail["status"], "rolled_back")
            self.assertEqual(
                events,
                [
                    "snapshot",
                    "stop",
                    "node_text",
                    ("install_text", 0o644),
                    "start",
                    "stop",
                    ("restore", initial_snap),
                    "start",
                ],
            )

    def test_preflight_fails_closed_when_no_service_manager_or_lifecycle_callbacks(self):
        mod = load_module("nora_vanilla_migration_failclosed", UPDATER / "vanilla_st_migration.py")
        # Real loader must resolve ops/updater/service_manager.py and expose ManagedService.discover
        real_sm = mod._load_service_manager_module()
        self.assertTrue(hasattr(real_sm, "ManagedService"))
        self.assertTrue(callable(real_sm.ManagedService.discover))
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            inst_before = (fx["hermes_home"] / "nora-instance.json").read_bytes()
            cfg_before = (fx["hermes_home"] / "config.yaml").read_bytes()
            mode_marker = fx["install_root"] / "tavern-state/vanilla-st-mode.json"
            liveware_called = []

            class EmptyDiscovery:
                @classmethod
                def discover(cls, home, app):
                    return None

            fake_sm_mod = SimpleNamespace(ManagedService=EmptyDiscovery)
            with patch.object(mod, "_load_service_manager_module", return_value=fake_sm_mod):
                res = mod.migrate_to_vanilla_st(
                    install_root=fx["install_root"],
                    hermes_home=fx["hermes_home"],
                    source_root=fx["source_root"],
                    vanilla_st_root=fx["vanilla_st_root"],
                    authorized=True,
                    target_port=8000,
                    legacy_port=8799,
                    port_check_fn=lambda _p: True,
                    liveware_fn=lambda **kw: liveware_called.append(kw),
                )
            self.assertFalse(res["ok"])
            self.assertEqual(res["failureStage"], "preflight")
            self.assertFalse(res["rollback"]["triggered"])
            self.assertIn("SERVICE_MANAGER", (res.get("code") or "") + " " + (res.get("error") or ""))
            self.assertEqual((fx["hermes_home"] / "nora-instance.json").read_bytes(), inst_before)
            self.assertEqual((fx["hermes_home"] / "config.yaml").read_bytes(), cfg_before)
            self.assertFalse(mode_marker.exists())
            self.assertEqual(liveware_called, [])

            # CLI main() entrypoint also fails closed when no ManagedService is discovered
            import io
            from contextlib import redirect_stdout
            cli_buf = io.StringIO()
            with patch.object(mod, "_load_service_manager_module", return_value=fake_sm_mod), \
                 redirect_stdout(cli_buf):
                rc = mod.main([
                    "--install-root", str(fx["install_root"]),
                    "--hermes-home", str(fx["hermes_home"]),
                    "--source-root", str(fx["source_root"]),
                    "--vanilla-st-root", str(fx["vanilla_st_root"]),
                    "--authorized",
                ])
            self.assertEqual(rc, 1)
            cli_res = json.loads(cli_buf.getvalue())
            self.assertFalse(cli_res["ok"])
            self.assertEqual(cli_res["failureStage"], "preflight")
            self.assertEqual(cli_res["code"], "SERVICE_MANAGER_UNAVAILABLE")
            self.assertFalse(cli_res["rollback"]["triggered"])
            self.assertEqual((fx["hermes_home"] / "nora-instance.json").read_bytes(), inst_before)
            self.assertEqual((fx["hermes_home"] / "config.yaml").read_bytes(), cfg_before)

    def test_rollback_reports_failed_when_legacy_health_or_liveware_restore_fails(self):
        mod = load_module("nora_vanilla_migration_rb_fail", UPDATER / "vanilla_st_migration.py")

        class StubSupervisor:
            def snapshot(self):
                return {"text": "[program:tavern]\n", "mode": 0o644}

            def stop(self):
                pass

            def node_text(self, command, directory):
                return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"

            def install_text(self, text, **_kw):
                pass

            def start(self):
                return 5200

            def restore(self, snap):
                pass

        # Case A: legacy 8799 fails health check during rollback
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            res = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                health_timeout_seconds=0.5,
                service_manager=StubSupervisor(),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: (
                    {"ok": False, "error": "vanilla failed"}
                    if port == 8000
                    else {"ok": False, "error": "legacy 8799 dead Bearer sk-rb123"}
                ),
                liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
            )
            self.assertFalse(res["ok"])
            self.assertEqual(res["status"], "failed")
            self.assertTrue(res["rollback"]["triggered"])
            self.assertFalse(res["rollback"]["legacyHealthy"])
            self.assertFalse(res["rollback"]["restored"])
            self.assertIn("rollbackError", res["rollback"])
            self.assertNotIn("sk-rb123", json.dumps(res))

        # Case B: legacy 8799 is healthy, but restore_legacy Liveware returns ok=False
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))

            def lw_restore_fail(*, action, **_kw):
                if action == "unregister_legacy":
                    return {"ok": True, "snapshot": [{"app_id": "app-old", "name": "Tavern"}]}
                if action == "restore_legacy":
                    return {"ok": False, "status": "local-installed-liveware-pending", "warnings": ["tunnel bind failed"]}
                raise AssertionError(action)

            res = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                health_timeout_seconds=0.5,
                service_manager=StubSupervisor(),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: {"ok": False, "error": "vanilla failed"} if port == 8000 else {"ok": True},
                liveware_fn=lw_restore_fail,
            )
            self.assertFalse(res["ok"])
            self.assertEqual(res["status"], "failed")
            self.assertTrue(res["rollback"]["triggered"])
            self.assertTrue(res["rollback"]["legacyHealthy"])
            self.assertFalse(res["rollback"]["legacyLivewareRestored"])
            self.assertFalse(res["rollback"]["restored"])
            self.assertIn("rollbackError", res["rollback"])

    def test_nora_instance_vanilla_start_stop_uses_managed_service_and_never_native_lifecycle(self):
        import io
        from contextlib import redirect_stdout

        nora_instance = load_module("nora_instance_vanilla_ctl", ROOT / "ops/scripts/nora-instance.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            install_root = base / "opt-data"
            hermes_home = base / "hermes"
            vanilla_root = install_root / "apps/sillytavern-vanilla"
            vanilla_root.mkdir(parents=True)
            hermes_home.mkdir(parents=True)
            (hermes_home / "nora-instance.json").write_text(json.dumps({
                "schema": 1,
                "deployment": "core",
                "noraHome": str(hermes_home),
                "hermesHome": str(hermes_home),
                "installRoot": str(install_root),
                "appRoot": str(vanilla_root),
                "port": 8000,
                "runtimeMode": "vanilla-st",
            }), encoding="utf-8")
            (hermes_home / "config.yaml").write_text(yaml.safe_dump({
                "nora_tavern": {
                    "installRoot": str(install_root),
                    "stateRoot": str(install_root / "tavern-state"),
                    "appRoot": str(vanilla_root),
                    "port": 8000,
                    "runtimeMode": "vanilla-st",
                },
                "mcp_servers": {
                    "nora": {
                        "env": {
                            "NORA_MCP_BASE_URL": "http://127.0.0.1:8000",
                            "NORA_MCP_PROJECT_ROOT": str(vanilla_root),
                            "NORA_MCP_STATE_ROOT": str(install_root / "tavern-state"),
                            "NORA_MCP_RUNTIME_MODE": "vanilla-st",
                        }
                    }
                },
            }), encoding="utf-8")

            events = []

            class StubService:
                @classmethod
                def discover(cls, home, app):
                    events.append(("discover", Path(home).resolve(), Path(app).resolve()))
                    return cls()

                def start(self):
                    events.append(("start",))
                    return 9876

                def stop(self):
                    events.append(("stop",))

            fake_sm = SimpleNamespace(ManagedService=StubService)
            env_patch = {"HERMES_HOME": str(hermes_home)}

            # start
            buf = io.StringIO()
            with patch.dict(os.environ, env_patch, clear=False), \
                 patch.object(sys, "argv", ["nora-instance.py", "start"]), \
                 patch.object(nora_instance, "_load_service_manager", return_value=fake_sm, create=True), \
                 patch.object(nora_instance.subprocess, "run") as mock_run, \
                 redirect_stdout(buf):
                rc = nora_instance.main()
            self.assertEqual(rc, 0)
            mock_run.assert_not_called()
            out = json.loads(buf.getvalue())
            self.assertTrue(out["ok"])
            self.assertEqual(out["mode"], "vanilla-st")
            self.assertEqual(out["operation"], "start")
            self.assertEqual(out["pid"], 9876)

            # stop
            buf = io.StringIO()
            with patch.dict(os.environ, env_patch, clear=False), \
                 patch.object(sys, "argv", ["nora-instance.py", "stop"]), \
                 patch.object(nora_instance, "_load_service_manager", return_value=fake_sm, create=True), \
                 patch.object(nora_instance.subprocess, "run") as mock_run, \
                 redirect_stdout(buf):
                rc = nora_instance.main()
            self.assertEqual(rc, 0)
            mock_run.assert_not_called()
            out = json.loads(buf.getvalue())
            self.assertTrue(out["ok"])
            self.assertEqual(out["operation"], "stop")

            # fail-closed when supervisord service is not discovered
            class NoService:
                @classmethod
                def discover(cls, home, app):
                    return None

            buf = io.StringIO()
            with patch.dict(os.environ, env_patch, clear=False), \
                 patch.object(sys, "argv", ["nora-instance.py", "start"]), \
                 patch.object(nora_instance, "_load_service_manager", return_value=SimpleNamespace(ManagedService=NoService), create=True), \
                 patch.object(nora_instance.subprocess, "run") as mock_run, \
                 redirect_stdout(buf):
                rc = nora_instance.main()
            self.assertEqual(rc, 1)
            mock_run.assert_not_called()
            out = json.loads(buf.getvalue())
            self.assertFalse(out["ok"])
            self.assertEqual(out["mode"], "vanilla-st")

    def test_clawnest_dropin_layout_uses_configPath_native_lifecycle_and_rolls_back(self):
        mod = load_module("nora_vanilla_migration_dropin", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            # Simulate real ClawNest 1.x layout: native_lifecycle.py owns legacy 8799,
            # while supervisord watches <install_root>/.clawling/supervisord/*.conf
            native_lc = fx["install_root"] / "apps/tavern-runtime/native_lifecycle.py"
            native_lc.parent.mkdir(parents=True, exist_ok=True)
            native_lc.write_text("# stub\n", encoding="utf-8")

            dropin_dir = fx["install_root"] / ".clawling/supervisord"
            dropin_dir.mkdir(parents=True, exist_ok=True)
            conf_file = dropin_dir / "sillytavern-vanilla.conf"

            events = []
            installed_cmds = []

            class StubDropinService:
                def __init__(self):
                    self.file = conf_file

                def snapshot(self):
                    return {"existed": self.file.is_file(), "text": None, "mode": 0o644}

                def node_text(self, command, directory):
                    installed_cmds.append(list(command))
                    return f"[program:sillytavern-vanilla]\ncommand={' '.join(command)}\ndirectory={directory}\n"

                def install_text(self, text, *, mode=0o644, **_kw):
                    events.append("dropin:install")
                    self.file.write_text(text, encoding="utf-8")

                def start(self):
                    events.append("dropin:start")
                    return 6001

                def stop(self):
                    events.append("dropin:stop")

                def restore(self, snap):
                    events.append("dropin:restore")
                    if not snap.get("existed"):
                        self.file.unlink(missing_ok=True)

            class EmptyDiscovery:
                @classmethod
                def discover(cls, home, app):
                    return None

            fake_sm_mod = SimpleNamespace(ManagedService=EmptyDiscovery)
            with patch.object(mod, "_load_service_manager_module", return_value=fake_sm_mod), \
                 patch.object(mod, "_discover_clawnest_dropin_service", return_value=StubDropinService()), \
                 patch.object(mod, "_run_legacy_native_lifecycle", side_effect=lambda _r, _h, op, **kw: events.append((f"legacy:{op}", kw.get("port")))):
                res = mod.migrate_to_vanilla_st(
                    install_root=fx["install_root"],
                    hermes_home=fx["hermes_home"],
                    source_root=fx["source_root"],
                    vanilla_st_root=fx["vanilla_st_root"],
                    authorized=True,
                    target_port=8000,
                    legacy_port=8799,
                    health_timeout_seconds=0.5,
                    port_check_fn=lambda _p: True,
                    health_check_fn=lambda port, **_kw: {"ok": False, "error": "boom"} if port == 8000 else {"ok": True},
                    liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
                )
            self.assertFalse(res["ok"])
            self.assertEqual(res["status"], "rolled_back")
            self.assertTrue(installed_cmds)
            self.assertIn("--configPath", installed_cmds[0])
            self.assertNotIn("--config", installed_cmds[0])
            self.assertEqual(
                events,
                [
                    ("legacy:stop", None),
                    "dropin:install",
                    "dropin:start",
                    "dropin:stop",
                    "dropin:restore",
                    ("legacy:start", 8799),
                ],
            )
            self.assertFalse(conf_file.exists())

    def test_reconcile_vanilla_deletes_legacy_platform_apps_to_free_quota_without_touching_unrelated(self):
        lw = load_module("nora_liveware_quota_test", UPDATER / "liveware_integration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "opt-data"
            state = root / "tavern-state"
            state.mkdir(parents=True)
            (state / "apps.json").write_text(json.dumps({
                "console": {"name": "Tavern", "app_id": "app-old-tavern", "domain": "app-old-tavern.apps.clawling.io"},
                "actor": {"name": "Story Profile", "app_id": "app-old-profile", "domain": "app-old-profile.apps.clawling.io"},
                "_owner": {"user_id": "u1", "instance_id": "i1"},
            }), encoding="utf-8")

            cli_calls = []
            active = [
                {"appId": "app-sample", "name": "Liveware Sample", "domain": "app-sample.apps.clawling.io", "status": "active"},
                {"appId": "app-old-tavern", "name": "Tavern", "domain": "app-old-tavern.apps.clawling.io", "status": "active"},
                {"appId": "app-old-profile", "name": "Story Profile", "domain": "app-old-profile.apps.clawling.io", "status": "active"},
            ]

            def fake_cli(_home, *args, **_kw):
                cli_calls.append(args)
                if args[:2] == ("app", "delete"):
                    target = args[2]
                    nonlocal active
                    active = [a for a in active if a["appId"] != target]
                    return "deleted"
                if args[:2] == ("app", "create"):
                    # Enforce ClawNest 3-app quota strictly!
                    if len(active) >= 3:
                        raise RuntimeError("instance app quota exceeded")
                    return "appId  app-newst123\ndomain app-newst123.apps.clawling.io\n"
                if args[:2] == ("tunnel", "bind"):
                    return "bound"
                raise AssertionError(args)

            with patch.object(lw, "active_apps", side_effect=lambda *_a, **_kw: list(active)), \
                 patch.object(lw, "cli", side_effect=fake_cli), \
                 patch.object(lw, "unregister_legacy_entries", return_value={"ok": True, "removed": []}), \
                 patch.object(lw, "listed_apps", return_value=[]), \
                 patch.object(lw, "sync_launcher", return_value=[]):
                res = lw._reconcile_vanilla(
                    root,
                    port=8000,
                    create_missing=True,
                    owner={"user_id": "u1", "instance_id": "i1"},
                    version="1.19.0",
                    hermes_home=root,
                )
            self.assertEqual(res["status"], "updated", res)
            self.assertEqual(res["entry"]["app_id"], "app-newst123")
            create_calls = [c for c in cli_calls if c[:2] == ("app", "create")]
            self.assertTrue(create_calls)
            self.assertIn("--policy", create_calls[0])
            self.assertIn("private", create_calls[0])
            deleted_ids = {c[2] for c in cli_calls if c[:2] == ("app", "delete")}
            self.assertEqual(deleted_ids, {"app-old-tavern", "app-old-profile"})
            self.assertNotIn("app-sample", deleted_ids)
            saved = json.loads((state / "apps.json").read_text(encoding="utf-8"))
            self.assertNotIn("console", saved)
            self.assertNotIn("actor", saved)
            self.assertEqual(saved["sillytavern"]["app_id"], "app-newst123")

    def test_run_legacy_native_lifecycle_runs_in_process_and_strips_parent_operation_env(self):
        mod = load_module("nora_vanilla_migration_stop_legacy", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "inst"
            app = root / "apps/tavern-runtime"
            app.mkdir(parents=True)
            (root / "tavern-state").mkdir(parents=True)
            record = root / "calls.jsonl"

            # 1. With native-runtime.json present, executes NativeRuntime in-process (never spawns CLI subprocess)
            # Use @dataclass to match real native_lifecycle.py (requires sys.modules registration before exec_module)
            (app / "native-runtime.json").write_text(json.dumps({"schema": 1}), encoding="utf-8")
            (app / "native_lifecycle.py").write_text(
                "from dataclasses import dataclass\n"
                "import json\n"
                "from pathlib import Path\n"
                "@dataclass\n"
                "class RuntimeContract:\n"
                "    schema: int = 1\n"
                "    @classmethod\n"
                "    def from_dict(cls, value):\n"
                "        return cls(schema=value.get('schema', 1))\n"
                "class NativeRuntime:\n"
                "    def __init__(self, root, app_dir, state_dir, contract):\n"
                "        self.root = Path(root)\n"
                "    def stop_run(self):\n"
                "        with (self.root / 'calls.jsonl').open('a', encoding='utf-8') as f:\n"
                "            f.write(json.dumps({'op': 'stop'}) + '\\n')\n"
                "    def start(self, port=8799):\n"
                "        with (self.root / 'calls.jsonl').open('a', encoding='utf-8') as f:\n"
                "            f.write(json.dumps({'op': 'start', 'port': port}) + '\\n')\n",
                encoding="utf-8",
            )
            parent_env = {
                "NORA_OPERATION_ID": "op-update-123",
                "NORA_OPERATION_CONTROL_SOCKET": "/tmp/fake-op.sock",
            }
            with patch.dict(os.environ, parent_env, clear=False), \
                 patch.object(mod.subprocess, "run") as mock_sub:
                mod._run_legacy_native_lifecycle(root, root, "stop")
                mod._run_legacy_native_lifecycle(root, root, "start", port=8799)
                mock_sub.assert_not_called()

            lines = [json.loads(x) for x in record.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(lines, [{"op": "stop"}, {"op": "start", "port": 8799}])

            # 2. Without native-runtime.json, subprocess fallback strips NORA_OPERATION_* env vars
            (app / "native-runtime.json").unlink()
            seen_env = {}

            def fake_run(cmd, env=None, **_kw):
                seen_env.update(env or {})
                return SimpleNamespace(returncode=0, stdout="", stderr="")

            with patch.dict(os.environ, parent_env, clear=False), \
                 patch.object(mod.subprocess, "run", side_effect=fake_run):
                mod._run_legacy_native_lifecycle(root, root, "stop")
            self.assertFalse(any(k.startswith("NORA_OPERATION_") for k in seen_env))

    def test_liveware_authenticate_falls_back_to_verified_existing_session_when_docker_login_fails(self):
        lw = load_module("nora_liveware_auth_fallback", UPDATER / "liveware_integration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lw_json = root / ".clawling/liveware.json"
            lw_json.parent.mkdir(parents=True)
            lw_json.write_text(json.dumps({"token": "tok_live", "instanceId": "agt_test123"}), encoding="utf-8")

            # When liveware_login fails (e.g. missing AGENT_MANAGER_TOKEN), verified existing token + profile succeeds
            with patch.object(lw, "launcher", side_effect=RuntimeError("liveware Docker service management requires AGENT_MANAGER_TOKEN")), \
                 patch.object(lw, "active_apps", return_value=[]), \
                 patch.object(lw.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout=json.dumps({"user_id": "usr_test999"}))):
                identity = lw.authenticate(root, hermes_home=root)
            self.assertEqual(identity, {"user_id": "usr_test999", "instance_id": "agt_test123"})

            # When saved token is rejected by active_apps, fail closed with original login error
            with patch.object(lw, "launcher", side_effect=RuntimeError("liveware Docker service management requires AGENT_MANAGER_TOKEN")), \
                 patch.object(lw, "active_apps", side_effect=RuntimeError("401 unauthorized")):
                with self.assertRaisesRegex(RuntimeError, "AGENT_MANAGER_TOKEN"):
                    lw.authenticate(root, hermes_home=root)

    def test_migration_restores_suppressed_mvu_scripts_and_whitelists_character_regex_idempotently(self):
        mod = load_module("nora_vanilla_migration_mvu_restore", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_chars = fx["legacy_native"] / "default-user/characters"

            mvu_runtime_content = (
                "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';\n"
            )
            mvu_v2 = {
                "spec": "chara_card_v2",
                "spec_version": "2.0",
                "data": {
                    "name": "MvuHero",
                    "description": "Complex MVU card",
                    "extensions": {
                        "nora_mvu_compatibility": {
                            "schema": 1,
                            "managed_runtime": True,
                            "embedded_runtime_suppressed": True,
                        },
                        "tavern_helper": {
                            "variables": {"hp": 100},
                            "scripts": [
                                {
                                    "type": "script",
                                    "id": "mvu-runtime-1",
                                    "name": "MVU 变量系统",
                                    "enabled": False,
                                    "content": mvu_runtime_content,
                                },
                                {
                                    "type": "script",
                                    "id": "author-disabled-1",
                                    "name": "Author Debug Off",
                                    "enabled": False,
                                    "content": "console.log('debug');",
                                },
                                {
                                    "type": "script",
                                    "id": "schema-1",
                                    "name": "Zod Schema",
                                    "enabled": True,
                                    "content": "export const schema = {};",
                                },
                            ],
                        },
                        "regex_scripts": [
                            {
                                "id": "rx-status",
                                "scriptName": "StatusBar",
                                "findRegex": "/<status>([\\s\\S]*?)<\\/status>/g",
                                "replaceString": "<div class='status'>$1</div>",
                                "disabled": False,
                            }
                        ],
                    },
                },
            }
            mvu_v3 = json.loads(json.dumps(mvu_v2))
            mvu_v3["spec"] = "chara_card_v3"
            mvu_v3["spec_version"] = "3.0"
            mvu_png_bytes = make_card_png(mvu_v2, ccv3_payload=mvu_v3)
            (legacy_chars / "MvuHero.png").write_bytes(mvu_png_bytes)

            mvu_json_card = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "MvuJsonCard",
                    "extensions": {
                        "nora_mvu_compatibility": {
                            "schema": 1,
                            "managed_runtime": True,
                            "embedded_runtime_suppressed": True,
                        },
                        "tavern_helper": {
                            "scripts": [
                                {
                                    "type": "folder",
                                    "name": "MVU Folder",
                                    "scripts": [
                                        {
                                            "type": "script",
                                            "id": "nested-mvu",
                                            "name": "MVU Loader",
                                            "enabled": False,
                                            "content": mvu_runtime_content,
                                        }
                                    ],
                                }
                            ]
                        },
                        "regex_scripts": [{"id": "rx-json", "scriptName": "JsonUI", "findRegex": "/a/g", "replaceString": "b"}],
                    },
                },
            }
            (legacy_chars / "MvuJsonCard.json").write_text(json.dumps(mvu_json_card, ensure_ascii=False), encoding="utf-8")

            plain_v2 = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "PlainCard",
                    "extensions": {
                        "tavern_helper": {
                            "scripts": [{"type": "script", "id": "off", "name": "DisabledByAuthor", "enabled": False, "content": "x"}]
                        },
                        "regex_scripts": [],
                    },
                },
            }
            plain_png_bytes = make_card_png(plain_v2)
            (legacy_chars / "PlainCard.png").write_bytes(plain_png_bytes)

            regex_only_v2 = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "RegexOnly",
                    "extensions": {
                        "regex_scripts": [{"id": "rx-only", "scriptName": "HUD", "findRegex": "/x/g", "replaceString": "y"}],
                    },
                },
            }
            regex_only_png_bytes = make_card_png(regex_only_v2)
            (legacy_chars / "RegexOnly.png").write_bytes(regex_only_png_bytes)

            legacy_before = tree_hashes(fx["legacy_native"])
            mvu_legacy_sha = hashlib.sha256((legacy_chars / "MvuHero.png").read_bytes()).hexdigest()

            class StubSupervisor:
                def snapshot(self):
                    return {"text": fx["sup_file"].read_text(encoding="utf-8"), "mode": 0o600}

                def stop(self):
                    pass

                def start(self):
                    return 4242

                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"

                def install_text(self, text, **_kw):
                    fx["sup_file"].write_text(text, encoding="utf-8")

                def restore(self, snap):
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            def run_once():
                return mod.migrate_to_vanilla_st(
                    install_root=fx["install_root"],
                    hermes_home=fx["hermes_home"],
                    source_root=fx["source_root"],
                    vanilla_st_root=fx["vanilla_st_root"],
                    authorized=True,
                    target_port=8000,
                    legacy_port=8799,
                    service_manager=StubSupervisor(),
                    port_check_fn=lambda _p: True,
                    health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.20.1", "csrf": True},
                    liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
                )

            res1 = run_once()
            self.assertTrue(res1["ok"], res1)

            target_user = fx["vanilla_data"] / "default-user"
            target_chars = target_user / "characters"

            # 1. Legacy source directory and PNG SHA-256 must have zero mutations
            self.assertEqual(hashlib.sha256((legacy_chars / "MvuHero.png").read_bytes()).hexdigest(), mvu_legacy_sha)
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)

            # 2. Target MvuHero.png has valid PNG checksums and restored chara + ccv3 metadata
            restored_chunks = verify_and_extract_card_png((target_chars / "MvuHero.png").read_bytes())
            self.assertEqual(set(restored_chunks.keys()), {"chara", "ccv3"})
            for key in ("chara", "ccv3"):
                ext = restored_chunks[key]["data"]["extensions"]
                scripts = ext["tavern_helper"]["scripts"]
                self.assertIs(scripts[0]["enabled"], True, f"{key} MVU runtime script must be restored")
                self.assertIs(scripts[1]["enabled"], False, f"{key} author-disabled non-MVU script must stay disabled")
                self.assertIs(scripts[2]["enabled"], True)
                self.assertNotIn("embedded_runtime_suppressed", ext.get("nora_mvu_compatibility", {}))
                self.assertNotIn("nora_mvu_compatibility", ext)

            # 3. Target JSON card restored its nested folder script and removed suppression marker
            restored_json = json.loads((target_chars / "MvuJsonCard.json").read_text(encoding="utf-8"))
            json_ext = restored_json["data"]["extensions"]
            self.assertIs(json_ext["tavern_helper"]["scripts"][0]["scripts"][0]["enabled"], True)
            self.assertNotIn("nora_mvu_compatibility", json_ext)

            # 4. Normal cards without suppression marker remain byte-for-byte identical
            self.assertEqual((target_chars / "PlainCard.png").read_bytes(), plain_png_bytes)
            self.assertEqual((target_chars / "RegexOnly.png").read_bytes(), regex_only_png_bytes)

            # 5. Target settings.json character_allowed_regex includes all non-empty regex cards
            settings1 = json.loads((target_user / "settings.json").read_text(encoding="utf-8"))
            allowed1 = settings1["extension_settings"]["character_allowed_regex"]
            self.assertIn("MvuHero.png", allowed1)
            self.assertIn("MvuJsonCard.json", allowed1)
            self.assertIn("RegexOnly.png", allowed1)
            self.assertNotIn("PlainCard.png", allowed1)
            self.assertEqual(len(allowed1), len(set(allowed1)))

            # 6. Repeat migration is idempotent: no conflict copy for restored MVU card and no duplicate whitelist entries
            res2 = run_once()
            self.assertTrue(res2["ok"], res2)
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)
            mvu_copies = sorted(p.name for p in target_chars.glob("MvuHero*.png"))
            self.assertEqual(mvu_copies, ["MvuHero.png"])
            settings2 = json.loads((target_user / "settings.json").read_text(encoding="utf-8"))
            allowed2 = settings2["extension_settings"]["character_allowed_regex"]
            self.assertEqual(allowed2, allowed1)
            self.assertEqual(len(allowed2), len(set(allowed2)))

    def test_mvu_restore_handles_serialized_helper_array_conflict_rename_and_preexisting_whitelist(self):
        mod = load_module("nora_vanilla_migration_mvu_edge", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            legacy_user = base / "legacy/default-user"
            target_user = base / "target/default-user"
            (legacy_user / "characters").mkdir(parents=True)
            (target_user / "characters").mkdir(parents=True)

            # Target already has a DIFFERENT card with the same name ConflictHero.png
            existing_target_png = make_card_png({"spec": "chara_card_v2", "data": {"name": "ExistingTarget", "extensions": {}}})
            (target_user / "characters/ConflictHero.png").write_bytes(existing_target_png)

            # Legacy card uses serialized tavern_helper array format + custom suppressed script (no URL match) + regex_scripts
            legacy_card = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "ConflictHero",
                    "extensions": {
                        "nora_mvu_compatibility": {"schema": 1, "embedded_runtime_suppressed": True},
                        "tavern_helper": [
                            ["variables", {}],
                            ["scripts", [{"type": "script", "id": "s1", "name": "EmbeddedScript", "enabled": False, "content": "/* custom mvu */"}]],
                        ],
                        "regex_scripts": [{"id": "rx1", "scriptName": "HUD", "findRegex": "/a/g", "replaceString": "b"}],
                    },
                },
            }
            (legacy_user / "characters/ConflictHero.png").write_bytes(make_card_png(legacy_card))
            legacy_before = tree_hashes(legacy_user)

            migrated_chars = []
            counts = mod.migrate_standard_assets(
                legacy_user,
                target_user,
                date_tag="20261212",
                migrated_character_files=migrated_chars,
            )
            self.assertEqual(counts["conflictsRenamed"], 1)
            self.assertEqual(counts["mvuCardsRestored"], 1)
            self.assertEqual(tree_hashes(legacy_user), legacy_before)

            renamed_path = target_user / "characters/ConflictHero-legacy-20261212.png"
            self.assertTrue(renamed_path.is_file())
            chunks = verify_and_extract_card_png(renamed_path.read_bytes())
            ext = chunks["chara"]["data"]["extensions"]
            helper_scripts = dict(ext["tavern_helper"])["scripts"]
            self.assertIs(helper_scripts[0]["enabled"], True)
            self.assertNotIn("nora_mvu_compatibility", ext)

            avatars = mod.collect_character_regex_avatars(migrated_chars)
            self.assertEqual(avatars, ["ConflictHero-legacy-20261212.png"])
            merged, added = mod.merge_character_allowed_regex(
                {"extension_settings": {"character_allowed_regex": ["AlreadyAllowed.png", "AlreadyAllowed.png"]}},
                avatars,
            )
            self.assertEqual(added, ["ConflictHero-legacy-20261212.png"])
            self.assertEqual(
                merged["extension_settings"]["character_allowed_regex"],
                ["AlreadyAllowed.png", "ConflictHero-legacy-20261212.png"],
            )

            # Repeat migration with same date_tag is idempotent (no -2 copy)
            migrated_chars_2 = []
            counts2 = mod.migrate_standard_assets(
                legacy_user,
                target_user,
                date_tag="20261212",
                migrated_character_files=migrated_chars_2,
            )
            self.assertEqual(counts2["duplicatesSkipped"], 1)
            self.assertEqual(counts2["conflictsRenamed"], 0)
            self.assertEqual(sorted(p.name for p in (target_user / "characters").glob("ConflictHero*.png")), [
                "ConflictHero-legacy-20261212.png",
                "ConflictHero.png",
            ])

            # Pre-existing un-restored target copy (from an earlier pre-fix migration) is repaired in-place without conflict copy
            pre_bytes = make_card_png(legacy_card)
            (legacy_user / "characters/PreMigrated.png").write_bytes(pre_bytes)
            (target_user / "characters/PreMigrated.png").write_bytes(pre_bytes)
            legacy_before_pre = tree_hashes(legacy_user)
            migrated_chars_3 = []
            counts3 = mod.migrate_standard_assets(
                legacy_user,
                target_user,
                date_tag="20261212",
                migrated_character_files=migrated_chars_3,
            )
            self.assertEqual(counts3["mvuCardsRestored"], 1)
            self.assertEqual(counts3["conflictsRenamed"], 0)
            self.assertEqual(tree_hashes(legacy_user), legacy_before_pre)
            self.assertEqual(
                sorted(p.name for p in (target_user / "characters").glob("PreMigrated*.png")),
                ["PreMigrated.png"],
            )
            healed = verify_and_extract_card_png((target_user / "characters/PreMigrated.png").read_bytes())
            self.assertIs(dict(healed["chara"]["data"]["extensions"]["tavern_helper"])["scripts"][0]["enabled"], True)
            self.assertNotIn("nora_mvu_compatibility", healed["chara"]["data"]["extensions"])
            self.assertIn("PreMigrated.png", mod.collect_character_regex_avatars(migrated_chars_3))

    def test_clawnest_dropin_discovers_hermes_home_supervisord_when_install_root_is_subdir(self):
        mod = load_module("nora_vanilla_dropin_subdir", UPDATER / "vanilla_st_migration.py")
        sm_mod = load_module("nora_vanilla_dropin_subdir_sm", UPDATER / "service_manager.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            hermes_home = root / "opt-data"
            install_root = hermes_home / "tavern-core"
            dropin_dir = hermes_home / ".clawling/supervisord"
            dropin_dir.mkdir(parents=True)
            install_root.mkdir(parents=True)
            sup_conf = root / "supervisord.conf"
            sup_conf.write_text(
                "[unix_http_server]\n"
                "file = /tmp/supervisor.sock\n"
                "[include]\n"
                f"files = {dropin_dir}/*.conf\n",
                encoding="utf-8",
            )
            svc = mod._discover_clawnest_dropin_service(
                install_root,
                vanilla_data=install_root / "tavern-state/vanilla-st",
                sm_mod=sm_mod,
                manager_config=sup_conf,
                require_legacy_lifecycle=False,
                hermes_home=hermes_home,
            )
            self.assertIsNotNone(svc)
            self.assertEqual(svc.file.resolve(), (dropin_dir / "sillytavern-vanilla.conf").resolve())

    def test_liveware_ensure_vanilla_st_bootstraps_runtime_when_stopped_on_clone_boot(self):
        lw = load_module("nora_liveware_clone_boot", UPDATER / "liveware_integration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "tavern-core"
            home = Path(tmp) / "opt-data"
            root.mkdir(parents=True)
            home.mkdir(parents=True)
            started = []

            def fake_start(install_root, *, port=8000, hermes_home=None):
                started.append((Path(install_root), int(port), Path(hermes_home) if hermes_home else None))
                return {"pid": 4321, "port": int(port), "health": {"ok": True, "version": "1.20.1"}}

            with patch.object(lw, "RETRY_DELAYS", (0,)), \
                 patch.object(lw, "start_vanilla_runtime", side_effect=fake_start), \
                 patch.object(lw, "repair", return_value={"status": "updated", "mode": "vanilla-st"}) as mock_repair:
                res = lw.ensure(root, port=8000, hermes_home=home, start_local=True, mode="vanilla-st")
            self.assertEqual(res["status"], "updated")
            self.assertEqual(started, [(root, 8000, home)])
            mock_repair.assert_called_once_with(root, 8000, hermes_home=home, mode="vanilla-st")

    def test_liveware_startup_vanilla_st_bootstraps_runtime_on_clone_boot(self):
        lw = load_module("nora_liveware_startup_clone_boot", UPDATER / "liveware_integration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "tavern-core"
            home = Path(tmp) / "opt-data"
            root.mkdir(parents=True)
            home.mkdir(parents=True)
            started = []

            def fake_start(install_root, *, port=8000, hermes_home=None):
                started.append((Path(install_root), int(port), Path(hermes_home) if hermes_home else None))
                return {"pid": 4321, "port": int(port), "health": {"ok": True, "version": "1.20.1"}}

            with patch.object(lw, "RETRY_DELAYS", (0,)), \
                 patch.object(lw, "start_vanilla_runtime", side_effect=fake_start), \
                 patch.object(lw, "ensure", return_value={"status": "updated", "mode": "vanilla-st"}), \
                 patch.object(lw, "verified_entry", return_value={"status": "ready", "url": "https://app-x.apps.clawling.io/"}), \
                 patch.dict(sys.modules, {"liveware_notice": SimpleNamespace(notify_ready=lambda *_a, **_kw: {"status": "sent"})}):
                res = lw.startup(root, port=8000, hermes_home=home, start_local=True, mode="vanilla-st")
            self.assertEqual(res["status"], "updated")
            self.assertEqual(started, [(root, 8000, home)])

    def test_reconcile_vanilla_prunes_stale_deleted_sillytavern_launcher_zombies_only(self):
        lw = load_module("nora_liveware_zombie_prune", UPDATER / "liveware_integration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "opt-data"
            state = root / "tavern-state"
            state.mkdir(parents=True)
            (state / "apps.json").write_text(json.dumps({
                "_owner": {"user_id": "u1", "instance_id": "i1"},
                "_mode": "vanilla-st",
                "sillytavern": {
                    "app_id": "app-live123456",
                    "domain": "app-live123456.apps.clawling.io",
                    "name": "SillyTavern",
                    "liveware_name": "SillyTavern",
                },
            }), encoding="utf-8")
            active = [
                {"appId": "app-live123456", "name": "SillyTavern", "domain": "app-live123456.apps.clawling.io", "status": "active"},
                {"appId": "app-sample999", "name": "Liveware Sample", "domain": "app-sample999.apps.clawling.io", "status": "active"},
            ]
            registrations = [
                {"app_id": "app-27234c1cf10b6dec", "name": "SillyTavern", "url": "https://app-27234c1cf10b6dec.apps.clawling.io/"},
                {"app_id": "app-9aaf4ba59fc109c5", "name": "SillyTavern", "url": "https://app-9aaf4ba59fc109c5.apps.clawling.io/"},
                {"app_id": "app-live123456", "name": "SillyTavern", "url": "https://app-live123456.apps.clawling.io/"},
                {"app_id": "app-sample999", "name": "Liveware Sample", "url": "https://app-sample999.apps.clawling.io/"},
            ]

            def fake_cli(_home, *args, **_kw):
                if args[:2] == ("tunnel", "bind"):
                    return "bound"
                raise AssertionError(args)

            def fake_launcher(_home, operation, *, hermes_home=None, **params):
                if operation == "list_apps":
                    return {"apps": [r.copy() for r in registrations]}
                if operation == "unregister_app":
                    registrations[:] = [r for r in registrations if r["app_id"] != params["app_id"]]
                    return {"ok": True}
                if operation == "register_app":
                    registrations.append(params.copy())
                    return {"ok": True}
                raise AssertionError(operation)

            with patch.object(lw, "active_apps", return_value=list(active)), \
                 patch.object(lw, "cli", side_effect=fake_cli), \
                 patch.object(lw, "launcher", side_effect=fake_launcher):
                res = lw._reconcile_vanilla(
                    root,
                    port=8000,
                    create_missing=False,
                    owner={"user_id": "u1", "instance_id": "i1"},
                    version="1.20.1",
                    hermes_home=root,
                )

            self.assertEqual(res["status"], "updated", res)
            self.assertEqual(
                {r["app_id"] for r in registrations},
                {"app-live123456", "app-sample999"},
            )

    def test_reconcile_vanilla_deletes_legacy_platform_apps_even_when_reusing_existing_sillytavern(self):
        lw = load_module("nora_liveware_reuse_cleanup", UPDATER / "liveware_integration.py")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "opt-data"
            state = root / "tavern-state"
            state.mkdir(parents=True)
            (state / "apps.json").write_text(json.dumps({
                "_owner": {"user_id": "u1", "instance_id": "i1"},
                "_mode": "vanilla-st",
                "sillytavern": {
                    "app_id": "app-live123456",
                    "domain": "app-live123456.apps.clawling.io",
                    "name": "SillyTavern",
                    "liveware_name": "SillyTavern",
                },
                "console": {"app_id": "app-old-tavern", "name": "Tavern", "domain": "app-old-tavern.apps.clawling.io"},
                "actor": {"app_id": "app-old-profile", "name": "Story Profile", "domain": "app-old-profile.apps.clawling.io"},
            }), encoding="utf-8")
            active = [
                {"appId": "app-live123456", "name": "SillyTavern", "domain": "app-live123456.apps.clawling.io", "status": "active"},
                {"appId": "app-old-tavern", "name": "Tavern", "domain": "app-old-tavern.apps.clawling.io", "status": "active"},
                {"appId": "app-old-profile", "name": "Story Profile", "domain": "app-old-profile.apps.clawling.io", "status": "active"},
                {"appId": "app-sample999", "name": "Liveware Sample", "domain": "app-sample999.apps.clawling.io", "status": "active"},
            ]
            deleted = []

            def fake_cli(_home, *args, **_kw):
                if args[:2] == ("app", "delete"):
                    deleted.append(args[2])
                    nonlocal active
                    active = [a for a in active if a["appId"] != args[2]]
                    return "deleted"
                if args[:2] == ("tunnel", "bind"):
                    return "bound"
                raise AssertionError(args)

            with patch.object(lw, "active_apps", side_effect=lambda *_a, **_kw: list(active)), \
                 patch.object(lw, "cli", side_effect=fake_cli), \
                 patch.object(lw, "unregister_legacy_entries", return_value={"ok": True, "unregistered": []}), \
                 patch.object(lw, "listed_apps", return_value=[]), \
                 patch.object(lw, "sync_launcher", return_value=[]):
                res = lw._reconcile_vanilla(
                    root,
                    port=8000,
                    create_missing=True,
                    owner={"user_id": "u1", "instance_id": "i1"},
                    version="1.20.1",
                    hermes_home=root,
                )

            self.assertEqual(res["status"], "updated", res)
            self.assertEqual(set(deleted), {"app-old-tavern", "app-old-profile"})
            saved = json.loads((state / "apps.json").read_text(encoding="utf-8"))
            self.assertNotIn("console", saved)
            self.assertNotIn("actor", saved)
            self.assertEqual(saved["sillytavern"]["app_id"], "app-live123456")

    def test_migration_whitelists_tavern_helper_character_scripts_idempotently_and_preserves_global_disabled(self):
        mod = load_module("nora_vanilla_migration_th_allowlist", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            chars_dir = base / "chars"
            chars_dir.mkdir(parents=True)

            obj_card = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "ObjScriptHero",
                    "extensions": {
                        "tavern_helper": {
                            "scripts": [{"type": "script", "id": "s1", "name": "HUD", "enabled": True, "content": "console.log(1);"}]
                        }
                    },
                },
            }
            tuple_card = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "TupleScriptHero",
                    "extensions": {
                        "tavern_helper": [
                            ["variables", {}],
                            ["scripts", [{"type": "folder", "name": "F", "scripts": [{"type": "script", "id": "s2", "name": "Nested", "enabled": True, "content": "x"}]}]],
                        ]
                    },
                },
            }
            legacy_key_card = {
                "spec": "chara_card_v2",
                "data": {
                    "name": "LegacyKeyHero",
                    "extensions": {
                        "TavernHelper_scripts": [{"id": "s3", "name": "Legacy", "enabled": True, "content": "y"}]
                    },
                },
            }
            plain_card = {
                "spec": "chara_card_v2",
                "data": {"name": "PlainHero", "extensions": {}},
            }

            p_obj = chars_dir / "ObjScriptHero.png"
            p_tuple = chars_dir / "TupleScriptHero.png"
            p_legacy = chars_dir / "LegacyKeyHero.json"
            p_plain = chars_dir / "PlainHero.png"
            p_obj.write_bytes(make_card_png(obj_card))
            p_tuple.write_bytes(make_card_png(tuple_card))
            p_legacy.write_text(json.dumps(legacy_key_card), encoding="utf-8")
            p_plain.write_bytes(make_card_png(plain_card))

            avatars = mod.collect_character_tavern_helper_avatars([p_obj, p_tuple, p_legacy, p_plain, p_obj])
            self.assertEqual(avatars, ["ObjScriptHero.png", "TupleScriptHero.png", "LegacyKeyHero.json"])

            # Empty avatar list must NOT pollute settings.json with a tavern_helper key
            clean_settings = {"extension_settings": {"disabledExtensions": []}}
            untouched, added_empty = mod.merge_tavern_helper_allowed_characters(clean_settings, [])
            self.assertEqual(added_empty, [])
            self.assertNotIn("tavern_helper", untouched["extension_settings"])

            # Non-empty avatars incrementally append deduplicated entries and preserve manually disabled global switches
            pre_settings = {
                "extension_settings": {
                    "tavern_helper": {
                        "render": {"enabled": False, "depth": 4},
                        "script": {
                            "enabled": {"global": False, "characters": ["ObjScriptHero.png", "ObjScriptHero.png"]},
                            "popuped": {"characters": ["AlreadyPopuped.png"]},
                            "scripts": [{"id": "g1"}],
                        },
                        "keepFlag": True,
                    }
                }
            }
            merged, added = mod.merge_tavern_helper_allowed_characters(pre_settings, avatars)
            self.assertEqual(added, ["TupleScriptHero.png", "LegacyKeyHero.json"])
            th = merged["extension_settings"]["tavern_helper"]
            self.assertIs(th["render"]["enabled"], False)
            self.assertEqual(th["render"]["depth"], 4)
            self.assertIs(th["script"]["enabled"]["global"], False)
            self.assertEqual(
                th["script"]["enabled"]["characters"],
                ["ObjScriptHero.png", "TupleScriptHero.png", "LegacyKeyHero.json"],
            )
            self.assertEqual(
                th["script"]["popuped"]["characters"],
                ["AlreadyPopuped.png", "ObjScriptHero.png", "TupleScriptHero.png", "LegacyKeyHero.json"],
            )
            self.assertEqual(th["script"]["scripts"], [{"id": "g1"}])
            self.assertIs(th["keepFlag"], True)

            # Second merge is idempotent
            merged2, added2 = mod.merge_tavern_helper_allowed_characters(merged, avatars)
            self.assertEqual(added2, [])
            self.assertEqual(merged2, merged)

        # Full migrate_to_vanilla_st: migrates heavy script card -> populates tavern_helper.script.{enabled,popuped}.characters
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_chars = fx["legacy_native"] / "default-user/characters"
            (legacy_chars / "ScriptCard.png").write_bytes(make_card_png({
                "spec": "chara_card_v2",
                "data": {
                    "name": "ScriptCard",
                    "extensions": {
                        "tavern_helper": {"scripts": [{"type": "script", "id": "s1", "name": "HUD", "enabled": True, "content": "console.log(1);"}]},
                        "regex_scripts": [{"id": "r1", "scriptName": "UI", "findRegex": "/a/g", "replaceString": "b"}],
                    },
                },
            }))

            class StubSup:
                def snapshot(self):
                    return {"text": fx["sup_file"].read_text(encoding="utf-8"), "mode": 0o600}
                def stop(self): pass
                def start(self): return 4242
                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"
                def install_text(self, text, **_kw):
                    fx["sup_file"].write_text(text, encoding="utf-8")
                def restore(self, snap):
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            res = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                service_manager=StubSup(),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.20.1", "csrf": True},
                liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
            )
            self.assertTrue(res["ok"], res)
            settings_after = json.loads((fx["vanilla_data"] / "default-user/settings.json").read_text(encoding="utf-8"))
            th_after = settings_after["extension_settings"]["tavern_helper"]
            self.assertIn("ScriptCard.png", th_after["script"]["enabled"]["characters"])
            self.assertIn("ScriptCard.png", th_after["script"]["popuped"]["characters"])
            self.assertIn("ScriptCard.png", settings_after["extension_settings"]["character_allowed_regex"])

        # Full migrate_to_vanilla_st with ONLY plain cards must NOT write tavern_helper key into settings.json
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            legacy_chars = fx["legacy_native"] / "default-user/characters"
            for existing_file in list(legacy_chars.iterdir()):
                existing_file.unlink()
            (legacy_chars / "OnlyPlain.png").write_bytes(make_card_png({
                "spec": "chara_card_v2",
                "data": {"name": "OnlyPlain", "extensions": {}},
            }))

            class StubSupPlain:
                def snapshot(self):
                    return {"text": fx["sup_file"].read_text(encoding="utf-8"), "mode": 0o600}
                def stop(self): pass
                def start(self): return 4242
                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"
                def install_text(self, text, **_kw):
                    fx["sup_file"].write_text(text, encoding="utf-8")
                def restore(self, snap):
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            res_plain = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                service_manager=StubSupPlain(),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.20.1", "csrf": True},
                liveware_fn=lambda *, action, **_kw: {"ok": True, "status": "updated", "snapshot": []},
            )
            self.assertTrue(res_plain["ok"], res_plain)
            settings_plain = json.loads((fx["vanilla_data"] / "default-user/settings.json").read_text(encoding="utf-8"))
            th_plain = settings_plain.get("extension_settings", {}).get("tavern_helper", {})
            self.assertNotIn("script", th_plain)
            self.assertIs(th_plain.get("render", {}).get("use_blob_url"), True)
            self.assertEqual(th_plain.get("render", {}).get("depth"), 3)

    def test_migration_heals_stale_sent_liveware_notice_and_restores_on_rollback(self):
        mod = load_module("nora_vanilla_migration_notice_heal", UPDATER / "vanilla_st_migration.py")
        with tempfile.TemporaryDirectory() as tmp:
            fx = self._build_fixture(Path(tmp))
            notice_path = fx["install_root"] / "tavern-state/liveware-entry-notice.json"
            notice_path.parent.mkdir(parents=True, exist_ok=True)
            old_notice = {
                "owner": {"user_id": "owner", "instance_id": "instance"},
                "conversation": "chat-1",
                "message_id": "notice-old-id",
                "url": "https://app-old1x.apps.clawling.io/?release=old",
                "sent": True,
            }
            notice_path.write_text(json.dumps(old_notice), encoding="utf-8")

            class StubSupNotice:
                def snapshot(self):
                    return {"text": fx["sup_file"].read_text(encoding="utf-8"), "mode": 0o600}
                def stop(self): pass
                def start(self): return 4242
                def node_text(self, command, directory):
                    return f"[program:tavern]\ncommand={' '.join(command)}\ndirectory={directory}\n"
                def install_text(self, text, **_kw):
                    fx["sup_file"].write_text(text, encoding="utf-8")
                def restore(self, snap):
                    fx["sup_file"].write_text(snap["text"], encoding="utf-8")

            def fake_lw(*, action, **_kw):
                if action == "unregister_legacy":
                    return {"ok": True, "unregistered": ["Tavern"], "snapshot": [{"app_id": "app-old1x", "name": "Tavern"}]}
                if action == "register_vanilla":
                    return {"ok": True, "status": "updated", "entry": {"app_id": "app-new30", "name": "SillyTavern", "url": "https://app-new30.apps.clawling.io/"}}
                if action == "restore_legacy":
                    return {"ok": True, "status": "updated"}
                raise AssertionError(action)

            rollback_ctx = {}
            res = mod.migrate_to_vanilla_st(
                install_root=fx["install_root"],
                hermes_home=fx["hermes_home"],
                source_root=fx["source_root"],
                vanilla_st_root=fx["vanilla_st_root"],
                authorized=True,
                target_port=8000,
                legacy_port=8799,
                service_manager=StubSupNotice(),
                port_check_fn=lambda _p: True,
                health_check_fn=lambda port, **_kw: {"ok": True, "version": "1.20.1", "csrf": True},
                liveware_fn=fake_lw,
                rollback_out=rollback_ctx,
            )
            self.assertTrue(res["ok"], res)
            healed = json.loads(notice_path.read_text(encoding="utf-8"))
            self.assertEqual(healed["url"], "https://app-new30.apps.clawling.io/")
            self.assertTrue(healed["sent"])
            self.assertEqual(healed["message_id"], "notice-old-id")
            self.assertEqual(healed["owner"], old_notice["owner"])

            rb = mod.rollback_vanilla_st_migration(rollback_ctx, reason="test rollback")
            self.assertTrue(rb["restored"], rb)
            restored = json.loads(notice_path.read_text(encoding="utf-8"))
            self.assertEqual(restored["url"], "https://app-old1x.apps.clawling.io/?release=old")


if __name__ == "__main__":
    unittest.main()
