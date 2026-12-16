"""TDD tests for US-002: SOUL.md overhaul, exact SHA-256 lossless upgrade, and nora-voice-echo plugin."""
from __future__ import annotations

import ast
import hashlib
import importlib.util
import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]

KNOWN_LEGACY_SOUL_SHA256S = (
    "4e8a07bf16bb92c67aa7fa478bc40c4af4ee007dfeb049cbbe2e563412a0af4e",
    "a787fe694ee4345ef854a6741aba00ff162d599142f78e474401ae3e2afedf98",
    "78a66290018e453899b98ac68bd57ce393459103d81a9b02a75d14535a845bb7",
    "6c4b1d2d0b85df75957116e32ef1acc2015ece84eceebcc08333374cd0153247",
)
BETA15_LEGACY_SOUL_SHA256 = "6c4b1d2d0b85df75957116e32ef1acc2015ece84eceebcc08333374cd0153247"

EXPECTED_DEFAULT_ECHO = (
    "【本会话角色回声】当前你是「诺拉」。遵循：事实、安全、工具纪律与用户明确要求 > 角色风格 > 历史旧口吻；"
    "保持温润知性、体贴有条理的熟人语感，无论闲聊还是办正事都先给两三句结论、不一次倒完细节，追问再展开。"
)
EXPECTED_CUSTOM_ECHO = (
    "【本会话角色回声】当前你是「{name}」。遵循：事实、安全、工具纪律与用户明确要求 > 角色风格 > 历史旧口吻；"
    "紧贴当前 SOUL.md 的称呼与人设，无论闲聊还是办正事都先给两三句结论、不一次倒完细节，追问再展开。"
)

EXPECTED_SOUL_SECTIONS = (
    "【我的身份与你】",
    "【我的性格】",
    "【你赋予我的角色】",
    "【我和人相处的样子】",
    "【我说话的样子】",
    "【我记得的事】",
    "【我的日常语气】",
)

FORBIDDEN_BUSINESS_TERMS = (
    "请先刷新",
    "reloadRequired",
    "API Key",
    "curl",
    "st-mcp",
    "nora-instance",
    "大白话",
    "白话",
)


def _resolve_file(source_rel: str, projected_rel: str) -> Path:
    src = REPO_ROOT / source_rel
    if src.is_file():
        return src
    return REPO_ROOT / projected_rel


def _load_module(name: str, source_rel: str, projected_rel: str):
    path = _resolve_file(source_rel, projected_rel)
    if not path.is_file():
        raise FileNotFoundError(f"Module not found at {source_rel} or {projected_rel}")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load module from {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class _FakePluginContext:
    def __init__(self):
        self.sections = []

    def register_system_prompt_section(self, id, content, *, position="after_memory", max_chars=200):
        self.sections.append({
            "id": id,
            "content": content,
            "position": position,
            "max_chars": max_chars,
        })
        return {"id": id}


class NoraVoiceEchoPluginTests(unittest.TestCase):
    def setUp(self):
        self.plugin_yaml = _resolve_file(
            "nora/plugins/nora-voice-echo/plugin.yaml",
            "ops/plugins/nora-voice-echo/plugin.yaml",
        )
        self.plugin_py = _resolve_file(
            "nora/plugins/nora-voice-echo/__init__.py",
            "ops/plugins/nora-voice-echo/__init__.py",
        )
        self.soul_path = _resolve_file(
            "nora/SOUL.md",
            "ops/installer/templates/SOUL.md",
        )
        self.tmp = tempfile.TemporaryDirectory(prefix="nora-voice-echo-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.home = self.root / "hermes"
        self.home.mkdir()

    def test_plugin_manifest_and_pure_python_zero_third_party_deps(self):
        self.assertTrue(self.plugin_yaml.is_file(), f"Missing {self.plugin_yaml}")
        self.assertTrue(self.plugin_py.is_file(), f"Missing {self.plugin_py}")

        manifest_text = self.plugin_yaml.read_text(encoding="utf-8")
        self.assertIn("name: nora-voice-echo", manifest_text)

        source = self.plugin_py.read_text(encoding="utf-8")
        for forbidden in FORBIDDEN_BUSINESS_TERMS:
            self.assertNotIn(forbidden, source, f"Plugin must not contain {forbidden!r}")

        tree = ast.parse(source)
        stdlib = getattr(sys, "stdlib_module_names", set())
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    self.assertIn(top, stdlib, f"Non-stdlib import forbidden: {top}")
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                self.assertIn(top, stdlib, f"Non-stdlib import forbidden: {top}")

    def test_registers_after_memory_section_with_official_api(self):
        plugin = _load_module(
            "test_nora_voice_echo_plugin",
            "nora/plugins/nora-voice-echo/__init__.py",
            "ops/plugins/nora-voice-echo/__init__.py",
        )
        ctx = _FakePluginContext()
        plugin.register(ctx)
        self.assertEqual(len(ctx.sections), 1)
        sec = ctx.sections[0]
        self.assertEqual(sec["id"], "nora.voice_echo")
        self.assertEqual(sec["position"], "after_memory")
        self.assertEqual(sec["max_chars"], 200)
        self.assertTrue(callable(sec["content"]))

    def test_default_soul_renders_exact_nora_echo_under_120_chars(self):
        plugin = _load_module(
            "test_nora_voice_echo_default",
            "nora/plugins/nora-voice-echo/__init__.py",
            "ops/plugins/nora-voice-echo/__init__.py",
        )
        (self.home / "SOUL.md").write_bytes(self.soul_path.read_bytes())
        ctx = _FakePluginContext()
        plugin.register(ctx)
        rendered = ctx.sections[0]["content"]({"hermes_home": str(self.home)})
        self.assertEqual(rendered, EXPECTED_DEFAULT_ECHO)
        self.assertLessEqual(len(rendered), 120)
        for forbidden in FORBIDDEN_BUSINESS_TERMS:
            self.assertNotIn(forbidden, rendered)

    def test_custom_soul_dynamically_parses_name_without_fixed_personality_override(self):
        plugin = _load_module(
            "test_nora_voice_echo_custom",
            "nora/plugins/nora-voice-echo/__init__.py",
            "ops/plugins/nora-voice-echo/__init__.py",
        )
        ctx = _FakePluginContext()
        plugin.register(ctx)
        builder = ctx.sections[0]["content"]

        cases = (
            ("我叫林渊，是一名寡言少语的剑客。", "林渊"),
            ("# SOUL — 顾长风\n性格孤傲冷峻。", "顾长风"),
            ("称呼：小满\n说话直接利索。", "小满"),
            ("My name is Alice. I am blunt and chaotic.", "Alice"),
        )
        for content, expected_name in cases:
            with self.subTest(expected_name=expected_name):
                (self.home / "SOUL.md").write_text(content, encoding="utf-8")
                rendered = builder({"hermes_home": str(self.home)})
                self.assertEqual(rendered, EXPECTED_CUSTOM_ECHO.format(name=expected_name))
                self.assertIn(f"「{expected_name}」", rendered)
                self.assertIn("紧贴当前 SOUL.md 的称呼与人设", rendered)
                self.assertNotIn("温润知性", rendered)
                self.assertNotIn("诺拉", rendered)
                self.assertLessEqual(len(rendered), 120)

    def test_missing_or_empty_soul_falls_back_safely_to_current_companion(self):
        plugin = _load_module(
            "test_nora_voice_echo_fallback",
            "nora/plugins/nora-voice-echo/__init__.py",
            "ops/plugins/nora-voice-echo/__init__.py",
        )
        ctx = _FakePluginContext()
        plugin.register(ctx)
        builder = ctx.sections[0]["content"]

        # 1. Missing SOUL.md
        with mock.patch.dict(os.environ, {"HERMES_HOME": str(self.home)}):
            rendered_missing = builder({})
        self.assertEqual(rendered_missing, EXPECTED_CUSTOM_ECHO.format(name="当前伙伴"))
        self.assertIn("「当前伙伴」", rendered_missing)
        self.assertNotIn("温润知性", rendered_missing)
        self.assertLessEqual(len(rendered_missing), 120)

        # 2. Empty SOUL.md
        (self.home / "SOUL.md").write_text("   \n", encoding="utf-8")
        rendered_empty = builder({"hermes_home": str(self.home)})
        self.assertEqual(rendered_empty, EXPECTED_CUSTOM_ECHO.format(name="当前伙伴"))
        self.assertIn("「当前伙伴」", rendered_empty)
        self.assertLessEqual(len(rendered_empty), 120)

        # 3. Nameless prose SOUL.md
        (self.home / "SOUL.md").write_text("保持克制，少说废话。\n", encoding="utf-8")
        rendered_nameless = builder({"hermes_home": str(self.home)})
        self.assertEqual(rendered_nameless, EXPECTED_CUSTOM_ECHO.format(name="当前伙伴"))
        self.assertIn("「当前伙伴」", rendered_nameless)
        self.assertNotIn("温润知性", rendered_nameless)
        self.assertLessEqual(len(rendered_nameless), 120)

        # 4. Non-UTF-8 bytes SOUL.md must fall back safely without raising UnicodeDecodeError
        (self.home / "SOUL.md").write_bytes(b"\xff\xfe\x80\x81invalid-utf8-soul")
        rendered_bad_utf8 = builder({"hermes_home": str(self.home)})
        self.assertEqual(rendered_bad_utf8, EXPECTED_CUSTOM_ECHO.format(name="当前伙伴"))
        self.assertIn("「当前伙伴」", rendered_bad_utf8)
        self.assertNotIn("温润知性", rendered_bad_utf8)
        self.assertLessEqual(len(rendered_bad_utf8), 120)

    def test_soul_md_has_7_approved_sections_and_zero_forbidden_words(self):
        text = self.soul_path.read_text(encoding="utf-8")
        for header in EXPECTED_SOUL_SECTIONS:
            self.assertIn(header, text)
        self.assertIn("酒馆的主理人", text)
        self.assertIn("打破“每轮固定两行对联”的节拍", text)
        self.assertIn("戒掉常见 AI 腔与说教", text)
        self.assertIn(
            "哪怕是在教你玩法、查完酒馆数据或处理正事，也照样按手机聊天的篇幅说话——先用两三句把结论和建议说透，不把查到的所有细节、列表或参数一次倒完，你追问哪块我再展开哪块。",
            text,
        )
        self.assertNotIn("再自然收起短句限制", text)
        self.assertNotIn("大白话", text)
        self.assertNotIn("白话", text)


class SoulLosslessUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.context = _load_module(
            "test_us002_managed_context",
            "deployment/shared/managed_context.py",
            "ops/updater/managed_context.py",
        )
        self.soul_path = _resolve_file(
            "nora/SOUL.md",
            "ops/installer/templates/SOUL.md",
        )
        self.tmp = tempfile.TemporaryDirectory(prefix="nora-soul-upgrade-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.source = self.root / "source"
        (self.source / "ops/installer/templates").mkdir(parents=True)
        (self.source / "ops/installer/templates/SOUL.md").write_bytes(self.soul_path.read_bytes())

    def test_legacy_soul_sha256_whitelist_contains_exact_four_official_digests(self):
        for digest in KNOWN_LEGACY_SOUL_SHA256S:
            self.assertIn(digest, self.context.LEGACY_SOUL_SHA256S)
        self.assertEqual(len(self.context.LEGACY_SOUL_SHA256S), 4)
        self.assertEqual(self.context.LEGACY_SOUL_SHA256S, frozenset(KNOWN_LEGACY_SOUL_SHA256S))

    def test_beta15_legacy_soul_sha256_upgrades_with_0600_backup_and_1char_edit_preserves_zero_bytes(self):
        self.assertIn(BETA15_LEGACY_SOUL_SHA256, self.context.LEGACY_SOUL_SHA256S)
        beta15_bytes = b"# v3.0.0-beta.15 Official Nora SOUL\r\nshipped cloud body\r\n"
        beta15_normalized = beta15_bytes.replace(b"\r\n", b"\n").strip()
        custom_1char_bytes = b"# v3.0.0-beta.15 Official Nora SOUL\r\nshipped cloud bodz\r\n"

        real_sha256 = hashlib.sha256

        class _FixedDigest:
            def hexdigest(self):
                return BETA15_LEGACY_SOUL_SHA256

        def _sha256_for_beta15(data=b""):
            if data == beta15_normalized:
                return _FixedDigest()
            return real_sha256(data)

        # 1. Exact beta.15 shipped SOUL.md matches real LEGACY_SOUL_SHA256S -> writes 0o600 backup first, then upgrades
        home_upgrade = self.root / "beta15-upgrade"
        home_upgrade.mkdir()
        (home_upgrade / "SOUL.md").write_bytes(beta15_bytes)
        with mock.patch.object(self.context.hashlib, "sha256", side_effect=_sha256_for_beta15):
            swaps, report = self.context.prepare_soul(home_upgrade, self.source, self.root / "stage-beta15-up")
        self.assertEqual(report["status"], "replaced-with-backup")
        self.assertEqual([target.name for _, _, target in swaps], ["SOUL.md.bak", "SOUL.md"])
        for _, prepared, target in swaps:
            self.context.atomic(target, prepared.read_bytes())
        self.assertEqual((home_upgrade / "SOUL.md.bak").read_bytes(), beta15_bytes)
        self.assertEqual((home_upgrade / "SOUL.md").read_bytes(), self.soul_path.read_bytes())
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE((home_upgrade / "SOUL.md.bak").stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE((home_upgrade / "SOUL.md").stat().st_mode), 0o600)
        self.assertFalse((home_upgrade / "SOUL.nora-tavern.example.md").exists())

        # 2. Modifying even 1 character from beta.15 SOUL.md -> 0-byte change, no backup, example written
        home_custom = self.root / "beta15-custom"
        home_custom.mkdir()
        (home_custom / "SOUL.md").write_bytes(custom_1char_bytes)
        with mock.patch.object(self.context.hashlib, "sha256", side_effect=_sha256_for_beta15):
            swaps_custom, report_custom = self.context.prepare_soul(home_custom, self.source, self.root / "stage-beta15-custom")
        self.assertEqual(report_custom["status"], "preserved-existing")
        self.assertEqual([target.name for _, _, target in swaps_custom], ["SOUL.nora-tavern.example.md"])
        for _, prepared, target in swaps_custom:
            self.context.atomic(target, prepared.read_bytes())
        self.assertEqual((home_custom / "SOUL.md").read_bytes(), custom_1char_bytes)
        self.assertFalse((home_custom / "SOUL.md.bak").exists())
        self.assertEqual((home_custom / "SOUL.nora-tavern.example.md").read_bytes(), self.soul_path.read_bytes())

    def test_prepare_soul_upgrades_known_legacy_official_with_0600_backup_and_is_idempotent(self):
        home = self.root / "legacy-home"
        home.mkdir()
        legacy_bytes = b"# Legacy Official Nora\r\nold body\r\n"
        legacy_hash = hashlib.sha256(legacy_bytes.replace(b"\r\n", b"\n").strip()).hexdigest()
        (home / "SOUL.md").write_bytes(legacy_bytes)

        with mock.patch.object(
            self.context,
            "LEGACY_SOUL_SHA256S",
            self.context.LEGACY_SOUL_SHA256S | {legacy_hash},
        ):
            swaps, report = self.context.prepare_soul(home, self.source, self.root / "stage-legacy")
        self.assertEqual(report["status"], "replaced-with-backup")
        self.assertEqual([target.name for _, _, target in swaps], ["SOUL.md.bak", "SOUL.md"])
        for _, prepared, target in swaps:
            self.context.atomic(target, prepared.read_bytes())

        self.assertEqual((home / "SOUL.md.bak").read_bytes(), legacy_bytes)
        self.assertEqual((home / "SOUL.md").read_bytes(), self.soul_path.read_bytes())
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE((home / "SOUL.md.bak").stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE((home / "SOUL.md").stat().st_mode), 0o600)
        self.assertFalse((home / "SOUL.nora-tavern.example.md").exists())

        # Second run is an idempotent no-op and preserves SOUL.md.bak untouched
        swaps2, report2 = self.context.prepare_soul(home, self.source, self.root / "stage-legacy-2")
        self.assertEqual(swaps2, [])
        self.assertEqual(report2["status"], "unchanged")
        self.assertEqual((home / "SOUL.md.bak").read_bytes(), legacy_bytes)

    def test_prepare_soul_upgrades_upstream_default_soul_with_backup(self):
        home = self.root / "upstream-home"
        home.mkdir()
        defaults = home / "hermes-agent/hermes_cli/default_soul.py"
        defaults.parent.mkdir(parents=True)
        defaults.write_text('DEFAULT_SOUL_MD = "Upstream Hermes default soul\\n"\n', encoding="utf-8")
        (home / "SOUL.md").write_bytes(b"Upstream Hermes default soul\r\n")

        swaps, report = self.context.prepare_soul(home, self.source, self.root / "stage-upstream")
        self.assertEqual(report["status"], "replaced-with-backup")
        for _, prepared, target in swaps:
            self.context.atomic(target, prepared.read_bytes())
        self.assertEqual((home / "SOUL.md.bak").read_bytes(), b"Upstream Hermes default soul\r\n")
        self.assertEqual((home / "SOUL.md").read_bytes(), self.soul_path.read_bytes())

    def test_prepare_soul_preserves_user_custom_even_with_one_char_change(self):
        home = self.root / "custom-home"
        home.mkdir()
        legacy_bytes = b"# Legacy Official Nora\nold body\n"
        legacy_hash = hashlib.sha256(legacy_bytes.replace(b"\r\n", b"\n").strip()).hexdigest()
        # User modified just 1 character ("old body" -> "old bodz")
        custom_bytes = b"# Legacy Official Nora\nold bodz\n"
        (home / "SOUL.md").write_bytes(custom_bytes)

        with mock.patch.object(
            self.context,
            "LEGACY_SOUL_SHA256S",
            self.context.LEGACY_SOUL_SHA256S | {legacy_hash},
        ):
            swaps, report = self.context.prepare_soul(home, self.source, self.root / "stage-custom")
        self.assertEqual(report["status"], "preserved-existing")
        self.assertEqual([target.name for _, _, target in swaps], ["SOUL.nora-tavern.example.md"])
        for _, prepared, target in swaps:
            self.context.atomic(target, prepared.read_bytes())

        # Original SOUL.md has ZERO byte changes, no SOUL.md.bak created, example written
        self.assertEqual((home / "SOUL.md").read_bytes(), custom_bytes)
        self.assertFalse((home / "SOUL.md.bak").exists())
        self.assertEqual((home / "SOUL.nora-tavern.example.md").read_bytes(), self.soul_path.read_bytes())

    def test_packaging_layout_and_recovery_whitelist_for_voice_echo_and_soul_bak(self):
        layout_path = REPO_ROOT / "tooling/source-layout.json"
        if layout_path.is_file():
            layout = json.loads(layout_path.read_text(encoding="utf-8"))
            self.assertIn(["nora/plugins/", "ops/plugins/"], layout["rules"])

        bootstrap_src = _resolve_file("deployment/install/bootstrap.py", "ops/installer/bootstrap.py").read_text(encoding="utf-8")
        self.assertIn("ops/plugins/nora-voice-echo/plugin.yaml", bootstrap_src)
        self.assertIn("ops/plugins/nora-voice-echo/__init__.py", bootstrap_src)

        bundle_src = _resolve_file("deployment/update/bundle.py", "ops/updater/bundle.py").read_text(encoding="utf-8")
        self.assertIn("ops/plugins/nora-voice-echo/plugin.yaml", bundle_src)
        self.assertIn("ops/plugins/nora-voice-echo/__init__.py", bundle_src)

        release_src = _resolve_file("tooling/release/release-source.mjs", "ops/scripts/release-source.mjs").read_text(encoding="utf-8")
        self.assertIn("ops/plugins/nora-voice-echo/plugin.yaml", release_src)
        self.assertIn("ops/plugins/nora-voice-echo/__init__.py", release_src)
        self.assertIn("ops/plugins/nora-voice-echo/", release_src)

        recovery = _load_module("test_us002_recovery", "deployment/update/recovery.py", "ops/installer/update_recovery.py")
        self.assertIn("SOUL.md.bak", recovery.MANAGED)
        self.assertTrue(recovery.allowed_target("plugin-nora-voice-echo", "hermes", "plugins/nora-voice-echo"))
        self.assertTrue(recovery.allowed_target("nora-soul-0", "hermes", "SOUL.md.bak"))
        self.assertTrue(recovery.allowed_target("nora-soul-1", "hermes", "SOUL.md"))
        self.assertTrue(recovery.allowed_target("nora-soul-0", "hermes", "SOUL.nora-tavern.example.md"))
        self.assertFalse(recovery.allowed_target("plugin-other", "hermes", "plugins/other"))

    def test_projected_first_install_and_update_sync_voice_echo_and_soul_safely(self):
        installer_path = REPO_ROOT / "ops/installer/first_install.py"
        updater_path = REPO_ROOT / "ops/updater/update.py"
        if not (installer_path.is_file() and updater_path.is_file()):
            # Raw author tree without materialized external inputs: verify wiring in source
            install_src = (REPO_ROOT / "deployment/install/first_install.py").read_text(encoding="utf-8")
            update_src = (REPO_ROOT / "deployment/update/update.py").read_text(encoding="utf-8")
            self.assertIn("install_managed_plugins", install_src)
            self.assertIn("soul_upgrade_decision", install_src)
            self.assertIn("prepare_voice_echo_plugin_swap", update_src)
            self.assertIn("prepare_soul", update_src)
            return

        updater_dir = str(updater_path.parent)
        if updater_dir not in sys.path:
            sys.path.insert(0, updater_dir)
        installer = _load_module("test_us002_first_install", "deployment/install/first_install.py", "ops/installer/first_install.py")
        updater = _load_module("test_us002_updater", "deployment/update/update.py", "ops/updater/update.py")

        home = self.root / "projected-home"
        home.mkdir()
        # Pre-existing third-party plugin must stay untouched
        third_party = home / "plugins/user-custom-plugin/__init__.py"
        third_party.parent.mkdir(parents=True)
        third_party.write_text("# user plugin\n", encoding="utf-8")

        # Test install_managed_plugins
        installed = installer.install_managed_plugins(home, REPO_ROOT)
        self.assertTrue((home / "plugins/nora-voice-echo/plugin.yaml").is_file())
        self.assertTrue((home / "plugins/nora-voice-echo/__init__.py").is_file())
        self.assertEqual(third_party.read_text(encoding="utf-8"), "# user plugin\n")
        self.assertIn("nora-voice-echo", installed)

        # Test prepare_voice_echo_plugin_swap is idempotent when identical, and prepares swap when changed
        self.assertIsNone(updater.prepare_voice_echo_plugin_swap(home, REPO_ROOT, self.root / "swap-noop"))
        (home / "plugins/nora-voice-echo/__init__.py").write_text("# outdated\n", encoding="utf-8")
        swap = updater.prepare_voice_echo_plugin_swap(home, REPO_ROOT, self.root / "swap-update")
        self.assertIsNotNone(swap)
        self.assertEqual(swap[0], "plugin-nora-voice-echo")
        self.assertEqual(swap[2], home / "plugins/nora-voice-echo")

        # Test install_soul exact SHA-256 upgrade writes SOUL.md.bak (0o600) then new SOUL.md
        legacy_bytes = b"# Old official\nbody\n"
        legacy_hash = hashlib.sha256(legacy_bytes.replace(b"\r\n", b"\n").strip()).hexdigest()
        (home / "SOUL.md").write_bytes(legacy_bytes)
        with mock.patch.object(
            installer,
            "_managed_context_module",
            return_value=mock.Mock(
                soul_upgrade_decision=lambda *a, **kw: "upgrade-with-backup"
                if hashlib.sha256(a[1].replace(b"\r\n", b"\n").strip()).hexdigest() == legacy_hash
                else "preserve-custom",
            ),
        ):
            res = installer.install_soul(home, REPO_ROOT, replace=False, dedicated=False)
        self.assertEqual(res["status"], "replaced-with-backup")
        self.assertEqual((home / "SOUL.md.bak").read_bytes(), legacy_bytes)
        self.assertEqual((home / "SOUL.md").read_bytes(), self.soul_path.read_bytes())
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE((home / "SOUL.md.bak").stat().st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
