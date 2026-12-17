# 构建、发布与门禁工具清册（`tooling/`）

本目录维护固定外部输入、源码到 `ops/` 兼容交付布局的投影、Linux 云端核心组件打包发布与核心门禁脚本。完整开发与验证命令见 [CONTRIBUTING.md](../CONTRIBUTING.md)，云端发布流程见 [发布流程](../docs/release-process.md)。

> 映射只改变导出位置，不改写业务源码；新增交付文件须同步核对 `source-layout.json`、发布白名单与对应测试。标注为「1.x 升级兼容 / 历史待清理」的脚本本轮仅明牌登记，不擅自删除。

## 脚本状态清册（按源码核对）

状态口径：**`v3.0 在役`**（现行 3.0 构建、CI 与发版主链）／ **`1.x 升级兼容`**（服务存量桌面/整合包消费者或兼容入口）／ **`历史待清理`**（旧魔改引擎遗留，暂留待后续清理）。

### 根目录投影与固定输入

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `source-layout.json` / `layout.mjs` | v3.0 在役 | 源码路径到 `ops/` 交付路径唯一映射及冲突／缺失校验 |
| `run.mjs` | v3.0 在役 | 生成一次性临时交付布局并运行部署／集成命令，结束后自清理 |
| `maintenance-input.mjs` / `maintenance-input.lock.json` | v3.0 在役 | 拉取、校验并物化外部共享维护执行闭包 |
| `vanilla-st-input.mjs` / `vanilla-st-upstream.lock.json` | v3.0 在役 | 拉取、确定性重打并校验官方原版 SillyTavern `1.19.1` 离线包 |
| `eslint-owned.cjs` | 历史待清理 | 旧 v2.x 魔改前端浏览器 JS 的 ESLint 配置（暂留兼容投影） |

### `tooling/checks/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `core-source-gate.mjs` | v3.0 在役 | 核心全量质量门禁总入口（CI `core-ci.yml` 与 `core-build.yml` 共用） |
| `core-test-environment.mjs` | v3.0 在役 | 隔离环境变量与测试 Python 解释器检查 |
| `verify-core.mjs` | v3.0 在役 | 在单次源码投影上运行部署 JS/Python 消费者全集 |
| `verify-backup-safety.mjs` | v3.0 在役 | `nora-mcp` 编译及备份／恢复安全门禁 |
| `index-project.mjs` | v3.0 在役 | 生成本机忽略索引 `.codebase-memory/project-index.json` |
| `analyze-boot-metrics.mjs` / `analyze-runtime-phases.mjs` | 历史待清理 | 旧 v2.x 魔改前端启动指标日志分析脚本（暂留待后续清理） |

### `tooling/release/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `release-source.mjs` | v3.0 在役 | 构造干净源码快照、组件白名单校验与源摘要身份 |
| `package-release.mjs` | v3.0 在役 | 构造 `tavern-release/v2` 核心三包与 `vanillaSt` 离线包 |
| `build-core-components.mjs` | v3.0 在役 | `core-build.yml` 与本地默认 Linux 云端核心组件构建与验收入口 |
| `core-assets.mjs` | v3.0 在役 | 核心资产清单校验与 `--components-only` 拒绝混入桌面启动器守卫 |
| `system-release.mjs` / `asset-catalogue.mjs` / `build-commands.mjs` / `release-policy.mjs` / `embed-release-sources.mjs` | v3.0 在役 | 版本声明、资产目录、构建命令、发布策略与引导源摘要嵌入 |
| `publish-release.mjs` / `publication-state.mjs` / `publication-providers.mjs` / `jihulab-provider.mjs` / `jihulab-transport.mjs` / `jihulab-credentials.mjs` / `final-consumer.mjs` | v3.0 在役 | `core-publish.yml` 封存、受控并发上传、极狐元信息缓存与 SHA-256 回读及原子渠道切换 |
| `compatibility/*.json` | v3.0 在役 | 各发布版本兼容基线声明（`v2.5.4`～`v3.0.0-beta.*`） |
| `package-release.sh` | 1.x 升级兼容 | 转调 `package-release.mjs` 的 Shell 包装入口 |
| `legacy-app-delivery.mjs` / `legacy-core-consumer.mjs` / `legacy-app-input.lock.json` | 1.x 升级兼容 | 存量桌面客户端托管与冻结 2.1.1／2.2.8 消费者回归校验（云端 `--components-only` 发布不打包老桌面 ZIP） |
| `build-core.mjs` / `assemble-core.mjs` / `package-hermes-runtime.mjs` | 1.x 升级兼容 | 原生完整隔离验收与三平台 Hermes 运行时整合组装路径（非云端默认入口） |

### `tooling/runtime/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `clawchat-bundle-audit.py` / `clawchat-bundle-check.py` / `clawchat-bundle.lock.json` | v3.0 在役 | ClawChat 固定插件包完整性校验与兼容审计 |
| `hermes-cold-init-check.py` / `hermes-runtime-patches.mjs` / `prepare-hermes-bootstrap.mjs` / `runtime-inputs.mjs` / `windows-git.mjs` 及对应 `*.lock.json` | 1.x 升级兼容 | 原生 Hermes 运行时冷初始化、补丁及跨平台整合包构建输入 |
