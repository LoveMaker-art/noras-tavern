---
id: "sillytavern-plugin-hcdiary"
kind: "plugin"
name: "LIWE · RAG 记忆引擎（角色日记）（LIWE RAG Memory Engine (HCDiary)）"
aliases: ["HCDiary", "LIWE", "角色日记", "LIWE记忆引擎", "日记记忆", "SillyTavern-Plugin-HCDiary", "LIWE RAG Memory Engine (HCDiary)", "LIWE RAG Memory Engine", "RAG 记忆引擎（角色日记）（LIWE RAG Memory Engine (HCDiary)）"]
creator: "zhaoyichan"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "v2.23.3"
updatedAt: "2026-12-31"
l1Tagline: "主打第一人称角色私密日记与增量剧情档案的综合记忆扩展，兼带向量检索与免 API 标签采集"
styleTags: ["向量检索", "长记忆召回"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "单文件体量较大，开启过多子功能时在手机端需留意内存占用"]
pluginCategory: "rag_vector"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/zhaoyichan/SillyTavern-Plugin-HCDiary"
runtimeCarrier: "st_extension"
---

# LIWE · RAG 记忆引擎（角色日记）（LIWE RAG Memory Engine (HCDiary)）

> 功能极度丰富的单文件巨石扩展（v2.23.3），以「第一人称角色私密日记 + 增量纯文本剧情档案 + 向量检索/Rerank」为核心，辅以无 API 的正文标签采集模式。在核心破限/Prefill、Gemini 3.6 末尾回合归一化、栈配对标签清洗与白名单模式、主额度保护、锚点偏移与错峰延迟上积累了大量实战 FIX；但在软拒答检测、4xx 无差别重试、副请求串门隔离以及改词/Swipe/分支防剧透上存在结构性缺陷。

## 亮点与特色
- Gemini 3.6+ 末尾 Prefill 归一化（index.js:cdNormalizeTrailingTurn）：自动识别直连与中转网关 Gemini 模型并在 assistant Prefill 后追加 user 续写指令防 400
- 栈配对标签解析 + 一键扫描 + 白名单模式 + 跳空层（index.js:cdAngleBlocks/cdScanTagStats/cdFilterByKeep/cdFilteredSceneLines）：支持中文与带属性标签，高效清理重前端
- 主模型额度保护（allowTavernFallback:false）+ 严格裸提示（cdBareOverrides 屏蔽预设/历史并禁 generateQuietPrompt）
- 记忆锚点偏移（memoryOffset）+ 错峰延迟（autoSummaryDelay=20s）+ 积压最老优先回填与冻结游标（FIX16）

## 避坑与运行注意
- 空档案重写兜底漏写 await（index.js:7786 调用 async cdBuildArchivePrompt）导致重试必然报错失效，且 cdBuildArchivePrompt 漏拼 JAILBREAK
- 软拒答无检测，且 parseArchiveJson 默认把无标签开头文本归入「主线」，拒答词或未闭合思考链会直接污染剧情档案
- _cdCallApi 对 400 content_filter / 401 等不可恢复错误机械重试 3 次，且无 429 指数退避与熔断
- CHAT_COMPLETION_PROMPT_READY 仅跳过 dryRun，未隔离其他插件的静默副请求，容易把记忆与仪式注入台串门塞给第三方插件

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：单文件体量较大，开启过多子功能时在手机端需留意内存占用

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/zhaoyichan/SillyTavern-Plugin-HCDiary`
