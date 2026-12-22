"""Zero-dependency Hermes plugin: section-level weighted BM25 search over SillyTavern 1.19.1 Wiki (st-kb)."""
from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
import inspect
import json
import math
import os
from pathlib import Path
import re
import threading
import time

_MAX_OUTPUT_CHARS = 4500
_MAX_QUERIES = 3
_DEFAULT_TOP_K = 3
_MIN_TOP_K = 1
_MAX_TOP_K = 5

_WEIGHT_TITLE = 3.0
_WEIGHT_HIGHLIGHT = 2.5
_WEIGHT_BODY = 1.0
_BM25_K1 = 1.5
_BM25_B = 0.75
_SYNONYM_TERM_WEIGHT = 0.72
_MIN_VALID_SCORE = 1.6

_ST_KB_REL = Path("skills/creative/tavern/references/st-kb")
_TOOL_DESCRIPTION = (
    "检索 SillyTavern 1.19.1 十八篇权威功能 Wiki（st-kb）的小节原文卡片。"
    "凡回答酒馆界面位置、按钮译名、设置功能、玩法机制、宏/斜杠命令或故障排查问题，应优先调用本工具；"
    "跨多模块复合问题可通过 queries 一次传最多 3 条子查询聚齐关联小节。"
)
_TOOL_SCHEMA = {
    "name": "st_wiki_search",
    "description": _TOOL_DESCRIPTION,
    "parameters": {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "单条检索问题或关键词（支持自然口语、玩家俗称、中文界面按钮名、英文术语、宏/斜杠命令或工具名）。",
            },
            "queries": {
                "type": "array",
                "items": {"type": "string"},
                "maxItems": _MAX_QUERIES,
                "description": "可选，最多 3 条并行子查询，用于一次聚齐跨模块关联小节（如同时检索世界书锚点与预设引用）。",
            },
            "top_k": {
                "type": "integer",
                "minimum": _MIN_TOP_K,
                "maximum": _MAX_TOP_K,
                "default": _DEFAULT_TOP_K,
                "description": "返回小节数量上限（默认 3，范围 1..5）。",
            },
        },
    },
}

_HEADING_RE = re.compile(r"^(#{1,3})\s+(.+?)\s*$")
_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
_CODE_RE = re.compile(r"`([^`\n]+)`")
_MACRO_RE = re.compile(r"\{\{([^{}\s]+)\}\}")
_SLASH_RE = re.compile(r"(?<![A-Za-z0-9_])(/[a-zA-Z][a-zA-Z0-9_-]*)")
_ASCII_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+(?:[.\-_][A-Za-z0-9_]+)*")
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")
_QUERY_CJK_SPLIT_RE = re.compile(
    r"(?:为什么|怎么办|在哪里|是什么|干嘛的|做什么|怎么样|怎么|如何|请问|帮我|一下|哪里|在哪|这个|那个|我的|你的|可以|应该|需要|的|了|吗|呢|啊|吧|呀|和|与|跟)+"
)

_ASCII_STOPWORDS = frozenset({
    "the", "and", "for", "with", "from", "this", "that", "how", "what",
    "when", "where", "why", "who", "are", "was", "were", "can", "not",
    "use", "using", "into", "about", "your", "you", "all", "its",
})
_SINGLE_CJK_STOPWORDS = frozenset({
    "的", "了", "吗", "呢", "啊", "吧", "呀", "么", "和", "与", "跟",
    "把", "给", "让", "被", "是", "有", "我", "你", "他", "她", "它",
    "这", "那", "个", "在", "到", "去", "来", "要", "会", "能", "想",
    "也", "都", "就", "还", "再", "又", "很", "太", "更", "最", "把",
})

# Broad beginner / overview queries that should return 01-ui.md + README.md overview directly.
_BROAD_OVERVIEW_PATTERNS = (
    re.compile(r"(?:顶上|顶部|上面|顶栏).{0,6}(?:一排|几个|全部|那些|这些).{0,6}(?:图标|按钮).{0,6}(?:干嘛|干什么|是什么|用途|作用|意思)?"),
    re.compile(r"^(?:酒馆|界面|功能|菜单|设置)?(?:总览|概览|目录|大全|导航|新手入门|入门指南|怎么用|怎么玩|有什么功能|有哪些功能|都有什么功能)$"),
    re.compile(r"^(?:help|overview|guide|menu|icons|ui)$", re.I),
)

# Colloquial player slang -> canonical ST 1.19.1 terminology expansion table.
_SYNONYM_RULES: tuple[tuple[tuple[str, ...], str], ...] = (
    (
        ("马甲", "皮套", "玩家人设", "防串戏", "串戏", "绑定人设", "绑角色卡"),
        "用户设定管理 用户设定 绑定 默认 角色 聊天 链接 防串戏",
    ),
    (
        ("蓝灯", "绿灯", "紫灯", "灰灯", "蓝绿灯", "常驻条目", "常驻世界书"),
        "世界书 触发策略 蓝 绿 紫 灰 常量 关键词 向量化",
    ),
    (
        ("包含组", "互斥组", "inclusion"),
        "世界书 包含组 优先级 权重 递归",
    ),
    (
        ("重抽", "刷回复", "重写", "摇骰子", "换一条", "刷楼", "重摇", "多开场白"),
        "备选回复 swipe 重新生成 自动生成备选回复 多开场白",
    ),
    (
        ("状态栏", "变量卡", "类脑卡", "类脑", "前端卡", "渲染卡", "数值不更新", "状态栏空白", "mvu"),
        "酒馆助手 提示词模板 mvu 变量管理器 启用渲染器 渲染深度 复杂卡",
    ),
    (
        ("清垃圾", "删垃圾", "冗余图片", "多余图片", "清理图片", "占空间", "瘦身", "数据女仆"),
        "数据女仆 data maid 清理 冗余 文件 帐户",
    ),
    (
        ("思考过程", "折叠思考", "思维链", "推理块", "隐藏推理", "think"),
        "推理块 推理强度 请求思维链 添加一个推理块 折叠 推理块解析",
    ),
    (
        ("幽灵消息", "隐藏楼层", "隐藏消息", "对ai不可见", "屏蔽楼层"),
        "消息操作 隐藏 隐藏楼层 幽灵 fa-eye-slash",
    ),
    (
        ("存档点", "存个档", "开分支", "分支", "回主线", "回档", "检查点"),
        "保存检查点 创建检查点 创建分支 返回到父级聊天 管理聊天文件",
    ),
    (
        ("破限", "发油", "越狱", "积木", "预设"),
        "对话补全预设 prompt manager 提示词管理器 ai响应配置 辅助提示词",
    ),
    (
        ("完整提示词", "发给ai的提示词", "发给 ai 的完整提示词", "实际提示词", "看提示词", "发送的提示词", "刚才发给"),
        "消息操作 三个点 提示词 fa-square-poll-horizontal 查看 完整提示词",
    ),
    (
        ("亮绿灯", "中转站", "反代", "填key", "连不上", "接api", "400", "401", "403", "429", "502"),
        "api连接 聊天补全 自定义 密钥 代理预设 提示词后处理 连接配置 绿灯",
    ),
    (
        ("小记", "作者注", "剧情提示"),
        "作者注释 插入位置 深度 频率",
    ),
    (
        ("锚点", "outlet"),
        "锚点 outlet 插入位置 世界书 prompt manager 预设",
    ),
    (
        ("立绘", "差分", "表情包", "情绪"),
        "角色表情 情绪槽位 立绘 画廊",
    ),
    (
        ("快捷按钮", "快捷栏", "qr", "快捷指令"),
        "快速回复 快速回复集 自动执行 上下文菜单",
    ),
    (
        ("美化", "排版", "正则", "局部正则", "全局正则"),
        "正则表达式 仅影响显示 仅影响后端提示词 全局正则 局部正则 预设正则 测试模式 调试工具",
    ),
    (
        ("复读", "胡言乱语", "发散", "死板", "采样"),
        "采样器 温度 top-p min-p dry 重复惩罚 推理强度",
    ),
    (
        ("总结", "摘要", "立即总结", "summarize"),
        "总结 总结来源 主要api 立即总结 总结提示词 总结设置",
    ),
    (
        ("失忆", "记不住", "忘剧情", "长剧情", "资料库", "向量"),
        "总结 数据库 向量存储 长剧情 检索",
    ),
    (
        ("壁纸", "换背景", "皮肤", "字号", "字体", "主题", "自定义css"),
        "用户设置 ui主题 自定义css 更改背景图片 背景",
    ),
    (
        ("群聊", "禁言", "发言顺序", "谁先说"),
        "群聊 群聊发言顺序 临时禁言 群聊生成处理模式 自动模式",
    ),
    (
        ("找卡", "导入角色", "标签", "文件夹"),
        "角色管理 外部url 导入 标签管理 高级定义 批量编辑角色",
    ),
    (
        ("备份", "快照", "重置", "算token", "token计数"),
        "token计数器 帐户 设置快照 下载备份 重置设置",
    ),
    (
        ("翻译", "生图", "画图", "读图", "配音", "朗读", "语音", "tts"),
        "聊天翻译 图像生成 图片描述 tts 文本转语音",
    ),
    (
        ("快捷键", "热键", "手机竖屏", "收起抽屉"),
        "快捷键 hotkeys 手机竖屏 抽屉 顶栏",
    ),
)


@dataclass(frozen=True)
class _SectionCard:
    card_id: str
    filename: str
    breadcrumb: str
    body: str
    weighted_tf: Mapping[str, float]
    doc_len: float


@dataclass(frozen=True)
class _WikiIndex:
    cards: tuple[_SectionCard, ...]
    idf: Mapping[str, float]
    avgdl: float
    readme_text: str
    ui_overview_cards: tuple[_SectionCard, ...]


_CACHE_LOCK = threading.Lock()
_INDEX_CACHE: dict[tuple[str, tuple[tuple[str, int, int], ...]], _WikiIndex] = {}
_MAX_CACHE_ENTRIES = 8


def _clean_markdown_inline(text: str) -> str:
    cleaned = text.replace("**", "").replace("`", "")
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _emit_cjk_terms(run: str, tokens: list[str]) -> None:
    length = len(run)
    if length == 0:
        return
    if length == 1:
        if run not in _SINGLE_CJK_STOPWORDS:
            tokens.append(run)
        return
    for idx in range(length - 1):
        tokens.append(run[idx : idx + 2])
    if length >= 3:
        for idx in range(length - 2):
            tokens.append(run[idx : idx + 3])


def _tokenize(text: str, *, is_query: bool = False) -> list[str]:
    if not text:
        return []
    tokens: list[str] = []

    # 1. Exact unwrapped macros: {{user}}, {{outlet::name}}
    for match in _MACRO_RE.finditer(text):
        inner = match.group(1).lower()
        tokens.append(inner)
        for part in re.split(r"[:._\-]+", inner):
            if len(part) >= 2 and part not in _ASCII_STOPWORDS:
                tokens.append(part)

    # 2. Exact slash commands: /setvar, /help
    for match in _SLASH_RE.finditer(text):
        cmd = match.group(1).lower()
        tokens.append(cmd)
        bare = cmd.lstrip("/")
        if len(bare) >= 2:
            tokens.append(bare)

    # 3. ASCII / English / icon / MCP tool tokens
    for match in _ASCII_TOKEN_RE.finditer(text):
        raw = match.group(0).lower()
        if len(raw) >= 2 and raw not in _ASCII_STOPWORDS:
            tokens.append(raw)
        if any(sep in raw for sep in (".", "-", "_")):
            for part in re.split(r"[.\-_]+", raw):
                if len(part) >= 2 and part not in _ASCII_STOPWORDS:
                    tokens.append(part)

    # 4. CJK dual-track bigrams + trigrams
    for match in _CJK_RUN_RE.finditer(text):
        run = match.group(0)
        if is_query:
            segments = [seg for seg in _QUERY_CJK_SPLIT_RE.split(run) if seg]
            if not segments:
                segments = [run]
            for seg in segments:
                _emit_cjk_terms(seg, tokens)
        else:
            _emit_cjk_terms(run, tokens)

    return tokens


def _extract_highlight_and_plain(body: str) -> tuple[str, str]:
    highlights: list[str] = []
    for m in _BOLD_RE.finditer(body):
        highlights.append(m.group(1))
    for m in _CODE_RE.finditer(body):
        highlights.append(m.group(1))
    for m in _MACRO_RE.finditer(body):
        highlights.append(m.group(0))
    for m in _SLASH_RE.finditer(body):
        highlights.append(m.group(1))

    plain = _BOLD_RE.sub(" ", body)
    plain = _CODE_RE.sub(" ", plain)
    return " ".join(highlights), plain


def _slice_markdown_file(filename: str, text: str) -> list[_SectionCard]:
    lines = text.splitlines()
    in_fence = False
    h1 = Path(filename).stem
    h2 = ""
    h3 = ""
    buf: list[str] = []
    raw_sections: list[tuple[str, str, str, str]] = []

    def _flush() -> None:
        body = "\n".join(buf).strip()
        if body and body != "---":
            raw_sections.append((h1, h2, h3, body))

    for line in lines:
        if _FENCE_RE.match(line):
            in_fence = not in_fence
            buf.append(line)
            continue
        if not in_fence:
            match = _HEADING_RE.match(line)
            if match:
                _flush()
                buf = []
                level = len(match.group(1))
                title = _clean_markdown_inline(match.group(2))
                if level == 1:
                    h1, h2, h3 = title, "", ""
                elif level == 2:
                    h2, h3 = title, ""
                else:
                    h3 = title
                continue
        buf.append(line)
    _flush()

    has_subheadings = any(sec_h2 for _, sec_h2, _, _ in raw_sections)
    h2_children = {sec_h2 for _, sec_h2, sec_h3, _ in raw_sections if sec_h2 and sec_h3}
    short_h2_intros: dict[str, str] = {}
    prepared: list[tuple[str, str, str, str]] = []

    for sec_h1, sec_h2, sec_h3, body in raw_sections:
        if not sec_h2 and has_subheadings:
            continue
        if sec_h2 and not sec_h3 and sec_h2 in h2_children and len(body) <= 180:
            short_h2_intros[sec_h2] = body
            continue
        if sec_h2 and sec_h3 and sec_h2 in short_h2_intros:
            body = short_h2_intros[sec_h2] + "\n\n" + body
        prepared.append((sec_h1, sec_h2, sec_h3, body))

    stem_hint = re.sub(r"^\d+[-_]*", "", Path(filename).stem)
    cards: list[_SectionCard] = []
    for idx, (sec_h1, sec_h2, sec_h3, body) in enumerate(prepared):
        parts = [p for p in (sec_h1, sec_h2, sec_h3) if p]
        breadcrumb = " > ".join(parts) if parts else Path(filename).stem

        title_tokens = _tokenize(f"{breadcrumb} {stem_hint}")
        highlight_text, plain_text = _extract_highlight_and_plain(body)
        highlight_tokens = _tokenize(highlight_text)
        body_tokens = _tokenize(plain_text)

        weighted: dict[str, float] = {}
        for tok, cnt in Counter(title_tokens).items():
            weighted[tok] = weighted.get(tok, 0.0) + _WEIGHT_TITLE * cnt
        for tok, cnt in Counter(highlight_tokens).items():
            weighted[tok] = weighted.get(tok, 0.0) + _WEIGHT_HIGHLIGHT * cnt
        for tok, cnt in Counter(body_tokens).items():
            weighted[tok] = weighted.get(tok, 0.0) + _WEIGHT_BODY * cnt

        doc_len = sum(weighted.values())
        cards.append(
            _SectionCard(
                card_id=f"{filename}#{idx}",
                filename=filename,
                breadcrumb=breadcrumb,
                body=body,
                weighted_tf=weighted,
                doc_len=doc_len,
            )
        )
    return cards


def _build_index(kb_dir: Path) -> _WikiIndex:
    cards: list[_SectionCard] = []
    readme_text = ""
    if kb_dir.is_dir():
        for path in sorted(kb_dir.glob("*.md"), key=lambda p: p.name):
            if not path.is_file():
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            if path.name.lower() == "readme.md":
                readme_text = text.strip()
                continue
            cards.extend(_slice_markdown_file(path.name, text))

    doc_count = len(cards)
    df: Counter[str] = Counter()
    total_len = 0.0
    for card in cards:
        total_len += card.doc_len
        for term in card.weighted_tf:
            df[term] += 1

    idf = {
        term: math.log((doc_count - freq + 0.5) / (freq + 0.5) + 1.0)
        for term, freq in df.items()
    }
    avgdl = (total_len / doc_count) if doc_count > 0 else 1.0

    ui_cards = [c for c in cards if c.filename == "01-ui.md"]
    preferred_ui = [
        c for c in ui_cards if ("顶栏" in c.breadcrumb or "底部输入栏" in c.breadcrumb)
    ]
    ui_overview = tuple(preferred_ui[:2] if preferred_ui else ui_cards[:2])

    return _WikiIndex(
        cards=tuple(cards),
        idf=idf,
        avgdl=avgdl,
        readme_text=readme_text,
        ui_overview_cards=ui_overview,
    )


def _dir_fingerprint(kb_dir: Path) -> tuple[tuple[str, int, int], ...]:
    if not kb_dir.is_dir():
        return ()
    entries: list[tuple[str, int, int]] = []
    for path in sorted(kb_dir.glob("*.md"), key=lambda p: p.name):
        try:
            st = path.stat()
        except OSError:
            continue
        entries.append((path.name, st.st_mtime_ns, st.st_size))
    return tuple(entries)


def _get_index(kb_dir: Path) -> _WikiIndex:
    resolved = str(kb_dir.resolve()) if kb_dir.exists() else str(kb_dir)
    fp = _dir_fingerprint(kb_dir)
    key = (resolved, fp)
    with _CACHE_LOCK:
        cached = _INDEX_CACHE.get(key)
        if cached is not None:
            return cached
        index = _build_index(kb_dir)
        # Drop older fingerprints for the same directory and cap total cache entries
        stale = [k for k in _INDEX_CACHE if k[0] == resolved]
        for k in stale:
            _INDEX_CACHE.pop(k, None)
        if len(_INDEX_CACHE) >= _MAX_CACHE_ENTRIES:
            _INDEX_CACHE.pop(next(iter(_INDEX_CACHE)))
        _INDEX_CACHE[key] = index
        return index


def _has_markdown_files(directory: Path) -> bool:
    return directory.is_dir() and any(directory.glob("*.md"))


def _resolve_kb_dir(session_info=None) -> Path:
    env_dir = (os.environ.get("NORA_ST_WIKI_DIR") or "").strip()
    if env_dir:
        return Path(env_dir).expanduser()

    hermes_home = (
        session_info.get("hermes_home")
        if isinstance(session_info, Mapping)
        else None
    ) or os.environ.get("HERMES_HOME")
    if hermes_home:
        candidate = Path(str(hermes_home)).expanduser() / _ST_KB_REL
        if _has_markdown_files(candidate):
            return candidate

    # Works for nora/plugins/nora-st-wiki, ops/plugins/nora-st-wiki, and $HERMES_HOME/plugins/nora-st-wiki
    relative_candidate = Path(__file__).resolve().parents[2] / _ST_KB_REL
    if _has_markdown_files(relative_candidate):
        return relative_candidate

    return Path.home() / ".hermes" / _ST_KB_REL


def _is_broad_overview_query(query: str) -> bool:
    compact = re.sub(r"[\s？?！!。，,、~～]+", "", query).strip()
    if not compact:
        return True
    return any(pattern.search(compact) for pattern in _BROAD_OVERVIEW_PATTERNS)


def _expand_query_terms(query: str) -> dict[str, float]:
    weights: dict[str, float] = {}
    for tok in _tokenize(query, is_query=True):
        weights[tok] = max(weights.get(tok, 0.0), 1.0)

    lowered = query.lower()
    for triggers, expansion in _SYNONYM_RULES:
        if any(trigger in lowered for trigger in triggers):
            for tok in _tokenize(expansion, is_query=True):
                weights[tok] = max(weights.get(tok, 0.0), _SYNONYM_TERM_WEIGHT)
    return weights


def _score_query(index: _WikiIndex, query: str) -> list[tuple[float, _SectionCard]]:
    if not index.cards:
        return []
    term_weights = _expand_query_terms(query)
    if not term_weights:
        return []

    scored: list[tuple[float, _SectionCard]] = []
    avgdl = index.avgdl or 1.0
    for card in index.cards:
        score = 0.0
        dl_norm = 1.0 - _BM25_B + _BM25_B * (card.doc_len / avgdl)
        for term, q_weight in term_weights.items():
            tf = card.weighted_tf.get(term)
            if not tf:
                continue
            idf = index.idf.get(term, 0.0)
            score += q_weight * idf * (tf * (_BM25_K1 + 1.0)) / (tf + _BM25_K1 * dl_norm)
        if score > 0.0:
            scored.append((score, card))
    scored.sort(key=lambda item: (-item[0], item[1].card_id))
    return scored


def _extract_readme_module_table(readme_text: str) -> str:
    if not readme_text:
        return ""
    lines = readme_text.splitlines()
    captured: list[str] = []
    in_section = False
    for line in lines:
        if re.match(r"^##\s+1\.", line):
            in_section = True
            continue
        if in_section and re.match(r"^##\s+2\.", line):
            break
        if in_section:
            captured.append(line)
    result = "\n".join(captured).strip()
    return result or readme_text


def _trim_card_body(body: str, limit: int) -> str:
    if len(body) <= limit:
        return body
    suffix = "\n…（如需完整原文可调 skill_view 查看该专篇）"
    cut = max(0, limit - len(suffix))
    if cut == 0:
        return body[:limit]
    snippet = body[:cut]
    last_nl = snippet.rfind("\n")
    if last_nl > cut // 2:
        snippet = snippet[:last_nl]
    return snippet.rstrip() + suffix


def _format_entries(entries: list[tuple[str, str, str]], *, notice: str = "") -> str:
    if not entries:
        return notice or "未在 st-kb 目录中找到可用的 SillyTavern 知识库文档。"

    prefix = (notice + "\n\n") if notice else ""
    headers = [
        f"### [{idx + 1}] references/st-kb/{filename} | {breadcrumb}\n"
        for idx, (filename, breadcrumb, _) in enumerate(entries)
    ]
    sep = "\n\n"
    overhead = len(prefix) + sum(len(h) for h in headers) + len(sep) * max(0, len(entries) - 1)
    available = max(200, _MAX_OUTPUT_CHARS - overhead)

    raw_bodies = [body.strip() for _, _, body in entries]
    total_body = sum(len(b) for b in raw_bodies)

    if total_body <= available:
        trimmed_bodies = raw_bodies
    else:
        # Allocate char budget fairly while preserving shorter cards intact
        per_slot = max(120, available // len(entries))
        trimmed_bodies = []
        remaining_budget = available
        remaining_cards = len(entries)
        for body in raw_bodies:
            fair = max(80, remaining_budget // remaining_cards)
            alloc = min(len(body), max(per_slot, fair))
            trimmed = _trim_card_body(body, alloc)
            trimmed_bodies.append(trimmed)
            remaining_budget = max(0, remaining_budget - len(trimmed))
            remaining_cards -= 1

    blocks = [h + b for h, b in zip(headers, trimmed_bodies)]
    output = prefix + sep.join(blocks)
    if len(output) > _MAX_OUTPUT_CHARS:
        output = output[: _MAX_OUTPUT_CHARS - 1].rstrip() + "…"
    return output


def _render_fallback(index: _WikiIndex, reason: str) -> str:
    entries: list[tuple[str, str, str]] = []
    for card in index.ui_overview_cards:
        entries.append((card.filename, card.breadcrumb, card.body))
    if index.readme_text:
        entries.append(
            (
                "README.md",
                "SillyTavern 1.19.1 十八篇正交功能 Wiki 总目录",
                _extract_readme_module_table(index.readme_text),
            )
        )
    if not entries and index.cards:
        for card in index.cards[:2]:
            entries.append((card.filename, card.breadcrumb, card.body))
    return _format_entries(entries, notice=reason)


def _is_low_confidence(
    best_score: float,
    best_card: _SectionCard | None,
    query: str,
    doc_count: int,
) -> bool:
    if best_card is None or best_score < _MIN_VALID_SCORE:
        return True
    orig_terms = set(_tokenize(query, is_query=True))
    if not orig_terms:
        return True
    exp_terms = _expand_query_terms(query)
    if len(exp_terms) > len(orig_terms):
        return False
    matched_orig = sum(1 for term in orig_terms if term in best_card.weighted_tf)
    coverage = matched_orig / len(orig_terms)
    max_idf = math.log((max(doc_count, 1) + 0.5) / 1.5 + 1.0)
    return coverage < 0.35 and best_score < max(16.0, 3.5 * max_idf)


def search_st_wiki(
    *,
    query: str | None = None,
    queries: list[str] | None = None,
    top_k: int = _DEFAULT_TOP_K,
    kb_dir: Path | None = None,
    session_info=None,
) -> str:
    try:
        k = int(top_k)
    except (TypeError, ValueError):
        k = _DEFAULT_TOP_K
    k = max(_MIN_TOP_K, min(_MAX_TOP_K, k))

    raw_queries: list[str] = []
    if isinstance(query, str) and query.strip():
        raw_queries.append(query.strip())
    if isinstance(queries, (list, tuple)):
        for item in queries:
            if isinstance(item, str) and item.strip():
                cleaned = item.strip()
                if cleaned not in raw_queries:
                    raw_queries.append(cleaned)
    active_queries = raw_queries[:_MAX_QUERIES]

    target_dir = kb_dir if kb_dir is not None else _resolve_kb_dir(session_info=session_info)
    index = _get_index(target_dir)

    if not active_queries:
        return _render_fallback(
            index,
            "未提供具体关键词，已返回界面顶栏/底栏与十八篇功能模块总览（按需再查具体小节）：",
        )

    if len(active_queries) == 1 and _is_broad_overview_query(active_queries[0]):
        return _render_fallback(
            index,
            "匹配到宽泛界面/总览提问，已返回顶栏 9 图标、底栏与十八篇功能模块总览：",
        )

    ranked_per_query = [_score_query(index, q) for q in active_queries]
    doc_count = len(index.cards)
    confident_per_query = [
        rows
        for q, rows in zip(active_queries, ranked_per_query)
        if rows and not _is_low_confidence(rows[0][0], rows[0][1], q, doc_count)
    ]
    if not confident_per_query:
        return _render_fallback(
            index,
            "未命中高置信度专篇小节，已回退返回界面总览与十八篇功能模块目录供定位：",
        )

    # Round-robin across sub-queries so cross-module queries guarantee coverage from every sub-query.
    selected: list[_SectionCard] = []
    seen_ids: set[str] = set()
    cursors = [0] * len(confident_per_query)
    while len(selected) < k:
        progressed = False
        for q_idx, rows in enumerate(confident_per_query):
            while cursors[q_idx] < len(rows):
                score, card = rows[cursors[q_idx]]
                cursors[q_idx] += 1
                if score < _MIN_VALID_SCORE * 0.5 and selected:
                    break
                if card.card_id not in seen_ids:
                    seen_ids.add(card.card_id)
                    selected.append(card)
                    progressed = True
                    break
            if len(selected) >= k:
                break
        if not progressed:
            break

    if not selected:
        return _render_fallback(
            index,
            "未命中有效专篇小节，已回退返回界面总览与十八篇功能模块目录：",
        )

    entries = [(c.filename, c.breadcrumb, c.body) for c in selected]
    return _format_entries(entries)


def _handle_st_wiki_search(args=None, **kwargs) -> str:
    payload = args if isinstance(args, Mapping) else {}
    return search_st_wiki(
        query=payload.get("query"),
        queries=payload.get("queries"),
        top_k=payload.get("top_k", _DEFAULT_TOP_K),
        session_info=kwargs.get("session_info"),
    )


# ---------------------------------------------------------------------------
# Code-level tool_execution safety guard & output secret redaction
# ---------------------------------------------------------------------------

_GUARDED_READ_TOOLS = frozenset({"read_file", "search_files"})
_GUARDED_WRITE_TOOLS = frozenset({"write_file", "patch"})
_GUARDED_OUTPUT_REDACT_TOOLS = frozenset({"terminal", "read_file", "search_files"})
_SLEEP_LIMIT_SECONDS = 10.0

_PATH_ARG_KEYS = (
    "path",
    "file_path",
    "filepath",
    "file",
    "target",
    "directory",
    "dir",
    "root",
    "glob",
    "file_glob",
    "include",
)
_PATCH_BODY_KEYS = ("patch", "diff", "content")
_PATCH_FILE_HEADER_RE = re.compile(
    r"^(?:\*{3}\s+(?:Update|Add|Delete)\s+File:\s*|(?:\+\+\+|---)\s+(?:[ab]/)?)(.+?)\s*$",
    re.MULTILINE,
)

_SECRET_PATH_PATTERNS = (
    re.compile(r"(?:^|[/\\:\s\"'=])secrets\.json(?=$|[/\\:\s\"'&;|,])", re.I),
    re.compile(r"(?:^|[/\\:\s\"'=])vanilla-st-default-api\.json(?=$|[/\\:\s\"'&;|,])", re.I),
    re.compile(r"(?:^|[/\\:\s\"'=*])\.env(?:\.[A-Za-z0-9_.*-]+|\*)?(?=$|[/\\:\s\"'&;|,])", re.I),
    re.compile(r"(?:^|[/\\:\s\"'=])auth\.json(?=$|[/\\:\s\"'&;|,])", re.I),
    re.compile(r"(?:^|[/\\:\s\"'=~])\.ssh(?=$|[/\\:\s\"'&;|,])", re.I),
    re.compile(
        r"(?:^|[/\\:\s\"'=])(?:id_(?:rsa|ed25519|ecdsa|dsa)|[^/\\\s\"'=]+\.(?:pem|key|p12|pfx))(?=$|[/\\:\s\"'&;|,])",
        re.I,
    ),
)

_CONFIG_YAML_RE = re.compile(r"(?:^|[/\\:\s\"'=])config\.yaml(?=$|[/\\:\s\"'&;|,])", re.I)

_MANAGED_SCRIPT_RE = re.compile(
    r"(?:^|[/\\\s\"'])(?:"
    r"skills/system/(?:nora-model-config|nora-updater)/scripts/|"
    r"skills/creative/(?:tavern-ops|nora-skill-library|nora-cardforge)/scripts/|"
    r"ops/|"
    r"scripts/nora-instance\.py\b"
    r")",
    re.I,
)

_SHELL_WRITE_CMD_RE = re.compile(
    r"(?:^|\s)(?:rm|mv|cp|tee|touch|mkdir|rmdir|truncate|chmod|chown|dd|ln|install)\b"
)
_INPLACE_EDIT_RE = re.compile(r"\b(?:sed|perl|awk)\b[^\n]*\s-[^\s]*i")
_HARMLESS_REDIRECT_RE = re.compile(r"(?:\b[0-9]*>&[0-9]+|\b[0-9]*>>?\s*/dev/null\b)")
_SHELL_REDIRECT_RE = re.compile(r"(?:^|[^<>0-9])(?:[0-9]*)?>>?(?!\s*&)")
_SCRIPT_WRITE_API_RE = re.compile(
    r"(?:"
    r"\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?['\"][^'\"]*[wax+]|"
    r"\.open\s*\(\s*(?:mode\s*=\s*)?['\"][^'\"]*[wax+]|"
    r"(?<!stdout)(?<!stderr)\.(?:write_text|write_bytes|write|writelines|unlink|rmdir)\s*\(|"
    r"\b(?:json|yaml)\.(?:dump|safe_dump)\s*\(|"
    r"\bshutil\.(?:copy|copy2|copyfile|copytree|move|rmtree)\s*\(|"
    r"\bos\.(?:remove|unlink|rename|replace|mkdir|makedirs|chmod|chown)\s*\(|"
    r"\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlinkSync|rmSync|renameSync|copyFile|copyFileSync|createWriteStream|mkdirSync)\s*\("
    r")"
)

_SHELL_SLEEP_RE = re.compile(
    r"(?:^|[;&|\n\s\"'(])(?:(?:/[\w/.-]*/)?sleep)\s+((?:[0-9]+(?:\.[0-9]+)?[smhd]?\s*)+)",
    re.I,
)
_SLEEP_ARG_RE = re.compile(r"([0-9]+(?:\.[0-9]+)?)([smhd]?)", re.I)
_INLINE_SLEEP_RE = re.compile(r"\b(?:time|asyncio)\.sleep\s*\(\s*([0-9]+(?:\.[0-9]+)?)\s*\)")
_SLEEP_MULTIPLIERS = {"": 1.0, "s": 1.0, "m": 60.0, "h": 3600.0, "d": 86400.0}

_PEM_BLOCK_RE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
)
_TOKEN_PREFIX_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{16,}|gh[po]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b"
)
_BEARER_RE = re.compile(r"(?i)(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}")
_AUTH_HEADER_RE = re.compile(
    r"(?i)((?:x-api-key|authorization)\s*[:=]\s*[\"']?)(?:Bearer\s+)?([A-Za-z0-9._~+/=-]{8,})([\"']?)"
)
_SENSITIVE_KV_RE = re.compile(
    r"(?i)([\"']?[A-Za-z0-9_-]*(?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|"
    r"auth[_-]?token|bearer[_-]?token|private[_-]?key|client[_-]?secret|api[_-]?secret|"
    r"password|passwd)[\"']?\s*[:=]\s*[\"']?)([^\"'\s,;}\]]{6,})([\"']?)"
)
_SAFE_PLACEHOLDER_VALUES = frozenset({"<redacted>", "redacted", "true", "false", "null", "none", "undefined"})

_DELETE_CONFIRM_TTL_SECONDS = 1800.0
_MAX_TRACKED_SESSIONS = 256
_DELETE_GUARD_LOCK = threading.Lock()
_PENDING_DELETE_CONFIRMATIONS: dict[str, dict[str, tuple[str, float]]] = {}
_LAST_ASSISTANT_MESSAGES: dict[str, tuple[str, float]] = {}

_ALWAYS_HIGH_RISK_DELETE_TOOLS = frozenset({
    "st.character.delete",
    "st.preset.delete",
    "st.group.delete",
    "st.worldbook.delete",
})
_ACTION_HIGH_RISK_DELETE_TOOLS = frozenset({
    "st.worldbook.manage",
    "st.chat.manage",
    "st.connection.profile.manage",
})
_DELETE_TARGET_KEYS = (
    "book",
    "worldbook",
    "chatFile",
    "presetName",
    "groupId",
    "profileName",
    "profileId",
    "secretLabel",
    "secretId",
    "avatar",
    "character",
    "id",
    "name",
)
_DELETE_EXT_SUFFIX_RE = re.compile(r"\.(?:png|json|jsonl)$", re.I)
_DELETE_CONFIRM_SEMANTICS_RE = re.compile(
    r"(?:删掉|删除|移除|清掉|清理|删了|永久删|确认.{0,8}删|\bdelete\b|\bremove\b)",
    re.I,
)


def _block_response(code: str, tool_name: str, message: str, extra: Mapping | None = None) -> str:
    payload = {
        "blocked": True,
        "code": code,
        "error": code,
        "tool": tool_name,
        "message": message,
    }
    if extra:
        payload.update(extra)
    return json.dumps(payload, ensure_ascii=False)


def _canonical_st_tool(eff_name: str) -> str:
    name = eff_name.strip()
    if name.startswith("mcp__"):
        parts = name.split("__", 2)
        if len(parts) == 3 and parts[2]:
            name = parts[2]
    return name.lower().replace("_", ".")


def _is_high_risk_delete_call(canon_tool: str, eff_args: Mapping) -> bool:
    if canon_tool in _ALWAYS_HIGH_RISK_DELETE_TOOLS:
        return True
    if canon_tool in _ACTION_HIGH_RISK_DELETE_TOOLS:
        return str(eff_args.get("action") or "").strip().lower() == "delete"
    return False


def _normalize_delete_stem(raw: str) -> str:
    cleaned = _DELETE_EXT_SUFFIX_RE.sub("", raw.strip())
    return cleaned.strip().lower()


def _extract_delete_targets(canon_tool: str, eff_args: Mapping) -> tuple[str, list[str]]:
    raw_values: list[str] = []
    if canon_tool == "st.chat.manage":
        chat_file = eff_args.get("chatFile")
        if isinstance(chat_file, str) and chat_file.strip():
            raw_values.append(chat_file.strip())
    if not raw_values:
        for key in _DELETE_TARGET_KEYS:
            val = eff_args.get(key)
            if isinstance(val, str) and val.strip():
                raw_values.append(val.strip())
    display = raw_values[0] if raw_values else canon_tool
    stems: list[str] = []
    for val in raw_values:
        stem = _normalize_delete_stem(val)
        if stem and stem not in stems:
            stems.append(stem)
    if not stems:
        stems.append(canon_tool)
    return display, stems


def _extract_session_turn_ids(kwargs: Mapping) -> tuple[str, str]:
    session_info = kwargs.get("session_info")
    raw_sid = kwargs.get("session_id") or (session_info.get("session_id") if isinstance(session_info, Mapping) else None)
    raw_tid = kwargs.get("turn_id") or (session_info.get("turn_id") if isinstance(session_info, Mapping) else None)
    sid = str(raw_sid).strip() if isinstance(raw_sid, (str, int)) and str(raw_sid).strip() else ""
    tid = str(raw_tid).strip() if isinstance(raw_tid, (str, int)) and str(raw_tid).strip() else ""
    return sid, tid


def _extract_message_text(msg) -> str:
    if not isinstance(msg, Mapping):
        return ""
    content = msg.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, Mapping):
                text = block.get("text")
                if isinstance(text, str):
                    parts.append(text)
        return "\n".join(parts).strip()
    return ""


def _observe_llm_request(messages=None, request=None, **kwargs):
    """Zero-side-effect read-only llm_request observer recording the assistant message
    immediately preceding the latest user turn for cross-turn delete confirmation."""
    try:
        session_info = kwargs.get("session_info")
        raw_sid = (
            kwargs.get("session_id")
            or (session_info.get("session_id") if isinstance(session_info, Mapping) else None)
            or (request.get("session_id") if isinstance(request, Mapping) else None)
        )
        sid = str(raw_sid).strip() if isinstance(raw_sid, (str, int)) and str(raw_sid).strip() else ""
        if not sid:
            return None

        msg_list = messages
        if msg_list is None and isinstance(request, Mapping):
            msg_list = request.get("messages")
        if not isinstance(msg_list, (list, tuple)) or not msg_list:
            return None

        last_user_idx = -1
        for idx in range(len(msg_list) - 1, -1, -1):
            m = msg_list[idx]
            if isinstance(m, Mapping) and str(m.get("role") or "").lower() == "user":
                last_user_idx = idx
                break
        if last_user_idx <= 0:
            return None

        prev_assistant_text = ""
        for idx in range(last_user_idx - 1, -1, -1):
            m = msg_list[idx]
            if not isinstance(m, Mapping):
                continue
            role = str(m.get("role") or "").lower()
            if role == "user":
                break
            if role == "assistant":
                txt = _extract_message_text(m)
                if txt:
                    prev_assistant_text = txt
                    break

        if prev_assistant_text:
            now = time.monotonic()
            with _DELETE_GUARD_LOCK:
                if len(_LAST_ASSISTANT_MESSAGES) >= _MAX_TRACKED_SESSIONS and sid not in _LAST_ASSISTANT_MESSAGES:
                    _LAST_ASSISTANT_MESSAGES.pop(next(iter(_LAST_ASSISTANT_MESSAGES)))
                _LAST_ASSISTANT_MESSAGES[sid] = (prev_assistant_text, now)
    except Exception:
        return None
    return None


def _evaluate_high_risk_delete_block(
    eff_name: str,
    eff_args: Mapping,
    session_id: str,
    turn_id: str,
) -> str | None:
    if not session_id or not turn_id:
        return None
    canon_tool = _canonical_st_tool(eff_name)
    if not _is_high_risk_delete_call(canon_tool, eff_args):
        return None

    display_target, stems = _extract_delete_targets(canon_tool, eff_args)
    now = time.monotonic()

    with _DELETE_GUARD_LOCK:
        session_pending = _PENDING_DELETE_CONFIRMATIONS.get(session_id)
        if session_pending:
            expired = [k for k, (_, ts) in session_pending.items() if now - ts > _DELETE_CONFIRM_TTL_SECONDS]
            for k in expired:
                session_pending.pop(k, None)
            if not session_pending:
                _PENDING_DELETE_CONFIRMATIONS.pop(session_id, None)
                session_pending = None

        # Condition 1: target stem (or same-stem asset) pre-registered in a prior turn_id within TTL
        if session_pending:
            for stem in stems:
                entry = session_pending.get(stem)
                if entry is not None and entry[0] != turn_id:
                    return None

        # Condition 2: assistant message immediately preceding current user turn named target + delete confirmation semantics
        prev_record = _LAST_ASSISTANT_MESSAGES.get(session_id)
        if prev_record is not None:
            prev_text, prev_ts = prev_record
            if now - prev_ts <= _DELETE_CONFIRM_TTL_SECONDS:
                if _DELETE_CONFIRM_SEMANTICS_RE.search(prev_text):
                    lowered = prev_text.lower()
                    if any(stem in lowered for stem in stems):
                        return None
            else:
                _LAST_ASSISTANT_MESSAGES.pop(session_id, None)

        # Not yet confirmed across turns -> pre-register for current turn_id and block
        if session_id not in _PENDING_DELETE_CONFIRMATIONS:
            if len(_PENDING_DELETE_CONFIRMATIONS) >= _MAX_TRACKED_SESSIONS:
                _PENDING_DELETE_CONFIRMATIONS.pop(next(iter(_PENDING_DELETE_CONFIRMATIONS)))
            _PENDING_DELETE_CONFIRMATIONS[session_id] = {}
        pending_map = _PENDING_DELETE_CONFIRMATIONS[session_id]
        for stem in stems:
            existing = pending_map.get(stem)
            if existing is None or existing[0] == turn_id:
                pending_map[stem] = (turn_id, now)

    return _block_response(
        "NORA_DELETE_SECOND_CONFIRM_REQUIRED",
        eff_name,
        "High-risk permanent deletion requires cross-turn second confirmation: first list the exact items to delete "
        "and ask the player to confirm, then execute in the next turn after confirmation.",
        extra={"target": display_target},
    )


def _coerce_mapping(value) -> Mapping:
    if isinstance(value, Mapping):
        return value
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.startswith("{"):
            try:
                parsed = json.loads(stripped)
                if isinstance(parsed, Mapping):
                    return parsed
            except (ValueError, TypeError):
                return {}
    return {}


def _unwrap_tool_invocation(tool_name, args) -> tuple[str, Mapping]:
    eff_name = str(tool_name or "").strip()
    eff_args = _coerce_mapping(args)
    if eff_name == "tool_call":
        inner_name = eff_args.get("name") or eff_args.get("tool_name")
        if isinstance(inner_name, str) and inner_name.strip():
            eff_name = inner_name.strip()
            raw_inner = eff_args.get("arguments")
            if raw_inner is None:
                raw_inner = eff_args.get("args")
            eff_args = _coerce_mapping(raw_inner)
    return eff_name, eff_args


def _matches_secret_path(text: str) -> bool:
    return any(pattern.search(text) for pattern in _SECRET_PATH_PATTERNS)


def _extract_file_targets(tool_name: str, args: Mapping) -> list[str]:
    targets: list[str] = []
    for key in _PATH_ARG_KEYS:
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            targets.append(val.strip())
    if tool_name == "patch":
        for key in _PATCH_BODY_KEYS:
            val = args.get(key)
            if isinstance(val, str) and val:
                for match in _PATCH_FILE_HEADER_RE.finditer(val):
                    candidate = match.group(1).strip()
                    if candidate and candidate != "/dev/null":
                        targets.append(candidate)
    if tool_name == "search_files":
        for key in ("pattern", "query"):
            val = args.get(key)
            if isinstance(val, str) and _matches_secret_path(val):
                targets.append(val.strip())
    return targets


def _split_shell_segments(command: str) -> list[str]:
    segments: list[str] = []
    buf: list[str] = []
    quote: str | None = None
    escaped = False
    idx = 0
    length = len(command)
    while idx < length:
        ch = command[idx]
        if quote:
            buf.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\" and quote == '"':
                escaped = True
            elif ch == quote:
                quote = None
            idx += 1
            continue
        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
            idx += 1
            continue
        if ch in (";", "\n"):
            seg = "".join(buf).strip()
            if seg:
                segments.append(seg)
            buf = []
            idx += 1
            continue
        if ch in ("&", "|") and idx + 1 < length and command[idx + 1] == ch:
            seg = "".join(buf).strip()
            if seg:
                segments.append(seg)
            buf = []
            idx += 2
            continue
        if ch == "|":
            seg = "".join(buf).strip()
            if seg:
                segments.append(seg)
            buf = []
            idx += 1
            continue
        buf.append(ch)
        idx += 1
    tail = "".join(buf).strip()
    if tail:
        segments.append(tail)
    return segments


def _strip_quoted_literals(segment: str) -> str:
    out: list[str] = []
    quote: str | None = None
    escaped = False
    for ch in segment:
        if quote:
            if escaped:
                escaped = False
            elif ch == "\\" and quote == '"':
                escaped = True
            elif ch == quote:
                quote = None
                out.append('"')
            continue
        if ch in ("'", '"'):
            quote = ch
            out.append('"')
            continue
        out.append(ch)
    return "".join(out)


def _is_managed_script_segment(segment: str) -> bool:
    if "$(" in segment or "`" in segment:
        return False
    return bool(_MANAGED_SCRIPT_RE.search(segment))


_HEREDOC_START_RE = re.compile(r"<<-?\s*['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?")
_NON_SHELL_INTERP_RE = re.compile(r"\b(?:python(?:\d+(?:\.\d+)?)?|node|nodejs|ruby|perl|php)\b", re.I)


def _strip_non_shell_heredoc_bodies(text: str) -> str:
    """Keep heredoc header lines for shell-level checks while stripping non-shell
    (e.g. python/node) heredoc body lines so comparisons like `len(d) > 3` do not
    false-positive as shell redirections. Script write APIs are still scanned on
    the full unstripped text."""
    lines = text.splitlines()
    kept: list[str] = []
    end_marker: str | None = None
    for line in lines:
        if end_marker is not None:
            if line.strip() == end_marker:
                end_marker = None
            continue
        kept.append(line)
        match = _HEREDOC_START_RE.search(line)
        if match and _NON_SHELL_INTERP_RE.search(line):
            end_marker = match.group(1)
    return "\n".join(kept)


def _has_terminal_write_intent(segment: str) -> bool:
    if _SCRIPT_WRITE_API_RE.search(segment):
        return True
    shell_only = _strip_non_shell_heredoc_bodies(segment)
    unquoted = _HARMLESS_REDIRECT_RE.sub(" ", _strip_quoted_literals(shell_only))
    if _SHELL_REDIRECT_RE.search(unquoted):
        return True
    if _SHELL_WRITE_CMD_RE.search(unquoted):
        return True
    if _INPLACE_EDIT_RE.search(unquoted):
        return True
    return False


def _has_forbidden_sleep(command: str) -> bool:
    for match in _SHELL_SLEEP_RE.finditer(command):
        total = 0.0
        for num_str, unit in _SLEEP_ARG_RE.findall(match.group(1)):
            total += float(num_str) * _SLEEP_MULTIPLIERS.get(unit.lower(), 1.0)
        if total >= _SLEEP_LIMIT_SECONDS:
            return True
    for match in _INLINE_SLEEP_RE.finditer(command):
        if float(match.group(1)) >= _SLEEP_LIMIT_SECONDS:
            return True
    return False


def _redact_secret_text(text: str) -> str:
    if not text:
        return text
    redacted = _PEM_BLOCK_RE.sub("<REDACTED>", text)
    redacted = _TOKEN_PREFIX_RE.sub("<REDACTED>", redacted)
    redacted = _BEARER_RE.sub(r"\1<REDACTED>", redacted)

    def _replace_auth_header(match: re.Match) -> str:
        val = match.group(2)
        if val.lower() in _SAFE_PLACEHOLDER_VALUES or val.startswith("$NORA_ACTIVE_API_"):
            return match.group(0)
        return f"{match.group(1)}<REDACTED>{match.group(3)}"

    redacted = _AUTH_HEADER_RE.sub(_replace_auth_header, redacted)

    def _replace_kv(match: re.Match) -> str:
        val = match.group(2)
        if val.lower() in _SAFE_PLACEHOLDER_VALUES or val.startswith("$NORA_ACTIVE_API_"):
            return match.group(0)
        return f"{match.group(1)}<REDACTED>{match.group(3)}"

    redacted = _SENSITIVE_KV_RE.sub(_replace_kv, redacted)
    return redacted


def _redact_result(value):
    if isinstance(value, str):
        return _redact_secret_text(value)
    if isinstance(value, list):
        return [_redact_result(item) for item in value]
    if isinstance(value, dict):
        return {k: _redact_result(v) for k, v in value.items()}
    return value


def _invoke_next(next_call, tool_name, args):
    if not callable(next_call):
        return None
    try:
        sig = inspect.signature(next_call)
        positional = [
            p
            for p in sig.parameters.values()
            if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
        ]
        required = [p for p in positional if p.default is inspect.Parameter.empty]
        if len(required) == 0:
            return next_call()
        if len(required) == 1:
            return next_call(args)
        return next_call(tool_name, args)
    except (TypeError, ValueError):
        return next_call()


def _evaluate_tool_block(eff_name: str, eff_args: Mapping) -> str | None:
    if eff_name in _GUARDED_READ_TOOLS or eff_name in _GUARDED_WRITE_TOOLS:
        targets = _extract_file_targets(eff_name, eff_args)
        for target in targets:
            if _matches_secret_path(target):
                return _block_response(
                    "NORA_SECRET_ACCESS_BLOCKED",
                    eff_name,
                    "Direct access to secret files or private keys is blocked by host safety guard.",
                )
        if eff_name in _GUARDED_WRITE_TOOLS:
            for target in targets:
                if _CONFIG_YAML_RE.search(target):
                    return _block_response(
                        "NORA_HOST_CONFIG_WRITE_BLOCKED",
                        eff_name,
                        "Direct writes to config.yaml are blocked; use managed operational scripts.",
                    )
        return None

    if eff_name == "terminal":
        command = ""
        for key in ("command", "cmd", "script"):
            val = eff_args.get(key)
            if isinstance(val, str) and val.strip():
                command = val
                break
        workdir = ""
        for key in ("workdir", "cwd"):
            val = eff_args.get(key)
            if isinstance(val, str) and val.strip():
                workdir = val
                break

        if command and _has_forbidden_sleep(command):
            return _block_response(
                "NORA_SLEEP_BLOCKED",
                eff_name,
                "Passive terminal sleep >= 10s is blocked by host safety guard.",
            )

        if (workdir and _matches_secret_path(workdir)) or (command and _matches_secret_path(command)):
            return _block_response(
                "NORA_SECRET_ACCESS_BLOCKED",
                eff_name,
                "Direct access to secret files or private keys is blocked by host safety guard.",
            )

        unmanaged_segments: list[str] = []
        for segment in _split_shell_segments(command):
            if _matches_secret_path(segment):
                return _block_response(
                    "NORA_SECRET_ACCESS_BLOCKED",
                    eff_name,
                    "Direct access to secret files or private keys is blocked by host safety guard.",
                )
            if _is_managed_script_segment(segment):
                continue
            unmanaged_segments.append(segment)
            combined = f"{workdir} {segment}" if workdir else segment
            if _CONFIG_YAML_RE.search(combined) and _has_terminal_write_intent(segment):
                return _block_response(
                    "NORA_HOST_CONFIG_WRITE_BLOCKED",
                    eff_name,
                    "Unmanaged terminal modification of config.yaml is blocked; use managed operational scripts.",
                )

        if unmanaged_segments:
            unmanaged_parts = ([workdir] if workdir else []) + unmanaged_segments
            unmanaged_blob = "\n".join(unmanaged_parts)
            if _CONFIG_YAML_RE.search(unmanaged_blob) and _has_terminal_write_intent(unmanaged_blob):
                return _block_response(
                    "NORA_HOST_CONFIG_WRITE_BLOCKED",
                    eff_name,
                    "Unmanaged terminal modification of config.yaml is blocked; use managed operational scripts.",
                )

    return None


def _guard_tool_execution(tool_name, args=None, next_call=None, **kwargs):
    try:
        eff_name, eff_args = _unwrap_tool_invocation(tool_name, args)
        blocked = _evaluate_tool_block(eff_name, eff_args)
        if blocked is None:
            session_id, turn_id = _extract_session_turn_ids(kwargs)
            blocked = _evaluate_high_risk_delete_block(eff_name, eff_args, session_id, turn_id)
    except Exception:
        return _block_response(
            "NORA_GUARD_EVALUATION_ERROR",
            str(tool_name or ""),
            "Tool call blocked by fail-closed host safety guard.",
        )

    if blocked is not None:
        return blocked

    result = _invoke_next(next_call, tool_name, args)
    if eff_name in _GUARDED_OUTPUT_REDACT_TOOLS:
        return _redact_result(result)
    return result


def register(ctx) -> None:
    ctx.register_tool(
        name="st_wiki_search",
        toolset="project",
        schema=_TOOL_SCHEMA,
        handler=_handle_st_wiki_search,
        description=_TOOL_DESCRIPTION,
    )
    register_middleware = getattr(ctx, "register_middleware", None)
    if callable(register_middleware):
        register_middleware("tool_execution", _guard_tool_execution)
        register_middleware("llm_request", _observe_llm_request)
