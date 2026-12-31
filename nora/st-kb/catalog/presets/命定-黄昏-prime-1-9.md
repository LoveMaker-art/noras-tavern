---
id: "命定-黄昏-prime-1-9"
kind: "preset"
name: "命定·黄昏 Prime-1.9"
aliases: ["命定黄昏", "命定·黄昏", "黄昏Prime", "命定预设", "黄昏预设", "命定·黄昏 Prime", "命定-黄昏-Prime", "命定", "黄昏 Prime"]
creator: "社区作者"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "v1.9"
updatedAt: "2026-12-31"
l1Tagline: "以西幻高魔与《虚海规则》为底座的巨型 TRPG 裁决级全功能预设…"
styleTags: ["西幻高魔", "TRPG硬核裁决", "XML契约审计", "重生态强耦合", "双态OOC编译"]
cautionFlags: ["搭配通用 MVU 变量卡前需手动切换内置主/额外变量模块开关"]
compat: "out_of_box"
compatLabel: "原版 ST 直接导入可用"
targetModels: ["Gemini", "DeepSeek", "Claude"]
mvuCompatibility: "caution"
discordUrl: "https://discord.com/channels/1134557553011998840/1448526819824504882"
communityHint: "Discord 主流答题制中文酒馆创作社区（经典关联服）"
---

# 命定·黄昏 Prime-1.9

> 以西幻高魔与《虚海规则》为底座的巨型 TRPG 裁决级全功能预设，融合场外讨论双态编译、骰子防作弊流水线与分模型双轨审计，但默认 21k tokens 超重负载且强耦合专属脚本生态。

## 亮点与特色
- 工业级宏变量装配与 OOC/剧情双态分流：`📚 宏与变量` 集中声明 40+ 宏变量，配合 `📚 输出协议` 与 `🧠 Gemini思维链` 内的 `{{#if {{getvar::本轮场外讨论}}}}` 条件分支，实现场外讨论/改设定与正式剧情结算彻底隔离，避免讨论模式误触发状态更新与战斗面板。
- 严密的 TRPG 规则裁决与防作弊流水线：`📚 正文协议` 定义 `PRE_ROLL_LOCK -> DICE_LEDGER -> LOCAL_AUDIT -> INFO_PANEL -> NARRATIVE` 链条，结合 `📚 输出协议` 的 `<authority>/<adjudication>`（玩家输入拆分为 `ATTEMPT/FAIL/PENDING`，越权事实不采信）与 `🧩 限制全知视角`，显著抑制模型迎合送人头与全知穿帮。
- 分模型通道定制与远层窗口折叠闭环：为 Gemini/Claude/DeepSeek/GLM 分别提供独立头部、思维链与尾部（Gemini/Claude 走 `<recorder_thinking>` 公开审计，DeepSeek/GLM 走原生 `reasoning_content`），并由 `📋 07｜ [摘要]近层不发送` 与 `📋 08｜ [摘要]远层仅发送` 在 11 层外将正文压缩为 `<tp>+<summary>`。

## 避坑与运行注意
- 默认启用体积严重膨胀、挤压角色卡空间：默认开启 39 条提示词总计 34,692 字符（约 20,969 tokens），仅 `🧠 Gemini思维链`（7,070字）、`📚 正文协议`（5,730字）、`📚 输出协议`（3,826字）与 `🔌 Gemini头部`（3,434字）四项便吞噬超 2 万字，在 32k/64k 渠道或大型世界书卡片下极易稀释注意力并大幅推高开销。
- 极度依赖专属扩展与远程 CDN 脚本，侵入性强：强绑定 `<虚海规则>`、`destined_author`/`destined_discussion` 扩展及 `【命定之诗】消息后处理` 的边界锚点；`【命定之诗】预设助手` 启动时直接从远程 jsDelivr CDN 动态 `import` 脚本，断网或 CDN 异常即失能；`【命定之诗】思维链美化`（86.8KB）更直接篡改酒馆全局 `powerUserSettings.reasoning` 设置，切回其他预设易留脏状态。
- 强制“东方转西幻”严重破坏通用卡片适配：`📚 历史结束/user输入位置/文风开始` 硬性要求将古风或东方设定的场景、物品与称谓“无论新增还是既有，全部强制转化为西方奇幻的命名、形态与文化表达”，直接导致本预设在仙侠、古风、现代都市、校园日常等非西幻卡上水土不服甚至篡改原设。

- **运行提示**：搭配通用 MVU 变量卡前需手动切换内置主/额外变量模块开关

## 诺拉入馆与调优建议
- **适配模型**：优先配合 Gemini / DeepSeek / Claude 使用；传统模块化大预设建议另存新档后再按需拨动内置积木与正则开关，不篡改原作者正文。
- **MVU 兼容提示**：原生具备 MVU 意识，提供互斥的 `🧩 主接口变量`（默认开启，在 `<recorder_after_format>` 内规划并输出 `<UpdateVariable><Analysis>...</Analysis><JSONPatch>...</JSONPatch></UpdateVariable>`）与 `🧩 额外接口变量`（默认关闭）。但默认 `🧩 主接口变量` 硬编码了 `<虚海规则>` 与“新闻子项”等专属业务字段，且整体回复包裹在 `<recorder_output>/<recorder_after_format>` 外壳内；用于通用重前端 MVU 卡或外置额外模型解析时，必须手动关闭主接口变量、切换额外接口变量，并核对正则是否与卡片自有状态栏/变量正则冲突。
- **合规获取方式**：需本人 Discord 账号已在 Discord 主流答题制中文酒馆创作社区（经典关联服） 服内方可打开原帖；自行下载 `.json` 预设文件后发给诺拉即可一步导入激活（原版默认预设与内置花瓣随时可无损切回）。
