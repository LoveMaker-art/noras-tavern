<div align="center">

<p><img src="app/engine/sillytavern/public/tavern-icon-dbf4ecbd54ec.png" width="136" height="136" alt="诺拉"></p>
<h1>诺拉·酒馆</h1>
<p><strong>Nora Tavern</strong></p>
<h3>以诺拉为核心的开源角色扮演陪伴项目</h3>
<p>与专属的诺拉相处、共创，在酒馆中继续你的故事。</p>
<p>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/Contributions-welcome-777777" alt="欢迎参与贡献"></a>
</p>
<p><strong><a href="docs/operations/maintain-core.md">已有实例更新</a> · <a href="docs/operations/install-core.md">本机直装</a></strong> · <a href="#使用入口">使用入口</a> · <a href="#参与共建">参与共建</a> · <a href="README.en.md">English</a></p>

</div>

---

## 项目介绍

Nora Tavern 致力于打造一个专属的角色扮演陪伴型 Agent：**Nora（诺拉）**。自然、连续、可信的陪伴是项目的核心方向；角色扮演、创作、内容管理与维护是她按需使用的能力。

诺拉当前运行在 **Hermes Agent** 中，通过 **ClawChat** 与你对话。你可以与她闲聊、分享想法、讨论角色和共创故事，也可以按自己的意图交办具体事情。

**Tavern（酒馆）**承载具体的角色扮演游玩。它基于 **SillyTavern 二次开发**，保留复杂角色卡、世界书、脚本与扩展生态的兼容能力，以世界组织角色、会话和故事状态。诺拉通过 **Nora MCP** 在授权范围内读取和管理酒馆。

| 诺拉 Nora | 酒馆 Tavern |
| :--- | :--- |
| 与你日常交流、分享和共创的陪伴 Agent，按需使用创作、管理与维护能力。 | 你进行角色扮演的地方。角色、会话和故事状态围绕世界组织。 |

**诺拉与酒馆各有自己的入口。** 你可以直接与诺拉交流，再按需打开酒馆游玩；酒馆也可以单独安装使用。

本仓是诺拉酒馆核心仓，主要用于维护者已搭建的 **Linux 云服务器实例的核心开发、更新与恢复**，同时支持用户在本机直接安装 Hermes 和酒馆。维护内容包括诺拉、酒馆、MCP、故事档案及核心部署工具。桌面启动器已拆到独立仓库维护；云端更新与本机直装均使用独立核心入口。

## 产品预览

### 酒馆 · 电脑端

在同一界面查看世界、角色与设定，继续你的故事。

[![酒馆电脑端：世界列表、对话区与角色设定](docs/images/tavern-desktop.png)](docs/images/tavern-desktop.png)

<table>
<tr>
  <th width="50%">酒馆 · 手机端</th>
  <th width="50%">Story Profile · 故事档案</th>
</tr>
<tr>
  <td valign="top"><a href="docs/images/tavern-mobile.png"><img src="docs/images/tavern-mobile.png" width="420" alt="酒馆手机端：竖屏对话与输入界面"></a></td>
  <td valign="top"><a href="docs/images/story-profile.png"><img src="docs/images/story-profile.png" width="420" alt="Story Profile：人格设定、故事偏好与故事年表"></a></td>
</tr>
<tr>
  <td>在竖屏中阅读剧情，写下你的行动与对白。</td>
  <td>记录你的喜好与故事历程，也能调整诺拉的人设。</td>
</tr>
</table>

## 以开源为核心

我们希望你得到的不只是一个安装包，而是一个**能看懂、能自行部署、也能参与改进的项目**。

- **源码开放**：酒馆、故事档案、MCP，以及诺拉的人格、行为规则、技能与集成代码都可以在仓库中查看。
- **自行部署**：程序与数据保存在实际部署的服务器或本机，模型服务由该实例配置；已有云端实例更新、本机直装与单独酒馆分别提供文档入口。
- **共同改进**：欢迎反馈问题、完善文档、改进兼容性和提交代码；修改与再分发须遵守相应组件的开源许可证。

> 开源不等于模型调用免费。本项目不提供 API Key；使用外部模型时，对话内容会发送给你配置的模型服务，费用与数据处理规则以该服务为准。本地部署也不等于完全离线运行。

## 项目特色

### 与诺拉相处与共创

通过 ClawChat 与诺拉闲聊、分享感受，或一起讨论角色、故事与创作方向。你可以调整她的人格，Story Profile 将故事偏好提供给她，帮助接续共创。

<a id="agent-可管理"></a>
### 按需创作与授权协助

诺拉通过 Hermes Agent 使用创作和维护技能，并通过 Nora MCP 在用户授权下读取和管理酒馆中的世界、会话、角色、记忆及应用状态。

例如，你可以告诉她：

> “帮我准备一个雨夜重逢的故事。”
>
> “看看这个世界现在有哪些角色。”

### 以世界组织故事

世界不只是一张角色卡。角色设定、会话、世界书和持续变化的剧情状态围绕同一个世界保存，让你可以继续已有故事，而不必每次重新交代背景。

### 延续 SillyTavern 生态

保留复杂角色卡、世界书、Regex、Tavern Helper、MVU 等兼容能力，在已有创作生态上继续开发。不同卡片与扩展的适配范围见[插件与扩展说明](docs/product/nora.md#plugins)。

### 支持长线角色扮演

剧情账本帮助整理长对话中的故事进展；**Story Profile** 记录你的喜好，也能修改诺拉的人设。它随酒馆提供，不需要再单独安装。

<a id="安装"></a>
<a id="使用入口"></a>
## 使用、安装与更新

| 你的情况 | 从这里开始 |
| --- | --- |
| 使用已经部署好的云端诺拉酒馆 | 使用该实例已提供的 ClawChat 对话和 Tavern／Story Profile 应用入口；访问设备无需安装 Hermes 和酒馆 |
| 维护已有云端或本机实例 | [核心更新与恢复](docs/operations/maintain-core.md)，旧技能缺少独立更新入口时按[旧版本接入](docs/operations/maintain-core.md#legacy-core-entry)核对 |
| 希望在本机安装诺拉＋酒馆 | [直接安装 Hermes 与完整核心](docs/operations/install-core.md) |
| 只想安装酒馆游玩 | [单独酒馆源码安装](docs/operations/source-tavern.md)，不需要 Hermes 或诺拉 |

### 已有云端实例：使用与维护

用户通过已配置的 ClawChat 与诺拉对话，通过浏览器或平台应用入口进入酒馆。首次部署、服务管理和核心更新在运行该实例的服务器上完成，不要求每个访问者重复安装。

维护已有实例时，先检查适用核心版本，再由有权维护该实例的用户在诺拉对话中授权一次，保存任务编号并查询同一结果。更新保留原配置、世界和会话；更新核心不附带升级整个 Hermes 环境。详细步骤以[更新说明](docs/operations/maintain-core.md)为准。

### 本机直装：Nora + Tavern

**安装 Hermes 与必要环境 → 安装核心 → 配置模型 → 配对 ClawChat → 与诺拉交流，按需打开酒馆开始故事。**

完整核心包含酒馆、运行在 Hermes 中的诺拉，以及连接两者的 Nora MCP。按[本机直装说明](docs/operations/install-core.md)准备实际环境与独立实例目录，使用自己的模型服务账号和相应凭据，再验证对话及酒馆入口。本机直装沿用手工安装路径，当前 Linux 核心发布不等于重新提供三平台整合安装包。

> **运行位置**：云端部署依赖服务器服务，本机部署依赖本机服务。运行主机关机、休眠、断网或服务停止时，相应对话及应用入口可能不可用；手机和浏览器只是访问入口。

<details>
<summary>安装前还需要知道什么？</summary>

- Hermes 与酒馆按本实例的安装目录管理，先核对已有独立环境，避免覆盖无关安装。
- 项目不包含你的模型密钥；密钥在配置时由你填写，不要提交到源码仓或公开反馈中。
- 日常使用不用重新安装。需要更新时，可在诺拉对话中授权本实例的核心更新；不同安装方式分别按[更新指南](docs/operations/maintain-core.md)操作。
- 程序资产与用户配置、世界、会话分开管理。更新或恢复前核对实例，不要通过删除数据目录来绕过失败或未知状态。

</details>

### 精简版：只安装 Tavern

通过源码安装 AI 角色扮演应用本体，可以正常游玩，但不包含 Nora / Agent 管理能力。不需要安装 Hermes 或连接 IM 平台；需自行准备 Git、Node.js，文档包含获取方式和完整命令。

**[查看精简版源码安装步骤](docs/operations/source-tavern.md)**

## 文档导航

| 我想了解…… | 从这里开始 |
| :--- | :--- |
| 如何更新已有云端或本机实例 | [先选择更新方式](docs/operations/maintain-core.md#update-route) |
| 如何在本机直接安装 Hermes 与酒馆 | [Nora + Tavern 安装指南](docs/operations/install-core.md) |
| 使用边界与其他文档 | [运行与验证边界](docs/product/README.md) · [分类文档入口](docs/README.md) |
| 源码在哪里、各部分做什么 | [仓库导航](docs/REPOSITORY.md) |
| 诺拉的人格、规则和技能 | [诺拉系统](nora/README.md) |
| 如何开发、测试和打包 | [贡献指南](CONTRIBUTING.md) |
| Agent 可以管理哪些内容 | [Nora MCP 能力与边界](nora-mcp/README.md) |

## 参与共建

不只有提交代码才是贡献。真实的使用反馈、一份可复现的报错、一次文档修正，都能让项目更容易使用。

**[反馈问题与建议](https://github.com/LoveMaker-art/noras-tavern/issues)** · **[贡献指南](CONTRIBUTING.md)** · **[Discord](https://discord.gg/2fxP9uYvpV2)** · **QQ 群：904830926**

反馈时请注明系统、版本和复现步骤；发送截图或日志前，先移除 API Key、配对码与其他私人信息。

### 致谢与许可

本项目基于 **SillyTavern** 二次开发，诺拉运行于 **Hermes Agent**，可通过已适配的 IM 平台进行对话。感谢这些项目、平台及角色卡、脚本和扩展作者的贡献。

使用、修改或分发代码时，请遵守各组件随附的许可证，包括 [SillyTavern 的 AGPL-3.0 许可证](app/engine/sillytavern/LICENSE)。第三方代码与素材保留其原有许可和署名要求。
