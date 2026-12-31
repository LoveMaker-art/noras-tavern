# Nora 运行内容与接口边界

本页说明 v3.0 中 Nora 的受管运行内容、授权控制面、扩展安全边界与口味记忆口径。人格、技能、插件与 Hook 作者源码见 [Nora 内容](../../nora/README.md)，工具接口见 [st-mcp 接口](../../nora-mcp/README.md)。

<a id="managed-content"></a>
## 受管内容

- 运行时 `AGENTS.md` 由项目全文维护（15 行、`<= 1,500` UTF-8 字节，替换前保留 `AGENTS.md.bak`）；
- `SOUL.md` 与 `greeting.md` 遵循无损升级：仅规范化 SHA-256 严格命中已知旧官方未改稿或上游默认时备份后更新，用户改动 1 字即 100% 保留并在旁侧落盘参考稿（见 [ADR 0017](../adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md) 与 [受管文件与用户自定义](../operations/maintain-core.md#受管文件与用户自定义)）；
- 首装与更新幂等执行 Hermes 上下文瘦身（`hermes_context_hygiene.py`）：放行受控单层 `delegation`（`max_spawn_depth: 1`、`inherit_mcp_toolsets: true`）、禁用云端必崩 `browser`、禁用 62 项无关/退役技能（含 `clawchat-liveware`、`clawchat-set-greeting` 与已退役 `tavern-ops` / `nora-skill-library` / `tavern-updater`，保留 4 个在役 Nora 技能与 `clawchat-core`）、维护受管 `HERMES_HOME/.ignore`，并注册 `nora-voice-echo` 与零中间件检索插件 `nora-st-wiki`（各自独立尊重 `plugins.disabled`；未自配搜索后端或密钥时默认收敛 `web.backend: "exa"` 免费搜索环）；
- 双分区动态知识库 `nora/st-kb/`（顶层 20 篇官方 ST `1.20.1`、云端实战与内置花瓣预设操作百科 + `catalog/` 多品类品鉴图鉴，运行态整树同步至 `$HERMES_HOME/st-kb/`）由 `nora-st-wiki` 暴露的 `st_wiki_search`（操作百科 L1 检索附同篇目录脚标 + L2 `doc`/`section` 定向深读）与 `st_kb_catalog`（多品类图鉴 `overview`/`browse`/`lookup`/`detail` 四态渐进选品排雷 + 本机 MVU 只读探测）双工具严格分域检索；在役技能严格收敛为 4 个正交技能（`tavern`、`nora-cardforge`、`nora-model-config`、`nora-updater`），零宿主代码安全铁闸，单步明确酒馆操作支持直调 `st-mcp`（见 [ADR 0024](../adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)、[ADR 0025](../adr/0025-builtin-petals-preset-and-center-chat-seeding.md)、[ADR 0027](../adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md) 与 [ADR 0030](../adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)）。

<a id="authorized-management"></a>
## 授权操作

- `st-mcp`（兼容别名 `nora-mcp`）仅经可信实例记录与回环 HTTP 操作官方原版 SillyTavern `1.20.1`，暴露精确 **55 个正交自描述工具**（100% 首句 `<= 80` 字零截断、13 个高频轻参工具内联签名 1 跳直调、核心参数 `.describe()`、`st.play.snapshot`/`st.character.inspect`/`st.card.preflight` 返回结构化 `suggestedAction`、`st.preset.save` 与 `st.appearance.update`（含 `customCssEnabled`）返回 `{ before, after }` `changes`，全链路支持 ST `1.20.1` 世界书三态 `characterFilter` 与 `custom-connection` 连接档兼容）；
- `operator` 模式下无 `CONFIRMATION_REQUIRED` 样板强制拦截（`confirm` 保留可选兼容），所有写操作前自动滚动保存 5 份零密钥快照，并在 `ok && reloadRequired` 时原子推进 `<stateRoot>/logs/mcp-reload-rev.json`（`0o600`），配合边车代理 `st-edge-proxy.mjs` 的 `/__nora_edge/rev` 在玩家切回旧标签页时浮出非阻断 `#nora-edge-reload-pill` 刷新胶囊（零自动强刷、零拦截保存、零定时轮询/SSE）；
- 严禁读取、导出或回显明文 API Key 或掩码片段，严禁将凭据写入 `USER.md`/`MEMORY.md`/`SOUL.md`；本地文件导入白名单覆盖 `uploadRoot`、`inboundMediaRoots`、`HERMES_HOME` 与 `os.tmpdir()`（保留普通文件校验、禁越界坏链与 `.zip` 穿越防护）；
- 云端 ClawNest 空白酒馆默认 API（`vanilla-st-default-api.mjs`）仅在用户未配置时生效，用户一经改配或删除默认连接即永久让权（见 [ADR 0016](../adr/0016-cloud-default-st-api-seeding-and-user-override.md)）；
- 匿名留存遥测（`tavern-telemetry/1`）严格零正文纯数字白名单，用户可随时经 `nora.telemetry.manage` 或环境变量永久关闭。

<a id="plugins"></a>
## 插件与兼容

- 原版 SillyTavern `1.20.1` 预装 `JS-Slash-Runner`、`ST-Prompt-Template`、`Advanced Preset`（内置 `花瓣预设 Petals v7`，`auto_update: false` 且受防卸载保护）与 `nora-story-ledger`（诺拉剧情账本幽灵窗口扩展，支持原版 `Summarize` / 第三方记忆扩展 / 酒馆助手记忆脚本三平面 `auto_yielded` 自动避让与单卡显式接管，见 [ADR 0028](../adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 与 [ADR 0031](../adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)）四条基线扩展，通过 `vanilla_st_template.py` 按上游 `default/content/index.json` 幂等补齐除英文演示卡/世界书外的全部 16 类 165 个官方出厂内置资产——出厂保持 **0 张内置角色卡**（已剔除上游英文演示卡，需先导入或由诺拉现写角色卡后开玩）；空白新机预置并默认激活 `AP · Petals Preset`（锁定 `deepseek-tool` + `assumeToolSupport: true`，保留原版 `Default` 随时可切回；存量老实例升级对既有激活预设与采样参数 0 覆盖，见 [ADR 0025](../adr/0025-builtin-petals-preset-and-center-chat-seeding.md)），采用 `privateAddressWhitelist.mode: "auto"` 与 `forwardedHeaders` 安全基线（见 [ADR 0027](../adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)），并禁用上游 `autoUpdate`/`autoDownload`/`enableServerPlugins`；
- 第三方前端扩展经 `st.extension.manage(action="install")` 安装后默认关闭，需用户确认后调用 `set_enabled` 启用并刷新酒馆页面生效；其中 `MagVarUpdate`（MVU）按 `tavern_helper_script` 载体免 `git clone` 直接以酒馆助手全局脚本写入并受统一启停与卸载管理；
- 角色卡运行态白名单（`character_allowed_regex` 与 `tavern_helper`）按精确 `.png` 增量放行，不覆写手动关闭的全局开关；双写咽喉对已启用的重前端正则强制 `HEAVY_FRONTEND_REGEX_PROTECTED` 硬拦，防止误删或静默禁用卡片交互前端。

<a id="automatic-reflection-policy"></a>
## 口味记忆与 Story Profile 状态

- v3.0 日常玩卡口味记忆复用 Hermes `memory(target="user")` 后台静默写入 `USER.md`（2,000 字符「玩卡口味」区块），零后台静默模型调用，不写露骨原文、密钥或单局虚构剧情，玩家随时可查、改、删；
- `story-profile/` 源码保留于主仓以备 Wave 2 独立回归，v3.0 灰度期停用旧 Story Profile 网页与后台静默复盘；老实例既有偏好设置文件继续只读保留。详情见 [Story Profile](../../story-profile/README.md)。
