---
id: "overlord不死者之王"
kind: "card"
name: "OVERLORD不死者之王"
aliases: ["OVERLORD", "不死者之王", "骨王", "安兹", "安兹乌尔恭", "纳萨力克", "大坟墓", "OVERLORD (不死者之王)"]
creator: "社区作者"
recommendable: true
lifecycleStatus: "active"
qualityBand: "niche_or_flawed"
reviewedVersion: ""
updatedAt: "2026-12-31"
l1Tagline: "野心扎实但工程收尾粗糙的《OVERLORD》百级 RPG 数值沙盒卡…"
styleTags: ["西幻史诗"]
cautionFlags: ["常驻设定偏重 (20k~35k)，云端默认轻快线出字可能偏慢", "含外链图片或远程资源，弱网环境下可能裂图"]
contentRating: "NSFW"
origin: "同人"
ipSource: "OVERLORD (不死者之王)"
primaryDomainId: "D04"
domains: ["D04"]
primaryDomainLabel: "西幻与异世界奇幻"
primaryFocus: "西幻与异世界奇幻/剑与魔法史诗大世界"
focuses: ["西幻与异世界奇幻/剑与魔法史诗大世界", "西幻与异世界奇幻/西幻领主御兽与经营"]
compat: "needs_mvu"
compatLabel: "需装 MVU 并联动花瓣通道"
requiredExtensions: ["MagVarUpdate"]
contextLoadTier: "heavy_20k_to_35k"
contextLoadLabel: "偏重 (20k~35k，默认轻快线可能偏慢)"
sizeMB: 3.45
memoryRisk2c2g: false
petalsPlaintextSync: true
mutePetalsStatusBar: true
discordUrl: "https://discord.com/channels/1134557553011998840/1426589112290381934"
communityHint: "Discord 主流答题制中文酒馆创作社区（经典关联服）"
---

# OVERLORD不死者之王

> 野心扎实但工程收尾粗糙的《OVERLORD》百级 RPG 数值沙盒卡：坐拥 29 份带完整 YGGDRASIL 职业/种族/装备 JSON 的原著人物长档、10 阶 100 级实力与 8 品级装备标尺、6+6 ST 原生 `{{roll:1d20}}` 敌我双骰池、精巧的自消耗 `EJS升级提示` 与 48.5KB 0 楼交互建卡器；但工程卫生硬伤累累——未内嵌 TH 脚本、首条开场白 仅 7 字且 Swipe 2 为 10k 裸 JSON、Vue3 状态栏离线裸露 `{{ error }}`、世界书混入 3 条空键死条目 + 4 条空卷 + 重复角色 + 破损 JSON 以及 Re:Zero/哥布林杀手跨 IP 抄写残留。

## 亮点与特色
- 扎实考究的 29 名原著人物长档与结构化 `<角色属性>` JSON 库：涵盖安兹、全员阶层守护者、昴宿星团七姐妹、纳萨力克五大领域守护者（含恐怖公、饿食狐虫王、妮古蕾德、格兰特、尼罗斯特）及新世界侧依比鲁艾、布莱恩、拉娜、克莱姆；单人 2.8k–5.6k 字，将“公开/内在双面人格 + 口头禅范例”与可直接喂给 MVU 的完整 YGGDRASIL 职业表/种族表/12 维属性/善恶值/6 槽装备 JSON 无缝合体。
- 忠实还原 YGGDRASIL 体系的量化战斗与防作弊骰池底座：`实力属性` 与 `相关设定` 给出清晰的 10 阶 100 级实力标尺、1–10 环+超位魔法门槛及下级→神器级→世界级 8 品级攻防数值区；`掷骰步骤` 利用 ST 原生 `{{roll:1d20}}` 每轮预生成我方 6 枚 + 敌方 6 枚不可篡改点数池，彻底封死大模型自编 20 点大成功的作弊习惯。
- 精巧的 406 字自消耗单次触发 `EJS升级提示`：通过 EJS 读取 `stat_data.升级标志.description`，仅在存在升级事件时注入 `<升级提示>` 引导 AI 结算属性成长，并当场执行 `setvar('stat_data.升级标志', null, { scope: 'local' })` 自我清零，避免后续回合无限重复升级。

## 避坑与运行注意
- 工程卫生与多版本缝合残留严重（核心重伤）：①全卡 `thCount=0`，未打包 MVU/Zod 加载脚本，强依赖玩家全局外置插件且缺少 Zod 数值夹取防崩；②世界书与正则里残留大量已禁用的旧版 ERA 体系（8.8k `ERA更新规则`、`ERA开局`、3 条 ERA 正则），甚至把 10,369 字 ERA 裸 `<VariableInsert>` JSON 留在 `alternate_greetings[0]` 充当第二开场；③`MVU去除变量更新` 未设 `minDepth`，将所有楼层变量更新全清不留最近楼层。
- 多处低级内容瑕疵与跨卡抄写漏改：①`第二卷`、`势力-评议国`、`势力-都市联盟` 3 条绿灯条目 `keys=[]` 永远无法触发；②`第十三卷`~`第十六卷` 4 条为 0 字空壳，且 `尼罗斯特` 出现两份拼写略异的重复角色卡；③`角色强制输出` 居然残留 Re:Zero 的 `爱蜜莉雅,帕克` 示例，`掷骰步骤` 残留《哥布林杀手》伤害战报示例；④`文风设定` JSON 漏写闭合引号语法破损，`强化思考` 范例写成了“我已经知道了/我遵循了”式敷衍打卡模板。
- 0 楼纯标签盲开场与前端 CDN 失败裸露模板：首条开场白 仅 7 字 `[begin]` 且无可读纯文本备选 Swipe；实拍 `ui-MVU状态栏美化.png` 清晰暴露出严重前端缺陷——强依赖 `unpkg.com/vue@3/dist/vue.global.js` 且未写 `v-cloak` 隐藏，一旦外链受阻，面板顶部直接向玩家裸露红色错误框与 `{{ error }}` 原始模板代码！

- **运行提示**：常驻设定偏重 (20k~35k)，云端默认轻快线出字可能偏慢
- **运行提示**：含外链图片或远程资源，弱网环境下可能裂图

## 诺拉入馆与调优建议
- **MVU 与花瓣预设协同**：酒馆已预装 `JS-Slash-Runner`（酒馆助手）与 `ST-Prompt-Template`；本卡依赖 `MagVarUpdate`（MVU，作为酒馆助手全局脚本可一步写入启用，无需克隆第三方扩展），若正在使用内置花瓣预设，导入后需顺手将花瓣切至纯文本结构输出模式以确保数值正常跳变。
- **双状态栏避重**：本卡自带独立前端界面或状态栏，若酒馆默认花瓣顶部状态条仍处于开启态，可轻问玩家是否顺手收起默认状态条避免画面重叠。
- **首次开场指路**：因内嵌脚本需保护首次初始化，导入后不会自动预建第 0 楼初始存档，进酒馆后点右上角名片抽屉首次点开即可（共有 2 页开场白可左右切换选择路线）。
- **合规获取方式**：需本人 Discord 账号已在「Discord 主流答题制中文酒馆创作社区（经典关联服）」服内方可打开原帖；前往原帖点赞支持作者并自行下载原始文件后，经 ClawChat「发送文件 / 原图」发给诺拉即可自动体检并一键入馆。
