# BATCH-001 主线合入计划

- [x] 从干净 `main`（`f3a4df59`）新建功能分支 `feature/batch-001-skills-integration`，确认 `1cd3835c..main` 与 `a784` 业务源码零文件冲突
- [x] 从 `a784` 无损迁移 37 份 BATCH-001 源码/技能/测试文件（35 份新增/更新 + 2 份旧 `tavern-updater` 文档删除），并按 BATCH-001 范围同步 `nora/AGENTS.md`（不混入 `DEV-005..009` 制卡实现与旧交接副本）
- [x] 运行根 `npm test`、核心部署消费者回归 `node tooling/checks/verify-core.mjs`、相关 engine 合同测试与 SDD 暂存/规格检查，全部通过
- [x] 更新 `specs/roadmap.md`、`specs/external-work.md`、`specs/tech.md` 登记 BATCH-001 主线源码合入与未验边界，将全部命令与实证写入 `validation.md`
- [x] 验收通过后归档至 `specs/archive/2026-12-02-batch-001-skills-integration/`，按规范提交并合入本地 `main`
