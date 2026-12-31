---
id: "无职转生-mushokutensei"
kind: "card"
name: "无职转生[mushokutensei]"
aliases: ["无职转生", "无职", "mushokutensei", "鲁迪", "鲁迪乌斯", "无职转生-mushokutensei"]
creator: "Seija"
recommendable: true
lifecycleStatus: "active"
qualityBand: "niche_or_flawed"
reviewedVersion: ""
updatedAt: "2026-12-31"
l1Tagline: "以54条EJS年代动态成长人设与50余章“剧情惯性反轨道蓝图”支撑55万字史诗世界书的…"
styleTags: []
cautionFlags: ["含外链图片或远程资源，弱网环境下可能裂图"]
contentRating: "SFW"
origin: "同人"
ipSource: "无职转生"
primaryDomainId: "D04"
domains: ["D04"]
primaryDomainLabel: "西幻与异世界奇幻"
primaryFocus: "西幻与异世界奇幻/剑与魔法史诗大世界"
focuses: ["西幻与异世界奇幻/剑与魔法史诗大世界"]
compat: "needs_mvu"
compatLabel: "需装 MVU 并联动花瓣通道"
requiredExtensions: ["MagVarUpdate"]
contextLoadTier: "moderate"
contextLoadLabel: "适中 (10k~20k)"
sizeMB: 4.44
memoryRisk2c2g: false
petalsPlaintextSync: true
mutePetalsStatusBar: true
discordUrl: "https://discord.com/channels/1380075940285124724/1535999867703525426"
communityHint: "Discord 主流答题制中文酒馆创作社区（现行主服）"
---

# 无职转生[mushokutensei]

> 以54条EJS年代动态成长人设与50余章“剧情惯性反轨道蓝图”支撑55万字史诗世界书的纯文奇幻沙盘神作（唯缺现成开场白）。

## 亮点与特色
- 跨数十年生命周期的EJS动态人设堪称殿堂级：多达54条角色/地点/事件世界书接入 `stat_data.year`，实时算出生理/心理年龄，并按年代动态切换身高、体型、音色、外貌、衣着、身份、住所乃至封印失声/已故状态，彻底杜绝跨年代剧透与Token浪费（鲁迪乌斯/保罗/塞妮丝/艾莉丝/希露菲叶特）。
- 反轨道活世界章节哲学极度成熟：横跨原著九卷50余章，确立“默认事件序列=无干预时的剧情惯性，绝非GM打卡清单；玩家在场时严禁照搬原著NPC行为，必须从当下处境独立重推”的顶级沙盘运行法则（🔆章节设定///手动切章节///）。
- 55.3万字超巨型百科治理极佳：165条中148条绿灯、常驻压在14,501字，采用Emoji层级前缀+成对XML占位括号管理，并配有一条极精妙的86字《魔力感知禁令》与保留纯文本、仅剥离 `<font>/<small>/<br>` 及 `<update>` 的外科手术级 `promptOnly` 清洗正则（wb_toc、⚙️全局要求、regex_digest）。

## 避坑与运行注意
- 开场入口严重残缺：完全没有制作现成开场白（首条开场白 仅174字操作提示，要求玩家自行去世界书切章节蓝灯并自写开场），新手上手门槛极高。
- 50余章切换依赖玩家手动进世界书开关蓝灯，缺少自动化的选章面板脚本。
- 14,501字常驻中将魔法、斗气、社会阶级等重设定全置常驻，且依赖外部 jsDelivr 的 `MagVarUpdate@beta` 测试版脚本，存在远端版本变动与离线风险。

- **运行提示**：含外链图片或远程资源，弱网环境下可能裂图

## 诺拉入馆与调优建议
- **MVU 与花瓣预设协同**：酒馆已预装 `JS-Slash-Runner`（酒馆助手）与 `ST-Prompt-Template`；本卡依赖 `MagVarUpdate`（MVU，作为酒馆助手全局脚本可一步写入启用，无需克隆第三方扩展），若正在使用内置花瓣预设，导入后需顺手将花瓣切至纯文本结构输出模式以确保数值正常跳变。
- **双状态栏避重**：本卡自带独立前端界面或状态栏，若酒馆默认花瓣顶部状态条仍处于开启态，可轻问玩家是否顺手收起默认状态条避免画面重叠。
- **首次开场指路**：因内嵌脚本需保护首次初始化，导入后不会自动预建第 0 楼初始存档，进酒馆后点右上角名片抽屉首次点开即可。
- **合规获取方式**：需本人 Discord 账号已在「Discord 主流答题制中文酒馆创作社区（现行主服）」服内方可打开原帖；前往原帖点赞支持作者并自行下载原始文件后，经 ClawChat「发送文件 / 原图」发给诺拉即可自动体检并一键入馆。
