# 角色卡、玩家马甲（用户设定管理）与群聊指南（ST 1.19.1）

本文采用「网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆」双轨结构，严格对齐官方 SillyTavern `1.19.1` 中文界面。

---

## 1. 角色管理抽屉（顶栏最右第 9 个 · 带单人头像的名片框）

### 网页 / 手机手把手操作路径

1. **打开角色列表**：点顶栏最右侧第 9 个**【带单人头像的名片框 `fa-address-card` · `角色管理`】**（未选角色时也可直接点空白欢迎页正中的 `[角色管理]`），进入 **`选择/创建角色`** 列表。
   - 支持顶部关键词搜索、按标签筛选；点击角色星标加入收藏后，会出现在顶部的 **`快速热切换区`（HotSwaps）** 方便一键切卡。
2. **抽屉顶部 4 个操作图标（从左到右）**：
   - **左 1 · 小人加号（`fa-user-plus` · `新建角色`）**：空白新建一张角色卡。
   - **左 2 · 带右箭头的文件（`fa-file-import` · `从文件导入角色`）**：点击直接唤起文件选择器导入本地 `.png` / `.json` / `.charx` / `.yaml` / `.byaf` 角色卡（**手机端直接点这里选文件，不要默认教玩家拖拽窗口**）。
   - **左 3 · 云朵下箭头（`fa-cloud-arrow-down` · `从外部 URL 导入内容`）**：粘贴公开卡片直链拉取导入。
   - **左 4 · 多人带齿轮（`fa-users-gear` · `创建新群聊`）**：新建多人角色群聊。
3. **进入聊天与收起抽屉**：导完卡后点角色头像即可进入对话；手机端抽屉会全屏盖住聊天区，操作完**再点一下顶栏最右的名片图标**即可收起回到聊天。
4. **单个角色详情页顶部操作排**（进入某角色后，再点顶栏最右名片图标查看/编辑该卡详情）：
   - **`添加到收藏夹`**（星标）：固定进 `快速热切换区`。
   - **`高级定义`**（书本图标）：编辑对话示例、创作者注释、**多开场白（Alternate Greetings）**、系统提示词与历史后指令覆盖。
   - **`角色世界书`**（地球图标 `fa-globe`）：**单击**直接打开并编辑该卡的主世界书；**手机端长按**（电脑端 `Shift/Alt+单击`）打开 **`链接到世界书`** 弹窗，给当前角色额外绑定多本附加世界书。
   - **`聊天世界书`**（护照图标）：绑定仅对当前这一局对话生效的临时世界书（同样支持单击打开、手机长按或 `Shift/Alt+单击` 链接）。
   - **`绑定的用户设定`**（圆笑脸图标）：查看并管理自动锁定到该角色的玩家马甲。
   - **`导出并下载`** / **`复制角色`** / **`删除角色`** / **`更多...`**（查看角色专属局部正则、聊天场景覆盖等）。

### 角色卡格式与核心字段（V2 / V3 / CharX / BYAF）

SillyTavern 1.19.1 原生支持导入 **PNG（嵌入 `chara` / `ccv3` 元数据）、JSON、CharX（`.charx` 压缩包，可附带内嵌资源/子图）、YAML/YML、BYAF**。

- **安全基线提醒（ST 1.19.1 修复）**：
  - 1.19.1 修复了导入 CharX/BYAF 资产时可能覆盖相邻文件的问题，并收紧了角色卡/聊天内 `<style>` 块脚本执行风险（详见 [extensions-and-community-cards.md](extensions-and-community-cards.md)）。
- **核心字段作用**：
  - **Description（角色描述）**：最主要的角色外貌、背景、能力与核心设定（绝大多数社区卡把主要信息写在这里）。
  - **Personality / Scenario（性格 / 场景）**：简短性格标签与当前开局背景；许多 V2/V3 社区卡会留空，全写入 Description 或世界书。
  - **First Message（开场白）与 Alternate Greetings（多开场白）**：开新对话时的第 1 条消息；如果卡带多个开场白，在**第 1 条开场白消息右下角点 `< >` 左右翻页**即可无消耗切换开局分支，不会触发模型生成。
  - **System Prompt / Post-History Instructions（角色专属系统提示 / 历史后指令）**：卡作者写的角色级指令；能否覆盖预设取决于预设的 `Prefer Char. Prompt / Instructions` 开关。
  - **Character's Note（Depth Prompt）**：挂在角色卡里的隐藏深度提示词（默认插在距最新消息 Depth 4），用于强约束角色口癖或文风。
  - **Character Worldbook（绑卡世界书，`extensions.world`）**：选中该角色时自动生效的专属设定集；导入含内嵌世界书的卡时，ST 会自动解包到世界书列表并绑定。
  - **Character Regex（角色局部正则，`extensions.regex_scripts`）**：仅在该角色对话内生效的美化/状态栏清洗规则。

### 对应 `st-mcp` 工具与护栏

- 导卡前先只读预检：`st.card.preflight`（支持 PNG、JSON、CharX、YAML/YML、BYAF，内存级防路径穿越与解压炸弹，检查依赖插件、世界书条目数、局部正则数，零写入）。
- 查看角色与标签：`st.character.list`、`st.character.inspect`、`st.tag.list`（可查看全部标签、标签文件夹类型 `NONE`/`OPEN`/`CLOSED`、角色分配关系与收藏状态）。
- 导卡/生命周期/标签收藏（全部写操作需明确确认 `confirm: true`，自动落盘改前滚动快照）：
  - `st.character.import`（官方导卡并回读校验）；
  - `st.character.manage`（新建角色卡 `create`、重命名 `rename`、复制 `duplicate`、安全本地换头像 `edit_avatar` ≤ 12 MiB、收藏开关 `favorite`）；
  - `st.character.update`（合并更新人设、开场白、替代开场白、标签、绑卡世界书、Depth Prompt 等，不破坏卡内其他扩展数据）；
  - `st.character.export`（导出 JSON 或 PNG 到受控导出目录）；
  - `st.character.delete`（默认 `deleteChats: false` 保留聊天记录；除非玩家明确要求连聊天一起删，严禁传 `deleteChats: true`）；
  - `st.tag.manage`（新建/重命名/改色/设文件夹 `folderType`、删除并级联清理 `tag_map`、给角色绑定或解绑标签，并支持切换角色收藏 `set_favorite`）。

---

## 2. 玩家马甲（顶栏左 8 · 圆笑脸 `用户设定管理`）与防串戏隔离

### 术语三方硬隔离（严禁撞词）

1. **顶栏左 8【圆笑脸 `fa-face-smile` · `用户设定管理`】里的「玩家扮演马甲」**：玩家自己在剧情里扮演的身份档案（存在 ST 的 `power_user.personas` / `persona_descriptions`），随时可建多个并按角色自动切换。
2. **角色卡 / 世界书里的「卡内身份背景描写」**：作者写在角色卡正文里对 `{{user}}` 处境的剧情设定，属于卡片内容而非顶栏马甲（**严禁混淆说成“去角色卡里改用户人设”**）。
3. **Nora 自身人格（`HERMES_HOME/SOUL.md`）**：和玩家聊天的搭子诺拉本身，改玩家马甲用 `st.user_persona.*`，改诺拉说话风格才用 `nora.persona.*`。

### 网页 / 手机手把手操作路径

1. 点顶栏左起第 8 个**【圆笑脸 `fa-face-smile` · `用户设定管理`】**。
2. 点左侧**`创建`**新建一个马甲（例如现代日常通用马甲、古风专名马甲），填写姓名、上传头像并写简短外貌/身份描述。
3. **默认马甲 vs 绑卡防串戏**：
   - 勾选**设为默认马甲**：未单独绑定的新聊天会自动套用这个中性默认马甲；
   - **锁定到当前角色 / 当前聊天（强烈推荐防串戏）**：为古风/西幻等特定题材角色卡建专名马甲时，点锁定按钮把它仅绑给这张角色卡或当前聊天，不要覆盖中性全局默认马甲，避免切去现代卡时串戏；
   - **马甲专属世界书**：点马甲栏的地球图标（单击打开、手机长按或 `Shift/Alt+单击` 链接）可给主角单独挂一本装备/背景世界书；
   - **注入位置（Position）**：默认按 Prompt Manager 的 `Persona Description` 位置注入，也可改按深度（At Depth，默认 Depth 2，System 角色）插入，长对话不易忘掉“你”是谁。

### 对应 `st-mcp` 工具与防串戏默契

- 工具：`st.user_persona.list`、`st.user_persona.upsert`、`st.user_persona.delete`、`st.user_persona.manage`（只读 `list_avatars` 查看头像库；确认后支持 `upload_avatar` 上传 ≤12 MiB 本地头像与 `switch_active` 一键切换当前启用马甲并同步运行态字段；写操作均需 `confirm: true`，生效需刷新页面）。
- **防串戏最佳实践**：代玩家为某张特定题材卡新建专名马甲时，优先使用 `st.user_persona.upsert` 传入 `connections: [{ type: "character", id: avatar }]` 且 `setDefault: false`，让专名马甲自动跟随该角色卡而不改坏全局默认马甲。

---

## 3. 群聊（Groups）网页入口与发言策略

- **网页入口**：顶栏最右名片【`角色管理`】→ 顶部左 4【多人带齿轮 · `创建新群聊`】勾选成员；或已在单聊里时，点底部输入框最左【三条横杠】→ `转换为群聊`。
- **发言策略（Activation Strategy）**：
  - `0 · Natural Order（自然顺序）`：按聊天内容里提到的角色名与说话欲望值（Talkativeness）决定下一个发言者；
  - `1 · List Order（列表顺序）`：严格按成员列表从上到下轮流发言；
  - `2 · Pooled / Manual（手动点名）`：只在玩家手动点选某角色头像时发言。
- **生成模式（Generation Mode）**：
  - `0 · Swap Character Cards（切换卡）`：每次发言只把当前发言角色的设定注入上下文，省 Token、角色区分清晰；
  - `1 · Join Character Cards（合并全部卡）`：把所有群成员人设拼在一起发给模型，互动连贯但 Token 消耗更高；
  - `2 · Join (Exclude Muted)`：合并未禁言成员的人设。
- **静音（Disabled Members）与自回复（Allow Self Responses）**：可临时禁言不在场的角色，避免抢话；一般关闭“允许自回复”防止同一角色连发刷屏。
- **对应 `st-mcp` 工具**：`st.group.list`、`st.chat.group_read`（只读群聊近期对话或关键词搜索，复用 ≤6,000 字轻读聊预算）、`st.group.upsert`、`st.group.delete`。
