---
id: "世界计划_pjsk"
kind: "card"
name: "【pjsk】初音未来 缤纷舞台 (12.25 MVU版)"
aliases: ["pjsk", "世界计划", "初音", "初音未来", "缤纷舞台", "啤酒烧烤", "Project Sekai", "【pjsk】初音未来 缤纷舞台", "世界计划 (PJSK)"]
creator: "ct-org"
recommendable: true
lifecycleStatus: "active"
qualityBand: "top_pick"
reviewedVersion: "v12.25"
updatedAt: "2026-12-31"
l1Tagline: "以0.61%极省常驻比（12.2k/200.7万字）、停用条目零Token数据库…"
styleTags: ["多女主群像"]
cautionFlags: ["含外链图片或远程资源，弱网环境下可能裂图"]
contentRating: "SFW"
origin: "同人"
ipSource: "世界计划 (PJSK)"
primaryDomainId: "D02"
domains: ["D02"]
primaryDomainLabel: "校园与青春"
primaryFocus: "校园与青春/乐队偶像与企划群像"
focuses: ["校园与青春/乐队偶像与企划群像"]
compat: "needs_mvu"
compatLabel: "需装 MVU 并联动花瓣通道"
requiredExtensions: ["MagVarUpdate"]
contextLoadTier: "moderate"
contextLoadLabel: "适中 (10k~20k)"
sizeMB: 7.58
memoryRisk2c2g: false
petalsPlaintextSync: true
mutePetalsStatusBar: true
discordUrl: "https://discord.com/channels/1380075940285124724/1503763656121258045"
communityHint: "Discord 主流答题制中文酒馆创作社区（现行主服）"
---

# 【pjsk】初音未来 缤纷舞台 (12.25 MVU版)

> 以0.61%极省常驻比（12.2k/200.7万字）、停用条目零Token数据库、MVU状态机与268KB客户端Live对邦引擎重构的PJSK全剧情群像旗舰；受限于100%外链图床失血与缺旧楼兜底清洗。

## 亮点与特色
- 上下文冷库架构堪称行业标杆：主卡0字彻底去中心化，544条/200.7万字启用世界书将常驻锁死在9条仅12,235字（0.61%常驻比）；428/439条非空绿灯开启 prevent_recursion、371条开启 exclude_recursion 防链式引爆，并把28条停用《📖剧情_*》直接当零Token JSON数据库由状态栏 JS 读取，52条《🗓︎一学年/二学年》与3条《⚔对决DLC》按需热切换。
- 状态与玩法双轨大跃迁：从旧版纯文本升级为 MVU（MagVarUpdate）+ 罗马音双编码隔离 + 递减衰减/单场冷却/会话上限好感节流阀，并内嵌268KB《对邦前端》客户端回合制 Live 引擎（支持32槽含6个可复用NPC占位键、双人对邦[STAGE_BATTLE_LOG]与独唱[STAGE_SOLO_LOG]双模式），配《⚔对决DLC_演绎规则》将战报转写为禁游语纯音乐演出。
- 同名多宇宙消歧与开局入口双升级：旧版冗长 XML 歌姬标签进化为正文直写《at25_miku》等短代号，单次精准命中36变体唯一绿灯并由6条《修正命名》正则静默还原为中文名；6条 Swipe 兼顾0楼68KB交互配置大厅（捏人/好感/对邦DLC开关）与5支乐团带 MVU 初始化的电影级纯文开场白。

## 避坑与运行注意
- 美术与运行环境强外链硬伤突出（实拍验证）：所有立绘、背景、世界地图与剧情横幅均硬编码指向 raw.githubusercontent.com 外链图床，实拍《ui-对邦前端.png》中4张角色卡面全部渲染为刺眼纯白空框；《ui-mvu状态栏.png》脱离 TavernHelper/stat_data 运行时后直接渲染为深紫空壳，缺乏离线静态占位与优雅降级。
- 前端排版存在叠字微疵：实拍《ui-对邦前端.png》中正中央的巨大发光“Live Start!”浮层向右溢出至倾斜手机技能卡区，轻微遮挡“暗色和声”卡片的“消耗行动点: 1”文字；状态栏亦仍外链 cdnjs Font Awesome 6.4.0。
- 工程卫生仅完成半程修复：5条重前端正则虽已补齐 maxDepth=2~3 防旧楼 iframe 堆叠并补足 540px 移动端媒体查询，但全卡仍0条 promptOnly 剥离正则与0条 minDepth 旧楼隐藏正则，超出 maxDepth 后的历史 <UpdateVariable> 块完全依赖外部 MVU 脚本清洗；且 TH 脚本拉取无版本号锁定的 @master 分支。

- **运行提示**：含外链图片或远程资源，弱网环境下可能裂图

## 诺拉入馆与调优建议
- **MVU 与花瓣预设协同**：酒馆已预装 `JS-Slash-Runner`（酒馆助手）与 `ST-Prompt-Template`；本卡依赖 `MagVarUpdate`（MVU，作为酒馆助手全局脚本可一步写入启用，无需克隆第三方扩展），若正在使用内置花瓣预设，导入后需顺手将花瓣切至纯文本结构输出模式以确保数值正常跳变。
- **双状态栏避重**：本卡自带独立前端界面或状态栏，若酒馆默认花瓣顶部状态条仍处于开启态，可轻问玩家是否顺手收起默认状态条避免画面重叠。
- **首次开场指路**：因内嵌脚本需保护首次初始化，导入后不会自动预建第 0 楼初始存档，进酒馆后点右上角名片抽屉首次点开即可（共有 6 页开场白可左右切换选择路线）。
- **合规获取方式**：需本人 Discord 账号已在「Discord 主流答题制中文酒馆创作社区（现行主服）」服内方可打开原帖；前往原帖点赞支持作者并自行下载原始文件后，经 ClawChat「发送文件 / 原图」发给诺拉即可自动体检并一键入馆。
