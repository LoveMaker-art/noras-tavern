# Linux 核心构建与交付

本页说明 **Linux 云端核心组件**的构建、发布与失败重试流程（开发与本地验证命令见 [CONTRIBUTING](../CONTRIBUTING.md)；已有实例升级见 [维护指南](operations/maintain-core.md)；全新直装见 [首次安装](operations/install-core.md)）。桌面启动器由独立仓库维护，本流水线仅构建和发布核心组件。

## 构建与交付原则

1. 固定干净源码提交、组件版本（`app/.tavern-release-version`）、共享维护输入（`tooling/maintenance-input.lock.json`）与官方原版 SillyTavern `1.19.1` 上游锁（`tooling/vanilla-st-upstream.lock.json`），先通过完整源码门禁再构建。
2. 云端核心组件发布仅产出 `tavern-release/v2` 核心三包（`nora-tavern-app.tar.gz`、`nora-tavern-ops.tar.gz`、`nora-tavern-nora-mcp.tar.gz`）与 `nora-vanilla-st-1.19.1.tar.gz`（不再重复打包或上传 440 MB 老桌面启动器 ZIP；参见 [ADR 0015](adr/0015-retire-modded-tavern-and-streamline-v3-release.md)）。
3. 打包器仅负责构造并标记 `packaging-only`，正式发布须经前置源码门禁与目标环境确认。
4. 正式发布仅推送验收通过的同一批文件；推送、打标签、上传与渠道切换均需明确授权。

<a id="2-构建与验收不发布"></a>
## 当前工作流

### `core-ci.yml`

推送、PR 或手动触发后，在 **Ubuntu 24.04** 准备 Node 24、Python 3.11、固定维护输入、官方原版 SillyTavern `1.19.1` 固定输入与 `nora-mcp` 依赖，执行 `node tooling/checks/core-source-gate.mjs`（覆盖备份安全、核心与交付合同、部署消费者、MCP 单元／集成、Story Profile 及文档／规格校验），不自动构建或发布。

### `core-build.yml`

手动触发后，在 **Ubuntu 24.04** 先拉取校验固定维护输入与官方原版 SillyTavern `1.19.1` 固定输入（`node tooling/vanilla-st-input.mjs fetch`）并通过完整源码门禁，最后调用 `node tooling/release/build-core-components.mjs --output "$RUNNER_TEMP/core-batch" --require-vanilla-st` 构建云端核心组件，产出 `core-accepted-batch`（保留 30 天）。

### `core-publish.yml`

仅消费已通过的 `core-build.yml` 产物 `core-accepted-batch`，发布前核验组件提交、版本、标签、文件摘要、Linux 核心更新选择以及 GitHub／极狐渠道身份；在受控并发上传（含极狐实例内元信息缓存、防覆盖校验与匿名完整 SHA-256 回读）全部通过后，原子切换对应核心频道（`stable` 或 `beta`）。

## 发布与失败重试

1. 确认变更与兼容声明（`tooling/release/compatibility/v<version>.json`），通过完整门禁，提交干净源码（核心标签须与 `app/.tavern-release-version` 一致）。
2. 在 GitHub 准备 `JIHULAB_PRIVATE_TOKEN` 与带审阅人的 `core-release` 环境。
3. 触发 `core-build.yml`，确认成功并记下 `run ID`。
4. 触发 `core-publish.yml`，填入同一提交的 `build run ID`、标签与发行说明；全部不可变对象校验通过后再切换核心 `stable`/`beta` 渠道（不改动桌面启动器渠道）。
5. 发布中断时保留原 `build run ID`，下载 `core-publication-checkpoint` 与日志；重试绑定同一源码、产物摘要与原目录，先核对远端状态再续传。

本地 `tooling/release/publish-release.mjs` 默认仅执行 `--stage seal`（生成计划并校验消费者）；`prepare`、`promote`、`all` 涉及远端写入，须明确授权。凭据通过临时 `0600` 文件提供，禁止进入包、回执或 checkpoint。

## 存量兼容约束

- 云端 `--components-only` 发布在 `release-manifest.json` 中继续保留 `tavern-release/v2` 与 `bootstrap.minimumLauncherVersion`（阻断旧桌面启动器误升 3.0），同时显式拒绝任何 `Nora-Tavern-Launcher*` 混入云端核心批。
- `tooling/release/legacy-app-input.lock.json` 与 `tests/fixtures/legacy-core-consumers/` 保留用于完整桌面整合路径与历史消费者回归验证，不阻塞云端核心 beta/stable 发版。
