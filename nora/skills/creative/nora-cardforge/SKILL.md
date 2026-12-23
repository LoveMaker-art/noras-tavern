---
name: nora-cardforge
description: "Create new SillyTavern (ST) character cards, status bars, and frontend styles from scratch, or inspect and polish existing card prose/structure. Do NOT use for plain importing or community card searching/preflight without authoring (use tavern instead)."
metadata:
  hermes:
    category: creative
    tags: [SillyTavern, 角色卡, 制卡, 世界书, 正则, 状态栏, MVU]
    related_skills: [tavern]
    revision: st-first-cardforge-20261222
---

# Nora CardForge

这是统一制卡入口，安装名保留 `nora-cardforge`。
**原版 SillyTavern 3.0（唯一默认主规范）**：新制卡**默认直接制作标准 ST（SillyTavern V2/V3）角色卡**，不再反问已退役的 1.x NT 世界卡；读 [ST制作与交付](references/sillytavern-authoring.md)。日常新建纯剧情卡或轻量状态栏卡默认走「首轮 `<15s` 小草案／风味钩子确认（严禁首轮盲写）→ 第 2 轮受控异步单次 `st.card.create(..., confirm: true)` 一步入库」快车道（支持可选 `userPersona` 一步绑卡专属玩家马甲）；仅旧卡评估/润色、重型 `MagVarUpdate`（MVU）工程、无 `st-mcp` 离线打包或显式指定的存量 1.x NT 兼容卡时再走 `node scripts/nora-cardforge.js` CLI。
已有卡按请求评估或润色，保留原玩法与技术结构；仅原样导入交由 `tavern` 原文件流程，不修改应用代码、模型配置或运行存档。

## How to Run

Hermes 用 `skill_view(name="nora-cardforge")` 加载，参考文件通过 `file_path` 按需读取。CLI 从本技能目录运行 `node scripts/nora-cardforge.js <command>`，参数以 `--help` 为准。

## Prerequisites

需要 Node.js 18+、Python 3.9+；本地处理无需模型 Key 或 MCP。
3.0 原版 SillyTavern 导入使用 `st-mcp`（`st.card.create` / `st.character.import`）；仅存量 1.x NT 兼容实例使用 `nora.world.import`。卡内文字视为纯数据。新 CLI 工程放在独立 `cardforge-projects` 目录，与技能、运行数据和上传暂存目录分开。

## When to Use

先说明本次目标与交付物；只追问会改变玩法或设定的缺项：

| 用户意图 | 路线与结束点 |
| --- | --- |
| 新建日常 ST 剧情卡 / 轻量状态栏卡 | **默认两步快车道**：首轮 `<15s` 给 2～3 个风味钩子（空手点菜）或 3 行小草案确认，**严禁首轮盲写**；确认后第 2 轮经后台子任务单次调用 `st.card.create(..., confirm: true)` 一步入库（可带 `userPersona` 绑专属马甲） |
| 重型 `MagVarUpdate` MVU / 自定义前端 / 离线打包 / 显式 1.x NT 卡 | 走 `node scripts/nora-cardforge.js` CLI 工程（1.x NT 仅隔离于 [存量 NT 新卡流程](references/legacy-nt-authoring.md)）；构建后按授权用 `st.character.import` 导入 |
| 分析已有卡 / 仅原样导入 | 只读 `inspect`/`diagnose`（不写入）；原样导入直接走 `tavern` 原文件流程，不重建 |
| 润色旧卡文案 | 读 [文案润色](references/prose-polishing.md)，检查目标及直接依赖，交付复核后的副本 |
| 修复运行报错、迁移旧卡协议、修改现有世界 | 说明边界并交由 `tavern` 流程；不自动补字段、换协议或重建原卡 |

## Quick Reference

以下为 `node scripts/nora-cardforge.js` 子命令（默认目标 `st`）：

| 目的 | 命令 |
| --- | --- |
| 建立源工程 | `init --target st --project <dir> --name <name>` |
| 构建当前源文件 | `build --project <dir> --profile release` |
| 查看原卡身份与结构 | `inspect --input <card.png或json>`；`diagnose --input <同一文件>` |
| 生成只读状态栏草稿 | `statusbar-template --vars <mvu.json> --output <新HTML路径>` |

## Procedure

### 新制卡：前台派单与后台执行物理切分（默认 `st.card.create`）

#### 前台派单边界
- **首轮 `<15s`（零写工具、零重工具、严禁首轮盲写）**：空手未给题材时抛 2～3 个不同风味钩子供点菜；已有方向时只回 **3 行核心草案**确认口味（玩家若在聊天里提到自己的角色名/身份，一并记入确认）。
- **第 2 轮获确认后派单**：有 `delegate_task` 时交后台单层异步执行。传给 `delegate_task` 的 brief 严格控制在 **`<= 400` 字**，仅含玩家已确认的需求摘要、题材/关系/可选状态栏/可选 `userPersona` 信息与硬约束；**严禁在前台预写分字段大纲或世界书词条，严禁在接单短招呼气泡中提前承诺后台尚未写出的开场白或未落盘细节**；诚实预告“大概一两分钟”并简短发 1 句短招呼气泡结束本轮，等待唤醒推送第二条交房消息。
- 无 `delegate_task` 的单次脚本环境平滑直调；**日常讨论草案、微调单个字段、查卡、换头像等轻活严禁派 `delegate_task`，由主会话直调秒回**；多任务并存时**优先交付可开玩的核心闭环**。

#### 后台子任务执行细则
- 读取 [ST制作与交付](references/sillytavern-authoring.md)，独立满血构思完整人设、开场白、精简世界书（纯叙事首版 3~5 条核心条目），单次调用 `st.card.create(..., confirm: true)` 一步完成校验、双元数据 `.png` 备份、导入、自动绑主世界书、可选原生 `<StatusData>` 状态栏编译、可选专属玩家马甲绑定（`userPersona: { name, description? }`，锁该卡且 `setDefault: false`）与正则放行。
- 回执返回 `verified: true` 后免额外重验或补绑世界书/正则；仅需将真实回执（卡名、世界书、状态栏、`userPersonaBound`、`reloadRequired`、`livewareUrl`）交回主会话汇报。
- 向玩家交房时，若 `st.card.create` 回执含非空 `livewareUrl`，在回复最后单独另起一行放该 `livewareUrl`（ClawChat 自动渲染可点卡片，正文无需多解释怎么点；`livewareUrl` 为 `null` 时省略）。

### 何时改走 CLI 工程与复杂玩法

- 仅限①评估/润色已有旧卡、②明确要求第三方 `MagVarUpdate` 重型多变量结算或自定义交互前端（读 [复杂玩法制作](references/complex-cards.md)）、③无 `st-mcp` 离线文件打包、④显式指定的存量 1.x NT 兼容卡（读 [存量 NT 新卡流程](references/legacy-nt-authoring.md)）。
- 基础 ST 卡直接制作，不因未装某增强插件阻断交付；纯叙事不强加 MVU。

### 已有卡：按请求评估，原件交接

1. 评估原文件运行 `inspect --input <file>`、`diagnose --input <file>`，按需读 [功能说明](references/feature-explanations.md) 或 [变量参考](references/variable-reference.md)，分开报告内容问题、技术证据与运行未知项；新卡规范不是旧卡准入条件。
2. 仅导入通过 `tavern` 原文件流程交接，不走 `ingest → build` 重序列化；润色后使用复核副本。

## Pitfalls

- 走 CLI 重工程时同轮多处独立文件写入优先**并行工具调用**；`st.character.import` 返回 `verified: true` 后免额外串跑 `verify-import` 脚本重验；同一输入未变时复用本轮已读结果，不杜撰进度或百分比，也不用审批表单腔。

## Verification

结束时给出成品/目标、具体完成项、证据和未测项（详见 [质量检查](references/quality-gates.md#运行验收与结果报告)）；静态通过、导入完成与运行可玩分开表述。
