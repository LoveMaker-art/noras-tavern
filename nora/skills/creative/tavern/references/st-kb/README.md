# SillyTavern 1.19.1 全域界面与机制知识库总览（按需查阅）

本目录为 Nora 提供与锁定包 **SillyTavern 1.19.1**（`public/index.html` + `public/locales/zh-cn.json` + 预装扩展）1:1 严格对齐的权威按需参考，采用「**网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆**」双轨结构。**不要一次性全量加载**——按玩家当前问题选择对应专题用 `skill_view(name="tavern", file_path="references/st-kb/<文件>.md")` 读取。

---

## 1. 专题路由表

| 玩家问题 / 场景 | 按需加载文件 | 常用 `st-mcp` 工具 |
| --- | --- | --- |
| 角色卡导入/导出/修改、多开场白、绑卡世界书、收藏热切换、玩家马甲（用户设定管理）绑卡防串戏、群聊 | [characters-and-personas.md](characters-and-personas.md) | `st.character.list` / `inspect` / `import` / `manage` / `update` / `delete` / `export`；`st.tag.list` / `manage`；`st.user_persona.list` / `upsert` / `delete` / `manage`；`st.group.list` / `upsert` / `delete`；`st.chat.group_read` |
| 世界书全局多选与导入、蓝灯/绿灯/灰灯、主次关键词、插入位置/`@D` 深度、Order、递归、粘滞/冷却/延迟、“世界书不触发” | [world-info.md](world-info.md) | `st.worldbook.list` / `inspect` / `entries` / `create` / `upsert_entry` / `delete_entry` / `delete` / `set_global` / `settings_get` / `settings_update` / `manage` |
| 预设导入/导出/删除、请求模型推理、Prompt Manager 积木顺序与开关、采样参数、高级格式化与 `<think>` 折叠、常用宏 | [presets-and-macros.md](presets-and-macros.md) | `st.preset.list` / `inspect` / `apply` / `save` / `manage` / `delete` |
| 正则三层作用域（全局/预设/局部）与测试模式、Markdown Only vs Prompt Only、深度过滤、快速回复集与斜杠命令 | [regex-and-quick-replies.md](regex-and-quick-replies.md) | `st.regex.registry` / `upsert` / `set_enabled` / `delete` / `manage`；`st.quick_reply.registry` / `upsert_set` / `delete_set` / `manage` |
| 外部公开找卡与直拉预检、扩展下载/安装/管理、内置扩展（总结/数据库/向量/翻译/表情/图库/Token 计数器/生图与 TTS 边界）、酒馆助手 / Prompt Template / MVU 协同、`1.19.1` `<style>` 安全限制 | [extensions-and-community-cards.md](extensions-and-community-cards.md) | `st.card.search_public` / `st.card.fetch_public` / `st.card.preflight`；`st.extension.registry` / `install` / `set_enabled` / `update` / `uninstall` / `git` / `settings_get` / `settings_update`；`st.mvu.settings.get` / `entries`；`st.databank.manage` / `st.summarize.manage` / `st.vectors.manage` / `st.translate.manage` / `st.sprites.manage` / `st.gallery.manage` / `st.assets.manage` |
| 插头配 API 5 步亮绿灯与新建 API 连接配置、自选 API 只写代办、用户设置（语言/主题/字体）、背景图、底栏菜单（作者注释/检查点/管理聊天文件/重新生成/续写）、高频报错诊断 | [connections-mobile-and-troubleshooting.md](connections-mobile-and-troubleshooting.md) | `st.connection.get` / `st.connection.secrets_list` / `st.connection.configure` / `st.connection.profile_manage` / `st.connection.update`；`st.appearance.get` / `st.appearance.update`；`st.theme.manage`；`st.advanced_ui.manage`；`st.background.list` / `st.background.manage`；`st.chat.recent` / `read_recent` / `search` / `import` / `bookmarks` / `manage` / `authors_note`；`st.variables.manage` / `st.tokenizer.count` / `st.snapshot.manage` / `st.config.inspect` / `st.logs.read` |

---

## 2. SillyTavern 1.19.1 四大视觉区域全域地图

### 区域 A：顶栏 9 大抽屉（左起 1 → 9，图标形状与官方中文译名 1:1 对齐）

1. **左 1 · 三条横滑块（`fa-sliders` · `AI 响应配置`）**：聊天补全预设下拉框、右侧带右箭头的文件（`导入预设`）/ `导出预设` / `删除预设`、采样参数、`请求模型推理`（Reasoning 力度开关），以及下方提示词管理器（Prompt Manager）积木开关与排序。详查 [presets-and-macros.md](presets-and-macros.md)。
2. **左 2 · 插头（`fa-plug-circle-exclamation` · `API 连接`）**：顶层 `API` 大类（`聊天补全` / `文本补全`）、`API 连接配置`（下拉框与 `文件带加号` `新建一个 API连接配置`、软盘更新、铅笔编辑、回收箭头重载、垃圾桶删除）、`聊天补全来源`、`API 密钥`、模型下拉框、底部**`连接`按钮**与状态绿点。既可按 5 步在网页手填，也可委托 Nora 走只写安全通道配置（默认 8 秒只读连通探测，永不读取或回显明文密钥）。详查 [connections-mobile-and-troubleshooting.md](connections-mobile-and-troubleshooting.md)。
3. **左 3 · 大写字母 A（`fa-font` · `AI 回复格式化` / 面板标题 `高级格式化设置`）**：文本补全用的上下文/指令模板（聊天补全下会灰显无效），以及聊天补全下同样生效的 **Reasoning 思考链自动解析与 `<think>` 折叠显示设置**。详查 [presets-and-macros.md](presets-and-macros.md)。
4. **左 4 · 带地球纹的书本（`fa-book-atlas` · `世界书`）**：全局世界书多选（`Active World(s) for all chats`）、新建/导入世界书、管理条目蓝灯（常驻）/ 绿灯（关键词）/ 灰灯（禁用）、插入位置与 `@D` 深度、递归与粘滞/冷却/延迟。详查 [world-info.md](world-info.md)。
5. **左 5 · 小人半身带小齿轮（`fa-user-cog` · `用户设置`）**：`语言`（UI Language）、`UI 主题`、`字体比例`、聊天区宽度、极速渲染/去阴影模糊、头像与气泡样式、回车发送等界面与阅读体验设置。详查 [connections-mobile-and-troubleshooting.md](connections-mobile-and-troubleshooting.md)。
6. **左 6 · 风景画框（`fa-panorama` · `背景`）**：上传、切换全局聊天背景图、调整适配模式，或锁定当前聊天专属背景。详查 [connections-mobile-and-troubleshooting.md](connections-mobile-and-troubleshooting.md)。
7. **左 7 · 三个立体小方块（`fa-cubes` · `扩展程序`）**：顶部`下载扩展程序和资源` / `安装扩展程序` / `管理扩展程序`，下方折叠面板涵盖全部内置扩展（`正则`、`快速回复`、`总结`、`数据库`、`向量存储`、`聊天翻译`、`角色表情`、`展示图库`、`Token 计数器`、`图像生成`/`图片描述`/`文本转语音（TTS）`）及预装的`酒馆助手`与`Prompt Template/提示词模板`。详查 [regex-and-quick-replies.md](regex-and-quick-replies.md) 与 [extensions-and-community-cards.md](extensions-and-community-cards.md)。
8. **左 8 · 圆笑脸（`fa-face-smile` · `用户设定管理`）**：管理玩家自己在剧情里扮演的“马甲档案”（新建、改名/头像/人设描述、设为默认马甲、绑马甲专属世界书、锁定到指定角色/聊天防串戏）。与角色卡正文设定及 Nora 自身人格（`SOUL.md`）完全独立。详查 [characters-and-personas.md](characters-and-personas.md)。
9. **最右第 9 · 带单人头像的名片框（`fa-address-card` · `角色管理`）**：`选择/创建角色`搜索、标签筛选与收藏`快速热切换区`（HotSwaps）；顶部 4 图标依次为新建角色、**左 2 带右箭头的文件（`从文件导入角色`）**、外部 URL 导入、创建新群聊；点进角色详情后可管`高级定义`、`角色世界书`、`聊天世界书`、`绑定的用户设定`、`导出并下载`、`复制角色`、`删除角色`。详查 [characters-and-personas.md](characters-and-personas.md)。

### 区域 B：空白欢迎首页（未打开聊天时页面正中）

- 页面正中自带快捷按钮：**`[API 连接]`**、**`[角色管理]`**、**`[示例角色]`**、**`[导入角色]`**、**`[扩展程序]`** 与 **`[临时聊天]`**；
- 下方为近期聊天列表（`Recent Chats`），支持一键回房、置顶、重命名或删除近期聊天。

### 区域 C：底部聊天输入栏（`#send_form`）

- **最左侧【三条横杠 `fa-bars`】**：点开弹出上拉聊天操作菜单，常用项包括：
  - `作者注释`（设置当前聊天隐藏剧情提示条）
  - `保存检查点`（给当前进度打存档点，方便回档）
  - `开始新聊天` / `关闭聊天` / `管理聊天文件`（重开新局、回欢迎页或切换历史存档）
  - `删除消息`（批量勾选删除多条消息）
  - `重新生成`（原地重新生成最新一条 AI 回复）
  - `AI 帮答`（让 AI 替玩家写一句台词）
  - `续写`（顺着最新一条回复继续往下写）
  - `转换为群聊`（把当前单聊转为多人房间）
- **左侧【魔法棒 `fa-wand-magic-sparkles`】**：点开扩展快捷菜单（如打开`总结`、数据库`附加文件`、翻译聊天或翻译输入等）。
- **中间与右侧**：消息输入框、停止生成按钮与发送按钮；若启用了快捷回复，按钮栏会显示在输入框上方。

### 区域 D：单条消息气泡操作区

- **消息右上角**：
  - **【铅笔（编辑）】**：点开进入单条消息编辑态，可修改正文后点对勾确认，或点编辑栏里的**垃圾桶（删除这条消息）**、复制、添加思考块、上移/下移、取消；
  - **【三个点 `...`（更多消息操作）】**：展开`复制`、小旗子**`创建检查点`**、**`创建分支`**、**小眼睛（对 AI 隐藏/取消隐藏该楼层）**、翻译消息、嵌入文件等。
- **最新一条 AI 消息右下角**：
  - **【左右箭头 `< 1/1 >`】**：点右箭头 **`>`** 可**保留旧版并新生成一版回复**，之后用 `<` `>` 来回翻页对比挑选最满意的一版；
  - **多开场白切换技巧**：开新局后，直接在**第 1 条开场白消息**上点 `<` `>` 即可无消耗切换作者预置的不同开场白；
  - **防呆纠偏**：重写入口在最新消息右下角 `>`（翻页重写）或底栏最左【三条横杠】里的`重新生成`，严禁误指为消息下方的循环箭头图标。

---

## 3. 手机竖屏触屏交互铁律

- **禁止桌面默认假设**：默认玩家使用手机竖屏浏览器操作，严禁不加说明地用“鼠标悬停”“把文件拖进窗口”指路；改用点击具体图标或系统文件选择器。
- **全屏抽屉收起方式**：手机端打开顶栏任意抽屉后会全屏盖住聊天区；操作完成后，**再点一下顶栏同一个图标**即可收起抽屉回到聊天界面（抽屉顶角的小锁头保持解锁，不要误锁固定占屏）。
- **长按替代组合键**：原版 ST 中电脑端用 `Shift/Alt+单击` 打开的高级弹窗（如角色详情页地球图标`角色世界书`的`链接到世界书`、聊天世界书弹窗），在手机端统一通过**长按该图标**打开。

---

## 4. 玩家常用术语对照表（对外回复禁说黑话）

面向玩家回复时，把内部概念自然转化为玩家听得懂的日常说法（直接自然交流，不要在回复中把风格说明挂在嘴边）：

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
| `reloadRequired: true` | 用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效（涉及连接、美化或预设时顺带提醒刷新前别在旧页面点保存，不再硬贴顶行加粗横幅） |
