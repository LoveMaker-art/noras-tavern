# 当前架构

本页概览模块职责与技术专题入口。目录归属见 [仓库地图](../REPOSITORY.md)，开发命令见 [CONTRIBUTING](../../CONTRIBUTING.md)，运行边界见 [运行说明](../product/README.md)。

<a id="当前模块关系"></a>
## 模块协作

| 模块 | 职责与边界 |
| --- | --- |
| Nora／Hermes | 承接对话并按授权调用 MCP 与维护入口；`nora/` 下的人格、技能、Hook 为运行输入 |
| 原版 ST 3.0 精装底座 | 零魔改官方原版 SillyTavern `1.19.1`（固定上游输入）配合预装扩展、`deployment/install/templates/` 软装清单与 `st-edge-proxy.mjs` 边车加速；旧 `v2.x` 魔改 `World Core` 已按 [ADR 0015](../adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 归档于 `archive/v2-modded-tavern-final` |
| 剧情账本 | 历史 v2.x Tavern 后端（`app/engine/sillytavern/src/nora-story-ledger/runtime.js`，已随 [ADR 0015](../adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 归档于 `archive/v2-modded-tavern-final`）按世界和会话保存滚动摘要，以原聊天为剧情事实唯一来源 |
| Story Profile | 维护稳定偏好与有界 `USER.md` 投影，只读消费已有有效账本呈现年表；构建时同步运行快照 |
| 核心部署 | 管理安装身份、维护事务、服务控制权与恢复；共享执行实现来自固定外部输入 |

核心原则：业务单一真相源（Nora 不复制世界业务，前端不自报资源归属，生成视图不作为第二份源码）。

## 技术专题

- 世界与库资源隔离：[world-resources.md](world-resources.md)
- MVU 诊断采集：[diagnostics.md#mvu-tracing](../operations/diagnostics.md#mvu-tracing)
- Liveware 独立启动与补丁兼容：[diagnostics.md#liveware-startup](../operations/diagnostics.md#liveware-startup)
- 聊天备份与恢复策略：[chat-backups.md](../operations/chat-backups.md)
- 架构决策日志：[ADR 索引](../adr/README.md)（保留 0001–0015，新增从 0016 追加）
- ST 兼容机器边界：[ST-COMPATIBILITY-INTERFACE-MANIFEST.json](ST-COMPATIBILITY-INTERFACE-MANIFEST.json)
- 模块接口：[Nora MCP](../../nora-mcp/README.md) · [Story Profile](../../story-profile/README.md) · [文档入口](../README.md)

## 历史记录

架构演进、重要故障复盘与历史固定来源统一维护于 [历史主题索引](../history/README.md)，按需定向查阅：

<a id="架构演进与原始记录"></a>
<a id="演进脉络"></a>
- [架构演进](../history/README.md#演进脉络)

<a id="直接可读的历史依据"></a>
<a id="架构与故障复盘"></a>
- [重要故障和历史依据](../history/README.md#架构与故障复盘)

<a id="互补的验收证据"></a>
- [互补验收证据](../history/README.md#互补的验收证据)

<a id="如何读取原始证据"></a>
<a id="如何读取更细的原始过程"></a>
- [固定来源的读取方法](../history/README.md#如何读取更细的原始过程)
