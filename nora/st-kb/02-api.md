---
id: "02-api"
title: "02：API 模型接入与连接配置（ST 1.20.1）"
summary: "顶栏左 2 API 连接：5 大 API 类型、26 种聊天补全来源与自定义端点、密钥管理、代理预设、提示词后处理、附加参数与请求头、Token 限制参数与 5 步亮绿灯。"
keywords: ["亮绿灯", "中转站", "反代", "填key", "连不上", "接api", "400", "401", "403", "429", "502", "api连接", "聊天补全", "自定义", "密钥", "代理预设", "提示词后处理", "连接配置", "绿灯", "附加参数", "请求头", "请求标头", "include_headers", "include_body", "exclude_body", "max_completion_tokens", "openai_token_limit_parameter", "token限制参数", "token 限制参数", "custom-connection", "deepseek-flash", "命名 Custom 提供商", "openrouter-providers"]
---

# 02：API 模型接入与连接配置（ST 1.20.1）

> **定位与职责**：本篇唯一承载顶栏左 2【插头 `fa-plug-circle-exclamation` · `API 连接`】的完整功能，包括 5 大 API 类型、26 种 `聊天补全来源` 与自定义端点、15 种本地/云端文本补全后端、`管理 API 密钥`、`代理预设`、`提示词后处理` 8 档模式、`附加参数`、状态检测与测试消息、`API 连接配置`（Connection Profiles）及 5 步亮绿灯流程。

---

## 1. 顶栏左 2 插头（`API 连接`）五大 API 类型

打开顶栏左起第 2 个**【插头 `fa-plug-circle-exclamation` · `API 连接`】**（未进聊天时也可点欢迎页正中 `[API 连接]`），顶部 **`API`** 下拉框提供 5 大协议通道：

| `API` 大类（中文译名） | 适用场景与典型模型 | 关键注意点 |
| --- | --- | --- |
| **`聊天补全`**（`Chat Completion`） | **99% 云端与主流商业/中转模型首选**（DeepSeek、OpenAI、Claude、Gemini、OpenRouter、硅基流动、月之暗面、智谱 Z.AI、MiniMax 及各类 OpenAI 兼容中转站） | 配合顶栏左 1 `AI 响应配置` 的 `对话补全预设` 与 Prompt Manager 使用（详见 [08-presets.md](08-presets.md)）；顶栏左 3 的文本模板灰显无效 |
| **`文本补全`**（`Text Completion`） | 本机或自建服务器跑开源权重（llama.cpp、KoboldCpp、Ollama、vLLM、TabbyAPI、Oobabooga 等）或 OpenRouter 原始补全接口 | 需在顶栏左 3 `高级格式化设置` 选对 `上下文模板` 与 `格式指引模板`（详见 [09-sampling.md](09-sampling.md)） |
| **`NovelAI`** | NovelAI 官方订阅写作模型 | 填写 `Novel AI API 密钥` 并选择 `Novel AI 模型` |
| **`KoboldAI`** | 经典版 KoboldAI Classic / United 接口 | 输入经典后端 `API 地址` 并连接 |
| **`AI Horde`** | 免费分布式社区算力网络（支持匿名密钥或注册账户攒 Kudos） | 可勾选 `仅信任的工作单元`、`根据工作单元能力调整上下文长度`/`响应长度`；**注意隐私提示：避免向 Horde 发送敏感信息** |

---

## 2. `聊天补全`（Chat Completion）全来源与自定义端点

在 `API` 选中 **`聊天补全`** 后，下方 **`聊天补全来源`**（`Chat Completion Source`）内置全部 26 个官方与兼容来源：

### 2.1 主流官方与聚合来源

- **直连国际大厂**：`OpenAI`、`Claude`、`Google AI Studio`、`Google Vertex AI`（支持 `快速模式（API 密钥）` 与 `完整版本（Service Account）` JSON 验证及 `地区：` 选择）、`Azure OpenAI`（`Azure 基础 URL`、`部署名称`、`API 版本`、`Azure API 密钥`）、`xAI (Grok)`、`MistralAI`、`Cohere`、`AI21`、`Perplexity`、`Groq`、`Cloudflare Workers AI`（需 `Cloudflare Account ID`）。
- **主流中文与国内友好源**：`DeepSeek`（官方来源默认模型示例含 `deepseek-flash` / `deepseek-chat`）、`Moonshot AI`（Kimi）、`SiliconFlow`（支持 `Global (siliconflow.com)` 与 `China (siliconflow.cn)` 端点切换）、`MiniMax`（支持 `Global (minimax.io)` 与 `China (minimaxi.com)` 端点切换）、`Z.AI (GLM)`（支持 `通用 API` 与 `编码 API` 端点切换）。
- **聚合与路由平台及统一模型整理**：`OpenRouter`（支持 OAuth `授权`、`查看剩余额度`、`允许后备提供商`、`模型提供商`与`模型量化`筛选）、`NanoGPT`（支持按量付费开关）、`Fireworks AI`、`Chutes`、`Electron Hub`、`CometAPI`、`AI/ML API`、`Pollinations`（支持匿名或密钥认证）；ST `1.20.1` 将模型列表的 **统一模型分组与排序**（`group_models` 按厂商分组 / `sort_models` 按名称或上下文等排序）统一推广至支持模型列表的聊天补全来源。

### 2.2 `自定义（兼容 OpenAI）` 第三方中转站、扩展命名提供商与本地网关

若使用阿里云百炼、火山方舟、第三方中转站或本地 OpenAI 兼容代理（如 LM Studio、One-API / New-API），将 **`聊天补全来源`** 选为 **`自定义（兼容 OpenAI）`**，填写三项核心字段：

1. **`自定义端点（基础 URL）`**（例如 `http://localhost:1234/v1` 或服务商给出的 `https://.../v1`）；
2. **`自定义 API 密钥`**（本地无鉴权网关可留空）；
3. **`模型 ID`**（例如 `gpt-4o`、`deepseek-chat`，或点击底部 `连接` 后在模型下拉框直接选择）。

- **扩展注册命名 Custom 提供商（ST 1.20.1）**：第三方扩展可在自定义源下注册独立的命名 Custom 提供商并复用其他官方来源已保存的密钥引用；若从命名提供商切回手动填写的自定义端点，务必重新确认并保存端点地址与密钥避免出现 API 根地址变更冲突。

---

## 3. `文本补全`（Text Completion）后端列表

当 `API` 选择 **`文本补全`** 时，`API 类型` 下拉框支持以下 15 种后端：

- **本机/自托管推理引擎**：`llama.cpp`、`KoboldCpp`、`Ollama`（支持直接 `下载` 模型）、`vLLM`、`TabbyAPI`（支持内置 HuggingFace 模型下载器与 `Tabby 模型提示前缀`）、`Text Generation WebUI (oobabooga)`、`Aphrodite`、`通用（兼容 OpenAI）[LM Studio、LiteLLM 等]`。
- **云端文本补全托管**：`OpenRouter`、`TogetherAI`、`Featherless`（带内置分类与日期搜索栏）、`InfermaticAI`、`DreamGen`、`Mancer`、`HuggingFace (Inference Endpoint)`。
- **文本补全常用开关**：`跳过状态检查`、`从后端获取上下文长度`、`API 密钥（选填）`、`服务器 URL`、`可用模型` / `自定义模型（选填）`。

---

## 4. 密钥管理、代理预设、提示词后处理与连接选项

### 4.1 `管理 API 密钥`（`fa-key`）

- 点击各 API 密钥框旁的钥匙图标（**`fa-key` · `管理 API 密钥`**）弹出密钥管理器：
  - 出于隐私保护，点击“连接”后界面中的密钥明文会自动隐藏，界面仅显示 `密钥已保存` 或 `❌ 缺少密钥`；
  - 支持在同一服务商下保存多把密钥，进行 **`添加密钥`**、**`选择`** 切换、**`重命名`**、**`复制 ID`** 与 **`删除`**（另提供 `查看隐藏的 API 密钥` 仅供本地所有者排查，Nora 与 `st-mcp` 严禁读取或回显任何明文）。

### 4.2 `代理预设`（`Proxy Presets`）

- 用于为官方源配置反向代理，字段包括 **`代理名称`**、**`代理服务器 URL`**（末尾缺路径时常需补 `/v1`）与 **`代理密码`**（带小眼睛 `fa-eye-slash` 切换明文）。
- **安全警告**：ST 原生提示使用非本人架设的第三方反代存在隐私泄露风险，连接前会弹出确认警告。

### 4.3 `提示词后处理`（`Prompt Post-Processing` 8 档模式）

部分模型或中转站对消息角色交替顺序（如禁止连续两条 `system`/`user`、必须以 `user` 开头）有严格要求，遇到 400 报错时在 `提示词后处理` 中按需切换全部 8 档之一：

1. **`未选择`**（原样发送 Prompt Manager 组装的消息列表）；
2. **`合并相同角色连续的发言（含工具）`**；
3. **`半严格（强制对话角色交替）（含工具）`**；
4. **`严格（强制对话角色交替、用户最先）（含工具）`**；
5. **`合并相同角色连续的发言`**（无工具调用）；
6. **`半严格（强制对话角色交替）`**（无工具调用）；
7. **`严格（强制对话角色交替、用户最先）`**（无工具调用）；
8. **`单一用户消息（无工具）`**（将整段提示词压平为单条用户消息发送，适合仅接受单条输入的特殊接口）。

### 4.4 全来源 `附加参数`、OpenAI `Token 限制参数`、状态检查与测试消息

- **全聊天补全来源统一开放 `附加参数`（`Additional Parameters`，ST 1.20.1）**：不再局限于自定义端点，**全部聊天补全来源**均可点开高级弹窗按 YAML 精细覆写请求，面板按钮旁同时显示**生效计数徽标**提示当前已生效的参数与标头条数：
  - **`包括主体参数`**（`include_body`：如追加 `top_k: 20`、`repetition_penalty: 1.1`）；
  - **`排除主体参数`**（`exclude_body`：如排除不支持的 `frequency_penalty`、`presence_penalty`）；
  - **`包含请求标头`**（`include_headers`：追加自定义 HTTP Header）。
- **OpenAI `Token 限制参数`（`openai_token_limit_parameter`，ST 1.20.1）**：在 OpenAI 聊天补全来源与预设中可切换 **`自动`**（`auto`）、**`max_tokens`** 或 **`max_completion_tokens`**，方便兼容 OpenAI 推理系列模型或强制要求 `max_completion_tokens` 的兼容接口（亦见 [08-presets.md](08-presets.md)）。
- **`自动连接到上次的服务器`**：刷新或重启页面后自动重连上次成功使用的 API。
- **`绕过 API 状态检查`** 与 **`显示外部模型（由 API 提供）`**：当中转站未实现 `/models` 检测接口导致卡在无连接时，可勾选绕过状态检查直接通信。
- **`发送测试消息`**（`Test Message`）：向模型发一条极短测试请求验证实际出字是否正常；**注意界面明确提示：发送测试消息会真实消耗对应 API 的额度！**

---

## 5. `API 连接配置`（Connection Profiles）与网页 5 步亮绿灯流程

### 5.1 连接配置档 6 个管理按钮

抽屉上部的 **`API 连接配置`** 栏可将当前 API 大类、来源、端点、模型、密钥引用、提示词后处理、关联预设，以及 ST `1.20.1` 新增捕获的 **`附加参数`**（`include_body`/`exclude_body`/`include_headers`）、**`openrouter-providers`** 与 **`custom-connection`**（自定义连接完整快照与跨分类密钥引用）打包成一键切换方案，右侧按钮依次为：

1. **`查看 API 连接配置详情`**（`i` 图标）：查看该方案包含及排除的所有设置字段；
2. **`新建一个 API连接配置`**（**文件带加号 `fa-file-circle-plus`**）：把当前连接状态另存为全新独立方案，点击字段名可将其从方案中排除；
3. **`更新 API连接配置`**（软盘图标）：用当前页面参数**覆盖写入**下拉框里正选中的那个方案；
4. **`编辑 API连接配置`**（铅笔图标）：修改方案名称与勾选/排除保存的字段；
5. **`重载 API连接配置`**（循环箭头图标）：放弃未保存改动，重新载入该方案；
6. **`删除 API连接配置`**（垃圾桶图标）：删除当前选中的连接方案（不删除其他方案）。

### 5.2 网页 / 手机自填自备 API 5 步亮绿灯流程（缺一不可）

玩家在网页手动接入 DeepSeek / OpenAI / 硅基流动 / 中转站等自备 Key 时，按以下 5 步操作，**绝不能漏第 4 步点【连接】看绿点和第 5 步点【文件带加号】另存新档**：

1. **打开插头抽屉**：点顶栏左起第 2 个**【插头 `fa-plug-circle-exclamation` · `API 连接`】**；
2. **选对大类与来源**：顶层 `API` 选 **`聊天补全`**；下方 **`聊天补全来源`** 选对应服务商（第三方中转站选 **`自定义（兼容 OpenAI）`** 并填 `自定义端点（基础 URL）`）；
3. **填 Key 并选模型**：粘贴 **`API 密钥`**，在模型下拉框选好模型（例如官方 DeepSeek 来源默认示例 `deepseek-flash` 或日常常用的 `deepseek-chat`）；
4. **点底部【`连接`】看亮绿点**：必须点击抽屉底部的 **`连接`** 按钮，等状态指示圆点**变绿**显示已连接才算接通（只粘贴不点连接不会生效）；
5. **点【文件带加号】另存新档保住原有配置档**：
   - 回到上部 **`API 连接配置`** 栏，点下拉框右侧的**【文件带加号 · `新建一个 API连接配置`】**起名保存（如“DeepSeek 日常”）；
   - **关键防呆**：**别直接点软盘图标（`更新 API连接配置`）**，否则会覆盖下拉框当前选中的原有配置档！另存独立新档后，原有配置档原封不动保留，随时可在下拉框一键切回；
   - 手机端配完后再点一下顶栏左 2 插头图标收起抽屉回到聊天。
