---
id: "memoir"
kind: "plugin"
name: "古法 Memoir 长聊天记忆整理器（Memoir）"
aliases: ["Memoir", "古法Memoir", "古法记忆", "长聊天记忆整理器"]
creator: "Asobi-123"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "v1.5.0"
updatedAt: "2026-12-31"
l1Tagline: "保守稳健的古法分段剧情档案整理器，四段式纯文本归档与合规重试克制，放弃复杂向量折腾"
styleTags: ["分层摘要", "长剧情压缩"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "默认去噪与思考链清洗偏弱，且改词删楼仅标脏不自动回退"]
pluginCategory: "summary_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/Asobi-123/memoir"
runtimeCarrier: "st_extension"
---

# 古法 Memoir 长聊天记忆整理器（Memoir）

> 以极致数据一致性和保守可靠著称的古法分段剧情档案整理器（v1.5.0）。放弃复杂 RAG 与自动重抽，把工程重心放在纯文本四段式档案、温和中性合规补丁+空/风控单次强化重试+本地占位兜底、SHA-256 区间哈希、Web Locks 跨标签页排他锁、服务端读回验证 WAL Journal 与最严谨的 ST 分支公共前缀继承防剧透机制上；但在重前端/思维链去噪、大存档一键连续追赶与 429 限流退避上较为薄弱。

## 亮点与特色
- 温和中性档案兼容补丁 + 精准错误正则 + 仅 1 次强化重试 + 本地占位草稿兜底 + 自动模式软拒答阻断与熔断暂停（content-compatibility-patch.js / summary-draft-service.js / automation-policy.js）
- 分支防剧透黄金标准（branch-memory-service.js）：检测 main_chat + ownerChatKey 立刻熔断注入，比对父子公共前缀与 SHA-256 仅安全继承分叉点之前完整块
- 工业级并发与落盘一致性（automation-host-adapter.js / automation-service.js）：Web Locks 跨标签页排他锁 + 服务端读回校验 + WAL Journal 崩溃恢复与一键撤销
- SHA-256 区间哈希排除 is_system 且自带纯 JS 回退（segment-hash-service.js），兼顾隐藏楼层不误标脏与 HTTP 非安全上下文

## 避坑与运行注意
- 去噪开箱裸奔：summaryFilterFragments 默认为空，indexOf('<tag>') 匹配不了带属性 HTML 标签，不调 getRegexedString，且完全不清洗 AI 输出里的 <think>
- 上百楼老存档无自动连续追赶循环（每次回复仅跑 1 批），且完全缺乏 HTTP 429 限流退避重试
- 软拒答虽能阻断自动采纳，但因非空未触发自带的 EMPTY_RESPONSE_RECOVERY_PATCH_TEXT 二次挽救
- 同聊天内局部改词/删楼仅标脏不自动回退，且不会自动停用已标脏的旧总结注入

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：默认去噪与思考链清洗偏弱，且改词删楼仅标脏不自动回退

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/Asobi-123/memoir`
