---
id: "ne-memory"
kind: "plugin"
name: "NE 叙事引擎（NE Memory Engine）"
aliases: ["NE记忆", "NE叙事引擎", "NE-Memory", "NE Memory Engine"]
creator: "Melody-0321"
recommendable: true
lifecycleStatus: "active"
qualityBand: "niche_or_flawed"
reviewedVersion: "v8.2.0"
updatedAt: "2026-12-31"
l1Tagline: "模块化叙事记忆与状态表双轨引擎，维护三层记忆与状态表，但风控与分支隔离仍有短板"
styleTags: ["结构化表格", "状态记忆", "依赖酒馆助手"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "遇到 400 内容风控时可能触发多通道回退扣费，且从历史楼层开分支时状态隔离不完整"]
pluginCategory: "table_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/Melody-0321/NE-Memory"
runtimeCarrier: "st_extension"
gitBranch: "test"
---

# NE 叙事引擎（NE Memory Engine）

> 模块化极强的双分发叙事记忆与状态引擎（v8.2.0）。采用副 LLM 维护 STM→LTM→Meta-LTM 三层记忆与结构化状态表，创新性实现 ST 服务端代理转发副 API、三轨独立 Promise 队列、反悔终态二段消解、Swipe/Regenerate 防剧透只读注入视图与原文级回溯（access 工具 + 预取）；但在核心敏感题材安全防线、429 限流退避、重前端/菜单清洗及分支状态隔离上存在明显盲区。

## 亮点与特色
- Swipe/Regenerate 防剧透只读注入视图（injection.js:buildInjectionView）：生成前零写入软过滤目标楼层记忆并折叠 state 到前序 seq，根治旧变体反哺剧透
- 借壳 ST 服务端路由 /api/backends/chat-completions/generate 转发副 API（llm.js:stBackendFetch）：零 CORS、不写 secrets、不抢前台锁
- 三轨独立 Promise 串行队列（pipeline-guard.js）+ 批间让出与断点续跑历史补全（history-processor.js），批量回填自动跳过二段消解降本 50%
- STM 反转终态二段消解引擎（stm-resolver.js）：K=2 批量 + 强制逐字 evidence 约束防幻觉改写

## 避坑与运行注意
- 无任何核心安全破限/脱敏降级，且 callMemoryLLM 在 400 content_filter 时无差别回退主 API 与 generateQuiet，存在多通道连环扣费风险
- shouldRetry 将 HTTP 429 与 4xx 一刀切判为不重试，缺乏 429 指数退避，大存档追赶易频繁触发限流失败
- safeJsonParse 的 Stage 5 截断修复被包裹在 if(balanced) 中成为死代码，且 stripThinking 漏剥 <think>
- applyDialogWindowIgnore 与 trimDialogRounds 未过滤 quiet/dryRun 副请求，易误裁同台插件请求

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：遇到 400 内容风控时可能触发多通道回退扣费，且从历史楼层开分支时状态隔离不完整

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：本仓库的 SillyTavern 扩展版（含 `manifest.json`）位于上游 `test` 分支（默认 `main` 分支不含扩展清单）；确认需要后可直接让诺拉走后台异步安装（自动按 `test` 分支拉取，默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/Melody-0321/NE-Memory`
