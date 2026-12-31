---
id: "14-macros"
title: "14：ST 1.20.1 宏系统与 STscript 斜杠脚本（ST 1.20.1）"
summary: "内置 {{宏}} 速查、自动补全与 ST 脚本设置、STscript 管道/闭包/变量/流程控制语法，以及分域斜杠命令速查（含 /custom-css 与 /openrouter-providers）。"
keywords: ["宏", "斜杠命令", "stscript", "user", "char", "/setvar", "/custom-css", "/openrouter-providers", "自动补全", "变量"]
---

# 14：ST 1.20.1 宏系统与 STscript 斜杠脚本（ST 1.20.1）

> **定位与职责**：本篇唯一承载 SillyTavern `1.20.1` 的内置 `{{宏}}` 系统、`自动补全设置` 与 `ST脚本设置`、STscript 脚本语法核心（管道 `|`、闭包 `{: ... :}`、作用域变量 `/let`/`/var`、流程控制 `/if`/`/while`/`/times`/`/break`/`/return`、`/breakpoint` 断点调试）及真实已注册分域 `/斜杠命令` 速查。正则表达式详见 [12-regex.md](12-regex.md)，快速回复按钮详见 [13-quick-replies.md](13-quick-replies.md)。

---

## 1. ST 1.20.1 内置 `{{宏}}` 分类大全

以下全部宏名均对照 SillyTavern `1.20.1` 源码宏注册表核验，可在角色卡、预设、世界书、作者注释、快速回复与 STscript 中按需动态求值：

| 分类 | 常用已注册内置宏 | 作用说明 |
| --- | --- | --- |
| **角色与人设** | `{{char}}`、`{{user}}`、`{{persona}}`、`{{description}}`、`{{personality}}`、`{{scenario}}`、`{{charPrompt}}`、`{{charInstruction}}`、`{{charDepthPrompt}}`、`{{charCreatorNotes}}`、`{{charVersion}}`、`{{greeting}}`、`{{mesExamples}}`、`{{mesExamplesRaw}}`、`{{group}}`、`{{groupNotMuted}}`、`{{notChar}}`、`{{systemPrompt}}`、`{{original}}` | 动态拉取当前角色名、玩家马甲名与人设描述、角色卡各字段、群聊成员（含仅未禁言成员）、预设原始系统提示词 |
| **对话历史与模型状态** | `{{lastMessage}}`、`{{lastUserMessage}}`、`{{lastCharMessage}}`、`{{lastMessageId}}`、`{{firstDisplayedMessageId}}`、`{{firstIncludedMessageId}}`、`{{currentSwipeId}}`、`{{lastSwipeId}}`、`{{lastGenerationType}}`、`{{input}}`、`{{model}}`、`{{maxContext}}`、`{{maxPrompt}}`、`{{maxResponse}}`、`{{authorsNote}}`、`{{summary}}`、`{{isMobile}}`、`{{hasExtension::名}}` | 读取最新楼层文本与编号、备选页码、输入框草稿（配合快速回复手动注入）、当前模型与上下文/回复限额、作者注释与总结、是否移动端及扩展安装状态 |
| **时间与计时** | `{{time}}`、`{{date}}`、`{{weekday}}`、`{{isotime}}`、`{{isodate}}`、`{{datetimeformat::YYYY-MM-DD}}`、`{{idleDuration}}`、`{{timeDiff::t1::t2}}` | 注入当前时刻、星期、自定义格式时间、玩家距上条消息的挂机时长或两点时间差 |
| **世界书锚点、随机与条件** | `{{outlet::锚点名}}`、`{{random::A::B::C}}`、`{{pick::A::B::C}}`、`{{roll::1d20}}`、`{{reverse::文本}}`、`{{if::条件}}` | 注入对应世界书 `➡️ 锚点` 集合（详见 [10-world-info.md](10-world-info.md)）、每次重抽随机项（`random`）vs 绑定会话固定抽选（`pick`）、TRPG 掷骰与条件求值 |
| **局部与全局变量** | `{{getvar::k}}`、`{{setvar::k::v}}`、`{{addvar::k::v}}`、`{{incvar::k}}`、`{{decvar::k}}`、`{{hasvar::k}}`、`{{deletevar::k}}`；以及全局版 `{{getglobalvar::k}}`、`{{setglobalvar::k::v}}`、`{{addglobalvar::k::v}}`、`{{incglobalvar::k}}`、`{{decglobalvar::k}}`、`{{hasglobalvar::k}}`、`{{deleteglobalvar::k}}` | 读写、追加、自增/自减、判存在与删除当前聊天局部变量或跨聊天全局变量 |
| **注释与空白裁剪** | `{{//::注释内容}}`、`{{comment::注释内容}}`、`{{trim}}`、`{{newline}}`、`{{space}}`、`{{noop}}` | 插入发送前自动剥离的作者注释、裁剪相邻多余换行/空白或插入显式换行与空格 |

---

## 2. `自动补全设置` 与 `ST脚本设置`

两者位于顶栏左 5【`用户设置`】→ `聊天/消息处理` 下方（总览见 [15-appearance.md](15-appearance.md)）：

- **`自动补全设置`**：控制输入框键入 `/命令` 或 `{{宏}}` 时的自动补全弹窗行为——弹窗时机（`不显示` / `输入长度 > 1` / `始终显示`）、是否在所有支持宏的文本框开启（关闭时仅在展开编辑器或按 `Ctrl+Space` 弹出）、匹配策略（`以此开始：` / `包括` / `模糊`）、配色主题、确认键（`使用 Tab 或 Enter 选择` / 仅 Tab / 仅 Enter）、字号与宽度（`聊天输入框` / `整个聊天宽度` / `全窗口宽度`）。
- **`ST脚本设置`**：配置 STscript 解析器全局默认标志，包括**严格反斜杠转义**，以及**阻止 `{{getvar::}}` / `{{getglobalvar::}}` 变量值内的文字宏被二次自动求值**（确保变量中存储的字面宏保持原样，避免意外递归展开）。

---

## 3. STscript 斜杠脚本语法核心

STscript 是 SillyTavern 内置的聊天自动化脚本语言，可在输入框直接运行，也可写在快速回复按钮或自动执行事件中：

- **管道（Pipe `|`）**：用 `|` 把多条斜杠命令串成流水线，前一条命令的输出自动流入下一条命令（例如 `/getvar score | /add 10 | /setvar score`）；
- **闭包（Closure `{: ... :}`）**：将子脚本包裹在 `{: ... :}` 中作为代码块传给条件分支、循环或回调执行（亦支持 `/closure-serialize` 与 `/closure-deserialize` 序列化）；
- **作用域与持久化变量**：
  - 块级作用域变量：`/let`（声明当前块局部变量）、`/var`（读写作用域变量）；
  - 聊天局部变量与跨聊全局变量：`/setvar`、`/getvar`、`/addvar`、`/incvar`、`/decvar`、`/flushvar`、`/setglobalvar`、`/getglobalvar`、`/addglobalvar`、`/incglobalvar`、`/decglobalvar`、`/flushglobalvar`、`/listvar`；
- **流程控制与返回值**：
  - 条件与循环：`/if`（支持 `else={: ... :}`）、`/while`、`/times`、`/break`（跳出循环）、`/return`（从当前闭包或脚本返回值并结束）；
  - 脚本调用与定时：`/parser-flag`（切换解析器转义标志）、`/run`（执行指定快速回复或闭包）、`/delay`（毫秒等待）、`/abort` / `/stop`；
- **断点单步调试（`/breakpoint`）**：在脚本任意位置插入 **`/breakpoint`**，执行到该处会自动暂停，底部输入栏右侧随即出现 **`继续执行脚本`**（`fa-play`）、**`暂停执行脚本`**（`fa-pause`）、**`中止执行脚本`**（`fa-stop`）控制钮（位置见 [01-ui.md](01-ui.md)）。

---

## 4. 分域高频内置 `/斜杠命令` 速查（经 ST 1.20.1 注册表核验）

| 功能域 | 常用已注册内置斜杠命令 |
| --- | --- |
| **帮助与交互弹窗** | `/?`（别名 `/help`）、`/echo`（屏幕轻提示）、`/popup`（弹窗展示）、`/input`（弹窗采集用户输入）、`/buttons`（多选按钮弹窗）、`/pass`（透传文本进管道）、`/comment` |
| **对话与楼层操作** | `/send`、`/sendas`、`/sys`（插本地系统提示）、`/continue`、`/regenerate`、`/impersonate`、`/swipe`、`/addswipe`、`/delswipe`、`/hide`、`/unhide`、`/cut`、`/del`、`/chat-jump`、`/chat-reload` |
| **会话、检查点与作者注释** | `/newchat`、`/closechat`、`/tempchat`、`/renamechat`、`/chat-manager`、`/checkpoint-create`、`/checkpoint-go`、`/checkpoint-list`、`/checkpoint-parent`、`/checkpoint-exit`、`/branch-create`、`/note`、`/note-depth`、`/note-frequency`、`/note-position`、`/note-role` |
| **角色、人设与标签** | `/go`（切换角色）、`/char-find`、`/char-get`、`/char-update`、`/persona`（`/persona-set`）、`/persona-get`、`/persona-lock`、`/persona-sync`、`/tag-list`、`/tag-add`、`/tag-remove` |
| **世界书、预设与连接** | `/world`、`/getglobalbooks`、`/getcharbook`、`/getchatbook`、`/createentry`、`/findentry`、`/getentryfield`、`/setentryfield`、`/wi-set-timed-effect`、`/preset`、`/profile`、`/profile-list`、`/api`、`/model`、`/proxy`、`/openrouter-providers`（管理 OpenRouter 提供商路由列表）、`/prompt-post-processing`、`/reasoning-get`、`/reasoning-set` |
| **扩展、媒体与界面** | `/regex`、`/regex-preset`、`/regex-toggle`、`/qr`、`/qr-set`、`/qr-create`、`/summarize`、`/db`、`/db-search`、`/vector-query`、`/translate`、`/speak`、`/imagine`、`/caption`、`/expression-set`、`/show-gallery`、`/count`、`/bg`、`/lockbg`、`/unlockbg`、`/autobg`、`/theme`、`/custom-css`（无损开关或切换自定义 CSS 生效状态）、`/movingui`、`/resetpanels`、`/tools-list`、`/reload-page` |
