# ADR 0029: 中文严选寻卡排雷雷达、导卡五维深度体检与全仓隐晦社区口径

日期：2026-12-30
状态：Accepted（在精确维持 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) / [ADR 0028](0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md) 确立的 `st-mcp` 55 工具与 4 个扁平技能不变前提下，原地增强 `st.card.public` 与 `st.card.preflight`，并收口全仓对客社区表述与核验直链白名单）

## 背景

在零魔改官方 SillyTavern `1.20.1` 的真实中文玩卡场景中，玩家在“找中文好卡”与“导社区复杂卡”两个环节持续面临四项结构性摩擦：

1. **找中文卡半盲**：现役 `st.card.public` 此前仅直连以英文原卡为主的海外 `api.chub.ai`，玩家按题材/口味求推中文角色卡或社区预设、或点名询问某张热门中文社区作品好不好玩时，诺拉只能泛泛指路渠道，无法给出基于实测拆解的推荐与避坑判断。
2. **高赞作品暗藏宿主兼容与脏包暗雷**：经 117 张头部中文角色卡与 17 套社区预设源码级实证拆解，带公开社区原帖直链的 94 张角色卡中约三分之二依赖未预装的 `MagVarUpdate` 并需与内置 `AP · Petals Preset` 协同通道或状态栏，少数高赞整合包强绑非标独立魔改客户端或属 0 世界书云端加载空壳；同时多张热门卡在世界书中夹带作者 `TavernDB-ACU-*` 测试存档残留，或常驻蓝灯设定超过 `35k` 字符逼近默认 `32k` 上下文上限。
3. **`st.card.preflight` 漏检 `MagVarUpdate` 且缺少静态排雷维度**：此前预检仅将 `[InitVar]` / `[mvu_update]` / `stat_data.` 映射至已预装的 `JS-Slash-Runner`，未识别未预装的 `MagVarUpdate`，且未输出常驻上下文负荷、花瓣预设实时协同提示、`>=20 MiB` 体积风险与脏包/空壳/非标客户端三类静态告警。
4. **低调中文创作生态的对外表述边界**：中文 Discord 核心酒馆创作社区普遍希望对外保持低调，不直白点破社区全名；但玩家口语提问时常会直接说出常见简称。系统必须做到**输入侧听得懂、数据落盘与对客输出侧零直白点名**。

## 决策

坚持**零增加工具数（精确保持 55 工具）、零托管第三方原卡/预设二进制或世界书原文、零绕过 Discord 登录墙抓取附件、零修改官方 ST `1.20.1` 源码**，分三部分落地：

1. **复用扩展 `st.card.public` 落地 `curated_cn` 本地只读严选雷达（`nora-mcp/src/st/curated-catalog.ts`）**：
   - **脱敏只读索引与打包闭环**：入库经全盘去直白社区名与去评分落盘校验的 `nora-mcp/data/nora-catalog.json`（`schemaVersion: "nora-catalog-v2.1"`，落盘源头按原内部评定预计算写入纯整数 `qualityRank: 1..N` 并彻底删除每条目的 `score`/`archetype` 及残留 `PR0x`/`honest-v*` 内部评标字样，仅含脱敏元数据、兼容性标签、人工核验 `discordUrl` 与体感评注，零原卡二进制与世界书原文），纳入 `nora-mcp/package.json` `"files"` 与 `tooling/release/release-source.mjs` `nora-mcp` 发布模块白名单。
   - **懒加载与路径安全**：默认按 `import.meta.url` 解析打包目录，可选 `ST_MCP_CATALOG_PATH` 只读覆盖（拒绝原始输入含 `..` 与软链叶子文件，抛 `NORA_CATALOG_PATH_DENIED`）；按文件 `mtimeMs` + `size` 缓存解析结果，未调用 `curated_cn` 时保持 `0 KB` 额外常驻内存。
   - **默认双源路由向下兼容**：扩展可选参数 `source?: "curated_cn" | "chub"`、`kind?: "card" | "preset" | "all"`、`domain`、`origin`、`compatTier`。未显式传 `source` 时，仅当显式传了 `curated_cn` 专属过滤字段或 `query`/`tags` 含中文字符时自动路由至 `"curated_cn"`，纯英文常规查询保持走 Chub 零回归；`tool-policy.ts` 审计 `endpointHost` 按实际源记录 `"local-catalog"` 或 `"api.chub.ai"`。
   - **推荐池与点名排雷池代码层硬隔离、通用特征覆盖率门禁与显式命中态**：泛搜结果 `items` 严格仅从 `recommendable === true` 条目筛选排序；`recommendable === false` 条目永不进入 `items`，仅当剥离口语噪音词后的核心 `query` 非空且直接命中其 `name` 或 `aliases` 时放入 `cautionMatches`（标 `recommendationVerdict: "caution_do_not_recommend"`）。支持口语指代问句噪音词与社区代称输入剥离、安全去除非真实卡名尾字 `卡`、中文双字 2-gram 与题材同义词扩展，以及 `nsfw` 未传时返回全量 SFW+NSFW、`true`/`false` 精确过滤；对未直接命中卡名/别名的多特征中文查询实施通用信息检索特征覆盖率门禁（剔除纯起源词 `同人`/`原创` 后要求至少 1 个结构化区命中且 `>=3` 特征时命中 `>=2` 且覆盖率 `>=0.45`，杜绝未收录专名/IP 靠正文单双字擦边伪命中），同时按覆盖率分桶与 `qualityRank` 排序；返回体显式标注 `exactTitleOrAliasMatch` 与 `catalogMatchStatus`（`"exact_match" | "caution_match" | "related_only" | "no_match"`，无命中时附 `notInCatalogHint` 指引诚实交底转 `st.card.preflight` 现场体检）。
   - **实时 `MagVarUpdate` 感知、输出脱敏与 Discord 零联网拒抓**：只读联查当前 ST `/api/extensions/discover` 与 `/api/settings/get`（ST 不可达时静默降级），在角色卡结果上动态标注 `mvuReadyOnInstance`；内部排序消费预计算的 `qualityRank`，对外输出投影同步剥离 `qualityRank`、`score` 与 `archetype`，并将评注封装于 `reviewNotesForNoraTranslation` + `presentationHint`；当 `action === "fetch"` 收到 `discord.com` / `discordapp.com` URL 时零联网直接拒绝（`NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED`），指引玩家本人使用已在对应社区服内的 Discord 账号下载原文件发回。
2. **在 `st.card.preflight`（`card-preflight.ts` + `vanilla-control-plane.ts`）下沉五维毫秒级静态排雷体检**：
   - 补齐 `MagVarUpdate` 依赖检测与整类防误报边界：显式 `data.extensions.MagVarUpdate` / `mvu_settings` 或 `registerMvuSchema` / `[InitVar]` / `[mvu_update]` / `mvu_plot` / `Mvu.` / `_.set(`+`stat_data` 协议必报 `third-party/MagVarUpdate`（附 `repoUrl: "https://github.com/MagicalAstrogy/MagVarUpdate"` 并透传至 `missing` 与 `suggestedActions`）；若仅含 `<UpdateVariable>` 且内嵌启用的 `data.extensions.tavern_helper` 脚本源码已自包含 `UpdateVariable` 离线解析逻辑（无外部 `MagVarUpdate`/`registerMvuSchema`/`mvu_settings` 依赖），则由预装 `JS-Slash-Runner` 自驱、不误报 `MagVarUpdate` 缺失（同时保持 `petalsSyncHints.switchToPlaintextAndOutputStructure` 在花瓣激活态下仍为 `true`）；被动非插件元数据键（`nora_curated`、`SPreset`、`character_Popup`、`extra_Metadata`）纳入 `STANDARD_EXTENSION_KEYS` 避免误报缺失第三方扩展；
   - 新增 `fileSizeBytes` 与 `largeCardMemoryRisk`（`>= 20 MiB` 置 `true`）；
   - 新增 `contextLoad`：仅累计常驻五字段（`description` / `personality` / `scenario` / `system_prompt` / `post_history_instructions`）与启用且常驻蓝灯（`enabled !== false && disable !== true && constant === true`）的世界书条目字数，严格排除绿灯关键词与禁用条目，按 `<10000` / `10000..19999` / `20000..34999` / `>=35000` 划分四档（`light` / `moderate` / `heavy_20k_to_35k` / `extreme_35k_plus`）；
   - 新增 `packageHealthWarnings`：`dirty_acu_test_save`（检出 `TavernDB-ACU-*` 条目计数）、三条件严格联判 `empty_cloud_shell`（有效世界书 `=== 0` 且常驻五字段 `<300` 字且开场/正则/脚本含外部 `https://` `<script src>` / `<iframe src>` / 远程前端加载器，保证常规无世界书纯文字 1v1 卡零误报）与 `non_standard_client_bundle`（检出 `CicaTavern` 等非标魔改客户端强绑定）；
   - 新增实时 `petalsSyncHints`：仅当当前酒馆激活 `AP · Petals Preset` 时，按卡片 `<UpdateVariable>` 特征与自定义状态栏 HUD 特征结合当前花瓣 `diff` 计算 `switchToPlaintextAndOutputStructure` 与 `suggestMutePetalsStatusBar`；未激活花瓣预设时两项恒为 `false`。
3. **全仓对客隐晦社区口径收口与核验 `discordUrl` 精确白名单豁免**：
   - 净化全部面向玩家的百科（`nora/st-kb/*.md`）、技能（`nora/skills/**/SKILL.md`）与精选目录数据（`nora-mcp/data/nora-catalog.json`），通过自动化门禁确保零直白社区全名残留；
   - 保留 `nora-st-wiki` 与 `curated-catalog.ts` 的输入侧同义词/前缀词归一化，确保玩家输入常见简称仍第 1 名准确召回对应百科小节与严选条目；
   - 在 `nora/skills/creative/tavern/SKILL.md`（frontmatter `description` 保持 `<= 60` 字不变）与 `nora/st-kb/19-nora-cloud-and-play.md` 中固化受众分流（无卡新人首轮仍走现写故事破冰，严禁首轮甩私密服链接）、防垫话/正文中镜像复读低调社区名（即便玩家主动提及，工具调用前垫话与正式回复均顺势以隐晦圈内称呼接话）、未收录中文卡/IP 诚实三步接球（`no_match` / `exactTitleOrAliasMatch: false` 时坦诚未收进实测清单、严禁编评或盲搜英文 `chub`、引导发原文件走 `st.card.preflight` 现场体检）与已核验 `discordUrl` 精确白名单豁免（仅允许原样输出当轮 `curated_cn` 工具返回的 `discordUrl`，继续严禁编造第三方网址或邀请码）。

## 备选方案

1. **将中文精选目录塞入 `nora/st-kb/*.md` 复用 `st_wiki_search`**：94 张卡片的剧情、题材与 NSFW 词汇会严重污染酒馆操作排障 BM25 检索，且纯文本检索无法执行 `recommendable` 代码层硬隔离、实时 `MagVarUpdate` 状态联查与结构化 `cautionMatches` 劝退。
2. **新增独立 Hermes Python 插件承载中文找卡**：会增加常驻工具数量与安装/升级/回滚受管目标，且 Python 插件无法共享 `st-mcp` 已建立的 ST 扩展状态与设置读取通道。
3. **仅按“0 世界书”判定云端空壳卡**：会大面积误伤无世界书但具备完整 `description`/`personality` 的常规 1v1 纯文字角色卡，因此必须采用「0 世界书 + 常驻人设 `<300` 字 + 外链前端脚本/iframe 加载器」三条件严格联判。

## 后果

- **收益**：在 `st-mcp` 精确 55 工具与 4 个扁平技能零膨胀的前提下，补齐了中文玩家 `<5ms` 离线零联网寻卡排雷雷达与导卡前五维静态体检能力，避免误推不兼容高赞包与漏报 `MagVarUpdate`/脏存档/超重蓝灯/花瓣通道冲突；全仓对客文本 100% 遵守低调社区口径且不损输入检索召回率。
- **代价与约束**：`nora-mcp/data/nora-catalog.json` 随 `nora-mcp` 模块打包分发，需保持只读脱敏、零直白名且定期离线更新；免登录一键直玩开源中文卡池归属后续里程碑独立推进。
- **验证方式**：`npm --prefix nora-mcp test`、`node --test tests/core/nora-vanilla-st-skill.test.mjs`、`node tooling/run.mjs python3 -m unittest tests/deployment/test_nora_st_wiki.py`、`node --test tests/core/docs.test.mjs` 与合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
