# ADR 0024: 诺拉五模块自底向上重构与边车被动刷新提示条

日期：2026-12-23
状态：Accepted（取代 [ADR 0018](0018-section-level-bm25-st-wiki-search-plugin.md) 的技能内嵌百科路径条款，并取代 [ADR 0023](0023-lossless-bounded-folding-and-one-call-play-snapshot.md) 中 `nora-st-wiki` 宿主代码安全铁闸条款）

## 背景

在多轮面向官方原版 SillyTavern `1.19.1` 的零引导实机盲测与全仓体检中，发现 3.0 内部系统存在五类由历史补丁叠加形成的结构性摩擦：

1. **私人专属容器被误按敌对多租户沙盒加锁**：`nora/plugins/nora-st-wiki/__init__.py` 混入约 689 行 `tool_execution` / `llm_request` 代码安全铁闸（跨两轮删除锁 `NORA_DELETE_SECOND_CONFIRM_REQUIRED`、`sleep >= 10` 拦截、密钥文件与 `config.yaml` 正则拦截），`nora-mcp/src/tool-policy.ts` 对全部写工具一刀切强制 `CONFIRMATION_REQUIRED`，且本地导入路径白名单未覆盖 `HERMES_HOME` 与 `os.tmpdir()`；
2. **1.x 遗产代码残留与 `st-mcp` 碎片化哑巴 Schema**：`nora-mcp/src/server.ts` 保留 52 个已退役 1.x 与元自省工具、`nora-control-plane.ts` 保留 ~800 行 `/api/nora-worlds-v2/*` 死方法；97 个 3.0 工具中 85 个首句超过 Hermes 目录 80 字符截断阈值、参数缺乏 `.describe()`，导致高频单步操作被迫多跑 `tool_describe` 往返，且 `st.preset.save` / `st.appearance.update` 缺少 `{ before, after }` 变化回执；
3. **后台配置更新后旧网页缺少被动提醒**：旧酒馆标签页未刷新时容易覆盖后台改动，迫使提示词在 6 个文件 9 处反复硬塞“刷新前别在旧页面点保存”；
4. **百科双轨脑裂与补丁尾巴污染**：`st-kb/` 寄居在 `nora/skills/creative/tavern/references/st-kb/` 导致 `st_wiki_search` 与 `skill_view` 双轨打架，云端专属与玩卡实战事实缺失于百科，且 15 篇百科末尾藏有旧客服口令与工具参数小抄；
5. **技能书臃肿重叠与顶层 `AGENTS.md` 过载**：保留了已退役的 `tavern-updater`、`nora-skill-library`、独立 `tavern-ops`、CardForge 1.x `nt`/`starter-stories` 分支及宿主 `clawchat-liveware`/`clawchat-set-greeting`，且 3,411 行旧测试把历史补丁句焊死。

## 决策

以自底向上五模块重构一次性消除历史补丁债，并确立以下长期架构约束：

1. **零宿主代码铁闸 + 写前无感快照安全网**：
   - 从 `nora/plugins/nora-st-wiki/__init__.py` 彻底移除全部 `tool_execution` / `llm_request` 拦截中间件、状态机与 Shell 正则解析器，仅保留纯净标准库 BM25 检索（取代 ADR 0023 中的 `nora-st-wiki` 宿主代码安全铁闸条款）；
   - `nora-mcp/src/tool-policy.ts` 在 `operator` 模式下取消 `CONFIRMATION_REQUIRED` 强制抛错（`confirm` 保留可选向后兼容，`read-only` 模式拒绝写入与写前 5 份无感零密钥滚动快照保持不变）；`nora-mcp/src/st/path-guard.ts` 将允许本地导入根目录扩展至 `uploadRoot`、`inboundMediaRoots`、`HERMES_HOME` 与 `os.tmpdir()`（保留普通文件、禁越界软链、`.zip` 穿越防护、`allowDisableHeavyFrontend`、`overwriteExisting` 与回执零明文脱敏）。
2. **`st-mcp` 1.x 100% 物理清零、53 正交自描述工具与边车被动刷新胶囊**：
   - 彻底删除全部 52 个 1.x/元自省工具、`nora-control-plane.ts` 1.x 死方法、`runtimeMode: "legacy" | "auto"` 分支及 1.x 假桩测试，同步 `deployment/shared/mcp_probe.mjs` 与 `tooling/checks/verify-backup-safety.mjs` 至 3.0 契约；
   - 将 3.0 执行面收敛为精确 **53 个正交工具**，100% 首句 `<= 80` 字符（12 个高频轻参工具内联调用签名支持 1 跳直调）、核心与非自明参数全量补齐 `.describe(...)`、`st.play.snapshot`/`st.character.inspect`/`st.card.preflight` 附带结构化 `suggestedAction`、`st.preset.save` 与 `st.appearance.update` 回执补齐 `{ before, after }` `changes`；
   - `nora-mcp/src/st/audit-log.ts` 通过进程内 Promise 串行队列在 `stateRoot` 存在且 `ok && reloadRequired` 时以 `0o600` 原子写入 `<targetLogDir>/mcp-reload-rev.json`（拒软链，打包与发布路径排除/禁入）；`deployment/runtime/st-edge-proxy.mjs` 在 `!bundle.authEnabled` 下暴露只读 `GET/HEAD /__nora_edge/rev`（`Cache-Control: no-store`，禁入 SW 缓存）、首页 `Set-Cookie` 并存 `nora_mcp_rev` 并注入零轮询 `#nora-edge-reload-notice`（无 Cookie 跨站 `<iframe>` 首次静默锚定 `baselineRev` 零误弹；切回/聚焦节流比对并在 `#top-bar` 下方浮出三语 `#nora-edge-reload-pill`，严禁自动 `location.reload()`、严禁拦截 `POST /api/settings/save`、严禁挂 SSE 或 `setInterval`）。
3. **独立 `nora/st-kb/` 19 篇纯事实百科与 L1/L2 两级渐进式披露**：
   - 将 `st-kb/` 物理升格至顶层 `nora/st-kb/`（投影 `ops/st-kb/`，首装/更新同步至 `$HERMES_HOME/st-kb/` 并受 `recovery.py` 事务保护，`nora-st-wiki` 优先读取 `$HERMES_HOME/st-kb/` 并回退仓内 `nora/st-kb/`；取代 ADR 0018 中寄居在 `tavern/references/st-kb/` 的路径条款）；
   - 净化 `01`~`18` 篇与 `README.md` 全部客服口令与工具参数小抄，新增 `19-nora-cloud-and-play.md` 收编 6 大云端运行与玩卡实战事实并扩展 `_SYNONYM_RULES`；升级 `st_wiki_search` 在 L1 命中卡底部附 1 行同篇未展开小节目录脚标，并新增可选 `doc`/`section` 参数实现 L2 专篇目录树预览（`<= 1,500` 字）或指定小节原文精准读取（`<= 4,500` 字）。
4. **技能 7 砍至 4 正交扁平架构、CardForge 纯 ST 化与 13 行顶层 `AGENTS.md`**：
   - 物理删除 `tavern-updater`、`nora-skill-library`、独立 `tavern-ops`（其 `8000` 端口/502 恢复并入 `tavern` §7）、`tavern/references/`、`nora-updater/references/` 及 `nora-cardforge` 全部 1.x `nt`/`starter-stories`/`prepare-import`/`verify-import`/`install` 代码与测试；仅保留 `tavern`、`nora-cardforge`（仅留 `mvu-and-frontend-cli.md` 与 `prose-polishing.md` 两篇纯 ST CLI 参考）、`nora-model-config`、`nora-updater` 4 个在役技能；
   - `hermes_context_hygiene.py` 将 `clawchat-liveware`、`clawchat-set-greeting` 与 3 个退役技能名纳入 `MANAGED_DISABLED_SKILLS`（共 62 项），`install-hermes-skills.py` 与 `recovery.py` 将 3 个旧技能纳入 `RETIRED` 并保持历史回滚兼容；
   - `nora/AGENTS.md` 收敛至 `<= 1,500` UTF-8 字节（13 行）主客契约与三档按需分流，放开单步明确操作直调 `st-mcp`；同步净化 `nora/plugins/nora-voice-echo/__init__.py`（`nora/SOUL.md` 与 `nora/greeting.md` 原样保留）；`tests/core/nora-vanilla-st-skill.test.mjs` 重塑为四大永久架构契约门禁。

## 备选方案

1. **将 49 个 1.x 工具拆到旁路 `legacy-1x-tools.ts` 保留**：3.0 已无任何 1.x 后端消费者，旁路保留只会继续制造工具面与维护认知噪音，因此选择 100% 物理删除。
2. **关闭 Hermes 工具目录检索并将全量 MCP Schema 每轮塞入系统提示词**：每轮纯闲聊将额外背负 `25,000+` tokens 固定上下文税，拖慢响应并消耗玩家 CSP；保留桥接并通过 `<= 80` 字内联签名实现高频 1 跳直调是更优解。
3. **边车使用 SSE / `setInterval` 轮询或拦截 `POST /api/settings/save` 自动强刷页面**：破坏 `2C2G` 容器休眠且会丢失玩家正在编辑的未保存草稿，明确否决，改用切回/聚焦时零轮询被动胶囊。

## 后果

- **收益**：常规对话 0 中间件损耗、高频单步操作 1 跳直调、百科单源统一零补丁污染、旧页面切回有温和非阻断刷新提示、常驻提示词压减 72% 回归鲜活主理人语态，且四大永久架构契约门禁防止历史补丁死灰复燃。
- **代价与约束**：外部调用方如仍依赖已退役 1.x `nora.world.*` 工具或 CardForge `--target nt` / `prepare-import` 需迁移至 3.0 `st.*` 契约；旧 3.0 实例升级时自动移除 `tavern-ops` / `nora-skill-library` / `tavern-updater` 并在 `recovery.py` 中保留历史日志回滚白名单。
- **验证方式**：`nora-mcp` 53 工具单测与真实空白 ST `1.19.1` 集成测试、`tests/core/st-edge-proxy.test.mjs` 被动刷新胶囊单测、`tests/deployment/test_nora_st_wiki.py` 19 篇百科与 L1/L2 测试、`nora-cardforge` 纯 ST 测试套件、部署首装/升级/恢复/卫生套件及仓库完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
