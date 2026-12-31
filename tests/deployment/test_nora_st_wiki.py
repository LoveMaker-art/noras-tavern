"""TDD tests for nora-st-wiki: zero iron-gate middleware, 20-doc standalone nora/st-kb, and L1/L2 progressive disclosure."""
from __future__ import annotations

import ast
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]

FORBIDDEN_PLUGIN_TERMS = (
    "大白话",
    "白话",
    "NORA_DELETE_SECOND_CONFIRM_REQUIRED",
    "NORA_SLEEP_BLOCKED",
    "NORA_SECRET_ACCESS_BLOCKED",
    "NORA_HOST_CONFIG_WRITE_BLOCKED",
    "register_middleware",
    "skill_view",
)

FORBIDDEN_KB_PATCH_TERMS = (
    "已接收（不回显）",
    "confirm: true",
    "刷新前别在旧页面点保存",
    "skill_view",
    "不再硬贴顶行加粗横幅",
    "NORA_DELETE_SECOND_CONFIRM_REQUIRED",
)

EXPLICIT_COMMUNITY_NAME_RE = re.compile(r"类脑|odysseia|[oοΟ][δΔ][υΥ][σΣ][σΣ][εΕ][ιΙ][αΑ]", re.I)

# 25 real player queries covering official UI labels, deep secondary buttons,
# colloquial player slang, macros/slash commands, and all 18 vanilla ST modules.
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

# 6 cloud & real-play queries that must hit 19-nora-cloud-and-play.md in 1 hop.
CLOUD_AND_PLAY_BENCHMARK = (
    ("酒馆网页首次打开加载慢 转圈 缓存 网络加速 开启魔法", ("19-nora-cloud-and-play.md",)),
    ("手机安全区 safe-area 虚拟按键 底部遮挡 nora-safe-bottom-override", ("19-nora-cloud-and-play.md",)),
    ("默认模型 csp 扣费 换更细腻的模型 推荐国内api milo", ("19-nora-cloud-and-play.md",)),
    ("手机发原图防压缩 重前端立绘不动 画面静止 怎么推进时间快进", ("19-nora-cloud-and-play.md",)),
    ("角色同名预设 自动切换 autoSelectPreset 连接档绑预设 选项框", ("19-nora-cloud-and-play.md",)),
    ("发消息一直转圈 整段蹦出 function_calling 伪流式 429 空回复", ("19-nora-cloud-and-play.md",)),
    ("平时大家都在哪找中文角色卡", ("19-nora-cloud-and-play.md",)),
    ("小红书看到的酒馆卡去哪领", ("19-nora-cloud-and-play.md",)),
    ("类脑 棱镜 旅程 找中文卡 闲鱼买卡避坑", ("19-nora-cloud-and-play.md",)),
    ("右上角未知悬浮窗 创意工坊面板 角色卡脚本 预设脚本 全局扩展", ("19-nora-cloud-and-play.md",)),
    ("打开角色卡 聊天记录没了 角色主存档书签 chat .jsonl 怎么恢复", ("19-nora-cloud-and-play.md",)),
)

# 6 Advanced Preset & Petals v7 queries that must hit 20-advanced-preset-and-petals.md in 1 hop.
PETALS_BENCHMARK = (
    ("花瓣预设复述我的话 扩写改续写 防抢话", ("20-advanced-preset-and-petals.md",)),
    ("花瓣文风 张爱玲 Kryos Eros", ("20-advanced-preset-and-petals.md",)),
    ("花瓣切换 Claude Gemini 思维签名 400 assumeToolSupport", ("20-advanced-preset-and-petals.md",)),
    ("输入框上方五个快捷按钮 小苍兰 @Freesia 支线 #if 冻结变量", ("20-advanced-preset-and-petals.md",)),
    ("花瓣省 Token 事件摘要 我的模组", ("20-advanced-preset-and-petals.md",)),
    ("花瓣预设 互斥组 显式置 false 状态栏 选项框 行内批注", ("20-advanced-preset-and-petals.md",)),
    ("花瓣预设 MVU 变量不更新 UpdateVariable", ("20-advanced-preset-and-petals.md",)),
    ("花瓣预设玩 MVU 变量卡数值不更新 UpdateVariable", ("20-advanced-preset-and-petals.md",)),
)


# 5 Nora Story Ledger v3 queries that must hit 11-memory / 18-extensions / 19-nora-cloud-and-play in 1 hop.
STORY_LEDGER_BENCHMARK = (
    ("聊太长角色失忆怎么办", ("11-memory.md",)),
    ("诺拉剧情账本在哪关", ("11-memory.md", "18-extensions.md")),
    ("后台总结太慢能换便宜模型吗", ("11-memory.md", "19-nora-cloud-and-play.md")),
    ("剧情账本 改楼 删楼 分支 会剧透吗", ("11-memory.md", "19-nora-cloud-and-play.md")),
    ("四基线扩展 诺拉剧情账本 魔法棒", ("18-extensions.md",)),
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
        self.middlewares = []

    def register_tool(self, *, name, toolset, schema, handler, description=""):
        self.tools.append({
            "name": name,
            "toolset": toolset,
            "schema": schema,
            "handler": handler,
            "description": description,
        })
        return {"name": name}

    def register_middleware(self, hook_name, handler):
        self.middlewares.append((hook_name, handler))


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
            "nora/st-kb",
            "ops/st-kb",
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
        self.assertEqual(len(ctx.tools), 2, "nora-st-wiki must register exactly 2 tools (st_wiki_search + st_kb_catalog)")
        wiki_tool = next(t for t in ctx.tools if t["name"] == "st_wiki_search")
        return plugin, wiki_tool, ctx

    def _register_both_tools(self, mod_name: str):
        plugin = _load_module(
            mod_name,
            "nora/plugins/nora-st-wiki/__init__.py",
            "ops/plugins/nora-st-wiki/__init__.py",
        )
        ctx = _FakeToolContext()
        plugin.register(ctx)
        by_name = {t["name"]: t for t in ctx.tools}
        self.assertEqual(set(by_name.keys()), {"st_wiki_search", "st_kb_catalog"})
        return plugin, by_name["st_wiki_search"], by_name["st_kb_catalog"], ctx

    def test_plugin_manifest_pure_python_zero_third_party_deps_and_zero_iron_gate_middleware(self):
        self.assertTrue(self.plugin_yaml.is_file(), f"Missing {self.plugin_yaml}")
        self.assertTrue(self.plugin_py.is_file(), f"Missing {self.plugin_py}")

        manifest_text = self.plugin_yaml.read_text(encoding="utf-8")
        self.assertIn("name: nora-st-wiki", manifest_text)

        source = self.plugin_py.read_text(encoding="utf-8")
        for forbidden in FORBIDDEN_PLUGIN_TERMS:
            self.assertNotIn(forbidden, source, f"Plugin must not contain {forbidden!r}")

        _, _, ctx = self._register_handler("test_nora_st_wiki_zero_mw")
        self.assertEqual(
            ctx.middlewares,
            [],
            "nora-st-wiki must register ZERO tool_execution or llm_request middleware",
        )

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

    def test_registers_st_wiki_search_with_l1_l2_schema(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_reg")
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
        self.assertIn("doc", props)
        self.assertIn("section", props)
        self.assertEqual(props["queries"].get("type"), "array")
        self.assertEqual(props["top_k"].get("type"), "integer")
        self.assertEqual(props["doc"].get("type"), "string")
        self.assertEqual(props["section"].get("type"), "string")

    def test_standalone_20_doc_st_kb_slicing_and_zero_patch_tails(self):
        self.assertTrue(self.real_st_kb.is_dir(), f"Standalone st-kb dir missing: {self.real_st_kb}")
        plugin, _, _ = self._register_handler("test_nora_st_wiki_slice")
        index = plugin._get_index(self.real_st_kb)
        # 20 orthogonal docs slice into 100+ section cards; README.md stays out of regular cards
        self.assertGreaterEqual(len(index.cards), 100)
        files_indexed = {card.filename for card in index.cards}
        real_doc_files = {p.name for p in self.real_st_kb.glob("*.md") if p.name.lower() != "readme.md"}
        self.assertNotIn("README.md", files_indexed)
        self.assertEqual(files_indexed, real_doc_files)
        self.assertGreaterEqual(len(files_indexed), 20)
        self.assertIn("19-nora-cloud-and-play.md", files_indexed)
        self.assertIn("20-advanced-preset-and-petals.md", files_indexed)
        for card in index.cards:
            self.assertTrue(card.breadcrumb.strip())
            self.assertTrue(card.body.strip())

        for md_path in sorted(self.real_st_kb.glob("*.md")):
            text = md_path.read_text(encoding="utf-8")
            for forbidden in FORBIDDEN_KB_PATCH_TERMS:
                self.assertNotIn(
                    forbidden,
                    text,
                    f"{md_path.name} must not contain stale patch phrase {forbidden!r}",
                )
            self.assertIsNone(
                EXPLICIT_COMMUNITY_NAME_RE.search(text),
                f"{md_path.name} must not contain explicit low-profile community names",
            )

        doc19 = (self.real_st_kb / "19-nora-cloud-and-play.md").read_text(encoding="utf-8")
        self.assertIn("默认原生开启", doc19)
        self.assertIn("无需", doc19)
        self.assertIn("开启魔法", doc19)
        self.assertNotIn("而后台由诺拉在后台", doc19, "19-nora-cloud-and-play.md line 12 must fix duplicate wording")
        for jargon in ("写入覆写变量", "伪流式", "工具占位"):
            self.assertNotIn(jargon, doc19, f"19-nora-cloud-and-play.md must smooth engineering jargon {jargon!r}")
        for keyword in ("function_calling", "dummy", "--nora-safe-bottom-override"):
            self.assertIn(keyword, doc19, f"19-nora-cloud-and-play.md must keep BM25 retrieval keyword {keyword!r}")
        for card_map_token in (
            "小红书",
            "B站",
            "百度贴吧",
            "904830926",
            "闲鱼",
            "答题制中文酒馆创作社区",
            "st_kb_catalog",
            "Prism//棱镜",
            "旅程",
            "Discord",
            "Chub",
            "RisuRealm",
            ".charx",
        ):
            self.assertIn(card_map_token, doc19, f"19-nora-cloud-and-play.md must document card-map fact {card_map_token!r}")
        for fragile in ("http://", "https://", "discord.gg"):
            self.assertNotIn(fragile, doc19, f"19-nora-cloud-and-play.md must not hardcode fragile URL/invite {fragile!r}")
        section42 = doc19.split("### 4.2 ", 1)[1].split("## 5.", 1)[0]
        self.assertLess(
            section42.index("答题制中文酒馆创作社区"),
            section42.index("小红书"),
            "19-nora-cloud-and-play.md §4.2 must lead with core Discord communities before domestic discovery channels",
        )
        self.assertLess(
            section42.index("小红书"),
            section42.index("Chub"),
            "19-nora-cloud-and-play.md §4.2 must place domestic discovery & Discord onboarding guide before overseas card sites",
        )
        for radar_fact in ("三层来源", "角色卡层", "预设层", "全局扩展", "主存档书签", ".jsonl"):
            self.assertIn(radar_fact, doc19, f"19-nora-cloud-and-play.md must document widget/bookmark fact {radar_fact!r}")

        doc20 = (self.real_st_kb / "20-advanced-preset-and-petals.md").read_text(encoding="utf-8")
        for token in (
            "AP · Petals Preset",
            "deepseek-tool",
            "assumeToolSupport",
            "mode-expansion",
            "mode-continuation",
            "narrative-boundaries",
            "style-kryos",
            "style-eros",
            "status-bar",
            "freesia-comments",
            "freezeVariables",
            "event-synopsis",
            "userModules",
            "multiModel",
            "UpdateVariable",
            "JSONPatch",
            "plaintext",
            "output-structure",
            "单步工具通道",
            "纯文本输出模式",
            "输出结构开关",
            "顶部状态栏",
            "行动选项",
        ):
            self.assertIn(token, doc20, f"20-advanced-preset-and-petals.md must document {token!r}")

    def test_field_weighting_title_3x_bold_code_2_5x_over_body_1x(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_weights")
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

        pos_title = out.find("st-kb/01-title.md")
        pos_bold = out.find("st-kb/02-bold.md")
        pos_body = out.find("st-kb/03-body.md")
        self.assertNotEqual(pos_title, -1)
        self.assertNotEqual(pos_bold, -1)
        self.assertNotEqual(pos_body, -1)
        self.assertLess(pos_title, pos_bold, "Title (3.0x) must rank above bold/code (2.5x)")
        self.assertLess(pos_bold, pos_body, "Bold/code (2.5x) must rank above plain body (1.0x)")

    def test_mtime_ns_hot_reload_on_dynamic_add_modify_delete(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_hotreload")
        kb_dir = self.root / "dynamic-kb"
        kb_dir.mkdir()
        shutil.copy2(self.real_st_kb / "01-ui.md", kb_dir / "01-ui.md")
        shutil.copy2(self.real_st_kb / "README.md", kb_dir / "README.md")

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(kb_dir)}):
            before = tool["handler"]({"query": "量子折跃门开关"})
            self.assertNotIn("st-kb/99-test.md", before)
            self.assertIn("st-kb/01-ui.md", before)

            dynamic_file = kb_dir / "99-test.md"
            dynamic_file.write_text(
                "# 99：量子折跃实验室（ST 1.20.1）\n\n"
                "## 1. 折跃引擎控制\n\n"
                "点击 **`量子折跃门开关`** 并启用 `quantum_warp_mode` 即可开启跨星系跳转。\n",
                encoding="utf-8",
            )
            after_add = tool["handler"]({"query": "量子折跃门开关"})
            self.assertIn("st-kb/99-test.md", after_add)
            self.assertIn("quantum_warp_mode", after_add)

            old_stat = dynamic_file.stat()
            dynamic_file.write_text(
                "# 99：量子折跃实验室（ST 1.20.1）\n\n"
                "## 1. 折跃引擎控制\n\n"
                "点击 **`量子折跃门开关`**。\n\n"
                "## 2. 星际锚点校准\n\n"
                "调整 **`星际锚点校准仪`**（`star_anchor_calib`）防止跃迁偏航。\n",
                encoding="utf-8",
            )
            os.utime(dynamic_file, ns=(old_stat.st_atime_ns, old_stat.st_mtime_ns + 1_000_000))
            after_mod = tool["handler"]({"query": "星际锚点校准仪"})
            self.assertIn("st-kb/99-test.md", after_mod)
            self.assertIn("star_anchor_calib", after_mod)

            dynamic_file.unlink()
            after_del = tool["handler"]({"query": "星际锚点校准仪"})
            self.assertNotIn("st-kb/99-test.md", after_del)
            self.assertIn("st-kb/01-ui.md", after_del)

    def test_real_player_25_query_cloud_6_query_and_petals_6_query_benchmarks_top3_accuracy(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_benchmark")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            tool["handler"]({"query": "世界书"})
            for query, expected_files in REAL_PLAYER_BENCHMARK + CLOUD_AND_PLAY_BENCHMARK + PETALS_BENCHMARK:
                with self.subTest(query=query, expected=expected_files):
                    t0 = time.perf_counter()
                    result = tool["handler"]({"query": query, "top_k": 3})
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0
                    self.assertTrue(result.strip())
                    self.assertLessEqual(len(result), 4500, f"Output exceeded 4500 chars for {query!r}")
                    self.assertTrue(
                        any(f"st-kb/{fname}" in result for fname in expected_files),
                        f"Expected one of {expected_files} in Top 3 for {query!r}, got:\n{result[:600]}",
                    )
                    self.assertLess(elapsed_ms, 200.0, f"Query {query!r} unexpectedly slow: {elapsed_ms:.1f}ms")

            slow_boot = tool["handler"]({"query": "首次进馆打开慢 转圈 开启魔法", "top_k": 2})
            self.assertIn("st-kb/19-nora-cloud-and-play.md", slow_boot)
            self.assertIn("开启魔法", slow_boot)

            petals_mvu = tool["handler"]({"query": "花瓣预设 MVU 变量不更新 UpdateVariable", "top_k": 3})
            self.assertIn("st-kb/20-advanced-preset-and-petals.md", petals_mvu)
            self.assertIn("plaintext", petals_mvu)
            self.assertIn("output-structure", petals_mvu)

            for card_q in ("平时大家都在哪找中文角色卡", "小红书看到的酒馆卡去哪领"):
                with self.subTest(card_map_query=card_q):
                    card_res = tool["handler"]({"query": card_q, "top_k": 3})
                    first_line = card_res.splitlines()[0]
                    self.assertIn("st-kb/19-nora-cloud-and-play.md", first_line)
                    self.assertIn("小红书", card_res)
                    self.assertIn("闲鱼", card_res)
                    self.assertIn("Prism//棱镜", card_res)
                    self.assertIn("Chub", card_res)

            import_res = tool["handler"]({"query": "怎么导入角色卡", "top_k": 3})
            self.assertIn("st-kb/05-characters.md", import_res)

    def test_discreet_community_input_recall_and_zero_explicit_name_output(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_discreet_community")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            for q in ("类脑 找中文卡", "Discord 找中文角色卡"):
                with self.subTest(query=q):
                    res = tool["handler"]({"query": q, "top_k": 3})
                    first_line = res.splitlines()[0]
                    self.assertIn(
                        "st-kb/19-nora-cloud-and-play.md",
                        first_line,
                        f"Expected 19-nora-cloud-and-play.md ranked #1 for {q!r}, got:\n{res[:400]}",
                    )
                    self.assertIsNone(
                        EXPLICIT_COMMUNITY_NAME_RE.search(res),
                        f"Search output for {q!r} must not expose explicit community names:\n{res[:400]}",
                    )

            ext_res = tool["handler"]({"query": "类脑卡 状态栏 变量卡", "top_k": 3})
            self.assertIn("st-kb/18-extensions.md", ext_res)
            self.assertIsNone(
                EXPLICIT_COMMUNITY_NAME_RE.search(ext_res),
                "Search output for extension query must not expose explicit community names",
            )

    def test_zero_card_baseline_assistant_and_petals_status_bar_retrieval(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_zero_card")
        plugin_src = self.plugin_py.read_text(encoding="utf-8")
        self.assertNotIn("19 篇", plugin_src, "nora-st-wiki fallback text must say 20 篇, not 19 篇")

        for doc_name in ("10-world-info.md", "12-regex.md", "19-nora-cloud-and-play.md"):
            doc_text = (self.real_st_kb / doc_name).read_text(encoding="utf-8")
            self.assertNotIn("st-mcp", doc_text, f"{doc_name} must not leak raw st-mcp")
            self.assertNotIn("HEAVY_FRONTEND_REGEX_PROTECTED", doc_text, f"{doc_name} must not leak internal code")

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            for q in ("酒馆里没有自带角色卡吗", "有没有内置卡", "为什么点进酒馆首页是空的"):
                with self.subTest(zero_card_query=q):
                    res = tool["handler"]({"query": q, "top_k": 3})
                    self.assertIn("st-kb/19-nora-cloud-and-play.md", res, f"Expected 19-nora-cloud-and-play.md for {q!r}, got:\n{res[:500]}")
                    self.assertIn("0 张内置角色卡", res)

            asst_res = tool["handler"]({"query": "欢迎页的Assistant是谁", "top_k": 3})
            self.assertIn("st-kb/01-ui.md", asst_res, f"Expected 01-ui.md for Assistant query, got:\n{asst_res[:500]}")
            self.assertIn("不是 ClawChat 里的诺拉", asst_res)
            self.assertIn("default_Assistant.png", asst_res)

            sb_res = tool["handler"]({"query": "顶部状态栏怎么关", "top_k": 3})
            self.assertIn("st-kb/20-advanced-preset-and-petals.md", sb_res, f"Expected 20-advanced-preset-and-petals.md for status bar query, got:\n{sb_res[:500]}")
            self.assertIn("status-bar", sb_res)

            real_doc_files = {p.name for p in self.real_st_kb.glob("*.md") if p.name.lower() != "readme.md"}
            beginner_res = tool["handler"]({"query": "新手怎么玩", "top_k": 3})
            self.assertIn("st-kb/01-ui.md", beginner_res)
            self.assertIn("空白欢迎首页", beginner_res)
            self.assertIn("st-kb/README.md", beginner_res)
            self.assertIn(f"{len(real_doc_files)} 篇", beginner_res)
            self.assertNotIn("19 篇", beginner_res)

    def test_l1_sibling_section_footer_and_l2_doc_section_progressive_disclosure(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_l1_l2")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            # L1 search appends compact 1-line sibling section directory footer for matched doc
            l1_res = tool["handler"]({"query": "蓝灯绿灯包含组", "top_k": 2})
            self.assertIn("st-kb/10-world-info.md", l1_res)
            self.assertIn("[10-world-info 同篇其他小节:", l1_res)
            self.assertLessEqual(len(l1_res), 4500)

            # L2 doc-only call returns heading tree + intro summary <= 1500 chars
            l2_toc = tool["handler"]({"doc": "10-world-info"})
            self.assertIn("10-world-info.md", l2_toc)
            self.assertIn("插入位置", l2_toc)
            self.assertLessEqual(len(l2_toc), 1500)

            # L2 doc + section returns full matched section <= 4500 chars
            l2_sec = tool["handler"]({"doc": "10-world-info.md", "section": "插入位置"})
            self.assertIn("st-kb/10-world-info.md", l2_sec)
            self.assertIn("插入位置", l2_sec)
            self.assertLessEqual(len(l2_sec), 4500)

            # L2 works on 19-nora-cloud-and-play and 20-advanced-preset-and-petals too
            l2_cloud = tool["handler"]({"doc": "19-nora-cloud-and-play", "section": "安全区"})
            self.assertIn("st-kb/19-nora-cloud-and-play.md", l2_cloud)
            self.assertIn("--nora-safe-bottom-override", l2_cloud)
            self.assertLessEqual(len(l2_cloud), 4500)

            l2_petals_toc = tool["handler"]({"doc": "20-advanced-preset-and-petals"})
            self.assertIn("20-advanced-preset-and-petals.md", l2_petals_toc)
            self.assertIn("互斥组", l2_petals_toc)
            self.assertLessEqual(len(l2_petals_toc), 1500)

            l2_petals_sec = tool["handler"]({"doc": "20-advanced-preset-and-petals", "section": "互斥组"})
            self.assertIn("st-kb/20-advanced-preset-and-petals.md", l2_petals_sec)
            self.assertIn("mode-expansion", l2_petals_sec)
            self.assertLessEqual(len(l2_petals_sec), 4500)

            # Unknown doc falls back gracefully with directory list
            l2_missing = tool["handler"]({"doc": "99-does-not-exist"})
            self.assertIn("19-nora-cloud-and-play", l2_missing)
            self.assertIn("20-advanced-preset-and-petals", l2_missing)

    def test_summarize_beginner_pitfall_queries_hit_11_memory_section_1(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_summarize_pitfalls")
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
                    self.assertIn("st-kb/11-memory.md", first_header)
                    self.assertIn("1. 总结", first_header)
                    for token in expected_tokens:
                        self.assertIn(token, result, f"Expected {token!r} in search result for {query!r}")

    def test_multi_query_cross_module_aggregation(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_multi")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            result = tool["handler"]({
                "queries": ["世界书 锚点 outlet", "预设 引用 outlet"],
                "top_k": 3,
            })
        self.assertIn("st-kb/10-world-info.md", result)
        self.assertIn("st-kb/08-presets.md", result)
        self.assertLessEqual(len(result), 4500)

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            capped = tool["handler"]({
                "queries": ["马甲防串戏", "数据女仆清理", "群聊禁言", "第四条应被截断"],
                "top_k": 99,
            })
        self.assertTrue(capped.strip())
        self.assertLessEqual(len(capped), 4500)

    def test_broad_empty_and_unknown_queries_fallback_to_01_ui_and_readme(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_fallback")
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
                    self.assertIn("st-kb/01-ui.md", result)
                    self.assertIn("st-kb/README.md", result)
                    self.assertLessEqual(len(result), 4500)

    def test_output_never_exceeds_4500_chars_even_with_top_k_5(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_budget")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            result = tool["handler"]({"query": "顶栏 抽屉 图标 菜单 宏 斜杠命令", "top_k": 5})
        self.assertTrue(result.strip())
        self.assertLessEqual(len(result), 4500)
        self.assertIn("st-kb/", result)

    def test_hermes_home_resolution_priority_standalone_st_kb(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_home")
        fake_home = self.root / "hermes-home"
        kb_dir = fake_home / "st-kb"
        kb_dir.mkdir(parents=True)
        (kb_dir / "88-custom.md").write_text(
            "# 88：自定义路径测试\n\n## 1. 专属秘钥\n\n输入 **`翡翠罗盘指令`**（`emerald_compass_cmd`）。\n",
            encoding="utf-8",
        )
        env = {k: v for k, v in os.environ.items() if k != "NORA_ST_WIKI_DIR"}
        env["HERMES_HOME"] = str(fake_home)
        with mock.patch.dict(os.environ, env, clear=True):
            result = tool["handler"]({"query": "翡翠罗盘指令"})
        self.assertIn("st-kb/88-custom.md", result)
        self.assertIn("emerald_compass_cmd", result)

    def test_st_1201_new_features_retrieval_and_facts(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_1201")
        self.assertIn("1.20.1", tool["description"])
        manifest_text = self.plugin_yaml.read_text(encoding="utf-8")
        self.assertIn("1.20.1", manifest_text)

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            cases = (
                (
                    "世界书 人设 三态过滤 角色 标签 马甲 排除",
                    "st-kb/10-world-info.md",
                    ("oneOf", "required", "excluded", "单向"),
                ),
                (
                    "附加参数 请求头 max_completion_tokens openai_token_limit_parameter",
                    "st-kb/02-api.md",
                    ("include_headers", "max_completion_tokens"),
                ),
                (
                    "启用自定义 CSS 临时关掉自定义样式不删代码",
                    "st-kb/15-appearance.md",
                    ("启用自定义 CSS", "custom_css_enabled"),
                ),
                (
                    "/custom-css /openrouter-providers 斜杠命令",
                    "st-kb/14-macros.md",
                    ("/custom-css", "/openrouter-providers"),
                ),
                (
                    "llama.cpp 向量源 专用模型 llamacpp_model",
                    "st-kb/11-memory.md",
                    ("llamacpp_model",),
                ),
                (
                    "Claude Fable 5 花瓣预设 推荐档位 Opus 4.7",
                    "st-kb/20-advanced-preset-and-petals.md",
                    ("claude-5-5-plus", "claude-4-6-5", "Fable"),
                ),
            )
            for query, expected_doc, expected_tokens in cases:
                with self.subTest(query=query):
                    res = tool["handler"]({"query": query, "top_k": 3})
                    self.assertIn(
                        expected_doc,
                        res,
                        f"Expected {expected_doc} for {query!r}, got:\n{res[:600]}",
                    )
                    for token in expected_tokens:
                        self.assertIn(
                            token,
                            res,
                            f"Expected {token!r} in result for {query!r}, got:\n{res[:600]}",
                        )

            fallback = tool["handler"]({"query": ""})
            self.assertIn("1.20.1", fallback)

    def test_story_ledger_1_hop_retrieval_and_zero_internal_jargon(self):
        _, tool, _ = self._register_handler("test_nora_st_wiki_story_ledger")
        for doc_name in ("11-memory.md", "18-extensions.md", "19-nora-cloud-and-play.md"):
            doc_text = (self.real_st_kb / doc_name).read_text(encoding="utf-8")
            for forbidden in ("st-mcp", "HEAVY_FRONTEND_REGEX_PROTECTED", "NORA_SENSITIVE_FIELD_DENIED"):
                self.assertNotIn(forbidden, doc_text, f"{doc_name} must not leak internal token {forbidden!r}")

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            for query, expected_files in STORY_LEDGER_BENCHMARK:
                with self.subTest(query=query, expected=expected_files):
                    res = tool["handler"]({"query": query, "top_k": 3})
                    self.assertLessEqual(len(res), 4500)
                    self.assertTrue(
                        any(f"st-kb/{fname}" in res for fname in expected_files),
                        f"Expected one of {expected_files} in Top 3 for {query!r}, got:\n{res[:600]}",
                    )
                    self.assertIn("诺拉剧情账本", res, f"Expected 诺拉剧情账本 in result for {query!r}")

            off_res = tool["handler"]({"query": "诺拉剧情账本在哪关", "top_k": 3})
            self.assertIn("对当前这张卡生效", off_res)

            model_res = tool["handler"]({"query": "后台总结太慢能换便宜模型吗", "top_k": 3})
            self.assertIn("后台整理模型", model_res)
            self.assertIn("使用已存连接配置档", model_res)

            rewind_res = tool["handler"]({"query": "剧情账本 改楼 删楼 分支 会剧透吗", "top_k": 3})
            self.assertIn("回退", rewind_res)
            self.assertIn("分支", rewind_res)

    def test_zero_hardcoded_business_synonym_table_and_frontmatter_dynamic_wiki(self):
        source = self.plugin_py.read_text(encoding="utf-8")
        self.assertNotIn("_SYNONYM_RULES", source, "Python source must remove hardcoded 40+ business _SYNONYM_RULES table")
        for leaked_business_term in ("马甲", "蓝灯", "数据女仆", "张爱玲", "花瓣预设", "三态过滤", "剧情账本"):
            self.assertNotIn(
                leaked_business_term,
                source,
                f"Business synonym {leaked_business_term!r} must live in st-kb/*.md Frontmatter, not Python source",
            )

        # Every numbered st-kb/*.md must start with flat YAML Frontmatter (id/title/summary/keywords)
        for md_path in sorted(self.real_st_kb.glob("*.md")):
            if md_path.name.lower() == "readme.md":
                continue
            text = md_path.read_text(encoding="utf-8")
            self.assertTrue(text.startswith("---\n"), f"{md_path.name} must start with YAML Frontmatter")
            fm_end = text.find("\n---\n", 4)
            self.assertGreater(fm_end, 4, f"{md_path.name} must close YAML Frontmatter")
            fm_block = text[4:fm_end]
            for req_key in ("id:", "title:", "summary:", "keywords:"):
                self.assertIn(req_key, fm_block, f"{md_path.name} Frontmatter missing {req_key}")

        # Verify universal practical facts added to 08/11/18/19.md (with zero explicit community names)
        doc08 = (self.real_st_kb / "08-presets.md").read_text(encoding="utf-8")
        self.assertIn("双开关", doc08)
        self.assertIn("破限", doc08)
        doc11 = (self.real_st_kb / "11-memory.md").read_text(encoding="utf-8")
        self.assertIn("MagVarUpdate", doc11)
        self.assertIn("enableServerPlugins", doc11)
        self.assertIn("对当前这张卡生效", doc11)
        doc18 = (self.real_st_kb / "18-extensions.md").read_text(encoding="utf-8")
        self.assertIn("enableServerPlugins", doc18)
        self.assertIn("二选一", doc18)
        doc19 = (self.real_st_kb / "19-nora-cloud-and-play.md").read_text(encoding="utf-8")
        for practical_token in ("无文本频道", ".zip", "TavernDB-ACU", "空壳", "20MB", "35k", "破限"):
            self.assertIn(practical_token, doc19, f"19-nora-cloud-and-play.md must document {practical_token!r}")

        # Dynamic add/delete of a new wiki doc via Frontmatter keywords + dynamic L0 overview + catalog isolation
        _, wiki_tool, _ = self._register_handler("test_nora_st_wiki_dynamic_fm")
        kb_dir = self.root / "dynamic-fm-kb"
        shutil.copytree(self.real_st_kb, kb_dir)

        base_doc_count = len([p for p in self.real_st_kb.glob("*.md") if p.name.lower() != "readme.md"])
        new_doc = kb_dir / "21-custom-guide.md"
        new_doc.write_text(
            "---\n"
            'id: "21-custom-guide"\n'
            'title: "21：自定义动态测试专篇"\n'
            'summary: "用于验证 Frontmatter 动态增删与关键词召回的测试专篇"\n'
            'keywords: ["暗号测试词", "星海灯塔口令"]\n'
            "---\n\n"
            "# 21：自定义动态测试专篇\n\n"
            "## 1. 动态热加载规则\n\n"
            "只需把带有 Frontmatter 的 Markdown 放入目录即可即时生效。\n",
            encoding="utf-8",
        )
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(kb_dir)}):
            hit = wiki_tool["handler"]({"query": "暗号测试词", "top_k": 3})
            self.assertIn("st-kb/21-custom-guide.md", hit)
            l0_after_add = wiki_tool["handler"]({"query": ""})
            self.assertIn(f"{base_doc_count + 1} 篇", l0_after_add)
            self.assertIn("21-custom-guide.md", l0_after_add)
            # Ensure st_wiki_search never mixes catalog/*.md reviews into wiki results
            stone_wiki = wiki_tool["handler"]({"query": "宠物石头 复还 最短路径", "top_k": 3})
            self.assertNotIn("catalog/", stone_wiki)
            self.assertNotIn("宠物石头.md", stone_wiki)

            new_doc.unlink()
            after_del = wiki_tool["handler"]({"query": "暗号测试词", "top_k": 3})
            self.assertNotIn("21-custom-guide.md", after_del)
            l0_after_del = wiki_tool["handler"]({"query": ""})
            self.assertIn(f"{base_doc_count} 篇", l0_after_del)
            self.assertNotIn("21-custom-guide.md", l0_after_del)

    def test_st_kb_catalog_poka_yoke_schema_overview_browse_lookup_detail_and_hot_reload(self):
        plugin, _, catalog_tool, _ = self._register_both_tools("test_nora_st_kb_catalog_full")
        self.assertEqual(catalog_tool["toolset"], "project")
        schema = catalog_tool["schema"]
        props = schema.get("parameters", {}).get("properties", {})
        # Poka-yoke: physically NO query parameter!
        for forbidden_param in ("query", "queries", "q", "search", "keyword"):
            self.assertNotIn(forbidden_param, props, f"st_kb_catalog schema must forbid {forbidden_param!r}")
        for required_param in ("mode", "kind", "contentRating", "origin", "domain", "focus", "compat", "sort", "nameOrIp", "ids", "offset", "limit"):
            self.assertIn(required_param, props, f"st_kb_catalog schema missing {required_param!r}")

        catalog_dir = self.real_st_kb / "catalog"
        self.assertTrue((catalog_dir / "taxonomy.yaml").is_file(), "nora/st-kb/catalog/taxonomy.yaml must exist")

        # Prepare a fake ST dataRoot + hermes_home for MVU readiness tests (real tavern_helper global script carrier)
        fake_hermes = self.root / "catalog-hermes"
        fake_hermes.mkdir()
        fake_data_root = self.root / "vanilla-st-data"
        (fake_data_root / "default-user").mkdir(parents=True)
        (fake_data_root / "default-user/settings.json").write_text(
            json.dumps({
                "extension_settings": {
                    "disabledExtensions": [],
                    "tavern_helper": {
                        "script": {
                            "enabled": {"global": True},
                            "scripts": [
                                {
                                    "type": "script",
                                    "id": "mvu-global-1",
                                    "name": "MVU 变量框架",
                                    "enabled": True,
                                    "content": "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';",
                                }
                            ],
                        }
                    },
                }
            }),
            encoding="utf-8",
        )
        (fake_hermes / "nora-instance.json").write_text(
            json.dumps({"schema": 1, "vanillaDataRoot": str(fake_data_root)}),
            encoding="utf-8",
        )

        env = {"NORA_ST_WIKI_DIR": str(self.real_st_kb), "HERMES_HOME": str(fake_hermes)}
        with mock.patch.dict(os.environ, env):
            # 1. Overview (L0 <= 3500 chars) + default empty call falls back to overview
            ov_raw = catalog_tool["handler"]({})
            self.assertLessEqual(len(ov_raw), 3500)
            ov = json.loads(ov_raw)
            self.assertEqual(ov["mode"], "overview")
            self.assertGreaterEqual(ov["kindCounts"]["card"]["recommendableCount"], 80)
            self.assertEqual(ov["kindCounts"]["preset"]["recommendableCount"], 3)
            self.assertGreaterEqual(ov["kindCounts"]["plugin"]["recommendableCount"], 10)
            self.assertIsNone(EXPLICIT_COMMUNITY_NAME_RE.search(ov_raw))

            # 2. Browse presets (<= 5 hits -> auto-inline L2, excludes caution deepseek v4 破限 0.3)
            preset_raw = catalog_tool["handler"]({"mode": "browse", "kind": "preset"})
            self.assertLessEqual(len(preset_raw), 9000)
            preset_res = json.loads(preset_raw)
            self.assertEqual(preset_res["totalMatched"], 3)
            self.assertTrue(preset_res["inlinedDetail"])
            preset_ids = {item["id"] for item in preset_res["details"]}
            self.assertNotIn("deepseek-v4-破限-0-3", preset_ids)
            self.assertIn("创世回廊_v0-91", preset_ids)
            for item in preset_res["details"]:
                self.assertTrue(item["markdownBody"].strip())
                self.assertTrue(item["discordUrl"].startswith("https://discord.com/"))
                self.assertNotIn("qualityBand", item)

            # 3. Browse SFW 古风 (alias -> D03) + out_of_box, excludes caution 红尘客栈, no discordUrl in L1 (if >5)
            gufeng_raw = catalog_tool["handler"]({"mode": "browse", "contentRating": "SFW", "domain": "古风"})
            self.assertLessEqual(len(gufeng_raw), 9000)
            gufeng = json.loads(gufeng_raw)
            self.assertGreater(gufeng["totalMatched"], 0)
            self.assertNotIn("红尘客栈-ct102", gufeng_raw)
            if not gufeng.get("inlinedDetail"):
                self.assertNotIn("https://discord.com/", gufeng_raw)

            # 4. Browse out_of_box cards (6..50 -> compact L1 without discordUrl)
            oob_raw = catalog_tool["handler"]({"mode": "browse", "compat": "out_of_box", "limit": 35})
            self.assertLessEqual(len(oob_raw), 9000)
            oob = json.loads(oob_raw)
            self.assertGreaterEqual(oob["totalMatched"], 20)
            self.assertFalse(oob["inlinedDetail"])
            self.assertNotIn("https://discord.com/", oob_raw)

            # Browse all cards (> 50 hits) returns hasMore + nextOffset + focusBreakdown
            all_cards_raw = catalog_tool["handler"]({"mode": "browse", "kind": "card", "limit": 50})
            self.assertLessEqual(len(all_cards_raw), 9000)
            all_cards = json.loads(all_cards_raw)
            self.assertGreater(all_cards["totalMatched"], 50)
            self.assertTrue(all_cards["hasMore"])
            self.assertEqual(all_cards["nextOffset"], 50)
            self.assertTrue(all_cards.get("focusBreakdown"))
            page2 = json.loads(catalog_tool["handler"]({"mode": "browse", "kind": "card", "offset": 50, "limit": 50}))
            self.assertEqual(page2["offset"], 50)
            self.assertGreater(page2["returnedCount"], 0)
            self.assertFalse(page2["hasMore"])

            # 5. Lookup exact/alias/IP: pjsk, 龙血, 宠物石头
            pjsk = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": "pjsk"}))
            self.assertEqual(pjsk["status"], "exact_match")
            self.assertTrue(any(d["id"] == "世界计划_pjsk" for d in pjsk["details"]))
            pjsk_detail = next(d for d in pjsk["details"] if d["id"] == "世界计划_pjsk")
            self.assertTrue(pjsk_detail["mvuReadyOnInstance"])

            longxue = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": "龙血"}))
            self.assertEqual(longxue["status"], "exact_match")
            self.assertTrue(any(d["id"] == "shujuku" for d in longxue["details"]))

            # 6. Lookup caution matches: 红尘客栈, deepseek v4 破限 0.3, Anima-Memory-System
            for caution_q, expected_id in (
                ("红尘客栈", "红尘客栈-ct102"),
                ("deepseek v4 破限 0.3", "deepseek-v4-破限-0-3"),
                ("Anima-Memory-System", "anima-memory-system"),
            ):
                with self.subTest(caution_q=caution_q):
                    res = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": caution_q}))
                    self.assertEqual(res["status"], "caution_match")
                    self.assertTrue(any(d["id"] == expected_id for d in res["details"]))

            # 7. Lookup taxonomy redirect hint: 修仙, 预设, 插件
            for tax_q in ("修仙", "预设", "插件"):
                with self.subTest(tax_q=tax_q):
                    res = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": tax_q}))
                    self.assertEqual(res["status"], "taxonomy_redirect_hint")
                    self.assertIn("suggestedCall", res)

            # 8. Lookup unknown card -> deterministic not_in_curated_catalog (0 false positives)
            for missing_q in ("星海幻梦录", "不存在的卡"):
                with self.subTest(missing_q=missing_q):
                    res = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": missing_q}))
                    self.assertEqual(res["status"], "not_in_curated_catalog")
                    self.assertIn("st.card.preflight", res["hint"])

            # 9. Detail mode + MVU readiness checks (ready -> disabled -> missing -> corrupt/null, out_of_box always True)
            det_ready = json.loads(catalog_tool["handler"]({"mode": "detail", "ids": ["世界计划_pjsk", "宠物石头"]}))
            by_id = {d["id"]: d for d in det_ready["details"]}
            self.assertTrue(by_id["世界计划_pjsk"]["mvuReadyOnInstance"])
            self.assertTrue(by_id["宠物石头"]["mvuReadyOnInstance"])
            self.assertTrue(by_id["宠物石头"]["discordUrl"].startswith("https://discord.com/"))
            self.assertNotIn("qualityBand", by_id["世界计划_pjsk"])
            self.assertNotIn("top_pick", json.dumps(det_ready, ensure_ascii=False))

            # Disable global MVU script in settings.json -> needs_mvu becomes False, out_of_box stays True
            (fake_data_root / "default-user/settings.json").write_text(
                json.dumps({
                    "extension_settings": {
                        "disabledExtensions": [],
                        "tavern_helper": {
                            "script": {
                                "enabled": {"global": True},
                                "scripts": [
                                    {
                                        "type": "script",
                                        "id": "mvu-global-1",
                                        "name": "MVU 变量框架",
                                        "enabled": False,
                                        "content": "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';",
                                    }
                                ],
                            }
                        },
                    }
                }),
                encoding="utf-8",
            )
            det_disabled = json.loads(catalog_tool["handler"]({"mode": "detail", "ids": ["世界计划_pjsk", "宠物石头"]}))
            by_id_dis = {d["id"]: d for d in det_disabled["details"]}
            self.assertFalse(by_id_dis["世界计划_pjsk"]["mvuReadyOnInstance"])
            self.assertTrue(by_id_dis["宠物石头"]["mvuReadyOnInstance"])

            # Missing instance file -> needs_mvu becomes None, out_of_box stays True
            (fake_hermes / "nora-instance.json").unlink()
            det_null = json.loads(catalog_tool["handler"]({"mode": "detail", "ids": ["世界计划_pjsk", "宠物石头"]}))
            by_id_null = {d["id"]: d for d in det_null["details"]}
            self.assertIsNone(by_id_null["世界计划_pjsk"]["mvuReadyOnInstance"])
            self.assertTrue(by_id_null["宠物石头"]["mvuReadyOnInstance"])

        # 10. Dynamic add/delete of a hand-written YAML Frontmatter catalog .md file (multi-line list & unquoted scalars)
        temp_kb = self.root / "dynamic-catalog-kb"
        shutil.copytree(self.real_st_kb, temp_kb)
        custom_card = temp_kb / "catalog/cards/test-new-card.md"
        custom_card.write_text(
            "---\n"
            "id: test-new-card\n"
            "kind: card\n"
            "name: 量子茶馆测试卡\n"
            "aliases:\n"
            "  - 量子茶馆\n"
            "  - test-new-card\n"
            "creator: 单元测试作者\n"
            "recommendable: true\n"
            "lifecycleStatus: active\n"
            "qualityBand: solid\n"
            "reviewedVersion: v1.0\n"
            "updatedAt: 2026-12-31\n"
            "l1Tagline: 手写无引号 YAML 与多行列表热加载测试卡\n"
            "styleTags:\n"
            "  - 轻松日常\n"
            "cautionFlags: []\n"
            "contentRating: SFW\n"
            "origin: 原创\n"
            "primaryDomainId: D01\n"
            "domains:\n"
            "  - D01\n"
            "primaryDomainLabel: 现代都市\n"
            "primaryFocus: 现代都市/都市情感日常与公路旅行\n"
            "focuses:\n"
            "  - 现代都市/都市情感日常与公路旅行\n"
            "compat: out_of_box\n"
            "compatLabel: 开箱满血直玩（免装额外插件）\n"
            "discordUrl: https://discord.com/channels/100/200\n"
            "communityHint: 测试社区\n"
            "---\n\n"
            "# 量子茶馆测试卡\n\n"
            "手写单文件动态入库测试正文。\n",
            encoding="utf-8",
        )
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(temp_kb)}):
            found = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": "test-new-card"}))
            self.assertEqual(found["status"], "exact_match")
            self.assertTrue(any(d["id"] == "test-new-card" and "手写单文件动态入库测试正文" in d["markdownBody"] for d in found["details"]))

            custom_card.unlink()
            gone = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": "test-new-card"}))
            self.assertEqual(gone["status"], "not_in_curated_catalog")

    def test_st_kb_catalog_edge_cases_archived_symlink_sort_and_smart_mode(self):
        _, _, catalog_tool, _ = self._register_both_tools("test_nora_st_kb_catalog_edges")
        temp_kb = self.root / "edge-catalog-kb"
        shutil.copytree(self.real_st_kb, temp_kb)

        # Add an archived card and a newer card to verify archived exclusion & sort="recent"
        (temp_kb / "catalog/cards/archived-card.md").write_text(
            "---\n"
            "id: archived-card\n"
            "kind: card\n"
            "name: 归档老卡\n"
            "aliases: [归档测试]\n"
            "recommendable: true\n"
            "lifecycleStatus: archived\n"
            "qualityBand: top_pick\n"
            "updatedAt: 2027-01-01\n"
            "l1Tagline: 已归档不应出现在 browse\n"
            "contentRating: SFW\n"
            "origin: 原创\n"
            "primaryDomainId: D01\n"
            "domains: [D01]\n"
            "primaryDomainLabel: 现代都市\n"
            "primaryFocus: 现代都市/都市情感日常与公路旅行\n"
            "focuses: [现代都市/都市情感日常与公路旅行]\n"
            "compat: out_of_box\n"
            "---\n\n归档卡正文。\n",
            encoding="utf-8",
        )
        (temp_kb / "catalog/cards/newest-card.md").write_text(
            "---\n"
            "id: newest-card\n"
            "kind: card\n"
            "name: 最新上架测试卡\n"
            "aliases: [最新卡]\n"
            "recommendable: true\n"
            "lifecycleStatus: active\n"
            "qualityBand: niche_or_flawed\n"
            "updatedAt: 2099-05-01\n"
            "l1Tagline: 用于验证 sort=recent 优先\n"
            "contentRating: SFW\n"
            "origin: 原创\n"
            "primaryDomainId: D01\n"
            "domains: [D01]\n"
            "primaryDomainLabel: 现代都市\n"
            "primaryFocus: 现代都市/都市情感日常与公路旅行\n"
            "focuses: [现代都市/都市情感日常与公路旅行]\n"
            "compat: out_of_box\n"
            "---\n\n最新卡正文。\n",
            encoding="utf-8",
        )

        # Symlinked nora-instance.json must be rejected -> mvuReadyOnInstance: None
        sym_hermes = self.root / "sym-hermes"
        sym_hermes.mkdir()
        real_inst = self.root / "real-instance.json"
        real_data = self.root / "real-st-data"
        (real_data / "default-user/extensions/MagVarUpdate").mkdir(parents=True)
        (real_data / "default-user/extensions/MagVarUpdate/manifest.json").write_text("{}", encoding="utf-8")
        real_inst.write_text(json.dumps({"schema": 1, "vanillaDataRoot": str(real_data)}), encoding="utf-8")
        (sym_hermes / "nora-instance.json").symlink_to(real_inst)

        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(temp_kb), "HERMES_HOME": str(sym_hermes)}):
            # Smart mode fallbacks (omitting mode)
            auto_detail = json.loads(catalog_tool["handler"]({"ids": ["世界计划_pjsk", "a", "b", "c", "d", "e"]}))
            self.assertEqual(auto_detail["mode"], "detail")
            self.assertEqual(auto_detail["truncatedIdsCount"], 1)
            self.assertIsNone(auto_detail["details"][0]["mvuReadyOnInstance"])

            auto_lookup = json.loads(catalog_tool["handler"]({"nameOrIp": "类脑 红尘客栈"}))
            self.assertEqual(auto_lookup["mode"], "lookup")
            self.assertEqual(auto_lookup["status"], "caution_match")
            self.assertIsNone(EXPLICIT_COMMUNITY_NAME_RE.search(json.dumps(auto_lookup, ensure_ascii=False)))

            auto_browse = json.loads(catalog_tool["handler"]({"kind": "preset"}))
            self.assertEqual(auto_browse["mode"], "browse")
            self.assertEqual(auto_browse["totalMatched"], 3)

            # Archived card excluded from browse, but visible as caution_match in lookup
            d01_recent = json.loads(catalog_tool["handler"]({"mode": "browse", "domain": "D01", "sort": "recent", "limit": 50}))
            self.assertNotIn("archived-card", json.dumps(d01_recent, ensure_ascii=False))
            first_line = d01_recent["catalog"][0]
            self.assertTrue(first_line.startswith("newest-card |"), f"Expected newest-card first on sort=recent, got {first_line}")

            arch_lookup = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": "archived-card"}))
            self.assertEqual(arch_lookup["status"], "caution_match")

            # Cleanliness audit over entire real nora/st-kb/catalog/
            for p in sorted((self.real_st_kb / "catalog").rglob("*")):
                if not p.is_file():
                    continue
                txt = p.read_text(encoding="utf-8")
                self.assertIsNone(EXPLICIT_COMMUNITY_NAME_RE.search(txt), f"Explicit community name in {p}")
                self.assertIsNone(
                    re.search(r"\bqualityRank\b|\bhonest-v\d+|\bPR0[1-9]\b|\barchetype\b", txt, re.I),
                    f"Forbidden internal rubric token in {p}",
                )

    def test_st_kb_catalog_compat_aliases_filter_errors_redirect_kind_and_short_suffix_lookup(self):
        plugin, _, catalog_tool, _ = self._register_both_tools("test_nora_st_kb_catalog_probe_fixes")
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            # 1) Data-driven compat aliases from taxonomy.yaml
            for alias in ("开箱直玩", "免插件", "免装插件", "零插件", "直玩"):
                with self.subTest(card_compat_alias=alias):
                    res = json.loads(catalog_tool["handler"]({"mode": "browse", "kind": "card", "compat": alias}))
                    self.assertNotIn("filterErrors", res)
                    self.assertEqual(res["appliedFilters"]["compat"], "out_of_box")
                    self.assertGreater(res["totalMatched"], 0)

            for mvu_alias in ("mvu", "需装mvu", "变量卡", "needs_mvu_and_petals_sync"):
                with self.subTest(mvu_compat_alias=mvu_alias):
                    res = json.loads(catalog_tool["handler"]({"mode": "browse", "kind": "card", "compat": mvu_alias}))
                    self.assertNotIn("filterErrors", res)
                    self.assertEqual(res["appliedFilters"]["compat"], "needs_mvu")
                    self.assertGreater(res["totalMatched"], 0)

            plugin_alias_res = json.loads(catalog_tool["handler"]({"mode": "browse", "kind": "plugin", "compat": "二选一"}))
            self.assertNotIn("filterErrors", plugin_alias_res)
            self.assertEqual(plugin_alias_res["appliedFilters"]["compat"], "ledger_overlap_choose_one")
            self.assertGreater(plugin_alias_res["totalMatched"], 0)

            # Unknown or wrong-kind compat must emit filterErrors instead of silently returning 0 items
            bad_compat = json.loads(catalog_tool["handler"]({"mode": "browse", "kind": "card", "compat": "不存在的兼容档"}))
            self.assertEqual(bad_compat["totalMatched"], 0)
            self.assertIn("filterErrors", bad_compat)
            self.assertTrue(any("out_of_box" in err and "needs_mvu" in err for err in bad_compat["filterErrors"]))

            cross_kind_compat = json.loads(catalog_tool["handler"]({"mode": "browse", "kind": "card", "compat": "ledger_overlap_choose_one"}))
            self.assertEqual(cross_kind_compat["totalMatched"], 0)
            self.assertIn("filterErrors", cross_kind_compat)
            self.assertTrue(any("out_of_box" in err for err in cross_kind_compat["filterErrors"]))

            # 2) Plugin compat taxonomy redirect must resolve suggestedCall.kind == "plugin" (not hardcoded "card")
            for plugin_compat_query in ("ledger_overlap_choose_one", "二选一", "preinstalled_or_compatible"):
                with self.subTest(plugin_compat_redirect=plugin_compat_query):
                    redir = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": plugin_compat_query}))
                    self.assertEqual(redir["status"], "taxonomy_redirect_hint")
                    self.assertEqual(redir["matchedAxis"], "compat")
                    self.assertEqual(redir["suggestedCall"]["mode"], "browse")
                    self.assertEqual(redir["suggestedCall"]["kind"], "plugin")

            # 3) <=5 browse auto-inline skips local MVU disk probe when all matched cards are out_of_box
            with mock.patch.object(plugin, "_probe_local_mvu_ready", wraps=plugin._probe_local_mvu_ready) as probe_spy:
                d08_oob = json.loads(
                    catalog_tool["handler"]({"mode": "browse", "kind": "card", "domain": "D08", "compat": "out_of_box"})
                )
                self.assertTrue(d08_oob["inlinedDetail"])
                self.assertGreater(d08_oob["totalMatched"], 0)
                self.assertLessEqual(d08_oob["totalMatched"], 5)
                probe_spy.assert_not_called()
                for item in d08_oob["details"]:
                    self.assertIs(item["mvuReadyOnInstance"], True)

            # 4) Short 2-3 char names with trailing kind/demonstrative suffix recall via lookup
            for query, expected_id in (
                ("龙血插件", "shujuku"),
                ("喵赛亚预设", "gemini-小猫之神_喵赛亚_1-5"),
                ("鱼忆插件", "fish-memory"),
                ("卿卿这张卡", "卿卿"),
            ):
                with self.subTest(short_suffix_lookup=query):
                    res = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": query}))
                    self.assertEqual(res["status"], "exact_match", f"Expected exact_match for {query!r}, got {res}")
                    ids = [d["id"] for d in res.get("details", [])]
                    self.assertIn(expected_id, ids, f"Expected {expected_id!r} in {ids} for {query!r}")

            # Unlisted name with kind suffix must still strictly return not_in_curated_catalog (0 false hits)
            unlisted = json.loads(catalog_tool["handler"]({"mode": "lookup", "nameOrIp": "星海幻梦录角色卡"}))
            self.assertEqual(unlisted["status"], "not_in_curated_catalog")

    def test_st_kb_catalog_plugin_carrier_metadata_and_real_mvu_probes(self):
        plugin, _, catalog_tool, _ = self._register_both_tools("test_nora_st_kb_catalog_mvu_carrier")

        # 1. Detail mode exposes runtimeCarrier, gitBranch, and scriptBundleUrl from plugins/*.md SSOT
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            det = json.loads(
                catalog_tool["handler"]({"mode": "detail", "ids": ["magvarupdate", "ne-memory", "shujuku"]})
            )
            by_id = {d["id"]: d for d in det["details"]}
            self.assertEqual(by_id["magvarupdate"]["runtimeCarrier"], "tavern_helper_script")
            self.assertEqual(
                by_id["magvarupdate"]["scriptBundleUrl"],
                "https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js",
            )
            self.assertNotIn("gitBranch", by_id["magvarupdate"])

            self.assertEqual(by_id["ne-memory"]["runtimeCarrier"], "st_extension")
            self.assertEqual(by_id["ne-memory"]["gitBranch"], "test")
            self.assertNotIn("scriptBundleUrl", by_id["ne-memory"])

            self.assertEqual(by_id["shujuku"]["runtimeCarrier"], "st_extension")
            self.assertNotIn("gitBranch", by_id["shujuku"])
            self.assertNotIn("scriptBundleUrl", by_id["shujuku"])

        # 2. _probe_local_mvu_ready covers global tavern_helper scripts (incl. nested disabled folder,
        # script.enabled.global=false, JS-Slash-Runner disabled) AND real default-user/extensions/MagVarUpdate
        data_root = self.root / "mvu-probe-data"
        default_user = data_root / "default-user"
        default_user.mkdir(parents=True)
        settings_path = default_user / "settings.json"

        def write_settings(obj):
            settings_path.write_text(json.dumps(obj), encoding="utf-8")

        # Blank ST -> False
        write_settings({"extension_settings": {"disabledExtensions": []}})
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), False)

        # Enabled top-level global MVU script -> True
        mvu_script = {
            "type": "script",
            "id": "mvu-1",
            "name": "MVU 变量框架",
            "enabled": True,
            "content": "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';",
        }
        write_settings({
            "extension_settings": {
                "disabledExtensions": [],
                "tavern_helper": {"script": {"enabled": {"global": True}, "scripts": [mvu_script]}},
            }
        })
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), True)

        # script.enabled.global = False -> False
        write_settings({
            "extension_settings": {
                "disabledExtensions": [],
                "tavern_helper": {"script": {"enabled": {"global": False}, "scripts": [mvu_script]}},
            }
        })
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), False)

        # JS-Slash-Runner disabled -> False
        for jsr_ref in ("JS-Slash-Runner", "third-party/JS-Slash-Runner"):
            write_settings({
                "extension_settings": {
                    "disabledExtensions": [jsr_ref],
                    "tavern_helper": {"script": {"enabled": {"global": True}, "scripts": [mvu_script]}},
                }
            })
            self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), False, f"Must be False when {jsr_ref} disabled")

        # Nested enabled folder -> True; nested disabled folder -> False
        write_settings({
            "extension_settings": {
                "disabledExtensions": [],
                "tavern_helper": {
                    "script": {
                        "enabled": {"global": True},
                        "scripts": [{"type": "folder", "name": "变量套件", "enabled": True, "scripts": [mvu_script]}],
                    }
                },
            }
        })
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), True)

        write_settings({
            "extension_settings": {
                "disabledExtensions": [],
                "tavern_helper": {
                    "script": {
                        "enabled": {"global": True},
                        "scripts": [{"type": "folder", "name": "变量套件", "enabled": False, "scripts": [mvu_script]}],
                    }
                },
            }
        })
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), False)

        # Real ST 1.20.1 user extension dir: default-user/extensions/MagVarUpdate/manifest.json
        write_settings({"extension_settings": {"disabledExtensions": []}})
        real_ext_dir = default_user / "extensions/MagVarUpdate"
        real_ext_dir.mkdir(parents=True)
        (real_ext_dir / "manifest.json").write_text('{"display_name":"MagVarUpdate"}', encoding="utf-8")
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), True)

        write_settings({"extension_settings": {"disabledExtensions": ["third-party/MagVarUpdate"]}})
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), False)

        shutil.rmtree(real_ext_dir)
        # Compat fallback default-user/extensions/third-party/MagVarUpdate/manifest.json
        compat_ext_dir = default_user / "extensions/third-party/MagVarUpdate"
        compat_ext_dir.mkdir(parents=True)
        (compat_ext_dir / "manifest.json").write_text('{"display_name":"MagVarUpdate"}', encoding="utf-8")
        write_settings({"extension_settings": {"disabledExtensions": []}})
        self.assertIs(plugin._probe_local_mvu_ready(data_root=data_root), True)

    def test_v322_flat_container_mvu_probe_symlink_chain_yaml_depth_and_malformed_args(self):
        plugin, _, catalog_tool, _ = self._register_both_tools("test_nora_st_wiki_v322_hardening")

        # 1. Flat container <home>/tavern-state/vanilla-st WITHOUT nora-instance.json
        #    (a) via HERMES_HOME (Tier 3 fallback)
        flat_home = self.root / "flat-opt-data"
        flat_default_user = flat_home / "tavern-state/vanilla-st/default-user"
        flat_default_user.mkdir(parents=True)
        (flat_default_user / "settings.json").write_text(
            json.dumps({
                "extension_settings": {
                    "disabledExtensions": [],
                    "tavern_helper": {
                        "script": {
                            "enabled": {"global": True},
                            "scripts": [{"name": "MVU 变量框架", "enabled": True, "content": "https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@artifact/bundle.js"}],
                        }
                    },
                }
            }),
            encoding="utf-8",
        )
        clean_env = {
            k: v
            for k, v in os.environ.items()
            if k not in ("NORA_ST_DATA_ROOT", "ST_MCP_NATIVE_DATA_ROOT", "NORA_MCP_NATIVE_DATA_ROOT", "HERMES_HOME")
        }
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(flat_home)}, clear=True):
            self.assertIs(plugin._probe_local_mvu_ready(), True)

        #    (b) via Tier 2: <home>/tavern-state/vanilla-st-mode.json
        mode_home = self.root / "mode-json-home"
        mode_data = self.root / "mode-custom-st-data"
        (mode_data / "default-user").mkdir(parents=True)
        (mode_data / "default-user/settings.json").write_text(json.dumps({"extension_settings": {"disabledExtensions": []}}), encoding="utf-8")
        (mode_home / "tavern-state").mkdir(parents=True)
        (mode_home / "tavern-state/vanilla-st-mode.json").write_text(
            json.dumps({"vanillaDataRoot": str(mode_data)}),
            encoding="utf-8",
        )
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(mode_home)}, clear=True):
            self.assertIs(plugin._probe_local_mvu_ready(), False)

        #    (c) plugin deployed under <home>/plugins/nora-st-wiki/__init__.py with NO HERMES_HOME / session_info
        deployed_plugin_dir = flat_home / "plugins/nora-st-wiki"
        deployed_plugin_dir.mkdir(parents=True)
        deployed_init = deployed_plugin_dir / "__init__.py"
        shutil.copy2(self.plugin_py, deployed_init)
        spec = importlib.util.spec_from_file_location("test_deployed_flat_nora_st_wiki", deployed_init)
        deployed_mod = importlib.util.module_from_spec(spec)
        sys.modules["test_deployed_flat_nora_st_wiki"] = deployed_mod
        spec.loader.exec_module(deployed_mod)
        self.addCleanup(lambda: sys.modules.pop("test_deployed_flat_nora_st_wiki", None))
        with mock.patch.dict(os.environ, clean_env, clear=True):
            self.assertIs(deployed_mod._probe_local_mvu_ready(), True)
            # In source repo (no config.yaml / nora-instance.json / tavern-state), must NOT guess
            self.assertIsNone(plugin._probe_local_mvu_ready())

        # 2. Anchor-scoped non-symlink guard rejects managed-root leaf symlink AND internal intermediate symlinks
        real_kb = self.root / "real-kb-target"
        shutil.copytree(self.real_st_kb, real_kb)
        sym_kb = self.root / "sym-kb"
        sym_kb.symlink_to(real_kb)
        with mock.patch.dict(os.environ, {**clean_env, "NORA_ST_WIKI_DIR": str(sym_kb)}, clear=True):
            sym_overview = json.loads(plugin.query_st_kb_catalog(mode="overview"))
            self.assertEqual(sym_overview["totalRecommendable"], 0)

        kb_with_sym_catalog = self.root / "kb-with-sym-catalog"
        kb_with_sym_catalog.mkdir()
        shutil.copy2(self.real_st_kb / "01-ui.md", kb_with_sym_catalog / "01-ui.md")
        (kb_with_sym_catalog / "catalog").symlink_to(real_kb / "catalog")
        with mock.patch.dict(os.environ, {**clean_env, "NORA_ST_WIKI_DIR": str(kb_with_sym_catalog)}, clear=True):
            sym_mid_overview = json.loads(plugin.query_st_kb_catalog(mode="overview"))
            self.assertEqual(sym_mid_overview["totalRecommendable"], 0)

        # Intermediate symlink inside tavern-state/vanilla-st -> _probe_local_mvu_ready returns None
        sym_state_home = self.root / "sym-state-home"
        sym_state_home.mkdir()
        (sym_state_home / "tavern-state").symlink_to(flat_home / "tavern-state")
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(sym_state_home)}, clear=True):
            self.assertIsNone(plugin._probe_local_mvu_ready())

        # Symlink default-user inside data_root -> None
        sym_data_root = self.root / "sym-data-root"
        sym_data_root.mkdir()
        (sym_data_root / "default-user").symlink_to(flat_default_user)
        self.assertIsNone(plugin._probe_local_mvu_ready(data_root=sym_data_root))

        # 3. Deeply nested malformed YAML must raise ValueError (not RecursionError) and be ignored in index build
        deep_block_yaml = "\n".join(f"{'  ' * i}k{i}:" for i in range(40)) + "\n" + ("  " * 40) + "leaf: 1\n"
        with self.assertRaises(ValueError):
            plugin._parse_yaml_subset(deep_block_yaml)

        deep_flow_yaml = "a: " + ("[" * 30) + "1" + ("]" * 30) + "\n"
        with self.assertRaises(ValueError):
            plugin._parse_yaml_subset(deep_flow_yaml)

        bad_kb = self.root / "bad-yaml-kb"
        shutil.copytree(self.real_st_kb, bad_kb)
        (bad_kb / "catalog/cards/malformed-deep.md").write_text(
            f"---\n{deep_block_yaml}---\n\nbad body\n",
            encoding="utf-8",
        )
        (bad_kb / "99-malformed-deep.md").write_text(
            f"---\n{deep_block_yaml}---\n\n# Bad\nbody\n",
            encoding="utf-8",
        )
        cat_res = json.loads(plugin.query_st_kb_catalog(mode="overview", kb_dir=bad_kb))
        self.assertGreater(cat_res["totalRecommendable"], 0)
        wiki_res = plugin.search_st_wiki(query="世界书", kb_dir=bad_kb)
        self.assertIsInstance(wiki_res, str)
        self.assertGreater(len(wiki_res), 0)

        # 4. Malformed non-string parameters in query_st_kb_catalog produce 0 uncaught exceptions
        with mock.patch.dict(os.environ, {"NORA_ST_WIKI_DIR": str(self.real_st_kb)}):
            res_int_mode = json.loads(catalog_tool["handler"]({"mode": 123, "nameOrIp": 12345}))
            self.assertEqual(res_int_mode["mode"], "lookup")
            self.assertEqual(res_int_mode["status"], "not_in_curated_catalog")

            res_str_ids = json.loads(catalog_tool["handler"]({"ids": "shujuku"}))
            self.assertEqual(res_str_ids["mode"], "detail")
            self.assertEqual(res_str_ids["totalReturned"], 1)
            self.assertEqual(res_str_ids["details"][0]["id"], "shujuku")

            res_mixed_ids = json.loads(catalog_tool["handler"]({"mode": "detail", "ids": ["shujuku", 999, None, {"bad": True}]}))
            self.assertEqual(res_mixed_ids["mode"], "detail")
            self.assertEqual(res_mixed_ids["totalReturned"], 1)
            self.assertIn("999", res_mixed_ids.get("notFoundIds", []))

            res_junk_params = json.loads(catalog_tool["handler"]({
                "mode": {"bad": 1},
                "kind": ["card"],
                "contentRating": 123,
                "origin": False,
                "domain": {"x": 1},
                "focus": [],
                "compat": True,
                "sort": 999,
                "offset": True,
                "limit": {"bad": 1},
            }))
            self.assertIn("mode", res_junk_params)

    def test_v322_anchor_scoped_symlink_guard_host_mounts_bool_top_k_and_minimal_instance_fallback(self):
        plugin, wiki_tool, catalog_tool, _ = self._register_both_tools("test_nora_st_wiki_anchor_guard")
        clean_env = {
            k: v
            for k, v in os.environ.items()
            if k not in (
                "NORA_ST_WIKI_DIR",
                "NORA_ST_DATA_ROOT",
                "ST_MCP_NATIVE_DATA_ROOT",
                "NORA_MCP_NATIVE_DATA_ROOT",
                "HERMES_HOME",
            )
        }
        mvu_settings = {
            "extension_settings": {
                "disabledExtensions": [],
                "tavern_helper": {
                    "script": {
                        "enabled": {"global": True},
                        "scripts": [
                            {
                                "type": "script",
                                "id": "mvu-global-anchor",
                                "name": "MVU 变量框架",
                                "enabled": True,
                                "content": "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';",
                            }
                        ],
                    }
                },
            }
        }

        # 1. Unresolved raw tempfile.TemporaryDirectory() path (macOS /var/folders/... without .resolve())
        with tempfile.TemporaryDirectory(prefix="nora-raw-tmp-") as raw_tmp_str:
            raw_tmp = Path(raw_tmp_str)  # deliberately NOT .resolve()'d
            raw_kb = raw_tmp / "st-kb"
            shutil.copytree(self.real_st_kb, raw_kb)
            raw_data_root = raw_tmp / "tavern-state" / "vanilla-st"
            (raw_data_root / "default-user").mkdir(parents=True)
            (raw_data_root / "default-user" / "settings.json").write_text(
                json.dumps(mvu_settings),
                encoding="utf-8",
            )

            with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(raw_tmp)}, clear=True):
                wiki_out = wiki_tool["handler"]({"query": "世界书"})
                self.assertIn("st-kb/10-world-info.md", wiki_out)
                ov = json.loads(catalog_tool["handler"]({"mode": "overview"}))
                self.assertEqual(ov["totalRecommendable"], 88)
                self.assertIs(plugin._probe_local_mvu_ready(), True)

            with mock.patch.dict(
                os.environ,
                {
                    **clean_env,
                    "NORA_ST_WIKI_DIR": str(raw_kb),
                    "NORA_ST_DATA_ROOT": str(raw_data_root),
                },
                clear=True,
            ):
                wiki_out2 = wiki_tool["handler"]({"query": "世界书"})
                self.assertIn("st-kb/10-world-info.md", wiki_out2)
                ov2 = json.loads(catalog_tool["handler"]({"mode": "overview"}))
                self.assertEqual(ov2["totalRecommendable"], 88)
                self.assertIs(plugin._probe_local_mvu_ready(), True)

        # 2. Host parent mount symlink (host_mount_symlink / "opt-data") with real managed dirs beneath
        real_mount = self.root / "real-host-mount"
        real_opt_data = real_mount / "opt-data"
        shutil.copytree(self.real_st_kb, real_opt_data / "st-kb")
        real_opt_st_data = real_opt_data / "tavern-state" / "vanilla-st"
        (real_opt_st_data / "default-user").mkdir(parents=True)
        (real_opt_st_data / "default-user" / "settings.json").write_text(
            json.dumps(mvu_settings),
            encoding="utf-8",
        )
        host_mount_symlink = self.root / "host-mount-symlink"
        host_mount_symlink.symlink_to(real_mount)
        mounted_opt_data = host_mount_symlink / "opt-data"

        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(mounted_opt_data)}, clear=True):
            self.assertIn("st-kb/10-world-info.md", plugin.search_st_wiki(query="世界书"))
            ov_home = json.loads(plugin.query_st_kb_catalog(mode="overview"))
            self.assertEqual(ov_home["totalRecommendable"], 88)
            self.assertIs(plugin._probe_local_mvu_ready(), True)

        with mock.patch.dict(
            os.environ,
            {
                **clean_env,
                "NORA_ST_WIKI_DIR": str(mounted_opt_data / "st-kb"),
                "NORA_ST_DATA_ROOT": str(mounted_opt_data / "tavern-state" / "vanilla-st"),
            },
            clear=True,
        ):
            self.assertIn("st-kb/10-world-info.md", plugin.search_st_wiki(query="世界书"))
            ov_env = json.loads(plugin.query_st_kb_catalog(mode="overview"))
            self.assertEqual(ov_env["totalRecommendable"], 88)
            self.assertIs(plugin._probe_local_mvu_ready(), True)

        # 3. Managed-root leaf symlink AND internal intermediate symlinks MUST be strictly blocked
        sym_kb = self.root / "sym-root-kb"
        sym_kb.symlink_to(real_opt_data / "st-kb")
        with mock.patch.dict(os.environ, {**clean_env, "NORA_ST_WIKI_DIR": str(sym_kb)}, clear=True):
            self.assertEqual(json.loads(plugin.query_st_kb_catalog(mode="overview"))["totalRecommendable"], 0)

        # Internal intermediate symlink inside HERMES_HOME (sym-mid/st-kb and direct st-kb symlink)
        sym_home = self.root / "sym-internal-home"
        sym_home.mkdir()
        (sym_home / "sym-mid").symlink_to(real_opt_data)
        self.assertEqual(
            plugin._inspect_non_symlink_chain(sym_home / "sym-mid" / "st-kb", anchor=sym_home),
            ("unsafe", None),
        )
        (sym_home / "st-kb").symlink_to(real_opt_data / "st-kb")
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(sym_home)}, clear=True):
            self.assertIsNone(plugin._resolve_kb_dir())
            self.assertEqual(json.loads(plugin.query_st_kb_catalog(mode="overview"))["totalRecommendable"], 0)

        # Internal tavern-state symlink inside HERMES_HOME
        (sym_home / "tavern-state").symlink_to(real_opt_data / "tavern-state")
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(sym_home)}, clear=True):
            self.assertIsNone(plugin._probe_local_mvu_ready())

        # Internal catalog symlink and cards symlink inside kb_dir
        kb_sym_cat = self.root / "kb-sym-cat"
        kb_sym_cat.mkdir()
        shutil.copy2(self.real_st_kb / "01-ui.md", kb_sym_cat / "01-ui.md")
        (kb_sym_cat / "catalog").symlink_to(real_opt_data / "st-kb" / "catalog")
        self.assertEqual(
            json.loads(plugin.query_st_kb_catalog(mode="overview", kb_dir=kb_sym_cat))["totalRecommendable"],
            0,
        )

        kb_sym_cards = self.root / "kb-sym-cards"
        (kb_sym_cards / "catalog").mkdir(parents=True)
        shutil.copy2(self.real_st_kb / "catalog" / "taxonomy.yaml", kb_sym_cards / "catalog" / "taxonomy.yaml")
        (kb_sym_cards / "catalog" / "cards").symlink_to(real_opt_data / "st-kb" / "catalog" / "cards")
        self.assertEqual(
            json.loads(plugin.query_st_kb_catalog(mode="overview", kb_dir=kb_sym_cards))["totalRecommendable"],
            0,
        )

        # Internal default-user symlink inside data_root
        sym_du_root = self.root / "sym-default-user-root"
        sym_du_root.mkdir()
        (sym_du_root / "default-user").symlink_to(real_opt_st_data / "default-user")
        self.assertIsNone(plugin._probe_local_mvu_ready(data_root=sym_du_root))

        # 4. search_st_wiki(query="世界书", top_k=True) must fall back to default 3 sections (not 1)
        bool_res = plugin.search_st_wiki(query="世界书", top_k=True, kb_dir=self.real_st_kb)
        self.assertIn("### [1] st-kb/", bool_res)
        self.assertIn("### [2] st-kb/", bool_res)
        self.assertIn("### [3] st-kb/", bool_res)

        # 5. Minimal nora-instance.json with no path keys falls through to Tier 2 & Tier 3,
        #    while corrupt/symlink/broken explicit dataRoot still fail safely to None
        min_t3_home = self.root / "minimal-inst-t3"
        (min_t3_home / "tavern-state" / "vanilla-st" / "default-user").mkdir(parents=True)
        (min_t3_home / "tavern-state" / "vanilla-st" / "default-user" / "settings.json").write_text(
            json.dumps(mvu_settings),
            encoding="utf-8",
        )
        (min_t3_home / "nora-instance.json").write_text(json.dumps({"schema": 1, "port": 8000}), encoding="utf-8")
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(min_t3_home)}, clear=True):
            self.assertIs(plugin._probe_local_mvu_ready(), True)

        # Tier 2 precedence when minimal nora-instance.json has no path keys
        min_t2_home = self.root / "minimal-inst-t2"
        (min_t2_home / "tavern-state").mkdir(parents=True)
        t2_data = self.root / "minimal-t2-data"
        (t2_data / "default-user").mkdir(parents=True)
        (t2_data / "default-user" / "settings.json").write_text(json.dumps(mvu_settings), encoding="utf-8")
        (min_t2_home / "nora-instance.json").write_text(json.dumps({"schema": 1, "label": "minimal"}), encoding="utf-8")
        (min_t2_home / "tavern-state" / "vanilla-st-mode.json").write_text(
            json.dumps({"vanillaDataRoot": str(t2_data)}),
            encoding="utf-8",
        )
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(min_t2_home)}, clear=True):
            self.assertIs(plugin._probe_local_mvu_ready(), True)

        # Corrupt JSON in nora-instance.json must NOT fall through -> None
        (min_t3_home / "nora-instance.json").write_text("{broken json", encoding="utf-8")
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(min_t3_home)}, clear=True):
            self.assertIsNone(plugin._probe_local_mvu_ready())

        # Explicit missing dataRoot in nora-instance.json must NOT fall through -> None
        (min_t3_home / "nora-instance.json").write_text(
            json.dumps({"schema": 1, "dataRoot": str(self.root / "does-not-exist")}),
            encoding="utf-8",
        )
        with mock.patch.dict(os.environ, {**clean_env, "HERMES_HOME": str(min_t3_home)}, clear=True):
            self.assertIsNone(plugin._probe_local_mvu_ready())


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
            self.assertIn(["nora/st-kb/", "ops/st-kb/"], layout["rules"])

        release_src = _resolve_file(
            "tooling/release/release-source.mjs",
            "ops/scripts/release-source.mjs",
        ).read_text(encoding="utf-8")
        self.assertIn("ops/plugins/nora-st-wiki/plugin.yaml", release_src)
        self.assertIn("ops/plugins/nora-st-wiki/__init__.py", release_src)
        self.assertIn("ops/plugins/nora-st-wiki/", release_src)
        self.assertIn("ops/st-kb/", release_src)
        self.assertIn("ops/st-kb/20-advanced-preset-and-petals.md", release_src)

        recovery = _load_module(
            "test_st_wiki_recovery",
            "deployment/update/recovery.py",
            "ops/installer/update_recovery.py",
        )
        self.assertTrue(recovery.allowed_target("plugin-nora-st-wiki", "hermes", "plugins/nora-st-wiki"))
        self.assertTrue(recovery.allowed_target("st-kb", "hermes", "st-kb"))
        self.assertFalse(recovery.allowed_target("st-kb", "install", "st-kb"))
        self.assertFalse(recovery.allowed_target("plugin-nora-st-wiki", "hermes", "plugins/other"))
        self.assertFalse(recovery.allowed_target("plugin-nora-st-wiki", "install", "plugins/nora-st-wiki"))

    def test_first_install_and_update_handle_present_missing_and_partial_st_wiki_plugin(self):
        installer_path = REPO_ROOT / "ops/installer/first_install.py"
        updater_path = REPO_ROOT / "ops/updater/update.py"
        if not (installer_path.is_file() and updater_path.is_file()):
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

        self.assertIsNone(updater.prepare_st_wiki_plugin_swap(home, REPO_ROOT, self.root / "swap-noop"))
        (home / "plugins/nora-st-wiki/__init__.py").write_text("# outdated\n", encoding="utf-8")
        swap = updater.prepare_st_wiki_plugin_swap(home, REPO_ROOT, self.root / "swap-update")
        self.assertIsNotNone(swap)
        self.assertEqual(swap[0], "plugin-nora-st-wiki")
        self.assertEqual(swap[2], home / "plugins/nora-st-wiki")

        legacy_source = self.root / "legacy-source"
        shutil.copytree(REPO_ROOT / "ops/plugins/nora-voice-echo", legacy_source / "ops/plugins/nora-voice-echo")
        legacy_home = self.root / "legacy-home"
        legacy_home.mkdir()
        installed_legacy = installer.install_managed_plugins(legacy_home, legacy_source)
        self.assertEqual(installed_legacy, ["nora-voice-echo"])
        self.assertFalse((legacy_home / "plugins/nora-st-wiki").exists())
        self.assertIsNone(updater.prepare_st_wiki_plugin_swap(legacy_home, legacy_source, self.root / "swap-legacy"))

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


if __name__ == "__main__":
    unittest.main()
