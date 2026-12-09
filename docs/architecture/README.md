# 当前架构

本页说明模块协作与技术主题。具体文件和唯一作者归属由[仓库地图](../REPOSITORY.md)维护；工程环境与验证命令见[贡献指南](../../CONTRIBUTING.md)，使用与验证边界见[运行说明](../product/README.md)。

<a id="当前模块关系"></a>
## 模块协作

| 模块 | 职责与边界 |
| --- | --- |
| Nora／Hermes | 接收对话并按授权调用已有 MCP 与维护入口；人格、技能、Hook 是运行输入 |
| Tavern／World Core | 世界、会话和资源的唯一业务实现；HTTP、界面与 MCP 消费同一结果，ST 差异限制在兼容边界 |
| 剧情账本 | [Tavern 后端](../../app/engine/sillytavern/src/nora-story-ledger/runtime.js)按世界和会话保存账本状态与滚动摘要，以原聊天为剧情事实来源 |
| Story Profile | 独立作者源维护偏好及其投影，读取已有有效账本呈现只读年表；发布时生成可核验运行快照 |
| 核心部署 | 管理安装身份、维护事务、进程归属与恢复；共享执行由固定外部输入消费 |

Nora 不复制世界业务，客户端不替后端决定资源归属，生成视图不成为第二份作者源码。服务身份、程序状态、世界可用与模型真实可用分别验证。

## 按技术问题查阅

- 世界、库原件和运行副本：[资源权威、物化与写入保护](world-resources.md)。
- MVU 请求、解析与脚本证据：[诊断采集和证据解释](../operations/diagnostics.md#mvu-tracing)。
- Liveware 注册、问候和入口投递：[独立启动与旧补丁兼容](../operations/diagnostics.md#liveware-startup)。
- 备份预算、保留与失败保护：[聊天备份维护](../operations/chat-backups.md)。
- 架构取舍及被取代关系：[ADR 索引](../adr/README.md)；保留 0001–0014 原编号，新决定从 0015 追加。
- ST 对接的现行机器边界：[兼容 manifest](ST-COMPATIBILITY-INTERFACE-MANIFEST.json)，保持原路径与字节。
- 作者模块接口：[MCP](../../nora-mcp/README.md)、[Story Profile](../../story-profile/README.md)；安装、维护、构建步骤从[文档首页](../README.md)进入。

## 历史与原始依据

[历史主题索引](../history/README.md)集中维护演进、重要故障、互补验收及固定 Git 来源；不同阶段结果不能互相替代。不再把历史任务过程混作当前架构，也不按旧日期批量删除证据。

<a id="架构演进与原始记录"></a>
<a id="演进脉络"></a>
查看[架构演进](../history/README.md#演进脉络)。

<a id="直接可读的历史依据"></a>
<a id="架构与故障复盘"></a>
查看[重要故障和历史依据](../history/README.md#架构与故障复盘)。

<a id="互补的验收证据"></a>
查看[互补验收证据](../history/README.md#互补的验收证据)。

<a id="如何读取原始证据"></a>
<a id="如何读取更细的原始过程"></a>
查看[固定来源的读取方法](../history/README.md#如何读取更细的原始过程)。
