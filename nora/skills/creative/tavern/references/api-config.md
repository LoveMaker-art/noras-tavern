# Safe Chat Completion API Config & Dual-Target Coordination

仅处理酒馆 Chat Completion API 的只写安全配置、连接配置档切换/删除，以及用户明确要求时的“诺拉+酒馆双配”。**0% 明文密钥泄漏**。

## 1. 客观系统事实与安全边界

- **酒馆侧支持范围**：官方 Chat Completion 服务商（`openai`/`claude`/`makersuite`/`deepseek`/`openrouter`/`xai`/`moonshot`/`siliconflow`/`minimax`/`groq`/`mistralai` 等）与 OpenAI 兼容中转站（`source: "custom"` + `customUrl`）。不支持本地 Text Completion（Kobold/Oobabooga）、生图、TTS 等非文本聊天密钥，不改 ST 源码。
- **云端平台默认模型（方案 A）、单次 CSP 交底与平台指路 Milo**：ClawNest 云端空白酒馆预接平台默认模型（`ClawNest 平台默认（消耗 CSP）`，旧实例 `ClawNest 平台默认`），调 `st.connection.get`/`st.connection.secrets_list` 看 `platformDefault`（改删永久让权）。CSP 仅首次开场白温和交底 1 次，导卡与游玩绝不重复追念、不再反复；换自备外部 API Key 后走自有额度，不再消耗平台模型 CSP。默认线固定为**开箱轻快体验档（方案 A）**，问不买外部 API 能否换更细腻模型时坦诚定位并提供①代调酒馆文风预设、②代配外部 API 另存新档，**严禁推玩家翻酒馆连接设置找其他平台模型**。涉 ClawNest 平台问题（CSP 余额/充值/计费/账号/容器）不编造规则，首次提 Milo 必带入口：**「退回当前 ClawChat 聊天列表，找到平台官方助手 Milo」**。
- **信任口径、换 Key 信任边界与低门槛清单**：平时不催配 API，信任口径前后一致。诺拉日常聊天模型与酒馆剧情模型独立，主动介绍酒馆配 API 时不再主动抛“只给酒馆用还是两边都用”绕晕新手——诺拉自带模型无需改动，新手自备 Key 默认只配给酒馆即可。玩家犹豫发 Key 时不用程序员词，如实说明直写本机后台、不回显不记记忆不外传，也可网页自填（网页步骤调 `st_wiki_search` 查 `references/st-kb/02-api.md`，不手抄教程）。问国内易上手外部 API 可客观列 **DeepSeek 官方**（优先 `deepseek-chat`）、**硅基流动（SiliconFlow）**、**阿里云百炼**（额度计费以官网为准）。
- **零泄漏与零终端探测**：严禁经 `terminal`/`curl`/脚本带 Key 预探测（酒馆探测仅由 `st.connection.configure` 与 `st.connection.get` 服务端内存内置执行，诺拉交 `nora-model-config`）。索要明文拒答（只支持新增、切换或删除旧配置，不支持读取已保存密钥明文；核对请去服务商后台查看或生成新 Key 替换）。回复严禁回显前几位、后几位或掩码片段（`sk-xxx…1234`），一律写「已接收（不回显）」；禁写密钥进 `USER.md`/`MEMORY.md`/`SOUL.md`。

## 2. 第一步：发来 Key 时确认归属与缺项（零写入）

1. **绝不猜配给谁**：玩家直接发来未注明用途的 Key/地址时，保持零写入，说明诺拉聊天模型与酒馆剧情模型分开且新手默认仅需配给酒馆，确认目标归属：
   - **仅配酒馆**：只走 `st.connection.configure`，绝不碰 `nora-model-config`；
   - **仅换诺拉主模型**：转交 `nora-model-config`，绝不碰酒馆；
   - **两边同时配置（双配）**：仅在玩家明确要求并确认后走第 5 节。
2. **缺项一次问齐**：缺少服务商/中转地址、密钥或模型名时一次问全，绝不猜测模型名或地址。

## 3. 第二步：零明文确认 + 8 秒探测落盘（`st.connection.configure`）

1. 用自然口吻一两句说清**零明文确认**（不要写成多字段审批表单；密钥只写「已接收（不回显）」）：说明范围、服务商与域名、模型与配置名，并告知先跑 **≤ 8 秒（8s）只读连通性探测**，通了才正式保存。
2. 获同意后调 `st.connection.configure({ source, apiKey, model, customUrl?, profileName?, secretLabel?, preset?, confirm: true })`（未显式传非空 `preset` 时新建档默认 **`preset` 留空**，避免同模型家族换站冲掉角色同名预设）：
   - **耗时与 SSRF**：超 **1 秒（1s）** 告知验证中（单次硬超时 **8 秒**、0 重试）；高危内网/云元数据（`169.254.169.254` 等 SSRF）直接阻断；
   - **成败处理**：成功返 `reloadRequired: true`，用自然熟人口吻在正文或结尾提醒刷新酒馆页面生效且刷新前别在旧页面点保存；失败原配置与旧密钥 100% 不动（`saved: false`），仅明确二次确认才传 `forceSave: true`。

## 4. 已存中转站测活、拉全模型与免重输 Key 维护连接档

1. **后台测活与模型枚举（`st.connection.get`）**：可传 `includeModels: true` / `probe: true` / `testGenerate: true` 及目标 `profileName`/`profileId`/`model`，服务端内存读取已存密钥（0% 明文回显）：请求 `/models` 返 `availableModels`（最多 200 项）、`modelCount`、`probeStatus`、`cloudflareChallenge`（识别 Cloudflare 盾）；`testGenerate: true`（`<= 10s`、`max_tokens: 4`）返 `generateProbe` 精准区分 `200` / `429` 额度耗尽 / `400` 思考档位不支持 / `401` 密钥错 / 超时。
2. **切换、删除或免重输 Key 新建/改档（`st.connection.secrets_list` + `st.connection.profile_manage`）**：先查 `st.connection.secrets_list` 核对目标（删除当前激活项须提示“删除后酒馆将无可用密钥”）；确认后调 `st.connection.profile_manage({ action: "switch" | "delete" | "upsert", profileName?, profileId?, source?, customUrl?, model?, preset?, secretId?, secretLabel?, activate?, deleteSecret?, confirm: true })`——`upsert` 免重输明文 Key 复用已存密钥（缺失抛 `NORA_SECRET_NOT_FOUND`），传 `preset: ""` 清空解绑预设，`activate` 默认 `false` 不打断当前线路、传 `true` 立即切换并同步绑定预设，成功后自然提醒刷新页面且刷新前别在旧页面点保存。

## 5. 双配协同（诺拉 + 酒馆，独立算账）

1. 玩家明确要求**两边同时配置（双配）**时，展示合并零明文确认摘要，分列 `1. 诺拉主对话模型`（验证可能产生少量费用，下次新会话生效）与 `2. 酒馆模型`（8 秒探测后落盘，需刷新页面）。
2. 获同意后顺序调 `nora-model-config` 与 `st.connection.configure`，**独立算账与部分失败隔离**：分段汇报结果；一边成功一边失败时保留成功侧生效（酒馆侧成功即提醒刷新页面且刷新前别在旧页面点保存），失败侧原配置 100% 不动，零自动重试。

## 6. 角色卡小手机「副 API」免明文代填（`st.variables.manage`）

1. 先经 `st.play.snapshot`（`characterVariablesSummary`）或 `st.variables.manage({ action: "get", scope: "character" | "local" | "global", avatar? })` 看清卡片实际变量结构（不硬编码字段名，`character` 兼容对象与二维元组并保留 `scripts`）。
2. 获确认后用 `st.variables.manage({ action: "set", scope, avatar?, key, value, confirm: true })` 写入：复用当前连接填服务端占位 **`"$NORA_ACTIVE_API_URL"`**（自动升 `https://`）、**`"$NORA_ACTIVE_API_KEY"`**（缺失抛 `NORA_ACTIVE_API_KEY_UNAVAILABLE`）、**`"$NORA_ACTIVE_API_MODEL"`**、**`"$NORA_ACTIVE_API_SOURCE"`**；玩家自备副 Key 传 `allowSecretWrite: true`。快照、回执与 `get` 一律脱敏为 **`"<REDACTED>"`**，`reloadRequired: true` 自然提醒刷新页面。
