# 核心文档入口

本仓定位见[产品组成与部署场景](product/README.md#repository-scope)：主要维护已有云端实例的核心更新，同时提供本机直接安装 Hermes 与酒馆的路径。使用已部署实例的人从该实例的对话和应用入口进入；维护者与自行安装者按下表选择。

| 阅读目的 | 唯一入口 |
| --- | --- |
| 更新已有云端或本机实例 | [核心更新与恢复](update-nora-tavern.md) |
| 本机直接安装 Hermes＋诺拉＋酒馆 | [完整核心直装](install-nora-tavern.md) |
| 只安装酒馆 | [酒馆源码安装](install-tavern.md) |
| 旧实例缺少独立核心更新入口 | [旧版本接入及平台步骤](update-standalone-tavern.md) |
| 产品规则 | [共同约定](product/README.md)、[诺拉](product/nora.md)、[酒馆](product/tavern.md) |
| 行为变更 | [变更模板](product/change-request-template.md) |
| 文件结构与作者归属 | [仓库结构](REPOSITORY.md) |
| 开发、测试、构造 | [CONTRIBUTING](../CONTRIBUTING.md) |
| 核心维护与交付 | [维护合同](core-maintenance.md)、[发布流程](release-process.md) |
| 世界资源实现 | [隔离与绑定](design/world-data-isolation.md) |
| MVU诊断 | [诊断采集](design/mvu-test-diagnostics.md) |
| 注册与问候时序 | [Liveware技术说明](liveware-first-greeting-order.md) |
| 架构决策 | [ADR状态与索引](adr/README.md) |
| 架构演进、重要复盘及验收依据 | [历史阅读入口](architecture/README.md) |
| 历史版本变化 | [版本记录](releases/README.md) |
| 备份安全合同 | [保留及失败边界](verification/chat-backup-retention-safety-20261008.md) |

人格、技能及Hook属于`nora/`产品运行输入；第三方声明、实际测试合同和生成运行快照按各自职责保留。新文档必须有现有文件无法承担的独立维护目的；相同规则修改唯一原文，其他位置只引用；保留判断依据是独立信息和读者用途：重要架构、严重故障及仍支撑承诺的验收证据直接保留并在历史入口提供链接；过时草稿、重复导航与逐次构建过程固定来源后退出当前树。不能只凭旧日期或已有Git副本决定移除。
