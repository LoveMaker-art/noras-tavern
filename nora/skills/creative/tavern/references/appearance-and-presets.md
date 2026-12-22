# Mobile Appearance, Themes & Preset Whitelist Merge

仅处理手机端/桌面端视觉美化、字号、主题管理、高频界面开关与 Chat Completion 预设/采样参数合并。

## 操作流程

1. **先读现状**：
   - 调 `st.appearance.get` 读取当前字号、宽度、主题与常用开关；
   - 调 `st.theme.manage({ action: "list" })` 或 `st.theme.manage({ action: "get", name })` 查看主题列表或 39 项完整主题参数；
   - 调 `st.preset.list`（返回当前生效 `activeSettings` 摘要与全 8 类 `activePresetsByApi`）或 `st.preset.inspect` 读取预设详情。汇报预设列表时，默认只汇报常用的 Chat Completion（OpenAI 兼容）预设与当前生效项；除非玩家明确追问，不逐一展开 NovelAI、KoboldAI、TextGen 等其余底层预设桶。
   - **重前端卡界面边界（早停）**：若目标卡经 `st.character.inspect` 判定为 `cardProfile: "heavy-frontend"`（自带独立 HTML/Vue 界面），外层酒馆字号/主题无法改写卡内独立界面；**严禁用 `terminal`/`execute_code` 拆包 PNG 或翻查前端源码**，立即停手如实告知边界（可调酒馆外层样式，卡内布局用卡片自带切换；仅当玩家明确要求放弃原卡前端改纯文字时再确认关闭原卡前端正则）。
2. **自然口吻商量确认（去表单腔）**：用一两句自然口吻说清本次要改的具体项（字号、主题切换/保存/删除、聊天宽度、时间戳/计时器/字数统计/自动滚底/紧凑输入/减少动效/立绘模式/快捷切卡/回车发送、安全自定义 CSS，或预设与采样/推理参数 `reasoningEffort` / `showThoughts` / `customPromptPostProcessing`），不念未改动的默认项，顺带说明模型连接、密钥与插件开关不动，获明确同意后再写入。
3. **白名单安全写入**：
   - 美化与界面开关：`st.appearance.update`（39 项白名单字段 + `confirm: true`）；
   - 主题管理：`st.theme.manage`（`save` 自动水合完整主题底板 / `delete` / `apply` + `confirm: true`）；
   - **预设新建／微调优先用 `st.preset.save`**：写防油腻／文风预设时，直接调用 `st.preset.save`（传入 `sampling`、`prompts`、`promptOrder` + `confirm: true`，新建预设自动无损继承当前生效或官方默认完整积木底板并返回 `activeSummary`）配合 `st.preset.apply`（`presetName` + `confirm: true`）生效；导入外部 `.json` 预设直接用 `st.preset.apply`（`importFilePath` + `confirm: true`），空占位敏感字段会自动安全剥离；恢复内置默认或导出脱敏 JSON 用 `st.preset.manage`（`restore` / `export`）。
   - 所有写入工具严格执行“先读 → 白名单合并 → 写盘 → 回读”，100% 保留模型地址、API 密钥与无关插件开关；回执返回 `verified: true` 后严禁用 Python/Shell 复查磁盘。
4. **界面语言事实与网页自操指路边界**：
   - SillyTavern 首次打开自动跟随手机／浏览器语言（同步入口 `?lang=` 参数），可在「用户设置 → 语言」手动切换。
   - **玩家询问网页端如何手动调语言、主题、字号、预设、思维链折叠或背景图时，必须调用 `st_wiki_search` 检索 `references/st-kb/`（`08-presets.md`、`09-sampling.md`、`15-appearance.md`）权威界面路径**，不在此手抄按钮坐标或步骤。
5. **自然熟人口吻提醒刷新页面**：回执确认 `saved: true`、`reloadRequired: true` 后，不再要求顶行硬贴加粗横幅，允许开头先自然接住玩家情绪再交代结果；用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效，并提醒刷新前别在旧页面点保存，以免旧页面覆盖新设置（不暴露“回读确认”等工程词）。
