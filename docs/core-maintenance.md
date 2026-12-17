# 核心维护合同

本页说明核心维护的共享执行输入、数据保护与验证层次。日常运维步骤见 [核心维护指南](operations/maintain-core.md)，开发与验证命令见 [CONTRIBUTING](../CONTRIBUTING.md)。

本仓维护诺拉运行内容、原版 SillyTavern `1.19.1` 精装底座、`st-mcp` 及核心安装／更新／服务控制，优先服务 Linux 云端实例并兼顾本机直装（目录归属见 [源码地图](REPOSITORY.md)）。核心任务通过诺拉授权对话或维护脚本发起，记录实例身份、目标版本、操作日志与终态；核心更新不会自动升级整个 Hermes 运行时。

- 已有核心实例升级（含 1.x → 3.0 退场替换）见 [维护指南](operations/maintain-core.md)；
- 全新安装见 [首次安装指南](operations/install-core.md)；
- 部署脚本与工具脚本在役/兼容清册见 [deployment/README.md](../deployment/README.md) 与 [tooling/README.md](../tooling/README.md)。

## 共享执行与上游固定输入

- `tooling/maintenance-input.lock.json` 是外部共享维护源码修订、制品来源、SHA-256、成员清单与生产依赖锁的唯一真值。
- `tooling/vanilla-st-upstream.lock.json` 是官方原版 SillyTavern `1.19.1` 离线包（`nora-vanilla-st-1.19.1.tar.gz`）提交、目录树摘要与 `package-lock.json` 摘要的唯一真值。
- 源码投影与打包严格校验固定缓存，缺失、损坏或成员冲突时明确失败（准备与校验命令见 [CONTRIBUTING](../CONTRIBUTING.md#prepare)）。

## 数据与恢复

- 全程保护用户模型密钥、配置、角色卡、世界书、聊天记录、预设与受保护用户人格／问候／口味记忆；1.x 老数据（`tavern-state/native`）升级至 3.0 后保持只读留存。
- 受管升级遵循无损策略：`SOUL.md` 与 `greeting.md` 仅在规范化 SHA-256 精确命中已知旧官方未改稿或上游默认时备份后更新，用户改动哪怕 1 字即 100% 保留并落盘参考稿（参见 [ADR 0017](adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)）。
- 程序回退与服务恢复按各自实际结果确认；3.0 单进程替换在 60 秒健康检查失败时自动回滚，须待实际写者与所有子任务退出后再标记任务结束，状态未知时保留现场。
- 核心自更新独立运行；历史兼容路径 `ops/installer/desktop` 仍服务存量任务协议，维护时予以保留。

## 验证层次

按变更范围分别覆盖源码合同、固定输入与原生锁、完整隔离安装、1.x→3.0 迁移与回滚、平台文件锁／权限及真实宿主环境，结论均绑定具体源码、固定输入与解释器；涉及全机进程检查的测试串行执行。
