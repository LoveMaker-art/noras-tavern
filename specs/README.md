# SDD 工作入口

## 文件职责

| 内容 | 唯一位置 |
| --- | --- |
| 定位、用户与产品边界 | [mission.md](mission.md) |
| 技术事实、验证选择与硬约束 | [tech.md](tech.md)；精确命令仍在 [CONTRIBUTING](../CONTRIBUTING.md) |
| 功能树与优先顺序 | [roadmap.md](roadmap.md) |
| 已确认的长期行为合同 | [product/](product/README.md) 下各能力的 spec.md |
| 新需求的范围、实施计划和证据 | `active/<feature>/` 的 requirements 或 PRD、plan、validation |
| 已完成任务的固定记录 | `archive/YYYY-MM-DD-<feature>/` |
| 术语、源码地图与按需入口 | [CONTEXT](../CONTEXT.md) |
| 长期架构取舍 | [ADR](../docs/adr/README.md)；新增使用 [模板](../docs/adr/TEMPLATE.md) |
| 安装、运行、更新、恢复和发布步骤 | [专项指南](../docs/README.md) |

用户结果、默认行为、数据与授权边界由能力规格维护；技术实现选择写入任务设计或 ADR，操作命令写入对应指南。规格确认、源码实现、目标环境验证和用户验收分别记录，规格迁移不能把未完成实现写成已交付。

## 内容格式与标准映射

本仓沿用已确认的轻量 SDD 目录：mission、tech、roadmap、active、archive；长期产品规则采用 `product/<领域>/<能力>/spec.md`。这是本仓明确的目录映射。

规格正文参考 [OpenSpec 的能力规格及变更区分](https://github.com/Fission-AI/OpenSpec/blob/main/docs/concepts.md)与[规范格式](https://github.com/Fission-AI/OpenSpec/blob/main/openspec/specs/openspec-conventions/spec.md)：Purpose、Requirements、具稳定名称的 Requirement，以及可观察的 Scenario／WHEN／THEN。MUST／SHALL、SHOULD、MAY 保留原约束强度，不能把建议升格为强制要求。

OpenSpec 默认将长期规格放在 `openspec/specs/`、变更放在 `openspec/changes/`；本仓分别映射到 `specs/product/` 和现有 SDD 任务／归档目录。本次采用内容规范与项目目录约定，没有安装其 CLI，也不声称运行了官方 CLI 验证。

## 新任务与规格演进

棕地接管本身是引导任务，按接管协议用 plan 和 validation 记录范围、确认及基线；之后的新需求按下列规模和生命周期规则处理，不为引导任务补空白需求文件。

1. 从相关能力规格定位已有规则，先明确本次增加、修改或取消哪些行为及验收场景；小修按规模简记。
2. 需要独立规划的任务在 `active/<feature>/` 保存 requirements 或 PRD、plan、validation，记录关联能力和条款 ID。任务 validation 是实际结果的唯一真值；既有源码与发行回执仍作为证据保留。
3. 按实际变化验证，保持目标环境、来源、失败和跳过记录。归档前把获验收的行为增量同步到唯一能力规格。
4. 仅在适用验收通过或用户书面签收带限结果后归档；提交、主线整合、推送和发布各按授权推进。

旧产品路径只提供兼容路由；历史原文和旧 Q2 记录原地冻结。读取例外及执行优先级见 [AGENTS](../AGENTS.md)。BATCH-001、DEV-009 等外部任务按用户决定在原树收尾，指针见 [external-work.md](external-work.md)。
