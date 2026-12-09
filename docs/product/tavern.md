# Tavern 世界与界面边界

本页说明 Tavern 的世界隔离、首屏预算与打开流程边界。完整实现细节见 [World Core](../../app/engine/sillytavern/src/nora-world-core/README.md) 与 [资源隔离说明](../architecture/world-resources.md)。

<a id="world-and-library"></a>
## 世界与库

每个 World 拥有独立于 ST 文件名的稳定身份；新建世界自动持有独立资源副本，编辑世界不改动可复用库原件，旧共享或外部资源保持保护。参见 [身份与资源归属](../../app/engine/sillytavern/src/nora-world-core/README.md#identity-libraries-and-resource-ownership)。

<a id="interface"></a>
## 界面入口

Tavern 网页、HTTP API 与 MCP 共享同一后端业务结果。独立源码运行见 [源码酒馆指南](../operations/source-tavern.md)。

首屏资源预算受 [启动预算合同](../../app/engine/sillytavern/tests/nora-startup-asset-budget-contract.mjs) 守护：关键模块 manifest 经 Brotli 压缩后上限 **570,000 字节**，可见 HTML 外壳上限 **30,000 字节**（legacy／lib-core 与按需模块不计入首屏预算）。检查入口见 [贡献指南：聊天备份专项](../../CONTRIBUTING.md#聊天备份)。

<a id="story-flow"></a>
## 创建与继续

创建与打开世界沿用稳定的 World ID、默认会话与资源归属；若打开异常直接报错并允许修复，不会通过静默重建世界掩盖故障。参见 [创建与持久化](../../app/engine/sillytavern/src/nora-world-core/README.md#creation-materialization-and-persistence)。
