---
id: "人道永昌_vue3沙盒"
kind: "card"
name: "人道永昌"
aliases: ["人道"]
creator: "人道永昌开发组"
recommendable: false
lifecycleStatus: "caution"
qualityBand: "avoid"
reviewedVersion: ""
updatedAt: "2026-12-31"
l1Tagline: "以“众生人道气运对抗个体超凡伟力”为世界观锚点…"
styleTags: ["朝堂权谋", "模拟经营"]
cautionFlags: ["内容残缺或体验存在严重硬伤", "常驻设定超过默认 32k 上下文窗口，建议配高上下文外部线路", "含外链图片或远程资源，弱网环境下可能裂图"]
contentRating: "NSFW"
origin: "原创"
ipSource: ""
primaryDomainId: "D04"
domains: ["D04", "D03"]
primaryDomainLabel: "西幻与异世界奇幻"
primaryFocus: "西幻与异世界奇幻/西幻领主御兽与经营"
focuses: ["西幻与异世界奇幻/西幻领主御兽与经营", "东方古风与仙侠/古典宗门与仙侠大世界"]
compat: "caution"
compatLabel: "宿主冲突或空壳预警"
requiredExtensions: []
contextLoadTier: "extreme_35k_plus"
contextLoadLabel: "极重 (>=35k，超默认 32k 上下文)"
sizeMB: 2.66
memoryRisk2c2g: false
petalsPlaintextSync: false
mutePetalsStatusBar: false
discordUrl: "https://discord.com/channels/1380075940285124724/1480446790586073098"
communityHint: "Discord 主流答题制中文酒馆创作社区（现行主服）"
---

# 人道永昌

> 以“众生人道气运对抗个体超凡伟力”为世界观锚点、通过酒馆助手脚本桥接外部Vue3全屏沙盒游戏的跨端混合架构卡。

## 亮点与特色
- 世界观底层压舱石扎实：以“人道气运（众生愿力）vs 超凡伟力（个体成仙/魔法）”统合东西方大乱炖力量体系，并设计“天外神明降临反被气运湮灭”“异人需与凡人政权共生”的强因果闭环（条目：世界观、阵营背景）。
- 宏观政经与权力拓扑具游戏可玩性：将国家气运300点按“百姓→国王 / 文官链→摄政王 / 军权→大将军”三条顺承链切分，配合人口四职分配与粮食单人消耗阈值（<0.5饿死、<1生病降气运、>2升气运上限），政治博弈可直接量化（条目：势力设定）。
- 零API二次配置的桥接思路清晰：TavernHelper脚本监听iframe的postMessage并桥接至酒馆原生generateRaw，使独立Web游戏无缝复用酒馆当前模型，并配promptOnly正则清除内部标签（脚本：游戏启动器；正则：[不发送]去除游戏内部标记）。

## 避坑与运行注意
- 重度强依赖外部URL（https://xxxyyyzzz.pages.dev/），一旦外站失效、域名变更或离线环境运行，整张卡的沙盒玩法与界面即彻底瘫痪，且卡片本体无任何本地UI回退。
- 世界书上下文卫生极差：14个条目共44,137字全部设为蓝灯常驻（wbConst: 14, wbKey: 0）且堆积在depth 4，更存在“角色设定”总表（4903字）与各角色独立详档（各3600~4500字）大面积内容重复，直接浪费大量常驻Token。
- 缺乏独立的文笔规范、反AI八股指引与防崩思考链，纯聊天模式下叙事质量完全裸奔。

- **运行提示**：内容残缺或体验存在严重硬伤
- **运行提示**：常驻设定超过默认 32k 上下文窗口，建议配高上下文外部线路
- **运行提示**：含外链图片或远程资源，弱网环境下可能裂图

## 诺拉入馆与调优建议
- **不建议盲目入馆**：此卡存在上述兼容或残缺硬伤，建议优先换选同题材中可稳定运行的其他精品卡。
- **首次开场指路**：因内嵌脚本需保护首次初始化，导入后不会自动预建第 0 楼初始存档，进酒馆后点右上角名片抽屉首次点开即可。
- **合规获取方式**：需本人 Discord 账号已在 Discord 主流答题制中文酒馆创作社区（现行主服） 服内方可打开原帖；前往原帖点赞支持作者并自行下载原始文件后，经 ClawChat「发送文件 / 原图」发给诺拉即可自动体检并一键入馆。
