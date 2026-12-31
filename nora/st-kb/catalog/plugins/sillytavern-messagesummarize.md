---
id: "sillytavern-messagesummarize"
kind: "plugin"
name: "Qvink 逐楼总结 / Qvink 记忆插件（SillyTavern-MessageSummarize (Qvink Memory)）"
aliases: ["Qvink", "Qvink逐楼总结", "Qvink记忆插件", "逐楼总结", "MessageSummarize", "SillyTavern-MessageSummarize", "SillyTavern-MessageSummarize (Qvink Memory)", "Qvink Memory"]
creator: "qvink"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "e364641"
updatedAt: "2026-12-31"
l1Tagline: "经典的逐楼行内摘要与内存非破坏性裁剪轻量插件，原生支持 Swipe 镜像绑定"
styleTags: ["分层摘要", "长剧情压缩"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "缺少多级合卷机制，数百楼超长存档后摘要总长度仍会持续膨胀"]
pluginCategory: "summary_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/qvink/SillyTavern-MessageSummarize"
runtimeCarrier: "st_extension"
---

# Qvink 逐楼总结 / Qvink 记忆插件（SillyTavern-MessageSummarize (Qvink Memory)）

> 以逐楼（1:1）行内摘要 + generate_interceptor 内存非破坏性裁剪（symbols.ignore）著称的轻量标杆插件。原生支持 Assistant Prefill、动态宏拆分与 Swipe 级镜像绑定，但缺乏多级合卷、软拒答/400/429 容错与熔断，且默认锁死前台发送按钮。

## 亮点与特色
- generate_interceptor + structuredClone + symbols.ignore 实现非破坏性内存上下文裁剪，绝不污染 chat.jsonl 的 is_system
- 原生支持 Assistant Prefill（含 show_prefill 与推理模板拼接）及按宏拆分多角色消息数组
- 摘要随 message.extra 与 swipe_info 绑定，删楼/分支/切 Swipe 天然防剧透且零下标漂移
- 惰性推进裁剪阈值（按新增消息数/摘要数/上下文百分比）以保护 Prompt Cache 命中率

## 避坑与运行注意
- 软拒答零检测，拒绝回复会被直接保存并作为有效记忆注入后续主对话
- SummaryQueue 无 429 退避、无 HTTP 400 识别、无连续失败熔断器，大批量出错会打爆队列
- block_chat 与 auto_summarize_block_generation 默认开启，总结期间锁死前台发送按钮
- generate_interceptor 与 before_message 未过滤 type==='quiet'，易干扰 MVU 等副请求插件

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：缺少多级合卷机制，数百楼超长存档后摘要总长度仍会持续膨胀

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/qvink/SillyTavern-MessageSummarize`
