# SillyTavern 1.19.1 结构化知识库总览（按需查阅）

本目录为 Nora 提供原版 **SillyTavern 1.19.1** 的权威按需参考，用于精准解答玩家问题、排查界面/玩法故障与映射 `st-mcp` 受控操作。**不要一次性全量加载**——按用户当前问题选择对应专题用 `skill_view(name="tavern", file_path="references/st-kb/<文件>.md")` 读取。

---

## 1. 专题路由表

| 玩家问题 / 场景 | 按需加载文件 | 常用 `st-mcp` 工具 |
| --- | --- | --- |
| 角色卡导入/修改、多开场白、绑卡世界书、玩家马甲（User Persona）、群聊 | [characters-and-personas.md](characters-and-personas.md) | `st.character.list` / `inspect` / `import` / `update` / `delete` / `export`；`st.user_persona.list` / `upsert` / `delete`；`st.group.list` / `upsert` / `delete` |
| 世界书蓝绿灯、主次关键词、插入位置/`@D` 深度、Order、递归、Sticky/Cooldown/Delay、“世界书不触发” | [world-info.md](world-info.md) | `st.worldbook.list` / `inspect` / `entries` / `create` / `upsert_entry` / `delete_entry` / `delete` / `set_global` |
| 破限/文风预设、Prompt Manager 顺序与开关、采样参数、宏（`{{char}}`/`{{user}}`/`{{getvar}}`）、Text vs Chat Completion | [presets-and-macros.md](presets-and-macros.md) | `st.preset.list` / `inspect` / `apply` / `save` / `delete` |
| 状态栏/美化正则、全局 vs 角色局部正则、Markdown Only vs Prompt Only、深度过滤、快捷回复按钮与斜杠命令 | [regex-and-quick-replies.md](regex-and-quick-replies.md) | `st.regex.registry` / `upsert` / `set_enabled` / `delete`；`st.quick_reply.registry` / `upsert_set` / `delete_set` |
| 外部公开找卡与直拉预检、第三方插件安装/更新/卸载/配置、酒馆助手 / 提示词模板 / MVU 协同、社区卡依赖、`1.19.1` `<style>` 安全限制 | [extensions-and-community-cards.md](extensions-and-community-cards.md) | `st.card.search_public` / `st.card.fetch_public` / `st.card.preflight`；`st.extension.registry` / `install` / `set_enabled` / `update` / `uninstall` / `settings_get` / `settings_update`；`st.mvu.settings.get` / `entries` |
| API 源与自选 API 安全配置、Connection Profiles、手机端美化与背景图、Author's Note、聊天管理、高频报错通俗诊断 | [connections-mobile-and-troubleshooting.md](connections-mobile-and-troubleshooting.md) | `st.connection.get` / `st.connection.secrets_list` / `st.connection.configure` / `st.connection.profile_manage` / `st.connection.update`；`st.appearance.get` / `st.appearance.update`；`st.background.list` / `st.background.manage`；`st.chat.read_recent` / `st.chat.search` / `st.chat.manage` / `st.chat.authors_note`；`st.logs.read` |

---

## 2. SillyTavern 1.19.1 顶栏九大功能入口地图

从左到右，原版 SillyTavern 顶栏 9 个图标对应功能与玩家听得懂的指路方式：

1. **顶部第 1 个（滑块图标 · AI 响应配置）**：Chat Completion / Text Completion 采样参数（温度、Top P、上下文长度、最大回复字数）与 **Prompt Manager（提示词管理器）**；切换/编辑文风与破限预设都在这里。
2. **顶部第 2 个（插头图标 · API 连接）**：选择 API 类型（Chat Completion / Text Completion 等）、服务商源（OpenAI / Claude / Google / DeepSeek / OpenRouter / Custom 等）、模型名与 **Connection Profiles（连接方案）**。玩家既可在酒馆网页填写，也可在对话中委托 Nora 通过只写安全通道配置 Chat Completion 自选 API（默认先做 8 秒只读连通探测再落盘，支持按名称切换或删除旧档；Nora 永不读取或回显已存明文密钥）。
3. **顶部第 3 个（A 字母图标 · AI 响应格式化）**：主要服务 Text Completion（Context Template、Instruct Mode、System Prompt、Tokenizer 与 Reasoning 格式）；Chat Completion 玩家偶尔会在这里调回复格式或思考链显示。
4. **顶部第 4 个（书本图标 · 世界书 World Info）**：管理全局世界书开关、新建/编辑世界书条目、设置蓝绿灯、触发深度与递归扫描参数。
5. **顶部第 5 个（齿轮图标 · 用户设置）**：界面语言、UI 主题、字体缩放、聊天框宽度、快捷渲染（Fast UI）、背景/头像样式、自定义 CSS、自动滚动与手机端排版开关。
6. **顶部第 6 个（画框图标 · 背景图）**：上传、切换或删除聊天背景图，也可按角色锁定专属背景。
7. **顶部第 7 个（拼图/方块图标 · 扩展 Extensions）**：查看已安装扩展、启停开关、安装/更新/卸载第三方插件，以及正则（Regex）、快捷回复（Quick Replies）、总结/记忆、TTS 等扩展设置面板。
8. **顶部第 8 个（笑脸/名片图标 · 玩家人设 Persona Management）**：管理玩家自己在剧情里扮演的“马甲档案”（姓名、外貌背景、默认人设、按角色自动绑定）。注意与 Nora 自身人格（`SOUL.md`）完全独立。
9. **顶部第 9 个（双人/通讯录图标 · 角色管理 Characters & Groups）**：浏览角色卡、导入新卡、编辑角色设定、管理标签/收藏、创建和进入群聊。

---

## 3. 玩家常用术语对照表（对外回复禁说黑话）

面向玩家回复时，必须把内部概念翻译为自然日常、玩家听得懂的表达（直接自然交流，不要在回复中把风格说明挂在嘴边）：

| 内部概念 | 面向玩家的自然日常表达 |
| --- | --- |
| Character Card / Avatar PNG | 角色卡 / 角色头像卡 |
| World Info / Lorebook | 世界书 / 设定集 |
| Prompt Manager / Chat Completion Preset | 预设 / 提示词编排 |
| Regex Script | 排版/文本替换规则（正则美化） |
| Quick Replies (QR) | 快捷按钮 / 快捷指令栏 |
| User Persona | 你的扮演马甲 / 玩家人设 |
| Author's Note | 作者注释 / 实时剧情提示条 |
| Connection Profile | 模型连接方案 |
| `reloadRequired: true` | 用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效（涉及连接、美化或预设时顺带提醒刷新前别在旧页面点保存，不再硬贴顶行加粗横幅） |
