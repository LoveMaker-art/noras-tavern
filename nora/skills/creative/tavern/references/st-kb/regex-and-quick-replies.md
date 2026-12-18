# 正则（Regex）与快速回复（Quick Replies）指南（ST 1.19.1）

本文采用「网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆」双轨结构，严格对齐官方 SillyTavern `1.19.1` 中文界面。

---

## 1. 顶栏左 7（`扩展程序`）→ `正则`：三层作用域与测试模式

### 网页 / 手机手把手操作路径

1. 点顶栏左起第 7 个**【三个立体小方块 `fa-cubes` · `扩展程序`】**，往下找到并展开 **`正则`** 折叠面板。
2. **认清三层作用域（从通用到局部）**：
   - **`全局正则`**（Global，`extension_settings.regex`）：对所有角色对话生效。适合通用清洗规则（例如折叠思考过程、隐藏旁白注释、统一中文引号排版）。
   - **`预设正则`**（Preset，`preset.extensions.regex_scripts`）：跟随当前启用的聊天补全预设生效，切换预设时自动一起切换（不少社区文风/破限预设自带配套正则）。
   - **`局部正则`**（Scoped / Character，`data.extensions.regex_scripts`）：随角色卡打包，只在当前角色对话中生效（如某张社区卡专属的状态栏渲染、手机聊天框、地图卡片；**注意群聊内无法直接编辑角色局部正则**）。
3. **常用面板操作与 `测试模式`**：
   - 顶部可新建、导入本地 `.json` 正则脚本、导出或删除；每条规则可独立勾选启停、点击铅笔编辑或调整执行顺序；
   - 点击 **`测试模式`**（Test Mode）可展开实时预览框，粘贴一段样例文本即可直接核对匹配与替换结果，**不消耗模型 Token**；
   - 手机端调完后**再点一下顶栏左 7 方块图标**收起抽屉回到聊天。
4. **防呆提醒**：ST 1.19 默认启用局部正则读取；如果某张卡的专属状态栏完全没渲染成卡片、直接吐出一堆标签源码，先检查该角色`局部正则`是否被关掉，或是否被`全局正则` / `预设正则`提前吞掉了标签！

---

## 2. 关键字段含义（别混淆 Markdown Only 和 Prompt Only！）

| 字段 | 含义说明 | 典型用途 |
| --- | --- | --- |
| **`placement`（作用位置）** | `1`=用户输入、`2`=AI 回复、`3`=斜杠命令、`5`=世界书、`6`=思考链（Reasoning） | 绝大多数状态栏/美化规则选 `[2]`（仅 AI 回复） |
| **`markdownOnly: true`（仅影响界面显示）** | **只改网页上看到的样子，不改发给模型的原文**。聊天记录原文保持干净标签，页面渲染成漂亮 HTML/Markdown | 状态栏美化卡片、折叠框、角色对话气泡 |
| **`promptOnly: true`（仅影响发给模型的提示词）** | **只改发给模型的历史上下文，不改玩家看到的页面**。把冗余 HTML/旧状态栏从历史上下文里剔除，大幅省 Token 防模型学坏 | 剔除历史轮次的复杂 HTML/思考块、清洗 OOC |
| **两者都 `false`（永久改写）** | 生成落地时直接改写保存进聊天记录本身 | 永久删除模型固定复读的脏尾巴（慎用，不可逆） |
| **`runOnEdit: true`** | 玩家手动编辑某条消息后也重新套用此规则 | 美化与清洗规则通常建议开启 |
| **`minDepth` / `maxDepth`（深度过滤）** | 按距离最新消息的层数控制生效范围（最新消息为 `0`）。例如 `minDepth: 1` 表示最新一条完整显示，更早的历史消息才折叠/清洗 | “只保留最新状态栏，旧楼层自动折叠或剔除出上下文” |
| **`substituteRegex`** | `0`=不替换宏、`1`=原文替换宏、`2`=转义后替换宏 | 匹配包含 `{{char}}` / `{{user}}` 动态名称的规则 |

### 正则冲突排查（状态栏变乱码 / 消息空白）

1. **整条 AI 回复变成空白**：常见于把 `replaceString` 设为空的清洗正则写得太宽（如贪婪匹配 `.*`），或正则没勾选 `markdownOnly` / `promptOnly` 误吞全文。用 `st.regex.registry` + `st.character.inspect` 逐条排查，先用 `st.regex.set_enabled` 临时关掉可疑规则验证。
2. **标签原样露在外面**：检查对应正则是否被关掉（`disabled: true`），或全局/预设正则先一步改掉了标签名导致局部正则匹配不到，或受 ST 1.19.1 `<style>` 安全策略限制（详见 [extensions-and-community-cards.md](extensions-and-community-cards.md)）。

### 对应 `st-mcp` 工具

- 只读：`st.regex.registry`（全局正则）、`st.character.inspect`（查看角色卡 `extensions.regex_scripts`）、`st.regex.manage`（`action: "dry_run"`，输入样例文本 ≤8,000 字做受限安全试跑预览，绝不执行任意 JS）。
- 写入（均需 `confirm: true`）：`st.regex.upsert`（支持 `scope: "global" | "character"`）、`st.regex.set_enabled`、`st.regex.delete`、`st.regex.manage`（`reorder` 调整执行顺序、`preset_upsert`/`preset_delete` 管理`预设正则` `preset.extensions.regex_scripts`）。

---

## 3. 顶栏左 7（`扩展程序`）→ `快速回复`（Quick Replies V2）与斜杠命令

### 网页 / 手机手把手操作路径

1. 点顶栏左 7【三个立体小方块 · `扩展程序`】→ 展开 **`快速回复`** 折叠面板。
2. 勾选启用总开关后，底部聊天输入框上方就会出现一排自定义快捷按钮。
3. **两类按钮集合**：
   - **`全局快速回复集`**：勾选加入后在所有聊天常驻显示；
   - **`聊天快速回复集`**：仅在当前聊天/角色下显示（适合某张 RPG 卡专属的“查背包/掷骰子”按钮）。
4. 可在面板里新建集合、导入 `.json` 按钮集、逐条添加按钮标签与执行内容（纯文本或斜杠命令）。

### 常用内置斜杠命令（可直接填进按钮 `message`）

- `/continue`：让模型顺着当前回复继续往下写；
- `/send 文本`：自动以玩家身份发送指定文本；
- `/sys 文本`：插入一条本地提示消息（不发给 AI）；
- `/note 内容`：临时修改当前聊天的作者注释（Author's Note）；
- `/setvar key=值` / `/getvar key`：读写当前聊天变量；
- `/bg 背景名`：切换当前聊天背景图；
- `/persona 名字`：切换当前玩家马甲。
- **自动触发钩子**：按钮可勾选 `executeOnStartup` / `executeOnNewChat` / `executeOnAi` 等，但普通快捷按钮保持默认关闭即可，避免误自动执行。

### 对应 `st-mcp` 工具

- 只读：`st.quick_reply.registry`。
- 写入（均需 `confirm: true`）：`st.quick_reply.upsert_set`（创建/更新集合与按钮并可选全局启用）、`st.quick_reply.delete_set`、`st.quick_reply.manage`（`bind_character`/`unbind_character` 管理角色级 `charConfig` 绑定；`add_item`/`update_item`/`delete_item` 按 id 或 label 增量增删改单个按钮，无需整套重写）。
