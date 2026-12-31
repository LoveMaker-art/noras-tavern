# st-mcp 0.4.0（兼容包名 `nora-mcp`）

面向官方原版 SillyTavern `1.20.1` 的 **55 工具正交自描述**受控 stdio→回环 HTTP MCP 控制面。逻辑与运行身份统一为 `st-mcp`，同时保留 `nora-mcp` bin 别名与 `NORA_MCP_*` 环境变量平滑回退；全部 1.x 旧工具与 `legacy` 运行分支已按 [ADR 0024](../docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 彻底清零，`1.20.1` 强类型与控制面对账见 [ADR 0027](../docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)，诺拉剧情账本双工具演进见 [ADR 0028](../docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md)，导卡五维深度体检见 [ADR 0029](../docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md)，控制面净化归位（中文品鉴图鉴迁至诺拉自有知识库 `nora/st-kb/catalog/` + `st_kb_catalog`）见 [ADR 0030](../docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)，插件真实载体闭环（MVU 酒馆助手全局脚本探测/`upsert` 与 `NE-Memory` `test` 分支路由）及剧情账本在役记忆三平面自动避让（`auto_yielded`）见 [ADR 0031](../docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)。

公开能力与安全边界见 [Nora 运行边界](../docs/product/nora.md#authorized-management) 与 [插件与扩展边界](../docs/product/nora.md#plugins)；实际实例可用工具清单始终以运行时 `tools/list` 为准。

## 55 工具正交能力与安全底座

| 领域 | 正交工具集合与核心能力 |
| --- | --- |
| 实例、人设与遥测 | `nora.status`（核验原版 ST `1.20.1` 实例状态与 `livewareUrl`）、`nora.persona.soul`（`read`/`update` 受控维护 `SOUL.md`）、`nora.telemetry.manage`（纯数字匿名留存统计查看与开关） |
| 角色卡、找卡与导玩 | `st.play.snapshot`（一步 `<= 12,000` 字五载体导玩与排障快照，透出角色/预设/全局三层 `tavern_helper` 脚本 `buttonEnabled`/`buttons` 与 `quickReply` 开关真值，单卡回执附轻量 `ledgerSummary`（含 `phase`/`autoYielded`/`memoryConflict`/`pendingCatchupChunks`/`historyFloorOffset`/`slowMainModelHint`），附结构化 `suggestedAction` 与 `all: true` 多卡概览）、`st.card.create`（一步原子建卡、可选零插件 `<StatusData>` 状态栏与锁卡 `userPersona`）、`st.card.preflight`（五维毫秒级静态导卡体检：三路识别 `MagVarUpdate` 酒馆助手全局脚本/卡片内嵌/真实扩展目录并生成一步 `scriptPatch` `upsert` 建议、四档蓝灯常驻 `contextLoad`、结合实时花瓣激活态的 `petalsSyncHints`、`>=20 MiB` `largeCardMemoryRisk`、三类 `packageHealthWarnings`（`dirty_acu_test_save` / 三条件 `empty_cloud_shell` / `non_standard_client_bundle`）及 `suggestedAction`）、`st.card.public`（纯粹的海外免登录公开卡站 `api.chub.ai` `search` 检索与直链 `.png`/`.json` `fetch` 暂存预检，对 Discord URL `fetch` 零联网拒抓 `NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED`；中文角色卡/社区预设/插件品鉴与排雷归属诺拉知识库插件 `st_kb_catalog`）、`st.character.{list,inspect,import,update,manage}`（`inspect` 透出脚本 `buttonEnabled`/`buttons`；`update` 支持无损 `characterScriptPatch`（含脚本开关与按钮显隐局部切换）/ `characterRegexPatch`、`extensions` 同名子键安全合并与 `chat` 主存档书签自动保活；`manage` 覆盖 `create`/`rename`/`duplicate`/`edit_avatar`/`favorite`/`enable_card_runtime(all:true)`/`delete`/`export`/`chats`） |
| 世界书与标签 | `st.worldbook.{list,inspect,manage,entry,settings}`（覆盖建书/改名/复制/导出/删除/条目增删改，全链路支持 ST `1.20.1` 三态 `characterFilter`（角色/标签/玩家马甲 × `oneOf`/`required`/`excluded`，自动兼容旧 `1.19` 对象归一化）与 `entriesOnly` 非空透出；`settings` 含 `get`/`update`/`set_global`/`mvu_settings`（附非敏感 `closeThinking`/`activeSchemeName`/`hasApiKey` 与 `schemes` 同步诊断）/`mvu_entries`）、`st.tag.manage`（`list`/`create`/`update`/`delete`/`assign`/`unassign`/`set_favorite`） |
| 预设、主题与外观 | `st.preset.{list,inspect,save,manage}`（`inspect` 透出预设脚本 `buttonEnabled`/`buttons`；`save` 返回 `{ before, after }` `changes` 并支持 `basePresetName`/`promptPatches`/`presetRegexPatch`/`presetScriptPatch`（含 `items` 按钮显隐局部切换）/`removeExtensionKeys` 及 `1.20.1` `openai_token_limit_parameter` / `group_models` / `sort_models` / `adaptive_target` / `adaptive_decay`；`manage` 合并 `apply`/`restore`/`export`/`rename`/`delete`）、`st.appearance.{get,update}`（`update` 支持无损 `customCssEnabled` 开关并返回 `{ before, after }` `changes`）、`st.theme.manage`、`st.background.manage`、`st.advanced_ui.manage` |
| 连接配置、读聊、剧情账本与群聊 | `st.connection.{get,configure,profile_manage}`（`get` 内含脱敏 `secretHandles`、`connectionProfiles` 及服务端内存零明文 `includeModels`/`probe`/`testGenerate`，兼容 `1.20.1` `custom-connection` 快照与跨分类密钥引用；`configure` 8 秒探测、清理残留 `custom_provider_state.active`、默认 `preset` 留空与 `claude-fable` 花瓣对齐；`profile_manage` 支持 `switch`/`upsert`/`delete`）、`st.chat.{read_recent,search,authors_note,manage}`（`manage` 合并 `recent`/`switch`（切换绑定角色默认主存档书签，缺省自动选取最丰富历史 `.jsonl`）/`bookmarks_list`/`bookmarks_create`/`import`/`rename`/`export`/`delete`/`delete_tail`）、`st.ledger.{read,manage}`（诺拉剧情账本 `nora-story-ledger` 专属双工具：`read` 为高频内联签名只读工具，零 LLM 调用、有界折叠全书卷章/既定事实/未解伏笔并透传含 `auto_yielded` 的 9 态 `phase`/`autoYielded`/`memoryConflict`/`pendingCatchupChunks`/`historyFloorOffset`/`totalFloors`/`totalTurns`/`minTriggerTurns` 与兼容字段 `nativeSummarizeConflict`；`manage` 支持 `status` 只读查询、`set_enabled` 全局/单卡开关与接管、`configure_model` 复用 `$NORA_ACTIVE_API_*` 与 `$NORA_PROFILE_API_*:<id>` 免密配副模型并硬拦未授权明文密钥 `NORA_SENSITIVE_FIELD_DENIED`、`catchup` 串行追平剩余积压章节（`auto_yielded` 下不偷跑后台扣费）、`skip_history` 零消耗记录跳过旧历史偏移与 `rebuild` 触发重整，写前捕获零密钥快照并推进 `mcp-reload-rev.json`）、`st.group.manage` |
| 扩展、正则、快捷回复与媒体 | `st.extension.{registry,manage}`（`registry` 合并服务端插件清单并附三层有界 `scriptCarriers`：全局/激活预设/角色卡活跃脚本与 `buttonEnabled`/`buttons` 及正则载体；`manage` 覆盖 `install`/`set_enabled`/`update`/`uninstall`/`git_version`/`git_branches`/`git_switch_branch`/`settings_get`/`settings_update`（同源读取图鉴 `runtimeCarrier`/`gitBranch`/`scriptBundleUrl`：`MagVarUpdate` 走全局脚本零 `git clone` 落盘启停，`NE-Memory` 自动采用 `test` 分支；`settings_update` 支持 `scriptPatch` `upsert` 幂等创建/更新合规全局 `tavern_helper` 脚本与按钮显隐、`$NORA_ACTIVE_API_*` 与 `$NORA_PROFILE_API_*:<配置档>` 服务端内存免密注入、`allowSecretWrite`、`mvu_settings` `api方案列表` 双向同步与首次默认 `关闭thinking: true` 及写前零密钥滚动快照））、`st.regex.{registry,manage}`、`st.quick_reply.manage`、`st.user_persona.manage`、`st.variables.manage`（支持 `$NORA_ACTIVE_API_*` 与 `$NORA_PROFILE_API_*:<配置档>` 服务端免明文代填；`scope="local"` 单聊支持省略 `chatFile` 自动定位当前/最新存档，`action="get"` 同步返回最新楼层脱敏 `messageVariables` 并在 `key` 点路径未命中 `chat_metadata.variables` 时自动回退）、`st.summarize.manage`、`st.databank.manage`、`st.vectors.manage`、`st.sprites.manage`、`st.gallery.manage`、`st.assets.manage`、`st.translate.manage` |
| 诊断、日志与快照 | `st.config.inspect`（未传 `query` 时返回脱敏 `config.yaml`；传 `query` 进入 `state-search` 模式，有界并发内存解码检索全馆 6 大闭合用户数据平面并严格跳过凭据文件，见 [ADR 0026](../docs/adr/0026-cross-plane-st-state-radar-and-graceful-gateway-drain.md)）、`st.logs.read`（读取脱敏后端日志，并经本机回环短超时可选附带边车 `/__nora_edge/generation-activity` 在途与最近 10 条生成流状态 `generationActivity`，不可达时静默置 `null`）、`st.tokenizer.count`、`st.snapshot.manage` |

**核心架构与安全底座**：
- **100% 首句 `<= 80` 字自描述与 1 跳直调**：全部 55 个工具首句严格 `<= 80` 字符零截断（13 个高频轻参工具内联调用签名免 `tool_describe` 直调），全部核心与非自明参数补齐 `.describe(...)`。
- **去官僚松绑 + 写前无感滚动快照**：默认 `read-only` 模式仅暴露只读与混合工具的只读子动作（45 工具）；`ST_MCP_MODE=operator` 下写操作无需强制 `confirm: true` 样板锁（`confirm` 保留可选兼容），每次写操作前自动滚动保留 5 份零密钥快照。
- **本地导入根目录扩展与强安全底线**：本地文件导入允许根目录覆盖 `uploadRoot`、`inboundMediaRoots`、`HERMES_HOME` 工作区与 `os.tmpdir()`（校验普通文件、拒绝越界坏链与 `.zip` 路径穿越）；仅允许回环 HTTP origin，零明文密钥回显，保留 `HEAVY_FRONTEND_REGEX_PROTECTED`、`overwriteExisting`、7 大 ST 内置设置强类型校验（[ADR 0021](../docs/adr/0021-background-heavy-delegation-and-typed-st-settings.md)）与云端默认 API 永久让权（[ADR 0016](../docs/adr/0016-cloud-default-st-api-seeding-and-user-override.md)）。
- **边车被动刷新账本**：`audit-log.ts` 使用进程内 Promise 串行队列在 `stateRoot` 存在且 `ok && reloadRequired` 时以 `0o600` 原子推进 `<targetLogDir>/mcp-reload-rev.json`（拒软链，排除出发布包），驱动 `st-edge-proxy.mjs` 在玩家切回旧标签页时浮出非阻断刷新胶囊（[ADR 0024](../docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)）。

<a id="实例配置"></a>
## 实例配置

环境变量优先读取 `ST_MCP_*`，未设置时自动回退 `NORA_MCP_*`：

| 环境变量 | 默认值与说明 |
| --- | --- |
| `ST_MCP_MODE` / `NORA_MCP_MODE` | 默认 `read-only`；启用写工具时显式设为 `operator` |
| `ST_MCP_BASE_URL` / `NORA_MCP_BASE_URL` | 默认 `http://127.0.0.1:8000`（仅允许 loopback HTTP origin） |
| `ST_MCP_STATE_ROOT` / `NORA_MCP_STATE_ROOT` | 必填，目标实例状态根目录（如 `/srv/tavern-state`） |
| `ST_MCP_USER_DATA_ROOT` / `NORA_MCP_USER_DATA_ROOT` | 默认 `<stateRoot>/vanilla-st/default-user` |
| `ST_MCP_UPLOAD_ROOT` / `NORA_MCP_UPLOAD_ROOT` | 默认 `<stateRoot>/imports`；本地导入同时放行 `HERMES_HOME` 与 `os.tmpdir()` 合法普通文件 |
| `ST_MCP_HERMES_HOME` / `NORA_MCP_HERMES_HOME` | 本实例 `HERMES_HOME`（供受控人格读写、导入工作区与配置定位） |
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

单元测试与 stdio→HTTP 集成测试（含基于 `vanilla_st_template.py` + 锁定 ST `1.20.1` 真实进程的空白出厂基线端到端门禁）均使用隔离临时目录与本地回环端口，不触碰真实用户数据或付费模型。
