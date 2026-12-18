# ST角色卡制作与交付

选择ST后读取本文件。沿用已经给出的题材、角色、文风、玩家自由度和视觉偏好；
不要重复做一遍访谈。**两步快交房防 120s 超时**：若玩家仅提出写卡想法尚未确认设定，首轮先给 **3 行核心草案**确认口味（零重工具调用）；确认开写后，纯叙事首版 Lorebook 控制在 **3~5 条核心条目**即可，同轮多处独立文件写入优先**并行工具调用**。基础ST卡可以直接创作标准JSON，随包工程用于维护源文件、
编译所需增强和检查成品，不要求ST程序或Nora MCP在线。

## 从零制作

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
