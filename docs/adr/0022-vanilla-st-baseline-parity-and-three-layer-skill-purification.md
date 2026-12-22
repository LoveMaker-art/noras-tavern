# ADR 0022: 原版 ST 1.19.1 出厂底座全量对齐、st-mcp 12 域源码对账与三层技能彻底去补丁

日期：2026-12-22
状态：Accepted

## 背景

在 `v3.0.0-beta.18` 真实空白实例盲测（`clawchat-blindtest4-1797869625`）与上游官方 SillyTavern `1.19.1` 源码逐域对账中，暴露出三类跨层结构性债务：

1. **出厂底座漏拷 14 类官方默认资产且初始 `settings.json` 缺默认提示词积木**：`vanilla-st-manifest.json` 启用 `skipContentCheck: true` 以跳过英文示例角色卡与世界书，但 `vanilla_st_template.py::seed_default_assets()` 仅手写了背景图与默认头像拷贝，遗漏了上游 `default/content/index.json` 中除演示卡/世界书外的 16 类共 165 个官方出厂文件（含 8 类 127 个内置预设、`OpenAI Settings/Default.json`、`reasoning/DeepSeek.json`、5 套内置主题、`QuickReplies/Default.json`、`movingUI/Default.json`、2 个 Comfy 工作流以及 `<dataRoot>/_errors/*.html` 与 `<dataRoot>/_css/user.css`）；同时 `vanilla-st-settings.template.json` 的 `oai_settings` 仅含 10 个采样键，缺失上游默认 12 块 `prompts`、`prompt_order`、`bias_presets` 与 `background` 默认值。
2. **`st-mcp` 12 域工具与上游 ST `1.19.1` 源码存在 8 类持久化/水合失配且被假夹具单测掩盖**：空白实例只读列表隐藏当前生效值（`activeSettings`/`activePresetsByApi`/`activePersona`/`__transparent.png`/39 项主题键/正则白名单），新建预设与主题未水合底板导致写出 `promptCount: 0` 空壳，子预设缺失内部必填 `name` 与激活键错写，`st.quick_reply.manage(bind_character)` 误写前端临时键 `charConfig` 而非持久化键 `quickReplyV2.characterConfigs`，多类聊天/群聊/书签/附件工具未统一走 `resolveCharacterAvatar` 补齐 `.png`，角色/世界书改名未级联更新关联引用，导出产物落 `stateRoot/exports/` 被导入白名单拦截，连接档切换漏同步绑定预设，合法枚举键 `vertexai_auth_mode` 被敏感词误拦，且 `st.card.create` 缺少一步绑定专属玩家马甲参数。
3. **`nora/` 技能层残留预百科时代的对话台词剧本、手抄网页分步教程与已退役 `1.x`/`2.0` 文档**：`st_wiki_search`（[ADR 0018](0018-section-level-bm25-st-wiki-search-plugin.md)）落地后，动作技能仍残留大量 `示范：“……”`/`例：“……”` 台词剧本与手抄按钮步骤（甚至出现将 `请求思维链` 误抄为 `请求模型推理` 的漂移），劫持 `SOUL.md` 语感；`nora-cardforge` 前后台 `delegate_task` 边界未物理切分，前台预写数千字大纲并提前承诺未落盘细节；且 `nora-cardforge/references/`、`agents/openai.yaml`、孤儿 `starter-stories.md`、`nora-model-config`、`nora-updater`、`tavern-ops` 与 `HOOK.yaml` 仍残留 `1.x` NT 世界卡默认规范与旧版 `2.0`/双入口文案。

## 决策

延续并补强 [ADR 0015](0015-retire-modded-tavern-and-streamline-v3-release.md)、[ADR 0018](0018-section-level-bm25-st-wiki-search-plugin.md)、[ADR 0019](0019-atomic-st-card-authoring-and-worldbook-binding.md) 与 [ADR 0021](0021-background-heavy-delegation-and-typed-st-settings.md)，按三阶段完成架构清底：

1. **以锁定上游 `default/content/index.json` 为唯一真源幂等补种全部非演示出厂资产（`US-001`）**：
   - 保持 `skipContentCheck: true` 的离线确定性启动；在 `deployment/install/vanilla_st_template.py` 中补齐 `STANDARD_USER_DIRECTORIES`，将 `seed_default_assets()` 升级为直接解析 `st_source_dir/default/content/index.json`，仅排除 `{"character", "sprites", "world", "settings"}` 4 类，100% 幂等原子补种其余 16 类 165 个官方内置文件至对应用户目录及 `<dataRoot>/_errors`、`<dataRoot>/_css`（拒绝软链与路径逃逸，既有用户文件 100% 零覆写，支持老 3.0 实例增量自愈）；
   - 在 `deployment/install/templates/vanilla-st-settings.template.json` 补全上游 `oai_settings` 默认 12 块 `prompts`、`prompt_order`、辅助格式提示词、`bias_presets`（含 `Default (none)` 与 `Anti-bond`）及 `background` 初始值，完整保留 32768 上下文、4096 `max_tokens`、`Nora Mobile Comfort` 主题与 `autoConnect: false`。
2. **`st-mcp` 12 域与上游 ST `1.19.1` 源码 1:1 对账并建立真空白出厂环境端到端门禁（`US-002`、`US-003`、`US-005`）**：
   - 只读透明水合：`st.preset.list` 返回 `activeSettings` + 8 类 `activePresetsByApi`；`st.user_persona.list` 返回 `activePersona`；`st.background.list` 空状态水合 `__transparent.png` + `fitting: "classic"`；`POWER_USER_APPEARANCE_WHITELIST` 对齐全 39 项合法主题键且 `st.theme.manage` 新增只读 `action: "get"`；`st.advanced_ui.manage(get)` 返回 `availableMovingUiPresets` 与 `"Anti-bond"`；`st.regex.registry` 返回白名单摘要并支持 `scope: "preset"`；
   - 写入持久化对账：`st.preset.save` 新建预设无损克隆当前生效/官方默认完整底板并返回 `activeSummary`，自动写入 `instruct`/`context`/`sysprompt`/`reasoning` 内部必填 `name`，兼容 `100000`/`100001` 增量合并 `promptOrder` 并自动追加新 `prompts` 块，修复 `sysprompt`/`reasoning`（写 `name`）与 `instruct`（置 `enabled: true`）激活键；精确豁免合法枚举键 `vertexai_auth_mode`，为全 8 类 `apiId` 放行 `extensions` 并补齐 `kobold.seed`；`st.theme.manage(save)` 水合完整主题底板；`st.quick_reply.manage` 绑卡修正为写持久化键 `quickReplyV2.characterConfigs` 并清理旧临时脏键 `charConfig`；全聊天/书签/作者注释/群聊/数据库/总结工具统一接入 `resolveCharacterAvatar`；角色与世界书 `rename` 级联迁移全部关联引用；角色/聊天导出优先落 `uploadRoot/exports/` 形成可再次预检/导入闭环；连接档切换同步应用绑定预设；
   - 一步制卡专属马甲：`st.card.create` 新增可选 `userPersona: { name, description? }`，建卡入库同步创建/更新锁卡专属马甲（`connections: [{ type: "character", id: avatar }]`、`setDefault: false`），回执返回 `userPersonaBound`；
   - 真环境集成门禁：在 `nora-mcp/tests/integration/vanilla-st-blank-baseline.test.mjs` 新增零假夹具集成测试，直接调用 `vanilla_st_template.py` 从锁定 `.cache/vanilla-st/nora-vanilla-st-1.19.1.tar.gz` 初始化空白目录并启动真实 ST `1.19.1` 进程端到端实跑验收。
3. **`nora/` 回归三层正交架构、物理切分 `<= 400` 字前后台派单并清场 `1.x`/`2.0` 遗留（`US-003`、`US-004`）**：
   - 保持 `nora/SOUL.md`、`nora/greeting.md`、`nora/plugins/nora-voice-echo/` 与 `st-kb/` 19 份纯百科零破坏性改动；
   - 彻底剥离 `nora/AGENTS.md`（`<= 30` 行 / `<= 2,200` 字 / 零 `st-kb` 文件名）、`tavern/SKILL.md` 及动作参考文件中的 `示范：“……”`/`例：“……”` 台词剧本与手抄网页按钮分步教程，将全部 ST `1.19.1` 界面操作坐标唯一收口至 `st_wiki_search` + `references/st-kb/`，统一全仓首次提及 Milo 的入口定语；
   - 在 `nora-cardforge/{SKILL.md,references/sillytavern-authoring.md}` 与 `card-finder-and-import.md` 物理切分【前台派单边界】（传给 `delegate_task` 的 brief 严控 `<= 400` 字，严禁前台预写分字段大纲或提前承诺未落盘细节）与【后台子任务执行细则】；删除孤儿 `nora-cardforge/references/starter-stories.md`，将 `agents/openai.yaml` 及 `nora-cardforge/references/*.md` 统一收敛为原版 ST V2/V3 唯一默认主规范（`1.x` NT 仅隔离于 `legacy-nt-authoring.md`），修正 `nora-model-config/SKILL.md` 为 `deepseek-chat`，统一 `nora-updater`/`tavern-ops`/`HOOK.yaml` 的 `3.0` 与单一 `SillyTavern` 入口口径。

## 备选方案

1. **关闭 `skipContentCheck` 改由预写 `content.log` 屏蔽英文示例卡**：
   - 未采用原因：依赖 ST 运行期启动扫描与日志文件格式，在离线容器首启时会增加额外启动 I/O 与不确定日志副作用；由 `vanilla_st_template.py` 直接解析 `default/content/index.json` 原子补种更确定且可对存量实例幂等自愈。
2. **继续在 `tavern/SKILL.md` 与动作参考保留精简版手抄 UI 坐标**：
   - 未采用原因：同一份 UI 坐标同时存在于动作参考与 `st-kb/` 必然产生双写漂移（已实际引发把 `请求思维链` 抄错为 `请求模型推理` 及劫持 `SOUL.md` 强背 5 步说明书），违背三层正交原则。

## 后果

- **收益**：全新与升级后的 3.0 实例开箱即与原版 ST `1.19.1` 官方内置资产与提示词基线 100% 对齐；`st-mcp` 全部 12 域工具由真实 ST `1.19.1` 空白出厂集成门禁兜底，终结假夹具掩盖真实失配的问题；`nora/` 三层职责彻底正交，前台异步派单减重至 `<= 400` 字，一步建卡可原子绑定锁卡专属玩家马甲。
- **代价与风险**：当未来升级锁定上游 SillyTavern 版本时，`default/content/index.json` 类别映射、`st-mcp` 对账单测与 `vanilla-st-blank-baseline.test.mjs` 需随新版本 Tarball 同步校验（已由锁定 Tarball 自动化单测与集成门禁直接保障）。
- **验证方式**：
  - `node tooling/checks/verify-core.mjs`（验证 `tests/deployment/test_vanilla_st_template.py` 对锁定 ST `1.19.1` 16 类 165 个官方文件与增量零覆写对账）；
  - `npm --prefix nora-mcp run build && npm --prefix nora-mcp test && npm --prefix nora-mcp run test:integration`（覆盖 `st-baseline-parity.test.mjs` 与真实 ST `1.19.1` 空白基线集成门禁 `vanilla-st-blank-baseline.test.mjs`）；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs && npm test && node --test .githooks/tests/staged.test.mjs` 与 `node tooling/checks/core-source-gate.mjs`（覆盖三层技能正交门禁、`nora-cardforge` 测试与全仓合前门禁）。
- **重新决策触发条件**：若未来上游 SillyTavern 重构 `default/content/index.json` 目录结构、变更 `quickReplyV2.characterConfigs` 持久化结构，或引入新的预设/主题存储引擎时，需同步演进补种映射与 `st-mcp` 契约对账层。
