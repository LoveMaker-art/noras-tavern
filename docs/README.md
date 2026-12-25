<a id="核心文档入口"></a>
# 文档入口

使用已部署云端实例的用户直接打开对应 ClawChat 对话与单一 `SillyTavern` 入口；安装者、维护者与开发者按下表进入专项指南。项目概览见 [仓库首页](../README.md)，开发与验证命令见 [贡献指南](../CONTRIBUTING.md)。

## 安装与运维

| 你的任务 | 当前指南 |
| --- | --- |
| 首次安装 Hermes＋Nora＋原版 SillyTavern 3.0 | [核心首次安装](operations/install-core.md) |
| 升级（含 1.x → 3.0）、旧版接入、启停与回滚 | [核心维护](operations/maintain-core.md) |
| 写前快照与存量聊天备份／恢复边界 | [备份维护](operations/chat-backups.md) |
| 3.0 运行日志、边车代理与 Liveware 投递排查 | [诊断指南](operations/diagnostics.md) |

## 工程与架构

| 你的任务 | 当前入口 |
| --- | --- |
| 目录结构、生成视图与作者归属 | [仓库地图](REPOSITORY.md) |
| 开发环境、测试与构建命令 | [CONTRIBUTING](../CONTRIBUTING.md) |
| 维护执行者与固定输入合同 | [维护工程合同](core-maintenance.md) |
| Linux 云端核心构建与发布流程 | [发布流程](release-process.md) |
| v3.0 模块架构与组件边界 | [当前架构](architecture/README.md) |
| 长期架构决策记录（ADR 0001–0025） | [ADR 索引](adr/README.md) |
| 公开运行边界与 Nora 能力边界 | [运行边界说明](product/README.md) · [Nora 运行边界](product/nora.md) |
| 部署脚本与工具脚本状态清册 | [部署清册](../deployment/README.md) · [工具清册](../tooling/README.md) |

## 历史记录

历史复盘、旧版本过程记录与 1.65 冻结快照按主题收拢于 [历史主题索引](history/README.md)，按需定向查阅；旧 v2.x 仓内魔改引擎完整归档于 Git 标签 `archive/v2-modded-tavern-final`。`nora/` 下的人格、技能、插件与 Hook 属于产品运行源码，维护时遵循唯一作者边界。
