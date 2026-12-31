---
id: "20-advanced-preset-and-petals"
title: "20：Advanced Preset 与花瓣预设 Petals v7 深度机制（ST 1.20.1）"
summary: "预装 Advanced Preset 与内置花瓣预设 Petals v7：Freesia/Petals 与四大互斥组、10 套推荐配置档、写作三模式与防抢话、6 套文风、状态栏与选项框、5 个快捷按钮与 MVU 协同。"
keywords: ["花瓣", "花瓣预设", "petals", "ap预设", "ap · petals", "advanced preset", "小苍兰", "freesia", "互斥组", "显式置", "carrier", "默认预设", "顶部状态栏", "双状态栏", "两条状态栏", "两个状态栏", "花瓣状态栏", "行动选项", "status-bar", "options", "复述我的话", "复述我说的话", "重复我的话", "扩写", "续写", "扩写后续写", "防抢话", "抢台词", "抢我台词", "替我说话", "允许抢话", "mode-expansion", "mode-continuation", "narrative-boundaries", "张爱玲", "kryos", "kardia", "aisthesis", "antheia", "melos", "eros", "轻小说文风", "冰山理论", "防油腻", "去ai腔", "控制节奏", "推进剧情", "思维签名", "thoughtsignature", "sendthoughtsignature", "assumetoolsupport", "deepseek-tool", "deepseek-prefill", "claude-4-6-5", "claude-5-5-plus", "gemini-aistudio", "gemini-other", "skip-thought", "antifiltering", "原生推理", "claude-fable", "fable", "opus 4.7", "opus 4.8", "五个快捷按钮", "5个快捷按钮", "快捷图标", "一排图标", "羽毛笔", "卷轴", "代写", "@freesia", "元指令", "支线", "故事线", "#if", "#@", "#!", "冻结变量", "freezevariables", "行内批注", "虚线下划线", "小苍兰评论", "省token", "省 token", "tokensaving", "事件摘要", "synopsis", "粘性缓存", "我的模组", "usermodules", "插入锚点", "多模型", "multimodel", "字数策略", "叙述视角", "自定义禁词", "updatevariable", "jsonpatch", "变量不更新", "票数不更新", "plaintext", "output-structure"]
---

# 20：Advanced Preset 与花瓣预设 Petals v7 深度机制（ST 1.20.1）

> **定位与职责**：本篇唯一承载云端第 3 个预装保留基线扩展 **`Advanced Preset`（`1.13.0`，MIT）** 与内置 **`花瓣预设 Petals`（`7.13.0`，CC0 1.0）** 的 7 层完整机制事实：Freesia / Petals 双角色内核与载体合并公式（含**四大互斥组显式置 `false` 硬规则**）、10 套推荐配置档与 Gemini / `custom` 反代排障、写作三模式（扩写/续写/扩写后续写）与防抢话、6 套文风与节奏防油腻、写作参数 `params` 与 5 大输出结构开关、4 种工作流与输入框 5 快捷图标/`@Freesia` 记忆/`#支线` 平行故事线与变量冻结、以及省 Token / 粘性缓存 / 我的模组 6 锚点 / 多模型与多模态边界。

---

## 1. 内核、载体机制与四大互斥组显式置 `false` 硬规则

### 1.1 Freesia / Petals 双角色内核与 Carrier 载体
- **扩展与预设授权**：`Advanced Preset`（扩展目录 `advanced-preset`，预装禁用自动更新且受防卸载保护）以数据驱动管线接管 SillyTavern Chat Completion 请求；内置花瓣预设 `Petals Preset v7.13.0` 以两位内置协作者驱动回合——文学妖精 **`Freesia`（小苍兰，`narrator`）** 负责执笔写故事与元指令回复，小精灵 **`Petals`（`editor`）** 负责策划审稿与创作建议。
- **Carrier 载体预设**：云端空白新机默认预置并激活对话补全预设 **`AP · Petals Preset`**（文件 `OpenAI Settings/AP · Petals Preset.json`，其 `extensions.advanced_preset` 声明 `presetId: "petals"`、`version: "7.13.0"`、`hash: "bdc3402ddededa80"`），采样参数与 Carrier 双向同步。原版 `Default` 预设完好保留，随时可在左 1 对话补全预设下拉切回，或导入自定义传统 `.json` 预设。
- **面板入口**：选中 `AP · Petals Preset` 后，左 1 预设下拉下方出现「当前预设使用 Advanced Preset」横幅，点击 **`打开面板`**（或从左 7 扩展设置进入）即可可视化操作；面板顶部分为 **`连接`** / **`模组`** / **`参数`** / **`记忆`** / **`媒体`** 五大分页。

### 1.2 配置合并公式与四大互斥组显式置 `false` 硬规则
- **稀疏差异存储路径**：花瓣预设运行时生效配置按 **`configurationDefaults ⊕ layer(ref) ⊕ active.diff`** 三层合并，持久化于 `settings.json` 的 **`extension_settings.advancedPreset.presets.petals.active`**，核心结构为 `{ ref: { kind: "recommended", id: "<配置档ID>" }, diff: { connection?, modules?, params?, sampling?, tokenSaving?, cache?, storylines?, multiModel? } }`。
- **通过 `st.extension.manage(action="settings_update", extensionKey="advancedPreset", patch=...)` 修改的硬铁律**：`settings_update` 执行深度合并，且 `configurationDefaults.modules` 中默认已开启若干互斥项。若只把目标开关写成 `true` 而不把同组旧开关显式置 `false`，三层合并后会导致同一互斥组出现多个 `true` 冲突！**修改以下四大互斥组时，必须在 `diff.modules` 中显式将同组其余项置为 `false`**：

| 互斥组（`exclusive`） | 包含模块键名（默认 `true` 标 `*`） | `allowNone` | 精确 `patch` 切换规则 |
| --- | --- | --- | --- |
| **写作模式（`mode`）** | `mode-expansion`*（扩写）、`mode-continuation`（续写）、`mode-expansion-continuation`（扩写后续写） | 否（三选一） | 切至任意模式时，其余两个键全部显式写 `false` |
| **主文风（`main-style`）** | `style-kardia`*、`style-aisthesis`、`style-antheia`、`style-kryos`、`style-melos` | 是（可全 `false`） | 切至非默认主文风时，把 `style-kardia` 及其他同组键显式写 `false`（`style-eros` 不在此组，可自由叠加） |
| **叙事节奏（`pacing`）** | `pacing-control`*（控制节奏）、`plot-advancement`（推进剧情） | 是（可全 `false`） | 开 `plot-advancement: true` 时必写 `pacing-control: false`，反之亦然 |
| **抢话边界（`narrative`）** | `narrative-boundaries`（防抢话）、`narrative-proactivity`（允许抢话） | 是（默认全 `false`） | 开 `narrative-boundaries: true` 时必写 `narrative-proactivity: false`，反之亦然 |

- **典型精确 `patch` 示例**（切传统 RP 续写 + 防抢话 + 张爱玲文风，并关闭内置顶部状态栏）：
```json
{
  "presets": {
    "petals": {
      "active": {
        "diff": {
          "modules": {
            "mode-expansion": false,
            "mode-continuation": true,
            "mode-expansion-continuation": false,
            "narrative-boundaries": true,
            "narrative-proactivity": false,
            "style-kardia": false,
            "style-aisthesis": false,
            "style-antheia": false,
            "style-kryos": true,
            "style-melos": false,
            "status-bar": false
          }
        }
      }
    }
  }
}
```

---

## 2. 10 套推荐配置档、5 种传输协议与渠道排障

### 2.1 5 种传输协议与 10 套推荐配置档

- **5 种传输协议（`connection.transport`）**：`tool-single`（单步工具，支持工具参数流式输出）、`tool-multi`（多步工具）、`structured`（结构化输出 `json_schema`）、`prefill`（助手预填充）、`plaintext`（纯文本标记）。
- **全部 10 套推荐配置档（`active.ref = { kind: "recommended", id: "<id>" }`）**：

| 推荐档 `id` | 适用模型／渠道 | 关键覆盖差异（相对 `configurationDefaults`） |
| --- | --- | --- |
| **`deepseek-tool`** | DeepSeek 经中转站 / 平台默认线路 / `custom` 兼容源（云端新机默认） | `transport: "tool-single"`，`reasoning_effort: "auto"`，`show_thoughts: false` |
| **`deepseek-prefill`** | 仅限 DeepSeek 官方直连 API（支持预填充） | `transport: "prefill"`，`reasoning_effort: "auto"`，`show_thoughts: false` |
| **`deepseek-claude-legacy`** | Claude 4.5 及之前版本 | `transport: "prefill"`，`reasoning_effort: "auto"`，`show_thoughts: false` |
| **`claude-4-6-5`** | Claude 4.6 至 Claude 5（含 Claude Opus 4.7 / 4.8） | `transport: "plaintext"`，`reasoning_effort: "auto"`，`show_thoughts: true` |
| **`claude-5-5-plus`** | Claude 5.5 及之后版本（含 Claude Fable 5.x，原生推理） | `transport: "tool-single"`，`parallelTools: true`，`forceTool: false`，`reasoning_effort: "low"`，`show_thoughts: true`，`modules: { "content-policy": true, "native-reasoning": true }` |
| **`gemini`** | 请求实际到达 **Vertex AI** 的 Gemini（与前端选何反代无关） | `transport: "tool-single"`，`sendThoughtSignature: "vertex"`，`parallelTools: true`，`syntheticTurn: "init-skip-thought"`，`use_sysprompt: false`，`modules: { "skip-thought": true }` |
| **`gemini-aistudio`** | 请求实际到达 **AI Studio** 的 Gemini | 同上，但 `sendThoughtSignature: "aistudio"` |
| **`gemini-other`** | 不确定底层渠道或拒绝签名的 Gemini 中转 | 同上，但**不发送** `sendThoughtSignature` |
| **`other`** | 其他支持结构化输出（`json_schema`）的模型 | `transport: "structured"`，`reasoning_effort: "auto"`，`show_thoughts: false` |
| **`other-tool`** | 其他支持工具调用的通用 OpenAI 兼容模型 | `transport: "tool-single"`，`reasoning_effort: "auto"`，`show_thoughts: false` |

### 2.2 高频渠道与 MVU 变量卡（`<UpdateVariable>`）排障

- **三大高频渠道与变量卡排障**：
  1. **`custom` 源 / 反代配合 `*-tool` 报不支持工具或退化**：SillyTavern 默认依据官方模型列表元数据检测源是否支持工具调用，`custom` 自定义端点或中转站常被误判不支持；必须在 `diff.connection` 中显式保持 **`assumeToolSupport: true`**（云端新机已默认锁定该项）。
  2. **Gemini 报 `400` 思维签名错误**：若请求经中转站落地渠道与所选签名模式不匹配（Vertex AI vs AI Studio），切换至对应渠道档位或回退到 **`gemini-other`**（不发思维签名）；如需在 OpenAI 兼容反代传签名可核对 `openAiSignatures`；此外 `antifiltering`（Gemini 反过滤）会塞入超长情书极耗 Token，默认关闭仅确有需要时再开。
  3. **MVU（`MagVarUpdate`）变量卡 `<UpdateVariable>` 标签不更新排障**：在单步工具通道（`deepseek-tool` / `*-tool`，JSON 工具参数 `submit_workflow`）下，部分模型（如 `deepseek-v4.1-flash`）会在填写 `story` JSON 字符串参数时自动省略末尾嵌套的 `<UpdateVariable><JSONPatch>[...]</JSONPatch></UpdateVariable>` XML 块，导致变量数值冻结不跳变；遇到此类随正文输出 `<UpdateVariable>` 的 MVU 变量卡时，将连接传输方式（`diff.connection.transport`）切为纯文本输出模式（**`"plaintext"`**）并开启输出结构开关（**`diff.modules["output-structure"] = true`**；若该卡已自带交互状态面板或行动按钮，同步关闭花瓣默认的顶部状态栏 `status-bar: false` 与行动选项 `options: false` 避免双栏重叠），即可单轮稳定解析更新变量。
- **切换模型家族注意点**：经诺拉配置或切换酒馆连接档时，后台已自动将当前激活的 `AP · Petals Preset` `active.ref.id` 对齐到匹配的推荐配置档（`custom` 源走 `*-tool` 档同步保留 `assumeToolSupport: true`）。若玩家从网页左 2 手动跨家族换 API，或手动经 `settings_update` 修改曾覆盖过 `diff.connection.transport` 的配置，注意默认深度合并无法靠省略字段删掉旧键——需显式写入目标 `transport`（或完整回读后传 `replace: true` 整体写回）。

---

## 3. 写作三模式与防复述、防抢话、护栏模块

- **为什么刚开玩觉得 AI 老复述我说的话？** 花瓣预设默认开启 **`扩写`（`mode-expansion: true`）**，会把玩家输入当作故事指令或动作大纲，扩展润色成完整叙事——这是默认协作模式设计，并非预设异常。
- **三大写作模式对比（`mode` 互斥组）**：
  1. **`mode-expansion`（扩写，默认）**：玩家只写简短意图、指令或片段，Freesia 负责扩写为完整画面与细节。
  2. **`mode-continuation`（续写，传统 RP 推荐）**：把玩家输入直接视为故事已发生的正文，Freesia 从结尾处接着往下写，**不再复述玩家刚写的内容**。
  3. **`mode-expansion-continuation`（扩写后续写）**：先把玩家输入扩写成完整叙事，再继续向前推进一段新剧情。
- **传统 RP 顺手组合（防复述 + 防抢话）**：切 `mode-continuation: true`（同时显式置 `mode-expansion: false`、`mode-expansion-continuation: false`），并按需开启 **`narrative-boundaries: true`**（防抢话：绝不替 `{{user}}` 说话或行动，同时显式置 `narrative-proactivity: false`）；若相反希望 AI 帮补次要台词与日常动作，则开 `narrative-proactivity: true` 并置 `narrative-boundaries: false`。
- **常用护栏模块（`diff.modules`，非互斥独立开关）**：
  - 默认开启：`anti-evasion`（防回避：不借说教回避冲突或露骨情节）、`banned-expressions`（禁词表：禁用常见陈词滥调、“不是……而是……”句式、强化副词与破折号）、`character-enhancement`（角色增强）、`no-wrap-up`（防总结/升华）、`mode-preface`；
  - 默认关闭按需开：`cot-compatibility`（思维链兼容：兼容自带 `<thinking>` 输出要求的角色卡）、`emotional-stability`（防情绪化）、`nsfw-protocol`（防发情）、`output-structure`（输出结构强化）、`native-reasoning`（Claude ≥ 5.5 原生推理防 `reasoning_extraction` 拒绝）。

---

## 4. 6 套文风、叙事节奏与防油腻指南

- **5 套主文风（`main-style` 互斥组，一次最多选 1 套，也可全关保持中性）**：
  - **`style-kardia`（Kardia，默认）**：自适应元文风——先分析当前角色设定与历史语境，再自动校准语域、参照作品与节奏，最稳妥百搭；
  - **`style-aisthesis`（Aisthesis）**：写作的零度 + 冰山理论 + 行为主义——摄像机客观视角，克制不写多余内心独白，干净冷峻且具备硬汉派可读性；
  - **`style-antheia`（Antheia）**：现代通俗文学融合治愈系 / 日常系 ACG 美学——柔和流畅，擅长微日常细节与人物关系流动；
  - **`style-kryos`（Kryos）**：唯美主义、象征主义与意识流先锋文风——取法 1920–40 年代中国现代主义（新感觉派、**张爱玲**、李金发），意象稠密华丽带冷冽余味；
  - **`style-melos`（Melos）**：日式轻小说腔调——对话驱动、轻快吐槽与联想式内心独白。
- **可叠加副文风（非互斥）**：
  - **`style-eros`（Eros · NSFW）**：轻小说风格的亲密/NSFW 描写（注重人体美学与动作细节），**可与上述任意主文风同时开启叠加**。
- **叙事节奏（`pacing` 互斥组）**：
  - **`pacing-control`（控制节奏，默认开）**：放慢镜头聚焦当下对话、微表情与细节，不急于跳场；
  - **`plot-advancement`（推进剧情，默认关）**：积极引入新事件、抉择与转折，适合感觉剧情原地踏步时切换（切入时须显式置 `pacing-control: false`）。
- **防油腻与去 AI 腔组合**：保持 `banned-expressions: true` 与 `no-wrap-up: true`；若仍有特定高频套话，补充进下方 `diff.params` 的三张自定义禁词表。

---

## 5. 写作参数（`params`）与 5 大输出结构开关

### 5.1 `diff.params` 核心写作参数
- **字数与策略**：
  - `length`：目标故事正文字数（不含思考与卡片结构；内置常用档 `400` / `600` / `800` / `1200`，`0` 为未限定）；
  - `lengthMode`：长度策略——`""`（未设）、`"approx"`（约）、`"atLeast"`（至少）、`"atMost"`（至多）。
- **5 种叙述视角（`narrativePerson`，仅影响旁白叙述、不影响对白，空串沿用前文）**：
  - `"first"`（第一人称）、`"second"`（第二人称）、`"third"`（第三人称）、`"alternating-third-first"`（三/一交替）、`"alternating-third-second"`（三/二交替）。
- **4 层语言控制**（均支持 `"简体中文"` / `"繁體中文"` / `"English"` / `"日本語"` / `"한국어"`，空串沿用故事现状）：
  - `language`（正文与 Freesia 回复语言）；
  - `dialogueLanguage`（角色对白语言，与正文语言不同时句后附翻译）；
  - `workflowLanguage`（Freesia 与 Petals 内部讨论/思考语言，设 `"English"` 可省 Token）；
  - `draftLanguage`（仅 `iterative` 迭代工作流生效，指定初稿撰写语言、终稿再翻回正文语言）。
- **自定义禁词三表（字符串数组，开 `banned-expressions` 时并入内置表，关时单独发送）**：
  - `bannedWords`（单词，如 `["闪过", "一丝"]`）；
  - `bannedPhrases`（套话与意象，如 `["指节发白", "激起涟漪"]`）；
  - `bannedExpressions`（句式与表达，如 `["不是……而是……", "嘴角勾起一抹弧度"]`）。

### 5.2 5 大输出结构开关（`diff.modules`）
1. **`status-bar`（默认 `true`）**：在正文上方渲染顶部场景状态栏（日期/第 N 天、星期、时间、地点、天气）。**双状态栏避让**：当角色卡本身已自带原生 `<StatusData>` / MVU 状态栏或重前端面板时，将 `status-bar` 设为 `false` 即可收起花瓣顶部状态栏，避免画面叠出两条状态栏。
2. **`options`（默认 `true`）**：在消息下方渲染可点击的行动选项卡片（单击填入输入框，`Ctrl`/`⌘`+单击直接发送）；不需要时设为 `false`。
3. **`event-synopsis`（默认 `true`）**：每轮输出 `<synopsis>` 事件摘要卡片；同时也是「省 Token」折叠早期楼层的必备数据源。
4. **`always-reply`（默认 `false`）**：开启后每段故事末尾 Freesia 都会附带一段简短私人元回复（像搭档在旁陪聊点评）。
5. **`freesia-comments`（默认 `false`）**：开启后当 Freesia 回复你时（打开 `always-reply` 或本轮含 `@Freesia`），会在正文词句下方标出**虚线下划线行内批注**，悬停或轻点即可查看小苍兰吐槽或点评（面板 `ui.annotations.show` 控制显隐）。

---

## 6. 工作流、输入框 5 快捷图标、`@Freesia` 记忆与 `#支线`

### 6.1 4 种工作流（`diff.connection.workflow`）
- **`linear`（默认线性）**：`questions`（提问）→ `planning`（Petals 规划建议）→ `final`（Freesia 成稿），速度与成文质量最均衡；
- **`iterative`（迭代精修）**：`questions` → `planning` → `draft`（初稿）→ `feedback`（审稿反馈）→ `final`（修订终稿），适合高要求长精修（耗时与 Token 更高）；
- **`edit`（审校补丁）**：`questions` → `planning` → `final`（成稿）→ `review`（自检）→ `edit`（精确字符串补丁），消息卡片支持一键切换查看原稿与修后稿；
- **`task`（任务回合）**：`thinking` → `content`，由 `@Freesia` 元指令自动触发执行总结、代写、记忆或设定讨论。

### 6.2 输入框上方 5 个快捷图标（`AP · Petals Preset` 快速回复集）
激活花瓣预设后，输入框上方会自动出现一排 5 个小图标：
1. **`@`（Freesia）**：在输入框追加 `@Freesia`，直接向小苍兰发元指令（聊天、问设定、改风格或嘱咐记笔记）；
2. **卷轴（Summary）**：一键发送 `@Freesia` 总结请求，生成截至当前的剧情回顾（`recap`）；
3. **羽毛笔（Ghostwrite）**：以输入框文字为提示请 Freesia 替你代写下一句玩家回复（同时也接管 ST 原生底栏「代写/Impersonate」菜单项）；
4. **`#`（Storyline）**：在输入框追加 `#`，快速续写最近一条支线；
5. **分支（New branch）**：在输入框追加 `#?`，开启一条由 AI 自动命名的新支线。

### 6.3 `@Freesia` 元指令与双层记忆
- **元指令**：在输入框以 `@Freesia` 开头即可直接与文学妖精对话，支持纯任务指令（总结/代写/查设定/写记忆）或混入故事输入一起下达；历史保留最近 `recentCount`（默认 `3`）条元对话上下文。
- **双层记忆（面板「记忆」页可随时增删改）**：
  - **聊天记忆（`chat`）**：归属当前聊天会话，删除楼层、重新生成或滑楼时自动随版本回滚；
  - **全局记忆（`globalMemory`）**：使用该预设的所有聊天共享，AI 写入的条目仍绑定对应楼层版本（删/重抽/滑走自动撤销，滑回自动恢复）。

### 6.4 平行故事线（`storylines`）与变量冻结（`freezeVariables`）
- **标签语法**（不加 `#` 即主线；`#` 前除紧跟英文字母或数字外无需空格）：
  - `#名称`：写或进入名为「名称」的支线；
  - `#`：续写最近一条支线；`#?`：开启由 AI 命名的新支线；
  - `#if名称` / `#if?`：**if 线**（故事的另一种可能，默认对其他故事线不可见）；
  - `#@名称` / `#@` / `#@?`：标记该条支线对其他故事线隐藏；
  - `#!名称` / `#!` / `#!?`：收到回复后将该支线直接升格为新主线（原主线留作支线）。
- **阻止支线变量更新（`diff.storylines.freezeVariables`）**：
  - **`"all"`（默认）**：主线以外的所有支线轮次都会阻止 MVU 执行变量更新命令，并在本轮结束后把酒馆助手的聊天变量与楼层变量恢复为本轮前状态，防止支线数值污染主线；
  - **`"if"`**：仅 if 线冻结变量，普通支线照常更新；
  - **`"off"`**：所有故事线均正常更新变量。
- 若不想使用 `#` 标签，可在 `diff.storylines.enabled` 设为 `false`，`#` 将按普通文本发送。

---

## 7. 省 Token、粘性缓存、我的模组 6 锚点、多模型与多模态边界

- **省 Token（`diff.tokenSaving`）**：
  - 默认 `enabled: false`、`keepFullTurns: 6`（保留最近 6 轮完整正文）、`truncateUserAfter: 2000`、`userInput: "remove"`；
  - **核心前提**：开启 `tokenSaving` 时**必须保持 `event-synopsis: true`**，否则早期楼层缺少 `<synopsis>` 摘要数据源；
  - **传统 RP 续写注意项**：默认 `userInput: "remove"` 专为扩写模式设计（因为扩写正文与摘要已涵括用户输入）；若已切到 `mode-continuation`（续写模式），建议把 `userInput` 改为 `"keep"`（原样保留）或 `"truncate"`（截断前 N 字），避免早期玩家台词完全消失。
- **粘性缓存优化（`diff.cache`）**：
  - 默认 `enabled: false`、`ttlMinutes: 5`（Claude 默认 5 分钟，使用 1 小时缓存时可调为 `60`；`0` 为不限）、`maxDeferredTurns: 8`；
  - 开启后在提示词缓存有效期内沿用上一轮对旧楼层的渲染方式（暂缓摘要替换），直到 TTL 过期、换模型/源、工具或历史前提示词（如世界书激活）变化、或超出最大延迟轮数后再一次性刷新，大幅提升 Prompt Cache 命中率。
- **我的模组（`userModules`）6 大插入锚点与内置模板**：
  - 在面板「模组」页顶部可不改动预设正文直接挂载自定义提示词，支持条件触发（传输/工作流/参数/模组开关/关键词正则/表达式）、单选或多选分组、导入导出 `*.ap-modules.json`，且随预设更新原样保留；
  - 6 个开放插入锚点：`after-identity`（核心身份之后）、`after-role`（角色之后）、`guidelines`（写作指南内）、`writing-style`（文风块内）、`after-history`（历史与记忆之后）、`before-task`（工作流任务之前）；
  - 内置两套模板：**`custom-cot`（Custom CoT）** 与 **`custom-style`（Custom writing style）**。
- **多模型分工（`diff.multiModel`）**：
  - 默认 `enabled: false`；先在 AP「连接」页新增多个连接绑定，再为不同角色（如 `narrator` Freesia 绑强文笔主模型、`editor` Petals 绑轻快规划模型）分别指派模型，同一角色的相邻步骤自动合并请求。
- **多模态插图与台词语音边界**：
  - 花瓣预设内含 `illustrations`、`voice` 开关及 `illustrationContent`（`scene`/`closeup`）、`illustrationView`（`first`/`third`）参数，但实际生图与配音需在 AP「媒体」页单独配置外部服务商（OpenAI、Gemini、NovelAI、OpenRouter、Fish Audio、ElevenLabs、MiniMax 等）及对应密钥；云端默认 CSP 线路不包含免费生图或语音配额。
