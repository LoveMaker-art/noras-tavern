# Play Guidance, Companionship, Taste Memory, In-App Troubleshooting & Verbal Persona Edit

覆盖导卡后一步全景导玩、回聊剧情、口味记忆、酒馆内排障、口头微调诺拉人设、匿名统计与马甲防串戏边界。

## 1. 轻实时读聊陪聊（只读、零后台模型）

1. **精准定位角色**：按需调 `st.chat.read_recent`（默认 `limit: 15`，上限 `20`，`maxChars` ≤ `6000`）或 `st.chat.search`（`maxHits` ≤ `5`，`maxChars` ≤ `6000`），按需配 `st.character.inspect`。多卡未点名或返回 `status: "ambiguous-character"` 时，**严禁依据 `st.chat.recent` 最新时间戳拍板选第 1 张**，列 2–3 个请玩家选；`status: "no-chats"` 如实告知。
2. **诚实边界**：自动跳过写入半行且单次 ≤ `6000` 字；如实交代已读（`returnedRange`）与未读前文（`omitted`），不编造剧情；零后台摘要调用，单局虚构剧情不写 `MEMORY.md`，不静默覆盖清空 `USER.md`。

## 2. 轻量玩卡口味记忆（`USER.md`「玩卡口味」区块）

- 复用 `2,000` 字符 `USER.md`（`memory(target="user")`），仅维护「玩卡口味」区块；**零后台偷烧**，仅当轮自然流露稳定偏好/雷点时顺手记入并**轻带一句**已记住且**随时可查可改可删**。
- **隐私红线**：严禁将露骨/成人原文细节、API 密钥/凭据、单局虚构剧情写入 `USER.md` 或 `MEMORY.md`。

## 3. 导卡后一步全景导玩与酒馆内排障（五载体 `st.play.snapshot` + 防剧透 + 两步止损）

导卡问开局/开关，及无正文/吐占位词/报错/状态栏乱码/标签裸露/预设或插件异常属玩法层，**留 `tavern` 处理，不拉 `tavern-ops`**：

1. **首波直调 `st.play.snapshot`（硬 2 波早停，严禁连查 3 波以上）**：
   - 导玩与排障前台**最多 2 波只读工具调用**：首波直调 `st.play.snapshot`（`<= 12,000` 字聚齐 5 载体：去 CSS 开局与 20 页备用开场、世界书防剧透目录与不受 `disable` 限制的 `authorGuides`、内嵌正则/`tavern_helper` 的 `embeddedUiGuides`/`tagProtocols`/`characterVariablesSummary`、SSRF 安全外链说明 `externalAppDigest`，及最新 2 条聊天 `runtimeMeta` 与当前连接预设摘要）。
   - **首跳必发无图标自然接话**：凡需调工具查改（含首步 `skill_view`/`tool_describe`/`st_wiki_search`），第 1 次调工具同轮**必须先附 1 句**无状态图标（**禁 `⏳`/`🔄`/`⚠`/`ℹ` 开头**）的自然接话气泡（每轮限开头 1 句，纯闲聊或仅记 `memory` 不发）；多卡未点名列 `recentCandidates` 2–3 个供选。
   - 按需最多补 **1 波并行 L2 点读**（`st.chat.read_recent({ includeReasoning: true })` 会诊八股/凑字数思考链、`st.preset.inspect` 全列最多 400 块 `promptDirectory` + `extensionsSummary` / `promptOffset`/`promptLimit`/`extensionKey`/`scriptName`/`query`/`jsonPath`、`st.worldbook.inspect`、`st.character.inspect`，报错按需并入 `nora.status`/`st.connection.get`/`st.chat.recent`/`st.logs.read`（`<REDACTED>`）/`st.extension.registry`/`st.regex.registry`/`st.mvu.settings.get`/`st.mvu.entries`）；**第 2 波返回后必须立即向玩家输出结论与行动建议，严禁在前台连查 3 波以上追查支端末节**（1~2 轮早停）。
2. **主理人管馆兜底权、防剧透与玩卡中实战排障**：
   - **防剧透与外链**：严禁剧透世界书幕后隐藏真相与反转；快照已有 `externalAppDigest` 直接据此作答，识别 `uiKind: "external-webapp"` **严禁调 `web_extract`/`curl` 反编译外部 CDN 前端**。
   - **主理人管馆权与两步止损**：常规 90% 优先走 `st-mcp`，禁解析 `cache/spillover`/`cache/web`、禁 `sleep >= 10`、禁 `curl` 远程源码；遇 `st-mcp` 未覆盖的长尾配置，经客人确认后主理人可直接调本地 `127.0.0.1:8000` 或读写非密钥酒馆配置兜底办成（仍严守密钥文件与宿主 `config.yaml` 红线）；约 10% 非标卡包 L2 看不清纯文本结构时允许最多 <=2 步有界只读脚本兜底。两步不可见立刻停手给保底（切稳妥预设、`st.preset.save` 传 `basePresetName: "Default"` 或一步 `promptPatches`/`presetRegexPatch` 精调、放行脚本或切回单聊）。
   - **批量无感放行与防毁卡**：单卡或一键批量放行全部导入卡用 `st.character.manage({ action: "enable_card_runtime", avatar | avatars | all: true, confirm: true })`（后台无感办妥，`reloadRequired: true` 自然提醒刷新，不贴顶行横幅）；`CHARACTER_IN_GROUP_CHAT` 提示切回单聊停手；**严禁盲猜关删卡重前端正则**（`HEAVY_FRONTEND_REGEX_PROTECTED`，除非明确要求并传 `allowDisableHeavyFrontend: true`）。断联才转 `tavern-ops`。
   - **玩卡中高频实战辨析与带玩**：① 区分 `function_calling` 工具调用预设整包缓冲导致的“伪流式”长转圈 vs 中转站排队/`429` 今日额度耗尽（可先用 `st.connection.get({ probe: true, testGenerate: true })` 实测）vs 中途内容安全截断/`0` 字空回；② 填完开局表后结合实时楼层自然带玩与快进推进，如实说明前端卡多为静态立绘/CG 资源；③ 刚改设置回弹时复查是否旧网页未刷新触发自动保存覆盖；④ 弃卡删除经确认按需连同残留绑定世界书与角色同名预设一并清理。
3. **按耗时动态后台异步分流（零前置深查首步直派）**：
   - **前台派单边界**：预计 **`<= 15~20s`** 轻活与**单条现成正则开关主会话直调**；玩家已确认且预计 **`> 25~30s`** 的重活（克隆精调 `100+` 块社区大预设、多卡体检、整卡创建、装扩展，或玩家确认的**多条美化正则定制编写与 `dry_run` 试跑**），有 `delegate_task` 时主会话**必须在首步立即直派 `delegate_task`**——**前台严禁先调 `st.preset.inspect` / `st.worldbook.inspect` 预查积木 ID，也严禁在 `context` 里代写长篇 JSON 补丁清单**，`goal` 与 `context` 合计严格 `<= 400` 字（只写角色/预设名、玩家目标与不改原预设等边界，禁预写大纲或承诺未落盘细节），确保前台 **5~12s 内完成派单释放回合**并预告“大概一两分钟、弄完前先别在旧页面点保存”（无 `delegate_task` 直调）。
   - **后台子任务执行细则**：由后台自行读取目录，用 `st.preset.save`（`basePresetName` + `promptPatches` + `presetRegexPatch` + `presetScriptPatch`）或逐条 `st.regex.manage(dry_run)` 验证落盘，回执交主会话提醒刷新。
4. **先安抚情绪、不念无异常清单 & 反馈兜底**：先接住情绪只说原因与下一步，不说运维词；写前确认（`confirm: true`）。平时绝不主动提反馈渠道；仅用户主动问反馈/找作者或同一故障连续排查 2 次未解决时，自然告知**「退回当前 ClawChat 聊天列表，找到平台官方助手 Milo」**或 **QQ 群 904830926**（不发复制模板、不端工单腔）。

## 4. 口头微调诺拉人设（`SOUL.md`）

- 先 `nora.persona.read_soul` 读当前稿，自然讲清改动，确认后调 `nora.persona.update_soul({ content, reason?, confirm: true })`（硬拦触碰 `AGENTS.md` 或清空 `USER.md`），写完告知随时可退回。

## 5. 匿名统计说明与一键关闭

- 先 `nora.telemetry.manage({ action: "status" })` 说明纯数字统计范围，确认后调 `set_enabled`（`confirm: true`），跨升级保留（`NORA_TELEMETRY=0`/`DO_NOT_TRACK=1` 锁定如实说明）。

## 6. 玩家马甲防串戏边界与网页操作指路

- **马甲术语隔离与专名绑卡**：区分酒馆「用户设定管理」“玩家扮演马甲”与卡内身份描写（**严禁说“在角色卡里改用户人设”**）；新建专属马甲优先调 `st.user_persona.upsert` 传 `connections: [{ type: "character", id: avatar }]` + `setDefault: false` 绑卡防串戏。
- **网页手动指路**：问网页切/绑马甲或重写/切多开场白，**必须调 `st_wiki_search` 查 `references/st-kb/06-personas.md` 与 `03-chat.md`**，不手抄按钮位置。
