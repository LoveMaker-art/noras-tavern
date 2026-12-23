# st-mcp 0.4.0（兼容包名 `nora-mcp`）

面向官方原版 SillyTavern `1.19.1` 的 **12 域 96 工具**受控 stdio→回环 HTTP MCP 控制面。逻辑与运行身份统一为 `st-mcp`，同时保留 `nora-mcp` bin 别名、`NORA_MCP_*` 环境变量回退与存量 1.x 兼容工具。

公开能力与安全边界见 [Nora 运行边界](../docs/product/nora.md#authorized-management) 与 [插件与扩展边界](../docs/product/nora.md#plugins)；实际实例可用工具清单始终以运行时 `tools/list` 为准。

## 12 域能力与安全不变量

| 领域 | 核心能力 |
| --- | --- |
| 角色卡与找卡 | `st.card.create`（纯故事创作者精简参数面、支持 `worldbook.entries[].title` 映射、可选 `userPersona` 一步绑定锁卡专属玩家马甲 `setDefault: false`、一步原子校验、双元数据 `.png` 备份含只读占位头像标记 `nora_placeholder_avatar`、可选零插件 `<StatusData>` 原生状态栏编译与入库绑书）、`st.character.*`（列表与 `inspect` 返回只读 `avatarStatus` 占位头像自解释及 `st.character.manage` 换图、级联改名与单卡/多卡/全量 `enable_card_runtime(avatar\|avatars\|all: true)` 批量放行返回 `authorizedCount`/`authorizedCharacters`、更新、导入并自动提取防撞名绑定内嵌 `character_book`、导出至 `uploadRoot/exports/` 形成可再导入闭环、删除、管理）、`st.card.preflight`、`st.card.search_public`、`st.card.fetch_public`（免登录暂存预检，不静默导入） |
| 世界书与标签 | `st.worldbook.*`（全局/条目读写与管理）、`st.tag.*` |
| 预设、主题与外观 | `st.preset.*`、`st.theme.manage`、`st.appearance.*`、`st.background.*`、`st.advanced_ui.manage` |
| 正则、快捷回复与 MVU | `st.regex.*`、`st.quick_reply.*`、`st.mvu.*`、`st.variables.manage` |
| 扩展与人设／群聊 | `st.extension.*`（安装默认关闭）、`st.user_persona.*`、`st.group.*` |
| 连接配置与读聊／导玩快照 | `st.play.snapshot`（一步 `<= 12,000` 字五载体全景导玩与诊断快照，支持单卡及 `all: true`/`avatars` `multi-card` 最多 8 卡批量概览：卡面去 CSS 开局/纯封面壳自动透出第 2 页 `firstAlternatePreview`/20 页备用开场、世界书防剧透目录与 `authorGuides`、内嵌正则/`tavern_helper` 双形态指南与折叠 `jailbreakPrompt` 的 `characterVariablesSummary`、SSRF 安全外链前端 `externalAppDigest`，以及最新 2 条聊天 `runtimeMeta` 与当前连接预设摘要）、`st.connection.*`（`st.connection.get` 支持 `includeModels`/`probe`/`testGenerate` 服务端内存零明文拉取模型列表与生成测活；`st.connection.configure` 默认新档 `preset` 留空；`st.connection.profile_manage` 支持 `switch`/`delete`/`upsert` 免重输 Key 维护连接档）、`st.chat.*`（有界只读读聊含 `chatMetadata`、`runtimeMeta` 与可选 `includeReasoning` / 检索 / 管理） |
| 辅助、日志与快照 | `nora.status`（只读核验实例状态并安全透出已核验 `livewareUrl`，无 Liveware 时为 `null`；`st.character.import` 与 `st.card.create` 回执同步携带 `livewareUrl`）、`st.logs.read`、`st.config.inspect`、`st.tokenizer.count`、`st.snapshot.manage`、`st.databank/summarize/vectors/translate/sprites/gallery/assets.manage`、`nora.persona.*`、`nora.telemetry.manage` |

**强制安全底线**：
- 默认 `read-only` 模式仅暴露只读工具；需写入时显式设置 `ST_MCP_MODE=operator`（或 `NORA_MCP_MODE=operator`），写工具强制要求 `confirm: true`。
- 仅允许回环 HTTP origin，强制校验实例身份与路径边界（拒绝 `..` 与软链逃逸）。
- 零明文密钥读取或回显；双写咽喉（`writeRegexList` & `updateCharacter`）强制保护已启用的重前端正则（`HEAVY_FRONTEND_REGEX_PROTECTED`，须显式 `allowDisableHeavyFrontend: true`）；写操作前自动滚动保留 5 份零密钥快照。
- 7 个 ST `1.19.1` 内置配置工具（`st.summarize.manage`、`st.vectors.manage`、`st.translate.manage`、`st.sprites.manage`、`st.advanced_ui.manage`、`st.theme.manage`、`st.preset.save`）统一经 `st-builtin-defaults.ts` 做空状态内存默认值水合、显式强类型 Zod Schema 校验与未知键硬拦（抛 `NORA_*_UNKNOWN_KEYS` 并返回 `unknownKeys` + `allowedKeys`，零脏写入 `settings.json`，见 [ADR 0021](../docs/adr/0021-background-heavy-delegation-and-typed-st-settings.md)）；并按上游 ST `1.19.1` 源码 1:1 对账实现只读水合（`activeSettings`/`activePresetsByApi`/`activePersona`/`__transparent.png`/39 项主题键 `st.theme.manage(get)`/正则白名单摘要）、预设与主题无损底板派生、`quickReplyV2.characterConfigs` 绑卡、全工具 `resolveCharacterAvatar` 解析、角色/世界书级联改名、`vertexai_auth_mode` 豁免、连接档绑定预设联动与真实 ST `1.19.1` 空白出厂端到端集成门禁（见 [ADR 0022](../docs/adr/0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md)）。
- 通用无损折叠、五载体导玩提取、免明文角色变量与一步预设手术底座（`bounded-fold.ts` + `card-guide-extractor.ts`）：只读检查出口先脱敏保留全业务键并默认 `<= 12,000` 字符递归折叠大子树（如 `worldbook.data.originalData`），支持防原型链污染的安全内存 `jsonPath` 点读（不存在抛 `NORA_JSON_PATH_NOT_FOUND`）；线性无回溯剥离 `<style>`/`<script>`/HTML 提取纯可见文字 `visibleText` 与 `uiKind`/`externalUrls`；`st.character.list` 有界并发（`<= 8`）水合真实 `alternateGreetingCount`、去 CSS `firstMesPreview` 及封面壳 `firstAlternatePreview`；`st.character.inspect` 默认 L1 去重与 `data.*` 相同的长文本字段并折叠 `system_prompt`/`post_history_instructions` 与 `jailbreakPrompt` 等长提示词覆盖串（L2 `jsonPath`/`fields`/`full` 无损可读），且与 `st.worldbook.entries` L1 同附 `playGuideHint`；`st.variables.manage` 扩展 `scope: "global" | "local" | "character"`（兼容 `tavern_helper` 对象与二维元组双形态及 `__@@UNSET@@__` 删键），服务端内存解析 `$NORA_ACTIVE_API_URL`/`$NORA_ACTIVE_API_KEY`/`$NORA_ACTIVE_API_MODEL`/`$NORA_ACTIVE_API_SOURCE` 并支持 `allowSecretWrite`，回执/快照/`get` 一律 `<REDACTED>`；`st.preset.inspect` 默认 L1 全列最多 `400` 块 `promptDirectory`（`<= 16,000` 字）及最多 `40` 条 `tavernHelperScripts` 并支持 `promptOffset`/`promptLimit` 分页、`extensionKey`/`scriptName`/`query`/`jsonPath` 点读与 `full <= 36,000` 封顶；`st.preset.apply` / `st.preset.save` 经 `buildOpenAiPresetOaiPatch` 显式清零未声明残留扩展，且均默认 `allowPresetRuntime: true` 自动将含启用正则/酒馆助手脚本的预设加入允许名单（返回 `presetRuntimeAllowed`）；其中 `st.preset.apply(importFilePath)` 默认拒绝异名文件静默覆写已存在预设（抛 `NORA_PRESET_OVERWRITE_DENIED`，除非显式传 `overwriteExisting: true`），`st.preset.save` 支持 `basePresetName`（`"Default"` 12 块干净底板或社区预设磁盘克隆）与一步原子 `promptPatches`、`presetRegexPatch`、`presetScriptPatch`、`removeExtensionKeys`；`st.regex.manage(preset_upsert)` 支持既有预设正则局部字段更新，`st.chat.read_recent` 支持可选 `includeReasoning` 有界思考链点读（见 [ADR 0023](../docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md)）。
- 云端默认 API 场景下，任一通过 `st-mcp` 的连接修改／删除均同步永久标记 `userOverridden: true`（见 [ADR 0016](../docs/adr/0016-cloud-default-st-api-seeding-and-user-override.md)）。

<a id="实例配置"></a>
## 实例配置

环境变量优先读取 `ST_MCP_*`，未设置时自动回退 `NORA_MCP_*`：

| 环境变量 | 默认值与说明 |
| --- | --- |
| `ST_MCP_MODE` / `NORA_MCP_MODE` | 默认 `read-only`；启用写工具时显式设为 `operator` |
| `ST_MCP_RUNTIME_MODE` / `NORA_MCP_RUNTIME_MODE` | 3.0 实例设为 `vanilla-st`（存量 1.x 为 `native`） |
| `ST_MCP_BASE_URL` / `NORA_MCP_BASE_URL` | 3.0 默认 `http://127.0.0.1:8000`（仅允许 loopback HTTP origin） |
| `ST_MCP_STATE_ROOT` / `NORA_MCP_STATE_ROOT` | 必填，目标实例状态根目录（如 `/srv/tavern-state`） |
| `ST_MCP_USER_DATA_ROOT` / `NORA_MCP_USER_DATA_ROOT` | 默认 `<stateRoot>/vanilla-st/default-user` |
| `ST_MCP_UPLOAD_ROOT` / `NORA_MCP_UPLOAD_ROOT` | 默认 `<stateRoot>/imports`；导入文件必须在允许根目录内 |
| `ST_MCP_HERMES_HOME` / `NORA_MCP_HERMES_HOME` | 本实例 `HERMES_HOME`（供受控人格读写与配置定位） |
| `ST_MCP_TIMEOUT_MS` | 普通请求默认 `30000` ms |

示例配置（部署时替换为本机真实绝对路径）：

```json
{
  "mcpServers": {
    "st-mcp": {
      "command": "node",
      "args": ["/srv/apps/nora-mcp/dist/server.js"],
      "env": {
        "ST_MCP_MODE": "operator",
        "ST_MCP_RUNTIME_MODE": "vanilla-st",
        "ST_MCP_BASE_URL": "http://127.0.0.1:8000",
        "ST_MCP_STATE_ROOT": "/srv/tavern-state",
        "ST_MCP_USER_DATA_ROOT": "/srv/tavern-state/vanilla-st/default-user",
        "ST_MCP_HERMES_HOME": "/opt/data"
      }
    }
  }
}
```

## 构建与测试

在仓库根目录执行（Node.js 20+，推荐 Node 24）：

```sh
npm --prefix nora-mcp ci --ignore-scripts
npm --prefix nora-mcp run build
npm --prefix nora-mcp test
npm --prefix nora-mcp run test:integration
```

单元测试与 stdio→HTTP 集成测试（含基于 `vanilla_st_template.py` + 锁定 ST `1.19.1` 真实进程的空白出厂基线端到端门禁）均使用隔离临时目录与本地回环端口，不触碰真实用户数据或付费模型。
