# st-mcp 0.4.0 (compatibility package `nora-mcp`)

面向官方原版 SillyTavern 1.19.1 的完整 12 域受控 MCP 控制面（逻辑与运行身份统一为 `st-mcp`，同时保留 `nora-mcp` bin 别名、`NORA_MCP_*` 环境变量兼容与存量 1.x Nora Tavern 控制面）。环境变量优先读取 `ST_MCP_*`，未设置时自动回退 `NORA_MCP_*`。

`nora.story.progress` 按已确认世界／分支ID或唯一名称，只读来源有效的账本；同名／多分支返回候选。默认overview不附聊天，可按facts／objects／threads和query精准读取；整次JSON默认3000字符、上限6000，必要时显式补读最多10条近期完整消息并共用额度。游标绑定源修订。关键词最多128字符；近期原文逐条标出实际用户轮次，本页未返回区间按0起消息ID明确回报，不把不连续窗口算成完整历史。查询不调整理模型、不启用插件、不写记忆。剧情不常驻MEMORY.md；USER偏好同步保留，旧酒馆剧情托管块仅由受维护后端备份清理。

Nora Tavern 的本机 MCP 接口。复用 World Core、剧情账本和 Story Profile 后端，不另建一套世界或会话业务逻辑。不需要同时配置 st-mcp。

授权管理与插件保护的公开边界见[授权管理说明](../docs/product/nora.md#authorized-management)及[插件与扩展说明](../docs/product/nora.md#plugins)；本页说明 MCP 技术入口与接口合同。实际部署可用动作须查询当前实例，不能从本地源码推断远端已经升级。

## 权限与能力边界

默认 `read-only` 模式仅注册只读工具；显式设置 `NORA_MCP_MODE=operator` 后开放有副作用的工具。前端运行控制动作通过统一执行工具调用，不另注册一批 MCP 工具；实际清单、参数与授权要求以 `tools/list`、`nora.control.catalog` 为准。

| 对象 | 当前可用能力 |
| --- | --- |
| 世界 | 列表、检查、读取打开计划/快照、删除预览（`nora.world.delete_preview`）；操作模式可创建空白世界、导入文件、从卡库创建世界、保留原世界重新开局（`nora.world.restart`）、修复、删除、查询/重试操作 |
| 资料库与导出 | 只读列出卡片／角色／玩家／世界书（`nora.library.list`），读取资料（`nora.library.read`）；操作模式可保存／删除资料模板（`nora.library.save`、`nora.library.delete`）、仅存库导入完整卡（`nora.library.import_card`）、按引用保护删除卡片／清理等价副本（`nora.library.manage_card`）、仅导入背景（`nora.background.import`）、导出卡片／预设／世界书／资料到实例私有文件（`nora.export`）；存库、背景导入和导出不应用到世界 |
| 预设文件 | 操作模式可将上传目录内的预设 JSON 导入库（`nora.preset.import`），或按修订从 JSON 编辑文件修改已有库模板（`nora.preset.edit_file`）；均不选择或应用到世界 |
| 会话/账本 | 分页读取正文及编辑签名、纯查询账本；操作模式可启停压缩、请求压缩、备份并重置会话账本且关闭自动压缩（`nora.ledger.reset`，保留聊天与 MVU）、按 Nora 规则编辑并删除后文 |
| 聊天备份 | 列表、限长内容读取、恢复预览；操作模式可下载完整 JSONL、保留/取消保留、删除指定备份、按确认的计划恢复 |
| Story Profile | 读取档案/复盘状态；操作模式可请求复盘、付费预览、学习、刷新 |
| MVU | 只读查询近期保留的诊断元数据（`nora.mvu.diagnostics`，非完整审计）；独立模型后台配置；运行态状态、变量读取、额外模型解析启停、模型来源、解析参数、重试；托管运行时持久开关（需刷新） |
| 插件/脚本 | 受限前端插件查询、安装／更新／卸载、启停与配置；Helper 全局/角色/预设脚本查询、新建、导入、编辑、删除、开关、权限与已有按钮；Helper 渲染/音频等配置；正则 CRUD 和范围授权 |
| 当前世界 | 运行卡字段/开场白、Persona、背景、拥有的世界书条目、保存的模型切换/删除、背景图/字体/颜色；发送、重生成、智能回复、停止走已有任务调度器 |
| ST 兼容层 | 只读角色卡、世界书、MVU 条目、扩展及服务端插件清单。Quick Reply 仅保留旧数据读取，当前没有可执行前端模块 |

不注册任意命令执行、产品源码改写、裸 JSONL/变量写入、服务端插件安装、全量回滚、能力状态伪造或通用写资源入口。受支持的前端插件通过下述固定页面动作管理，不是任意文件或代码执行工具。只读清单不再返回扩展原始配置里的 API 密钥。角色卡和正文属于用户私有内容，调用这些工具仍会将所请求内容交给 MCP 客户端。

confirm:true、allowModelCall:true 是调用契约，不是独立的用户授权系统。客户端必须负责征得用户同意；MCP 服务与 Tavern 应以同一受信任用户运行。此版本不是多租户隔离或不可信插件沙箱。

**运行控制需要升级后的 Tavern 页面在线**。它使用认证后端的长轮询接口，不模拟点击、不需要新的管理 UI。目标必须指定 clientId、worldId、sessionId，不自动挑选第一个窗口。未打开页面时明确返回 offline，不伪装执行成功。

原来的纯后端会话编辑仍返回 frontendApplied:false；不要在页面生成/编辑同一会话时使用这个离线编辑入口。新的运行控制通过已有任务调度器保护当前世界，不能把这一保护扩展理解为后端离线工具也有跨页面锁。

### 运行控制调用顺序

1. `nora.control.catalog` 查询真实动作、参数和授权要求。
2. `nora.control.clients` 获取在线页面及世界/会话标识，明确选择目标。
3. `nora.control.read` 查询运行状态，或 `nora.control.execute` 提交操作；传稳定 idempotencyKey。脚本相关动作另需 allowScriptExecution:true；可能调用模型的动作另需 allowModelCall:true。
4. `nora.control.operation` 查询回执。queued/running 不是成功；unknown 必须检查状态，不能换键盲目重试。completed 仍须看结果中的 runtimeApplied、reloadRequired、completionKnown。

脚本/正则编辑先查询取得 expectedRevision，再编辑；范围来源也纳入版本计算。新建脚本和正则默认关闭。脚本按钮只允许触发 Helper 当前列出的事件 ID；没有任意事件/JavaScript 执行工具。任意脚本触发后的自定义异步工作不保证已经完成，关闭脚本也不保证撤销脚本此前产生的外部副作用。

角色内容写入只允许 World 独占的运行卡；共享空白卡或旧共享卡明确拒绝，不暗中迁移。Helper 范围权限沿用原生角色名/预设名规则，正则授权沿用原生头像/预设规则；这些权限不是新建的 World 独立设置，同名或共享资源可能共用原生权限。

MVU 的 `mvu.enabled` 是额外模型解析开关，不是全部 MVU 的总开关。`mvu.runtime` 管理 Nora 托管脚本，返回需刷新；卡内自带 MVU 脚本使用 `scripts.enabled`。MVU 配置是全局设置，角色卡的覆盖配置可能改变最终效果，不报告为已证明每张卡的有效行为。

通用扩展开关返回需刷新；`page.reload` 必须单独明确调用，回执保存后才请求刷新。产品政策禁用的 assets/attachments/connection-manager/gallery/memory/token-counter 和 Nora UI 外壳不允许随意重启或关闭。当前没有已安装服务端插件，未开放其安装/热卸载。

前端插件生命周期使用目录中的 `plugins.install`、`plugins.update`、`plugins.uninstall`，经 `nora.control.execute` 提交给指定在线页面；需要用户对来源、范围和脚本的明确授权。安装只接受受支持的 HTTP(S) Git 仓库地址，初始为关闭；启用是另一个动作。更新／卸载先从 `plugins.list` 取得当前修订，只允许可编辑的本地插件；受保护和共享组件拒绝。回执中的 `reloadRequired`／`runtimeApplied` 决定后续步骤，不能以目录已更新或删除宣称运行中的代码已停止。已启用插件的新版代码可能在刷新后执行，刷新不能作为未经授权的附带动作。

运行命令的摘要回执保存在目标用户目录 `nora-controls/<分片>/<操作哈希>.json`，不存脚本正文、密钥、聊天内容。一次投递前先写受理状态；进程重启不会重放未确认工作。结果仅在内存保留最近64份，每份最大512k字符，超出明确标记不可用/截断；持久摘要不会自动淘汰而使旧键重新执行。管理调用会逐渐积累少量摘要文件，维护时不得盲目删除仍可能重试的操作回执。

## 独立安装

要求 Node.js 20+，且 Tavern 已运行并具备下述后端接口。

```sh
npm ci --ignore-scripts
npm run build
npm test
```

依赖版本及传递依赖已固定在 npm-shrinkwrap.json，node_modules 不再链接到 st-mcp。npm pack 只交付 dist、README、包清单和依赖锁文件，不交付用户数据、旧索引、源码测试目录或依赖目录。接收机器解包后执行 npm ci --omit=dev --ignore-scripts 安装运行依赖，再用 npm start 启动；包内不含编译器或测试源码。

## 实例配置

NORA_MCP_STATE_ROOT 必填，不再猜测开发测试目录。HTTP 与文件读取必须对应**同一台机器、同一用户实例**；所有领域工具执行前比较后端 /api/nora-worlds-v2/status 的 userDataRoot 与本地真实路径。没有身份字段或路径不匹配则拒绝操作，包括领域读取。状态、接口清单和路径说明仍可在离线时查看。

| 环境变量 | 含义/默认值 |
| --- | --- |
| NORA_MCP_MODE | read-only；需要写入时显式设为 operator |
| NORA_MCP_STATE_ROOT | 必填，目标实例状态根目录 |
| NORA_MCP_PROJECT_ROOT | 默认当前同仓根目录；安装运行包时显式指定 apps/tavern-runtime |
| NORA_MCP_ST_ROOT | 默认项目根下 app/engine/sillytavern |
| NORA_MCP_NATIVE_DATA_ROOT | 默认状态根下 native |
| NORA_MCP_USER_DATA_ROOT | 默认 native 数据根下 default-user |
| NORA_MCP_CONFIG_PATH | 默认状态根下 native-runtime/config.yaml |
| NORA_MCP_BASE_URL | 默认 http://127.0.0.1:8799；仅允许 loopback HTTP origin |
| NORA_MCP_UPLOAD_ROOT | 默认状态根下 imports；上传卡必须在此目录内 |
| NORA_MCP_TIMEOUT_MS | 普通请求 30000ms |
| NORA_MCP_MODEL_TIMEOUT_MS | 同步模型操作 390000ms；调用方也需允许足够长的工具超时 |

示例路径均为占位值，部署时替换为实际实例目录：

```json
{
  "mcpServers": {
    "nora-mcp": {
      "command": "node",
      "args": ["/srv/nora-mcp/dist/server.js"],
      "env": {
        "NORA_MCP_MODE": "read-only",
        "NORA_MCP_BASE_URL": "http://127.0.0.1:8799",
        "NORA_MCP_PROJECT_ROOT": "/srv/tavern",
        "NORA_MCP_ST_ROOT": "/srv/tavern/app/engine/sillytavern",
        "NORA_MCP_STATE_ROOT": "/srv/tavern-state",
        "NORA_MCP_USER_DATA_ROOT": "/srv/tavern-state/native/default-user"
      }
    }
  }
}
```

远端接入应在远端机器上启动 MCP，以 SSH/宿主 MCP 管理器传递 stdio；不能让本机 MCP 读本机文件、同时请求远端 Liveware。该版本没有登录其他 Tavern 用户的认证配置：需要认证而未建立会话时会失败，不会绕过认证。

本次配套 Tavern 变更：

- /api/nora-worlds-v2/status 增加真实用户数据根，只在原有认证 API 层内提供。
- /api/nora-story-ledger/inspect 增加无模型调度、无状态修复、无档案投影的查询。
- 原 /status 保留 UI 使用时恢复后台压缩的语义；MCP 不调用它做只读查询。
- Story Profile reflect-preview 总进程超时与其他模型操作一致，为 360 秒。

必须先升级这些后端接口和 `/api/nora-controls`、页面执行器、托管 Helper 适配文件，才能使用 0.3 的全部操作。仅更新 MCP 不够；当前源码实现不表示已部署到远端。

## 操作契约

### 世界创建和导入

同一次用户意图使用稳定的 idempotencyKey；请求超时后不能换一个键重新导入。主动创建第二个独立世界时才使用新键。文件导入仅接收上传根内的 PNG/JSON/CHARX/YAML/YML/BYAF 常规完整卡，按实际内容校验（WebP仍可用于背景／附件，但不是独立完整卡格式），单文件上限 64 MiB，拒绝越界符号链接。

HTTP 202/操作 ACCEPTED 或 RUNNING 只代表受理。用 nora.operation.get 确认终态；World Core 完成也不等于浏览器脚本已激活。客户端不自动重试超时、传输失败或 5xx 写请求；返回 outcome:unknown，世界操作同时返回确定的 operationId。仅明确的 CSRF 拒绝会刷新令牌后重试一次。

### 账本和编辑

nora.ledger.status 不调用模型；pending 是候选压缩，active 才是已经实际进入模型请求上下文的压缩。压缩仍使用原来的 15 轮批次：第 16 轮保存有效回复后覆盖 1–15 轮，第 31 轮后覆盖 16–30 轮。失败时保留原文。

nora.session.read 返回 1–100 条消息及整个历史的 expectedSignature。messageId 是消息下标，不是轮数。编辑必须提交该签名；旧签名、已激活压缩覆盖的消息、发送中保留的压缩批次都会被后端拒绝。编辑成功删除所选消息之后的全部内容并重新计轮数。未激活候选失效时由既有账本逻辑处理，不靠 MCP 裸写文件。

压缩/复盘/预览/学习/刷新、启用账本以及可能恢复压缩的会话编辑都需要 allowModelCall:true。reflect_preview 虽不写档案，也会调用付费模型。后台请求返回不代表生成完成，需查询相应状态。同步模型请求失败或断开也不能据此认定“模型没有运行”；不要盲目重复收费操作。

`nora.story.checkpoint` 是用户明确请求的手动复盘，沿用工具名兼容已有调用，但交给同一 `/reflect` 执行器，不开启自动复盘。普通状态读取不调用模型。失败或断线先查询原状态；只有明确批准再次调用时传 `retry:true`。已保存偏好而总结未完成时使用 `nora.story.refresh`，避免重新提取和重复记笔。自动开关及用途／费用说明在酒馆已有的偏好设置入口维护，见[自动整理规则](../docs/product/nora.md#automatic-reflection-policy)；故事档案页不另设该开关，不以手动调用代替同意。

### 聊天备份

`nora.backup.list` 按 World/Session 筛选并分页；旧备份清单仅供查询。读取、下载、保留和删除使用清单里的 id/sha256，文件变化则拒绝。内容读取最多每页20条、每条4000字符，不代替完整文件；下载到实例的私有 exports 目录，原文件不变。

恢复先调用 `nora.backup.restore_preview`，向用户说明目标、消息数变化和尽力备份的边界，再取得批准。`nora.backup.restore` 必须提交同一 World/Session、备份哈希和预览里的 expectedRevision；复用现有账本恢复流程，拒绝忙碌或已变化的会话。恢复前备份失败不阻止恢复，以 `backupWarning` 单独报告，不能承诺存在撤回备份。断线后的未知结果使用原证明查询/重放，不能获取新版本盲目重复。成功回执不代表页面已刷新。上述操作不调用模型。

### 旧维护接口

旧 ST 任意资源写入、源码改写、运行命令、通用快照/回滚和运行时桥接实现已从 nora-mcp 源码移除，不再以“存在但不注册”的方式保留。产品写入统一通过 World Core、账本接口或 `nora.control.execute` 的固定动作；前端插件管理仅限上述已授权动作，任意系统文件维护、依赖安装和服务端插件管理不属于日常 MCP 能力。

当前代码索引统一在仓库根目录执行 `node tooling/checks/index-project.mjs`，输出到忽略的 `.codebase-memory/project-index.json`。旧 `docs/upstream-st-index.*` 仅是 ST 1.18 的历史参考，不随运行包交付；对应的旧索引脚本已移除。nora.local_index 只是当前实例文件统计，也不是代码理解/架构索引。

## 验证

npm test 使用模拟 HTTP 与临时文件验证请求、权限发现、导入边界、备份和脱敏；不触碰真实用户状态或真实模型。

另有跨项目集成测试，显式指定本机 Tavern engine 路径后运行：

```sh
NORA_TAVERN_SOURCE=/absolute/path/tavern/app/engine/sillytavern npm run test:integration
```

此测试启动本机临时 HTTP 服务，真实走 stdio MCP、World Core 路由、账本编辑、控制路由、长轮询客户端、运行执行器和原任务调度器；卡资源物化及页面上下文/MVU运行对象是隔离夹具，使用两轮临时会话，不调用付费模型。它不证明任意复杂卡在真实浏览器中都能执行，也不代替远端和真实模型验收。
