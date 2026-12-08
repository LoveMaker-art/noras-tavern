# 测试迁移对照

本表由用户 2026-12-08 确认的方案固定，状态及证据见 [validation.md](validation.md)。迁移时补充逐用例去向；本表不是已完成声明。

| 编号 | 业务域 | 原入口 | 目标入口 | 保留条件 |
| --- | --- | --- | --- | --- |
| B1 | 图片格式安全 | `app/engine/sillytavern/tests/nora-image-dimensions.test.mjs` | `app/engine/sillytavern/tests/nora-dependency-security.test.mjs` | 保留真实子进程、产品适配器格式拒绝和原超时；同步 image-size 安全说明。 |
| B2 | 世界生命周期 | `app/engine/sillytavern/tests/nora-world-restart.test.mjs`、`app/engine/sillytavern/tests/nora-world-restart-ui.test.mjs`、`app/engine/sillytavern/tests/nora-world-creation-opening.test.mjs` | `app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs` | 新建明确的生命周期套件，创建、重开与界面操作分别保留独立用例和清理。 |
| B3 | 人物编辑与启停 | `app/engine/sillytavern/tests/nora-character-settings.test.mjs`、`app/engine/sillytavern/tests/nora-character-toggle.test.mjs`、`app/engine/sillytavern/tests/nora-character-references.test.mjs` | `app/engine/sillytavern/tests/nora-character-editor.test.mjs` | 保留多人物、触发、开关、稳定引用和旧宏兼容；不共享可变夹具。 |
| B4 | 世界书编辑 | `app/engine/sillytavern/tests/nora-worldbook-toggle.test.mjs` | `app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs` | 保留世界切换、并发修订、原件和独立临时目录保护。 |
| B5 | MVU 随附预算 | `app/engine/sillytavern/tests/nora-mvu-shipped-budget.test.mjs` | `app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs` | 继续执行随附运行代码，保持预算投影与配置测试的原执行路径。 |
| B6 | MVU 协议 | `app/engine/sillytavern/tests/nora-mvu-protocol.test.mjs` | `app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs` | 保留声明、非法输出、编译与运行时一致性，不弱化格式断言。 |
| B7 | 预设编辑 | `app/engine/sillytavern/tests/nora-preset-editing.test.mjs` | `app/engine/sillytavern/tests/nora-preset-controls.test.mjs` | 保留保存、应用、修订冲突及执行权限的区别。 |
| B8 | 模型删除与用途界面 | `app/engine/sillytavern/tests/nora-model-removal.test.mjs` | `app/engine/sillytavern/tests/nora-model-display.test.mjs` | 另将 nora-model-use-ui.test.mjs 合入 nora-model-use-consent.test.mjs；保留回退、旧选择和失败处理。 |
| B9 | 脚本导入与许可 | `app/engine/sillytavern/tests/nora-extension-usage.test.mjs`、`app/engine/sillytavern/tests/nora-script-import.test.mjs` | `app/engine/sillytavern/tests/nora-script-and-regex.test.mjs` | 新建脚本与正则套件，保留导入数据、默认停用、作用域与许可。 |
| B10 | 档案宿主请求 | `app/engine/sillytavern/tests/nora-profile-host-request.test.mjs` | `app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs` | 保留宿主 CSRF 写请求与只读请求不额外取令牌的断言。 |
| B11 | 首次问候正文 | `tests/deployment/test_greeting_template.py` | `tests/deployment/test_liveware_greeting_order.py` | 保留各语言正文与问候顺序的原类、原隔离及既有命令。 |
| B12 | 更新错误证据 | `tests/deployment/test_update_error_diagnostics.py` | `tests/deployment/test_update_operation_safety.py` | 保留 UpdateErrorDiagnosticTests 类及所有方法；同步原生启动测试动态子进程里的导入模块。 |
| B13 | MCP 故事进度 | `nora-mcp/tests/story-progress-stdio.test.mjs` | `nora-mcp/tests/story-progress.test.mjs` | 保留真实 stdio→HTTP、CSRF、整份预算、客户端与服务器清理。 |

B8 另一组：`app/engine/sillytavern/tests/nora-model-use-ui.test.mjs` → `app/engine/sillytavern/tests/nora-model-use-consent.test.mjs`。

## 引用维护

- 归档覆盖映射：只调整上述测试入口及追加迁移追溯，保留历史源提交和原结论。
- image-size 安全说明：图片适配器用例随合并迁移；Showdown 说明无需修改。
- 部署导航与开发命令：仅更新实际改名入口；目标保留时不制造无效修改。
- 原生启动证据：`ops.tests.test_update_error_diagnostics` 改为承接模块，继续使用原诊断类与方法。
- MVU 构建专项入口保留；world-theme 的打包排除夹具和 mvu-save-confirmation 的说明注释均无需为本任务修改。

## 第一批逐用例追溯

以下记录 B1～B10 的原入口及其承接用例。原入口行号固定于执行基线 `05e8c27f2419a63269c607251bcfec369649f760`；目标行号指本批迁移后文件。每行保留原注册表达式，模板名称包含其原循环中的全部展开场景；没有删除或语义去重。已有目标文件中的原用例也逐条登记。

### B1 · nora-dependency-security.test.mjs

原入口：`app/engine/sillytavern/tests/nora-dependency-security.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-dependency-security.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 16 | 'production dependency names resolve to the reviewed implementations' | 22 |
| 56 | `image-size rejects malformed ${name} without looping, including direct dependency calls` | 62 |
| 62 | 'Showdown processes unmatched bracket input without catastrophic rescanning' | 68 |
| 68 | 'Showdown escapes metadata title markup in complete HTML documents' | 74 |
| 75 | 'Showdown escapes table header ID attributes under both supported option names' | 81 |
| 83 | 'Showdown keeps original ST Markdown, HTML cards and extension output' | 89 |
| 97 | 'image adapter preserves every currently supported format and sliced buffers' | 103 |

### B1 · nora-image-dimensions.test.mjs

原入口：`app/engine/sillytavern/tests/nora-image-dimensions.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-dependency-security.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 8 | 'image metadata rejects unsupported magic bytes before a synchronous decoder can hang' | 142 |

### B2 · nora-world-restart.test.mjs

原入口：`app/engine/sillytavern/tests/nora-world-restart.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 87 | 'authored World import and repeated restart preserve persona, presets and summary-only semantics' | 93 |
| 107 | 'restart copies independent settings and authored opening, not chat or progressed state' | 113 |
| 155 | 'library HTTP replay uses a compact receipt after its library card and created World are deleted' | 161 |
| 188 | 'stale source and missing source fail before creating a new World' | 194 |
| 195 | 'browser client reaches the real restart route, polls completion and replays one World' | 201 |
| 215 | 'retry after materialization failure uses the same identity and cleans incomplete owned files' | 221 |
| 237 | 'new playthrough owns user lore and survives deleting the original World' | 243 |

### B2 · nora-world-restart-ui.test.mjs

原入口：`app/engine/sillytavern/tests/nora-world-restart-ui.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 38 | 'cancel and generation guard create nothing; retry keeps the name and operation identity' | 305 |
| 63 | 'activation retry opens the already created World without submitting creation again' | 330 |

### B2 · nora-world-creation-opening.test.mjs

原入口：`app/engine/sillytavern/tests/nora-world-creation-opening.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-world-lifecycle-actions.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 79 | 'creation and opening share the real world controller and operation registry' | 425 |
| 89 | `${kind}: create then open automatically without self-blocking` | 435 |
| 99 | `${kind}: activation retry only opens the committed world` | 445 |
| 117 | `${kind}: list refresh retry preserves the committed world` | 463 |
| 127 | `${kind}: duplicate submission cannot create another world` | 473 |
| 141 | 'unrelated active world operation still blocks opening' | 487 |

### B3 · nora-character-editor.test.mjs

原入口：`app/engine/sillytavern/tests/nora-character-editor.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-character-editor.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 31 | 'empty cast has no whole-card editor and keeps the add-character route' | 32 |
| 43 | 'nonempty legacy card profile retains its editor and injection switch' | 44 |
| 57 | 'new-character editor submits a real World array mutation with distinct keyword lines' | 58 |

### B3 · nora-character-settings.test.mjs

原入口：`app/engine/sillytavern/tests/nora-character-settings.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-character-editor.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 14 | 'multiple profiles: create/edit/delete preserve other profiles and do not mutate input' | 139 |
| 30 | 'triggered profiles never leak into constant context; own char macro binds per actor' | 155 |
| 56 | 'relationships follow the selected actor, not the other actor activation or presence' | 181 |
| 88 | 'old contexts remain constant; invalid modes, empty trigger keys and duplicate IDs are rejected' | 213 |
| 100 | 'projected characters use the actual ST scanner for match, non-match, secondary keys and budget' | 225 |

### B3 · nora-character-toggle.test.mjs

原入口：`app/engine/sillytavern/tests/nora-character-toggle.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-character-editor.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 18 | 'disable suppresses constant, explicit, relationship and triggered injections without deleting data' | 307 |
| 49 | 'toggle saves revision-guarded World mutation and preserves other characters and trigger rules' | 338 |
| 96 | 'original card toggle reaches the actual prompt field getters without changing card data or greetings' | 385 |
| 147 | 'original card UI toggle saves a world-level boolean even when no independent cast exists' | 436 |

### B3 · nora-character-references.test.mjs

原入口：`app/engine/sillytavern/tests/nora-character-references.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-character-editor.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 19 | 'stable references survive reorder, rename and serialization without rewriting source' | 474 |
| 33 | 'deleted, missing and out-of-world references are explicit; never array lookup or auto-activation' | 488 |
| 52 | 'legacy ST macro evaluator resolves ID references and preserves ordinary char/user' | 507 |
| 71 | 'new ST macro registry accepts an optional stable ID, keeping zero-argument char unchanged' | 526 |
| 96 | 'panel has no copy action and preserves details and editing controls' | 551 |

### B4 · nora-worldbook-edit-isolation.test.mjs

原入口：`app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 14 | `${type} deletion requires confirmation and guards cancellation, generation, World changes and save failure` | 14 |
| 83 | `${type}: delete is first in the persistent toolbar and calls the existing guarded mutation` | 83 |
| 157 | 'imported Worldbook entries retain their edit buttons' | 157 |
| 168 | 'edits isolate Worlds, preserve other fields and survive reopening' | 168 |
| 346 | 'a legacy owned label without proof of exclusivity never permits an in-place edit' | 346 |
| 353 | 'legacy saves cannot interleave after the edit revision check' | 353 |
| 375 | 'editing content preserves regex keys containing commas' | 375 |
| 402 | 'active World replacements suppress old global lore without modifying global selection' | 402 |
| 422 | 'materializer checks other Worlds, library bindings and global references before overwriting' | 422 |
| 445 | 'embedded-only edits create a private book and survive snapshot reopening without the original embedded copy' | 445 |
| 527 | 'a newly imported snapshot is discoverable by name and immediately readable without refresh' | 527 |
| 538 | 'reopening or updating a snapshot does not duplicate names or lose other books' | 538 |
| 547 | 'snapshot priming tolerates an uninitialized index and ignores missing payloads' | 547 |

### B4 · nora-worldbook-toggle.test.mjs

原入口：`app/engine/sillytavern/tests/nora-worldbook-toggle.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-worldbook-edit-isolation.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 43 | 'disabled entries remain visible; switches exist only in editing mode' | 603 |
| 61 | 'toggle saves only the disable field and restores control after failure' | 621 |
| 72 | 'changing world while loading does not save to another world' | 632 |
| 80 | 'generating, generation starting during read, and busy saves block toggling' | 640 |
| 91 | 'toggle creates an isolated copy, preserves rules, rejects malformed state and stale revision' | 651 |

### B5 · nora-mvu-model-config.test.mjs

原入口：`app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 21 | 'partial configuration retains limits and endpoint, invalid patches never overwrite' | 21 |
| 36 | 'MVU model config persists only non-secret endpoint, model and generation limits' | 36 |
| 55 | 'MVU model config normalizes explicit context and output limits' | 55 |
| 68 | 'MVU model config migrates only the old 128k default and preserves an explicit v3 choice' | 68 |
| 90 | 'MVU model config rejects unsupported URL schemes' | 90 |
| 94 | 'the internal routing marker cannot be saved as a real model endpoint' | 94 |
| 100 | 'reserved MVU model address resolves the independent backend configuration only' | 100 |
| 157 | 'independent MVU settings → shipped Helper → real backend routing' | 157 |
| 214 | `${name}, stream=${stream}: use saved endpoint, model and independent key` | 214 |
| 235 | `${source}: model listing resolves the same configuration as generation` | 235 |
| 243 | `${source}: missing ${missing} fails before contacting any provider` | 243 |
| 256 | `${source}: ordinary real-URL requests do not use independent credentials` | 256 |
| 267 | 'a protocol mismatch cannot send the reserved marker to a native provider' | 267 |
| 279 | 'changed and per-user configurations resolve afresh, without cross-user fallback' | 279 |
| 301 | 'corrupt or self-referencing stored configuration fails before network access' | 301 |

### B5 · nora-mvu-shipped-budget.test.mjs

原入口：`app/engine/sillytavern/tests/nora-mvu-shipped-budget.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-mvu-model-config.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 43 | 'independent MVU uses its own budgets in both prompt collection and outgoing overrides' | 361 |
| 52 | 'following mode follows the current World; independent mode stays unchanged between Worlds' | 370 |
| 67 | 'legacy custom connections without budget overrides keep the preset fallback' | 385 |

### B6 · nora-mvu-runtime.test.mjs

原入口：`app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 14 | 'backup evidence requires a matching persisted MVU result and is invalidated by changed message bytes' | 14 |
| 53 | 'unobserved status matches the observer and never shares mutable validation errors' | 53 |
| 69 | 'UI and diagnostics share terminal projection without trusting a payload status' | 69 |
| 100 | 'inline observation without execution evidence does not invent a no-change failure' | 100 |
| 115 | 'transaction-owned end events do not traverse snapshots or override terminal evidence' | 115 |
| 140 | 'Zod reports accepted unchanged commands before consuming them' | 140 |
| 162 | 'Zod rejection remains a rejection even when notifications are off' | 162 |
| 184 | 'legacy insert infers a missing container from schema, not argument count' | 184 |
| 221 | 'persisted partial transactions are visible as partial, never full success or total failure' | 221 |
| 260 | 'managed MVU uses the local extension asset from inside the Helper iframe' | 260 |
| 267 | 'managed MVU resolves its pinned Zod runtime from local extension assets' | 267 |
| 274 | 'managed MVU lets the shell address its stable vendor group independently' | 274 |
| 286 | 'managed MVU waits for Helper, registers its iframe script, then waits for the public API' | 286 |
| 312 | 'an embedded MVU Runtime is the sole owner for its card' | 312 |
| 323 | 'MVU declarations without an embedded Runtime select the managed owner' | 323 |
| 335 | 'an embedded MVU Runtime never calls the managed Runtime ensure path' | 335 |

### B6 · nora-mvu-protocol.test.mjs

原入口：`app/engine/sillytavern/tests/nora-mvu-protocol.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-mvu-runtime.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 12 | 'extra-model task explains the observed story and pre-turn state instead of asking for roleplay' | 382 |
| 24 | 'extra-model task wraps the protocol and field rules, without changing inline instructions' | 394 |
| 37 | 'only an active comment declaration selects Nora; ambiguity is an error' | 407 |
| 46 | 'wire validation rejects malformed, unsafe and ambiguous output' | 416 |
| 61 | 'compiler and runtime share the declaration; old cards keep their format' | 431 |
| 84 | 'old local schema import is refreshed without changing lore or other scripts' | 454 |

### B7 · nora-preset-controls.test.mjs

原入口：`app/engine/sillytavern/tests/nora-preset-controls.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-preset-controls.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 27 | 'targeted edits preserve native metadata and allow create/order/delete of ordinary prompts' | 33 |
| 40 | 'reject protected slots, ambiguous IDs, unknown fields, invalid roles/order/parameters' | 46 |
| 55 | 'real library files use conditional writes, preserve extensions, reject duplicate names and unsafe paths' | 61 |
| 70 | 'large single-field edits persist in place without changing extensions or weakening revision checks' | 76 |
| 116 | 'live controls create/read/edit library without an open World or leaking opaque fields' | 122 |
| 129 | 'world edit, apply and save-as preserve library originals and copy only safe fields' | 135 |
| 146 | 'stale and busy operations fail before writes; reads remain allowed' | 152 |
| 156 | 'medium presets retain usable revision metadata instead of overflowing agent results' | 162 |
| 174 | 'large imports inspect and apply without overflowing receipts; incompatible parameters fail before a World write' | 180 |
| 202 | 'catalog rejects writes through read tools and requires confirmation' | 208 |
| 207 | 'switching World during source lookup cannot apply to the new World' | 213 |
| 215 | 'switching only the session during lookup also rejects the old target' | 221 |
| 223 | 'HTTP preset routes persist, read back, reject stale overwrites and preserve user isolation' | 229 |
| 269 | 'JSON import preserves all fields and raw bytes, reuses identical retries, and only warns on model parameter limits' | 275 |
| 286 | '10 MB boundary uses UTF-8 bytes and large saved presets remain editable without pretty-print expansion failures' | 292 |
| 305 | 'source revisions and symlinks are checked before creating templates' | 311 |

### B7 · nora-preset-editing.test.mjs

原入口：`app/engine/sillytavern/tests/nora-preset-editing.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-preset-controls.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 36 | 'active editor reads live prompt state; inactive editor reads the stored preset' | 359 |
| 44 | 'save inactive toggles preserves payload and ordering without selecting or running scripts' | 367 |
| 54 | 'saving prompt content preserves the rest of the template and rejects stale or invalid edits' | 377 |
| 71 | 'save and apply active toggles changes next-request settings, not sampler, connection or scripts' | 394 |
| 85 | 'unlisted entry can be explicitly appended, while unknown and locked entries are rejected' | 408 |
| 94 | 'stale drafts and active-preset switches are rejected before writing' | 417 |
| 103 | 'save failure leaves library and running settings untouched' | 426 |
| 110 | 'settings failure distinguishes saved preset from unapplied runtime and restores running order' | 433 |
| 118 | 'the engine selection excludes disabled entries and restores them in the original order' | 441 |
| 134 | 'inactive save and apply uses existing script consent while keeping the connection' | 457 |
| 145 | 'generation and concurrent saves are rejected without a duplicate write' | 468 |

### B8 · nora-model-display.test.mjs

原入口：`app/engine/sillytavern/tests/nora-model-display.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-model-display.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 19 | 'a clean release template exposes no configured model in UI or model controls' | 19 |
| 30 | 'Hermes remains a selectable non-deletable option after custom models are added' | 30 |
| 55 | 'Hermes-managed model displays its provider and model without exposing transport details' | 55 |
| 71 | 'an unowned native model id is not presented as a configured Nora model' | 71 |
| 83 | 'an explicitly selected Nora profile takes precedence over the Hermes default' | 83 |
| 99 | 'Hermes bootstrap projects provider and model metadata without projecting credentials' | 99 |
| 132 | 'Hermes metadata refresh preserves an explicitly active user model' | 132 |
| 173 | `${source}: managed model is selected, reconnects natively, and can be reselected` | 173 |
| 206 | 'OpenAI-compatible imported defaults retain the original custom protocol' | 206 |

### B8 · nora-model-removal.test.mjs

原入口：`app/engine/sillytavern/tests/nora-model-removal.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-model-display.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 15 | 'removing an inactive model preserves the active model and backend' | 236 |
| 24 | 'removing the active model selects a remaining fallback' | 245 |
| 33 | 'removing the final active model clears the backend configuration' | 254 |
| 42 | 'removing the final active user model falls back to the Hermes system model when available' | 263 |
| 51 | 'all saved models expose a confirmed delete action' | 272 |

### B8 · nora-model-use-consent.test.mjs

原入口：`app/engine/sillytavern/tests/nora-model-use-consent.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-model-use-consent.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 19 | 'legacy MVU configuration is preserved but extra requests need a disclosed choice' | 26 |
| 28 | 'legacy ledger reads and scheduling do not start a model; explicit enable does' | 35 |
| 53 | 'automatic preference reflection defaults on, preserves cursors and remembers an explicit off across restart' | 60 |
| 83 | 'preference defaults preserve noticeVersion zero boolean choices byte for byte' | 90 |
| 103 | 'turning off while preference context is loading prevents dispatch and preserves the cursor' | 110 |

### B8 · nora-model-use-ui.test.mjs

原入口：`app/engine/sillytavern/tests/nora-model-use-ui.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-model-use-consent.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 39 | 'MVU model settings retain the original presentation and preserve saved configuration across off/on choices' | 173 |
| 72 | 'Story Profile reader stays read-only while the Tavern settings choice survives reopen and failed save' | 206 |

### B9 · nora-extension-usage.test.mjs

原入口：`app/engine/sillytavern/tests/nora-extension-usage.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-script-and-regex.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 5 | 'script usage respects scope consent, individual switches, parent folders and managed core exclusion' | 11 |
| 18 | 'preset, world and global regex permissions count only allowed enabled rules' | 24 |

### B9 · nora-script-import.test.mjs

原入口：`app/engine/sillytavern/tests/nora-script-import.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-script-and-regex.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 5 | 'Helper script/folder export keeps code, buttons, data and child states but disables root and replaces IDs' | 40 |
| 21 | 'legacy standalone Helper export converts buttons without losing data' | 56 |
| 29 | 'malformed files/cards/unsupported trees fail before any write' | 64 |

### B10 · nora-story-profile-ui.test.mjs

原入口：`app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 36 | 'original archive remains read-only and has no new operation panel or model calls' | 42 |
| 45 | 'archive read failure stays an error rather than rendering zero records' | 51 |
| 51 | 'reader yearbook shows concise recollections, defaults to three recently played stories, and hides machine details' | 57 |
| 70 | 'yearbook excludes unsummarized or unusable sessions and counts only saved valid progress' | 76 |
| 89 | 'yearbook without summarized stories shows one empty state while read failure remains explicit' | 95 |
| 106 | 'legacy yearbook shows real progress and unresolved matters without saved display prose or model calls' | 112 |
| 125 | 'yearbook preserves complete source sentences, removes exact duplicates and escapes source markup' | 131 |
| 137 | 'a meaningful branch name is shown only to distinguish stories in the same world' | 143 |
| 178 | 'curator settings read existing enabled choice without changing it or calling models' | 184 |
| 189 | 'explicit on and off choices persist through the same consent endpoint with CSRF' | 195 |
| 204 | 'unreadable settings never masquerade as a disabled choice and can be reread' | 210 |
| 212 | 'lost save acknowledgement stays unconfirmed and blocks further changes until reread' | 218 |
| 220 | 'double submission is blocked and closing is guarded only during the write' | 226 |

### B10 · nora-profile-host-request.test.mjs

原入口：`app/engine/sillytavern/tests/nora-profile-host-request.test.mjs` → 目标：`app/engine/sillytavern/tests/nora-story-profile-ui.test.mjs`。

| 原行号 | 原注册用例 / 场景（目标名称保持） | 目标行号 |
| --- | --- | --- |
| 6 | 'profile writes carry host CSRF and reads do not trigger extra token requests' | 243 |
