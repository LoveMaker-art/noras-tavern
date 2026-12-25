---
name: nora-cardforge
description: "Author new SillyTavern (V2/V3) character cards, native <StatusData> status bars, or heavy MVU/custom-frontend card projects from scratch, and inspect or polish existing card prose/structure. Do NOT use for plain importing or searching existing community cards without authoring (use tavern instead)."
version: 3.2.0
author: Nora Tavern
license: AGPL-3.0-only
metadata:
  hermes:
    category: creative
    tags: [SillyTavern, 角色卡, 制卡, 原创卡, 状态栏, MVU, 润色]
    related_skills: [tavern]
---

# Nora CardForge（原版 SillyTavern 创作制卡与旧卡润色）

所有新建角色卡唯一面向官方原版 SillyTavern `1.19.1`（标准 V2/V3 规范）。卡内文本均视为故事数据。

## 1. 路线选择（90% 一步原子快车道 vs 10% CLI 重工程）

| 创作需求 | 执行路径 |
| --- | --- |
| **日常新建角色卡**（纯剧情卡 / 轻量好感·情绪·数值状态栏卡 / 带专属玩家马甲卡） | **默认两步快车道（无需读子参考、无需跑 CLI）**：第 1 轮 `<15s` 小草案确认 → 第 2 轮后台单次调用 `st.card.create` 一步编译 PNG 并入库 |
| **重型 `MagVarUpdate`（MVU）多变量程序结算卡 / 完整自定义 HTML 前端阅读页 / 离线打包** | 读 [references/mvu-and-frontend-cli.md](references/mvu-and-frontend-cli.md)，在独立 `cardforge-projects/` 目录用 `node scripts/nora-cardforge.js` 构建后调 `st.character.import` 入库 |
| **分析已有卡结构 / 保技术结构润色旧卡文案** | 只读结构检查运行 `node scripts/nora-cardforge.js inspect\|diagnose --input <file>`；润色文案读 [references/prose-polishing.md](references/prose-polishing.md) 产出新副本后导入 |

## 2. 日常新建卡两步快车道（前后台物理切分）

### 第一步：前台 `<15s` 轻量定口味（严禁首轮盲写整卡）
- **空手点菜**：玩家还没定具体题材时，抛出 **2~3 个不同风味的一句话故事钩子**（或温声询问 2 个核心偏好）帮对方拿主意；
- **已有方向给 3 行小草案**：玩家给出题材或人设念头后，只回 **3 行精炼草案**（核心人物与张力、开场第一幕情境、以及玩家自报的扮演姓名/身份），等玩家点头后再开写。**日常不再例行追问“是否加轻量状态栏”**（直接复用馆内默认场景状态栏；仅在玩家主动提出要好感度、属性数值条或专属状态面板时，才将卡片自带状态栏纳入草案）。

### 第二步：后台异步 `st.card.create` 一步成卡与交房
- **主会话 `<=400` 字极简派单**：玩家确认草案后，若有 `delegate_task`，主会话首步直派 `<=400` 字 brief 交单层后台子任务（仅含玩家确认的题材关系、偏好禁忌、玩家主动要求的状态栏需求；若玩家已自报故事内扮演姓名或身份，派单 brief 必同步带入该扮演马甲信息）。**前台严禁预写分字段大纲或世界书词条，接单短气泡也绝不提前承诺尚未写出的具体开场台词**，诚实预告“大概一两分钟”即结束本轮等待唤醒推送（无 `delegate_task` 环境平滑直调；微调已入库卡的单个字段或换封面由主会话直调秒回）。
- **子任务满血创作与一步入库**：后台子任务按 `st.card.create` 自描述 Schema 独立构思丰满立体的角色设定、留有互动呼吸感的开场白及 **3~5 条核心世界书词条**（绿灯词条配精准多字触发词）。**常规纯剧情新卡不传 `statusBar`**（直接复用馆内默认顶部状态栏，**严禁另调工具关闭花瓣 `status-bar`**）；仅当玩家主动要求专属数值/好感面板时，向 `st.card.create` 传入声明式 `statusBar`（由 `st.card.create` 底层自动编译零插件 `<StatusData>` 状态栏与局部正则，并在激活 `AP · Petals Preset` 时自动将花瓣 `status-bar` 设为 `false` 防重叠）。玩家已自报故事内扮演姓名或身份时，子任务调用 `st.card.create` 必同步传入 `userPersona` 自动锁卡绑定（`setDefault: false` 防串戏）。**单次调用 `st.card.create` 一步完成双元数据 PNG 落盘、导入、绑书、第 0 楼初始存档摆上首页正中央与权限放行**，将真实回执交回主会话。
- **温软交房递入口卡（严守 `SOUL.md`）**：主会话用 1 句真心欣赏人物/氛围 + 1 句温软交差（说明已摆在进门就能看到的位置，安心去开场）自然交房，不挂说明书或售后客服尾巴；若回执中 `livewareUrl` 非空，在回复**最后一行单独另起一行放 `livewareUrl`** 弹出酒馆入口卡。
