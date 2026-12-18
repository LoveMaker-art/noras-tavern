# ADR 0018: 基于零依赖小节级加权 BM25 插件的 SillyTavern 1.19.1 Wiki 自动检索与 AGENTS.md 零文件名解耦

日期：2026-12-18
状态：Accepted

## 背景

将 SillyTavern `1.19.1` 知识库（`nora/skills/creative/tavern/references/st-kb/`）按物理子系统拆分为 **18 篇「一独立功能模块一专篇」（`01-ui.md`～`18-extensions.md`）+ `README.md`** 后，直接把 18 篇 Wiki 与 5 份行动参考的死文件名路由表写进受管 `nora/AGENTS.md` 让模型凭摘要调 `skill_view` 整篇读取，暴露出三类结构性缺陷：

1. **高耦合与预算挤压**：每增删改一篇知识库文件都要同步手改多处目录，且将 `nora/AGENTS.md` 推至 `2,595` 字符，突破 `<= 2,200` 字符的静态常驻瘦身预算；
2. **盲猜文件名易翻错篇且难覆盖跨篇联动**：仅凭 4 字摘要盲猜极易选错专篇（例如“查看刚才发给 AI 的完整提示词”实际位于 `03-chat.md` 消息 `... → 提示词` 小节，而非 `08-presets.md`；世界书 `{{outlet}}` 锚点插入预设同时横跨 `10-world-info.md` 与 `08-presets.md`）；
3. **整篇读取浪费上下文**：玩家只问一个二级开关或报错按钮却要吞入 `3,000～7,500` 字整篇 Markdown，拉长首轮推理耗时并挤占对话上下文。

同时，云端宿主维持 **2C2G 轻量内存约束**，且大模型系统提示词高度依赖前缀缓存命中率，不能引入重型向量模型或每轮变动的动态规则注入。

## 决策

以「**18 篇正交 Markdown 真源数据源 + 零依赖受管小节检索插件 `nora-st-wiki`（`st_wiki_search`）+ `nora/AGENTS.md` 零文件名一句准则**」替代硬编码人肉路由表：

1. **零外部依赖小节级加权 BM25 插件（`nora/plugins/nora-st-wiki/{plugin.yaml,__init__.py}`）**：
   - **首轮常驻直接暴露**：`register(ctx)` 调用 `ctx.register_tool(name="st_wiki_search", toolset="project", ...)`。利用 Hermes `tools/tool_search.py` 对 `toolset="project"`（位于 `_DIRECT_SURFACE_TOOLSETS` 且不在 `MANAGED_DISABLED_TOOLSETS` 中）判定 `is_deferrable_tool_name() == False` 的原生机制，`st_wiki_search` 在首轮即直接暴露给模型，无需先绕 `tool_search` 二次唤醒；
   - **动态扫描与热刷新**：目录解析按 `NORA_ST_WIKI_DIR` → `session_info["hermes_home"]`／`HERMES_HOME` 下 `skills/creative/tavern/references/st-kb` → 插件相对路径回退 → `~/.hermes/...` 依次定位；按目录下 `*.md` 的 `(name, mtime_ns, size)` 指纹做内存索引缓存，文件新增、修改或重命名自动重建索引，零写盘、未来增删 Wiki 文件免改代码与提示词；
   - **标题树自动切块与加权 BM25**：自动按 `# / ## / ###` 标题树将 `st-kb/*.md`（除 `README.md` 总表外）切分为带父级面包屑与 `references/st-kb/<file>.md` 来源路径的知识小节卡片；采用中英文双轨切词（中文双字/三字 n-gram 与查询虚词切分；英文、Font Awesome 图标名、脱壳宏名、斜杠命令与 `st.*` 工具名精确词项）+ 三级字段权重 BM25（标题与面包屑 `3.0x`、加粗界面按钮与行内代码/宏/斜杠词 `2.5x`、普通正文 `1.0x`）+ 玩家俗称同义词表自动扩展（覆盖马甲/防串戏、蓝绿灯/包含组、重抽、状态栏/MVU、清垃圾/数据女仆、折叠思考、幽灵消息、检查点/分支、破限/预设、查看完整提示词等常见说法）；
   - **多子查询聚合与宽泛保底**：支持单查 `query`、并行多子查询 `queries`（最多 3 条，轮询聚合以一次聚齐跨模块关联小节）与 `top_k`（默认 `3`，范围 `1..5`）；当查询为空、命中宽泛入门总览模式或最高置信度低于阈值时，稳定回退返回 `01-ui.md` 顶栏/底栏总览小节 + `README.md` 模块总目录，绝不返回空结果；总输出硬限 `<= 4,500` 字符。
2. **`nora/AGENTS.md` 零文件名解耦与去工程自嗨口号**：
   - 从 `nora/AGENTS.md` 彻底删除全部 `01-ui.md`～`18-extensions.md` 与 5 份行动参考的死文件名枚举，收敛回 `<= 30` 行、`<= 2,200` 字符静态常驻文本，100% 保持系统提示词前缀缓存友好；
   - 在 `## 技能分工` 明确要求：纯闲聊不加载技能；自带旧印象与 ST `1.19.1` 中文界面不符，凡答酒馆界面位置、设置功能、玩法或排障必先调 `st_wiki_search` 检索权威小节（复合问题可用 `queries`），不准凭印象猜按钮；需代操作或标准流程再用 `skill_view` 按需加载；同步更新 `nora/skills/creative/tavern/SKILL.md`（优先调 `st_wiki_search`，保留 18 篇导航表防孤儿文件）；
   - 在 `nora/AGENTS.md` 与 `tavern/SKILL.md` 的自然玩家语言规范中明确禁止向玩家使用“零魔改”等开发者内部工程口号（工程内部仍严守零魔改上游 ST 源码红线）。
3. **部署、上下文收敛、回滚与发布打包闭环**：
   - `deployment/shared/hermes_context_hygiene.py` 将 `nora-st-wiki` 纳入 `MANAGED_PLUGINS` 幂等写入 `plugins.enabled`（与 `nora-voice-echo` 各自独立尊重 `plugins.disabled`）；
   - `deployment/install/first_install.py` 与 `deployment/update/update.py` 接入 `ops/plugins/nora-st-wiki` 的校验、首装与增量替换（旧合成最小发布包测试夹具未创建该目录时安全跳过、局部残缺时严格抛错）；`deployment/update/recovery.py` 登记 `plugin-nora-st-wiki` 回滚目标；
   - `tooling/release/release-source.mjs` 在 `NORA_SYSTEM_REQUIRED_FILES` 与选单中强制收录 `ops/plugins/nora-st-wiki/{plugin.yaml,__init__.py}`，确保真实构建发行包 100% 必含该插件。

## 备选方案

1. **在 `nora/AGENTS.md` 维护 23 份文件的硬编码目录表走 `skill_view` 整篇盲读**：
   - 未采用原因：紧耦合难维护、挤爆 `<= 2,200` 字符瘦身预算、靠 4 字摘要易猜错专篇，且单次读取整篇浪费上下文 Token。
2. **引入本地 Embedding 向量模型或外部向量库（如 SQLite-VSS / Chroma）**：
   - 未采用原因：超出 2C2G 容器内存与冷启动预算，引入重依赖；对 SillyTavern 精确中文界面译名、Font Awesome 图标、`{{macro}}`、`/slash` 命令及 `st.*` 工具名等精确词项，标题/加粗加权 BM25 的精度与可解释性均优于通用语义向量。
3. **通过 Hermes `pre_llm_call` 钩子对用户消息做关键词正则硬注入**：
   - 未采用原因：难以处理多轮代词指代与跨模块复杂提问，且每轮动态改写系统提示词会直接破坏大模型前缀缓存。

## 后果

- **收益**：单次小节检索 `<10ms`、纯 Python 标准库零外部依赖零写盘、`nora/AGENTS.md` 收敛回 `<= 30` 行 / `<= 2,200` 字符且增删改 `st-kb/*.md` 零提示词维护；深层二级按钮、俗称黑话与跨模块联动查询均可在 Top 3 精准命中。
- **代价与风险**：依赖 Hermes `toolset="project"` 的首轮直出判定及插件注册 API；若后续玩家高频使用新的社区黑话，需增量补充 `nora/plugins/nora-st-wiki/__init__.py` 中的 `_SYNONYM_RULES`。
- **验证方式**：
  - `node tooling/run.mjs python -B -m unittest tests.deployment.test_nora_st_wiki tests.deployment.test_hermes_context_hygiene tests.deployment.test_nora_voice_echo`（验证工具注册、标题树切块、`mtime_ns` 热刷新、20+ 组真实玩家查询基准、宽泛回退及部署/打包全链路）；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs tests/core/docs.test.mjs`（验证 18 篇 Tarball 真源对账、`nora/AGENTS.md` 零文件名与预算红线、禁对玩家说“零魔改”及全仓文档 0 断链）。
- **重新决策触发条件**：若未来上游 Hermes 原生内置针对技能 `references/` 的小节级检索工具，或调整 `toolset="project"` 的首轮暴露策略，可评估迁移或追加新 ADR。
