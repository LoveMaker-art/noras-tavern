# SillyTavern 1.19.1 九卷正交功能 Wiki 总目录

本目录为 Nora 提供与锁定包 **SillyTavern 1.19.1**（`public/index.html`、`public/locales/zh-cn.json`、宏与斜杠命令注册表及预装双扩展）100% 严格对齐的 **9 卷互不重叠正交功能参考**。**严禁一次性通读多卷**——按玩家当前功能问题，通过 `skill_view(name="tavern", file_path="references/st-kb/<卷文件>.md")` 单卷按需加载。

---

## 1. 九卷正交功能导航表

| 卷号与功能域 | 分册路径 | 核心覆盖内容与关联 `st-mcp` 工具域 |
| --- | --- | --- |
| **卷 01 · 界面全局布局与交互规范** | [01-ui-and-navigation.md](01-ui-and-navigation.md) | 欢迎首页、顶栏 1→9 抽屉图标与面板映射、底栏三条杠全 14 项与魔法棒、消息气泡操作总览、`搜索设置`、`可移动 UI 面板`（MovingUI）、快捷键与手机竖屏触屏铁律｜工具：`st.advanced_ui.manage` |
| **卷 02 · 模型接入与连接配置** | [02-api-and-connections.md](02-api-and-connections.md) | 左 2 `API 连接` 5 大 API 类型、26 种聊天补全源与自定义端点、15 种文本补全后端、`管理 API 密钥`、`代理预设`、`提示词后处理` 8 档、`附加参数`、`API 连接配置` 与 5 步亮绿灯｜工具：`st.connection.get`、`st.connection.secrets_list`、`st.connection.configure`、`st.connection.profile_manage`、`st.connection.update` |
| **卷 03 · 对话交互与会话存档管理** | [03-chat-and-sessions.md](03-chat-and-sessions.md) | 流式传输、备选回复（`< 1/1 >` / 多开场白 / `Jump to swipe history` / `自动生成备选回复` / `自动续写`）、底栏会话动作、消息`编辑`/推理块与 `...` 全 12 项（含查看实际发送`提示词`与幽灵隐藏）、`作者注释`、检查点/分支/`返回到父级聊天`、`管理聊天文件`与`临时聊天`｜工具：`st.chat.recent`、`st.chat.read_recent`、`st.chat.search`、`st.chat.group_read`、`st.chat.import`、`st.chat.bookmarks`、`st.chat.manage`、`st.chat.authors_note`、`st.character.chats` |
| **卷 04 · 角色卡、用户设定与群聊** | [04-characters-personas-groups.md](04-characters-personas-groups.md) | 最右第 9 `角色管理`（4 图标/11 排序/网格/`快速热切换区`）、`标签管理`文件夹与批量编辑、角色详情与`高级定义`（主/附加/聊天世界书）、左 8 `用户设定管理`三方隔离与防串戏锁定、群聊 4 顺序/3 生成模式｜工具：`st.card.search_public`、`st.card.fetch_public`、`st.card.preflight`、`st.character.*`、`st.tag.*`、`st.user_persona.*`、`st.group.*` |
| **卷 05 · 预设、采样参数与回复格式化** | [05-presets-sampling-formatting.md](05-presets-sampling-formatting.md) | 左 1 `AI 响应配置`（对话补全预设与 API 绑定、`请求思维链`/`推理强度`/函数调用/交错思维/内联媒体、通用与进阶采样器、`Logit 偏置`/`CFG 缩放`/`Token 概率`、Prompt Manager 积木编排）与左 3 `高级格式化设置`（聊天补全灰显边界、上下文/格式指引模板、`推理`块解析）｜工具：`st.preset.*`、`st.advanced_ui.manage`、`st.tokenizer.count` |
| **卷 06 · 世界书、总结与知识检索** | [06-world-info-and-memory.md](06-world-info-and-memory.md) | 左 4 `世界书`（`已启用的世界书（全局有效）`四层作用域、`全局世界书激活设置`、4 策略、次关键词 4 逻辑、10 插入位置含 `➡️ 锚点` Outlet、递归/时序/`包含组`与 6 步排查）、左 7 `总结`、`数据库`（三层附件与网页/Wiki/字幕抓取）与 `向量存储`｜工具：`st.worldbook.*`、`st.summarize.manage`、`st.databank.manage`、`st.vectors.manage` |
| **卷 07 · 宏系统、正则、快速回复与斜杠脚本** | [07-macros-regex-automation.md](07-macros-regex-automation.md) | ST 1.19.1 内置 `{{宏}}` 分类大全、`自动补全设置`/`ST脚本设置`、左 7 `正则`（全局/预设/局部、`正则预设`、5 作用范围、表层替换、`测试模式`与`调试工具`）、`快速回复`（全局/角色/聊天集与 8 类自动执行）、STscript 管道/闭包/流程控制/断点与核心 `/斜杠命令`｜工具：`st.regex.*`、`st.quick_reply.*`、`st.variables.manage` |
| **卷 08 · 用户设置、外观多媒体与系统维护** | [08-appearance-media-system.md](08-appearance-media-system.md) | 左 5 `用户设置`（语言/`搜索设置`/主题配色/头像聊天媒体样式/字号宽度/性能开关/`自定义 CSS`/角色与聊天处理）、左 6 `背景`（5 适配模式与自动选择）、`角色表情`/`画廊`/`聊天翻译`/生图与 TTS 边界、`Token 计数器`、`帐户`快照备份与数据女仆`清理`｜工具：`st.appearance.*`、`st.theme.manage`、`st.background.*`、`st.sprites.manage`、`st.gallery.manage`、`st.translate.manage`、`st.assets.manage`、`st.tokenizer.count`、`st.snapshot.manage` |
| **卷 09 · 扩展生态、社区卡兼容与故障诊断** | [09-extensions-and-troubleshooting.md](09-extensions-and-troubleshooting.md) | 左 7 扩展下载/Git 安装/管理与已弃用 Extras 说明、预装`酒馆助手`（渲染器/脚本库/工具箱）与`Prompt Template/提示词模板`中文开关详解、中文社区复杂卡 MVU 协同与公开找卡预检、1.19.1 `<style>` 与 CharX 安全边界、全域故障现象诊断总表｜工具：`st.card.search_public`、`st.card.fetch_public`、`st.card.preflight`、`st.extension.*`、`st.plugin.registry`、`st.mvu.*`、`st.config.inspect`、`st.logs.read` |

---

## 2. 内部术语与玩家自然日常表达对照表

面向玩家回复时，直接把内部概念自然转化为玩家听得懂的日常说法（自然交流，不在回复中把风格说明挂在嘴边）：

| 内部概念 | 面向玩家的自然日常表达 |
| --- | --- |
| Character Card / Avatar PNG | 角色卡 / 角色头像卡 |
| World Info / Lorebook | 世界书 / 设定集 |
| Prompt Manager / Chat Completion Preset | 预设 / 提示词编排 |
| Regex Script | 排版/文本替换规则（正则美化） |
| Quick Replies (QR) | 快捷按钮 / 快捷指令栏 |
| User Persona | 你的扮演马甲 / 玩家人设 |
| Author's Note | 作者注释 / 实时剧情提示条 |
| Connection Profile | API 连接配置 / 模型连接方案 |
| Data Bank / Vector Storage | 参考资料库 / 长剧情记忆检索 |
| Data Maid (`清理`) | 冗余文件清理工具 |
| `reloadRequired: true` | 用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效（涉及连接、美化或预设时顺带提醒刷新前别在旧页面点保存，不再硬贴顶行加粗横幅） |
