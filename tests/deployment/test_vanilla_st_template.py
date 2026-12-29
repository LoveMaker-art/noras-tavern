"""Automated tests for US-001: manifest-driven vanilla SillyTavern 1.20.1 template."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import socket
import sys
import tarfile
import tempfile
from pathlib import Path
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[2]
INSTALLER = ROOT / "ops/installer"


def load_template_module():
    path = INSTALLER / "vanilla_st_template.py"
    spec = importlib.util.spec_from_file_location("nora_vanilla_st_template_test", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Missing module at {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class VanillaStTemplateTests(unittest.TestCase):
    def test_manifest_drives_baseline_and_supports_appended_plugins(self):
        mod = load_template_module()
        manifest = mod.load_manifest()
        self.assertEqual(manifest["schema"], "nora-vanilla-st-manifest/1")
        self.assertEqual(manifest["upstreamVersion"], "1.20.1")
        self.assertEqual(manifest["deliveryMode"], "offline-bundled")
        self.assertEqual(manifest["disabledExtensionsKey"], "extension_settings.disabledExtensions")
        ext_ids = [item["id"] for item in manifest["extensions"]]
        self.assertIn("JS-Slash-Runner", ext_ids)
        self.assertIn("ST-Prompt-Template", ext_ids)
        self.assertIn("advanced-preset", ext_ids)
        self.assertIn("nora-story-ledger", ext_ids)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Create a fake extra bundled extension in a custom source tree
            extra_src = root / "src/extra-extensions/Community-StatusBar"
            extra_src.mkdir(parents=True)
            (extra_src / "manifest.json").write_text(
                json.dumps({"display_name": "Community StatusBar", "js": "index.js"}),
                encoding="utf-8",
            )
            (extra_src / "index.js").write_text("console.log('ok');\n", encoding="utf-8")

            custom_manifest = json.loads(json.dumps(manifest))
            custom_manifest["extensions"].append({
                "id": "Community-StatusBar",
                "displayName": "Community StatusBar",
                "sourceRelPath": "extra-extensions/Community-StatusBar",
                "targetDirName": "Community-StatusBar",
                "enabledByDefault": False,
                "bundled": True,
            })
            manifest_file = root / "custom-manifest.json"
            manifest_file.write_text(json.dumps(custom_manifest), encoding="utf-8")

            # Seed baseline extension sources into fake source_root
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                target = root / "src" / rel
                target.mkdir(parents=True, exist_ok=True)
                (target / "manifest.json").write_text(json.dumps({"display_name": target.name, "js": "index.js", "auto_update": False}), encoding="utf-8")

            data_root = root / "vanilla-data"
            config_path = root / "vanilla-runtime/config.yaml"
            report = mod.provision_vanilla_st_data(
                data_root,
                source_root=root / "src",
                manifest_path=manifest_file,
                port=8000,
                config_path=config_path,
            )
            self.assertTrue(report["ok"])
            self.assertIn("Community-StatusBar", report["installedExtensions"])
            self.assertTrue((data_root / "default-user/extensions/JS-Slash-Runner/manifest.json").is_file())
            self.assertTrue((data_root / "default-user/extensions/ST-Prompt-Template/manifest.json").is_file())
            self.assertTrue((data_root / "default-user/extensions/advanced-preset/manifest.json").is_file())
            self.assertTrue((data_root / "default-user/extensions/nora-story-ledger/manifest.json").is_file())
            self.assertTrue((data_root / "default-user/extensions/Community-StatusBar/manifest.json").is_file())

            settings = json.loads((data_root / "default-user/settings.json").read_text(encoding="utf-8"))
            self.assertIn("third-party/Community-StatusBar", settings["extension_settings"]["disabledExtensions"])
            self.assertNotIn("third-party/JS-Slash-Runner", settings["extension_settings"]["disabledExtensions"])
            self.assertNotIn("third-party/ST-Prompt-Template", settings["extension_settings"]["disabledExtensions"])
            self.assertNotIn("third-party/advanced-preset", settings["extension_settings"]["disabledExtensions"])
            self.assertNotIn("third-party/nora-story-ledger", settings["extension_settings"]["disabledExtensions"])

            # Mobile theme and Petals carrier preset installed; no leftover Nora-CN-RP-Default preset
            theme_file = data_root / "default-user/themes" / manifest["mobileTheme"]["filename"]
            self.assertTrue(theme_file.is_file())
            self.assertIn("defaultPreset", manifest)
            self.assertEqual(manifest["defaultPreset"]["filename"], "AP · Petals Preset.json")
            carrier_file = data_root / "default-user/OpenAI Settings/AP · Petals Preset.json"
            self.assertTrue(carrier_file.is_file())
            carrier = json.loads(carrier_file.read_text(encoding="utf-8"))
            self.assertEqual(
                carrier["extensions"]["advanced_preset"],
                {"presetId": "petals", "version": "7.13.0", "hash": "bdc3402ddededa80"},
            )
            self.assertEqual(settings["oai_settings"]["preset_settings_openai"], "AP · Petals Preset")
            self.assertEqual(
                settings["oai_settings"]["extensions"]["advanced_preset"],
                {"presetId": "petals", "version": "7.13.0", "hash": "bdc3402ddededa80"},
            )
            ap_petals = settings["extension_settings"]["advancedPreset"]["presets"]["petals"]
            self.assertEqual(
                ap_petals["active"],
                {
                    "ref": {"kind": "recommended", "id": "deepseek-tool"},
                    "diff": {"connection": {"assumeToolSupport": True}},
                },
            )
            self.assertFalse((data_root / "default-user/OpenAI Settings/Nora-CN-RP-Default.json").exists())

    def test_generated_config_yaml_enforces_resource_guards(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            config_path = root / "vanilla-runtime/config.yaml"
            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            mod.provision_vanilla_st_data(
                data_root,
                source_root=src,
                port=8000,
                config_path=config_path,
            )
            cfg = yaml.safe_load(config_path.read_text(encoding="utf-8"))
            self.assertEqual(cfg["port"], 8000)
            self.assertEqual(cfg["dataRoot"], str(data_root.resolve()))
            self.assertIs(cfg["listen"], False)
            self.assertEqual(cfg["listenAddress"]["ipv4"], "127.0.0.1")
            self.assertIs(cfg["whitelistMode"], False)
            self.assertIs(cfg["enableForwardedWhitelist"], False)
            self.assertIs(cfg["hostWhitelist"]["enabled"], False)
            self.assertIs(cfg["extensions"]["autoUpdate"], False)
            self.assertIs(cfg["extensions"]["models"]["autoDownload"], False)
            self.assertIs(cfg["enableServerPlugins"], False)
            self.assertIs(cfg["enableServerPluginsAutoUpdate"], False)
            self.assertIs(cfg["enableDownloadableTokenizers"], False)
            # ST 1.20.1 security & upload contract defaults
            self.assertEqual(cfg["sessionTimeout"], -1)
            paw = cfg["privateAddressWhitelist"]
            self.assertEqual(paw["mode"], "auto")
            self.assertNotIn("enabled", paw)
            self.assertIs(paw["allowUnresolvedHosts"], False)
            self.assertEqual(paw["log"], {"blockedRequests": True, "allowedRequests": False})
            self.assertEqual(paw["allowedRanges"], ["127.0.0.0/8", "::1/128"])
            self.assertEqual(
                cfg["forwardedHeaders"],
                {"requireTrustedProxy": True, "trustedProxies": ["::1", "127.0.0.1"]},
            )
            self.assertEqual(cfg["uploads"], {"maxFileSizeMb": 500})

    def test_incremental_provision_preserves_existing_user_files_and_settings(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            user_dir = data_root / "default-user"
            (user_dir / "characters").mkdir(parents=True)
            (user_dir / "chats/Alice").mkdir(parents=True)
            existing_card = user_dir / "characters/Alice.png"
            existing_chat = user_dir / "chats/Alice/2026-01-01.jsonl"
            existing_card.write_bytes(b"\x89PNG-user-card-bytes")
            existing_chat.write_text('{"name":"Alice","mes":"hello"}\n', encoding="utf-8")

            custom_settings = {
                "main_api": "openai",
                "oai_settings": {
                    "preset_settings_openai": "MyCustomPreset",
                    "chat_completion_source": "custom",
                    "custom_url": "https://user.example/v1",
                    "custom_model": "user-model",
                    "temp_openai": 0.65,
                    "openai_max_tokens": 2048,
                },
                "power_user": {
                    "theme": "User Custom Theme",
                },
            }
            (user_dir / "settings.json").write_text(json.dumps(custom_settings), encoding="utf-8")

            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            report = mod.provision_vanilla_st_data(
                data_root,
                source_root=src,
                port=8000,
                config_path=root / "config.yaml",
                existing_mode="incremental",
            )
            self.assertTrue(report["ok"])
            self.assertTrue(report["existingFilesPreserved"])
            self.assertEqual(existing_card.read_bytes(), b"\x89PNG-user-card-bytes")
            self.assertEqual(existing_chat.read_text(encoding="utf-8"), '{"name":"Alice","mes":"hello"}\n')
            after = json.loads((user_dir / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(after["oai_settings"]["preset_settings_openai"], "MyCustomPreset")
            self.assertEqual(after["oai_settings"]["custom_url"], "https://user.example/v1")
            self.assertEqual(after["oai_settings"]["temp_openai"], 0.65)
            self.assertEqual(after["oai_settings"]["openai_max_tokens"], 2048)
            self.assertNotIn("extensions", after["oai_settings"])
            self.assertEqual(after["power_user"]["theme"], "User Custom Theme")
            self.assertIs(after["power_user"]["auto_connect"], True)
            self.assertTrue((user_dir / "extensions/JS-Slash-Runner/manifest.json").is_file())
            self.assertTrue((user_dir / "extensions/ST-Prompt-Template/manifest.json").is_file())
            self.assertTrue((user_dir / "extensions/advanced-preset/manifest.json").is_file())
            self.assertTrue((user_dir / "OpenAI Settings/AP · Petals Preset.json").is_file())

    def test_port_conflict_aborts_without_killing_unknown_listener(self):
        mod = load_template_module()
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", 0))
        sock.listen(5)
        occupied_port = sock.getsockname()[1]
        try:
            with self.assertRaises(mod.PortConflictError) as ctx:
                mod.check_port_available(occupied_port)
            self.assertIn(str(occupied_port), str(ctx.exception))

            # Listener must still accept connections (was never killed)
            probe = socket.create_connection(("127.0.0.1", occupied_port), timeout=2)
            probe.close()
        finally:
            sock.close()

    def test_verify_offline_bundle_checks_version_and_zero_mod_boundary(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            clean = Path(tmp) / "vanilla-st"
            clean.mkdir()
            (clean / "package.json").write_text(json.dumps({"name": "sillytavern", "version": "1.20.1"}), encoding="utf-8")
            (clean / "server.js").write_text("// official\n", encoding="utf-8")
            info = mod.verify_offline_bundle(clean, expected_version="1.20.1", check_zero_mod=True)
            self.assertEqual(info["version"], "1.20.1")
            self.assertTrue(info["zeroMod"])

            # Wrong version fails
            wrong = Path(tmp) / "wrong-ver"
            wrong.mkdir()
            (wrong / "package.json").write_text(json.dumps({"name": "sillytavern", "version": "1.18.0"}), encoding="utf-8")
            (wrong / "server.js").write_text("// old\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "1.20.1"):
                mod.verify_offline_bundle(wrong, expected_version="1.20.1", check_zero_mod=True)

            # Forked directory with Nora mod markers fails zero-mod check
            forked = Path(tmp) / "forked-st"
            (forked / "src/nora-world-core").mkdir(parents=True)
            (forked / "package.json").write_text(json.dumps({"name": "sillytavern", "version": "1.20.1"}), encoding="utf-8")
            (forked / "server.js").write_text("// forked\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "魔改|零魔改|fork"):
                mod.verify_offline_bundle(forked, expected_version="1.20.1", check_zero_mod=True)

    def test_seed_default_assets_fills_missing_backgrounds_and_avatar_without_sample_cards(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            st_src = root / "st-1.20.1"
            content = st_src / "default/content"
            (content / "backgrounds").mkdir(parents=True)
            (content / "backgrounds/__transparent.png").write_bytes(b"png-transparent-default")
            (content / "backgrounds/beach.jpg").write_bytes(b"jpg-beach-default")
            (content / "user-default.png").write_bytes(b"png-user-default")
            (content / "default_Seraphina.png").write_bytes(b"png-sample-card-must-not-copy")

            user_dir = root / "vanilla-data/default-user"
            (user_dir / "backgrounds").mkdir(parents=True)
            (user_dir / "backgrounds/beach.jpg").write_bytes(b"user-custom-beach")

            res = mod.seed_default_assets(st_src, user_dir)
            self.assertEqual(res["backgroundsAdded"], 1)
            self.assertIs(res["userAvatarAdded"], True)
            self.assertEqual((user_dir / "backgrounds/__transparent.png").read_bytes(), b"png-transparent-default")
            self.assertEqual((user_dir / "backgrounds/beach.jpg").read_bytes(), b"user-custom-beach")
            self.assertEqual((user_dir / "User Avatars/user-default.png").read_bytes(), b"png-user-default")
            self.assertFalse((user_dir / "characters/default_Seraphina.png").exists())

            # Second run is a clean idempotent no-op
            res2 = mod.seed_default_assets(st_src, user_dir)
            self.assertEqual(res2, {"backgroundsAdded": 0, "userAvatarAdded": False})

    def test_sync_vanilla_st_config_defaults_enables_fast_load_and_preserves_custom_keys(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            cfg_path = root / "config.yaml"
            cfg_path.write_text(
                yaml.safe_dump({
                    "port": 8000,
                    "customUserFlag": "keep-me",
                    "performance": {"lazyLoadCharacters": False, "memoryCacheCapacity": "200mb"},
                    "browserLaunch": {"enabled": True},
                }, sort_keys=False),
                encoding="utf-8",
            )
            merged = mod.sync_vanilla_st_config_defaults(cfg_path, data_root, port=8000)
            self.assertEqual(merged["customUserFlag"], "keep-me")
            self.assertIs(merged["performance"]["lazyLoadCharacters"], True)
            self.assertIs(merged["performance"]["requestCompression"]["enabled"], True)
            self.assertIs(merged["performance"]["useDiskCache"], True)
            self.assertEqual(merged["performance"]["memoryCacheCapacity"], "200mb")
            self.assertIs(merged["browserLaunch"]["enabled"], False)
            self.assertIs(merged["extensions"]["autoUpdate"], False)
            self.assertIs(merged["enableServerPlugins"], False)

    def test_sync_vanilla_st_config_defaults_migrates_legacy_private_address_whitelist_enabled(self):
        """US-001 (v3.1.0): upgrading 1.19.1 config.yaml removes privateAddressWhitelist.enabled,
        sets mode='auto', preserves custom allowedRanges, and supplements forwardedHeaders/uploads/sessionTimeout."""
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            cfg_path = root / "config.yaml"
            cfg_path.write_text(
                yaml.safe_dump({
                    "port": 8000,
                    "privateAddressWhitelist": {
                        "enabled": False,
                        "allowedRanges": ["127.0.0.0/8", "192.168.1.0/24"],
                    },
                }, sort_keys=False),
                encoding="utf-8",
            )
            merged = mod.sync_vanilla_st_config_defaults(cfg_path, data_root, port=8000)
            paw = merged["privateAddressWhitelist"]
            self.assertNotIn("enabled", paw)
            self.assertEqual(paw["mode"], "auto")
            self.assertEqual(paw["allowedRanges"], ["127.0.0.0/8", "192.168.1.0/24"])
            self.assertIs(paw["allowUnresolvedHosts"], False)
            self.assertEqual(paw["log"], {"blockedRequests": True, "allowedRequests": False})
            self.assertEqual(
                merged["forwardedHeaders"],
                {"requireTrustedProxy": True, "trustedProxies": ["::1", "127.0.0.1"]},
            )
            self.assertEqual(merged["uploads"], {"maxFileSizeMb": 500})
            self.assertEqual(merged["sessionTimeout"], -1)

            # Re-read from disk to confirm atomic write persisted cleanly
            on_disk = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            self.assertNotIn("enabled", on_disk["privateAddressWhitelist"])
            self.assertEqual(on_disk["privateAddressWhitelist"]["mode"], "auto")
            self.assertEqual(on_disk["privateAddressWhitelist"]["allowedRanges"], ["127.0.0.0/8", "192.168.1.0/24"])

            # Existing explicit 1.20.1 mode customization is preserved untouched
            custom_cfg = root / "custom-config.yaml"
            custom_cfg.write_text(
                yaml.safe_dump({
                    "port": 8000,
                    "privateAddressWhitelist": {
                        "mode": True,
                        "allowedRanges": ["10.0.0.0/8"],
                    },
                    "uploads": {"maxFileSizeMb": 250},
                    "sessionTimeout": 3600,
                }, sort_keys=False),
                encoding="utf-8",
            )
            merged_custom = mod.sync_vanilla_st_config_defaults(custom_cfg, data_root, port=8000)
            self.assertIs(merged_custom["privateAddressWhitelist"]["mode"], True)
            self.assertEqual(merged_custom["privateAddressWhitelist"]["allowedRanges"], ["10.0.0.0/8"])
            self.assertEqual(merged_custom["uploads"]["maxFileSizeMb"], 250)
            self.assertEqual(merged_custom["sessionTimeout"], 3600)

    def test_build_vanilla_st_launch_command_uses_edge_proxy_and_preserves_server_js_discovery(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            st_root = root / "apps/sillytavern-vanilla"
            st_root.mkdir(parents=True)
            cfg = root / "tavern-state/vanilla-st-runtime/config.yaml"
            data = root / "tavern-state/vanilla-st"

            # Without proxy installed, falls back directly to server.js
            direct = mod.build_vanilla_st_launch_command(root, st_root, cfg, data, 8000, node_bin="/usr/bin/node")
            self.assertEqual(direct[0], "/usr/bin/node")
            self.assertEqual(direct[1], str(st_root / "server.js"))
            self.assertIn("--configPath", direct)

            # With st-edge-proxy.mjs installed, wraps server.js while keeping server.js in argv for service discovery
            proxy = root / "apps/tavern-ops/scripts/st-edge-proxy.mjs"
            proxy.parent.mkdir(parents=True, exist_ok=True)
            proxy.write_text("// proxy\n", encoding="utf-8")
            wrapped = mod.build_vanilla_st_launch_command(root, st_root, cfg, data, 8000, node_bin="/usr/bin/node")
            self.assertEqual(wrapped[0], "/usr/bin/node")
            self.assertEqual(wrapped[1], str(proxy))
            self.assertIn("--st-entry", wrapped)
            self.assertIn(str(st_root / "server.js"), wrapped)
            joined = " ".join(wrapped)
            self.assertIn("server.js", joined)
            self.assertIn("sillytavern-vanilla", joined)

    def test_bundled_vanilla_js_slash_runner_has_no_legacy_nora_module_imports(self):
        mod = load_template_module()
        manifest = mod.load_manifest()
        entries = {item["id"]: item for item in manifest["extensions"]}
        self.assertIn("JS-Slash-Runner", entries)
        src_rel = entries["JS-Slash-Runner"]["sourceRelPath"]
        ext_dir = ROOT / src_rel
        self.assertTrue((ext_dir / "manifest.json").is_file())
        ext_mf = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertTrue((ext_dir / ext_mf["js"]).is_file())
        self.assertFalse(mod._has_legacy_nora_module_import(ext_dir))

    def test_incremental_provision_repairs_legacy_nora_module_extension_only(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            user_dir = data_root / "default-user"
            # Broken 1.x copy of JS-Slash-Runner containing nora-module import
            broken_ext = user_dir / "extensions/JS-Slash-Runner"
            (broken_ext / "dist").mkdir(parents=True)
            (broken_ext / "manifest.json").write_text(json.dumps({"display_name": "酒馆助手", "js": "dist/index.js"}), encoding="utf-8")
            (broken_ext / "dist/index.js").write_text("import { x } from 'nora-module/scripts/nora-worlds/world-preset-extensions.js';\n", encoding="utf-8")
            # Healthy customized ST-Prompt-Template must NOT be overwritten
            custom_ext = user_dir / "extensions/ST-Prompt-Template"
            (custom_ext / "dist").mkdir(parents=True)
            (custom_ext / "manifest.json").write_text(json.dumps({"display_name": "Custom", "js": "dist/index.js"}), encoding="utf-8")
            (custom_ext / "dist/index.js").write_text("// user-custom-vanilla\n", encoding="utf-8")

            src = root / "src"
            for rel, body in (
                ("app/native-extensions/JS-Slash-Runner-vanilla", "import { delay } from '../../../../../scripts/utils.js';\n"),
                ("app/native-extensions/ST-Prompt-Template", "// shipped\n"),
                ("app/native-extensions/advanced-preset", "// shipped-ap\n"),
                ("app/native-extensions/nora-story-ledger", "// shipped-ledger\n"),
            ):
                (src / rel / "dist").mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text(json.dumps({"display_name": Path(rel).name, "js": "dist/index.js"}), encoding="utf-8")
                (src / rel / "dist/index.js").write_text(body, encoding="utf-8")

            report = mod.provision_vanilla_st_data(
                data_root,
                source_root=src,
                port=8000,
                config_path=root / "config.yaml",
                existing_mode="incremental",
            )
            self.assertIn("JS-Slash-Runner", report["repairedExtensions"])
            self.assertIn("ST-Prompt-Template", report["skippedExtensions"])
            self.assertNotIn("nora-module/", (broken_ext / "dist/index.js").read_text(encoding="utf-8"))
            self.assertEqual((custom_ext / "dist/index.js").read_text(encoding="utf-8"), "// user-custom-vanilla\n")

    def test_bundled_js_slash_runner_is_4_13_2_with_deferred_json_editor(self):
        mod = load_template_module()
        manifest = mod.load_manifest()
        entries = {item["id"]: item for item in manifest["extensions"]}
        ext_dir = ROOT / entries["JS-Slash-Runner"]["sourceRelPath"]
        ext_mf = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(ext_mf["version"], "4.13.2")
        self.assertEqual(ext_mf["js"], "dist/index.vanilla.js")
        self.assertIs(ext_mf["auto_update"], False)
        for loc in ("en", "en-us", "en-gb", "en-ca", "en-au"):
            self.assertEqual(ext_mf.get("i18n", {}).get(loc), "i18n/en.json")

        bundle_text = (ext_dir / ext_mf["js"]).read_text(encoding="utf-8")
        self.assertIn("../deferred-json-editor.js", bundle_text)
        self.assertNotIn("../lib/jsoneditor.js", bundle_text)
        self.assertIn("worldbooks", bundle_text)

    def test_incremental_provision_auto_upgrades_bundled_extensions_respecting_git_clones_and_incremental_sources(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # Build source_root with JS-Slash-Runner 4.13.2 and other baseline extensions
            # Intentionally omit ST-Prompt-Template in src to simulate incremental update bundle
            src = root / "src"
            for rel, ver, body in (
                ("app/native-extensions/JS-Slash-Runner-vanilla", "4.13.2", "// jsr-4.13.2-upgraded\n"),
                ("app/native-extensions/advanced-preset", "1.13.0", "// ap-1.13.0\n"),
                ("app/native-extensions/nora-story-ledger", "1.0.0", "// ledger-1.0.0\n"),
            ):
                (src / rel / "dist").mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text(
                    json.dumps({"display_name": Path(rel).name, "version": ver, "js": "dist/index.vanilla.js"}),
                    encoding="utf-8",
                )
                (src / rel / "dist/index.vanilla.js").write_text(body, encoding="utf-8")

            # Case 1 & 3: Existing 4.11.2 JS-Slash-Runner (no .git) auto-upgrades to 4.13.2;
            # existing ST-Prompt-Template whose src_dir is omitted in incremental bundle is safely skipped.
            data_root_1 = root / "vanilla-data-upgrade"
            user_dir_1 = data_root_1 / "default-user"
            old_jsr = user_dir_1 / "extensions/JS-Slash-Runner"
            (old_jsr / "dist").mkdir(parents=True)
            (old_jsr / "manifest.json").write_text(
                json.dumps({"display_name": "酒馆助手", "version": "4.11.2", "js": "dist/index.vanilla.js"}),
                encoding="utf-8",
            )
            (old_jsr / "dist/index.vanilla.js").write_text("// jsr-4.11.2-old\n", encoding="utf-8")

            old_pt = user_dir_1 / "extensions/ST-Prompt-Template"
            (old_pt / "dist").mkdir(parents=True)
            (old_pt / "manifest.json").write_text(
                json.dumps({"display_name": "提示词模板", "version": "1.16.3.0", "js": "dist/index.js"}),
                encoding="utf-8",
            )
            (old_pt / "dist/index.js").write_text("// pt-preserved\n", encoding="utf-8")

            report_1 = mod.provision_vanilla_st_data(
                data_root_1,
                source_root=src,
                port=8000,
                config_path=root / "config1.yaml",
                existing_mode="incremental",
            )
            self.assertIn("JS-Slash-Runner", report_1.get("upgradedExtensions", []))
            self.assertNotIn("JS-Slash-Runner", report_1["skippedExtensions"])
            upgraded_mf = json.loads((old_jsr / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(upgraded_mf["version"], "4.13.2")
            self.assertEqual((old_jsr / "dist/index.vanilla.js").read_text(encoding="utf-8"), "// jsr-4.13.2-upgraded\n")
            self.assertIn("ST-Prompt-Template", report_1["skippedExtensions"])
            self.assertEqual((old_pt / "dist/index.js").read_text(encoding="utf-8"), "// pt-preserved\n")

            # Case 2: User-managed git clone (.git directory present) must NOT be overwritten
            data_root_2 = root / "vanilla-data-git"
            user_dir_2 = data_root_2 / "default-user"
            git_jsr = user_dir_2 / "extensions/JS-Slash-Runner"
            (git_jsr / "dist").mkdir(parents=True)
            (git_jsr / ".git").mkdir(parents=True)
            (git_jsr / "manifest.json").write_text(
                json.dumps({"display_name": "酒馆助手", "version": "4.11.2", "js": "dist/index.js"}),
                encoding="utf-8",
            )
            (git_jsr / "dist/index.js").write_text("// user-git-clone-untouched\n", encoding="utf-8")

            # Ensure ST-Prompt-Template exists in user_dir_2 so missing incremental src skips cleanly
            (user_dir_2 / "extensions/ST-Prompt-Template").mkdir(parents=True)
            (user_dir_2 / "extensions/ST-Prompt-Template/manifest.json").write_text(
                json.dumps({"display_name": "PT", "version": "1.16.3.0", "js": "dist/index.js"}),
                encoding="utf-8",
            )

            report_2 = mod.provision_vanilla_st_data(
                data_root_2,
                source_root=src,
                port=8000,
                config_path=root / "config2.yaml",
                existing_mode="incremental",
            )
            self.assertIn("JS-Slash-Runner", report_2["skippedExtensions"])
            self.assertNotIn("JS-Slash-Runner", report_2.get("upgradedExtensions", []))
            self.assertEqual((git_jsr / "dist/index.js").read_text(encoding="utf-8"), "// user-git-clone-untouched\n")

    def test_js_slash_runner_defaults_enable_frontend_render_so_settings_template_stays_lean(self):
        """Evidence check: JS-Slash-Runner-vanilla enables render/script defaults natively."""
        mod = load_template_module()
        manifest = mod.load_manifest()
        entries = {item["id"]: item for item in manifest["extensions"]}
        ext_dir = ROOT / entries["JS-Slash-Runner"]["sourceRelPath"]
        ext_mf = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        bundle_text = (ext_dir / ext_mf["js"]).read_text(encoding="utf-8")

        # Upstream JS-Slash-Runner 4.13.2 schema defaults tavern_helper.render.enabled = true (!0),
        # collapse_code_block = 'frontend_only', and script.enabled.global = true (!0) when absent.
        self.assertIn("`tavern_helper`", bundle_text)
        self.assertRegex(
            bundle_text,
            r"render:[A-Za-z0-9_$]+\(\{enabled:[A-Za-z0-9_$]+\(\)\.default\(!0\),collapse_code_block:[A-Za-z0-9_$]+\.default\(`frontend_only`\)",
        )
        self.assertRegex(
            bundle_text,
            r"script:[A-Za-z0-9_$]+\(\{enabled:[A-Za-z0-9_$]+\(\{global:[A-Za-z0-9_$]+\(\)\.default\(!0\)",
        )

        # v3.0.1 US-002: template explicitly sets safe heavy-frontend render defaults
        # (use_blob_url=true, depth=3) while keeping script defaults lean (relying on upstream script.enabled.global=true).
        template_path = mod._template_path(manifest["settingsTemplateFile"])
        template_settings = json.loads(template_path.read_text(encoding="utf-8"))
        tpl_th = template_settings.get("extension_settings", {}).get("tavern_helper")
        self.assertIsInstance(tpl_th, dict)
        self.assertNotIn("script", tpl_th)
        self.assertEqual(
            tpl_th.get("render"),
            {
                "enabled": True,
                "collapse_code_block": "frontend_only",
                "allow_streaming": False,
                "use_blob_url": True,
                "use_cleanup_protector": False,
                "optimize_hljs": True,
                "depth": 3,
                "depth_ignore_hidden": False,
            },
        )

    @staticmethod
    def _resolve_vanilla_st_archive() -> Path:
        env_archive = os.environ.get("NORA_VANILLA_ST_ARCHIVE")
        if env_archive:
            candidate = Path(env_archive).expanduser().resolve()
            if candidate.is_file():
                return candidate
        cache_dir = Path(os.environ.get("NORA_VANILLA_ST_CACHE") or (ROOT / ".cache/vanilla-st")).expanduser().resolve()
        candidate = cache_dir / "nora-vanilla-st-1.20.1.tar.gz"
        if candidate.is_file():
            return candidate
        fallback = ROOT / ".cache/vanilla-st/nora-vanilla-st-1.20.1.tar.gz"
        if fallback.is_file():
            return fallback
        raise FileNotFoundError(
            f"Locked vanilla ST archive not found at {candidate} (set NORA_VANILLA_ST_CACHE or NORA_VANILLA_ST_ARCHIVE)"
        )

    @classmethod
    def _extract_upstream_content_tree(cls, dest_root: Path) -> Path:
        archive = cls._resolve_vanilla_st_archive()
        with tarfile.open(archive, "r:gz") as tf:
            top_prefix = None
            selected = []
            for member in tf.getmembers():
                parts = Path(member.name).parts
                if not parts:
                    continue
                if top_prefix is None:
                    top_prefix = parts[0]
                rel = "/".join(parts[1:])
                if rel in ("package.json", "server.js") or rel == "default/content" or rel.startswith("default/content/"):
                    selected.append(member)
            if not top_prefix:
                raise RuntimeError(f"Empty vanilla ST archive: {archive}")
            try:
                tf.extractall(dest_root, members=selected, filter="data")
            except TypeError:
                tf.extractall(dest_root, members=selected)
        return dest_root / top_prefix

    def test_us001_locked_archive_full_non_demo_assets_and_settings_baseline(self):
        """US-001: reconcile 100% of 16 non-demo types (165 files), standard dirs, and settings baseline against locked ST 1.20.1."""
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            st_src = self._extract_upstream_content_tree(root / "upstream")
            index_items = json.loads((st_src / "default/content/index.json").read_text(encoding="utf-8"))
            self.assertEqual(len(index_items), 169)

            # Seed fake extension sources
            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            data_root = root / "vanilla-data"
            report = mod.provision_vanilla_st_data(
                data_root,
                source_root=src,
                st_source_dir=st_src,
                port=8000,
                config_path=root / "config.yaml",
            )
            self.assertTrue(report["ok"])
            user_dir = data_root / "default-user"

            # 1. All required ST 1.20.1 standard user directories exist
            required_dirs = (
                "characters",
                "chats",
                "worlds",
                "User Avatars",
                "backgrounds",
                "OpenAI Settings",
                "NovelAI Settings",
                "KoboldAI Settings",
                "TextGen Settings",
                "themes",
                "extensions",
                "instruct",
                "context",
                "sysprompt",
                "reasoning",
                "backups",
                "QuickReplies",
                "movingUI",
                "groups",
                "group chats",
                "assets",
                "vectors",
                "user",
                "user/images",
                "user/files",
                "user/workflows",
            )
            for rel_dir in required_dirs:
                self.assertIn(rel_dir, mod.STANDARD_USER_DIRECTORIES)
                self.assertTrue((user_dir / rel_dir).is_dir(), f"Missing standard user dir: {rel_dir}")

            # 2. Exact 1:1 reconciliation against default/content/index.json (excluding 4 demo/settings types)
            excluded_types = {"character", "sprites", "world", "settings"}
            user_type_map = {
                "background": "backgrounds",
                "avatar": "User Avatars",
                "theme": "themes",
                "workflow": "user/workflows",
                "kobold_preset": "KoboldAI Settings",
                "openai_preset": "OpenAI Settings",
                "novel_preset": "NovelAI Settings",
                "textgen_preset": "TextGen Settings",
                "instruct": "instruct",
                "context": "context",
                "moving_ui": "movingUI",
                "quick_replies": "QuickReplies",
                "sysprompt": "sysprompt",
                "reasoning": "reasoning",
            }
            global_type_map = {
                "error_page": "_errors",
                "stylesheet": "_css",
            }
            reconciled_count = 0
            reconciled_types = set()
            for entry in index_items:
                ctype = entry["type"]
                rel_fn = entry["filename"]
                if ctype in excluded_types:
                    continue
                reconciled_types.add(ctype)
                src_file = st_src / "default/content" / rel_fn
                if ctype in user_type_map:
                    dst_file = user_dir / user_type_map[ctype] / Path(rel_fn).name
                elif ctype in global_type_map:
                    dst_file = data_root / global_type_map[ctype] / Path(rel_fn).name
                else:
                    self.fail(f"Unexpected index.json type: {ctype}")
                self.assertTrue(dst_file.is_file(), f"Missing seeded official asset ({ctype}): {dst_file}")
                self.assertFalse(dst_file.is_symlink(), f"Seeded asset must not be a symlink: {dst_file}")
                self.assertEqual(dst_file.read_bytes(), src_file.read_bytes(), f"Content mismatch for {rel_fn}")
                reconciled_count += 1

            self.assertEqual(len(reconciled_types), 16)
            self.assertEqual(reconciled_count, 165)
            self.assertEqual(report["seededAssets"]["filesAdded"], 165)

            # Spot-check key official files explicitly referenced by US-001 + bundled Petals carrier
            self.assertTrue((user_dir / "OpenAI Settings/Default.json").is_file())
            self.assertTrue((user_dir / "OpenAI Settings/AP · Petals Preset.json").is_file())
            self.assertTrue((user_dir / "reasoning/DeepSeek.json").is_file())
            self.assertTrue((user_dir / "themes/Dark Lite.json").is_file())
            self.assertTrue((user_dir / "QuickReplies/Default.json").is_file())
            self.assertTrue((user_dir / "movingUI/Default.json").is_file())
            self.assertTrue((data_root / "_errors/unauthorized.html").is_file())
            self.assertTrue((data_root / "_css/user.css").is_file())

            # 3. Zero English demo character cards, sprites, or worlds copied
            self.assertEqual(list((user_dir / "characters").iterdir()), [])
            self.assertEqual(list((user_dir / "worlds").iterdir()), [])

            # 4. Blank fresh install activates AP · Petals Preset (deepseek-tool + assumeToolSupport: true),
            #    while preserving Default.json and upstream bias_presets / background defaults
            settings = json.loads((user_dir / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(settings["power_user"]["theme"], "Nora Mobile Comfort")
            self.assertIs(settings["power_user"]["auto_connect"], True)
            self.assertIs(settings["power_user"]["custom_css_enabled"], True)
            self.assertIs(settings["extension_settings"]["autoConnect"], False)

            bg = settings.get("background")
            self.assertIsInstance(bg, dict)
            self.assertEqual(bg.get("name"), "__transparent.png")
            self.assertEqual(bg.get("fitting"), "classic")

            oai = settings["oai_settings"]
            self.assertEqual(oai["preset_settings_openai"], "AP · Petals Preset")
            self.assertEqual(
                oai["extensions"]["advanced_preset"],
                {"presetId": "petals", "version": "7.13.0", "hash": "bdc3402ddededa80"},
            )
            self.assertEqual(oai["openai_max_context"], 1000000)
            self.assertEqual(oai["openai_max_tokens"], 16384)
            self.assertIs(oai["function_calling"], True)
            self.assertIs(oai["show_thoughts"], False)
            self.assertEqual(oai["reasoning_effort"], "auto")

            petals_carrier = json.loads((user_dir / "OpenAI Settings/AP · Petals Preset.json").read_text(encoding="utf-8"))
            upstream_settings = json.loads(
                (st_src / "default/content/settings.json").read_text(encoding="utf-8")
            )
            self.assertEqual(len(oai.get("prompts", [])), 23)
            self.assertEqual(oai["prompts"], petals_carrier["prompts"])
            self.assertEqual(oai.get("prompt_order"), petals_carrier["prompt_order"])
            self.assertEqual(oai.get("bias_preset_selected"), "Default (none)")
            self.assertIn("Default (none)", oai.get("bias_presets", {}))
            self.assertIn("Anti-bond", oai.get("bias_presets", {}))
            self.assertEqual(
                oai["bias_presets"]["Anti-bond"],
                upstream_settings["oai_settings"]["bias_presets"]["Anti-bond"],
            )
            ap_state = settings["extension_settings"]["advancedPreset"]
            self.assertEqual(
                ap_state["presets"]["petals"]["active"],
                {
                    "ref": {"kind": "recommended", "id": "deepseek-tool"},
                    "diff": {"connection": {"assumeToolSupport": True}},
                },
            )

    def test_us001_incremental_rerun_preserves_user_modified_official_files_byte_for_byte(self):
        """US-001: existing user-modified Default.json / Dark Lite.json / user.css must never be overwritten on upgrade."""
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            st_src = self._extract_upstream_content_tree(root / "upstream")
            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            data_root = root / "vanilla-data"
            user_dir = data_root / "default-user"
            # Pre-seed user-customized versions of 3 official files before incremental upgrade
            custom_default = user_dir / "OpenAI Settings/Default.json"
            custom_theme = user_dir / "themes/Dark Lite.json"
            custom_css = data_root / "_css/user.css"
            custom_default.parent.mkdir(parents=True, exist_ok=True)
            custom_theme.parent.mkdir(parents=True, exist_ok=True)
            custom_css.parent.mkdir(parents=True, exist_ok=True)
            custom_default.write_text('{"temperature": 0.77, "custom_marker": "user-owned"}\n', encoding="utf-8")
            custom_theme.write_text('{"name": "Dark Lite", "main_text_color": "rgba(1,2,3,1)"}\n', encoding="utf-8")
            custom_css.write_text("/* user-owned global css */\n", encoding="utf-8")

            hashes_before = {
                p: hashlib.sha256(p.read_bytes()).hexdigest()
                for p in (custom_default, custom_theme, custom_css)
            }

            # Pre-seed a legacy beta.18 minimal settings.json with user customizations
            legacy_settings = {
                "username": "CustomUser",
                "main_api": "openai",
                "power_user": {"theme": "Dark Lite", "auto_connect": False},
                "oai_settings": {
                    "preset_settings_openai": "Default",
                    "chat_completion_source": "custom",
                    "custom_url": "https://my-proxy.example/v1",
                    "openai_max_context": 65536,
                    "temp_openai": 0.72,
                },
            }
            (user_dir / "settings.json").write_text(json.dumps(legacy_settings), encoding="utf-8")

            report = mod.provision_vanilla_st_data(
                data_root,
                source_root=src,
                st_source_dir=st_src,
                port=8000,
                config_path=root / "config.yaml",
                existing_mode="incremental",
            )
            self.assertTrue(report["ok"])
            # 165 - 3 pre-existing files = 162 newly supplemented files
            self.assertEqual(report["seededAssets"]["filesAdded"], 162)
            for p, expected_hash in hashes_before.items():
                self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), expected_hash)
            # Missing official files were supplemented
            self.assertTrue((user_dir / "reasoning/DeepSeek.json").is_file())
            self.assertTrue((user_dir / "QuickReplies/Default.json").is_file())
            self.assertTrue((data_root / "_errors/unauthorized.html").is_file())
            # Legacy settings supplemented with 12-block upstream prompts/background while keeping user overrides
            # and NEVER switching veteran user's active preset to AP · Petals Preset or injecting advanced_preset
            upgraded_settings = json.loads((user_dir / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(upgraded_settings["username"], "CustomUser")
            self.assertEqual(upgraded_settings["power_user"]["theme"], "Dark Lite")
            self.assertIs(upgraded_settings["power_user"]["auto_connect"], False)
            self.assertEqual(upgraded_settings["oai_settings"]["preset_settings_openai"], "Default")
            self.assertNotIn("extensions", upgraded_settings["oai_settings"])
            self.assertEqual(upgraded_settings["oai_settings"]["custom_url"], "https://my-proxy.example/v1")
            self.assertEqual(upgraded_settings["oai_settings"]["openai_max_context"], 65536)
            self.assertEqual(upgraded_settings["oai_settings"]["temp_openai"], 0.72)
            self.assertEqual(len(upgraded_settings["oai_settings"]["prompts"]), 12)
            self.assertEqual(upgraded_settings["background"]["name"], "__transparent.png")
            self.assertTrue((user_dir / "extensions/advanced-preset/manifest.json").is_file())
            self.assertTrue((user_dir / "OpenAI Settings/AP · Petals Preset.json").is_file())

            # Second incremental run adds 0 files
            report2 = mod.provision_vanilla_st_data(
                data_root,
                source_root=src,
                st_source_dir=st_src,
                port=8000,
                config_path=root / "config.yaml",
                existing_mode="incremental",
            )
            self.assertEqual(report2["seededAssets"]["filesAdded"], 0)
            for p, expected_hash in hashes_before.items():
                self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), expected_hash)

    def test_us001_seed_default_assets_rejects_symlinks_and_path_traversal(self):
        """US-001 security: index.json entries pointing to symlinks or escaping default/content must be rejected."""
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            secret = root / "outside-secret.txt"
            secret.write_text("SECRET_DO_NOT_COPY", encoding="utf-8")

            # Case 1: path traversal in index.json
            st_escape = root / "st-escape"
            (st_escape / "default/content").mkdir(parents=True)
            (st_escape / "default/content/index.json").write_text(
                json.dumps([{"filename": "../../outside-secret.txt", "type": "theme"}]),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(RuntimeError, "escape|unsafe|traversal|逃逸|非法"):
                mod.seed_default_assets(st_escape, root / "data1/default-user")

            # Case 2: symlinked source file in default/content
            st_symlink = root / "st-symlink"
            (st_symlink / "default/content/themes").mkdir(parents=True)
            link_src = st_symlink / "default/content/themes/Evil.json"
            os.symlink(secret, link_src)
            (st_symlink / "default/content/index.json").write_text(
                json.dumps([{"filename": "themes/Evil.json", "type": "theme"}]),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(RuntimeError, "symlink|软链"):
                mod.seed_default_assets(st_symlink, root / "data2/default-user")

            # Case 3: symlinked target directory must be rejected
            st_clean = root / "st-clean"
            (st_clean / "default/content/themes").mkdir(parents=True)
            (st_clean / "default/content/themes/Dark Lite.json").write_text('{"name":"Dark Lite"}', encoding="utf-8")
            (st_clean / "default/content/index.json").write_text(
                json.dumps([{"filename": "themes/Dark Lite.json", "type": "theme"}]),
                encoding="utf-8",
            )
            outside_dir = root / "outside-dir"
            outside_dir.mkdir()
            data3_user = root / "data3/default-user"
            data3_user.mkdir(parents=True)
            os.symlink(outside_dir, data3_user / "themes")
            with self.assertRaisesRegex(RuntimeError, "symlink|软链"):
                mod.seed_default_assets(st_clean, data3_user)
            self.assertFalse((outside_dir / "Dark Lite.json").exists())

            # Case 4: dangling symlink at destination file is never overwritten or followed
            data4_user = root / "data4/default-user"
            (data4_user / "themes").mkdir(parents=True)
            dangling_target = root / "never-create-me.json"
            os.symlink(dangling_target, data4_user / "themes/Dark Lite.json")
            res4 = mod.seed_default_assets(st_clean, data4_user)
            self.assertEqual(res4["filesAdded"], 0)
            self.assertTrue((data4_user / "themes/Dark Lite.json").is_symlink())
            self.assertFalse(dangling_target.exists())

    def test_us002_bundled_advanced_preset_artifact_and_petals_carrier_integrity(self):
        """US-002: bundled advanced-preset has clean runtime-only artifacts (auto_update:false) and 1:1 Petals carrier."""
        mod = load_template_module()
        manifest = mod.load_manifest()
        entries = {item["id"]: item for item in manifest["extensions"]}
        self.assertIn("advanced-preset", entries)
        ext_dir = ROOT / entries["advanced-preset"]["sourceRelPath"]
        self.assertTrue(ext_dir.is_dir(), f"Missing bundled advanced-preset at {ext_dir}")

        required_files = (
            "manifest.json",
            "LICENSE",
            "README.md",
            "dist/build.json",
            "dist/index.js",
            "dist/style.css",
            "dist/presets/index.json",
            "dist/presets/petals.apreset.json",
        )
        for rel in required_files:
            self.assertTrue((ext_dir / rel).is_file(), f"Missing runtime artifact: {rel}")
        for forbidden in (".git", "src", "packages", "e2e", "node_modules", "test"):
            self.assertFalse((ext_dir / forbidden).exists(), f"Forbidden dev artifact in bundle: {forbidden}")

        ext_mf = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(ext_mf["version"], "1.13.0")
        self.assertIs(ext_mf["auto_update"], False)

        petals = json.loads((ext_dir / "dist/presets/petals.apreset.json").read_text(encoding="utf-8"))
        self.assertEqual(petals["id"], "petals")
        self.assertEqual(petals["version"], "7.13.0")
        self.assertEqual(petals["hash"], "bdc3402ddededa80")

        carrier_path = mod._template_path(manifest["defaultPreset"]["templateFile"])
        carrier = json.loads(carrier_path.read_text(encoding="utf-8"))
        self.assertEqual(
            carrier["extensions"]["advanced_preset"],
            {"presetId": "petals", "version": petals["version"], "hash": petals["hash"]},
        )
        self.assertEqual(carrier["prompts"], petals["carrier"]["prompts"])
        self.assertEqual(
            carrier["prompt_order"],
            [
                {"character_id": 100000, "order": petals["carrier"]["prompt_order"]},
                {"character_id": 100001, "order": petals["carrier"]["prompt_order"]},
            ],
        )
        self.assertEqual(carrier["reasoning_effort"], "auto")
        self.assertIs(carrier["show_thoughts"], False)
        self.assertIs(carrier["function_calling"], True)

    def test_beta20_audit_context_tts_and_hide_legacy_main_api_selector(self):
        """Beta.20 strict audit polish: Default context, System TTS (disabled), hide legacy #main-API-selector-block, zero overwrite on veteran custom_css."""
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            st_src = self._extract_upstream_content_tree(root / "upstream")
            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            # 1. Fresh blank install checks
            fresh_data = root / "fresh-data"
            report = mod.provision_vanilla_st_data(
                fresh_data,
                source_root=src,
                st_source_dir=st_src,
                port=8000,
                config_path=root / "fresh-config.yaml",
            )
            self.assertTrue(report["ok"])
            fresh_user = fresh_data / "default-user"
            settings = json.loads((fresh_user / "settings.json").read_text(encoding="utf-8"))

            upstream_ctx = json.loads(
                (st_src / "default/content/presets/context/Default.json").read_text(encoding="utf-8")
            )
            ctx = settings["power_user"].get("context")
            self.assertIsInstance(ctx, dict)
            self.assertEqual(ctx.get("preset"), "Default")
            self.assertIn("{{wiBefore}}", ctx.get("story_string", ""))
            self.assertIn("{{wiAfter}}", ctx.get("story_string", ""))
            for key, expected_val in upstream_ctx.items():
                if key == "name":
                    continue
                self.assertEqual(ctx.get(key), expected_val, f"power_user.context.{key} must match upstream Default.json 1:1")

            self.assertEqual(
                settings["extension_settings"].get("tts"),
                {"ttsEnabled": False, "currentProvider": "System"},
            )
            hide_rule = "#main-API-selector-block { display: none !important; }"
            self.assertIn(hide_rule, settings["power_user"].get("custom_css", ""))

            theme_data = json.loads((fresh_user / "themes/Nora Mobile Comfort.json").read_text(encoding="utf-8"))
            self.assertIn(hide_rule, theme_data.get("custom_css", ""))

            # 2. Veteran incremental upgrade must NEVER overwrite existing custom_css or theme file
            vet_data = root / "veteran-data"
            vet_user = vet_data / "default-user"
            (vet_user / "themes").mkdir(parents=True, exist_ok=True)
            vet_custom_css = "/* veteran user custom css */\n#chat { font-size: 18px; }\n"
            vet_theme_content = json.dumps({"name": "Nora Mobile Comfort", "custom_css": "/* vet theme */\n"})
            (vet_user / "themes/Nora Mobile Comfort.json").write_text(vet_theme_content, encoding="utf-8")
            (vet_user / "settings.json").write_text(
                json.dumps({
                    "main_api": "openai",
                    "power_user": {
                        "theme": "Nora Mobile Comfort",
                        "custom_css": vet_custom_css,
                    },
                    "oai_settings": {
                        "preset_settings_openai": "Default",
                    },
                }),
                encoding="utf-8",
            )
            vet_report = mod.provision_vanilla_st_data(
                vet_data,
                source_root=src,
                st_source_dir=st_src,
                port=8000,
                config_path=root / "vet-config.yaml",
                existing_mode="incremental",
            )
            self.assertTrue(vet_report["ok"])
            vet_after = json.loads((vet_user / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(vet_after["power_user"]["custom_css"], vet_custom_css)
            self.assertEqual((vet_user / "themes/Nora Mobile Comfort.json").read_text(encoding="utf-8"), vet_theme_content)

    def test_reconcile_unmodified_upstream_fallbacks_on_veteran_upgrade(self):
        """RP实测-17: reconcile unmodified upstream Default context & unconfigured ElevenLabs TTS fallbacks without touching user edits or custom_css."""
        mod = load_template_module()
        unhydrated_story = (
            "{{#if system}}{{system}}\n{{/if}}"
            "{{#if description}}{{description}}\n{{/if}}"
            "{{#if personality}}{{char}}'s personality: {{personality}}\n{{/if}}"
            "{{#if scenario}}Scenario: {{scenario}}\n{{/if}}"
            "{{#if persona}}{{persona}}\n{{/if}}"
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            manifest = mod.load_manifest()
            tpl_settings = json.loads(mod._template_path(manifest["settingsTemplateFile"]).read_text(encoding="utf-8"))
            expected_default_ctx = tpl_settings["power_user"]["context"]

            # 1. Veteran with unmodified upstream fallback Default story_string + unconfigured disabled ElevenLabs TTS
            vet_fallback_data = root / "vet-fallback"
            vet_fallback_user = vet_fallback_data / "default-user"
            vet_fallback_user.mkdir(parents=True)
            vet_custom_css = "/* keep veteran custom_css byte-for-byte */\n"
            (vet_fallback_user / "settings.json").write_text(
                json.dumps({
                    "main_api": "openai",
                    "power_user": {
                        "theme": "Dark Lite",
                        "custom_css": vet_custom_css,
                        "context": {
                            "preset": "Default",
                            "story_string": unhydrated_story,
                        },
                    },
                    "extension_settings": {
                        "tts": {
                            "ttsEnabled": False,
                            "currentProvider": "ElevenLabs",
                            "ElevenLabs": {},
                            "voiceMap": "   ",
                        },
                    },
                    "oai_settings": {"preset_settings_openai": "Default"},
                }),
                encoding="utf-8",
            )
            rep = mod.provision_vanilla_st_data(
                vet_fallback_data,
                source_root=src,
                port=8000,
                config_path=root / "vet-fallback-config.yaml",
                existing_mode="incremental",
            )
            self.assertTrue(rep["ok"])
            reconciled = json.loads((vet_fallback_user / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(reconciled["power_user"]["context"], expected_default_ctx)
            self.assertIn("{{wiBefore}}", reconciled["power_user"]["context"]["story_string"])
            self.assertIn("{{wiAfter}}", reconciled["power_user"]["context"]["story_string"])
            self.assertIs(reconciled["extension_settings"]["tts"]["ttsEnabled"], False)
            self.assertEqual(reconciled["extension_settings"]["tts"]["currentProvider"], "System")
            self.assertEqual(reconciled["power_user"]["custom_css"], vet_custom_css)

            # 2. User modified story_string by 1 char + enabled ElevenLabs TTS -> 100% preserved
            custom_story = unhydrated_story + " "
            vet_custom_data = root / "vet-custom"
            vet_custom_user = vet_custom_data / "default-user"
            vet_custom_user.mkdir(parents=True)
            (vet_custom_user / "settings.json").write_text(
                json.dumps({
                    "main_api": "openai",
                    "power_user": {
                        "context": {
                            "preset": "Default",
                            "story_string": custom_story,
                        },
                    },
                    "extension_settings": {
                        "tts": {
                            "ttsEnabled": True,
                            "currentProvider": "ElevenLabs",
                        },
                    },
                    "oai_settings": {"preset_settings_openai": "Default"},
                }),
                encoding="utf-8",
            )
            mod.provision_vanilla_st_data(
                vet_custom_data,
                source_root=src,
                port=8000,
                config_path=root / "vet-custom-config.yaml",
                existing_mode="incremental",
            )
            after_custom = json.loads((vet_custom_user / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(after_custom["power_user"]["context"]["story_string"], custom_story)
            self.assertIs(after_custom["extension_settings"]["tts"]["ttsEnabled"], True)
            self.assertEqual(after_custom["extension_settings"]["tts"]["currentProvider"], "ElevenLabs")

            # 3. Direct helper edge cases: non-Default preset, configured ElevenLabs params, or non-empty voiceMap -> 100% preserved
            non_default_preset = {
                "power_user": {"context": {"preset": "CustomRP", "story_string": unhydrated_story}},
                "extension_settings": {
                    "tts": {
                        "ttsEnabled": False,
                        "currentProvider": "ElevenLabs",
                        "ElevenLabs": {"stability": 0.5},
                        "voiceMap": "",
                    },
                },
            }
            res_params = mod._reconcile_unmodified_upstream_fallbacks(non_default_preset, tpl_settings)
            self.assertEqual(res_params["power_user"]["context"]["story_string"], unhydrated_story)
            self.assertEqual(res_params["extension_settings"]["tts"]["currentProvider"], "ElevenLabs")

            with_voicemap = {
                "extension_settings": {
                    "tts": {
                        "ttsEnabled": False,
                        "currentProvider": "ElevenLabs",
                        "ElevenLabs": {},
                        "voiceMap": "Alice:Rachel",
                    },
                },
            }
            res_vm = mod._reconcile_unmodified_upstream_fallbacks(with_voicemap, tpl_settings)
            self.assertEqual(res_vm["extension_settings"]["tts"]["currentProvider"], "ElevenLabs")

    def test_v301_us002_heavy_frontend_safe_render_baseline_and_veteran_reconciliation(self):
        """v3.0.1 US-002: fresh install sets chat_truncation=30 + tavern_helper.render(use_blob_url=true, depth=3);
        veteran upgrade reconciles only unmodified upstream defaults (100 / use_blob_url=false+depth=0) and preserves user custom values."""
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "src"
            for rel in (
                "app/native-extensions/JS-Slash-Runner-vanilla",
                "app/native-extensions/ST-Prompt-Template",
                "app/native-extensions/advanced-preset",
                "app/native-extensions/nora-story-ledger",
            ):
                (src / rel).mkdir(parents=True, exist_ok=True)
                (src / rel / "manifest.json").write_text('{"display_name":"ext","js":"index.js"}', encoding="utf-8")

            # 1. Fresh install baseline
            fresh_data = root / "fresh"
            mod.provision_vanilla_st_data(
                fresh_data,
                source_root=src,
                port=8000,
                config_path=root / "fresh.yaml",
            )
            fresh_settings = json.loads((fresh_data / "default-user/settings.json").read_text(encoding="utf-8"))
            self.assertEqual(fresh_settings["power_user"]["chat_truncation"], 30)
            self.assertEqual(
                fresh_settings["extension_settings"]["tavern_helper"]["render"],
                {
                    "enabled": True,
                    "collapse_code_block": "frontend_only",
                    "allow_streaming": False,
                    "use_blob_url": True,
                    "use_cleanup_protector": False,
                    "optimize_hljs": True,
                    "depth": 3,
                    "depth_ignore_hidden": False,
                },
            )

            # 2. Veteran with unmodified upstream defaults (chat_truncation=100, render={enabled:true, use_blob_url:false, depth:0})
            #    and custom sibling keys under tavern_helper (script, variables, macro, builtin)
            vet_default_data = root / "vet-default"
            vet_default_user = vet_default_data / "default-user"
            vet_default_user.mkdir(parents=True)
            (vet_default_user / "settings.json").write_text(
                json.dumps({
                    "main_api": "openai",
                    "power_user": {
                        "chat_truncation": 100,
                    },
                    "extension_settings": {
                        "tavern_helper": {
                            "render": {
                                "enabled": True,
                                "use_blob_url": False,
                                "depth": 0,
                            },
                            "script": {"enabled": {"global": True, "characters": ["Hero.png"]}},
                            "variables": {"global": {"gold": 99}},
                            "macro": {"enabled": True},
                            "builtin": {"custom": "keep"},
                        },
                    },
                    "oai_settings": {"preset_settings_openai": "Default"},
                }),
                encoding="utf-8",
            )
            mod.provision_vanilla_st_data(
                vet_default_data,
                source_root=src,
                port=8000,
                config_path=root / "vet-default.yaml",
                existing_mode="incremental",
            )
            vet_default_after = json.loads((vet_default_user / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(vet_default_after["power_user"]["chat_truncation"], 30)
            th_after = vet_default_after["extension_settings"]["tavern_helper"]
            self.assertIs(th_after["render"]["use_blob_url"], True)
            self.assertEqual(th_after["render"]["depth"], 3)
            self.assertEqual(th_after["render"]["collapse_code_block"], "frontend_only")
            self.assertIs(th_after["render"]["optimize_hljs"], True)
            self.assertEqual(th_after["script"], {"enabled": {"global": True, "characters": ["Hero.png"]}})
            self.assertEqual(th_after["variables"], {"global": {"gold": 99}})
            self.assertEqual(th_after["macro"], {"enabled": True})
            self.assertEqual(th_after["builtin"], {"custom": "keep"})

            # 3. Veteran with user-customized chat_truncation and render settings -> 100% preserved
            for case_name, custom_trunc, custom_render in (
                ("custom-depth", 20, {"enabled": True, "use_blob_url": False, "depth": 5}),
                ("custom-blob-and-depth", 50, {"enabled": True, "use_blob_url": True, "depth": 2}),
                ("custom-blob-true-depth-0", 150, {"enabled": True, "use_blob_url": True, "depth": 0}),
            ):
                vet_custom_data = root / f"vet-{case_name}"
                vet_custom_user = vet_custom_data / "default-user"
                vet_custom_user.mkdir(parents=True)
                (vet_custom_user / "settings.json").write_text(
                    json.dumps({
                        "main_api": "openai",
                        "power_user": {"chat_truncation": custom_trunc},
                        "extension_settings": {
                            "tavern_helper": {"render": custom_render},
                        },
                        "oai_settings": {"preset_settings_openai": "Default"},
                    }),
                    encoding="utf-8",
                )
                mod.provision_vanilla_st_data(
                    vet_custom_data,
                    source_root=src,
                    port=8000,
                    config_path=root / f"vet-{case_name}.yaml",
                    existing_mode="incremental",
                )
                after = json.loads((vet_custom_user / "settings.json").read_text(encoding="utf-8"))
                self.assertEqual(after["power_user"]["chat_truncation"], custom_trunc, case_name)
                self.assertIs(after["extension_settings"]["tavern_helper"]["render"]["use_blob_url"], custom_render["use_blob_url"], case_name)
                self.assertEqual(after["extension_settings"]["tavern_helper"]["render"]["depth"], custom_render["depth"], case_name)

            # 4. Direct helper edge case: bool chat_truncation or missing render/tavern_helper
            manifest = mod.load_manifest()
            tpl_settings = json.loads(mod._template_path(manifest["settingsTemplateFile"]).read_text(encoding="utf-8"))
            direct = mod._reconcile_unmodified_upstream_fallbacks(
                {
                    "power_user": {"chat_truncation": True},
                    "extension_settings": {"tavern_helper": {"script": {"ok": 1}}},
                },
                tpl_settings,
            )
            self.assertIs(direct["power_user"]["chat_truncation"], True)
            self.assertIs(direct["extension_settings"]["tavern_helper"]["render"]["use_blob_url"], True)
            self.assertEqual(direct["extension_settings"]["tavern_helper"]["render"]["depth"], 3)
            self.assertEqual(direct["extension_settings"]["tavern_helper"]["script"], {"ok": 1})

    def test_nora_story_ledger_upgrade_respects_veteran_disabled_extensions(self):
        """US-002: incremental upgrade installs nora-story-ledger and respects veteran disabledExtensions."""
        mod = load_template_module()
        manifest = mod.load_manifest()
        entries = {item["id"]: item for item in manifest["extensions"]}
        self.assertIn("nora-story-ledger", entries)
        ext_dir = ROOT / entries["nora-story-ledger"]["sourceRelPath"]
        self.assertTrue((ext_dir / "manifest.json").is_file())
        mf = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(mf.get("loading_order"), 50)
        self.assertIs(mf.get("auto_update"), False)
        self.assertEqual(mf.get("generate_interceptor"), "noraStoryLedgerInterceptor")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            user_dir = data_root / "default-user"
            user_dir.mkdir(parents=True)
            (user_dir / "settings.json").write_text(
                json.dumps({
                    "main_api": "openai",
                    "extension_settings": {
                        "disabledExtensions": ["third-party/nora-story-ledger"],
                    },
                }),
                encoding="utf-8",
            )
            report = mod.provision_vanilla_st_data(
                data_root,
                source_root=ROOT,
                port=8000,
                config_path=root / "config.yaml",
                existing_mode="incremental",
            )
            self.assertTrue(report["ok"])
            self.assertTrue((user_dir / "extensions/nora-story-ledger/manifest.json").is_file())
            after = json.loads((user_dir / "settings.json").read_text(encoding="utf-8"))
            self.assertIn(
                "third-party/nora-story-ledger",
                after["extension_settings"]["disabledExtensions"],
                "Upgrade must respect veteran user disabling third-party/nora-story-ledger",
            )


if __name__ == "__main__":
    unittest.main()
