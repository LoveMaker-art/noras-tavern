# 核心测试与验收导航

本仓主要保护已有云端实例更新与本机直装。部署消费者入口为 `node tooling/checks/verify-core.mjs`，包含MCP、Story Profile和酒馆工作流的完整源码门禁为 `node tooling/checks/core-source-gate.mjs`；前置条件见根[CONTRIBUTING.md](../../CONTRIBUTING.md)。共享执行输入先按锁获取；不能用相邻源码副本补缺失输入。

| 范围 | 当前入口 |
| --- | --- |
| 固定输入与源码归属 | tests/core/*.test.mjs |
| 核心版本与下载 | core_releases、core_network_policy |
| 独立核心任务 | core_operation_cli、updater_task_capability、updater_process_identity |
| 状态、授权、证据与锁 | core_operation_state、core_operation_policy（含执行者检查与更新策略）；native用core_operation_lock |
| 首装与模型 | test_first_install、test_first_install_transaction、test_model_candidate_commit、test_core_model_status、test_core_tavern_model |
| CLI诊断与异常链 | test_core_tracebacks（含原生程序证据与CLI诊断）、test_core_model_status（含模型诊断） |
| ClawChat与独立更新任务 | test_clawchat_bundle、test_updater_task_entry（含宿主Hook）、test_updater_task_backend |
| 操作证据与旧更新恢复 | test_operation_cli、core_operation_policy、cloud_core_release（含旧系统更新恢复） |
| Nora配置与资料 | test_nora_system、test_nora_profile |
| 无窗口的核心部署/更新 | test_standalone_update_entry、test_standalone_update_recovery、test_cloud_lifecycle_cli（含实例路径与卷恢复） |
| 子进程夹具生命周期 | core_fixture_lifecycle、test_core_node_environment（含子进程夹具生命周期） |
| 完整隔离产品（单独原生验收） | core_product_refactor_smoke.cjs，给定实际core-payload；不是当前Linux组件构建的默认步骤 |
| 世界与会话升级校验 | updater_worlds.test.mjs，与部署CJS一起进入默认源码检查 |
| 核心技能状态 | core_update_skill_status、test_updater_skill_environment；不运行桌面请求接收器 |
| MCP与Story Profile | 完整源码门禁分别运行MCP单元／集成及story-profile/tests的Python集合 |

源码合同、真实Hermes解释器、平台原生锁与权限、完整安装、真实模型及ClawChat分别举证。`--native`需要显式声明实际Hermes环境。跳过不是通过，维护子进程需实际close证明；未知关闭保留目录及原始原因。

全机进程检查按主机串行运行。模板修复保留原断言与保护目标；核心不承担已经迁出的窗口、APP替换或桌面安装器测试。旧组合测试及原文保存在原修订09b9895和迁移归档中。

模型HTTP适配器、APP发现、APP提交／恢复及桌面技能接收器的专属用例由外部作者维护。核心保留旧发布元数据到原核心的解析、固定目标与摘要保护、共享写锁、拒绝接管APP交接任务及独立更新不查询APP目录的消费者合同。发布测试只推进一个核心渠道，继续覆盖CAS冲突、响应丢失后的核验／续跑和诊断脱敏。

原混合文件中恢复的112条核心用例见`restored-core-protections.json`：记录原文件、原始摘要、保留方法和未恢复的桌面用例。恢复活动入口不代表本轮已经运行，也不等于恢复整份旧桌面测试。

可选服务专项：在具备相应SDK/账号的已固定Hermes环境，显式运行 `test_nora_native_model`、`test_model_native_flows`、`test_model_native_probe`。它们的所有断言继续保留，缺前提和失败单列。基础原生profile仅覆盖实际解释器的锁与操作执行者；完整隔离产品另外执行既定的本地模型保存/调用。

## 过时与重复用例核对（2026-11-12）

| 位置 | 核对结果与处理 |
| --- | --- |
| `nora-library.test.mjs` 中的预设导入／应用用例 | 与 `nora-preset-model-boundary.test.mjs` 的 preset presentation 区块 的目标函数、局部夹具及断言重复；保留专门预设测试中的完整用例，删除综合文件中的副本。两份文件仍由 `test:nora` 发现。 |
| `test_manual_acceptance.py` | 默认夹具从旧启动器报告改为当前 `core_product_refactor_smoke.cjs` 输出的核心报告格式；成功准入同时检查新旧格式，拒绝越界路径、错误实例及未知格式的断言保留。 |
| `verify-backup-safety.mjs` 与完整源码门禁 | 备份门禁先运行的13份引擎Node测试、1份架构脚本，以及MCP备份单元／集成文件，随后会进入全量集合。这是执行重复；本轮保留门禁。后续去重须证明完整覆盖、同一源码／输入身份及失败阻断仍成立，不能用跳过测试代替。 |
| `verify-product-workflows.mjs` | 可选的场景入口会在不同场景重复选择 `nora-world-core-client.test.mjs` 和 `nora-world-core.test.mjs`；当前完整门禁不调用这个场景入口。不要将这些重复选择误报为默认门禁重复执行。 |
| `test_model_provider_skill.py` | 覆盖模型技能入口、底层核心配置、实际解析、失败恢复及实例隔离，仍有保护价值；技能入口与底层配置的覆盖应分别核对，不能只按名称判断过时。 |
| `hermes-bootstrap.test.mjs` 的交付门禁用例 | 旧标题把原生冷初始化说成当前核心交付流程，实际断言已分别约束Linux组件构建和保留的原生入口；修正标题，完整保留两部分断言。 |

不按文件名中的 `desktop`、Windows、旧版本号或阶段编号判断测试失效：历史客户端固定字节与来源、无APP更新、原生文件锁／权限、数据迁移与恢复仍是适用合同。三个Python用例虽都只调用 `self.transaction()`，分别使用正常受管更新、普通独立更新、缺失程序修复夹具，不属于同一覆盖。

本次实际验证为受影响的酒馆两份文件、样例准入测试及Hermes交付门禁对应的单个用例；未将静态盘点记为全量源码门禁、真实模型、原生产品或云端更新验收。当前默认构建和单独原生验收的关系见[发布流程](../../docs/release-process.md)及[开发说明](../../CONTRIBUTING.md)。
