# 独立源码酒馆：安装、运行与更新

本页只安装 Tavern，本体可配置模型、导入角色卡和开始故事，不包含诺拉的 Agent 管理能力，也不要求 Hermes 或 ClawChat。完整核心使用[首次安装](install-core.md)，发行资产安装的已有核心使用[维护指南](maintain-core.md#update-route)。两种安装各用自己的目录；改用完整版不承诺自动迁移当前源码数据，不要先删除旧目录。

所有命令都在实际运行酒馆的主机执行。Windows x64 使用 PowerShell 或 Windows Terminal；macOS 从“访达 → 应用程序 → 实用工具 → 终端”打开；Linux 使用本机或服务器终端。上一条成功后再执行下一条，Windows 用 `npm.cmd` 避免 `npm.ps1` 的策略拦截，无需修改执行策略。

<a id="requirements"></a>
## 准备 Git 和 Node.js 24

| 平台 | 准备方式 |
| --- | --- |
| Windows x64 | [Git for Windows](https://git-scm.com/install/windows) 选择 x64 Setup；[Node.js](https://nodejs.org/en/download) 选择 24 LTS、Windows x64 的 MSI，保留 npm 与 PATH 选项 |
| macOS | 按下方命令安装含 Git 的 Apple Command Line Tools；[Node.js](https://nodejs.org/en/download) 选择 24 LTS 的 PKG，Apple 芯片选 arm64、Intel 选 x64 |
| Linux | 在目标系统准备 Git，并从 [Node.js 官方入口](https://nodejs.org/en/download)选择适用的 24 版本方案，不替换其他应用正在使用的环境 |

macOS 已安装 Command Line Tools 时无需重复安装，参见 [Git 官方说明](https://git-scm.com/install/mac)：

```sh
xcode-select --install
```

安装后重开终端，Windows 核对：

```powershell
git --version
node -v
npm.cmd -v
```

macOS／Linux 核对：

```sh
git --version
node -v
npm -v
```

三条命令都应显示版本，Node 主版本须为 24。npm 随 Node 安装；找不到命令时先检查安装与 PATH，再继续。本页的平台步骤不等于本轮已完成各平台实机验收。

<a id="source-checkout"></a>
## 下载源码

Windows：

```powershell
New-Item -ItemType Directory -Force "$HOME\Projects" | Out-Null
Set-Location "$HOME\Projects"
git -c core.longpaths=true clone --config core.longpaths=true https://github.com/LoveMaker-art/noras-tavern.git
Set-Location "noras-tavern\app\engine\sillytavern"
```

macOS／Linux：

```sh
mkdir -p "$HOME/Projects"
cd "$HOME/Projects"
git clone https://github.com/LoveMaker-art/noras-tavern.git
cd noras-tavern/app/engine/sillytavern
```

如果 `noras-tavern` 已存在，不删除旧目录；先核对用途，已有源码安装使用[更新步骤](#source-update)。

<a id="build-and-start"></a>
## 安装依赖、构建并启动

依赖安装可能需要几分钟，每条成功后再执行下一条。

Windows：

```powershell
npm.cmd ci
npm.cmd run build:nora
npm.cmd start
```

macOS／Linux：

```sh
npm ci
npm run build:nora
npm start
```

浏览器使用终端给出的地址，默认 [http://127.0.0.1:8000/](http://127.0.0.1:8000/)，修改端口时以实际输出为准。服务器的回环地址指服务器自身，外部设备须使用该部署已有的访问入口；不要双击源码 HTML 文件。

<a id="model-and-story"></a>
## 配置模型并开始故事

在酒馆模型设置中选择服务商，填写自己的 API Key 和模型名称；自定义服务还需 API 地址。保存并确认模型可用后，再导入角色卡、创建世界和对话。安装不附赠模型额度，密钥由本人服务商提供。

<a id="restart"></a>
## 停止与再次启动

在前台终端按 Ctrl+C 停止；再次使用时重新打开终端，无需重新下载或安装依赖。

Windows：

```powershell
Set-Location "$HOME\Projects\noras-tavern\app\engine\sillytavern"
npm.cmd start
```

macOS／Linux：

```sh
cd "$HOME/Projects/noras-tavern/app/engine/sillytavern"
npm start
```

前台运行时保持终端开启；已有服务管理器的部署沿用原管理器，不另启第二个实例。主机关机、休眠或服务停止后，酒馆不能继续提供服务，调用外部模型还需网络。

数据默认在应用目录 `data/`，自定义 `dataRoot` 时以实际配置为准。运行源码、做改动或验证工程时，按 [CONTRIBUTING](../../CONTRIBUTING.md)隔离数据和端口。

<a id="source-update"></a>
## 更新已有源码安装

本节只适用于 `git clone` 安装，不代替发行核心的[事务更新](maintain-core.md#update-route)。

1. 结束生成，在原运行终端按 Ctrl+C，确认原服务退出。
2. 备份实际数据目录与 `config.yaml`；默认数据为应用目录下 `data/`，备份可能含密钥和私人内容，不公开上传。
3. 进入仓库根目录，检查本地修改。

Windows：

```powershell
Set-Location "$HOME\Projects\noras-tavern"
git status --short
```

macOS／Linux：

```sh
cd "$HOME/Projects/noras-tavern"
git status --short
```

`git status --short` **没有输出才继续**。有改动时先保留并核对用途，不强制重置或删文件清除提示。

4. 快进获取当前分支更新：

```sh
git pull --ff-only
```

冲突或分支分叉时停止，不继续构建，不强制覆盖。

5. 成功后重新准备依赖、构建与启动。

Windows：

```powershell
Set-Location "app\engine\sillytavern"
npm.cmd ci
npm.cmd run build:nora
npm.cmd start
```

macOS／Linux：

```sh
cd app/engine/sillytavern
npm ci
npm run build:nora
npm start
```

打开酒馆，核对原世界、会话及模型配置。这条流程跟随仓库当前分支，不等同于固定发行制品的核心更新。

<a id="troubleshooting"></a>
## 遇到问题

| 现象 | 处理 |
| --- | --- |
| 依赖安装失败 | 核对 Node.js 24、网络及第一处错误，不继续执行后面的启动命令 |
| 8000 端口被占用 | Windows 用 `npm.cmd start -- --port 8010`，macOS／Linux 用 `npm start -- --port 8010`，在运行主机打开 [http://127.0.0.1:8010/](http://127.0.0.1:8010/) |
| 网页打不开 | 核对终端服务仍在运行，使用实际输出的地址 |
| 希望换成完整版 | 另行[安装完整核心](install-core.md)，保留原源码目录与数据，不假定自动迁移 |

仍有问题时[提交反馈](https://github.com/LoveMaker-art/noras-tavern/issues)，附系统、版本与脱敏错误。工程调试和验证命令由 [CONTRIBUTING](../../CONTRIBUTING.md)维护。
