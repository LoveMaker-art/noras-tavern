# ADR 0025: 首屏加载松绑、花瓣预设 v7 内置与常规新卡第 0 楼首页直达

日期：2026-12-24
状态：Accepted（补充 [ADR 0022](0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md) 的空白基线预装资产与默认预设条款，并补充 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 的 `nora/st-kb/` 20 篇百科与技能协同边界）

## 背景

基于纯外部真实遥测与真机抓包对账，v3.0.0-beta.19 在新用户首次进馆、开箱对话质感与新卡直达路径上暴露了四处结构性瓶颈：

1. **首屏慢网带宽争抢与提示词模糊**：`st-edge-proxy.mjs` 在 `window.load + 300ms`（首屏遮罩 `#preloader` 尚未消失时）过早发送 `SEED_STATIC` 并发下载 `1.32 MB` 压缩种子包，且容器首次请求 `/lib.js` 才临时触发同步压缩；加载页第 2 行提示延至 `12s` 才以 `0.5` 低透明度出现且措辞隐晦。
2. **出厂裸 `Default` 预设体验干瘪且遥测假报 100%**：云端新机出厂维持 0 张内置角色卡（已剔除上游英文演示卡，需先导入或由诺拉现写角色卡后开玩）；原版 ST 默认 `Default.json` 仅含极短英文主提示词与 `300` Token 上限，新人导卡/现写卡后零调校直接对话体验薄弱；同时 `st-telemetry.mjs` 未剔除官方出厂种子预设文件，导致遥测无法真实区分玩家是否导入自有预设。
3. **新卡入库后藏于右上角名片抽屉**：原版 ST `1.19.1` 首页正中央「最近聊天（Recent Chats）」仅显示已有 `.jsonl` 存档的角色，导致刚导入或现写的新卡在首页不可见，新手误以为导卡失败或直接在首页输入框误创空白 `Assistant` 系统卡。
4. **花瓣高级预设配置合并风险与人格边界**：`Advanced Preset` 运行期采用 `configurationDefaults ⊕ layer(ref) ⊕ active.diff` 稀疏合并，直写 `diff.modules` 切换互斥项若漏置旧键为 `false` 会引发双 `true` 冲突；且对客引导必须严格隔离底层技术术语，服从 `SOUL.md` 温软主理人人格。

## 决策

在零修改官方 SillyTavern `1.19.1` 源码、严格维持 `st-mcp` 精确 53 正交工具与 `nora/AGENTS.md <= 1,500` UTF-8 字节的前提下，确立以下长期架构约束：

1. **首屏克制加速与零带宽争抢（`st-edge-proxy.mjs`）**：
   - 保持 `<head>` 现有预加载规模与第三方扩展 `max-age=60, stale-while-revalidate=600` + `ETag` 安全缓存策略不变（严禁塞入百模块 `modulepreload`、强锁长缓存或发送 `Clear-Site-Data`）；
   - `window.load + 300ms` 仅幂等注册 `1.1 KB` `/nora-edge-sw.js` 而不发 `SEED_STATIC`；`SEED_STATIC` 全量灌包严格后置至 `#preloader` 隐藏（`done === true`）满 `2000ms` 后触发，且 `seedStaticCache()` 跳过 `CacheStorage` 已存在条目；
   - 上游 `waitForUpstreamReady()` 成功后立即后台异步预热 `/lib.js` 内存压缩缓存（失败静默降级不阻塞启动）；
   - 两段渐显提示调整为 `4000ms` / `8000ms`，第 2 行提亮至 `rgba(255,255,255,0.82)` 并采用三语「开启魔法」清晰文案。
2. **第 3 个预装基线扩展 `Advanced Preset` + 内置 `花瓣预设 Petals v7`（空白默认激活、老用户零覆盖）**：
   - 收录 `app/native-extensions/advanced-preset/`（`Advanced Preset v1.13.0` MIT + 内置 `Petals v7.13.0` CC0 1.0，仅含运行制品并设 `auto_update: false`），登记入 `vanilla-st-manifest.json`、发布清单、首装/恢复事务及 `st-mcp` `RESERVED_EXTENSION_NAMES` 防卸载保护；
   - 全新空白实例预置载体 `OpenAI Settings/AP · Petals Preset.json`、默认激活 `oai_settings.preset_settings_openai = "AP · Petals Preset"` 与 `extension_settings.advancedPreset.presets.petals.active`（`deepseek-tool` + `diff.connection.assumeToolSupport: true`，流式直通平台默认 `custom` 线路），同时保留原版 `Default.json` 可随时切回；
   - **存量老实例升级红线**：已存在 `settings.json` 的存量实例升级仅增量补齐扩展与缺失载体文件，对既有 `preset_settings_openai`、自定义预设与采样参数保持 **0 覆盖**。
3. **确定性第 0 楼初始存档播种分流（`st-mcp`）**：
   - `st.card.create`、`st.character.import` 与 `st.character.manage(create)` 在目标角色尚无任何 `.jsonl` 存档且**不含 `tavern_helper` 脚本**时，自动写入官方格式第 0 楼初始存档（完整保留 `first_mes` 及全部 `alternate_greetings` 对应的 `swipes` / `swipe_info`）并绑定角色 `chat` 指针，使其直接出现在酒馆欢迎首页正中央「最近聊天」第一条；
   - 对含 `tavern_helper` 脚本的复杂角色卡或已有 `.jsonl` 历史存档的角色**严格跳过预建存档**，100% 保护首次网页点开触发 `event_types.CHAT_CREATED` 初始化脚本变量的原生生命周期与既有聊天记录。
4. **第 20 篇深度百科、`SOUL.md` 人格防火墙与遥测默认预设去噪**：
   - 新增顶层纯事实专篇 `nora/st-kb/20-advanced-preset-and-petals.md`（总计 20 篇编号百科 + `README.md` = 21 文件，Gate 4 固化），完整沉淀 7 层底层机制与**四大互斥组（`mode` / `main-style` / `pacing` / `narrative`）显式置 `false` 硬规则**，同步扩展 `nora-st-wiki` 同义词表与 `18`/`19` 篇交叉指路；
   - `tavern/SKILL.md` 补齐中文「还没卡 / `.json` 预设」触发词、常规卡 2 句温软交房零客服尾巴、双状态栏纯视觉轻问、换酒馆 API 幕后静默对齐花瓣档位；`nora-cardforge/SKILL.md` 日常第一步不再例行追问轻量状态栏，仅玩家主动要求专属数值面板时编译 `<StatusData>` 并顺手关闭花瓣 `status-bar`；
   - `st-telemetry.mjs` `scanAssetBuckets()` 统计 `preset_bucket` 时排除上游 `default/content/index.json` 官方种子预设、`Default.json` 与 `AP · Petals Preset.json`，保持 `tavern-telemetry/1` Schema 不变。

## 备选方案

1. **在边车篡改原版 ST 前端首页渲染逻辑以直接展示 0 存档角色**：违背零魔改官方 ST `1.19.1` 前端源码与不侵入渲染层的核心红线，且存在上游升级脆性；通过按 `tavernHelperScriptCount === 0` 写入标准官方第 0 楼 `.jsonl` 存档，零改前端即自然直达首页正中央。
2. **仅预装 `Advanced Preset` 扩展但不默认激活 `AP · Petals Preset`**：新用户在 0 张内置角色卡空馆导卡或现写角色卡开玩时仍面临裸 `Default` 干瘪体验且不会主动在深层面板切换预设；空白实例默认激活 + 保留 `Default` 可切回 + 老用户 0 覆盖兼顾了新手导卡/写卡即享花瓣质感与老手零打扰。
3. **在 `st-edge-proxy.mjs` 强锁第三方扩展 24h 缓存或发 `Clear-Site-Data`**：极易导致社区扩展更新后陈旧脚本粘滞与误伤登录态，明确否决；仅移除首屏期间自造的 `1.32 MB` `sw-seed` 带宽争抢并预热 `/lib.js`。

## 后果

- **收益**：首屏关键路径减少 `~1.32 MB` 并发竞争并消除新容器 `/lib.js` 冷压抖动，慢网 4s/8s 清晰提示开启魔法；云端出厂保持 0 张内置角色卡（已剔除上游英文演示卡，需先导入或由诺拉现写角色卡后开玩），新用户导入或现写角色卡后即享花瓣流式顶部状态栏、润色正文与底部可点行动卡片，常规新卡与现写卡直接摆上酒馆首页正中央；老用户升级零覆盖；遥测真实反映自有预设导入率。
- **代价与约束**：仓库与发布包新增 `app/native-extensions/advanced-preset/` 运行制品与 `ops/st-kb/20-advanced-preset-and-petals.md`；含 `tavern_helper` 脚本的复杂卡刻意不预建存档，交房需自然提示在右上角名片抽屉首次点开；通过 `st.extension.manage` 调整花瓣互斥模块时必须严格按第 20 篇百科显式置同组旧键为 `false`。
- **验证方式**：`tests/core/st-edge-proxy.test.mjs`、`tests/core/st-telemetry.test.mjs`、部署模板/首装/升级/迁移 Python 单测、`nora-mcp` 单测与真实 ST `1.19.1` 空白集成测试、`tests/core/nora-vanilla-st-skill.test.mjs`（Gate 1~4）、`tests/deployment/test_nora_st_wiki.py` 及合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
