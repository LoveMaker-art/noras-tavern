# Nora Tavern 功能树与路线图

## 故事与内容

- [x] 既有世界、资料库、角色、故事生成及保存入口由核心源码维护；平台与组合验收按原证据范围理解。
- [x] 既有剧情账本、聊天备份和恢复能力分别维护状态与数据保护合同。
- [x] 合入 `nora-cardforge` 统一 ST／NT 制卡、前端视觉参考、完整变量规则投影与 MVU 结算引擎（含双端代表作示例与本机合约/单测全绿，见 [归档验收](archive/2026-12-02-dev009-cardforge-integration/validation.md)）。
- [ ] 复杂 ST／NT 制卡交付的真实模型长线游玩与用户审美终审 **[下一顺位]**（实机与审美签收独立于本机源码回归，见 [外部任务状态](external-work.md)）。

## 诺拉与产品协作

- [x] 既有 Nora、MCP、Story Profile、技能库和实例维护入口由各自唯一源码负责。
- [x] 合入 BATCH-001 系统技能与部署改造（`nora-updater`、`tavern`、`tavern-ops` 及安装/更新/发布回归通过；实机端到端与用户验收另立边界，见 [归档验收](archive/2026-12-02-batch-001-skills-integration/validation.md)）。
- [ ] 独立 ST 从零或已有实例接入、配置、原生操作及维护的支持范围继续收敛；不将技能存在当完整产品已交付。

## 工程与维护

- [x] 完成全面文档清理：实际删除24份过期/冗余文件，4必要兼容页仅保留8个活ID，已验证并合入本地main（[删除清单](archive/2026-12-01-documentation-consolidation/plan.md)、[验收](archive/2026-12-01-documentation-consolidation/validation.md)）。

- [x] 核心／桌面作者分离、固定共享输入与核心验证入口已存在；原发行与平台验收范围保留。
- [x] 在独立分支完成产品规格、SDD控制层、历史兼容与最小门禁迁移并验证（[接管验收](archive/2026-12-01-brownfield-sdd/validation.md)）。
- [x] 用户最终签收 SDD 迁移，已整合到本地 main 并在该工作树启用最小门禁。
- [x] 原开发树 `BATCH-001` 与 `DEV-009` 作者源码已分别核验并合入本地 `main`（[BATCH-001 归档](archive/2026-12-02-batch-001-skills-integration/validation.md)、[DEV-009 归档](archive/2026-12-02-dev009-cardforge-integration/validation.md)）。
