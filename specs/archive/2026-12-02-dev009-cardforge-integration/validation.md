# DEV-009 制卡技能主线合入验证记录

- 日期：2026-12-02（Asia/Shanghai）
- 分支：`feature/dev009-cardforge-integration`（基点 `main` @ `ba9f97d9`）
- 来源：`~/.codex/worktrees/2ddb/tavern`（`codex/cardforge-complex-delivery-20261126`，原基点 `1cd3835c`）
- 环境：macOS arm64、Node.js `24.22.2`、npm `11.19.1`；技能测试开发依赖通过隔离目录 `.cache/cardforge-test-deps/node_modules` 提供（`zod@4.1.11`、`yaml@2.8.1`、`lodash@4.17.21`，未向 `nora/skills/` 目录写入 `node_modules`）

## 合入范围核对

- 合入 53 份作者源改动：
  - `nora/skills/creative/nora-cardforge/` 全部 52 份更新/新增文件（前端视觉风格参考与上游许可 `LICENSES/CICATAVERN-AGPL-3.0.txt`、ST／NT 双目标制作文档与工具、完整变量规则投影与 MVU 编译／确定性结算引擎 `src/mvu/`、双端阅读器示例与 `river-station` 复杂代表作双端示例、`tests/frontend-design.test.js`、`dual-target.test.js`、`complex-contract.test.js`、`settlement.test.js`）
  - `nora/AGENTS.md`：同步 `nora-cardforge` 统一 ST／NT 制卡分工条款，同时完整保留已合入的 `BATCH-001` 诺拉自主调度与 `nora-updater` 条款
- 未导入 `2ddb` 的 `START_HERE.md`、旧根 `AGENTS.md`、旧 `docs/product/` 及 `docs/handoffs|reports|verification/` 过程交接副本。

## 实际自动化验证证据

| 验收项 | 实际执行命令 | 结果 |
| --- | --- | --- |
| `nora-cardforge` 全套单测与合约测试 | `NODE_PATH="$PWD/.cache/cardforge-test-deps/node_modules" npm --prefix nora/skills/creative/nora-cardforge test` | 退出码 `0`：`smoke.js` 通过 + 10 个测试套件共 **73 通过 / 0 失败 / 0 跳过** |
| `nora-cardforge` 运行时 Zod 集成测试 | `NODE_PATH="$PWD/.cache/cardforge-test-deps/node_modules" npm --prefix nora/skills/creative/nora-cardforge run test:runtime` | 退出码 `0`：**1 通过 / 0 失败 / 0 跳过** |
| `nora-cardforge` 便携卡集成测试 | `NODE_PATH="$PWD/.cache/cardforge-test-deps/node_modules" npm --prefix nora/skills/creative/nora-cardforge run test:portable` | 退出码 `0`：**1 通过 / 0 失败 / 1 跳过**（需外部 `NORA_MVU_SOURCE_DIR` 与 `NORA_UPSTREAM_ZOD_PATH` 的跨仓库 PNG 用例未在默认单仓环境配置） |
| 根源码、固定输入与全仓文档合同 | `npm test` | 退出码 `0`：**11 通过 / 0 失败 / 0 跳过**（覆盖新增 `nora-cardforge` Markdown 文件与锚点） |
| 发布来源白名单与引擎单进程合同 | `node tooling/run.mjs node --test app/engine/sillytavern/tests/nora-release-source.test.mjs app/engine/sillytavern/tests/nora-single-process-contract.mjs` | 退出码 `0`：**11 通过 / 0 失败 / 0 跳过** |
| SDD 工程钩子与规格校验 | `node --test .githooks/tests/staged.test.mjs`、`node .githooks/verify-specs.mjs`、`sh .githooks/pre-commit` | 退出码 `0`：钩子回归 **9/9 通过**；**25/25** 能力规格有效；实际暂存快照门禁通过 |

## 未验与操作边界

- 本次验证证明了 `nora-cardforge` 源码、发布打包白名单、文档链接及本机 75 项自动化用例在 `main` 上全部通过；**不替代**真实模型长线复杂卡自主创作、ST／NT 实机多轮游玩验收及用户对界面审美的签收（原 `2ddb` 交付样本《雾汀渡口·夜航》截图与成品仍保留在 `~/.codex/worktrees/2ddb/tavern/.cache/dev009/` 待用户决定处置）。
- 本次仅完成本地 `main` 整合，未执行远端 `git push`、发布、部署或删除 `2ddb` 工作树。
