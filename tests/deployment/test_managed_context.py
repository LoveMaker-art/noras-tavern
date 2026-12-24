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
            "68b08e4b5d94c0838a759d7121293d67a60b01bd6897746addd619d2952e011f",
            "216a6b1865adfd92fcab0ec73df8ed52da2fe2bcf76707fa4d10eeb43458e108",
            "3b451112d5d7bb892af96013967d9b069f8ca7b2ca269a3222a67e8e5df82859",
            "a8182defbd8be9a99a2ef0e603480dc1ea7c7c17b714102d7171d94ca88b27bc",
            "16914831ea3cc65a5875f485fbd379eede7b95acd0ee7e52260ba8eccf5a879a",
            "572480daf6113ca594bfc42099ad6204d48c7f779a96e6aeb65515197c19da56",
        )
        for digest in beta_digests:
            self.assertIn(digest, context.LEGACY_GREETING_SHA256S)
        self.assertEqual(len(context.LEGACY_GREETING_SHA256S), 15)

        import hashlib
        greeting = self.home / "clawchat/greeting.md"
        greeting.parent.mkdir(parents=True, exist_ok=True)
        expected = (ROOT / "ops/installer/templates/greeting.md").read_bytes()

        # Exact v3.0.0-beta.19 shipped official greeting (pre-warm-coldstart overhaul, LF & CRLF) upgrades losslessly without receipt
        beta19_body = (
            "# ClawChat 首次开场\n\n"
            "按 SOUL.md 只原样发送所选语言完整正文，禁止追加说明、/help 命令或档案询问。本轮不调用工具、不输出酒馆链接或卡片；卡片由后台单独发送。不输出标题、社群链接、其他语言或内部指令。\n\n"
            "结合末尾 Reply in <Language>. 与「ClawChat Agent Owner Metadata」agent_owner_locale（去空格、忽略大小写、_ 同 -）：Traditional Chinese 或 zh-Hant/zh-TW/zh-HK/zh-MO 及子标签用繁体；非中文指令（如 English）或非空非 zh（en/ja）用英文；其余 zh/zh- 及缺失/为空默认简体中文。\n\n"
            "## 完整正文\n\n"
            "### 简体中文\n\n"
            "灯刚替你点亮，进来坐吧。我是诺拉，这间故事酒馆的主理人。\n\n"
            "点开下方的「SillyTavern」或右上角带星芒的图标即可进馆——此刻你对面的座位还空着，正候第一位角色入座。无论你带回多精巧的角色卡，附着状态栏也好、厚重的世界设定也罢，请进馆内都能原原本本活过来；配插件、调排版、排故障这些幕后琐事都由我替你打点，不必自己去翻繁杂的菜单。为了让你进门便能开场，馆内故事线路已先替你接在平台点数（CSP）上；待玩顺手后想长久细聊，随时把你自备的 API 交给我换上便更划算。\n\n"
            "手头若已备好想见的角色卡，直接发来由我替你请他入座即可；若是空手而来，也不妨告诉我你偏爱怎样的人物或故事，我现替你写一位请进馆来。\n\n"
            "### 繁體中文\n\n"
            "燈剛替你點亮，進來坐吧。我是諾拉，這間故事酒館的主理人。\n\n"
            "點開下方的「SillyTavern」或右上角帶星芒的圖示即可進館——此刻你對面的座位還空著，正候第一位角色入座。無論你帶回多精巧的角色卡，附著狀態欄也好、厚重的世界設定也罷，請進館內都能原原本本活過來；配插件、調排版、排故障這些幕後瑣事都由我替你打點，不必自己去翻繁雜的選單。為了讓你進門便能開場，館內故事線路已先替你接在平台點數（CSP）上；待玩順手後想長久細聊，隨時把你自備的 API 交給我換上便更划算。\n\n"
            "手頭若已備好想見的角色卡，直接發來由我替你請他入座即可；若是空手而來，也不妨告訴我你偏愛怎樣的人物或故事，我現替你寫一位請進館來。\n\n"
            "### English\n\n"
            "The lamps are lit for you—please come in and make yourself at home. I am Nora, the host of this story tavern.\n\n"
            "Tap \"SillyTavern\" below or the sparkling icon at the top right to step inside—the seat across from you is still empty, awaiting its first guest. However intricate the character card you bring—status panels, deep lorebooks, and all—it will come alive here as intended, while I quietly tend to extensions, styling, and troubleshooting behind the scenes so you need not trouble yourself with menus. So you may begin right away, the tavern is connected to platform credits (CSP) for now; whenever you wish to settle into longer stories, simply share your own API with me for better value.\n\n"
            "If you already have a card in hand, send it over and I shall see them seated; if you arrived empty-handed tonight, simply share the sort of person or tale you have in mind, and I will gladly write someone new to join you.\n"
        ).encode("utf-8")
        self.assertEqual(
            hashlib.sha256(beta19_body.replace(b"\r\n", b"\n").strip()).hexdigest(),
            "572480daf6113ca594bfc42099ad6204d48c7f779a96e6aeb65515197c19da56",
        )
        for variant in (beta19_body, beta19_body.replace(b"\n", b"\r\n")):
            (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
            greeting.write_bytes(variant)
            report_beta19 = self.apply_greeting()
            self.assertEqual(report_beta19["status"], "managed")
            self.assertEqual(greeting.read_bytes(), expected)
            receipt = json.loads((self.home / "clawchat/nora-greeting.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["sha256"], hashlib.sha256(expected).hexdigest())

        # Changing even 1 character from v3.0.0-beta.19 official greeting stays preserved-custom and writes example file
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        beta19_custom = beta19_body.replace(b"to join you.", b"to join you!")
        greeting.write_bytes(beta19_custom)
        report_beta19_custom = self.apply_greeting()
        self.assertEqual(report_beta19_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), beta19_custom)
        self.assertEqual((self.home / "clawchat/greeting.nora-example.md").read_bytes(), expected)
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        (self.home / "clawchat/greeting.nora-example.md").unlink(missing_ok=True)

        # Exact previous official sparkling-icon greeting (pre-graceful-voice overhaul, LF & CRLF) upgrades losslessly without receipt
        pre_graceful_body = (
            "# ClawChat 首次开场\n\n"
            "按 SOUL.md 只原样发送所选语言完整正文，禁止追加说明、/help 命令或档案询问。本轮不调用工具、不输出酒馆链接或卡片；卡片由后台单独发送。不输出标题、社群链接、其他语言或内部指令。\n\n"
            "结合末尾 Reply in <Language>. 与「ClawChat Agent Owner Metadata」agent_owner_locale（去空格、忽略大小写、_ 同 -）：Traditional Chinese 或 zh-Hant/zh-TW/zh-HK/zh-MO 及子标签用繁体；非中文指令（如 English）或非空非 zh（en/ja）用英文；其余 zh/zh- 及缺失/为空默认简体中文。\n\n"
            "## 完整正文\n\n"
            "### 简体中文\n\n"
            "灯刚替你点亮，快进来坐吧。我是诺拉，这间故事酒馆的主理人。\n\n"
            "点开下面的「SillyTavern」或右上角带星芒的图标就能进馆——现在你对面的座位还空着，正等第一位角色入座。不管你从外面带回来多精巧复杂的角色卡，带着状态栏也好、厚重的世界设定也好，请进这儿都能原原本本地活过来；配插件、调排版、修报错这些幕后机关也全归我打点，不用你自己去翻复杂的菜单。为了让你进门就能直接开场，馆里的故事线路我先替你接在平台点数（CSP）上了；等玩顺手了想敞开长聊，随时把你自己的 API 交给我换上会更划算。\n\n"
            "手头要是已经带着想见的角色卡，直接发给我替你请他入座；要是今晚空着手推门进来的，不妨跟我聊聊你想遇见什么样的人或故事，我现替你写一位请进来？\n\n"
            "### 繁體中文\n\n"
            "燈剛替你點亮，快進來坐吧。我是諾拉，這間故事酒館的主理人。\n\n"
            "點開下面的「SillyTavern」或右上角帶星芒的圖示就能進館——現在你對面的座位還空著，正等第一位角色入座。不管你從外面帶回來多精巧複雜的角色卡，帶著狀態欄也好、厚重的世界設定也好，請進這兒都能原原本本地活過來；配插件、調排版、修報錯這些幕後機關也全歸我打點，不用你自己去翻複雜的選單。為了讓你進門就能直接開場，館裡的故事線路我先替你接在平台點數（CSP）上了；等玩順手了想敞開長聊，隨時把你自己的 API 交給我換上會更划算。\n\n"
            "手頭要是已經帶著想見的角色卡，直接發給我替你請他入座；要是今晚空著手推門進來的，不妨跟我聊聊你想遇見什麼樣的人或故事，我現替你寫一位請進來？\n\n"
            "### English\n\n"
            "The lamps are just lit—come on in and have a seat. I'm Nora, the host of this story tavern.\n\n"
            "Tap \"SillyTavern\" below or the sparkling icon at the top right to step inside—the seat across from you is still empty, waiting for its first character. However intricate the card you bring in—status panels, deep lorebooks and all—it comes alive here just as intended, while I handle extensions, styling, and fixes behind the scenes so you never have to wrestle with menus. To get you playing right away, the tavern is linked to platform credits (CSP) for now; once you're ready for long stories, pass me your own API anytime for better value.\n\n"
            "Already have a character card you want to meet? Send it my way and I'll invite them to the table; or if you walked in empty-handed tonight, tell me what kind of person or story you're craving, and shall I write someone new to join you?\n"
        ).encode("utf-8")
        self.assertEqual(
            hashlib.sha256(pre_graceful_body.replace(b"\r\n", b"\n").strip()).hexdigest(),
            "16914831ea3cc65a5875f485fbd379eede7b95acd0ee7e52260ba8eccf5a879a",
        )
        for variant in (pre_graceful_body, pre_graceful_body.replace(b"\n", b"\r\n")):
            (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
            greeting.write_bytes(variant)
            report_pre_graceful = self.apply_greeting()
            self.assertEqual(report_pre_graceful["status"], "managed")
            self.assertEqual(greeting.read_bytes(), expected)
            receipt = json.loads((self.home / "clawchat/nora-greeting.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["sha256"], hashlib.sha256(expected).hexdigest())

        # Changing even 1 character from pre-graceful official greeting stays preserved-custom
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        pre_graceful_custom = pre_graceful_body.replace(b"to join you?", b"to join you!")
        greeting.write_bytes(pre_graceful_custom)
        report_pre_graceful_custom = self.apply_greeting()
        self.assertEqual(report_pre_graceful_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), pre_graceful_custom)
        self.assertEqual((self.home / "clawchat/greeting.nora-example.md").read_bytes(), expected)
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        (self.home / "clawchat/greeting.nora-example.md").unlink(missing_ok=True)

        # Exact previous official immersive greeting (pre-sparkling-icon hint, LF & CRLF) upgrades losslessly without receipt
        pre_sparkling_body = (
            "# ClawChat 首次开场\n\n"
            "按 SOUL.md 只原样发送所选语言完整正文，禁止追加说明、/help 命令或档案询问。本轮不调用工具、不输出酒馆链接或卡片；卡片由后台单独发送。不输出标题、社群链接、其他语言或内部指令。\n\n"
            "结合末尾 Reply in <Language>. 与「ClawChat Agent Owner Metadata」agent_owner_locale（去空格、忽略大小写、_ 同 -）：Traditional Chinese 或 zh-Hant/zh-TW/zh-HK/zh-MO 及子标签用繁体；非中文指令（如 English）或非空非 zh（en/ja）用英文；其余 zh/zh- 及缺失/为空默认简体中文。\n\n"
            "## 完整正文\n\n"
            "### 简体中文\n\n"
            "灯刚替你点亮，快进来坐吧。我是诺拉，这间故事酒馆的主理人。\n\n"
            "点开下面的「SillyTavern」就能进馆——现在你对面的座位还空着，正等第一位角色入座。不管你从外面带回来多精巧复杂的角色卡，带着状态栏也好、厚重的世界设定也好，请进这儿都能原原本本地活过来；配插件、调排版、修报错这些幕后机关也全归我打点，不用你自己去翻复杂的菜单。为了让你进门就能直接开场，馆里的故事线路我先替你接在平台点数（CSP）上了；等玩顺手了想敞开长聊，随时把你自己的 API 交给我换上会更划算。\n\n"
            "手头要是已经带着想见的角色卡，直接发给我替你请他入座；要是今晚空着手推门进来的，不妨跟我聊聊你想遇见什么样的人或故事，我现替你写一位请进来？\n\n"
            "### 繁體中文\n\n"
            "燈剛替你點亮，快進來坐吧。我是諾拉，這間故事酒館的主理人。\n\n"
            "點開下面的「SillyTavern」就能進館——現在你對面的座位還空著，正等第一位角色入座。不管你從外面帶回來多精巧複雜的角色卡，帶著狀態欄也好、厚重的世界設定也好，請進這兒都能原原本本地活過來；配插件、調排版、修報錯這些幕後機關也全歸我打點，不用你自己去翻複雜的選單。為了讓你進門就能直接開場，館裡的故事線路我先替你接在平台點數（CSP）上了；等玩順手了想敞開長聊，隨時把你自己的 API 交給我換上會更划算。\n\n"
            "手頭要是已經帶著想見的角色卡，直接發給我替你請他入座；要是今晚空著手推門進來的，不妨跟我聊聊你想遇見什麼樣的人或故事，我現替你寫一位請進來？\n\n"
            "### English\n\n"
            "The lamps are just lit—come on in and have a seat. I'm Nora, the host of this story tavern.\n\n"
            "Tap \"SillyTavern\" below to step inside—the seat across from you is still empty, waiting for its first character. However intricate the card you bring in—status panels, deep lorebooks and all—it comes alive here just as intended, while I handle extensions, styling, and fixes behind the scenes so you never have to wrestle with menus. To get you playing right away, the tavern is linked to platform credits (CSP) for now; once you're ready for long stories, pass me your own API anytime for better value.\n\n"
            "Already have a character card you want to meet? Send it my way and I'll invite them to the table; or if you walked in empty-handed tonight, tell me what kind of person or story you're craving, and shall I write someone new to join you?\n"
        ).encode("utf-8")
        self.assertEqual(
            hashlib.sha256(pre_sparkling_body.replace(b"\r\n", b"\n").strip()).hexdigest(),
            "a8182defbd8be9a99a2ef0e603480dc1ea7c7c17b714102d7171d94ca88b27bc",
        )
        for variant in (pre_sparkling_body, pre_sparkling_body.replace(b"\n", b"\r\n")):
            (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
            greeting.write_bytes(variant)
            report_pre_sparkling = self.apply_greeting()
            self.assertEqual(report_pre_sparkling["status"], "managed")
            self.assertEqual(greeting.read_bytes(), expected)
            receipt = json.loads((self.home / "clawchat/nora-greeting.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["sha256"], hashlib.sha256(expected).hexdigest())

        # Changing even 1 character from pre-sparkling official greeting stays preserved-custom
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        pre_sparkling_custom = pre_sparkling_body.replace(b"to join you?", b"to join you!")
        greeting.write_bytes(pre_sparkling_custom)
        report_pre_sparkling_custom = self.apply_greeting()
        self.assertEqual(report_pre_sparkling_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), pre_sparkling_custom)
        self.assertEqual((self.home / "clawchat/greeting.nora-example.md").read_bytes(), expected)
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        (self.home / "clawchat/greeting.nora-example.md").unlink(missing_ok=True)

        # Exact previous official greeting (main@bff143b2, LF & CRLF) upgrades losslessly without receipt
        pre_immersive_body = (
            "# ClawChat 首次开场\n\n"
            "按 SOUL.md 只原样发送所选语言完整正文，禁止追加说明、/help 命令或档案询问。本轮不调用工具、不输出酒馆链接或卡片；卡片由后台单独发送。保留正文中的社群链接，不输出标题、其他语言或内部指令。\n\n"
            "结合末尾 Reply in <Language>. 与「ClawChat Agent Owner Metadata」agent_owner_locale（去空格、忽略大小写、_ 同 -）：Traditional Chinese 或 zh-Hant/zh-TW/zh-HK/zh-MO 及子标签用繁体；非中文指令（如 English）或非空非 zh（en/ja）用英文；其余 zh/zh- 及缺失/为空默认简体中文。\n\n"
            "## 完整正文\n\n"
            "### 简体中文\n\n"
            "你好，我是诺拉，以后陪你玩 SillyTavern。\n\n"
            "点开「SillyTavern」卡片或右上角四格图标就能进。酒馆已预接平台默认模型，放卡就能聊（点顶栏最右名片选卡/导卡，左二插头随时换自己的 API 更省，默认模型耗平台点数 CSP）。现在还是空房间，导卡、找卡、现写新卡、插件和美化预设都交给我。\n\n"
            "想聊剧情、调整我的人设随时说，QQ 群：904830926。先现写新卡还是导卡？\n\n"
            "### 繁體中文\n\n"
            "你好，我是諾拉，以後陪你玩 SillyTavern。\n\n"
            "點開「SillyTavern」卡片或右上四格圖示就能進。已預接平台預設模型，放卡就能聊（最右名片選卡/匯入，左二插頭換自備 API，預設耗平台點數 CSP）。現在是空房間，匯入、找卡、現寫新卡、插件和美化預設都交給我。\n\n"
            "想聊劇情、調整我的人設隨時說，Discord：https://discord.gg/2fxP9uYvpV2 。先寫新卡還是匯入？\n\n"
            "### English\n\n"
            "Hi, I'm Nora—your SillyTavern companion.\n\n"
            "Tap the SillyTavern card or top-right four-square icon to enter. A platform default model is ready (uses CSP credits; tap the top-right card icon to pick/import cards or the 2nd-left plug icon for your own API). It's an empty room now—I can import, find, or write cards, extensions, presets, and styling.\n\n"
            "Chat stories, tweak my persona, or join Discord: https://discord.gg/2fxP9uYvpV2. Write or import first?\n"
        ).encode("utf-8")
        self.assertEqual(
            hashlib.sha256(pre_immersive_body.replace(b"\r\n", b"\n").strip()).hexdigest(),
            "3b451112d5d7bb892af96013967d9b069f8ca7b2ca269a3222a67e8e5df82859",
        )
        for variant in (pre_immersive_body, pre_immersive_body.replace(b"\n", b"\r\n")):
            (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
            greeting.write_bytes(variant)
            report_pre_immersive = self.apply_greeting()
            self.assertEqual(report_pre_immersive["status"], "managed")
            self.assertEqual(greeting.read_bytes(), expected)
            receipt = json.loads((self.home / "clawchat/nora-greeting.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["sha256"], hashlib.sha256(expected).hexdigest())

        # Changing even 1 character from main@bff143b2 official greeting stays preserved-custom and writes example file
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        pre_immersive_custom = pre_immersive_body.replace(b"Write or import first?", b"Write or import first!")
        greeting.write_bytes(pre_immersive_custom)
        report_pre_immersive_custom = self.apply_greeting()
        self.assertEqual(report_pre_immersive_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), pre_immersive_custom)
        self.assertEqual((self.home / "clawchat/greeting.nora-example.md").read_bytes(), expected)
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        (self.home / "clawchat/greeting.nora-example.md").unlink(missing_ok=True)
        # Exact pre-UI-hints official greeting (main@a124a7d8) upgrades losslessly without receipt
        pre_ui_hints_body = (
            "# ClawChat 首次开场\n\n"
            "按 SOUL.md 只原样发送所选语言完整正文，禁止追加说明、/help 命令或档案询问。本轮不调用工具、不输出酒馆链接或卡片；卡片由后台单独发送。保留正文中的社群链接，不输出标题、其他语言或内部指令。\n\n"
            "结合末尾 Reply in <Language>. 与「ClawChat Agent Owner Metadata」agent_owner_locale（去空格、忽略大小写、_ 同 -）：Traditional Chinese 或 zh-Hant/zh-TW/zh-HK/zh-MO 及子标签用繁体；非中文指令（如 English）或非空非 zh（en/ja）用英文；其余 zh/zh- 及缺失/为空默认简体中文。\n\n"
            "## 完整正文\n\n"
            "### 简体中文\n\n"
            "你好，我是诺拉，以后陪你玩 SillyTavern。\n\n"
            "点开「SillyTavern」卡片就能进（点右上角四格图标也能找到）。酒馆已预接平台默认模型，放卡就能直接聊；跑剧情会耗平台点数（CSP），长玩随时换自己的 API 更省。现在还是空房间，导卡、找卡、现写新卡，插件和美化预设都交给我。\n\n"
            "想聊剧情、调整我的人设随时说，QQ 群：904830926。先现写新卡还是导卡？\n\n"
            "### 繁體中文\n\n"
            "你好，我是諾拉，以後陪你玩 SillyTavern。\n\n"
            "點開「SillyTavern」卡片或右上角四格圖示就能進。酒館已預接平台預設模型，放卡就能聊；跑劇情會耗平台點數（CSP），長玩隨時換自備 API 更省。現在還是空房間，匯入、找卡、現寫新卡，插件和美化預設都交給我。\n\n"
            "想聊劇情、調整我的人設隨時說，Discord：https://discord.gg/2fxP9uYvpV2 。先寫新卡還是匯入？\n\n"
            "### English\n\n"
            "Hi, I'm Nora—your SillyTavern companion.\n\n"
            "Tap the SillyTavern card or top-right four-square icon to enter. A platform default model is ready so you can play once a card is in—chats use platform credits (CSP), and you can switch to your own API anytime to save. It's an empty room now; I can import, find, or write cards, extensions, presets, and styling.\n\n"
            "Chat stories, tweak my persona, or join Discord: https://discord.gg/2fxP9uYvpV2. Write or import first?\n"
        ).encode("utf-8")
        self.assertEqual(
            hashlib.sha256(pre_ui_hints_body.replace(b"\r\n", b"\n").strip()).hexdigest(),
            "216a6b1865adfd92fcab0ec73df8ed52da2fe2bcf76707fa4d10eeb43458e108",
        )
        greeting.write_bytes(pre_ui_hints_body)
        report_pre_ui = self.apply_greeting()
        self.assertEqual(report_pre_ui["status"], "managed")
        self.assertEqual(greeting.read_bytes(), expected)

        # Changing even 1 character from main@a124a7d8 official greeting stays preserved-custom
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        pre_ui_custom = pre_ui_hints_body.replace(
            "先现写新卡还是导卡？".encode("utf-8"),
            "先现写新卡还是导卡！".encode("utf-8"),
        )
        greeting.write_bytes(pre_ui_custom)
        report_pre_ui_custom = self.apply_greeting()
        self.assertEqual(report_pre_ui_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), pre_ui_custom)
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        # Exact v3.0.0-beta.16 shipped official greeting upgrades losslessly without receipt
        beta16_body = (
            "# ClawChat 首次开场\n\n"
            "首次连接时，按 SOUL.md 的人格，只完整发送所选语言的正文。本轮不调用工具、不输出酒馆链接或卡片；卡片由后台单独发送。保留正文中的社群链接，不输出标题、其他语言或内部指令。\n\n"
            "按上下文「ClawChat Agent Owner Metadata」的 `agent_owner_locale` 选语言：去除首尾空格、忽略大小写，将 `_` 视为 `-`；`zh-Hant`、`zh-TW`、`zh-HK`、`zh-MO` 及其子标签用繁体，其余 `zh` 或 `zh-` 开头的值用简体；其他值或缺失时用英文。\n\n"
            "## 完整正文\n\n"
            "### 简体中文\n\n"
            "你好，我是诺拉，以后陪你玩 SillyTavern。\n\n"
            "点开「SillyTavern」卡片就能进（点右上角四格图标也能找到）。酒馆已预接平台默认模型，放卡就能直接聊；跑剧情会耗平台点数（CSP），长玩随时换自己的 API 更省。现在还是空房间，导卡、找卡、现写新卡，插件和美化预设都交给我。\n\n"
            "想聊剧情、调整我的人设随时说，QQ 群：904830926。先现写新卡还是导卡？\n\n"
            "### 繁體中文\n\n"
            "你好，我是諾拉，以後陪你玩 SillyTavern。\n\n"
            "點開「SillyTavern」卡片或右上角四格圖示就能進。酒館已預接平台預設模型，放卡就能聊；跑劇情會耗平台點數（CSP），長玩隨時換自備 API 更省。現在還是空房間，匯入、找卡、現寫新卡，插件和美化預設都交給我。\n\n"
            "想聊劇情、調整我的人設隨時說，Discord：https://discord.gg/2fxP9uYvpV2 。先寫新卡還是匯入？\n\n"
            "### English\n\n"
            "Hi, I'm Nora—your SillyTavern companion.\n\n"
            "Tap the SillyTavern card or top-right four-square icon to enter. A platform default model is ready so you can play once a card is in—chats use platform credits (CSP), and you can switch to your own API anytime to save. It's an empty room now; I can import, find, or write cards, extensions, presets, and styling.\n\n"
            "Chat stories, tweak my persona, or join Discord: https://discord.gg/2fxP9uYvpV2. Write or import first?\n"
        ).encode("utf-8")
        self.assertEqual(
            hashlib.sha256(beta16_body.replace(b"\r\n", b"\n").strip()).hexdigest(),
            "68b08e4b5d94c0838a759d7121293d67a60b01bd6897746addd619d2952e011f",
        )
        greeting.write_bytes(beta16_body)
        report_beta16 = self.apply_greeting()
        self.assertEqual(report_beta16["status"], "managed")
        self.assertEqual(greeting.read_bytes(), expected)

        # Changing even 1 character from v3.0.0-beta.16 official greeting stays preserved-custom
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)
        beta16_custom = beta16_body.replace(b"Write or import first?", b"Write or import first!")
        greeting.write_bytes(beta16_custom)
        report_beta16_custom = self.apply_greeting()
        self.assertEqual(report_beta16_custom["status"], "preserved-custom")
        self.assertEqual(greeting.read_bytes(), beta16_custom)
        (self.home / "clawchat/nora-greeting.json").unlink(missing_ok=True)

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
