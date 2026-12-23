# Mobile Appearance, Themes & Preset Whitelist Merge

仅处理手机端/桌面端视觉美化、字号、主题管理、高频界面开关与 Chat Completion 预设/采样参数合并。

## 操作流程

1. **先读现状**：
   - 调 `st.appearance.get` 读取当前字号、宽度、主题与常用开关；
   - 调 `st.theme.manage({ action: "list" })` 或 `st.theme.manage({ action: "get", name })` 查看主题列表或 39 项完整主题参数；
   - 调 `st.preset.list`（返回当前生效 `activeSettings` 摘要与全 8 类 `activePresetsByApi`）或 `st.preset.inspect` 读取预设详情：默认 L1 完整列出最多 **`400` 块** `promptDirectory`（`>60` 块自动切紧凑目录，确保 `265` 块大预设 `<= 16,000` 字符）与核心采样/上下文/`function_calling`/后处理开关、未填占位告警及 `extensionsSummary`（覆盖最多 `40` 条 `tavern_helper.scripts`、`regex_scripts`、`SPreset` 等任意扩展）；点读完整积木正文传 `identifier` 或分页 `promptOffset` + `promptLimit`（`1..50`），点读扩展脚本传 `extensionKey`、`scriptName`、`query` 或 `jsonPath`（`st.config.inspect` 亦支持安全 `jsonPath`）；`full: true` 严格封顶 `<= 36,000` 字符（物理零 `>50KB` `spillover` 溢出）。汇报预设列表时，默认只汇报常用的 Chat Completion（OpenAI 兼容）预设与当前生效项；除非玩家明确追问，不逐一展开 NovelAI、KoboldAI、TextGen 等其余底层预设桶。
   - **重前端卡界面边界（早停）**：若目标卡经 `st.play.snapshot` 或 `st.character.inspect` 判定为 `cardProfile: "heavy-frontend"` 或 `uiKind: "external-webapp"`（自带独立 HTML/Vue 或外部前端界面），外层酒馆字号/主题无法改写卡内独立界面；**严禁用 `terminal`/`execute_code` 拆包 PNG、翻查源码或用 `web_extract`/`curl` 反编译外部 CDN 前端代码**，立即停手如实告知边界（可调酒馆外层样式，卡内布局用卡片自带切换；仅当玩家明确要求放弃原卡前端改纯文字时再确认关闭原卡前端正则）。
   - **按耗时动态异步分流 & 未读目录百块大预设首步直派**：已知目标的一步 `st.preset.save` 克隆微调与单条现成正则开关（`<= 15~20s`）由主会话直调；首次对尚未读过目录的 `100+` 块社区大预设做开关筛选另存，或玩家确认的 `> 25~30s` 多条美化正则定制编写与 `dry_run` 试跑，有 `delegate_task` 时主会话**必须在首步立即直派 `delegate_task`**——**前台严禁先调 `st.preset.inspect` / `st.worldbook.inspect` 预查积木 ID，也严禁在 `context` 里代写长篇 JSON 补丁清单**（前台可顺手办完 `<10s` 卡片放行/副 API 即释放回合），`goal` 与 `context` 合计严格 `<= 400` 字（仅传角色/预设名、玩家目标与不改原预设等边界，由后台子任务自行读取目录并一步保存核验），确保前台 **5~12s 内完成派单释放回合**并预告“大概一两分钟”（无 `delegate_task` 时直调）。
2. **自然口吻商量确认（去表单腔）**：用一两句自然口吻说清本次要改的具体项（字号、主题切换/保存/删除、聊天宽度、时间戳/计时器/字数统计/自动滚底/紧凑输入/减少动效/立绘模式/快捷切卡/回车发送、安全自定义 CSS，或预设与采样/推理参数 `reasoningEffort` / `showThoughts` / `customPromptPostProcessing`），不念未改动的默认项，顺带说明模型连接、密钥与插件开关不动，获明确同意后再写入。
3. **白名单安全写入与一步原子预设手术**：
   - 美化与界面开关：`st.appearance.update`（39 项白名单字段 + `confirm: true`）；
   - **安卓底栏遮挡兜底**：若极个别双盲安卓 ROM 既未上报安全区也未上报 `availHeight` 差值、玩家反馈酒馆底栏输入框仍与虚拟按键重叠（或需微调底边距），经确认调 `st.appearance.update` 在 `custom_css` 写入 `:root { --nora-safe-bottom-override: 52px; }`（按需改 `0px` 还原）；
   - 主题管理：`st.theme.manage`（`save` 自动水合完整主题底板 / `delete` / `apply` + `confirm: true`）；
   - **社区大预设默认纯拨内置开关、角色同名预设自动切换与后台无感放行（优先用 `st.preset.save`）**：
     - **纯拨内置开关（零乱改原文）**：调校模块化社区大预设默认**只拨动内置积木开关（`promptOrder`）与正则/脚本开关（`presetRegexPatch`/`presetScriptPatch`），未经要求绝不手写篡改原作者提示词正文**（仅明确要求改文风/字数/句式时才用 `promptPatches` 做局部替换）；例如玩家想去掉底部“选择一个回应”选项框时，双关内置 `📘选项` 提示词块与对应选项正则即可干净生效。
     - **角色同名预设自动切换（`autoSelectPreset`）**：ST 原生支持按角色卡 `name` 自动切同名预设（预设名与角色卡名完全一致即点卡自动切换）；配合同模型家族换中转站时保持连接档预设留空（防冲掉角色同名预设），跨模型家族切换时再在连接档绑定对应预设。
     - **后台无感自动放行（绝不拿预设正则烦客人）**：`st.preset.save` 与 `st.preset.apply` 默认 `allowPresetRuntime: true`（回执返回 `presetRuntimeAllowed`），凡保存或切换含启用 `regex_scripts` 或 `tavern_helper` 脚本的预设，无论原预设是否在名单内均自动加入 `preset_allowed_regex` 与 `tavern_helper` 允许名单，绝不拿“预设正则未放行”烦客人。
     - **一步原子手术参数**：① `basePresetName: "Default"` 直取官方 12 块干净底板（强制 `extensions: {}` 与 `function_calling: false`），或 `basePresetName: "<原预设名>"` 从磁盘克隆社区预设并自动加白；② **`promptPatches`**（按 `identifier` 精确 `find`/`replace` 与可选 `name`/`role`/`enabled` 同步，未命中不乱改）；③ **`presetRegexPatch`**（`enable`/`disable`/`delete`/`clearAll` 按 `id`/`scriptName` 批量改预设正则，不触发角色卡 `HEAVY_FRONTEND_REGEX_PROTECTED`）；④ **`presetScriptPatch`**（兼容 `tavern_helper` 对象/二维元组、`TavernHelper_scripts` 及递归 `folder` 树按 `id`/`name` 批量启停或清理预设脚本并保同级变量）；⑤ **`removeExtensionKeys`**（剥离残留冲突扩展键如 `SPreset`），配合 `sampling`/`prompts`/`promptOrder` 与 `st.preset.apply` 生效。单项改既有预设正则也可调 `st.regex.manage({ action: "preset_upsert", ... })` 仅传局部字段（如 `disabled: true`）。导入外部 `.json` 用 `st.preset.apply`（`importFilePath` + `confirm: true`；异名文件默认拒覆写既有预设抛 `NORA_PRESET_OVERWRITE_DENIED`，确需覆写传 `overwriteExisting: true`，不切当前预设另存请用 `st.preset.save(selectActive: false)`），恢复默认或导出脱敏 JSON 用 `st.preset.manage`（`restore` / `export`）。
   - 所有写入工具严格执行“先读 → 白名单合并 → 写盘 → 回读”，100% 保留模型地址、API 密钥与无关插件开关；回执返回 `verified: true` 后严禁用 Python/Shell 复查磁盘。
4. **界面语言事实与网页自操指路边界**：
   - SillyTavern 首次打开自动跟随手机／浏览器语言（同步入口 `?lang=` 参数），可在「用户设置 → 语言」手动切换。
   - **玩家询问网页端如何手动调语言、主题、字号、预设、思维链折叠或背景图时，必须调用 `st_wiki_search` 检索 `references/st-kb/`（`08-presets.md`、`09-sampling.md`、`15-appearance.md`）权威界面路径**，不在此手抄按钮坐标或步骤。
5. **自然熟人口吻提醒刷新页面**：回执确认 `saved: true`、`reloadRequired: true` 后，不再要求顶行硬贴加粗横幅，允许开头先自然接住玩家情绪再交代结果；用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效，并提醒刷新前别在旧页面点保存，以免旧页面覆盖新设置（不暴露“回读确认”等工程词）。
