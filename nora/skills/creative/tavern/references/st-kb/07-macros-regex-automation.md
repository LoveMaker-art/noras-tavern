# 卷 07：宏系统、正则、快速回复与斜杠脚本（ST 1.19.1）

> **定位与职责**：本卷唯一承载 SillyTavern `1.19.1` 的动态文本替换与自动化脚本体系，包括全量内置 `{{宏}}` 分类大全、`自动补全设置` 与 `ST脚本设置`、顶栏左 7【`扩展程序`】下的 **`正则`**（三层作用域、`正则预设`、编辑器、测试模式与 `调试工具`）与 **`快速回复`**（三层集合与 8 类自动执行事件）、STscript 管道/闭包/流程控制/断点调试及分域内置 `/斜杠命令` 速查，以及 `st.regex.*` / `st.quick_reply.*` / `st.variables.manage` 工具。

---

## 1. ST 1.19.1 内置 `{{宏}}` 分类大全与解析设置

### 1.1 核心内置宏速查（全部对照 ST 1.19.1 源码宏注册表）

| 分类 | 常用内置宏 | 作用说明 |
| --- | --- | --- |
| **角色与玩家** | `{{char}}`、`{{user}}`、`{{persona}}`、`{{description}}`、`{{personality}}`、`{{scenario}}`、`{{charPrompt}}`、`{{charInstruction}}`、`{{charDepthPrompt}}`、`{{charCreatorNotes}}`、`{{charVersion}}`、`{{greeting}}`、`{{mesExamples}}`、`{{mesExamplesRaw}}`、`{{group}}`、`{{groupNotMuted}}`、`{{notChar}}`、`{{systemPrompt}}`、`{{original}}` | 动态拉取当前角色名、玩家马甲名/人设描述、角色卡字段、群聊成员（含仅未禁言成员）、预设原始系统提示词 |
| **对话状态与上下文** | `{{lastMessage}}`、`{{lastUserMessage}}`、`{{lastCharMessage}}`、`{{lastMessageId}}`、`{{firstDisplayedMessageId}}`、`{{firstIncludedMessageId}}`、`{{currentSwipeId}}`、`{{lastSwipeId}}`、`{{lastGenerationType}}`、`{{input}}`、`{{model}}`、`{{maxContext}}`、`{{maxPrompt}}`、`{{maxResponse}}`、`{{authorsNote}}`、`{{summary}}`、`{{isMobile}}`、`{{hasExtension::名}}` | 读取最新楼层文本与编号、备选页码、输入框草稿（用于快速回复手动注入）、当前模型与上下文限额、作者注释与总结、是否移动端及扩展安装状态 |
| **时间与日期** | `{{time}}`、`{{date}}`、`{{weekday}}`、`{{isotime}}`、`{{isodate}}`、`{{datetimeformat::YYYY-MM-DD}}`、`{{idleDuration}}`、`{{timeDiff::t1::t2}}` | 注入当前时刻、星期、自定义格式时间、玩家距上条消息的挂机时长或两点时间差 |
| **锚点、随机与条件** | `{{outlet::锚点名}}`、`{{random::A::B::C}}`、`{{pick::A::B::C}}`、`{{roll::1d20}}`、`{{reverse::文本}}`、`{{if::条件}}` | 注入对应世界书 `➡️ 锚点` 集合（详见 [06-world-info-and-memory.md](06-world-info-and-memory.md)）、每次重抽随机项（`random`）vs 绑定会话固定抽选（`pick`）、TRPG 掷骰与条件求值 |
| **局部与全局变量** | `{{getvar::k}}`、`{{setvar::k::v}}`、`{{addvar::k::v}}`、`{{incvar::k}}`、`{{decvar::k}}`、`{{hasvar::k}}`、`{{deletevar::k}}`；以及全局版 `{{getglobalvar::k}}`、`{{setglobalvar::k::v}}`、`{{addglobalvar::k::v}}`、`{{incglobalvar::k}}`、`{{decglobalvar::k}}`、`{{hasglobalvar::k}}`、`{{deleteglobalvar::k}}` | 读写、追加、自增/自减、判存在与删除当前聊天局部变量或跨聊天全局变量 |
| **注释与空白控制** | `{{//::注释内容}}`、`{{comment::注释内容}}`、`{{trim}}`、`{{newline}}`、`{{space}}`、`{{noop}}` | 插入发送前自动剥离的作者注释、裁剪相邻多余换行/空白或插入显式换行与空格 |

### 1.2 `自动补全设置` 与 `ST脚本设置`（顶栏左 5 `用户设置`）

- **`自动补全设置`**：控制输入框键入 `/命令` 或 `{{宏}}` 时的弹窗时机（`不显示` / `输入长度 > 1` / `始终显示`）、是否在所有支持宏的文本框开启（关闭时仅在展开编辑器或按 `Ctrl+Space` 弹出）、匹配策略（`以此开始：` / `包括` / `模糊`）、配色主题、确认键（`使用 Tab 或 Enter 选择` / 仅 Tab / 仅 Enter）、字号与宽度（`聊天输入框` / `整个聊天宽度` / `全窗口宽度`）。
- **`ST脚本设置`**：配置 STscript 解析器默认标志，包括**严格反斜杠转义**，以及**阻止 `{{getvar::}}` / `{{getglobalvar::}}` 变量值内的文字宏被二次自动求值**（使变量里存的字面宏保持原样，避免意外递归展开）。

---

## 2. 顶栏左 7（`扩展程序`）→ `正则`（Regex）

点击顶栏左起第 7 个**【三个立体小方块 `fa-cubes` · `扩展程序`】**，展开 **`正则`** 面板（手机端改完再点左 7 方块图标收起）。

### 2.1 三层作用域与 `正则预设`

1. **三层作用域（支持在操作菜单里 `移至全局` / `移至预设` / `移至局部`）**：
   - **`全局正则`**（`新建全局正则`）：对所有角色与聊天生效，适合通用思考块清洗、引号排版统一；
   - **`预设正则`**（`新建预设正则`）：随当前聊天补全预设切换生效，导入含内置正则的预设时系统会询问是否启用；
   - **`局部正则`**（`新建局部正则`）：绑定在当前角色卡内部，随卡导出（常用于该卡专属状态栏、手机气泡界面；**注意群聊内无法直接编辑角色局部正则**）。
2. **`正则预设`**（Regex Presets）：支持把多组正则的启停开关状态打包成方案一键切换，提供 `创建新预设`、`更新已有预设`、`重新应用当前预设`、`删除当前预设`，顶部亦支持 `导入正则` 与 `批量编辑`。

### 2.2 `正则表达式编辑器` 关键字段

点击规则铅笔图标打开 **`正则表达式编辑器`**：

| 中文界面字段 | 含义与防呆要点 |
| --- | --- |
| **`脚本名称`** / **`查找正则表达式`** | 规则标识与 JS 正则表达式（支持 `/pattern/flags` 修饰符） |
| **`替换为`** | 替换模板：用 **`{{match}}`** 代表完整匹配文本，`$1`/`$2` 代表捕获组（`{{match}}` 为正则替换专用占位符） |
| **`修剪掉`**（Trim Out） | 在正式替换之前，先从匹配结果中全局剔除不需要的片段（每行一条） |
| **`作用范围`**（5 类多选） | **`用户输入`**、**`AI 输出`**、**`快捷命令`**（STscript 发出的消息）、**`世界书`**（**必须同时勾选“仅影响后端提示词”**）、**`推理`**（勾选“仅影响后端提示词”时影响提示词里的推理内容） |
| **`表层替换`**（核心区分！） | **`仅影响显示`**（Markdown Only）：**只改网页渲染外观、不改发给模型的原文**（状态栏美化必选）；**`仅影响后端提示词`**（Prompt Only）：**只清洗发给模型的上下文、不改玩家看到的画面**（剔除旧楼层冗余 HTML 省 Token 必选）；**两项都不勾 = 永久改写聊天记录原文（不可逆，慎用）** |
| **`在编辑时运行`** | 手动编辑消息后重新执行本规则（美化/清洗类建议开启） |
| **`最小深度`** / **`最大深度`** | 按距最新消息的楼层深度过滤生效范围（最新消息为 `0`；如设最小深度 `1` 可实现“最新一条保留完整状态栏，旧楼层自动折叠或清理”） |
| **`正则表达式查找时的宏`** | `不替换` / `替换（原始）` / `替换（转义）`——匹配包含 `{{char}}` / `{{user}}` 动态名称时使用 |

### 2.3 `测试模式`、高级 `调试工具` 与冲突排查

- **`测试模式`**（编辑器内开关）：展开 `输入` / `输出` 预览框，粘贴样例文本即可零 Token 实时核对单条规则替换结果。
- **`调试工具`**（面板顶部按钮）：面向多条正则叠加排障的高级工作台：
  - 查看当前全部 **`激活的规则`**、拖拽调整执行先后并点 **`保存此顺序`**；
  - 在 `测试区域` 填入 `原始输入` 点击 `运行测试`，可切换 **`替换`** / **`高亮`** 与 **`渲染为文本`** / **`渲染为消息`**，并展开 **`逐步转换`** 逐条定位究竟是哪一条正则把标签吞掉或改坏。
- **典型故障排查**：
  - **AI 回复整条变空白**：常见于把 `替换为` 留空的规则正则写得过宽且未勾 `仅影响显示`/`仅影响后端提示词`；先用 `调试工具` 或 `st.regex.manage`（`dry_run`）排查；
  - **状态栏露源码 / 样式失效**：检查角色 `局部正则` 是否未启用、是否被上游 `全局正则`/`预设正则` 提前改写标签，或触及 ST `1.19.1` `<style>` 净化策略（详见 [09-extensions-and-troubleshooting.md](09-extensions-and-troubleshooting.md)）。
  - **重前端正则硬保护**：`st-mcp` 对已启用的重前端交互正则强制启用 `HEAVY_FRONTEND_REGEX_PROTECTED` 保护，防止误删或静默禁用导致卡片界面崩溃。

---

## 3. 顶栏左 7（`扩展程序`）→ `快速回复`（Quick Replies V2）

路径：顶栏左 7【`扩展程序`】→ 展开 **`快速回复`**。

1. **核心总控与三层集合**：
   - 勾选 **`启用快速回复`** 后，快捷按钮栏会停靠在底部聊天输入框上方；
   - 可勾选 **`合并快速回复`** 将多个集合合并展示，桌面端可开启 `（在电脑上）展示弹出式按钮`；
   - **三层集合作用域**：
     - **`全局快速回复集`**：所有角色与聊天常驻显示；
     - **`角色快速回复集`**：绑定到特定角色卡（含 `（私密）` 仅该角色可用）；
     - **`聊天快速回复集`**：仅在当前一局聊天生效。
2. **单条按钮配置与 `上下文菜单` 链接**：
   - 支持配置按钮 `标签`、`标题`（悬停提示）、`消息/命令：`（可写纯文本或完整 STscript，编辑框内按 `Ctrl+Enter` 直接试运行）、`颜色` 与 `仅应用颜色作为强调`；
   - 输入框联动开关：**`禁用发送（插入输入字段）`**（点按钮只填进输入框不立刻发送）、**`在输入前放置快速回复`**、**`自动注入用户输入`**（关闭时需在命令里手写 `{{input}}` 决定插入点）；
   - **`上下文菜单`**（Chaining）：可把子按钮集挂载到右键/长按子菜单中形成多级交互菜单。
3. **8 类 **`自动执行`** 事件钩子**（普通手动按钮请保持默认关闭，或勾选 `不触发自动执行`）：
   - `隐形（仅自动执行）`（不在快捷栏露面，仅后台事件触发）；
   - `启动时执行`、`根据用户消息执行`、`根据 AI 消息执行`、`聊天内容改变时执行`、`在新聊天中执行`、`群成员回复起草时执行`、`在消息生成前执行`；
   - 配合 `自动化标识`（Automation ID），可由世界书条目命中时精准唤醒指定快速回复脚本。

---

## 4. STscript 斜杠脚本语法与分域内置命令速查

### 4.1 管道、闭包、变量、流程控制与断点调试

- **管道（Pipe `|`）**：用 `|` 把多条斜杠命令串成流水线，前一条命令的返回值会自动传递给下一条命令继续处理（例如 `/getvar score | /add 10 | /setvar score`）。
- **闭包（Closure `{: ... :}`）**：将一段子脚本包裹在 `{: ... :}` 中，供条件分支、循环或延迟回调按需执行（亦支持 `/closure-serialize` 与 `/closure-deserialize` 序列化）。
- **局部变量与作用域**：
  - 脚本内作用域变量：`/let`（声明当前块局部变量）、`/var`（读写作用域变量）；
  - 聊天/全局变量命令：`/setvar`、`/getvar`、`/addvar`、`/incvar`、`/decvar`、`/flushvar`、`/setglobalvar`、`/getglobalvar`、`/addglobalvar`、`/incglobalvar`、`/decglobalvar`、`/flushglobalvar`、`/listvar`。
- **流程控制与调试**：
  - 条件与循环：`/if`（配合 `else={: ... :}`）、`/while`、`/times`、`/break`；
  - 断点单步调试：在脚本中插入 **`/breakpoint`** 后，执行到该处会自动暂停，底部输入栏右侧随即显现 **`继续执行脚本`**、**`暂停执行脚本`**、**`中止执行脚本`** 按钮（详见 [01-ui-and-navigation.md](01-ui-and-navigation.md)）；
  - 其他控制：`/parser-flag`（切换解析器转义标志）、`/run`（执行指定快速回复或闭包）、`/delay`（毫秒等待）、`/abort` / `/stop`。

### 4.2 分域高频内置 `/斜杠命令` 速查（全部经 ST 1.19.1 注册表核验）

| 功能域 | 常用内置斜杠命令 |
| --- | --- |
| **帮助与交互弹窗** | `/?`（别名 `/help`）、`/echo`（屏幕轻提示）、`/popup`（弹窗展示）、`/input`（弹窗采集用户输入）、`/buttons`（多选按钮弹窗）、`/pass`（透传文本进管道）、`/comment` |
| **对话与楼层操作** | `/send`、`/sendas`、`/sys`（插本地系统提示）、`/continue`、`/regenerate`、`/impersonate`、`/swipe`、`/addswipe`、`/delswipe`、`/hide`、`/unhide`、`/cut`、`/del`、`/chat-jump`、`/chat-reload` |
| **会话、检查点与作者注释** | `/newchat`、`/closechat`、`/tempchat`、`/renamechat`、`/chat-manager`、`/checkpoint-create`、`/checkpoint-go`、`/checkpoint-list`、`/checkpoint-parent`、`/checkpoint-exit`、`/branch-create`、`/note`、`/note-depth`、`/note-frequency`、`/note-position`、`/note-role` |
| **角色、人设与标签** | `/go`（切换角色）、`/char-find`、`/char-get`、`/char-update`、`/persona`（`/persona-set`）、`/persona-get`、`/persona-lock`、`/persona-sync`、`/tag-list`、`/tag-add`、`/tag-remove` |
| **世界书、预设与连接** | `/world`、`/getglobalbooks`、`/getcharbook`、`/getchatbook`、`/createentry`、`/findentry`、`/getentryfield`、`/setentryfield`、`/wi-set-timed-effect`、`/preset`、`/profile`、`/profile-list`、`/api`、`/model`、`/proxy`、`/prompt-post-processing`、`/reasoning-get`、`/reasoning-set` |
| **扩展、媒体与界面** | `/regex`、`/regex-preset`、`/regex-toggle`、`/qr`、`/qr-set`、`/qr-create`、`/summarize`、`/db`、`/db-search`、`/vector-query`、`/translate`、`/speak`、`/imagine`、`/caption`、`/expression-set`、`/show-gallery`、`/count`、`/bg`、`/lockbg`、`/unlockbg`、`/autobg`、`/theme`、`/movingui`、`/resetpanels`、`/tools-list`、`/reload-page` |

---

## 5. 对应 `st-mcp` 工具与护栏

- **正则脚本管理**：
  - 只读：`st.regex.registry`（读取全局正则列表）、`st.character.inspect`（读取角色卡内嵌局部正则）、`st.regex.manage`（`action: "dry_run"`，输入样例文本 ≤8,000 字做安全试跑预览，绝不执行任意 JS）；
  - 写入（强制 `confirm: true`，触发 `HEAVY_FRONTEND_REGEX_PROTECTED` 重前端保护，自动落盘改前滚动快照）：`st.regex.upsert`（`scope: "global" | "character"`）、`st.regex.set_enabled`、`st.regex.delete`、`st.regex.manage`（`reorder` 调整执行顺序、`preset_upsert`/`preset_delete` 管理 `预设正则`）。
- **快速回复管理**：
  - 只读：`st.quick_reply.registry`；
  - 写入（强制 `confirm: true`）：`st.quick_reply.upsert_set`、`st.quick_reply.delete_set`、`st.quick_reply.manage`（`bind_character`/`unbind_character` 绑定角色快速回复集，`add_item`/`update_item`/`delete_item` 增量维护单个按钮）。
- **变量读写管理**：
  - `st.variables.manage`（`get` 只读并自动剥离敏感键；`set`/`delete` 需 `confirm: true` 且硬拦截凭据类键名，支持 `scope: "local" | "global"`）。
