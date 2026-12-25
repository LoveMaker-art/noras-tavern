# 架构决策索引

[返回文档入口](../README.md) · [源码地图](../REPOSITORY.md) · [运行边界](../product/README.md)

ADR 保留作出决策时的背景、备选项和取舍。当前适用范围同时查看正文状态及后续取代关系；已被取代的原文继续留作追溯。

| 决策 | 状态与阅读提示 |
| --- | --- |
| [ADR 0001: Store World Identity With The Chat](0001-store-world-identity-with-chat.md) | 已由 [0007](0007-make-world-manifest-authoritative.md) 取代；仓内魔改引擎已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 归档。 |
| [ADR 0002: Single Node Runtime](0002-single-node-runtime.md) | 仓内魔改引擎承载决定已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 取代；Python 仅作确定性生命周期工具边界仍适用。 |
| [ADR 0003: Isolate The ST Compatibility Boundary](0003-isolate-st-compatibility.md) | 仓内魔改前端兼容层已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 退役归档（`archive/v2-modded-tavern-final`）。 |
| [ADR 0004: Split Nora UI Workflows Into Deep Modules](0004-split-nora-ui-workflows.md) | `nora-ui` 已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 退役归档（`archive/v2-modded-tavern-final`）。 |
| [ADR 0005: Separate Product Brand from Compatibility Identity](0005-separate-product-brand-from-compatibility-identity.md) | 仓内魔改外壳实现已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 取代；品牌与兼容身份分离原则留作追溯。 |
| [ADR 0006: Own Core Startup and Use Immutable Critical Assets](0006-own-core-startup-and-use-immutable-critical-assets.md) | 魔改前端预算已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 归档；核心启动归属与不可变资产原则继续适用。 |
| [ADR 0007: Make The World Manifest Authoritative](0007-make-world-manifest-authoritative.md) | 取代 0001 的世界身份权威存储选择；仓内魔改引擎实现已由 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md) 归档。 |
| [ADR 0008: Separate World Readiness From Capability Readiness](0008-separate-world-readiness-from-capabilities.md) | v2.x 魔改引擎归档参考，见 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [ADR 0009: Use Atomic JSON Manifests With An In-Memory Index](0009-use-json-manifests-with-an-in-memory-index.md) | v2.x 魔改引擎归档参考，见 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [ADR 0010: Create Blank Worlds Through World Core](0010-create-blank-worlds-through-world-core.md) | v2.x 魔改引擎归档参考，见 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [ADR 0011: Preserve Python story identities in a World-owned cast](0011-world-owned-cast-for-python-data.md) | v2.x 魔改引擎归档参考，见 [0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [ADR 0012: Separate Runtime Ownership from Process Instance Identity](0012-separate-runtime-ownership-from-process-instance.md) | 核心进程身份与实际归属；恢复适用正文，保留原修订来源。 |
| [ADR 0013: Snapshot Replaceable Code at Maintenance](0013-snapshot-replaceable-code-at-maintenance.md) | 核心程序替换、快照与数据保护；历史事务按其协议阅读。 |
| [ADR 0014: Repair Derived Operational State Instead of Treating It as Authority](0014-repair-derived-operational-state.md) | 派生运行状态与权威数据分开；原时点实现缺口不冒充当前验收。 |
| [ADR 0015: 退役仓内魔改酒馆引擎并精简 3.0 核心发布流水线](0015-retire-modded-tavern-and-streamline-v3-release.md) | Accepted；剥离 v2.x 魔改引擎与 4 个旧扩展（归档于 `archive/v2-modded-tavern-final`），收敛云端核心发布并保留 `tavern-release/v2` 与 3.0 原版 ST 兼容迁移。 |
| [ADR 0016: 云端空白酒馆默认 API 同步预接与永久用户让权](0016-cloud-default-st-api-seeding-and-user-override.md) | Accepted；ClawNest 空白 ST 启动前同步预接 `providers.clawling`，老用户 100% 跳过，改配／删 Key 永久置 `userOverridden: true` 让权，克隆换 Key 原地防串线。 |
| [ADR 0017: Hermes 原生上下文瘦身、动态语感回声与无损人格升级](0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md) | Accepted；幂等收敛 Hermes `config.yaml`（关 3 编程纪律、禁 6 工具集与 57 内置技能、条件关 `holographic`）、注册零依赖 `nora-voice-echo` 与 SHA-256 白名单无损升级 `SOUL.md`/`greeting.md`。 |
| [ADR 0018: 基于零依赖小节级加权 BM25 插件的 SillyTavern 1.19.1 Wiki 自动检索与 AGENTS.md 零文件名解耦](0018-section-level-bm25-st-wiki-search-plugin.md) | Accepted；新增零依赖受管插件 `nora-st-wiki`（首轮直出 `st_wiki_search`，`mtime_ns` 热刷新 + 加权 BM25 + 俗称同义词 + `queries` 跨篇聚合 + 宽泛保底），彻底清除 `nora/AGENTS.md` 死文件名列表并收敛回 `<= 30` 行 / `<= 2,200` 字符。 |
| [ADR 0019: 原版 SillyTavern 一步原子制卡入库、零插件原生状态栏编译与导卡自动绑书](0019-atomic-st-card-authoring-and-worldbook-binding.md) | Accepted；新增 `st.card.create` 一步原子制卡与零插件 `<StatusData>` 原生状态栏编译（`<1,900` 字符三段局部正则 + `@D 0` `depth_prompt`），修复 `st.character.import` 按 ST `1.19.1` `convertCharacterBook` 1:1 自动提取与防撞名真绑主世界书，并在 `nora-cardforge` 实施轻重分流。 |
| [ADR 0020: 跨重启持久恢复身份契约、3.0 独立更新事务状态机与单一真源发布渠道解析](0020-cross-restart-recovery-identity-and-v3-updater-state-machine.md) | Accepted；区分同进程 `st_dev` 防竞态与跨重启一致单射 `device_map + st_ino + SHA-256` 持久身份；落地 2.x 历史已落地失败事务 6 重全量核验归档、3.0 `vanilla-st` `schema: 2` 独立状态机与 `recover_vanilla_st`、声明式 `SwapItem`、1.x→2.0 退场后置逆序回滚及单一真源 `release_channel.py` 4 级解析契约。 |
| [ADR 0021: 重活后台受控异步交办、全仓 ST 内置设置强类型水合与平台边界收口](0021-background-heavy-delegation-and-typed-st-settings.md) | Accepted；放开受控单层 Hermes `delegation`（`max_spawn_depth: 1`、`inherit_mcp_toolsets: true`）、禁用云端必崩 `browser` 并受管维护 `HERMES_HOME/.ignore`；集中实现 7 个 ST `1.19.1` 内置配置工具默认值内存水合、强类型 Schema 与 `NORA_*_UNKNOWN_KEYS` 未知键硬拦；收敛 `st.card.create` 纯创作参数面并新增占位头像 `avatarStatus` 自解释；确立平台默认线路换模型方案 A 与 Milo 首次提及入口定语。 |
| [ADR 0022: 原版 ST 1.19.1 出厂底座全量对齐、st-mcp 12 域源码对账与三层技能彻底去补丁](0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md) | Accepted；由 `vanilla_st_template.py` 直接解析锁定 ST `1.19.1` `default/content/index.json` 幂等补种全部 16 类 165 个非演示官方资产并补全 12 块默认 `oai_settings.prompts`；1:1 对账修复 `st-mcp` 12 域只读水合、无损预设/主题派生、`quickReplyV2.characterConfigs`、全工具 `resolveCharacterAvatar`、改名级联、导出闭环与 `st.card.create` 专属 `userPersona` 并落地真实 ST `1.19.1` 空白集成门禁；`nora/` 彻底回归三层正交架构（零台词剧本、零手抄 UI 教程、`<= 400` 字前后台派单切分）并清场 `1.x`/`2.0` 退役文档。 |
| [ADR 0023: 通用无损体积折叠、五载体一步导玩快照、免明文副 API、一步预设手术与程序级安全铁闸](0023-lossless-bounded-folding-and-one-call-play-snapshot.md) | Accepted；在 `nora-mcp/src/st/bounded-fold.ts` 落地脱敏无损键保留与 `<= 12,000` 字符递归体积折叠、线性去 CSS/HTML 可见文本提取（`visibleText`/`uiKind`/`externalUrls`）、安全内存 `jsonPath` 点读与 `st.character.list` 并发元数据水合；升级世界书/聊天 `runtimeMeta`/预设 L1-L2 透视并新增 `st.play.snapshot`；宿主代码安全铁闸与工具数条款已由 [0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 取代。 |
| [ADR 0024: 诺拉五模块自底向上重构与边车被动刷新提示条](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) | Accepted；移除 `nora-st-wiki` 全部宿主拦截中间件与 `st-mcp` 强制 `CONFIRMATION_REQUIRED`；100% 物理清除全系统 1.x 代码与工具，将 `st-mcp` 收敛为 53 正交自描述工具（首句 `<= 80` 字、12 工具内联签名、参数 `.describe()`、`suggestedAction` 与 `{ before, after }` 差异回执）并落地边车切回被动刷新胶囊（`/__nora_edge/rev` + `#nora-edge-reload-pill`）；独立升格 `nora/st-kb/` 19 篇纯事实百科（L1 脚标 + L2 `doc`/`section` 展开；[0025](0025-builtin-petals-preset-and-center-chat-seeding.md) 扩至 20 篇），技能 7 砍至 4 正交并禁用 `clawchat-liveware`/`clawchat-set-greeting`，`nora/AGENTS.md` 收敛至 `<= 1,500B`（现为 15 行）并确立四大永久架构契约门禁。 |
| [ADR 0025: 首屏加载松绑、花瓣预设 v7 内置与常规新卡第 0 楼首页直达](0025-builtin-petals-preset-and-center-chat-seeding.md) | Accepted；`st-edge-proxy.mjs` 将 `SEED_STATIC` 严格后置至 `#preloader` 隐藏满 `2000ms` 且跳过已缓存项、启动后台预热 `/lib.js` 并更新 4s/8s 提亮三语「开启魔法」提示；预装第 3 个受保护基线扩展 `Advanced Preset v1.13.0`（MIT）+ `花瓣预设 Petals v7.13.0`（CC0 1.0），空白新机默认激活 `AP · Petals Preset`（`deepseek-tool` + `assumeToolSupport: true`，保留 `Default.json`，老实例升级零覆盖）；`st-mcp` 对现写卡与无 `tavern_helper` 脚本常规卡自动建第 0 楼含完整 `swipes` 初始存档直达首页正中央（重脚本卡严格跳过保 `CHAT_CREATED`）；新增第 20 篇深度百科 `20-advanced-preset-and-petals.md`、`SOUL.md` 人格优先协同及遥测默认预设去噪。 |

<a id="core-scope"></a>
## 核心适用范围与来源

0012～0014 于 2026-11-10 从原修订 `09b9895` 恢复：桌面源码迁出不取消核心进程归属、程序替换与派生状态规则。当前产品及 [维护合同](../core-maintenance.md) 优先；正文中的旧时点实现缺口不等于本轮新验收。三份 ADR 共同使用本说明，不在各文件重复维护来源段落。
