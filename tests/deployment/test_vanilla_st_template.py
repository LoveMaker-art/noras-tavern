"""Automated tests for US-001: manifest-driven vanilla SillyTavern 1.19.1 template."""
from __future__ import annotations

import importlib.util
import json
import socket
import sys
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
        self.assertEqual(manifest["upstreamVersion"], "1.19.1")
        self.assertEqual(manifest["deliveryMode"], "offline-bundled")
        self.assertEqual(manifest["disabledExtensionsKey"], "extension_settings.disabledExtensions")
        ext_ids = [item["id"] for item in manifest["extensions"]]
        self.assertIn("JS-Slash-Runner", ext_ids)
        self.assertIn("ST-Prompt-Template", ext_ids)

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
            for rel in ("app/native-extensions/JS-Slash-Runner-vanilla", "app/native-extensions/ST-Prompt-Template"):
                target = root / "src" / rel
                target.mkdir(parents=True, exist_ok=True)
                (target / "manifest.json").write_text(json.dumps({"display_name": target.name, "js": "index.js"}), encoding="utf-8")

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
            self.assertTrue((data_root / "default-user/extensions/Community-StatusBar/manifest.json").is_file())

            settings = json.loads((data_root / "default-user/settings.json").read_text(encoding="utf-8"))
            self.assertIn("third-party/Community-StatusBar", settings["extension_settings"]["disabledExtensions"])
            self.assertNotIn("third-party/JS-Slash-Runner", settings["extension_settings"]["disabledExtensions"])
            self.assertNotIn("third-party/ST-Prompt-Template", settings["extension_settings"]["disabledExtensions"])

            # Mobile theme installed; no leftover Nora preset bundled by default
            theme_file = data_root / "default-user/themes" / manifest["mobileTheme"]["filename"]
            self.assertTrue(theme_file.is_file())
            self.assertNotIn("defaultPreset", manifest)
            self.assertEqual(settings["oai_settings"]["preset_settings_openai"], "Default")
            self.assertFalse((data_root / "default-user/OpenAI Settings/Nora-CN-RP-Default.json").exists())

    def test_generated_config_yaml_enforces_resource_guards(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_root = root / "vanilla-data"
            config_path = root / "vanilla-runtime/config.yaml"
            src = root / "src"
            for rel in ("app/native-extensions/JS-Slash-Runner-vanilla", "app/native-extensions/ST-Prompt-Template"):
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
                    "chat_completion_source": "custom",
                    "custom_url": "https://user.example/v1",
                    "custom_model": "user-model",
                },
                "power_user": {
                    "theme": "User Custom Theme",
                },
            }
            (user_dir / "settings.json").write_text(json.dumps(custom_settings), encoding="utf-8")

            src = root / "src"
            for rel in ("app/native-extensions/JS-Slash-Runner-vanilla", "app/native-extensions/ST-Prompt-Template"):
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
            self.assertEqual(after["oai_settings"]["custom_url"], "https://user.example/v1")
            self.assertEqual(after["power_user"]["theme"], "User Custom Theme")
            self.assertTrue((user_dir / "extensions/JS-Slash-Runner/manifest.json").is_file())
            self.assertTrue((user_dir / "extensions/ST-Prompt-Template/manifest.json").is_file())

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
            (clean / "package.json").write_text(json.dumps({"name": "sillytavern", "version": "1.19.1"}), encoding="utf-8")
            (clean / "server.js").write_text("// official\n", encoding="utf-8")
            info = mod.verify_offline_bundle(clean, expected_version="1.19.1", check_zero_mod=True)
            self.assertEqual(info["version"], "1.19.1")
            self.assertTrue(info["zeroMod"])

            # Wrong version fails
            wrong = Path(tmp) / "wrong-ver"
            wrong.mkdir()
            (wrong / "package.json").write_text(json.dumps({"name": "sillytavern", "version": "1.18.0"}), encoding="utf-8")
            (wrong / "server.js").write_text("// old\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "1.19.1"):
                mod.verify_offline_bundle(wrong, expected_version="1.19.1", check_zero_mod=True)

            # Forked directory with Nora mod markers fails zero-mod check
            forked = Path(tmp) / "forked-st"
            (forked / "src/nora-world-core").mkdir(parents=True)
            (forked / "package.json").write_text(json.dumps({"name": "sillytavern", "version": "1.19.1"}), encoding="utf-8")
            (forked / "server.js").write_text("// forked\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "魔改|零魔改|fork"):
                mod.verify_offline_bundle(forked, expected_version="1.19.1", check_zero_mod=True)

    def test_seed_default_assets_fills_missing_backgrounds_and_avatar_without_sample_cards(self):
        mod = load_template_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            st_src = root / "st-1.19.1"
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

    def test_js_slash_runner_defaults_enable_frontend_render_so_settings_template_stays_lean(self):
        """Evidence check: JS-Slash-Runner-vanilla enables render/script defaults natively."""
        mod = load_template_module()
        manifest = mod.load_manifest()
        entries = {item["id"]: item for item in manifest["extensions"]}
        ext_dir = ROOT / entries["JS-Slash-Runner"]["sourceRelPath"]
        ext_mf = json.loads((ext_dir / "manifest.json").read_text(encoding="utf-8"))
        bundle_text = (ext_dir / ext_mf["js"]).read_text(encoding="utf-8")

        # Upstream JS-Slash-Runner 4.11.2 schema defaults tavern_helper.render.enabled = true (!0),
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

        # Because JS-Slash-Runner defaults already enable frontend rendering, the first-install template stays lean.
        template_path = mod._template_path(manifest["settingsTemplateFile"])
        template_settings = json.loads(template_path.read_text(encoding="utf-8"))
        self.assertNotIn("tavern_helper", template_settings.get("extension_settings", {}))


if __name__ == "__main__":
    unittest.main()
