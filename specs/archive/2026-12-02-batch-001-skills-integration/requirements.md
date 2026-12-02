# BATCH-001 系统技能与部署改造合入主线

## 问题与依据

外部开发工作树 `~/.codex/worktrees/a784/tavern`（分支 `codex/skill-packages-development-20261112`，基点 `1cd3835c`）已实现并本地验证了 BATCH-001 系统技能包及配套部署改造（DEV-001 ~ DEV-003 及 `nora/AGENTS.md` 边界修正），尚未合入 SDD 升级后的本地 `main`（`f3a4df59`）。用户于 2026-12-02 明确指令“先进行第一个工作流的合并”。

## 用户目标

将 `a784` 中已完成的 BATCH-001 系统技能与部署更新实现无损合入本地 `main`，同时与 `2ddb` 中持续演进的 `nora-cardforge`（DEV-009）解耦，保持 SDD 工程入口、产品规格、既有测试与门禁全部通过。

## 规则与需求

关联现行产品规格（均为既有已确认规则，本次仅合入对应实现，不改变产品规则）：

- `nora-updater` 默认核心更新技能及旧 `tavern-updater` 委托与兼容迁移：[维护与更新规格](../../product/nora/maintenance/spec.md)
- `tavern` 日常操作边界与诺拉自主调度：[授权管理规格](../../product/nora/authorized-management/spec.md)
- `tavern-ops` 运维恢复语义与实例参数传递：[技能管理规格](../../product/nora/skill-management/spec.md)

## 范围

- **必须合入**：`a784` 独有的 37 份 BATCH-001 实现与测试文件（`nora/skills/system/nora-updater/`、`nora/skills/system/tavern-updater/` 委托迁移、`nora/skills/creative/tavern/`、`nora/skills/creative/tavern-ops/`、`nora/skills/INSTALL.md`、`nora/hooks/tavern-liveware-register/`、`deployment/`、`tooling/release/`、`tests/deployment/`、`app/engine/sillytavern/tests/`）以及 `nora/AGENTS.md` 的 BATCH-001 职责增量。
- **必须保留**：本地 `main` 的根 `AGENTS.md`、`CONTEXT.md`、`specs/product/` 全部能力规格、文档清理结果及 `.githooks/` 门禁，以及 `1cd3835c..main` 之间的核心运行时修复（如 `deployment/shared/runtime_process.py`）。
- **明确不做（留待第二工作流或独立授权）**：
  - 不导入 `a784` 中的旧版 `nora-cardforge/` 改动（由 `2ddb` 的更新版本承接）；
  - 不导入 `a784` 中的 `docs/handoffs/`、`docs/reports/`、`docs/verification/` 过程交接副本；
  - 不自动推送远端、发布或部署；合入前不删除 `a784` 工作树，待验证合入并另行确认后清理。

## 验收

1. 根测试 `npm test` 全部通过；
2. 核心部署验证 `node tooling/checks/verify-core.mjs`（含新增 `test_updater_skill_migration.py` 与全部更新/安装/运维回归）通过；
3. SDD 规格校验 `node .githooks/verify-specs.mjs`、`.githooks/tests/staged.test.mjs` 与暂存门禁 `sh .githooks/pre-commit` 通过；
4. 如实区分本机源码/部署回归与远端云端实机/用户验收边界，不以本机测试代替未执行的实机验收。
