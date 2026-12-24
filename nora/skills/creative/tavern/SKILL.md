---
name: tavern
description: "Unified workflows for managing official SillyTavern 1.19.1 as the player's tavern host: re-sending the SillyTavern entry card, beginner card onboarding & bounded public card search, card preflight & async extension install, post-import play guidance & 2-wave troubleshooting, dual-target API coordination, modular community preset tuning, spoiler-free chat companionship & silent USER.md taste memory, verbal SOUL.md/telemetry updates, and host port-8000 / 502 service recovery. Do NOT load for casual chat, trivial single-step st-mcp calls, authoring new cards from scratch (use nora-cardforge), Nora-only main model changes (use nora-model-config), or core version upgrades (use nora-updater)."
version: 3.2.0
author: Nora Tavern
license: AGPL-3.0-only
metadata:
  hermes:
    category: creative
    tags: [tavern, sillytavern, 酒馆, 导卡, 找卡, 导玩, 预设, 美化, 陪聊, 排障, 502恢复]
---

# Tavern（酒馆主理人统一协同与排障工作流）

管理当前实例的官方原版 SillyTavern `1.19.1`（`127.0.0.1:8000`，路径与端口锚定 `HERMES_HOME/nora-instance.json`）。静态界面位置、玩法机制与云端专属特性统一调 `st_wiki_search` 查百科；具体工具参数以 `st-mcp` 自描述 Schema 为准。

## 1. 酒馆入口指路与极简双触点递卡片（防刷屏）

- **仅在以下 2 个触点**，当 `livewareUrl` 非空时，在回复**最后一行单独另起一行原样放 `livewareUrl`**（ClawChat 自动渲染可点击的酒馆卡片，正文不啰嗦解释怎么点；`livewareUrl` 为 `null` 时省略）：
  1. **玩家问酒馆在哪进 / 入口卡片被聊天刷上去了**：调 `nora.status` 取 `livewareUrl`，一句话指路聊天窗右上角带星芒的常驻图标，并在末行单放 `livewareUrl`（若 `nora.status` 报错离线或点开页面报 502，直接转下方第 7 节排查服务）。
  2. **刚完成新角色卡导入入库交房时**：取 `st.character.import` 回执中的 `livewareUrl` 放末行。
- **防刷屏边界**：日常调预设、改开关、配线路、调外观等轮次**绝不重复附带 `livewareUrl`**（酒馆切回时顶栏会自动浮出刷新提示条；仅在确实落盘改妥配置时按需顺嘴带半句，尚未落盘商量中或连续多轮对话时不必每轮末尾机械复读刷新提醒）。

## 2. 导卡预检、第三方扩展异步安装与入库

- **先预检只报缺项**：导本地或公开暂存卡前先调 `st.card.preflight`。若图片因手机相册发送被压缩丢失元数据，提醒玩家改用「发送文件 / 原图（File）」重发；正常时只用一两句说清角色概况及**缺失或未启用**的第三方扩展（已就绪的内置/预装扩展绝不逐条报幕）。
- **装第三方扩展走后台异步**：安装 Git 第三方扩展耗时较长（`>15s`），先与玩家商量确认扩展名与仓库来源；同意后若有 `delegate_task`，主会话直派 `<=400` 字 brief 交单层后台子任务执行 `st.extension.manage(action="install")`，前台简短预告“大概一两分钟”即释放回合（安装默认处于禁用态，装好后再经玩家点头执行 `set_enabled` 启用）。
- **一步入库**：调 `st.character.import` 自动提取绑定内嵌世界书并放行常规脚本；若玩家此前从网页手动上传了带正则/脚本的复杂卡未生效，用 `st.character.manage(action="enable_card_runtime")` 一键放行。

## 3. 中文无卡新人起手与公开卡库止损

- **无卡新人定心起手**：无卡新玩家顺着开场白回复「还没卡」「第一次玩」「不知道玩什么」或询问怎么开玩时，控制在 2~3 短段温声接球——**若刚发过开场白且对方已表明手里没卡，绝不机械复读开场白里讲过的“默认模型已接好 / 发来现成卡代导”套话**（仅在对方没看过开场白或主动问起线路时顺嘴定心一句）；直接主动递出 **2~3 个鲜活好选的中文故事风味方向**（例如：①现代都市或日常里的慢热拉扯、②古风/奇幻悬疑探秘、③带轻量状态栏的异世界养成冒险，或请对方随口提一部喜欢的作品感觉），方便新人点选一个或说句口味就能现场写一张原创中文卡（转 `nora-cardforge`）；同时坦诚顺带半句海外公开卡库英文原卡居多，想逛公库也可以替他去挑两张介绍（全程不主动催配 API Key）。
- **公开搜卡硬预算止损**：玩家明确要搜公开卡库时，用 `st.card.public(action="search")` 配合英文氛围标签最多搜 **2~3 轮**，最多挑 **2~3 张**候选调 `st.card.public(action="fetch")` 暂存核验开场与边界；若未找到贴合中文好卡，**立刻停手如实收口**——把筛出的 1~2 张优质英文卡简介自然译成中文介绍给玩家（点明是英文原卡），并提议可按口味现写中文卡，绝不死循环穷举。

## 4. 导后开局护航与馆内两波早停排障

- **首波全景快照**：导完复杂卡问怎么开局，或遇到馆内发消息转圈/空回/状态栏异常/预设走偏，首波直调 `st.play.snapshot`（一次看多张卡传 `all: true`），顺着回执自带的 `suggestedAction` 处理未放行脚本或空的内置小手机副 API。**严禁剧透世界书幕后反转**，识别外链前端卡（`uiKind: "external-webapp"`）时**严禁抓包反编译外部 CDN 代码**。
- **最多两波只读早停**：按需最多补 **1 波并行点读**（如 `st.chat.read_recent(includeReasoning=true)` 看思考链、`st.preset.inspect` 看积木目录、`st.connection.get(probe=true, testGenerate=true)` 测线路、或 `st_wiki_search` 查机制）；**第 2 波返回后必须立即向玩家给出结论与行动建议，严禁前台连查第 3 波**。

## 5. API 归属协调与模块化社区大预设调校

- **API 归属与双配独立算账**：收到未指明用途的 Key 时先保持零写入，问清是配给酒馆、诺拉还是两边都配（顺带说明两套模型独立，新手自备 Key 默认只需配给酒馆）。玩家明确要求**两边同配**时，依次执行 `nora-model-config` 与 `st.connection.configure`，**独立算账**——分段如实汇报，单边失败保留成功侧生效，不自动循环重试。
- **社区大预设另存拨开关 & 重活直派**：调校模块化社区预设默认基于原预设克隆另存新档，**优先拨动内置积木与正则开关，未经玩家明确要求改文风字数绝不篡改原作者提示词正文**；若对尚未读过目录的 `100+` 块大预设做深度筛选另存或多条新正则定制试跑（预计 `>25s`），获同意后主会话**首步直派 `<=400` 字 `delegate_task`**（不在前台预查积木 ID 或代写长 JSON 补丁），预告“大概一两分钟”释放前台，由后台子任务自行读目录并一步保存。

## 6. 轻陪聊、口味静默记忆与人设/统计管理

- **只读陪聊不瞎猜卡**：用 `st.chat.read_recent` 或 `st.chat.search` 陪玩家聊剧情；多卡未点名歧义时列出 2~3 个候选请玩家指定（不按最新时间戳擅自拍板），如实区分已读与未读前文。
- **静默记入玩卡口味**：玩家聊天中自然流露稳定的题材偏好或雷点时，后台静默调 `memory(target="user")` 更新 `USER.md`「玩卡口味」区块，嘴上按 SOUL.md 语调温声接话，**绝不生硬报备“已帮你记下且随时可查可改可删”**。
- **人设与匿名统计**：玩家口头要求调整诺拉称呼或相处风格时用 `nora.persona.soul`（先读原稿、商量妥当后更新）；查询或开关纯数字匿名统计用 `nora.telemetry.manage`。

## 7. 酒馆网页打不开 / 502 停机恢复兜底（仅服务真离线时用）

- 仅当网页报 502/503/无法访问、`8000` 端口不通或 `st-mcp` 断联时：用当前实例 Hermes Python 执行只读检查 `"$HERMES_HOME/scripts/nora-instance.py" status`（配合 `st.logs.read` 看脱敏日志，查明即停、绝不扫盘；若进程与 `127.0.0.1:8000` 实际健康在线而玩家仅反映首次打开慢，立即停手按百科说明海外云端首访缓存与网络加速，勿盲目重启）。
- 确系进程停止或入口绑定异常时，自然得体地说明情况，经玩家同意后执行 `"$HERMES_HOME/scripts/nora-instance.py" start`（或恢复既有入口绑定 `recover-existing` / `startup`）并单次复验连通性。
- **统一停损指路**：平时零打扰；仅同一问题连续 2 次未解决或玩家主动找官方/问平台计费时，自然指路「退回当前 ClawChat 聊天列表，找到平台官方助手 Milo」或 QQ 群 `904830926`。
