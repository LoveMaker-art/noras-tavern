# ADR 0023: 通用无损体积折叠、五载体一步导玩快照、免明文副 API、一步预设手术与程序级安全铁闸

日期：2026-12-22
状态：Accepted

## 背景

在实测机真实社区重卡与复杂重预设回放中（如含 `14KB` HTML/万字 `<style>` 导航页 + 15 个备用开场 + 47 条世界书与 `92KB` `originalData` 的卡片、含 `215KB` `originalData` 与 jsDelivr 403 外链 1.07MB React 单页手机前端的卡片、无 `creator_notes` 纯内嵌 `[界面]` 正则卡，以及 `124 ~ 265` 块带 `SPreset`/`tavern_helper` 脚本的社区超大预设），导卡后导玩、副 API 代配与大预设精调暴露出五类跨层根因：

1. **旁路巨型字段与 `st.preset.inspect` 截断触发 `>50KB` 宿主溢出落盘**：`st.worldbook.inspect` 仅裁剪 `entries` 未折叠 `originalData`，而 `st.preset.inspect` 早期 `promptDirectory` 硬截前 `40` 块迫使模型调用 `full: true` 撞穿 `50KB` 落盘 `/opt/data/cache/spillover/`。
2. **五类玩法载体分散且外链 CDN/无 `creator_notes` 卡失明**：浅层 `/api/characters/all` 将多开场误报为 `0`；HTML/CSS 遮挡正文；社区卡的作者说明/FAQ 常藏于 `disable: true` 世界书条目、内嵌 `[界面]` 正则 HTML、`tavern_helper` 二维元组 `[["scripts",...],["variables",...]]` 或打包在外部 React `<script>` 字符串字面量内（且 `cdn.jsdelivr.net` 超过 50MB 仓库返回 `403`）；长会话压缩裁掉技能正文后基础只读工具缺提醒。
3. **角色卡小手机“副 API”缺免明文写入通路**：`st.variables.manage` 此前仅支持 `global`/`local`，不支持读写 `card.data.extensions.tavern_helper.variables`（对象与二维元组双形态），也缺乏服务端安全凭据占位代填。
4. **百块大预设精调缺一步原子手术与完整思考链会诊**：`st.chat.read_recent` 仅返回短截思考链预览；`st.preset.save` 缺乏单块局部词句替换与批量预设正则开关，且 `st.regex.manage(preset_upsert)` 要求重传整段 `replaceString`，导致关多条预设正则连调撞限流并触发 `terminal("sleep 46")` 超时。
5. **死板 3 项异步白名单与缺少程序级安全铁闸**：将 `delegate_task` 锁死在 3 项任务导致耗时 `>25~30s` 的百块陌生大预设深拆卡死前台；若为约 10% 未知非标长尾卡包放开只读脚本兜底，仅靠提示词无法从代码层物理锁死密钥、宿主 `config.yaml`、`tavern-state` 写盘与 `sleep >= 10`。

## 决策

延续 [ADR 0017](0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)、[ADR 0021](0021-background-heavy-delegation-and-typed-st-settings.md) 与 [ADR 0022](0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md)，在 `st-mcp` 与 `nora/` 之间建立“通用无损折叠 + 五载体快照 + 免明文角色变量 + 一步预设原子手术 + 按耗时动态异步 + `tool_execution` 安全铁闸”闭环：

1. **纯函数折叠底座 `nora-mcp/src/st/bounded-fold.ts` 与五载体提取深模块 `nora-mcp/src/st/card-guide-extractor.ts`**：
   - **无损键保留与有界折叠**：所有只读出口先脱敏再按子树体积从大到小折叠为 `{ folded: true, type, totalChars, preview, path }`（默认 `<= 12,000` 字符，安全上限 `<= 24,000` 字符，`st.preset.inspect(full: true)` 封顶 `<= 36,000` 字符），线性扫描去 `<style>`/`<script>`/HTML 产出 `visibleText`/`uiKind`/`externalUrls`，支持防原型链污染的内存 `jsonPath` 点读（不存在抛 `NORA_JSON_PATH_NOT_FOUND`）；`st.character.list` 有界并发（`<= 8`）水合真实 `alternateGreetingCount` 与去 CSS `firstMesPreview`；
   - **五载体零剧透提取（`card-guide-extractor.ts` 接入 `st.play.snapshot` 与 `inspection-plane.ts`，总回包仍 `<= 12,000` 字符）**：① 卡面 `creatorNotes` + 去 CSS 开局与 20 页备用开场；② 世界书防剧透目录 + 不受 `disable: true/false` 限制的作者元说明/FAQ `authorGuides`（严格屏蔽剧情/幕后底牌正文）；③ 兼容 `tavern_helper` 对象与二维元组数组双形态，从内嵌 `regex_scripts` 与 `tavern_helper.scripts` 提取 `embeddedUiGuides`、`tagProtocols`（`<content>`/`<options>`/`<SUOT>`/`<StatusData>` 等）、`persistenceSignals` 与脱敏 `characterVariablesSummary`；④ SSRF 安全服务端外链 `https://` 前端应用摘要 `externalAppDigest`（过滤字体/图片/基础库如 `MagVarUpdate`/`mvu_zod`，硬拒非 `https:`、内嵌凭据、localhost 及环回/私网/链路本地/元数据 IP；单应用 `<= 4s`、`<= 1.5MB`、5 分钟缓存；`cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>` 遇 `403/404` 自动回退 `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`；同时提取 HTML 可见正文与 `<script>` 中文说明书/`FAQ Q1..Q9`/深度建议/标签协议/配置键，壳页最多跟进 1 个同源相对 `./assets/*.js`，离线静默降级不抛错）；⑤ `st.character.inspect` 与 `st.worldbook.entries` L1 返回 1 行抗压缩 `playGuideHint`。
2. **角色变量读写、服务端免明文主/副 API 占位与百块大预设一步原子手术（12 域 96 工具）**：
   - `st.variables.manage`：`scope` 扩展为 `"global" | "local" | "character"`（`character` 读写删 `card.data.extensions.tavern_helper.variables`，无损兼容对象与二维元组双形态并保留 `scripts`，对象形态 `delete` 使用 ST `1.19.1` `/api/characters/merge-attributes` 的 `__@@UNSET@@__` 哨兵删键，写前零密钥快照 + 回读校验）；服务端内存解析 `"$NORA_ACTIVE_API_URL"`（`http://api.clawling.io` 自动升 `https://`）、`"$NORA_ACTIVE_API_KEY"`（直读 `secrets.json` / `vanilla-st-default-api.json`，缺失抛 `NORA_ACTIVE_API_KEY_UNAVAILABLE`）、`"$NORA_ACTIVE_API_MODEL"`、`"$NORA_ACTIVE_API_SOURCE"` 并提供 `allowSecretWrite?: boolean` 支持玩家自备独立副 Key；快照、回执与 `get` 一律脱敏为 `"<REDACTED>"`；
   - `st.preset.inspect`：默认 L1 `promptDirectory` 扩展至最多 **`400` 块**全量列出（`>60` 块省略单行 `preview` 使 `265` 块预设 `<= 16,000` 字符），`tavernHelperScripts.scripts` 上限放宽至 **`40` 条**（`>15` 条省略 `preview`），新增 `promptOffset` + `promptLimit`（`1..50`）分页点读，`full: true` 封顶 `<= 36,000` 字符物理消灭 `>50KB` 溢出；继续保留 `extensionsSummary` 与 `extensionKey`/`scriptName`/`query`/`jsonPath` L2 点读；
   - `st.preset.apply` / `st.preset.save`：经 `buildOpenAiPresetOaiPatch` 显式清零未声明的 `extensions`/`function_calling`/预填充残留，且 `st.preset.apply(importFilePath)` 新增异名导入防误覆写护栏（目标预设已存在磁盘但导入文件名 stem 不同且未传 `overwriteExisting: true` 时在快照/写盘前抛 `NORA_PRESET_OVERWRITE_DENIED`，提示不切当前预设另存请用 `st.preset.save(selectActive: false)`）；`st.preset.save` 在 `basePresetName`（`"Default"` 12 块干净底板或社区预设磁盘克隆 + 自动继承 `preset_allowed_regex.openai` 与 `tavern_helper.script.{enabled,popuped}.presets` 双白名单）基础上，新增一步原子参数 **`promptPatches`**（按 `identifier` 做精确 `find`/`replace` 与可选 `name`/`role`/`enabled` 同步，未命中抛 `NORA_PROMPT_PATCH_TARGET_NOT_FOUND`）、**`presetRegexPatch`**（`enable`/`disable`/`delete`/`clearAll` 按 `id`/`scriptName` 批量改预设正则，不触发角色卡重前端拦截）、**`presetScriptPatch`**（兼容 `extensions.tavern_helper` 对象/二维元组、`TavernHelper_scripts` 及递归 `folder`/`script` 树结构，按 `id`/`uuid`/`name`/`scriptName`/`script-<idx>` 一次批量启停或清理预设酒馆助手脚本并保留同级 `variables`，回执返 `presetScriptPatched`）与 **`removeExtensionKeys`**；`st.regex.manage(preset_upsert)` 命中既有预设正则支持仅传局部字段（如 `disabled: true`）更新；
   - `st.chat.read_recent`：保留 `chatMetadata` 与每条消息 `runtimeMeta`，并新增可选 **`includeReasoning?: boolean`**（默认 `false`，开启后在 `<= 12,000` 字符总预算内为最新 1~2 条含思考链消息透出有界脱敏 `runtimeMeta.reasoning`）。
3. **按耗时动态异步路由、首跳无图标接话与 `nora-st-wiki` `tool_execution` 程序级安全铁闸**：
   - 不篡改 ClawChat 受管的 `output_visibility: normal`（`hermes_context_hygiene.py` 保持零改动），直接利用 `interim_assistant_messages: true` 与 `nora-voice-echo` 协同保证每次动工具首跳必发 1 句无状态图标自然接话气泡；
   - 撤除 `nora/AGENTS.md`（严守 `<= 30` 行 / `<= 2,200` 字 / 零 `st-kb` 文件名 / 零具体 `st.*` 工具名）与 `tavern` 技能中死板的 3 项异步白名单，改按预计耗时动态分流：`<= 15~20s` 轻快查改主会话直调快回；预计 `> 25~30s` 的多步重活（陌生百块大预设深度拆解手术、多卡体检、多条美化正则定制编写与 `dry_run` 试跑、整卡新建/大润色、外网装扩展或非标卡深查）经 `<= 400` 字单层 `delegate_task` 后台异步交办并主动回推；同时为约 10% 非标卡包开放 `<= 2` 步受控只读脚本兜底；
   - 在已部署纯标准库受管插件 `nora/plugins/nora-st-wiki/__init__.py` 中注册 `ctx.register_middleware("tool_execution", _guard_tool_execution)`（参数严格匹配 Hermes `_hook_callback_kwargs`：`tool_name, args=None, next_call=None, **kwargs`，穿透检查 `tool_call` 包装调用；拦截时直接 `return` 错误 JSON 字符串且绝不 `raise Exception` 防 Hermes `_run_execution_chain` fail-open 吞异常放行）：硬拦 `secrets.json`/`vanilla-st-default-api.json`/`.env`/`.env.*`/`auth.json`/`.ssh/`/私钥及非受管脚本直改 `config.yaml`（精确豁免 `skills/system/{nora-model-config,nora-updater}/scripts/`、`skills/creative/{tavern-ops,nora-skill-library,nora-cardforge}/scripts/`、`ops/` 受管运维脚本），硬拦 `write_file`/`patch` 与带写动作 `terminal`（含多行 heredoc `python3 - <<'PY'` 及 `cd ... && rm` 跨段语句，通过全文密钥检测与非受管段合并 `unmanaged_blob` 交叉判定）直改 `tavern-state`/`default-user` 与 `config.yaml`，硬拦 `terminal` `sleep >= 10`，并对 `terminal`/`read_file`/`search_files` 输出统一脱敏密钥为 `<REDACTED>`。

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
