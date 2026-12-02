# 外部在研任务

用户已确认 BATCH-001、DEV-009 等任务留在原工作树按原流程收尾。本页只登记位置和责任，不复制任务内容或形成第二份验收状态。

| 对象 | 位置与原始入口 | 当前记录口径 |
| --- | --- | --- |
| 产品设计和交接 | 原 `tavern` 产品工作树，`docs/reports/20261112-product-development-handoff.md` | 保留已确认的 1.65；本次规格迁移按冻结内容身份核对 |
| BATCH-001 | 已合入本地 `main`（原开发树 `~/.codex/worktrees/a784/tavern`） | `nora-updater`、`tavern`、`tavern-ops` 及部署/更新实现已合入主线并通过本机源码与部署回归（见 [合入验收](archive/2026-12-02-batch-001-skills-integration/validation.md)）；实机与整体用户验收仍独立 |
| DEV-009（含 DEV-005～008 制卡演进） | `~/.codex/worktrees/2ddb/tavern`，`docs/reports/DEV-009-complex-card-delivery.md` | 承接最新 `nora-cardforge` 制卡实现与证据，尚未合入 `main`，原完整验收仍有未验及待用户评价项 |

原报告完成、证据保存和本次规范迁移均不代表用户验收或发布。核验这些任务时定向读取原固定输入及最终回执，不轮询普通开发进度，不覆盖在研修改。
