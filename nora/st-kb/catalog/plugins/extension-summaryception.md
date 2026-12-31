---
id: "extension-summaryception"
kind: "plugin"
name: "盗梦空间式多层递归总结 / 嵌套总结（Extension-Summaryception (Summaryception)）"
aliases: ["Summaryception", "盗梦空间总结", "嵌套总结", "多层递归总结", "Extension-Summaryception", "Extension-Summaryception (Summaryception)"]
creator: "Lodactio"
recommendable: true
lifecycleStatus: "active"
qualityBand: "top_pick"
reviewedVersion: "v5.5"
updatedAt: "2026-12-31"
l1Tagline: "轻量级多层递归金字塔摘要标杆，支持删楼/改词/分支全自动自愈与缓存友好触发"
styleTags: ["分层摘要", "长剧情压缩"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开"]
pluginCategory: "summary_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/Lodactio/Extension-Summaryception"
runtimeCarrier: "st_extension"
---

# 盗梦空间式多层递归总结 / 嵌套总结（Extension-Summaryception (Summaryception)）

> 多层递归金字塔摘要标杆插件：以轻量 5.5k 行实现完整谱系归档 DAG、删楼/改词/Swipe/分支全自动自愈、Cache Maximizer 真实上下文预测触发、OpenAI 真 SSE 流式与活动超时看门狗、7 方言全态思考链清洗、ST promptOnly 正则去噪及 429 指数退避 + 连续失败熔断；主要短板集中在核心题材安全防拒答（无破限、无 Prefill、无软拒答拦截）。

## 亮点与特色
- Cache Maximizer 真实上下文 Token 预测（对接 ST 分词端点 + 追踪 WI/AN 非预期增长 promptGrowth），最大化 Prompt Cache 命中
- Snippet Lineage DAG（store.archive）让多层合卷可逆：支持删楼平移、改词/Swipe 指纹自愈、开分支自动解包回滚与自底向上递归重建
- OpenAI 通道真 SSE 流式 + onActivity 活动看门狗超时，彻底解决思考模型超时与 4096 非流式截断
- 7 方言全态思维链清洗（完整块 / 缺失开标签 / 截断未闭合块），严格先删思考块再跑自定义 stripPatterns

## 避坑与运行注意
- 零内置破限、零 Assistant Prefill、零软拒答检测，模型软拒答会被当摘要落库并隐藏原消息
- sendViaProfile 对 HTTP 400 误标 retryable=true，会盲目指数退避重试 5 次
- cleanSummarizerOutput 清洗思考链后变空抛出普通 Error，被 isRetryableError 误判为不可重试（与注释相反）
- summaryceptionGenerateInterceptor 未过滤 type==='quiet'，可能波及 MVU 等静默副请求

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/Lodactio/Extension-Summaryception`
