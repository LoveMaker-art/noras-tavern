# 当前架构

本页概览 v3.0 模块职责与技术专题入口。目录归属见 [仓库地图](../REPOSITORY.md)，开发命令见 [CONTRIBUTING](../../CONTRIBUTING.md)，运行边界见 [运行说明](../product/README.md)。

<a id="当前模块关系"></a>
## 模块协作

| 模块 | 职责与边界 |
| --- | --- |
| Nora／Hermes | 承接 ClawChat 对话并按授权调用 `st-mcp` 与维护入口；`nora/` 下的人格、15 行规则、双分区动态知识库 `st-kb/`（20 篇操作百科 + `catalog/` 多品类品鉴图鉴）、4 个在役正交技能、Hook 与两受管插件（`nora-voice-echo`/`nora-st-wiki` 双工具 `st_wiki_search` + `st_kb_catalog`）为运行输入；安装与更新时经 `hermes_context_hygiene.py` 执行上下文瘦身与记忆收敛（见 [ADR 0017](../adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)、[ADR 0024](../adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 与 [ADR 0030](../adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)） |
| 原版 ST 3.0 精装底座 | 零魔改官方原版 SillyTavern `1.20.1`（`tooling/vanilla-st-upstream.lock.json` 离线校验交付，默认端口 `8000`），配合预装四基线扩展（`JS-Slash-Runner`、`ST-Prompt-Template`、`Advanced Preset` 含内置 `花瓣预设 Petals v7`，与 `nora-story-ledger` 诺拉剧情账本幽灵窗口扩展，空白默认激活 `AP · Petals Preset` 并保留原版 `Default` 可切回，老用户升级零覆盖，见 [ADR 0025](../adr/0025-builtin-petals-preset-and-center-chat-seeding.md)、[ADR 0028](../adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 与 [ADR 0031](../adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)）、`deployment/install/templates/` 软装清单与 `config.yaml` 安全契约（`privateAddressWhitelist.mode: "auto"` / `forwardedHeaders` / `uploads`，见 [ADR 0027](../adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)）、`st-edge-proxy.mjs` 边车代理（首屏零争抢后置 SW 种子、`/lib.js` 启动预热与切回被动刷新胶囊）、`vanilla-st-default-api.mjs` 云端默认 API 引导（见 [ADR 0016](../adr/0016-cloud-default-st-api-seeding-and-user-override.md)）与 `st-telemetry.mjs` 匿名留存遥测 |
| `st-mcp`（兼容 `nora-mcp`） | 面向官方原版 ST `1.20.1` 的 55 正交自描述工具 stdio→回环 HTTP 控制面（见 [ADR 0024](../adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)、[ADR 0027](../adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md) 与 [ADR 0028](../adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md)）；支持 `st.play.snapshot` 一步导玩与诊断快照、脱敏无损体积折叠（`<= 12,000` 字）与去 CSS 可见文本提纯（见 [ADR 0023](../adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md)）、`st.card.create` 一步原子制卡/零插件原生 `<StatusData>` 状态栏编译、常规/现写卡第 0 楼初始存档直达首页正中央（重脚本卡自动豁免，见 [ADR 0025](../adr/0025-builtin-petals-preset-and-center-chat-seeding.md)）、`st.character.import` 导卡自动提取防撞名绑书（见 [ADR 0019](../adr/0019-atomic-st-card-authoring-and-worldbook-binding.md)）、世界书三态 `characterFilter`（角色/标签/人设）与 `custom-connection` 防冲突切换测活，密钥零回显、重前端正则双写保护、写前 5 份零密钥滚动快照与 `mcp-reload-rev.json` 刷新账本 |
| Story Profile（Wave 2 暂缓） | 作者源码留存于 `story-profile/`，v3.0 灰度期停用旧网页与后台静默复盘，日常玩卡口味记忆复用 Hermes `USER.md` |
| 核心部署与迁移 | 管理安装身份、首装模板、1.x→3.0 单进程退场替换与 60s 自动回滚、服务控制权与受管上下文无损升级；共享执行实现来自固定外部输入 |

核心原则：零魔改上游 ST 源码、单一事实真相源（Nora 不复制 ST 业务、生成视图不作为第二份源码）、凭据与用户数据与程序资产严格分离。旧 v2.x 仓内魔改引擎（`World Core`、剧情账本与 `nora-ui`）已按 [ADR 0015](../adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 归档于 Git 标签 `archive/v2-modded-tavern-final`。

## 技术专题

- 3.0 运行日志、边车代理与 Liveware 投递排查：[diagnostics.md#liveware-startup](../operations/diagnostics.md#liveware-startup) · [diagnostics.md#mvu-tracing](../operations/diagnostics.md#mvu-tracing)
- 写前快照与存量聊天备份／恢复策略：[chat-backups.md](../operations/chat-backups.md)
- 架构决策日志：[ADR 索引](../adr/README.md)（已收录 0001–0031，新增从 0032 追加）
- ST 兼容机器边界：[ST-COMPATIBILITY-INTERFACE-MANIFEST.json](ST-COMPATIBILITY-INTERFACE-MANIFEST.json)
- 模块导航：[Nora 内容](../../nora/README.md) · [st-mcp 接口](../../nora-mcp/README.md) · [部署清册](../../deployment/README.md) · [工具清册](../../tooling/README.md) · [Story Profile](../../story-profile/README.md) · [文档入口](../README.md)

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
