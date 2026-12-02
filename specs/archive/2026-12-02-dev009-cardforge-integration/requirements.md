# DEV-009（含 DEV-005～008）统一制卡技能 `nora-cardforge` 合入主线

## 问题与依据

外部开发工作树 `~/.codex/worktrees/2ddb/tavern`（分支 `codex/cardforge-complex-delivery-20261126`，基点 `1cd3835c`）承接了 `DEV-005～DEV-009` 的完整 `nora-cardforge` 制卡技能实现（前端视觉参考、统一 ST／NT 双目标制作、完整变量规则投影、MVU 编译与确定性结算引擎及 `river-station` 双端复杂代表作示例），尚未合入 SDD 升级且已合入 `BATCH-001` 的本地 `main`（`ba9f97d9`）。用户于 2026-12-02 明确指令合入第二个工作流。

## 用户目标

将 `2ddb` 中最新版本的 `nora-cardforge` 技能代码、参考文档、双端示例、MVU 引擎与自动化测试无损合入本地 `main`，并同步 `nora/AGENTS.md` 的制卡分工条款，同时如实保留未完成的真实模型长线游玩与用户审美验收边界。

## 规则与需求

关联现行产品规格（均为 1.65 已确认行为合同，本次仅合入对应技能实现，不改变产品规则）：

- 制卡统一入口、已有卡原样导入与润色边界：[角色与世界卡制作规格](../../product/nora/card-authoring/spec.md)
- 变量定义、前端视觉风格参考与正文一体化阅读页：[卡变量与视觉规格](../../product/nora/card-variables-visuals/spec.md)
- 复杂可玩卡规则投影、确定性结算与双端代表作：[复杂卡交付规格](../../product/nora/complex-card-delivery/spec.md)

## 范围

- **必须合入**：`2ddb` 中全部 52 份 `nora/skills/creative/nora-cardforge/` 作者源文件（含新增参考、视觉/复杂卡双端示例、MVU 引擎、`LICENSES/`、脚本及全部测试）与 `nora/AGENTS.md` 中的 `nora-cardforge` 技能分工条款。
- **必须保留**：本地 `main` 的根 `AGENTS.md`、`CONTEXT.md`、`specs/product/`、`.githooks/`、`BATCH-001` 已合入的 `nora-updater`／`tavern`／`tavern-ops` 及 `nora/AGENTS.md` 中的 `BATCH-001` 改动。
- **明确不做**：
  - 不导入 `2ddb` 中的 `START_HERE.md`、旧根 `AGENTS.md`、旧 `docs/product/` 与 `docs/handoffs|reports|verification/` 过程交接副本；
  - 不将本机技能单测和源码合入冒充为真实模型多轮复杂卡游玩验收或用户审美签收；
  - 不自动推送远端、发布或删除 `2ddb` 工作树（等合入验证完成并由用户确认后再决定 `2ddb` 及其 `.cache/dev009/` 交付包的处置）。

## 验收

1. `nora-cardforge` 自身全套自动化测试 `npm --prefix nora/skills/creative/nora-cardforge test` 全部通过；
2. 根测试 `npm test`（含全仓 Markdown 文件与锚点校验）全部通过；
3. 受影响的发布与单进程合同测试 `node tooling/run.mjs node --test app/engine/sillytavern/tests/nora-release-source.test.mjs app/engine/sillytavern/tests/nora-single-process-contract.mjs` 全部通过；
4. SDD 门禁 `.githooks/tests/staged.test.mjs`、`node .githooks/verify-specs.mjs` 与 `sh .githooks/pre-commit` 全部通过。
