# ST角色卡制作与交付（原版 SillyTavern V2/V3 唯一默认主规范）

沿用已经给出的题材、角色、文风、玩家自由度与视觉偏好；不重复做访谈。

## 默认两步快车道：一步原子制卡（`st.card.create`）

面向原版 SillyTavern 3.0 的**日常新建卡（纯剧情卡 + 轻量状态栏卡）**，默认直接走 `st.card.create` 两步快车道，**不启动 `terminal` / `init` / `write_file` / `build` 多步脚手架**。前后台职责严格物理切分如下：

### 前台派单边界（主会话）
1. **第 1 轮（`<15s`，零写工具、零重工具调用，严禁首轮盲写）**：
   - 若玩家空手未给题材，先抛 **2～3 个不同风味的一句话钩子**供点菜，或给 **3 行核心草案**确认口味；
   - 若玩家已给方向但未确认入库，只回 **3 行核心草案**（人物设定、开场钩子、可选轻量状态栏或玩家自报扮演身份）等确认。
2. **第 2 轮（获确认后受控 `delegate_task` 异步派单）**：
   - 正式从零写整卡或大润色时，若环境具备 `delegate_task`，由主会话派发单层后台子任务执行；
   - **传给 `delegate_task` 的 brief 严格控制在 `<= 400` 字**：仅传递玩家已确认的题材、角色关系、核心禁忌、是否要轻量状态栏及玩家自报的扮演姓名/身份（供 `userPersona`），**严禁在前台预写分字段大纲或世界书词条**；
   - **严禁在接单短招呼气泡中提前承诺后台尚未写出的开场白台词、具体场景或未落盘细节**；诚实预告**“大概一两分钟”**后即结束本轮，等待子任务完工自动唤醒推送第二条交房消息；
   - 无 `delegate_task` 的单次脚本环境平滑直调 `st.card.create(..., confirm: true)`；**日常讨论草案、微调单个字段或换头像等轻活严禁派 `delegate_task`，由主会话直调秒回**。

### 后台子任务执行细则（`delegate_task` 子会话）
1. **独立构思与纯故事创作者参数面**：子任务在后台完整构思并一次调用 `st.card.create(..., confirm: true)`，传入 `name`、`description`、`firstMes`、可选 `personality` / `scenario` / `mesExample` / `alternateGreetings` / `depthPrompt` / `tags` / `avatarFilePath`、精简 `worldbook`（纯叙事首版控制在 **3~5 条核心条目**，支持 `title` 别名自动映射 `comment`，每条绿灯条目须含有效关键词且不含单字泛停用词）、可选声明式 `statusBar` 与可选 `userPersona`。
2. **一步绑定专属玩家马甲（`userPersona`）**：玩家写卡时告知了自己在故事里的名字或身份时，直接传 `userPersona: { name, description? }`。工具在建卡入库的同时自动创建或更新该马甲并设 `connections: [{ type: "character", id: avatar }]` 且 **`setDefault: false`**（绝不覆写玩家全局默认马甲，防跨卡串戏），回执返回 `userPersonaBound: { avatarId, name, boundCharacter }`。
3. **零插件原生 `<StatusData>` 轻量状态栏**：需要好感度、怀疑值、情绪、心口不一等日常状态展示时，直接传 `statusBar: { title?, fields: [{ label, initialValue, hint? }], theme?: "warm-tavern" | "minimal-dark" | "glass-light", hideHistoryFromDepth?: 6 }`。工具在本地一步自动补齐 `first_mes` / `alternate_greetings` 第 0 楼 `<StatusData>` 初始块、向 `@D 0` `depth_prompt` 安全拼接更新契约、编译三段 `< 1,900` 字符局部正则（结构化渲染 + 兜底无裸标签 + `minDepth: 6` 历史裁剪），无需安装第三方 `MagVarUpdate`。
4. **原子落盘与占位头像标记**：`st.card.create` 内部同步完成双元数据（`chara`+`ccv3`）`.png` 备份落盘（未传自定义封面时默认底图自带只读占位标记，`st.character.inspect` 直接返回 `avatarStatus.isPlaceholder: true`，后续可经 `st.character.manage(action="edit_avatar")` 换图后自动翻转为 `false`）、官方导入、主世界书自动提取与防撞名真绑定、`character_allowed_regex` 白名单放行、写前滚动快照与回读核验。
5. **交房铁律与唯一 UI 知识源**：回执返回 `verified: true` 后，**禁止再跑额外校验脚本或重复补绑世界书/正则**；将真实已落盘字段（卡名、开场梗概、世界书、状态栏、`userPersonaBound`、`reloadRequired`）返回主会话。若需向新手介绍网页端如何打开角色卡，**调用 `st_wiki_search` 检索 `references/st-kb/05-characters.md`**（不在此手抄按钮坐标），并在 `reloadRequired: true` 时用自然熟人口吻提醒刷新一下酒馆页面生效。

## 何时使用 CLI 工程（`node scripts/nora-cardforge.js`）

仅在以下 4 类重型／离线场景启用下方 CLI 脚手架（同轮多处独立文件写入优先**并行工具调用**）：
1. 评估、诊断或保原结构润色**已有旧卡**（`inspect` / `diagnose` / [文案润色](prose-polishing.md)）；
2. 玩家明确要求并授权安装第三方 **`MagVarUpdate`（MVU）** 的复杂多变量程序结算或自定义交互前端工程（`features/mvu.json` + Zod + `features/statusbar.html`）；
3. 无 `st-mcp` 在线的纯**离线**角色卡文件打包交付；
4. 用户显式指定或存量 1.x 实例所需的旧版 NT 世界卡（见 [存量 NT 新卡流程](legacy-nt-authoring.md)）。

## CLI 从零制作（重型 MVU / 自定义前端 / 离线打包）

```sh
node scripts/nora-cardforge.js init --target st --project /创作目录/作品 --name "作品名"
```

`card.project.json` 的顶层 `target` 为 `st`，没有 `world`。保留 `nora-card-project/v1` 作为工具工程标识，`build.target` 只是输出容器标签。

在 `card.md` 中完成当前作品，Markdown 解析器会落入 ST 标准 V2/V3 字段：

| 来源 | ST用途 |
| --- | --- |
| name | 卡名／角色或叙述者名称；场景卡标题不是某个NPC姓名 |
| Description | 模型所需人物、身份、外貌、行为、知识边界及适用背景，不是只给读者看的摘要 |
| Personality | 性格与反应方式；与描述一致，可按作品留空，不强制堆形容词 |
| Scenario | 当前情境与初始关系，不能作为只发生一次的开场事件存档 |
| First Message | 实际开场和可回应空间；确定叙述声音，不代替玩家做决定 |
| Example Dialogue | 具体情境下的声音和行为示例，保留`<START>`、`{{user}}`、`{{char}}`等所需标记 |
| Alternate Greeting N | 本作实际需要的备选开场，不强制多写 |
| Lorebook | 背景、规则和按需信息；各条内容自足，关键词／常驻／顺序／位置按实际用途设置 |
| Creator Notes | 给使用者看的说明、依赖及未验范围，不用它独自承载模型必须知道的规则 |

ST 卡也能写多人物故事；不把单卡多人自动说成配置了群聊。玩家 Persona 是 ST 中的独立对象；卡内描写不等于已修改全局 Persona。不要使用已退役 1.x NT 的 `world.characters`、`{{char::人物ID}}` 或 `nora_world` 扩展。

## 所需变量、前端与依赖

- 变量字段按 [统一字段标准](variable-reference.md) 维护唯一 `features/mvu.json`；ST 编译使用 `legacy` 基线的 `UpdateVariable/JSONPatch`。
- ST MVU 基线固定为 MagVarUpdate 提交 `7fe9ae7cfe01f13d606f7a2e533a458431fe318c`，Zod helper 为 StageDog/tavern_resource 提交 `b0ee9f4a371e0ec61dbd361443de5539d557a871`。
- 自定义前端按 [设计参考](frontend-design.md) 选择风格；完整 HTML 阅读页、`getCurrentMessageId`、`getChatMessages` 和 `Mvu` 依赖 TavernHelper 及对应 MVU。状态界面使用 `features/statusbar.html` 及 [高级制卡](advanced-cards.md) 的字面绑定。
- 完整 ST 阅读页源例为 `resources/frontend-examples/st-window-reader/`，复制到创作目录后改编；不保留示例人物或演示路径。

## 构建与交付

```sh
node scripts/nora-cardforge.js build --project /创作目录/作品 --profile release
```

得到 V2 JSON；存在 `assets/cover.png` 时另得含 `chara`／`ccv3` 数据的 PNG。`diagnose --target st` 用于 ST 字段检查。

用户要求导入时，先通过 `nora.config.locations` 确认当前实例的 `uploadRoot`（默认为 `$HERMES_HOME/tavern-state/imports`，**严禁写入 `vanilla-st/_uploads/` 等未授权目录**）：

```sh
node scripts/nora-cardforge.js prepare-import --project /创作目录/作品 --output /本次交接.json
# 若需显式指定目录，传 nora.config.locations 返回的 uploadRoot：
# node scripts/nora-cardforge.js prepare-import --project /创作目录/作品 --upload-root "$HERMES_HOME/tavern-state/imports" --output /本次交接.json
```

它核对源／成品摘要并暂存同一文件，返回 ST 角色导入交接，**不会生成旧版 `nora.world.import` 调用**。在 3.0 原版 SillyTavern 实例中，取得用户明确导入授权后，直接调用 `st-mcp` 的 `st.character.import`（传入暂存后的 `filePath` 与 `confirm: true`）完成导入；若回执已返回 `verified: true`，**免额外串跑下方 `verify-import` Shell 复查脚本**（按需只读调用 `st.character.inspect`）。若回执返回 `reloadRequired: true`，用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效（不再硬贴顶行加粗横幅）。

外部独立 ST 导入或人工深度审计时，可再用 `verify-import --prepared /本次交接.json --inspection /ST角色回读.json` 核对作者内容。需要 MVU 初值的作品在绑定后新建测试聊天检查首条消息实际状态，再按 [运行验收](quality-gates.md#运行验收与结果报告) 报告实际通过与未验。

依据：[ST角色设计](https://docs.sillytavern.app/usage/core-concepts/characterdesign/)、
[V2规范](https://github.com/malfoyslastname/character-card-spec-v2/blob/8083fb388615ccbce768e97cbbd49d2b3214632c/spec_v2.md)、
[世界书](https://docs.sillytavern.app/usage/core-concepts/worldinfo/)、
[Persona](https://docs.sillytavern.app/usage/core-concepts/personas/)。
