# 技术架构、约束与验证

## Nora 的运行与能力接入

技术结构服务于 [项目使命](mission.md) 中的专属陪伴体验：以 Hermes 承载 Nora，角色扮演游玩、创作与维护作为她按需使用的能力。

| 组成 | 技术职责 |
| --- | --- |
| Hermes | 承载 Nora 的会话、模型调用、工具执行及自身记忆运行能力 |
| Nora 运行内容 | `nora/` 提供人格、运行指引、技能、Hook 和内置内容，作为 Hermes 的运行输入 |
| ClawChat／Liveware | ClawChat 提供配对与对话入口，Liveware 提供应用访问入口 |
| Tavern | 基于 SillyTavern 分支提供故事界面及世界、会话和资源的持久业务；界面、HTTP 与 MCP 复用同一业务结果 |
| Nora MCP | 以 stdio 接入工具调用，通过同机回环 HTTP 连接已核验的 Tavern 实例；在线页面动作另核对实际目标页 |
| Story Profile | 提炼和保存稳定故事偏好，向 Nora 投影有界偏好，并按已有有效账本呈现只读故事年表 |
| 核心维护 | 通过已有安装、更新、恢复执行入口维护当前实例，共享执行实现消费固定外部输入 |

普通对话使用 Nora 自身的运行能力；Tavern 的内容管理通过 MCP 接入，创作和维护按各技能入口执行。独立 ST 按其产品包及原生能力接入，各产品保留独立的模型、账号、配置、内容和维护范围。模块接口见 [架构入口](../docs/architecture/README.md)、[MCP](../nora-mcp/README.md) 与 [Story Profile](../story-profile/README.md)。

## 人格、记忆与故事事实

- 人格与运行规则：`nora/SOUL.md` 维护默认人格，`nora/AGENTS.md`、技能和 Hook 定义产品运行行为；工程开发读取根 AGENTS。默认人格用于新安装或人格缺失时初始化，已有默认或自定义人格按用户选择保留。
- Nora 自身记忆：沿用当前 Hermes 的会话与记忆体系，支持持续交流。Story Profile 将有证据的稳定故事偏好有界投影到 `USER.md`，保留其他既有记忆及用户内容。
- 故事事实与进度：Tavern 后端维护原聊天与剧情账本，按世界和会话保存。原聊天是剧情事实来源，账本提供可重建的滚动摘要，年表只读使用已有有效账本。Nora 按需读取明确世界／会话的进度及必要原文，剧情与常驻个人记忆分别管理。
- 调用与保存：Nora、Tavern 文本及额外 MVU 模型按用途配置；普通查询读取已有数据，生成和整理遵守各自开关、预算与授权。存储保存、模型上下文采用和页面应用分别确认结果。

具体行为遵循 [对话与人格](product/nora/conversation/spec.md)、[偏好与记忆](product/nora/story-profile/spec.md)、[剧情账本](product/tavern/persistence/spec.md#ledger) 和 [数据与模型用途](product/core/data-safety/spec.md)。

## 技术选型与源码归属

- 核心开发与验证采用 Node.js 24、npm 和 Python 3.11+。Tavern 使用 JavaScript、Express 与浏览器原生模块，沿用现有构建入口；MCP 使用 TypeScript；部署消费者和 Story Profile 使用 Python。npm 依赖使用各模块已有锁文件，生产维护依赖由固定输入提供。
- 世界、会话与资源业务在 `app/` 的 Tavern 后端维护，界面与 MCP 通过已有接口消费业务事实；ST 兼容适配在现有兼容边界内演进。
- Story Profile 的手写源为 `story-profile/`；`app/story_profile_runtime/` 及相关嵌入资源是生成视图。相应实现任务显式同步快照，修改始终回到作者源。
- 共享维护输入由 `tooling/maintenance-input.lock.json` 固定，原始依赖锁和封存输入保持只读；已有 `ops/` 安装布局由临时投影承接，共享实现由其外部唯一作者维护。
- 源码助手通过 `tooling/run.mjs` 使用同一源码与固定输入。物理地图和唯一作者说明见 [REPOSITORY](../docs/REPOSITORY.md)，领域词表与按需入口见 [CONTEXT](../CONTEXT.md)。

## 测试、类型检查与验证入口

JavaScript 使用 Node 内置测试运行器，MCP 由 TypeScript 编译器进行类型检查并运行单元及 stdio→HTTP 集成测试，Python 使用 `unittest`。Tavern 工作流还包含既有合约检查与生成快照一致性检查。具体任务由各模块现有脚本承担，准备、运行、构建和验证命令统一从 [CONTRIBUTING](../CONTRIBUTING.md#test-and-run) 查阅。

| 改动范围 | 使用的既有验证入口与结果范围 |
| --- | --- |
| 文档、规格、工程入口 | [文档与规格检查](../CONTRIBUTING.md#文档与规格)：链接、入链、规格结构与相关工程测试；提交时核对暂存快照 |
| 根源码／固定输入合同 | 根 `npm test`：验证核心归属、固定输入和文档合同 |
| MCP | 模块既有 `typecheck`、单元测试及集成测试入口；综合门禁同样覆盖类型编译和接口调用链 |
| 核心部署消费者 | `tooling/checks/verify-core.mjs`：同一源码投影下的 JavaScript 与 Python 消费者回归 |
| 跨模块变更 | `tooling/checks/core-source-gate.mjs`：备份安全、源码与交付合同、部署、MCP、Story Profile 和 Tavern 工作流 |
| Hermes、真实模型、目标平台与外部入口 | 在实际目标环境核验对话、配对、调用、游玩、保存及适用维护流程，分别记录实际证据 |

最小 hook 使用 Git、POSIX shell 和 Node 内置模块检查暂存内容，保持零依赖、只校验的工程入口。配置见 [工程门禁](../CONTRIBUTING.md#工程门禁配置)。

## 执行与交付约束

测试按场景隔离进程、数据和端口；涉及宿主进程观察的检查顺序执行。保留原测试的默认并发、超时、重试和断言，分别报告通过、失败、跳过及未执行范围。

生产资产使用获准源码、固定输入与同批制品，用户内容和运行数据保持独立。凭据、用户故事、依赖目录、原始日志和生成发行物不入 Git。构建单独记录；推送、上传、渠道切换、部署和运行替换按明确授权执行。

源码验证、真实运行、模型与脚本效果、用户体验及正式交付分别举证。各任务在相应 `validation.md` 记录来源、环境、结果和未验项；外部在研任务从 [状态指针](external-work.md) 定位，功能进度见 [roadmap.md](roadmap.md)。本页维护长期技术约束，批次流水和某次主机的验证状态留在对应任务记录。
