import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from contextlib import ExitStack
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ops/updater"))
import managed_context as context


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


INSTALLER = load("context_first_install", "ops/installer/first_install.py")
UPDATER = load("context_update", "ops/updater/update.py")
STORIES = load("context_stories", "ops/skills/creative/nora-cardforge/scripts/starter-story.py")
DOCUMENT = (ROOT / "ops/skills/agents-tavern.md").read_bytes()


class ManagedContextTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()

    def test_full_replacement_keeps_only_one_previous_revision_and_noop_preserves_it(self):
        path, backup = [self.home / name for name in context.AGENTS_FILES]
        old = b"# Personal\nold rules\n<!-- BEGIN TAVERN SKILLS -->\nold managed\n<!-- END TAVERN SKILLS -->\nextra rules\n"
        path.write_bytes(old)
        INSTALLER.install_agents(self.home, DOCUMENT.decode())
        self.assertEqual(path.read_bytes(), DOCUMENT)
        self.assertEqual(backup.read_bytes(), old)
        context.install_agents(self.home, DOCUMENT)
        self.assertEqual(backup.read_bytes(), old)
        next_document = DOCUMENT + b"\n# Next revision\n"
        context.install_agents(self.home, next_document)
        self.assertEqual(backup.read_bytes(), DOCUMENT)
        self.assertEqual(sorted(p.name for p in self.home.iterdir()), ["AGENTS.md", "AGENTS.md.bak"])
        self.assertEqual(UPDATER.merged_agents(self.home, DOCUMENT), DOCUMENT)

    def test_empty_legacy_or_symlink_targets_fail_without_modification(self):
        path = self.home / "AGENTS.md"
        path.write_bytes(b"keep")
        for invalid in (b"", b" \n", b"<!-- BEGIN TAVERN SKILLS -->\nold block"):
            with self.assertRaises(RuntimeError):
                context.install_agents(self.home, invalid)
            self.assertEqual(path.read_bytes(), b"keep")
        outside = self.root / "outside"
        outside.write_bytes(b"outside")
        (self.home / "AGENTS.md.bak").symlink_to(outside)
        with self.assertRaises(RuntimeError):
            context.install_agents(self.home, DOCUMENT)
        self.assertEqual(path.read_bytes(), b"keep")
        self.assertEqual(outside.read_bytes(), b"outside")

    def test_rollback_restores_both_original_document_and_previous_backup(self):
        for existing in (False, True):
            for name in context.AGENTS_FILES:
                (self.home / name).unlink(missing_ok=True)
                if existing:
                    (self.home / name).write_text("original " + name)
            snapshot = self.root / str(existing)
            context.snapshot_agents(self.home, snapshot)
            context.install_agents(self.home, DOCUMENT)
            context.restore_agents(self.home, snapshot)
            for name in context.AGENTS_FILES:
                self.assertEqual((self.home / name).exists(), existing)
                if existing:
                    self.assertEqual((self.home / name).read_text(), "original " + name)

    def apply_greeting(self):
        with tempfile.TemporaryDirectory(dir=self.root) as temporary:
            swaps, report = context.prepare_greeting(self.home, ROOT, Path(temporary))
            for _, source, target in swaps:
                context.atomic(target, source.read_bytes())
            return report

    def test_greeting_matches_template_and_preserves_later_user_edits(self):
        report = self.apply_greeting()
        self.assertEqual(report["status"], "managed")
        greeting = self.home / "clawchat/greeting.md"
        expected = (ROOT / "ops/installer/templates/greeting.md").read_bytes()
        self.assertEqual(greeting.read_bytes(), expected)
        self.apply_greeting()
        greeting.write_text("My own greeting")
        self.assertEqual(self.apply_greeting()["status"], "preserved-custom")
        self.assertEqual(greeting.read_text(), "My own greeting")
        self.assertEqual((self.home / "clawchat/greeting.nora-example.md").read_bytes(), expected)
        self.assertFalse((self.home / "tavern-state/imports").exists())

    def test_unmodified_legacy_1x_greeting_refreshes_without_receipt(self):
        greeting = self.home / "clawchat/greeting.md"
        greeting.parent.mkdir(parents=True, exist_ok=True)
        # Reconstruct the exact 1.x default greeting (with Story Profile) without nora-greeting.json
        expected = (ROOT / "ops/installer/templates/greeting.md").read_text(encoding="utf-8")
        legacy_1x = (
            expected
            .replace(
                "看到「SillyTavern」入口卡片后，点开就能进入酒馆。平时也可以点击聊天界面右上角的四格图标，再选择「SillyTavern」打开酒馆。\n\n想调整我的人设或说话风格，直接在聊天里告诉我就好。\n\n想让我替你准备角色卡、世界书或开场，直接告诉我就好。遇到问题，也可以随时问我。",
                "看到「Tavern」入口卡片后，点开就能进入酒馆。平时也可以点击聊天界面右上角的四格图标，再选择「Tavern」打开酒馆。\n\n同一菜单里的「Story Profile」记录着你的喜好，也能修改我的人设。\n\n想让我替你准备世界、角色或开场，直接告诉我就好。遇到问题，也可以随时问我。",
            )
            .replace(
                "看到「SillyTavern」入口卡片後，點開就能進入酒館。平時也可以點擊聊天介面右上角的四格圖示，再選擇「SillyTavern」打開酒館。\n\n想調整我的人設或說話風格，直接在聊天裡告訴我就好。\n\n想讓我替你準備角色卡、世界書或開場，直接告訴我就好。遇到問題，也可以隨時問我。",
                "看到「Tavern」入口卡片後，點開就能進入酒館。平時也可以點擊聊天介面右上角的四格圖示，再選擇「Tavern」打開酒館。\n\n同一選單裡的「Story Profile」記錄著你的喜好，也能修改我的人設。\n\n想讓我替你準備世界、角色或開場，直接告訴我就好。遇到問題，也可以隨時問我。",
            )
            .replace(
                "When the SillyTavern entry card appears, tap it to enter. You can also open SillyTavern anytime by tapping the four-square icon in the top-right corner of this chat, then choosing \"SillyTavern.\"\n\nIf you ever want to adjust my persona or how I talk, just tell me right here in chat.\n\nTell me if you'd like me to prepare a character card, worldbook, or opening scene. If you run into trouble, you can always ask me.",
                "When the Tavern entry card appears, tap it to enter. You can also open Tavern anytime by tapping the four-square icon in the top-right corner of this chat, then choosing \"Tavern.\"\n\n\"Story Profile\" in the same menu keeps track of your preferences and lets you change my persona.\n\nTell me if you'd like me to prepare a world, its characters, or an opening scene. If you run into trouble, you can always ask me.",
            )
        )
        greeting.write_text(legacy_1x, encoding="utf-8")
        report = self.apply_greeting()
        self.assertEqual(report["status"], "managed")
        self.assertEqual(greeting.read_text(encoding="utf-8"), expected)

    def test_early_1x_cloud_greeting_hashes_are_recognized(self):
        # Historical shipped 1.x defaults (2026-09-05 cloud image, 2026-09-08, 2026-09-09..10, 2026-09-10)
        for digest in (
            "a495f320e162efd6a48bee5f7fdba24b7f19bb0771d7ea6a4a5ec526188eadb8",
            "80cbab5aea97bd4508b2b75450e11e46b5537be19c7f4a921cfc5d6c57e47358",
            "5f7432e99544d10216d386e840837e9ee9f338e1d9388f32114dbd85c14a8bdd",
            "d58de3cf2e4e6773599f627b2892dacd6c96122a68c6af6d5b25405065213e57",
        ):
            self.assertIn(digest, context.LEGACY_GREETING_SHA256S)

    def test_v2_v3_beta_official_greeting_hashes_refresh_losslessly_and_preserve_custom_edits(self):
        beta_digests = (
            "96dc517bc158e03facb6f92dfc19db63912dd22b85b1f8f4690d8a430c1b1f1d",
            "7e651e31bf00eb8cae09d3233419613c95c3302a2ca7ec8a84bf4ac9a079ec3f",
            "f877f9cbc7c9e4c7f815df2e30694323055ac6a86950bcce1864a5f15dfafe8e",
            "54da0fe92382d60f21a931fe8b848805f7869cac6aed37ed2fff8f5bb3314b03",
            "db5155fbd617b76ec729762b6a4042ff611d9355cdce73b0b5ddaa7aeba9b2f6",
        )
        for digest in beta_digests:
            self.assertIn(digest, context.LEGACY_GREETING_SHA256S)

        import hashlib
        greeting = self.home / "clawchat/greeting.md"
        greeting.parent.mkdir(parents=True, exist_ok=True)
        expected = (ROOT / "ops/installer/templates/greeting.md").read_bytes()
        # Synthetic beta greeting matching a whitelisted normalized SHA-256 refreshes cleanly
        beta_body = b"Legacy beta official greeting\r\n"
        beta_hash = hashlib.sha256(beta_body.replace(b"\r\n", b"\n").strip()).hexdigest()
        greeting.write_bytes(beta_body)
        with patch.object(context, "LEGACY_GREETING_SHA256S", context.LEGACY_GREETING_SHA256S | {beta_hash}):
            report = self.apply_greeting()
        self.assertEqual(report["status"], "managed")
        self.assertEqual(greeting.read_bytes(), expected)

        # Changing even 1 character from a whitelisted beta greeting stays preserved-custom
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        custom_body = b"Legacy beta official greetinX\n"
        greeting.write_bytes(custom_body)
        with patch.object(context, "LEGACY_GREETING_SHA256S", context.LEGACY_GREETING_SHA256S | {beta_hash}):
            report_custom = self.apply_greeting()
        self.assertEqual(report_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), custom_body)

    def test_greeting_rejects_directory_escape(self):
        outside = self.root / "outside"
        outside.mkdir()
        (self.home / "clawchat").symlink_to(outside, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            self.apply_greeting()
        self.assertEqual(list(outside.iterdir()), [])

    def test_optional_stories_stage_in_standalone_instance_without_importing(self):
        self.apply_greeting()
        (self.home / "config.yaml").write_bytes(INSTALLER.render_mcp(self.home, self.home, 18765))
        resources = ROOT / "ops/skills/creative/nora-cardforge/resources/starter-stories"
        for story in ("suzhou-rain", "xiamen-breeze"):
            result = STORIES.stage(self.home, resources, story, "request-1")
            self.assertFalse(result["imported"])
            self.assertTrue(Path(result["filePath"]).is_relative_to(self.home / "tavern-state/imports"))
            self.assertEqual(result, STORIES.stage(self.home, resources, story, "request-1"))
        self.assertFalse((self.home / "tavern-state/native/default-user/characters").exists())

    def installation_fixture(self):
        source = self.root / "source"
        (source / "app").mkdir(parents=True)
        (source / "nora-mcp").mkdir()
        (source / "app/.tavern-release-version").write_text("2.2.10")
        for name in ("app/native_lifecycle.py", "app/native-runtime.json",
                     "ops/updater/managed_context.py", "ops/updater/clawchat_greeting_patch.py",
                     "ops/installer/templates/greeting.md", "ops/installer/templates/SOUL.md",
                     "ops/skills/agents-tavern.md", "ops/scripts/nora-instance.py",
                     "ops/hooks/tavern-liveware-register/HOOK.yaml", "ops/hooks/tavern-liveware-register/handler.py",
                     "ops/hooks/tavern-liveware-register/run.sh",
                     "ops/plugins/nora-voice-echo/plugin.yaml", "ops/plugins/nora-voice-echo/__init__.py"):
            target = source / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, target)
        engine = source / "app/engine/sillytavern"
        engine.mkdir(parents=True)
        (engine / "package.json").write_text(json.dumps({"dependencies": {}}))
        (self.home / "config.yaml").write_text("unrelated: preserve\n")
        (self.home / "AGENTS.md").write_bytes(b"old rules")
        (self.home / "AGENTS.md.bak").write_bytes(b"previous rules")
        (self.home / "SOUL.md").write_bytes(b"custom soul")
        (self.home / "USER.md").write_bytes(b"user memory")
        return SimpleNamespace(apply=True, confirm=True, hermes_home=self.home,
                               source_root=source, force_first_install=True, replace_soul=False,
                               nora_home=self.root, install_root=self.home, dedicated_nora=False,
                               port=18765, skip_liveware=True)

    def test_first_install_success_and_retry_do_not_duplicate_rules_or_backups(self):
        args = self.installation_fixture()
        with patch.object(INSTALLER, "prepare_skills", return_value={}), \
             patch.object(INSTALLER, "start_tavern", return_value={"health": {"ok": True}}), \
             patch.object(INSTALLER, "install_update_check", return_value={"status": "installed"}), \
             patch("builtins.print"):
            INSTALLER.install(args)
            INSTALLER.install(args)
            INSTALLER.install(args)
        self.assertEqual((self.home / "AGENTS.md").read_bytes(), DOCUMENT)
        self.assertEqual((self.home / "AGENTS.md.bak").read_bytes(), b"old rules")
        self.assertEqual((self.home / "SOUL.md").read_bytes(), b"custom soul")
        self.assertEqual((self.home / "USER.md").read_bytes(), b"user memory")
        self.assertEqual(list(self.home.rglob("agents-rollback")), [])
        self.assertEqual(len(list(self.home.rglob("AGENTS.md.bak"))), 1)

    def test_first_install_failure_restores_context_and_removes_new_greeting(self):
        args = self.installation_fixture()
        with patch.object(INSTALLER, "prepare_skills", return_value={}), \
             patch.object(INSTALLER, "start_tavern", side_effect=RuntimeError("failed startup")), \
             patch.object(INSTALLER, "install_update_check", return_value={"status": "installed"}), \
             patch.object(INSTALLER, "stop_install_runtime", return_value={"offline": True}) as stop:
            with self.assertRaisesRegex(RuntimeError, "failed startup") as failure:
                INSTALLER.install(args)
        stop.assert_called_once_with(args.install_root)
        self.assertEqual(failure.exception.first_install_recovery["status"], "restored")
        self.assertEqual((self.home / "AGENTS.md").read_bytes(), b"old rules")
        self.assertEqual((self.home / "AGENTS.md.bak").read_bytes(), b"previous rules")
        self.assertEqual((self.home / "SOUL.md").read_bytes(), b"custom soul")
        self.assertFalse((self.home / "clawchat/greeting.md").exists())
        self.assertFalse((self.home / "scripts/nora-instance.py").exists())

    def test_real_updater_transaction_replaces_or_rolls_back_agents_and_greeting(self):
        import bundle
        for failure in (False, True):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as temporary:
                case = Path(temporary).resolve()
                home = case / "home"
                home.mkdir()
                (home / "apps/tavern-runtime").mkdir(parents=True)
                (home / "apps/tavern-runtime/native-runtime.json").write_text("{}")
                (home / "tavern-state").mkdir()
                (home / "skills").mkdir()
                (home / "AGENTS.md").write_bytes(b"old rules")
                (home / "AGENTS.md.bak").write_bytes(b"previous rules")
                (home / "config.yaml").write_bytes(b"unrelated: preserve\n")
                os.environ["TAVERN_DATA_ROOT"] = str(home)
                def extract(_release, source, _manifest, **_kwargs):
                    for name in ("ops/skills/agents-tavern.md", "ops/installer/templates/greeting.md",
                                 "ops/scripts/nora-instance.py", "ops/updater/managed_context.py",
                                 "ops/updater/clawchat_greeting_patch.py"):
                        target = source / name
                        target.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(ROOT / name, target)
                    return {"changedModules": []}
                original_loader = UPDATER.module_at
                def modules(name, path):
                    if name == "simple_service_manager":
                        return SimpleNamespace(ManagedService=SimpleNamespace(discover=lambda *_: None))
                    if name == "simple_skill_names":
                        return SimpleNamespace(RETIRED=())
                    return original_loader(name, path)
                original_write = UPDATER.json_write
                def write(path, value):
                    if failure and path.name == "installed.json":
                        raise RuntimeError("test receipt failure")
                    return original_write(path, value)
                with ExitStack() as stack:
                    for name, value in {"python_layout": None, "changed_roots": set(),
                                        "roots_with_unmanaged_files": set(), "prepare_dependencies": {},
                                        "prepare_skills": {}, "prepare_host_hook_swap": None,
                                        "prepare_voice_echo_plugin_swap": None,
                                        "port_open": True, "render_mcp": b"unrelated: preserve\n"}.items():
                        stack.enter_context(patch.object(UPDATER, name, return_value=value))
                    stack.enter_context(patch.object(UPDATER, "module_at", side_effect=modules))
                    stack.enter_context(patch.object(UPDATER, "json_write", side_effect=write))
                    stack.enter_context(patch.object(bundle, "read_bundle", return_value={"versions": {"tavern": "2.2.10"}, "commit": "test"}))
                    stack.enter_context(patch.object(bundle, "extract_bundle", side_effect=extract))
                    stack.enter_context(patch("builtins.print"))
                    args = SimpleNamespace(home=home, install_root=home, release_dir=case, manifest_sha256="test")
                    if failure:
                        with self.assertRaisesRegex(RuntimeError, "test receipt failure"):
                            UPDATER.install(args)
                    else:
                        UPDATER.install(args)
                        UPDATER.install(args)
                self.assertEqual((home / "AGENTS.md").read_bytes(), b"old rules" if failure else DOCUMENT)
                self.assertEqual((home / "AGENTS.md.bak").read_bytes(), b"previous rules" if failure else b"old rules")
                self.assertEqual((home / "config.yaml").read_bytes(), b"unrelated: preserve\n")
                self.assertEqual((home / "clawchat/greeting.md").exists(), not failure)
                snapshots = list(home.rglob("agents-rollback"))
                if failure:
                    self.assertEqual(len(snapshots), 1)
                    self.assertEqual((snapshots[0] / "AGENTS.md").read_bytes(), b"old rules")
                    self.assertEqual((snapshots[0] / "AGENTS.md.bak").read_bytes(), b"previous rules")
                else:
                    self.assertEqual(snapshots, [])
                self.assertEqual(len(list(home.rglob("AGENTS.md.bak"))), 2 if failure else 1)
