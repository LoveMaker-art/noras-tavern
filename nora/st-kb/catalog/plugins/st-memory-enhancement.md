---
id: "st-memory-enhancement"
kind: "plugin"
name: "木偶记忆增强表格（st-memory-enhancement）"
aliases: ["木偶表格", "木偶记忆增强表格", "记忆增强表格", "st-memory-enhancement", "木偶插件", "表格记忆"]
creator: "muyoou"
recommendable: true
lifecycleStatus: "active"
qualityBand: "niche_or_flawed"
reviewedVersion: "1943ea7"
updatedAt: "2026-12-31"
l1Tagline: "经典多表格状态与记忆插件，重绑旧表格卡刚需，但默认破限词和去噪存在明显老旧隐患"
styleTags: ["结构化表格", "状态记忆", "依赖酒馆助手"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "内置默认提示词含高危敏感字样且缺少 400 风控熔断，务必替换为温和归档提示词", "独立填表模式下切换 Swipe 存在串线风险，且正文去噪能力较弱"]
pluginCategory: "table_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/muyoou/st-memory-enhancement"
runtimeCarrier: "st_extension"
---

# 木偶记忆增强表格（st-memory-enhancement）

> 基于多张结构化表格与单元格哈希快照（chatMetadata.sheets + piece.hash_sheets）的记忆增强扩展。支持正文随附 <tableEdit> 增量更新、独立分步填表与全量 JSON 重建；但存在高危硬编码破限词、软拒答吞错、400 无熔断多 Key 盲试、前端零去噪、分步模式漏判 dryRun/quiet 及 Swipe 跨槽污染等明显工程缺陷。

## 亮点与特色
- 基于 cellHistory 去重池 + 每楼轻量 hash_sheets 矩阵的快照存储，天然支持删楼与分支不剧透回退
- BASE.getReferencePiece 在最新消息为 AI 时自动回退一层，防止 Swipe 重生成读到同层旧状态
- 增量指令解析采用状态机括号配对 + parseLooseDict 容错 + update/insert/delete(rowIndex降序) 安全执行顺序
- 全量重建取 safeParse 最后一个有效 JSON 数组，一定程度规避了思考链中引用示例数组的干扰

## 避坑与运行注意
- 默认破限模板硬编码包含 Non-Con/CSAM 等极危敏感词，易主动触发合规 API 网关 400 拦截或封号
- 软拒答无 <tableEdit> 时被静默视为 success；HTTP 400 内容审查错误不做熔断，多 Key 模式会盲目重发同一敏感内容
- CHAT_COMPLETION_PROMPT_READY 在分步模式漏判 dryRun 且全路径不检查 quiet 副请求，容易串门污染其他插件或自身副请求
- 送入整理模型的聊天历史几乎未去噪（不剥离 HTML/CSS/思考链/候选菜单），token 浪费且易污染记忆

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：内置默认提示词含高危敏感字样且缺少 400 风控熔断，务必替换为温和归档提示词
- **诺拉兼容提示**：独立填表模式下切换 Swipe 存在串线风险，且正文去噪能力较弱

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/muyoou/st-memory-enhancement`
