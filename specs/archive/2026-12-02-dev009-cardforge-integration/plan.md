# DEV-009 制卡技能主线合入计划

- [x] 从干净 `main`（`ba9f97d9`）新建功能分支 `feature/dev009-cardforge-integration`，确认 `2ddb` 的 52 份 `nora-cardforge` 文件与 `main` 零源码冲突
- [x] 从 `2ddb` 无损迁移全部 52 份 `nora/skills/creative/nora-cardforge/` 文件，并在保留 `BATCH-001` 条款前提下同步 `nora/AGENTS.md` 的 `nora-cardforge` 职责说明
- [x] 运行 `nora-cardforge` 全套单测与合约测试、根 `npm test`、发布/单进程引擎合同测试及 SDD 暂存/规格检查，全部通过
- [x] 更新 `specs/roadmap.md`、`specs/external-work.md`、`specs/tech.md` 登记 `nora-cardforge` 源码合入与剩余实机/审美未验边界，将全部命令与实证写入 `validation.md`
- [x] 验收通过后归档至 `specs/archive/2026-12-02-dev009-cardforge-integration/`，按规范提交并合入本地 `main`
