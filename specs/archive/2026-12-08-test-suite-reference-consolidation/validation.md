# 测试套件与引用定向收拢验证

## 当前状态

B1～B10 与 B11～B13 均已完成无损迁移、引用维护、独立复核和各批次完整门禁，分别以 `8fac7cfec610294d5152b4e990f15fd40a6928c5`、`6bda316c0f9848b6e4df806a661f40248065936c` 快进合回本地 main。工作流已完成，剩余编号为空；本任务规定验收通过并归档。

## 来源

- 用户确认：2026-12-08，“按照你的建议处理吧”。
- 仓库准备前基线：`4ce12a0208a86ce39b7d9c641c67a732b868a23c`。
- 既有审查：cleanup-tavern-20261208-163212；29 份保留文件及精确引用由主会话只读核对。
- 原 1.65 产品规格与固定共享输入继续保留；本任务只迁移测试与必要引用。

## 准备检查

- 已在唯一工具作者 `/Users/sorrymakerx/.t3/workflows/repo-cleanup.ts` 增补固定继续清单，校验文件摘要、项目、基线、批准会话和精确路径；归档例外仅接受清单内的 Markdown 文件，普通运行默认红线保持。
- 固定清单继续入口由本次运行的 `node2-approved-continuation` 节点完成校验；未在 completedIds 中声明完整完成的条目继续留在待办，不由整层通过替代单项完成。
- 原工具备份：`/private/tmp/repo-cleanup-before-approved-continuation-20261208.ts`。
- 工具实际函数检查：`node --test /private/tmp/nora-approved-continuation-check.mjs`，5 项通过，覆盖摘要与会话/基线冲突、越界路径、未授权归档及秘密文件拒绝。
- TypeScript 转换后的完整工作流语法检查通过；最初直接使用 `node --check` 无法解析 TypeScript，未据此判定工作流语法有效。
- 仓库文档准备检查：`npm test` 11 项通过、`git diff --check` 通过。生产源码、测试和固定输入尚未修改。
- 暂存守卫首次拒绝三份新文档的多余末尾空行；修正后 `sh .githooks/pre-commit` 通过。25 项能力规格校验通过。

## 分批结果

| 范围 | 实施 | 独立复核 | 实际检查 | 本地整合 |
| --- | --- | --- | --- | --- |
| B1～B10 | 完成无损迁移与引用维护 | OmO 通过，无阻断、越界或覆盖等价缺口 | 受影响 190 项通过；完整门禁 7 阶段通过；主线文档检查通过 | `8fac7cfe` 快进合入本地 main |
| B11～B13 | 无损迁移与引用维护完成 | OmO 通过，无阻断、越界或覆盖等价缺口 | 受影响 Python 58 / MCP 11 项通过；本批完整门禁 7 阶段通过；根 npm test 11 项通过 | `6bda316c` 快进合入本地 main |

## 验收要求

逐条记录原测试/场景到目标用例；保留断言、skip/skipUnless、超时、临时数据和进程清理。实际门禁绑定同一源码、固定输入、环境与提交；通过、失败、跳过和未验分别报告。七份独立保留入口不得改动。

## 第一批实施与等价核对（2026-12-08）

- 执行基线：`05e8c27f2419a63269c607251bcfec369649f760`，分支 `replanning/cleanup-20261208-180043-b1`；起始工作区干净。
- 25 份原入口收拢至 11 个主域文件，退役 16 个碎片入口。每个原入口单独保持夹具与词法作用域，按 `await describe` 顺序执行；已有合并块保持原文。没有语义删重，没有增加 skip/only 或弱化断言。
- [逐用例追溯](migration.md#第一批逐用例追溯)登记全部 165 处 `test()` / `t.test()` 注册表达式，包含模板名称所代表的原循环全部场景；实际展开数由运行器记录，不能以注册数代替。25 份原文件的非导入 AST 等价；132 处转换导入逐项核对原模块、默认/命名/命名空间绑定。模板字符串内容不变；两处原语言副作用导入保持在模块首部，先于 UI 依赖初始化。
- 七份明确保留入口与基线逐字节一致；本批变更路径全部属于白名单。归档覆盖文件除测试入口行与新增追溯节以外逐字节不变，原来源、324 条需求、结论与未验边界保持。
- 基线迁移探针按预期失败：16 个获准退役入口仍存在；迁移后全部消失，全部注册表达式在承接文件中各匹配一次。临时清单、完整 AST 核对收据和逐项映射分别位于 `/private/tmp/nora-cleaner-b1-baseline.json`、`/private/tmp/nora-cleaner-b1-equivalence.json`、`/private/tmp/nora-cleaner-b1-coverage.json`，均不入 Git。

## 第一批实际检查

- 受影响首跑失败：从投影根直接调用 Node，190 项中通过 180、失败 10、跳过 0。7 项因引擎相对资源目录错误，2 项因未选择已准备的 Python 环境而缺少 yaml；另 1 项发现迁移后的语言夹具加载晚于已缓存的 UI 模块。原 matcher、场景及业务源码未改。
- 修正受影响调用：经 `checkCoreTestEnvironment` 选择合格环境，使用 `tooling/run.mjs` 投影源码，在投影引擎目录以 `node --test --test-concurrency=1` 执行全部 11 个目标套件。语言副作用导入提升至模块首部，恢复原导入初始化顺序。结果：190 项通过、0 失败、0 取消、0 跳过、0 todo，33 个 suite；日志 `/private/tmp/nora-cleaner-b1-affected-corrected.log`，源码收据 `/private/tmp/nora-cleaner-b1-affected-corrected.json`。首跑失败日志与收据保留为同前缀的 `affected.log`、`affected.json`，不以重跑覆盖失败记录。
- 根 `npm test`：引用与逐用例映射补齐后最终一次 11 项通过、0 失败、0 跳过，日志 `/private/tmp/nora-cleaner-b1-npm-test-final.log`；早期一次同为 11 项通过，日志 `/private/tmp/nora-cleaner-b1-npm-test.log`。
- `node .githooks/verify-specs.mjs`：25 项能力规格有效；`git diff --check` 通过。
- 完整 `node tooling/checks/core-source-gate.mjs` 只运行一次：退出 0，`passed: true`，7 阶段均退出 0；无 `sourceChanged` 或 `mixedInputs`。本批测试、映射及引用在运行前已固定，门禁运行期间受管文件冻结。结果日志 `/private/tmp/nora-cleaner-b1-core-source-gate.log`，资格收据 `.cache/core-qualification.json`，另保存 `/private/tmp/nora-cleaner-b1-core-qualification.json`；核心消费者收据另存 `/private/tmp/nora-cleaner-b1-core-source-result.json`，汇总与同一身份的投影收据路径保存在 `/private/tmp/nora-cleaner-b1-gate-evidence.json`。

| 门禁阶段 / 子运行 | 通过 | 失败 | 跳过 |
| --- | --- | --- | --- |
| backup-safety 引擎专项 | 190 | 0 | 1 |
| backup-safety MCP 专项 | 5 | 0 | 0 |
| repository-and-delivery | 195 | 0 | 0 |
| core-consumers JavaScript | 437 | 0 | 0 |
| core-consumers Python（1062 项） | 961 | 0 | 101 |
| mcp-unit（含 TypeScript 构建） | 36 | 0 | 0 |
| mcp-integration（含 TypeScript 构建） | 2 | 0 | 0 |
| story-profile Python | 87 | 0 | 0 |
| tavern-workflows Node（1556 项，90 suite） | 1539 | 0 | 17 |

Tavern 后续公共资源构建及全部既有合约入口通过（日志含 `nora-contracts=PASS count=7`）。上表按实际子运行计数，备份专项与全量 Tavern 中的相同场景不视作不同覆盖。受影响套件无跳过；门禁中的跳过均来自保留的原条件。Python 跳过涉及 Hermes 源码或原生运行环境缺失、第二可写文件系统及 Windows/Linux 专属能力；Node 跳过包括原生 Windows 替换锁、125 秒长时用例和 MVU／真实模型相关用例，逐项名称保存在完整日志，未计作已验。

## 第一批源码及环境身份

- 门禁 `sourceDigest`：`76e8dc98a45761f6c2bc14c98836229691037d07773d01094aa8a2768c0d26a6`，提交 `05e8c27f2419a63269c607251bcfec369649f760`，`dirty: true`（本批获准的未提交迁移）。全部核心消费者及四份投影运行收据使用同一 sourceDigest 和提交。
- 固定输入锁 SHA256：`ed602cb6fd1b5eea023b4d169c8cad8db12c7f6fe9bd18da827f5c3a4b83246b`；维护输入制品 SHA256：`127627ccfe6a871b7ec6c89fb3a351cb4028d30b06a1baab2d6316e0cf5bfec4`，唯一作者提交 `0725218d0b57cd7931edc20fbdef4008e33b722c`。没有更新锁文件或外部输入。
- 实际环境：darwin arm64，Node 24.22.2、npm 11.19.1、Python 3.11.15；使用本树 `.cache/test-venv/bin/python`，psutil 7.0.0、PyYAML 6.0.2、requests 2.33.0。
- 门禁结束后只在本 `validation.md` 补录收据与实际结果；上述 sourceDigest 对应运行时的完整受管快照。补录后的完整快照摘要及仅本文件变化的逐文件核对另存 `/private/tmp/nora-cleaner-b1-post-evidence.json`，不将文档补录冒称为门禁已运行的同一完整摘要；测试、实现、映射、引用及固定输入保持门禁所验字节。没有为补录文档重复运行完整门禁。

## 未验范围

本任务只验证本次实际源码及固定输入下的自动化路径；真实模型、原生账号、目标平台、部署及用户体验未验。执行 Agent 没有自行暂存、提交或合并；工作流在两批独立复核与硬守卫通过后完成提交和主线整合，未推送、发布或部署。

## 第一批工作流收口补录

主会话依据已完成的工作流节点补录：硬守卫通过、无红线变化或新增跳过、无新断链；独立复核批准且覆盖等价为真。复核实读 68 个退役入口用例体及 97 个既有目标用例，记录零遗漏、零篡改，并独立实跑受影响套件为 190 通过、0 失败、0 跳过。归档例外仅维护 15 处入口链接及追加迁移映射，原需求和未验边界保留。`node5-b1-local-merge-finish` 确认快进合入 `8fac7cfe`，主线校验通过。

## 第二批实施与等价核对（2026-12-08）

- 执行基线：`39115418674bcd3b57829bbcc2e482ad76efd718`，分支 `replanning/cleanup-20261208-181627-b2`；起始工作区干净，保留第一批结果与主线整合记录。
- B11 将 `GreetingTemplateTests` 原类并入 `test_liveware_greeting_order.py`，保留原来三个问候顺序 / 网关 / 通知类及全部方法。B12 将 `UpdateErrorDiagnosticTests` 十个方法和辅助方法整体并入 `test_update_operation_safety.py`，保留原有安全类四个方法；精确栈文件名断言随实际文件迁移。原生启动证据只改动态子进程的导入模块，真实执行者、锁、隔离和清理路径保持。B13 的真实 stdio→HTTP、CSRF 及整份文本预算用例进入 `story progress stdio` 顺序块；既有两个主域块逐字节保持。三个原碎片入口退役，没有语义删重、新增 skip/only 或断言弱化。
- [第二批逐用例追溯](migration.md#第二批逐用例追溯)记录全部 50 处原方法 / 注册表达式（39 个 Python 方法、11 个 MCP 注册用例），另登记原生证据套件 19 个方法。Python 六个原类的 AST 等价（仅规范化一处实际栈文件名）；原生证据文件除一行嵌入导入以外逐字节一致。MCP 原 stdio 注册表达式的 AST 等价，九处动态导入与原模块及绑定一致。基线探针先按预期因三个原入口仍存在而失败，迁移后全部退役且每个原测试均有唯一归属。
- 七份独立保留套件逐字节未改；归档例外只改三行测试入口并追加第二批追溯，保留原来源、324 条需求、结论、未验边界和第一批映射。`CONTRIBUTING.md` 中既有目标命令保持；它与 `tests/deployment/README-nora-acceptance.md` 没有待迁移的旧入口引用，因此未制造无效修改。
- 临时基线、Python / MCP 等价收据及逐项映射：`/private/tmp/nora-cleaner-b2-baseline.json`、`/private/tmp/nora-cleaner-b2-python-equivalence.json`、`/private/tmp/nora-cleaner-b2-mcp-equivalence.json`、`/private/tmp/nora-cleaner-b2-coverage.json`，不入 Git。

## 第二批实际检查

- 受影响 Python：经 `checkCoreTestEnvironment` 选择本树合格环境，用 `tooling/run.mjs` 投影源码，串行执行问候顺序（含正文）、更新安全（含诊断）和原生启动证据三个套件。58 项通过、0 失败、0 跳过；真实 Node 失败经受管 Python 执行者、安装桥及 fault packet 的诊断链实跑通过。日志 `/private/tmp/nora-cleaner-b2-affected-python.log`，同源投影收据 `/private/tmp/nora-cleaner-b2-affected-python.json`。
- 受影响 MCP：同一已准备环境经 `tooling/run.mjs` 执行 TypeScript 构建及合并后 `story-progress.test.mjs`；11 项通过、0 失败、0 取消、0 跳过、0 todo，3 个 suite。真实 stdio→HTTP、CSRF、整份预算及无效查询在 HTTP 前拒绝的用例通过。日志 `/private/tmp/nora-cleaner-b2-affected-mcp.log`，同源投影收据 `/private/tmp/nora-cleaner-b2-affected-mcp.json`。
- 完整 `node tooling/checks/core-source-gate.mjs` 只运行一次：退出 0，`passed: true`，7 阶段均退出 0；没有 `sourceChanged` 或 `mixedInputs`。门禁运行期间受管文件冻结，所有核心消费者及四份投影收据使用同一 sourceDigest、提交与固定输入。日志 `/private/tmp/nora-cleaner-b2-core-source-gate.log`，资格及核心消费者收据另存 `/private/tmp/nora-cleaner-b2-core-qualification.json`、`/private/tmp/nora-cleaner-b2-core-source-result.json`；同源汇总及逐阶段统计保存在 `/private/tmp/nora-cleaner-b2-gate-evidence.json`、`/private/tmp/nora-cleaner-b2-gate-summary.json`。原 `.cache` 收据继续保留。
- 门禁后根 `npm test`：11 项通过、0 失败、0 取消、0 跳过、0 todo，日志 `/private/tmp/nora-cleaner-b2-npm-test.log`。`node .githooks/verify-specs.mjs` 验证 25 项能力规格；白名单、归档精确差异及 `git diff --check` 通过，未暂存。

| 门禁阶段 / 子运行 | 通过 | 失败 | 跳过 |
| --- | --- | --- | --- |
| backup-safety 引擎专项 | 190 | 0 | 1 |
| backup-safety MCP 专项 | 5 | 0 | 0 |
| repository-and-delivery | 195 | 0 | 0 |
| core-consumers JavaScript | 437 | 0 | 0 |
| core-consumers Python（1062 项） | 961 | 0 | 101 |
| mcp-unit（含 TypeScript 构建） | 36 | 0 | 0 |
| mcp-integration（含 TypeScript 构建） | 2 | 0 | 0 |
| story-profile Python | 87 | 0 | 0 |
| tavern-workflows Node（1556 项，90 suite） | 1539 | 0 | 17 |

Tavern 后续公共资源构建及既有合约入口全部通过（`nora-contracts=PASS count=7`）。上表按实际子运行计数；重复执行的备份专项不算新增覆盖。受影响套件无跳过；完整门禁跳过来自原条件，包括 Hermes / 原生环境缺失、第二可写文件系统、Windows/Linux 专属能力、125 秒长时场景及 MVU / 真实模型前提，原名称和条件均保留在完整日志，不计作已验。

## 第二批源码及环境身份

- 门禁 `sourceDigest`：`68ec68b0bf98946960337be2409a391b9af970bb5a144c308d6ce2fb66e58b53`，提交 `39115418674bcd3b57829bbcc2e482ad76efd718`，`dirty: true`（本批获准的未提交迁移）。门禁前完整源码身份保存于 `/private/tmp/nora-cleaner-b2-pre-gate-identity.json`，与各投影身份逐项核对。
- 固定输入锁 SHA256：`ed602cb6fd1b5eea023b4d169c8cad8db12c7f6fe9bd18da827f5c3a4b83246b`；维护输入制品 SHA256：`127627ccfe6a871b7ec6c89fb3a351cb4028d30b06a1baab2d6316e0cf5bfec4`，唯一作者提交 `0725218d0b57cd7931edc20fbdef4008e33b722c`。锁文件和输入未更新。
- 实际环境：darwin arm64，Node 24.22.2、npm 11.19.1、Python 3.11.15；使用本树 `.cache/test-venv/bin/python`，psutil 7.0.0、PyYAML 6.0.2、requests 2.33.0。
- 门禁结束后仅本 `validation.md` 补录实际结果；本批测试、实现、映射、引用和固定输入保持门禁所验字节。补录后的完整快照摘要及逐文件差异保存在 `/private/tmp/nora-cleaner-b2-post-evidence.json`，明确区分门禁快照与补录快照，不将文档补录冒称为同一完整摘要。没有为记录结果重复运行完整门禁。

## 第二批未验与交接

独立复核与本地收口已由工作流完成；执行 Agent 未自行暂存、提交或合并。真实模型、原生账号、目标平台、部署及用户体验未验；没有推送、发布或部署。第一批收口及七份保留入口不受本批迁移扩大。

## 最终收口核对（2026-12-08）

- 主会话核验工作流 `55340fbfc7d5d5681408540851dc7cbe` 为 completed，两批均快进整合，remainingIds 为空；第二批独立复核批准、无阻断或越界、覆盖等价为真，主线检查通过。
- 第二批复核独立确认 50 个原方法 / 注册表达式保持；实跑问候及更新安全 39 项、原生启动证据 19 项、完整 MCP 36 项均通过。复核首次未构建 MCP dist 的环境性失败已由构建后实跑排除。复核报告另披露一次误用 git stash 并立即恢复，随后逐文件、diff 统计及覆盖核验确认最终受管内容无损，未将该操作扩大为授权步骤。
- 报告估算用例数少 1 已定位：L3 传感器的 caseTitles 每文件只保存前 24 个，Python 估算取该长度。问候套件由 24 个方法承接另 1 个正文方法后，实际为 25 个但估算仍为 24；第二批六个原入口到三个目标入口的真实声明数均为 50，估算由 50 变为 49。因此不是用例丢失；本任务没有修改传感器实现。
- 七份保留入口与 `05e8c27f` 逐字节相同，固定维护锁字节不变；25 份能力规格仍为原组合摘要 `6f3030447d3eba7f11e316743a4eeda8a73aa4e9ef8f0db3230db466fc1cebf1`。
- 归档仅迁移本任务三份记录，更新 CONTEXT 及覆盖映射的追溯链接，migration.md 逐字节保留。归档检查：根 npm test 11 项通过、25 项能力规格校验有效、git diff --check 与实际暂存 pre-commit 守卫通过；未重复运行已通过的产品综合门禁。
