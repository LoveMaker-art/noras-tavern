# ADR 0027: 升级零魔改 SillyTavern 1.20.1 底座、私网自动模式安全边界与世界书三态过滤对账

日期：2026-12-28
状态：Accepted（补充 [ADR 0015](0015-retire-modded-tavern-and-streamline-v3-release.md)、[ADR 0021](0021-background-heavy-delegation-and-typed-st-settings.md)、[ADR 0022](0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md) 与 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 的官方原版 ST 底座版本、安全配置契约与 `st-mcp` 53 工具控制面对账）

## 背景

`v3.0.1` 发布后，官方上游 SillyTavern 发布 `1.20.1`（tag `1.20.1`，commit `591f1ebe607ef8939317be695b4c6235b98ae4fc`，已移除 `1.20.0` 曾引入的 `.claude/skills` 软链，全树 0 软链，零原生 C++ 依赖，`default/content/index.json` 保持 16 类 165 个非演示官方资产与 0 张内置角色卡基线）。面向 `v3.1.0` 全链路升级，上游引入了四项直接影响配置安全边界、连接档状态机、世界书数据格式与内置设置强类型校验的架构演进：

1. **`config.yaml` 私网过滤与可信反代新契约**：废弃 `privateAddressWhitelist.enabled`，改为 `mode: "auto"`，并新增 `forwardedHeaders.{requireTrustedProxy, trustedProxies}`、`uploads.maxFileSizeMb: 500` 与显式 `sessionTimeout: -1`。
2. **内置设置 Schema 增量与无损自定义 CSS 开关**：`vectors/index.js` 新增 `llamacpp_model`；`openai.js` 新增 `openai_token_limit_parameter`（`auto` / `max_tokens` / `max_completion_tokens`）及统一 `group_models` / `sort_models`；`textgenerationwebui` 新增 `adaptive_target` / `adaptive_decay`；`power-user.js` 新增保留样式文本不清空的 `power_user.custom_css_enabled`（默认 `true`）与 `/custom-css`。
3. **声明式 Custom Provider 与原子 `custom-connection` 连接档契约**：新增 `oai_settings.custom_provider_state` 与 `profile["custom-connection"]` 快照（支持跨分类引用 `api_key_*` 密钥并在切换时覆盖 `api-url` / `model`）；若用户在网页侧试用扩展命名 Custom Provider 后再经 `st-mcp` 改写手动 Custom 连接而未清理残留 `custom_provider_state.active` 与陈旧 `profile["custom-connection"]`，上游 `getCustomAuth` 会抛出 `"The API root changed. Select a key again to approve the new root."`；同时新模型族 `claude-fable-*` 遵循 Claude 5.5 原生推理契约，需纳入花瓣预设 `claude-5-5-plus` 自动对齐。
4. **世界书条目 `characterFilter` 三态实体过滤（单向格式升级）**：条目过滤由旧 `1.19` 二元对象 `{ isExclude, names, tags }` 升级为三态实体数组 `Array<{ type: "character" | "tag" | "persona", name: string, state: "oneOf" | "required" | "excluded" }>`；ST `1.20.1` 网页加载世界书保存后会单向升级该字段，降级回 `1.19` 将无法识别新数组。

## 决策

坚持零魔改官方 SillyTavern `1.20.1` 源码（`check_zero_mod=True`）、零触碰 `tooling/maintenance-input.lock.json`、精确维持 `st-mcp` **53 个正交自描述工具**（首句 `<= 80` 字）以及 `nora/AGENTS.md` 精确 15 行 / `<= 1,500` UTF-8 字节，确立以下长期技术边界：

1. **锁定官方原版 SillyTavern `1.20.1` 离线输入与 `config.yaml` 平滑迁移**：
   - `tooling/vanilla-st-upstream.lock.json` 锁定 `tag: "1.20.1"`、`commit: "591f1ebe607ef8939317be695b4c6235b98ae4fc"` 与确定性打包 `nora-vanilla-st-1.20.1.tar.gz`（零软链，`treeDigest` 与 `packageLockSha256` 强校验）。
   - `deployment/install/templates/vanilla-st-manifest.json` 与 `deployment/install/vanilla_st_template.py`（`EXPECTED_UPSTREAM_VERSION = "1.20.1"`）为新装输出 `privateAddressWhitelist.mode: "auto"`、`forwardedHeaders: { requireTrustedProxy: true, trustedProxies: ["::1", "127.0.0.1"] }`、`uploads.maxFileSizeMb: 500`、`sessionTimeout: -1`，并在 `vanilla-st-settings.template.json` 显式写入 `power_user.custom_css_enabled: true`。
   - 存量升级 `sync_vanilla_st_config_defaults` 对已有 `config.yaml` 中旧 `privateAddressWhitelist.enabled` 执行干净移除并补齐 `mode: "auto"`，100% 保留用户自定义 `allowedRanges` 与其他配置，同时幂等补齐缺失的 `forwardedHeaders` / `uploads` / `sessionTimeout`。
2. **`st-mcp` 零新增工具完成 `1.20.1` 全链路控制面对账**：
   - **内置设置强类型与外观开关**：`st-builtin-defaults.ts` 补齐 `llamacpp_model`、`openai_token_limit_parameter`、`group_models`/`sort_models` 与 `adaptive_target`/`adaptive_decay` 并继续受 `st-builtin-typed-defaults.test.mjs` 对锁定 `1.20.1` Tarball 的 1:1 校验约束；`st.appearance.update` 暴露可选 `customCssEnabled?: boolean` 映射 `power_user.custom_css_enabled` 并纳入 `{ before, after }` `changes`。
   - **Custom Provider 状态防冲突与 `custom-connection` 读写切换**：`connection-config.ts` 在手动改写 `custom` 连接或更新连接档时，将已有 `oai_settings.custom_provider_state.active` 置 `null` 并删除被改写连接档上非显式 `{ version: 1, excluded: true }` 的陈旧 `custom-connection` 快照；在连接解析、测活与 `profile_manage(action="switch")` 中透明兼容读取/恢复 `1.20.1` `custom-connection`（含 `mode: "reference"` 跨分类 `api_key_*` 密钥引用与 6 项 `CUSTOM_CONNECTION_FIELDS`）；扩展 `CLAUDE_5_5_PLUS_RE` 使 `claude-fable-*` 自动对齐花瓣 `claude-5-5-plus`。
   - **世界书三态 `characterFilter` 归一化与单向演进契约**：在 `st.worldbook.entry` / `st.worldbook.manage` / `st.character.import` / `st.card.create` / `st.worldbook.inspect` 全链路打通统一纯函数 `normalizeWorldbookCharacterFilter`，同时接受 `1.20.1` 三态数组与旧 `1.19` `{ isExclude, names, tags }` 并统一归一化写入 `1.20.1` 三态数组（仅对 `type: "character"` 剥离末尾 `.png`，严格保留 `type: "persona"` 完整 `*.png` avatarId），纳入防撞名 SHA-256 摘要并在 `entriesOnly: true` 下透出非空规则；局部编辑条目其他字段时 100% 保活既有 `characterFilter`。
3. **Nora 20 篇 `st-kb` 纯事实百科与 `nora-st-wiki` 检索同义词同步**：
   - 保持 20 篇正交目录结构不变，将现行口径同步至 `ST 1.20.1`（历史安全基线标注 `1.19.1+`），精准增补世界书三态过滤与单向升级提示、全来源附加参数与计数徽标、扩展命名 Custom 提供商、OpenAI `Token 限制参数`、连接配置新捕获项、`启用自定义 CSS` 无损开关、`/custom-css` 与 `/openrouter-providers`、`llamacpp_model` 以及 `Claude Fable 5.x` / `Opus 4.7+` 花瓣档位，并在 `nora-st-wiki` 补齐同义词触发词。

## 备选方案

1. **将 `privateAddressWhitelist.mode` 设为 `false` 或 `true`**：设为 `false` 会连带关闭不受信任外链导卡/搜索的 `strictAgent` SSRF 防护（暴露云元数据 `169.254.169.254` 风险）；设为 `true` 会误拦本机 Ollama / 局域网 LM Studio 等私有推理端点。选用官方推荐的 `mode: "auto"` 在 `listen: false` + `enableUserAccounts: false` 架构下同时保障局域网可用性与云端 SSRF 隔离。
2. **为世界书三态过滤、Custom Provider 清理或自定义 CSS 开关新增独立顶层 MCP 工具**：会破坏 [ADR 0024](0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 确立的 53 工具正交上限并增加每轮工具目录开销；将增量能力收敛进既有工具的可选字段与 `connection-config.ts` 状态机可实现零工具数膨胀。
3. **本地魔改预装 `JS-Slash-Runner-vanilla` 压缩产物以提前适配所有三态过滤脚本边角**：违背预装扩展零手改压缩包与可维护原则；相关边角留待上游 TavernHelper 正式发版后再同步。

## 后果

- **收益**：新装与存量 `1.x/2.x/3.0.x` 实例可平滑升级至官方原版 SillyTavern `1.20.1` 且用户资产 100% 零丢失；本机/局域网模型接口与外链 SSRF 防护兼得；`st-mcp` 严格保持 53 工具并彻底消除网页 Custom Provider 与手动 Custom 连接混用时的 `"The API root changed"` 冲突；世界书支持角色/标签/玩家马甲三态组合过滤且向下兼容旧 `1.19` 调用参数；诺拉百科与同义词与 `1.20.1` 真实界面 100% 一致。
- **代价与约束**：ST `1.20.1` 网页打开并保存世界书后会将条目 `characterFilter` 单向升级为三态数组格式，不支持无备份直接降级回 `1.19`（升级 60 秒失败回滚由更新器事务备份目录恢复原世界书文件）；第三方 `JS-Slash-Runner-vanilla` 的 `updateWorldbookWith` 对非空三态 `characterFilter` 的边角兼容依赖后续上游发版。
- **验证方式**：`node tooling/vanilla-st-input.mjs verify`、`tests/vanilla-st-release.test.mjs`、`tests/deployment/test_vanilla_st_{template,first_install,release_update,migration}.py`、`npm --prefix nora-mcp test`、`npm --prefix nora-mcp run test:integration`（实跑锁定 `1.20.1` 空白实例）、`tests/core/{nora-vanilla-st-skill,docs}.test.mjs`、`tests/deployment/test_nora_st_wiki.py` 及合前完整门禁 `node tooling/checks/core-source-gate.mjs && node --test .githooks/tests/staged.test.mjs`。
