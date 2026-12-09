# Tavern 世界与界面边界

本页保留既有 ADR 使用的公开说明与兼容锚点。完整技术边界见[World Core](../../app/engine/sillytavern/src/nora-world-core/README.md)及[资源隔离说明](../architecture/world-resources.md)。

<a id="world-and-library"></a>
## 世界与库

World 的稳定身份独立于引擎卡片与聊天绑定；世界资源副本和可复用库原件分别管理，已有共享或外部资源保持保护。参见[身份与资源归属](../../app/engine/sillytavern/src/nora-world-core/README.md#identity-libraries-and-resource-ownership)。

<a id="interface"></a>
## 界面入口

Tavern 页面、HTTP 和 MCP 消费同一业务结果；页面状态不能取代后端保存证据。运行入口见[源码酒馆指南](../operations/source-tavern.md)。

首屏资源的现行预算与[合同检查](../../app/engine/sillytavern/tests/nora-startup-asset-budget-contract.mjs)一致：关键模块 manifest 经 Brotli 压缩后上限为 **570,000 字节**，可见 HTML 外壳经 Brotli 压缩后上限为 **30,000 字节**。独立 legacy／lib-core 资源不重复嵌入 manifest，按需模块不占用首屏预算。验证入口见[贡献指南的备份专项](../../CONTRIBUTING.md#聊天备份)，该门禁同时检查首屏资源预算。

预算通过仅证明满足资源约束；真实启动耗时、页面可操作状态与视觉体验分别验证。

<a id="story-flow"></a>
## 创建与继续

创建与打开沿用稳定 World、默认会话和资源归属，不能靠重建世界掩盖打开失败。参见[创建与持久化](../../app/engine/sillytavern/src/nora-world-core/README.md#creation-materialization-and-persistence)。
