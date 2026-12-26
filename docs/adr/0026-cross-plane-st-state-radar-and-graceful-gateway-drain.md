# ADR 0026: 全馆 6 平面内存解码检索雷达、角色脚本与存档书签安全闭环及宿主防中毒优雅升级

日期：2026-12-25
状态：Accepted（补充 [ADR 0021](0021-background-heavy-delegation-and-typed-st-settings.md) 的 `.ignore` 隔离与 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 的 53 工具正交控制面、宿主卫生与更新网关重载契约）

## 背景

在 `v3.0.0-beta.20` 真实云端容器压测中，面对社区野生重前端角色卡与在线自升级场景，暴露出四类高度耦合的根因问题：

1. **二进制 PNG 角色卡元数据对文件检索天然失明**：复杂角色卡内嵌的 `tavern_helper` 脚本与 `regex_scripts` 以 Base64 存储在 `.png` `tEXt` 块中，常规 `search_files`/`grep` 无法解码检索；同时 `st-mcp` 缺少跨全部用户数据平面的内存解码检索入口，`st.extension.registry` 也未汇总角色卡/预设层活跃脚本载体，导致遇到未知悬浮球或工坊面板时发生长时间全盘盲扫，且旧容器遗留 `installs/` 与 `cardforge-projects/` 未纳入受管 `.ignore`，放大检索超时。
2. **角色卡局部脚本开关缺失与 `chat` 主存档书签易丢失**：因 `st.character.update` 缺少免重传数十 KB 脚本正文的 `characterScriptPatch` / `characterRegexPatch` 且 `st.chat.manage` 缺少 `switch` 主存档切回能力，异常路径下极易退化为直接操作磁盘 `.png` 二进制，进而覆盖或清空 ST 角色卡顶层 `chat` 主存档书签指针，造成玩家打开卡片后历史聊天记录看似消失。
3. **首跳静默与后台自学习污染官方技能**：`nora-voice-echo` 默认人格回声遗漏查改排障首跳轻声接话锚定，导致多步排查期间前台长时间无回应；更严重的是，宿主 `background_review` 会将单次排障中的野路子直接写回官方在役技能文件，造成长期中毒。
4. **自升级网关硬重启引发活跃会话假死**：`deployment/update/update.py` 提交更新后通过 `supervisord ctl restart hermes-agent` 发送 `SIGTERM` 强杀网关，切断正在回报升级结果的活跃回合，并在网关状态库残留 `paused: unknown_execution`。

## 决策

在零修改官方 SillyTavern `1.19.1` 源码、严格维持 `st-mcp` 精确 **53** 个正交工具与 12 高频内联签名（首句均 `<= 80` 字）、以及 `nora/AGENTS.md` 精确 15 行 / `<= 1,500` UTF-8 字节的前提下，确立以下长期架构约束：

1. **全馆 6 平面内存解码检索雷达与三层脚本载体总览（不新增顶层 MCP 工具）**：
   - 复用 `st.config.inspect`：未传 `query` 时 100% 保持原脱敏 `config.yaml` 只读视图；传入 `query` 时进入 `mode: "state-search"`，以有界并发（`characters/*.png` 并发 `<= 8`、上限 200 卡，复用 `readPngCardMetadataFast`）内存解码检索 6 大闭合用户数据平面——① `character`（基础文案、`tavern_helper` 对象与二维元组 `[["scripts",...],["variables",...]]` 双形态脚本/变量、`regex_scripts` 及其他 `data.extensions`）、② `settings`（脱敏 `settings.json`）、③ `preset`（优先激活预设及其 `prompts`/`extensions`）、④ `worldbook`（有界 `<= 160` 字防剧透预览）、⑤ `extensions_themes_qr`（扩展、主题 CSS、快捷回复）、⑥ `config`（脱敏 `config.yaml`）；严格拒绝越界软链、物理跳过 `secrets.json` / `vanilla-st-default-api.json` 及一切凭据文件，所有输出经 `stripSensitiveFields`/`redactSecrets` 脱敏并受 `maxMatches` / `maxChars` 约束。
   - 扩展 `st.extension.registry({})`：保留全部原字段与零参 1 跳签名，新增有界 `scriptCarriers`（`globalScripts`、`activePresetScripts`、最多 20 张活跃脚本/正则 `characterCarriers`）。
2. **角色卡脚本/正则无损原地开关、`chat` 主存档书签保活与一键切档**：
   - `st.character.update` 新增 `characterScriptPatch`（按 `id`/`name` 原地切换 `enabled`，100% 无损保留对象或二维元组形态、脚本正文与 `variables`；未命中写前抛 `NORA_CHARACTER_SCRIPT_NOT_FOUND`）与 `characterRegexPatch`（复用 `assertHeavyFrontendRegexMutationAllowed` 护栏，未命中抛 `NORA_CHARACTER_REGEX_NOT_FOUND`），并对 `extensions` 同名子键执行安全合并。
   - **主存档书签保活硬契约**：每次 `st.character.update` 写前校验 `existing.chat`（若指向有效 `.jsonl` 则原样携带；若为空或失联且角色聊天目录存在非空历史 `.jsonl`，自动择优选取消息行数最多/最新的存档 stem），经 `/api/characters/merge-attributes` 显式写入并回读返回 `preservedChat` 与 `reloadRequired: true`。
   - `st.chat.manage` 新增 `action: "switch"`（`read-only` 策略硬拒，`operator` 放行），支持显式 `chatFile` 或缺省自动选取最丰富有效历史 `.jsonl` 绑定为角色默认 `chat` 书签，写前拍零密钥快照并推进 `mcp-reload-rev.json`。
   - `audit-log.ts` 将上述排障与改配调用纳入 `configHelpSuccess`/`configHelpFailure`，并在本地 `nora-mcp-stats.json`（保持 `nora-mcp-stats/2` 向后兼容）增量记录 `stateSearchCount`、`slowToolCallCount`（`>= 5000ms`）与 `totalToolErrorCount`，外发 `tavern-telemetry/1` Schema 零改动。
3. **首跳温软接话恢复与两波问图诚实止损**：
   - `nora/plugins/nora-voice-echo/__init__.py` `_DEFAULT_ECHO`（严控 `<= 200` 字 / `max_chars=200`，零业务禁词）补回首次调工具查改排障同条正文先温声应一句短话（正文不可留空）、办妥直给结果不复读的人格锚定；
   - `nora/AGENTS.md`（精确 15 行 / `<= 1,500B`）、`nora/skills/creative/tavern/SKILL.md` §4 与 `nora/st-kb/19-nora-cloud-and-play.md` §7 协同固化：未知界面元素首波查 `st.config.inspect(query)` + `st.extension.registry({})`，严禁盲扫 `/opt/data` 或 `apps/`、严禁二进制直改 `.png`、严禁把未知盲搜甩给 `delegate_task`，2 波只读未命中立即停手请玩家发截图或点明卡名。
4. **官方 4 技能物理防篡改锁、`.ignore` 12 目录隔离与 `SIGUSR1` 排空优雅升级**：
   - `deployment/shared/hermes_context_hygiene.py` 将 `MANAGED_IGNORE_ENTRIES` 扩充至 12 项（新增 `installs/` 与 `cardforge-projects/`），并新增 `sync_hermes_skill_locks(hermes_home)`（随 `apply_hermes_context_hygiene`、`first_install.py` 与 `update.py` 自动收敛）：当 `<hermes_home>/skills` 为真实非软链目录时，共用 `.usage.json.lock` 文件锁 + `0o644` 原子替换将 `("tavern", "nora-cardforge", "nora-model-config", "nora-updater")` 置 `"locked": True`，100% 保留既有计数与用户自建技能；对软链或损坏 JSON 坚决报错拒绝覆写。
   - `deployment/update/update.py` `restart_hermes_gateway_if_safe` 保留同进程组 `same-process-group` 防自杀跳过；对异进程组运行中 `gateway_pid` 改为发送 `os.kill(gateway_pid, signal.SIGUSR1)` 触发 Hermes Gateway 原生排空优雅重启（当前回复完成后以退出码 `75` 退出并由 `supervisord` 自动拉起），返回 `{"status": "signaled", "signal": "SIGUSR1", "previousPid": gateway_pid}`。

## 备选方案

1. **新增独立 `st.state.search` / `st.character.patch_script` 等顶层 MCP 工具**：会突破 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 确立的 53 工具正交上限并膨胀每轮 tool-catalog token；复用 `st.config.inspect(query)`、`st.extension.registry`、`st.character.update` 与 `st.chat.manage(switch)` 在零工具膨胀下完成完整闭环。
2. **依赖 `delegate_task` 或放宽 `ripgrep` 在后台盲扫未知挂件**：无法解码二进制 PNG Base64 块，且会在后台隐蔽消耗大量 Token；内存解码检索雷达将未知定位收敛为 `< 500ms` 单跳调用，极端外链加密卡通过 2 波早停向玩家索图止损。
3. **允许 `background_review` 自动改写官方技能或继续沿用 `supervisord ctl restart` 硬杀网关**：前者无回归测试裁判、单轮误判即永久污染技能书；后者在升级回报回合中强杀进程必然留下 `unknown_execution` 锁死态；故明确否决并改用物理技能锁 + `SIGUSR1` 排空重启。

## 后果

- **收益**：任意未知野生卡挂件/面板可在 1 波 `< 500ms` 内精确定位并无损开关，100% 保活角色 `chat` 主存档书签并支持失联主存档一键切回；前台查改排障恢复首跳温软接话且 2 波未中诚实问图止损；官方 4 技能彻底免疫 `background_review` 篡改同时完整保留 `USER.md`/`MEMORY.md` 记忆；云端自升级后网关在回复送达后平滑排空重启，消除会话假死。
- **代价与约束**：`st.config.inspect(query)` 扫描上限锁定为 200 张角色卡（并发 `<= 8`）与单文件 `<= 4 MiB`，超大资源库以外的纯样式/加密外链前端需依赖 2 波问图兜底；若 `<hermes_home>/skills/.usage.json` 已被外部手工写坏，卫生收敛将主动报错拒绝覆盖而非静默重置；`SIGUSR1` 排空依赖云端 Hermes Gateway 原生信号处理与 `supervisord` `autorestart=true` 配置。
- **验证方式**：`nora-mcp` 单元测试与真实 ST `1.19.1` 空白集成测试（`st-state-radar-and-safe-mutation.test.mjs`、`vanilla-st-blank-baseline.test.mjs`）、`tests/core/{nora-vanilla-st-skill,docs}.test.mjs`、`tests/deployment/{test_nora_voice_echo,test_nora_st_wiki,test_hermes_context_hygiene,test_vanilla_st_release_update}.py` 及合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
