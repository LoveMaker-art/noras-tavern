"""Zero-dependency Hermes plugin: L1/L2 progressive BM25 search over standalone SillyTavern 1.20.1 Wiki (st-kb)."""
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
_MAX_L2_TOC_CHARS = 1500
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

_ST_KB_REL = Path("st-kb")
_TOOL_DESCRIPTION = (
    "检索 SillyTavern 1.20.1 与诺拉云端酒馆 20 篇权威百科（st-kb）的渐进式知识卡片。"
    "L1 按 query/queries 搜索精准小节原文并附同篇其余小节目录脚标；"
    "L2 传 doc（可选 section）定向查看专篇目录树或指定小节完整原文。"
)
_TOOL_SCHEMA = {
    "name": "st_wiki_search",
    "description": _TOOL_DESCRIPTION,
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

# Broad beginner / overview queries that should return 01-ui.md + README.md overview directly.
_BROAD_OVERVIEW_PATTERNS = (
    re.compile(r"(?:顶上|顶部|上面|顶栏).{0,6}(?:一排|几个|全部|那些|这些).{0,6}(?:图标|按钮).{0,6}(?:干嘛|干什么|是什么|用途|作用|意思)?"),
    re.compile(r"^(?:新手|萌新|新人|第一次|刚开始)?(?:酒馆|界面|功能|菜单|设置)?(?:总览|概览|目录|大全|导航|新手入门|入门指南|怎么用|怎么玩|开始玩|开局|上手|有什么功能|有哪些功能|都有什么功能)$"),
    re.compile(r"^(?:help|overview|guide|menu|icons|ui)$", re.I),
)

# Colloquial player slang -> canonical ST 1.20.1 & Nora cloud terminology expansion table.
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
        ("脚本按钮", "隐藏按钮", "输入框上方按钮", "重新处理变量", "重跑变量", "重试额外模型解析", "修复按钮", "额外模型解析", "关闭thinking", "api方案列表"),
        "酒馆助手 脚本库 button 隐藏按钮 输入框上方 mvu 修复按钮 重新处理变量 重试额外模型解析 额外模型解析 api方案列表 关闭thinking",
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
        (
            "剧情账本", "诺拉剧情账本", "故事账本", "nora-story-ledger", "幽灵窗口",
            "后台整理模型", "后台总结", "后台整理", "副模型", "便宜模型", "换便宜",
            "四基线扩展", "聊太长", "回档剧透", "未解伏笔",
        ),
        "诺拉剧情账本 nora-story-ledger 长剧情 18轮 10轮 8轮 6章 chat.jsonl 后台整理模型 跟随当前酒馆主模型 使用已存连接配置档 自定义独立副模型 对当前这张卡生效 全局开启 重新整理当前聊天 魔法棒 四基线扩展 回退 分支 零悬浮球 让路",
    ),
    (
        ("失忆", "记不住", "忘剧情", "长剧情", "资料库", "向量"),
        "诺拉剧情账本 总结 数据库 向量存储 长剧情 检索",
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
        ("找卡", "导卡", "导入角色", "标签", "文件夹"),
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
    # 0-card empty room, built-in cards, welcome Assistant & sample cards
    (
        ("内置卡", "内置角色卡", "自带角色卡", "自带卡", "没有卡", "没卡", "空馆", "首页是空的", "空的", "无最近聊天", "seraphina", "eldoria"),
        "出厂 0 张内置角色卡 空馆基线 空酒馆 无最近聊天 空白欢迎首页 最近的聊天 seraphina eldoria",
    ),
    (
        ("assistant", "欢迎页助理", "默认助手", "default_assistant", "示例角色", "下载扩展程序和资源"),
        "空白欢迎首页 Assistant 默认占位助手 不是 ClawChat 里的诺拉 default_Assistant.png 欢迎页面助理 示例角色 下载扩展程序和资源 raw.githubusercontent.com",
    ),
    (
        ("顶部状态栏", "双状态栏", "两条状态栏", "两个状态栏", "花瓣状态栏", "行动选项", "默认预设"),
        "AP · Petals Preset Advanced Preset status-bar 顶部状态栏 双状态栏避让 options 行动选项 花瓣预设",
    ),
    # 19-nora-cloud-and-play.md cloud & real-play synonym rules
    (
        ("入口", "星芒", "打不开", "找不到", "首次加载", "转圈", "加载慢", "缓存", "网络加速", "开启魔法", "魔法", "刷新提示", "旧页面", "旧标签", "覆盖", "预热"),
        "酒馆入口 星芒 首次冷加载 缓存 海外云端 开启魔法 网络加速 刷新胶囊 旧标签页 覆盖",
    ),
    (
        ("安全区", "safe-area", "虚拟按键", "三键", "导航栏", "底部遮挡", "输入框遮挡", "垫高", "nora-safe-bottom-override"),
        "手机端 底部安全区 safe-area 虚拟按键 三键导航栏 底部遮挡 nora-safe-bottom-override",
    ),
    (
        ("默认模型", "csp", "平台点数", "扣费", "换模型", "推荐api", "国内api", "硅基", "百炼", "deepseek", "milo", "客服", "反馈群"),
        "云端默认 csp 轻快体验档 双模型 独立 外部api deepseek 硅基流动 阿里云百炼 milo 904830926",
    ),
    (
        ("发原图", "相册压缩", "损坏", "元数据", "小手机", "副api", "立绘不动", "画面静止", "跳时间", "快进", "外链前端"),
        "发送文件 原图 相册压缩 元数据 五载体 小手机 副api 静态立绘 推进时间 快进 外链webapp",
    ),
    (
        (
            "去哪找卡", "哪里找卡", "在哪找", "去哪领", "怎么找卡", "找中文卡",
            "中文卡", "中文角色卡", "找角色卡", "卡站", "类脑", "odysseia", "棱镜", "旅程",
            "小红书", "贴吧", "b站", "闲鱼", "买卡", "卡贩子", "卡包", "chub", "risurealm",
        ),
        "中文玩家主流找卡渠道地图 防坑常识 小红书 B站 百度贴吧 闲鱼 倒卖 打包卡包 答题制 中文酒馆创作社区 严选 原帖直链 curated_cn Prism 棱镜 旅程 Discord 答题进服 Chub RisuRealm 原图 .png .json .charx 904830926",
    ),
    (
        ("同名预设", "自动切预设", "自动切换", "autoselectpreset", "连接档绑预设", "选择一个回应", "选项框", "社区预设"),
        "角色同名预设 autoSelectPreset 连接档 预设留空 模块化社区预设 选择一个回应 选项框",
    ),
    (
        ("一直转圈", "伪流式", "整段蹦出", "function_calling", "dummy", "空回复", "0字", "八股", "凑字数", "cloudflare"),
        "玩卡异常 伪流式 整段蹦出 function_calling dummy 429 401 400 cloudflare 空回复 0字 八股",
    ),
    (
        ("悬浮窗", "悬浮球", "创意工坊", "工坊面板", "未知按钮", "主存档", "书签", "聊天记录没了", "聊天记录不见了", "记录丢失", "记录没了"),
        "未知悬浮窗 工坊面板 三层来源 角色卡层 预设层 全局扩展 角色主存档书签 chat .jsonl 聊天记录 恢复",
    ),
    # 20-advanced-preset-and-petals.md Advanced Preset & Petals v7 synonym rules
    (
        ("花瓣", "花瓣预设", "petals", "ap预设", "ap · petals", "advanced preset", "小苍兰", "freesia", "互斥组", "显式置", "carrier"),
        "advanced preset 花瓣预设 petals freesia carrier 四大互斥组 显式置 false diff.modules",
    ),
    (
        ("复述我的话", "复述我说的话", "重复我的话", "扩写", "续写", "扩写后续写", "防抢话", "抢台词", "抢我台词", "替我说话", "允许抢话"),
        "写作模式 mode-expansion 扩写 mode-continuation 续写 mode-expansion-continuation narrative-boundaries 防抢话 narrative-proactivity",
    ),
    (
        ("张爱玲", "kryos", "kardia", "aisthesis", "antheia", "melos", "eros", "轻小说文风", "冰山理论", "防油腻", "去ai腔", "控制节奏", "推进剧情"),
        "文风 style-kardia style-aisthesis style-antheia style-kryos 张爱玲 style-melos style-eros pacing-control plot-advancement banned-expressions",
    ),
    (
        ("思维签名", "thoughtsignature", "sendthoughtsignature", "assumetoolsupport", "deepseek-tool", "deepseek-prefill", "claude-4-6-5", "claude-5-5-plus", "gemini-aistudio", "gemini-other", "skip-thought", "antifiltering", "原生推理"),
        "推荐配置档 deepseek-tool deepseek-prefill claude-4-6-5 claude-5-5-plus gemini gemini-aistudio gemini-other assumeToolSupport sendThoughtSignature 400",
    ),
    (
        ("五个快捷按钮", "5个快捷按钮", "快捷图标", "一排图标", "羽毛笔", "卷轴", "代写", "@freesia", "元指令", "支线", "故事线", "#if", "#@", "#!", "冻结变量", "freezevariables", "行内批注", "虚线下划线", "小苍兰评论"),
        "输入框 五个快捷图标 @freesia 卷轴 羽毛笔 代写 支线 storylines #if #@ #! freezeVariables 冻结变量 freesia-comments always-reply",
    ),
    (
        ("省token", "省 token", "tokensaving", "事件摘要", "synopsis", "粘性缓存", "我的模组", "usermodules", "插入锚点", "多模型", "multimodel", "字数策略", "叙述视角", "自定义禁词"),
        "tokenSaving 省Token event-synopsis userInput cache 粘性缓存 userModules 我的模组 插入锚点 multiModel 多模型 params lengthMode narrativePerson",
    ),
    (
        ("updatevariable", "jsonpatch", "变量不更新", "票数不更新"),
        "advanced preset 花瓣预设 petals mvu magvarupdate updatevariable jsonpatch plaintext output-structure submit_workflow status-bar options",
    ),
    # ST 1.20.1 new feature synonym rules
    (
        ("三态过滤", "三态", "人设过滤", "马甲过滤", "角色过滤", "标签过滤", "characterfilter", "oneof"),
        "世界书 三态 实体过滤 角色 标签 用户设定 玩家马甲 其中之一 oneOf 必需 required 排除 excluded 单向升级 1.19",
    ),
    (
        (
            "附加参数", "请求头", "请求标头", "include_headers", "include_body", "exclude_body",
            "max_completion_tokens", "openai_token_limit_parameter", "token限制参数", "token 限制参数",
            "custom-connection", "deepseek-flash",
        ),
        "附加参数 全聊天补全来源 include_body exclude_body include_headers 请求标头 计数徽标 Token 限制参数 openai_token_limit_parameter max_tokens max_completion_tokens 命名 Custom 提供商 模型分组 排序 连接配置 custom-connection openrouter-providers",
    ),
    (
        ("启用自定义css", "启用自定义 css", "关掉自定义css", "关闭自定义css", "停用自定义css", "临时关掉自定义", "custom_css_enabled", "/custom-css", "/openrouter-providers"),
        "启用自定义 CSS custom_css_enabled 无损 临时开关 排障 自定义CSS /custom-css /openrouter-providers",
    ),
    (
        ("llamacpp_model", "llama.cpp"),
        "向量存储 向量化源 llama.cpp 专用模型 llamacpp_model embedding",
    ),
    (
        ("claude-fable", "fable", "opus 4.7", "opus 4.8"),
        "花瓣预设 推荐配置档 claude-5-5-plus claude-4-6-5 Claude Fable Opus 4.7 4.8",
    ),
)


@dataclass(frozen=True)
class _SectionCard:
    card_id: str
    filename: str
    section_label: str
    breadcrumb: str
    body: str
    weighted_tf: Mapping[str, float]
    doc_len: float


@dataclass(frozen=True)
class _DocMeta:
    filename: str
    stem: str
    title: str
    intro: str
    cards: tuple[_SectionCard, ...]


@dataclass(frozen=True)
class _WikiIndex:
    cards: tuple[_SectionCard, ...]
    docs: Mapping[str, _DocMeta]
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


def _slice_markdown_file(filename: str, text: str) -> tuple[str, str, list[_SectionCard]]:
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

    doc_title = raw_sections[0][0] if raw_sections else h1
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

        doc_len = sum(weighted.values())
        cards.append(
            _SectionCard(
                card_id=f"{filename}#{idx}",
                filename=filename,
                section_label=section_label,
                breadcrumb=breadcrumb,
                body=body,
                weighted_tf=weighted,
                doc_len=doc_len,
            )
        )
    return doc_title, doc_intro, cards


def _build_index(kb_dir: Path) -> _WikiIndex:
    cards: list[_SectionCard] = []
    docs: dict[str, _DocMeta] = {}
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
            doc_title, doc_intro, doc_cards = _slice_markdown_file(path.name, text)
            cards.extend(doc_cards)
            docs[path.name] = _DocMeta(
                filename=path.name,
                stem=path.stem,
                title=doc_title,
                intro=doc_intro,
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


def _score_cards(index: _WikiIndex, cards: tuple[_SectionCard, ...], query: str) -> list[tuple[float, _SectionCard]]:
    if not cards:
        return []
    term_weights = _expand_query_terms(query)
    if not term_weights:
        return []

    scored: list[tuple[float, _SectionCard]] = []
    avgdl = index.avgdl or 1.0
    for card in cards:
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


def _score_query(index: _WikiIndex, query: str) -> list[tuple[float, _SectionCard]]:
    return _score_cards(index, index.cards, query)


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
    if index.readme_text:
        entries.append(
            (
                "README.md",
                "SillyTavern 1.20.1 与诺拉云端酒馆 20 篇功能百科总目录",
                _extract_readme_module_table(index.readme_text),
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
        if meta.filename.lower() == lower or meta.stem.lower() == stem_target:
            return meta
    for meta in index.docs.values():
        if meta.stem.lower().startswith(stem_target) or stem_target in meta.stem.lower():
            return meta
    return None


def _render_doc_toc(doc_meta: _DocMeta) -> str:
    lines = [f"### st-kb/{doc_meta.filename} | {doc_meta.title}"]
    if doc_meta.intro:
        intro_flat = _clean_markdown_inline(doc_meta.intro)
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
        body = index.readme_text or "README.md 不存在。"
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
    doc: str | None = None,
    section: str | None = None,
    kb_dir: Path | None = None,
    session_info=None,
) -> str:
    target_dir = kb_dir if kb_dir is not None else _resolve_kb_dir(session_info=session_info)
    index = _get_index(target_dir)

    if isinstance(doc, str) and doc.strip():
        return _read_l2_doc(index, doc, section if isinstance(section, str) else None)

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
            "未提供具体关键词，已返回界面顶栏/底栏与 20 篇功能百科总览（按需再查具体小节）：",
        )

    if len(active_queries) == 1 and _is_broad_overview_query(active_queries[0]):
        return _render_fallback(
            index,
            "匹配到宽泛界面/总览提问，已返回顶栏 9 图标、底栏与 20 篇功能百科总览：",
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
            "未命中高置信度专篇小节，已回退返回界面总览与 20 篇功能百科目录供定位：",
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
            "未命中有效专篇小节，已回退返回界面总览与 20 篇功能百科目录：",
        )

    entries = [(c.filename, c.breadcrumb, c.body) for c in selected]
    footer = _build_sibling_footer(index, selected)
    return _format_entries(entries, footer=footer)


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


def register(ctx) -> None:
    ctx.register_tool(
        name="st_wiki_search",
        toolset="project",
        schema=_TOOL_SCHEMA,
        handler=_handle_st_wiki_search,
        description=_TOOL_DESCRIPTION,
    )
