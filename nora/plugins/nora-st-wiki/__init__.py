"""Zero-dependency Hermes plugin: Frontmatter-driven SillyTavern 1.20.1 Wiki (st_wiki_search) and progressive catalog (st_kb_catalog)."""
from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import re
import stat
import threading
from typing import Any

# ---------------------------------------------------------------------------
# Wiki (st_wiki_search) constants & schema
# ---------------------------------------------------------------------------
_MAX_OUTPUT_CHARS = 4500
_MAX_L2_TOC_CHARS = 1500
_MAX_QUERIES = 3
_DEFAULT_TOP_K = 3
_MIN_TOP_K = 1
_MAX_TOP_K = 5

_WEIGHT_TITLE = 3.0
_WEIGHT_HIGHLIGHT = 2.5
_WEIGHT_BODY = 1.0
_FM_KEYWORD_BOOST = 1.35
_FM_META_BOOST = 0.45
_BM25_K1 = 1.5
_BM25_B = 0.75
_SYNONYM_TERM_WEIGHT = 0.45
_MIN_VALID_SCORE = 1.6

_ST_KB_REL = Path("st-kb")
_CATALOG_REL = Path("catalog")

_WIKI_TOOL_DESCRIPTION = (
    "检索 SillyTavern 1.20.1 与诺拉云端酒馆动态操作百科（st-kb/*.md）的渐进式知识卡片。"
    "L1 按 query/queries 搜索精准小节原文并附同篇其余小节目录脚标；"
    "L2 传 doc（可选 section）定向查看专篇目录树或指定小节完整原文。"
)
_WIKI_TOOL_SCHEMA = {
    "name": "st_wiki_search",
    "description": _WIKI_TOOL_DESCRIPTION,
    "parameters": {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "L1 单条检索问题或关键词（支持自然口语、玩家俗称、中文界面按钮名、英文术语、宏/斜杠命令或云端现象）。",
            },
            "queries": {
                "type": "array",
                "items": {"type": "string"},
                "maxItems": _MAX_QUERIES,
                "description": "L1 可选，最多 3 条并行子查询，用于一次聚齐跨模块关联小节。",
            },
            "top_k": {
                "type": "integer",
                "minimum": _MIN_TOP_K,
                "maximum": _MAX_TOP_K,
                "default": _DEFAULT_TOP_K,
                "description": "L1 返回小节数量上限（默认 3，范围 1..5）。",
            },
            "doc": {
                "type": "string",
                "description": "L2 定向深读目标专篇名（如 '10-world-info' 或 '19-nora-cloud-and-play'）；仅传 doc 返回该篇目录树与首段摘要（<=1500字）。",
            },
            "section": {
                "type": "string",
                "description": "L2 可选，配合 doc 子串匹配小节标题，精准返回该小节完整原文（<=4500字）。",
            },
        },
    },
}

# ---------------------------------------------------------------------------
# Catalog (st_kb_catalog) constants & poka-yoke schema (physically NO query!)
# ---------------------------------------------------------------------------
_MAX_OVERVIEW_CHARS = 3500
_MAX_BROWSE_CHARS = 9000
_DEFAULT_BROWSE_LIMIT = 35
_MAX_BROWSE_LIMIT = 50
_MAX_DETAIL_IDS = 5
_AUTO_INLINE_THRESHOLD = 5
_MAX_YAML_DEPTH = 16

_CATALOG_TOOL_DESCRIPTION = (
    "渐进式检索诺拉本地多品类品鉴图鉴（st-kb/catalog/，覆盖中文角色卡、社区预设与记忆/变量扩展插件）。"
    "严禁传自由文本搜索句：泛搜选品请用 mode='overview' 或 'browse' 传结构化受控分面过滤并再调 'detail' 取核验原帖链接；"
    "点名核验某张卡/预设/插件或排雷请用 mode='lookup' 传 nameOrIp。"
)
_CATALOG_TOOL_SCHEMA = {
    "name": "st_kb_catalog",
    "description": _CATALOG_TOOL_DESCRIPTION,
    "parameters": {
        "type": "object",
        "properties": {
            "mode": {
                "type": "string",
                "enum": ["overview", "browse", "lookup", "detail"],
                "description": "检索模式：overview=L0 各品类与题材分布；browse=L1 受控分面交集选品（自动剔除排雷项，<=5条自动内联L2详情）；lookup=按作品名/别名/IP/作者精确核验含排雷池；detail=L2 按 ids 深读完整评语、核验链接与本机 MVU 就绪状态。",
            },
            "kind": {
                "type": "string",
                "description": "品类 ID（由 taxonomy.yaml 动态驱动，当前支持 card / preset / plugin；browse 默认 card，lookup 省略时全品类核验）。",
            },
            "contentRating": {
                "type": "string",
                "enum": ["SFW", "NSFW"],
                "description": "内容分级过滤（SFW=清水全年龄，NSFW=成人向）。",
            },
            "origin": {
                "type": "string",
                "enum": ["原创", "同人"],
                "description": "创作来源过滤（原创 / 同人）。",
            },
            "domain": {
                "type": "string",
                "description": "一级题材分面（支持 D01..D10 或 taxonomy.yaml 中的中文题材名/别名，如 '古风'、'西幻'、'现代都市'）。",
            },
            "focus": {
                "type": "string",
                "description": "二级细分侧重点（支持 taxonomy.yaml 中的受控 ID、标签或别名）。",
            },
            "compat": {
                "type": "string",
                "description": "运行兼容档（如角色卡 out_of_box / needs_mvu，插件 preinstalled_or_compatible / ledger_overlap_choose_one）。",
            },
            "sort": {
                "type": "string",
                "enum": ["curated", "recent"],
                "default": "curated",
                "description": "排序方式：curated=默认口碑精选序；recent=按更新时间倒序。",
            },
            "nameOrIp": {
                "type": "string",
                "description": "仅 mode='lookup' 使用：具体作品名、简称、别名、IP 名或作者名（如 'pjsk'、'红尘客栈'、'龙血'）。",
            },
            "ids": {
                "type": "array",
                "items": {"type": "string"},
                "maxItems": _MAX_DETAIL_IDS,
                "description": "仅 mode='detail' 使用：选定的条目 id 列表（最多 5 个）。",
            },
            "offset": {
                "type": "integer",
                "minimum": 0,
                "default": 0,
                "description": "仅 mode='browse' 使用：分页偏移量（默认 0）。",
            },
            "limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": _MAX_BROWSE_LIMIT,
                "default": _DEFAULT_BROWSE_LIMIT,
                "description": "仅 mode='browse' 使用：每页条数（默认 35，上限 50）。",
            },
        },
    },
}

_QUALITY_BAND_RANK = {
    "top_pick": 0,
    "solid": 1,
    "niche_or_flawed": 2,
    "avoid": 3,
}
_QUALITY_BAND_POSITIONING = {
    "top_pick": "口碑代表作",
    "solid": "稳定可玩",
    "niche_or_flawed": "偏小众/有挑人点",
    "avoid": "实测预警·不建议盲目入馆",
}

# Only ONE input-side discreet community alias rule (zero leakage into docs or outputs).
_DISCREET_COMMUNITY_QUERY_RE = re.compile(
    r"类脑卡?|odysseia|[oοΟ][δΔ][υΥ][σΣ][σΣ][εΕ][ιΙ][αΑ]",
    re.I,
)
_DISCREET_COMMUNITY_QUERY_EXPANSION = "中文酒馆创作社区 答题制 复杂卡 找卡"

_INTERNAL_RUBRIC_PARENS_RE = re.compile(r"[（(]\s*PR0[1-9](?:\s*[/、,]\s*PR0[1-9])*\s*[）)]", re.I)
_INTERNAL_RUBRIC_TOKEN_RE = re.compile(r"\bPR0[1-9]\b", re.I)
_HONEST_V_TOKEN_RE = re.compile(r"\bhonest-v\d+\b", re.I)
_MVU_SCRIPT_MATCH_RE = re.compile(
    r"MagicalAstrogy/MagVarUpdate|artifact/bundle\.js|MagVarUpdate|MVU\s*变量框架",
    re.I,
)

_HEADING_RE = re.compile(r"^(#{1,3})\s+(.+?)\s*$")
_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
_CODE_RE = re.compile(r"`([^`\n]+)`")
_MACRO_RE = re.compile(r"\{\{([^{}\s]+)\}\}")
_SLASH_RE = re.compile(r"(?<![A-Za-z0-9_])(/[a-zA-Z][a-zA-Z0-9_-]*)")
_ASCII_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+(?:[.\-_][A-Za-z0-9_]+)*")
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")
_QUERY_CJK_SPLIT_RE = re.compile(
    r"(?:为什么|怎么办|在哪里|是什么|干嘛的|做什么|怎么样|有没有|是不是|点进去|点进|打开|怎么|如何|请问|帮我|一下|哪里|在哪|这个|那个|我的|你的|可以|应该|需要|的|了|吗|呢|啊|吧|呀|和|与|跟)+"
)
_IDENTITY_STRIP_RE = re.compile(r"""[《》「」『』【】"'“”‘’()（）\[\]\s·•\-_.:：/\\,，。、!！?？~～]+""")

_ASCII_STOPWORDS = frozenset({
    "the", "and", "for", "with", "from", "this", "that", "how", "what",
    "when", "where", "why", "who", "are", "was", "were", "can", "not",
    "use", "using", "into", "about", "your", "you", "all", "its",
})
_SINGLE_CJK_STOPWORDS = frozenset({
    "的", "了", "吗", "呢", "啊", "吧", "呀", "么", "和", "与", "跟",
    "把", "给", "让", "被", "是", "有", "我", "你", "他", "她", "它",
    "这", "那", "个", "在", "到", "去", "来", "要", "会", "能", "想",
    "也", "都", "就", "还", "再", "又", "很", "太", "更", "最",
})

_BROAD_OVERVIEW_PATTERNS = (
    re.compile(r"(?:顶上|顶部|上面|顶栏).{0,6}(?:一排|几个|全部|那些|这些).{0,6}(?:图标|按钮).{0,6}(?:干嘛|干什么|是什么|用途|作用|意思)?"),
    re.compile(r"^(?:新手|萌新|新人|第一次|刚开始)?(?:酒馆|界面|功能|菜单|设置)?(?:总览|概览|目录|大全|导航|新手入门|入门指南|怎么用|怎么玩|开始玩|开局|上手|有什么功能|有哪些功能|都有什么功能)$"),
    re.compile(r"^(?:help|overview|guide|menu|icons|ui)$", re.I),
)

_KIND_COMMON_ALIASES: dict[str, tuple[str, ...]] = {
    "card": ("card", "cards", "卡", "角色卡", "中文卡", "中文角色卡", "酒馆卡"),
    "preset": ("preset", "presets", "预设", "社区预设", "对话预设", "补全预设"),
    "plugin": ("plugin", "plugins", "插件", "扩展", "扩展插件", "记忆插件", "变量插件"),
}
_LOOKUP_DEMONSTRATIVE_SUFFIXES: tuple[str, ...] = (
    "这张",
    "这套",
    "这个",
    "那张",
    "那套",
    "那个",
    "那款",
    "这款",
)


# ---------------------------------------------------------------------------
# Pure-stdlib YAML subset & Markdown Frontmatter parser
# ---------------------------------------------------------------------------
def _strip_yaml_comment(raw: str) -> str:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(raw):
        if in_double:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
        elif in_single:
            if ch == "'":
                in_single = False
        else:
            if ch == '"':
                in_double = True
            elif ch == "'":
                in_single = True
            elif ch == "#" and (idx == 0 or raw[idx - 1].isspace()):
                return raw[:idx].rstrip()
    return raw.rstrip()


def _split_flow_items(inner: str) -> list[str]:
    items: list[str] = []
    buf: list[str] = []
    in_single = False
    in_double = False
    escaped = False
    depth = 0
    for ch in inner:
        if in_double:
            buf.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
        elif in_single:
            buf.append(ch)
            if ch == "'":
                in_single = False
        else:
            if ch == '"':
                in_double = True
                buf.append(ch)
            elif ch == "'":
                in_single = True
                buf.append(ch)
            elif ch in "[{":
                depth += 1
                buf.append(ch)
            elif ch in "]}":
                depth = max(0, depth - 1)
                buf.append(ch)
            elif ch == "," and depth == 0:
                part = "".join(buf).strip()
                if part:
                    items.append(part)
                buf = []
            else:
                buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        items.append(tail)
    return items


def _check_flow_bracket_depth(text: str, base_depth: int) -> None:
    in_single = False
    in_double = False
    escaped = False
    cur = base_depth
    for ch in text:
        if in_double:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
        elif in_single:
            if ch == "'":
                in_single = False
        else:
            if ch == '"':
                in_double = True
            elif ch == "'":
                in_single = True
            elif ch in "[{":
                cur += 1
                if cur > _MAX_YAML_DEPTH:
                    raise ValueError("YAML nesting depth exceeded")
            elif ch in "]}":
                cur = max(base_depth, cur - 1)


def _parse_yaml_scalar(raw: str, depth: int = 0) -> Any:
    if depth > _MAX_YAML_DEPTH:
        raise ValueError("YAML nesting depth exceeded")
    val = _strip_yaml_comment(raw).strip()
    if not val:
        return ""
    if val.startswith("[") and val.endswith("]"):
        _check_flow_bracket_depth(val, depth)
        try:
            parsed = json.loads(val)
            if isinstance(parsed, list):
                return parsed
        except ValueError:
            pass
        inner = val[1:-1].strip()
        if not inner:
            return []
        return [_parse_yaml_scalar(part, depth + 1) for part in _split_flow_items(inner)]
    if val.startswith("{") and val.endswith("}"):
        _check_flow_bracket_depth(val, depth)
        try:
            parsed = json.loads(val)
            if isinstance(parsed, dict):
                return parsed
        except ValueError:
            pass
    if len(val) >= 2 and val[0] == '"' and val[-1] == '"':
        try:
            return json.loads(val)
        except ValueError:
            return val[1:-1]
    if len(val) >= 2 and val[0] == "'" and val[-1] == "'":
        return val[1:-1].replace("''", "'")
    lower = val.lower()
    if lower == "true":
        return True
    if lower == "false":
        return False
    if lower in ("null", "~"):
        return None
    if re.fullmatch(r"-?(?:0|[1-9]\d*)", val):
        try:
            return int(val)
        except ValueError:
            pass
    if re.fullmatch(r"-?(?:0|[1-9]\d*)\.\d+", val):
        try:
            return float(val)
        except ValueError:
            pass
    return val


def _split_yaml_key_value(content: str) -> tuple[str, str] | None:
    # Match key followed by ':' and either whitespace+value or end-of-line.
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(content):
        if in_double:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
        elif in_single:
            if ch == "'":
                in_single = False
        else:
            if ch == '"' and idx == 0:
                in_double = True
            elif ch == "'" and idx == 0:
                in_single = True
            elif ch == ":" and (idx + 1 == len(content) or content[idx + 1].isspace()):
                raw_key = content[:idx].strip()
                if not raw_key:
                    return None
                if (len(raw_key) >= 2 and raw_key[0] == '"' and raw_key[-1] == '"') or (
                    len(raw_key) >= 2 and raw_key[0] == "'" and raw_key[-1] == "'"
                ):
                    key = str(_parse_yaml_scalar(raw_key))
                else:
                    key = raw_key
                rest = content[idx + 1 :].strip()
                return key, rest
    return None


def _tokenize_yaml_lines(text: str) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    for raw_line in text.splitlines():
        if not raw_line.strip():
            continue
        stripped_left = raw_line.lstrip(" ")
        if stripped_left.startswith("#"):
            continue
        indent = len(raw_line) - len(stripped_left)
        cleaned = _strip_yaml_comment(stripped_left).strip()
        if cleaned:
            out.append((indent, cleaned))
    return out


def _parse_yaml_block(
    lines: list[tuple[int, str]],
    pos: int,
    min_indent: int,
    depth: int = 0,
) -> tuple[Any, int]:
    if depth > _MAX_YAML_DEPTH:
        raise ValueError("YAML nesting depth exceeded")
    if pos >= len(lines):
        return {}, pos
    indent, first = lines[pos]
    if indent < min_indent:
        return {}, pos
    if first == "-" or first.startswith("- "):
        return _parse_yaml_list(lines, pos, indent, depth)
    return _parse_yaml_dict(lines, pos, indent, depth)


def _parse_yaml_list(
    lines: list[tuple[int, str]],
    pos: int,
    base_indent: int,
    depth: int = 0,
) -> tuple[list[Any], int]:
    if depth > _MAX_YAML_DEPTH:
        raise ValueError("YAML nesting depth exceeded")
    result: list[Any] = []
    total = len(lines)
    while pos < total:
        indent, content = lines[pos]
        if indent < base_indent:
            break
        if indent > base_indent or not (content == "-" or content.startswith("- ")):
            break
        after_dash = content[1:].strip()
        pos += 1
        if not after_dash:
            if pos < total and lines[pos][0] > base_indent:
                child, pos = _parse_yaml_block(lines, pos, lines[pos][0], depth + 1)
                result.append(child)
            else:
                result.append(None)
            continue

        kv = _split_yaml_key_value(after_dash)
        if kv is not None:
            key, val_str = kv
            item_dict: dict[str, Any] = {}
            item_indent = base_indent + 2
            if val_str:
                item_dict[key] = _parse_yaml_scalar(val_str, depth + 1)
            elif pos < total and lines[pos][0] > item_indent:
                child, pos = _parse_yaml_block(lines, pos, lines[pos][0], depth + 1)
                item_dict[key] = child
            elif pos < total and lines[pos][0] > base_indent and (
                lines[pos][1] == "-" or lines[pos][1].startswith("- ")
            ):
                child, pos = _parse_yaml_block(lines, pos, lines[pos][0], depth + 1)
                item_dict[key] = child
            else:
                item_dict[key] = ""

            if pos < total and lines[pos][0] > base_indent:
                sibling_indent = lines[pos][0]
                if not (lines[pos][1] == "-" or lines[pos][1].startswith("- ")):
                    extra, pos = _parse_yaml_dict(lines, pos, sibling_indent, depth + 1)
                    item_dict.update(extra)
            result.append(item_dict)
        else:
            result.append(_parse_yaml_scalar(after_dash, depth + 1))
    return result, pos


def _parse_yaml_dict(
    lines: list[tuple[int, str]],
    pos: int,
    base_indent: int,
    depth: int = 0,
) -> tuple[dict[str, Any], int]:
    if depth > _MAX_YAML_DEPTH:
        raise ValueError("YAML nesting depth exceeded")
    result: dict[str, Any] = {}
    total = len(lines)
    while pos < total:
        indent, content = lines[pos]
        if indent < base_indent:
            break
        if indent > base_indent:
            break
        if content == "-" or content.startswith("- "):
            break
        kv = _split_yaml_key_value(content)
        if kv is None:
            pos += 1
            continue
        key, val_str = kv
        pos += 1
        if val_str:
            result[key] = _parse_yaml_scalar(val_str, depth + 1)
        elif pos < total and lines[pos][0] > base_indent:
            child, pos = _parse_yaml_block(lines, pos, lines[pos][0], depth + 1)
            result[key] = child
        elif pos < total and lines[pos][0] == base_indent and (
            lines[pos][1] == "-" or lines[pos][1].startswith("- ")
        ):
            child, pos = _parse_yaml_list(lines, pos, base_indent, depth + 1)
            result[key] = child
        else:
            result[key] = ""
    return result, pos


def _parse_yaml_subset(text: str) -> Any:
    lines = _tokenize_yaml_lines(text)
    if not lines:
        return {}
    parsed, _ = _parse_yaml_block(lines, 0, lines[0][0], 0)
    return parsed


def _split_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    normalized = text.lstrip("\ufeff").replace("\r\n", "\n")
    if not normalized.startswith("---\n"):
        return {}, normalized
    end = normalized.find("\n---\n", 4)
    if end == -1:
        if normalized.endswith("\n---"):
            end = len(normalized) - 4
            body = ""
        else:
            return {}, normalized
    else:
        body = normalized[end + 5 :]
    fm_raw = normalized[4:end]
    parsed = _parse_yaml_subset(fm_raw)
    if not isinstance(parsed, dict):
        return {}, body
    return parsed, body


def _as_str(value: Any, default: str = "") -> str:
    if value is None:
        return default
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value).strip()


def _as_str_list(value: Any) -> tuple[str, ...]:
    if isinstance(value, (list, tuple)):
        out = [str(item).strip() for item in value if item is not None and str(item).strip()]
        return tuple(out)
    if isinstance(value, str) and value.strip():
        return (value.strip(),)
    return ()


def _as_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        low = value.strip().lower()
        if low == "true":
            return True
        if low == "false":
            return False
    return default


def _sanitize_customer_text(text: str) -> str:
    if not text:
        return ""
    cleaned = _DISCREET_COMMUNITY_QUERY_RE.sub("", text)
    cleaned = _INTERNAL_RUBRIC_PARENS_RE.sub("", cleaned)
    cleaned = _INTERNAL_RUBRIC_TOKEN_RE.sub("", cleaned)
    cleaned = _HONEST_V_TOKEN_RE.sub("", cleaned)
    return cleaned.strip()


# ---------------------------------------------------------------------------
# Wiki index data structures & BM25 search engine
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class _SectionCard:
    card_id: str
    filename: str
    section_label: str
    breadcrumb: str
    body: str
    weighted_tf: Mapping[str, float]
    doc_len: float
    fm_keyword_terms: frozenset[str] = frozenset()
    fm_meta_terms: frozenset[str] = frozenset()


@dataclass(frozen=True)
class _DocMeta:
    filename: str
    stem: str
    doc_id: str
    title: str
    summary: str
    intro: str
    keywords: tuple[str, ...]
    cards: tuple[_SectionCard, ...]


@dataclass(frozen=True)
class _WikiIndex:
    cards: tuple[_SectionCard, ...]
    docs: Mapping[str, _DocMeta]
    idf: Mapping[str, float]
    fm_idf: Mapping[str, float]
    avgdl: float
    readme_text: str
    ui_overview_cards: tuple[_SectionCard, ...]


# ---------------------------------------------------------------------------
# Catalog data structures
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class _KindSpec:
    kind_id: str
    directory: str
    label: str


@dataclass(frozen=True)
class _FocusSpec:
    focus_id: str
    domain_id: str
    label: str
    aliases: tuple[str, ...]


@dataclass(frozen=True)
class _DomainSpec:
    domain_id: str
    domain: str
    aliases: tuple[str, ...]
    focuses: tuple[_FocusSpec, ...]


@dataclass(frozen=True)
class _CompatSpec:
    compat_id: str
    kind: str
    label: str
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class _CatalogItem:
    item_id: str
    kind: str
    name: str
    aliases: tuple[str, ...]
    creator: str
    recommendable: bool
    lifecycle_status: str
    quality_band: str
    reviewed_version: str
    updated_at: str
    l1_tagline: str
    style_tags: tuple[str, ...]
    caution_flags: tuple[str, ...]
    compat: str
    compat_label: str
    content_rating: str
    origin: str
    ip_source: str
    primary_domain_id: str
    primary_domain_label: str
    domains: tuple[str, ...]
    primary_focus: str
    focuses: tuple[str, ...]
    required_extensions: tuple[str, ...]
    context_load_tier: str
    context_load_label: str
    size_mb: float | None
    memory_risk_2c2g: bool | None
    petals_plaintext_sync: bool | None
    mute_petals_status_bar: bool | None
    target_models: tuple[str, ...]
    mvu_compatibility: str
    plugin_category: str
    runtime_carrier: str
    git_branch: str
    script_bundle_url: str
    discord_url: str
    repo_url: str
    community_hint: str
    markdown_body: str
    identity_fields_norm: tuple[str, ...]
    identity_joined_norm: str


@dataclass(frozen=True)
class _CatalogIndex:
    schema_version: str
    updated_at: str
    kinds: tuple[_KindSpec, ...]
    kind_by_id: Mapping[str, _KindSpec]
    kind_lookup: Mapping[str, str]
    domains: tuple[_DomainSpec, ...]
    domain_by_id: Mapping[str, _DomainSpec]
    domain_lookup: Mapping[str, str]
    focus_by_id: Mapping[str, _FocusSpec]
    focus_lookup: Mapping[str, str]
    compat_specs: tuple[_CompatSpec, ...]
    compat_lookup: Mapping[str, str]
    compat_lookup_by_kind: Mapping[str, Mapping[str, str]]
    compat_spec_lookup: Mapping[str, _CompatSpec]
    items: tuple[_CatalogItem, ...]
    items_by_id: Mapping[str, _CatalogItem]
    items_by_norm_id: Mapping[str, _CatalogItem]


_CACHE_LOCK = threading.Lock()
_INDEX_CACHE: dict[tuple[str, tuple[tuple[str, int, int], ...]], _WikiIndex] = {}
_CATALOG_CACHE: dict[tuple[str, tuple[tuple[str, int, int], ...]], _CatalogIndex] = {}
_MAX_CACHE_ENTRIES = 8


# ---------------------------------------------------------------------------
# Wiki helpers
# ---------------------------------------------------------------------------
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

    for match in _MACRO_RE.finditer(text):
        inner = match.group(1).lower()
        tokens.append(inner)
        for part in re.split(r"[:._\-]+", inner):
            if len(part) >= 2 and part not in _ASCII_STOPWORDS:
                tokens.append(part)

    for match in _SLASH_RE.finditer(text):
        cmd = match.group(1).lower()
        tokens.append(cmd)
        bare = cmd.lstrip("/")
        if len(bare) >= 2:
            tokens.append(bare)

    for match in _ASCII_TOKEN_RE.finditer(text):
        raw = match.group(0).lower()
        if len(raw) >= 2 and raw not in _ASCII_STOPWORDS:
            tokens.append(raw)
        if any(sep in raw for sep in (".", "-", "_")):
            for part in re.split(r"[.\-_]+", raw):
                if len(part) >= 2 and part not in _ASCII_STOPWORDS:
                    tokens.append(part)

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


def _slice_markdown_file(filename: str, raw_text: str) -> tuple[str, str, str, str, tuple[str, ...], list[_SectionCard]]:
    fm, text = _split_frontmatter(raw_text)
    fm_id = _as_str(fm.get("id")) or Path(filename).stem
    fm_title = _as_str(fm.get("title"))
    fm_summary = _as_str(fm.get("summary"))
    fm_keywords = _as_str_list(fm.get("keywords"))

    lines = text.splitlines()
    in_fence = False
    h1 = fm_title or Path(filename).stem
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

    doc_title = fm_title or (raw_sections[0][0] if raw_sections else h1)
    doc_intro = ""
    has_subheadings = any(sec_h2 for _, sec_h2, _, _ in raw_sections)
    h2_children = {sec_h2 for _, sec_h2, sec_h3, _ in raw_sections if sec_h2 and sec_h3}
    short_h2_intros: dict[str, str] = {}
    prepared: list[tuple[str, str, str, str]] = []

    for sec_h1, sec_h2, sec_h3, body in raw_sections:
        if not sec_h2 and has_subheadings:
            if not doc_intro:
                doc_intro = body
            continue
        if sec_h2 and not sec_h3 and sec_h2 in h2_children and len(body) <= 180:
            short_h2_intros[sec_h2] = body
            continue
        if sec_h2 and sec_h3 and sec_h2 in short_h2_intros:
            body = short_h2_intros[sec_h2] + "\n\n" + body
        prepared.append((sec_h1, sec_h2, sec_h3, body))

    fm_keyword_tokens = frozenset(_tokenize(" ".join(fm_keywords))) if fm_keywords else frozenset()
    fm_meta_tokens = frozenset(_tokenize(f"{fm_title} {fm_summary}")) if (fm_title or fm_summary) else frozenset()

    stem_hint = re.sub(r"^\d+[-_]*", "", Path(filename).stem)
    cards: list[_SectionCard] = []
    for idx, (sec_h1, sec_h2, sec_h3, body) in enumerate(prepared):
        parts = [p for p in (sec_h1, sec_h2, sec_h3) if p]
        breadcrumb = " > ".join(parts) if parts else Path(filename).stem
        section_label = " / ".join(p for p in (sec_h2, sec_h3) if p) or sec_h1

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

        doc_len = max(1.0, sum(weighted.values()))

        cards.append(
            _SectionCard(
                card_id=f"{filename}#{idx}",
                filename=filename,
                section_label=section_label,
                breadcrumb=breadcrumb,
                body=body,
                weighted_tf=weighted,
                doc_len=doc_len,
                fm_keyword_terms=fm_keyword_tokens,
                fm_meta_terms=fm_meta_tokens,
            )
        )
    summary = fm_summary or (_clean_markdown_inline(doc_intro)[:120] if doc_intro else doc_title)
    return fm_id, doc_title, summary, doc_intro, fm_keywords, cards


def _inspect_anchor_leaf(abs_path: Path) -> tuple[str, os.stat_result | None, Path]:
    """Normalize host OS parent mount prefixes and lstat only the managed root leaf itself."""
    if abs_path == abs_path.parent:
        probe = abs_path
    else:
        try:
            parent_exists = abs_path.parent.exists()
        except OSError:
            return "unsafe", None, abs_path
        if parent_exists:
            try:
                probe = abs_path.parent.resolve() / abs_path.name
            except OSError:
                return "unsafe", None, abs_path
        else:
            probe = abs_path
    try:
        st = os.lstat(probe)
    except FileNotFoundError:
        return "missing", None, probe
    except OSError:
        return "unsafe", None, probe
    if stat.S_ISLNK(st.st_mode):
        return "unsafe", None, probe
    return "ok", st, probe


def _inspect_non_symlink_chain(
    path: Path,
    *,
    anchor: Path | None = None,
) -> tuple[str, os.stat_result | None]:
    """Anchor-scoped non-symlink guard (aligned with store.mjs::assertNoSymlinkChain).

    - When anchor is None: validates only the managed root leaf itself after resolving
      host OS parent mount prefixes (never lstats /, /var, /tmp, /opt, or UNC roots).
    - When anchor is provided: validates anchor leaf itself, verifies target stays inside
      anchor with no '..' traversal, then lstats every segment from canonical_anchor down.

    Returns:
      ("ok", leaf_stat)  - target (and every segment under anchor) exists and is not a symlink
      ("missing", None)  - all existing checked segments are safe non-symlinks, tail is missing
      ("unsafe", None)   - path escapes anchor, hits a symlink, or lstat errors
    """
    raw_target = Path(os.path.expanduser(str(path)))
    abs_target = Path(os.path.abspath(str(raw_target)))

    if anchor is None:
        status, st, _ = _inspect_anchor_leaf(abs_target)
        return status, st

    raw_anchor = Path(os.path.expanduser(str(anchor)))
    abs_anchor = Path(os.path.abspath(str(raw_anchor)))
    anchor_status, anchor_st, canonical_anchor = _inspect_anchor_leaf(abs_anchor)
    if anchor_status == "unsafe":
        return "unsafe", None

    if (
        len(raw_target.parts) >= len(raw_anchor.parts)
        and raw_target.parts[: len(raw_anchor.parts)] == raw_anchor.parts
        and ".." in raw_target.parts[len(raw_anchor.parts) :]
    ):
        return "unsafe", None

    rel: Path | None = None
    for base in (abs_anchor, canonical_anchor):
        try:
            rel = abs_target.relative_to(base)
            break
        except ValueError:
            continue
    if rel is None:
        return "unsafe", None

    for part in rel.parts:
        if not part or part in (".", ".."):
            return "unsafe", None

    if anchor_status == "missing" or anchor_st is None:
        return "missing", None

    current = canonical_anchor
    last_st: os.stat_result = anchor_st
    for part in rel.parts:
        current = current / part
        try:
            st = os.lstat(current)
        except FileNotFoundError:
            return "missing", None
        except OSError:
            return "unsafe", None
        if stat.S_ISLNK(st.st_mode):
            return "unsafe", None
        last_st = st
    return "ok", last_st


def _is_safe_non_symlink_path(
    path: Path,
    *,
    anchor: Path | None = None,
    must_exist: bool = True,
) -> bool:
    status, _ = _inspect_non_symlink_chain(path, anchor=anchor)
    if must_exist:
        return status == "ok"
    return status in ("ok", "missing")


def _build_index(kb_dir: Path | None) -> _WikiIndex:
    cards: list[_SectionCard] = []
    docs: dict[str, _DocMeta] = {}
    readme_text = ""
    if kb_dir is not None and _is_safe_non_symlink_path(kb_dir) and kb_dir.is_dir():
        # Strictly scan ONLY top-level *.md files (never recurse into catalog/).
        for path in sorted(kb_dir.glob("*.md"), key=lambda p: p.name):
            status, st = _inspect_non_symlink_chain(path, anchor=kb_dir)
            if status != "ok" or st is None or not stat.S_ISREG(st.st_mode):
                continue
            try:
                text = path.read_text(encoding="utf-8")
                if path.name.lower() == "readme.md":
                    readme_text = text.strip()
                    continue
                doc_id, doc_title, summary, doc_intro, keywords, doc_cards = _slice_markdown_file(path.name, text)
            except (OSError, UnicodeDecodeError, ValueError):
                continue
            cards.extend(doc_cards)
            docs[path.name] = _DocMeta(
                filename=path.name,
                stem=path.stem,
                doc_id=doc_id,
                title=doc_title,
                summary=summary,
                intro=doc_intro,
                keywords=keywords,
                cards=tuple(doc_cards),
            )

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
    file_count = max(1, len(docs))
    fm_df: Counter[str] = Counter()
    for meta in docs.values():
        if not meta.cards:
            continue
        doc_fm_union = meta.cards[0].fm_keyword_terms | meta.cards[0].fm_meta_terms
        for term in doc_fm_union:
            fm_df[term] += 1
    fm_idf = {
        term: math.log((file_count - freq + 0.5) / (freq + 0.5) + 1.0)
        for term, freq in fm_df.items()
    }
    avgdl = (total_len / doc_count) if doc_count > 0 else 1.0

    ui_cards = [c for c in cards if c.filename == "01-ui.md"]
    preferred_ui = [
        c for c in ui_cards if ("空白欢迎首页" in c.breadcrumb or "顶栏" in c.breadcrumb)
    ]
    ui_overview = tuple(preferred_ui[:2] if preferred_ui else ui_cards[:2])

    return _WikiIndex(
        cards=tuple(cards),
        docs=docs,
        idf=idf,
        fm_idf=fm_idf,
        avgdl=avgdl,
        readme_text=readme_text,
        ui_overview_cards=ui_overview,
    )


def _dir_fingerprint(kb_dir: Path | None) -> tuple[tuple[str, int, int], ...]:
    if kb_dir is None or not _is_safe_non_symlink_path(kb_dir) or not kb_dir.is_dir():
        return ()
    entries: list[tuple[str, int, int]] = []
    for path in sorted(kb_dir.glob("*.md"), key=lambda p: p.name):
        status, st = _inspect_non_symlink_chain(path, anchor=kb_dir)
        if status != "ok" or st is None or not stat.S_ISREG(st.st_mode):
            continue
        entries.append((path.name, st.st_mtime_ns, st.st_size))
    return tuple(entries)


def _get_index(kb_dir: Path | None) -> _WikiIndex:
    if kb_dir is None or not _is_safe_non_symlink_path(kb_dir):
        return _build_index(None)
    resolved = str(kb_dir.resolve()) if kb_dir.exists() else str(kb_dir)
    fp = _dir_fingerprint(kb_dir)
    key = (resolved, fp)
    with _CACHE_LOCK:
        cached = _INDEX_CACHE.get(key)
        if cached is not None:
            return cached
        index = _build_index(kb_dir)
        stale = [k for k in _INDEX_CACHE if k[0] == resolved]
        for k in stale:
            _INDEX_CACHE.pop(k, None)
        if len(_INDEX_CACHE) >= _MAX_CACHE_ENTRIES:
            _INDEX_CACHE.pop(next(iter(_INDEX_CACHE)))
        _INDEX_CACHE[key] = index
        return index


def _has_markdown_files(directory: Path, *, anchor: Path | None = None) -> bool:
    dir_status, dir_st = _inspect_non_symlink_chain(directory, anchor=anchor)
    if dir_status != "ok" or dir_st is None or not stat.S_ISDIR(dir_st.st_mode):
        return False
    for path in directory.glob("*.md"):
        file_status, file_st = _inspect_non_symlink_chain(path, anchor=directory)
        if file_status == "ok" and file_st is not None and stat.S_ISREG(file_st.st_mode):
            return True
    return False


def _resolve_kb_dir(session_info=None) -> Path | None:
    env_dir = (os.environ.get("NORA_ST_WIKI_DIR") or "").strip()
    if env_dir:
        candidate = Path(env_dir).expanduser()
        status, _ = _inspect_non_symlink_chain(candidate)
        if status == "unsafe":
            return None
        return candidate

    hermes_home = (
        session_info.get("hermes_home")
        if isinstance(session_info, Mapping)
        else None
    ) or os.environ.get("HERMES_HOME")
    if hermes_home:
        home_path = Path(str(hermes_home)).expanduser()
        home_status, home_st = _inspect_non_symlink_chain(home_path)
        if home_status == "unsafe":
            return None
        if home_status == "ok" and home_st is not None and stat.S_ISDIR(home_st.st_mode):
            candidate = home_path / _ST_KB_REL
            cand_status, _ = _inspect_non_symlink_chain(candidate, anchor=home_path)
            if cand_status == "unsafe":
                return None
            if cand_status == "ok" and _has_markdown_files(candidate, anchor=home_path):
                return candidate

    relative_home = Path(__file__).resolve().parents[2]
    relative_candidate = relative_home / _ST_KB_REL
    if _has_markdown_files(relative_candidate, anchor=relative_home):
        return relative_candidate

    fallback_home = Path.home() / ".hermes"
    fallback_candidate = fallback_home / _ST_KB_REL
    if not _is_safe_non_symlink_path(fallback_home, must_exist=False):
        return None
    if not _is_safe_non_symlink_path(fallback_candidate, anchor=fallback_home, must_exist=False):
        return None
    return fallback_candidate


def _is_broad_overview_query(query: str) -> bool:
    compact = re.sub(r"[\s？?！!。，,、~～]+", "", query).strip()
    if not compact:
        return True
    return any(pattern.search(compact) for pattern in _BROAD_OVERVIEW_PATTERNS)


def _expand_query_terms(query: str) -> dict[str, float]:
    weights: dict[str, float] = {}
    has_discreet = bool(_DISCREET_COMMUNITY_QUERY_RE.search(query))
    sanitized_query = _DISCREET_COMMUNITY_QUERY_RE.sub(" ", query) if has_discreet else query
    for tok in _tokenize(sanitized_query, is_query=True):
        weights[tok] = max(weights.get(tok, 0.0), 1.0)

    if has_discreet:
        for tok in _tokenize(_DISCREET_COMMUNITY_QUERY_EXPANSION, is_query=True):
            weights[tok] = max(weights.get(tok, 0.0), _SYNONYM_TERM_WEIGHT)
    return weights


def _score_cards(index: _WikiIndex, cards: tuple[_SectionCard, ...], query: str) -> list[tuple[float, _SectionCard]]:
    if not cards:
        return []
    term_weights = _expand_query_terms(query)
    if not term_weights:
        return []

    scored: list[tuple[float, _SectionCard]] = []
    avgdl = index.avgdl or 1.0
    for card in cards:
        section_score = 0.0
        fm_score = 0.0
        dl_norm = 1.0 - _BM25_B + _BM25_B * (card.doc_len / avgdl)
        for term, q_weight in term_weights.items():
            tf = card.weighted_tf.get(term)
            if tf:
                idf = index.idf.get(term, 0.0)
                section_score += q_weight * idf * (tf * (_BM25_K1 + 1.0)) / (tf + _BM25_K1 * dl_norm)
            if term in card.fm_keyword_terms:
                fm_score += q_weight * index.fm_idf.get(term, 0.0) * _FM_KEYWORD_BOOST
            elif term in card.fm_meta_terms:
                fm_score += q_weight * index.fm_idf.get(term, 0.0) * _FM_META_BOOST
        score = section_score + fm_score
        if score > 0.0:
            scored.append((score, card))
    scored.sort(key=lambda item: (-item[0], item[1].card_id))
    return scored


def _score_query(index: _WikiIndex, query: str) -> list[tuple[float, _SectionCard]]:
    return _score_cards(index, index.cards, query)


def _build_dynamic_overview_table(index: _WikiIndex) -> str:
    if not index.docs:
        return "（当前 st-kb 目录暂无可用专篇）"
    lines = ["| 专篇 | 主题 |", "| --- | --- |"]
    for meta in index.docs.values():
        label = re.sub(r"（ST\s*1\.20\.1）$", "", meta.title).strip()
        if len(label) > 34:
            label = label[:33].rstrip() + "…"
        lines.append(f"| {meta.filename} | {label} |")
    return "\n".join(lines)


def _trim_card_body(body: str, limit: int) -> str:
    if len(body) <= limit:
        return body
    suffix = "\n…（可用 st_wiki_search(doc=..., section=...) 定向展开本小节完整原文）"
    cut = max(0, limit - len(suffix))
    if cut == 0:
        return body[:limit]
    snippet = body[:cut]
    last_nl = snippet.rfind("\n")
    if last_nl > cut // 2:
        snippet = snippet[:last_nl]
    return snippet.rstrip() + suffix


def _build_sibling_footer(index: _WikiIndex, selected: list[_SectionCard]) -> str:
    if not selected:
        return ""
    selected_ids = {card.card_id for card in selected}
    seen_files: list[str] = []
    for card in selected:
        if card.filename not in seen_files:
            seen_files.append(card.filename)

    footer_lines: list[str] = []
    for filename in seen_files:
        doc_meta = index.docs.get(filename)
        if doc_meta is None:
            continue
        siblings = [c.section_label for c in doc_meta.cards if c.card_id not in selected_ids]
        if not siblings:
            continue
        compact_items: list[str] = []
        used = 0
        for label in siblings:
            short = label if len(label) <= 28 else label[:27].rstrip() + "…"
            addition = len(short) + (3 if compact_items else 0)
            if compact_items and used + addition > 140:
                compact_items.append(f"…共{len(siblings)}节")
                break
            compact_items.append(short)
            used += addition
        footer_lines.append(f"[{doc_meta.stem} 同篇其他小节: {' | '.join(compact_items)}]")
    return "\n".join(footer_lines)


def _format_entries(
    entries: list[tuple[str, str, str]],
    *,
    notice: str = "",
    footer: str = "",
    max_chars: int = _MAX_OUTPUT_CHARS,
) -> str:
    if not entries:
        return notice or "未在 st-kb 目录中找到可用的 SillyTavern 知识库文档。"

    prefix = (notice + "\n\n") if notice else ""
    suffix_block = ("\n\n" + footer) if footer else ""
    headers = [
        f"### [{idx + 1}] st-kb/{filename} | {breadcrumb}\n"
        for idx, (filename, breadcrumb, _) in enumerate(entries)
    ]
    sep = "\n\n"
    overhead = (
        len(prefix)
        + len(suffix_block)
        + sum(len(h) for h in headers)
        + len(sep) * max(0, len(entries) - 1)
    )
    available = max(200, max_chars - overhead)

    raw_bodies = [body.strip() for _, _, body in entries]
    total_body = sum(len(b) for b in raw_bodies)

    if total_body <= available:
        trimmed_bodies = raw_bodies
    else:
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
    output = prefix + sep.join(blocks) + suffix_block
    if len(output) > max_chars:
        if suffix_block and len(suffix_block) < max_chars // 2:
            body_limit = max_chars - len(suffix_block) - 1
            body_part = (prefix + sep.join(blocks))[:body_limit].rstrip() + "…"
            output = body_part + suffix_block
        else:
            output = output[: max_chars - 1].rstrip() + "…"
    return output


def _render_fallback(index: _WikiIndex, reason: str) -> str:
    entries: list[tuple[str, str, str]] = []
    for card in index.ui_overview_cards:
        entries.append((card.filename, card.breadcrumb, card.body))
    doc_count = len(index.docs)
    if index.docs:
        entries.append(
            (
                "README.md",
                f"SillyTavern 1.20.1 与诺拉云端酒馆 {doc_count} 篇功能百科总目录",
                _build_dynamic_overview_table(index),
            )
        )
    if not entries and index.cards:
        for card in index.cards[:2]:
            entries.append((card.filename, card.breadcrumb, card.body))
    return _format_entries(entries, notice=reason)


def _resolve_doc(index: _WikiIndex, doc_ref: str) -> _DocMeta | None:
    cleaned = doc_ref.strip().replace("\\", "/")
    cleaned = re.sub(r"^(?:nora/|ops/)?(?:references/)?st-kb/", "", cleaned, flags=re.I)
    lower = cleaned.lower()
    stem_target = lower[:-3] if lower.endswith(".md") else lower

    for meta in index.docs.values():
        if meta.filename.lower() == lower or meta.stem.lower() == stem_target or meta.doc_id.lower() == stem_target:
            return meta
    for meta in index.docs.values():
        if meta.stem.lower().startswith(stem_target) or stem_target in meta.stem.lower():
            return meta
    return None


def _render_doc_toc(doc_meta: _DocMeta) -> str:
    lines = [f"### st-kb/{doc_meta.filename} | {doc_meta.title}"]
    intro_src = doc_meta.intro or doc_meta.summary
    if intro_src:
        intro_flat = _clean_markdown_inline(intro_src)
        if len(intro_flat) > 220:
            intro_flat = intro_flat[:219].rstrip() + "…"
        lines.append(intro_flat)
    lines.append("")
    lines.append("小节目录：")
    for idx, card in enumerate(doc_meta.cards, start=1):
        lines.append(f"{idx}. {card.section_label}")
    lines.append("")
    lines.append(
        f'（传 st_wiki_search(doc="{doc_meta.stem}", section="<小节关键词>") 定向展开对应小节原文）'
    )
    output = "\n".join(lines)
    if len(output) > _MAX_L2_TOC_CHARS:
        output = output[: _MAX_L2_TOC_CHARS - 1].rstrip() + "…"
    return output


def _read_l2_doc(index: _WikiIndex, doc_ref: str, section_ref: str | None) -> str:
    cleaned = doc_ref.strip()
    if cleaned.lower() in ("readme", "readme.md"):
        body = _build_dynamic_overview_table(index) if index.docs else (index.readme_text or "README.md 不存在。")
        if len(body) > _MAX_L2_TOC_CHARS:
            body = body[: _MAX_L2_TOC_CHARS - 1].rstrip() + "…"
        return f"### st-kb/README.md\n{body}"

    doc_meta = _resolve_doc(index, cleaned)
    if doc_meta is None:
        available = ", ".join(meta.stem for meta in index.docs.values())
        msg = f"未找到专篇 {cleaned!r}。可用 st-kb 专篇：{available}"
        return msg[:_MAX_L2_TOC_CHARS]

    if not section_ref or not section_ref.strip():
        return _render_doc_toc(doc_meta)

    target = section_ref.strip().lower()
    matched = [
        card
        for card in doc_meta.cards
        if target in card.section_label.lower() or target in card.breadcrumb.lower()
    ]
    if not matched:
        ranked = _score_cards(index, doc_meta.cards, section_ref.strip())
        if ranked:
            matched = [card for _, card in ranked[:2]]

    if not matched:
        return f"在 st-kb/{doc_meta.filename} 中未匹配到小节 {section_ref!r}。\n\n" + _render_doc_toc(doc_meta)

    selected = matched[:3]
    entries = [(c.filename, c.breadcrumb, c.body) for c in selected]
    footer = _build_sibling_footer(index, selected)
    return _format_entries(entries, footer=footer, max_chars=_MAX_OUTPUT_CHARS)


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
    if _DISCREET_COMMUNITY_QUERY_RE.search(query):
        return False
    matched_orig = sum(
        1
        for term in orig_terms
        if term in best_card.weighted_tf
        or term in best_card.fm_keyword_terms
        or term in best_card.fm_meta_terms
    )
    coverage = matched_orig / len(orig_terms)
    max_idf = math.log((max(doc_count, 1) + 0.5) / 1.5 + 1.0)
    return coverage < 0.35 and best_score < max(16.0, 3.5 * max_idf)


def search_st_wiki(
    *,
    query: str | None = None,
    queries: list[str] | None = None,
    top_k: int = _DEFAULT_TOP_K,
    doc: str | None = None,
    section: str | None = None,
    kb_dir: Path | None = None,
    session_info=None,
) -> str:
    target_dir = kb_dir if kb_dir is not None else _resolve_kb_dir(session_info=session_info)
    index = _get_index(target_dir)
    doc_total = len(index.docs)

    if isinstance(doc, str) and doc.strip():
        return _read_l2_doc(index, doc, section if isinstance(section, str) else None)

    if isinstance(top_k, bool):
        k = _DEFAULT_TOP_K
    else:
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

    if not active_queries:
        return _render_fallback(
            index,
            f"未提供具体关键词，已返回界面顶栏/底栏与 {doc_total} 篇功能百科总览（按需再查具体小节）：",
        )

    if len(active_queries) == 1 and _is_broad_overview_query(active_queries[0]):
        return _render_fallback(
            index,
            f"匹配到宽泛界面/总览提问，已返回顶栏 9 图标、底栏与 {doc_total} 篇功能百科总览：",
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
            f"未命中高置信度专篇小节，已回退返回界面总览与 {doc_total} 篇功能百科目录供定位：",
        )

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
            f"未命中有效专篇小节，已回退返回界面总览与 {doc_total} 篇功能百科目录：",
        )

    entries = [(c.filename, c.breadcrumb, c.body) for c in selected]
    footer = _build_sibling_footer(index, selected)
    return _format_entries(entries, footer=footer)


# ---------------------------------------------------------------------------
# Catalog (st_kb_catalog) loading, caching & MVU instance readiness probe
# ---------------------------------------------------------------------------
def _norm_identity(text: str) -> str:
    stripped = _DISCREET_COMMUNITY_QUERY_RE.sub("", text or "")
    return _IDENTITY_STRIP_RE.sub("", stripped).lower()


def _norm_taxonomy_key(text: str) -> str:
    return re.sub(r"\s+", "", (text or "")).strip().lower()


def _catalog_fingerprint(
    catalog_dir: Path | None,
    *,
    anchor: Path | None = None,
) -> tuple[tuple[str, int, int], ...]:
    if catalog_dir is None or not _is_safe_non_symlink_path(catalog_dir, anchor=anchor) or not catalog_dir.is_dir():
        return ()
    entries: list[tuple[str, int, int]] = []
    tax_path = catalog_dir / "taxonomy.yaml"
    tax_status, tax_st = _inspect_non_symlink_chain(tax_path, anchor=catalog_dir)
    if tax_status == "ok" and tax_st is not None and stat.S_ISREG(tax_st.st_mode):
        entries.append(("taxonomy.yaml", tax_st.st_mtime_ns, tax_st.st_size))
    for sub in sorted(catalog_dir.iterdir(), key=lambda p: p.name):
        sub_status, sub_st = _inspect_non_symlink_chain(sub, anchor=catalog_dir)
        if sub_status != "ok" or sub_st is None or not stat.S_ISDIR(sub_st.st_mode):
            continue
        for md in sorted(sub.glob("*.md"), key=lambda p: p.name):
            md_status, md_st = _inspect_non_symlink_chain(md, anchor=catalog_dir)
            if md_status != "ok" or md_st is None or not stat.S_ISREG(md_st.st_mode):
                continue
            entries.append((f"{sub.name}/{md.name}", md_st.st_mtime_ns, md_st.st_size))
    return tuple(entries)


def _parse_catalog_item(path: Path, default_kind: str) -> _CatalogItem | None:
    try:
        raw = path.read_text(encoding="utf-8")
        fm, body = _split_frontmatter(raw)
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    if not fm:
        return None

    item_id = _as_str(fm.get("id")) or path.stem
    kind = _as_str(fm.get("kind")) or default_kind
    name = _sanitize_customer_text(_as_str(fm.get("name")) or item_id)
    aliases = tuple(_sanitize_customer_text(a) for a in _as_str_list(fm.get("aliases")) if _sanitize_customer_text(a))
    creator = _sanitize_customer_text(_as_str(fm.get("creator")))
    recommendable = _as_bool(fm.get("recommendable"), default=False)
    lifecycle_status = _as_str(fm.get("lifecycleStatus")) or ("active" if recommendable else "caution")
    quality_band = _as_str(fm.get("qualityBand")) or ("solid" if recommendable else "avoid")
    reviewed_version = _as_str(fm.get("reviewedVersion"))
    updated_at = _as_str(fm.get("updatedAt"))
    l1_tagline = _sanitize_customer_text(_as_str(fm.get("l1Tagline")))
    style_tags = tuple(_sanitize_customer_text(t) for t in _as_str_list(fm.get("styleTags")) if _sanitize_customer_text(t))
    caution_flags = tuple(_sanitize_customer_text(t) for t in _as_str_list(fm.get("cautionFlags")) if _sanitize_customer_text(t))
    compat = _as_str(fm.get("compat"))
    compat_label = _sanitize_customer_text(_as_str(fm.get("compatLabel")))
    content_rating = _as_str(fm.get("contentRating")).upper()
    origin = _as_str(fm.get("origin"))
    ip_source = _sanitize_customer_text(_as_str(fm.get("ipSource")))
    primary_domain_id = _as_str(fm.get("primaryDomainId"))
    primary_domain_label = _as_str(fm.get("primaryDomainLabel"))
    domains = _as_str_list(fm.get("domains"))
    if primary_domain_id and primary_domain_id not in domains:
        domains = (primary_domain_id, *domains)
    primary_focus = _as_str(fm.get("primaryFocus"))
    focuses = _as_str_list(fm.get("focuses"))
    if primary_focus and primary_focus not in focuses:
        focuses = (primary_focus, *focuses)
    required_extensions = _as_str_list(fm.get("requiredExtensions"))
    context_load_tier = _as_str(fm.get("contextLoadTier"))
    context_load_label = _as_str(fm.get("contextLoadLabel"))

    raw_size = fm.get("sizeMB")
    size_mb = float(raw_size) if isinstance(raw_size, (int, float)) and not isinstance(raw_size, bool) else None
    memory_risk = fm.get("memoryRisk2c2g") if isinstance(fm.get("memoryRisk2c2g"), bool) else None
    petals_sync = fm.get("petalsPlaintextSync") if isinstance(fm.get("petalsPlaintextSync"), bool) else None
    mute_petals = fm.get("mutePetalsStatusBar") if isinstance(fm.get("mutePetalsStatusBar"), bool) else None
    target_models = _as_str_list(fm.get("targetModels"))
    mvu_compat = _as_str(fm.get("mvuCompatibility"))
    plugin_category = _as_str(fm.get("pluginCategory"))
    runtime_carrier = _as_str(fm.get("runtimeCarrier"))
    git_branch = _as_str(fm.get("gitBranch"))
    script_bundle_url = _as_str(fm.get("scriptBundleUrl"))
    discord_url = _as_str(fm.get("discordUrl"))
    repo_url = _as_str(fm.get("repoUrl"))
    community_hint = _sanitize_customer_text(_as_str(fm.get("communityHint")))
    markdown_body = _sanitize_customer_text(body.strip())

    raw_identities = [item_id, name, *aliases, ip_source, creator]
    norm_fields: list[str] = []
    seen_norm: set[str] = set()
    for val in raw_identities:
        nv = _norm_identity(val)
        if nv and nv not in seen_norm:
            seen_norm.add(nv)
            norm_fields.append(nv)

    return _CatalogItem(
        item_id=item_id,
        kind=kind,
        name=name,
        aliases=aliases,
        creator=creator,
        recommendable=recommendable,
        lifecycle_status=lifecycle_status,
        quality_band=quality_band,
        reviewed_version=reviewed_version,
        updated_at=updated_at,
        l1_tagline=l1_tagline,
        style_tags=style_tags,
        caution_flags=caution_flags,
        compat=compat,
        compat_label=compat_label,
        content_rating=content_rating,
        origin=origin,
        ip_source=ip_source,
        primary_domain_id=primary_domain_id,
        primary_domain_label=primary_domain_label,
        domains=domains,
        primary_focus=primary_focus,
        focuses=focuses,
        required_extensions=required_extensions,
        context_load_tier=context_load_tier,
        context_load_label=context_load_label,
        size_mb=size_mb,
        memory_risk_2c2g=memory_risk,
        petals_plaintext_sync=petals_sync,
        mute_petals_status_bar=mute_petals,
        target_models=target_models,
        mvu_compatibility=mvu_compat,
        plugin_category=plugin_category,
        runtime_carrier=runtime_carrier,
        git_branch=git_branch,
        script_bundle_url=script_bundle_url,
        discord_url=discord_url,
        repo_url=repo_url,
        community_hint=community_hint,
        markdown_body=markdown_body,
        identity_fields_norm=tuple(norm_fields),
        identity_joined_norm=" ".join(norm_fields),
    )


def _build_catalog_index(
    catalog_dir: Path | None,
    *,
    anchor: Path | None = None,
) -> _CatalogIndex:
    tax_data: dict[str, Any] = {}
    safe_dir = (
        catalog_dir is not None
        and _is_safe_non_symlink_path(catalog_dir, anchor=anchor)
        and catalog_dir.is_dir()
    )
    if safe_dir and catalog_dir is not None:
        tax_path = catalog_dir / "taxonomy.yaml"
        tax_status, tax_st = _inspect_non_symlink_chain(tax_path, anchor=catalog_dir)
        if tax_status == "ok" and tax_st is not None and stat.S_ISREG(tax_st.st_mode):
            try:
                parsed = _parse_yaml_subset(tax_path.read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    tax_data = parsed
            except (OSError, UnicodeDecodeError, ValueError):
                tax_data = {}

    schema_version = _as_str(tax_data.get("schemaVersion")) or "nora-kb-catalog-v1"
    updated_at = _as_str(tax_data.get("updatedAt"))

    kinds: list[_KindSpec] = []
    kind_by_id: dict[str, _KindSpec] = {}
    kind_lookup: dict[str, str] = {}
    raw_kinds = tax_data.get("kinds") if isinstance(tax_data.get("kinds"), list) else []
    for entry in raw_kinds:
        if not isinstance(entry, dict):
            continue
        kid = _as_str(entry.get("id"))
        kdir = _as_str(entry.get("dir")) or f"{kid}s"
        klabel = _as_str(entry.get("label")) or kid
        if not kid:
            continue
        spec = _KindSpec(kind_id=kid, directory=kdir, label=klabel)
        kinds.append(spec)
        kind_by_id[kid] = spec
        for alias in (kid, kdir, klabel, *_KIND_COMMON_ALIASES.get(kid, ())):
            nk = _norm_taxonomy_key(alias)
            if nk:
                kind_lookup[nk] = kid

    if not kinds:
        for default_id, default_dir, default_label in (
            ("card", "cards", "精选中文角色卡"),
            ("preset", "presets", "社区对话补全预设"),
            ("plugin", "plugins", "记忆与变量扩展插件"),
        ):
            spec = _KindSpec(kind_id=default_id, directory=default_dir, label=default_label)
            kinds.append(spec)
            kind_by_id[default_id] = spec
            for alias in (default_id, default_dir, default_label, *_KIND_COMMON_ALIASES.get(default_id, ())):
                kind_lookup[_norm_taxonomy_key(alias)] = default_id

    domains: list[_DomainSpec] = []
    domain_by_id: dict[str, _DomainSpec] = {}
    domain_lookup: dict[str, str] = {}
    focus_by_id: dict[str, _FocusSpec] = {}
    focus_lookup: dict[str, str] = {}
    raw_domains = tax_data.get("domains") if isinstance(tax_data.get("domains"), list) else []
    for entry in raw_domains:
        if not isinstance(entry, dict):
            continue
        did = _as_str(entry.get("id"))
        dname = _as_str(entry.get("domain"))
        daliases = _as_str_list(entry.get("aliases"))
        if not did:
            continue
        f_specs: list[_FocusSpec] = []
        raw_focuses = entry.get("focuses") if isinstance(entry.get("focuses"), list) else []
        for fentry in raw_focuses:
            if not isinstance(fentry, dict):
                continue
            fid = _as_str(fentry.get("id"))
            flabel = _as_str(fentry.get("label")) or fid
            faliases = _as_str_list(fentry.get("aliases"))
            if not fid:
                continue
            fspec = _FocusSpec(focus_id=fid, domain_id=did, label=flabel, aliases=faliases)
            f_specs.append(fspec)
            focus_by_id[fid] = fspec
            short_tail = fid.split("/", 1)[1] if "/" in fid else fid
            for falias in (fid, flabel, short_tail, *faliases):
                nf = _norm_taxonomy_key(falias)
                if nf and nf not in focus_lookup:
                    focus_lookup[nf] = fid
        dspec = _DomainSpec(domain_id=did, domain=dname, aliases=daliases, focuses=tuple(f_specs))
        domains.append(dspec)
        domain_by_id[did] = dspec
        for dalias in (did, dname, *daliases):
            nd = _norm_taxonomy_key(dalias)
            if nd and nd not in domain_lookup:
                domain_lookup[nd] = did

    compat_specs: list[_CompatSpec] = []
    compat_lookup: dict[str, str] = {}
    compat_lookup_by_kind: dict[str, dict[str, str]] = {}
    compat_spec_lookup: dict[str, _CompatSpec] = {}
    raw_compats = tax_data.get("compatTiers") if isinstance(tax_data.get("compatTiers"), list) else []
    for entry in raw_compats:
        if not isinstance(entry, dict):
            continue
        cid = _as_str(entry.get("id"))
        ckind = _as_str(entry.get("kind"))
        clabel = _as_str(entry.get("label")) or cid
        caliases = _as_str_list(entry.get("aliases"))
        if not cid:
            continue
        cspec = _CompatSpec(compat_id=cid, kind=ckind, label=clabel, aliases=caliases)
        compat_specs.append(cspec)
        kind_map = compat_lookup_by_kind.setdefault(ckind, {}) if ckind else None
        for token in (cid, clabel, *caliases):
            nk = _norm_taxonomy_key(token)
            if not nk:
                continue
            if kind_map is not None and nk not in kind_map:
                kind_map[nk] = cid
            if nk not in compat_lookup:
                compat_lookup[nk] = cid
            if nk not in compat_spec_lookup:
                compat_spec_lookup[nk] = cspec

    items: list[_CatalogItem] = []
    items_by_id: dict[str, _CatalogItem] = {}
    items_by_norm_id: dict[str, _CatalogItem] = {}
    if safe_dir and catalog_dir is not None:
        for kspec in kinds:
            subdir = catalog_dir / kspec.directory
            sub_status, sub_st = _inspect_non_symlink_chain(subdir, anchor=catalog_dir)
            if sub_status != "ok" or sub_st is None or not stat.S_ISDIR(sub_st.st_mode):
                continue
            for md in sorted(subdir.glob("*.md"), key=lambda p: p.name):
                md_status, md_st = _inspect_non_symlink_chain(md, anchor=catalog_dir)
                if md_status != "ok" or md_st is None or not stat.S_ISREG(md_st.st_mode):
                    continue
                item = _parse_catalog_item(md, kspec.kind_id)
                if item is None:
                    continue
                items.append(item)
                items_by_id[item.item_id] = item
                norm_id = _norm_identity(item.item_id)
                if norm_id:
                    items_by_norm_id[norm_id] = item

    return _CatalogIndex(
        schema_version=schema_version,
        updated_at=updated_at,
        kinds=tuple(kinds),
        kind_by_id=kind_by_id,
        kind_lookup=kind_lookup,
        domains=tuple(domains),
        domain_by_id=domain_by_id,
        domain_lookup=domain_lookup,
        focus_by_id=focus_by_id,
        focus_lookup=focus_lookup,
        compat_specs=tuple(compat_specs),
        compat_lookup=compat_lookup,
        compat_lookup_by_kind=compat_lookup_by_kind,
        compat_spec_lookup=compat_spec_lookup,
        items=tuple(items),
        items_by_id=items_by_id,
        items_by_norm_id=items_by_norm_id,
    )


def _get_catalog_index(kb_dir: Path | None) -> _CatalogIndex:
    if kb_dir is None or not _is_safe_non_symlink_path(kb_dir):
        return _build_catalog_index(None)
    catalog_dir = kb_dir / _CATALOG_REL
    if not _is_safe_non_symlink_path(catalog_dir, anchor=kb_dir):
        return _build_catalog_index(None)
    resolved = str(catalog_dir.resolve()) if catalog_dir.exists() else str(catalog_dir)
    fp = _catalog_fingerprint(catalog_dir, anchor=kb_dir)
    key = (resolved, fp)
    with _CACHE_LOCK:
        cached = _CATALOG_CACHE.get(key)
        if cached is not None:
            return cached
        index = _build_catalog_index(catalog_dir, anchor=kb_dir)
        stale = [k for k in _CATALOG_CACHE if k[0] == resolved]
        for k in stale:
            _CATALOG_CACHE.pop(k, None)
        if len(_CATALOG_CACHE) >= _MAX_CACHE_ENTRIES:
            _CATALOG_CACHE.pop(next(iter(_CATALOG_CACHE)))
        _CATALOG_CACHE[key] = index
        return index


def _resolve_st_data_root(
    *,
    data_root: Path | None = None,
    session_info=None,
) -> Path | None:
    if data_root is not None:
        candidate = Path(data_root).expanduser()
        return candidate if _is_safe_non_symlink_path(candidate) and candidate.is_dir() else None

    for env_key in ("NORA_ST_DATA_ROOT", "ST_MCP_NATIVE_DATA_ROOT", "NORA_MCP_NATIVE_DATA_ROOT"):
        raw = (os.environ.get(env_key) or "").strip()
        if raw:
            candidate = Path(raw).expanduser()
            return candidate if _is_safe_non_symlink_path(candidate) and candidate.is_dir() else None

    hermes_home = (
        session_info.get("hermes_home")
        if isinstance(session_info, Mapping)
        else None
    ) or os.environ.get("HERMES_HOME")

    home_path: Path | None = None
    if isinstance(hermes_home, str) and hermes_home.strip():
        home_path = Path(hermes_home.strip()).expanduser()
    else:
        plugin_file = Path(__file__).resolve()
        if len(plugin_file.parents) >= 3 and plugin_file.parents[1].name == "plugins":
            inferred_home = plugin_file.parents[2]
            if _is_safe_non_symlink_path(inferred_home) and inferred_home.is_dir():
                cfg_status, cfg_st = _inspect_non_symlink_chain(inferred_home / "config.yaml", anchor=inferred_home)
                inst_status, inst_st = _inspect_non_symlink_chain(inferred_home / "nora-instance.json", anchor=inferred_home)
                state_status, state_st = _inspect_non_symlink_chain(inferred_home / "tavern-state", anchor=inferred_home)
                has_marker = (
                    (cfg_status == "ok" and cfg_st is not None and stat.S_ISREG(cfg_st.st_mode))
                    or (inst_status == "ok" and inst_st is not None and stat.S_ISREG(inst_st.st_mode))
                    or (state_status == "ok" and state_st is not None and stat.S_ISDIR(state_st.st_mode))
                )
                if has_marker:
                    home_path = inferred_home

    if home_path is None or not _is_safe_non_symlink_path(home_path) or not home_path.is_dir():
        return None

    # Tier 1: <home_path>/nora-instance.json
    instance_file = home_path / "nora-instance.json"
    inst_status, inst_st = _inspect_non_symlink_chain(instance_file, anchor=home_path)
    if inst_status == "unsafe":
        return None
    if inst_status == "ok":
        if inst_st is None or not stat.S_ISREG(inst_st.st_mode):
            return None
        try:
            record = json.loads(instance_file.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return None
        if not isinstance(record, dict):
            return None
        raw_data_root = record.get("vanillaDataRoot") or record.get("dataRoot")
        if isinstance(raw_data_root, str) and raw_data_root.strip():
            candidate = Path(raw_data_root.strip()).expanduser()
            return candidate if _is_safe_non_symlink_path(candidate) and candidate.is_dir() else None
        if isinstance(record.get("stateRoot"), str) and record["stateRoot"].strip():
            state_root = Path(record["stateRoot"].strip()).expanduser()
            if not _is_safe_non_symlink_path(state_root) or not state_root.is_dir():
                return None
            candidate = state_root / "vanilla-st"
            return candidate if _is_safe_non_symlink_path(candidate, anchor=state_root) and candidate.is_dir() else None
        if isinstance(record.get("installRoot"), str) and record["installRoot"].strip():
            install_root = Path(record["installRoot"].strip()).expanduser()
            if not _is_safe_non_symlink_path(install_root) or not install_root.is_dir():
                return None
            candidate = install_root / "tavern-state" / "vanilla-st"
            return candidate if _is_safe_non_symlink_path(candidate, anchor=install_root) and candidate.is_dir() else None
        # Valid minimal record with no path keys: fall through to Tier 2 / Tier 3.

    # Tier 2: <home_path>/tavern-state/vanilla-st-mode.json
    mode_file = home_path / "tavern-state" / "vanilla-st-mode.json"
    mode_status, mode_st = _inspect_non_symlink_chain(mode_file, anchor=home_path)
    if mode_status == "unsafe":
        return None
    if mode_status == "ok":
        if mode_st is None or not stat.S_ISREG(mode_st.st_mode):
            return None
        try:
            mode_record = json.loads(mode_file.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            mode_record = None
        if isinstance(mode_record, dict):
            raw_mode_root = mode_record.get("vanillaDataRoot") or mode_record.get("dataRoot")
            if isinstance(raw_mode_root, str) and raw_mode_root.strip():
                candidate = Path(raw_mode_root.strip()).expanduser()
                return candidate if _is_safe_non_symlink_path(candidate) and candidate.is_dir() else None

    # Tier 3: legacy flat /opt/data container fallback <home_path>/tavern-state/vanilla-st/default-user
    fallback_root = home_path / "tavern-state" / "vanilla-st"
    fallback_default_user = fallback_root / "default-user"
    fb_status, fb_st = _inspect_non_symlink_chain(fallback_default_user, anchor=home_path)
    if fb_status == "ok" and fb_st is not None and stat.S_ISDIR(fb_st.st_mode):
        return fallback_root
    return None


def _walk_tavern_helper_nodes_for_mvu(
    items: Any,
    *,
    parent_enabled: bool = True,
    depth: int = 0,
) -> bool:
    if not isinstance(items, list) or depth > 16:
        return False
    for item in items:
        if not isinstance(item, dict):
            continue
        item_type = item.get("type")
        if item_type == "folder":
            folder_self_enabled = (item.get("disabled") is not True) and (item.get("enabled") is not False)
            next_enabled = parent_enabled and folder_self_enabled
            if _walk_tavern_helper_nodes_for_mvu(item.get("scripts"), parent_enabled=next_enabled, depth=depth + 1):
                return True
            if _walk_tavern_helper_nodes_for_mvu(item.get("value"), parent_enabled=next_enabled, depth=depth + 1):
                return True
            continue

        script_obj: dict[str, Any] | None = None
        wrapper_disabled = False
        if item_type == "script" and isinstance(item.get("value"), dict):
            script_obj = item["value"]
            wrapper_disabled = (item.get("disabled") is True) or (item.get("enabled") is False)
        elif item_type == "script" or "content" in item or "enabled" in item or "script" in item:
            script_obj = item
        if script_obj is None:
            continue

        self_enabled = (script_obj.get("disabled") is not True) and (script_obj.get("enabled") is not False)
        if not (parent_enabled and not wrapper_disabled and self_enabled):
            continue

        name = _as_str(script_obj.get("name") or item.get("name") or script_obj.get("scriptName"))
        content = _as_str(script_obj.get("content") or script_obj.get("script"))
        if (content and _MVU_SCRIPT_MATCH_RE.search(content)) or (name and _MVU_SCRIPT_MATCH_RE.search(name)):
            return True
    return False


def _has_enabled_mvu_global_script(ext_settings: Mapping[str, Any], disabled_lower: set[str]) -> bool:
    if "third-party/js-slash-runner" in disabled_lower or "js-slash-runner" in disabled_lower:
        return False
    raw_th = ext_settings.get("tavern_helper")
    if not isinstance(raw_th, dict):
        return False
    th_script = raw_th.get("script")
    if isinstance(th_script, dict):
        enabled_cfg = th_script.get("enabled")
        if enabled_cfg is False:
            return False
        if isinstance(enabled_cfg, dict) and enabled_cfg.get("global") is False:
            return False
        nodes = th_script.get("scripts")
        if isinstance(nodes, list):
            return _walk_tavern_helper_nodes_for_mvu(nodes, parent_enabled=True)
    fallback_nodes = raw_th.get("scripts")
    if isinstance(fallback_nodes, list):
        return _walk_tavern_helper_nodes_for_mvu(fallback_nodes, parent_enabled=True)
    return False


def _probe_mvu_extension_manifest(default_user: Path, segments: tuple[str, ...]) -> bool | None:
    manifest = default_user.joinpath(*segments, "manifest.json")
    status, mst = _inspect_non_symlink_chain(manifest, anchor=default_user)
    if status == "unsafe":
        return None
    if status == "missing":
        return False
    if mst is None or not stat.S_ISREG(mst.st_mode):
        return None
    return True


def _probe_local_mvu_ready(
    *,
    data_root: Path | None = None,
    session_info=None,
) -> bool | None:
    resolved_root = _resolve_st_data_root(data_root=data_root, session_info=session_info)
    if resolved_root is None:
        return None

    default_user = resolved_root / "default-user"
    du_status, du_st = _inspect_non_symlink_chain(default_user, anchor=resolved_root)
    if du_status != "ok" or du_st is None or not stat.S_ISDIR(du_st.st_mode):
        return None

    settings: dict[str, Any] = {}
    settings_path = default_user / "settings.json"
    st_status, sst = _inspect_non_symlink_chain(settings_path, anchor=resolved_root)
    if st_status == "unsafe":
        return None
    if st_status == "ok":
        if sst is None or not stat.S_ISREG(sst.st_mode):
            return None
        try:
            parsed_settings = json.loads(settings_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return None
        if not isinstance(parsed_settings, dict):
            return None
        settings = parsed_settings

    raw_ext_settings = settings.get("extension_settings")
    ext_settings: Mapping[str, Any] = raw_ext_settings if isinstance(raw_ext_settings, dict) else {}
    raw_disabled = ext_settings.get("disabledExtensions")
    disabled_lower = (
        {str(x).strip().lower() for x in raw_disabled if isinstance(x, str)}
        if isinstance(raw_disabled, list)
        else set()
    )

    # Carrier 1 (primary): Enabled global tavern_helper script (JS-Slash-Runner)
    if _has_enabled_mvu_global_script(ext_settings, disabled_lower):
        return True

    # Carrier 2 (real ST 1.20.1 user extension dir, with compat fallback)
    for rel_segments in (
        ("extensions", "MagVarUpdate"),
        ("extensions", "third-party", "MagVarUpdate"),
    ):
        ext_found = _probe_mvu_extension_manifest(default_user, rel_segments)
        if ext_found is None:
            return None
        if ext_found:
            if "third-party/magvarupdate" in disabled_lower or "magvarupdate" in disabled_lower:
                return False
            return True

    return False


def _is_recommendable_active(item: _CatalogItem) -> bool:
    return item.recommendable and item.lifecycle_status != "archived"


def _sort_catalog_items_clean(items: list[_CatalogItem], sort_mode: str) -> list[_CatalogItem]:
    ordered = sorted(items, key=lambda it: it.item_id)
    if sort_mode == "recent":
        ordered.sort(key=lambda it: _QUALITY_BAND_RANK.get(it.quality_band, 9))
        ordered.sort(key=lambda it: it.updated_at or "", reverse=True)
        return ordered
    ordered.sort(key=lambda it: it.updated_at or "", reverse=True)
    ordered.sort(key=lambda it: _QUALITY_BAND_RANK.get(it.quality_band, 9))
    return ordered


def _format_l1_line(item: _CatalogItem, max_tagline: int = 56) -> str:
    alias_preview = f"({'/'.join(item.aliases[:2])})" if item.aliases else ""
    name_part = f"{item.name}{alias_preview}"
    facets: list[str] = []
    if item.content_rating:
        facets.append(item.content_rating)
    if item.origin:
        facets.append(item.origin)
    if item.primary_domain_label:
        facets.append(item.primary_domain_label)
    elif item.target_models:
        facets.append("/".join(item.target_models[:3]))
    elif item.plugin_category:
        facets.append(item.plugin_category)
    facet_str = "·".join(facets) if facets else item.kind
    compat_str = item.compat_label or item.compat
    styles_str = ",".join(item.style_tags[:3]) if item.style_tags else "-"
    tagline = item.l1_tagline
    if len(tagline) > max_tagline:
        tagline = tagline[: max(8, max_tagline - 1)].rstrip() + "…"
    return f"{item.item_id} | {name_part} | {facet_str} | {compat_str} | {styles_str} | {tagline}"


def _build_detail_object(
    item: _CatalogItem,
    *,
    local_mvu_ready: bool | None,
    body_limit: int | None = None,
) -> dict[str, Any]:
    body = item.markdown_body
    if body_limit is not None and len(body) > body_limit:
        cut = max(120, body_limit - 18)
        body = body[:cut].rstrip() + "\n…（已按预算截断）"

    detail: dict[str, Any] = {
        "id": item.item_id,
        "kind": item.kind,
        "name": item.name,
        "aliases": list(item.aliases),
        "creator": item.creator,
        "recommendable": item.recommendable,
        "lifecycleStatus": item.lifecycle_status,
        "positioning": _QUALITY_BAND_POSITIONING.get(item.quality_band, "实测档案"),
        "reviewedVersion": item.reviewed_version,
        "updatedAt": item.updated_at,
        "compat": item.compat,
        "compatLabel": item.compat_label,
        "styleTags": list(item.style_tags),
        "cautionFlags": list(item.caution_flags),
    }
    if item.kind == "card":
        detail["contentRating"] = item.content_rating
        detail["origin"] = item.origin
        if item.ip_source:
            detail["ipSource"] = item.ip_source
        detail["primaryDomainId"] = item.primary_domain_id
        detail["primaryDomainLabel"] = item.primary_domain_label
        detail["domains"] = list(item.domains)
        detail["primaryFocus"] = item.primary_focus
        detail["focuses"] = list(item.focuses)
        detail["requiredExtensions"] = list(item.required_extensions)
        if item.context_load_label:
            detail["contextLoadLabel"] = item.context_load_label
        if item.size_mb is not None:
            detail["sizeMB"] = item.size_mb
        if item.memory_risk_2c2g is not None:
            detail["memoryRisk2c2g"] = item.memory_risk_2c2g
        if item.petals_plaintext_sync is not None:
            detail["petalsPlaintextSync"] = item.petals_plaintext_sync
        if item.mute_petals_status_bar is not None:
            detail["mutePetalsStatusBar"] = item.mute_petals_status_bar
        detail["mvuReadyOnInstance"] = True if item.compat == "out_of_box" else local_mvu_ready
    elif item.kind == "preset":
        detail["targetModels"] = list(item.target_models)
        if item.mvu_compatibility:
            detail["mvuCompatibility"] = item.mvu_compatibility
    elif item.kind == "plugin":
        if item.plugin_category:
            detail["pluginCategory"] = item.plugin_category
        if item.runtime_carrier:
            detail["runtimeCarrier"] = item.runtime_carrier
        if item.git_branch:
            detail["gitBranch"] = item.git_branch
        if item.script_bundle_url:
            detail["scriptBundleUrl"] = item.script_bundle_url

    if item.discord_url:
        detail["discordUrl"] = item.discord_url
    if item.repo_url:
        detail["repoUrl"] = item.repo_url
    if item.community_hint:
        detail["communityHint"] = item.community_hint
    detail["markdownBody"] = body
    return detail


def _serialize_json(payload: Mapping[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _filter_catalog_items(
    index: _CatalogIndex,
    *,
    kind: str,
    content_rating: str | None = None,
    origin: str | None = None,
    domain: str | None = None,
    focus: str | None = None,
    compat: str | None = None,
) -> tuple[list[_CatalogItem], dict[str, Any], list[str]]:
    applied: dict[str, Any] = {"kind": kind}
    errors: list[str] = []

    pool = [it for it in index.items if it.kind == kind and _is_recommendable_active(it)]

    if content_rating:
        cr_norm = content_rating.strip().upper()
        if cr_norm in ("清水", "全年龄"):
            cr_norm = "SFW"
        elif cr_norm in ("成人", "R18"):
            cr_norm = "NSFW"
        applied["contentRating"] = cr_norm
        pool = [it for it in pool if it.content_rating.upper() == cr_norm]

    if origin:
        origin_norm = origin.strip()
        applied["origin"] = origin_norm
        pool = [it for it in pool if it.origin == origin_norm]

    if domain:
        d_key = _norm_taxonomy_key(domain)
        resolved_domain = index.domain_lookup.get(d_key)
        if resolved_domain is None:
            errors.append(
                f"未识别题材 domain={domain!r}，可用题材：{', '.join(f'{d.domain_id}({d.domain})' for d in index.domains)}"
            )
            return [], applied, errors
        applied["domain"] = resolved_domain
        pool = [
            it
            for it in pool
            if resolved_domain in it.domains or it.primary_domain_id == resolved_domain
        ]

    if focus:
        f_key = _norm_taxonomy_key(focus)
        resolved_focus = index.focus_lookup.get(f_key)
        if resolved_focus is None:
            errors.append(f"未识别细分 focus={focus!r}，请先调用 mode='overview' 查看可用侧重点列表。")
            return [], applied, errors
        applied["focus"] = resolved_focus
        pool = [
            it
            for it in pool
            if resolved_focus in it.focuses or it.primary_focus == resolved_focus
        ]

    if compat:
        c_key = _norm_taxonomy_key(compat)
        kind_compat_map = index.compat_lookup_by_kind.get(kind, {})
        resolved_compat = kind_compat_map.get(c_key)
        if resolved_compat is None:
            valid_specs = [c for c in index.compat_specs if not c.kind or c.kind == kind]
            if valid_specs:
                valid_desc = ", ".join(f"{c.compat_id}({c.label})" for c in valid_specs)
                errors.append(
                    f"未识别兼容档 compat={compat!r}（kind={kind!r}），可用兼容档：{valid_desc}"
                )
                return [], applied, errors
            resolved_compat = index.compat_lookup.get(c_key) or compat.strip()
        applied["compat"] = resolved_compat
        pool = [it for it in pool if it.compat == resolved_compat]

    return pool, applied, errors


def _build_overview_response(
    index: _CatalogIndex,
    *,
    kind: str,
    content_rating: str | None,
    origin: str | None,
    domain: str | None,
    focus: str | None,
    compat: str | None,
) -> str:
    kind_counts: dict[str, dict[str, Any]] = {}
    for kspec in index.kinds:
        cnt = sum(1 for it in index.items if it.kind == kspec.kind_id and _is_recommendable_active(it))
        kind_counts[kspec.kind_id] = {"label": kspec.label, "recommendableCount": cnt}

    matched, applied, errors = _filter_catalog_items(
        index,
        kind=kind,
        content_rating=content_rating,
        origin=origin,
        domain=domain,
        focus=focus,
        compat=compat,
    )

    payload: dict[str, Any] = {
        "mode": "overview",
        "appliedFilters": applied,
        "kindCounts": kind_counts,
        "totalRecommendable": len(matched),
        "nextStepHint": "按需调用 st_kb_catalog(mode='browse', ...) 按结构化分面浏览推荐目录，或用 mode='lookup'(nameOrIp=...) 点名核验单品。",
    }
    if errors:
        payload["filterErrors"] = errors

    if kind == "card":
        domain_rows: list[dict[str, Any]] = []
        for dspec in index.domains:
            d_items = [it for it in matched if dspec.domain_id in it.domains or it.primary_domain_id == dspec.domain_id]
            if not d_items and (content_rating or origin or domain or focus or compat):
                continue
            focus_counts: dict[str, int] = {}
            for fspec in dspec.focuses:
                fcnt = sum(1 for it in d_items if fspec.focus_id in it.focuses or it.primary_focus == fspec.focus_id)
                if fcnt > 0:
                    focus_counts[fspec.label] = fcnt
            domain_rows.append(
                {
                    "id": dspec.domain_id,
                    "domain": dspec.domain,
                    "count": len(d_items),
                    "focuses": focus_counts,
                }
            )
        payload["domains"] = domain_rows
    else:
        compat_counts = dict(Counter(it.compat for it in matched if it.compat))
        payload["compatCounts"] = compat_counts
        if kind == "plugin":
            payload["pluginCategoryCounts"] = dict(Counter(it.plugin_category for it in matched if it.plugin_category))
        elif kind == "preset":
            tm: Counter[str] = Counter()
            for it in matched:
                for m in it.target_models:
                    tm[m] += 1
            payload["targetModelCounts"] = dict(tm)

    out = _serialize_json(payload)
    if len(out) <= _MAX_OVERVIEW_CHARS:
        return out

    # Compact focuses if overview ever grows past 3500 chars as catalog expands.
    if "domains" in payload:
        for row in payload["domains"]:
            if isinstance(row.get("focuses"), dict) and len(row["focuses"]) > 3:
                top3 = sorted(row["focuses"].items(), key=lambda kv: (-kv[1], kv[0]))[:3]
                row["focuses"] = dict(top3)
        out = _serialize_json(payload)
    if len(out) > _MAX_OVERVIEW_CHARS and "domains" in payload:
        for row in payload["domains"]:
            row.pop("focuses", None)
        out = _serialize_json(payload)
    return out


def _build_browse_response(
    index: _CatalogIndex,
    *,
    kind: str,
    content_rating: str | None,
    origin: str | None,
    domain: str | None,
    focus: str | None,
    compat: str | None,
    sort_mode: str,
    offset: int,
    limit: int,
    data_root: Path | None,
    session_info=None,
) -> str:
    matched, applied, errors = _filter_catalog_items(
        index,
        kind=kind,
        content_rating=content_rating,
        origin=origin,
        domain=domain,
        focus=focus,
        compat=compat,
    )
    if errors:
        return _serialize_json(
            {
                "mode": "browse",
                "appliedFilters": applied,
                "totalMatched": 0,
                "inlinedDetail": False,
                "catalog": [],
                "filterErrors": errors,
            }
        )

    ordered = _sort_catalog_items_clean(matched, sort_mode)
    total_matched = len(ordered)

    if total_matched == 0:
        return _serialize_json(
            {
                "mode": "browse",
                "appliedFilters": applied,
                "totalMatched": 0,
                "inlinedDetail": False,
                "catalog": [],
                "hint": "当前分面组合下暂无可推荐条目，建议放宽 1 个过滤条件或调用 mode='overview' 查看分布。",
            }
        )

    # Auto-inline L2 details when totalMatched <= 5 and offset == 0
    if total_matched <= _AUTO_INLINE_THRESHOLD and offset == 0:
        needs_mvu_probe = kind == "card" and any(it.compat != "out_of_box" for it in ordered)
        local_mvu = _probe_local_mvu_ready(data_root=data_root, session_info=session_info) if needs_mvu_probe else None
        out = ""
        for attempt_limit in (None, 2200, 1400, 900, 500):
            details = [
                _build_detail_object(it, local_mvu_ready=local_mvu, body_limit=attempt_limit)
                for it in ordered
            ]
            payload = {
                "mode": "browse",
                "appliedFilters": applied,
                "sort": sort_mode,
                "totalMatched": total_matched,
                "inlinedDetail": True,
                "details": details,
                "presentationHint": "请转述为自然游玩体感人话，严禁编造外部链接或透露低调社区真名；仅原样使用工具返回的已核验 discordUrl / repoUrl。",
            }
            out = _serialize_json(payload)
            if len(out) <= _MAX_BROWSE_CHARS:
                return out
        return out  # pragma: no cover

    page_items = ordered[offset : offset + limit]
    focus_breakdown: dict[str, int] = {}
    domain_breakdown: dict[str, int] = {}
    if total_matched > _MAX_BROWSE_LIMIT or (offset + len(page_items) < total_matched):
        fc: Counter[str] = Counter()
        dc: Counter[str] = Counter()
        for it in ordered:
            if it.primary_focus:
                label = index.focus_by_id[it.primary_focus].label if it.primary_focus in index.focus_by_id else it.primary_focus
                fc[label] += 1
            if it.primary_domain_label:
                dc[it.primary_domain_label] += 1
        focus_breakdown = dict(fc.most_common(12))
        if not domain:
            domain_breakdown = dict(dc.most_common(10))

    # Enforce <= 9000 char ceiling cleanly by shrinking tagline or page size if ever needed
    current_items = list(page_items)
    for max_tagline in (56, 36, 20):
        while current_items:
            lines = [_format_l1_line(it, max_tagline=max_tagline) for it in current_items]
            returned = len(current_items)
            has_more = (offset + returned) < total_matched
            payload: dict[str, Any] = {
                "mode": "browse",
                "appliedFilters": applied,
                "sort": sort_mode,
                "totalMatched": total_matched,
                "inlinedDetail": False,
                "offset": offset,
                "limit": limit,
                "returnedCount": returned,
                "hasMore": has_more,
                "nextOffset": (offset + returned) if has_more else None,
                "catalogFormat": "id | 名称(别名) | 分面 | 兼容档 | 风格标签 | 一句话速览",
                "catalog": lines,
                "nextStepHint": "从目录中按玩家口味挑出 2~3 项最贴切的条目，再调用 st_kb_catalog(mode='detail', ids=[...]) 获取完整品鉴正文与已核验原帖链接。",
            }
            if focus_breakdown:
                payload["focusBreakdown"] = focus_breakdown
            if domain_breakdown:
                payload["domainBreakdown"] = domain_breakdown
            out = _serialize_json(payload)
            if len(out) <= _MAX_BROWSE_CHARS:
                return out
            if max_tagline > 20:
                break
            current_items = current_items[:-1]
    return _serialize_json({"mode": "browse", "totalMatched": total_matched, "inlinedDetail": False, "catalog": []})


def _check_taxonomy_redirect(index: _CatalogIndex, raw_query: str) -> dict[str, Any] | None:
    cleaned = _DISCREET_COMMUNITY_QUERY_RE.sub("", raw_query or "").strip()
    tkey = _norm_taxonomy_key(cleaned)
    if not tkey:
        return None
    if tkey in index.kind_lookup:
        target_kind = index.kind_lookup[tkey]
        return {
            "matchedAxis": "kind",
            "matchedLabel": index.kind_by_id[target_kind].label,
            "suggestedCall": {"mode": "browse", "kind": target_kind},
        }
    if tkey in index.domain_lookup:
        target_domain = index.domain_lookup[tkey]
        dspec = index.domain_by_id[target_domain]
        return {
            "matchedAxis": "domain",
            "matchedLabel": f"{dspec.domain_id} {dspec.domain}",
            "suggestedCall": {"mode": "browse", "kind": "card", "domain": target_domain},
        }
    if tkey in index.focus_lookup:
        target_focus = index.focus_lookup[tkey]
        fspec = index.focus_by_id[target_focus]
        return {
            "matchedAxis": "focus",
            "matchedLabel": fspec.label,
            "suggestedCall": {"mode": "browse", "kind": "card", "focus": target_focus},
        }
    if tkey in index.compat_spec_lookup:
        cspec = index.compat_spec_lookup[tkey]
        target_kind = cspec.kind or "card"
        return {
            "matchedAxis": "compat",
            "matchedLabel": cspec.label or cspec.compat_id,
            "suggestedCall": {"mode": "browse", "kind": target_kind, "compat": cspec.compat_id},
        }
    return None


def _strip_kind_suffix(index: _CatalogIndex, norm_q: str) -> tuple[str, str | None] | None:
    if not norm_q:
        return None
    for suffix_key, target_kind in sorted(index.kind_lookup.items(), key=lambda kv: len(kv[0]), reverse=True):
        if not suffix_key or not norm_q.endswith(suffix_key):
            continue
        stem = norm_q[: -len(suffix_key)]
        for demo in _LOOKUP_DEMONSTRATIVE_SUFFIXES:
            if stem.endswith(demo):
                stem = stem[: -len(demo)]
                break
        if len(stem) >= 2:
            return stem, target_kind
    return None


def _build_lookup_response(
    index: _CatalogIndex,
    *,
    name_or_ip: str,
    explicit_kind: str | None,
    data_root: Path | None,
    session_info=None,
) -> str:
    cleaned_raw = _DISCREET_COMMUNITY_QUERY_RE.sub(" ", name_or_ip or "").strip()
    norm_q = _norm_identity(cleaned_raw)
    if not norm_q:
        return _serialize_json(
            {
                "mode": "lookup",
                "status": "not_in_curated_catalog",
                "hint": "未提供有效作品名/别名/IP。请传具体名称点名核验，或改用 mode='browse' 按分面选品。",
            }
        )

    pool = [it for it in index.items if explicit_kind is None or it.kind == explicit_kind]

    # Step 1: Exact normalized identity match (highest priority)
    exact_hits = [it for it in pool if norm_q in it.identity_fields_norm]

    matched_items: list[_CatalogItem]
    if exact_hits:
        matched_items = exact_hits
    else:
        # Step 2: Check taxonomy redirect BEFORE broad substring matching so
        # generic facet/kind words like "修仙", "预设", "插件" guide to browse().
        redirect = _check_taxonomy_redirect(index, cleaned_raw)
        if redirect is not None:
            return _serialize_json(
                {
                    "mode": "lookup",
                    "status": "taxonomy_redirect_hint",
                    "queryEcho": _sanitize_customer_text(cleaned_raw),
                    **redirect,
                    "hint": "这是题材、品类或兼容档分类词而非具体单品名，请改调 suggestedCall 所示的 st_kb_catalog(mode='browse', ...) 获取推荐列表。",
                }
            )

        # Step 3: Full substring OR whitespace multi-token AND on identity fields ONLY
        raw_tokens = [_norm_identity(tok) for tok in re.split(r"\s+", cleaned_raw) if _norm_identity(tok)]
        multi_tokens = [t for t in raw_tokens if len(t) >= 2]
        sub_hits: list[_CatalogItem] = []
        for it in pool:
            if len(norm_q) >= 2 and any(norm_q in nf for nf in it.identity_fields_norm):
                sub_hits.append(it)
            elif any(len(nf) >= 4 and nf in norm_q for nf in it.identity_fields_norm):
                sub_hits.append(it)
            elif len(multi_tokens) >= 2 and all(tok in it.identity_joined_norm for tok in multi_tokens):
                sub_hits.append(it)

        # Step 4: Strip trailing kind/demonstrative suffix (e.g. "龙血插件" -> "龙血", "卿卿这张卡" -> "卿卿")
        if not sub_hits:
            stripped = _strip_kind_suffix(index, norm_q)
            if stripped is not None:
                stem, inferred_kind = stripped
                candidate_pools = (
                    [[it for it in pool if it.kind == inferred_kind], pool]
                    if explicit_kind is None and inferred_kind
                    else [pool]
                )
                for cpool in candidate_pools:
                    stem_exact = [it for it in cpool if stem in it.identity_fields_norm]
                    if stem_exact:
                        sub_hits = stem_exact
                        break
                    stem_sub = [
                        it
                        for it in cpool
                        if any(stem in nf for nf in it.identity_fields_norm)
                        or any(len(nf) >= 4 and nf in stem for nf in it.identity_fields_norm)
                    ]
                    if stem_sub:
                        sub_hits = stem_sub
                        break
        matched_items = sub_hits

    if not matched_items:
        return _serialize_json(
            {
                "mode": "lookup",
                "status": "not_in_curated_catalog",
                "queryEcho": _sanitize_customer_text(cleaned_raw),
                "hint": (
                    "本地已实测图鉴未收录该作品。严禁凭印象编造评语，也严禁转去英文 Chub 盲搜中文社区卡；"
                    "请诚实告知玩家目前未收进实测清单，并邀请其经「发送文件 / 原图」发来原文件，使用 st.card.preflight 现场体检兼容与常驻负荷。"
                ),
            }
        )

    matched_items = _sort_catalog_items_clean(matched_items, "curated")
    rec_matches = [it for it in matched_items if _is_recommendable_active(it)]
    caution_matches = [it for it in matched_items if not _is_recommendable_active(it)]

    needs_mvu_probe = any(it.kind == "card" and it.compat != "out_of_box" for it in matched_items)
    local_mvu = _probe_local_mvu_ready(data_root=data_root, session_info=session_info) if needs_mvu_probe else None

    if rec_matches:
        if len(matched_items) <= _AUTO_INLINE_THRESHOLD:
            details = [_build_detail_object(it, local_mvu_ready=local_mvu) for it in rec_matches]
            payload: dict[str, Any] = {
                "mode": "lookup",
                "status": "exact_match",
                "totalMatched": len(rec_matches),
                "inlinedDetail": True,
                "details": details,
            }
            if caution_matches:
                payload["cautionDetails"] = [_build_detail_object(it, local_mvu_ready=local_mvu) for it in caution_matches]
            return _serialize_json(payload)
        return _serialize_json(
            {
                "mode": "lookup",
                "status": "exact_match",
                "totalMatched": len(rec_matches),
                "inlinedDetail": False,
                "catalog": [_format_l1_line(it) for it in rec_matches[:_MAX_BROWSE_LIMIT]],
                "nextStepHint": "命中多条相关作品，请确认玩家指代后调用 st_kb_catalog(mode='detail', ids=[...]) 查看完整详情。",
            }
        )

    # Caution / archived match only
    caution_details = [_build_detail_object(it, local_mvu_ready=local_mvu) for it in caution_matches[:_MAX_DETAIL_IDS]]
    return _serialize_json(
        {
            "mode": "lookup",
            "status": "caution_match",
            "totalMatched": len(caution_matches),
            "inlinedDetail": True,
            "details": caution_details,
            "hint": "命中实测预警/排雷条目：请温和客观说明真实兼容风险或缺陷并劝退盲目入馆，严禁报出内部评分或代号，并可顺手推荐同题材稳定可玩的替代方案。",
        }
    )


def _build_detail_response(
    index: _CatalogIndex,
    *,
    ids: list[str],
    data_root: Path | None,
    session_info=None,
) -> str:
    cleaned_ids = [str(x).strip() for x in ids if isinstance(x, str) and str(x).strip()]
    truncated = max(0, len(cleaned_ids) - _MAX_DETAIL_IDS)
    selected_ids = cleaned_ids[:_MAX_DETAIL_IDS]

    found: list[_CatalogItem] = []
    not_found: list[str] = []
    seen: set[str] = set()
    for raw_id in selected_ids:
        item = index.items_by_id.get(raw_id) or index.items_by_norm_id.get(_norm_identity(raw_id))
        if item is None:
            not_found.append(raw_id)
        elif item.item_id not in seen:
            seen.add(item.item_id)
            found.append(item)

    needs_mvu_probe = any(it.kind == "card" and it.compat != "out_of_box" for it in found)
    local_mvu = _probe_local_mvu_ready(data_root=data_root, session_info=session_info) if needs_mvu_probe else None

    details = [_build_detail_object(it, local_mvu_ready=local_mvu) for it in found]
    payload: dict[str, Any] = {
        "mode": "detail",
        "totalReturned": len(details),
        "details": details,
        "presentationHint": "请结合品鉴正文用自然人话介绍体验与注意事项；仅原样输出工具返回的已核验 discordUrl / repoUrl，严禁透露低调社区真名或评分黑话。",
    }
    if not_found:
        payload["notFoundIds"] = not_found
    if truncated:
        payload["truncatedIdsCount"] = truncated
    return _serialize_json(payload)


def _coerce_optional_str(value: Any) -> str | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str):
        stripped = value.strip()
        return stripped if stripped else None
    if isinstance(value, (int, float)):
        text = str(value).strip()
        return text if text else None
    return None


def _coerce_id_list(value: Any) -> list[str]:
    if value is None or isinstance(value, bool):
        return []
    if isinstance(value, str):
        stripped = value.strip()
        return [stripped] if stripped else []
    if isinstance(value, (int, float)):
        text = str(value).strip()
        return [text] if text else []
    if isinstance(value, (list, tuple)):
        out: list[str] = []
        for item in value:
            coerced = _coerce_optional_str(item)
            if coerced:
                out.append(coerced)
        return out
    return []


def query_st_kb_catalog(
    *,
    mode: Any = None,
    kind: Any = None,
    contentRating: Any = None,
    origin: Any = None,
    domain: Any = None,
    focus: Any = None,
    compat: Any = None,
    sort: Any = "curated",
    nameOrIp: Any = None,
    ids: Any = None,
    offset: Any = 0,
    limit: Any = _DEFAULT_BROWSE_LIMIT,
    kb_dir: Path | None = None,
    data_root: Path | None = None,
    session_info=None,
) -> str:
    target_kb = kb_dir if kb_dir is not None else _resolve_kb_dir(session_info=session_info)
    index = _get_catalog_index(target_kb)

    norm_mode = _coerce_optional_str(mode)
    norm_kind = _coerce_optional_str(kind)
    norm_content_rating = _coerce_optional_str(contentRating)
    norm_origin = _coerce_optional_str(origin)
    norm_domain = _coerce_optional_str(domain)
    norm_focus = _coerce_optional_str(focus)
    norm_compat = _coerce_optional_str(compat)
    norm_name = _coerce_optional_str(nameOrIp)
    norm_sort = _coerce_optional_str(sort) or "curated"
    norm_ids = _coerce_id_list(ids)

    has_ids = bool(norm_ids)
    has_name = bool(norm_name)
    has_filter = any(
        val is not None
        for val in (norm_kind, norm_content_rating, norm_origin, norm_domain, norm_focus, norm_compat)
    )

    resolved_mode = (norm_mode or "").lower()
    if resolved_mode not in ("overview", "browse", "lookup", "detail"):
        if has_ids:
            resolved_mode = "detail"
        elif has_name:
            resolved_mode = "lookup"
        elif has_filter:
            resolved_mode = "browse"
        else:
            resolved_mode = "overview"

    explicit_kind: str | None = None
    if norm_kind:
        k_norm = _norm_taxonomy_key(norm_kind)
        explicit_kind = index.kind_lookup.get(k_norm)
        if explicit_kind is None:
            valid = ", ".join(k.kind_id for k in index.kinds)
            return _serialize_json(
                {
                    "mode": resolved_mode,
                    "error": f"未识别品类 kind={norm_kind!r}，当前 taxonomy.yaml 支持：{valid}",
                }
            )
    effective_kind = explicit_kind or (index.kinds[0].kind_id if index.kinds else "card")

    if resolved_mode == "detail":
        return _build_detail_response(index, ids=norm_ids, data_root=data_root, session_info=session_info)

    if resolved_mode == "lookup":
        return _build_lookup_response(
            index,
            name_or_ip=norm_name or "",
            explicit_kind=explicit_kind,
            data_root=data_root,
            session_info=session_info,
        )

    if resolved_mode == "overview":
        return _build_overview_response(
            index,
            kind=effective_kind,
            content_rating=norm_content_rating,
            origin=norm_origin,
            domain=norm_domain,
            focus=norm_focus,
            compat=norm_compat,
        )

    # browse
    if isinstance(offset, bool):
        safe_offset = 0
    else:
        try:
            safe_offset = max(0, int(offset))
        except (TypeError, ValueError):
            safe_offset = 0
    if isinstance(limit, bool):
        safe_limit = _DEFAULT_BROWSE_LIMIT
    else:
        try:
            safe_limit = max(1, min(_MAX_BROWSE_LIMIT, int(limit)))
        except (TypeError, ValueError):
            safe_limit = _DEFAULT_BROWSE_LIMIT
    safe_sort = "recent" if norm_sort.lower() == "recent" else "curated"

    return _build_browse_response(
        index,
        kind=effective_kind,
        content_rating=norm_content_rating,
        origin=norm_origin,
        domain=norm_domain,
        focus=norm_focus,
        compat=norm_compat,
        sort_mode=safe_sort,
        offset=safe_offset,
        limit=safe_limit,
        data_root=data_root,
        session_info=session_info,
    )


# ---------------------------------------------------------------------------
# Plugin entrypoints
# ---------------------------------------------------------------------------
def _handle_st_wiki_search(args=None, **kwargs) -> str:
    payload = args if isinstance(args, Mapping) else {}
    return search_st_wiki(
        query=payload.get("query"),
        queries=payload.get("queries"),
        top_k=payload.get("top_k", _DEFAULT_TOP_K),
        doc=payload.get("doc"),
        section=payload.get("section"),
        session_info=kwargs.get("session_info"),
    )


def _handle_st_kb_catalog(args=None, **kwargs) -> str:
    payload = args if isinstance(args, Mapping) else {}
    return query_st_kb_catalog(
        mode=payload.get("mode"),
        kind=payload.get("kind"),
        contentRating=payload.get("contentRating"),
        origin=payload.get("origin"),
        domain=payload.get("domain"),
        focus=payload.get("focus"),
        compat=payload.get("compat"),
        sort=payload.get("sort", "curated"),
        nameOrIp=payload.get("nameOrIp"),
        ids=payload.get("ids"),
        offset=payload.get("offset", 0),
        limit=payload.get("limit", _DEFAULT_BROWSE_LIMIT),
        session_info=kwargs.get("session_info"),
    )


def register(ctx) -> None:
    ctx.register_tool(
        name="st_wiki_search",
        toolset="project",
        schema=_WIKI_TOOL_SCHEMA,
        handler=_handle_st_wiki_search,
        description=_WIKI_TOOL_DESCRIPTION,
    )
    ctx.register_tool(
        name="st_kb_catalog",
        toolset="project",
        schema=_CATALOG_TOOL_SCHEMA,
        handler=_handle_st_kb_catalog,
        description=_CATALOG_TOOL_DESCRIPTION,
    )
