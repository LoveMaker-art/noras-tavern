# 世界书（World Info / Lorebook）完全指南（ST 1.19.1）

本文采用「网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆」双轨结构。世界书是 SillyTavern 的“按需记忆字典”：只在聊到相关词或设为常驻时，才把对应设定悄悄拼进提示词，既省上下文空间又能维持庞大世界观。

---

## 1. 网页 / 手机手把手操作路径（顶栏左 4 · 带地球纹的书本）

1. **打开世界书抽屉**：点顶栏左起第 4 个**【带地球纹的书本 `fa-book-atlas` · `世界书`】**。
2. **全局启用世界书**：在顶部 **`Active World(s) for all chats`** 多选框中勾选某本世界书，即对所有聊天全局生效（仅放跨卡通用的规则或设定；单张角色卡专属世界观不要乱塞进全局，以免串戏）。
3. **新建 / 导入 / 切换编辑**：在下方选择要编辑的世界书，或使用旁边的按钮**新建**、**导入**本地 `.json` 世界书、导出、复制或删除（手机端直接点击按钮选文件，无需拖拽）。
4. **单卡/单局精准绑定（推荐防串世界观）**：
   - 想只给某张角色卡挂世界书，去顶栏最右第 9 个【名片 · `角色管理`】→ 点进角色详情 → 点顶部地球图标 **`角色世界书`**（单击打开主世界书，手机长按或电脑 `Shift/Alt+单击` 打开`链接到世界书`绑附加世界书）；
   - 想只给当前一局聊天挂临时设定，点角色详情顶部护照图标 **`聊天世界书`**。
5. **编辑单条条目**：点开条目后可直接切换左侧状态圆点（**蓝灯常驻 / 绿灯关键词触发 / 灰灯禁用**）、填写主/次关键词、选插入位置与 **`@D` 深度**、调 Order 顺序，以及展开高级项配置递归与粘滞/冷却/延迟。手机端改完**再点一下顶栏左 4 书本图标**收起抽屉。

---

## 2. 激活方式：蓝灯 vs 绿灯 vs 灰灯

- **蓝灯（Constant = `true`）**：**常驻生效**。只要这本世界书处于启用状态（全局启用或绑在当前角色/聊天/马甲上），每一轮都会无条件注入（仍受总 Token 预算限制）。适合核心世界观、基础规则、状态栏格式说明。
- **绿灯（Constant = `false`，默认）**：**关键词触发**。ST 会扫描最近 N 轮对话（Scan Depth，默认 2–4 轮），命中关键词才注入。
- **紫灯/向量化（Vectorized）**：依赖向量存储扩展做语义匹配；未启用向量扩展时不要误开。
- **灰灯禁用（Disable = `true`）**：彻底关闭该条目，不参与触发。

## 3. 主次关键词与 Selective Logic

- **Primary Keys（主关键词，`key`）**：用英文逗号分隔的词组（支持 `/正则/i` 语法）；命中任意一个主词即满足主条件。
- **Optional Filter / Secondary Keys（次关键词，`keysecondary`）**：开启 `Selective = true` 后生效，通过 `selectiveLogic` 组合：
  - `0 · AND ANY`：命中主词 **且** 命中任意一个次词；
  - `1 · NOT ALL`：命中主词 **且** 不同时包含全部次词；
  - `2 · NOT ANY`：命中主词 **且** 不能出现任意一个次词（常用于排除同名词误触发）；
  - `3 · AND ALL`：命中主词 **且** 同时命中全部次词。

## 4. 插入位置（Position）与深度（`@D`）

世界书条目放得越靠后（离最新对话越近），模型越重视：

| `position` 值 | 含义 | 适用场景 |
| --- | --- | --- |
| `0` | **Before Char Defs（角色定义前）** | 宏观世界观、历史背景 |
| `1` | **After Char Defs（角色定义后）** | 角色补充设定、人际关系、势力介绍 |
| `2` / `3` | **Before / After Author's Note** | 紧贴作者注释的场景/氛围约束 |
| `4` | **At Depth (`@D`)** | **最强约束**：按 `depth` 插入距最新消息倒数第 N 条处（`depth: 0` 在最末尾，`depth: 1` 在最新用户消息之前），可指定 `role`（`0=System` / `1=User` / `2=Assistant`） |
| `5` / `6` | **Top / Bottom of Example Messages** | 补充分镜/对话范例 |

- **Order（插入顺序，默认 100）**：同一位置有多个条目时，**数字越小越靠前，数字越大越靠后（越贴近末尾、权重越高）**。

## 5. 递归（Recursion）与时序控制（Sticky / Cooldown / Delay）

- **递归扫描（Recursive Scanning）**：当条目 A 被触发后，ST 可以继续扫描条目 A 的正文内容，把其中提到的条目 B 也拉出来（例如聊到“王城”→触发王城设定→正文提到“银骑士团”→继续触发骑士团设定）。
  - `excludeRecursion: true`（不可被递归触发）：只能由聊天原文直接触发，不会被别的条目顺带拉出来。
  - `preventRecursion: true`（防止进一步递归）：本条目内容不再拿去触发其他条目，防雪崩爆 Token。
- **时序三件套（以消息轮次计）**：
  - **粘滞（Sticky）**：触发后接下来的 N 轮里即使不再提关键词，也继续保持激活（适合场景切换、战斗/状态持续）。
  - **冷却（Cooldown）**：触发后（含粘滞结束后）冷却 N 轮不再触发，避免反复复读同一事件。
  - **延迟（Delay）**：聊满至少 N 条消息后才允许激活（防止开局第 1 轮就剧透后期设定）。

## 6. 为什么“世界书没触发”？——排查清单

按顺序排查（Nora 可直接先用 `st.worldbook.list` + `st.worldbook.entries` + `st.character.inspect` 核查）：
1. **没挂上**：既没在全局世界书（`Active World(s) for all chats` / `globalSelect`）勾选，也没绑到当前角色卡或当前聊天。
2. **条目被关掉了**：`disable: true`（灰灯）。
3. **关键词没命中**：主关键词拼写/简繁体/大小写不符，或无意开了 `Selective` 却填了不匹配的次关键词，或对话已滑出 Scan Depth 窗口。
4. **被 Token 预算挤掉了**：世界书全局 `Budget %` 或 `Budget Cap` 太小，低优先级（Order 较小）条目被截断；适当调大预算或精简过长蓝灯条目。
5. **被冷却 / 延迟 / 概率拦住**：`probability < 100` 没掷中、处于冷却期、或消息数未达到 Delay 门槛。
6. **刚改完没刷新网页**：通过 `st-mcp` 修改世界书或全局开关后，提醒玩家刷新一下酒馆页面再发消息。

### 对应 `st-mcp` 工具

- 只读：`st.worldbook.list`、`st.worldbook.inspect`、`st.worldbook.entries`、`st.worldbook.settings_get`（读取全局引擎扫描深度/预算/递归/匹配策略、`globalSelect`、`charLore` 角色附加绑定与单局聊天世界书绑定）。
- 写入（均需 `confirm: true`，自动落盘改前滚动快照）：
  - `st.worldbook.settings_update`（修改全局引擎参数、`charLore` 角色附加世界书、以及指定聊天的 `chat_metadata.world_info` 绑定）；
  - `st.worldbook.manage`（世界书重命名 `rename` 并同步更新绑定引用、复制 `duplicate`、受控导出 `export`）；
  - `st.worldbook.create`、`st.worldbook.upsert_entry`、`st.worldbook.delete_entry`、`st.worldbook.delete`、`st.worldbook.set_global`。
