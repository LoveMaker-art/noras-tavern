# ST角色卡制作与交付

选择 ST 后读取本文件。沿用已经给出的题材、角色、文风、玩家自由度和视觉偏好；不要重复做一遍访谈。

## 默认两步快车道：一步原子制卡（`st.card.create`）

面向原版 SillyTavern 的**日常新建卡（纯剧情卡 + 轻量状态栏卡）**，默认直接走 `st.card.create` 两步快车道，**不启动 `terminal` / `init` / `write_file` / `build` 多步脚手架**：

1. **第 1 轮（`<15s`，零写工具、零重工具调用，严禁首轮盲写）**：
   - 若玩家**空手未给题材**（如“现写一个试试”），先抛 **2～3 个不同风味的一句话钩子**供点菜，或顺手给 **3 行核心草案**确认口味；
   - 若玩家已给方向但未确认入库，只回 **3 行核心草案**（人物设定、开场钩子、可选轻量状态栏字段）等确认。
2. **第 2 轮（获确认后受控 `delegate_task` 后台异步交办 + `st.card.create(..., confirm: true)` 一步入库）**：
   - **受控后台异步交办**：正式从零写整卡或大润色时，若环境具备 `delegate_task`，由主会话派发单层后台子任务满血构思并调用 `st.card.create(..., confirm: true)`，主会话当轮即以诺拉自身实时口吻接单并诚实预告**“大概一两分钟”**后立即结束本轮，待子任务入库核验完成再自动唤醒推送第二条交房消息；单次 CLI 或无 `delegate_task` 环境平滑直调 `st.card.create(..., confirm: true)`；**日常讨论草案、微调单个字段或换头像等轻活严禁派 `delegate_task`，由主会话直调秒回**；
   - **纯故事创作者参数面**：一次传入 `name`、`description`、`firstMes`、可选 `personality` / `scenario` / `mesExample` / `alternateGreetings` / `depthPrompt` / `tags` / `avatarFilePath`、精简 `worldbook`（纯叙事首版控制在 **3~5 条核心条目**，支持 `title` 别名自动映射 `comment`，每条绿灯条目必须含有效关键词且不含单字泛停用词）及可选声明式 `statusBar`；
   - **零插件原生 `<StatusData>` 轻量状态栏**：玩家需要好感度、怀疑值、情绪、心口不一等日常状态展示时，直接传 `statusBar: { title?, fields: [{ label, initialValue, hint? }], theme?: "warm-tavern" | "minimal-dark" | "glass-light", hideHistoryFromDepth?: 6 }`。工具在本地一步自动补齐 `first_mes` / `alternate_greetings` 第 0 楼 `<StatusData>` 初始块、向 `@D 0` `depth_prompt` 安全拼接更新契约、编译三段 `< 1,900` 字符局部正则（结构化渲染 + 弱模型偏移兜底无裸标签 + `minDepth: 6` 历史上下文裁剪），无需安装第三方 `MagVarUpdate`；
   - `st.card.create` 内部同步完成双元数据（`chara`+`ccv3`）`.png` 备份落盘（未传自定义封面时默认底图自带只读占位标记，`st.character.inspect` 会直接返回 `avatarStatus.isPlaceholder: true`，后续可经 `st.character.manage(action="edit_avatar")` 换图后自动翻转为 `false`）、官方导入、主世界书自动提取与防撞名真绑定、`character_allowed_regex` 白名单放行、写前滚动快照与回读核验；
   - **交房铁律**：回执返回 `verified: true` 后，**禁止再跑额外校验脚本或重复补绑世界书/正则**；按手机端**顶栏最右侧（左起第 9 个，即顶栏最右边那个图标，严禁说成“右边数第 9 个”）带头像名片图标（`角色管理`）**自然指路开玩，并在 `reloadRequired: true` 时用诺拉自然熟人口吻提醒刷新一下酒馆页面生效。

## 何时使用 CLI 工程（`node scripts/nora-cardforge.js`）

仅在以下 4 类重型／离线场景再启用下方 CLI 脚手架（同轮多处独立文件写入优先**并行工具调用**）：
1. 评估、诊断或保原结构润色**已有旧卡**（`inspect` / `diagnose` / [文案润色](prose-polishing.md)）；
2. 玩家明确要求并授权安装第三方 **`MagVarUpdate`（MVU）** 的复杂多变量程序结算或自定义交互前端工程（`features/mvu.json` + Zod + `features/statusbar.html`）；
3. 无 `st-mcp` 在线的纯**离线**角色卡文件打包交付；
4. 用户显式指定或存量 1.x 实例所需的旧版 NT 世界卡（见 [存量 NT 新卡流程](legacy-nt-authoring.md)）。

## CLI 从零制作（重型 MVU / 自定义前端 / 离线打包）

```sh
node scripts/nora-cardforge.js init --target st --project /创作目录/作品 --name "作品名"
```

`card.project.json`的顶层`target`为`st`，没有`world`。保留`nora-card-project/v1`
作为工具工程标识，不表示成品采用Nora世界结构。`build.target`只是输出容器标签。

在`card.md`中完成当前作品，现有Markdown解析器会落入ST标准字段：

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

ST卡也能写多人物故事；先决定本作如何表现这些人物，不把单卡多人自动说成配置了群聊。
玩家Persona是ST中的独立对象；卡内的玩家设计不等于已经修改全局Persona。
不要使用NT的`world.characters`、`{{char::人物ID}}`引用或`nora_world`扩展来代替ST设定。
人物设定完整后，在需要跨轮状态的作品中主动提出精简变量方案：用途、初值、变化依据、
互动影响及是否显示；用户已明确的直接沿用，纯叙事或拒绝变量时不强加。

## 所需变量、前端与依赖

- 变量字段仍按[统一字段标准](variable-reference.md)维护唯一`features/mvu.json`。
  这是作者输入结构；ST编译使用`legacy`基线的`UpdateVariable/JSONPatch`，
  不发送NT的`nora-mvu/1`信封。已有第三方卡的其他协议不自动迁移成此基线。
- ST MVU基线固定为MagVarUpdate提交`7fe9ae7cfe01f13d606f7a2e533a458431fe318c`，
  Zod helper为StageDog/tavern_resource提交`b0ee9f4a371e0ec61dbd361443de5539d557a871`。
  构建生成固定加载器、初始化、Schema和规则，不在技能里另写一份更新协议。
- 自定义前端先按[设计参考](frontend-design.md)选择所需风格；复用配色、排版和信息组织，
  再对接ST实际消息和变量。基础Markdown／HTML不等于脚本已运行；完整HTML阅读页、
  `getCurrentMessageId`、`getChatMessages`和`Mvu`依赖TavernHelper及对应MVU。
- 需要状态界面时使用`features/statusbar.html`及[高级制卡](advanced-cards.md)的字面绑定。
  构建会检查路径、初值、脚本语法，并在manifest声明依赖；运行能力仍按目标ST验证。
- 目标缺少某个增强依赖时，保留作品需求与文件，说明该功能未运行；继续完成其他可用部分。
  用户已要求的变量或界面不能为了取得通过而被静默删掉。

完整ST阅读页源例为`resources/frontend-examples/st-window-reader/`，与NT例使用同一书店故事，
但ST例把完整人物写进标准字段，使用基线MVU，不含Nora世界对象。复制到创作目录后改编；
不要沿用不属于新作的人物、字段或幕后事实。启用增强脚本应遵守目标程序的信任确认。

## 构建与交付

```sh
node scripts/nora-cardforge.js build --project /创作目录/作品 --profile release
```

得到V2 JSON；存在`assets/cover.png`时另得含`chara`／`ccv3`数据的PNG。
没有封面仍可交付完整JSON，不生成只有图片没有卡数据的假PNG。
用本轮manifest对应的文件交付，并核对实际人物、情境、开场、世界书和所需增强。

ST目标检查字段存在与类型，允许规范中的空字符串；内容是否完成由本作需求决定。
例如用户要求鲜明人物和开场时，空字段即使格式合法也不能交差。`diagnose --target st`
用于ST字段检查，不能把NT“整卡Personality／Scenario留空”的约束套在ST上。

用户只要文件时到此交付。用户要求导入时，先通过 `nora.config.locations` 确认当前实例的 `uploadRoot`（默认为 `$HERMES_HOME/tavern-state/imports`，**严禁写入 `vanilla-st/_uploads/` 等未授权目录**）。`prepare-import` 优先采用显式 `--upload-root`，未传时会自动依次从 `ST_MCP_UPLOAD_ROOT` / `NORA_MCP_UPLOAD_ROOT` / `<STATE_ROOT>/imports` / `$HERMES_HOME/tavern-state/imports` 解析合法导入目录：

```sh
node scripts/nora-cardforge.js prepare-import --project /创作目录/作品 --output /本次交接.json
# 若需显式指定目录，传 nora.config.locations 返回的 uploadRoot：
# node scripts/nora-cardforge.js prepare-import --project /创作目录/作品 --upload-root "$HERMES_HOME/tavern-state/imports" --output /本次交接.json
```

它核对源／成品摘要并暂存同一文件，返回ST角色导入交接，**不会生成旧版 `nora.world.import` 调用**。
在当前 2.0 原版 SillyTavern 实例中，取得用户明确导入授权后，直接调用 `st-mcp` 的 `st.character.import`（传入暂存后的 `filePath` 与 `confirm: true`）完成导入；若回执已返回 `verified: true`，**免额外串跑下方 `verify-import` Shell 复查脚本**（仅在需要核对细节时按需只读调用 `st.character.inspect`）。若回执返回 `reloadRequired: true`，用诺拉自然熟人口吻在正文或结尾提醒玩家刷新一下酒馆页面生效（不再硬贴顶行加粗横幅）。若目标为外部独立 ST 实例，则通过该 ST 的实际角色导入入口完成操作并读取角色数据。ST 服务端没有因此获得幂等保证，未知结果先查角色与回执，不能盲目重复创建；旧版 Nora 世界操作 ID 不能用于 ST 重试。

外部独立 ST 导入或人工深度审计时，可再用 `verify-import --prepared /本次交接.json --inspection /ST角色回读.json` 核对作者内容；
该回读为实际新导入角色的数据或`{"card":角色卡对象}`，不是人工拼造的预期结果。
先在导入完成、编辑器保存前执行此检查。ST编辑器可能重写换行和世界书扩展，保存后的
严格指纹不相同不能再报告“原件未变”；保留初次回执，另行核对编辑产生的实际差异。
此检查不证明模型采用提示、插件执行或聊天保存。

随后，有内置世界书时按ST原生确认完成世界书导入，并回读角色的主世界书关联；仅看到
世界书文件不代表已经绑定。若未关联，通过角色的“链接到世界书”选择本次导入的书，核对
内容与名称，不能覆盖或改绑已有的其他作品。需要MVU初值的作品在绑定后新建测试聊天，
检查首条消息的实际状态；已有聊天不假定自动补齐，不能用手工写入变量冒充初始化成功。
再按[运行验收](quality-gates.md#运行验收与结果报告)验证所需玩法、正文与状态，报告实际通过和未验。

依据：[ST角色设计](https://docs.sillytavern.app/usage/core-concepts/characterdesign/)、
[V2规范](https://github.com/malfoyslastname/character-card-spec-v2/blob/8083fb388615ccbce768e97cbbd49d2b3214632c/spec_v2.md)、
[世界书](https://docs.sillytavern.app/usage/core-concepts/worldinfo/)、
[Persona](https://docs.sillytavern.app/usage/core-concepts/personas/)。
