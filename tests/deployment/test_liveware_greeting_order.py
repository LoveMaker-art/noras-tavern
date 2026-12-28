import asyncio
import ast
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch, Mock, AsyncMock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ops/updater"))
import liveware_integration as integration
import liveware_notice as notice
import clawchat_greeting_patch as gateway_patch


class GreetingOrderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)

    def test_runtime_starts_before_registration(self):
        calls = []
        with patch.object(integration, "start_runtime", side_effect=lambda *_, **__: calls.append("runtime")), \
             patch.object(integration, "ensure", side_effect=lambda *_, **__: calls.append("apps") or {"status": "pending"}):
            self.assertEqual(integration.startup(self.home)["status"], "pending")
        self.assertEqual(calls, ["runtime", "apps"])

    def test_runtime_retries_before_registration(self):
        with patch.object(integration, "start_runtime", side_effect=[OSError("temporary"), 0]) as start, \
             patch.object(integration.time, "sleep"), \
             patch.object(integration, "ensure", return_value={"status": "pending"}) as register:
            integration.startup(self.home)
        self.assertEqual(start.call_count, 2)
        register.assert_called_once()

    def test_runtime_failure_never_registers(self):
        with patch.object(integration, "RETRY_DELAYS", (0, 0)), \
             patch.object(integration, "start_runtime", side_effect=OSError("offline")), \
             patch.object(integration, "ensure") as register:
            self.assertEqual(integration.startup(self.home)["status"], "runtime-start-failed")
        register.assert_not_called()

    def test_success_order_runtime_apps_verified_notice(self):
        calls = []
        with patch.object(integration, "start_runtime", side_effect=lambda *_, **__: calls.append("runtime")), \
             patch.object(integration, "ensure", side_effect=lambda *_, **__: calls.append("apps") or {"status": "updated"}), \
             patch.object(integration, "verified_entry", side_effect=lambda *_, **__: calls.append("verify") or {"status": "ready"}), \
             patch.object(notice, "notify_ready", side_effect=lambda *_, **__: calls.append("notice") or {"status": "sent"}):
            self.assertEqual(integration.startup(self.home)["notice"]["status"], "sent")
        self.assertEqual(calls, ["runtime", "apps", "verify", "notice"])

    def test_worker_lock_prevents_second_worker(self):
        with integration.registration_lock(self.home, worker=True), \
             patch.object(integration, "start_runtime") as start:
            self.assertEqual(integration.startup(self.home)["status"], "already-running")
        start.assert_not_called()

    def test_failed_registration_never_sends_url(self):
        with patch.object(integration, "start_runtime"), \
             patch.object(integration, "ensure", return_value={"status": "pending"}), \
             patch.object(notice, "notify_ready") as send:
            self.assertEqual(integration.startup(self.home)["status"], "pending")
        send.assert_not_called()

    def test_registration_stays_ready_if_owner_conversation_is_pending(self):
        with patch.object(integration, "start_runtime"), \
             patch.object(integration, "ensure", return_value={"status": "updated"}) as register, \
             patch.object(integration, "verified_entry", return_value={"status": "ready"}), \
             patch.object(notice, "notify_ready", side_effect=[{"status": "waiting-for-conversation"}, {"status": "sent"}]), \
             patch.object(integration, "RETRY_DELAYS", (0, 0)):
            result = integration.startup(self.home)
        register.assert_called_once()
        self.assertEqual(result["notice"]["status"], "sent")

    def test_missing_plugin_and_unknown_source_are_non_destructive(self):
        self.assertEqual(gateway_patch.prepare(self.home, self.home / "stage")[1]["status"], "not-installed")
        plugin = self.home / "plugins/clawchat"
        for relative in gateway_patch.FILES:
            target = plugin / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("# unrelated gateway version\n")
        swaps, report = gateway_patch.prepare(self.home, self.home / "stage")
        self.assertEqual(swaps, [])
        self.assertEqual(report["status"], "pending")
        for relative in gateway_patch.FILES:
            self.assertEqual((plugin / relative).read_text(), "# unrelated gateway version\n")


class GatewayPatchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.plugin = self.home / "plugins/clawchat"
        shutil.copytree(ROOT / "ops/tests/fixtures/clawchat-greeting-before", self.plugin)
        subprocess.run(["git", "apply", str(self.plugin / "legacy-order.patch")],
                       cwd=self.plugin, check=True, capture_output=True, timeout=30)

    def prepare(self):
        swaps, report = gateway_patch.prepare(self.home, self.home / "stage")
        self.assertEqual(report["status"], "prepared")
        self.assertEqual(len(swaps), 2)
        return swaps

    def test_real_hunks_stage_together_without_mutating_originals(self):
        original = {p: p.read_bytes() for p in self.plugin.rglob("*.py")}
        swaps = self.prepare()
        self.assertEqual(original, {p: p.read_bytes() for p in original})
        for _, source, target in swaps:
            shutil.copy2(source, target)
        again, report = gateway_patch.prepare(self.home, self.home / "second-stage")
        self.assertEqual(again, [])
        self.assertEqual(report["status"], "already-patched")

    def test_partial_patch_is_not_silently_accepted(self):
        swaps = self.prepare()
        _, prepared, target = swaps[0]
        shutil.copy2(prepared, target)
        before = {p: p.read_bytes() for p in self.plugin.rglob("*.py")}
        swaps, report = gateway_patch.prepare(self.home, self.home / "partial-stage")
        self.assertEqual(swaps, [])
        self.assertEqual(report["status"], "pending")
        self.assertEqual(before, {p: p.read_bytes() for p in before})

    def test_staging_inside_git_checkout_cannot_silently_skip_patch(self):
        subprocess.run(["git", "init", "-q", str(self.home)], check=True, timeout=30)
        self.prepare()

    def test_gateway_symlink_is_not_replaced(self):
        source = self.plugin / gateway_patch.FILES[0]
        outside = self.home / "shared-adapter.py"
        source.rename(outside)
        source.symlink_to(outside)
        swaps, report = gateway_patch.prepare(self.home, self.home / "stage")
        self.assertEqual(swaps, [])
        self.assertEqual(report["status"], "pending")
        self.assertTrue(source.is_symlink())

    def test_gateway_swaps_use_existing_updater_backup_and_rollback(self):
        import update
        swaps = self.prepare()
        before = {target: target.read_bytes() for _, _, target in swaps}
        for name, prepared, target in swaps:
            update.swap_tree(prepared, target, self.home / "backup" / name)
        for name, _, target in reversed(swaps):
            update.restore_tree(target, self.home / "backup" / name, self.home / "failed" / name)
        self.assertEqual(before, {target: target.read_bytes() for target in before})

    def adapter(self):
        swaps = self.prepare()
        source = next(p for _, p, _ in swaps if p.name == "adapter.py")
        tree = ast.parse(source.read_text())
        cls = next(n for n in tree.body if isinstance(n, ast.ClassDef))
        namespace = {
            "asyncio": asyncio, "Any": object, "InboundMessage": lambda **kw: SimpleNamespace(**kw),
            "load_activation_bootstrap_prompt": lambda: "welcome", "logger": Mock(),
            "is_default_profile": lambda: True,
        }
        exec(compile(ast.Module(body=cls.body, type_ignores=[]), str(source), "exec"), namespace)
        adapter_type = type("AdapterHarness", (), {key: value for key, value in namespace.items() if key.startswith("_") and callable(value)})
        adapter = adapter_type()
        adapter._store = Mock()
        adapter._store.claim_pending_activation_bootstrap.return_value = SimpleNamespace(conversation_id="chat", owner_user_id="owner", claimed_at=123)
        adapter._store.mark_activation_bootstrap_sent.return_value = True
        adapter._await_owner_metadata_refreshed = AsyncMock()
        adapter._handle_inbound = AsyncMock()
        adapter._visible_send_count = Mock(return_value=0)
        adapter._clawchat_config = SimpleNamespace(user_id="owner")
        adapter._liveware_sample_supervisor = SimpleNamespace(start_if_idle=lambda: "sample")
        adapter._spawn_liveware_sample_task = Mock()
        return adapter

    def test_restores_exact_upstream_sources(self):
        for _, prepared, target in self.prepare():
            upstream = ROOT / "ops/tests/fixtures/clawchat-greeting-before" / target.relative_to(self.plugin)
            self.assertEqual(prepared.read_bytes(), upstream.read_bytes())

    def test_legacy_bundle_inventory_cannot_skip_restoration(self):
        files = {"plugins/clawchat/" + name: hashlib.sha256(
            (self.plugin / name).read_bytes()).hexdigest() for name in gateway_patch.FILES}
        legacy_digest = hashlib.sha256((self.plugin / "legacy-order.patch").read_bytes()).hexdigest()
        (self.home / "nora-components.json").write_text(json.dumps({
            "files": files, "clawchat": {"greetingPatchSha256": legacy_digest}}))
        self.assertFalse(gateway_patch.bundled_patch_ready(self.home))
        self.prepare()

    def test_clean_upstream_is_unchanged(self):
        for relative in gateway_patch.FILES:
            shutil.copy2(ROOT / "ops/tests/fixtures/clawchat-greeting-before" / relative,
                         self.plugin / relative)
        swaps, report = gateway_patch.prepare(self.home, self.home / "clean-stage")
        self.assertEqual((swaps, report), ([], {"status": "already-patched"}))

    def test_sample_starts_while_greeting_is_still_running(self):
        adapter = self.adapter()
        adapter._store.has_sent_activation_bootstrap.return_value = False

        async def scenario():
            entered, release = asyncio.Event(), asyncio.Event()
            async def delayed(_):
                entered.set()
                await asyncio.wait_for(release.wait(), timeout=10)
            adapter._handle_inbound.side_effect = delayed
            greeting = asyncio.create_task(adapter._dispatch_activation_bootstrap())
            primary = None
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
                adapter._schedule_liveware_sample()
                adapter._spawn_liveware_sample_task.assert_called_once()
                self.assertFalse(greeting.done())
                adapter._store.has_sent_activation_bootstrap.assert_not_called()
            except BaseException as error:
                primary = error
                raise
            finally:
                release.set()
                try:
                    await asyncio.wait_for(greeting, timeout=5)
                except BaseException as error:
                    if primary is None:
                        raise
                    primary.add_note(f'Greeting fixture cleanup also failed: {error}')

        asyncio.run(scenario())

    def test_async_dispatch_does_not_reintroduce_our_premature_failure_check(self):
        adapter = self.adapter()

        async def scenario():
            tasks = []
            async def delivered_later():
                await asyncio.sleep(0)
            async def queued(_):
                tasks.append(asyncio.create_task(delivered_later()))
            adapter._handle_inbound.side_effect = queued
            await asyncio.wait_for(adapter._dispatch_activation_bootstrap(), timeout=5)
            await asyncio.wait_for(asyncio.gather(*tasks), timeout=5)

        asyncio.run(scenario())
        adapter._store.release_activation_bootstrap_claim.assert_not_called()
        # Preserve the plugin's own bootstrap bookkeeping; Nora no longer treats
        # this flag as an ACK or as permission to register/send an App.
        adapter._store.mark_activation_bootstrap_sent.assert_called_once()

    def test_failed_greeting_does_not_block_sample(self):
        adapter = self.adapter()
        adapter._handle_inbound.side_effect = OSError("send failed")
        with self.assertRaises(OSError):
            asyncio.run(adapter._dispatch_activation_bootstrap())
        adapter._schedule_liveware_sample()
        adapter._spawn_liveware_sample_task.assert_called_once()

    def test_reconnect_without_pending_claim_does_not_send_again(self):
        adapter = self.adapter()
        adapter._store.claim_pending_activation_bootstrap.return_value = None
        asyncio.run(adapter._dispatch_activation_bootstrap())
        adapter._handle_inbound.assert_not_called()



class EntryNoticeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.entry = {"status": "ready", "owner": {"user_id": "owner", "instance_id": "instance"}, "url": "https://app-example.apps.clawling.io/?release=0123456789abcdef"}
        modules = {
            "clawchat_gateway.profile": SimpleNamespace(load_profile_config=lambda: SimpleNamespace(user_id="owner")),
            "clawchat_gateway.protocol": SimpleNamespace(new_message_id=lambda: "notice-id"),
        }
        for patcher in [patch.dict(sys.modules, modules), patch.dict("os.environ"), patch.object(sys, "path", list(sys.path)), patch.object(notice, "owner_conversation", return_value="chat")]:
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_unverified_entry_is_never_sent(self):
        with patch.object(notice, "send_notice", new_callable=AsyncMock) as send:
            self.assertEqual(notice.notify_ready(self.home, {"status": "pending"}), {"status": "pending"})
            send.assert_not_called()

    def test_sent_entry_is_not_repeated_after_restart(self):
        with patch.object(notice, "send_notice", new_callable=AsyncMock) as send:
            self.assertEqual(notice.notify_ready(self.home, self.entry)["status"], "sent")
            self.assertEqual(notice.notify_ready(self.home, self.entry)["status"], "already-sent")
            send.assert_awaited_once()

    def test_failed_ack_keeps_same_message_id_for_retry(self):
        with patch.object(notice, "send_notice", new_callable=AsyncMock, side_effect=[OSError("no ACK"), None]) as send:
            with self.assertRaises(OSError):
                notice.notify_ready(self.home, self.entry)
            saved = json.loads((self.home / "tavern-state/liveware-entry-notice.json").read_text())
            self.assertFalse(saved["sent"])
            self.assertEqual(notice.notify_ready(self.home, self.entry)["status"], "sent")
            self.assertEqual([call.args[3] for call in send.await_args_list], ["notice-id", "notice-id"])

    def test_foreign_owner_cannot_receive_entry(self):
        with patch.object(notice, "send_notice", new_callable=AsyncMock) as send:
            self.entry["owner"]["user_id"] = "foreign"
            with self.assertRaises(RuntimeError):
                notice.notify_ready(self.home, self.entry)
            send.assert_not_called()

    def test_sent_entry_heals_stale_url_in_place_without_resending(self):
        old_entry = {
            "status": "ready",
            "owner": {"user_id": "owner", "instance_id": "instance"},
            "url": "https://app-old1x.apps.clawling.io/?release=old",
        }
        new_entry = {
            "status": "ready",
            "owner": {"user_id": "owner", "instance_id": "instance"},
            "url": "https://app-new30.apps.clawling.io/",
        }
        with patch.object(notice, "send_notice", new_callable=AsyncMock) as send:
            first = notice.notify_ready(self.home, old_entry)
            self.assertEqual(first, {"status": "sent", "message_id": "notice-id"})
            second = notice.notify_ready(self.home, new_entry)
            self.assertEqual(second, {"status": "already-sent", "message_id": "notice-id"})
            self.assertEqual(send.await_count, 1)
        saved = json.loads((self.home / "tavern-state/liveware-entry-notice.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["url"], "https://app-new30.apps.clawling.io/")
        self.assertTrue(saved["sent"])
        self.assertEqual(saved["message_id"], "notice-id")

    def test_sent_entry_does_not_overwrite_symlink_notice(self):
        notice_path = self.home / "tavern-state/liveware-entry-notice.json"
        notice_path.parent.mkdir(parents=True, exist_ok=True)
        outside = self.home / "outside-notice.json"
        original_payload = {
            "owner": {"user_id": "owner", "instance_id": "instance"},
            "conversation": "chat",
            "message_id": "notice-id",
            "url": "https://app-old1x.apps.clawling.io/?release=old",
            "sent": True,
        }
        outside.write_text(json.dumps(original_payload), encoding="utf-8")
        notice_path.symlink_to(outside)
        new_entry = {
            "status": "ready",
            "owner": {"user_id": "owner", "instance_id": "instance"},
            "url": "https://app-new30.apps.clawling.io/",
        }
        with patch.object(notice, "send_notice", new_callable=AsyncMock) as send:
            result = notice.notify_ready(self.home, new_entry)
            self.assertEqual(result, {"status": "already-sent", "message_id": "notice-id"})
            send.assert_not_called()
        self.assertTrue(notice_path.is_symlink())
        self.assertEqual(json.loads(outside.read_text(encoding="utf-8"))["url"], original_payload["url"])


# Managed multilingual, text-only first greeting (formerly test_greeting_template.py).
class GreetingTemplateTests(unittest.TestCase):
    def test_language_bodies_keep_immersive_host_copy_without_ui_coords_or_community_links(self):
        prompt = (ROOT / "ops/installer/templates/greeting.md").read_text(encoding="utf-8")
        routing = prompt.split("## 完整正文", 1)[0]
        self.assertIn("agent_owner_locale", routing)
        self.assertIn("Reply in <Language>.", routing)
        self.assertNotIn("其他值或缺失时用英文", routing)
        self.assertNotIn("缺失时用英文", routing)
        self.assertIn("简体中文", routing)
        self.assertIn("/help", routing)
        self.assertIn("本轮不调用工具、不输出酒馆链接或卡片", routing)
        self.assertNotIn("保留正文中的社群链接", routing)
        self.assertIn("社群链接", routing)
        self.assertIn("卡片由后台单独发送", prompt)
        self.assertLessEqual(len(routing.splitlines()), 9)
        self.assertLess(len(routing), 330)
        for locale in ("zh-Hant", "zh-TW", "zh-HK", "zh-MO"):
            self.assertIn(locale, routing)
        for obsolete in ("app-link", "Python", "python", "HERMES_HOME", "## 用户选择之后", ".apps.clawling.io",
                         "消息下方", "```", "references/starter-stories.md", "904830926", "discord.gg", "零魔改"):
            self.assertNotIn(obsolete, prompt)
        for language in ("简体中文", "繁體中文", "English"):
            heading = "### " + language
            self.assertEqual(prompt.count(heading), 1)
            body = prompt.split(heading, 1)[1].split("### ", 1)[0].strip()
            self.assertIn("SillyTavern", body)
            self.assertNotIn("Story Profile", body)
            self.assertNotIn("♪", body)
            for forbidden_coord in ("最右名片", "左二插头", "左二插頭", "四格图标", "四格圖示", "top-right card icon", "2nd-left plug icon", "four-square"):
                self.assertNotIn(forbidden_coord.lower(), body.lower())
            if language == "简体中文":
                self.assertLessEqual(len(body), 330)
                self.assertIn("总算把你盼来啦", body)
                self.assertIn("故事酒馆的主理人", body)
                self.assertIn("右上角带星芒的图标", body)
                self.assertIn("还没请角色进来", body)
                self.assertIn("平台点数（CSP）", body)
                self.assertIn("API", body)
                self.assertIn("原图文件", body)
                self.assertIn("还没卡", body)
                self.assertIn("你", body)
                self.assertNotIn("您", body)
                self.assertNotIn("♪", body)
                self.assertNotIn("对面的座位还空着", body)
                self.assertTrue(body.endswith("。"))
            elif language == "繁體中文":
                self.assertLessEqual(len(body), 330)
                self.assertIn("總算把你盼來啦", body)
                self.assertIn("故事酒館的主理人", body)
                self.assertIn("右上角帶星芒的圖示", body)
                self.assertIn("還沒請角色進來", body)
                self.assertIn("平台點數（CSP）", body)
                self.assertIn("API", body)
                self.assertIn("原圖檔案", body)
                self.assertIn("還沒卡", body)
                self.assertIn("你", body)
                self.assertNotIn("您", body)
                self.assertNotIn("♪", body)
                self.assertNotIn("對面的座位還空著", body)
                self.assertTrue(body.endswith("。"))
            else:
                self.assertLessEqual(len(body), 920)
                self.assertIn("there you are", body.lower())
                self.assertIn("story tavern", body.lower())
                self.assertIn("sparkling icon", body.lower())
                self.assertIn("no characters are seated yet", body.lower())
                self.assertIn("CSP", body)
                self.assertIn("API", body)
                self.assertIn("original image file", body.lower())
                self.assertIn("no card yet", body.lower())
                self.assertTrue(body.endswith("."))
        for retired in (
            "陈屿的苏州雨巷",
            "许清禾的厦门海风",
            "陳嶼的蘇州雨巷",
            "許清禾的廈門海風",
            "Chen Yu's Rainy Alleys of Suzhou",
            "Xu Qinghe's Sea Breeze in Xiamen",
            "Daniel",
            "Sophie",
        ):
            self.assertNotIn(retired, prompt)

    def test_tavern_skill_section3_catches_no_card_yet_hook_with_flavor_choices(self):
        skill = (ROOT / "ops/skills/creative/tavern/SKILL.md").read_text(encoding="utf-8")
        section3 = skill.split("## 3. 中文无卡新人起手与公开卡库止损", 1)[1].split("## 4.", 1)[0]
        self.assertIn("还没卡", section3)
        self.assertIn("绝不机械复读", section3)
        self.assertIn("2~3 个鲜活好选的中文故事风味方向", section3)
        self.assertIn("nora-cardforge", section3)
        self.assertIn("英文原卡居多", section3)
        for no_ticket_style in ("①", "②", "③", "轻量状态栏"):
            self.assertNotIn(no_ticket_style, section3)
        for banned in ("♪", "像同好", "日常话", "去吧，慢看。"):
            self.assertNotIn(banned, skill)


if __name__ == "__main__":
    unittest.main()
