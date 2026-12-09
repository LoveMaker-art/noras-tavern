# 独立源码酒馆：安装、运行与更新

本页介绍如何通过源码单独安装 **Tavern（酒馆）** 本体——可直接配置模型、导入角色卡并游玩，不含诺拉 Agent 管理能力，也无需安装 Hermes 或 ClawChat。

- 如需安装完整版（诺拉＋酒馆），请看 [首次安装指南](install-core.md)。
- 发行版核心更新请看 [核心维护指南](maintain-core.md#update-route)（源码安装与完整核心安装请分开目录存放）。

以下命令请在运行酒馆的主机终端执行（Windows 推荐 PowerShell，使用 `npm.cmd` 可避免脚本执行策略拦截；macOS 使用“终端”；Linux 使用对应 shell）。

<a id="requirements"></a>
## 准备 Git 和 Node.js 24

| 平台 | 安装方式 |
| --- | --- |
| Windows x64 | 安装 [Git for Windows](https://git-scm.com/install/windows)（x64 Setup）和 [Node.js 24 LTS](https://nodejs.org/en/download)（x64 MSI，保留 npm 与 PATH） |
| macOS | 运行 `xcode-select --install` 安装 Git（已有可跳过），并安装 [Node.js 24 LTS](https://nodejs.org/en/download) PKG（Apple 芯片选 arm64，Intel 选 x64） |
| Linux | 安装 Git 与 [Node.js 24](https://nodejs.org/en/download)（注意不要影响其他应用依赖的环境） |

安装后重开终端检查版本（Node 主版本须为 24）：

Windows PowerShell：

```powershell
git --version
node -v
npm.cmd -v
```

macOS／Linux：

```sh
git --version
node -v
npm -v
```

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

若目录已存在且为你之前的源码安装，请直接跳至 [更新步骤](#source-update)。

<a id="build-and-start"></a>
## 安装依赖、构建并启动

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

启动后用浏览器打开终端显示的地址（默认 [http://127.0.0.1:8000/](http://127.0.0.1:8000/)；若部署在云端请通过已配置的访问入口打开）。

<a id="model-and-story"></a>
## 配置模型并开始故事

在酒馆模型设置中选择服务商，填入自己的 API Key 与模型名称（自定义服务另填 API 地址），保存验证后即可导入角色卡、创建世界开始游玩。

<a id="restart"></a>
## 停止与再次启动

在运行终端按 `Ctrl+C` 即可停止；下次使用直接进入 `app/engine/sillytavern` 运行 `npm start`（Windows 为 `npm.cmd start`），无需重新下载或装依赖。

数据默认保存在应用目录 `data/`（自定义 `dataRoot` 以实际配置为准）；参与开发调试请按 [CONTRIBUTING](../../CONTRIBUTING.md) 隔离数据与端口。

<a id="source-update"></a>
## 更新已有源码安装

仅适用于 `git clone` 方式安装的独立源码酒馆（发行版请走 [核心更新](maintain-core.md#update-route)）：

1. 结束当前生成并按 `Ctrl+C` 停止酒馆服务。
2. 备份实际数据目录（默认 `data/`）与 `config.yaml`（含密钥与私人内容，请妥善本地保管）。
3. 回到仓库根目录检查工作区干净（`git status --short` 应无输出；如有本地修改请先自行保留处理）：

```sh
git status --short
```

4. 快进拉取更新（如遇冲突请停止，勿强覆盖）：

```sh
git pull --ff-only
```

5. 重新安装依赖、构建并启动（进入 `app/engine/sillytavern`，Windows 使用 `npm.cmd`）：

```sh
npm ci
npm run build:nora
npm start
```

打开酒馆确认原有世界、会话与模型配置正常即可。

<a id="troubleshooting"></a>
## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 依赖安装报错 | 检查 Node.js 版本为 24、网络连通性与首个错误信息 |
| 8000 端口被占用 | 启动时换端口，例如 `npm start -- --port 8010`（Windows 用 `npm.cmd`），然后访问 `http://127.0.0.1:8010/` |
| 网页打不开 | 确认终端服务正在运行，并使用终端实际输出的地址 |
| 想升级为完整版（含诺拉） | 另选目录按 [首次安装指南](install-core.md) 安装，保留原源码目录与数据 |

仍有问题请提交 [脱敏反馈](https://github.com/LoveMaker-art/noras-tavern/issues)（附系统、版本与错误摘要）。
