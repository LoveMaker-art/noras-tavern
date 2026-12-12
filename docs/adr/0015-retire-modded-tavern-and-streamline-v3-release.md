# ADR 0015: 退役仓内魔改酒馆引擎并精简 3.0 核心发布流水线

日期：2026-12-12
状态：Accepted（取代 ADR 0002、0003、0004、0005 中关于仓内魔改 SillyTavern 前端／兼容引擎与 `nora-ui` 扩展的实现承载决定，并界定 ADR 0007–0011 仅作为 v2.x 归档追溯；ADR 0006、0012–0014 在 3.0 核心部署与维护边界继续生效）

## 背景

在 Nora Tavern 2.x 时期，核心仓同时维护了一份深度魔改的 SillyTavern 引擎源码树（`app/engine/sillytavern/`）及 4 个与之强耦合的仓内扩展（`app/native-extensions/JS-Slash-Runner/`、`nora-mvu/`、`nora-ui/`、`nora-ledger/`）。随着 3.0 架构转向**上游官方原版 SillyTavern（1.19.1 固定离线输入）+ 全域 `st-mcp`（兼容 `nora-mcp` 别名）+ 仅保留原版兼容扩展**，继续在主仓保留已退役的魔改前端与后端树带来了三类长期成本：

1. **构建与门禁冗余**：每次 CI、核心门禁与发版打包都必须执行 `app/engine/sillytavern` 的 `npm ci`、`build:nora` 与整套退役魔改前端回归（`tavern-workflows` 及引擎备份／首屏测试），耗时且与 3.0 运行形态脱节。
2. **代码与发布资产膨胀**：仓库体积和 `nora-tavern-app.tar.gz` 承载大量 3.0 运行时不再使用的魔改引擎源码和编译产物。
3. **归属边界混淆**：新贡献者与自动化检查容易误以为 `app/engine/sillytavern/` 或 `nora-ui/` 仍是活跃作者源，而不是已冻结归档的 v2.x 历史实现。

在执行剥离前，仓库已通过只读归档标签 `archive/v2-modded-tavern-final`（提交 `950bd38e38db95f3f4a99a67f6f88606cba7cb6e`）永久封存 v2.x 魔改酒馆的完整最终快照，确保任何历史排障、审计或参考均可无损回溯。

## 决策

自 3.0 架构大扫除第 1 批起，彻底从主仓工作树剥离已退役的 v2.x 魔改酒馆引擎与 4 个退役扩展，并同步精简打包、核心门禁与 CI：

1. **剥离已退役目录**：
   - 删除 `app/engine/sillytavern/`；
   - 删除 `app/native-extensions/JS-Slash-Runner/`、`app/native-extensions/nora-mvu/`、`app/native-extensions/nora-ui/`、`app/native-extensions/nora-ledger/`；
   - 历史源码以 Git 标签 `archive/v2-modded-tavern-final` 为唯一归档追溯点，不再在主分支保留副本。
2. **完整保留 3.0 必需资产与兼容契约**：
   - 保留 `app/native-extensions/JS-Slash-Runner-vanilla/`、`app/native-extensions/ST-Prompt-Template/`、`app/native_lifecycle.py`、`app/native_model_config.py`、`app/native-runtime.json`、`app/actor_self.md`、`app/personality_service.py`、`app/story_profile_runtime/`、`app/.tavern-release-version` 以及 `deployment/update/vanilla_st_migration.py`；
   - 保持 `tavern-release/v2` 三大核心归档协议（`nora-tavern-app.tar.gz`、`nora-tavern-ops.tar.gz`、`nora-tavern-nora-mcp.tar.gz`）、增量模块归档及 `vanillaSt` 官方原版 SillyTavern 离线包嵌入契约不变；
   - 100% 保持 v2.x → v3.x 老用户无损迁移路径（角色卡、聊天记录、世界书、设置与扩展清理）及冻结兼容夹具 `tests/fixtures/legacy-core-consumers/`。
3. **精简打包、核心门禁与 CI**：
   - `tooling/release/package-release.mjs` 与 `tooling/release/release-source.mjs` 不再对 `app/engine/sillytavern` 执行 `npm ci`、`build:nora` 或旧引擎模块分类，直接从瘦身后的 `app/`、`ops/`、`nora-mcp/` 与 `vanillaSt` 输入构建合法 3.0 发布包；
   - `tooling/checks/verify-backup-safety.mjs` 聚焦 `nora-mcp` 的 TypeScript 编译与 `tests/backups.test.mjs`、`tests/integration/backups.test.mjs` 门禁；
   - `tooling/checks/core-source-gate.mjs` 与 `tooling/release/core-assets.mjs` 的 `qualificationChecks` 收敛为 6 项现役核心门禁：`backup-safety`、`repository-and-delivery`、`core-consumers`、`mcp-unit`、`mcp-integration`、`story-profile`（移除退役的 `tavern-workflows`）；
   - `.github/workflows/core-build.yml` 与 `.github/workflows/core-ci.yml` 移除 `npm --prefix app/engine/sillytavern ci`；
   - `tooling/run.mjs` 与 `tooling/checks/index-project.mjs` 去除对已删目录的死引用，并清理仅针对退役魔改引擎的孤立检查脚本。
4. **取代与延续边界**：
   - 本决策取代 [ADR 0002](0002-single-node-runtime.md) 中以仓内 `app/engine/sillytavern` 作为运行进程的约定、[ADR 0003](0003-isolate-st-compatibility.md) 与 [ADR 0004](0004-split-nora-ui-workflows.md) 中面向仓内魔改前端／`nora-ui` 的模块边界，以及 [ADR 0005](0005-separate-product-brand-from-compatibility-identity.md) 中通过魔改前端外壳承载品牌的路径；
   - [ADR 0007](0007-make-world-manifest-authoritative.md)–[ADR 0011](0011-world-owned-cast-for-python-data.md) 的历史正文继续保留作 v2.x 迁移与设计追溯，不再对应主仓活跃前端／World Core 源码；
   - [ADR 0006](0006-own-core-startup-and-use-immutable-critical-assets.md) 与 [ADR 0012](0012-separate-runtime-ownership-from-process-instance.md)–[ADR 0014](0014-repair-derived-operational-state.md) 所确立的核心启动归属、不可变资产、维护快照与派生状态修复原则继续适用于 3.0。
   - 本批不改动 `jihulab-transport.mjs`、`legacy-app-delivery.mjs` 与主版本号，留待 3.0 清理第 2 批独立决策与实施。

## 备选方案

1. **在主分支保留 `app/engine/sillytavern/` 但仅跳过 CI 与打包**：
   - 未采用原因：主分支继续保留数万行不再受门禁守护的死代码会迅速腐化，误导贡献者与索引工具，且无法缩减源码导出与发布准备开销。
2. **同步在同批更改 `tavern-release/v2` 三包协议与历史传输适配器**：
   - 未采用原因：将源码剥离与发布协议／传输层重构混在同一批次会放大老用户升级回归面；拆分为第 1 批（架构剥离 + 协议兼容）与第 2 批（传输与版本演进）更利于隔离风险和逐批验证。

## 后果

- **收益**：仓库体积、CI 依赖安装时间、候选包构建耗时与核心门禁总时长显著下降；主仓作者源与 3.0 原版 SillyTavern + `st-mcp` 运行架构完全一致，不再存在双套前端／扩展实现。
- **代价与风险**：需要同步将依赖 `app/engine/sillytavern` 内部模块的 `nora-mcp` 集成测试与部署恢复测试迁移到独立夹具，并修正历史文档指向已删源码文件的失效相对链接；若未来需排查 v2.x 老用户现场问题，需检出或查阅标签 `archive/v2-modded-tavern-final`。
- **验证方式**：
  - 确认 5 个已退役目录完全移除且全部 3.0 必需资产完整；
  - 执行 `node tooling/release/package-release.mjs --candidate --require-vanilla-st` 在无旧引擎情况下产出包含 `app`、`ops`、`nora-mcp` 三包与 `vanillaSt` 描述符的合法 3.0 候选包；
  - 执行 `npm test`、`node --test tests/vanilla-st-release.test.mjs`、`node tooling/checks/core-source-gate.mjs` 与 `node --test .githooks/tests/staged.test.mjs` 全绿通过。
- **重新决策触发条件**：若未来决定恢复仓内自维护前端引擎，或在第 2 批演进 `tavern-release` 协议版本与桌面兼容传输层时，应追加新 ADR 明确边界。

## 第 2 批增补（2026-12-12）：云端核心去桌面冗余、极狐传输提速与 3.0.0-beta.1 版本声明

在第 1 批剥离仓内魔改引擎的基础上，第 2 批完成 3.0 云端核心发布流水线收敛：

1. **云端核心发版停止重复打包与上传 440 MB 老桌面启动器**：
   - `tooling/release/package-release.mjs`（`--components-only` 模式）与 `tooling/release/build-core-components.mjs` 不再拉取或复制 `Nora-Tavern-Launcher-2.2.9-*.zip`、`nora-launcher-*.json` 与 `legacy-app-delivery.json` 到云端核心组件批；
   - `tooling/release/core-assets.mjs` 与 `tooling/release/final-consumer.mjs` 对不含 `legacyAppDelivery` 的云端组件批显式拒绝任何 `Nora-Tavern-Launcher*`／`nora-launcher-*`／`legacy-app-delivery.json` 混入，同时保留完整桌面整合路径与既有 `legacy-app-delivery.mjs` 导出及冻结夹具 `tests/fixtures/legacy-core-consumers/`；
   - `assertLegacyAppHead` 在无 `legacyAppDelivery` 的云端核心 beta/stable 发布中直接跳过远端桌面目录拉取，不再阻断发版；`release-manifest.json` 仍保留 `tavern-release/v2`、`bootstrap.minimumLauncherVersion`（桌面升级拒绝保护）、`app`/`ops`/`nora-mcp` 三包与 `vanillaSt` 描述符。
2. **极狐传输层实例内缓存与受控并发资产准备（零安全降级）**：
   - `tooling/release/jihulab-transport.mjs` 在同一 transport 实例内缓存只读项目元信息（`GET /api/v4/projects/:id` 与命名空间策略）以及目标 tag 的 `packageId` 与已上传文件清单，并在并发初始化时合并在途请求；每次上传前仍执行防覆盖校验、上传后实时拉取 `package_files` 验证唯一性并继续执行匿名完整 SHA-256 回读，`assertReady`／`channelPromotion` 仍执行全量新鲜盘点；
   - `tooling/release/publication-state.mjs` 在 `phase === 'asset'` 阶段支持受控并发准备（默认并发度 `4`，可通过 `assetConcurrency` 覆盖），保持 `publication-state.json` 同步原子落盘、`catalogue` 严格在全部 `asset` 校验通过后执行、`channel` 严格作为最后一步原子切换；`githubProvider` 串行化 release 刷新防止并发上传覆盖资产快照。
3. **版本升级至 `3.0.0-beta.1` 与 beta 兼容声明**：
   - 更新 `app/.tavern-release-version` 为 `3.0.0-beta.1`，新增 `tooling/release/compatibility/v3.0.0-beta.1.json`（声明 `launcherVersions: ["2.2.9"]` 与 `previousCoreVersions: ["2.7.3", "2.6.5"]`），打通 `v3.0.0-beta.1` 从组件打包、封存到 `channels/beta.json` 的离线全链路校验（不触碰 `channels/stable.json`）。
