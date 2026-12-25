# ADR 0023: 通用无损体积折叠、五载体一步导玩快照、免明文副 API、一步预设手术与程序级安全铁闸

日期：2026-12-22
状态：Accepted（其中宿主代码安全铁闸与工具数条款已由 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 取代）

## 背景

在实测机真实社区重卡与复杂重预设回放中（如含 `14KB` HTML/万字 `<style>` 导航页 + 15 个备用开场 + 47 条世界书与 `92KB` `originalData` 的卡片、含 `215KB` `originalData` 与 jsDelivr 403 外链 1.07MB React 单页手机前端的卡片、无 `creator_notes` 纯内嵌 `[界面]` 正则卡，以及 `124 ~ 265` 块带 `SPreset`/`tavern_helper` 脚本的社区超大预设），导卡后导玩、副 API 代配与大预设精调暴露出五类跨层根因：

1. **旁路巨型字段与 `st.preset.inspect` 截断触发 `>50KB` 宿主溢出落盘**：`st.worldbook.inspect` 仅裁剪 `entries` 未折叠 `originalData`，而 `st.preset.inspect` 早期 `promptDirectory` 硬截前 `40` 块迫使模型调用 `full: true` 撞穿 `50KB` 落盘 `/opt/data/cache/spillover/`。
2. **五类玩法载体分散且外链 CDN/无 `creator_notes` 卡失明**：浅层 `/api/characters/all` 将多开场误报为 `0`；HTML/CSS 遮挡正文；社区卡的作者说明/FAQ 常藏于 `disable: true` 世界书条目、内嵌 `[界面]` 正则 HTML、`tavern_helper` 二维元组 `[["scripts",...],["variables",...]]` 或打包在外部 React `<script>` 字符串字面量内（且 `cdn.jsdelivr.net` 超过 50MB 仓库返回 `403`）；长会话压缩裁掉技能正文后基础只读工具缺提醒。
3. **角色卡小手机“副 API”缺免明文写入通路**：`st.variables.manage` 此前仅支持 `global`/`local`，不支持读写 `card.data.extensions.tavern_helper.variables`（对象与二维元组双形态），也缺乏服务端安全凭据占位代填。
4. **百块大预设精调缺一步原子手术与完整思考链会诊**：`st.chat.read_recent` 仅返回短截思考链预览；`st.preset.save` 缺乏单块局部词句替换与批量预设正则开关，且 `st.regex.manage(preset_upsert)` 要求重传整段 `replaceString`，导致关多条预设正则连调撞限流并触发 `terminal("sleep 46")` 超时。
5. **死板 3 项异步白名单与自设管馆写封锁**：将 `delegate_task` 锁死在 3 项任务导致耗时 `>25~30s` 的百块陌生大预设深拆卡死前台；仅靠提示词无法从代码层物理锁死密钥文件、宿主 `config.yaml` 与 `sleep >= 10`，同时若对 `tavern-state`/`default-user` 非密钥酒馆配置一刀切写封锁，会在长尾配置兜底时反卡主理人管馆权。

## 决策

延续 [ADR 0017](0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)、[ADR 0021](0021-background-heavy-delegation-and-typed-st-settings.md) 与 [ADR 0022](0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md)，在 `st-mcp` 与 `nora/` 之间建立“通用无损折叠 + 五载体快照 + 免明文角色变量 + 一步预设原子手术 + 按耗时动态异步 + `tool_execution` 安全铁闸”闭环：

1. **纯函数折叠底座 `nora-mcp/src/st/bounded-fold.ts` 与五载体提取深模块 `nora-mcp/src/st/card-guide-extractor.ts`**：
   - **无损键保留与有界折叠**：所有只读出口先脱敏再按子树体积从大到小折叠为 `{ folded: true, type, totalChars, preview, path }`（默认 `<= 12,000` 字符，安全上限 `<= 24,000` 字符，`st.preset.inspect(full: true)` 封顶 `<= 36,000` 字符），线性扫描去 `<style>`/`<script>`/HTML 产出 `visibleText`/`uiKind`/`externalUrls`，支持防原型链污染的内存 `jsonPath` 点读（不存在抛 `NORA_JSON_PATH_NOT_FOUND`）；`st.character.list` 有界并发（`<= 8`）水合真实 `alternateGreetingCount` 与去 CSS `firstMesPreview`；
   - **五载体零剧透提取与多卡批量概览（`card-guide-extractor.ts` + `play-snapshot.ts` + `inspection-plane.ts`，总回包仍 `<= 12,000` 字符）**：① 卡面 `creatorNotes` + 去 CSS 开局与 20 页备用开场（`st.play.snapshot` 新增 `avatars?: string[]` 与 `all?: boolean` 支持 `mode: "multi-card"` 批量多卡概览，最多 8 张卡、有界并发 `<= 4`，纯封面壳 `< 40` 字首开场在单卡与多卡模式均自动透出第 2 页真实 `firstAlternatePreview`，且绝不输出原始 `jailbreakPrompt` 正文；`st.character.list` 为 `< 30` 字封面壳补充 `firstAlternatePreview`；`st.character.inspect` 默认 L1 去重与 `data.*` 相同的长文本字段，并将 `system_prompt`/`post_history_instructions` 与 `extensions.tavern_helper.variables` 中 `> 80` 字的 `jailbreakPrompt` 等提示词覆盖串折叠为 `{ folded: true, totalChars, jsonPath }`，L2 `jsonPath`/`fields`/`full` 100% 无损保留）；② 世界书防剧透目录 + 不受 `disable: true/false` 限制的作者元说明/FAQ `authorGuides`（严格屏蔽剧情/幕后底牌正文）；③ 兼容 `tavern_helper` 对象与二维元组数组双形态，从内嵌 `regex_scripts` 与 `tavern_helper.scripts` 提取 `embeddedUiGuides`、`tagProtocols`（`<content>`/`<options>`/`<SUOT>`/`<StatusData>` 等）、`persistenceSignals` 与脱敏 `characterVariablesSummary`；④ SSRF 安全服务端外链 `https://` 前端应用摘要 `externalAppDigest`（过滤字体/图片/基础库如 `MagVarUpdate`/`mvu_zod`，硬拒非 `https:`、内嵌凭据、localhost 及环回/私网/链路本地/元数据 IP；单应用 `<= 4s`、`<= 1.5MB`、5 分钟缓存；`cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>` 遇 `403/404` 自动回退 `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`；同时提取 HTML 可见正文与 `<script>` 中文说明书/`FAQ Q1..Q9`/深度建议/标签协议/配置键，壳页最多跟进 1 个同源相对 `./assets/*.js`，离线静默降级不抛错）；⑤ `st.character.inspect` 与 `st.worldbook.entries` L1 返回 1 行抗压缩 `playGuideHint`。
2. **角色变量读写、服务端免明文主/副 API 占位与百块大预设一步原子手术（12 域 96 工具）**：
   - `st.variables.manage`：`scope` 扩展为 `"global" | "local" | "character"`（`character` 读写删 `card.data.extensions.tavern_helper.variables`，无损兼容对象与二维元组双形态并保留 `scripts`，对象形态 `delete` 使用 ST `1.19.1` `/api/characters/merge-attributes` 的 `__@@UNSET@@__` 哨兵删键，写前零密钥快照 + 回读校验）；服务端内存解析 `"$NORA_ACTIVE_API_URL"`（`http://api.clawling.io` 自动升 `https://`）、`"$NORA_ACTIVE_API_KEY"`（直读 `secrets.json` / `vanilla-st-default-api.json`，缺失抛 `NORA_ACTIVE_API_KEY_UNAVAILABLE`）、`"$NORA_ACTIVE_API_MODEL"`、`"$NORA_ACTIVE_API_SOURCE"` 并提供 `allowSecretWrite?: boolean` 支持玩家自备独立副 Key；快照、回执与 `get` 一律脱敏为 `"<REDACTED>"`；
   - `st.preset.inspect`：默认 L1 `promptDirectory` 扩展至最多 **`400` 块**全量列出（`>60` 块省略单行 `preview` 使 `265` 块预设 `<= 16,000` 字符），`tavernHelperScripts.scripts` 上限放宽至 **`40` 条**（`>15` 条省略 `preview`），新增 `promptOffset` + `promptLimit`（`1..50`）分页点读，`full: true` 封顶 `<= 36,000` 字符物理消灭 `>50KB` 溢出；继续保留 `extensionsSummary` 与 `extensionKey`/`scriptName`/`query`/`jsonPath` L2 点读；
   - `st.preset.apply` / `st.preset.save`：经 `buildOpenAiPresetOaiPatch` 显式清零未声明的 `extensions`/`function_calling`/预填充残留，且 `st.preset.apply(importFilePath)` 新增异名导入防误覆写护栏（目标预设已存在磁盘但导入文件名 stem 不同且未传 `overwriteExisting: true` 时在快照/写盘前抛 `NORA_PRESET_OVERWRITE_DENIED`，提示不切当前预设另存请用 `st.preset.save(selectActive: false)`）；二者均新增 **`allowPresetRuntime?: boolean`（默认 `true`）**——凡保存或切换含启用 `regex_scripts` 或 `tavern_helper` 脚本的目标预设且未显式传 `false` 时，无论原预设此前是否在允许名单内，自动将其写入 `extension_settings.preset_allowed_regex[apiId]` 与 `extension_settings.tavern_helper.script.{enabled,popuped}.presets` 并确保 `render.enabled` / `script.global_enabled` 开启（回执附 `presetRuntimeAllowed`）；`st.character.manage(action: "enable_card_runtime")` 扩展支持 `avatars?: string[]` 与 `all?: boolean` 一步批量放行全部含正则/脚本/外链前端的角色卡（返回 `authorizedCount` 与 `authorizedCharacters`）；`st.preset.save` 在 `basePresetName` 基础上支持 **`promptPatches`**（未命中抛 `NORA_PROMPT_PATCH_TARGET_NOT_FOUND`）、**`presetRegexPatch`**、**`presetScriptPatch`**（回执返 `presetScriptPatched`）与 **`removeExtensionKeys`**；`st.regex.manage(preset_upsert)` 支持既有预设正则局部字段更新；
   - `st.connection.*` 已存中转站后台测活、模型枚举与免重输 Key 连接档维护：`st.connection.get` 新增可选 `includeModels` / `probe` / `testGenerate` 及目标 `profileName`/`profileId`/`model`，在服务端内存安全读取已存密钥（支持 `secrets.json` 与 `vanilla-st-default-api.json`，0% 明文回显，输出经 `deepRedact`），请求上游 `/models`（`<= 8s`）返回 `availableModels`（最多 200 项）、`modelCount`、`probeStatus`、`httpStatus`、`probeMs`、`cloudflareChallenge` 与脱敏消息，并支持 `testGenerate: true`（`<= 10s`、`max_tokens: 4`）返回 `generateProbe` 精准区分 `200`/`429`/`400`/`401`/超时；`st.connection.configure` 未显式传入非空 `preset` 时新建连接档默认 `preset` 留空（配合 ST 原生 `autoSelectPreset` 角色同名预设自动切换防切线冲掉预设）；`st.connection.profile_manage` 的 `action` 扩为 `"switch" | "delete" | "upsert"`，`upsert` 免重输明文 Key 复用已存密钥（缺失抛 `NORA_SECRET_NOT_FOUND`）新建/修改连接档（支持 `customUrl`/`model`/`preset` 传 `""` 清空解绑预设及 `activate` 默认 `false` 不打断当前线路）；
   - `st.chat.read_recent`：保留 `chatMetadata` 与每条消息 `runtimeMeta`，并新增可选 **`includeReasoning?: boolean`**（默认 `false`，开启后在 `<= 12,000` 字符总预算内为最新 1~2 条含思考链消息透出有界脱敏 `runtimeMeta.reasoning`）。
3. **主理人管馆权回归、按耗时动态异步路由、首跳无图标接话与 `nora-st-wiki` `tool_execution` 程序级安全铁闸**：
   - 不篡改 ClawChat 受管的 `output_visibility: normal`（`hermes_context_hygiene.py` 保持零改动），直接利用 `interim_assistant_messages: true` 与 `nora-voice-echo` 协同保证每次动工具首跳必发 1 句无状态图标自然接话气泡；
   - 撤除 `nora/AGENTS.md`（严守 `<= 30` 行 / `<= 2,200` 字 / 零 `st-kb` 文件名 / 零具体 `st.*` 工具名）与 `tavern` 技能中死板的 3 项异步白名单及“禁直改酒馆数据”自设限制，明确主理人常规 90% 优先 `st-mcp`（并默认纯拨内置积木与正则/脚本开关、不乱改原作者正文，后台无感放行允许名单，熟练运用 `autoSelectPreset` 角色同名预设自动切换），遇未覆盖长尾配置经客人确认后可直接调本地 `127.0.0.1:8000` 或读写非密钥酒馆配置兜底；按预计耗时动态分流：`<= 15~20s` 轻活主会话直调，`> 25~30s` 的未读目录百块大预设筛选另存、多条美化正则试跑、重度制卡与装扩展首步直派 `<= 400` 字单层 `delegate_task` 异步交办；同时保留约 10% 非标卡包 `<= 2` 步受控只读脚本兜底；
   - 在已部署纯标准库受管插件 `nora/plugins/nora-st-wiki/__init__.py` 中同时注册 `ctx.register_middleware("tool_execution", _guard_tool_execution)` 与无副作用只读 `ctx.register_middleware("llm_request", _observe_llm_request)`（`return None` 不改请求，仅记录紧邻当前用户轮之前的上一条助手消息；`_guard_tool_execution` 参数严格匹配 Hermes `_hook_callback_kwargs`：`tool_name, args=None, next_call=None, **kwargs`，穿透检查 `tool_call` 包装与 `mcp__*__` 命名；拦截时直接 `return` 错误 JSON 字符串且绝不 `raise Exception` 防 Hermes `_run_execution_chain` fail-open 吞异常放行）：彻底撤除对 `tavern-state`/`default-user` 非密钥酒馆配置的写封锁，**仅硬拦** ① `secrets.json`/`vanilla-st-default-api.json`/`.env`/`.env.*`/`auth.json`/`.ssh/`/私钥文件访问；② 非受管脚本直改宿主 `config.yaml`（含多行 heredoc `python3 - <<'PY'` 及 `cd ... && sed -i` 跨段语句，精确豁免 `skills/system/{nora-model-config,nora-updater}/scripts/`、`skills/creative/{tavern-ops,nora-skill-library,nora-cardforge}/scripts/`、`ops/` 受管运维脚本）；③ `terminal` `sleep >= 10`；④ **高危永久资产删除跨轮二次确认**（当存在非空 `session_id` 与 `turn_id` 时，对 `st.character.delete`/`st.preset.delete`/`st.group.delete`/`st.worldbook.delete` 及 `action == "delete"` 的 `st.worldbook.manage`/`st.chat.manage`/`st.connection.profile_manage`，仅当目标 stem 已在先前 `turn_id`（30m TTL）预登记或上一轮助手消息已点名目标并含删除确认语义时才放行，否则首轮预登记并返 `NORA_DELETE_SECOND_CONFIRM_REQUIRED`，同轮重试仍拦）；并对 `terminal`/`read_file`/`search_files` 输出统一脱敏密钥为 `<REDACTED>`。

## 备选方案

1. **针对特定卡片硬编码 `subApi` 字段名或特定预设积木 ID**：
   - 未采用原因：换一张未知社区卡或超大预设即失效，违背通用平台能力原则。
2. **仅靠提示词约束安全而不加程序级 `tool_execution` 中间件，或在中间件中 `raise Exception` 拦截**：
   - 未采用原因：放开 10% 只读脚本兜底后，纯提示词无法物理兜住密钥与 ST 状态文件；经核查 Hermes `middleware.py` `_run_execution_chain`，在调用 `next_call` 前抛异常会被视作中间件故障吞掉并 fail-open 放行原工具，因此必须直接返回结构化错误 JSON 字符串。
3. **强改 ClawChat `config.yaml` 为 `output_visibility: full` 或将所有任务统一派发后台子任务**：
   - 未采用原因：会被 ClawChat 升级覆盖并裸露内部工具细节；常规 `<= 15~20s` 轻活主会话直调更贴合玩家即时开局心流。

## 后果

- **收益**：物理消除 `>50KB` 溢出文件与 `sleep 46` 死等；五类社区复杂卡（含 jsDelivr 403 外链单页 React 卡与纯内嵌正则卡）一步零剧透导玩、任意卡片副 API 免明文一键代填、高达 400 块大预设全目录透视与一步原子手术、按耗时快慢异步双轨与代码级宿主安全铁闸全部闭环。
- **代价与风险**：服务端外链提取需严格防 SSRF 与慢源拖垮快照（已通过仅 `https:`、DNS/IP 校验、单应用 `<= 4s`/`<= 1.5MB`、5 分钟缓存与静默降级兜底）；`tool_execution` 中间件需在防绕过与豁免合法只读检查/受管脚本之间保持精确边界（已通过分段解析与专项单测固化）。
- **验证方式**：
  - `npm --prefix nora-mcp run build && npm --prefix nora-mcp test && npm --prefix nora-mcp run test:integration`；
  - `python3 -m unittest tests/deployment/test_nora_st_wiki.py tests/deployment/test_nora_voice_echo.py`；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs tests/core/docs.test.mjs && npm test && node --test .githooks/tests/staged.test.mjs` 与合前全仓门禁 `node tooling/checks/core-source-gate.mjs`；
  - 独立分支合前须在重新初始化的授权实测机 `诺拉（RP实测-17）` 完成类脑同款全场景与未知新卡《仙尊美母录》/ 265 块《双人成行 V13.0》突击盲测。
- **重新决策触发条件**：若未来宿主平台调整工具回包上限、Hermes 变更 `tool_execution` 中间件签名，或 SillyTavern 上游变更角色卡/预设存储结构时，需同步更新本方案。
