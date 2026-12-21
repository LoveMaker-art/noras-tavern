# ADR 0021: 重活后台受控异步交办、全仓 ST 内置设置强类型水合与平台边界收口

日期：2026-12-21
状态：Accepted

## 背景

在 `v3.0.0-beta.17` 真实零技术背景新用户 12 轮完整实测中，结合后台日志与会话记录取证，确认 3.0 原版 SillyTavern `1.19.1` 链路存在四项跨模块结构性瓶颈，导致多轮出现 34s～146s 的干等与超时：

1. **重度制卡阻塞在前台同步回合 + `st.card.create` 暴露过多底层工程开关**：模型在深度文学构思阶段需完整思考后输出角色卡 JSON，`hermes_context_hygiene.py` 此前误将 Hermes 原生后台异步委托工具集 `"delegation"` 放入禁用清单，使前台回合干等超 2 分钟触发断连；同时 `server.ts` 将 20+ 个底层 V2 与世界书引擎冷门参数直接暴露在 `st.card.create` MCP Schema，诱发模型在写小说时填错字段触发整包打回重发，且技能文案误导诺拉提前夸口“十几二十秒”。
2. **全仓 7 个 ST `1.19.1` 内置配置工具采用裸 `z.record(z.unknown())` 黑盒且空状态未水合**：全新空白实例尚未在浏览器打开过扩展面板时，`settings.json` 中对应内置节为空，读操作返回 `{}`、写操作无显式 Schema 且静默吞入未知错键，迫使模型误调云端无头 Chromium 必崩的 `browser` 工具集或抓上游源码查真字段名。
3. **只读角色回执缺占位头像语义 + 工作区缺物理搜索隔离**：`st.character.inspect` 仅返回文件名，未标明默认圆环占位底图，也未在 `mutationTools` 纳入 `st.character.manage`（`edit_avatar`）；`HERMES_HOME` 缺少 `.ignore` 文件隔离规则，模型未传 `path` 调用 `search_files` 时会全盘递归扫描 `apps/` 与 `logs/`。
4. **平台官方助手 Milo 入口定语与平台默认线路换模型口径不完整**：仅提“在 ClawChat 询问 Milo”易让新用户不知入口位置；未明确平台默认 CSP 线路换模型口径，容易含糊推玩家自己去翻酒馆复杂连接菜单。

## 决策

以**不牺牲一分思考与创作深度、零硬编码假人设台词、零改动 `SOUL.md`/`greeting.md`/`nora-voice-echo/`**为前提，实施跨 `st-mcp`、`deployment/` 与 `nora/` 的一体化架构收敛（延续并补充 [ADR 0016](0016-cloud-default-st-api-seeding-and-user-override.md)、[ADR 0017](0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md) 与 [ADR 0019](0019-atomic-st-card-authoring-and-worldbook-binding.md)）：

1. **放开受控单层后台委托、禁用云端必崩 `browser` 并受管维护 `HERMES_HOME/.ignore`**：
   - 在 `deployment/shared/hermes_context_hygiene.py` 中将 `"delegation"` 移出 `MANAGED_DISABLED_TOOLSETS`（升级存量配置时若原受管禁用列表含 `"delegation"` 且用户未显式设 `delegation.enabled: false`，幂等移除以平滑解封），并将云端无头 Chromium 必崩的 `"browser"` 加入 `MANAGED_DISABLED_TOOLSETS`；
   - 对 `delegation` 仅在键缺失时幂等补齐 `max_spawn_depth: 1` 与 `inherit_mcp_toolsets: True`（100% 尊重用户既有显式配置），**严禁触碰 `reasoning_effort`、严禁写入任何硬编码 `status_phrases`**；
   - 在 `apply_hermes_context_hygiene` 中通过 `sync_hermes_ignore` 以 `0o644` 原子写入受管标记块维护 `HERMES_HOME/.ignore`（拒绝软链与目录逃逸、保留用户自定义行，排除 `apps/`、`ops/`、`logs/`、`tavern-state/`、`backups/`、`tavern-backups/`、`tavern-updates/`、`installer/`、`sessions/`、`cache/`）。
2. **集中式深模块实现全仓 7 个 ST `1.19.1` 内置配置工具强类型水合与未知键硬拦**：
   - 新增 `nora-mcp/src/st/st-builtin-defaults.ts`，集中维护与锁定上游 ST `1.19.1` Tarball 1:1 对账的默认配置表、显式强类型 Zod Schema 与未知键白名单校验器，覆盖全部 7 个内置配置工具：`st.summarize.manage`、`st.vectors.manage`、`st.translate.manage`、`st.sprites.manage`、`st.advanced_ui.manage`、`st.theme.manage`、`st.preset.save`；
   - 读操作（`get_settings`/`get`/`list`）仅在内存中用官方默认值水合缺省项，绝不偷写磁盘；写操作遇未知键直接抛出结构化错误 `NORA_*_UNKNOWN_KEYS`（`NORA_SUMMARIZE_UNKNOWN_KEYS`、`NORA_VECTORS_UNKNOWN_KEYS`、`NORA_TRANSLATE_UNKNOWN_KEYS`、`NORA_SPRITES_UNKNOWN_KEYS`、`NORA_ADVANCED_UI_UNKNOWN_KEYS`、`NORA_THEME_UNKNOWN_KEYS`、`NORA_PRESET_UNKNOWN_KEYS`），携带 `unknownKeys` 与 `allowedKeys` 且 `settings.json` 零脏写入；
   - 新增自动化契约单测，直读锁定 ST `1.19.1` Tarball 对账默认键真值并扫描 `nora-mcp/src/server.ts`，禁止内置设置工具回退为裸 `z.record(z.unknown())`（仅保留第三方未知扩展通用入口 `st.extension.settings_update`）。
3. **收敛 `st.card.create` 纯故事创作者 Schema 与只读占位头像自解释**：
   - 将 `server.ts` 暴露给模型的 `st.card.create` Schema 精简为纯故事创作参数面（保留核心文案、精简 `worldbook` 且支持 `entries[].title` 映射 `comment`、声明式 `statusBar`、`depthPrompt`、`avatarFilePath`、`tags`、`confirm`，剥离底层 V2 与世界书引擎冷门工程参数，后端 `card-authoring.ts` 保持向下兼容）；
   - 在 `generateDefaultCoverPng` 写入只读 PNG `tEXt` 标记块 `nora_placeholder_avatar="1"`（不破坏 `chara`/`ccv3` 元数据）；`inspection-plane.ts` 的 `st.character.inspect` 与 `st.character.list` 返回 `avatarStatus: { isPlaceholder, replaceVia }`（老卡/外部卡无该标记为 `false`，经 `st.character.manage(action="edit_avatar")` 换图后自动翻转为 `false`，无本地文件可读时优雅返回 `null`），并在 `mutationTools` 中显式纳入 `st.character.manage`。
4. **`nora/` 异步重活治理、诚实耗时预告与平台边界方案 A 收口**：
   - 在 `nora/AGENTS.md`（保持 `<= 30` 行、`<= 2,200` 字符、零 `st-kb` 文件名、零 Milo）、`nora/skills/creative/tavern/{SKILL.md,references/api-config.md,references/card-finder-and-import.md}`（`card-finder-and-import.md <= 7892B`）与 `nora/skills/creative/nora-cardforge/{SKILL.md,references/sillytavern-authoring.md}` 中落地受控 `delegate_task` 规则：仅限获确认后的正式写整卡/大润色与外网拉取装扩展，主会话以实时 `SOUL.md` 口吻回复“大概一两分钟”（全仓清零“十几二十秒”夸口）并立即释放本轮，后台完成后唤醒推第二条消息；日常轻活严禁派子任务；无 `delegate_task` 时平滑直调；
   - 确立平台默认 CSP 线路换模型**方案 A**：`ClawNest 平台默认（消耗 CSP）` 固定定位为开箱轻快体验档，优先提供①代调酒馆文风预设、②代配外部 API 另存新档，严禁推玩家自己翻酒馆连接设置找其他平台模型；首次提及 Milo 必带「退回当前 ClawChat 聊天列表，找到平台官方助手 Milo」；保持 `st-kb/` 全 19 份文件纯正 ST `1.19.1` 零平台/Milo 污染，保持 `nora/greeting.md`、`nora/SOUL.md`、`nora/plugins/nora-voice-echo/` 零字节改动。

## 备选方案

1. **调低模型 `reasoning_effort` 换取同步前台速度**：
   - 未采用原因：会直接牺牲原创角色卡的文学构思深度并加剧轻量模型首词风格漂移，与诺拉“文学共创与情绪陪伴”核心体验背道而驰。
2. **在网关层硬编码 `status_phrases` 罐头安抚台词**：
   - 未采用原因：用户通过 `SOUL.md` 自定义诺拉人设或使用多语言/繁中对话时，静态硬编码台词会立刻穿帮；采用原生 `delegate_task` 由诺拉主模型按实时人格与语境生成接单和完工消息更加自然可靠。
3. **方案 B（允许玩家在平台默认 CSP 线路上切换其他平台计费模型）**：
   - 未采用原因：会将平台计费档位维护耦合进酒馆控制面与技能文档，放大计费困惑；方案 A 明确“平台默认 = 开箱轻快体验档”，深度文风通过代调预设或代配自备外部 API 解决，职责清晰且零维护负担。

## 后果

- **收益**：重度写卡与装扩展前台秒级接单释放回合，后台满血创作后主动二段交付，兼得文学质感与零超时体感；全仓 7 个 ST `1.19.1` 内置配置工具空状态有完整官方默认值、错键即时返回 `allowedKeys` 且零脏盘，角色占位头像一步自解释，`HERMES_HOME/.ignore` 彻底消除全盘误扫卡顿，云端禁用必崩 `browser` 工具集；Milo 入口与方案 A 口径清晰一致。
- **代价与风险**：`nora-mcp/src/st/st-builtin-defaults.ts` 需随未来上游 SillyTavern 版本升级同步核对默认设置键表（已通过锁定 Tarball 自动化真值对账单测降低漂移风险）；`delegate_task` 仅限重活的边界需依靠技能提示词约束与实机观察持续保持。
- **验证方式**：
  - `npm --prefix nora-mcp run build && npm --prefix nora-mcp test && npm --prefix nora-mcp run test:integration`（覆盖 7 个内置工具空状态水合、未知键 `NORA_*_UNKNOWN_KEYS` 拦截、ST `1.19.1` Tarball 对账、`server.ts` 禁新增裸 `z.record(z.unknown())`、`st.card.create` 纯创作 Schema、`avatarStatus.isPlaceholder` 翻转）；
  - `pytest tests/deployment/test_hermes_context_hygiene.py`（覆盖 `"delegation"` 解封与 `"browser"` 禁用、`delegation` 缺省值与用户显式配置保留、零触碰 `reasoning_effort`/`status_phrases`、`HERMES_HOME/.ignore` 幂等与防软链）；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs && npm test && node --test .githooks/tests/staged.test.mjs` 与 `node tooling/checks/core-source-gate.mjs`（覆盖 `nora/` 异步重活/方案 A/Milo 契约、预算守卫、`st-kb/` 纯净边界、ADR 0021 与公开文档同步）。
- **重新决策触发条件**：若未来上游 SillyTavern 为扩展设置提供自描述 JSON Schema 端点，或 ClawNest 平台推出原生多档位 CSP 路由并要求酒馆侧联动切换时，可评估演进默认值注册方式或平台线路策略。
