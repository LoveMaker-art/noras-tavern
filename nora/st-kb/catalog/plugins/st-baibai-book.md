---
id: "st-baibai-book"
kind: "plugin"
name: "柏宝书（ST-BaiBai-Book）"
aliases: ["柏宝书", "ST-BaiBai-Book", "BaiBai-Book", "白白书", "分层记忆书"]
creator: "baibai-git"
recommendable: true
lifecycleStatus: "active"
qualityBand: "top_pick"
reviewedVersion: "c0ecedb"
updatedAt: "2026-12-31"
l1Tagline: "轻量多级可逆压缩森林记忆插件，合规提示词克制、时间标签切片去噪与 Swipe 回退极稳"
styleTags: ["分层摘要", "长剧情压缩", "依赖酒馆助手"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "默认写入聊天存档元数据与隐藏楼层，属于侵入式存档改造"]
pluginCategory: "summary_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/baibai-git/ST-BaiBai-Book"
runtimeCarrier: "st_extension"
---

# 柏宝书（ST-BaiBai-Book）

> 以事件溯源叶子增量（extra.bbs_leaf）+ 可逆多级压缩森林（L0→L1→L2→L3+）为核心的轻量长剧情记忆扩展。具备合规友好的 NVWA 归档型核心提示词、时间标签锚定正文去噪、滑动窗口 /hide 真实裁剪、四槽 setExtensionPrompt 注入、leafKeepRecent 防压缩断崖、分块批量补摘+逐楼降级、以及极高水准的预设组装主聊让行与防串门屏蔽；主要不足在于摘要主通道未按 400/429 分流退避、无脱敏降级重试，且默认写入 chat.jsonl/正文旁注具备一定侵入性。

## 亮点与特色
- NVWA 归档型核心提示词：规避高危违禁词、明确保护未成年人与现实安全护栏，同时有效压制成人虚构材料摘要的道德说教拒答
- buildRequestBody 针对 ST 代理 reasoning_effort 白名单静默丢弃走 custom 源 + JSON.stringify 头部/载荷 + tool_choice:'none' 防第三方脚本劫持
- 时间标签锚定切片（clampToTimeTags）：零配置一刀切掉正文前后重前端状态栏、思考链与末尾未选行动菜单
- leafBatchThreshold + leafKeepRecent（12+3）防压缩断崖 + 可逆多层森林 + 分块批量补摘失败降级逐楼

## 避坑与运行注意
- 默认写入 chat.jsonl（is_system / extra.bbs_leaf / 正文旁注 <bbs_items>、<bbs_vars>），不满足零侵入架构要求
- 摘要主通道 sendAndParse 未复用向量模块的 4xx 短路与 429/5xx 退避，也缺乏 HTTP 400 内容风控识别与脱敏降级
- 独立副 API 模式未检查 finish_reason==='length'，也未像预设模式那样兼容假流式 JSON 降级与 reasoning_content 捞取
- 无时间标签的老存档缺少对裸 HTML 状态栏与无标签候选行动菜单的通用去噪能力

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：默认写入聊天存档元数据与隐藏楼层，属于侵入式存档改造

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/baibai-git/ST-BaiBai-Book`
