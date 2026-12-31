# ADR 0030: 诺拉自有双分区 Frontmatter+Markdown 动态知识库、无 query 防呆渐进选品（`st_kb_catalog`）与 `st-mcp` 控制面净化归位

日期：2026-12-31
状态：Accepted（取代 [ADR 0029](0029-curated-chinese-card-radar-and-deep-card-preflight.md) §1 的 `st.card.public(source="curated_cn")` 单体 JSON 关键词打分方案；100% 保留 [ADR 0029](0029-curated-chinese-card-radar-and-deep-card-preflight.md) §2 `st.card.preflight` 五维深度静态体检、Discord URL 零联网拒抓与 §3 全仓对客隐晦社区口径；维持 `st-mcp` 精确 55 工具、4 个平铺技能与 `nora/AGENTS.md` 15 行 `<=1,500B` 不变）

## 背景

[ADR 0029](0029-curated-chinese-card-radar-and-deep-card-preflight.md) 上线后，真实玩卡场景迅速暴露出两类结构性摩擦：

1. **领域归属错位与自由文本关键词匹配缺陷**：将中文角色卡与预设品鉴数据做成 `500KB` 单体 `nora-mcp/data/nora-catalog.json` 并寄居于 `st-mcp` 的海外公开卡工具 `st.card.public(source="curated_cn")` 下，依赖手工停用词表、`2-gram` 切词与 `45%` 特征覆盖率做自然语言关键词打分。实测中，口语泛问（如“有什么好用的社区预设”“清水全年龄古风卡”“免装插件开箱直玩的卡”）容易被停用词或覆盖率门禁误伤返回 `0` 命中，无中文前缀的简称（如 `"pjsk"`）误路由至英文 Chub，审美体感类诉求（如“安静治愈不怎么说话的小品”）更是关键词词频的先天盲区。与此同时，角色卡、社区预设与扩展插件的评测沉淀属于诺拉自身的**领域知识库**，而非对 SillyTavern 运行时实例的 MCP 控制面操作。
2. **静态写死阻碍知识库演进**：单体 1.5 万行 JSON 搭配连续整数排序键与写死条数/篇数的测试快照，使每次增删单篇百科或单张品鉴作品都需修改代码或重排编号；同时 `nora/plugins/nora-st-wiki/__init__.py` 内部硬编码了 40+ 组业务特征同义词表 `_SYNONYM_RULES`，新增 `.md` 百科专篇无法做到纯文件即插即用。

## 决策

坚持**零增加 `st-mcp` 工具数（精确保持 55 工具）、零引入第三方 Python 依赖（纯 Python 3.11+ 标准库）、零远程 CDN 热更网络层、零托管第三方原卡/预设二进制或世界书原文、零修改官方 SillyTavern `1.20.1` 源码**，将知识库与控制面彻底归位：

1. **双分区 Content-as-Code 动态知识库（`nora/st-kb/`）**：
   - **操作排障百科分区（`nora/st-kb/*.md`）**：为全部操作专篇补齐顶部扁平 YAML Frontmatter（`id`、`title`、`summary`、`keywords`），将原 Python `_SYNONYM_RULES` 中的业务特征/界面口语同义词全部下沉至各自专篇头部，Python 代码层彻底拔除硬编码业务词表大表（仅保留 1 条输入侧查询词社区代称的无外泄脱敏归一化）。`st_wiki_search` 按 `(relpath, mtime_ns, size)` 动态扫描 `st-kb/*.md`（严格排除 `README.md` 且绝不递归混入 `st-kb/catalog/`），动态生成 L0 目录、不锁死篇数；同步将主流社区记忆/变量插件与 `诺拉剧情账本` 分层协同、复杂卡包共性暗雷与答题制社区服未进服表现、模块化社区预设选项框双关与旧破限积木辨析沉淀入 `08`/`11`/`18`/`19` 专篇。
   - **多品类品鉴图鉴分区（`nora/st-kb/catalog/`）**：以 `taxonomy.yaml` 动态声明品类（`cards/`、`presets/`、`plugins/`）、兼容档与 `D01..D10 × focuses` 分类树，每个作品独立为一个脱敏 `YAML Frontmatter + Markdown` 文件（零小数点评分/内部档位代号、零直白低调社区名、零原卡二进制）。全树经既有 `nora/st-kb/ -> ops/st-kb/` 映射随 `operations` 发布模块交付并由 `install_st_kb` / `prepare_st_kb_swap` / `recovery.py` 事务托管，**新增/修改/删除知识 = 增/改/删 `.md` 文件**。
2. **参数级防呆与大模型原生 L0→L1→L2 渐进选品（`st_kb_catalog`）**：
   - 在 `nora/plugins/nora-st-wiki/__init__.py` 以纯标准库实现安全 YAML 子集与 Frontmatter 解析器及按 `(relpath, mtime_ns, size)` 目录指纹热刷新，注册第 2 个 `toolset="project"` 首轮直出工具 `st_kb_catalog`。
   - **物理不设 `query` 参数（Poka-yoke）**：仅暴露 `mode`（`"overview" | "browse" | "lookup" | "detail"`）、正交受控过滤轴（`kind`、`contentRating`、`origin`、`domain`、`focus`、`compat`、`sort`）、点名身份参数 `nameOrIp`、详情 `ids`（上限 5）与分页 `offset`/`limit`。
   - **`overview`（L0，`<= 3,500` 字）**：实时返回当前过滤条件下各品类与 `D01..D10 × focuses` 的可推荐计数分布。
   - **`browse`（L1，`<= 9,000` 字，硬锁 `recommendable === true` 且 `lifecycleStatus !== "archived"`）**：100% 确定性分面交集过滤（支持 `taxonomy.yaml` 别名归一，零关键词打分）；命中 `<= 5` 条一步自动内联 L2 详情与核验链接；`6..50` 条输出紧凑单行目录（不提前暴露链接，引导诺拉主模型按语义体感挑 2~3 项再调 `detail`）；`> 50` 条分页并附二级 `focus` 分布计数引导下钻。
   - **`lookup`（`nameOrIp`）**：仅匹配作品身份字段（`id`/`name`/`aliases`/`ipSource`/`creator`），同时覆盖推荐池、排雷池与归档池——命中分类/题材词返回 `taxonomy_redirect_hint` 指引改调 `browse`；命中推荐项返回 `exact_match`；命中 `recommendable === false` 排雷项返回 `caution_match` 温和劝退；未收录确定性返回 `not_in_curated_catalog`（0 伪命中）指引坦诚交底并邀发原文件走 `st.card.preflight` 现场体检。
   - **`detail`（L2）**：返回完整 Markdown 品鉴正文、`reviewedVersion`、已核验 `discordUrl`/`repoUrl`/`communityHint`，并锚定 `$HERMES_HOME/nora-instance.json` 只读本地检测 `<dataRoot>/default-user/extensions/third-party/MagVarUpdate/manifest.json` 与 `settings.json` `disabledExtensions`（`<1ms` 零联网、拒软链，不可读静默返回 `mvuReadyOnInstance: null`）。
3. **`st-mcp` 控制面净化归位与契约门禁去死数字**：
   - 物理删除 `nora-mcp/src/st/curated-catalog.ts`、`nora-mcp/data/nora-catalog.json`（及 `nora-mcp/data/`）与 `nora-mcp/tests/st-curated-cn-catalog.test.mjs`；从 `nora-mcp/package.json` `"files"` 移除 `"data"`，在 `tooling/release/release-source.mjs` 彻底移除 `nora-mcp/data/nora-catalog.json` 特例白名单，恢复 `parts.includes('data')` 严格禁令。
   - 还原 `st.card.public` 为纯粹的海外免登录公开卡站（Chub）检索与直链暂存预检工具（移除 `source`/`kind`/`domain`/`origin`/`compatTier` 参数，保留首句 `<= 80` 字与对 `discord.com`/`discordapp.com` URL `fetch` 的零联网拒抓 `NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED`），100% 保持 `st.card.preflight` 五维深度静态体检与精确 55 工具不变。
   - 更新 `nora/skills/creative/tavern/SKILL.md` §3 对齐 `st_kb_catalog` 四态渐进选品/排雷/未收录诚实转 `st.card.preflight` 闭环与已核验 `discordUrl`/`repoUrl` 白名单；升级 `tests/core/nora-vanilla-st-skill.test.mjs` 废除写死篇数/条目数的死快照断言，改为动态校验全树 Frontmatter 合法性、发布模块归属与全盘零直白社区名/零评分代号。

## 备选方案

1. **继续在 `curated-catalog.ts` 中叠停用词表与启发式路由规则**：属于典型的“关键词搜索打补丁”，无法解决审美体感问句与跨语言简称误路由，且持续污染 `st-mcp` 控制面边界与打包安全禁令，明确放弃。
2. **引入远程 CDN 热更层（`noratavern.com/kb` + `manifest.json` + `ETag`）**：引入额外远端可用性状态与排障面，与当前随核心版本统一验收发布的节奏不匹配，明确不做。
3. **在 `st_wiki_search` 同一工具上叠加分面过滤参数**：只要 Schema 仍存在自由文本 `query` 字段，大模型仍容易把口语选品句塞进 `query`，违背参数级防呆原则，故独立为无 `query` 的 `st_kb_catalog`。

## 后果

- **收益**：彻底消除口语选卡/选预设/查插件兼容性时的关键词误伤与 0 命中，把语义理解完全交还诺拉主模型；知识库实现纯 `.md` 单文件动态增删与热刷新，维护体验与 Git diff 清晰度显著提升；`st-mcp` 回归纯粹的 SillyTavern `1.20.1` 运行时控制面且恢复严格的 `data/` 打包禁令。
- **代价与约束**：`nora-st-wiki` 需维护纯 Python 标准库的轻量 YAML 子集解析器（覆盖扁平 Frontmatter、行内数组、多行列表与 `taxonomy.yaml` 缩进嵌套结构），且需通过单测持续守住 `st_wiki_search` 与 `st_kb_catalog` 双分区索引严格隔离与零第三方依赖约束。
- **验证方式**：`node tooling/run.mjs python3 -m unittest tests/deployment/test_nora_st_wiki.py`、`npm --prefix nora-mcp run build && npm --prefix nora-mcp test`、`node --test tests/core/nora-vanilla-st-skill.test.mjs tests/core/docs.test.mjs` 与合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`，并在测试机完成真实 ClawChat 零引导盲测签收。
