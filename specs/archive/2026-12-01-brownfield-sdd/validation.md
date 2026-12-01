# 棕地 SDD 接管验证

本文件是本次接管验证结果的唯一状态记录；阶段计划和用户决定见 [plan.md](plan.md)。SDD 迁移已通过最终用户签收并整合到本地 main；外部任务与真实产品验收保持原有状态。

## 源码与证据身份

- 日期：2026-12-01。
- 分支：`chore/sdd-adoption`；基点：`931975f24fa1cfd0afdd27262e793ae3a83d4399`。
- 基线命令开始前工作区干净；共冻结 1,799 个受管文件的内容、模式和链接指纹。
- 完整门禁结束后，原 1,799 个文件内容均未改变，未忽略的工作区状态仍干净。
- 基线源码摘要：`82715b3abe2811fa608a4ec71c3f8d09d0d3099bf52e3a53b4270a7853dc1e81`。
- 私有原始证据：`/Users/sorrymakerx/.codex/sdd-adoption-evidence/nora-tavern-20261201T091930Z-nhohx4n0/`。原始日志、用例输出、回执、文件指纹和 SOP 全文不入 Git。
- 原始门禁日志 SHA256：`de4fc1df982edf21a9abd7685007e15bb51c21196d39ba05a8f1eb2d791b74c9`。

## 环境与固定输入

macOS arm64；真实 Node `24.22.2`、npm `11.19.1`、Python `3.11.15`。

本树使用三处 Node 依赖的独立实拷副本及独立固定输入缓存；未共享旧树的可写依赖目录，也未执行 npm/pip 安装。新建本树 Python venv，仅复制已锁定 site-packages，实际解释器和 prefix 均在本树 `.cache/test-venv`。

Python 实际模块：`psutil 7.0.0`、`PyYAML 6.0.2`、`python-dotenv 1.2.2`、`requests 2.33.0`。门禁实际环境探测及原生锁检查成功。

| 输入 | SHA256 |
| --- | --- |
| 根 package-lock | `8039aaa8cdf4b694f37344799595ec2dd536ecea73e4947d90b3e97545d7e0ed` |
| engine package-lock | `c7da3b58f7696570bae030b34ac41c8d551c1fc04d186888599eba384b3fcd57` |
| MCP npm-shrinkwrap | `30b5d51be79e1621a0a3519827c70a279a7382400c7ab86bb988f7a37a736cca` |
| maintenance-input.lock | `ed602cb6fd1b5eea023b4d169c8cad8db12c7f6fe9bd18da827f5c3a4b83246b` |
| requirements-core-test | `1907525b861bc08955791986c113f3984b9e6d2082d53f36b9621fad5c5c91c5` |

## Step 0 原命令与结果

从本工作树根执行：`node tooling/checks/core-source-gate.mjs`。

显式设置 `NORA_TEST_PYTHON` 为本树 `.cache/test-venv/bin/python`、`NORA_MAINTENANCE_CACHE` 为本树 `.cache/maintenance-input`，并设 `GIT_OPTIONAL_LOCKS=0`、`PYTHONDONTWRITEBYTECODE=1`。

运行开始时间为 `2026-12-01T09:20:58.761320+00:00`，耗时 **375.640 秒**，退出 **0**。原门禁七阶段全部返回 0：backup-safety、repository-and-delivery、core-consumers、mcp-unit、mcp-integration、story-profile、tavern-workflows。源码身份未改变，也未出现输入混用。

| 原用例集／执行轮次 | 总数 | 通过 | 失败 | 跳过 | 用例集耗时（秒） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 备份安全／engine | 191 | 190 | 0 | 1 | 62.651 |
| 备份安全／MCP | 5 | 5 | 0 | 0 | 1.103 |
| 仓库与交付合同 | 195 | 195 | 0 | 0 | 26.797 |
| 部署消费者／JavaScript | 437 | 437 | 0 | 0 | 34.288 |
| 部署消费者／Python | 1050 | 949 | 0 | 101 | 65.102 |
| MCP 单元 | 36 | 36 | 0 | 0 | 0.319 |
| MCP 集成 | 2 | 2 | 0 | 0 | 1.514 |
| Story Profile／Python | 87 | 87 | 0 | 0 | 9.358 |
| Tavern／Node | 1560 | 1543 | 0 | 17 | 154.101 |

备份阶段另有原生 TypeScript 编译成功；Tavern 的 webpack 构建与 27 项架构合同成功。上表存在原套件重复执行，不应合计为唯一测试数量。默认串行参数、超时和重试设置未改：部署及 Tavern 的 Node 文件并发为 1；门禁阶段超时 1,800,000ms，部署内外层为 840,000/860,000ms；没有新增重试。

各轮合计 119 次条件跳过，不能计为通过。原因包括缺少相应 Hermes／MVU 固定源码、真实模型、Windows／Linux 特定能力、第二可写文件系统及既有显式 skip；完整名称和原因保存在 `baseline-test-summary.json` 与原始日志中。没有执行 `--native`、真实模型账号调用、远端部署或发行验收。

## 文档与结构基线

静态扫描 101 份 Git 受管 Markdown：769 个链接，其中本地 739、外部或特殊协议 30；扫描范围内本地目标及锚点全部可解析。

扫描器读取行内链接与引用定义，排除代码围栏和行内代码，核对本地文件、显式 id 与 ATX 标题锚点；不声称覆盖 Setext 标题或完整 Markdown 解析。后续必须用相同扫描器比较，并额外核对新增文档和被改章节的入链。扫描器 SHA256：`6b44c585ac8f0c7be94df58b75d9d3aace105d1d4fad42326826df45dd32af6e`；原始清单为 `baseline-links.json`。

新树原有目录：product 4 文件、architecture 3、design 2、reports 7、verification 7、releases 5、adr 15；原来没有 handoffs、artifacts 或 specs。CONTEXT 为 103 行术语表；ADR 0001–0014 及 README 原样保留。

根 AGENTS 为 7 行永久工程规则，没有产品树的单轮职责段。原来无 `.githooks/pre-commit`、CLAUDE 或有效 core.hooksPath；已启用 extensions.worktreeConfig，后续 hook 如获准应按工作树配置。

## 产品 1.65 冻结参考

Step 0 时，本树产品文档为 1.54，不能据此撤销原产品树已确认的 1.65 决定。以下 1.65 原始文档于 Step 0 按原字节冻结在仓外私有证据目录的 `product-tree-reference/` 中；迁移完成后，同一批原文已按原字节保存到 `docs/product/history/20261201-product-1.65/`，原三份文档路径现已转为兼容入口。

| 文档 | 冻结内容 SHA256 |
| --- | --- |
| docs/product/README.md | `699eb5e5f669ebf64907a5025bbbbf293725dc822423bfd4f2ee8e34c55884c2` |
| docs/product/nora.md | `5110ab687cbbc122e2aa3536e171b31fbcdf1710a9c439c35a47432dcbcdd04e` |
| docs/product/tavern.md | `0844778ab1de07c73d1a3da40e05c4b273b553d2aaba108ebb2c80abea96885e` |

## 迁移实现与工程检查

按用户最新授权将长期行为迁入 `specs/product/<领域>/<能力>/spec.md`，以本仓 SDD 目录承接 OpenSpec 的 Requirement／Scenario 内容格式；目录映射和官方来源在规格入口说明，未安装或声称运行官方 CLI。

- 25项能力、324条唯一ID要求、331个WHEN／THEN场景；描述按500字符边界拆分，完整原文保持原字节。
- 共同／诺拉／酒馆三份源的全部H2章节登记去向，main 1.54与冻结1.65的203个旧标题／显式锚点在兼容入口保留；原正文不再形成第二份当前规则。
- 交叉对照修复9处措辞或条件偏移：凭据禁入、部分修复配置保护、USER独立同步、按作品需要落实机制、建议回复许可、附随用途授权、国内下载要求、年表隐藏运行术语及世界删除的历史内容擦除边界。修正只恢复冻结原意。
- 永久迁移映射保存于 `specs/product/migration-map.json`；三个中间工作映射已先核对摘要保全于仓外，不重复进入Git。
- 迁移白名单检查通过，原业务源码、业务测试与配置、依赖锁、原历史资产及ADR正文保持不变；原CONTEXT术语表前缀完整保留。`.gitattributes`只补新增hook的LF和新冻结文本的原字节属性。
- 最小hook读取暂存index，覆盖空白、根AGENTS、工程JSON／脚本、增量链接及受影响入链、规格结构和源摘要。迁移实施时仅接管工作树设置 core.hooksPath，其余四树当时仍未设置；后续 main 启用结果见本文件末节。
- 独立工程回归 `node --test .githooks/tests/staged.test.mjs`：9通过、0失败、0跳过，耗时1.522秒；原始结果在仓外 `migration-engineering-tests.log`。包含真实临时Git仓拒绝错误提交、修正后通过，以及部分暂存、重命名、目录删除、历史摘要和全局条款ID用例。
- 同一基线扫描器现覆盖138份Markdown、937个本地链接，扫描范围内0断链；暂存检查也校验被改标题的入链，原命令和新增工程检查分开记录。

## Step 5 原命令复验与收口

在与基线相同的Node、npm、Python、依赖、固定输入及默认并发／重试配置下，复跑原命令 `node tooling/checks/core-source-gate.mjs`：退出0，七阶段均成功，耗时315.072秒。实际受测提交为 `baee10de2917c2773d990418f565966b19b1e371`，源码摘要为 `7a203d0613be18bbc461909d0db97c18b64e2143f41e99d20164563af3714984`。

逐执行轮次比较：原用例名称多重集合、总数、通过、失败、取消及跳过均无增减；Python的跳过原因分布相同，各轮仍合计119次条件跳过。Tavern webpack和27项架构合同成功；新增加的9项工程回归独立列项，不混入原套件数量。

| 用例集 | 复验通过／失败／跳过 | 复验耗时（秒） |
| --- | --- | ---: |
| 备份安全engine | 190／0／1 | 55.920 |
| 备份安全MCP | 5／0／0 | 0.831 |
| 仓库与交付合同 | 195／0／0 | 18.386 |
| 部署JavaScript | 437／0／0 | 32.664 |
| 部署Python | 949／0／101 | 63.055 |
| MCP单元 | 36／0／0 | 0.275 |
| MCP集成 | 2／0／0 | 1.487 |
| Story Profile | 87／0／0 | 9.377 |
| Tavern Node | 1543／0／17 | 117.330 |

原始回执已在仓外 `migration-receipts/` 固定，逐项比较见 `migration-test-comparison.json`，完整日志 `migration-core-source-gate.log` 的SHA256为 `bcf3ffbc37fdcb5124b125da1ce49f1e9578747a4d5cd85d954925c07a649a94`。本次时间只记录实际执行，不作为性能提升结论。

独立冷启动从根AGENTS按指针检查10个轻量入口与114个本地链接，能区分工程入口、运行内容、规格、任务、指南及历史，没有竞争权威。随后仅澄清旧入口的完整路径与接管引导任务的双文件记录约定。

完整门禁之后的收口改动只包含归档、验证结果、路线图状态和入口表述／指针；业务、原测试、锁、hook脚本及能力规格正文相对受测提交不变。收口继续以暂存快照检查、一次性迁移检查及同一链接扫描器验证，不将旧回执冒充新提交的完整执行。

截至独立分支 Step 5 收口，原四工作树的 HEAD、跟踪差异和未跟踪内容摘要与清理前保持一致；当时仅在接管工作树启用 hook，未执行主线合并、推送、发布或运行替换。之后的主线整合单列于末节。

## 四项无损验收结论

Step 5 最终收口完成：同一扫描器覆盖 138 份 Markdown、937 个本地链接，扫描范围内 0 断链；暂存快照、迁移边界及独立工程回归检查通过。原门禁复验结果和受测提交见上节；用户已最终签收；随后主线整合与门禁启用结果见末节。

- [x] Step 0：源码、输入、环境、原命令、用例集、跳过原因、链接和目录基线已保存。
- [x] 用户授权按规范迁移；本次工程／手册重构白名单、来源与条款去向已登记。
- [x] 原业务实现、测试、配置、锁和历史资产零改动。
- [x] 同环境、同默认配置下复跑原命令，用例集合无退化；新增工程检查单列。
- [x] 新增与改动文档无新增断链，被改标题的既有入链有效。
- [x] 根 AGENTS 达标、已确认旧规矩处置和读取优先级完整。
- [x] 达到收口条件后归档并提交独立分支；用户随后最终签收并另行授权本地 main 整合，未扩张至推送、发布或部署。

## 主线整合与最终签收（2026-12-01）

- 用户最终确认根 AGENTS、四象限和旧流程处置口径，并授权本地 main 整合与该工作树门禁启用；外部任务与真实产品验收不受本次签收影响。
- 在 `tavern-docs-tests` 的 main 执行 `git merge --ff-only chore/sdd-adoption`，由 `931975f24fa1cfd0afdd27262e793ae3a83d4399` 快进至 `993b47b68143462d23c2e1628de4741b4a932548`；随后仅追加本验证记录、计划和路线图的收口状态。
- main 使用 `git config --worktree core.hooksPath .githooks`；接管树原有门禁配置保留，产品树及 a784、2ddb 的 HEAD、改动、未跟踪内容和工作树配置保持不变。
- 主线收口的暂存快照、空白及一次性迁移检查通过；独立工程回归 9 项通过、0 失败、0 跳过；同一扫描器覆盖 138 份 Markdown、937 个本地链接，扫描范围内 0 断链。
- 主线整合及状态收口未改业务实现、原测试、锁、冻结原文或能力规格正文，未重跑完整业务门禁；上节原门禁回执仍只绑定其实际受测提交，不将其冒充本次完整执行。
- 未执行推送、发布、部署、运行替换或工作树清理；外部任务仍留原树按原流程收尾。
