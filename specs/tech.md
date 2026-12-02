# 技术约束与验证入口

## 技术事实与作者边界

- Node.js 24 与 npm 承载核心工具、Tavern 和 MCP；MCP 使用 TypeScript。Python 3.11+ 承载部署消费者和 Story Profile。
- `app/` 提供唯一世界与会话业务；HTTP、界面、MCP 复用同一业务结果。`nora/` 是产品运行内容，运行时 AGENTS 与根工程入口不同。
- Story Profile 的手写源为 `story-profile/`；`app/story_profile_runtime/` 及相关嵌入资源是生成视图。仅在有相应实现任务时显式同步，不直接编辑生成副本。
- 外部共享维护实现由 `tooling/maintenance-input.lock.json` 固定，原始依赖锁和封存输入保持只读。临时投影保留已有 `ops/` 安装布局，不构成第二份作者源码。
- 源码助手使用 `tooling/run.mjs`；当前物理地图与唯一作者说明见 [REPOSITORY](../docs/REPOSITORY.md)，领域词表和主题入口见 [CONTEXT](../CONTEXT.md)。

## 环境与命令

准备、运行、构建和验证命令唯一维护于 [CONTRIBUTING](../CONTRIBUTING.md#test-and-run)。本页定义选择条件，不维护另一套可漂移命令清单。

| 改动范围 | 使用的既有验证入口 |
| --- | --- |
| 文档、规格、工程入口 | 暂存快照、规格和相关文档合同；工程测试独立列项，初次棕地迁移另用一次性迁移检查 |
| 根源码／固定输入合同 | 根 `npm test` |
| 核心部署消费者 | `tooling/checks/verify-core.mjs` |
| 跨模块或本次迁移最终回归 | `tooling/checks/core-source-gate.mjs` |
| 实际原生事务、Hermes、真实模型、外部入口 | 按目标环境另取得证据；默认源码门禁不能替代 |

最小 hook 使用 Git、POSIX shell 和 Node 内置模块，检查暂存内容，不安装依赖或自动修复。独立工程检查见 [.githooks](../CONTRIBUTING.md#工程门禁配置)。

## 执行约束

进程、数据和端口按场景隔离；宿主级进程观察测试顺序执行。原测试的默认并发、超时、重试和断言保持有效。失败、跳过、未执行、源码成功和用户流程成功分别报告。

生产资产仅使用获准的源码、输入和同批制品。候选构建不是发布授权；推送、上传、渠道切换、部署和运行替换仍需明确授权。凭据、用户故事、依赖目录、原始日志和生成发行物不入 Git。

## [待确认差异]

main 已于 2026-12-02 依次合入 BATCH-001（`nora-updater`、`tavern`、`tavern-ops` 及部署改造）与 DEV-009（`nora-cardforge` 统一 ST／NT 制卡与 MVU 结算引擎）的作者源码并通过本机自动化回归。产品规格要求不等于远端云端实机、真实模型长线游玩与用户审美均已签收。

本次基线为 macOS arm64。Linux 核心发行、Windows 原生行为、实际 Hermes／MVU 和真实模型的缺证据项不能由本机检查补称通过。来源和本次验证只在当前迁移任务的 validation 中登记。
