# 预设、Prompt Manager 与常用宏速查（ST 1.19.1）

## 1. Chat Completion vs Text Completion 的区别

- **Chat Completion（主流，默认推荐）**：面向 OpenAI、Claude、Gemini、DeepSeek、OpenRouter、中转站等现代对话 API。核心配置都在顶栏第 1 个图标的 **Chat Completion Presets**（存在 `OpenAI Settings/`），使用 **Prompt Manager** 以积木块形式编排发送给模型的 `system / user / assistant` 消息序列。
- **Text Completion**：面向本地 KoboldCPP / llama.cpp / TextGenWebUI 等补全模型。需配合顶栏第 3 个图标（A）里的 **Context Template**（上下文拼装模板）、**Instruct Mode**（ChatML/Llama3 等对话标记）和 **System Prompt** 共同工作。
- **常见误区**：玩家用着 DeepSeek / Claude / OpenAI（Chat Completion），却去改顶栏第 3 个图标里的 Instruct 模板——**在 Chat Completion 下 Instruct / Context 模板不生效**，真正生效的是顶栏第 1 个图标里的 Prompt Manager 预设。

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
   - 每个提示词块都可在 `prompt_order` 里独立开关（`enabled`）和拖拽排序，也可设 `injection_position: 1`（In-chat @ Depth）将其插到聊天记录倒数第 N 层，增强执行力。

---

## 3. 采样参数通俗调优指南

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
