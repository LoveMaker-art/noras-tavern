---
id: "龙族prime"
kind: "card"
name: "龙族Prime"
aliases: ["龙族", "卡塞尔学院", "路明非", "绘梨衣"]
creator: "顾清寒"
recommendable: false
lifecycleStatus: "caution"
qualityBand: "avoid"
reviewedVersion: ""
updatedAt: "2026-12-31"
l1Tagline: "无核心设定、无内嵌世界书（0 条）、仅 8 字 `<开局创建角色>` 的纯云端远程加载…"
styleTags: ["大世界沙盘"]
cautionFlags: ["内容残缺或体验存在严重硬伤", "0 内嵌世界书的纯云端加载器空壳，强依赖外网且需另配外部包", "含外链图片或远程资源，弱网环境下可能裂图"]
contentRating: "NSFW"
origin: "同人"
ipSource: "龙族"
primaryDomainId: "D02"
domains: ["D02", "D07"]
primaryDomainLabel: "校园与青春"
primaryFocus: "校园与青春/超凡与综漫魔法学院"
focuses: ["校园与青春/超凡与综漫魔法学院", "暗黑悬疑与规则怪谈/现代怪谈与特摄变体"]
compat: "caution"
compatLabel: "宿主冲突或空壳预警"
requiredExtensions: []
contextLoadTier: "light"
contextLoadLabel: "极轻 (<10k)"
sizeMB: 0.62
memoryRisk2c2g: false
petalsPlaintextSync: false
mutePetalsStatusBar: true
discordUrl: "https://discord.com/channels/1380075940285124724/1504790277100146738"
communityHint: "Discord 主流答题制中文酒馆创作社区（现行主服）"
---

# 龙族Prime

> 一张 0.62MB、无核心设定、无内嵌世界书（0 条）、仅 8 字 `<开局创建角色>` 的纯云端远程加载器空壳卡：PNG 内仅存 3 条占位/清洗正则、1 条外链 MVU 引入与 9 份同源 6.8KB 远程加载壳（将全部游戏逻辑、Zod 校验与 UI 托管于 GitHub/jsDelivr 仓库，且外部世界书未随卡打包）；虽其热更加载器与 31 字节极薄 DOM 锚点架构工程水准不俗，但作为角色卡交付物离线即彻底变砖，作为独立角色卡难以离线运行，建议谨慎避雷。

## 亮点与特色
- 工业级远程热更加载器工程实现（《龙族楼层》《龙族ZOD》《龙族开局》等 9 份 6.8KB 脚本共用 `LZ_REMOTE_RESOLVER`）：通过 `new W.Function` 在父窗口建立单例 `window.__LZ_REMOTE_V1__`，防止切聊天拆 iframe 导致 Promise 悬空，并确保同页 9 个模块共享同一 `memo` 版本绝不出现半新半旧；结合 `localStorage` 零等待 SWR 缓存、3 路 jsDelivr + GitHub Raw 四镜像竞速、大版本锁与 `atLeast(cfg.min)` 最低版本保底（`1.0.3`）、严格的 `// 龙族远程正文 <file> <ver>` 首尾哨兵防劫持校验、以及 `Blob URL + import + revokeObjectURL` 热执行与 15 秒节流 `toastr` 报错提示。
- 极为克制的「31 字节极薄占位锚点 × 脚本接管渲染」解耦正则（《龙族正文区（占位）》《龙族正文区（更新块占位）》）：不在正则里塞入兆字节级 HTML，而是将 `<content>` 与 `<UpdateVariable>` 分别替换为 `<div data-lz-content="1"></div>` 和 `<div data-lz-upd="1"></div>`，把 UI 渲染与更新完全交由脚本模块 `floor.js` 统一管理，思路显著优于传统重正则卡片。
- 具备前瞻容错能力的审查隐藏正则（《龙族核心审查（隐藏）》）：同时设 `markdownOnly: true` 与 `promptOnly: true`，并用三分支终止断言 `(?:<\/(?:核心审查|战斗审查)>|(?=^[ \t]*<content>)|(?![\s\S]))` 兜底模型忘写闭合标签的常见故障，避免误吞后续 `<content>` 正文。

## 避坑与运行注意
- 内容彻底空壳化：`description`、`personality`、`scenario`、`system_prompt`、`post_history_instructions` 全部为 0 字，内嵌世界书条目 为 **0 条**（仅在 `extensions.world` 写了一个未随卡打包的外部世界书名 `"龙族Prime"`）；卡内看不到任何《龙族》角色、世界观、规则或文风文本，无法独立归档或直接开玩。
- 8 字全盲开场且零兜底：首条开场白 仅 8 字（`"<开局创建角色>"`），`swipes=1` 无任何纯文本引子或降级说明，未开启酒馆助手或无网络时界面只有一行裸标签。
- 100% 远端代码强依赖与供应链风险（ 核心硬伤）：全部 9 个功能模块（`floor.js`/`zod.js`/`story-window.js`/`opening.js`/`workshop.js`/`status-bar.js`/`tianji.js`/`core-qianchenhuixiang.js`/`gf-moguijiaoyiting.js`）加 `mvu` 均通过外部 GitHub 仓库 `1798547983tt/longzu-prime-scripts` 与 jsDelivr 动态拉取并执行；卡内既无离线保底源码也无内联样式（`visuals/` 无任何可渲染界面），一旦断网、CDN 受限、仓库删改或玩家漏导配套外置世界书，整张卡即刻沦为无法启动的死壳。

- **运行提示**：内容残缺或体验存在严重硬伤
- **运行提示**：0 内嵌世界书的纯云端加载器空壳，强依赖外网且需另配外部包
- **运行提示**：含外链图片或远程资源，弱网环境下可能裂图

## 诺拉入馆与调优建议
- **不建议盲目入馆**：此卡存在上述兼容或残缺硬伤，建议优先换选同题材中可稳定运行的其他精品卡。
- **首次开场指路**：因内嵌脚本需保护首次初始化，导入后不会自动预建第 0 楼初始存档，进酒馆后点右上角名片抽屉首次点开即可。
- **合规获取方式**：需本人 Discord 账号已在 Discord 主流答题制中文酒馆创作社区（现行主服） 服内方可打开原帖；前往原帖点赞支持作者并自行下载原始文件后，经 ClawChat「发送文件 / 原图」发给诺拉即可自动体检并一键入馆。
