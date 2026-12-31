# ADR 0031: 插件真实载体 SSOT（MVU 酒馆助手全局脚本与分支真值）及诺拉剧情账本在役记忆三平面自动避让

日期：2026-12-31
状态：Accepted（补充修正 [ADR 0028](0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 冲突检测与状态机，以及 [ADR 0029](0029-curated-chinese-card-radar-and-deep-card-preflight.md) / [ADR 0030](0030-dynamic-frontmatter-kb-and-progressive-catalog.md) 的 `MagVarUpdate` 真实载体探测与安装契约；维持 `st-mcp` 精确 55 工具、首句 `<= 80` 字、4 个平铺技能、`nora/AGENTS.md` 15 行 `<= 1,500B` 与官方 SillyTavern `1.20.1` 零魔改源码不变）

## 背景

发版前对全链路与 15 款社区头部记忆/变量插件源码逐行对账后，确认存在三处阻塞正式发版的真实链路缺陷：

1. **老玩家已有在役记忆插件/脚本与默认开启的 `nora-story-ledger` 满 18 轮（约 36 楼）后真打架**：[ADR 0028](0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 下的 `nora-story-ledger` 默认 `enabled: true` 且位于 `generate_interceptor` `loading_order: 50`，此前仅只读检测原版内置 `Summarize` 并亮黄字提示，不会自动避让，对社区在役第三方记忆扩展与 `TavernHelper` 记忆脚本完全无感知；双记忆并行会造成双倍总结扣费、上下文重复注入以及前置幽灵窗口截断后置记忆扩展的历史视野。反之，若全局改为默认关闭，不自装第三方记忆插件的核心普通玩家将失去开箱长记忆保护。
2. **MVU（`MagVarUpdate`）载体错配导致一键装插件 100% 报错、已装老玩家被误判未就绪**：上游 `MagicalAstrogy/MagVarUpdate` 官方运行载体是 `JS-Slash-Runner 4.13.2`（酒馆助手）的全局脚本（`import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';`），而非带 `manifest.json` 的 ST 第三方扩展。此前 `st.card.preflight` 与 `installExtension` 均将其硬编码为 `third-party/MagVarUpdate` 走 Git 扩展安装，100% 触发 `NORA_EXTENSION_INVALID_MANIFEST`；同时 `nora-st-wiki` 的 `_probe_local_mvu_ready` 未探测 `extension_settings.tavern_helper` 全局脚本，还将 ST `1.20.1` 用户扩展真实目录 `default-user/extensions/<folder>/manifest.json` 误写为 `extensions/third-party/<folder>/manifest.json`。
3. **图鉴扩展默认分支缺失 `manifest.json`**：`NE-Memory` 上游默认 `main` 分支无 `manifest.json`，扩展清单位于 `test` 分支，未传分支直接安装必败。

## 决策

坚持**单一元数据真源（SSOT，零硬编码第二份第三方插件名单）、零新增 `st-mcp` 工具（精确保持 55 工具）、零修改官方 SillyTavern `1.20.1` 源码、零轮询定时器与零修改 `chat.jsonl`**，确立以下两项跨模块长期契约：

1. **插件真实载体与分支元数据 SSOT（`nora/st-kb/catalog/plugins/*.md`）与 MVU 全局脚本闭环**：
   - 在 `nora/st-kb/catalog/taxonomy.yaml` 声明 `runtimeCarriers`（`st_extension` / `tavern_helper_script`），在全部 15 份 `nora/st-kb/catalog/plugins/*.md` Frontmatter 声明 `runtimeCarrier`，按需补充 `scriptBundleUrl`（`magvarupdate.md`）与 `gitBranch`（`ne-memory.md` 为 `"test"`）。
   - `nora/plugins/nora-st-wiki/__init__.py`（纯 Python 标准库）、`nora-mcp/src/st/plugin-catalog.ts`（TypeScript）与 `deployment/runtime/nora-ledger/core.mjs`（纯 Node ESM）三端同源按 `$HERMES_HOME/st-kb/catalog/plugins` → `<root>/ops/st-kb/catalog/plugins` → `<root>/nora/st-kb/catalog/plugins` 顺序读取磁盘真源（拒软链、按 `(mtimeMs, size)` 轻量缓存）。
   - **三路真实 MVU 探测**：`nora-st-wiki` 与 `st.card.preflight` 同源识别 ① `extension_settings.tavern_helper.script.scripts` 启用态全局 MVU 脚本（严格校验 `JS-Slash-Runner` 未禁用、`script.enabled.global !== false`、父 `folder` 未禁用且脚本启用，修正 `collectTavernHelperNodes` 父文件夹禁用传播）、② 角色卡自带启用态 MVU `bundle.js` 脚本、③ ST `1.20.1` 真实用户扩展目录 `default-user/extensions/MagVarUpdate/manifest.json`（兼容回退 `extensions/third-party/MagVarUpdate/manifest.json`）。
   - **全局脚本 `upsert` 与图鉴驱动安装分流**：在 `st.extension.manage(action="settings_update", extensionKey="tavern_helper")` 的 `scriptPatch` 子项支持 `upsert`/`content`/`info`，按 `JS-Slash-Runner 4.13.2` 上游 `NS` 结构幂等原地更新或新建合规全局脚本节点并保留全部既有设置与写前快照；同时在 `install`/`set_enabled`/`uninstall` 纵深分流——对 `runtimeCarrier: "tavern_helper_script"` 零 `git clone` 直接操作全局脚本平面（`install` 仍默认 `enabled: false` 保守一致），对声明了 `gitBranch` 的 `st_extension` 未显式传 `branch` 时自动采用图鉴 `gitBranch`。
2. **诺拉剧情账本在役重叠记忆三平面检测、`auto_yielded` 四态自动避让与单卡接管（`nora-story-ledger v1.0.6`）**：
   - `deployment/runtime/nora-ledger/` 与 `nora-mcp/src/st/{ledger-plane,play-snapshot}.ts` 同源读取图鉴中 `compat` 属重叠记忆类（`ledger_overlap_choose_one` / `redundant_or_conflict` / `needs_server_plugin_unsupported`，严格排除 `preinstalled_or_compatible` 的 `MagVarUpdate`）的插件条目，实时检测三大在役平面：① 原版内置 `Summarize` 开启；② `default-user/extensions/<folder>/manifest.json`（兼容 `extensions/third-party/<folder>/manifest.json`）已安装且未禁用、匹配重叠图鉴条目且 `extension_settings` 顶层未显式置 `enabled === false` / `is_enabled === false`；③ `JS-Slash-Runner` 未禁用时，已启用全局 `tavern_helper` 脚本或已入 `script.enabled.characters` 白名单的当前角色卡脚本匹配重叠图鉴条目。**严禁**凭角色卡世界书静态残留条目（如未装启用插件的 `TavernDB-ACU-*` 死残留）误触发避让。
   - **精确四分支状态机**：在 `store.mjs` 提供三态单卡覆盖查询 `getCharacterOverride(config, characterId): boolean | null`（`null` 表示未显式设置）：
     - `!config.enabled || explicitOverride === false` → `phase: "disabled"`, `autoYielded: false`；
     - `config.enabled && explicitOverride === null && memoryConflict.conflict` → `phase: "auto_yielded"`, `autoYielded: true`：`/context` 返回 `{ ok: true, enabled: false, apply: false, autoYielded: true, memoryConflict, trimBeforeFloor: 0, prompt: "" }`（0 裁剪、0 注入），`/notify` 与后台工人返回 `action: "auto_yielded"`（0 入队、0 LLM 请求），`catchup`/`rebuild` 返回清晰 `auto_yielded` 提示不偷跑后台扣费；`getState`、`st.ledger.read` 与 `st.play.snapshot`（`ledgerSummary`）统一透出 `phase: "auto_yielded"`、`autoYielded: true` 与 `memoryConflict: { conflict, autoYielded, sources, detail }`，同时保留 `nativeSummarizeConflict` / `nativeSummarizeConflictDetail` 向下兼容字段；
     - `config.enabled && explicitOverride === true` → `autoYielded: false`，对该卡正常运行并保留 `memoryConflict.conflict: true` 供面板 `warnBox` 展示温和共存提示，未手动覆盖的其他角色卡继续保持 `auto_yielded`；
     - `config.enabled && !memoryConflict.conflict` → `autoYielded: false`，100% 默认开启正常运行；禁用或卸载第三方记忆插件后所有未手关角色卡自动恢复默认开启。
   - **前端面板同步（`v1.0.6`）**：将 `app/native-extensions/nora-story-ledger/manifest.json` 升版至 `"1.0.6"`（由 `vanilla_st_template.py` 在存量升级时自动刷新前端）；在 `auto_yielded` 下将「对当前这张卡生效」复选框置为未勾选（勾选即提交 `{ characterOverrides: { [characterId]: { enabled: true } } }` 一步接管），隐藏追赶/跳过旧历史按钮，并在状态区清晰点明冲突插件名而不重复刷第二条同义黄色警告框。

## 备选方案

1. **将 `nora-story-ledger` 全局默认改为 `enabled: false`**：直接导致不自装第三方记忆插件的核心普通玩家失去开箱长记忆保护并破坏既有默认契约，明确放弃。
2. **扫描所有第三方扩展的 `generate_interceptor` 字段自动避让**：基线扩展 `advanced-preset` 等非记忆格式化扩展同样声明 `generate_interceptor`，盲扫会造成大面积误杀，必须锚定图鉴记忆分类真源。
3. **凭角色卡世界书残留 `TavernDB-ACU-*` 条目触发避让**：社区分享卡常残留作者未清净的世界书死条目，本机并未安装启用对应插件，误避让会让普通玩家完全无记忆可用，故严格只检测本机在役运行态。
4. **在 JS/TS/Python 三端各自硬编码 14 款第三方记忆插件名单**：违背单一真源原则且极易漂移，统一由磁盘 `st-kb/catalog/plugins/*.md` 驱动。

## 后果

- **收益**：纯净环境与仅配 `MagVarUpdate` 的玩家继续 100% 享受默认开箱长记忆护航；老玩家自装启用第三方记忆插件或原版总结时 0 裁剪、0 双倍扣费、0 上下文冲突，并可随时按单卡一键接管或关闭第三方插件后自动恢复；MVU 依赖卡体检零误报且毫秒级一步落盘合规全局脚本，`NE-Memory` 自动命中 `test` 分支，彻底消除 `NORA_EXTENSION_INVALID_MANIFEST`。
- **代价与约束**：`nora-ledger`（Node ESM）与 `nora-mcp`（TypeScript）均需维护与 `st-kb/catalog/plugins/*.md` 对齐的只读 Frontmatter 解析与 `(mtimeMs, size)` 缓存逻辑，并在新增社区记忆插件入库时维持 Frontmatter `compat`/`runtimeCarrier`/`repoUrl`/`aliases` 准确性。
- **验证方式**：`node tooling/run.mjs python3 -m unittest tests/deployment/test_nora_st_wiki.py`、`npm --prefix nora-mcp run build && npm --prefix nora-mcp test`、`node --test tests/core/nora-story-ledger.test.mjs tests/core/nora-vanilla-st-skill.test.mjs tests/core/docs.test.mjs` 与合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
