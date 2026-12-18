"""Zero-dependency Hermes plugin: section-level weighted BM25 search over SillyTavern 1.19.1 Wiki (st-kb)."""
from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
import threading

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
        ("csp", "平台点数", "点数", "钱包", "wallet", "余额", "充值", "默认模型", "计费"),
        "csp 平台点数 clawnest 平台默认 默认线路 个人钱包 wallet 余额 充值 计费 自备 api",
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
        ("失忆", "记不住", "忘剧情", "长剧情", "总结", "资料库", "向量"),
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


def register(ctx) -> None:
    ctx.register_tool(
        name="st_wiki_search",
        toolset="project",
        schema=_TOOL_SCHEMA,
        handler=_handle_st_wiki_search,
        description=_TOOL_DESCRIPTION,
    )
