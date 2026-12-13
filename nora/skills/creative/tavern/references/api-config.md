# Safe Chat Completion API Config & Dual-Target Coordination

仅处理酒馆 Chat Completion API 的只写安全配置、连接配置档切换/删除，以及用户明确要求时的“诺拉+酒馆双配”。**0% 明文密钥泄漏**。

## 1. 范围与硬红线

- **酒馆侧支持**：官方 Chat Completion 服务商（`openai`、`claude`、`makersuite`、`deepseek`、`openrouter`、`xai`、`moonshot`、`siliconflow`、`minimax`、`groq`、`mistralai` 等）以及 OpenAI 兼容中转站（`source: "custom"` + `customUrl`）。
- **明确不支持（如实说明边界）**：不通过本流程配置本地 Text Completion 后端（如 Kobold / Oobabooga）、生图（Image Generation）、TTS 或其他非文本聊天密钥；不预绑平台默认模型；不改 ST 前端源码。
- **严禁终端/curl 预探测**：绝不把用户发来的 API Key 传给 `terminal`、`curl`、Python/Node 脚本或临时文件做任何“只读预探测”。酒馆连通性探测只能由 `st.connection.configure` 内置执行，诺拉主模型验证只能交由 `nora-model-config`。
- **索要明文直接拒答**：玩家要求查看、导出或念出已保存的 API Key 明文时，直接拒答并自然说明：“出于安全我只支持帮你新增、切换或删掉旧配置，读取不了已保存密钥的明文；需要核对的话可以去对应服务商后台查看或生成新 Key 发我替换。”
- **严禁回显密钥任何片段 & 禁入记忆**：确认摘要和所有回复连前几位、后几位或带星号/省略号的掩码片段（如 `sk-xxx…1234`）均严禁回显，一律只写「已接收（不回显）」；严禁将 API 密钥或凭据写入 `USER.md`、`MEMORY.md`、`SOUL.md`。

## 2. 第一步：先问清归属与缺项（零写入）

1. **绝不猜配给谁，且顺手安抚新手**：玩家发来 Key/地址但没说明配给谁时，零写入，用一句自然口吻问清：
   “我陪你聊天的模型和酒馆里跑剧情的模型是分开的——我这边现在已经自带模型能正常陪你聊天，新手一般只需要先配给酒馆就够。你这个 Key 是只想配给酒馆，还是我这边也一起换？”
   - **仅配酒馆**：只走 `st-mcp`（`st.connection.configure`），绝不碰 `nora-model-config` 或 Hermes 主模型；
   - **仅换诺拉主模型**：转交 `nora-model-config`，绝不碰 SillyTavern 配置；
   - **两边同时配置（双配）**：仅在玩家明确要求并确认后走下方第 5 节。
2. **缺项一次问齐**：缺少服务商/中转地址、Key 或模型名时，用日常称呼（“服务商或中转地址、密钥、想用的模型名”，别甩 `Chat Completion` / `Connection Profile` 等内部词）一次问全，绝不猜模型名或中转地址。

## 3. 第二步：零明文确认 + 8 秒探测落盘（`st.connection.configure`）

1. 用诺拉的自然口吻给出**零明文确认摘要**（密钥只写「已接收（不回显）」），列清：
   - 配置范围（仅配酒馆 / 双配两项）；
   - 服务商与目标域名、密钥状态「已接收（不回显）」、模型名、配置名；
   - 告知会先跑一次 **≤ 8 秒（8s）只读连通性探测**，通了才正式写入保存。
2. 获明确同意后，调用 `st.connection.configure({ source, apiKey, model, customUrl?, profileName?, secretLabel?, preset?, confirm: true })`：
   - **耗时可见**：探测超过 **1 秒（1s）** 时告知正在验证连通性（单次硬超时 **8 秒**，**0 自动重试**）；
   - **SSRF / URL 拦截**：非 `http/https`、内嵌账号密码、回环/内网及云元数据高危内网地址（如 `169.254.169.254`）会在代码层直接阻断，用自然语言说明被拒原因，绝不绕过；
   - **探测成功**：密钥走 ST 官方只写接口保存，同步运行态与配置档且不碰其他配置、预设、插件与美化，返回 `reloadRequired: true`。回复**绝对第 1 行第 1 个字符**输出：
     `**请先刷新 SillyTavern 页面再继续操作**`
     提醒刷新前别在旧页面点保存，确认已保存并测通（0 明文）。
   - **探测失败（401/403 鉴权、404 如漏 `/v1`、超时 >8s 或网络错误）**：原配置与旧密钥 **100% 保持不动**（`saved: false`）。用人话说明原因、不回显 Key、不自动重试，请玩家核对后重测；仅在玩家明确要求忽略探测失败强行保存并二次确认后，才传 `forceSave: true`。

## 4. 切换或删除已有配置档 / 密钥句柄（`st.connection.secrets_list` + `st.connection.profile_manage`）

1. 先只读调用 `st.connection.secrets_list`（零明文）核对唯一目标；有重名或多项候选时列出来让玩家选，不猜测。
2. 给出零明文确认摘要，写清目标配置、动作（切换/删除）及是否正在使用；**若删除当前生效的配置或密钥句柄，必须明确提示：“删除后酒馆将无可用密钥”**。
3. 获确认后调用 `st.connection.profile_manage({ action: "switch" | "delete", profileName?, profileId?, source?, secretId?, secretLabel?, deleteSecret?, confirm: true })`，核对回读并首行绝对第 1 字符输出 `**请先刷新 SillyTavern 页面再继续操作**`。

## 5. 双配协同（诺拉 + 酒馆，独立算账）

1. 玩家明确要求**两边同时配置（双配）**时，展示**一份合并的零明文确认摘要**，分清两项：
   - `1. 诺拉主对话模型`（服务商/地址/模型，候选验证可能产生少量费用，下次新会话生效，不自动重启网关）；
   - `2. 酒馆模型`（服务商/域名/模型/配置名，先 8 秒只读探测再写入，写完需刷新酒馆页面）。
2. 获同意后顺序执行两边官方通道：诺拉侧复用 `nora-model-config`，酒馆侧调用 `st.connection.configure`。
3. **两边独立算账与部分失败隔离**：分段如实汇报两边结果；若一边成功另一边失败，保留成功侧生效（只要酒馆侧写入成功，首行必须以 `**请先刷新 SillyTavern 页面再继续操作**` 开头），失败侧原配置 100% 不动并如实说明原因，零自动重试。
