# 测试迁移对照

本表由用户 2026-12-08 确认的方案固定，状态及证据见 [validation.md](validation.md)。迁移时补充逐用例去向；本表不是已完成声明。

| 编号 | 业务域 | 原入口 | 目标入口 | 保留条件 |
| --- | --- | --- | --- | --- |
| B1 | 图片格式安全 | `app/engine/sillytavern/tests/nora-image-dimensions.test.mjs` | `app/engine/sillytavern/tests/nora-dependency-security.test.mjs` | 保留真实子进程、产品适配器格式拒绝和原超时；同步 image-size 安全说明。 |
| B2 | 世界生命周期 | `app/engine/sillytavern/tests/nora-world-restart.test.mjs`、`app/engine/sillytavern/tests/nora-world-restart-ui.test.mjs`、`app/engine/sillytavern/tests/nora-world-creation-opening.test.mjs` | `app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs` | 新建明确的生命周期套件，创建、重开与界面操作分别保留独立用例和清理。 |
| B3 | 人物编辑与启停 | `app/engine/sillytavern/tests/nora-character-settings.test.mjs`、`app/engine/sillytavern/tests/nora-character-toggle.test.mjs`、`app/engine/sillytavern/tests/nora-character-references.test.mjs` | `app/engine/sillytavern/tests/nora-character-editor.test.mjs` | 保留多人物、触发、开关、稳定引用和旧宏兼容；不共享可变夹具。 |
| B4 | 世界书编辑 | `app/engine/sillytavern/tests/nora-worldbook-toggle.test.mjs` | `app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs` | 保留世界切换、并发修订、原件和独立临时目录保护。 |
| B5 | MVU 随附预算 | `app/engine/sillytavern/tests/nora-mvu-shipped-budget.test.mjs` | `app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs` | 继续执行随附运行代码，保持预算投影与配置测试的原执行路径。 |
| B6 | MVU 协议 | `app/engine/sillytavern/tests/nora-mvu-protocol.test.mjs` | `app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs` | 保留声明、非法输出、编译与运行时一致性，不弱化格式断言。 |
| B7 | 预设编辑 | `app/engine/sillytavern/tests/nora-preset-editing.test.mjs` | `app/engine/sillytavern/tests/nora-preset-controls.test.mjs` | 保留保存、应用、修订冲突及执行权限的区别。 |
| B8 | 模型删除与用途界面 | `app/engine/sillytavern/tests/nora-model-removal.test.mjs` | `app/engine/sillytavern/tests/nora-model-display.test.mjs` | 另将 nora-model-use-ui.test.mjs 合入 nora-model-use-consent.test.mjs；保留回退、旧选择和失败处理。 |
| B9 | 脚本导入与许可 | `app/engine/sillytavern/tests/nora-extension-usage.test.mjs`、`app/engine/sillytavern/tests/nora-script-import.test.mjs` | `app/engine/sillytavern/tests/nora-script-and-regex.test.mjs` | 新建脚本与正则套件，保留导入数据、默认停用、作用域与许可。 |
| B10 | 档案宿主请求 | `app/engine/sillytavern/tests/nora-profile-host-request.test.mjs` | `app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs` | 保留宿主 CSRF 写请求与只读请求不额外取令牌的断言。 |
| B11 | 首次问候正文 | `tests/deployment/test_greeting_template.py` | `tests/deployment/test_liveware_greeting_order.py` | 保留各语言正文与问候顺序的原类、原隔离及既有命令。 |
| B12 | 更新错误证据 | `tests/deployment/test_update_error_diagnostics.py` | `tests/deployment/test_update_operation_safety.py` | 保留 UpdateErrorDiagnosticTests 类及所有方法；同步原生启动测试动态子进程里的导入模块。 |
| B13 | MCP 故事进度 | `nora-mcp/tests/story-progress-stdio.test.mjs` | `nora-mcp/tests/story-progress.test.mjs` | 保留真实 stdio→HTTP、CSRF、整份预算、客户端与服务器清理。 |

B8 另一组：`app/engine/sillytavern/tests/nora-model-use-ui.test.mjs` → `app/engine/sillytavern/tests/nora-model-use-consent.test.mjs`。

## 引用维护

- 归档覆盖映射：只调整上述测试入口及追加迁移追溯，保留历史源提交和原结论。
- image-size 安全说明：图片适配器用例随合并迁移；Showdown 说明无需修改。
- 部署导航与开发命令：仅更新实际改名入口；目标保留时不制造无效修改。
- 原生启动证据：`ops.tests.test_update_error_diagnostics` 改为承接模块，继续使用原诊断类与方法。
- MVU 构建专项入口保留；world-theme 的打包排除夹具和 mvu-save-confirmation 的说明注释均无需为本任务修改。
