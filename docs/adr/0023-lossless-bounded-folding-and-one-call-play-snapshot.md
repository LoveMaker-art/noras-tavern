# ADR 0023: 通用无损体积折叠、去 CSS 富文本提纯、一步四层导玩快照与快慢反馈双轨

日期：2026-12-22
状态：Accepted

## 背景

在实测机真实社区重卡与复杂重预设回放中（如含 `14KB` HTML/万字 `<style>` 导航页 + 15 个备用开场 + 47 条世界书与 `92KB` `originalData` 的卡片、含 `215KB` `originalData` 与 jsDelivr 外部全屏界面的卡片，以及 `724KB` 带 `SPreset`/`tavern_helper` 脚本的社区重预设），导卡后询问“怎么开局 / 为什么没有正文 / 有什么开关”暴露出四类跨层根因：

1. **旁路巨型字段触发 `>50KB` 宿主溢出落盘**：`st.worldbook.inspect` 仅裁剪 `entries`，未折叠同级 `originalData`，单条 `uid` 精确读取仍返回 `128KB ~ 219KB` 撞穿宿主 `50KB` 上限写入 `/opt/data/cache/spillover/`，迫使 Agent 连开多次 `terminal` Python 解析临时文件。
2. **HTML/CSS 遮挡核心文字、浅层列表假 `0` 与外网反编译**：`/api/characters/all` 浅层返回导致 `st.character.list` 将 15 个备用开场误报为 `0`、`firstMesPreview` 误报为空；`st.character.inspect` 截断前 800 字全落在 `<style>` CSS 变量内迫使二次拉取 46KB 源码；遇到外部 CDN 全屏前端卡片时，Agent 误用 `web_extract` 爬取远程 JS 并写 Python 反编译，同时翻遍世界书剧透了面向 AI 的幕后隐藏真相。
3. **聊天运行态与重预设扩展失明**：`st.chat.read_recent` 丢弃消息楼层 `extra` 与第三方预设状态，无法一眼看穿空正文/`dummy` 占位、未渲染自定义 XML 标签与模式冲突；`st.preset.inspect` 默认倒出 `37,000+` 字全量提示词触发中途上下文压缩冻结，却截断了 `extensions` 内嵌脚本。
4. **多轮串行拼图与同步重施工导致 `65s ~ 389s` 死寂超时**：单次导玩与四层排障需串行调用 6 轮以上不同只读工具且无中间反馈，而定制多条美化正则并逐条 `dry_run` 试跑在主会话同步阻塞近 6 分钟。

## 决策

延续 [ADR 0017](0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)、[ADR 0021](0021-background-heavy-delegation-and-typed-st-settings.md) 与 [ADR 0022](0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md)，在 `st-mcp` 与 `nora/` 之间建立“通用无损折叠底座 + 一步四层快照 + 原生快慢双轨”架构：

1. **抽离纯函数通用数据清洗与折叠深模块 `nora-mcp/src/st/bounded-fold.ts`**：
   - **脱敏后无损键保留与 `<= 12,000` 字符递归体积折叠**：所有只读检查出口先经 `stripSensitiveFields`/`redactSecrets` 脱敏，再按子树体积从大到小自动将非焦点大节点折叠为 `{ folded: true, type, totalChars, preview, path }`（默认预算 `12,000` 字符，安全有界上限 `24,000` 字符，`full: true` 除外），保留未知业务键名而不手工维护删字段白名单，物理消灭 `>50KB` 宿主溢出文件；
   - **线性无回溯可见文本提纯**：以线性扫描剥离 `<style>`/`<script>`/`<noscript>`/`<template>` 与 HTML 标签（严防 ReDoS），产出纯可见文字 `visibleText`、界面形态标记 `uiKind`（`"plain"` | `"inline-html"` | `"external-webapp"`）与 `externalUrls`；
   - **内存只读安全 `jsonPath` 点读**：仅在已脱敏内存对象上寻址，硬拒 `__proto__`/`constructor`/`prototype` 等原型链污染键，路径不存在时抛出 `NORA_JSON_PATH_NOT_FOUND` 并返回顶层可用键提示；
   - **轻量本地 PNG 元数据水合**：`st.character.list` 以有界并发（`<= 8`）扫描本地 PNG `tEXt`/`zTXt`/`iTXt` 块，补齐浅层 `/api/characters/all` 缺失的 `alternateGreetingCount` 与去 CSS `firstMesPreview`。
2. **升级既有只读面并新增第 96 个工具 `st.play.snapshot`（12 域 96 工具）**：
   - `st.worldbook.{inspect,entries}` 默认折叠 `data.originalData` 等巨型同级字段并支持 `jsonPath`；`st.character.inspect` 增量返回去 CSS `visibleTextSummary`/`uiKind`/`externalUrls` 与 `jsonPath`；
   - `st.chat.read_recent` 保留首行 `chatMetadata` 折叠摘要与每条消息的有界脱敏 `runtimeMeta`（`isEmptyText`、`isPlaceholderLike`、`unrenderedTags`、`swipeId`/`swipeCount`、`model`/`api`、`hasReasoning`/`reasoningChars`/`reasoningPreview` 及第三方扩展 `customExtra`）；
   - `st.preset.inspect` 与 `st.config.inspect` 默认 L1 收敛至 `<= 12,000` 字符，返回核心采样/上下文/`function_calling`/后处理开关、未填占位告警、紧凑 `promptDirectory` 与通用 `extensionsSummary`（覆盖 `tavern_helper.scripts`、`regex_scripts` 与 `SPreset` 等任意扩展），并新增 `extensionKey`、`scriptName`、`query`、`jsonPath` 四类 L2 点读；同时修复 `buildOpenAiPresetOaiPatch`（目标预设未声明 `extensions`/`function_calling`/`custom_prompt_post_processing`/`assistant_prefill`/`assistant_impersonation`/`continue_prefill` 时显式重置为 `{}`/`false`/`""`，杜绝重脚本预设残留 `SPreset` 跨预设串染）并为 `st.preset.save` 新增可选 `basePresetName`（`"Default"` 产出零扩展 12 块干净底板并保留较大上下文/回复上限；指定已装预设名则从磁盘干净克隆并在 `openai` 下原子继承 `preset_allowed_regex.openai` 与 `tavern_helper.script.{enabled,popuped}.presets` 白名单）；
   - 新增只读工具 `st.play.snapshot`（注册于 `READ_TOOLS`、`server.ts`、`nora.control_map`、`nora.config_locations`）：自动锁定目标角色（`avatar` → 最新活跃聊天 → 最新导入卡，附 `recentCandidates`），在 `<150ms`、`<= 12,000` 字符内一次返回卡面开局区（完整 `creatorNotes <= 2,000` 字、去 CSS `firstGreeting <= 2,400` 字、最多 20 页 `alternateGreetings` 页码与可见首句）、组件就绪区（`runtimeReadiness` + 正则/脚本清单 + `externalUrls`）、世界书防剧透目录区（全条目 `{ uid, title, triggerMode, enabled, keysPreview }` 剥除冗余 HTML 注释块 + 仅已启用常驻基础规则预览，默认不展开 `constant: false` 触发剧情正文）及当前牌局连接预设区（最新 2 条聊天含 `runtimeMeta` + 连接模型 + 生效预设摘要）。
3. **`nora/` 一步导玩防剧透、末尾回声解绑与首跳必发无图标接话（零改 ClawChat 显示配置）**：
   - 不篡改 ClawChat 官方受管的 `output_visibility: normal`（`hermes_context_hygiene.py` 保持零改动），直接利用其默认开启的 `interim_assistant_messages: true`，并同步更新 `nora/plugins/nora-voice-echo/__init__.py`（保持 `<= 120` 字与实时 `SOUL.md` 称呼提取，解除“无论闲聊还是办正事都先给结论”对首跳接话的压制，改为“凡需调工具查改先顺手接一句无状态图标短话，办完或闲聊先给结论、追问再展开”）；
   - `nora/AGENTS.md`（严守 `<= 30` 行 / `<= 2,200` 字 / 零 `st-kb` 文件名 / 零具体 `st.*` 工具名）与 `tavern` 技能收口为硬约束：凡需调工具查酒馆导玩、排报错或改预设/世界书/设置（含首步先调 `skill_view`/`tool_describe`/`st_wiki_search`），本轮第 1 次发起工具调用同轮必须先附 1 句无状态图标（严禁 `⏳`/`🔄`/`⚠`/`ℹ` 前缀，每轮限开头 1 句，纯闲聊或仅末尾记 `memory` 不发）自然接话气泡；导玩与站内排障首轮直调 `st.play.snapshot`（最多 1 次 L2 点读，1~2 轮早停收敛）；新建干净预设替代报错重预设必传 `basePresetName: "Default"`，社区预设另存微调传 `basePresetName: "<原预设名>"`；严禁导玩剧透幕后隐藏真相、严禁用 `web_extract`/`curl` 反编译外部 CDN 前端代码、严禁用 `terminal` Python/Shell 解析酒馆数据或 `cache/spillover`/`cache/web`；确认后的多条美化正则定制编写与 `dry_run` 试跑纳入 `<= 400` 字单层 `delegate_task` 后台异步交办（单条现成正则开关仍由主会话直调）。

## 备选方案

1. **在各工具手工 `delete originalData` 并硬编码识别 `SPreset` / `catgod_oracle`**：
   - 未采用原因：属于被动点状补丁，社区卡或预设新增任意大体积扩展键仍会再次触发 `>50KB` 溢出或失明。
2. **强改 ClawChat `config.yaml` 为 `output_visibility: full` 或 `tool_progress: "all"`**：
   - 未采用原因：会被 ClawChat 插件升级覆盖，且向普通玩家裸露底层推理块与工具名破坏故事酒馆沉浸感；原生 `interim_assistant_messages: true` 已能以无图标自然气泡解决首响反馈。
3. **将所有导玩与排障统一派发给 `delegate_task` 后台子任务**：
   - 未采用原因：单步 `st.play.snapshot` 已将常规导玩与四层排障收敛至 `10 ~ 18s`，绕道子任务反而引入派单与唤醒双倍开销，违背玩家即时开局心流。

## 后果

- **收益**：物理消除 `>50KB` 工具溢出临时文件与 `terminal` Python 扒盘；复杂社区卡导玩与重预设/无正文四层排障收敛为首轮 1 次 `st.play.snapshot`（最多补 1 次 L2 点读），实现准确零剧透导玩、穿透万字 CSS 提纯文字与重度多正则施工后台异步不阻塞。
- **代价与风险**：`st.character.list` 需读取本地 PNG 元数据头（已通过有界并发 `<= 8` 与纯 chunk 扫描控制内存与 I/O）；`st.play.snapshot` 需在 `12,000` 字符预算内平衡四层信息密度（已通过分层优先级预算与递归折叠器兜底）。
- **验证方式**：
  - `npm --prefix nora-mcp run build && npm --prefix nora-mcp test && npm --prefix nora-mcp run test:integration`（覆盖 `st-play-snapshot-and-fold.test.mjs` 与真实 ST `1.19.1` 空白基线 96 工具集成门禁）；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs tests/core/docs.test.mjs && npm test && node --test .githooks/tests/staged.test.mjs` 与全仓门禁 `node tooling/checks/core-source-gate.mjs`；
  - 独立分支合前须在授权实测机 `诺拉（RP实测-17）` 完成两张真实百万字节社区重卡回归对比与子画像 A 零引导真人盲测。
- **重新决策触发条件**：若未来宿主平台放宽/收紧工具回包上限、ClawChat 变更 `interim_assistant_messages` 投递策略，或 SillyTavern 上游引入新的角色卡/预设二进制封装格式时，需同步调整默认折叠预算与元数据提取器。
