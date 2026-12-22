# SillyTavern 1.19.1 十八篇正交功能 Wiki 总目录

本目录为 Nora 提供与锁定包 **SillyTavern 1.19.1**（`public/index.html`、`public/locales/zh-cn.json`、宏与斜杠命令注册表及预装双扩展）100% 严格对齐的 **18 篇「一独立功能模块一专篇」正交功能参考**。**严禁一次性通读多篇**——按玩家当前功能问题，通过 `skill_view(name="tavern", file_path="references/st-kb/<专篇>.md")` 单篇直读（跨两域可并行读 2 份）。

---

## 1. 十八篇独立功能模块总目录表

| 模块编号与专篇 | ST 1.19.1 界面入口与核心职责 | 关联 `st-mcp` 工具域 |
| --- | --- | --- |
| [01-ui.md](01-ui.md) | 欢迎首页、顶栏 1→9 抽屉图标与面板映射、底栏三条杠全 14 项与魔法棒、消息气泡操作总览、`搜索设置`、`可移动 UI 面板`（MovingUI）、快捷键与手机竖屏触屏铁律 | `st.advanced_ui.manage` |
| [02-api.md](02-api.md) | 左 2 `API 连接`：5 大 API 类型、26 种聊天补全源与自定义端点、15 种文本补全后端、`管理 API 密钥`、`代理预设`、`提示词后处理` 8 档、`附加参数`、`API 连接配置` 与 5 步亮绿灯流程 | `st.connection.get`、`st.connection.secrets_list`、`st.connection.configure`、`st.connection.profile_manage`、`st.connection.update` |
| [03-chat.md](03-chat.md) | 流式与淡入、备选回复（`< 1/1 >` / 多开场白 / `Jump to swipe history` / `自动生成备选回复` / `自动续写`）、底栏发消息控制（重生成/帮答/续写/删楼）、单条消息`编辑`与推理块、`...` `消息操作`全 12 项（含查看`提示词`与幽灵隐藏） | `st.play.snapshot`、`st.chat.recent`、`st.chat.read_recent`、`st.chat.search` |
| [04-sessions.md](04-sessions.md) | 底栏会话切换（`关闭聊天`/`切换面板`/`开始新聊天`/`转换为群聊`）、`作者注释`（位置/深度/频率/角色叠加）、`保存检查点`/`创建检查点` vs `创建分支`与`返回到父级聊天`、`管理聊天文件`与`临时聊天` | `st.chat.authors_note`、`st.chat.bookmarks`、`st.chat.import`、`st.chat.manage`、`st.character.chats` |
| [05-characters.md](05-characters.md) | 最右侧（左 9）`角色管理`：顶部 4 图标（新建/本地导入/外部 URL/建群）、搜索与 11 种排序、网格与`快速热切换区`、`标签管理`文件夹与`批量编辑角色`、角色详情与`高级定义`（主/附加/聊天世界书、多开场白、角色备注与提示词覆盖） | `st.card.create`、`st.card.search_public`、`st.card.fetch_public`、`st.card.preflight`、`st.character.*`、`st.tag.*` |
| [06-personas.md](06-personas.md) | 左 8 圆笑脸 `用户设定管理`（玩家扮演马甲）：三方人设术语隔离、`创建空白用户设定`与备份恢复、`当前人设`工具条与`人设世界书`、5 种描述`插入位置`、`默认`/`角色`/`聊天`三级绑定防串戏 | `st.user_persona.*`、`nora.persona.*`（隔离说明） |
| [07-groups.md](07-groups.md) | 群聊创建与编辑、成员排序/禁言/强制发言/发言队列高亮、4 种`群聊发言顺序`（自然/列表/随机轮流/手动）、3 种`群聊生成处理模式`（交换/合并排除禁言/合并包括禁言）与`合并前缀`/`合并后缀`、`自动模式`轮播 | `st.group.*`、`st.chat.group_read` |
| [08-presets.md](08-presets.md) | 左 1 `AI 响应配置`：顶部`对话补全预设`导入/导出/增删改与 API 绑定、上下文与流式/函数调用/交错思维/内联媒体/助手预填等开关、Prompt Manager 积木编排（内置占位与自定义块/深度/排序/触发器/禁止覆盖）与辅助格式模板 | `st.preset.*` |
| [09-sampling.md](09-sampling.md) | 左 1 `请求思维链`与`推理强度`（6 档）、通用与进阶采样器全表（温度/Top P/Min P/TFS/Mirostat/DRY/XTC/平滑/动态温度/束搜索等、`Logit 偏置`/`CFG 缩放`/`黑名单 Token`/`语法字符串`/`JSON 结构`/`Token 概率`）与左 3 `高级格式化设置`（聊天补全灰显边界、上下文/格式指引/系统提示词模板、`<think>` 推理块解析） | `st.advanced_ui.manage` |
| [10-world-info.md](10-world-info.md) | 左 4 `世界书`：四层作用域与`已启用的世界书（全局有效）`、`全局世界书激活设置`（扫描深度/预算/最小激活与最大递归互斥/排序/匹配开关）、批量整理、4 种策略（蓝/绿/紫/灰灯）、次关键词 4 逻辑、10 种插入位置（含`➡️ 锚点` Outlet）、递归/时序/`包含组`/触发器与 6 步排查 | `st.worldbook.*` |
| [11-memory.md](11-memory.md) | 左 7 内置记忆与检索扩展：`总结`（`主要 API`/WebLLM、3 种提示词生成器、`当前总结`手控）、`数据库`（全局/角色/聊天三层附件、5 种本地格式与网页/Wiki/YouTube 字幕抓取）、`向量存储`（向量源/阈值/分块与聊天·文件·世界书检索） | `st.summarize.manage`、`st.databank.manage`、`st.vectors.manage` |
| [12-regex.md](12-regex.md) | 左 7 `正则`：三层作用域（`全局正则`/`预设正则`/`局部正则`）与`正则预设`、脚本编辑器（`{{match}}`、`修剪掉`、5 类作用范围、`仅影响显示` vs `仅影响后端提示词` vs 永久改写、深度与宏替换）、`测试模式`与高级`调试工具`逐步转换、重前端卡保护 | `st.regex.*` |
| [13-quick-replies.md](13-quick-replies.md) | 左 7 `快速回复`：三层集合（`全局快速回复集`/`角色快速回复集`/`聊天快速回复集`）、`合并快速回复`、按钮与输入联动（`禁用发送（插入输入字段）`/`自动注入用户输入`）、`上下文菜单`级联与 8 类`自动执行`生命周期钩子 | `st.quick_reply.*` |
| [14-macros.md](14-macros.md) | ST 1.19.1 真实已注册内置`{{宏}}`分类速查、`自动补全设置`与`ST脚本设置`、STscript 语法核心（管道 `|`、闭包 `{: ... :}`、作用域变量 `/let`/`/var`、流程控制 `/if`/`/while`/`/times`/`/break`/`/return`、`/breakpoint` 调试）及分域核心`/斜杠命令`速查 | `st.variables.manage` |
| [15-appearance.md](15-appearance.md) | 左 5 `用户设置`（`语言`/`搜索设置`/`UI 主题`含 `Nora Mobile Comfort`/`主题颜色`/头像·聊天·媒体·通知样式/页面宽度·字号·模糊·阴影/性能与聊天偏好/`自定义 CSS`）与左 6 `更改背景图片` → `背景`（5 种适配模式/聊天锁定/文件夹与`自动选择`） | `st.appearance.*`、`st.theme.manage`、`st.background.*` |
| [16-media.md](16-media.md) | 左 7 多媒体内置扩展：`角色表情`（28 情绪槽位与自定义立绘）、`画廊`/`展示图库`、`聊天翻译`（`自动模式` 4 档）、`图像生成`、`图片描述`与 TTS（`选择文本转语音服务商`）及外部服务商密钥能力边界 | `st.sprites.manage`、`st.gallery.manage`、`st.assets.manage`、`st.translate.manage` |
| [17-maintenance.md](17-maintenance.md) | 左 7 / 魔法棒 `Token 计数器`、左 5 `用户设置` → `帐户`（`设置快照`制作与恢复、`下载备份`完整归档、`重置设置`/`重置一切`危险操作边界）与数据女仆（Data Maid：`清理` 9 类扫描与安全清理） | `st.tokenizer.count`、`st.snapshot.manage` |
| [18-extensions.md](18-extensions.md) | 左 7 顶部扩展下载/Git 安装/管理与已弃用 `Extras API`、预装双扩展深度指南（`酒馆助手` `JS-Slash-Runner 4.11.2` 与 `Prompt Template/提示词模板` `ST-Prompt-Template 1.16.3.0`）、社区复杂卡（MVU/状态栏）协同与公开找卡预检、ST 1.19.1 `<style>` 安全边界与全模块故障诊断总表 | `st.extension.*`、`st.plugin.registry`、`st.mvu.*`、`st.config.inspect`、`st.logs.read`、`nora.telemetry.manage` |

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
