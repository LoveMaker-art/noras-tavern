---
id: "st-myriadknots"
kind: "plugin"
name: "千千结（ST-MyriadKnots）"
aliases: ["千千结", "ST-MyriadKnots", "MyriadKnots", "qqj", "知识图谱记忆"]
creator: "atonal519"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "4366bd9"
updatedAt: "2026-12-31"
l1Tagline: "基于知识图谱的大型线性成长记忆系统，覆盖人物关系、事件图与空间地图，适合超长线跑团"
styleTags: ["向量检索", "长记忆召回"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "配置与模型开销相对偏重，自动隐藏旧楼会修改聊天记录状态，且部分审核拦截可能触发冗余重试"]
pluginCategory: "rag_vector"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/atonal519/ST-MyriadKnots"
runtimeCarrier: "st_extension"
---

# 千千结（ST-MyriadKnots）

> 基于内容寻址知识图谱的超大型线性成长记忆系统（Foundation 基座 + Extractor + CSE 双丝网人物状态 + 千事事件图 + 千窗空间地图 + 时间推演 + 向量/LLM 混合召回）。在改词/删楼/Swipe/分支全场景防剧透回退、零宿主正则依赖的通用 AST 标签/HTML 清洗、高楼 10 楼聚合追赶与有界 JSON 符号修复上处于领先地位；但在核心安全链路存在显著短板——缺少主干软拒答与 400 content_filter 分类拦截，导致拒答被误判为 JSON 格式错误而白白重试。

## 亮点与特色
- 三层楼层绑定（锚点+坐标+双 SHA-256 指纹）配合全量事件监听（含 MESSAGE_EDITED）与 projectFoundationPrefix，实现改词/删楼/Swipe/分支全场景零剧透回退（src/v3/floor-binding.js:38-157, src/v3/foundation-runtime.js:1340-1445）
- 零宿主正则依赖的通用 AST 标签/HTML 清洗器（shared-body-wrappers.js），默认丢弃所有未知闭合 XML 块并自动清洗重前端 HTML/CSS 与 <script>/<style>（src/shared-body-wrappers.js:46-141）
- qqj_v3_recall_interceptor 先 clearSlot 再校验 SUPPORTED_TYPES，彻底杜绝 quiet/impersonate 副请求槽位泄漏（src/v3/recall-runtime.js:1947,1985）
- 百楼老存档支持 10 楼高楼聚合压缩 + 提取/CSE 异步流水线 + 512+ 长表 yieldToHost 防假死（src/v3/memory-runtime.js:4555-4763, src/v3/record-batches.js:1-23）

## 避坑与运行注意
- 主干传输层与提取器缺少软拒答检测和 finish_reason=content_filter 拦截，软拒答和空审核返回会被当成格式错误在 transportBudget 内白白重试 3 次，且 400 审核错误被掩盖为“上游错误详情已隐藏”（src/compact-api-client.js:70-112,179-185,603）
- 未调用 ST getRegexedString(promptOnly) 且无未标记行动菜单启发式清洗，未包 XML 标签的纯文本末尾选项卡或 Markdown 状态栏会残留在正文里（src/shared-body-wrappers.js:126-141）
- 上下文缩减仍通过 /hide 命令持久化修改 chat.jsonl（is_system=true），虽有归属标记与覆盖校验但不如内存态裁剪无侵入（src/v3/auto-hide.js:138-149）
- stripLeadingJsonThought 仅剥离响应开头的 <think>/<reasoning>，未兼容 <thinking> 及模板预填导致的孤立 </think> 前缀（src/compact-api-client.js:260-266）

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：配置与模型开销相对偏重，自动隐藏旧楼会修改聊天记录状态，且部分审核拦截可能触发冗余重试

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/atonal519/ST-MyriadKnots`
