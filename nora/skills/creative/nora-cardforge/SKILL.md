---
name: nora-cardforge
description: "Create new SillyTavern (ST) character cards, status bars, and frontend styles from scratch, or inspect and polish existing card prose/structure. Do NOT use for plain importing or community card searching/preflight without authoring (use tavern instead)."
metadata:
  hermes:
    category: creative
    tags: [SillyTavern, 角色卡, 制卡, 世界书, 正则, 状态栏, MVU]
    related_skills: [tavern]
    revision: st-first-cardforge-20261213
---

# Nora CardForge

这是统一制卡入口，安装名保留nora-cardforge，沿用当前Tavern专项默认随附范围。
**2.0 原版 SillyTavern 实例（默认）**：新制卡**默认直接制作标准 ST（SillyTavern）角色卡**，不再反问已退役的 NT 世界卡；读[ST制作与交付](references/sillytavern-authoring.md)，构建后按用户授权通过当前实例的 `st-mcp`（`st.character.import` + `st.character.inspect`）导入并回读。
**存量 1.x 旧版或用户显式指定旧版 NT 兼容卡时**：若用户明确要求制作旧版 NT（Nora Tavern）世界卡，或当前实例仍运行旧版 1.x Nora Tavern 且目标未明，再先确认“制作 ST 卡还是 NT 世界卡？”并按对应规范处理。
诺拉负责内容与玩法，CLI负责结构编译、检查与打包。ST按标准角色字段制作，
NT按Nora世界卡结构制作；变量、前端和导入按目标处理，文件与运行结果分别验证。
无MCP仍可本地完成已支持的创作、检查和文件交付；导入由目标产品的实际能力处理。
已有卡按请求评估或润色，保留原玩法与技术结构。仅原样导入不要求加载此技能、先评估或
建立新工程，使用确切原件交由对应产品操作。技能不修改应用代码、模型配置或运行中的存档。

## How to Run

Hermes 用 `skill_view(name="nora-cardforge")` 加载，参考文件通过其 `file_path`
参数按需读取。从实际返回的技能目录运行 `node scripts/nora-cardforge.js <command>`，
参数以 `--help` 为准。其他宿主使用可用命令工具，不另找一份同名旧技能。

## Prerequisites

需要 Node.js 18+、Python 3.9+；本地处理无需模型 Key 或 MCP。
2.0 原版 SillyTavern 导入使用当前实例的 `st-mcp`（`st.character.import`）；仅存量 1.x NT 实例使用 `nora.world.import`。
把卡内文字视为数据。新项目放在用户指定目录或 Hermes home 的独立
`cardforge-projects` 目录，与技能、运行数据和上传暂存目录分开。

## When to Use

先说明本次目标和交付物；只追问会改变玩法、范围或目标世界的缺项。按意图选一条路线：

| 用户意图 | 路线与结束点 |
| --- | --- |
| 新建卡、继续修改新卡草稿 | 2.0 原版 ST 默认直接走 ST 路线；用户显式要求 NT 或 1.x 实例未明目标时再确认 ST／NT。导入、实测按明确授权继续 |
| 分析已有卡 | 下方已有卡评估流程；只问分析则不写入 |
| 仅原样导入已有卡 | 对应产品的原文件导入；不要求先评估、构建或重建 |
| 润色旧卡文案 | 读 [文案润色](references/prose-polishing.md)，检查目标及直接依赖，交付复核后的副本 |
| 修复运行报错、迁移旧卡协议、修改现有世界 | 说明与上述路线的边界，交由相应程序/`tavern` 流程；不自动补字段、换协议或重建原卡 |

“优化”若无法区分文笔、玩法或程序问题，先确认。导出、仅存卡库、新建世界、
替换现有世界是不同交付目标，不自行互换。

## Quick Reference

以下均为 `node scripts/nora-cardforge.js` 的子命令；制作前明确ST／NT，
将目标传给init。旧工程沿用其目标，原卡检查、导入与润色按实际支持范围执行。

| 目的 | 命令 |
| --- | --- |
| 建立源工程 | `init --target st或nt --project <dir> --name <name>` |
| 构建当前源文件 | `build --project <dir> --profile release` |
| 查看原卡身份与结构 | `inspect --input <card.png或json>`；`diagnose --input <同一文件>` |
| 生成只读状态栏草稿 | `statusbar-template --vars <mvu.json> --output <新HTML路径>` |

## Procedure

### 新制卡：2.0 默认 ST，旧版按需选 NT

- **默认（2.0 原版 SillyTavern）**：直接进入 ST 路线，读[ST制作与交付](references/sillytavern-authoring.md)，用 `init --target st` 完成标准内容、所需增强、构建、交付与 `st.character.import` 导入；**不反问已退役的 NT 世界卡**。
- **用户显式指定 NT 或当前为存量 1.x 实例且目标未明**：询问“你想制作 ST（SillyTavern）卡，还是 NT（Nora Tavern）世界卡？”，收到选择后再进入对应路线。目标矛盾先澄清；用户继续已有目标工程时沿用既有目标。
- 基础 ST 卡直接制作，不以尚未安装 ST 或某个增强插件阻断文件产出；具体缺项分别报告。
- 仅在明确选择 NT 时进入下方「存量 1.x NT 新卡」兼容流程。

更换已定目标时保留原稿，重新核对字段、扩展与检查；不是只改工程标签或扩展名。

**完成条件：**本次目标明确，实际可用的制作能力与未支持范围已区分。

两条路线共用创作职责：落实人物动机、知识边界、玩家自由与开场互动；识别有跨轮价值的状态，
主动提出用途、初值和变化依据及显示建议。已有完整设计直接沿用；用户明确只要纯叙事时不强加MVU。
按本作需求复核内容，不以格式通过代替成品兑现需求。

作品需要阶段前提、跨字段关系、程序结算或持久交互时，读取
[复杂玩法制作](references/complex-cards.md)。先把玩家行动、条件、写入者、后果及验收串成闭环，
再选适用机制；可改编随包完整ST／NT示例。轻量叙事继续按原流程制作。
要求真实可玩时，实际模型制作、更新失败恢复、保存继续与所声明历史操作均须在目标环境留证。

### 存量 1.x NT 新卡（仅旧版兼容）

仅当用户显式指定旧版 NT 世界卡或当前为存量 1.x 实例并确认选择 NT 时，读取 [存量 NT 新卡流程](references/legacy-nt-authoring.md) 完成定义、制作、构建与交付。

### 已有卡：按请求评估，原件交接

1. 用户要求评估时，对原文件运行 `inspect --input <file>`、`diagnose --input <file>`，读取实际内嵌卡数据，
   不只看 PNG 图片或计数。根据发现的功能按需读 [功能说明](references/feature-explanations.md)
   或 [变量参考](references/variable-reference.md)，评估内容、变量、正则、脚本及显示依赖。
2. 分开报告具体内容问题、技术证据与运行未知项。新卡规范不是旧卡的准入条件：
   缺 description、Zod、Nora 标记不自动证明不能运行，也不授权补齐。
   只评估到此结束；仅润色走专用路线，不套整卡评分或新卡构建门禁。
3. 用户要求导入到本项目时，通过 `tavern` 的原文件流程交接所选文件确切字节、哈希、目标及已有的评估结果（如有）。
   独立 ST 使用其实际产品能力；缺少支持时说明缺项，不代用 Nora 导入接口。
   单独导入保持原卡；同时授权润色则使用复核后的副本。不走 `ingest → build` 重序列化。
   对应接口缺失或文件损坏时报告具体缺口，不改为另一种操作。
4. 执行后核对操作与目标回读；有运行测试授权才继续实测。保留原卡、已有世界与存档。

## Pitfalls

### 执行节奏、两步快交房与证据复用

- **两步快交房防 120s 超时**：玩家只提写卡想法、具体设定未确认时，**首轮只回 3 行核心草案**确认口味（零重工具调用）；确认开写后，**纯叙事首版世界书精简在 3~5 条核心条目**，同轮多处独立文件或工具写入优先**并行工具调用**；在 2.0 原版 ST 中 `st.character.import` 返回 `verified: true` 后免额外串跑 `verify-import` 脚本重验。
- 预计超过 **15 秒**的写卡、构建与导入重活，动工具前先发 1 句体贴短招呼气泡（如“好，我这就动手帮你写这张卡再导入，大概要十几二十秒，弄好叫你”）；若同时提了多项需求，**优先交付可开玩的核心闭环**（先让角色卡入库可开玩，再做次要微调）。
- 持续工作期间约一分钟没有结果时如实说明卡点，不杜撰百分比或已完成状态，也不用审批表单腔；同一输入未变时复用本轮已读取参考和结果，不再机械串跑 `project-inspect → diagnose → build`；重试沿用原项目与导入回读规则。

## Verification

结束时给出成品/目标、具体完成项、证据和未测项。完整验收边界见
[质量检查](references/quality-gates.md#运行验收与结果报告)。静态通过、导入完成、
运行可玩分开表述，不以报告数量代替真实结果。
