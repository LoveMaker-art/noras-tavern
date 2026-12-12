# 运行诊断

本页说明 **MVU 诊断追踪** 与 **Liveware 启动／入口投递** 的排查方法。开启诊断仅记录运行轨迹，不改变 MVU 的模型选择、协议、校验、重试或持久化策略。

<a id="mvu-tracing"></a>
## MVU 诊断采集

### 开启、停止与容量限制

1. 在目标用户数据根创建 `.nora-mvu-trace.json`，填入待排查的精确 `chatId` 与毫秒时间戳 `expiresAt`（最晚不超过未来 24 小时），随后刷新页面生效。
2. 删除该文件或将 `expiresAt` 置 `0` 即可停止采集。
3. 追踪接口：`/api/nora-mvu-diagnostics/trace-config`（读配置）、`/trace`（上报事件）、`/recent`（读近期记录）。
4. 落盘位置：`<userDataRoot>/nora-telemetry/mvu-diagnostics*.ndjson`（私有权限，活跃文件上限 2 MiB，保留 1 次轮转；单窗口服务端上限 600 条、单页上限 120 条）。
5. 脱敏与隔离：隐藏推理、请求头、凭据与内联媒体均不落盘；字段截断时显式标记；采集报错绝不中断正常游玩，且仅采集命中目标聊天的 Nora MVU 请求。

### 事件含义对照

| 事件 | 对应排查环节与注意项 |
| --- | --- |
| `schema-module-loaded`、`schema-register-start/complete`、`schema-query-received/answered` | 本地 schema 模块加载与注册回调（排查加载阶段，界面渲染另看前端） |
| `schema-script-start/error/rejection/console` | Helper iframe 前置日志转发的卡片脚本启动、导入、语法与运行错误 |
| `schema-check` | 当时卡片、脚本开关、角色脚本许可与运行阶段 |
| `model-request/response` | Tavern 聊天补全 HTTP 边界上按请求 ID 匹配的前端消息、响应／工具调用、取消与状态 |
| `provider-request` | OpenAI／custom 分支在完成 provider／custom-body 变换后、实际发送前的脱敏请求字段（v2.x 归档采集点见 `app/engine/sillytavern/src/endpoints/backends/chat-completions.js`） |
| `parser-input/accepted/rejected` | MVU 解析器实际收到的文本及接受／拒绝结果（按页面与聊天身份关联，避免与并发请求混淆） |

v2.x 归档追踪实现见标签 `archive/v2-modded-tavern-final` 下的 `app/engine/sillytavern/src/nora-mvu-trace.js` 与 `app/engine/sillytavern/tests/nora-mvu-trace.test.mjs`（退役说明见 [ADR 0015](../adr/0015-retire-modded-tavern-and-streamline-v3-release.md)）。

<a id="liveware-startup"></a>
## Liveware 启动与入口投递

模型问候与 Hook 的 Liveware 注册解耦并行：Hook 后台负责登记并投递应用入口，模型负责文字问候，两者无固定先后顺序。

1. 网关 Hook 派生后台注册 worker 后立即返回，不阻塞对话启动。
2. worker 按有界重试拉起本地 Tavern（若用户已显式停用则尊重停用状态，不强行重启）。
3. 认证当前 Liveware 身份并核对 Tavern 与 Story Profile Apps，仅复用经核验的身份。
4. 校验资源版本、归属、隧道与既有入口 URL。
5. 向当前所有者活跃会话投递入口（若暂无活跃会话则延迟投递，不阻断注册）。
6. 发送前持久化消息 ID 供重试复用，待服务端确认后记为投递完成。

受管 `greeting.md` 引导一次纯文字问候（不调用工具、不拼接链接）；用户修改过的问候在更新时保持保留。

<a id="greeting-patch-compatibility"></a>
## 旧排序补丁的兼容处理

旧版曾通过等待问候投递再注册入口的方式排序，但 Hermes 后台化处理会导致误判未发送。现行源码 `deployment/shared/clawchat-greeting-order.patch`（安装投影为 `ops/updater/clawchat-greeting-order.patch`）用于将固定修订 `8651f7078916e60ed1da9f78ec4d1278fef49dd9` 的旧排序补丁恢复为受支持的上游行为，同时保留原有报告字段名与 `greetingPatchSha256` 校验。

- 干净的受支持上游插件保持不变；命中旧补丁时联合校验 adapter 与 storage 两处改动后暂存替换（未知或部分修改记为 `pending` 并保留原插件）。
- 替换纳入首装／更新事务的备份与回退机制，完成后需重启网关生效；旧整合环境须按新摘要重新构造。
- 目录与作者边界见 [仓库地图](../REPOSITORY.md)。

<a id="verification"></a>
## 验证入口

Liveware 与 MVU 专项验证命令统一维护于 [CONTRIBUTING 专项验证](../../CONTRIBUTING.md#专项验证)（使用 `tooling/run.mjs` 选择已准备的测试 Python）。离线回归覆盖问候延迟／失败、延迟会话投递、固定消息 ID 重试、停服保护、补丁恢复与 MVU 透传。
