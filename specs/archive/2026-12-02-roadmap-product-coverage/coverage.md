# 产品规格到路线图的覆盖映射

本轮对照现行 25 项能力规格的 324 个主 Requirement，逐条审阅正文与场景；复合条款中的 PR-05、PR-09 等历史别名由原主条款承接。

本表只维护条款归属、核对要点及实现入口依据；功能状态与排序见 [路线图](../../roadmap.md)，本轮方法、检查和结论见 [validation.md](validation.md)。映射完整性、源码存在、行为符合性与用户验收分别成立。

## 实现入口与状态依据

各组已定位既有源码及测试入口；本轮仅运行文档与工程检查，源码位置和测试文件存在不计作其产品测试已经运行或行为合同已全部满足。

### E01 安装与已有实例接入

源码：[`deployment/install/first_install.py`](../../../deployment/install/first_install.py)、[`docs/operations/install-core.md`](../../../docs/operations/install-core.md)、[`docs/operations/source-tavern.md`](../../../docs/operations/source-tavern.md)。

测试入口：[`tests/deployment/test_first_install.py`](../../../tests/deployment/test_first_install.py)、[`tests/deployment/test_first_install_transaction.py`](../../../tests/deployment/test_first_install_transaction.py)。

结果范围：已有实现与指南；首装组合、已有实例和目标平台验收独立。

### E02 多产品选择与隔离

源码：[`nora/skills/creative/nora-skill-library/SKILL.md`](../../../nora/skills/creative/nora-skill-library/SKILL.md)。

测试入口：[`tests/deployment/test_updater_skill_migration.py`](../../../tests/deployment/test_updater_skill_migration.py)。

结果范围：设计和产品识别入口存在，独立 ST 完整流程仍待核验。

### E03 实例服务与运行状态

源码：[`app/native_lifecycle.py`](../../../app/native_lifecycle.py)、[`docs/operations/maintain-core.md`](../../../docs/operations/maintain-core.md)。

测试入口：[`tests/deployment/test_update_lifecycle.py`](../../../tests/deployment/test_update_lifecycle.py)、[`tests/deployment/test_cloud_lifecycle_cli.py`](../../../tests/deployment/test_cloud_lifecycle_cli.py)。

结果范围：已有实现；实际服务管理器和平台证据分别确认。

### E04 核心更新与恢复

源码：[`deployment/update/update.py`](../../../deployment/update/update.py)、[`deployment/update/recovery.py`](../../../deployment/update/recovery.py)、[`deployment/update/task_backend.py`](../../../deployment/update/task_backend.py)。

测试入口：[`tests/deployment/test_update_recovery.py`](../../../tests/deployment/test_update_recovery.py)、[`tests/deployment/test_updater_task_backend.py`](../../../tests/deployment/test_updater_task_backend.py)。

结果范围：已合入本机回归及已有六项反例记录，不能宣称合同全部满足或实机整体通过。

### E05 按变化交付与发布

源码：[`tooling/release/build-core-components.mjs`](../../../tooling/release/build-core-components.mjs)、[`tooling/release/publish-release.mjs`](../../../tooling/release/publish-release.mjs)、[`docs/release-process.md`](../../../docs/release-process.md)。

测试入口：[`tests/deployment/core_releases.test.cjs`](../../../tests/deployment/core_releases.test.cjs)、[`tests/deployment/cloud_core_release.test.cjs`](../../../tests/deployment/cloud_core_release.test.cjs)。

结果范围：已有流水线；本轮没有执行产品构建、上传或发布。

### E06 可信下载与来源恢复

源码：[`deployment/update/bootstrap.py`](../../../deployment/update/bootstrap.py)、[`deployment/update/releases.js`](../../../deployment/update/releases.js)。

测试入口：[`tests/deployment/test_update_download_sources.py`](../../../tests/deployment/test_update_download_sources.py)。

结果范围：已有下载实现与测试入口，当前国内网络和渠道可达性本轮未验。

### E07 内容、模型用途与凭据保护

源码：[`docs/core-maintenance.md`](../../../docs/core-maintenance.md)、[`specs/product/core/data-safety/spec.md`](../../../specs/product/core/data-safety/spec.md)。

测试入口：[`tests/deployment/test_update_operation_safety.py`](../../../tests/deployment/test_update_operation_safety.py)、[`tests/deployment/test_native_ownership_recovery.py`](../../../tests/deployment/test_native_ownership_recovery.py)。

结果范围：横向合同；映射表示所有相关功能遵循，非逐场景实现或验收通过。

### E08 验收与结果证据

源码：[`CONTRIBUTING.md`](../../../CONTRIBUTING.md)、[`specs/product/core/delivery/spec.md`](../../../specs/product/core/delivery/spec.md)。

测试入口：[`tests/core/repository.test.mjs`](../../../tests/core/repository.test.mjs)。

结果范围：横向验收合同；结果只限本次实际证据。

### E09 Nora人格与按意图日常交流

源码：[`nora/SOUL.md`](../../../nora/SOUL.md)、[`nora/AGENTS.md`](../../../nora/AGENTS.md)、[`nora/greeting.md`](../../../nora/greeting.md)。

测试入口：[`tests/deployment/test_liveware_greeting_order.py`](../../../tests/deployment/test_liveware_greeting_order.py)。

结果范围：已有默认人格、问候与运行指引；模型真实人格表现、情绪分享和任务切换的自然度仍需独立体验证据。

### E10 首次连接、配对、问候与联系人资料

源码：[`deployment/shared/nora_system.py`](../../../deployment/shared/nora_system.py)、[`deployment/shared/nora_profile.py`](../../../deployment/shared/nora_profile.py)、[`nora/greeting.md`](../../../nora/greeting.md)。

测试入口：[`tests/deployment/test_nora_system.py`](../../../tests/deployment/test_nora_system.py)、[`tests/deployment/test_nora_profile.py`](../../../tests/deployment/test_nora_profile.py)、[`tests/deployment/test_liveware_greeting_order.py`](../../../tests/deployment/test_liveware_greeting_order.py)。

结果范围：已有配对、资料初始化和问候流程及测试；真实账号配对与模型文字约束仍须另验。

### E11 应用登记、入口送达与恢复

源码：[`deployment/shared/liveware_integration.py`](../../../deployment/shared/liveware_integration.py)、[`deployment/shared/liveware_notice.py`](../../../deployment/shared/liveware_notice.py)、[`nora/hooks/tavern-liveware-register/handler.py`](../../../nora/hooks/tavern-liveware-register/handler.py)。

测试入口：[`tests/deployment/test_liveware_independent_startup.py`](../../../tests/deployment/test_liveware_independent_startup.py)、[`tests/deployment/test_liveware_greeting_order.py`](../../../tests/deployment/test_liveware_greeting_order.py)、[`tests/deployment/test_liveware_cache_release.py`](../../../tests/deployment/test_liveware_cache_release.py)。

结果范围：已有注册绑定、验证和消息送达入口；真实公网可达、当前账号、卡片送达及页面打开分别验收。

### E12 通过对话发现、验证、保存及切换Nora模型

源码：[`nora/skills/system/model-provider-config/scripts/configure_provider.py`](../../../nora/skills/system/model-provider-config/scripts/configure_provider.py)、[`deployment/shared/hermes_model_config.py`](../../../deployment/shared/hermes_model_config.py)、[`deployment/shared/hermes_model_state.py`](../../../deployment/shared/hermes_model_state.py)、[`deployment/shared/hermes_model_probe.py`](../../../deployment/shared/hermes_model_probe.py)。

测试入口：[`tests/deployment/test_model_provider_skill.py`](../../../tests/deployment/test_model_provider_skill.py)、[`tests/deployment/test_model_candidate_commit.py`](../../../tests/deployment/test_model_candidate_commit.py)、[`tests/deployment/test_model_native_flows.py`](../../../tests/deployment/test_model_native_flows.py)、[`tests/deployment/test_hermes_model_profiles.py`](../../../tests/deployment/test_hermes_model_profiles.py)。

结果范围：已有原生服务发现、向导、候选验证、配置提交和复用模型清单源码及测试；账户权限、各认证方式和真实服务商支持范围分别验证。

### E13 同一实例的授权管理、回执与隐私

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`nora-mcp/src/config.ts`](../../../nora-mcp/src/config.ts)、[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)、[`app/engine/sillytavern/src/nora-control-broker.js`](../../../app/engine/sillytavern/src/nora-control-broker.js)。

测试入口：[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)、[`app/engine/sillytavern/tests/nora-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-controls.test.mjs)。

结果范围：属于所有管理能力的横向合同，已有工具/后端保护源码与测试；不能仅用一条日常管理入口勾选代替各用户流程验收。

### E14 资料库原件、导入导出与应用世界

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`app/engine/sillytavern/src/nora-world-core/library-cards.js`](../../../app/engine/sillytavern/src/nora-world-core/library-cards.js)、[`app/engine/sillytavern/src/nora-world-core/library-profiles.js`](../../../app/engine/sillytavern/src/nora-world-core/library-profiles.js)、[`app/engine/sillytavern/src/nora-world-core/library-worldbooks.js`](../../../app/engine/sillytavern/src/nora-world-core/library-worldbooks.js)。

测试入口：[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)、[`app/engine/sillytavern/tests/nora-library-profiles.test.mjs`](../../../app/engine/sillytavern/tests/nora-library-profiles.test.mjs)、[`app/engine/sillytavern/tests/nora-library-worldbooks.test.mjs`](../../../app/engine/sillytavern/tests/nora-library-worldbooks.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E15 提示词预设库与世界副本管理

源码：[`app/native-extensions/nora-ui/preset-presentation.js`](../../../app/native-extensions/nora-ui/preset-presentation.js)、[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)。

测试入口：[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)、[`app/engine/sillytavern/tests/nora-preset-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-preset-controls.test.mjs)、[`app/engine/sillytavern/tests/nora-preset-model-boundary.test.mjs`](../../../app/engine/sillytavern/tests/nora-preset-model-boundary.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E16 Nora世界、人物、设定及页面协助

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`app/engine/sillytavern/src/nora-world-core/service.js`](../../../app/engine/sillytavern/src/nora-world-core/service.js)、[`app/native-extensions/nora-ui/world-controller.js`](../../../app/native-extensions/nora-ui/world-controller.js)、[`app/native-extensions/nora-ui/character-controller.js`](../../../app/native-extensions/nora-ui/character-controller.js)。

测试入口：[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)、[`app/engine/sillytavern/tests/nora-world-create-delete-workflows.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-create-delete-workflows.test.mjs)、[`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E17 会话读取、生成、编辑、候选与停止

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`app/native-extensions/nora-ui/message-controller.js`](../../../app/native-extensions/nora-ui/message-controller.js)、[`app/native-extensions/nora-ui/story-action-dispatcher.js`](../../../app/native-extensions/nora-ui/story-action-dispatcher.js)、[`app/engine/sillytavern/src/endpoints/nora-story-ledger.js`](../../../app/engine/sillytavern/src/endpoints/nora-story-ledger.js)。

测试入口：[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)、[`app/engine/sillytavern/tests/nora-message-controller.test.mjs`](../../../app/engine/sillytavern/tests/nora-message-controller.test.mjs)、[`app/engine/sillytavern/tests/nora-chat-session-operations.test.mjs`](../../../app/engine/sillytavern/tests/nora-chat-session-operations.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E18 账本状态、整理、关闭与独立重置

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`app/engine/sillytavern/src/nora-story-ledger/core.js`](../../../app/engine/sillytavern/src/nora-story-ledger/core.js)、[`app/engine/sillytavern/src/nora-story-ledger/runtime.js`](../../../app/engine/sillytavern/src/nora-story-ledger/runtime.js)、[`app/native-extensions/nora-ui/ledger-settings-controller.js`](../../../app/native-extensions/nora-ui/ledger-settings-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-story-ledger.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-ledger.test.mjs)、[`app/engine/sillytavern/tests/nora-ledger-settings-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-ledger-settings-ui.test.mjs)、[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E19 备份完整交付、保留及确认恢复

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`app/native-extensions/nora-ui/backup-controller.js`](../../../app/native-extensions/nora-ui/backup-controller.js)。

测试入口：[`nora-mcp/tests/backups.test.mjs`](../../../nora-mcp/tests/backups.test.mjs)、[`nora-mcp/tests/integration/backups.test.mjs`](../../../nora-mcp/tests/integration/backups.test.mjs)、[`app/engine/sillytavern/tests/nora-backup-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-backup-ui.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E20 独立管理Tavern文本模型

源码：[`app/native-extensions/nora-ui/model-controller.js`](../../../app/native-extensions/nora-ui/model-controller.js)、[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)。

测试入口：[`app/engine/sillytavern/tests/nora-model-display.test.mjs`](../../../app/engine/sillytavern/tests/nora-model-display.test.mjs)、[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E21 背景主题与阅读参数协助

源码：[`app/native-extensions/nora-ui/appearance-controller.js`](../../../app/native-extensions/nora-ui/appearance-controller.js)、[`app/native-extensions/nora-ui/reading-controller.js`](../../../app/native-extensions/nora-ui/reading-controller.js)、[`app/engine/sillytavern/src/nora-world-core/reading-preferences.js`](../../../app/engine/sillytavern/src/nora-world-core/reading-preferences.js)。

测试入口：[`app/engine/sillytavern/tests/nora-reading.test.mjs`](../../../app/engine/sillytavern/tests/nora-reading.test.mjs)、[`app/engine/sillytavern/tests/nora-appearance.test.mjs`](../../../app/engine/sillytavern/tests/nora-appearance.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E22 受支持前端插件管理

源码：[`app/native-extensions/nora-ui/plugin-library-controller.js`](../../../app/native-extensions/nora-ui/plugin-library-controller.js)、[`app/native-extensions/nora-ui/extension-controller.js`](../../../app/native-extensions/nora-ui/extension-controller.js)、[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)。

测试入口：[`app/engine/sillytavern/tests/nora-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-controls.test.mjs)、[`app/engine/sillytavern/tests/nora-extension-module-routing.test.mjs`](../../../app/engine/sillytavern/tests/nora-extension-module-routing.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E23 Helper脚本与正则分范围管理

源码：[`app/native-extensions/nora-ui/regex-controller.js`](../../../app/native-extensions/nora-ui/regex-controller.js)、[`app/native-extensions/nora-ui/card-action-gateway.js`](../../../app/native-extensions/nora-ui/card-action-gateway.js)、[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)。

测试入口：[`app/engine/sillytavern/tests/nora-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-controls.test.mjs)、[`app/engine/sillytavern/tests/nora-card-regex.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-regex.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E24 MVU执行面与模型配置管理

源码：[`app/native-extensions/nora-ui/mvu-model-adapter.js`](../../../app/native-extensions/nora-ui/mvu-model-adapter.js)、[`app/native-extensions/nora-ui/mvu-transaction-view.js`](../../../app/native-extensions/nora-ui/mvu-transaction-view.js)、[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)。

测试入口：[`app/engine/sillytavern/tests/nora-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-controls.test.mjs)、[`app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs)、[`app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs)。

结果范围：已有源码或运行入口，本次未运行相应测试、真实账号或模型；不得登记整体用户验收完成。

### E25 扩展可控范围与异步结果合同

源码：[`nora-mcp/src/nora-control-plane.ts`](../../../nora-mcp/src/nora-control-plane.ts)、[`app/native-extensions/nora-ui/card-action-gateway.js`](../../../app/native-extensions/nora-ui/card-action-gateway.js)。

测试入口：[`app/engine/sillytavern/tests/nora-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-controls.test.mjs)、[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)。

结果范围：Quick Reply只读和未知异步效果是支持边界，不应变成待开发Quick Reply执行器或任意页面代码工具。

### E26 分层诊断、已有入口恢复与授权初始化

源码：[`nora/skills/creative/tavern-ops/SKILL.md`](../../../nora/skills/creative/tavern-ops/SKILL.md)、[`nora/skills/creative/tavern-ops/references/diagnostics.md`](../../../nora/skills/creative/tavern-ops/references/diagnostics.md)、[`nora/skills/creative/tavern-ops/references/service-operations.md`](../../../nora/skills/creative/tavern-ops/references/service-operations.md)、[`deployment/shared/liveware_integration.py`](../../../deployment/shared/liveware_integration.py)。

测试入口：[`tests/deployment/test_liveware_independent_startup.py`](../../../tests/deployment/test_liveware_independent_startup.py)、[`tests/deployment/test_liveware_greeting_order.py`](../../../tests/deployment/test_liveware_greeting_order.py)。

结果范围：已有运维指引和实际恢复入口；离线MCP、真实宿主、非默认端口及端到端恢复效果按实际环境另验。

### E27 核心版本检查、独立任务、失败恢复及历史接入

源码：[`nora/skills/system/nora-updater/scripts/update.py`](../../../nora/skills/system/nora-updater/scripts/update.py)、[`deployment/update/task.py`](../../../deployment/update/task.py)、[`deployment/update/task_backend.py`](../../../deployment/update/task_backend.py)、[`deployment/update/update.py`](../../../deployment/update/update.py)、[`deployment/update/recovery.py`](../../../deployment/update/recovery.py)。

测试入口：[`tests/deployment/test_updater_skill_environment.py`](../../../tests/deployment/test_updater_skill_environment.py)、[`tests/deployment/test_updater_task_entry.py`](../../../tests/deployment/test_updater_task_entry.py)、[`tests/deployment/test_update_recovery.py`](../../../tests/deployment/test_update_recovery.py)。

结果范围：已有更新提交、接管、查询、恢复入口及测试；已记录六项反例仍待规划修复，不能把源码合入等同所有更新场景正确或实机验收。

### E28 技能发现安装启用、按需协调与产品包分工

源码：[`nora/AGENTS.md`](../../../nora/AGENTS.md)、[`nora/skills/creative/nora-skill-library/scripts/library.py`](../../../nora/skills/creative/nora-skill-library/scripts/library.py)、[`nora/skills/creative/nora-skill-library/scripts/activate.py`](../../../nora/skills/creative/nora-skill-library/scripts/activate.py)、[`nora/skills/creative/tavern/SKILL.md`](../../../nora/skills/creative/tavern/SKILL.md)。

测试入口：[`tests/deployment/test_nora_system.py`](../../../tests/deployment/test_nora_system.py)。

结果范围：已有运行指引及技能库查询、下载、安装、启用代码；“安装并使用”后续由Nora加载技能，库脚本本身不执行技能任务；公网目录、真实选路与独立ST产品包支持仍单独核验。

### E29 真实配对、内容、档案和维护的按影响验收

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`deployment/shared/nora_system.py`](../../../deployment/shared/nora_system.py)、[`deployment/update/task.py`](../../../deployment/update/task.py)。

测试入口：[`tests/deployment/test_nora_system.py`](../../../tests/deployment/test_nora_system.py)、[`nora-mcp/tests/control.test.mjs`](../../../nora-mcp/tests/control.test.mjs)、[`nora-mcp/tests/backups.test.mjs`](../../../nora-mcp/tests/backups.test.mjs)。

结果范围：这是验收规则，不是新的业务功能；本次只做文档与源码定位，未执行其中真实账号、模型、页面或目标环境验收。

### E30 统一制卡入口与ST/NT目标制作

源码：[`nora/skills/creative/nora-cardforge/SKILL.md`](../../../nora/skills/creative/nora-cardforge/SKILL.md)、[`nora/skills/creative/nora-cardforge/src/project/target-contract.js`](../../../nora/skills/creative/nora-cardforge/src/project/target-contract.js)、[`nora/skills/creative/nora-cardforge/src/project/world-authoring.js`](../../../nora/skills/creative/nora-cardforge/src/project/world-authoring.js)、[`nora/skills/creative/nora-cardforge/src/cli/main.js`](../../../nora/skills/creative/nora-cardforge/src/cli/main.js)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/dual-target.test.js`](../../../nora/skills/creative/nora-cardforge/tests/dual-target.test.js)、[`nora/skills/creative/nora-cardforge/tests/world-authoring.test.js`](../../../nora/skills/creative/nora-cardforge/tests/world-authoring.test.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。双端目标的实际运行支持按作品和环境独立确认。

### E31 纯叙事、轻量状态与离线JSON/PNG文件交付

源码：[`nora/skills/creative/nora-cardforge/src/project/project-engine.js`](../../../nora/skills/creative/nora-cardforge/src/project/project-engine.js)、[`nora/skills/creative/nora-cardforge/src/core/card-io.js`](../../../nora/skills/creative/nora-cardforge/src/core/card-io.js)、[`nora/skills/creative/nora-cardforge/SKILL.md`](../../../nora/skills/creative/nora-cardforge/SKILL.md)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/dual-target.test.js`](../../../nora/skills/creative/nora-cardforge/tests/dual-target.test.js)、[`nora/skills/creative/nora-cardforge/tests/authoring-validation.test.js`](../../../nora/skills/creative/nora-cardforge/tests/authoring-validation.test.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。文件、检查、导入及玩法分别成立，增强机制按作品需要使用。

### E32 按目标交付、授权导入与分阶段回读

源码：[`nora/skills/creative/nora-cardforge/src/install/prepare-import.js`](../../../nora/skills/creative/nora-cardforge/src/install/prepare-import.js)、[`nora/skills/creative/nora-cardforge/references/import-install.md`](../../../nora/skills/creative/nora-cardforge/references/import-install.md)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/prepare-import.test.js`](../../../nora/skills/creative/nora-cardforge/tests/prepare-import.test.js)、[`nora/skills/creative/nora-cardforge/tests/mcp-import.integration.mjs`](../../../nora/skills/creative/nora-cardforge/tests/mcp-import.integration.mjs)、[`nora/skills/creative/nora-cardforge/tests/dual-target.test.js`](../../../nora/skills/creative/nora-cardforge/tests/dual-target.test.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。准备材料或模拟回读不证明真实原生导入、脚本启用或玩法完成。

### E33 旧卡评估、原件导入与保结构文案润色

源码：[`nora/skills/creative/nora-cardforge/src/cli/main.js`](../../../nora/skills/creative/nora-cardforge/src/cli/main.js)、[`nora/skills/creative/nora-cardforge/src/core/card-io.js`](../../../nora/skills/creative/nora-cardforge/src/core/card-io.js)、[`nora/skills/creative/nora-cardforge/src/core/prose-edit.js`](../../../nora/skills/creative/nora-cardforge/src/core/prose-edit.js)、[`nora/skills/creative/nora-cardforge/references/prose-polishing.md`](../../../nora/skills/creative/nora-cardforge/references/prose-polishing.md)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/prose-edit.test.js`](../../../nora/skills/creative/nora-cardforge/tests/prose-edit.test.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。原样导入、仅评估和润色副本是不同请求，不强迫旧卡走新卡构建。

### E34 选定内置NT体验故事并继续同一导入请求

源码：[`nora/skills/creative/nora-cardforge/scripts/starter-story.py`](../../../nora/skills/creative/nora-cardforge/scripts/starter-story.py)、[`nora/skills/creative/nora-cardforge/references/starter-stories.md`](../../../nora/skills/creative/nora-cardforge/references/starter-stories.md)。

测试入口：[`tests/deployment/test_managed_context.py`](../../../tests/deployment/test_managed_context.py)、[`tests/deployment/test_core_refinement.py`](../../../tests/deployment/test_core_refinement.py)、[`tests/deployment/verify_starter_stories.py`](../../../tests/deployment/verify_starter_stories.py)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。随包NT体验故事不代表ST成品，导入完成须同任务回读。

### E35 制作前引导变量与同源定义、真实状态展示

源码：[`nora/skills/creative/nora-cardforge/SKILL.md`](../../../nora/skills/creative/nora-cardforge/SKILL.md)、[`nora/skills/creative/nora-cardforge/src/mvu/mvu-compiler.js`](../../../nora/skills/creative/nora-cardforge/src/mvu/mvu-compiler.js)、[`nora/skills/creative/nora-cardforge/references/variable-reference.md`](../../../nora/skills/creative/nora-cardforge/references/variable-reference.md)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/field-contract.test.js`](../../../nora/skills/creative/nora-cardforge/tests/field-contract.test.js)、[`nora/skills/creative/nora-cardforge/tests/basic-statusbar.test.js`](../../../nora/skills/creative/nora-cardforge/tests/basic-statusbar.test.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。制作指引、同源校验与模型实际响应分别核验，不将工具测试变成用户体验通过。

### E36 复杂玩法的状态写入责任、跨字段结算与历史一致性

源码：[`nora/skills/creative/nora-cardforge/src/mvu/settlement-contract.js`](../../../nora/skills/creative/nora-cardforge/src/mvu/settlement-contract.js)、[`nora/skills/creative/nora-cardforge/src/mvu/settlement-runtime.js`](../../../nora/skills/creative/nora-cardforge/src/mvu/settlement-runtime.js)、[`nora/skills/creative/nora-cardforge/references/complex-cards.md`](../../../nora/skills/creative/nora-cardforge/references/complex-cards.md)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/settlement.test.js`](../../../nora/skills/creative/nora-cardforge/tests/settlement.test.js)、[`nora/skills/creative/nora-cardforge/tests/complex-contract.test.js`](../../../nora/skills/creative/nora-cardforge/tests/complex-contract.test.js)、[`nora/skills/creative/nora-cardforge/tests/mvu-runtime.integration.js`](../../../nora/skills/creative/nora-cardforge/tests/mvu-runtime.integration.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。模拟执行器及本地回归不证明目标模型连续玩法、受控异常或保存重开通过。

### E37 正文、对白、场景和状态的整体视觉与真实交互

源码：[`nora/skills/creative/nora-cardforge/references/frontend-design.md`](../../../nora/skills/creative/nora-cardforge/references/frontend-design.md)、[`nora/skills/creative/nora-cardforge/scripts/frontend-style.js`](../../../nora/skills/creative/nora-cardforge/scripts/frontend-style.js)、[`nora/skills/creative/nora-cardforge/scripts/frontend-probe.js`](../../../nora/skills/creative/nora-cardforge/scripts/frontend-probe.js)、[`nora/skills/creative/nora-cardforge/scripts/complex-example.js`](../../../nora/skills/creative/nora-cardforge/scripts/complex-example.js)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/frontend-design.test.js`](../../../nora/skills/creative/nora-cardforge/tests/frontend-design.test.js)、[`nora/skills/creative/nora-cardforge/tests/dual-target.test.js`](../../../nora/skills/creative/nora-cardforge/tests/dual-target.test.js)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。目标模型改编能力、桌面/窄屏实际阅读与用户审美分别待验。

### E38 双目标复杂作品与技能复用的真实模型和审美验收

源码：[`nora/skills/creative/nora-cardforge/SKILL.md`](../../../nora/skills/creative/nora-cardforge/SKILL.md)、[`nora/skills/creative/nora-cardforge/references/quality-gates.md`](../../../nora/skills/creative/nora-cardforge/references/quality-gates.md)、[`nora/skills/creative/nora-cardforge/references/complex-cards.md`](../../../nora/skills/creative/nora-cardforge/references/complex-cards.md)。

测试入口：[`nora/skills/creative/nora-cardforge/tests/complex-contract.test.js`](../../../nora/skills/creative/nora-cardforge/tests/complex-contract.test.js)、[`nora/skills/creative/nora-cardforge/tests/portable-card.integration.js`](../../../nora/skills/creative/nora-cardforge/tests/portable-card.integration.js)。

结果范围：保持当前roadmap的唯一下一顺位：复杂ST/NT代表作品真实模型长线游玩与审美终审；静态、本机回归、初次导入或手工修复演示只证明各自阶段。

### E39 真实档案、偏好、滚动年表与整理草稿交接

源码：[`story-profile/public/actor.js`](../../../story-profile/public/actor.js)、[`app/engine/sillytavern/src/nora-story-profile.js`](../../../app/engine/sillytavern/src/nora-story-profile.js)、[`app/engine/sillytavern/src/nora-story-ledger/profile-projection.js`](../../../app/engine/sillytavern/src/nora-story-ledger/profile-projection.js)、[`app/native-extensions/nora-ui/story-profile-controller.js`](../../../app/native-extensions/nora-ui/story-profile-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs)、[`app/engine/sillytavern/tests/nora-profile-resources.test.mjs`](../../../app/engine/sillytavern/tests/nora-profile-resources.test.mjs)、[`app/engine/sillytavern/tests/nora-ledger-projection.test.mjs`](../../../app/engine/sillytavern/tests/nora-ledger-projection.test.mjs)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。滚动年表按有效账本只读，不承诺永久全史或全部分支；草稿交接不等于复盘发送。

### E40 部署已配置的人格文本编辑和保存

源码：[`story-profile/public/actor.js`](../../../story-profile/public/actor.js)、[`story-profile/adapters/nora/cli.py`](../../../story-profile/adapters/nora/cli.py)、[`app/engine/sillytavern/src/endpoints/nora-story-profile.js`](../../../app/engine/sillytavern/src/endpoints/nora-story-profile.js)。

测试入口：[`app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs)、[`app/engine/sillytavern/tests/nora-story-profile.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile.test.mjs)、[`app/engine/sillytavern/tests/nora-story-profile-source.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-source.test.mjs)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。人格文本保存、Hermes后续采用、当次回复和真实页面可达性分别验证。

### E41 有证据的增量故事偏好提取、预算及可恢复保存

源码：[`story-profile/core/reflection.py`](../../../story-profile/core/reflection.py)、[`story-profile/core/story_profile.py`](../../../story-profile/core/story_profile.py)、[`story-profile/adapters/nora/preference-checkpoint.js`](../../../story-profile/adapters/nora/preference-checkpoint.js)。

测试入口：[`story-profile/tests/test_reflection_budget.py`](../../../story-profile/tests/test_reflection_budget.py)、[`story-profile/tests/test_reflection_reliability.py`](../../../story-profile/tests/test_reflection_reliability.py)、[`story-profile/tests/test_storage_reliability.py`](../../../story-profile/tests/test_storage_reliability.py)、[`app/engine/sillytavern/tests/nora-story-profile-checkpoint.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-checkpoint.test.mjs)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。目标文本模型返回质量、稳定偏好是否恰当采用以及真实代理/账号仍独立核验。

### E42 有界USER同步、旧MEMORY剧情块退役及缓存结果分离

源码：[`story-profile/core/story_profile.py`](../../../story-profile/core/story_profile.py)、[`deployment/update/update.py`](../../../deployment/update/update.py)。

测试入口：[`story-profile/tests/test_compact_memory_contract.py`](../../../story-profile/tests/test_compact_memory_contract.py)、[`story-profile/tests/test_projections.py`](../../../story-profile/tests/test_projections.py)、[`story-profile/tests/test_no_resident_story_memory.py`](../../../story-profile/tests/test_no_resident_story_memory.py)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。实际配置额度、托管内容、USER写入、旧剧情块清理与提示缓存结果分别记录，保留其他记忆。

### E43 按明确世界/分支有界只读账本与必要近期原文

源码：[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)、[`app/engine/sillytavern/src/nora-story-ledger/story-read.js`](../../../app/engine/sillytavern/src/nora-story-ledger/story-read.js)、[`app/engine/sillytavern/src/nora-story-ledger/read-snapshot.js`](../../../app/engine/sillytavern/src/nora-story-ledger/read-snapshot.js)。

测试入口：[`nora-mcp/tests/story-progress.test.mjs`](../../../nora-mcp/tests/story-progress.test.mjs)（含 `story progress stdio`）、[`app/engine/sillytavern/tests/nora-story-progress-http.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-progress-http.test.mjs)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。工具读取已有源不追加模型整理，但仍进入Nora本次对话上下文，不宣称免费或掌握全部历史。

### E44 全局自动偏好开关、用途费用说明和关闭后的逐请求保护

源码：[`story-profile/adapters/nora/preference-checkpoint.js`](../../../story-profile/adapters/nora/preference-checkpoint.js)、[`story-profile/core/reflection.py`](../../../story-profile/core/reflection.py)、[`app/engine/sillytavern/src/nora-story-profile.js`](../../../app/engine/sillytavern/src/nora-story-profile.js)、[`app/native-extensions/nora-ui/story-profile-controller.js`](../../../app/native-extensions/nora-ui/story-profile-controller.js)。

测试入口：[`story-profile/tests/test_automatic_preference_guard.py`](../../../story-profile/tests/test_automatic_preference_guard.py)、[`app/engine/sillytavern/tests/nora-story-profile-auto-settings.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-auto-settings.test.mjs)、[`app/engine/sillytavern/tests/nora-story-profile-auto-http.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-auto-http.test.mjs)。

结果范围：本轮仅定位既有运行内容、源码与测试入口，未运行对应测试或真实模型，不据此宣称产品/用户验收。无记录默认开与用户主动同意不同，旧关闭保留；该开关只作用偏好复盘。

### E45 Tavern与独立ST的产品接入分工

源码：[`app/engine/sillytavern/src/nora-world-core/index.js`](../../../app/engine/sillytavern/src/nora-world-core/index.js)、[`nora-mcp/src/server.ts`](../../../nora-mcp/src/server.ts)。

测试入口：[`app/engine/sillytavern/tests/nora-world-v2-only.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-v2-only.test.mjs)。

结果范围：Tavern业务及MCP入口已有；这些源码不能证明独立ST产品包完整流程已验收。

### E46 创建、打开与继续稳定世界和会话

源码：[`app/engine/sillytavern/src/nora-world-core/index.js`](../../../app/engine/sillytavern/src/nora-world-core/index.js)、[`app/engine/sillytavern/src/nora-world-core/activation-plan.js`](../../../app/engine/sillytavern/src/nora-world-core/activation-plan.js)、[`app/native-extensions/nora-ui/world-controller.js`](../../../app/native-extensions/nora-ui/world-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-world-core.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-core.test.mjs)、[`app/engine/sillytavern/tests/nora-world-selection-transaction.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-selection-transaction.test.mjs)、[`app/engine/sillytavern/tests/nora-world-store.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-store.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E47 完整卡及资料的预览、导入与失败续接

源码：[`app/engine/sillytavern/src/nora-world-core/st-card-codec.js`](../../../app/engine/sillytavern/src/nora-world-core/st-card-codec.js)、[`app/engine/sillytavern/src/nora-world-core/st-import-staging.js`](../../../app/engine/sillytavern/src/nora-world-core/st-import-staging.js)、[`app/native-extensions/nora-ui/world-creation-controller.js`](../../../app/native-extensions/nora-ui/world-creation-controller.js)、[`app/native-extensions/nora-ui/card-import-preview.js`](../../../app/native-extensions/nora-ui/card-import-preview.js)。

测试入口：[`app/engine/sillytavern/tests/nora-world-create-delete-workflows.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-create-delete-workflows.test.mjs)、[`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs)、[`app/engine/sillytavern/tests/nora-world-capability-integration.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-capability-integration.test.mjs)。

结果范围：导入及续接已有源码和样卡回归入口；格式支持与任意ST生态卡完整玩法兼容分开，真实样卡和目标环境仍需逐项证据。

### E48 保留原故事的重新开局

源码：[`app/engine/sillytavern/src/nora-world-core/world-restart.js`](../../../app/engine/sillytavern/src/nora-world-core/world-restart.js)、[`app/native-extensions/nora-ui/world-creation-controller.js`](../../../app/native-extensions/nora-ui/world-creation-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E49 世界删除预览、确认与中断续查

源码：[`app/engine/sillytavern/src/nora-world-core/service.js`](../../../app/engine/sillytavern/src/nora-world-core/service.js)、[`app/engine/sillytavern/src/nora-world-core/mutation-journal.js`](../../../app/engine/sillytavern/src/nora-world-core/mutation-journal.js)、[`app/native-extensions/nora-ui/world-controller.js`](../../../app/native-extensions/nora-ui/world-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-world-create-delete-workflows.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-create-delete-workflows.test.mjs)、[`app/engine/sillytavern/tests/nora-world-core.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-core.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E50 完整卡分类搜索、封面密度、存库和导出

源码：[`app/engine/sillytavern/src/nora-world-core/library-cards.js`](../../../app/engine/sillytavern/src/nora-world-core/library-cards.js)、[`app/native-extensions/nora-ui/library-controller.js`](../../../app/native-extensions/nora-ui/library-controller.js)、[`app/native-extensions/nora-ui/library-tabs.js`](../../../app/native-extensions/nora-ui/library-tabs.js)。

测试入口：[`app/engine/sillytavern/tests/nora-card-library-dedupe.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-library-dedupe.test.mjs)、[`app/engine/sillytavern/tests/nora-character-library-pagination.test.mjs`](../../../app/engine/sillytavern/tests/nora-character-library-pagination.test.mjs)、[`app/engine/sillytavern/tests/nora-world-library-presentation.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-library-presentation.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E51 库原件删除、引用保护与重复副本清理

源码：[`app/engine/sillytavern/src/nora-world-core/library-cards.js`](../../../app/engine/sillytavern/src/nora-world-core/library-cards.js)、[`app/engine/sillytavern/src/nora-world-core/resource-catalog.js`](../../../app/engine/sillytavern/src/nora-world-core/resource-catalog.js)、[`app/native-extensions/nora-ui/library-controller.js`](../../../app/native-extensions/nora-ui/library-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-card-library-dedupe.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-library-dedupe.test.mjs)、[`app/engine/sillytavern/tests/nora-legacy-character-mutation-guard.test.mjs`](../../../app/engine/sillytavern/tests/nora-legacy-character-mutation-guard.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E52 可复用角色资料与玩家身份库

源码：[`app/engine/sillytavern/src/nora-world-core/library-profiles.js`](../../../app/engine/sillytavern/src/nora-world-core/library-profiles.js)、[`app/native-extensions/nora-ui/library-controller.js`](../../../app/native-extensions/nora-ui/library-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-library-profiles.test.mjs`](../../../app/engine/sillytavern/tests/nora-library-profiles.test.mjs)、[`app/engine/sillytavern/tests/nora-character-editor.test.mjs`](../../../app/engine/sillytavern/tests/nora-character-editor.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E53 世界玩家、独立人物与参与规则编辑

源码：[`app/native-extensions/nora-ui/character-controller.js`](../../../app/native-extensions/nora-ui/character-controller.js)、[`app/engine/sillytavern/src/nora-world-core/service.js`](../../../app/engine/sillytavern/src/nora-world-core/service.js)。

测试入口：[`app/engine/sillytavern/tests/nora-character-editor.test.mjs`](../../../app/engine/sillytavern/tests/nora-character-editor.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E54 独立世界书及世界背景/常驻/触发设定

源码：[`app/engine/sillytavern/src/nora-world-core/library-worldbooks.js`](../../../app/engine/sillytavern/src/nora-world-core/library-worldbooks.js)、[`app/engine/sillytavern/src/nora-world-core/worldbook-entry-edit.js`](../../../app/engine/sillytavern/src/nora-world-core/worldbook-entry-edit.js)、[`app/native-extensions/nora-ui/worldbook-controller.js`](../../../app/native-extensions/nora-ui/worldbook-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-library-worldbooks.test.mjs`](../../../app/engine/sillytavern/tests/nora-library-worldbooks.test.mjs)、[`app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs`](../../../app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E55 库预设模板与世界独立预设编辑应用

源码：[`app/engine/sillytavern/src/nora-preset-library.js`](../../../app/engine/sillytavern/src/nora-preset-library.js)、[`app/native-extensions/nora-ui/preset-presentation.js`](../../../app/native-extensions/nora-ui/preset-presentation.js)、[`app/native-extensions/nora-ui/library-controller.js`](../../../app/native-extensions/nora-ui/library-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-preset-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-preset-controls.test.mjs)、[`app/engine/sillytavern/tests/nora-preset-editor-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-preset-editor-ui.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E56 Tavern文本连接与MVU独立模型配置

源码：[`app/native-extensions/nora-ui/model-controller.js`](../../../app/native-extensions/nora-ui/model-controller.js)、[`app/engine/sillytavern/public/scripts/nora-adapters/model-profiles.js`](../../../app/engine/sillytavern/public/scripts/nora-adapters/model-profiles.js)、[`app/engine/sillytavern/src/nora-mvu-model-config.js`](../../../app/engine/sillytavern/src/nora-mvu-model-config.js)。

测试入口：[`app/engine/sillytavern/tests/nora-model-display.test.mjs`](../../../app/engine/sillytavern/tests/nora-model-display.test.mjs)、[`app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E57 生成、附随调用和只读查询的用途选择

源码：[`app/native-extensions/nora-ui/message-controller.js`](../../../app/native-extensions/nora-ui/message-controller.js)、[`app/native-extensions/nora-ui/smart-reply-controller.js`](../../../app/native-extensions/nora-ui/smart-reply-controller.js)、[`app/native-extensions/nora-ui/ledger-settings-controller.js`](../../../app/native-extensions/nora-ui/ledger-settings-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-model-use-consent.test.mjs`](../../../app/engine/sillytavern/tests/nora-model-use-consent.test.mjs)、[`app/engine/sillytavern/tests/nora-mvu-notice-copy.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-notice-copy.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E58 正文生成、停止、格式输入与智能回复

源码：[`app/native-extensions/nora-ui/message-controller.js`](../../../app/native-extensions/nora-ui/message-controller.js)、[`app/native-extensions/nora-ui/smart-reply-controller.js`](../../../app/native-extensions/nora-ui/smart-reply-controller.js)、[`app/native-extensions/nora-ui/composer-format-controller.js`](../../../app/native-extensions/nora-ui/composer-format-controller.js)、[`app/native-extensions/nora-ui/story-action-dispatcher.js`](../../../app/native-extensions/nora-ui/story-action-dispatcher.js)。

测试入口：[`app/engine/sillytavern/tests/nora-message-controller.test.mjs`](../../../app/engine/sillytavern/tests/nora-message-controller.test.mjs)、[`app/engine/sillytavern/tests/nora-dialogue-style.test.mjs`](../../../app/engine/sillytavern/tests/nora-dialogue-style.test.mjs)、[`app/engine/sillytavern/tests/nora-card-input-generation.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-input-generation.test.mjs)。

结果范围：正文与智能回复已有调度/界面入口，真实模型、流式/非流式及费用和取消结果按目标服务单独验证。

### E59 消息编辑、重生成与候选切换

源码：[`app/native-extensions/nora-ui/message-controller.js`](../../../app/native-extensions/nora-ui/message-controller.js)、[`app/native-extensions/nora-ui/st-message-view-adapter.js`](../../../app/native-extensions/nora-ui/st-message-view-adapter.js)、[`app/native-extensions/nora-ui/story-action-dispatcher.js`](../../../app/native-extensions/nora-ui/story-action-dispatcher.js)。

测试入口：[`app/engine/sillytavern/tests/nora-message-controller.test.mjs`](../../../app/engine/sillytavern/tests/nora-message-controller.test.mjs)、[`app/engine/sillytavern/tests/nora-chat-file-write.test.mjs`](../../../app/engine/sillytavern/tests/nora-chat-file-write.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E60 规范聊天保存及分阶段失败续接

源码：[`app/engine/sillytavern/src/chat-file-write.js`](../../../app/engine/sillytavern/src/chat-file-write.js)、[`app/native-extensions/nora-ui/message-controller.js`](../../../app/native-extensions/nora-ui/message-controller.js)、[`app/native-extensions/nora-ui/story-action-dispatcher.js`](../../../app/native-extensions/nora-ui/story-action-dispatcher.js)。

测试入口：[`app/engine/sillytavern/tests/nora-chat-file-write.test.mjs`](../../../app/engine/sillytavern/tests/nora-chat-file-write.test.mjs)、[`app/engine/sillytavern/tests/nora-message-controller.test.mjs`](../../../app/engine/sillytavern/tests/nora-message-controller.test.mjs)。

结果范围：有保存与续接实现及回归入口；单页/本机证据不外推为任意多页、多进程及掉电场景全验。

### E61 剧情账本、自动/手动整理与独立重置

源码：[`app/engine/sillytavern/src/nora-story-ledger/core.js`](../../../app/engine/sillytavern/src/nora-story-ledger/core.js)、[`app/engine/sillytavern/src/nora-story-ledger/runtime.js`](../../../app/engine/sillytavern/src/nora-story-ledger/runtime.js)、[`app/native-extensions/nora-ui/ledger-settings-controller.js`](../../../app/native-extensions/nora-ui/ledger-settings-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-story-ledger.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-ledger.test.mjs)、[`app/engine/sillytavern/tests/nora-story-ledger-http.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-ledger-http.test.mjs)、[`app/engine/sillytavern/tests/nora-story-ledger-client.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-ledger-client.test.mjs)。

结果范围：账本及派生进度有实现；关键事实保真、长故事多批整理质量和真实模型预算需另验。

### E62 辅助聊天备份的查询下载保留与轮换

源码：[`app/engine/sillytavern/src/chat-backup-store.js`](../../../app/engine/sillytavern/src/chat-backup-store.js)、[`app/engine/sillytavern/src/chat-backup-runtime.js`](../../../app/engine/sillytavern/src/chat-backup-runtime.js)、[`app/native-extensions/nora-ui/backup-controller.js`](../../../app/native-extensions/nora-ui/backup-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-backup-inventory.test.mjs`](../../../app/engine/sillytavern/tests/nora-backup-inventory.test.mjs)、[`app/engine/sillytavern/tests/nora-backup-retention-safety.test.mjs`](../../../app/engine/sillytavern/tests/nora-backup-retention-safety.test.mjs)、[`app/engine/sillytavern/tests/nora-backup-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-backup-ui.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E63 同一世界会话的备份预览和聊天恢复

源码：[`app/engine/sillytavern/src/chat-backup-runtime.js`](../../../app/engine/sillytavern/src/chat-backup-runtime.js)、[`app/engine/sillytavern/src/endpoints/backups.js`](../../../app/engine/sillytavern/src/endpoints/backups.js)、[`app/native-extensions/nora-ui/backup-controller.js`](../../../app/native-extensions/nora-ui/backup-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-chat-backup-runtime.test.mjs`](../../../app/engine/sillytavern/tests/nora-chat-backup-runtime.test.mjs)、[`nora-mcp/tests/backups.test.mjs`](../../../nora-mcp/tests/backups.test.mjs)、[`nora-mcp/tests/integration/backups.test.mjs`](../../../nora-mcp/tests/integration/backups.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E64 受支持前端插件的生命周期管理

源码：[`app/native-extensions/nora-ui/plugin-library-controller.js`](../../../app/native-extensions/nora-ui/plugin-library-controller.js)、[`app/native-extensions/nora-ui/extension-controller.js`](../../../app/native-extensions/nora-ui/extension-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-plugin-library-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-plugin-library-ui.test.mjs)、[`app/engine/sillytavern/tests/nora-script-and-regex.test.mjs`](../../../app/engine/sillytavern/tests/nora-script-and-regex.test.mjs)。

结果范围：有受限前端插件管理入口，服务端插件、任意第三方兼容及刷新后真实代码效果保持各自支持/验证范围。

### E65 Helper按范围管理及普通脚本原地编辑

源码：[`app/native-extensions/nora-ui/extension-controller.js`](../../../app/native-extensions/nora-ui/extension-controller.js)、[`app/native-extensions/nora-ui/library-controller.js`](../../../app/native-extensions/nora-ui/library-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-library-script-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-library-script-ui.test.mjs)、[`app/engine/sillytavern/tests/nora-script-and-regex.test.mjs`](../../../app/engine/sillytavern/tests/nora-script-and-regex.test.mjs)、[`app/engine/sillytavern/tests/nora-helper-world-identity.test.mjs`](../../../app/engine/sillytavern/tests/nora-helper-world-identity.test.mjs)。

结果范围：已有脚本管理/编辑入口，按钮与接口能力分别核对，内置托管MVU及文件夹不扩成任意源码编辑。

### E66 正则规则、模板和原生许可管理

源码：[`app/native-extensions/nora-ui/regex-controller.js`](../../../app/native-extensions/nora-ui/regex-controller.js)、[`app/native-extensions/nora-ui/extension-controller.js`](../../../app/native-extensions/nora-ui/extension-controller.js)。

测试入口：[`app/engine/sillytavern/tests/nora-card-regex.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-regex.test.mjs)、[`app/engine/sillytavern/tests/nora-preset-extensions.test.mjs`](../../../app/engine/sillytavern/tests/nora-preset-extensions.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E67 受信任卡片动作与增强首次授权

源码：[`app/native-extensions/nora-ui/card-action-gateway.js`](../../../app/native-extensions/nora-ui/card-action-gateway.js)、[`app/native-extensions/nora-ui/card-capability-controller.js`](../../../app/native-extensions/nora-ui/card-capability-controller.js)、[`app/native-extensions/nora-ui/story-action-dispatcher.js`](../../../app/native-extensions/nora-ui/story-action-dispatcher.js)。

测试入口：[`app/engine/sillytavern/tests/nora-card-capability-controller.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-capability-controller.test.mjs)、[`app/engine/sillytavern/tests/nora-card-input-generation.test.mjs`](../../../app/engine/sillytavern/tests/nora-card-input-generation.test.mjs)。

结果范围：已定位已有源码与回归入口；本轮未运行这些产品测试，未证明目标设备、真实模型或用户体验验收。

### E68 MVU运行、模型来源和逐轮变量更新

源码：[`app/native-extensions/nora-ui/mvu-model-adapter.js`](../../../app/native-extensions/nora-ui/mvu-model-adapter.js)、[`app/native-extensions/nora-ui/mvu-transaction-view.js`](../../../app/native-extensions/nora-ui/mvu-transaction-view.js)、[`app/engine/sillytavern/src/nora-mvu-model-config.js`](../../../app/engine/sillytavern/src/nora-mvu-model-config.js)。

测试入口：[`app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs)、[`app/engine/sillytavern/tests/nora-mvu-source-result.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-source-result.test.mjs)、[`app/engine/sillytavern/tests/nora-mvu-save-confirmation.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-save-confirmation.test.mjs)。

结果范围：已有MVU配置/运行/结果实现；运行时就绪、初始化、当轮更新、合法无变化、保存与恢复各自证明，完整玩法长线仍待目标环境证据。

### E69 故事界面、新手世界与最后世界续接

源码：[`app/native-extensions/nora-ui/startup-controller.js`](../../../app/native-extensions/nora-ui/startup-controller.js)、[`app/native-extensions/nora-ui/shell-controller.js`](../../../app/native-extensions/nora-ui/shell-controller.js)、[`app/native-extensions/nora-ui/world-controller.js`](../../../app/native-extensions/nora-ui/world-controller.js)、[`app/engine/sillytavern/src/nora-world-core/builtin-welcome.js`](../../../app/engine/sillytavern/src/nora-world-core/builtin-welcome.js)。

测试入口：[`app/engine/sillytavern/tests/nora-startup-readiness.test.mjs`](../../../app/engine/sillytavern/tests/nora-startup-readiness.test.mjs)、[`app/engine/sillytavern/tests/nora-world-rail.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-rail.test.mjs)、[`app/engine/sillytavern/tests/nora-startup-asset-budget-contract.mjs`](../../../app/engine/sillytavern/tests/nora-startup-asset-budget-contract.mjs)。

结果范围：界面及启动源码存在，新手初始化是有条件MAY能力；可见外壳、核心就绪、世界打开和模型首响分别核验。

### E70 主题背景与全局/世界阅读参数

源码：[`app/native-extensions/nora-ui/appearance-controller.js`](../../../app/native-extensions/nora-ui/appearance-controller.js)、[`app/native-extensions/nora-ui/world-theme-controller.js`](../../../app/native-extensions/nora-ui/world-theme-controller.js)、[`app/native-extensions/nora-ui/reading-controller.js`](../../../app/native-extensions/nora-ui/reading-controller.js)、[`app/engine/sillytavern/src/nora-world-core/reading-preferences.js`](../../../app/engine/sillytavern/src/nora-world-core/reading-preferences.js)。

测试入口：[`app/engine/sillytavern/tests/nora-reading.test.mjs`](../../../app/engine/sillytavern/tests/nora-reading.test.mjs)、[`app/engine/sillytavern/tests/nora-appearance.test.mjs`](../../../app/engine/sillytavern/tests/nora-appearance.test.mjs)、[`app/engine/sillytavern/tests/nora-world-theme.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-theme.test.mjs)。

结果范围：阅读和主题既有实现；在线控制、持久保存与页面应用/实际视觉分别确认，卡内iframe和任意CSS不扩成通用编辑器。

### E71 偏好设置、档案入口与整理草稿交接

源码：[`app/native-extensions/nora-ui/story-profile-controller.js`](../../../app/native-extensions/nora-ui/story-profile-controller.js)、[`story-profile/public/actor.js`](../../../story-profile/public/actor.js)。

测试入口：[`app/engine/sillytavern/tests/nora-panel-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-panel-controls.test.mjs)、[`app/engine/sillytavern/tests/nora-story-ledger-client.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-ledger-client.test.mjs)。

结果范围：入口/偏好设置及草稿交接已有实现；填写草稿与真实发送/付费复盘分开，独立酒馆按实际连接呈现。

### E72 编辑保护、键盘焦点与移动视口

源码：[`app/native-extensions/nora-ui/viewport-controller.js`](../../../app/native-extensions/nora-ui/viewport-controller.js)、[`app/native-extensions/nora-ui/dialog-controller.js`](../../../app/native-extensions/nora-ui/dialog-controller.js)、[`app/native-extensions/nora-ui/style.css`](../../../app/native-extensions/nora-ui/style.css)。

测试入口：[`app/engine/sillytavern/tests/nora-dialog-controller.test.mjs`](../../../app/engine/sillytavern/tests/nora-dialog-controller.test.mjs)、[`app/engine/sillytavern/tests/nora-mobile-viewport-contract.mjs`](../../../app/engine/sillytavern/tests/nora-mobile-viewport-contract.mjs)。

结果范围：已有布局、视口和编辑保护源码及合约入口；实际手机软键盘、WebView、缩放和辅助访问尚需设备/场景证据。

### E73 独立酒馆与Nora协助的部署维护连续性

源码：[`app/engine/sillytavern/src/nora-world-core/index.js`](../../../app/engine/sillytavern/src/nora-world-core/index.js)、[`deployment/update/update.py`](../../../deployment/update/update.py)、[`deployment/update/recovery.py`](../../../deployment/update/recovery.py)。

测试入口：[`app/engine/sillytavern/tests/nora-world-v2-endpoint.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-v2-endpoint.test.mjs)、[`tests/deployment/test_standalone_update_recovery.py`](../../../tests/deployment/test_standalone_update_recovery.py)。

结果范围：有部署/维护入口；本轮不复跑维护，原实例数据、真实Nora链路、Linux目标和跨设备入口各自证据独立。

### E74 按变更影响逐项验收用户结果

源码：[`tooling/checks/core-source-gate.mjs`](../../../tooling/checks/core-source-gate.mjs)。

结果范围：这是验收合同而非独立待开发功能，现有源码门禁不代替真实模型/设备/用户验收。

## core/data-safety

原规格：[specs/product/core/data-safety/spec.md](../../../specs/product/core/data-safety/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| PB-05-01 普通维护保留用户内容 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 优先保护用户内容与可用能力，维护校验围绕本次受管写入。 |
| PB-05-02 / PR-05 模型用途隔离与结果 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付)、[Nora 模型配置](../../roadmap.md#模型与技能)、[Tavern 文本模型](../../roadmap.md#故事生成与阅读)、[MVU 运行管理](../../roadmap.md#扩展与玩法) | Nora、Tavern 文本和 MVU 模型按用途独立配置并反馈结果。 |
| PB-05-03 用户内容不作为程序维护冻结条件 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 优先保护用户内容与可用能力，维护校验围绕本次受管写入。 |
| PB-05-04 程序回退与数据恢复分开 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 程序回退保留当前用户数据，历史任务和重试按真实效果安全收尾。 |
| PB-05-05 长期私人内容与故事事实 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 私人原件、稳定偏好与虚构剧情分别管理，并保留原档案和其他记忆。 |
| PB-08-01 辅助聊天备份失败不冒充保存失败 | 横向约束 | [聊天备份管理](../../roadmap.md#部署与恢复)、[保存与失败续接](../../roadmap.md#故事生成与阅读) | 辅助备份失败单独提醒，规范聊天保存和合法操作按各自结果处理。 |
| PB-08-02 程序恢复准备只约束依赖它的写入 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-08-03 配置恢复保证如实分级 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 区分持久备份、普通异常回滚和恢复未确认，按实际配置入口保证范围报告。 |
| PB-05-09 读取不授权生成或额外发送 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 读取使用已有数据，主动生成与附随用途分别处理，费用以真实服务和回执为据。 |
| PB-05-10 主动模型动作沿用原交互 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 读取使用已有数据，主动生成与附随用途分别处理，费用以真实服务和回执为据。 |
| PB-05-11 附随请求保留分用途选择 | 功能 | [MVU 运行管理](../../roadmap.md#扩展与玩法)、[剧情账本管理](../../roadmap.md#故事进度与档案) | 通过原设置保留额外 MVU 与账本整理的分用途选择。 |
| PB-05-12 后台偏好默认与关闭选择 | 横向约束 | [自动偏好设置](../../roadmap.md#偏好与记忆) | 偏好复盘默认与已有关闭选择按唯一规格保留，其他用途独立判断。 |
| PB-05-06 用量与计费事实不得推测 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 读取使用已有数据，主动生成与附随用途分别处理，费用以真实服务和回执为据。 |
| PB-05-07 取消超时与生成结果未知 | 横向约束 | [保存与失败续接](../../roadmap.md#故事生成与阅读) | 取消和未知结果保留原任务查询，生成后保存失败优先只补保存。 |
| PB-05-08 诊断与公开资源排除私人内容 | 横向约束 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 分开呈现运行、连接、恢复和诊断送达，并保留原因和脱敏边界。 |

## core/delivery

原规格：[specs/product/core/delivery/spec.md](../../../specs/product/core/delivery/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| PB-09-01 组件版本与发布身份分开 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-02 按变化类别构建及交付 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-03 文档工具变化与未知影响 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-04 首装与既有实例更新分别验收 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[安装与原实例接入](../../roadmap.md#部署与恢复) | 首次安装与已有实例更新分别取得适用组合证据。 |
| PB-09-05 本次产物与目标环境证据绑定 | 验收 | [交付组合验收](../../roadmap.md#共同约束与交付)、[组件构建与交付](../../roadmap.md#共同约束与交付) | 制品、源码、固定输入、平台与本次验证绑定，复用须说明等价依据。 |
| PB-09-06 真实状态及复用理由如实登记 | 验收 | [交付组合验收](../../roadmap.md#共同约束与交付) | 完整报告通过与未验状态，以用户结果和实际支持范围确定结论。 |
| PB-09-07 历史资源复用与兼容入口保留 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-08 旧安装器组合如实标识 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-09 失败续跑绑定原产物与证据 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-10 发布资源身份不可混用 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-11 国内可用的可信下载 | 功能 | [可信下载](../../roadmap.md#部署与恢复) | 核验可信版本查询、国内下载渠道、来源切换、适用续传和文件完整性。 |
| PB-09-12 正式发布须有独立授权 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-09-13 构建前有相关检查依据 | 验收 | [交付组合验收](../../roadmap.md#共同约束与交付) | 完整报告通过与未验状态，以用户结果和实际支持范围确定结论。 |
| PB-09-14 验收结论按用户结果和实际范围 | 验收 | [交付组合验收](../../roadmap.md#共同约束与交付) | 完整报告通过与未验状态，以用户结果和实际支持范围确定结论。 |
| PB-09-15 不增加未确认性能和兼容承诺 | 验收 | [交付组合验收](../../roadmap.md#共同约束与交付) | 完整报告通过与未验状态，以用户结果和实际支持范围确定结论。 |
| PR-14 下载与诊断结果分别验证 | 验收 | [可信下载](../../roadmap.md#部署与恢复)、[分层诊断与恢复](../../roadmap.md#部署与恢复)、[交付组合验收](../../roadmap.md#共同约束与交付) | 下载完整性、诊断送达与原业务结果分别验证。 |

## core/maintenance

原规格：[specs/product/core/maintenance/spec.md](../../../specs/product/core/maintenance/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| PB-07-01 / PR-09 安装配置配对服务与维护分别报告 | 功能 | [服务与状态](../../roadmap.md#部署与恢复) | 分别呈现安装、配置、配对、服务及维护事实。 |
| PB-07-02 局部运行失败仅限制相应能力 | 横向约束 | [服务与状态](../../roadmap.md#部署与恢复) | 尊重既有服务控制权，状态使用当前事实，故障仅限制相关操作。 |
| PB-07-03 世界与扩展能力分别就绪 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容)、[Helper 脚本](../../roadmap.md#扩展与玩法)、[MVU 运行管理](../../roadmap.md#扩展与玩法) | 基础世界可用与增强能力就绪分别判断，保留已确认基础故事。 |
| PB-07-04 活跃写者与恢复互斥 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-07-05 已结束失败不永久占用维护状态 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-07-06 状态查询使用当前运行事实 | 横向约束 | [服务与状态](../../roadmap.md#部署与恢复) | 尊重既有服务控制权，状态使用当前事实，故障仅限制相关操作。 |
| PB-07-07 合法重试与配对码保护 | 横向约束 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 条件修正后允许合法重试，配对码仅按本人显式提交使用。 |
| PB-07-08 准入校验只限制依赖它的操作 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-07-09 记录缓存与真实效果分开 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-07-10 失败说明保留原因与操作范围 | 横向约束 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 分开呈现运行、连接、恢复和诊断送达，并保留原因和脱敏边界。 |
| PB-06-01 核心更新的真实范围 | 功能 | [核心更新](../../roadmap.md#部署与恢复) | 按适用变化更新 Nora、Tavern 和共享核心组件，依赖按需要处理。 |
| PB-06-02 默认更新技能与ST分工 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复)、[ST 维护](../../roadmap.md#产品选择与独立-st)、[产品选择与隔离](../../roadmap.md#产品选择与独立-st) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-06-03 更新目标先明确且分别授权 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-06-04 核心更新入口独立于桌面 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-06-05 APP与核心任务隔离 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-06-06 兼容限制对应真实依赖 | 横向约束 | [组件构建与交付](../../roadmap.md#共同约束与交付) | 按变化和真实依赖固定组件及资源身份，历史兼容、候选构建与正式发布分别处理。 |
| PB-06-07 独立接管与同实例互斥 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-06-08 历史联合任务只安全收尾 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 程序回退保留当前用户数据，历史任务和重试按真实效果安全收尾。 |
| PB-06-09 现有部署权限不增加额外准入 | 横向约束 | [安装与原实例接入](../../roadmap.md#部署与恢复) | 区分使用与维护授权，并按当前部署实际权限和安装身份操作。 |
| PB-06-10 更新阶段与真实执行责任 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 固定目标和受管范围，复用互斥与独立执行结果，按真实写者和恢复效果结束任务。 |
| PB-06-11 成功条件包含任务结束与保护边界 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复) | 目标正确、运行验证和内容保护通过且任务结束后确认成功。 |
| PR-12 按恢复事实给出下一步 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 程序回退保留当前用户数据，历史任务和重试按真实效果安全收尾。 |
| PB-06-12 固定目标与失败记录保留 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 程序回退保留当前用户数据，历史任务和重试按真实效果安全收尾。 |
| PB-06-13 无法对话时不扩大更新授权 | 横向约束 | [服务与状态](../../roadmap.md#部署与恢复) | 尊重既有服务控制权，状态使用当前事实，故障仅限制相关操作。 |

## core/scope

原规格：[specs/product/core/scope/spec.md](../../../specs/product/core/scope/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| PB-01-01 自由开展并继续故事 | 功能 | [世界与会话管理](../../roadmap.md#世界与内容) | 普通玩家创建、互动、保存并继续同一故事，Nora 提供陪伴。 |
| PB-01-02 保护内容与已确认可用能力 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 优先保护用户内容与可用能力，维护校验围绕本次受管写入。 |
| PB-02-01 核心与桌面作者边界 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 按核心唯一作者维护 Nora、Tavern、MCP 及部署职责与固定共享输入。 |
| PB-02-02 使用与维护授权分别判断 | 横向约束 | [安装与原实例接入](../../roadmap.md#部署与恢复) | 区分使用与维护授权，并按当前部署实际权限和安装身份操作。 |
| PB-02-03 使用形态与部署场景独立 | 功能 | [产品选择与隔离](../../roadmap.md#产品选择与独立-st) | 保留 Nora＋Tavern、独立 ST、多产品及单独 Tavern 的使用选择。 |
| PB-03-01 完整版首次配置与配对 | 功能 | [配对与首次问候](../../roadmap.md#认识与日常交流)、[Nora 模型配置](../../roadmap.md#模型与技能)、[安装与原实例接入](../../roadmap.md#部署与恢复) | 完整版首次配置 Nora 并完成 ClawChat 配对，缺项引导设置。 |
| PB-02-04 产品选择的作用范围 | 功能 | [产品选择与隔离](../../roadmap.md#产品选择与独立-st) | 保留 Nora＋Tavern、独立 ST、多产品及单独 Tavern 的使用选择。 |
| PB-02-05 从零使用与接入已有安装 | 功能 | [安装与原实例接入](../../roadmap.md#部署与恢复)、[ST 从零使用](../../roadmap.md#产品选择与独立-st)、[ST 已有安装接入](../../roadmap.md#产品选择与独立-st) | 产品包承接从零准备与已有安装接入，分别确认各阶段结果。 |
| PB-02-06 按产品组织能力 | 横向约束 | [技能发现与使用](../../roadmap.md#模型与技能) | Nora 按产品包组织能力并协调技能，配置归各产品负责。 |
| PB-02-07 多产品隔离与用户选择保留 | 横向约束 | [产品选择与隔离](../../roadmap.md#产品选择与独立-st) | 切换默认保留原安装和数据，各产品按实际能力独立配置与维护。 |
| PB-02-08 产品能力不得相互冒充 | 横向约束 | [产品选择与隔离](../../roadmap.md#产品选择与独立-st) | 切换默认保留原安装和数据，各产品按实际能力独立配置与维护。 |
| PB-02-09 Linux与平台支持范围 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复) | Linux 为正式目标，实际入口、平台、账号和模型分别验收。 |
| PB-02-10 当前实例的可信身份 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 安装记录、实际解释器、进程和接口相互核验同一目标实例。 |
| PB-02-11 既有服务控制权 | 横向约束 | [服务与状态](../../roadmap.md#部署与恢复) | 尊重既有服务控制权，状态使用当前事实，故障仅限制相关操作。 |
| PB-02-12 模块结果由实际业务承担 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能)、[世界与会话管理](../../roadmap.md#世界与内容) | 界面与 MCP 复用同一后端业务，模型回复与持久结果分开。 |
| PB-02-13 公共集成与维护结果交接 | 横向约束 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 分开呈现运行、连接、恢复和诊断送达，并保留原因和脱敏边界。 |
| PB-02-14 平台验收覆盖实际入口 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复) | Linux 为正式目标，实际入口、平台、账号和模型分别验收。 |

## nora/acceptance

原规格：[specs/product/nora/acceptance/spec.md](../../../specs/product/nora/acceptance/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| PR-06 配对与合法重试 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[配对与首次问候](../../roadmap.md#认识与日常交流) | 真实配对、模型与连接分别验证，换码重试不受旧失败永久锁定。 |
| PR-07 内容管理共用结果 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[授权操作接口](../../roadmap.md#模型与技能) | 界面和MCP核验同一内容目标、权限、修订、归属及保存应用运行结果。 |
| PR-08 档案用途与真实证据 | 验收 | [偏好采用验收](../../roadmap.md#偏好与记忆)、[长故事记忆验收](../../roadmap.md#故事进度与档案)、[故事档案与年表](../../roadmap.md#故事进度与档案) | 以实际证据分别核验偏好、账本、年表、USER同步与缓存，真实目标选择独立验证。 |
| PR-10 核心自主更新连续性 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[核心更新](../../roadmap.md#部署与恢复) | 核验核心任务接管后对话断开仍执行、同任务终态、版本与数据保留，按实际目标环境取证。 |
| N-AC-01 按影响选择验收且不扩大结论 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[交付组合验收](../../roadmap.md#共同约束与交付)、[复杂成品验收](../../roadmap.md#变量视觉与复杂玩法) | 按影响选择能力验收，区分文档、实现、模拟、真实模型、审美、部署和发行证据。 |

## nora/authorized-management

原规格：[specs/product/nora/authorized-management/spec.md](../../../specs/product/nora/authorized-management/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-06-01 共用业务事实 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 通过同一实例的共享业务执行并回读；页面与MCP保持同一世界和保存事实。 |
| N-06-02 真实目标与资源身份 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 查询真实世界、会话、页面与资源身份，同名多目标先明确选择。 |
| N-06-03 授权不由工具字段创造 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 只读和操作模式分开，写入、删除、脚本与付费模型许可传递既有用户授权。 |
| N-06-04 接口、实例与页面能力 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 使用当前schema与工具目录，同主机同实例和目标页分别校验。 |
| N-06-05 修订与未知结果 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 未知写入沿原请求查回执，冲突先重读，队列、运行、刷新与完成分开。 |
| N-06-06 内容与能力不足的边界 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 卡片脚本聊天是内容；工具缺项不通过任意代码或猜测命令越界补齐。 |
| N-19-01 按实际阶段说明结果 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 按目标、阶段、实际改变、仍可用部分与下一步说明结果及批量部分完成。 |
| N-19-02 重试、付费和异步状态 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 重试遵守原合同，付费超时和异步回调保留未知，故障归因依赖证据。 |
| N-19-03 智能体上下文与诊断隐私 | 横向约束 | [授权操作接口](../../roadmap.md#模型与技能) | 模型按用途接收必要私人内容，诊断、凭据及回复保护保持独立。 |

## nora/card-authoring

原规格：[specs/product/nora/card-authoring/spec.md](../../../specs/product/nora/card-authoring/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-07-01 单一入口与既有能力 | 功能 | [ST／NT 目标制作](../../roadmap.md#制作与交付) | 一个正式nora-cardforge入口保留NT创作、评估、润色、工程、文件与既有视觉资源；保留自定义技能、旧工程和原件。 |
| N-07-02 制作前确认ST或NT | 功能 | [ST／NT 目标制作](../../roadmap.md#制作与交付) | 目标专属制作前明确ST或NT，已有目标及续作沿用；目标未知或冲突先澄清，不按默认产品、安装或扩展名代选。 |
| N-07-03 目标选择作用范围 | 横向约束 | [ST／NT 目标制作](../../roadmap.md#制作与交付) | 目标选择仅作用当前作品并记录于任务或工程；切换保留原稿，导入另核产品、实例和对象，不附带更换默认、模型或安装。 |
| N-07-04 NT目标的实际组织 | 功能 | [ST／NT 目标制作](../../roadmap.md#制作与交付) | NT作品分别落实世界玩家、独立人物、稳定身份、激活规则、世界书、变量及工程；读者摘要不替代模型设定，保留自由代入。 |
| N-07-05 ST目标的实际组织 | 功能 | [ST／NT 目标制作](../../roadmap.md#制作与交付) | ST作品使用实际目标版本和扩展协议及标准角色字段，核对多人物与玩法；卡中玩家设定不等于全局Persona，NT标记和导入不能证明ST。 |
| N-07-06 共用方法与缺项 | 横向约束 | [ST／NT 目标制作](../../roadmap.md#制作与交付) | 复用适用共创方法和原件保护，目标参考按需读取；目标能力缺项保留用户选择，不以改名、占位或NT样例代替ST成果。 |
| N-07-07 文件制作完成边界 | 功能 | [轻量与文件交付](../../roadmap.md#制作与交付) | 仅文件用途在独立草稿生成实际JSON或PNG并做目标检查，说明运行未验；离线制作不依赖产品、MCP或模型，也按需采用增强功能。 |
| N-07-08 导入与玩法分别完成 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法)、[按目标交接](../../roadmap.md#制作与交付) | 导入须完成确切目标操作及回读，玩法须实际场景证据；文件、静态检查、导入、提示采用、脚本界面、保存与关系资料分别验收。 |
| N-07-09 旧卡评估与原样导入 | 功能 | [旧卡评估与润色](../../roadmap.md#制作与交付) | 旧卡评估读取真实内嵌数据和依赖，区分内容结构与运行未知；原样导入保持确切文件和校验身份，不按新卡规范重写旧卡未知字段。 |
| N-07-10 文案润色与复核副本 | 功能 | [旧卡评估与润色](../../roadmap.md#制作与交付) | 文案润色只改获授权文案并生成复核副本，保留玩法、技术结构和原卡；工具不支持的扩展路径据实说明。 |
| N-07-11 体验故事与请求身份 | 功能 | [内置体验故事](../../roadmap.md#制作与交付) | 选定内置NT故事后暂存随包确切素材并走同一世界导入回读；问候不提前安装，损坏不生成替代品，未知重试保持原请求身份。 |
| N-07-12 交付层次与质量独立 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法)、[按目标交接](../../roadmap.md#制作与交付) | 导出、存库、建新世界、替换旧世界、实测及创作质量分别跟踪；仅文件不授权覆盖世界，不新增未经确认的评分、评审模型或付费试作。 |

## nora/card-variables-visuals

原规格：[specs/product/nora/card-variables-visuals/spec.md](../../../specs/product/nora/card-variables-visuals/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-07-V01 制作前主动引导变量 | 功能 | [变量引导与定义](../../roadmap.md#变量视觉与复杂玩法) | 理解玩法后、制作前主动建议跨轮状态的初值、变化依据、互动用途及显示；用户决定体验，纯叙事或拒绝变量仍继续作品。 |
| N-07-V02 统一定义与真实显示 | 横向约束 | [变量引导与定义](../../roadmap.md#变量视觉与复杂玩法) | 变量使用同一定义生成校验和真实显示，区分初值、当前与未初始化；制作前引导不能用事后补面板替代，未知剧情保持秘密。 |
| N-07-V03 状态设计随作品成立 | 功能 | [整体阅读视觉](../../roadmap.md#变量视觉与复杂玩法) | 按作品题材设计状态信息层级、颜色字体布局与窄屏折叠，内容和视觉共同设计，避免将某个样例变成统一皮肤。 |
| N-07-V04 正文与状态整体呈现 | 功能 | [整体阅读视觉](../../roadmap.md#变量视觉与复杂玩法) | 正文、对白、场景和消息对应状态形成整体阅读体验，真实消息正文完整不重复并保留原聊天，桌面和窄屏均可读。 |
| N-07-V05 模型可改编的视觉示例 | 功能 | [整体阅读视觉](../../roadmap.md#变量视觉与复杂玩法) | 提供目标模型可读取改编的HTML/CSS及完整视觉指引；成效以模型新作品和实际目标页面验证，模型初稿、修正和人工补写分开记录。 |
| N-07-V06 视觉、逻辑与审美分开验收 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法) | 样式、初始化、剧情更新、保存、技术可用与审美分别验收；首屏证据不扩成持续运行，未确认风格数量和规模保持待定。 |

## nora/chat-ledger-backups

原规格：[specs/product/nora/chat-ledger-backups/spec.md](../../../specs/product/nora/chat-ledger-backups/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-10-01 分页读取与原生成流程 | 功能 | [消息与候选](../../roadmap.md#故事生成与阅读)、[故事生成与输入](../../roadmap.md#故事生成与阅读) | 分页读取目标会话，发送重生成建议回复复用在线生成流程和模型许可。 |
| N-10-02 取消、编辑与候选影响 | 功能 | [故事生成与输入](../../roadmap.md#故事生成与阅读)、[消息与候选](../../roadmap.md#故事生成与阅读) | 停止先请求后核验，在线编辑、用户重生成及候选切换按实际影响处理。 |
| N-10-03 后端历史编辑合同 | 功能 | [消息与候选](../../roadmap.md#故事生成与阅读)、[故事生成与输入](../../roadmap.md#故事生成与阅读) | 后端历史编辑绑定完整签名并明确截断后文，与在线页面编辑分开。 |
| N-11-01 账本状态与原文保护 | 横向约束 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 账本候选、激活记忆和受保护历史分开，关闭整理保留已应用保护，查询不生成。 |
| N-11-02 独立账本重置 | 功能 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 账本重置独立确认范围，保留聊天与MVU，遵守备份和修订合同。 |
| N-11-03 备份动作与读取范围 | 功能 | [聊天备份管理](../../roadmap.md#部署与恢复)、[聊天恢复](../../roadmap.md#部署与恢复) | 分别提供备份查询、预览、完整导出、保留、删除及恢复，并区分更新程序副本。 |
| N-11-04 同一备份预览与恢复 | 功能 | [聊天备份管理](../../roadmap.md#部署与恢复)、[聊天恢复](../../roadmap.md#部署与恢复) | 预览同一世界会话的备份变化后按批准哈希版本恢复，未知结果沿原请求查询。 |

## nora/complex-card-delivery

原规格：[specs/product/nora/complex-card-delivery/spec.md](../../../specs/product/nora/complex-card-delivery/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| CF-C01 真实玩法闭环 | 功能 | [玩法闭环与真实交互](../../roadmap.md#变量视觉与复杂玩法)、[复杂变量结算](../../roadmap.md#变量视觉与复杂玩法) | 制作前定义玩家行为、自由度、目标分支、成败与跨轮后果，并实际串联声明机制；复杂度取决于相互作用而非字段或按钮数量。 |
| CF-C02 完整变量合同 | 横向约束 | [复杂变量结算](../../roadmap.md#变量视觉与复杂玩法) | 变量的初值、模型可见结构范围及更新条件、运行校验和前端读取共用定义，实际模型请求须携带约束并遵守玩家已知范围。 |
| CF-C03 写入责任与确定性结算 | 功能 | [复杂变量结算](../../roadmap.md#变量视觉与复杂玩法) | 按状态明确事实提取、程序计算或用户操作的写入责任，单轮幅度、阶段前置与跨字段结算有可审查实现且只结算一次。 |
| CF-C04 更新与失败闭环 | 横向约束 | [复杂变量结算](../../roadmap.md#变量视觉与复杂玩法) | 按目标支持更新并区分无变化、漏输出、无效命令、校验与保存失败，保留已提交状态并以目标实测纠正路径重试。 |
| CF-C05 正文与真实交互 | 功能 | [玩法闭环与真实交互](../../roadmap.md#变量视觉与复杂玩法)、[整体阅读视觉](../../roadmap.md#变量视觉与复杂玩法) | 成品显示对应消息的真实正文、对白、人物和状态；按钮、物品、任务与选择产生约定后果并处理重复，桌面窄屏分别验证。 |
| CF-C06 持久玩法与历史操作 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法)、[复杂变量结算](../../roadmap.md#变量视觉与复杂玩法) | 保存刷新重入后继续同一玩法，历史消息、重生成或swipe与声明回退路径不能串状态或重复结算，按实际已声明操作验收。 |
| CF-C07 完整交付与阶段结果 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法)、[按目标交接](../../roadmap.md#制作与交付) | 复杂成品交付实际JSON、适用PNG、可编辑工程及依赖使用说明，取得原生导入和真实模型玩法证据；关键玩法失败不能标成完整可用。 |
| CF-C08 技能可复用性 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法) | 流程、资料、完整示例和工具须能由实际目标模型复用制作新作品；区分模型初稿、反馈修正与人工补写，单个手修演示证据有限。 |
| CF-C09 双目标完整代表作品验收 | 验收 | [复杂成品验收](../../roadmap.md#变量视觉与复杂玩法) | 同一完整代表作品落实ST和NT，建立需求机制实现验收对应，覆盖原生导入、真实连续多轮、受控异常、重开与声明历史操作；单端通过分别报告。 |
| CF-C10 保留按请求交付与轻量用途 | 横向约束 | [轻量与文件交付](../../roadmap.md#制作与交付) | 保留纯叙事、轻量状态与只要文件的用途；复杂真实可用请求才要求对应运行证据，运行与审美分开且不附带换产品、模型或安装。 |

## nora/connection

原规格：[specs/product/nora/connection/spec.md](../../../specs/product/nora/connection/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-02-01 首次语言与日常语言 | 功能 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 首次问候按locale选简繁英，日常交流跟随用户当前语言。 |
| N-02-02 首次问候与入口独立 | 功能 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 模型首次文字问候独立于后台应用入口注册与送达，文字阶段不提前导入样例。 |
| N-02-03 联系人初始化与自定义保护 | 功能 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 按当前账号初始化名字头像并回读，保留用户后续修改及已完成配对。 |
| N-03-01 分别呈现连接事实 | 横向约束 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 分别核验安装、配置、模型、配对、网关、当前连接和服务；访问已有云端沿用原入口。 |
| N-03-02 模型失败与外部中断 | 横向约束 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 按用途报告模型失败或外部连接中断，保留其他已确认可用能力与原内容。 |
| N-03-03 显式配对与合法重试 | 功能 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 用户显式提交连接码，错误原因可见，条件改变后允许合法重试。 |
| N-03-04 冷启动阶段与归因 | 横向约束 | [配对与首次问候](../../roadmap.md#认识与日常交流) | 冷启动按真实阶段与请求证据说明，保存、下次采用、真实回复分别核验。 |
| N-04-01 入口登记身份与只读边界 | 功能 | [应用入口交付](../../roadmap.md#认识与日常交流) | 按当前实例与配对身份核验App、隧道和版本；注册、绑定和最终可达分别成立。 |
| N-04-02 入口送达与重试 | 功能 | [应用入口交付](../../roadmap.md#认识与日常交流) | 向当前主人的激活会话送达入口，未有会话则等待，同消息身份重试并等待服务端确认。 |
| N-04-03 恢复入口与服务范围 | 横向约束 | [应用入口交付](../../roadmap.md#认识与日常交流) | 恢复既有入口沿用可信绑定和原服务控制合同，保留停服选择，访问按实际支持路径。 |

## nora/content-operations

原规格：[specs/product/nora/content-operations/spec.md](../../../specs/product/nora/content-operations/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-08-01 库与世界的不同操作 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容)、[角色与玩家资料库](../../roadmap.md#世界与内容)、[世界书与设定](../../roadmap.md#世界与内容)、[提示词预设](../../roadmap.md#世界与内容)、[外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 查询和管理卡、Persona、人物、世界书、预设、背景，存库与应用世界分别执行。 |
| N-08-02 冲突、引用与资源完整性 | 横向约束 | [卡库管理与清理](../../roadmap.md#世界与内容) | 冲突和引用按后端判定，保留世界副本、聊天及完整原件语义。 |
| N-08-03 预设操作与未请求字段 | 功能 | [提示词预设](../../roadmap.md#世界与内容) | 区分预设库模板和世界副本，支持现有创建编辑分块导入应用另存删除并保护未请求字段。 |
| N-08-04 大字段与文件交接 | 横向约束 | [卡库管理与清理](../../roadmap.md#世界与内容) | 大字段续读绑定同一修订，私有文件导出与外部交付、图片保存与应用分别核验。 |
| N-09-01 世界业务与精确字段 | 功能 | [世界与会话管理](../../roadmap.md#世界与内容)、[保留原故事重开](../../roadmap.md#世界与内容)、[世界删除](../../roadmap.md#世界与内容)、[世界人物与玩家](../../roadmap.md#世界与内容)、[世界书与设定](../../roadmap.md#世界与内容)、[外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 经World Core查询创建重开修复预览删除，按精确对象修订修改人物、Persona、关系和设定等。 |
| N-09-02 模板、历史与库原件隔离 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容) | 开场模板与历史消息、库原件与世界副本分离，新开世界保留原世界和会话。 |
| N-09-03 页面编辑保护 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容) | 页面切换与导航保护未保存编辑、窗口和输入草稿，填草稿与发送分开。 |
| N-09-04 删除计划与批量部分结果 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容) | 删除按同一批准计划核验，变化重新预览，批量冲突或未知按逐项效果说明。 |

## nora/conversation

原规格：[specs/product/nora/conversation/spec.md](../../../specs/product/nora/conversation/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-01-01 身份、人格与已有内容 | 功能 | [人格与交流](../../roadmap.md#认识与日常交流) | 使用当前身份与默认或自定义人格；新模板仅初始化新安装或缺失人格。 |
| N-01-02 按本次意图回应 | 功能 | [人格与交流](../../roadmap.md#认识与日常交流) | 跟随分享、语言和节奏；普通聊天直接进行，明确交办按已有授权执行。 |
| N-01-03 故事、记忆与现实分工 | 横向约束 | [人格与交流](../../roadmap.md#认识与日常交流) | Nora与故事人物各有身份；虚构经历与用户现实事实分开，记忆用于自然连续性。 |
| N-01-04 能力与结果如实说明 | 横向约束 | [人格与交流](../../roadmap.md#认识与日常交流) | 能力与执行结果由实际业务提供，模型语气与工具存在不能替代成功事实。 |

## nora/maintenance

原规格：[specs/product/nora/maintenance/spec.md](../../../specs/product/nora/maintenance/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-17-01 分层有界诊断 | 功能 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 按业务、服务、Hermes/MCP、模型和公网层进行有界诊断，定位实际失败层。 |
| N-17-02 只读与恢复授权分离 | 横向约束 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 只读查询与恢复授权分开，恢复核验实例真实参数并保护内容和其他实例。 |
| N-17-03 保留tavern-ops及恢复作用域 | 功能 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 既有tavern-ops承接分层和离线诊断、恢复已有入口及明确授权初始化。 |
| N-17-04 实例参数与恢复证据 | 横向约束 | [分层诊断与恢复](../../roadmap.md#部署与恢复) | 恢复使用真实程序数据路径、端口和解释器，完成后核验原失败层并限定证据范围。 |
| N-18-01 更新技能与查询提醒边界 | 功能 | [核心更新](../../roadmap.md#部署与恢复) | 默认更新技能检查当前核心版本、提醒、授权提交和查询结果，独立ST更新按所属产品处理。 |
| N-18-02 当前实例独立核心提交 | 功能 | [核心更新](../../roadmap.md#部署与恢复) | 固定可信当前实例核心目标并提交既有独立更新器，依赖、资源、归属及写入互斥继续核验。 |
| N-18-03 独立任务接管与终态 | 功能 | [核心更新](../../roadmap.md#部署与恢复) | 独立程序接管后继续执行，Nora重连查询同一任务并核验实际版本、健康、结束和数据保护。 |
| N-18-04 失败恢复与独立组件 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 失败恢复限定实际修改效果，区分技能、连接和程序恢复并保留合法新请求。 |
| N-18-05 存量收尾与合法重试 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 历史联合任务只安全收尾已发生效果，合法核心重试通过同一对话授权及原控制入口。 |
| N-18-06 历史入口接入与真实版本 | 功能 | [核心更新](../../roadmap.md#部署与恢复) | 按真实旧版入口和依赖执行官方保留数据接入，接入与完整环境可用分别验收。 |

## nora/model-configuration

原规格：[specs/product/nora/model-configuration/spec.md](../../../specs/product/nora/model-configuration/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-05-01 原生能力与认证范围 | 功能 | [Nora 模型配置](../../roadmap.md#模型与技能) | 通过当前Hermes原生能力承接实际支持的服务、认证和高级配置。 |
| N-05-02 实例与部署边界 | 横向约束 | [Nora 模型配置](../../roadmap.md#模型与技能) | 只作用于可信当前实例主模型，使用真实home、解释器及路径映射。 |
| N-05-03 输入与能力发现 | 功能 | [Nora 模型配置](../../roadmap.md#模型与技能) | 先发现实际版本、服务和字段，再按用户确认的供应商、模型与自定义地址配置。 |
| N-05-04 本人授权与外部依赖 | 横向约束 | [Nora 模型配置](../../roadmap.md#模型与技能) | 本人完成外部授权，账户和SDK等依赖缺项如实说明，日常配置保持同一对话。 |
| N-05-05 持续交互与依赖失败 | 功能 | [Nora 模型配置](../../roadmap.md#模型与技能) | 按原生持久进程能力承接多轮配置与登录，句柄失效或依赖失败保持旧配置并报告。 |
| N-05-06 候选先验证后保存 | 功能 | [Nora 模型配置](../../roadmap.md#模型与技能) | 授权最小真实候选验证通过后才保存切换，失败保留旧选择。 |
| N-05-07 会话连续性与普通回滚 | 横向约束 | [Nora 模型配置](../../roadmap.md#模型与技能) | 保持会话与任务连续性，普通异常回滚配置凭据，远端授权效果单独说明。 |
| N-05-08 配置凭据保护 | 横向约束 | [Nora 模型配置](../../roadmap.md#模型与技能) | 凭据按受保护生命周期处理，参数、回执、日志及分发不泄露秘密。 |
| N-05-09 共用模型清单与认证引用 | 功能 | [Nora 模型配置](../../roadmap.md#模型与技能) | 复用既有模型清单和原生认证引用，各现有入口查询同一当前默认。 |
| N-05-10 默认与会话选择优先级 | 横向约束 | [Nora 模型配置](../../roadmap.md#模型与技能) | 切换全局默认保留会话和频道选择优先级，重启沿用日常服务控制。 |
| N-05-11 未请求配置与证据边界 | 横向约束 | [Nora 模型配置](../../roadmap.md#模型与技能) | 保留未请求用途与用户内容，平台、认证与服务按各自证据限定结果。 |

## nora/models-extensions

原规格：[specs/product/nora/models-extensions/spec.md](../../../specs/product/nora/models-extensions/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-12-01 酒馆文本模型用途 | 功能 | [Tavern 文本模型](../../roadmap.md#故事生成与阅读) | 管理当前Tavern用户文本模型的查询新建验证保存切换删除，保持Nora和MVU用途独立。 |
| N-12-02 外观作用域与继承 | 功能 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 管理全局与世界的背景字体配色和阅读参数，按字段恢复继承且保留其他内容。 |
| N-12-03 保存、页面与视觉分别确认 | 横向约束 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 外观保存、目标页应用、图片加载及真实审美分别核验，按实际接口限定支持。 |
| N-13-01 前端插件目录与授权 | 功能 | [前端插件](../../roadmap.md#扩展与玩法) | 对受支持来源和指定在线页管理前端插件安装更新卸载启停配置，来源信任和刷新独立。 |
| N-13-02 Helper与正则范围 | 功能 | [Helper 脚本](../../roadmap.md#扩展与玩法)、[正则与模板](../../roadmap.md#扩展与玩法) | 按全局角色预设范围管理Helper脚本和正则，新建导入默认关闭，授权和触发分开。 |
| N-13-03 区分MVU执行面 | 功能 | [MVU 运行管理](../../roadmap.md#扩展与玩法) | 区分额外模型解析、托管运行时、卡内脚本和MVU模型配置，查询与运行器重试按实际执行面处理。 |
| N-13-04 错误记录与异步边界 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 有限错误记录与回调不能证明全部执行完成，停用不保证撤销异步副作用。 |
| N-13-05 只读扩展不扩大控制 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | Quick Reply只读旧数据；未有目录或专用适配的页面按钮按能力缺项说明。 |

## nora/profile-page

原规格：[specs/product/nora/profile-page/spec.md](../../../specs/product/nora/profile-page/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-15-01 真实档案与读取状态 | 功能 | [故事档案与年表](../../roadmap.md#故事进度与档案) | 档案显示真实名称介绍、世界会话统计、亲密度、偏好和年表，区分空载入失败；只读打开不启动复盘或改变开关。 |
| N-15-02 年表直接展示有效账本 | 功能 | [故事档案与年表](../../roadmap.md#故事进度与档案) | 年表直接只读已有来源有效账本，默认最近三条进展和前两未解事项并可展开，去重空项不改写、不补模型回顾或迁移旧记录。 |
| N-15-03 年表字段与秘密边界 | 横向约束 | [故事档案与年表](../../roadmap.md#故事进度与档案) | 年表只展示允许的场景进展与事项，保留后台秘密字段边界，使用真实源记录且不以展示格式纠正摘要语义。 |
| N-15-04 分支与最近故事 | 横向约束 | [故事档案与年表](../../roadmap.md#故事进度与档案) | 最近故事以真实聊天时间排序，分支只在有意义时显示且相互独立，失效会话排除，机器ID和运行字段不作为用户显示。 |
| N-15-05 滚动进度与原记录保留 | 横向约束 | [故事档案与年表](../../roadmap.md#故事进度与档案) | 年表为滚动进展视图，保留原聊天、偏好事件阶段、统计亲密度及后台内容；只读不调用模型或改记忆，不能承诺永久完整章节史。 |
| N-15-06 入口、返回与整理草稿 | 功能 | [故事档案与年表](../../roadmap.md#故事进度与档案) | 档案保持来源安全返回、语言身份；整理故事仅打开当前Nora聊天并填草稿，用户发送前不执行收费复盘。 |
| N-15-07 人格编辑的保存与冲突 | 功能 | [人格文本编辑](../../roadmap.md#认识与日常交流) | 仅已配置部署显示人格编辑，编辑确切人格文件并检查非空、长度和修订，冲突重读、失败留草稿，不改世界人物或Persona。 |
| N-15-08 采用与真实页面分别验收 | 验收 | [偏好采用验收](../../roadmap.md#偏好与记忆)、[人格文本编辑](../../roadmap.md#认识与日常交流) | 人格文件保存、Hermes后续上下文采用、实际回复表现及真实页面可达性和视觉分别确认，保存不承诺当前会话立即热切换。 |

## nora/skill-management

原规格：[specs/product/nora/skill-management/spec.md](../../../specs/product/nora/skill-management/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-16-01 六项默认技能分类 | 横向约束 | [技能发现与使用](../../roadmap.md#模型与技能) | 保留六项默认技能分类、按需加载及用户自装内容；切换产品保留原安装数据。 |
| N-16-02 基础能力、宿主与产品分工 | 横向约束 | [技能发现与使用](../../roadmap.md#模型与技能)、[Nora 模型配置](../../roadmap.md#模型与技能)、[Tavern 文本模型](../../roadmap.md#故事生成与阅读)、[产品选择与隔离](../../roadmap.md#产品选择与独立-st)、[ST 从零使用](../../roadmap.md#产品选择与独立-st)、[ST 已有安装接入](../../roadmap.md#产品选择与独立-st)、[ST 原生操作](../../roadmap.md#产品选择与独立-st)、[ST 维护](../../roadmap.md#产品选择与独立-st) | Nora基础包与Tavern/ST产品包各承接所属模型、人格、记忆、游玩及维护能力。 |
| N-16-03 诺拉选择与组织技能 | 功能 | [技能发现与使用](../../roadmap.md#模型与技能) | Nora按用户目标和实际索引选择并组织已授权技能，多步任务按需衔接。 |
| N-16-04 tavern的日常操作范围 | 功能 | [技能发现与使用](../../roadmap.md#模型与技能) | Tavern技能承接实际接口支持的日常业务与应用内配置，跨技能组织由Nora负责。 |
| N-16-05 缺项不绕过操作合同 | 横向约束 | [技能发现与使用](../../roadmap.md#模型与技能) | 接口或依赖缺项只影响对应动作，保护授权费用凭据及并发未知结果。 |
| N-16-06 技能库默认交付与同次请求 | 功能 | [技能发现与使用](../../roadmap.md#模型与技能) | 技能库提供查询详情校验下载安装启用，同次安装并使用请求承接后续技能任务。 |
| N-16-07 产品包结果逐层核验 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[技能发现与使用](../../roadmap.md#模型与技能) | 技能取得、启用、实际程序安装、模型、入口与可玩结果逐层分别核验。 |
| N-16-08 受管规则与自定义内容 | 横向约束 | [技能发现与使用](../../roadmap.md#模型与技能) | 产品运行规则全量受管，私人规则与自定义人格、问候按各自合同保护。 |
| N-16-09 记忆用途与私人原件 | 横向约束 | [技能发现与使用](../../roadmap.md#模型与技能) | 记忆请求区分稳定偏好、剧情和现实事实，原件由业务持久化并保持私人内容边界。 |

## nora/story-profile

原规格：[specs/product/nora/story-profile/spec.md](../../../specs/product/nora/story-profile/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| N-14-01 偏好与剧情不同来源 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 稳定偏好和剧情年表来源分开，保留学习事件、成长阶段与累计记录，不复制全部聊天或建立第二权威剧情库。 |
| N-14-02 偏好证据与开放能力 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 只按用户明确长期选择的实际证据形成偏好，不把剧情角色行为当现实身份；尚未开放的细粒度确认编辑不可由旧脚本补成能力。 |
| N-14-03 任务查询与部分保存 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 按回执核对复盘任务及部分保存，派生总结失败只补恢复、不重复学习或付费；缺少任务回执保留未知。 |
| N-14-04 模型输出额度 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 提取和总结使用实际Tavern文本模型输出额度，未配置沿既有默认，不隐藏限1600或保证任意推理模型完成。 |
| N-14-05 触发资格与前台连续性 | 功能 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 自动按15有效用户轮次资格检查且不占故事保存前台链路；手动与自动共用任务保存，手动不改自动开关，默认与旧关闭依N-Q01。 |
| N-14-06 增量取材与提示预算 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 首次从最近最多15用户轮次取材，后续按已确认会话进度增量；完整提示最多24000 UTF-8字节并留输出余量，不自动回放全部历史。 |
| N-14-07 去重证据与超预算消息 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 精简已存偏好用于去重，本地保留事件阶段；超预算消息报告未处理，不跳过后冒充完成，相似候选不冒充全部语义确认编辑能力。 |
| N-14-08 模型连接、代理与错误分类 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 复盘沿实际Tavern兼容接口和直连/HTTP(S)代理，SOCKS/PAC明确失败不静默直连；空答截断拒绝及合法无新增分别反馈。 |
| N-14-09 提交、损坏与中断恢复 | 横向约束 | [稳定偏好提炼](../../roadmap.md#偏好与记忆) | 偏好提交与派生总结分阶段保存并核来源修订，损坏保留；可核验中断提交只做本地恢复，不借机再调模型学习。 |
| N-14-10 进度有效性与分支 | 横向约束 | [按需了解故事](../../roadmap.md#故事进度与档案) | 原聊天为事实，账本为有来源修订的滚动摘要；有效已保存待用账本可读但不强制激活，排除失败失效结果和分支混读，摘要语义另实测。 |
| N-14-11 USER额度的配置迁移 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 新装或普通更新将缺省及历史1375/1875的USER额度写为2000，保留其他自定义正整数，部分修复原样保留配置，实际生效另核验。 |
| N-14-12 精简偏好内容额度 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 四类口味总结按4/3/3/4条和每条100 Unicode字符、有证据且不凑满，值正文最多1400，格式另计，留Hermes记忆容量。 |
| N-14-13 USER同步与旧总结保护 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | USER托管块按整份实际额度扣除其他内容及103预留后替换，不追加、扩容或删其他记忆；旧总结和原偏好保留，不能无损时明确待刷新。 |
| N-14-14 配置迁移前的真实额度 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 配置未迁移且缺额度键时依固定Hermes实际1375回退，不按产品默认2000私自扩容；历史剧情投影不证明新方案部署。 |
| N-14-15 剧情退出常驻MEMORY | 功能 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 同步刷新恢复及旧context入口停止剧情常驻MEMORY，保留档案账本年表学习历史与其他Hermes记忆，无文件或托管块时保持缺省。 |
| N-14-16 唯一可核验剧情块清理 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 旧剧情块清理先核唯一完整边界及来源修订、备份整个原文件，再只删除归属明确块并保留其他字节。 |
| N-14-17 不确定清理与独立偏好同步 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 重复损坏标记、冲突修订、备份或并发失败保留MEMORY并报待清理；USER同步独立继续，部分失败不冒充整体未保存。 |
| N-14-18 活动提示缓存与部分完成 | 横向约束 | [记忆投影与整理](../../roadmap.md#偏好与记忆) | 旧剧情清理后分别确认Hermes活动提示缓存失效；损坏不支持或锁冲突报部分完成，可无模型重试本地同步，既往聊天保留。 |
| N-14-19 明确世界与会话读取 | 功能 | [按需了解故事](../../roadmap.md#故事进度与档案) | 复用nora.story.progress及世界元数据，精确定位同实例世界会话，ID直读、唯一名解析、歧义候选确认，保留原分支命名。 |
| N-14-20 按用途读取且不改变故事 | 横向约束 | [按需了解故事](../../roadmap.md#故事进度与档案) | 默认只读近况进展与未解事项，事实物品按字段关键词取材并遵守秘密边界，读取不激活账本、不整理、不启插件或写记忆。 |
| N-14-21 完整响应预算与分页 | 横向约束 | [按需了解故事](../../roadmap.md#故事进度与档案) | 整次JSON默认3000最多6000字符，游标绑定目标来源修订及字段，保留完整条目，变化重读、超额明确遗漏。 |
| N-14-22 近期原文回退与遗漏身份 | 功能 | [按需了解故事](../../roadmap.md#故事进度与档案) | 默认不附原聊天，必要时显式补读最多10条完整近期消息并共用额度；返回精确消息ID与轮次遗漏范围，不猜测未读前文。 |
| N-14-23 缓存时效与无账本状态 | 横向约束 | [按需了解故事](../../roadmap.md#故事进度与档案) | 进度缓存绑定精确身份及源修订，具体问题先只读，无关聊天不预载世界；无有效账本如实说明并按需读原文，保留用户关闭选择。 |
| N-Q01-01 自动偏好的默认与全局范围 | 横向约束 | [自动偏好设置](../../roadmap.md#偏好与记忆) | 无选择默认开启全局偏好复盘，旧关闭保留且不伪造主动同意；该选择只作用偏好，不改变账本、MVU或Hermes记忆。 |
| N-Q01-02 偏好开关的唯一界面 | 功能 | [自动偏好设置](../../roadmap.md#偏好与记忆) | 唯一偏好开关位于角色与设定→故事主理人→偏好设置，含片段发送至当前文本模型与可能持续费用说明，保留既有档案与手动API。 |
| N-Q01-03 关闭后逐次停止新派发 | 横向约束 | [自动偏好设置](../../roadmap.md#偏好与记忆) | 每次自动请求派发前复核开关；关闭停止后续提取、格式重试和总结但保留已有数据，已发请求费用分别说明。 |
| N-Q01-04 旧记录、冲突与损坏 | 横向约束 | [自动偏好设置](../../roadmap.md#偏好与记忆) | 兼容旧明确布尔选择并保留原字节和说明版本，冲突关闭优先；损坏报错不当无记录，后续明确新选择方能替代已核旧选择。 |
| N-Q01-05 手动请求与纯查询不改默认 | 横向约束 | [自动偏好设置](../../roadmap.md#偏好与记忆) | 手动复盘预览按单次授权且不改自动默认，纯状态查询和已有派生同步不生成；未知查旧回执、重启保留关闭、所有入口同义。 |

## tavern/content-library

原规格：[specs/product/tavern/content-library/spec.md](../../../specs/product/tavern/content-library/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| T-07-01 完整卡分类与真实内容 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 卡库按世界卡/角色/世界书及我的角色分类，提供封面、作者搜索分页详情，原件与运行快照分开。 |
| T-07-02 卡库页码与滚动 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 搜索结果支持前后翻页及有效页码输入，列表独立滚动，搜索从首项起。 |
| T-07-03 卡库显示密度 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 卡库紧凑/标准/大图三档同时调整尺寸与页容量，浏览器偏好失败仍支持本次选择。 |
| T-07-04 封面完整呈现 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 各密度和窄屏均完整等比呈现封面，文字在图下，显示设置不修改源图。 |
| T-07-05 导入前本地预览 | 功能 | [预览与导入](../../roadmap.md#世界与内容) | 原导入页先本地预览PNG封面或JSON卡名简介，预览本身不上传、不建世界或调用模型。 |
| T-07-06 保存原件与创建世界分离 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 完整卡存库只保存原件，从库创建独立世界，异内容同名另存，拆资料不冒充完整资源迁移。 |
| T-07-07 导出与分享结果 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 卡/角色资料/世界书各自导出，生成文件与已分享、MCP导出与页面按钮分别报告。 |
| T-Q01-01 无引用原件的删除范围 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 按当前确认范围删除可删独立无引用完整卡原件，保留运行副本、聊天及其他资料。 |
| T-Q01-02 引用保护与等价业务判断 | 横向约束 | [卡库管理与清理](../../roadmap.md#世界与内容) | 仍被聊天群组设置或世界引用的卡两入口均保留，不通过删引用满足原件删除。 |
| T-Q01-03 修订变化与读取失败 | 横向约束 | [卡库管理与清理](../../roadmap.md#世界与内容) | 删除提交核对用户查看修订及当前引用，读失败或确认后变化均保留并重核。 |
| T-Q01-04 重复副本清理 | 功能 | [卡库管理与清理](../../roadmap.md#世界与内容) | 清理内容完全等价且无引用副本，保留指定原件，历史同名世界不自动合并或迁移。 |
| T-Q01-05 删除结果与未知续查 | 横向约束 | [卡库管理与清理](../../roadmap.md#世界与内容) | 删除、保留、部分完成和未知分别报告，传输失败续查原身份，保持已撤回文案策略。 |
| T-Q01-06 世界与备份不归卡库连带删除 | 横向约束 | [卡库管理与清理](../../roadmap.md#世界与内容) | 库删除与世界/备份删除分工，资料删除不连带其他世界、聊天或更新回退包。 |
| T-08-01 角色资料与玩家资料 | 功能 | [角色与玩家资料库](../../roadmap.md#世界与内容) | 角色资料与我的角色库支持查询、搜索、预览、创建导入另存导出删除，存库与应用世界分开。 |
| T-09-01 独立世界书原文与来源 | 功能 | [世界书与设定](../../roadmap.md#世界与内容) | 世界书库保存完整原文条目和禁用/支持元数据，来源清楚，整书应用与存库分开。 |
| T-08-02 复用冲突与资料删除 | 横向约束 | [角色与玩家资料库](../../roadmap.md#世界与内容) | 资料同名异内容显式处理，应用核对修订并形成世界副本，删除保留副本及引用保护。 |
| T-10-01 世界参与对象的独立修改 | 功能 | [世界人物与玩家](../../roadmap.md#世界与内容) | 分别编辑玩家Persona、独立人物及常驻/触发参与规则，添加/替换玩家/另存库分开且只改选定世界。 |
| T-10-02 人物删除与冲突草稿 | 横向约束 | [世界人物与玩家](../../roadmap.md#世界与内容) | 人物删除由业务层处理关联且保留库和聊天，生成/MVU/修订冲突拒绝并保留草稿，保存与采用分开。 |
| T-11-01 世界设定与单条追加 | 功能 | [世界书与设定](../../roadmap.md#世界与内容) | 世界内背景、常驻/触发设定和附加世界书支持详情编辑追加开关删除，保留未请求字段与稳定条目标识。 |
| T-11-02 编辑期间的世界绑定 | 横向约束 | [世界书与设定](../../roadmap.md#世界与内容) | 设定编辑前后绑定同一世界资源与修订，切世界及并发变化拒绝旧草稿误写。 |
| T-12-01 预设模板与世界副本 | 功能 | [提示词预设](../../roadmap.md#世界与内容) | 库预设模板与世界副本独立，支持导入查看受限编辑复制导出删除与世界应用，加载不混入旧参数。 |
| T-12-02 预设复制内容与执行许可 | 横向约束 | [提示词预设](../../roadmap.md#世界与内容) | 预设复制保留提示词/顺序/扩展原数据，模型凭据与脚本许可保持原作用域，取消覆盖保留草稿。 |
| T-12-03 预设字段与修订保护 | 横向约束 | [提示词预设](../../roadmap.md#世界与内容) | 预设字段和源/目标修订受保护，未知扩展和动态占位保留，截断响应不可回写完整原文。 |

## tavern/extensions

原规格：[specs/product/tavern/extensions/spec.md](../../../specs/product/tavern/extensions/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| T-20-01 插件来源与真实状态 | 功能 | [前端插件](../../roadmap.md#扩展与玩法) | 前端插件按内置/自装来源与真实加载状态显示并管理，只开放已支持生命周期。 |
| T-20-02 安装信任与保护组件 | 横向约束 | [前端插件](../../roadmap.md#扩展与玩法) | 安装确认可信来源与风险，新装默认关闭，更新卸载核对修订及保护组件。 |
| T-20-03 刷新与已运行代码 | 横向约束 | [前端插件](../../roadmap.md#扩展与玩法) | 插件需刷新时与保存中编辑/生成协调，文件变化、刷新和代码实际效果分别确认。 |
| T-21-01 Helper 范围与默认状态 | 功能 | [Helper 脚本](../../roadmap.md#扩展与玩法) | 按全局/角色/预设范围管理已开放Helper查看开关授权编辑导入，新建导入默认关闭，管理加载副作用如实说明。 |
| T-21-02 普通脚本原地编辑 | 功能 | [Helper 脚本](../../roadmap.md#扩展与玩法) | 普通脚本名称和源码原地编辑保存取消，保留ID范围按钮数据开关，内置托管MVU和文件夹保持原限制。 |
| T-21-03 编辑草稿与目标变化 | 横向约束 | [Helper 脚本](../../roadmap.md#扩展与玩法) | 脚本离开确认与保存失败保留草稿，目标/修订变化拒绝误写，启用脚本变更与授权按原合同。 |
| T-21-04 失败恢复及卡索引变化 | 横向约束 | [Helper 脚本](../../roadmap.md#扩展与玩法) | 保存失败只撤回本次可确认运行改动，Helper卡索引变化同步归属而不重放事件或改许可。 |
| T-21-05 正则、模板和原生权限边界 | 功能 | [正则与模板](../../roadmap.md#扩展与玩法) | 分别管理正则范围/启用/编辑及提示词模板运行，显示输入处理与原聊天保存分开，保持原生信任作用域。 |
| T-21-06 卡片动作与异步效果 | 功能 | [卡片动作](../../roadmap.md#扩展与玩法) | 可信嵌入的适配消息/停止/斜杠动作进入原调度器，异步完成按真实结果判断，未知动作保持未支持。 |
| T-21-07 首次执行与暂不启用 | 横向约束 | [卡片动作](../../roadmap.md#扩展与玩法) | 首次执行增强按真实卡和范围授权，暂不启用保留基础世界，以后用户可显式重试且不重复自动提示。 |
| T-22-01 分阶段验证变量运行 | 横向约束 | [MVU 运行管理](../../roadmap.md#扩展与玩法) | 基础世界、增强运行、变量初始化与当轮更新分阶段核验，合法无变化按协议结果认定。 |
| T-22-02 MVU 开关与模型来源 | 功能 | [MVU 运行管理](../../roadmap.md#扩展与玩法) | 区分内置程序、卡脚本、额外模型解析及来源，关闭额外模型回正文解析且保留其他开关。 |
| T-22-03 旧协议与原始数据 | 横向约束 | [MVU 运行管理](../../roadmap.md#扩展与玩法) | 旧卡保留原协议内容和未知字段，仅显式声明Nora协议的卡走新解析，冲突按真实兼容边界反馈。 |
| T-22-04 更新终态、重试与有限诊断 | 功能 | [MVU 运行管理](../../roadmap.md#扩展与玩法) | MVU同步/提交/无变化/部分/失败/过期/取消/未验分终态，按原请求来源重试并保留有限诊断及恢复依据。 |

## tavern/interface-maintenance

原规格：[specs/product/tavern/interface-maintenance/spec.md](../../../specs/product/tavern/interface-maintenance/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| T-01-01 正式页面与能力入口 | 功能 | [故事导航与续接](../../roadmap.md#世界与内容) | 提供世界列表、故事舞台、输入区、角色设定面板、详情编辑与提示，窄屏抽屉关闭只影响导航。 |
| T-01-02 入口前提与真实空态 | 功能 | [故事导航与续接](../../roadmap.md#世界与内容) | 现有库/模型/档案/备份/扩展入口区分世界依赖，加载无数据需修复与读取失败分别呈现。 |
| T-02-01 既有新手初始化的条件 | 功能 | [故事导航与续接](../../roadmap.md#世界与内容) | 既有新手世界仅在真正空实例按页面语言条件初始化，使用完成/跳过及未完操作防重建，规格为MAY能力。 |
| T-02-02 最后世界续接与启动阶段 | 功能 | [故事导航与续接](../../roadmap.md#世界与内容) | 尝试续接最后世界，失败回可选择状态，外壳/核心/打开/模型响应分别确认。 |
| T-02-03 首屏资源硬预算 | 横向约束 | [故事导航与续接](../../roadmap.md#世界与内容) | 保留首屏模块Brotli570000及HTML外壳30000字节硬预算与按需加载，预算通过仅限资源证据。 |
| T-23-01 视觉默认与世界覆盖 | 功能 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 明暗/系统主题与全局和单世界背景字体配色阅读面分层继承，清覆盖保留故事和图片。 |
| T-23-02 阅读参数范围与默认值 | 功能 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 在线控制按全局或世界调整和重置字号行高段距，零值有效，沿用现有范围步进和内置默认。 |
| T-23-03 局部重置与字体边界 | 功能 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 局部重置恢复对应继承，保留其他字段与现有五字体范围，接口能力与页面编辑器范围分开。 |
| T-23-04 阅读偏好存储与损坏隔离 | 横向约束 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 阅读参数用独立偏好文件和修订原子保存，旧设置写入及偏好损坏不改世界与聊天。 |
| T-23-05 实际排版与原文保护 | 功能 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 阅读布局仅调整普通故事与用户消息，保留卡内UI/原文/缩进，跨世界清除旧覆盖且不触发生成。 |
| T-23-06 保存、页面应用与背景访问 | 功能 | [外观与阅读偏好](../../roadmap.md#故事生成与阅读) | 阅读配置保存、在线页面应用、外部背景访问/加载及实际视觉分别验证，多页刷新读取最新值。 |
| T-24-01 故事档案的入口与单一规则 | 功能 | [故事档案与年表](../../roadmap.md#故事进度与档案)、[自动偏好设置](../../roadmap.md#偏好与记忆) | 酒馆档案入口及整理交接复用Nora的偏好/人格/年表规则，故事进展与用户偏好分别展示。 |
| T-24-02 偏好设置与草稿交接 | 功能 | [自动偏好设置](../../roadmap.md#偏好与记忆)、[故事档案与年表](../../roadmap.md#故事进度与档案) | 原侧栏管理跨世界偏好复盘，整理只开当前Nora聊天并填草稿，单独酒馆按实际连接呈现。 |
| T-24-03 自动偏好复盘来源与选择 | 横向约束 | [故事档案与年表](../../roadmap.md#故事进度与档案)、[自动偏好设置](../../roadmap.md#偏好与记忆) | 区分自动触发与手动请求，偏好默认开启/旧关闭保留沿NQ01，入口存在不作合并发行或实测证明。 |
| T-25-01 编辑层级与后台刷新 | 横向约束 | [编辑与访问适配](../../roadmap.md#故事生成与阅读) | 详情和编辑维持返回层级，未存草稿及忙碌阶段保护，关闭弹层不冒充取消后台，旧响应不覆盖新目标。 |
| T-25-02 键盘、可达性与移动视口 | 功能 | [编辑与访问适配](../../roadmap.md#故事生成与阅读) | 键盘焦点和可识别状态、弹层滚动与主动作可达，软键盘/横竖屏/安全区/WebView按真实视口分别验收。 |
| T-26-01 更新入口与原实例数据 | 功能 | [核心更新](../../roadmap.md#部署与恢复) | 完整版经Nora提交独立核心维护，单独酒馆沿独立流程，维护后读回原世界与配置而非空目录。 |
| T-26-02 Linux 部署与同一业务后端 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | Linux分别定位原实例程序数据解释器，网页/ClawChat/MCP复用业务与身份，按宿主验证增强与页面。 |
| T-26-03 恢复准备、隐私与验收范围 | 横向约束 | [核心更新](../../roadmap.md#部署与恢复) | 保存/备份/程序恢复准备分别判断，保护用户内容与隐私，跨入口同目标归属，断线沿原实例续查。 |
| T-26-04 目标环境证据独立 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[核心更新](../../roadmap.md#部署与恢复) | 真实入口认证模型脚本保存及Linux首装升级失败恢复和Nora真实操作各自留证，不外推平台验收。 |
| T-ACCEPT 按用户结果验收 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[真实阅读验收](../../roadmap.md#故事生成与阅读)、[长故事记忆验收](../../roadmap.md#故事进度与档案) | 按变更影响选择T01-T27场景，原内容/隔离/真实模型增强/交互/恢复/目标环境分证，文档覆盖不代替玩家验收。 |

## tavern/persistence

原规格：[specs/product/tavern/persistence/spec.md](../../../specs/product/tavern/persistence/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| T-17-01 聊天事实与账本进度 | 功能 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 原聊天是事实源，账本为可重建滚动摘要，保存有效与替换模型上下文激活分别管理。 |
| T-17-02 开关、手动整理与编辑保护 | 功能 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 会话自动整理开关、状态、覆盖范围、模型额度、重试/重新整理与高级参数可管理，关闭保留旧有效内容。 |
| T-17-03 记忆重置的明确范围 | 功能 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 独立重置账本清理适用记忆并关闭自动整理，保留聊天与MVU，尽力备份并按实际回退条件说明。 |
| T-17-04 账本批次与输出预算 | 横向约束 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 保留15用户轮次增量整理及正文优先，预算继承相应用途并按完整回合分批，超预算保留旧结果。 |
| T-17-05 存储上限与关键故事事实 | 横向约束 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 完整账本15000字符上限与token预算分开，超限不机械丢弃关键事实，模型多批质量另验。 |
| T-17-06 年表直接使用七字段账本 | 功能 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 年表只读使用原七字段有效账本，无额外短回顾协议或展示专用生成请求。 |
| T-17-07 进度读取与派生同步 | 横向约束 | [剧情账本管理](../../roadmap.md#故事进度与档案) | 进度查询复用有效账本和聊天，派生同步失败只补同步，按需读剧情且关闭整理不隐式启用模型。 |
| T-18-01 备份清单与完整文件 | 功能 | [聊天备份管理](../../roadmap.md#部署与恢复) | 聊天辅助备份可按聊天/世界/全部筛选分页预览完整下载保留取消保留及确认删除，完整文件与限长预览分开。 |
| T-18-02 新副本有效后轮换 | 功能 | [聊天备份管理](../../roadmap.md#部署与恢复) | 只有新备份有效后按数量期限总空间轮换已核验未保留副本，手动保留与未知对象保持保护。 |
| T-18-03 备份业务核验与程序维护分离 | 横向约束 | [聊天备份管理](../../roadmap.md#部署与恢复) | 用户自管数据备份与程序维护资格分开，维护只保护自身写入范围，对明确备份业务另行核验。 |
| T-18-04 备份管理的身份和保护 | 横向约束 | [聊天备份管理](../../roadmap.md#部署与恢复) | 备份管理核对ID哈希与当前对象，受保护先取消保留，未知/变化/旧格式仅按可核验范围处理。 |
| T-19-01 同一世界会话的聊天恢复 | 功能 | [聊天恢复](../../roadmap.md#部署与恢复) | 预览并确认同一现存世界会话聊天恢复，核验备份哈希/聊天版本/忙碌状态，仅替换聊天附带候选变量。 |
| T-19-02 恢复前的回退副本 | 横向约束 | [聊天恢复](../../roadmap.md#部署与恢复) | 恢复前尽力保存辅助回退副本，失败告知后仍可按批准继续，其他并发与归属条件保持。 |
| T-19-03 未知恢复结果与重载草稿 | 横向约束 | [聊天恢复](../../roadmap.md#部署与恢复)、[剧情账本管理](../../roadmap.md#故事进度与档案)、[故事档案与年表](../../roadmap.md#故事进度与档案) | 未知恢复续原证明核实，已恢复但投影失败只补同步，保留草稿并由用户重载，不重整剧情模型。 |

## tavern/story-play

原规格：[specs/product/tavern/story-play/spec.md](../../../specs/product/tavern/story-play/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| T-13-01 模型用途和产品分别归属 | 横向约束 | [Tavern 文本模型](../../roadmap.md#故事生成与阅读) | Nora主模型、Tavern全局文本/MVU、独立ST配置按用途和产品分别保存且不交叉覆盖。 |
| T-13-02 文本连接管理与凭据保护 | 功能 | [Tavern 文本模型](../../roadmap.md#故事生成与阅读) | Tavern文本连接可查看添加切换删除，先检查再保存选择，保护密钥及受管项并沿既有删除回退。 |
| T-13-03 运行、保存与调用结果分离 | 横向约束 | [Tavern 文本模型](../../roadmap.md#故事生成与阅读) | 连接验证、运行采用、持久保存、页面刷新和真实生成分别说明，失败先核对实际状态再重试。 |
| T-13-04 MVU 独立配置 | 功能 | [MVU 运行管理](../../roadmap.md#扩展与玩法)、[Tavern 文本模型](../../roadmap.md#故事生成与阅读) | MVU独立地址模型Key和预算分别配置，保存/来源采用/变量真实更新分别核验。 |
| T-Q03-01 读取和资料操作不另起生成 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 查看/刷新及纯资料导入导出等读取保存动作复用结果，不自动新发模型请求。 |
| T-Q03-02 明确生成动作与建议草稿 | 功能 | [故事生成与输入](../../roadmap.md#故事生成与阅读) | 明确发送重生成与智能回复授权对应用途，智能回复三建议只填草稿，手动整理/复盘/预览分别授权。 |
| T-Q03-03 已存候选与末页生成边界 | 功能 | [消息与候选](../../roadmap.md#故事生成与阅读) | 已有候选只读切换，原末页下一页仍可按原路径生成，页面原名称及MCP只切已有候选边界保留。 |
| T-Q03-04 附随模型选择与缺省处理 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付)、[MVU 运行管理](../../roadmap.md#扩展与玩法)、[剧情账本管理](../../roadmap.md#故事进度与档案) | 额外MVU/自动账本沿原用途选择，缺记录暂停对应额外请求并保留数据，正文解析仍可用。 |
| T-Q03-05 保留原告知及取消费用边界 | 横向约束 | [共同约束](../../roadmap.md#共同约束与交付) | 沿既有开关及原确认与文案，费用/取消/失败/只补保存分别反馈，已发请求不保证退款或未计费。 |
| T-14-01 输入与格式动作 | 功能 | [故事生成与输入](../../roadmap.md#故事生成与阅读) | 输入区支持Enter发送/Shift+Enter换行和输入法保护，格式菜单只格式选文。 |
| T-14-02 真实调度与临时反馈 | 功能 | [故事生成与输入](../../roadmap.md#故事生成与阅读) | 流式和非流式、卡动作/Helper用原调度器，临时回显与真实保存分开，推理与正文按实际返回展示。 |
| T-14-03 停止、重复提交与阅读位置 | 功能 | [故事生成与输入](../../roadmap.md#故事生成与阅读) | 生成可停止并限制重复提交与MVU冲突，停止请求与终态分开，追加正文保持用户阅读位置。 |
| T-15-01 消息编辑的作用范围 | 功能 | [消息与候选](../../roadmap.md#故事生成与阅读) | 编辑选中助手消息保留后文，用户保存并生成可影响历史，取消不保存，世界/会话忙碌和修订冲突保护。 |
| T-15-02 重生成与变量结果 | 功能 | [消息与候选](../../roadmap.md#故事生成与阅读) | 重生成保留原用户消息，失败后回复与变量恢复以实际运行保存结果判断，按候选下标切换。 |
| T-16-01 规范持久保存 | 功能 | [保存与失败续接](../../roadmap.md#故事生成与阅读) | 模型结束、页面显示和规范聊天保存分别确认，写入核验世界会话版本与并发，重开读原故事。 |
| T-16-02 按发送阶段续接 | 功能 | [保存与失败续接](../../roadmap.md#故事生成与阅读) | 按用户消息未存/已存生成失败/回复已成保存失败分阶段续接，优先只补保存而不重复收费生成。 |
| T-16-03 冲突、未知与目标变化 | 横向约束 | [保存与失败续接](../../roadmap.md#故事生成与阅读) | 冲突保留未存内容后重核，未知结果续原身份，旧失败按钮不写新目标，辅助备份失败不阻断合法保存。 |

## tavern/world-lifecycle

原规格：[specs/product/tavern/world-lifecycle/spec.md](../../../specs/product/tavern/world-lifecycle/spec.md)。

| 主需求 | 类型 | 路线图去向 | 核对要点 |
| --- | --- | --- | --- |
| T-SCOPE 酒馆与其他产品的边界 | 横向约束 | [产品选择与隔离](../../roadmap.md#产品选择与独立-st) | NT与独立ST分别使用各自产品包和业务接口，Nora选择技能，独立酒馆可单用且部署不改变数据归属。 |
| T-03-01 创建与继续原故事 | 功能 | [世界与会话管理](../../roadmap.md#世界与内容) | 稳定世界与会话支持创建、打开、互动保存后读回原故事，各阶段结果分别反馈。 |
| T-03-02 打开世界的目标与阶段 | 功能 | [世界与会话管理](../../roadmap.md#世界与内容) | 从真实列表核验身份与资源后打开世界，切换时隔离迟到响应，增强能力单独就绪。 |
| T-03-03 创建身份与部分完成 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容) | 同意图重试复用创建身份，已创建未打开只补后续，未知先查询而不重复创建。 |
| T-04-01 完整卡格式与内容校验 | 功能 | [预览与导入](../../roadmap.md#世界与内容) | 完整卡入口按内容校验PNG/JSON/CHARX/YAML/YML/BYAF六格式，WebP仅保留其既有非完整卡用途。 |
| T-04-02 各完整卡入口的容量与动作 | 功能 | [预览与导入](../../roadmap.md#世界与内容) | 多文件建世界与单文件存库分开，页面建世界100MiB、卡库32MiB、MCP64MiB沿入口合同分别判断。 |
| T-04-03 已有原件与完整适配分别判断 | 横向约束 | [预览与导入](../../roadmap.md#世界与内容) | 基础解码、保存或建世界与人物脚本玩法完整适配分别判定，兼容性绑定样卡与目标版本。 |
| T-04-04 其他导入对象的独立边界 | 功能 | [预览与导入](../../roadmap.md#世界与内容)、[角色与玩家资料库](../../roadmap.md#世界与内容)、[世界书与设定](../../roadmap.md#世界与内容)、[提示词预设](../../roadmap.md#世界与内容)、[Helper 脚本](../../roadmap.md#扩展与玩法) | 角色/玩家资料、独立世界书、预设等按各自schema与入口导入，保留字段和各自容量及授权。 |
| T-04-05 导入保留内容与授权 | 横向约束 | [预览与导入](../../roadmap.md#世界与内容) | 输入校验保留扩展原数据，导入与脚本执行/附随模型授权分开，基础世界与增强结果分别反馈。 |
| T-04-06 多文件导入续接 | 功能 | [预览与导入](../../roadmap.md#世界与内容) | 多文件导入逐项执行，失败或未知先停后续，保留成功项并按原意图续接。 |
| T-04-07 输入变化与原件保护 | 横向约束 | [预览与导入](../../roadmap.md#世界与内容) | 重选文件核验与原意图一致，同名异内容另存，覆盖需授权且失败保留用户原件。 |
| T-04-08 导入验收的实际入口 | 验收 | [真实使用验收](../../roadmap.md#部署与恢复)、[预览与导入](../../roadmap.md#世界与内容) | 六格式及容量/错对象/重复源/多文件续接/未知结果/未授权执行均覆盖真实改动入口，解码测试不替代全链。 |
| T-05 重新开局保留原世界 | 功能 | [保留原故事重开](../../roadmap.md#世界与内容) | 重新开局复制适用设定成独立新世界，保留旧世界聊天，重新打开失败续同一新世界且不复制旧进度。 |
| T-06-01 世界身份与副本隔离 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容) | 世界身份独立于兼容引擎文件名，新世界运行资源独立，库去重不串改世界，旧共享资源保留保护。 |
| T-06-02 同一后端承担归属核验 | 横向约束 | [世界与会话管理](../../roadmap.md#世界与内容) | 网页和MCP复用后端归属与引用核验，读取失败保留保护，不直接猜路径写文件。 |
| T-06-03 会话显示名与稳定身份分离 | 功能 | [世界与会话管理](../../roadmap.md#世界与内容) | 世界内会话显示名独立于稳定ID保存，重名查询明确候选且不扩成UI多分支管理承诺。 |
| T-27-01 删除计划与专属范围 | 功能 | [世界删除](../../roadmap.md#世界与内容) | 先预览后确认删除世界专属会话资源及归属明确备份，共享和库原件保留，计划变化重确认。 |
| T-27-02 删除中断与旧数据 | 横向约束 | [世界删除](../../roadmap.md#世界与内容) | 删除中断查询原任务并续接，历史身份与归属不明保留证据，迁移恢复独立授权。 |

## 2026-12-08 测试入口迁移追溯

本节只维护 B1～B10 的测试入口与用例定位；上述核对来源、324 条需求、结论和未验边界保持原样。逐用例原名称、原行号与新行号见[第一批逐用例追溯](../2026-12-08-test-suite-reference-consolidation/migration.md#第一批逐用例追溯)，实际验证见[本任务记录](../2026-12-08-test-suite-reference-consolidation/validation.md)。

| 编号 | 原入口 | 目标入口 / 承接块（保留原用例名） |
| --- | --- | --- |
| B1 | `app/engine/sillytavern/tests/nora-image-dimensions.test.mjs` | [`app/engine/sillytavern/tests/nora-dependency-security.test.mjs`](../../../app/engine/sillytavern/tests/nora-dependency-security.test.mjs) / `image dimensions` |
| B2 | `app/engine/sillytavern/tests/nora-world-restart.test.mjs` | [`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs) / `world restart` |
| B2 | `app/engine/sillytavern/tests/nora-world-restart-ui.test.mjs` | [`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs) / `world restart ui` |
| B2 | `app/engine/sillytavern/tests/nora-world-creation-opening.test.mjs` | [`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`](../../../app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs) / `world creation opening` |
| B3 | `app/engine/sillytavern/tests/nora-character-settings.test.mjs` | [`app/engine/sillytavern/tests/nora-character-editor.test.mjs`](../../../app/engine/sillytavern/tests/nora-character-editor.test.mjs) / `character settings` |
| B3 | `app/engine/sillytavern/tests/nora-character-toggle.test.mjs` | [`app/engine/sillytavern/tests/nora-character-editor.test.mjs`](../../../app/engine/sillytavern/tests/nora-character-editor.test.mjs) / `character toggle` |
| B3 | `app/engine/sillytavern/tests/nora-character-references.test.mjs` | [`app/engine/sillytavern/tests/nora-character-editor.test.mjs`](../../../app/engine/sillytavern/tests/nora-character-editor.test.mjs) / `character references` |
| B4 | `app/engine/sillytavern/tests/nora-worldbook-toggle.test.mjs` | [`app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs`](../../../app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs) / `worldbook toggle` |
| B5 | `app/engine/sillytavern/tests/nora-mvu-shipped-budget.test.mjs` | [`app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs) / `mvu shipped budget` |
| B6 | `app/engine/sillytavern/tests/nora-mvu-protocol.test.mjs` | [`app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs`](../../../app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs) / `mvu protocol` |
| B7 | `app/engine/sillytavern/tests/nora-preset-editing.test.mjs` | [`app/engine/sillytavern/tests/nora-preset-controls.test.mjs`](../../../app/engine/sillytavern/tests/nora-preset-controls.test.mjs) / `preset editing` |
| B8 | `app/engine/sillytavern/tests/nora-model-removal.test.mjs` | [`app/engine/sillytavern/tests/nora-model-display.test.mjs`](../../../app/engine/sillytavern/tests/nora-model-display.test.mjs) / `model removal` |
| B8 | `app/engine/sillytavern/tests/nora-model-use-ui.test.mjs` | [`app/engine/sillytavern/tests/nora-model-use-consent.test.mjs`](../../../app/engine/sillytavern/tests/nora-model-use-consent.test.mjs) / `model use ui` |
| B9 | `app/engine/sillytavern/tests/nora-extension-usage.test.mjs` | [`app/engine/sillytavern/tests/nora-script-and-regex.test.mjs`](../../../app/engine/sillytavern/tests/nora-script-and-regex.test.mjs) / `extension usage` |
| B9 | `app/engine/sillytavern/tests/nora-script-import.test.mjs` | [`app/engine/sillytavern/tests/nora-script-and-regex.test.mjs`](../../../app/engine/sillytavern/tests/nora-script-and-regex.test.mjs) / `script import` |
| B10 | `app/engine/sillytavern/tests/nora-profile-host-request.test.mjs` | [`app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs`](../../../app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs) / `profile host request` |

### 第二批 B11～B13

本批仅维护问候正文、更新错误证据与 MCP 故事进度的测试入口；逐用例原名称、原行号和目标行号见[第二批逐用例追溯](../2026-12-08-test-suite-reference-consolidation/migration.md#第二批逐用例追溯)，实际结果见[本任务记录](../2026-12-08-test-suite-reference-consolidation/validation.md)。上述来源、324 条需求、结论和未验边界保持。

| 编号 | 原入口 | 目标入口 / 承接类或用例（保留原名称） |
| --- | --- | --- |
| B11 | `tests/deployment/test_greeting_template.py` | [`tests/deployment/test_liveware_greeting_order.py`](../../../tests/deployment/test_liveware_greeting_order.py) / `GreetingTemplateTests.test_language_bodies_keep_current_content_and_community_links` |
| B12 | `tests/deployment/test_update_error_diagnostics.py` | [`tests/deployment/test_update_operation_safety.py`](../../../tests/deployment/test_update_operation_safety.py) / `UpdateErrorDiagnosticTests` 全部十个方法；原生证据动态子进程使用同一承接模块 |
| B13 | `nora-mcp/tests/story-progress-stdio.test.mjs` | [`nora-mcp/tests/story-progress.test.mjs`](../../../nora-mcp/tests/story-progress.test.mjs) / `story progress stdio` 块中的 `actual MCP text preserves the whole-result budget through CSRF HTTP and stdio` |
