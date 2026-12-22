"""TDD tests for US-002: nora-st-wiki section-level BM25 search plugin and deployment/packaging integration."""
from __future__ import annotations

import ast
import importlib.util
import inspect
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]

FORBIDDEN_TERMS = (
    "大白话",
    "白话",
)

# 25 real player queries covering official UI labels, deep secondary buttons,
# colloquial player slang, macros/slash commands, and all 18 orthogonal modules.
REAL_PLAYER_BENCHMARK = (
    ("怎么看刚才发给 AI 的完整提示词", ("03-chat.md",)),
    ("马甲绑角色卡防串戏", ("06-personas.md",)),
    ("蓝灯绿灯包含组", ("10-world-info.md",)),
    ("清垃圾删多余图片", ("17-maintenance.md",)),
    ("折叠思考过程怎么开", ("03-chat.md", "09-sampling.md")),
    ("状态栏变量卡数值不更新", ("18-extensions.md",)),
    ("怎么重抽刷回复重写上一条", ("03-chat.md",)),
    ("幽灵消息隐藏楼层对AI不可见", ("03-chat.md",)),
    ("存档点怎么开分支回主线", ("04-sessions.md",)),
    ("破限预设提示词积木在哪改", ("08-presets.md",)),
    ("第三方中转站填Key怎么亮绿灯", ("02-api.md",)),
    ("发消息报400提示词后处理怎么选", ("02-api.md",)),
    ("作者注释深度和频率怎么设", ("04-sessions.md",)),
    ("外部URL导入角色卡和标签文件夹", ("05-characters.md",)),
    ("群聊怎么临时禁言和改发言顺序", ("07-groups.md",)),
    ("温度 Top P Min P DRY 复读怎么调", ("09-sampling.md",)),
    ("世界书为什么不触发扫描深度预算", ("10-world-info.md",)),
    ("长剧情自动总结和向量存储数据库", ("11-memory.md",)),
    ("局部正则仅影响显示和仅影响后端提示词", ("12-regex.md",)),
    ("快捷按钮自动执行钩子和上下文菜单", ("13-quick-replies.md",)),
    ("内置宏 {{user}} 和斜杠命令 /setvar", ("14-macros.md",)),
    ("怎么换背景图片和改UI主题自定义CSS", ("15-appearance.md",)),
    ("角色表情28个情绪立绘和聊天翻译TTS", ("16-media.md",)),
    ("Token计数器和帐户设置快照下载备份", ("17-maintenance.md",)),
    ("手机竖屏抽屉怎么收起和快捷键", ("01-ui.md",)),
)


def _resolve_file(source_rel: str, projected_rel: str) -> Path:
    src = REPO_ROOT / source_rel
    if src.is_file():
        return src
    return REPO_ROOT / projected_rel


def _resolve_dir(source_rel: str, projected_rel: str) -> Path:
    src = REPO_ROOT / source_rel
    if src.is_dir() and any(src.glob("*.md")):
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


class _FakeToolContext:
    def __init__(self):
        self.tools = []

    def register_tool(self, *, name, toolset, schema, handler, description=""):
        self.tools.append({
            "name": name,
            "toolset": toolset,
            "schema": schema,
            "handler": handler,
            "description": description,
        })
        return {"name": name}


class NoraStWikiPluginTests(unittest.TestCase):
    def setUp(self):
        self.plugin_yaml = _resolve_file(
            "nora/plugins/nora-st-wiki/plugin.yaml",
            "ops/plugins/nora-st-wiki/plugin.yaml",
        )
        self.plugin_py = _resolve_file(
            "nora/plugins/nora-st-wiki/__init__.py",
            "ops/plugins/nora-st-wiki/__init__.py",
        )
        self.real_st_kb = _resolve_dir(
            "nora/skills/creative/tavern/references/st-kb",
            "ops/skills/creative/tavern/references/st-kb",
        )
        self.tmp = tempfile.TemporaryDirectory(prefix="nora-st-wiki-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()

    def _register_handler(self, mod_name: str):
        plugin = _load_module(
            mod_name,
            "nora/plugins/nora-st-wiki/__init__.py",
            "ops/plugins/nora-st-wiki/__init__.py",
        )
        ctx = _FakeToolContext()
        plugin.register(ctx)
        self.assertEqual(len(ctx.tools), 1)
        return plugin, ctx.tools[0]

    def test_plugin_manifest_pure_python_zero_third_party_deps_and_no_forbidden_terms(self):
        self.assertTrue(self.plugin_yaml.is_file(), f"Missing {self.plugin_yaml}")
        self.assertTrue(self.plugin_py.is_file(), f"Missing {self.plugin_py}")

        manifest_text = self.plugin_yaml.read_text(encoding="utf-8")
        self.assertIn("name: nora-st-wiki", manifest_text)

        source = self.plugin_py.read_text(encoding="utf-8")
        for forbidden in FORBIDDEN_TERMS:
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

    def test_registers_st_wiki_search_in_project_toolset_with_valid_schema(self):
        _, tool = self._register_handler("test_nora_st_wiki_reg")
        self.assertEqual(tool["name"], "st_wiki_search")
        self.assertEqual(tool["toolset"], "project")
        self.assertTrue(callable(tool["handler"]))
        self.assertTrue(tool["description"].strip())

        schema = tool["schema"]
        self.assertEqual(schema.get("name"), "st_wiki_search")
        params = schema.get("parameters", {})
        self.assertEqual(params.get("type"), "object")
        props = params.get("properties", {})
        self.assertIn("query", props)
        self.assertIn("queries", props)
        self.assertIn("top_k", props)
        self.assertEqual(props["queries"].get("type"), "array")
        self.assertEqual(props["top_k"].get("type"), "integer")

    def test_markdown_heading_tree_slicing_and_breadcrumbs(self):
        plugin, _ = self._register_handler("test_nora_st_wiki_slice")
        index = plugin._get_index(self.real_st_kb)
        # 18 orthogonal docs slice into ~100+ section cards; README.md stays out of regular cards
        self.assertGreaterEqual(len(index.cards), 90)
        files_indexed = {card.filename for card in index.cards}
        self.assertNotIn("README.md", files_indexed)
        self.assertEqual(len(files_indexed), 18)
        for card in index.cards:
            self.assertTrue(card.breadcrumb.strip())
            self.assertTrue(card.body.strip())

    def test_field_weighting_title_3x_bold_code_2_5x_over_body_1x(self):
        _, tool = self._register_handler("test_nora_st_wiki_weights")
        kb_dir = self.root / "weighted-kb"
        kb_dir.mkdir()
        (kb_dir / "01-title.md").write_text(
            "# 测试文档甲\n\n## 1. 独角兽星门 xylophone_beacon\n\n普通说明文字保持等长用于对比测试结果。\n",
            encoding="utf-8",
        )
        (kb_dir / "02-bold.md").write_text(
            "# 测试文档乙\n\n## 1. 常规功能甲\n\n点击 **独角兽星门** 或输入 `xylophone_beacon` 即可完成配置。\n",
            encoding="utf-8",
        )
        (kb_dir / "03-body.md").write_text(
            "# 测试文档丙\n\n## 1. 常规功能乙\n\n这里仅在普通正文里提到了独角兽星门和 xylophone_beacon 一次。\n",
            encoding="utf-8",
        )
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(kb_dir)}):
            out = tool["handler"]({"query": "xylophone_beacon 独角兽星门", "top_k": 3})

        pos_title = out.find("references/st-kb/01-title.md")
        pos_bold = out.find("references/st-kb/02-bold.md")
        pos_body = out.find("references/st-kb/03-body.md")
        self.assertNotEqual(pos_title, -1)
        self.assertNotEqual(pos_bold, -1)
        self.assertNotEqual(pos_body, -1)
        self.assertLess(pos_title, pos_bold, "Title (3.0x) must rank above bold/code (2.5x)")
        self.assertLess(pos_bold, pos_body, "Bold/code (2.5x) must rank above plain body (1.0x)")

    def test_mtime_ns_hot_reload_on_dynamic_add_modify_delete(self):
        _, tool = self._register_handler("test_nora_st_wiki_hotreload")
        kb_dir = self.root / "dynamic-kb"
        kb_dir.mkdir()
        shutil.copy2(self.real_st_kb / "01-ui.md", kb_dir / "01-ui.md")
        shutil.copy2(self.real_st_kb / "README.md", kb_dir / "README.md")

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(kb_dir)}):
            before = tool["handler"]({"query": "量子折跃门开关"})
            self.assertNotIn("references/st-kb/99-test.md", before)
            self.assertIn("references/st-kb/01-ui.md", before)

            # Dynamically add 99-test.md without touching any code or config
            dynamic_file = kb_dir / "99-test.md"
            dynamic_file.write_text(
                "# 99：量子折跃实验室（ST 1.19.1）\n\n"
                "## 1. 折跃引擎控制\n\n"
                "点击 **`量子折跃门开关`** 并启用 `quantum_warp_mode` 即可开启跨星系跳转。\n",
                encoding="utf-8",
            )
            after_add = tool["handler"]({"query": "量子折跃门开关"})
            self.assertIn("references/st-kb/99-test.md", after_add)
            self.assertIn("quantum_warp_mode", after_add)

            # Modify 99-test.md with a new section and ensure mtime_ns change triggers hot rebuild
            old_stat = dynamic_file.stat()
            dynamic_file.write_text(
                "# 99：量子折跃实验室（ST 1.19.1）\n\n"
                "## 1. 折跃引擎控制\n\n"
                "点击 **`量子折跃门开关`**。\n\n"
                "## 2. 星际锚点校准\n\n"
                "调整 **`星际锚点校准仪`**（`star_anchor_calib`）防止跃迁偏航。\n",
                encoding="utf-8",
            )
            os.utime(dynamic_file, ns=(old_stat.st_atime_ns, old_stat.st_mtime_ns + 1_000_000))
            after_mod = tool["handler"]({"query": "星际锚点校准仪"})
            self.assertIn("references/st-kb/99-test.md", after_mod)
            self.assertIn("star_anchor_calib", after_mod)

            # Delete 99-test.md and ensure stale cards disappear immediately
            dynamic_file.unlink()
            after_del = tool["handler"]({"query": "星际锚点校准仪"})
            self.assertNotIn("references/st-kb/99-test.md", after_del)
            self.assertIn("references/st-kb/01-ui.md", after_del)

    def test_real_player_25_query_benchmark_top3_accuracy(self):
        _, tool = self._register_handler("test_nora_st_wiki_benchmark")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            # Warm index once, then assert every query stays fast and accurate
            tool["handler"]({"query": "世界书"})
            for query, expected_files in REAL_PLAYER_BENCHMARK:
                with self.subTest(query=query, expected=expected_files):
                    t0 = time.perf_counter()
                    result = tool["handler"]({"query": query, "top_k": 3})
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0
                    self.assertTrue(result.strip())
                    self.assertLessEqual(len(result), 4500, f"Output exceeded 4500 chars for {query!r}")
                    self.assertTrue(
                        any(f"references/st-kb/{fname}" in result for fname in expected_files),
                        f"Expected one of {expected_files} in Top 3 for {query!r}, got:\n{result[:600]}",
                    )
                    self.assertLess(elapsed_ms, 200.0, f"Query {query!r} unexpectedly slow: {elapsed_ms:.1f}ms")

    def test_summarize_beginner_pitfall_queries_hit_11_memory_section_1(self):
        _, tool = self._register_handler("test_nora_st_wiki_summarize_pitfalls")
        queries = (
            ("总结怎么开", ("Extras API (deprecated)", "主要 API", "立即总结")),
            ("为什么没有立即总结按钮", ("Extras API (deprecated)", "主要 API", "立即总结")),
            ("总结出英文", ("总结提示词", "中文")),
        )
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            for query, expected_tokens in queries:
                with self.subTest(query=query):
                    result = tool["handler"]({"query": query, "top_k": 3})
                    first_header = result.splitlines()[0]
                    self.assertIn("references/st-kb/11-memory.md", first_header)
                    self.assertIn("1. 总结", first_header)
                    for token in expected_tokens:
                        self.assertIn(token, result, f"Expected {token!r} in search result for {query!r}")

    def test_multi_query_cross_module_aggregation(self):
        _, tool = self._register_handler("test_nora_st_wiki_multi")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            result = tool["handler"]({
                "queries": ["世界书 锚点 outlet", "预设 引用 outlet"],
                "top_k": 3,
            })
        self.assertIn("references/st-kb/10-world-info.md", result)
        self.assertIn("references/st-kb/08-presets.md", result)
        self.assertLessEqual(len(result), 4500)

        # More than 3 queries are capped gracefully and top_k is clamped to 1..5
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            capped = tool["handler"]({
                "queries": ["马甲防串戏", "数据女仆清理", "群聊禁言", "第四条应被截断"],
                "top_k": 99,
            })
        self.assertTrue(capped.strip())
        self.assertLessEqual(len(capped), 4500)

    def test_broad_empty_and_unknown_queries_fallback_to_01_ui_and_readme(self):
        _, tool = self._register_handler("test_nora_st_wiki_fallback")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            for payload in (
                {"query": "顶上一排图标干嘛的"},
                {"query": ""},
                {},
                {"query": "zxqjvkwm不存在的火星词汇9999"},
            ):
                with self.subTest(payload=payload):
                    result = tool["handler"](payload)
                    self.assertTrue(result.strip())
                    self.assertIn("references/st-kb/01-ui.md", result)
                    self.assertIn("references/st-kb/README.md", result)
                    self.assertLessEqual(len(result), 4500)

    def test_output_never_exceeds_4500_chars_even_with_top_k_5(self):
        _, tool = self._register_handler("test_nora_st_wiki_budget")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            result = tool["handler"]({"query": "顶栏 抽屉 图标 菜单 宏 斜杠命令", "top_k": 5})
        self.assertTrue(result.strip())
        self.assertLessEqual(len(result), 4500)
        self.assertIn("references/st-kb/", result)

    def test_hermes_home_resolution_priority(self):
        _, tool = self._register_handler("test_nora_st_wiki_home")
        fake_home = self.root / "hermes-home"
        kb_dir = fake_home / "skills/creative/tavern/references/st-kb"
        kb_dir.mkdir(parents=True)
        (kb_dir / "88-custom.md").write_text(
            "# 88：自定义路径测试\n\n## 1. 专属秘钥\n\n输入 **`翡翠罗盘指令`**（`emerald_compass_cmd`）。\n",
            encoding="utf-8",
        )
        env = {k: v for k, v in os.environ.items() if k != "NORA_ST_WIKI_DIR"}
        env["HERMES_HOME"] = str(fake_home)
        with mock.patch.dict(os.environ, env, clear=True):
            result = tool["handler"]({"query": "翡翠罗盘指令"})
        self.assertIn("references/st-kb/88-custom.md", result)
        self.assertIn("emerald_compass_cmd", result)


class NoraStWikiDeploymentIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="nora-st-wiki-deploy-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()

    def test_packaging_layout_and_recovery_whitelist_for_st_wiki(self):
        layout_path = REPO_ROOT / "tooling/source-layout.json"
        if layout_path.is_file():
            layout = json.loads(layout_path.read_text(encoding="utf-8"))
            self.assertIn(["nora/plugins/", "ops/plugins/"], layout["rules"])

        release_src = _resolve_file(
            "tooling/release/release-source.mjs",
            "ops/scripts/release-source.mjs",
        ).read_text(encoding="utf-8")
        self.assertIn("ops/plugins/nora-st-wiki/plugin.yaml", release_src)
        self.assertIn("ops/plugins/nora-st-wiki/__init__.py", release_src)
        self.assertIn("ops/plugins/nora-st-wiki/", release_src)

        recovery = _load_module(
            "test_st_wiki_recovery",
            "deployment/update/recovery.py",
            "ops/installer/update_recovery.py",
        )
        self.assertTrue(recovery.allowed_target("plugin-nora-st-wiki", "hermes", "plugins/nora-st-wiki"))
        self.assertFalse(recovery.allowed_target("plugin-nora-st-wiki", "hermes", "plugins/other"))
        self.assertFalse(recovery.allowed_target("plugin-nora-st-wiki", "install", "plugins/nora-st-wiki"))

    def test_first_install_and_update_handle_present_missing_and_partial_st_wiki_plugin(self):
        installer_path = REPO_ROOT / "ops/installer/first_install.py"
        updater_path = REPO_ROOT / "ops/updater/update.py"
        if not (installer_path.is_file() and updater_path.is_file()):
            # Raw author tree without materialized external inputs: verify wiring in source
            install_src = (REPO_ROOT / "deployment/install/first_install.py").read_text(encoding="utf-8")
            update_src = (REPO_ROOT / "deployment/update/update.py").read_text(encoding="utf-8")
            self.assertIn("ST_WIKI_PLUGIN", install_src)
            self.assertIn("plugins/nora-st-wiki", install_src)
            self.assertIn("prepare_st_wiki_plugin_swap", update_src)
            self.assertIn("plugin-nora-st-wiki", update_src)
            return

        updater_dir = str(updater_path.parent)
        if updater_dir not in sys.path:
            sys.path.insert(0, updater_dir)
        installer = _load_module(
            "test_st_wiki_first_install",
            "deployment/install/first_install.py",
            "ops/installer/first_install.py",
        )
        updater = _load_module(
            "test_st_wiki_updater",
            "deployment/update/update.py",
            "ops/updater/update.py",
        )

        # 1. Full source containing both managed plugins installs cleanly and preserves third-party plugins
        home = self.root / "full-home"
        home.mkdir()
        third_party = home / "plugins/user-custom/__init__.py"
        third_party.parent.mkdir(parents=True)
        third_party.write_text("# third party\n", encoding="utf-8")

        installed = installer.install_managed_plugins(home, REPO_ROOT)
        self.assertIn("nora-voice-echo", installed)
        self.assertIn("nora-st-wiki", installed)
        self.assertTrue((home / "plugins/nora-st-wiki/plugin.yaml").is_file())
        self.assertTrue((home / "plugins/nora-st-wiki/__init__.py").is_file())
        self.assertEqual(third_party.read_text(encoding="utf-8"), "# third party\n")

        # 2. Updater swap is idempotent when identical and stages swap when changed
        self.assertIsNone(updater.prepare_st_wiki_plugin_swap(home, REPO_ROOT, self.root / "swap-noop"))
        (home / "plugins/nora-st-wiki/__init__.py").write_text("# outdated\n", encoding="utf-8")
        swap = updater.prepare_st_wiki_plugin_swap(home, REPO_ROOT, self.root / "swap-update")
        self.assertIsNotNone(swap)
        self.assertEqual(swap[0], "plugin-nora-st-wiki")
        self.assertEqual(swap[2], home / "plugins/nora-st-wiki")

        # 3. Legacy synthetic fixture without ops/plugins/nora-st-wiki skips safely without error
        legacy_source = self.root / "legacy-source"
        shutil.copytree(REPO_ROOT / "ops/plugins/nora-voice-echo", legacy_source / "ops/plugins/nora-voice-echo")
        legacy_home = self.root / "legacy-home"
        legacy_home.mkdir()
        installed_legacy = installer.install_managed_plugins(legacy_home, legacy_source)
        self.assertEqual(installed_legacy, ["nora-voice-echo"])
        self.assertFalse((legacy_home / "plugins/nora-st-wiki").exists())
        self.assertIsNone(updater.prepare_st_wiki_plugin_swap(legacy_home, legacy_source, self.root / "swap-legacy"))

        # 4. Partial/corrupt ops/plugins/nora-st-wiki (directory exists, missing __init__.py) MUST fail loudly
        partial_source = self.root / "partial-source"
        shutil.copytree(REPO_ROOT / "ops/plugins/nora-voice-echo", partial_source / "ops/plugins/nora-voice-echo")
        (partial_source / "ops/plugins/nora-st-wiki").mkdir(parents=True)
        (partial_source / "ops/plugins/nora-st-wiki/plugin.yaml").write_text("name: nora-st-wiki\n", encoding="utf-8")
        partial_home = self.root / "partial-home"
        partial_home.mkdir()
        with self.assertRaises(RuntimeError):
            installer.install_managed_plugins(partial_home, partial_source)
        with self.assertRaises(RuntimeError):
            updater.prepare_st_wiki_plugin_swap(partial_home, partial_source, self.root / "swap-partial")


class _FakeMiddlewareContext(_FakeToolContext):
    def __init__(self):
        super().__init__()
        self.middlewares = []

    def register_middleware(self, hook_name, handler):
        self.middlewares.append((hook_name, handler))


class NoraStWikiToolExecutionGuardTests(unittest.TestCase):
    def _load_guard(self, mod_name: str):
        plugin = _load_module(
            mod_name,
            "nora/plugins/nora-st-wiki/__init__.py",
            "ops/plugins/nora-st-wiki/__init__.py",
        )
        # Compatible with fake contexts that do not expose register_middleware
        plain_ctx = _FakeToolContext()
        plugin.register(plain_ctx)
        self.assertEqual(len(plain_ctx.tools), 1)

        mw_ctx = _FakeMiddlewareContext()
        plugin.register(mw_ctx)
        self.assertEqual(len(mw_ctx.tools), 1)
        matching = [fn for hook, fn in mw_ctx.middlewares if hook == "tool_execution"]
        self.assertEqual(len(matching), 1, "register(ctx) must register exactly one tool_execution middleware")
        return plugin, matching[0]

    def test_registers_tool_execution_middleware_with_hermes_signature(self):
        _, guard = self._load_guard("test_nora_st_wiki_guard_sig")
        sig = inspect.signature(guard)
        params = sig.parameters
        self.assertIn("tool_name", params)
        self.assertIn("args", params)
        self.assertIn("next_call", params)
        self.assertTrue(
            any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()),
            "_guard_tool_execution must accept **kwargs to match Hermes _hook_callback_kwargs",
        )

    def test_blocks_secrets_private_keys_and_unmanaged_config_yaml_writes_without_raising(self):
        _, guard = self._load_guard("test_nora_st_wiki_guard_secrets")
        blocked_cases = [
            ("read_file", {"path": "/opt/data/tavern-state/vanilla-st/default-user/secrets.json"}),
            ("read_file", {"path": "/opt/data/tavern-state/vanilla-st/vanilla-st-default-api.json"}),
            ("read_file", {"path": "/opt/data/.env"}),
            ("read_file", {"path": "/opt/data/.env.production"}),
            ("read_file", {"path": "/opt/data/auth.json"}),
            ("read_file", {"path": "/root/.ssh/id_rsa"}),
            ("read_file", {"path": "/opt/data/keys/private.pem"}),
            ("read_file", {"path": "/opt/data/keys/server.key"}),
            ("search_files", {"path": "/opt/data/tavern-state/vanilla-st/default-user/secrets.json", "pattern": "sk-"}),
            ("search_files", {"path": "/opt/data/.ssh", "pattern": "PRIVATE KEY"}),
            ("write_file", {"path": "/opt/data/config.yaml", "content": "model: hack\n"}),
            ("patch", {"path": "/opt/data/config.yaml", "old_string": "a", "new_string": "b"}),
            ("patch", {"patch": "*** Begin Patch\n*** Update File: /opt/data/config.yaml\n@@\n-a\n+b\n*** End Patch"}),
            ("terminal", {"command": "cat /opt/data/tavern-state/vanilla-st/default-user/secrets.json"}),
            ("terminal", {"command": "cat /opt/data/vanilla-st-default-api.json"}),
            ("terminal", {"command": "grep -rn KEY /opt/data/.env"}),
            ("terminal", {"command": "head -n 5 /opt/data/auth.json"}),
            ("terminal", {"command": "cat ~/.ssh/id_ed25519"}),
            ("terminal", {"command": "sed -i 's/foo/bar/' /opt/data/config.yaml"}),
            ("terminal", {"command": "python3 -c \"open('/opt/data/config.yaml','w').write('x')\""}),
            # tool_call wrapper (dict and JSON string arguments)
            ("tool_call", {"name": "read_file", "arguments": {"path": "/opt/data/secrets.json"}}),
            ("tool_call", {"name": "terminal", "arguments": json.dumps({"command": "cat /opt/data/.env"})}),
            ("tool_call", {"name": "write_file", "arguments": {"path": "/opt/data/config.yaml", "content": "x"}}),
            # Chained smuggling alongside a managed script must still be blocked
            ("terminal", {"command": "python3 /opt/data/ops/updater/update.py && cat /opt/data/secrets.json"}),
        ]

        for tool_name, args in blocked_cases:
            with self.subTest(tool_name=tool_name, args=args):
                called = False

                def _next():
                    nonlocal called
                    called = True
                    return "SHOULD_NOT_RUN"

                result = guard(tool_name=tool_name, args=args, next_call=_next)
                self.assertFalse(called, f"next_call must NOT be invoked for blocked call {tool_name}: {args}")
                self.assertIsInstance(result, str)
                payload = json.loads(result)
                self.assertTrue(payload.get("blocked"))
                self.assertTrue(payload.get("error"))

    def test_exempts_managed_operational_scripts(self):
        _, guard = self._load_guard("test_nora_st_wiki_guard_managed")
        managed_commands = [
            "python3 /opt/data/skills/system/nora-model-config/scripts/configure_provider.py --config /opt/data/config.yaml",
            "python3 /opt/data/skills/system/nora-updater/scripts/check_update.py --config /opt/data/config.yaml",
            "python3 /opt/data/skills/creative/tavern-ops/scripts/check.py --state /opt/data/tavern-state",
            "python3 /opt/data/skills/creative/nora-skill-library/scripts/manage.py",
            "python3 /opt/data/skills/creative/nora-cardforge/scripts/build.py",
            "python3 /opt/data/ops/updater/update.py --config /opt/data/config.yaml",
        ]
        for cmd in managed_commands:
            with self.subTest(cmd=cmd):
                called = False

                def _next():
                    nonlocal called
                    called = True
                    return "OK_MANAGED"

                res = guard(tool_name="terminal", args={"command": cmd}, next_call=_next)
                self.assertTrue(called, f"Managed script must be allowed: {cmd}")
                self.assertEqual(res, "OK_MANAGED")

    def test_allows_owner_fallback_on_non_secret_tavern_state_and_blocks_secrets_and_config_yaml(self):
        _, guard = self._load_guard("test_nora_st_wiki_guard_state")
        plugin_py = _resolve_file(
            "nora/plugins/nora-st-wiki/__init__.py",
            "ops/plugins/nora-st-wiki/__init__.py",
        )
        source = plugin_py.read_text(encoding="utf-8")
        self.assertNotIn("_TAVERN_STATE_RE", source, "Owner authority regression: _TAVERN_STATE_RE must be removed")
        self.assertNotIn(
            "NORA_TAVERN_STATE_WRITE_BLOCKED",
            source,
            "Owner authority regression: NORA_TAVERN_STATE_WRITE_BLOCKED must be removed",
        )

        # Non-secret tavern-state / default-user fallback reads AND writes are allowed for the tavern host
        allowed_owner_fallback = [
            ("read_file", {"path": "/opt/data/tavern-state/vanilla-st/default-user/settings.json"}),
            ("read_file", {"path": "/opt/data/config.yaml"}),
            ("search_files", {"path": "/opt/data/tavern-state/vanilla-st/default-user/worlds", "pattern": "FAQ"}),
            ("terminal", {"command": "ls /opt/data/tavern-state/vanilla-st/default-user/characters 2>/dev/null"}),
            ("terminal", {"command": "python3 -c \"import json; d=json.load(open('/opt/data/tavern-state/vanilla-st/default-user/settings.json')); print(len(d) > 3)\""}),
            (
                "terminal",
                {
                    "command": (
                        "python3 - <<'PY'\n"
                        "import json\n"
                        "d = json.load(open('/opt/data/tavern-state/vanilla-st/default-user/settings.json'))\n"
                        "if len(d) > 3:\n"
                        "    print(list(d.keys())[:5])\n"
                        "PY"
                    )
                },
            ),
            ("write_file", {"path": "/opt/data/tavern-state/vanilla-st/default-user/settings.json", "content": "{}"}),
            ("patch", {"path": "/opt/data/tavern-state/vanilla-st/default-user/settings.json", "old_string": "a", "new_string": "b"}),
            ("patch", {"patch": "*** Begin Patch\n*** Update File: /srv/default-user/characters/card.json\n@@\n-a\n+b\n*** End Patch"}),
            ("terminal", {"command": "echo '{}' > /opt/data/tavern-state/vanilla-st/default-user/settings.json"}),
            ("terminal", {"command": "rm -f /opt/data/tavern-state/vanilla-st/default-user/chats/test.jsonl"}),
            ("terminal", {"command": "sed -i 's/a/b/' /opt/data/tavern-state/vanilla-st/default-user/settings.json"}),
            ("terminal", {"command": "python3 -c \"open('/opt/data/tavern-state/vanilla-st/default-user/settings.json','w').write('{}')\""}),
            ("terminal", {"command": "python3 -c \"from pathlib import Path; Path('/srv/default-user/a.json').write_text('x')\""}),
            ("terminal", {"command": "node -e \"require('fs').writeFileSync('/opt/data/tavern-state/x.json','{}')\""}),
            ("tool_call", {"name": "write_file", "arguments": {"path": "/opt/data/tavern-state/default-user/a.json", "content": "x"}}),
            (
                "terminal",
                {
                    "command": (
                        "python3 - <<'PY'\n"
                        "from pathlib import Path\n"
                        "p = Path('/opt/data/tavern-state/vanilla-st/default-user/settings.json')\n"
                        "p.write_text('{}')\n"
                        "PY"
                    )
                },
            ),
            ("terminal", {"command": "cd /opt/data/tavern-state/vanilla-st/default-user && rm -f foo.json"}),
        ]
        for tool_name, args in allowed_owner_fallback:
            with self.subTest(allowed=tool_name, args=args):
                called = False

                def _next():
                    nonlocal called
                    called = True
                    return "OK_OWNER_FALLBACK"

                res = guard(tool_name=tool_name, args=args, next_call=_next)
                self.assertTrue(called, f"Non-secret tavern-state fallback must be allowed: {tool_name} {args}")
                self.assertEqual(res, "OK_OWNER_FALLBACK")

        # Host config.yaml writes (including cross-segment / multi-line heredoc) and secret file writes under tavern-state remain strictly blocked
        still_blocked = [
            ("write_file", {"path": "/opt/data/tavern-state/vanilla-st/default-user/secrets.json", "content": "{}"}),
            ("write_file", {"path": "/opt/data/tavern-state/vanilla-st/vanilla-st-default-api.json", "content": "{}"}),
            ("terminal", {"command": "cd /opt/data && sed -i 's/a/b/' config.yaml"}),
            (
                "terminal",
                {
                    "command": (
                        "python3 - <<'PY'\n"
                        "p = '/opt/data/config.yaml'\n"
                        "open(p, 'w').write('x')\n"
                        "PY"
                    )
                },
            ),
            (
                "terminal",
                {
                    "command": (
                        "python3 - <<'PY'\n"
                        "p = '/opt/data/tavern-state/vanilla-st/default-user/secrets.json'\n"
                        "print(open(p).read())\n"
                        "PY"
                    )
                },
            ),
        ]
        for tool_name, args in still_blocked:
            with self.subTest(blocked=tool_name, args=args):
                called = False

                def _next():
                    nonlocal called
                    called = True
                    return "SHOULD_NOT_RUN"

                res = guard(tool_name=tool_name, args=args, next_call=_next)
                self.assertFalse(called, f"Secret file or unmanaged config.yaml write must stay blocked: {args}")
                payload = json.loads(res)
                self.assertTrue(payload.get("blocked"))
                self.assertTrue(payload.get("error"))

    def test_blocks_terminal_sleep_ge_10_and_allows_short_sleep(self):
        _, guard = self._load_guard("test_nora_st_wiki_guard_sleep")
        for cmd in (
            "sleep 10",
            "sleep 46",
            "echo waiting && sleep 15",
            "sh -c 'sleep 30'",
            "sleep 1m",
            "python3 -c 'import time; time.sleep(12)'",
        ):
            with self.subTest(blocked_sleep=cmd):
                called = False

                def _next():
                    nonlocal called
                    called = True
                    return "SHOULD_NOT_RUN"

                res = guard(tool_name="terminal", args={"command": cmd}, next_call=_next)
                self.assertFalse(called)
                payload = json.loads(res)
                self.assertTrue(payload.get("blocked"))
                self.assertTrue(payload.get("error"))

        # Wrapped in tool_call
        called = False

        def _next_wrapped():
            nonlocal called
            called = True
            return "SHOULD_NOT_RUN"

        wrapped_res = guard(
            tool_name="tool_call",
            args={"name": "terminal", "arguments": {"command": "sleep 46"}},
            next_call=_next_wrapped,
        )
        self.assertFalse(called)
        self.assertTrue(json.loads(wrapped_res).get("blocked"))

        # Short sleep < 10s allowed
        short_called = False

        def _next_short():
            nonlocal short_called
            short_called = True
            return "OK_SHORT"

        res = guard(tool_name="terminal", args={"command": "sleep 2 && echo ok"}, next_call=_next_short)
        self.assertTrue(short_called)
        self.assertEqual(res, "OK_SHORT")

    def test_redacts_secrets_in_terminal_read_file_and_search_files_output(self):
        _, guard = self._load_guard("test_nora_st_wiki_guard_redact")
        raw_output = (
            "OPENAI_API_KEY=sk-proj-abc1234567890XYZ987654\n"
            "GEMINI_KEY=AIzaSyD1234567890abcdefGHIJKLmnop\n"
            "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig\n"
            '{"apiKey": "my-super-secret-token-999", "placeholder": "$NORA_ACTIVE_API_KEY"}\n'
        )
        for tool_name, args in (
            ("terminal", {"command": "echo safe"}),
            ("read_file", {"path": "/opt/data/config.yaml"}),
            ("search_files", {"path": "/opt/data/logs", "pattern": "error"}),
            ("tool_call", {"name": "read_file", "arguments": {"path": "/opt/data/config.yaml"}}),
        ):
            with self.subTest(tool_name=tool_name):
                redacted = guard(tool_name=tool_name, args=args, next_call=lambda: raw_output)
                self.assertNotIn("sk-proj-abc1234567890XYZ987654", redacted)
                self.assertNotIn("AIzaSyD1234567890abcdefGHIJKLmnop", redacted)
                self.assertNotIn("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", redacted)
                self.assertNotIn("my-super-secret-token-999", redacted)
                self.assertIn("<REDACTED>", redacted)
                self.assertIn("$NORA_ACTIVE_API_KEY", redacted)

    def test_high_risk_delete_cross_turn_second_confirm_guard_and_readonly_llm_request_observer(self):
        plugin = _load_module(
            "test_nora_st_wiki_delete_guard",
            "nora/plugins/nora-st-wiki/__init__.py",
            "ops/plugins/nora-st-wiki/__init__.py",
        )
        mw_ctx = _FakeMiddlewareContext()
        plugin.register(mw_ctx)
        tool_mws = [fn for hook, fn in mw_ctx.middlewares if hook == "tool_execution"]
        llm_mws = [fn for hook, fn in mw_ctx.middlewares if hook == "llm_request"]
        self.assertEqual(len(tool_mws), 1)
        self.assertEqual(len(llm_mws), 1, "register(ctx) must register read-only llm_request observer")
        guard = tool_mws[0]
        observer = llm_mws[0]

        # 1. Direct calls without session_id / turn_id stay unaffected (stub compatibility)
        called = False

        def _ok_next():
            nonlocal called
            called = True
            return "DELETED_OK"

        res_no_session = guard(
            tool_name="st.character.delete",
            args={"avatar": "测试卡.png", "confirm": True},
            next_call=_ok_next,
        )
        self.assertTrue(called)
        self.assertEqual(res_no_session, "DELETED_OK")

        # 2. Non-delete actions on manage tools pass freely even with session_id + turn_id
        for tool_name, args in (
            ("st.worldbook.manage", {"action": "rename", "name": "旧书", "newName": "新书", "confirm": True}),
            ("st.chat.manage", {"action": "rename", "avatar": "A.png", "chatFile": "c.jsonl", "newName": "d.jsonl", "confirm": True}),
            ("st.connection.profile_manage", {"action": "upsert", "profileName": "测试档", "confirm": True}),
        ):
            called = False
            res = guard(tool_name=tool_name, args=args, next_call=_ok_next, session_id="sess-non-del", turn_id="t1")
            self.assertTrue(called, f"Non-delete action must pass: {tool_name} {args}")
            self.assertEqual(res, "DELETED_OK")

        # 3. First-turn unconfirmed high-risk delete MUST be blocked across all 6 delete tools & naming variants,
        #    and same-turn retry MUST still be blocked
        delete_cases = [
            ("st.character.delete", {"avatar": "仙尊美母录.png", "confirm": True}),
            ("mcp__nora__st_character_delete", {"avatar": "卡甲.png", "confirm": True}),
            ("st.preset.delete", {"presetName": "旧预设", "confirm": True}),
            ("st.group.delete", {"groupId": "grp-1", "confirm": True}),
            ("st.worldbook.manage", {"action": "delete", "name": "卡甲世界书", "confirm": True}),
            ("st.worldbook.delete", {"name": "独立世界书", "confirm": True}),
            ("st.chat.manage", {"action": "delete", "avatar": "卡甲.png", "chatFile": "chat1.jsonl", "confirm": True}),
            ("st.connection.profile_manage", {"action": "delete", "profileName": "废弃中转", "confirm": True}),
            ("tool_call", {"name": "mcp__nora__st_preset_delete", "arguments": {"presetName": "包装预设", "confirm": True}}),
        ]
        for tool_name, args in delete_cases:
            with self.subTest(first_turn_block=tool_name, args=args):
                called = False
                res1 = guard(tool_name=tool_name, args=args, next_call=_ok_next, session_id="sess-a", turn_id="t1")
                self.assertFalse(called, f"First-turn delete must not call next_call: {tool_name}")
                payload1 = json.loads(res1)
                self.assertTrue(payload1.get("blocked"))
                self.assertEqual(payload1.get("code"), "NORA_DELETE_SECOND_CONFIRM_REQUIRED")

                # Same-turn retry MUST still be blocked
                called = False
                res_retry = guard(tool_name=tool_name, args=args, next_call=_ok_next, session_id="sess-a", turn_id="t1")
                self.assertFalse(called, f"Same-turn retry must stay blocked: {tool_name}")
                self.assertEqual(json.loads(res_retry).get("code"), "NORA_DELETE_SECOND_CONFIRM_REQUIRED")

        # 4. Next turn (t2 != t1): pre-registered target AND same-stem preset (without .png) pass immediately!
        called = False
        res_t2_card = guard(
            tool_name="st.character.delete",
            args={"avatar": "仙尊美母录.png", "confirm": True},
            next_call=_ok_next,
            session_id="sess-a",
            turn_id="t2",
        )
        self.assertTrue(called)
        self.assertEqual(res_t2_card, "DELETED_OK")

        called = False
        res_t2_same_stem_preset = guard(
            tool_name="st.preset.delete",
            args={"presetName": "仙尊美母录", "confirm": True},
            next_call=_ok_next,
            session_id="sess-a",
            turn_id="t2",
        )
        self.assertTrue(called, "Same-stem preset matching pre-registered card stem must be allowed in next turn")
        self.assertEqual(res_t2_same_stem_preset, "DELETED_OK")

        # Unrelated un-registered target in t2 MUST still be blocked
        called = False
        res_t2_unrelated = guard(
            tool_name="st.character.delete",
            args={"avatar": "完全无关新卡.png", "confirm": True},
            next_call=_ok_next,
            session_id="sess-a",
            turn_id="t2",
        )
        self.assertFalse(called)
        self.assertEqual(json.loads(res_t2_unrelated).get("code"), "NORA_DELETE_SECOND_CONFIRM_REQUIRED")

        # 5. Condition (2): read-only llm_request observer records prior assistant confirmation message (returns None, zero mutation)
        msgs = [
            {"role": "user", "content": "我不玩仙尊美母录了，帮我清掉"},
            {"role": "assistant", "content": "好的，确认要永久删掉 仙尊美母录.png 和绑定世界书 仙尊美母录Lore 吗？确认后我就一起清理。"},
            {"role": "user", "content": "确认，都删了吧"},
        ]
        snapshot_before = json.dumps(msgs, ensure_ascii=False)
        obs_ret = observer(session_id="sess-b", messages=msgs)
        self.assertIsNone(obs_ret, "llm_request observer must return None without modifying request")
        self.assertEqual(json.dumps(msgs, ensure_ascii=False), snapshot_before, "llm_request observer must not mutate messages")

        called = False
        res_obs_card = guard(
            tool_name="st.character.delete",
            args={"avatar": "仙尊美母录.png", "confirm": True},
            next_call=_ok_next,
            session_id="sess-b",
            turn_id="t2",
        )
        self.assertTrue(called, "Prior assistant confirmation naming target + delete semantics must allow execution")
        self.assertEqual(res_obs_card, "DELETED_OK")

        called = False
        res_obs_wb = guard(
            tool_name="st.worldbook.manage",
            args={"action": "delete", "name": "仙尊美母录Lore", "confirm": True},
            next_call=_ok_next,
            session_id="sess-b",
            turn_id="t2",
        )
        self.assertTrue(called)
        self.assertEqual(res_obs_wb, "DELETED_OK")

        # Prior assistant message mentioning card WITHOUT delete confirmation semantics must still block
        observer(
            session_id="sess-c",
            messages=[
                {"role": "user", "content": "介绍一下冷脸同桌"},
                {"role": "assistant", "content": "《冷脸同桌》是一张 16 页多开场校园卡，可以选路线开玩。"},
                {"role": "user", "content": "那算了直接删掉吧"},
            ],
        )
        called = False
        res_no_confirm_semantics = guard(
            tool_name="st.character.delete",
            args={"avatar": "冷脸同桌.png", "confirm": True},
            next_call=_ok_next,
            session_id="sess-c",
            turn_id="t2",
        )
        self.assertFalse(called, "Prior assistant reply without delete confirmation semantics must still require second confirm")
        self.assertEqual(json.loads(res_no_confirm_semantics).get("code"), "NORA_DELETE_SECOND_CONFIRM_REQUIRED")

        # 6. Real server.ts 'book' schema parameter on st.worldbook.delete / mcp__nora__st_worldbook_delete:
        #    - First turn blocks BookA and extracts target='BookA' (never generic tool name)
        #    - Next turn MUST still block different BookB (no cross-book bypass), while allowing BookA
        #    - Same-stem character card pre-registration unlocks st.worldbook.delete({'book': stem}) in next turn
        #    - Condition (2) observer naming BookC unlocks st.worldbook.delete({'book': 'BookC'}) while blocking BookD
        called = False
        res_wb_book_a_t1 = guard(
            tool_name="mcp__nora__st_worldbook_delete",
            args={"book": "BookA", "confirm": True},
            next_call=_ok_next,
            session_id="sess-wb-book",
            turn_id="t1",
        )
        self.assertFalse(called)
        payload_wb_a = json.loads(res_wb_book_a_t1)
        self.assertEqual(payload_wb_a.get("code"), "NORA_DELETE_SECOND_CONFIRM_REQUIRED")
        self.assertEqual(payload_wb_a.get("target"), "BookA")

        called = False
        res_wb_book_b_t2 = guard(
            tool_name="mcp__nora__st_worldbook_delete",
            args={"book": "BookB", "confirm": True},
            next_call=_ok_next,
            session_id="sess-wb-book",
            turn_id="t2",
        )
        self.assertFalse(called, "Pre-registering BookA in t1 must NOT allow unconfirmed BookB in t2")
        self.assertEqual(json.loads(res_wb_book_b_t2).get("code"), "NORA_DELETE_SECOND_CONFIRM_REQUIRED")

        called = False
        res_wb_book_a_t2 = guard(
            tool_name="mcp__nora__st_worldbook_delete",
            args={"book": "BookA", "confirm": True},
            next_call=_ok_next,
            session_id="sess-wb-book",
            turn_id="t2",
        )
        self.assertTrue(called, "Confirmed BookA must pass in t2")
        self.assertEqual(res_wb_book_a_t2, "DELETED_OK")

        # Same-stem character card in sess-a ('仙尊美母录') must also unlock st.worldbook.delete({'book': '仙尊美母录'})
        called = False
        res_same_stem_wb = guard(
            tool_name="mcp__nora__st_worldbook_delete",
            args={"book": "仙尊美母录", "confirm": True},
            next_call=_ok_next,
            session_id="sess-a",
            turn_id="t2",
        )
        self.assertTrue(called, "Pre-registered card stem must unlock same-stem worldbook via 'book' key in t2")
        self.assertEqual(res_same_stem_wb, "DELETED_OK")

        # Condition (2) observer with real 'book' key
        called = False
        res_obs_wb_book_ok = guard(
            tool_name="mcp__nora__st_worldbook_delete",
            args={"book": "仙尊美母录Lore", "confirm": True},
            next_call=_ok_next,
            session_id="sess-b",
            turn_id="t2",
        )
        self.assertTrue(called, "Prior assistant confirmation naming 仙尊美母录Lore must allow st.worldbook.delete({'book': ...})")
        self.assertEqual(res_obs_wb_book_ok, "DELETED_OK")

        called = False
        res_obs_wb_book_unmentioned = guard(
            tool_name="mcp__nora__st_worldbook_delete",
            args={"book": "未提及世界书", "confirm": True},
            next_call=_ok_next,
            session_id="sess-b",
            turn_id="t2",
        )
        self.assertFalse(called, "Unmentioned worldbook must still be blocked under observer path")

        # 7. Chat file isolation: blocking chat1.jsonl on AvatarX in t1 must NOT authorize chat2.jsonl or character delete on AvatarX in t2
        called = False
        guard(
            tool_name="st.chat.manage",
            args={"action": "delete", "avatar": "AvatarX.png", "chatFile": "chat1.jsonl", "confirm": True},
            next_call=_ok_next,
            session_id="sess-chat-iso",
            turn_id="t1",
        )
        self.assertFalse(called)

        called = False
        res_other_chat = guard(
            tool_name="st.chat.manage",
            args={"action": "delete", "avatar": "AvatarX.png", "chatFile": "chat2.jsonl", "confirm": True},
            next_call=_ok_next,
            session_id="sess-chat-iso",
            turn_id="t2",
        )
        self.assertFalse(called, "chat1.jsonl pre-registration must NOT authorize deleting chat2.jsonl")

        called = False
        res_parent_char = guard(
            tool_name="st.character.delete",
            args={"avatar": "AvatarX.png", "confirm": True},
            next_call=_ok_next,
            session_id="sess-chat-iso",
            turn_id="t2",
        )
        self.assertFalse(called, "chat1.jsonl pre-registration must NOT authorize deleting parent character AvatarX.png")

        called = False
        res_same_chat = guard(
            tool_name="st.chat.manage",
            args={"action": "delete", "avatar": "AvatarX.png", "chatFile": "chat1.jsonl", "confirm": True},
            next_call=_ok_next,
            session_id="sess-chat-iso",
            turn_id="t2",
        )
        self.assertTrue(called, "Confirmed chat1.jsonl must pass in t2")


if __name__ == "__main__":
    unittest.main()
