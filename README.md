<div align="center">

<p><img src="story-profile/public/story-profile-icon-v2.png" width="136" height="136" alt="诺拉"></p>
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

Nora Tavern 致力于打造一个专属的角色扮演陪伴型 Agent：**Nora（诺拉）**。自然、连续、可信的陪伴是核心目标；角色扮演、创作、内容管理与维护是她按需使用的能力。

诺拉运行在 **Hermes Agent** 中，通过 **ClawChat** 与你对话。你可以和她闲聊、分享感受、讨论角色和共创故事，也可以直接交办具体事情。

**Tavern（酒馆）**承载具体的角色扮演游玩。它基于 **SillyTavern 二次开发**，兼容复杂角色卡、世界书、脚本与扩展生态，以**世界（World）**组织角色、会话与剧情状态。诺拉通过 **Nora MCP** 在你的授权下读取和管理酒馆。

| 诺拉 Nora | 酒馆 Tavern |
| :--- | :--- |
| 与你日常交流、分享和共创的陪伴 Agent，按需调用创作、管理与维护能力。 | 你进行角色扮演的地方。角色、会话、世界书和剧情状态围绕世界组织。 |

**诺拉与酒馆各有入口**：日常可以直接与诺拉聊天，想玩故事时再打开酒馆；酒馆也可以单独安装使用。

本仓维护诺拉、酒馆、MCP、故事档案及核心部署工具，主要服务 **Linux 云服务器实例**的核心更新与维护，同时也支持在本机直接安装 Hermes 与酒馆（桌面端由独立仓库维护）。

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

- **源码开放**：酒馆、故事档案、MCP，以及诺拉的人格、行为规则、技能与集成代码全部公开。
- **自行部署**：程序与数据保存在你的服务器或本机，使用你自己配置的模型服务。
- **共同改进**：欢迎反馈问题、完善文档、改进兼容性和提交代码（遵守对应组件开源许可证）。

> **费用与隐私说明**：本项目不提供 API Key。使用外部模型时，对话内容会发送给你配置的模型服务，费用与数据处理以该服务商规则为准。

## 项目特色

### 与诺拉相处与共创

通过 ClawChat 与诺拉闲聊、分享感受，或一起讨论角色、故事与创作方向。你可以自由调整她的人格，Story Profile 会将有证据的故事偏好提供给她，帮助自然接续共创。

<a id="agent-可管理"></a>
### 按需创作与授权协助

诺拉通过 Hermes 技能进行制卡创作与实例维护，并通过 Nora MCP 在你的授权下读取和管理酒馆里的世界、会话、角色、记忆与应用状态。

例如，你可以直接告诉她：

> “帮我准备一个雨夜重逢的故事。”
>
> “看看这个世界现在有哪些角色。”

### 以世界组织故事

世界不只是一张角色卡。角色设定、会话、世界书和持续变化的剧情状态围绕同一个世界独立保存，让你随时无缝续玩已有故事。

### 延续 SillyTavern 生态

保留复杂角色卡、世界书、Regex、Tavern Helper、MVU 等兼容能力，支持范围见 [插件与扩展说明](docs/product/nora.md#plugins)。

### 支持长线角色扮演

剧情账本自动整理长对话的故事进展；内置 **Story Profile** 记录你的故事偏好，也提供诺拉人格编辑入口，开箱即用，无需另装。

<a id="安装"></a>
<a id="使用入口"></a>
## 使用、安装与更新

| 你的情况 | 从这里开始 |
| --- | --- |
| 使用已部署好的云端实例 | 直接打开该实例的 ClawChat 对话与 Tavern／Story Profile 入口，访问设备无需安装 |
| 维护已有云端或本机实例 | [核心更新与恢复](docs/operations/maintain-core.md)（旧版技能缺少独立更新入口时看 [旧版本接入](docs/operations/maintain-core.md#legacy-core-entry)） |
| 在本机安装诺拉＋酒馆 | [本机直装指南](docs/operations/install-core.md) |
| 只安装酒馆游玩（不含诺拉） | [独立源码酒馆](docs/operations/source-tavern.md) |

### 已有云端实例：使用与维护

日常直接通过 ClawChat 和浏览器访问即可。需要更新核心时，在诺拉对话中先检查可用版本，确认后授权更新一次并保存任务编号；更新会保留原有配置、世界与会话，不会自动升级整个 Hermes 环境。详见 [更新说明](docs/operations/maintain-core.md)。

### 本机直装：Nora + Tavern

**准备 Hermes 与环境 → 安装核心 → 配置模型 → 配对 ClawChat → 开始对话与游玩。**

完整核心包含酒馆、诺拉运行内容及 Nora MCP，按 [本机直装说明](docs/operations/install-core.md) 准备独立目录与自己的模型凭据即可。

> **运行位置提示**：服务运行在服务器（云端）或你的电脑（本机）上；主机关机、休眠或断网时，手机和浏览器将无法访问。

<details>
<summary>安装前小贴士</summary>

- 先核对已有安装目录，避免与本机其他 Hermes／酒馆实例冲突。
- 模型 API Key 仅保存在本机或你的服务器实例中，切勿提交到仓库或公开截图。
- 程序资产与用户故事数据分开存放；遇到异常先查任务与日志，无需删数据重装。

</details>

### 精简版：只安装 Tavern

仅通过源码运行角色扮演酒馆本体，无需 Hermes 或 ClawChat，适合只想体验酒馆的用户。

**[查看独立源码安装步骤](docs/operations/source-tavern.md)**

## 文档导航

| 我想了解…… | 从这里开始 |
| :--- | :--- |
| 如何更新已有云端或本机实例 | [先选择更新方式](docs/operations/maintain-core.md#update-route) |
| 如何在本机直装 Hermes 与酒馆 | [Nora + Tavern 安装指南](docs/operations/install-core.md) |
| 运行边界与全部文档目录 | [运行与验证边界](docs/product/README.md) · [分类文档入口](docs/README.md) |
| 源码目录与模块归属 | [仓库导航](docs/REPOSITORY.md) |
| 诺拉的人格、规则和技能 | [诺拉系统](nora/README.md) |
| 如何开发、测试和打包 | [贡献指南](CONTRIBUTING.md) |
| Agent 可以管理哪些内容 | [Nora MCP 能力与边界](nora-mcp/README.md) |

## 参与共建

欢迎通过真实使用反馈、可复现报错、文档改进或 PR 参与共建。

**[反馈问题与建议](https://github.com/LoveMaker-art/noras-tavern/issues)** · **[贡献指南](CONTRIBUTING.md)** · **[Discord](https://discord.gg/2fxP9uYvpV2)** · **QQ 群：904830926**

反馈时请附系统、版本和复现步骤，并先移除 API Key、连接码与其他隐私信息。

### 致谢与许可

本项目基于 **SillyTavern** 构建，诺拉运行于 **Hermes Agent**。使用、修改或分发代码请遵守各组件开源许可证，包括 [SillyTavern 的 AGPL-3.0 许可证](https://github.com/SillyTavern/SillyTavern/blob/release/LICENSE)。
