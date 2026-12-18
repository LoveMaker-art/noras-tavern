# 预设、高级格式化与常用宏指南（ST 1.19.1）

本文采用「网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆」双轨结构，严格对齐官方 SillyTavern `1.19.1` 中文界面。

---

## 1. 网页 / 手机手把手入口：顶栏左 1（滑块）vs 顶栏左 3（大写字母 A）

### 顶栏左 1 · 三条横滑块（`fa-sliders` · `AI 响应配置`）— 聊天补全预设主阵地

1. **顶部预设栏**：下拉框选择当前启用的聊天补全预设（默认 `Default`）；右上角一排按钮依次为：
   - **带右箭头的文件（`fa-file-import` · `导入预设`）**：点这里选本地社区 `.json` 预设文件直接导入（手机端直接选文件，无需拖拽）；
   - **`导出预设`**（`fa-file-export`）与 **`删除预设`**（`fa-trash-can`）；
   - 下拉框右侧另有更新当前预设（软盘）、重命名（铅笔）、另存为新预设（文件带加号）。
2. **采样与推理控制**：调整上下文长度、最大回复长度、温度、Top P、流式输出，以及 **`请求模型推理`**（Reasoning 强度开关：低/中/高或自动，用于控制带思考链模型的推理深度与出字速度）。
3. **下方 Prompt Manager（提示词管理器）**：可展开每一块提示词积木，单独勾选开关、点击铅笔编辑内容，或拖拽调整发送顺序。手机端调完后**再点一下顶栏左 1 滑块图标**收起抽屉。

### 顶栏左 3 · 大写字母 A（`fa-font` · `AI 回复格式化` / 面板标题 `高级格式化设置`）

- **重要防呆（聊天补全灰显提示）**：点开该抽屉后顶部会明确写着**“灰色选项在使用聊天补全 API 时无效”**。
  - 当玩家使用 DeepSeek / Claude / OpenAI / Gemini / OpenRouter / 中转站（即**聊天补全 Chat Completion**）时，里面的`上下文模板`与`指令模板`都是灰显无效的——想换文风预设或调提示词，必须去**顶栏左 1【三条横滑块 · `AI 响应配置`】**。
  - 只有使用本地 KoboldCPP / llama.cpp / TextGenWebUI 等**文本补全（Text Completion）**模型时，上下文模板与指令模板才生效。
- **聊天补全下照样生效的核心项 — Reasoning 思考链解析与 `<think>` 折叠**：
  - 在本面板的推理/思考链格式设置里，可配置 `<think>` / `</think>` 自动解析与默认折叠显示，避免深度思考模型的内心草稿直接裸露混进正文。

---

## 2. Chat Completion Prompt Manager 组装逻辑

Prompt Manager 列表从上到下决定发给模型的最终顺序，常见积木分为两类：

1. **内置占位符（Markers，动态填充实时数据）**：
   - `World Info (before)` / `World Info (after)`：角色前/后世界书；
   - `Persona Description`：当前玩家马甲描述；
   - `Char Description` / `Char Personality` / `Scenario`：角色卡核心字段；
   - `Dialogue Examples`：对话示例；
   - `Chat History`：实际聊天记录（`At Depth` 世界书与 Author's Note 会按深度插在聊天记录内部）。
2. **自定义提示词块（Prompts）**：
   - 如 `Main Prompt`（主文风/视角要求）、`Auxiliary / Jailbreak`（文风强化或防敷衍指令）、`NSFW / Plot Rules`、`Prefill`（以 `assistant` 角色垫底引导输出开头）。
   - 每个提示词块都可在 `prompt_order` 里独立开关（`enabled`）和调整排序，也可设 `injection_position: 1`（In-chat @ Depth）将其插到聊天记录倒数第 N 层，增强执行力。

---

## 3. 采样参数调优指南

| 参数 | 作用说明 | 常见建议值 |
| --- | --- | --- |
| **Temperature（温度）** | 控制创意与发散度；越高越有文采但也越容易胡言乱语/跑偏 | 中文 RP 常见 `0.8–1.1`（DeepSeek/Claude 建议 `0.8–1.0`） |
| **Top P** | 截断低概率词尾；与温度配合防胡话 | `0.9–1.0` |
| **Frequency / Presence Penalty** | 抑制车轱辘话/复读；过高会导致怪词或断句异常 | `0.0–0.2`（Claude 通常设为 `0`） |
| **Max Response (Tokens)** | 单次回复最大长度；回复突然半句截断优先调大此项 | `1024–4096`（长文/带思考链可调至 `4096–8192`） |
| **Context Size（上下文长度）** | 发给模型的总记忆上限；越大记得越久，但费用越高、部分模型过长易降智 | 常用 `16384–65536` |
| **Streaming（流式输出）** | 边生成边打字显示；卡顿时可临时关闭排查是否为中转站流式断连 | 默认开启 |

---

## 4. ST 1.19 常用宏（Macros）速查

宏在发送提示词或展示开场白时由 ST 自动替换（不区分大小写）：

- **角色与玩家**：`{{char}}`（当前角色名）、`{{user}}`（当前玩家马甲名）、`{{persona}}`（当前玩家人设正文）、`{{description}}`、`{{personality}}`、`{{scenario}}`。
- **时间与环境**：`{{time}}`、`{{date}}`、`{{weekday}}`、`{{isotime}}`、`{{isodate}}`、`{{idle_duration}}`（距上次聊天过去多久）。
- **对话引用**：`{{lastMessage}}`（最后一条消息）、`{{lastUserMessage}}`、`{{lastCharMessage}}`、`{{lastMessageId}}`。
- **变量与随机**：
  - `{{getvar::变量名}}` / `{{setvar::变量名::值}}`（当前聊天局部变量）；
  - `{{getglobalvar::变量名}}` / `{{setglobalvar::变量名::值}}`（全局跨聊天变量）；
  - `{{random::选项A::选项B::选项C}}`、`{{roll::1d20}}`（掷骰子）；
  - `{{// 注释文本}}`（纯注释，发给模型前会被静默剔除，不占 Token）。

### 对应 `st-mcp` 工具

- 只读：`st.preset.list`（列出 Chat/Text/Instruct/Context/Sysprompt/Reasoning 全 8 类预设）、`st.preset.inspect`。
- 写入（均需 `confirm: true`，自动落盘改前滚动快照）：
  - `st.preset.apply`（快速切换 Chat Completion 预设与白名单采样/思考链参数，含 `reasoningEffort`、`showThoughts`、`customPromptPostProcessing`、`stream`，或从上传目录导入预设 JSON）；
  - `st.preset.save`（新建或合并编辑全 8 类预设的采样/思考链参数与 Prompt Manager 提示词块增删改/启停/排序）；
  - `st.preset.manage`（通过官方恢复接口 `restore` 还原内置默认预设，或将脱敏后的预设受控 `export` 到导出目录）；
  - `st.preset.delete`（安全删除用户指定预设）。
