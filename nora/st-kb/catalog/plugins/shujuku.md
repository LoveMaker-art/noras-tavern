---
id: "shujuku"
kind: "plugin"
name: "龙血玄黄·数据库（shujuku (TavernDB / ACU)）"
aliases: ["龙血", "龙血数据库", "龙血玄黄", "shujuku", "ACU", "TavernDB", "数据库插件", "shujuku (TavernDB / ACU)", "数据库（shujuku (TavernDB / ACU)）"]
creator: "AlbusKen"
recommendable: true
lifecycleStatus: "active"
qualityBand: "top_pick"
reviewedVersion: "V2"
updatedAt: "2026-12-31"
l1Tagline: "高工程化结构化数据库插件，支持本地 SQLite 混合召回与事件帧回放，重型表格沙盒首选"
styleTags: ["结构化表格", "状态记忆", "依赖酒馆助手"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "导出分享角色卡时注意清理世界书中生成的 ACU 运行态表格条目，避免污染他人开局"]
pluginCategory: "table_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/AlbusKen/shujuku"
runtimeCarrier: "st_extension"
---

# 龙血玄黄·数据库（shujuku (TavernDB / ACU)）

> 工程化程度最高的 SillyTavern 结构化记忆数据库插件。采用原生 JSON 表与 SQLite WASM 双引擎、Event-Sourced V2 楼层帧+Checkpoint 回放、世界书蓝灯投影，并创新实现「上下文工具化传输」防风控通道与零成本本地混合算法召回（五域 BM25F + 实体/概念置信池 + 2-hop 异构图 PPR + RRF/MMR）。

## 亮点与特色
- Context Tool Transport（turn_NNN 函数封装上下文 + emit_complete_response_reply 流式状态机还原），应对严苛内容审核网关极具实战价值
- Event-Sourced V2 Checkpoint + 增量日志回放 + Swipe 正文指纹多候选归档 + 删楼阻塞刷新世界书
- 纯本地混合算法召回（五域 BM25F + 实体/概念置信池 + 2-hop 异构图 PPR + RRF + MMR）零副模型成本
- 五层字符串感知确定性 JSON 清洗管线 + 纠错历史回灌重试（withTableFillRetryHistory_ACU）

## 避坑与运行注意
- 主填表默认去噪规则为空（tableContextExcludeRules: []），重前端卡片和 MVU 块开箱直接灌入副模型
- HTTP 429 在填表任务内未走退避重试反而直接失败，而安全策略导致的空回却盲目重试 3 次（固定 5000ms）
- 在 chat.jsonl 每楼持久化大体积 TavernDB_ACU_* 帧与 Swipe 归档，长对话易导致存档膨胀
- 自动合并纪要因 JSON/SQL 协议分裂彻底废弃，警示合卷管线必须复用统一数据契约

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：导出分享角色卡时注意清理世界书中生成的 ACU 运行态表格条目，避免污染他人开局

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/AlbusKen/shujuku`
