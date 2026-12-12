# Linux 核心构建与交付

本页说明 **Linux 云端核心组件**的构建、发布与失败重试流程（开发与本地验证命令见 [CONTRIBUTING](../CONTRIBUTING.md)；已有实例升级见 [维护指南](operations/maintain-core.md)；本机直装见 [首次安装](operations/install-core.md) 与 [源码酒馆](operations/source-tavern.md)）。桌面启动器由独立仓库维护，本流水线仅构建和发布核心组件。

## 构建与交付原则

1. 固定干净源码提交、组件版本与共享维护输入，按需执行完整门禁。
2. 通用核心发布仅产出核心 archives/modules（不生成桌面启动器、三平台整合包或平台 `nora-system` 元数据）。
3. 打包器仅负责构造并标记 `packaging-only`，正式发布须经前置源码门禁与目标环境确认。
4. 正式发布仅推送验收通过的同一批文件；推送、打标签、上传与渠道切换均需明确授权。

<a id="2-构建与验收不发布"></a>
## 当前工作流

### `core-ci.yml`

推送、PR 或手动触发后，在 **Ubuntu 24.04** 执行 `core-source-gate.mjs`（覆盖备份安全、固定输入、源码投影、发布合同、JS/Python 消费者、MCP、Story Profile 与 Tavern 工作流），不自动构建或发布。

### `core-build.yml`

手动触发后，在 **Ubuntu 24.04** 先通过同一源码门禁，再拉取校验官方原版 SillyTavern 固定输入并调用 `build-core-components.mjs --require-vanilla-st` 构建云端核心组件，产出 `core-accepted-batch`（不含桌面启动器安装包，保留 30 天）。

### `core-publish.yml`

仅消费已通过的 `core-build.yml` 产物 `core-accepted-batch`，发布前核验组件提交、版本、标签、文件摘要、Linux 核心更新选择以及 GitHub／极狐渠道身份，并在受控并发上传与完整 SHA-256 校验通过后原子切换对应核心频道。

## 发布与失败重试

1. 确认变更与兼容说明，通过完整测试，提交干净源码（核心标签须与 `app/.tavern-release-version` 一致）。
2. 在 GitHub 准备 `JIHULAB_PRIVATE_TOKEN` 与带审阅人的 `core-release` 环境。
3. 触发 `core-build.yml`，确认成功并记下 `run ID`。
4. 触发 `core-publish.yml`，填入同一提交的 `build run ID`、标签与发行说明；全部不可变对象校验通过后再切换核心 `stable`/`beta` 渠道（不改动桌面启动器渠道）。
5. 发布中断时保留原 `build run ID`，下载 `core-publication-checkpoint` 与日志；重试绑定同一源码、产物摘要与原目录，先核对远端状态再续传。

本地 `publish-release.mjs` 默认仅执行 `--stage seal`（生成计划并校验消费者）；`prepare`、`promote`、`all` 涉及远端写入，须明确授权。凭据通过临时 `0600` 文件提供，禁止进入包、回执或 checkpoint。

## 存量客户端交付兼容

`tooling/release/legacy-app-input.lock.json` 固定了存量客户端描述符与轻量更新 ZIP 的原字节托管，确保旧客户端在核心渠道更新后仍保持可用更新入口。发布前只读核对独立 APP 渠道与 GitHub 目录，若检测到新版则先暂停并复核固定输入；核心与 APP 在同一站点的发布保持串行，核心流程不修改 `launcher-stable`。
