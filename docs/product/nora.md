# Nora 运行内容与接口边界

本页说明 v3.0 中 Nora 的受管运行内容、授权控制面、扩展安全边界与口味记忆口径。人格、技能、插件与 Hook 作者源码见 [Nora 内容](../../nora/README.md)，工具接口见 [st-mcp 接口](../../nora-mcp/README.md)。

<a id="managed-content"></a>
## 受管内容

- 运行时 `AGENTS.md` 由项目全文维护（替换前保留 `.bak`）；
- `SOUL.md` 与 `greeting.md` 遵循无损升级：仅规范化 SHA-256 严格命中已知旧官方未改稿或上游默认时备份后更新，用户改动 1 字即 100% 保留并在旁侧落盘参考稿（见 [ADR 0017](../adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md) 与 [受管文件与用户自定义](../operations/maintain-core.md#受管文件与用户自定义)）；
- 首装与更新幂等执行 Hermes 上下文瘦身（`hermes_context_hygiene.py`）并注册动态语感回声插件 `nora-voice-echo` 与 ST Wiki 小节检索插件 `nora-st-wiki`（各自独立尊重用户在 `plugins.disabled` 中的显式禁用，保留用户模型密钥与第三方插件；未自配搜索后端或第三方搜索密钥时默认收敛 `web.backend: "exa"` 走免密钥免费搜索环，不默认消耗平台计费搜索；见 [ADR 0018](../adr/0018-section-level-bm25-st-wiki-search-plugin.md)）；
- `tavern` 技能内置与原版 SillyTavern `1.19.1` 真实源码与界面（顶栏九抽屉、底栏/气泡操作、宏与斜杠命令及预装扩展）严格对齐的 18 篇「一独立功能模块一专篇」正交功能知识库（`st-kb/`，含纯功能总目录）与新手短平快上手指引，通过 `nora-st-wiki` 插件首轮常驻工具 `st_wiki_search` 自动执行小节级加权 BM25 检索，受管 `AGENTS.md` 零硬编码文件名并保持 `<= 30` 行 / `<= 2,200` 字符以控制每轮上下文开销。

<a id="authorized-management"></a>
## 授权操作

- `st-mcp`（兼容别名 `nora-mcp`）仅经可信实例记录与回环 HTTP 操作官方原版 SillyTavern `1.19.1`（12 域 95 工具，支持 `st.card.create` 一步原子制卡与零插件原生状态栏编译、以及 `st.character.import` 自动提取防撞名绑书，见 [ADR 0019](../adr/0019-atomic-st-card-authoring-and-worldbook-binding.md)），所有写操作须用户确认后传 `confirm: true`，写前自动滚动保存 5 份零密钥快照；
- 严禁读取、导出或回显明文 API Key 或掩码片段，严禁经 `terminal`/`curl`/脚本携带 Key 探测，严禁将凭据写入 `USER.md`/`MEMORY.md`/`SOUL.md`；
- 云端 ClawNest 空白酒馆默认 API（`vanilla-st-default-api.mjs`）仅在用户未配置时生效，用户一经改配或删除默认连接即永久让权（见 [ADR 0016](../adr/0016-cloud-default-st-api-seeding-and-user-override.md)）；
- 匿名留存遥测（`tavern-telemetry/1`）严格零正文纯数字白名单，用户可随时经 `nora.telemetry.manage` 或环境变量永久关闭。

<a id="plugins"></a>
## 插件与兼容

- 原版 SillyTavern `1.19.1` 预装 `JS-Slash-Runner` 与 `ST-Prompt-Template` 两条基线扩展，保持 ST 原生干净 `Default` 预设并禁用上游 `autoUpdate`/`autoDownload`/`enableServerPlugins`；
- 第三方前端扩展经 `st.extension.install` 安装后默认关闭，需用户确认启用并刷新酒馆页面生效；
- 角色卡运行态白名单（`character_allowed_regex` 与 `tavern_helper`）按精确 `.png` 增量放行，不覆写手动关闭的全局开关；双写咽喉对已启用的重前端正则强制 `HEAVY_FRONTEND_REGEX_PROTECTED` 硬拦，防止误删或静默禁用卡片交互前端。

<a id="automatic-reflection-policy"></a>
## 口味记忆与 Story Profile 状态

- v3.0 日常玩卡口味记忆复用 Hermes `memory(target="user")` 写入 `USER.md`（2,000 字符「玩卡口味」区块），零后台静默模型调用，不写露骨原文、密钥或单局虚构剧情，玩家随时可查、改、删；
- `story-profile/` 源码保留于主仓以备 Wave 2 独立回归，v3.0 灰度期停用旧 Story Profile 网页与后台静默复盘；老实例既有偏好设置文件继续只读保留。详情见 [Story Profile](../../story-profile/README.md)。
