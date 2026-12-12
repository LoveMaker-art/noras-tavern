# 角色卡、玩家人设（User Persona）与群聊机制（ST 1.19.1）

## 1. 角色卡格式与核心字段（V2 / V3 / CharX / BYAF）

SillyTavern 1.19.1 原生支持导入 **PNG（嵌入 `chara` / `ccv3` 元数据）、JSON、CharX（`.charx` 压缩包，可附带内嵌资源/子图）、YAML/YML、BYAF**。

- **安全基线提醒（ST 1.19.1 修复）**：
  - 1.19.1 修复了导入 CharX/BYAF 资产时可能覆盖相邻文件的问题，并收紧了角色卡/聊天内 `<style>` 块脚本执行风险（详见 [extensions-and-community-cards.md](extensions-and-community-cards.md)）。
- **角色卡核心字段作用**：
  - **Description（角色描述）**：最主要的角色外貌、背景、能力与核心设定（绝大多数社区卡把主要信息写在这里）。
  - **Personality / Scenario（性格 / 场景）**：简短性格标签与当前开局背景；许多 V2/V3 社区卡会留空，全写入 Description 或世界书。
  - **First Message（开场白）与 Alternate Greetings（替代开场白）**：开新对话时的第 0 条消息；如果卡带多个开场白，在第一条消息上左右翻页（Swipe）即可在开局前切换不同分支，不会触发模型生成。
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

## 2. 玩家人设（User Persona）机制

**重要隔离**：SillyTavern 的 **User Persona** 是玩家在角色扮演剧情里扮演的“自身马甲”（存在 ST 的 `power_user.personas` / `persona_descriptions`），与 **Nora 自身人格（`HERMES_HOME/SOUL.md`）** 完全无关！修改玩家马甲用 `st.user_persona.*`，修改 Nora 说话风格才用 `nora.persona.*`。

- **核心能力**：
  - 一个玩家可建多个马甲（例如“现代侦探”“奇幻法师”），每个马甲有独立名字、外貌/身份描述与头像。
  - **Default Persona（默认人设）**：未单独锁定的新聊天自动套用默认马甲。
  - **绑定（Connections）**：可将某个马甲锁定到特定角色或特定群聊，切换角色时自动换马甲。
  - **注入位置（Position）**：通常在 Prompt Manager 里由 `Persona Description` 标记控制；也支持按深度（At Depth，默认 Depth 2，System 角色）插入，让模型在长对话里更不容易忘记“你”是谁。
  - **绑马甲世界书（Lorebook）**：可给玩家马甲单独挂一本世界书（比如主角装备/背景设定）。
- **对应 `st-mcp` 工具**：`st.user_persona.list`、`st.user_persona.upsert`、`st.user_persona.delete`、`st.user_persona.manage`（只读 `list_avatars` 查看头像库；确认后支持 `upload_avatar` 上传 ≤12 MiB 本地头像与 `switch_active` 一键切换当前启用马甲并同步运行态字段；写操作均需 `confirm: true`，生效需刷新页面）。

---

## 3. 群聊（Groups）策略速查

原版 ST 群聊把多张角色卡放进同一个聊天室，由 ST 调度谁发言：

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
