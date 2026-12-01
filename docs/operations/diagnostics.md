# 运行诊断

本页按故障所在环节说明 MVU 采集和 Liveware 启动／入口投递。先区分模型请求、解析、资源注册和消息确认各自的结果，再定位对应来源；诊断开关不改变 MVU 的模型选择、输出协议、校验、重试或持久化策略。

<a id="mvu-tracing"></a>
## MVU 诊断采集

### 开启、停止与容量

在目标用户的数据根中设置 `.nora-mvu-trace.json`，填写待复现的确切 `chatId` 与毫秒 Unix 时间戳 `expiresAt`；到期时间最多在未来 24 小时内。它不是模型配置，也没有公开写入端点。删除该文件或将 `expiresAt` 设为零即可停止服务端采集；开启或关闭后刷新页面。

已认证的 `/api/nora-mvu-diagnostics/trace-config` 读取配置，`/trace` 接收追踪事件，既有 `/recent` 读取这些记录。记录只写入该用户的 `nora-telemetry/mvu-diagnostics*.ndjson`：活跃文件默认 2 MiB，另保留一次轮转，目录及文件使用私有权限。每个配置到期窗口服务端最多接收 600 条追踪事件，每个页面最多发送 120 条。

字段经过脱敏和容量限制，隐藏推理、请求头、凭据及内联媒体不保存；发生截断时记录明确标记截断，不能把它描述为完整采集。采集失败不得中断游玩，响应流字节、写入返回值和错误保持原样。私有请求标记即使在采集关闭时也会在模型分发前移除；只有选定聊天的 Nora MVU 请求进入该采集范围。

### 事件能证明什么

| 事件 | 可核对的环节与限制 |
| --- | --- |
| `schema-module-loaded`、`schema-register-start/complete`、`schema-query-received/answered` | 本地 schema 模块加载和注册回调；不能据此认定界面已渲染 |
| `schema-script-start/error/rejection/console` | Helper iframe 的日志前置代码在卡片模块导入前运行，可转发选中 schema 脚本的启动、导入、语法及运行错误；前置代码自身未加载时无法报告，缺事件本身不能诊断根因 |
| `schema-check` | 当时的卡片、脚本开关、角色脚本授权和运行阶段 |
| `model-request/response` | Tavern 聊天补全 HTTP 边界上匹配请求 ID 的前端消息、可见响应／工具调用、取消、HTTP 状态和结束原因；后端 provider 变换可能发生在请求边界采集之后 |
| `provider-request` | 现有 OpenAI／custom 聊天补全分支在实际 HTTP 发送前，对完成 provider／custom-body 变换的请求体选定字段采集；保留脱敏、限长和截断限制，不代表所有 provider 分支都有此事件 |
| `parser-input/accepted/rejected` | MVU 解析器实际收到的内容和接受／拒绝结果；事件带有页面及聊天身份，不能只按时间先后把并发解析事件归到某个网络请求 |

`provider-request` 的采集点位于[聊天补全后端](../../app/engine/sillytavern/src/endpoints/backends/chat-completions.js) 实际发送之前；[追踪实现](../../app/engine/sillytavern/src/nora-mvu-trace.js) 只提取既有允许字段，[现有回归](../../app/engine/sillytavern/tests/nora-mvu-trace.test.mjs) 核对变换后内容及原请求体保持不变。诊断正文不新增采集能力或模型权限。

<a id="liveware-startup"></a>
## Liveware 启动与入口投递

模型问候和 Hook 的 Liveware 注册彼此独立。注册不等待 `bootstrap_sent` 或模型成功回复；初始入口由 Hook 投递，模型负责文字问候，两者没有固定送达顺序。

1. 网关 Hook 启动一个后台注册 worker 后返回。
2. worker 按既有有界重试启动本地 Tavern。由既有启动器管理的实例保留用户停用选择，不重启用户已停止的 Tavern。
3. 认证当前 Liveware 身份，核对并协调 Tavern 与 Story Profile Apps；仅复用核验过的身份，不信任克隆的 ID。
4. 核对当前资源版本、归属、隧道和既有启动器 URL。
5. 向当前所有者的激活会话发送已核验入口。缺少会话只延迟投递，不阻止注册。
6. 发送前持久化消息 ID，重试复用该 ID；只有服务器确认后才记为投递完成。

问候继续由官方 ClawChat／Hermes 消息路径处理。worker 不生成、不重发，也不把模型问候标记为已投递。受管 `greeting.md` 只请求一次不调用工具、不含 Tavern 链接的最终文字回复；不包含 Python 命令，不查询或发送应用入口，提及独立入口卡片时也不假定它出现的位置或先后。

没有新增发送确认排序机制。两个可选入门故事仍在问候中，导入是之后由用户单独请求的动作。用户修改过的问候继续按既有安装保留策略处理，不静默覆盖。这些安排不改变人格文件、角色卡、模型设置、会话或激活记录；无工具／无链接属于提示约束，不能冒充运行时强制机制。

<a id="greeting-patch-compatibility"></a>
## 旧排序补丁的兼容处理

旧实现等待问候投递再注册并发送入口，且立即读取发送计数，假定问候处理器已结束模型轮次；Hermes 可以将工作放入后台后返回，因此这一检查可能把稍后已投递的问候仍记为未发送。

当前作者源为 `deployment/shared/clawchat-greeting-order.patch`，投影后的兼容安装路径为 `ops/updater/clawchat-greeting-order.patch`。它撤销针对 ClawChat 固定修订 `8651f7078916e60ed1da9f78ec4d1278fef49dd9` 的已知 Nora 排序补丁；旧文件名、报告状态和 `greetingPatchSha256` 字段保留，新的摘要表示独立启动版本。两种路径不构成两份可编辑源码。

- 干净的受支持上游插件文件保持不变；已应用旧补丁的文件先暂存为受支持上游行为。
- adapter 和 storage 两项改动一起核对。未知或部分修改报告 pending，并保留已安装插件。
- 替换由既有首装／更新事务负责备份和回退；暂存 helper 不负责重启网关，完成替换后仍需网关重启。
- 既有 bundle 清单必须符合新摘要；旧整合运行环境需要重新构造，不能仅改标签或继续复用并声称已经含修复。

官方插件自己的 bootstrap 记账仍由官方插件负责，Nora 不再将其解释为投递确认或 App 注册前提。作者源和安装布局的完整边界见[仓库地图](../REPOSITORY.md)。

<a id="verification"></a>
## 验证与证据边界

环境准备及精确验证命令唯一维护于 [CONTRIBUTING 的专项验证](../../CONTRIBUTING.md#专项验证)。Liveware 检查使用源码助手选择已准备的 Python；不能用任意裸解释器替代绑定环境。

相关测试覆盖延迟／失败／未发送的问候、会话尚未可用时先注册、已核验所有者的 Hook 投递、注册失败、固定消息 ID 的确认重试、worker 锁、停服选择、上游恢复、部分补丁拒绝、bundle 指纹与更新回退。MVU 测试验证采集和透传行为，离线测试不能替用户原页面复现故障。

本页不登记任何一次历史测试数量或部署成功。真实全新安装、云端注册、入口投递、打开入口、模型实际遵循问候约束及目标页面仍需按其环境验收；本页不改变独立启动器的安装完成条件。
