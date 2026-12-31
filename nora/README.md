# 诺拉运行内容（`nora/`）

本目录是交付给 Hermes 的诺拉产品运行源码，不是仓库工程开发规则目录。

| 路径 | 用途与托管规则 |
| --- | --- |
| [SOUL.md](SOUL.md) | 4 节温润懂行酒馆主理人人格；更新仅命中已知旧官方未改稿或上游默认时先写 `SOUL.md.bak` 无损升级，用户改 1 字即保留 |
| [AGENTS.md](AGENTS.md) | 15 行（`<= 1,500` UTF-8 字节）顶层主客契约与三档按需分流（闲聊直回 / 问界面机制、空馆或找卡渠道先查 `st_wiki_search` / 无卡起手与多步先开技能，单步直调 `st-mcp`），零口令零黑话；全文受管，更新前保留 `AGENTS.md.bak` |
| [greeting.md](greeting.md) | ClawChat 三语首次问候（含云端默认模型与 CSP 说明）；未改官方稿无损升级，自定义保留 |
| `st-kb/` | 双分区 Frontmatter + Markdown 动态知识库：操作百科专篇（`*.md` + `README.md`，Frontmatter 同义词自描述、支持纯文件增删）与多品类品鉴图鉴（`catalog/{taxonomy.yaml,cards,presets,plugins}`，零直白社区名、零评分黑话），运行态整树同步至 `$HERMES_HOME/st-kb/` |
| `plugins/nora-voice-echo/` | 零依赖受管 Hermes 插件，在 `after_memory` 读取当前 `SOUL.md` 动态注入精炼角色锚定回声 |
| `plugins/nora-st-wiki/` | 零依赖纯标准库受管 Hermes 插件（零中间件注册）：首轮直出 `st_wiki_search`（操作百科 L1/L2 小节级加权 BM25 检索，严格隔离 `catalog/`）与无 `query` 参数防呆的 `st_kb_catalog`（多品类图鉴 `overview`/`browse`/`lookup`/`detail` 四态渐进选品排雷 + 本地只读 `MagVarUpdate` 感知） |
| `skills/creative/` | `tavern`（单文件无子目录：唯一酒馆全场景主理人协同与排障工作流，含 §7 8000 端口/502 受管恢复）、`nora-cardforge`（纯 ST V2/V3 制卡两步 `st.card.create` 快车道 + 仅留 `mvu-and-frontend-cli.md` 与 `prose-polishing.md` 两篇重工程/润色参考） |
| `skills/system/` | `nora-model-config`（诺拉主对话模型配置）、`nora-updater`（3.0 统一核心查版与原位升级，不执行 APP 更新） |
| `hooks/` | Liveware 单一私有 `SillyTavern` 入口注册与卡片通知 |

- 受管写入、Hermes 上下文瘦身、独立 `st-kb/`、五模块重构、内置花瓣预设协同与双分区动态知识库详见 [部署清册](../deployment/README.md)、[ADR 0017](../docs/adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)、[ADR 0018](../docs/adr/0018-section-level-bm25-st-wiki-search-plugin.md)、[ADR 0021](../docs/adr/0021-background-heavy-delegation-and-typed-st-settings.md)、[ADR 0022](../docs/adr/0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md)、[ADR 0023](../docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md)、[ADR 0024](../docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)、[ADR 0025](../docs/adr/0025-builtin-petals-preset-and-center-chat-seeding.md)、[ADR 0027](../docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)、[ADR 0029](../docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md) 与 [ADR 0030](../docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)、[ADR 0031](../docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)。
- 已有实例核心升级与维护见 [核心维护指南](../docs/operations/maintain-core.md)（历史兼容入口见 [更新说明](../docs/update-nora-tavern.md)）。
- 原版 SillyTavern 游玩卡片开场白归属各角色卡自身数据，不在本目录维护。
