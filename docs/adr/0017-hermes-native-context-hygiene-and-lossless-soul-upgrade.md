# ADR 0017: Hermes 原生上下文瘦身、动态语感回声与无损人格升级

日期：2026-12-17
状态：Accepted

## 背景

Nora 运行在通用上游 **Hermes Agent** 之上。随着 Hermes 默认能力不断扩充，面向通用软件工程与桌面自动化的系统提示词、工具集和数十个内置技能会随每轮对话注入上下文，带来三类直接问题：
1. **上下文噪声与角色扮演漂移**：编程纪律提示、代码执行／桌面控制工具集与 50+ 个无关内置技能稀释诺拉的陪伴语感，还容易触发「用技能创建新技能」或碰撞旧内置技能 `model-provider-config`；
2. **长对话口吻衰减与硬编码冲突**：仅靠首屏 `SOUL.md` 在长上下文下易出现语感回退，若在规则中写死角色名“诺拉”又会破坏用户自定义伙伴人设；
3. **官方默认稿迭代与用户自定义保护矛盾**：官方优化 7 段 `SOUL.md` 或三语 `greeting.md` 时，直接覆盖会毁掉老用户的个性化修改，完全不更新又会让从未改过默认稿的老实例永久滞留旧版提示。

## 决策

不 Fork 上游 Hermes 源码，通过三项解耦、幂等且可回退的受管机制协同收敛运行上下文与人格资产：

1. **Hermes 原生配置幂等瘦身（`deployment/shared/hermes_context_hygiene.py`）**：
   - 在核心首装（`first_install.py`）与就地更新（`update.py`）期间调用 `apply_hermes_context_hygiene`，对 `HERMES_HOME/config.yaml` 执行幂等合并与 `0o600` 原子写（兼容 PyYAML 与 `ruamel.yaml`，无变更零写盘）；
   - 关闭 3 项编程代理纪律开关（`tool_use_enforcement: false`、`execution_guidance: false`、`task_completion_guidance: false`），保留 `parallel_tool_call_guidance: true`；
   - 向 `agent.disabled_toolsets` 增量去重加入 6 个纯编程／桌面自动化工具集（`code_execution`、`delegation`、`todo`、`kanban`、`desktop_ui`、`computer_use`），保留 `browser`/`web`/`vision`/`terminal`/`file`/`memory`/`skills`/`nora-mcp`；
   - 将 `skills.creation_nudge_interval` 置 `0`，并向 `skills.disabled` 增量去重加入精确 57 个无关内置技能（`MANAGED_DISABLED_SKILLS`，涵盖 Hermes 0.22+ 与 0.21.0 旧镜像内置技能，含碰撞名 `model-provider-config`），完整保留 Nora 6 技能、`nora-model-config`、ClawChat 3 技能、`pdf` 及用户自装技能；
   - 强制开启 `memory.user_profile_enabled: true`（支撑 `USER.md` 2,000 字符「玩卡口味」区块）；以 SQLite 只读 URI（`?mode=ro`）检查候选 `memory_store.db`：仅确认 `facts == 0` 或库不存在时将 `memory.provider` 置空关闭冗余 `holographic`，若 `facts > 0`、库不可读／为软链或用户使用自定义 provider 则 fail-safe 完整保留；
   - 向 `plugins.enabled` 注册 `nora-voice-echo`（若用户已在 `plugins.disabled` 显式禁用则严格尊重），并 100% 保留用户既有模型配置、密钥与第三方插件。
2. **零依赖动态语感回声插件（`nora/plugins/nora-voice-echo/`）**：
   - 作为受管零依赖 Hermes 插件通过 `register_system_prompt_section(position="after_memory", max_chars=200)` 注入 ≤120 字动态回声；
   - 运行时读取当前 `HERMES_HOME/SOUL.md` 动态抽取现役角色名（匹配中英文自称或标题，默认诺拉回声；自定义人设按实时角色名渲染；文件缺失或非 UTF-8 安全回退为「当前伙伴」）；
   - 仅锚定优先级（`事实、安全、工具纪律与用户明确要求 > 角色风格 > 历史旧口吻`）与结论前置节律，**严禁在插件中复制 `AGENTS.md` 业务规则**。
3. **基于规范化摘要白名单的无损 `SOUL.md`／`greeting.md` 升级与冷启动语言兜底（`deployment/shared/managed_context.py`、`nora/greeting.md`）**：
   - `prepare_soul` 与 `prepare_greeting` 对现有文件做换行规范化（LF + strip）后计算 SHA-256；
   - 仅当严格命中已知历史官方未改稿白名单（`LEGACY_SOUL_SHA256S` / `LEGACY_GREETING_SHA256S` 及 `LEGACY_GREETING`）或上游 Hermes `DEFAULT_SOUL_MD` 时，无损升级至最新官方模板（`SOUL.md` 升级前以 `0o600` 备份为 `SOUL.md.bak`）；
   - `nora/greeting.md` 结合本轮末尾 `Reply in <Language>.` 与「ClawChat Agent Owner Metadata」的 `agent_owner_locale` 选择语种，仅当明确指定非中文语言时用英文，在网关冷启动未拉到 `owner.md` 导致 `agent_owner_locale` 缺失／为空且无非中文指令时一律默认简体中文，并禁止追加额外说明、`/help` 命令提示或档案询问；
   - 用户只要修改哪怕 1 个字符即判定为 `preserve-custom`，原文件 100% 保持不动，新版官方模板写入旁侧参考文件（`SOUL.nora-tavern.example.md` / `greeting.nora-example.md`）供用户按需参考。

## 备选方案

1. **维护一套定制 Fork 的 Hermes Agent 运行时（DSH Fork）**：
   - 未采用原因：上游 Hermes 迭代迅速，长期维护 Fork 的同步与安全补丁成本极高，且破坏“核心更新不强行替换用户整个 Hermes 环境”的边界。
2. **将强语感规则重复塞入 `AGENTS.md` 或更新时强覆盖 `SOUL.md`**：
   - 未采用原因：撑爆 `nora/AGENTS.md` 瘦身预算（≤30 行 / ≤2,200 字符），且强制覆盖会直接破坏用户自定义人设。
3. **无条件关闭 `holographic` 记忆提供方**：
   - 未采用原因：可能导致已经通过旧默认配置积累了真实 `facts` 的用户历史记忆失联；按只读 SQLite `facts == 0` 条件收敛兼顾净省上下文与零数据丢失。

## 后果

- **收益**：无需修改上游 Hermes 源码即可大幅降低每轮系统上下文噪声，解决内置 `model-provider-config` 命名碰撞；长对话保持稳定语感且完全兼容用户自定义角色名；未改稿老实例平滑升级最新官方 `SOUL.md`／`greeting.md`，改稿老用户零覆盖风险。
- **代价与风险**：每次官方更新 `nora/SOUL.md` 或 `nora/greeting.md` 时，需将上一版已发布官方稿的规范化 SHA-256 追加到 `managed_context.py` 的 `LEGACY_*_SHA256S` 集合中；若上游 Hermes 调整插件 API 或新增大量编程内置技能，需同步更新 `hermes_context_hygiene.py`。
- **验证方式**：
  - `node tooling/run.mjs python -B -m unittest tests.deployment.test_hermes_context_hygiene tests.deployment.test_managed_context`（覆盖幂等瘦身、57 禁用技能、只读 SQLite `facts==0/>0`/异常 fail-safe、`plugins.disabled` 尊重、动态角色名回声与 1 字改稿保留）；
  - `node --test tests/core/nora-vanilla-st-skill.test.mjs`（验证 `SOUL.md` 7 段结构、`AGENTS.md` 预算与零碰撞技能名）。
- **重新决策触发条件**：若未来上游 Hermes 原生提供“非编程伴侣模式（companion profile）”或原生声明式技能白名单，可评估简化 `MANAGED_DISABLED_SKILLS` 列表并追加新 ADR。
