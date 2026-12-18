# ADR 0019: 原版 SillyTavern 一步原子制卡入库、零插件原生状态栏编译与导卡自动绑书

日期：2026-12-18
状态：Accepted

## 背景

云端与本机 3.0 精装底座全面收敛为零魔改官方原版 SillyTavern `1.19.1` 后，真实会话实测暴露出日常写卡与导卡链路的三项结构性瓶颈：

1. **多步终端脚手架接力导致单次写卡耗时 92～143 秒并撞 120 秒网关超时**：旧 `nora-cardforge` 流程要求模型在日常新建卡时依次调用 `terminal(init)` → `write_file(card.md)` → `terminal(build)` → `terminal(prepare-import)` → `read_file(handoff.json)` → `st.character.import` → `st.character.inspect` 并手工补建世界书与局部正则（18～24 次串行模型请求）；其中 `init` 预建空白文件还会触发未读文件拒写锁，单次重写即白耗数十秒。
2. **缺少零插件轻量状态栏一等能力**：原版 ST `1.19.1` 精装基线预装 `JS-Slash-Runner`、`ST-Prompt-Template` 与内置 `Regex`，默认未预装第三方 `MagVarUpdate`（MVU）。玩家仅需要日常轻量状态栏（如好感度、怀疑值、内心独白）时，模型要么因缺 MVU 被迫临时手搓局部正则，要么把更新指令放进易被社区预设 `forbid_overrides: true` 阻断的 `post_history_instructions`。
3. **上游 `/api/characters/import` 不自动提取并绑定内嵌 `character_book`**：原版 ST 后端导入接口仅保留 PNG 元数据中的 `data.character_book`，依赖浏览器前端 `public/scripts/world-info.js` 弹窗交互调用 `convertCharacterBook` 落盘 `worlds/<书名>.json` 并绑定 `data.extensions.world`。经 `st.character.import` 导卡后角色主世界书为空，打开网页还会弹出英文导书确认框。

## 决策

将日常新卡构建、原生轻量状态栏编译与导卡世界书提取全部下沉为 `st-mcp` 内的确定性 TypeScript 深模块，并在 `nora-cardforge` 实施轻重分流：

1. **新增深模块 `nora-mcp/src/st/card-authoring.ts` 与受控写工具 `st.card.create`**：
   - 纳入 `WRITE_TOOLS`、`VANILLA_ST_CONFIRM_TOOLS` 与审计日志，强制 `ST_MCP_MODE=operator` 与 `confirm: true`；
   - 执行全量静态质量与安全校验：敏感键与凭据值硬拦（同时兼容世界书条目 `key`/`keys` 触发词字段）、必填项非空、世界书正文非空及已启用非常驻绿灯条目必须含有效关键词且禁含单字泛停用词（`的`/`了`/`是`/`在`/`有`）、正则可编译与防 `<script>`/事件/存储注入校验，失败抛 `NORA_CARD_VALIDATION_FAILED` 且零酒馆脏写入；
   - 使用纯 Node 标准库（`node:zlib` + CRC32，零第三方图像二进制依赖）生成或复用自定义 PNG，将 V2 `chara` 与 V3 `ccv3` 双 `tEXt` 元数据以 `0o600` 原子落盘至 `<uploadRoot>/authored/`（若用户传入 JPG/WebP/GIF 卡面，则在导入后补调 `/api/characters/edit-avatar`）；
   - 单次调用完成写前 5 份零密钥滚动快照、官方 `/api/characters/import`、主世界书自动提取绑定、`character_allowed_regex` 放行与全量回读核验。
2. **内置零插件原生 `<StatusData>` 状态栏编译器**：
   - 传入 `statusBar`（`1..8` 字段，支持 `warm-tavern` / `minimal-dark` / `glass-light` 主题与 `hideHistoryFromDepth`）时，自动为 `first_mes` 及 `alternate_greetings` 补齐第 0 楼初始 `<StatusData>` 块（已有则不重复追加）；
   - 将更新契约写入 `data.extensions.depth_prompt`（默认 `depth: 0, role: "system"`，不受社区预设 `forbid_overrides` 阻断），并与作者传入的原 `depthPrompt.prompt` 安全拼接保留；
   - 自动编译三段式角色局部正则（`placement: [2]`）：①结构化响应式内联 HTML/CSS 卡片渲染（`markdownOnly: true, runOnEdit: true`，容忍全半角冒号、项目符号与空行）；②弱模型格式偏移兜底渲染（`markdownOnly: true`，确保零裸露 `<StatusData>` 标签）；③历史提示词裁剪（`promptOnly: true, minDepth: 6` 默认）。所有标签与标题执行严格 HTML/正则及 `$` 字符转义，每条 `replaceString` 严格 `< 1,900` 字符、零 `<script>`、零外链，绝不误触发 `>= 2,000` 字符的 `HEAVY_FRONTEND_REGEX_PROTECTED` 保护锁。
3. **`st.character.import` 后端 1:1 提取并防覆盖绑定 `character_book`**：
   - 在 `VanillaStControlPlane.importCharacter` 中兼容 `/api/characters/all` 的 `shallow: true` 模式，按上游 ST `1.19.1` `convertCharacterBook` 1:1 映射全部世界书字段并保留 `originalData`；
   - 落盘前比对既有同名世界书的规范化条目摘要：内容一致则幂等复用原书名（`worldbookExtracted: false, worldbookBound: true`）；同名异内容则自动顺延分配 `书名 (2)`、`书名 (3)` 落盘并绑定 `data.extensions.world`，**绝不覆盖其他既有作品的世界书**。
4. **`nora-cardforge` 轻重分流与零侵入边界**：
   - 原版 ST 日常新建纯剧情卡与轻量状态栏卡默认走「首轮 `<15s` 给 2～3 个风味钩子点菜或 3 行小草案确认、严禁首轮盲写 → 第 2 轮单次 `st.card.create(..., confirm: true)` 一步入库」；
   - 保留 `node scripts/nora-cardforge.js` CLI 用于①评估/润色已有旧卡、②用户明确要求并授权安装第三方 `MagVarUpdate` 的重型多变量结算/自定义交互前端工程、③无 `st-mcp` 的纯离线打包与存量 1.x NT 世界卡；
   - 严守官方原版 ST `1.19.1` 源码零魔改、`nora/{AGENTS,SOUL,greeting}.md` 零侵入与 `st-kb/` 零平台计费词纯净边界。

## 备选方案

1. **继续在技能提示词中要求模型加速串行 CLI 脚手架**：
   - 未采用原因：多步终端 I/O、文件锁与导卡后手工建书绑书的串行往返下限仍在 80s 以上，无法根治超时和外部导卡英文弹窗问题。
2. **默认预装第三方 `MagVarUpdate` 并为所有新卡编译重型 MVU 前端**：
   - 未采用原因：多数日常剧情玩家只需要直观稳定的轻量状态展示，默认引入重型第三方扩展与大体积前端脚本会增加首屏开销与兼容面；原生内置 `Regex` + `@D 0` `depth_prompt` 零插件方案更轻量稳健，同时为硬核玩法保留 CLI 重工程通道。

## 后果

- **收益**：日常建卡从 18～24 步（92～143s）收敛为 2～3 次模型往返（草案 `<15s` + 一步入库 20～35s）；新卡与外部导卡 100% 后端自动提取并真绑主世界书、无英文导书弹窗、绝不误覆盖既有世界书；轻量状态栏零插件开箱第 0 楼即显且历史深楼层自动省 Token。
- **代价与风险**：`nora-mcp` 需维护一份与上游 ST `1.19.1` `convertCharacterBook` 及内置 `Regex` 引擎语义对齐的确定性转换/编译实现；若未来升级上游 ST 主版本调整了世界书或正则数据结构，需同步核对 `card-authoring.ts` 与测试夹具。
- **验证方式**：
  - `npm --prefix nora-mcp run build && npm --prefix nora-mcp test && npm --prefix nora-mcp run test:integration`（覆盖 `st.card.create` 静态校验、双元数据 PNG、`<StatusData>` ST 引擎仿真、自定义 PNG/非 PNG 头像、以及 `st.character.import` 1:1 转换/幂等复用/防撞名顺延）；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs && npm test && node --test .githooks/tests/staged.test.mjs`（覆盖 18 篇 ST Wiki 100% 工具对账、`tool-map.md <= 8192B`、技能分流契约、ADR 0019 与 5 处公开文档同步及 `nora/AGENTS.md` 预算守卫）。
- **重新决策触发条件**：若未来上游 SillyTavern 原生提供服务端一键导卡并自动无碰撞提取绑定 `character_book` 的官方接口，可评估将提取步骤直接委托给上游接口并保留 `st.card.create` 的原子校验与状态栏编译能力。
