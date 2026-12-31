---
id: "vectors-enhanced"
kind: "plugin"
name: "聊天记录超级管理器（vectors-enhanced）"
aliases: ["vectors-enhanced", "聊天记录超级管理器", "向量增强", "超级管理器", "向量插件"]
creator: "RaphllA"
recommendable: true
lifecycleStatus: "active"
qualityBand: "niche_or_flawed"
reviewedVersion: "72d75b7"
updatedAt: "2026-12-31"
l1Tagline: "聊天记录向量召回与自动总结组合扩展，适合自备 Embedding 接口精准回捞的老手"
styleTags: ["向量检索", "长记忆召回"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "内置总结破限模板风格激进，建议自定义温和归档提示词并自备稳定 Embedding 接口"]
pluginCategory: "rag_vector"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/RaphllA/vectors-enhanced"
runtimeCarrier: "st_extension"
---

# 聊天记录超级管理器（vectors-enhanced）

> 向量化+Rerank检索与自动剧情总结双子系统组合插件。检索端通过 ST /api/vector 管线与外部 Rerank 注入 3_vectors 槽位；总结端通过硬编码藏文+官能破限与 Assistant Prefill 生成纯文本总结写入聊天绑定世界书，并可选直接修改 chat[i].is_system=true 隐藏楼层。工程防护薄弱：无软拒答/400拦截处理、无熔断、无 getRegexedString、quiet 副请求存在槽位泄漏、无老存档分批与改删回退机制。

## 亮点与特色
- 向量入库支持可选 TPM 批次冷却倒计时（delayWithCountdown）与中途失败/中断后的部分保存确认（index.js:1554-1748）
- extractTagContent 提供清晰的三阶段规则管线，兼容 <tag> 与 {tag|...} 嵌套花括号标签语法（src/utils/tagExtractor.js:10-232）
- RerankService 在外部重排接口失败时自动清理脏分数并降级回原始向量相似度排序（src/services/rerank/RerankService.js:75-88）

## 避坑与运行注意
- setCustomApiKey 直接 POST /api/secrets/write 覆写 ST 全局 api_key_custom，污染宿主配置（src/core/memory/MemoryService.js:228-235）
- rearrangeChat 在 type==='quiet' 时于 setExtensionPrompt 清空之前提前 return，导致 3_vectors 注入串门泄漏给 MVU 等副请求（index.js:2484-2498）
- isValidSummaryResponse 仅拦截 <50 字或含 HTTP 错误词的短文本，performAutoSummarize 甚至仅查 length<2 就推进指针并隐藏楼层，软拒答直接写进世界书并隐藏原对话（src/ui/components/MemoryUI.js:806-840,1726-1759）
- 直接改写 chat[i].is_system=true 落盘且无归属标记，删楼/Swipe/分支无回退机制，分支共享世界书导致永久剧透（src/ui/components/MemoryUI.js:1828-1848）

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：内置总结破限模板风格激进，建议自定义温和归档提示词并自备稳定 Embedding 接口

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/RaphllA/vectors-enhanced`
