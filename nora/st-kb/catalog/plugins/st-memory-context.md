---
id: "st-memory-context"
kind: "plugin"
name: "柚月の记忆 / 记忆表格（ST-Memory-Context (Memory-Context / Gaigai)）"
aliases: ["柚月记忆", "柚月の记忆", "柚月表格", "ST-Memory-Context", "Memory-Context", "Gaigai", "记忆表格", "ST-Memory-Context (Memory-Context / Gaigai)"]
creator: "gaigai315"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "df13e32"
updatedAt: "2026-12-31"
l1Tagline: "高人气纯 JS 表格记忆与总结扩展，支持随文填表与副模型追赶双模式，上手门槛较低"
styleTags: ["结构化表格", "状态记忆"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "会硬隐藏已总结旧楼，切换前建议留意聊天存档备份"]
pluginCategory: "table_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/gaigai315/ST-Memory-Context"
runtimeCarrier: "st_extension"
---

# 柚月の记忆 / 记忆表格（ST-Memory-Context (Memory-Context / Gaigai)）

> 经典的高流行度纯 JS 表格记忆插件，支持主回复内嵌 <Memory> 实时填表与独立副模型批量追溯双模式、表格/聊天总结及二次总结优化、已总结旧楼硬隐藏压缩上下文，以及基于外部 Embedding/Rerank API 与全局 window.fetch 劫持的向量记忆召回。

## 亮点与特色
- Gemini 多协议三键安全豁免（safetySettings / safety_settings / gemini_safety_settings）与保留原生 system 角色防长上下文拦截
- 拒绝抽象心理定性与概括性动词、强制事件实体化与前因后果闭环的高质量 Prompt 规范（prompt_manager.js）
- 严格按响应头 Content-Type 判定 SSE vs JSON，兼容假流式反代
- 发送副模型前自动剥离 Base64 内联图片替换为 [图片]，防止请求体膨胀

## 避坑与运行注意
- 内置高风险越狱破限词（含突破现实年龄概念示例），绝对不可照搬
- 全局劫持 window.fetch 且仅靠 window.isSummarizing 放行，会严重串门污染 MVU 等其他插件副请求
- 直接改写 ctx.chat[i].is_system = true 写回 chat.jsonl，破坏原始存档且与分支/回档冲突
- 显式删除 MESSAGE_DELETED 监听 + 仅 10 层纯内存快照（刷新即丢），删楼/开分支剧透严重

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：会硬隐藏已总结旧楼，切换前建议留意聊天存档备份

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/gaigai315/ST-Memory-Context`
