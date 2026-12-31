# 运行诊断（v3.0）

本页说明 v3.0 原版 SillyTavern 边车、默认 API／遥测状态、**Liveware 启动与入口投递** 以及 **MVU／扩展诊断** 的排查方法。诊断以只读核查为先，不自动扩大为重启、重装或升级。

## v3.0 原版 SillyTavern 与边车排查

1. **进程与端口健康**：通过受管入口检查实例状态（不直接扫描源码目录）：
   - `"$TAVERN_PYTHON" -B "$HERMES_HOME/scripts/nora-instance.py" status`
   - 本地回环检查 `http://127.0.0.1:8000/version`（`st-edge-proxy.mjs` 透传至官方原版 ST `1.20.1`）。
2. **站内日志、活跃生成流与配置核验**：在诺拉对话中使用 `st.logs.read` 与 `st.config.inspect` 查看脱敏运行日志、边车原始 HTTP 生成流状态（`generationActivity`，由 `st-edge-proxy.mjs` 经本机直连回环只读端点 `/__nora_edge/generation-activity` 提供；携带 `X-Forwarded-For` / `X-Real-IP` / `Forwarded` 转发头的公网隧道访问一律返回 `404`，边车不可达时静默置 `null`）和基线配置；`502` 响应表示上游原版 ST 仍在启动或未监听内部端口。
3. **云端默认 API 状态**：查看 `<stateRoot>/vanilla-st-default-api.json`（仅记录脱敏 `keySha256`、`seededBy`、`userOverridden` 与 `overriddenReason`，绝不含明文密钥；详见 [ADR 0016](../adr/0016-cloud-default-st-api-seeding-and-user-override.md)）。
4. **匿名留存遥测状态**：通过 `nora.telemetry.manage` 查询或开关状态；检查 `<stateRoot>/telemetry-config.json` 与环境变量 `NORA_TELEMETRY=0` / `DO_NOT_TRACK=1`。

<a id="mvu-tracing"></a>
## MVU 与卡片脚本诊断

- **v3.0 原版 ST 路径**：原版 ST `1.20.1` 预装 `JS-Slash-Runner`、`ST-Prompt-Template`、`Advanced Preset`（内置 `花瓣预设 Petals v7`）与 `nora-story-ledger` 四条受保护基线扩展，其中 `MagVarUpdate`（MVU）作为全局脚本运行于预装 `JS-Slash-Runner`（酒馆助手）全局脚本库中。排查异常时优先通过 `st-mcp` 只读核验：
  - `st.play.snapshot`：一步检查角色开局、组件运行态、世界书与当前激活预设；
  - `st.worldbook.settings`（`action="mvu_settings"` / `action="mvu_entries"`）：检查 MVU 配置与条目；
  - `st.regex.registry` / `st.extension.registry`：核对角色卡正则白名单与基线／第三方扩展启停状态（已启用重前端正则受 `HEAVY_FRONTEND_REGEX_PROTECTED` 双写保护）；
  - `st.chat.read_recent` / `st.variables.manage`（`scope="local"`）：直读 `.jsonl` 楼层原生 `message.variables`（脱敏且有界；单聊 `scope="local"` 可省略 `chatFile` 自动定位当前/最新存档，`action="get"` 同步返回 `messageVariables` 与 `key` 点路径回退）；
  - `st.logs.read`：读取脱敏服务端日志及边车实时生成流状态（`generationActivity`）。
- **历史 v2.x 追踪归档**：早期魔改引擎内置的 `.nora-mvu-trace.json` 与 `/api/nora-mvu-diagnostics/*` 追踪接口已随旧引擎退役，归档实现见 Git 标签 `archive/v2-modded-tavern-final` 下的 `app/engine/sillytavern/src/nora-mvu-trace.js`（参见 [ADR 0015](../adr/0015-retire-modded-tavern-and-streamline-v3-release.md)）。

<a id="liveware-startup"></a>
## Liveware 启动与入口投递

模型问候与 Hook 的 Liveware 注册解耦并行：Hook 后台负责登记并投递应用入口，模型负责文字问候，两者无固定先后顺序。

1. 网关 Hook 派生后台注册 worker 后立即返回，不阻塞对话启动。
2. worker 按有界重试拉起本地原版 SillyTavern（若用户已显式停用则尊重停用状态，不强行重启）。
3. 认证当前 Liveware 身份并核对单一私有 `SillyTavern` 应用入口（v3.0 默认端口 `8000`，`--policy private`；严禁复活旧 `8799` 端口或已退役的 `Tavern` + `Story Profile` 双入口）。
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

Liveware、边车代理、默认 API 与遥测专项验证命令统一维护于 [CONTRIBUTING 专项验证](../../CONTRIBUTING.md#专项验证)（部署 Python 用例通过 `tooling/run.mjs` 选择已准备的测试解释器）。
