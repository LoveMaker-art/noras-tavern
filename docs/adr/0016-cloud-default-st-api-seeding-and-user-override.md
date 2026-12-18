# ADR 0016: 云端空白酒馆默认 API 同步预接与永久用户让权

日期：2026-12-17
状态：Accepted

## 背景

在 [ADR 0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 切换至零魔改官方原版 SillyTavern `1.19.1` 后，ClawNest 云端新克隆用户在首次打开酒馆时面对空白的 API 配置界面，需要先自行申请外部模型 Key 并填写端点与模型名，新用户首轮流失严重。

同时，任何默认 API 预接方案都必须守住四条硬边界：
1. **零改上游 ST 源码**：不得修补官方 SillyTavern `server.js` 或前端代码；
2. **零密钥入包／入模板**：不得将任何平台 API Key 写死在镜像、发布包或模板文件中，克隆实例之间严禁串用同一密钥；
3. **老用户 100% 无损**：已有任一外部 Chat Completion API Key、自定义端点或 Connection Profile 的用户绝不可被覆写或干扰；
4. **用户绝对控制权与透明计费**：用户一旦在酒馆网页或经 `st-mcp` 修改／删除默认连接，引导器必须永久让权且不再回写；同时明确告知使用平台默认模型会消耗平台 CSP 点数，随时可切换为自备 Key。

## 决策

在 `deployment/runtime/vanilla-st-default-api.mjs` 中实现纯 Node 零依赖同步初始化器 `ensureDefaultVanillaStApi`，并由 `deployment/runtime/st-edge-proxy.mjs` 在派生官方原版 SillyTavern `server.js` 进程**之前**同步调用：

1. **云端限定与严格只读解析**：
   - 仅从本实例 `HERMES_HOME/config.yaml` 严格只读解析 `providers.clawling.{api, api_key, default_model}`（内置最小 YAML 解析，不依赖外部包）；
   - 仅允许 `https://` 端点（对老内测机官方 `http://api.clawling.io` 无端口地址自动升级为 `https://`，其余一切 `http://`、占位符或畸形 URL 均硬拒）；
   - 非 ClawNest 本机直装（无合法 `providers.clawling`）或显式设置 `NORA_SKIP_DEFAULT_ST_API=1` 时严格 no-op。
2. **老用户 100% 跳过、首次识别与剥离态默认配置补种**：
   - 在写入任何字节前先检查 `secrets.json`（覆盖全部 26 个 `CHAT_COMPLETION_SECRET_KEYS`；仅当无其他聊天密钥且 `api_key_custom` 缺失、空数组或仅含 `value` 为空且 `label` 命中 `KNOWN_DEFAULT_PROFILE_LABELS`——即现行 `"ClawNest 平台默认（消耗 CSP）"` 或历史 `"ClawNest 平台默认"`——的脱敏空壳时视为无聊天密钥）与 `settings.json`；
   - 无聊天密钥时，仅当 `settings.json` 同时满足 `main_api` 为空或 `"openai"`、`reverse_proxy` 为空、非空 `custom_url`/profiles 场景下 `chat_completion_source` 为空或 `"custom"`、`custom_url` 为空或为官方／匹配 Clawling 端点、且 `connectionManager.profiles` 为空或仅含单个 `name` 命中 `KNOWN_DEFAULT_PROFILE_LABELS` 且未取消选中的默认 profile 时，才识别为「空白或打包剥离 `secrets.json`+状态文件后残留的未绑密钥平台默认配置」并安全补种（优先复用既有默认 profile 的 `id` 与 `"secret-id"`，并统一写入最新 `DEFAULT_PROFILE_LABEL`）；
   - 任一条件不满足即判定为老用户自定义配置，零字节改动并原子落盘 `<stateRoot>/vanilla-st-default-api.json`（`0o600`）永久标记 `userOverridden: true`（`overriddenReason: "existing_user_config"`）。
3. **空白酒馆原子预接与隐私安全实例指纹（兼容 ST `1.19.1` SecretManager）**：
   - 按官方 ST `1.19.1` 多密钥格式写入 `secrets.json`（`0o600` 原子写，保留 `_migrated: []` 及既有非聊天密钥如 `api_key_elevenlabs`，写入带 UUID 或复用 ID 与自解释默认标签 **`ClawNest 平台默认（消耗 CSP）`** 的 `api_key_custom` 条目）；
   - 增量合并 `settings.json`（设置 `main_api: "openai"`、`chat_completion_source: "custom"`、`custom_url`、`custom_model` 及同名 Connection Manager profile）；若 `settings.json` 写入失败则回滚 `secrets.json`；
   - 当 `CLAWNEST_INSTANCE_ID` 存在（去首尾空格非空）时，计算隐私安全指纹 `boundInstanceHash = SHA-256("nora-default-api-instance/1:" + instanceId)`（非 ClawNest 环境为 `null`）；状态文件 `vanilla-st-default-api.json`（schema `nora-vanilla-st-default-api/1`，`0o600`）仅保存 `keySha256`、`boundInstanceHash`、`seededSecretId`、`seededProfileId`、`billingScope: "clawnest_csp"` 等元数据，**绝不写入或打印明文 API Key 与明文 `CLAWNEST_INSTANCE_ID`**。
4. **永久让权、跨容器隔离与克隆防串 Key 纵深防御**：
   - 当 `existingState.userOverridden === true` 时，在同一实例（或无实例指纹时）永久短路返回 `skipped`；若检测到 `existingState.boundInstanceHash` 与当前容器 `boundInstanceHash` 不同（源机曾让权但打包清洗忘删状态文件），则不直接短路，按新容器当前磁盘上的 `secrets.json` 与 `settings.json` 重新走无状态首次判定；
   - 已有 `seededBy: "clawling-platform-default"` 未让权状态时，先检查 `settings.json` 相对状态的非密钥偏离与新增其他聊天密钥，命中即永久置 `userOverridden: true`（零字节改动）；随后识别 `secrets.json` 整文件被剥离删除或跨容器克隆且无有效非空 `api_key_custom` 值的场景，原地补种密钥并按需同步端点／模型；若同机 `secrets.json` 存在，则严格执行 Web UI 密钥删改让权检测；
   - 经 `st-mcp`（`st.connection.*`）改配或删除默认连接时同步永久标记 `userOverridden: true`；
   - 若密钥检测通过且 `keySha256`、`seededEntry.value`、`api`、`default_model`、`boundInstanceHash` 或历史默认标签 `"ClawNest 平台默认"` 有任一需要同步（其中配置档 `name`、密钥 `label` 与状态 `profileName` 仅在未覆盖且仍持历史默认标签时单次原子升级为 `"ClawNest 平台默认（消耗 CSP）"`；若用户已在网页改名、新增配置档或切走来源则立刻标记 `userOverridden: true` 且 0 字节改动），仅原子刷新对应变化文件，稳态全一致时保持 0 磁盘写。
5. **打包与升级隔离**：
   - `secrets.json` 与 `vanilla-st-default-api.json` 在打包、安装与升级全链路排除，避免进入任何可分发产物。

## 备选方案

1. **将平台默认 Key 直接写入安装模板或镜像**：
   - 未采用原因：违反零凭据入资产红线，且所有克隆用户会共享同一密钥导致计费与安全串线。
2. **修补官方 SillyTavern `server.js` 源码在内存中注入默认模型**：
   - 未采用原因：违背 [ADR 0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 零魔改上游 ST 原则，且升级 ST 版本时带来持续合并维护负担。
3. **在 ST 启动后由外部进程通过 HTTP API 写入密钥与设置**：
   - 未采用原因：存在与用户首屏打开竞态，且必须处理 CSRF/认证与启动时机重试，复杂度与失败面高于启动前同步落盘。

## 后果

- **收益**：ClawNest 新克隆用户开箱即可在空白酒馆直接对话（零手动填 Key 门槛），启动开销 `< 5ms` 且无竞态；老用户 100% 无感保护，自备外部 API Key 后永不被反写覆盖；克隆换 Key 自动防串线。
- **代价与风险**：依赖官方 ST `1.19.1` 的 `secrets.json` 多密钥与 `connectionManager.profiles` 结构约定；未来升级上游 ST 主版本时须先回归校验 `SecretManager` 存储格式。
- **验证方式**：
  - `node --test tests/core/vanilla-st-default-api.test.mjs`（覆盖空白预接、`ClawNest 平台默认（消耗 CSP）` 新标签与旧 `"ClawNest 平台默认"` 向下兼容识别及原地标签平滑刷新、`boundInstanceHash` 隐私指纹与跨容器 `userOverridden` 隔离、剥离 `secrets.json`/状态文件后的平台默认补种、克隆同时轮换 `apiKey`+`defaultModel`、老用户零改动跳过、Web UI 改配/改名/新增配置档让权、`http://api.clawling.io` 升 HTTPS 与非官方 `http://` 拒绝、`NORA_SKIP_DEFAULT_ST_API=1`、稳态 0 磁盘写及打包排除）；
  - `npm --prefix nora-mcp test` 中 `tests/st-connection-api-config.test.mjs`（覆盖 `st-mcp` 写入口与 `userOverridden` 联动）。
- **重新决策触发条件**：若上游 SillyTavern 改变 `SecretManager` 或 Connection Manager 持久化格式，或云端平台改为通过独立托管网关认证而非 `providers.clawling` 注入，应追加新 ADR 调整引导机制。
