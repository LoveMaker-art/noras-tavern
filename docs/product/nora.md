# Nora 运行内容与接口边界

本页保留运行模块使用的公开说明与兼容锚点。人格、技能及 Hook 的作者入口见[Nora 内容](../../nora/README.md)，接口说明见[MCP](../../nora-mcp/README.md)。

<a id="managed-content"></a>
## 受管内容

运行 `AGENTS.md` 全文受管，已有自定义人格与问候继续保留；具体备份和更新处理见[受管文件与用户自定义](../operations/maintain-core.md#受管文件与用户自定义)。运行内容与本机工程治理文件分别维护。

<a id="authorized-management"></a>
## 授权操作

MCP 核对实例和对象后复用 Tavern 后端结果；对话中的完成描述不能替代实际保存或操作回执。当前可用动作以实例实际接口为准，见[MCP 实例配置与工具](../../nora-mcp/README.md)。

<a id="plugins"></a>
## 插件与兼容

插件管理针对指定在线页面及其受支持的前端插件目录；安装默认关闭，启用与刷新分别确认。卡片、Regex、Helper、模板与 MVU 按所用版本及运行条件验证，目录存在不证明脚本已停止或兼容任意插件。接口与执行限制见[MCP 说明](../../nora-mcp/README.md)。

<a id="automatic-reflection-policy"></a>
## 自动偏好

无选择记录时采用默认开启，保留旧版明确关闭；开关影响所有世界的偏好整理，账本、额外 MVU 和普通对话分别管理。API、资格和费用相关行为见[Story Profile](../../story-profile/README.md)。
