<a id="核心文档入口"></a>
# 文档入口

使用已部署实例的人直接打开该实例的对话和应用入口；安装者、维护者和开发者按下表选择当前指南。产品定位见[项目使命](../specs/mission.md)，行为合同和新任务从[SDD 入口](../specs/README.md)进入。

## 安装与运维

| 你的任务 | 当前唯一指南 |
| --- | --- |
| 首次安装 Hermes＋Nora＋Tavern | [完整核心首装](operations/install-core.md) |
| 正常更新、旧版接入、启停与恢复检查 | [核心维护](operations/maintain-core.md) |
| 只运行源码 Tavern、使用 Git 更新 | [独立源码酒馆](operations/source-tavern.md) |
| 聊天备份、容量、手动保留与恢复 | [备份维护](operations/chat-backups.md) |
| MVU 采集、Liveware 注册与投递排查 | [诊断指南](operations/diagnostics.md) |

已删除无活依赖的旧安装／更新入口，仅保留诺拉模块仍引用的一个更新跳转页。固定版本首装、旧布局桥接、独立核心更新和源码 Git 更新有各自适用条件，不能互相代替。

## 工程与架构

| 你的任务 | 当前唯一入口 |
| --- | --- |
| 理解文件结构、生成视图和唯一作者 | [仓库地图](REPOSITORY.md) |
| 开发环境、测试与构建命令 | [CONTRIBUTING](../CONTRIBUTING.md) |
| 维护执行者、固定输入及验证边界 | [维护工程合同](core-maintenance.md) |
| Linux 核心交付、发布与失败重试 | [发布流程](release-process.md) |
| 模块协作、世界资源和技术说明 | [当前架构](architecture/README.md) |
| 长期架构取舍 | [ADR 状态与索引](adr/README.md) |
| 产品行为和变更需求 | [能力规格](../specs/product/README.md)、[需求与验收字段](../specs/README.md#需求与验收字段) |

## 历史与阅读边界

从[历史主题索引](history/README.md)按问题查架构演进、故障复盘、验收证据和版本记录。过期全文及批次产物已退出当前树，按固定Git来源保留失败／跳过及未验身份，不作为当前产品状态。

人格、技能和 Hook 属于 nora 产品运行输入。现行说明只在唯一职责位置维护；新文档应有现有文件不能承担的读者用途。重要原始证据保留字节，重复正文和被承接的旧过程退出当前阅读路径；不能只凭日期或已有 Git 副本删除独立证据。
