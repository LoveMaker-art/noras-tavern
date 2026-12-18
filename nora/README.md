# 诺拉运行内容（`nora/`）

本目录是交付给 Hermes 的诺拉产品运行源码，不是仓库工程开发规则目录。

| 路径 | 用途与托管规则 |
| --- | --- |
| [SOUL.md](SOUL.md) | 7 段知性主理人人格；更新仅命中已知旧官方未改稿或上游默认时先写 `SOUL.md.bak` 无损升级，用户改 1 字即保留 |
| [AGENTS.md](AGENTS.md) | Hermes 运行指引、6 技能路由与 `st_wiki_search` 必查准则（零硬编码文件名，收敛在 `<= 30` 行 / `<= 2,200` 字符）；全文受管，更新前保留 `AGENTS.md.bak` |
| [greeting.md](greeting.md) | ClawChat 三语首次问候（含云端默认模型与 CSP 说明）；未改官方稿无损升级，自定义保留 |
| `plugins/nora-voice-echo/` | 零依赖受管 Hermes 插件，在 `after_memory` 读取当前 `SOUL.md` 动态注入 ≤120 字角色语感回声 |
| `plugins/nora-st-wiki/` | 零依赖受管 Hermes 插件，首轮直出 `st_wiki_search` 工具对 18 篇 `st-kb/` 执行小节级加权 BM25 自动检索 |
| `skills/creative/` | `tavern`（含 18 篇正交 `st-kb/` 功能模块知识库 + 总目录）、`tavern-ops`、`nora-cardforge`、`nora-skill-library` |
| `skills/system/` | `nora-model-config`（诺拉主模型配置）、`nora-updater`（核心检查与升级，不执行 APP 更新） |
| `hooks/` | Liveware 单一私有 `SillyTavern` 入口注册与卡片通知 |

- 受管写入、Hermes 上下文瘦身与 Wiki 自动检索实现见 [部署清册](../deployment/README.md)、[ADR 0017](../docs/adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md) 与 [ADR 0018](../docs/adr/0018-section-level-bm25-st-wiki-search-plugin.md)。
- 已有实例核心升级与旧版技能接入见 [核心维护指南](../docs/operations/maintain-core.md)（历史兼容入口见 [更新说明](../docs/update-nora-tavern.md)）。
- 原版 SillyTavern 游玩卡片开场白归属各角色卡自身数据，不在本目录维护。
