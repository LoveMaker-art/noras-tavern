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
2. **老用户 100% 跳过与首次识别**：
   - 在写入任何字节前先检查 `secrets.json`（覆盖全部 26 个 `CHAT_COMPLETION_SECRET_KEYS`）与 `settings.json`（`oai_settings.custom_url`、`oai_settings.reverse_proxy`、`extension_settings.connectionManager.profiles`）；
   - 命中任一既有配置即零字节改动，并原子落盘 `<stateRoot>/vanilla-st-default-api.json`（`0o600`）永久标记 `userOverridden: true`（`overriddenReason: "existing_user_config"`）。
3. **空白酒馆原子预接（兼容 ST `1.19.1` SecretManager）**：
   - 按官方 ST `1.19.1` 多密钥格式写入 `secrets.json`（`0o600` 原子写，保留 `_migrated: []`，写入带 UUID 与 `ClawNest 平台默认` 标签的 `api_key_custom` 条目）；
   - 增量合并 `settings.json`（设置 `main_api: "openai"`、`chat_completion_source: "custom"`、`custom_url`、`custom_model` 及对应的 Connection Manager profile）；若 `settings.json` 写入失败则回滚 `secrets.json`；
   - 状态文件 `vanilla-st-default-api.json`（schema `nora-vanilla-st-default-api/1`，`0o600`）仅保存 `keySha256`、`seededSecretId`、`seededProfileId`、`billingScope: "clawnest_csp"` 等元数据，**绝不写入明文 API Key**，日志亦零输出明文。
4. **永久让权与克隆防串 Key 纵深防御**：
   - 每次重启前若未让权，先通过 `detectWebUiOverride` 比对 `settings.json` 与 `secrets.json`；一旦检测到用户在 ST 网页改动模型／端点／配置方案、新增其他密钥、删除或手动改写默认 Key，立即永久置 `userOverridden: true` 并停止一切后续接管；
   - 经 `st-mcp`（`st.connection.*`）改配或删除默认连接时同步永久标记 `userOverridden: true`；
   - 若未让权的克隆容器被平台注入了新的 `providers.clawling.api_key`（`keySha256` 变化），仅原地刷新 `seededSecretId` 对应条目的值与状态哈希，防止克隆实例复用旧模板密钥。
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
  - `node --test tests/core/vanilla-st-default-api.test.mjs`（覆盖空白预接、老用户零改动跳过、Web UI 改配让权、克隆 Key 轮换、`http://api.clawling.io` 升 HTTPS 与非官方 `http://` 拒绝、`NORA_SKIP_DEFAULT_ST_API=1` 及打包排除）；
  - `npm --prefix nora-mcp test` 中 `tests/st-connection-api-config.test.mjs`（覆盖 `st-mcp` 写入口与 `userOverridden` 联动）。
- **重新决策触发条件**：若上游 SillyTavern 改变 `SecretManager` 或 Connection Manager 持久化格式，或云端平台改为通过独立托管网关认证而非 `providers.clawling` 注入，应追加新 ADR 调整引导机制。
