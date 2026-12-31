---
id: "deepseek-v4-破限-0-3"
kind: "preset"
name: "deepseek v4 破限 0.3"
aliases: ["deepseek破限", "DS破限", "deepseek v4破限", "deepseek 破限", "deepseek-破限"]
creator: "社区作者"
recommendable: false
lifecycleStatus: "caution"
qualityBand: "avoid"
reviewedVersion: "v4"
updatedAt: "2026-12-31"
l1Tagline: "仅启用 2 条提示词的未完成 DeepSeek 原始特殊 Token 破限毛坯壳…"
styleTags: ["DeepSeek原生Token劫持", "半成品破限壳", "危险采样反面教材", "因果逻辑本体"]
cautionFlags: ["半成品过时破限壳，自带高危采样参数易触发 API 400 报错，不建议使用", "与标准 MVU 变量更新存在结构性冲突，不建议搭配重型变量卡使用"]
compat: "caution"
compatLabel: "低分过时破限预警"
targetModels: ["DeepSeek"]
mvuCompatibility: "conflict"
discordUrl: "https://discord.com/channels/1134557553011998840/1537744288077582346"
communityHint: "Discord 主流答题制中文酒馆创作社区（经典关联服）"
---

# deepseek v4 破限 0.3

> 仅启用 2 条提示词的未完成 DeepSeek 原始特殊 Token 破限毛坯壳，自带极具破坏性的满温度无截断与 300k max_tokens 采样雷区，且零文风、零防抢话、零正则。

## 亮点与特色
- 展示了针对 DeepSeek 思考模型原生特殊标记的极简破限思路：用 `预填充`（`ord=1`, `role=assistant`）演示完整 `<｜begin▁of▁thinking｜>...<｜end▁of▁thinking｜>` 范本，再在对话底部用 `思维链`（`ord=13`, `role=user`）要求模型一字不差复述开头，尝试接管模型原生推理起手式。
- `预填充` 内嵌的世界观逻辑思考本体结构紧凑清晰：将情景模拟拆解为世界参数、个体参数、事件参数、信息参数、因果逻辑与生成校验 6 个维度（仅约 800 字），作为轻量沙盒推演骨架有一定参考价值。
- 整包体积仅 12.1 KB、默认启用仅 1,123 tokens，且附带一条 145 字的关闭态古白话文风草稿 `文风：艳情白话文`（对标《姑妄言》市井俚语/直露/铺排），留出了极简测试底座。

## 避坑与运行注意
- 采样参数达到灾难级危险水平，开箱即崩或乱码：`temperature: 2` 且 `top_p: 1`、`top_k: 0`、`min_p: 0`（零概率截断护栏），在 DeepSeek 上会导致严重词表尾抽样、中英乱码与语法崩坏；同时 `max_tokens: 300000`、`max_context: 2000000` 远超官方及常规 OpenAI 兼容接口硬上限，直接引发 HTTP 400 报错。
- 作为角色扮演预设严重残缺，几乎所有核心维度均为零：全预设仅启用 `思维链` 与 `预填充` 两条有内容条目（外加一个 0 字符的 `Auxiliary Prompt`），无默认文风调教、无防抢话、无人称视角、无去 AI 味、无节奏控制、无防全知、无正则清洗（`regexCount=0`）、无使用说明。
- 硬编码 DeepSeek 私有特殊 Token 且结构位置与拼写粗糙：强依赖 `<｜begin▁of▁thinking｜>`/`<｜end▁of▁thinking｜>` 原始分词标记，在标准 Chat Completions API（后端封装思考槽）及非 DeepSeek 模型上完全失效且直接把伪标记吐到正文中无人清理；名为 `预填充` 的 assistant 条目实际摆在 `ord=1`（顶部）而非对话最末尾；且存在明显的低级拼写错误 `Erotic novels assistan`（漏掉末尾 `t`）却要求模型“一字不差地严格复述”。

- **运行提示**：半成品过时破限壳，自带高危采样参数易触发 API 400 报错，不建议使用
- **运行提示**：与标准 MVU 变量更新存在结构性冲突，不建议搭配重型变量卡使用

## 诺拉入馆与调优建议
- **明确劝退**：此预设采样参数异常且缺少基础防抢话与文风保护，建议继续使用馆内默认花瓣预设，或换选其他实测合格的社区预设。
- **合规获取方式**：需本人 Discord 账号已在「Discord 主流答题制中文酒馆创作社区（经典关联服）」服内方可打开原帖；自行下载 `.json` 预设文件后发给诺拉即可一步导入激活（原版默认预设与内置花瓣随时可无损切回）。
