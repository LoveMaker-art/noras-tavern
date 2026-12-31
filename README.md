<div align="center">

<p><img src="story-profile/public/story-profile-icon-v2.png" width="136" height="136" alt="诺拉"></p>
<h1>诺拉·酒馆</h1>
<p><strong>Nora Tavern v3.0</strong></p>
<h3>面向官方原版 SillyTavern 的开源角色扮演陪伴 Agent</h3>
<p>与专属的诺拉相处、找卡、写卡与共创，在零魔改原版 SillyTavern 中游玩你的故事。</p>
<p>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/Contributions-welcome-777777" alt="欢迎参与贡献"></a>
</p>
<p><strong><a href="docs/operations/maintain-core.md">已有实例更新</a> · <a href="docs/operations/install-core.md">本机直装</a></strong> · <a href="#使用入口">使用入口</a> · <a href="#参与共建">参与共建</a> · <a href="README.en.md">English</a></p>

</div>

---

## 项目介绍

Nora Tavern 3.0 致力于打造专属的角色扮演陪伴型 Agent **Nora（诺拉）**，并将酒馆底座全面收敛为**零魔改官方原版 SillyTavern `1.20.1`**（参见 [ADR 0015](docs/adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 与 [ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)）。

- **诺拉（Nora）**：运行于 **Hermes Agent**，通过 **ClawChat** 与你日常对话、陪聊读聊、找卡/写卡及授权管理酒馆。v3.0 内置原生上下文瘦身（`hermes_context_hygiene.py`）、动态语感回声插件（`nora-voice-echo`）、ST `1.20.1` 双分区动态知识库与防呆渐进选品插件（`nora-st-wiki`：`st_wiki_search` + `st_kb_catalog`，见 [ADR 0030](docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)）与 `USER.md` 轻口味记忆。
- **原版 SillyTavern（3.0 精装底座）**：默认监听 `127.0.0.1:8000` 并经 `st-edge-proxy.mjs` 提供首屏零争抢静态加速（`/lib.js` 启动后台预热、就绪后延迟缓存与切回被动刷新胶囊）、零侵入服务端剧情账本引擎与单一私有访问入口；出厂保持 **0 张内置角色卡**（已剔除上游英文演示卡，需先导入或由诺拉现写角色卡后开玩），预装四基线扩展 `JS-Slash-Runner`、`ST-Prompt-Template`、`Advanced Preset`（内置 `花瓣预设 Petals v7`，空白新机默认激活 `AP · Petals Preset` 并保留原版 `Default` 随时可切回，老实例升级零覆盖；详见 [ADR 0025](docs/adr/0025-builtin-petals-preset-and-center-chat-seeding.md)）与 `nora-story-ledger`（诺拉剧情账本零侵入幽灵窗口、追书目录面板与在役记忆插件三平面自动避让 `auto_yielded` + 单卡接管，详见 [ADR 0028](docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 与 [ADR 0031](docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)）及 `Nora Mobile Comfort` 主题。
- **`st-mcp`（兼容别名 `nora-mcp`）**：面向官方原版 ST `1.20.1` 的 **55 个正交自描述工具**受控 MCP 控制面（参见 [ADR 0024](docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)、[ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)、[ADR 0028](docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md)、[ADR 0029](docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md)、[ADR 0030](docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md) 与 [ADR 0031](docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)），支持 `st.play.snapshot` 一步导玩与诊断快照（附 `ledgerSummary`）、`st.card.preflight` 五维导卡深度体检（`MagVarUpdate` 酒馆助手全局脚本真载体三路探测与一步落盘、四档蓝灯上下文负荷、花瓣实时协同提示、`>=20 MiB` 体积风险与脏包/空壳/非标客户端告警）、`st.card.public` 海外免登录公开卡（Chub）检索与直链暂存预检、`st.ledger.{read,manage}` 长篇剧情账本 1 跳只读（含在役记忆自动避让 `auto_yielded` 与单卡接管）与免密副模型管配、全只读无损体积折叠（`<= 12,000` 字防溢出）与去 CSS 可见文本提纯、一步原子制卡入库（含零插件原生 `<StatusData>` 状态栏编译）、常规/现写新卡自动创建第 0 楼初始存档摆上首页正中央（带 `tavern_helper` 脚本的复杂卡自动豁免保护 `CHAT_CREATED`）、导卡自动提取防撞名绑主世界书、世界书（含三态角色/标签/人设过滤）、预设、正则、快捷回复、扩展（含酒馆助手全局脚本 `upsert` 与图鉴 `gitBranch` 自动路由）、人设、群聊、背景、无损自定义 CSS 开关、连接配置（兼容 `custom-connection` 快照）、含运行态的轻实时只读读聊与写前 5 份零密钥滚动快照。

| 诺拉 Nora | 原版 SillyTavern |
| :--- | :--- |
| 通过 ClawChat 日常陪伴、找卡/写卡、查知识库，并在你确认后经 `st-mcp` 协助管理酒馆。 | 零魔改官方 ST `1.20.1` 游玩界面，完整兼容社区角色卡、世界书、正则、Helper 与 MVU 生态。 |

本仓维护诺拉运行内容、`st-mcp`、原版 ST 精装底座与核心部署维护工具，主要服务 **Linux 云端实例**的核心安装与更新，同时保留本机直装路径（旧 v2.x 魔改酒馆引擎已归档于 Git 标签 `archive/v2-modded-tavern-final`；`story-profile/` 源码保留待 Wave 2 独立回归）。

## 以开源为核心

我们希望你得到的不只是一个可运行实例，而是一个**能看懂、能自行部署、也能参与改进的项目**：

- **源码开放**：诺拉人格、规则、技能与插件、`st-mcp` 全部工具、边车代理、默认 API 引导、遥测与核心部署逻辑全部公开。
- **数据自主与透明计费**：程序资产与用户数据严格分离。云端 ClawNest 空白酒馆在首次启动前可按本实例 `providers.clawling` 预接平台默认模型（消耗平台 CSP 点数），随时可切换为自备外部 API Key；用户一旦修改或已存在配置即永久让权（参见 [ADR 0016](docs/adr/0016-cloud-default-st-api-seeding-and-user-override.md)）。本机直装完全使用你自备的模型服务。
- **零正文匿名留存遥测（可随时关闭）**：边车内置 `tavern-telemetry/1` 纯数字聚合遥测，不采集任何聊天正文、角色卡名、路径或密钥，可通过诺拉对话（`nora.telemetry.manage`）或 `NORA_TELEMETRY=0` / `DO_NOT_TRACK=1` 永久关闭。

## 核心能力

### 轻盈专注的诺拉陪伴与语感锚定

Hermes 上下文瘦身自动收起与角色扮演无关的编程纪律、工具集和内置技能，同时通过受管插件 `nora-voice-echo` 读取当前 `SOUL.md` 动态锚定角色语感，并将你的玩卡口味轻记录到 `USER.md`（零后台静默调用，随时可查改删；参见 [ADR 0017](docs/adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)）。

<a id="agent-可管理"></a>
### 55 正交工具受控酒馆管家与双分区动态知识库

诺拉通过 `st-mcp` 与顶层独立托管的双分区 `Frontmatter + Markdown` 动态知识库（`nora/st-kb/`：操作排障专篇 `*.md` + 多品类品鉴图鉴 `catalog/{taxonomy.yaml,cards,presets,plugins}`，配合纯标准库零中间件 `nora-st-wiki` 插件首轮直出的 `st_wiki_search` 与无 `query` 防呆渐进选品工具 `st_kb_catalog`，参见 [ADR 0018](docs/adr/0018-section-level-bm25-st-wiki-search-plugin.md)、[ADR 0024](docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)、[ADR 0025](docs/adr/0025-builtin-petals-preset-and-center-chat-seeding.md)、[ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)、[ADR 0028](docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 与 [ADR 0030](docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)）协助完成日常玩卡操作：

- 导卡后一步全景导玩与站内排障（`st.play.snapshot` 一步聚合去 CSS 可见开局与备用开场、组件就绪、防剧透世界书目录、剧情账本摘要与聊天/重预设运行态，配合通用 `<= 12,000` 字无损递归折叠杜绝大卡溢出，参见 [ADR 0023](docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md)）；
- 长篇剧情零侵入防失忆与伴玩视野（`nora-story-ledger` 边车增量卷章与幽灵窗口，纯净环境默认开启、遇在役重叠记忆插件/脚本三平面自动避让 `auto_yielded` 并支持单卡一键接管，配合 `st.ledger.read` 1 跳读全书伏笔及 `st.ledger.manage` 开关与免密副模型配置，参见 [ADR 0028](docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 与 [ADR 0031](docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)）；
- 本地动态图鉴渐进选品与排雷（`st_kb_catalog`，覆盖精选中文角色卡、社区预设与记忆/变量扩展插件，支持 `overview`/`browse`/`lookup`/`detail` 四态与本地 `MagVarUpdate` 状态感知，参见 [ADR 0030](docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)）、五维导卡深度体检（`st.card.preflight`，参见 [ADR 0029](docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md)）、海外免登录公开找卡（`st.card.public`）、两步快车道一步原子制卡（`st.card.create`，内置零插件原生 `<StatusData>` 状态栏与双元数据 `.png` 备份）与导卡自动防撞名绑书（参见 [ADR 0019](docs/adr/0019-atomic-st-card-authoring-and-worldbook-binding.md)）；
- 角色卡、世界书、预设、正则、快捷回复、人设、群聊、主题与背景管理；
- 安全只写 API 连接配置（密钥零回显、不进长期记忆）与只读轻读聊陪聊；
- 双写咽喉重前端正则保护（防止误关卡片交互前端）与写前 5 份零密钥滚动快照。

### 完整兼容 SillyTavern 社区生态

基于零魔改上游 ST `1.20.1`，预装 `JS-Slash-Runner`、`ST-Prompt-Template`、`Advanced Preset`（含内置 `花瓣预设 Petals v7`，原版 `Default` 保留可切）与 `nora-story-ledger`（诺拉剧情账本），支持范围与安全边界见 [插件与扩展说明](docs/product/nora.md#plugins)。

<a id="安装"></a>
<a id="使用入口"></a>
## 使用、安装与更新

| 你的情况 | 从这里开始 |
| --- | --- |
| 使用已部署好的云端实例 | 直接打开该实例的 ClawChat 对话与单一 `SillyTavern` 入口，访问设备无需安装 |
| 维护或升级已有云端／本机实例（含 1.x 升级至 3.0） | [核心维护与升级指南](docs/operations/maintain-core.md)（旧版技能缺少更新器时见 [旧版接入](docs/operations/maintain-core.md#legacy-core-entry)） |
| 在本机或 Linux 服务器全新安装 Nora + 原版 ST | [核心首次安装指南](docs/operations/install-core.md) |
| 仅希望体验官方原版 SillyTavern | 请直接前往 [SillyTavern 官方仓库](https://github.com/SillyTavern/SillyTavern) 安装上游版本 |

### 已有云端实例：使用与维护

日常直接通过 ClawChat 与浏览器访问即可。需要升级核心时，在诺拉对话中先检查可用版本，确认后授权更新一次并保存任务编号；1.x 老实例升级到 3.0 会保留旧 `tavern-state/native` 只读归档，并在 60 秒健康检查失败时自动回滚。详见 [核心维护指南](docs/operations/maintain-core.md)。

### 本机或自建服务器直装

**准备 Hermes、ClawChat 插件与 Node.js 24 → 安装固定核心 → 配置诺拉模型 → 配对 ClawChat → 开始对话与游玩。**

完整步骤见 [核心首次安装指南](docs/operations/install-core.md)。

> **运行位置提示**：服务运行在服务器（云端）或你的电脑（本机）上；主机关机、休眠或断网时，手机和浏览器将无法访问。API Key 仅保存在本机或你的服务器实例中，切勿提交到仓库或公开截图。

## 文档导航

| 我想了解…… | 从这里开始 |
| :--- | :--- |
| 如何更新或排查已有实例 | [先选择更新方式](docs/operations/maintain-core.md#update-route) · [运行诊断](docs/operations/diagnostics.md) |
| 如何全新安装 Nora + 原版 ST 3.0 | [核心首次安装指南](docs/operations/install-core.md) |
| 全部公开文档与运行边界 | [文档入口](docs/README.md) · [运行与验证边界](docs/product/README.md) |
| 仓库目录结构与作者归属 | [仓库导航](docs/REPOSITORY.md) · [当前架构](docs/architecture/README.md) |
| 诺拉的人格、规则、技能与插件 | [诺拉系统](nora/README.md) · [Nora 运行边界](docs/product/nora.md) |
| `st-mcp` 55 工具与安全契约 | [st-mcp 接口说明](nora-mcp/README.md) |
| 核心部署与工具脚本状态清册 | [部署清册](deployment/README.md) · [工具清册](tooling/README.md) |
| 如何开发、测试和构建发布包 | [贡献指南](CONTRIBUTING.md) · [发布流程](docs/release-process.md) |

## 参与共建

欢迎通过真实使用反馈、可复现报错、文档改进或 PR 参与共建。

**[反馈问题与建议](https://github.com/LoveMaker-art/noras-tavern/issues)** · **[贡献指南](CONTRIBUTING.md)** · **[Discord](https://discord.gg/2fxP9uYvpV2)** · **QQ 群：904830926**

反馈时请附系统、版本和脱敏复现步骤，并先移除 API Key、连接码与其他隐私信息。

### 致谢与许可

本项目面向官方 **SillyTavern** 构建，诺拉运行于 **Hermes Agent**。使用、修改或分发代码请遵守各组件开源许可证，包括 [SillyTavern 的 AGPL-3.0 许可证](https://github.com/SillyTavern/SillyTavern/blob/release/LICENSE)。
