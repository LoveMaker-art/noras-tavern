# 核心仓导航

本仓维护 Nora、Tavern、MCP、Story Profile 及核心部署工具，主要服务 Linux 云端实例并保留本机直装路径（桌面启动器由独立仓库维护；安装见 [安装指南](operations/install-core.md)）。

| 路径 | 本仓维护职责 |
| --- | --- |
| `app/` | 原版 SillyTavern 预装扩展（`JS-Slash-Runner-vanilla`、`ST-Prompt-Template`）及生成的 Story Profile 运行快照（旧 `v2.x` 魔改酒馆前后端已按 [ADR 0015](adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 归档于 `archive/v2-modded-tavern-final`） |
| `nora/` | 诺拉人格、运行指引、技能、Hook 与内置内容 |
| `nora-mcp/` | 复用 Tavern 后端的 MCP 工具接口 |
| `story-profile/` | Story Profile 唯一手写源码与测试 |
| `deployment/install/` | 核心首装、固定发布身份与事务 |
| `deployment/update/` | 独立核心更新任务、版本替换、迁移与恢复 |
| `deployment/shared/` | 实例定位、模型配置、Nora 受管内容、Liveware 与服务实现 |
| `deployment/runtime/` | 核心运行、技能安装与更新检查 |
| `tooling/` | 固定维护输入消费、源码投影、构建与校验 |
| `tests/` | 核心业务、部署、数据保护与共享执行消费者测试 |
| `docs/` | 运维／架构指南、ADR 与历史主题索引 |

<a id="shared-implementation-boundaries"></a>
## 实现归属

- 世界、会话与资源业务归属 Tavern 后端，HTTP、前端与 MCP 共享同一实现。
- Story Profile 作者源为 `story-profile/`，修改后显式同步到 `app/story_profile_runtime/`。
- 共享维护执行源码由外部作者维护，本仓通过 `tooling/maintenance-input.lock.json` 消费固定版本与摘要，不另建可编辑副本。

<a id="implementation-owners"></a>
<a id="instance-contexts"></a>
<a id="startup-order"></a>
## 运行与交付

- 诺拉与酒馆按各自实例身份独立核验健康；ClawChat 负责对话，Liveware 负责应用入口；停启、配置与更新遵守跨语言写锁。
- `tooling/source-layout.json` 保留既有部署的 `ops/` 兼容投影布局（含存量核心任务协议路径 `ops/installer/desktop/`），仅作兼容交付投影。
- 构建与运行入口见 [CONTRIBUTING](../CONTRIBUTING.md)；模型密钥、用户配置、会话、日志与备份禁止进入程序资产。

## 相关入口

开发命令与本机治理隔离见 [CONTRIBUTING](../CONTRIBUTING.md)，操作指南见 [文档入口](README.md)，模块架构见 [当前架构](architecture/README.md)。
