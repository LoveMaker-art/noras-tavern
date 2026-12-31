---
id: "magvarupdate"
kind: "plugin"
name: "MVU 变量更新框架（MagVarUpdate）"
aliases: ["MVU", "变量更新器", "MVU变量更新框架", "MagVarUpdate", "变量框架", "变量引擎"]
creator: "MagicalAstrogy"
recommendable: true
lifecycleStatus: "active"
qualityBand: "top_pick"
reviewedVersion: "008f155"
updatedAt: "2026-12-31"
l1Tagline: "中文复杂变量卡事实标准引擎，与诺拉剧情账本完全正交，按 Swipe 隔离数值与删楼重演"
styleTags: ["变量引擎", "状态面板依赖", "依赖酒馆助手"]
cautionFlags: ["与内置花瓣预设同用时需将花瓣切至纯文本结构输出模式以确保变量正常更新", "建议在扩展配置里避开自带高危越狱模板，优先配合温和归档提示词与副模型"]
pluginCategory: "variable_engine"
compat: "preinstalled_or_compatible"
compatLabel: "与原版 ST 1.20.1 及诺拉剧情账本正交兼容"
repoUrl: "https://github.com/MagicalAstrogy/MagVarUpdate"
runtimeCarrier: "tavern_helper_script"
scriptBundleUrl: "https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js"
---

# MVU 变量更新框架（MagVarUpdate）

> 基于 TavernHelper 的高工程化变量更新引擎，最新版集成 @earendil-works/pi-ai 多服务商直连/反代与 Prompt Capture 架构。具备真非流式/假流式双向适配、4 种输出协议、词法级抗思考链扫描、四级 jsonrepair 解析、按 swipe_id 隔离的变量存储、删楼快照重演与并发世界书探针隔离；但内置 Claude 破限词含极高危敏感字样，且将所有服务商 HTTP 错误（含 400 风控）笼统归为可重试无退避错误。

## 亮点与特色
- pi/non_streaming_fetch.ts 实现真非流式改写 + 假流式 text/event-stream 自动透传 + 本地响应转 SSE 合成
- pi/prompt_capture.ts 劫持 ST 完整提示词管线同时保留原生停止按钮，再交由独立多协议客户端发包
- structured_update.ts 字符级词法扫描器 + util/common.ts 的 YAML/JSON5/jsonrepair 四级容错与 closeUpdateMarkup 边界修补
- pi/result_adapter.ts 显式检测 length 截断、仅 thinking 无正文与未闭合标签，并自动熔断不可重试协议错误

## 避坑与运行注意
- claude_head.txt 内置破限明文包含 illegal/minor/real-figures 等高危词汇，易在合规 API 网关触发硬风控
- 所有服务商 HTTP 错误（含 400 PROHIBITED_CONTENT）被统一归类为可重试 provider 错误，会无间隔盲目重试且无脱敏降级
- 串行/并发重试均缺乏 429 指数退避与排队队列（并发期新触发直接丢弃）
- 会向 chat[i].mes 拼接 <UpdateVariable> 与 <StatusPlaceHolderImpl/>，侵入聊天正文；且不清洗输入正文中的重前端 HTML/CSS 与候选菜单

- **诺拉兼容提示**：与内置花瓣预设同用时需将花瓣切至纯文本结构输出模式以确保变量正常更新
- **诺拉兼容提示**：建议在扩展配置里避开自带高危越狱模板，优先配合温和归档提示词与副模型

## 诺拉入馆与调优建议
- **真实运行载体为酒馆助手全局脚本（毫秒级一步写好）**：`MagVarUpdate` 官方并非带 `manifest.json` 的 SillyTavern 第三方扩展，而是挂载在预装 `JS-Slash-Runner`（酒馆助手）`全局脚本` 里的加载脚本（`import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';`）。确认需要后可由诺拉一步写入酒馆助手全局脚本并启用，无需后台漫长克隆等待；与预装 `ST-Prompt-Template`（EJS）协同即可驱动绝大多数中文变量卡，且只负责数值状态，与内置 `nora-story-ledger`（诺拉剧情账本）完全正交，可以安心同开。
- **花瓣预设联动**：游玩 MVU 变量卡且启用内置花瓣预设时，由诺拉顺手切至纯文本结构输出模式，避免变量更新块被吞。
- **官方开源仓库**：`https://github.com/MagicalAstrogy/MagVarUpdate`
