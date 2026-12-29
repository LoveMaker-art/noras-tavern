# ADR 0028: 零侵入诺拉剧情账本 v3、边车幽灵窗口与 `st-mcp` 55 工具控制面演进

日期：2026-12-29
状态：Accepted（演进 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 的 `st-mcp` 工具数边界 `53 -> 55` 与高频内联签名 `12 -> 13`，并补充 [ADR 0025](0025-builtin-petals-preset-and-center-chat-seeding.md) 的受保护预装基线扩展清单 `3 -> 4`）

## 背景

在零魔改官方 SillyTavern `1.20.1` 实测长篇角色扮演（30~200+ 轮）中，玩家与诺拉伴玩同时面临三项结构性痛点：

1. **原版内置 `总结（Summarize）` 与社区前端总结插件均存在明显短板**：原版 `Summarize` 开箱停在已弃用的 `Extras API (deprecated)`、默认英文提示词、无重前端 HTML/MVU 清洗且阻塞模式锁输入框；典型社区前端总结插件强迫主模型在正文吐出专用总结标签（与重前端/花瓣结构冲突）、篡改历史楼层 `is_system=true` 污染 `chat.jsonl`、自建好感度/背包数值状态机与 MVU 双权威冲突，且关页即停、每楼碎调易撞单并发 API `429`。
2. **诺拉伴玩长篇剧情存在上下文窗口断层**：现役 `st.chat.read_recent` 为保证零后台模型调用与输出有界，默认仅读取近期 15~20 轮对话；当剧情推进至数十上百楼后，诺拉在 ClawChat 陪聊时无法看到早已滑出窗口的早期卷章与伏笔。
3. **2C2G 云端容器休眠与单并发通道约束**：后台长剧情整理既不能引入 `setInterval` 常驻轮询破坏云端闲置休眠，也不能在玩家发消息瞬间抢占上游单并发 API 通道，且必须杜绝归档 v2 曾出现的无界账本膨胀崩溃与明文密钥泄露。

## 决策

坚持零修改上游官方 SillyTavern `1.20.1` 源码、零改写磁盘 `chat.jsonl` 与楼层 `is_system`、零正文侵入标签、零悬浮球及零 `setInterval` 轮询，确立 **「服务端增量引擎 + 边车同源桥接 + 官方 `generate_interceptor` 幽灵窗口扩展 + `st-mcp` 正交双工具」** 四层解耦架构：

1. **独立服务端增量账本引擎（`deployment/runtime/nora-ledger/`）与唯一存储真源**：
   - 纯 Node ESM 零外部依赖落地 `index.mjs`、`core.mjs`、`cleaner.mjs`、`forest.mjs`、`model-router.mjs`、`store.mjs`（通过 `tooling/source-layout.json` 投影至 `ops/scripts/nora-ledger/`），唯一存储真源固定在 `<stateRoot>/nora-ledger/`（`config.json`、`0o600` `secrets.json`、`<safe_char>/<safe_chat>.json`），拒绝软链与路径穿越、采用 `tmp + fsync + rename` 原子写与按 `mtimeMs` 懒同步，并显式禁止运行态账本与密钥文件进入发布包（`tooling/release/release-source.mjs`）。
   - **默认参数与有界双层森林**：默认 `enabled: true`、`keepRecentTurns: 10`、`chunkTurns: 8`（满 `>= 18` 轮首次触发）、`l2MergeChunks: 6`（每 6 节 `L1` 归档为 1 节 `L2` 总纲）；单套极简账本固定为 `{ scene_brief(<=120字), facts(<=16条), open_threads(<=12条), resolved_threads(<=6条) }`，由提示词与代码侧确定性裁剪双层收敛，彻底杜绝超限崩溃。
   - **逐楼指纹链防剧透与分支零重算继承**：基于原始 `chat` 每楼 `{ is_user, is_system, name, mes }` 规范化 SHA-256 计算 `floorDigests[0..N]`，每节 `L1` 内嵌 `endFloor`、`prefixSignature` 与 `ledgerSnapshot`。改楼、删楼或切换 Swipe 失配时秒级回退至最长匹配 `L1` 检查点并清零未来剧透；新建分支 `chatId` 扫描同角色目录最长公共 `floorDigests` 零 LLM 调用克隆继承。
   - **重前端清洗、三档路由与前台抢占让路**：`cleaner.mjs` 通用剥离 `<think>/<thinking>`、`<UpdateVariable>/<StatusPlaceHolderImpl>/[mvu_update]/<StatusData>`、围栏代码/JSON 状态块、重前端 HTML/CSS/SVG/script 及花瓣末尾未选行动选项框；`model-router.mjs` 支持 `follow_main`（只读 ST `settings.json` + `secrets.json`，兼容 Chat Completion、`1.20.1` `custom-connection` / 跨分类 `reference` 密钥、`http://api.clawling.io` 升 `https://`，不强关思考且响应剥离 `<think>` 提取 JSON）、`profile` 与 `custom`；`KeyedLock` 单飞，前台生成在途或结束 `<2500ms` 静默避让，新生成进入 `st-edge-proxy.mjs` 瞬间 `<1ms` 触发 `AbortController.abort()` 抢占让路，异常仅记脱敏 `lastError` 且零后台重试定时器。
2. **边车同源环回桥接与第 4 个受保护基线扩展（`nora-story-ledger`）**：
   - `st-edge-proxy.mjs` 仅在 `!bundle.authEnabled` 下挂载 `/__nora_edge/ledger/{context,notify,state,config,rebuild}`（`authEnabled` 返回 `403` `no-store`；所有 `POST` 强制校验同源 `Origin` + `X-Nora-Ledger: 1` + `<= 64 KB`；全路由 `no-store`、排除出 SW `isCacheable` 与 `edge-telemetry` 追踪列表）。
   - 新增第 4 个受保护基线扩展 `app/native-extensions/nora-story-ledger/`（目录与 ID 严禁复用 1.x 已退役 `nora-ledger`；`loading_order: 50`、`auto_update: false`、`generate_interceptor: "noraStoryLedgerInterceptor"`），纳入 `vanilla-st-manifest.json`、首装/升级模板（尊重老用户 `disabledExtensions` 不强开）、回滚白名单、`RESERVED_EXTENSION_NAMES` 与发布包清单。
   - **幽灵窗口（Ghost Window）**：拦截器仅在 `!dryRun` 时以 `300ms` 硬超时请求 `/__nora_edge/ledger/context`，命中时仅在内存 `coreChat` 按完整 `user` 回合边界裁剪已覆盖旧楼（保留 0 楼与最近 `keepRecentTurns` 轮，绝不拆散 `tool_calls -> tool`，保持剩余项 `send_date/is_user/name` 兼容后置 `Advanced Preset` `loading_order: 100`），通过 `setExtensionPrompt("nora_story_ledger", promptBlock, IN_CHAT, keptTailCoreCount, false, SYSTEM)` 注入，并在失配/关闭/超时/`CHAT_CHANGED` 时立即清空防跨卡串台。前端在顶栏「扩展 → 诺拉剧情账本」提供极简追书目录折叠面板与输入框左侧魔法棒快捷展开入口，聊天区零悬浮球。
3. **`st-mcp` 正交控制面演进（`53 -> 55` 工具，高频内联签名 `12 -> 13`）与百科/技能协同**：
   - 新增只读高频内联签名工具 **`st.ledger.read`**（`READ_TOOLS`，首句 `<= 80` 字含 `{characterAvatar?,chatFile?}`，零快照、零 LLM 调用、经 `bounded-fold.ts` 有界折叠并附 `nativeSummarizeConflict`）与受控混合工具 **`st.ledger.manage`**（首句 `<= 80` 字，`action="status"` 只读放行，`set_enabled` / `configure_model` / `rebuild` 写前捕获零密钥滚动快照并推进 `mcp-reload-rev.json`，复用 `$NORA_ACTIVE_API_*` 与 `$NORA_PROFILE_API_*:<id>` 免密绑定并在未授权明文传参时硬拦 `NORA_SENSITIVE_FIELD_DENIED`）；`st.play.snapshot` 单卡回执附轻量 `ledgerSummary`（含 `slowMainModelHint`，在 `follow_main && avgLatencyMs >= 25000` 时置真）。
   - 保持 `nora/st-kb/` 20 篇编号百科与 `nora/AGENTS.md` 精确 15 行（`<= 1,500B`）及 4 个扁平技能不变，在 `11-memory.md`、`18-extensions.md`、`19-nora-cloud-and-play.md`、`nora-st-wiki` 同义词与 `tavern/SKILL.md`（frontmatter `description <= 60` 字）补齐纯事实说明与长篇陪聊规范。

## 备选方案

1. **直接捆绑社区前端总结插件或默认强开原生 `Summarize`**：社区插件普遍向正文注入标签、篡改 `is_system` 并与 MVU 数值系统双权威打架，且服务端诺拉不可读；原生 `Summarize` 默认英文且不清洗重前端 HTML/变量代码、阻塞前台且回档不退记忆，均不满足零侵入与伴玩互通目标。
2. **在 `CHAT_COMPLETION_PROMPT_READY` 而非 `generate_interceptor` 实施裁剪**：经核对上游 ST `1.20.1` 与 `Advanced Preset 1.13.0` 源码，`CHAT_COMPLETION_PROMPT_READY` 处于上下文预算截断之后且会被 MVU 额外模型 `generateRaw` 请求误触发；选用 `loading_order: 50` 的官方 `"generate_interceptor"` 天然隔离 `generateRaw`，且前置裁除死历史还能降低后置 `Advanced Preset` 扫描开销。
3. **将账本读写并入 `st.summarize.manage` 维持 53 工具**：原生 `st.summarize.manage` 与上游 ST `extension_settings.memory` 1:1 强类型水合绑定；强行混入独立存储的零侵入账本既混淆两套状态真源，又会让诺拉每次长篇陪聊多花 1 轮 `tool_describe`。独立 `st.ledger.read` + `st.ledger.manage` 最清晰正交。

## 后果

- **收益**：玩家开箱免配置即可获得长篇防失忆、重前端噪音自动清洗、改楼/开分支零剧透回退与前台发送 `<1ms` 抢占让路，磁盘 `chat.jsonl` 零字节改动且零定时轮询不干扰 2C2G 容器休眠；诺拉通过 `st.ledger.read` 1 跳获得全书卷章与伏笔视野，并能经 `st.ledger.manage` 免密切换副模型或基于真实 `slowMainModelHint` 克制提醒省钱提速。
- **代价与约束**：`st-mcp` 正交工具数由 `53` 演进为 `55`（`read-only` 模式暴露 `45` 工具，高频内联签名 `13` 个），受保护基线扩展由 `3` 增至 `4`；角色秘密知情范围过滤（`secrets.known_by`）、本地零依赖 BM25 原话回捞及面板内手工编辑单条伏笔延期至 Phase 2。
- **验证方式**：`tests/core/nora-story-ledger.test.mjs`、`tests/core/st-edge-proxy.test.mjs`、`nora-mcp/tests/st-story-ledger.test.mjs`、`npm --prefix nora-mcp run test:integration`、`tests/deployment/test_vanilla_st_{template,migration,first_install,release_update}.py`、`tests/deployment/test_nora_st_wiki.py`、`tests/core/{nora-vanilla-st-skill,docs}.test.mjs` 及合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
