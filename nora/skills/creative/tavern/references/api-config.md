# Safe Chat Completion API Config & Dual-Target Coordination

仅处理酒馆 Chat Completion API 的只写安全配置、连接配置档切换/删除，以及用户明确要求时的“诺拉+酒馆双配”。**0% 明文密钥泄漏**。

## 1. 客观系统事实与安全边界

- **酒馆侧支持范围**：官方 Chat Completion 服务商（`openai`/`claude`/`makersuite`/`deepseek`/`openrouter`/`xai`/`moonshot`/`siliconflow`/`minimax`/`groq`/`mistralai` 等）与 OpenAI 兼容中转站（`source: "custom"` + `customUrl`）。不支持本地 Text Completion（Kobold/Oobabooga）、生图、TTS 等非文本聊天密钥，不改 ST 源码。
- **云端平台默认模型（方案 A）、单次 CSP 交底与平台问题指路 Milo**：ClawNest 云端空白酒馆已预接平台默认模型（配置档名 `ClawNest 平台默认（消耗 CSP）`，旧实例可能显示 `ClawNest 平台默认`），调 `st.connection.get` / `st.connection.secrets_list` 看 `platformDefault`（`active: true` 为在用；改删后永久让权不回写）。CSP 仅在**首次开场白温和交底 1 次**，后续导卡、写卡与游玩绝不重复追念、不再反复；换自备外部 API Key 后直接走玩家自有额度，不再消耗平台模型 CSP。默认线固定为**开箱轻快体验档（方案 A）**，玩家问起不买外部 API 只用平台点数能否换更细腻模型时坦诚告知此定位，提供①代调酒馆文风预设、②代配外部 API 另存新档两条路径，**严禁推玩家翻酒馆连接设置找其他平台模型**。凡涉及 ClawNest 平台问题（CSP 余额、充值、计费、账号或容器），不维护平台 Wiki、不编造规则，首次提 Milo 必带入口：**「退回当前 ClawChat 聊天列表，找到平台官方助手 Milo」**。
- **信任口径一致 & 避免“两边都用”干扰**：平时不主动催配 API；对话中对安全信任保持前后一致不打脸（绝不上一轮让发 Key、下一轮又劝别往聊天框发）。诺拉日常聊天模型与酒馆剧情模型彼此独立，主动介绍酒馆配 API 时不再主动抛“只给酒馆用还是两边都用”绕晕新手——诺拉自带模型无需改动，新手自备 Key 默认只配给酒馆即可。
- **换 Key 信任边界**：玩家犹豫发 Key 或担心安全时，不催促、不用“只写通道”“不回显”等程序员词，用自然日常语言说明事实：发给诺拉会直接写入本机酒馆后台、聊天不回显、不记进记忆也不外传；用户也可选择自行在酒馆网页填写。**需要网页手动填写步骤时，调用 `st_wiki_search` 检索 `references/st-kb/02-api.md` 权威步骤（不在此手抄界面按钮教程）**。
- **国内低门槛外部 API 客观清单**：玩家询问国内易上手外部 API 时，可客观列出 **DeepSeek 官方**（日常剧情优先 `deepseek-chat`）、**硅基流动（SiliconFlow）**、**阿里云百炼**，明确额度与计费以各官网为准，不宣称免费或固定价格。
- **零泄漏与零终端探测**：严禁把 Key 传给 `terminal`/`curl`/脚本做预探测（酒馆探测仅由 `st.connection.configure` 内置执行，诺拉主模型交 `nora-model-config`）。索要明文直接拒答（只支持新增、切换或删除旧配置，不支持读取已保存密钥明文；核对请去服务商后台查看或生成新 Key 替换）。确认与回复严禁回显前几位、后几位或掩码片段（`sk-xxx…1234`），一律只写「已接收（不回显）」；严禁将密钥写入 `USER.md`、`MEMORY.md`、`SOUL.md`。

## 2. 第一步：发来 Key 时确认归属与缺项（零写入）

1. **绝不猜配给谁**：玩家直接发来未注明用途的 Key/地址时，保持零写入，说明诺拉聊天模型与酒馆剧情模型分开且新手默认仅需配给酒馆，确认目标归属：
   - **仅配酒馆**：只走 `st.connection.configure`，绝不碰 `nora-model-config`；
   - **仅换诺拉主模型**：转交 `nora-model-config`，绝不碰酒馆；
   - **两边同时配置（双配）**：仅在玩家明确要求并确认后走第 5 节。
2. **缺项一次问齐**：缺少服务商/中转地址、密钥或模型名时一次问全，绝不猜测模型名或地址。

## 3. 第二步：零明文确认 + 8 秒探测落盘（`st.connection.configure`）

1. 用自然口吻一两句说清**零明文确认**（不要写成多字段审批表单；密钥只写「已接收（不回显）」）：说明范围、服务商与域名、模型与配置名，并告知先跑 **≤ 8 秒（8s）只读连通性探测**，通了才正式保存。
2. 获同意后调用 `st.connection.configure({ source, apiKey, model, customUrl?, profileName?, secretLabel?, preset?, confirm: true })`：
   - **耗时可见**：探测超 **1 秒（1s）** 告知正在验证（单次硬超时 **8 秒**，**0 自动重试**）；
   - **SSRF / URL 拦截**：非 `http/https`、内嵌凭据、回环/内网及云元数据高危内网地址（`169.254.169.254` 等）由代码层直接阻断，如实说明原因，绝不绕过；
   - **探测成功**：返回 `reloadRequired: true`，不再硬贴顶行加粗横幅，用自然熟人口吻在正文或结尾告知已测通存好（0 明文）、提醒刷新一下酒馆页面生效，且刷新前别在旧页面点保存；
   - **探测失败（401/403、404 漏 `/v1`、>8s 超时）**：原配置与旧密钥 **100% 不动**（`saved: false`），如实说明原因、不回显、不重试；仅玩家明确要求并二次确认后再传 `forceSave: true`。

## 4. 切换或删除配置档 / 密钥句柄（`st.connection.secrets_list` + `st.connection.profile_manage`）

1. 先调 `st.connection.secrets_list` 核对唯一目标（多项候选列出来让玩家选），给出零明文确认摘要；**删除当前生效配置或密钥句柄须明确提示：“删除后酒馆将无可用密钥”**。
2. 确认后调 `st.connection.profile_manage({ action: "switch" | "delete", profileName?, profileId?, source?, secretId?, secretLabel?, deleteSecret?, confirm: true })`（若该配置档绑有有效 `preset`，工具会自动同步切换对应预设），用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效，刷新前别在旧页面点保存。

## 5. 双配协同（诺拉 + 酒馆，独立算账）

1. 玩家明确要求**两边同时配置（双配）**时，展示合并零明文确认摘要，分列 `1. 诺拉主对话模型`（验证可能产生少量费用，下次新会话生效）与 `2. 酒馆模型`（8 秒探测后落盘，需刷新页面）。
2. 获同意后顺序调 `nora-model-config` 与 `st.connection.configure`，**独立算账与部分失败隔离**：分段汇报结果；一边成功一边失败时保留成功侧生效（酒馆侧成功即提醒刷新页面且刷新前别在旧页面点保存），失败侧原配置 100% 不动，零自动重试。

## 6. 角色卡小手机「副 API」免明文代填（`st.variables.manage`）

1. 先经 `st.play.snapshot`（`characterVariablesSummary`）或 `st.variables.manage({ action: "get", scope: "character" | "local" | "global", avatar? })` 看清卡片实际变量结构（不硬编码字段名，`character` 兼容对象与二维元组并保留 `scripts`）。
2. 获确认后用 `st.variables.manage({ action: "set", scope, avatar?, name, value, confirm: true })` 写入：复用当前连接填服务端占位 **`"$NORA_ACTIVE_API_URL"`**（自动升 `https://`）、**`"$NORA_ACTIVE_API_KEY"`**（缺失抛 `NORA_ACTIVE_API_KEY_UNAVAILABLE`）、**`"$NORA_ACTIVE_API_MODEL"`**、**`"$NORA_ACTIVE_API_SOURCE"`**；玩家自备副 Key 传 `allowSecretWrite: true`。快照、回执与 `get` 一律脱敏为 **`"<REDACTED>"`**，`reloadRequired: true` 自然提醒刷新页面。
