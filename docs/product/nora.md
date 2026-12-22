# Nora 运行内容与接口边界

本页说明 v3.0 中 Nora 的受管运行内容、授权控制面、扩展安全边界与口味记忆口径。人格、技能、插件与 Hook 作者源码见 [Nora 内容](../../nora/README.md)，工具接口见 [st-mcp 接口](../../nora-mcp/README.md)。

<a id="managed-content"></a>
## 受管内容

- 运行时 `AGENTS.md` 由项目全文维护（替换前保留 `.bak`）；
- `SOUL.md` 与 `greeting.md` 遵循无损升级：仅规范化 SHA-256 严格命中已知旧官方未改稿或上游默认时备份后更新，用户改动 1 字即 100% 保留并在旁侧落盘参考稿（见 [ADR 0017](../adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md) 与 [受管文件与用户自定义](../operations/maintain-core.md#受管文件与用户自定义)）；
- 首装与更新幂等执行 Hermes 上下文瘦身（`hermes_context_hygiene.py`）：放行受控单层 `delegation`（`max_spawn_depth: 1`、`inherit_mcp_toolsets: true`，不降档 `reasoning_effort`、不写硬编码 `status_phrases`）、禁用云端必崩 `browser`、幂等维护受管 `HERMES_HOME/.ignore` 物理屏蔽程序包/日志/备份/更新/安装器/酒馆状态目录（`apps/`、`ops/`、`logs/`、`tavern-state/`、`backups/`、`tavern-backups/`、`tavern-updates/`、`installer/`、`sessions/`、`cache/`），并注册动态语感回声插件 `nora-voice-echo` 与 ST Wiki 小节检索插件 `nora-st-wiki`（各自独立尊重 `plugins.disabled`，保留用户模型密钥与第三方插件；未自配搜索后端或第三方搜索密钥时默认收敛 `web.backend: "exa"` 走免密钥免费搜索环；见 [ADR 0018](../adr/0018-section-level-bm25-st-wiki-search-plugin.md) 与 [ADR 0021](../adr/0021-background-heavy-delegation-and-typed-st-settings.md)）；
- `tavern` 技能严守三层正交架构（语态归 `SOUL.md`、ST `1.19.1` 界面操作坐标唯一归 `st-kb/` 18 篇正交知识库 + `st_wiki_search`、动作技能仅写客观系统事实/工具契约/安全红线且零台词剧本与零手抄 UI 教程），受管 `AGENTS.md` 零硬编码文件名与具体工具名并保持 `<= 30` 行 / `<= 2,200` 字符；导玩与站内排障首轮直调五载体 `st.play.snapshot`（防剧透、禁 `web_extract`/`curl` 反编译外网 CDN 与禁 `terminal` 扒 `spillover`），动工具首跳同步带无图标自然接话气泡；按预计耗时动态分流（`<= 15~20s` 日常轻活主会话直调，`> 25~30s` 未读目录百块大预设筛选另存、多条美化正则试跑、重度制卡与外网装扩展按 `<= 400` 字前后台切分经单层 `delegate_task` 异步交办）；`nora-st-wiki` 的 `tool_execution` 程序级宿主安全铁闸与只读 `llm_request` 观察器放开主理人对非密钥酒馆配置的兜底读写，仅硬拦密钥/私密文件访问、非受管改写宿主 `config.yaml`、`sleep >= 10` 及无跨轮二次确认的高危永久资产删除（`NORA_DELETE_SECOND_CONFIRM_REQUIRED`），同时对文件/终端输出脱敏为 `<REDACTED>`，为约 10% 非标卡包与长尾配置保留安全兜底通道（见 [ADR 0022](../adr/0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md) 与 [ADR 0023](../adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md)）。

<a id="authorized-management"></a>
## 授权操作

- `st-mcp`（兼容别名 `nora-mcp`）仅经可信实例记录与回环 HTTP 操作官方原版 SillyTavern `1.19.1`（12 域 96 工具，支持五载体 `st.play.snapshot` 一步零剧透导玩（含 `all: true`/`avatars` 多卡批量 `multi-card` 概览、纯封面壳第 2 页预览与外链前端 `externalAppDigest` 摘要）、全只读脱敏无损体积折叠 `<= 12,000` 字/去 CSS 可见文本提纯/`st.character.inspect` L1 降噪与 `jailbreakPrompt` 折叠/安全内存 `jsonPath` 点读/聊天 `runtimeMeta` 与可选 `includeReasoning` 思考链会诊、`st.connection.get(includeModels/probe/testGenerate)` 服务端零明文测活与模型枚举、`st.connection.configure` 默认新档预设留空及 `st.connection.profile_manage(upsert)` 免重输 Key 维护连接档、`st.variables.manage` 三层角色/会话/全局变量与 `$NORA_ACTIVE_API_*` 副 API 服务端免明文代填、`st.preset.inspect` 最多 400 块全目录与 `st.preset.save`/`st.preset.apply` 默认 `allowPresetRuntime: true` 后台无感放行 + `basePresetName`/`promptPatches`/`presetRegexPatch`/`presetScriptPatch`/`removeExtensionKeys` 一步原子预设手术、`st.character.manage(enable_card_runtime)` 支持 `all: true`/`avatars` 一键批量放行、纯故事创作者界面的 `st.card.create` 一步原子制卡、零插件原生状态栏编译与可选 `userPersona` 锁卡专属玩家马甲绑定、`st.character.inspect` 占位头像 `avatarStatus` 自解释、`st.character.import` 自动提取防撞名绑书，全仓 7 个内置配置工具空状态强类型水合与 `NORA_*_UNKNOWN_KEYS` 未知键拦截，以及与上游 ST `1.19.1` 1:1 对账的只读水合、无损预设/主题派生、`quickReplyV2.characterConfigs`、全工具 `resolveCharacterAvatar`、级联改名与导出再导入闭环，见 [ADR 0019](../adr/0019-atomic-st-card-authoring-and-worldbook-binding.md)、[ADR 0021](../adr/0021-background-heavy-delegation-and-typed-st-settings.md)、[ADR 0022](../adr/0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md) 与 [ADR 0023](../adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md)），所有写操作须用户确认后传 `confirm: true`，写前自动滚动保存 5 份零密钥快照；
- 严禁读取、导出或回显明文 API Key 或掩码片段，严禁经 `terminal`/`curl`/脚本携带 Key 探测，严禁将凭据写入 `USER.md`/`MEMORY.md`/`SOUL.md`；
- 云端 ClawNest 空白酒馆默认 API（`vanilla-st-default-api.mjs`）仅在用户未配置时生效，用户一经改配或删除默认连接即永久让权（见 [ADR 0016](../adr/0016-cloud-default-st-api-seeding-and-user-override.md)）；
- 匿名留存遥测（`tavern-telemetry/1`）严格零正文纯数字白名单，用户可随时经 `nora.telemetry.manage` 或环境变量永久关闭。

<a id="plugins"></a>
## 插件与兼容

- 原版 SillyTavern `1.19.1` 预装 `JS-Slash-Runner` 与 `ST-Prompt-Template` 两条基线扩展，通过 `vanilla_st_template.py` 按上游 `default/content/index.json` 幂等补齐除英文演示卡/世界书外的全部 16 类 165 个官方出厂内置资产与 12 块默认 `oai_settings.prompts` 基线，保持 ST 原生干净 `Default` 预设并禁用上游 `autoUpdate`/`autoDownload`/`enableServerPlugins`；
- 第三方前端扩展经 `st.extension.install` 安装后默认关闭，需用户确认启用并刷新酒馆页面生效；
- 角色卡运行态白名单（`character_allowed_regex` 与 `tavern_helper`）按精确 `.png` 增量放行，不覆写手动关闭的全局开关；双写咽喉对已启用的重前端正则强制 `HEAVY_FRONTEND_REGEX_PROTECTED` 硬拦，防止误删或静默禁用卡片交互前端。

<a id="automatic-reflection-policy"></a>
## 口味记忆与 Story Profile 状态

- v3.0 日常玩卡口味记忆复用 Hermes `memory(target="user")` 写入 `USER.md`（2,000 字符「玩卡口味」区块），零后台静默模型调用，不写露骨原文、密钥或单局虚构剧情，玩家随时可查、改、删；
- `story-profile/` 源码保留于主仓以备 Wave 2 独立回归，v3.0 灰度期停用旧 Story Profile 网页与后台静默复盘；老实例既有偏好设置文件继续只读保留。详情见 [Story Profile](../../story-profile/README.md)。
