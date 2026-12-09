# Tavern 世界与界面边界

本页保留既有 ADR 使用的公开说明与兼容锚点。完整技术边界见[World Core](../../app/engine/sillytavern/src/nora-world-core/README.md)及[资源隔离说明](../architecture/world-resources.md)。

<a id="world-and-library"></a>
## 世界与库

World 的稳定身份独立于引擎卡片与聊天绑定；世界资源副本和可复用库原件分别管理，已有共享或外部资源保持保护。参见[身份与资源归属](../../app/engine/sillytavern/src/nora-world-core/README.md#identity-libraries-and-resource-ownership)。

<a id="interface"></a>
## 界面入口

Tavern 页面、HTTP 和 MCP 消费同一业务结果；页面状态不能取代后端保存证据。运行入口见[源码酒馆指南](../operations/source-tavern.md)。

<a id="story-flow"></a>
## 创建与继续

创建与打开沿用稳定 World、默认会话和资源归属，不能靠重建世界掩盖打开失败。参见[创建与持久化](../../app/engine/sillytavern/src/nora-world-core/README.md#creation-materialization-and-persistence)。
