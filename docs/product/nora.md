# Nora 运行内容与接口边界

本页说明 Nora 运行内容、授权操作及兼容边界。人格、技能与 Hook 作者源码见 [Nora 内容](../../nora/README.md)，工具接口见 [Nora MCP](../../nora-mcp/README.md)。

<a id="managed-content"></a>
## 受管内容

运行时 `AGENTS.md` 由项目全文管理，用户已有自定义人格与问候保持保留，详见 [受管文件与用户自定义](../operations/maintain-core.md#受管文件与用户自定义)。

<a id="authorized-management"></a>
## 授权操作

Nora MCP 先核对当前实例与目标对象，再复用 Tavern 后端完成读写并返回真实操作回执。可用工具清单与配置见 [Nora MCP](../../nora-mcp/README.md)。

<a id="plugins"></a>
## 插件与兼容

前端插件针对指定在线页面管理：安装后默认关闭，启用后需刷新页面生效。角色卡、Regex、Helper、模板与 MVU 均按实际版本与许可边界运行，具体接口见 [Nora MCP](../../nora-mcp/README.md)。

<a id="automatic-reflection-policy"></a>
## 自动偏好

新实例默认开启自动故事偏好整理，老用户已有关闭选择继续保留；该开关作用于偏好整理，与剧情账本、额外 MVU 模型及日常对话相互独立。详情见 [Story Profile](../../story-profile/README.md)。
