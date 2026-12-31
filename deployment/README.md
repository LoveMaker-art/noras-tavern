# 核心部署、运行边车与脚本状态清册（`deployment/`）

本目录维护核心首装、升级与 1.x→3.0 迁移、原版 ST 边车代理／默认 API／遥测、受管上下文写入及 Hermes 上下文瘦身。受管内容边界见 [Nora 运行边界](../docs/product/nora.md#managed-content)，仓库结构见 [仓库地图](../docs/REPOSITORY.md)，共享外部执行输入见 [维护合同](../docs/core-maintenance.md)。

> 请始终编辑本目录作者源码，不要修改已安装实例、解包缓存或 `ops/` 生成投影；标注为「1.x 升级兼容 / 历史待清理」的脚本暂不删除，以免影响存量升级链路或兼容测试。

## 受管上下文核心写入方

| 写入对象 | 实现入口 | 关键不变量 |
| --- | --- | --- |
| `AGENTS.md` | `shared/managed_context.py::install_agents` | 拒绝空文档／旧片段；变化前原子写 `.bak` |
| `SOUL.md` / `greeting.md` | `shared/managed_context.py::prepare_soul`、`prepare_greeting` | 规范化 SHA-256 精确命中已知官方稿或上游默认才备份升级；用户改 1 字即 100% 保留并落旁侧参考稿 |
| `config.yaml` 上下文瘦身、`.ignore` 隔离与官方技能锁 | `shared/hermes_context_hygiene.py::apply_hermes_context_hygiene` | 幂等关编程纪律、6 工具集（禁用云端必崩 `browser`，放行受控单层 `delegation` 且缺省补齐 `max_spawn_depth: 1`/`inherit_mcp_toolsets: true`）与 62 项无关/退役技能（含 `clawchat-liveware`、`clawchat-set-greeting` 与退役技能名，保留 4 个在役 Nora 技能与 `clawchat-core`），关闭 `memory.memory_enabled` 切断 `MEMORY.md` 后台自学习中毒同时保留 `memory.user_profile_enabled: true`（`USER.md`）与条件关 `holographic`（`facts==0`），注册 `nora-voice-echo` 与零中间件 `nora-st-wiki`（独立尊重 `plugins.disabled`），默认收敛 `web.backend: "exa"` 免密钥免费搜索环，幂等维护受管 `HERMES_HOME/.ignore` 12 项排除目录（含 `installs/` 与 `cardforge-projects/`，拒软链逃逸且保留用户行），并经 `.usage.json.lock` 原子将 4 个官方技能在 `skills/.usage.json` 置 `locked: true`（见 [ADR 0026](../docs/adr/0026-cross-plane-st-state-radar-and-graceful-gateway-drain.md)） |
| 双分区动态知识库 `st-kb/` | `install/first_install.py::install_st_kb`、`update/update.py::prepare_st_kb_swap` | 从 `ops/st-kb/` 整树同步操作百科 `*.md` 与多品类品鉴图鉴 `catalog/{taxonomy.yaml,cards,presets,plugins}` 至 `$HERMES_HOME/st-kb/`，并在 `update/recovery.py` 登记 `st-kb` 受管目标支持事务回滚（见 [ADR 0030](../docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md)） |
| 云端空白 ST 默认 API | `runtime/vanilla-st-default-api.mjs::ensureDefaultVanillaStApi` | 启动 ST 前同步预接 `providers.clawling`；老用户 100% 跳过，改配即永久 `userOverridden: true` |

## 脚本状态清册（按源码核对）

状态口径：**`v3.0 在役`**（现行 3.0 默认链路）／ **`1.x 升级兼容`**（服务老实例升级、退场或冻结兼容消费者）／ **`历史待清理`**（旧架构遗留，本轮仅明牌登记不删除）。

### `deployment/install/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `bootstrap.py` | v3.0 在役 | 远端首装引导与清单／SHA-256 校验入口 |
| `first_install.py` | v3.0 在役 | 核心首装事务（原版 ST、MCP、受管内容、Hermes 瘦身与插件） |
| `vanilla_st_template.py` | v3.0 在役 | 原版 ST `1.20.1` 软装模板：按 `default/content/index.json` 幂等补种全部 16 类 165 个非演示官方资产与完整标准目录、预装四基线扩展（含 `JS-Slash-Runner 4.13.2`、`ST-Prompt-Template`、`advanced-preset` 与载体 `AP · Petals Preset.json`，及 `nora-story-ledger` 诺拉剧情账本，空白默认激活并保留原版 `Default`，老实例升级自动按 `manifest.json` 原子刷新非 `.git` 预装基线扩展且尊重用户手动 `.git` 克隆、增量包缺失跳过与既有 `disabledExtensions`）、主题、`config.yaml` 安全契约（`privateAddressWhitelist.mode: "auto"` 升级去旧 `enabled` 且保留自定义 `allowedRanges`、`forwardedHeaders`、`uploads`、`sessionTimeout`）与 `power_user.custom_css_enabled` 落盘（拒软链且既有用户文件零覆写，见 [ADR 0022](../docs/adr/0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md)、[ADR 0025](../docs/adr/0025-builtin-petals-preset-and-center-chat-seeding.md)、[ADR 0027](../docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md) 与 [ADR 0028](../docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md)） |
| `install.sh` / `install.ps1` | v3.0 在役 | Linux/macOS 与 Windows PowerShell 首装入口脚本 |
| `templates/*.json` | v3.0 在役 | `vanilla-st-manifest.json`、默认 `settings.json` 与 `Nora Mobile Comfort` 主题模板 |

### `deployment/runtime/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `st-edge-proxy.mjs` | v3.0 在役 | 零改上游 ST 边车代理（`127.0.0.1:8000`、声明式单文件内容指纹 `<script type="importmap" id="nora-edge-importmap">` 与独立样式指纹映射 `<script type="application/json" id="nora-edge-ext-cssmap">` 为全部核心 ES Module、确定性 `/lib.js` 及按 `(size, mtimeMs)` 增量记忆化的第三方/基线扩展 `.js`/`.mjs`/`.css` 注入 10 位 SHA-256 `?v=<10hex>`（磁盘修改任意扩展脚本或样式免重启自动旋转）并同步对齐静态/动态 `modulepreload`、`<body>` 模块入口与动态 `<script type="module">` / `<link rel="stylesheet">`（及 `preload`+`style`）双层 DOM 归一化（拦截 `HTMLScriptElement.prototype.{src,type,setAttribute}`、`HTMLLinkElement.prototype.{href,rel,as,setAttribute}` 及 `Node.prototype.{appendChild,insertBefore}` 兜底，杜绝动态扩展脚本双模块实例分裂与跨版本样式陈旧缓存）；三层静态缓存统一以带指纹 URL 为真源：精确匹配 `?v=<10hex>` 返回 1 年 `immutable` + 强 ETag `304`、错配 10 位 hex 返回 `no-store`、非 10 位查询串保持原透传，无参裸请求维持核心代码/样式/语言包与 `/lib.js` `public, max-age=0, must-revalidate` + `304`、`/webfonts/*` 与 `/img/*` 7 天 `immutable`；指纹化首屏后置 SW 入口 `/__nora_edge/sw.<swCacheTag>.js`（保留 `/nora-edge-sw.js` 兼容别名）配合联合 SHA-256 指纹自动旋转命名空间、目录分层（核心 `scripts/*` 1MiB / 内置扩展 250KB / 12MiB 总预算熔断）带指纹键懒压缩种子灌包、`seedInFlight` 单飞锁、精确 `pathname + search` 隔离 `CacheStorage`、引擎放行守卫与全回源 `cache: "no-cache"`、`/lib.js` 启动预热、4s/8s「开启魔法」渐显提示、502 反馈页、`!authEnabled` 下浏览器本地估算 `POST /api/tokenizers/openai/count` 与 `?exactTokenizer=1` 退回开关、三端零轮询切回刷新胶囊 `/__nora_edge/rev` + `#nora-edge-reload-pill`（含桌面 `pointerenter` 与分屏 `>=8s` 静默后 `pointerdown`）、`!authEnabled` 专属 `/__nora_edge/ledger/{context,notify,catchup,skip-history,state,config,rebuild}` 环回桥接（支持 `notify` 内存 `floorDigests` + `reconcileOnly` 秒级回档与 `context` `readOnly` 零写盘防剧透投影、强制同源 + `X-Nora-Ledger: 1` + `context/notify <=512KB`、其余写路由 `<=64KB` + `no-store`、禁入 SW 缓存与遥测、新生成流 `<1ms` 抢占中止后台整理）、串联默认 API 与遥测，见 [ADR 0024](../docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md)、[ADR 0025](../docs/adr/0025-builtin-petals-preset-and-center-chat-seeding.md) 与 [ADR 0028](../docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md)） |
| `nora-ledger/*.mjs` | v3.0 在役 | 零侵入诺拉剧情账本 v3 纯 Node ESM 服务端增量引擎（`index`/`core`/`cleaner`/`forest`/`model-router`/`store`，投影至 `ops/scripts/nora-ledger/`）：唯一真源 `<stateRoot>/nora-ledger/`（`0o600` 密钥、原子落盘、`rev` CAS 防旧协程覆写、`historyFloorOffset`、`mtimeMs` 懒同步、禁入发布包）、零黑名单 5 阶段重前端去噪（Base64 媒体止爆、无深度窗口静态 `promptOnly` 正则同源预洗与正文保护闸、7+ 方言思考链双侧非对称清洗、单章跨楼重复键值状态面板增量去重与单次剧情块保真、AI 末尾未选行动菜单修剪）、8 轮 `L1` / 6 章 `L2` 滚动有界收敛与 `L2` 归档尾部 2 章细纲无断崖衔接、逐楼 SHA-256 指纹回退防剧透与分支零 LLM 克隆继承、三档模型路由与 `429 Retry-After` 有界退避（前台 `<1ms` 抢占即停）、全局单并发队列（`maxGlobalConcurrency = 1`、最新活跃优先）与方案 A+ 渐进老档追赶（发消息单轮最多追 2 章 + 显式 `catchup` / `skipHistory`）、9 态精准进度（含三平面在役记忆冲突 `auto_yielded` 自动避让）与 `前情收束场景（至第 X 楼）` 正名、零 `setInterval` 定时器（[ADR 0028](../docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md)） |
| `vanilla-st-default-api.mjs` | v3.0 在役 | ClawNest 云端空白 ST 默认 API 引导、克隆 Key 轮换与永久让权（[ADR 0016](../docs/adr/0016-cloud-default-st-api-seeding-and-user-override.md)） |
| `st-telemetry.mjs` | v3.0 在役 | `tavern-telemetry/1` 零正文纯数字匿名留存遥测、主机指纹绑定 UUID 与默认预设分桶去噪（排除官方种子、`Default.json` 与 `AP · Petals Preset.json`） |
| `nora-instance.py` | v3.0 在役 | 实例统一生命周期 CLI（`status`/`start`/`stop`/`startup`/`recover-existing`） |
| `install-hermes-skills.py` | v3.0 在役 | 4 个在役受管技能同步准备器（安全退休 `tavern-ops` / `nora-skill-library` / `tavern-updater` 等旧技能目录） |
| `nora-tavern-update-check.py` | v3.0 在役 | 核心更新版本检查与提示脚本 |
| `nora-tavern-card-send.py` | v3.0 在役 | ClawChat 卡片通知与 Liveware 应用入口投递助手 |
| `nora-tavern-update-check.sh` | 1.x 升级兼容 | 调用 `nora-tavern-update-check.py` 的旧 Shell 包装 |
| `profile_memory.py` | 1.x 升级兼容 | Story Profile 结构化偏好投影脚本（Wave 2 留存） |
| `bringup-native.sh` / `provision.sh` / `runtime.sh` | 1.x 升级兼容 | 存量 1.x（`8799`）主机恢复、首配与启动 Shell 入口；3.0 已统一由 `nora-instance.py` 承接 |

### `deployment/shared/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `managed_context.py` | v3.0 在役 | `AGENTS.md` 全文托管、`SOUL.md`／`greeting.md` 无损升级与 `.bak` 事务 |
| `hermes_context_hygiene.py` | v3.0 在役 | Hermes `config.yaml` 幂等上下文瘦身、受控单层 `delegation` 放行与 `browser` 禁用、`HERMES_HOME/.ignore` 12 目录搜索隔离、官方 4 技能 `skills/.usage.json` 防篡改锁、`nora-voice-echo`／`nora-st-wiki` 注册与默认免密钥 `exa` 免费搜索环收敛（[ADR 0017](../docs/adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)、[ADR 0018](../docs/adr/0018-section-level-bm25-st-wiki-search-plugin.md)、[ADR 0021](../docs/adr/0021-background-heavy-delegation-and-typed-st-settings.md)、[ADR 0026](../docs/adr/0026-cross-plane-st-state-radar-and-graceful-gateway-drain.md)） |
| `nora_system.py` | v3.0 在役 | 实例配置、MCP、插件与受管内容编排及健康核验 |
| `liveware_integration.py` / `liveware_notice.py` | v3.0 在役 | 单一私有 `SillyTavern` Liveware 注册、核验与通知构造 |
| `service_manager.py` / `runtime_process.py` | v3.0 在役 | `supervisord`/本机服务启停、进程身份与文件锁 |
| `mcp_probe.mjs` | v3.0 在役 | `st-mcp` 3.0 `nora.status` stdio 握手与原版 ST 绑定健康探针 |
| `hermes_model_config.py` / `hermes_model_probe.py` / `hermes_model_state.py` / `model_config.py` | v3.0 在役 | 诺拉主模型交互配置、连通性探活与安全写盘 |
| `clawchat_greeting_patch.py` / `clawchat-greeting-order.patch` | 1.x 升级兼容 | 存量旧版 ClawChat 问候排序补丁检测与上游恢复 |
| `nora_profile.py` | 1.x 升级兼容 | 旧版 Nora Profile 读写与兼容配置迁移 |
| `services.py` | 1.x 升级兼容 | 托管 Hermes 网关控制（投影为 `ops/installer/launcher_services.py`，保留兼容消费者） |

### `deployment/update/`

| 文件 | 状态 | 职责说明 |
| --- | --- | --- |
| `update.py` | v3.0 在役 | 核心就地更新、1.x→3.0 单进程替换、60s 健康复验、自动回滚与异进程组 `SIGUSR1` 排空平滑重启主执行器（[ADR 0026](../docs/adr/0026-cross-plane-st-state-radar-and-graceful-gateway-drain.md)） |
| `vanilla_st_migration.py` | v3.0 在役 | 1.x `tavern-state/native` 只读迁入原版 ST、`archive-legacy-state` 与 `cleanup-legacy-runtime` |
| `bootstrap.py` / `bundle.py` / `install.sh` / `task.py` / `task_backend.py` / `recovery.py` | v3.0 在役 | 独立核心更新引导、解包校验、独立任务队列与失败恢复事务 |
| `releases.js` / `system-update.js` | 1.x 升级兼容 | 存量核心版本选择策略与历史 schema-1 更新证据读取（服务冻结 2.1.1/2.2.8 消费者合同） |
| `prepare-state.mjs` / `python-state.mjs` / `python-assets.mjs` / `python-import-plan.mjs` / `python-lore.mjs` / `python_model.py` | 1.x 升级兼容 | 早期 Python 版酒馆数据离线迁入转换与旧模型配置读取 |
| `verify-worlds.mjs` | 历史待清理 | 针对已退役 `World Core` 清单的世界完整性核验脚本（暂留供存量增量更新兼容用例） |
