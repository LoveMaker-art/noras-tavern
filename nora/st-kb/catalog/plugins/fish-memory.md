---
id: "fish-memory"
kind: "plugin"
name: "鱼忆｜动态世界书与记忆（fish-memory）"
aliases: ["鱼忆", "fish-memory", "动态世界书", "鱼忆记忆"]
creator: "shrink1024"
recommendable: true
lifecycleStatus: "active"
qualityBand: "top_pick"
reviewedVersion: "9163fe5"
updatedAt: "2026-12-31"
l1Tagline: "成熟度极高的事件溯源动态世界书与分层记忆插件，内存态历史裁剪零破坏且风控熔断扎实"
styleTags: ["分层摘要", "长剧情压缩"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开"]
pluginCategory: "summary_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/shrink1024/fish-memory"
runtimeCarrier: "st_extension"
---

# 鱼忆｜动态世界书与记忆（fish-memory）

> 工程成熟度极高的存档级事件溯源动态世界书与分层记忆插件。采用“前置选材（内存改写主书+3槽注入）+ 内存态出站历史裁剪 + 后置逐句补丁维护/脉络自动压缩”三段式架构。在核心拒答/审核拦截识别、持久化熔断防扣费、双路径 promptOnly 正则清洗、MVU 只读防竞态投影、事件溯源分支回放及思考模型输出预算上均堪称行业标杆；主要盲区为未监听 MESSAGE_EDITED 且消息键不含正文哈希，导致原地改词旧楼无法自动回退重算。

## 亮点与特色
- 三层软拒答+400审核拦截识别配合 LazyAutomation 持久化熔断（moderation/quota 零自动重试），彻底避免死循环扣费（src/agents/client.js:112-269, src/runtime/lazy-mode.js:1-163）
- 双路径 promptOnly 正则投影：实时走 getRegexedString，历史归档跳过深度窗口规则防止误删旧楼，叠加堆栈式 <think> 清洗（src/adapters/prompt-regex.js:1-95）
- 纯内存态出站窗口裁剪 + 原生世界书计时器延后裁剪机制，零污染 chat.jsonl 且不破坏原生 sticky/cooldown/delay（src/adapters/sillytavern.js:995-1065,1358-1365）
- 事件溯源 journal[] + replayOnPath + 3-way 手动编辑合并 + 原生分支磁盘核验，实现删楼/Swipe/分支零剧透回档（src/core/store.js:50-269）

## 避坑与运行注意
- 未监听 MESSAGE_EDITED 且 messageKey 仅用随机 UUID 不含正文内容哈希，原地修改已入账旧楼正文不会触发记忆回退或更新（src/adapters/sillytavern.js:73-107,1400-1434）
- 缺少通用 HTML/CSS 状态栏及末尾未选行动菜单的内置兜底清洗器，若角色卡未配置 promptOnly 正则则原文噪声会直入辅助模型（src/adapters/prompt-regex.js:38-93）
- 429 限流在 LazyAutomation 中直接归入 paused 停止自动重试，缺乏短次数指数退避（src/runtime/lazy-mode.js:3-14,107）
- 对 eventSource.emit 实施猴子补丁（guardedEmit）实现 preflight 锁，在复杂多插件生态中需关注卸载顺序与宿主事件签名变动（src/adapters/sillytavern.js:1234-1284）

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/shrink1024/fish-memory`
