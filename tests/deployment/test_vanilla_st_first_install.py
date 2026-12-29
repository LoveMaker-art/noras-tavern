"""Automated tests for Stage 2.3: fresh 2.0 cloud first-install via first_install.py."""
from __future__ import annotations

from contextlib import ExitStack
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

import yaml


ROOT = Path(__file__).resolve().parents[2]


def load_module(name: str, relative: str):
    path = ROOT / relative
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Missing module at {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


FIRST_INSTALL = load_module("nora_vst_first_install", "ops/installer/first_install.py")
BUNDLE = load_module("nora_vst_first_install_bundle", "ops/updater/bundle.py")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def make_tar_gz(path: Path, files: dict[str, bytes]) -> tuple[str, int]:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(path, "w:gz") as tar:
        for name, data in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755 if name.endswith((".py", ".sh")) else 0o644
            tar.addfile(info, io.BytesIO(data))
    raw = path.read_bytes()
    return sha256_bytes(raw), len(raw)


def build_first_install_release(release_dir: Path, *, include_vanilla_st: bool = True, version: str = "2.6.0") -> tuple[dict, str]:
    release_dir.mkdir(parents=True, exist_ok=True)
    app_files = {
        "app/native-runtime.json": b'{"schema":1,"nodeMajor":22}\n',
        "app/native_lifecycle.py": b"# stub\n",
        "app/story_profile_runtime/manifest.json": b'{"schema":1}\n',
        "app/native-extensions/JS-Slash-Runner-vanilla/manifest.json": json.dumps({"display_name": "JS-Slash-Runner", "js": "index.js"}).encode("utf-8"),
        "app/native-extensions/ST-Prompt-Template/manifest.json": json.dumps({"display_name": "ST-Prompt-Template", "js": "index.js"}).encode("utf-8"),
        "app/native-extensions/advanced-preset/manifest.json": json.dumps({"display_name": "Advanced Preset", "js": "dist/index.js", "auto_update": False}).encode("utf-8"),
        "app/native-extensions/nora-story-ledger/manifest.json": json.dumps({"display_name": "诺拉剧情账本", "loading_order": 50, "js": "index.js", "css": "style.css", "auto_update": False, "generate_interceptor": "noraStoryLedgerInterceptor"}).encode("utf-8"),
    }
    ops_files = {}
    for top_file in sorted((ROOT / "ops").iterdir()):
        if top_file.is_file() and not top_file.is_symlink():
            ops_files["ops/" + top_file.name] = top_file.read_bytes()
    for sub in ("scripts", "updater", "installer", "hooks", "plugins", "skills"):
        sub_root = ROOT / "ops" / sub
        for src_file in sorted(sub_root.rglob("*")):
            if src_file.is_file() and not src_file.is_symlink():
                rel = "ops/" + sub + "/" + src_file.relative_to(sub_root).as_posix()
                if "node_modules" in rel or rel.endswith(".pyc"):
                    continue
                ops_files[rel] = src_file.read_bytes()
    mcp_files = {
        "nora-mcp/dist/server.js": b"// nora-mcp 2.0\n",
        "nora-mcp/package.json": json.dumps({"name": "nora-mcp", "version": "1.0.0", "dependencies": {}}).encode("utf-8"),
        "nora-mcp/npm-shrinkwrap.json": json.dumps({"name": "nora-mcp", "lockfileVersion": 3, "packages": {}}).encode("utf-8"),
        "nora-mcp/node_modules/.package-lock.json": b"{}\n",
    }

    all_files = {**app_files, **ops_files, **mcp_files}
    artifacts = {name: sha256_bytes(data) for name, data in all_files.items()}
    modes = {name: (0o755 if name.endswith((".py", ".sh")) else 0o644) for name in all_files}

    archives = {}
    sums_lines = []
    for part, part_files in (("app", app_files), ("ops", ops_files), ("nora-mcp", mcp_files)):
        arc_name = f"nora-tavern-{part}.tar.gz"
        arc_sha, arc_size = make_tar_gz(release_dir / arc_name, part_files)
        archives[part] = {"name": arc_name, "sha256": arc_sha, "size": arc_size}
        sums_lines.append(f"{arc_sha}  {arc_name}")

    manifest = {
        "schema": "tavern-release/v2",
        "versions": {"tavern": version},
        "commit": "c" * 40,
        "candidate": True,
        "archives": archives,
        "artifacts": artifacts,
        "artifactModes": modes,
    }
    if include_vanilla_st:
        pkg_bytes = json.dumps({"name": "sillytavern", "version": "1.20.1", "dependencies": {"express": "4.21.0"}}).encode("utf-8")
        lock_bytes = json.dumps({"name": "sillytavern", "version": "1.20.1", "lockfileVersion": 3, "packages": {}}).encode("utf-8")
        vst_files = {
            "SillyTavern-1.20.1/package.json": pkg_bytes,
            "SillyTavern-1.20.1/package-lock.json": lock_bytes,
            "SillyTavern-1.20.1/server.js": b"// official vanilla SillyTavern 1.20.1\n",
            "SillyTavern-1.20.1/node_modules/express/package.json": b'{"name":"express","version":"4.21.0"}\n',
        }
        vst_name = "nora-vanilla-st-1.20.1.tar.gz"
        vst_sha, vst_size = make_tar_gz(release_dir / vst_name, vst_files)
        manifest["vanillaSt"] = {
            "schema": "nora-vanilla-st-archive/1",
            "version": "1.20.1",
            "upstreamCommit": "591f1ebe607ef8939317be695b4c6235b98ae4fc",
            "archive": vst_name,
            "sha256": vst_sha,
            "size": vst_size,
            "packageLockSha256": sha256_bytes(lock_bytes),
        }
        sums_lines.append(f"{vst_sha}  {vst_name}")

    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    manifest_sha = sha256_bytes(manifest_bytes)
    (release_dir / "release-manifest.json").write_bytes(manifest_bytes)
    sums_lines.append(f"{manifest_sha}  release-manifest.json")
    (release_dir / "SHA256SUMS").write_text("\n".join(sums_lines) + "\n", encoding="utf-8")
    return manifest, manifest_sha


class VanillaStFirstInstallTests(unittest.TestCase):
    def test_cloud_20_first_install_succeeds_without_legacy_tavern_runtime(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            home = base / "opt/data"
            home.mkdir(parents=True)
            (home / "skills").mkdir(parents=True)
            (home / "config.yaml").write_text(yaml.safe_dump({
                "model": {"default": "cloud-hermes-model"},
            }), encoding="utf-8")
            release = base / "release"
            manifest, manifest_sha = build_first_install_release(release, include_vanilla_st=True)

            args = SimpleNamespace(
                apply=True,
                confirm=True,
                nora_home=None,
                hermes_home=str(home),
                install_root=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                source_root=None,
                port=None,
                allow_candidate=True,
                force_first_install=False,
                replace_soul=False,
                dedicated_nora=False,
                skip_liveware=False,
            )

            started_calls = []
            liveware_calls = []

            def fake_start_vanilla(hermes_home, install_root, port, **_kw):
                started_calls.append((hermes_home, install_root, port))
                # Verify vanilla-st files & soft-furnishing are already in place when starting
                self.assertTrue((install_root / "apps/sillytavern-vanilla/server.js").is_file())
                self.assertTrue((install_root / "tavern-state/vanilla-st-runtime/config.yaml").is_file())
                self.assertFalse((install_root / "apps/tavern-runtime").exists())
                return {"pid": 51500, "port": port, "health": {"ok": True, "version": "1.20.1", "csrf": True}}

            def fake_init_liveware(hermes_home, install_root, port, *, mode="legacy"):
                liveware_calls.append((hermes_home, install_root, port, mode))
                return {"status": "updated", "mode": mode, "entry": {"name": "SillyTavern"}}

            stack.enter_context(mock.patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=True))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "validate_hermes", return_value={"home": str(home)}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "start_vanilla_st", side_effect=fake_start_vanilla))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "initialize_liveware", side_effect=fake_init_liveware))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "event"))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "log"))
            stack.enter_context(mock.patch("builtins.print"))

            result = FIRST_INSTALL.install(args)

            self.assertEqual(result["status"], "installed")
            self.assertEqual(result["runtimeMode"], "vanilla-st")
            self.assertEqual(result["runtime"]["port"], 8000)
            self.assertTrue(result["runtime"]["health"])

            # Never installs legacy apps/tavern-runtime
            self.assertFalse((home / "apps/tavern-runtime").exists())
            self.assertTrue((home / "apps/sillytavern-vanilla/server.js").is_file())
            self.assertTrue(BUNDLE.vanilla_st_matches(home, manifest))
            self.assertTrue((home / "apps/tavern-ops/updater/update.py").is_file())
            self.assertTrue((home / "apps/nora-mcp/dist/server.js").is_file())

            # Soft-furnishing initialized properly
            user_dir = home / "tavern-state/vanilla-st/default-user"
            self.assertTrue((user_dir / "extensions/JS-Slash-Runner/manifest.json").is_file())
            self.assertTrue((user_dir / "extensions/ST-Prompt-Template/manifest.json").is_file())
            self.assertTrue((user_dir / "extensions/advanced-preset/manifest.json").is_file())
            self.assertTrue((user_dir / "extensions/nora-story-ledger/manifest.json").is_file())
            self.assertTrue((user_dir / "themes/Nora Mobile Comfort.json").is_file())
            self.assertTrue((user_dir / "OpenAI Settings/AP · Petals Preset.json").is_file())
            self.assertFalse((user_dir / "OpenAI Settings/Nora-CN-RP-Default.json").exists())
            st_settings = json.loads((user_dir / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(st_settings["oai_settings"]["preset_settings_openai"], "AP · Petals Preset")
            self.assertEqual(
                st_settings["extension_settings"]["advancedPreset"]["presets"]["petals"]["active"],
                {
                    "ref": {"kind": "recommended", "id": "deepseek-tool"},
                    "diff": {"connection": {"assumeToolSupport": True}},
                },
            )
            st_cfg = yaml.safe_load((home / "tavern-state/vanilla-st-runtime/config.yaml").read_text(encoding="utf-8"))
            self.assertEqual(st_cfg["port"], 8000)
            self.assertFalse(st_cfg["extensions"]["autoUpdate"])
            self.assertFalse(st_cfg["extensions"]["models"]["autoDownload"])

            # Instance record, mode marker, and 2.0 MCP config.yaml
            inst = json.loads((home / "nora-instance.json").read_text(encoding="utf-8"))
            self.assertEqual(inst["deployment"], "core")
            self.assertEqual(inst["runtimeMode"], "vanilla-st")
            self.assertEqual(inst["port"], 8000)
            self.assertEqual(inst["appRoot"], str(home / "apps/sillytavern-vanilla"))

            mode_marker = json.loads((home / "tavern-state/vanilla-st-mode.json").read_text(encoding="utf-8"))
            self.assertEqual(mode_marker["mode"], "vanilla-st")
            self.assertEqual(mode_marker["port"], 8000)

            cfg = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
            env = cfg["mcp_servers"]["nora"]["env"]
            self.assertEqual(env["NORA_MCP_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env["TAVERN_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env["NORA_MCP_RUNTIME_MODE"], "vanilla-st")
            self.assertEqual(env["NORA_MCP_HERMES_HOME"], str(home))
            self.assertEqual(env["NORA_MCP_PROJECT_ROOT"], str(home / "apps/sillytavern-vanilla"))
            self.assertEqual(env["NORA_MCP_NATIVE_DATA_ROOT"], str(home / "tavern-state/vanilla-st"))
            self.assertEqual(cfg["model"]["default"], "cloud-hermes-model")

            # SOUL, AGENTS, .ignore, hook, and Liveware in vanilla-st mode
            self.assertTrue((home / "SOUL.md").is_file())
            self.assertTrue((home / "AGENTS.md").is_file())
            self.assertTrue((home / ".ignore").is_file())
            ignore_text = (home / ".ignore").read_text(encoding="utf-8")
            self.assertIn("# BEGIN NORA TAVERN MANAGED IGNORE", ignore_text)
            for excluded in ("apps/", "tavern-state/", "tavern-backups/", "tavern-updates/", "installer/"):
                self.assertIn(excluded, ignore_text)
            self.assertTrue((home / "hooks/tavern-liveware-register/handler.py").is_file())
            self.assertEqual(len(started_calls), 1)
            self.assertEqual(started_calls[0][2], 8000)
            self.assertEqual(liveware_calls, [(home, home, 8000, "vanilla-st")])

    def test_cloud_20_first_install_failure_rolls_back_completely(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            home = base / "opt/data"
            home.mkdir(parents=True)
            (home / "skills").mkdir(parents=True)
            original_cfg = yaml.safe_dump({"model": {"default": "keep-me"}})
            (home / "config.yaml").write_text(original_cfg, encoding="utf-8")
            release = base / "release"
            _, manifest_sha = build_first_install_release(release, include_vanilla_st=True)

            args = SimpleNamespace(
                apply=True,
                confirm=True,
                nora_home=None,
                hermes_home=str(home),
                install_root=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                source_root=None,
                port=None,
                allow_candidate=True,
                force_first_install=False,
                replace_soul=False,
                dedicated_nora=False,
                skip_liveware=True,
            )

            stop_called = []

            def fake_stop_vanilla(install_root, **_kw):
                stop_called.append(install_root)
                return {"offline": True}

            stack.enter_context(mock.patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=True))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "validate_hermes", return_value={"home": str(home)}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "start_vanilla_st", side_effect=RuntimeError("8000 health check failed")))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "stop_vanilla_st_runtime", side_effect=fake_stop_vanilla))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "event"))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "log"))
            stack.enter_context(mock.patch("builtins.print"))

            with self.assertRaisesRegex(RuntimeError, "8000 health check failed") as caught:
                FIRST_INSTALL.install(args)

            self.assertEqual(caught.exception.first_install_recovery["status"], "restored")
            self.assertEqual(stop_called, [home])
            self.assertEqual((home / "config.yaml").read_text(encoding="utf-8"), original_cfg)
            self.assertFalse((home / ".ignore").exists())
            self.assertFalse((home / "nora-instance.json").exists())
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            self.assertFalse((home / "apps/tavern-runtime").exists())
            self.assertFalse((home / "apps/tavern-ops").exists())
            self.assertFalse((home / "apps/nora-mcp").exists())
            self.assertFalse((home / "tavern-state/vanilla-st").exists())
            self.assertFalse((home / "tavern-state/vanilla-st-mode.json").exists())

    def test_release_without_vanilla_st_keeps_legacy_first_install_on_8799(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            home = base / "opt/data"
            home.mkdir(parents=True)
            (home / "skills").mkdir(parents=True)
            (home / "config.yaml").write_text(yaml.safe_dump({"model": {"default": "legacy-model"}}), encoding="utf-8")
            release = base / "legacy-release"
            _, manifest_sha = build_first_install_release(release, include_vanilla_st=False, version="1.9.10")

            args = SimpleNamespace(
                apply=True,
                confirm=True,
                nora_home=None,
                hermes_home=str(home),
                install_root=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                source_root=None,
                port=None,
                allow_candidate=True,
                force_first_install=False,
                replace_soul=False,
                dedicated_nora=False,
                skip_liveware=True,
            )

            legacy_ports = []

            def fake_start_legacy(_h, _r, port, *_a):
                legacy_ports.append(port)
                return {"native_pid": 1234, "health": {"ok": True}}

            stack.enter_context(mock.patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=True))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "validate_hermes", return_value={"home": str(home)}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "prepare_runtime_source", side_effect=lambda src, _w: src))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "start_tavern", side_effect=fake_start_legacy))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "event"))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "log"))
            stack.enter_context(mock.patch("builtins.print"))

            result = FIRST_INSTALL.install(args)
            self.assertEqual(result["status"], "installed")
            self.assertNotIn("runtimeMode", result)
            self.assertEqual(legacy_ports, [8799])
            self.assertTrue((home / "apps/tavern-runtime").is_dir())
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())

    def test_first_install_warns_without_raising_on_corrupt_preexisting_skill_usage_json(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            home = base / "opt/data"
            (home / "skills").mkdir(parents=True)
            corrupt_usage = home / "skills/.usage.json"
            corrupt_usage.write_text("{corrupt-json-preexisting", encoding="utf-8")
            (home / "config.yaml").write_text(yaml.safe_dump({"model": {"default": "test-model"}}), encoding="utf-8")
            release = base / "release"
            _, manifest_sha = build_first_install_release(release, include_vanilla_st=True, version="3.0.0-beta.21")

            args = SimpleNamespace(
                apply=True,
                confirm=True,
                nora_home=None,
                hermes_home=str(home),
                install_root=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                source_root=None,
                port=None,
                allow_candidate=True,
                force_first_install=False,
                replace_soul=False,
                dedicated_nora=False,
                skip_liveware=True,
            )

            log_messages = []
            stack.enter_context(mock.patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=True))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "validate_hermes", return_value={"home": str(home)}))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(
                mock.patch.object(
                    FIRST_INSTALL,
                    "start_vanilla_st",
                    return_value={"pid": 4321, "port": 8000, "health": {"ok": True, "version": "1.20.1", "csrf": True}},
                )
            )
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "event"))
            stack.enter_context(mock.patch.object(FIRST_INSTALL, "log", side_effect=log_messages.append))
            stack.enter_context(mock.patch("builtins.print"))

            result = FIRST_INSTALL.install(args)
            self.assertEqual(result["status"], "installed")
            self.assertEqual(corrupt_usage.read_text(encoding="utf-8"), "{corrupt-json-preexisting")
            self.assertTrue(
                any(".usage.json" in msg or "技能锁" in msg for msg in log_messages),
                f"Expected warning log for corrupt .usage.json, got: {log_messages}",
            )


if __name__ == "__main__":
    unittest.main()
