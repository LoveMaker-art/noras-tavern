# 核心仓导航

本仓维护 Nora 运行内容、`st-mcp`（兼容别名 `nora-mcp`）、原版 SillyTavern `1.20.1` 精装底座资产、Story Profile 源码及核心部署维护工具，主要服务 Linux 云端实例并保留本机直装路径（安装见 [安装指南](operations/install-core.md)）。

| 路径 | 本仓维护职责 |
| --- | --- |
| `app/` | 原版 ST 预装四基线扩展（`JS-Slash-Runner-vanilla`、`ST-Prompt-Template`、`advanced-preset` 含内置花瓣预设 Petals v7、`nora-story-ledger` 诺拉剧情账本幽灵窗口扩展）、发布版本标识（`.tavern-release-version`）、核心生命周期与 Story Profile 运行快照（旧 v2.x 魔改酒馆引擎已按 [ADR 0015](adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 归档于 `archive/v2-modded-tavern-final`） |
| `nora/` | 诺拉人格（`SOUL.md`）、15 行运行指引（`AGENTS.md`）、三语问候（`greeting.md`）、双分区 Frontmatter 动态知识库（`st-kb/` 操作百科与 `st-kb/catalog/` 多品类品鉴图鉴，见 [ADR 0030](adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)）、4 个在役正交技能（`skills/`）、Hook（`hooks/`）与两受管插件（`plugins/nora-voice-echo/`、`plugins/nora-st-wiki/` 双工具 `st_wiki_search` & `st_kb_catalog`）；详见 [nora/README.md](../nora/README.md) |
| `nora-mcp/` | 面向官方原版 ST `1.20.1` 的 55 工具正交自描述受控 MCP 控制面（逻辑身份 `st-mcp`，100% 首句 `<= 80` 字与核心参数 `.describe()`、13 高频内联签名含 `st.ledger.read`、常规/现写新卡第 0 楼初始存档播种、1.x 零残留、写前 5 份零密钥滚动快照与 `mcp-reload-rev.json` 刷新账本，保留 `nora-mcp` 兼容别名）；详见 [nora-mcp/README.md](../nora-mcp/README.md) |
| `deployment/` | 首装模板与事务（空白默认 `AP · Petals Preset` 且保留原版 `Default`、预装四基线扩展、老实例升级零覆盖）、核心升级与 1.x→3.0 迁移、边车代理（`st-edge-proxy.mjs` 含首屏后置 SW 种子、`/lib.js` 预热、切回被动刷新胶囊与 `/__nora_edge/ledger/*` 环回桥接）、零侵入服务端剧情账本引擎（`runtime/nora-ledger/`）、云端默认 API（`vanilla-st-default-api.mjs`）、匿名遥测（`st-telemetry.mjs` 排除出厂默认预设）、Hermes 上下文瘦身（`hermes_context_hygiene.py`）及受管上下文与 `st-kb/` 同步写入；详见 [deployment/README.md](../deployment/README.md) |
| `story-profile/` | Story Profile 唯一手写源码与测试（v3.0 灰度期停用旧网页与后台静默复盘，源码留存待 Wave 2 独立回归）；详见 [story-profile/README.md](../story-profile/README.md) |
| `tooling/` | 固定外部输入消费（`maintenance-input.lock.json`、`vanilla-st-upstream.lock.json`）、`source-layout.json` 源码投影、构建发版与核心门禁；详见 [tooling/README.md](../tooling/README.md) |
| `tests/` | 核心合同、MCP、部署消费者、数据保护与发布流程测试；详见 [测试导航](../tests/deployment/README-nora-acceptance.md) |
| `docs/` | 运维／架构指南、ADR（0001–0030）与历史主题索引 |

<a id="shared-implementation-boundaries"></a>
## 实现归属

- 官方原版 SillyTavern `1.20.1` 源码不进入本仓修改，唯一通过 `tooling/vanilla-st-upstream.lock.json` 离线摘要校验交付；静态加速、默认 API 引导与匿名遥测均在 `deployment/runtime/` 零改上游源码外置实现。
- `st-mcp` 仅经回环 HTTP 与可信实例记录操作 ST 后端，不猜测路径、不回显明文密钥，所有写操作前滚动保留 5 份零密钥快照。
- 共享维护执行源码由外部作者维护，本仓通过 `tooling/maintenance-input.lock.json` 消费固定版本与摘要，不另建可编辑副本。
- Story Profile 作者源为 `story-profile/`，不得手改 `app/story_profile_runtime/`。

<a id="implementation-owners"></a>
<a id="instance-contexts"></a>
<a id="startup-order"></a>
## 运行与交付

- 诺拉（Hermes 网关）与原版 ST（默认 `127.0.0.1:8000`，`st-edge-proxy.mjs` 托管上游 `server.js`）按各自实例身份独立核验健康；ClawChat 负责对话，Liveware 负责单一私有 `SillyTavern` 应用入口；停启、配置与更新遵守跨语言写锁。
- `tooling/source-layout.json` 保留既有部署的 `ops/` 兼容投影布局（含存量核心任务协议路径 `ops/installer/desktop/`），仅作兼容交付投影。
- 构建与运行入口见 [CONTRIBUTING](../CONTRIBUTING.md)；模型密钥、用户配置、会话、日志、`vanilla-st-default-api.json`、`telemetry-identity.json`、`mcp-reload-rev.json`、运行态 `nora-ledger/`（状态与密钥）及备份严禁进入程序资产。

## 相关入口

开发命令与本机治理隔离见 [CONTRIBUTING](../CONTRIBUTING.md)，操作指南见 [文档入口](README.md)，模块架构见 [当前架构](architecture/README.md)。
