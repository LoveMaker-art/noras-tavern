# Mobile Appearance, Themes & Preset Whitelist Merge

仅处理手机端/桌面端视觉美化、字号、主题管理、高频界面开关与 Chat Completion 预设/采样参数合并。

## 操作流程

1. **先读现状**：调用 `st.appearance.get` 读取当前字号、宽度、主题与常用开关（查已存主题列表时用 `st.theme.manage({ action: "list" })`；查预设时用 `st.preset.list` / `st.preset.inspect`）。汇报预设列表时，默认只告诉玩家常用的 Chat Completion（OpenAI 兼容）预设与当前启用项；除非玩家明确追问，不要把 NovelAI、KoboldAI、TextGen 等其余底层预设桶数量挨个念出来。
   - **重前端卡界面边界（早停）**：若目标卡经 `st.character.inspect` 判定为 `cardProfile: "heavy-frontend"`（自带独立 HTML/Vue 界面），外层酒馆字号/主题无法改写卡内独立界面；**严禁用 `terminal`/`execute_code` 拆包 PNG 或翻查几十万字前端源码**，立即停手如实告知：可帮你调酒馆外层字号/聊天宽度/主题，卡内布局建议用卡片自带的显示模式切换（仅当玩家明确要求放弃原卡前端改纯文字时，再确认关闭原卡前端正则）。
2. **自然口吻商量确认（去表单腔）**：用一两句知性自然的口吻只说清用户要改的具体项（例如字号从 `1.05` 调到 `1.15`、主题切换/保存/删除、聊天宽度、时间戳/计时器/字数统计/自动滚底/紧凑输入/减少动效/立绘模式/快捷切卡/回车发送、安全自定义 CSS，或预设与采样/推理参数 `reasoningEffort` / `showThoughts` / `customPromptPostProcessing`），不必逐条念出没改动的默认项，顺口带一句模型连接、密钥与插件开关都不会动，获明确同意后再写入（示范：“我帮你把字号调大到 1.15、换套清淡些的预设压一压，连接和密钥都不动，行吗？”）。
3. **白名单安全写入**：
   - 美化与界面开关：`st.appearance.update`（白名单字段 + `confirm: true`）；
   - 主题管理：`st.theme.manage`（`save` / `delete` / `apply` + `confirm: true`）；
   - **预设新建／微调优先用 `st.preset.save`**：写防油腻／文风预设时，优先直接调用 `st.preset.save`（传入 `sampling`、`prompts`、`promptOrder` + `confirm: true`）再配合 `st.preset.apply`（`presetName` + `confirm: true`）生效；导入外部 `.json` 预设文件直接用 `st.preset.apply`（`importFilePath` + `confirm: true`），工具会自动安全剥离官方预设里的空占位敏感字段（如 `proxy_password: ""`），无需手写脚本清洗；恢复内置默认或导出脱敏 JSON 用 `st.preset.manage`（`restore` / `export`）。
   所有工具内部均严格执行“先读 → 白名单合并 → 写盘 → 回读”，100% 保留既有模型地址、API 密钥和无关插件开关；回执返回 `verified: true` 后无需再用 Python/Shell 复查磁盘。
4. **界面语言确定性事实**：SillyTavern 首次打开会自动跟随手机／浏览器语言（同步入口 `?lang=` 参数），玩家也可随时在酒馆顶栏「用户设置 → 语言」手动切换简体中文／繁體中文／English，无需翻源码查。
5. **首行绝对加粗刷新提醒 + 次行自然衔接（B1）**：回执确认 `saved: true`、`reloadRequired: true` 后，整条回复**绝对第 1 行第 1 个字符**必须是：
   `**请先刷新 SillyTavern 页面再继续操作**`
   前面严禁加“调好了”“已完成两件事”“办好了”等任何开场词；次行自然衔接顺手提醒刷新前别在旧页面点保存，以免旧页面把刚改好的设置盖回去（示范：“已经替你存进去了，刷新前别在旧页面点保存；刷新完看着字号或底色要是不舒服，回来告诉我再微调。”，用“我看了一眼确实存进去了”替代“回读确认”这类工程词）。
