# BATCH-001 主线合入验证记录

- 日期：2026-12-02（Asia/Shanghai）
- 分支：`feature/batch-001-skills-integration`（基点 `main` @ `f3a4df59baae97338e1b2185a7ad3f0813d23f39`）
- 来源：`~/.codex/worktrees/a784/tavern`（`codex/skill-packages-development-20261112`，原基点 `1cd3835c68eec9b5c88766fa44ec2242e9fa6921`）
- 环境：macOS arm64、Node.js `24.22.2`、npm `11.19.1`、Python `3.11.15`（`.cache/test-venv`：`psutil 7.0.0`、`PyYAML 6.0.2`、`python-dotenv 1.2.2`、`requests 2.33.0`）、固定维护输入锁 `ed602cb6fd1b5eea023b4d169c8cad8db12c7f6fe9bd18da827f5c3a4b83246b`

## 合入范围核对

- 合入 38 份作者源改动：
  - 新增 `nora/skills/system/nora-updater/`（3 份）与 `tests/deployment/test_updater_skill_migration.py`（1 份）
  - 删除已退役的 `nora/skills/system/tavern-updater/SKILL.md`、`references/release-compatibility.md`（保留并更新委托入口 `scripts/update.py`）
  - 更新 `nora/AGENTS.md`（按 BATCH-001 边界同步，未混入未合入的 DEV-006～009 制卡宣称）、`nora/skills/INSTALL.md`、`tavern`、`tavern-ops`、`nora/hooks/tavern-liveware-register/`、`deployment/`（9 份）、`tooling/release/`（2 份）、`tests/deployment/`（9 份）及 `app/engine/sillytavern/tests/`（2 份）
- 与 `1cd3835c..main` 业务源码零文件冲突；未导入 `a784` 旧版 `nora-cardforge/`（由 `2ddb` 承接）与 `docs/handoffs|reports|verification/` 过程副本。

## 实际自动化验证证据

| 验收项 | 实际执行命令 | 结果 |
| --- | --- | --- |
| 根源码、固定输入与文档合同 | `npm test` | 退出码 `0`：11 通过 / 0 失败 / 0 跳过（含全仓 Markdown 链接与锚点检查） |
| 修改的引擎发布与单进程合同 | `node tooling/run.mjs node --test app/engine/sillytavern/tests/nora-release-source.test.mjs app/engine/sillytavern/tests/nora-single-process-contract.mjs` | 退出码 `0`：11 通过 / 0 失败 / 0 跳过 |
| 核心部署消费者全套验证（Node + Python） | `NORA_TEST_PYTHON="$PWD/.cache/test-venv/bin/python" node tooling/checks/verify-core.mjs` | 退出码 `0`（`.cache/core-source-result.json` `passed: true`）：Node 13 套件 437 通过 / 0 失败 / 0 跳过；Python 1,062 运行 / 0 失败 / 101 平台条件跳过（62.683s，含新增 `UpdaterSkillMigrationTests` 全通过） |
| SDD 工程钩子与规格校验 | `node --test .githooks/tests/staged.test.mjs`、`node .githooks/verify-specs.mjs`、`sh .githooks/pre-commit` | 退出码 `0`：钩子回归 9/9 通过；25 项能力规格全部有效；实际暂存区快照门禁通过 |

## 未验与操作边界

- 本次验证覆盖 macOS arm64 本机源码、固定共享输入与部署消费者回归，**不包含** Linux 云端真实实例、Windows 原生入口、真实 Hermes 运行时或真实模型的端到端实测，也不替代整批用户验收。
- 本次仅完成本地 `main` 整合，未执行远端 `git push`、发布、部署或删除原 `a784` 工作树。
