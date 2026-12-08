# 诺拉现行规格索引

这里维护产品 1.65 中诺拉的已确认目标行为。规格迁移保留原 N-01～N-19、N-Q01、PR 和 CF-C 标识；设计目标不表示能力已全部实现、已在当前 main 安装、已获真实模型／审美／目标环境验收或已经发布。

## 按能力读取

| 能力 | 规格 | 原覆盖范围 |
| --- | --- | --- |
| 诺拉对话与人格 | [conversation](conversation/spec.md) | N-01 |
| 诺拉连接、首次体验与入口 | [connection](connection/spec.md) | N-02、N-03、N-04 |
| 诺拉自身模型配置 | [model-configuration](model-configuration/spec.md) | N-05 |
| 诺拉授权管理与结果反馈 | [authorized-management](authorized-management/spec.md) | N-06、N-19 |
| 统一制卡与文件交付 | [card-authoring](card-authoring/spec.md) | N-07 |
| 制卡变量引导与整体视觉 | [card-variables-visuals](card-variables-visuals/spec.md) | N-07 |
| 复杂可用成品交付 | [complex-card-delivery](complex-card-delivery/spec.md) | N-07／CF-C01～08 |
| 诺拉资料库与世界管理 | [content-operations](content-operations/spec.md) | N-08、N-09 |
| 诺拉会话、账本与备份协助 | [chat-ledger-backups](chat-ledger-backups/spec.md) | N-10、N-11 |
| 诺拉酒馆模型、外观与扩展协助 | [models-extensions](models-extensions/spec.md) | N-12、N-13 |
| 诺拉偏好、故事进度与记忆 | [story-profile](story-profile/spec.md) | N-14、N-Q01 |
| 故事档案页面与人格编辑 | [profile-page](profile-page/spec.md) | N-15 |
| 诺拉技能、产品包与受管内容 | [skill-management](skill-management/spec.md) | N-16 |
| 诺拉诊断、恢复与核心自主更新 | [maintenance](maintenance/spec.md) | N-17、N-18 |
| 诺拉验收与证据边界 | [acceptance](acceptance/spec.md) | PR-06、PR-07、PR-08、PR-10、N-AC |

## 规则与实施状态

共同产品、数据、维护与交付合同分别在[范围](../core/scope/spec.md)、[数据安全](../core/data-safety/spec.md)、[维护](../core/maintenance/spec.md)和[交付](../core/delivery/spec.md)维护。诺拉规格只定义该入口的具体行为；酒馆内部规则按对应酒馆规格处理。

BATCH-001、DEV-009（含 DEV-005～008）的源码与本机回归已合入本地 `main`，原 `a784`、`2ddb` 工作树已清理；实机、整体用户与审美验收仍独立跟踪，具体状态以[外部任务指针](../../external-work.md)表格与对应归档验收记录为准。本目录不导入实现或改变冻结任务范围。冻结原文中的 N-D01～08、实测段落和修订历史保留在[原文快照](../../../docs/product/history/20261201-product-1.65/nora.md.txt)，属于来源与原时点证据，不构成今天的完成声明。

本目录使用本仓 `specs/product/<domain>/<capability>/spec.md` 组织长期规格，并采用 Requirement／Scenario、WHEN／THEN 格式；它不是 OpenSpec CLI 默认目录，也未凭格式迁移声称运行过该 CLI 验证。
