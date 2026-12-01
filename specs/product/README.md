# 现行产品规格

本目录是已确认产品行为、数据、安全、异常与验收要求的唯一维护位置，承接冻结的 1.65。规格规定应满足的目标，不是已部署能力或用户验收清单；实现差异和外部在研任务见 [状态指针](../external-work.md)。工程流程与读取优先级由 [AGENTS](../../AGENTS.md) 管理，操作步骤留在 [专项指南](../../docs/README.md)。

## 格式与维护

每项能力使用 `spec.md`，以 Purpose、Requirements、稳定条款 ID 和 Scenario／WHEN／THEN 描述行为。规范强度保留原已确认合同，历史、建议和实施状态不能变成承诺。新变化按 [SDD 生命周期](../README.md#新任务与规格演进)在任务中明确增量，验收后更新唯一能力规格。

本仓将长期规格根设置为 `specs/product/`，按领域／能力组织；这是现有 SDD 约定与 [OpenSpec 规格格式](https://github.com/Fission-AI/OpenSpec/blob/main/docs/concepts.md#specs)的明确映射，不是其默认 CLI 目录或官方 CLI 校验声明。

## 共同规则

- [数据、模型用途与隐私](core/data-safety/spec.md)
- [版本、交付与验收边界](core/delivery/spec.md)
- [维护状态、核心更新与恢复](core/maintenance/spec.md)
- [核心产品范围与协作](core/scope/spec.md)

## 诺拉

- [诺拉验收与证据边界规格](nora/acceptance/spec.md)
- [诺拉授权管理与结果反馈规格](nora/authorized-management/spec.md)
- [统一制卡与文件交付规格](nora/card-authoring/spec.md)
- [制卡变量引导与整体视觉规格](nora/card-variables-visuals/spec.md)
- [诺拉会话、账本与备份协助规格](nora/chat-ledger-backups/spec.md)
- [复杂可用成品交付规格](nora/complex-card-delivery/spec.md)
- [诺拉连接、首次体验与入口规格](nora/connection/spec.md)
- [诺拉资料库与世界管理规格](nora/content-operations/spec.md)
- [诺拉对话与人格规格](nora/conversation/spec.md)
- [诺拉诊断、恢复与核心自主更新规格](nora/maintenance/spec.md)
- [诺拉自身模型配置规格](nora/model-configuration/spec.md)
- [诺拉酒馆模型、外观与扩展协助规格](nora/models-extensions/spec.md)
- [故事档案页面与人格编辑规格](nora/profile-page/spec.md)
- [诺拉技能、产品包与受管内容规格](nora/skill-management/spec.md)
- [诺拉偏好、故事进度与记忆规格](nora/story-profile/spec.md)

## 酒馆

- [酒馆资料库与世界内容规格](tavern/content-library/spec.md)
- [酒馆插件、脚本与 MVU 规格](tavern/extensions/spec.md)
- [酒馆界面、阅读、交接与维护规格](tavern/interface-maintenance/spec.md)
- [剧情账本、备份与恢复规格](tavern/persistence/spec.md)
- [模型、消息与故事保存规格](tavern/story-play/spec.md)
- [世界生命周期与身份规格](tavern/world-lifecycle/spec.md)

## 来源与追溯

[迁移映射](migration-map.json)保存1.65来源SHA、章节分类及新去向。三个原字节文本由永久守卫校验，只供追溯，不是第二份可编辑规范：

- [共同原文](../../docs/product/history/20261201-product-1.65/README.md.txt)
- [诺拉原文](../../docs/product/history/20261201-product-1.65/nora.md.txt)
- [酒馆原文](../../docs/product/history/20261201-product-1.65/tavern.md.txt)

原main的1.54固定于 `931975f24fa1cfd0afdd27262e793ae3a83d4399`。原文相对路径按原工作树及[固定历史来源](../../docs/history/README.md)追溯；旧方案、授权和实施状态不扩大为当前验收。`anchorTargets`记录历史迁移去向，当前只保留被受保护模块/ADR实际消费的少量旧入口，其余旧锚点已退役。
