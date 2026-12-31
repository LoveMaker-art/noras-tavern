---
id: "anima-memory-system"
kind: "plugin"
name: "Anima 记忆插件（Anima-Memory-System）"
aliases: ["Anima", "Anima记忆插件", "Anima-Memory-System", "anima-rag"]
creator: "Ellinav"
recommendable: false
lifecycleStatus: "caution"
qualityBand: "avoid"
reviewedVersion: "d92dfc4"
updatedAt: "2026-12-31"
l1Tagline: "前后端分离的跨窗向量与状态记忆插件，强依赖 ST 服务端 Node 插件，云端无法完整运行"
styleTags: ["向量检索", "长记忆召回", "依赖酒馆助手"]
cautionFlags: ["强依赖独立 ST 服务端 Node.js 插件（/api/plugins/anima-rag/*），诺拉云端默认关闭服务端插件故无法完整运行", "缺少删楼与改词防剧透回退机制，且默认去噪规则为空"]
pluginCategory: "rag_vector"
compat: "needs_server_plugin_unsupported"
compatLabel: "依赖 ST 服务端 Node 插件（云端安全默认关闭，不建议安装）"
repoUrl: "https://github.com/Ellinav/Anima-Memory-System"
runtimeCarrier: "st_extension"
---

# Anima 记忆插件（Anima-Memory-System）

> 前后端分离的综合记忆与状态插件：利用官方 generate_interceptor 实现跨窗向量+BM25 双轨分布式策略召回（重要/状态/周期/节日/多样性+Echo），配合自动分批总结归档至聊天世界书与隐藏旧楼，并内置基于楼层变量 + Zod 幅值/边界校验 + GC 校准的增量状态系统。

## 亮点与特色
- 官方 generate_interceptor 白名单过滤 quiet 副请求 + 发模结束立即清空世界书容器条目，架构干净无 fetch 劫持串门
- 交互完整性守卫：总结截止楼遇到刚生成的末楼 AI 时主动挂起等待下一条 User 发言确认，极大减少 Swipe 冲突
- 主回复完整性防线 checkReplyIntegrity，先核验主模型是否截断再决定是否触发副模型更新账本
- status_zod.js 提供类型宽容转换 + 单轮变化幅值限制（maxDelta）+ 区间 clamp 自动修正，防 LLM 数值幻觉

## 避坑与运行注意
- 总结解析不到 JSON 时直接走纯文本兜底写入世界书并隐藏原楼层，会把软拒答/报错/思考链污染进长期记忆
- 全仓未监听 MESSAGE_DELETED，message_edited 仅打日志占位，删楼与历史分支会导致总结/向量库持续召回未来剧透
- LLM 请求零重试、零 429 指数退避，且完全无 JSON 语法修复，上百楼追赶稳定性脆弱
- 默认正则去噪规则为空，重前端/思考链/未选行动菜单在用户手动配置前直接污染总结与检索词

- **诺拉兼容提示**：强依赖独立 ST 服务端 Node.js 插件（/api/plugins/anima-rag/*），诺拉云端默认关闭服务端插件故无法完整运行
- **诺拉兼容提示**：缺少删楼与改词防剧透回退机制，且默认去噪规则为空

## 诺拉入馆与调优建议
- **云端安全边界劝退**：本插件核心检索强依赖独立的 SillyTavern Node.js 服务端插件，而诺拉云端实例出于安全与稳定红线默认锁定 `enableServerPlugins=false`，无法完整运行；长剧情记忆建议直接使用诺拉预装免配置的 `nora-story-ledger`（诺拉剧情账本）。
- **官方开源仓库**：`https://github.com/Ellinav/Anima-Memory-System`
