# 测试套件与引用定向收拢

## 目标与授权

用户于 2026-12-08 对主会话展示的后续方案回复“按照你的建议处理吧”。本任务复用 cleanup-tavern-20261208-163212 的审查和主会话逐文件引用核对；不再开展整仓模型体检，不新增语义删重，不修改产品行为。

基线为 `4ce12a0208a86ce39b7d9c641c67a732b868a23c`；准备记录提交后，以实际干净 main 的提交固定执行身份。原 B6/B9/B10/B11 在旧工作流中部分完成，不能由旧队列“剩余 B 为零”推断完成；本任务使用新的 B1～B13 编号。

## 已批准的迁移

B1～B10 为第一批引擎测试收拢；B11～B13 为第二批部署与 MCP 收拢。完整对应关系维护于 [migration.md](migration.md)，实际进度与结果仅写 [validation.md](validation.md)。每批将迁移及相关引用更新放在同一提交内。

## 路径白名单

- 源文件与目标文件仅限 migration.md 的精确路径；B8 的两组映射分别保留。
- `specs/archive/2026-12-02-roadmap-product-coverage/coverage.md`：仅维护本任务实际迁移相关的引用、命令或导入。
- `app/engine/sillytavern/vendor/image-size/SECURITY.md`：仅维护本任务实际迁移相关的引用、命令或导入。
- `app/native-extensions/JS-Slash-Runner/UPSTREAM.md`：仅将随附 MVU 预算测试入口指向承接用例，保持来源和补丁说明。
- `tests/deployment/README-nora-acceptance.md`：仅维护本任务实际迁移相关的引用、命令或导入。
- `tests/deployment/test_native_startup_evidence.py`：仅维护本任务实际迁移相关的引用、命令或导入。
- `CONTRIBUTING.md`：仅维护本任务实际迁移相关的引用、命令或导入。
- `specs/active/test-suite-reference-consolidation/plan.md`、`specs/active/test-suite-reference-consolidation/validation.md`、`specs/active/test-suite-reference-consolidation/migration.md`：维护本任务计划、映射与实际证据。
- 唯一归档例外为 `specs/archive/2026-12-02-roadmap-product-coverage/coverage.md`：只迁移测试入口链接，补充原路径→新用例的追溯说明，保留原核对提交、324 条需求、结论和未验边界。其他归档及 1.65 冻结原文继续受保护。

## 继续保留

- `app/engine/sillytavern/tests/nora-world-theme.test.mjs`
- `app/engine/sillytavern/tests/nora-world-library-presentation.test.mjs`
- `app/engine/sillytavern/tests/nora-mvu-save-confirmation.test.mjs`
- `app/engine/sillytavern/tests/nora-mvu-notice-copy.test.mjs`
- `app/engine/sillytavern/tests/nora-preset-extensions.test.mjs`
- `app/engine/sillytavern/tests/nora-story-profile-source.test.mjs`
- `tests/deployment/test_updater_task_backend.py`

原 world-v2-only 入口已承接迁移与边界域；MVU budget 的五项独有正则已保留并吸收，本任务不再次处理。

## 执行与验证

- [x] 固定用户确认的迁移、保留入口与引用维护范围。
- [x] 准备接受固定清单与单文件归档例外的定向工作流；继续使用唯一 repo-cleanup 执行实现，不重复写清理器。
- [x] 按 B1～B10 迁移并逐条记录原测试/场景→新测试/场景，完成受影响套件及文档检查。
- [x] 完成第一批独立复核及同一源码、固定输入下的综合门禁，再合回本地 main（工作流已整合 `8fac7cfe`，主会话补录 `39115418`）。
- [x] 按 B11～B13 迁移，核对真实 Python 动态导入与 stdio→HTTP 路径，完成逐用例映射及受影响套件。
- [x] 完成第二批独立复核并由工作流本地收口，`6bda316c` 已快进合回 main；本批完整门禁的实际结果在 validation.md 记录。
- [x] 通过逐类 / 注册表达式 AST、导入绑定及受影响实跑，核对七份保留文件、原跳过条件、超时、断言和原生隔离，两批独立复核均通过。

每个原测试必须有新归属；不得以文件减少比例或估算用例总数代替覆盖等价。原生与宿主进程观察按既有顺序运行；有意义的原回归保持真实路径。工作流只按已批准清单执行，新增范围回主会话说明；不重复请求已批准批次的授权。

第一批沿用现有主域套件的 `await describe` 顺序隔离方式，每个原入口保持独立词法作用域、导入、夹具与清理；已有合并块保持原文。迁移前固定原文件及逐用例清单，迁移后比较每个原入口的非导入 AST 和逐用例 AST，另核对动态导入与原导入绑定一致。模板字符串内容保持不变，不新增语义删重。B11～B13 已在第二批实施；Python 原类保持，MCP 延用独立顺序块。仅迁移诊断栈所断言的实际文件名及原生证据动态导入模块；不新增语义删重。第二批完整门禁只对最终本批源码执行一次，运行期间冻结受管文件，结束后仅在 validation.md 补录实际收据；独立复核及本地提交 / 整合交工作流执行。

两批规定的实施、独立复核、门禁和本地整合均完成，工作流以空剩余清单结束。主会话核对实际节点与主线后，于 2026-12-08 归档本任务并更新 CONTEXT 及既有覆盖映射的追溯链接；保留真实模型、账号、平台及部署未验边界。

## 工作流执行条件

旧运行停在只剩 G1/G2 的第二批等待节点；两项已在 5703211c 落实，旧节点无法容纳本任务。定向继续需在唯一工作流作者中支持固定清单输入及仅对明确 Markdown 文件生效的归档例外，保持默认红线、干净闸门和独立复核。工具修正记录与仓库施工结果分别说明；不扩大清理范围。
