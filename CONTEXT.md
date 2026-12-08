# Nora Tavern Domain Language

Nora is the personal roleplaying companion Agent at the heart of this project. Roleplaying through Tavern or independent SillyTavern is one of her capabilities. Tavern presents persistent interactive stories as Worlds while using a SillyTavern fork as its compatibility engine; its product identities remain separate from engine bindings.

## Product And Delivery

**Nora**:
The personal roleplaying companion Agent whose identity, personality and memory support ongoing companionship; roleplaying through Tavern or independent SillyTavern, creative work and authorized management are her capabilities.
_Avoid_: World Core

**Tavern**:
The roleplaying application whose persistent stories are organized as Worlds and Story Sessions.
_Avoid_: Runtime Card

**Nora Tavern Core Update**:
A change to the installed Nora content, Tavern application and applicable shared maintenance components.
_Avoid_: reinstalling all dependencies, Release Batch

**Nora Tavern Release Batch**:
A published delivery that identifies exact versions and artifacts for one or more Nora Tavern components. Its publication identity is distinct from the version of each component it contains.
_Avoid_: Core Version, source repository

## Story Identity

**World**:
A persistent story container with one stable identity, one default Story Session, referenced story resources, and independently reported capability readiness.
_Avoid_: Character, card, chat, registry entry

**World ID**:
An opaque, stable identity for a World that survives display-name, Runtime Card, Story Session, and compatibility-binding changes.
_Avoid_: Chat ID, avatar, source hash, import ID

**Story Session**:
A persistent conversation belonging to one World. A World has one default Story Session and may gain additional sessions without changing its identity.
_Avoid_: Chat file, chat ID, conversation file

**Participating Character**:
A character present in a World's scene or prompt context without independently owning the World or triggering a separate generation.
_Avoid_: Runtime Card

**World Cast Snapshot**:
The World's current independent character profiles, persistent states and relationships, distinct from reusable library templates. The player has a reserved identity and is never interchangeable with a participating character.
_Avoid_: Library Card, narrator, MVU data

## Story Resources

**Runtime Card Resource**:
The character-card resource used by the compatibility engine to execute a World. It is referenced by a World but is not the World's identity.
_Avoid_: World, character ID, avatar

**Blank World Runtime**:
An internal Runtime Card Resource that lets a World exist without an imported character card. New Worlds own independent copies. It is compatibility infrastructure, not a Participating Character.
_Avoid_: Blank character, default character, empty card

**Knowledge Resource**:
A body of story knowledge, such as a Worldbook. Each newly created World owns independent copies, separate from reusable library originals. Legacy shared or external resources remain readable without automatic migration.
_Avoid_: Worldbook name, World

**ST Binding**:
The current compatibility-engine locator for a Nora object, such as an avatar filename, chat filename, or Worldbook name. It is replaceable and never a product identity.
_Avoid_: World ID, Session ID, Resource ID

## Operations And Capabilities

**Import Operation**:
One user-requested attempt to create a World from an external artifact. Retries of the same operation resolve to the same result; an explicit second creation is a different operation.
_Avoid_: Source hash, World ID, upload

**World Mutation Operation**:
A durable, idempotent backend command that repairs or deletes one World. Its journal owns retry stage and error evidence; the browser never supplies resource paths or ownership.
_Avoid_: UI transaction, direct file deletion, registry patch

**World Tombstone**:
The retained manifest of a deleted World. It preserves identity and operation recovery but is excluded from the authoritative World list and cannot be opened.
_Avoid_: orphan World, active World, hard-deleted manifest

**Capability Set**:
The declared and effective enhanced behaviours available to a World, including Regex, helper scripts, and MVU. Its readiness is independent from the World's basic availability.
_Avoid_: World status, extension timeout

**Capability Attempt**:
One durable, independently retryable readiness check for one declared World capability. It records timing, a stable error code, and positive readiness evidence without reopening or recreating the World.
_Avoid_: World activation, extension presence, hidden timeout

**Capability Runtime Readiness**:
Evidence that a declared capability can execute in the compatibility engine. It does not imply that the current Story Session already contains initialized capability data.
_Avoid_: World readiness, variable initialized

**Capability Data Readiness**:
Evidence that the current Story Session contains the initialized data required by a capability. It may follow Capability Runtime Readiness without making the World unavailable.
_Avoid_: Runtime loaded, World ready

**Activation Plan**:
A short-lived instruction that binds one authoritative World and Story Session to their compatibility-engine resources for browser activation.
_Avoid_: World, ST context, creation transaction

**World Read Model**:
The Nora-facing projection used by UI. It carries World identity, display state, opening state, persona, and capability status; it never carries an avatar filename, character index, chat filename, or raw manifest.
_Avoid_: ST binding, Runtime Card locator, manifest

**World Repair Check**:
A durable, non-destructive backend revalidation of compatibility resources, Story Session identity and binding conflicts. It restores `READY` only with positive evidence and does not recreate or silently delete the World.
_Avoid_: retry import, reconcile, provisional merge


## SDD 代码地图与主题入口

上面的既有领域术语原样复用。工程入口为 [AGENTS](AGENTS.md)，项目定位见 [mission](specs/mission.md)，技术约束见 [tech](specs/tech.md)；规划和排序时读取 [roadmap](specs/roadmap.md)。

| 需要处理的对象 | 源码／权威入口 | 读取条件 |
| --- | --- | --- |
| Nora人格、技能和Hook | `nora/`；[Nora规格](specs/product/README.md#诺拉) | 变化涉及对话、创作、管理、记忆或运行能力 |
| 世界、故事与内容资源 | `app/engine/sillytavern/`、`app/native-extensions/`；[Tavern规格](specs/product/README.md#酒馆) | 变化涉及用户故事和网页流程 |
| MCP工具与实例绑定 | `nora-mcp/`；[接口说明](nora-mcp/README.md) | 变化涉及Nora调用或业务交接 |
| 偏好、剧情账本与档案 | `story-profile/`；[作者模块](story-profile/README.md) | 变化涉及档案来源、投影或写入策略 |
| 核心安装、维护与恢复 | `deployment/`；[维护工程入口](docs/core-maintenance.md) | 变化涉及执行者、实例、事务或恢复 |
| 更新器重构待规划依据 | [候选记录](specs/backlog/updater-refactor.md) | 规划更新器重构或追溯已复现问题时定向读取 |
| 路线图产品覆盖核对 | [核对结果](specs/archive/2026-12-02-roadmap-product-coverage/validation.md)；[条款映射](specs/archive/2026-12-02-roadmap-product-coverage/coverage.md) | 核对功能树的规格覆盖或完成状态依据时读取 |
| 固定输入、投影与校验 | `tooling/`；[工具与流水线导航](tooling/README.md)；[开发命令](CONTRIBUTING.md) | 变化涉及源码执行或构造 |
| 核心测试与维护验收 | `tests/deployment/`；[测试与验收导航](tests/deployment/README-nora-acceptance.md) | 选择部署消费者回归、源码门禁或原生验收范围 |
| 测试套件与引用定向收拢 | [计划](specs/archive/2026-12-08-test-suite-reference-consolidation/plan.md)；[迁移](specs/archive/2026-12-08-test-suite-reference-consolidation/migration.md)；[结果](specs/archive/2026-12-08-test-suite-reference-consolidation/validation.md) | 追溯已完成的测试合并、引用迁移及验收范围 |
| 作者与安装布局 | [REPOSITORY](docs/REPOSITORY.md) | 需要确定唯一作者或生成视图边界 |

## 产品规格与专项指南

现行规则按 [产品规格索引](specs/product/README.md) 定位，不全量加载。安装、更新、发布和操作步骤从 [文档入口](docs/README.md) 按任务查阅；架构原因和当前模块关系见 [架构入口](docs/architecture/README.md)。新架构决定使用 [ADR模板](docs/adr/TEMPLATE.md)，不重排已有0001–0014；旧编号的取代关系按现有ADR索引理解。

原产品手册成为兼容路由，完整原文在 [历史来源](specs/product/README.md#来源与追溯) 冻结。BATCH-001、DEV-009（含 DEV-005～008）的源码与本机回归已合入本地 `main`，原 `a784`、`2ddb` 工作树已清理；实机、整体用户与审美验收仍独立跟踪，具体状态以 [外部任务指针](specs/external-work.md) 表格与对应归档验收记录为准。

## 当前专项规则与实现说明

- 世界与库资源的归属、物化和旧资源写入保护：[资源隔离实现](docs/architecture/world-resources.md)。
- 备份预算、合法操作和恢复警告：[现行结果合同](docs/operations/chat-backups.md#accepted-outcome)、[失败与清理边界](docs/operations/chat-backups.md#behavioral-changes)、[验证门槛](docs/operations/chat-backups.md#release-gate)。历史备份记录只保存原始依据，不再是当前参数的日常入口。
- MVU 采集及 Liveware 注册、问候与入口投递：[诊断指南](docs/operations/diagnostics.md)。
- 安装和维护正文统一在[文档首页](docs/README.md)选取；旧安装／更新入口已删除，仅保留受保护诺拉说明实际引用的更新跳转页。

## 历史追溯与保留证据

历史阶段全文和无活消费的批次产物已退出当前树。只在当前问题需要核对原始合同来源、失败反例或验收身份时，从[历史主题索引](docs/history/README.md)定向打开相应记录，不通读整目录，也不延用旧部署授权：

- 创建／删除／导入修复、Nora 一致性、Linux 更新权限和 Windows 文件锁问题，查[故障与历史依据](docs/history/README.md#架构与故障复盘)选定原章节。
- Story Profile 默认选择、审查发现、修复及最终整合身份，查[互补验收证据](docs/history/README.md#互补的验收证据)，不同阶段与源码结果不能互相替代。
- 旧记录的固定 Git 来源、已退役说明和版本状态，按[追溯方法](docs/history/README.md#如何读取更细的原始过程)查阅。
- [ST 兼容机器合同](docs/architecture/ST-COMPATIBILITY-INTERFACE-MANIFEST.json)仍为现行合同，保留原路径和字节。
