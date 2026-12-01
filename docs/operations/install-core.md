# 首次安装 Hermes 与诺拉酒馆核心

本页用于新建完整核心实例：准备兼容 Hermes，安装 Tavern、诺拉受管内容、技能和 MCP，再配置模型及 ClawChat。已有世界和会话的实例使用[维护指南](maintain-core.md)，只安装酒馆使用[源码酒馆指南](source-tavern.md)。仅访问已部署实例时，使用它现有的对话与应用入口，无需在访问设备重新安装。

产品支持与保护边界见[能力规格](../../specs/product/README.md)；开发未发布源码见[CONTRIBUTING](../../CONTRIBUTING.md)。安装、服务健康、模型验证、配对及外部入口分别确认。

<a id="scope"></a>
## 确认安装形态与版本

| 情况 | 适用步骤 |
| --- | --- |
| 尚无 Hermes | 先准备下节环境，不用核心安装器代替 Hermes 原生安装 |
| 已有兼容 Hermes 的 Linux 本机或新云端实例 | 核对本实例路径、数据映射和原服务管理器，再安装固定核心 |
| 已有兼容 Hermes 的 Windows x64、macOS Apple 芯片或 Intel | 使用对应平台的手工示例；本轮未重新完成空白机器、真实模型和配对验收 |
| 已有诺拉、酒馆和故事数据 | 使用[更新与恢复](maintain-core.md#update-route)，不用首装覆盖原实例 |

下文固定为已发布的 **v2.6.5**，不追随 latest，也不表示当前 main 已发布。更换版本须使用该版本自己的正式资产、摘要和兼容说明；已有更高版本时不得照此示例降级。当前 [Linux 核心发布](../release-process.md)的轻量组件交付，不自动继承这个固定版本的首装清单或三平台环境准备能力。

<a id="prerequisites"></a>
## 准备环境与本实例

1. 按 [Hermes 固定版本官方安装说明](https://github.com/NousResearch/hermes-agent/blob/2237be355906fbe6065ce1815711eee52b2d646e/README.md#quick-install)准备环境。[项目对照基线](../../tooling/runtime/hermes-bootstrap.lock.json)为 Hermes 0.21.1、Python 3.11，其他组合另行核验。
2. 按[配套 ClawChat 插件说明](https://github.com/clawling/clawchat-plugin-hermes-agent/blob/8651f7078916e60ed1da9f78ec4d1278fef49dd9/docs/install.md)准备插件，并核对[固定身份](../../tooling/runtime/clawchat-bundle.lock.json)。官方页面的 latest 命令不证明安装了项目固定版本；已有兼容插件无需重装。
3. 准备 Node.js 24，确认 `node -v`。首装校验发行资产，不自动准备任意主机上的全部 Hermes、插件和连接依赖。
4. 使用原安装账户，不默认要求管理员或 sudo，不修改系统 HOME，也不借用其他实例凭据。

| 路径 | 核对内容 |
| --- | --- |
| `HERMES_HOME` | 本实例配置、凭据、人格和技能目录，不是 Hermes 源码目录 |
| `TAVERN_PYTHON` | 能加载本实例 Hermes 的实际 Python；保留虚拟环境路径，不替换为系统解释器 |
| 酒馆程序根目录 | 首装建立 `apps/tavern-runtime`、`apps/tavern-ops`、`apps/nora-mcp`，不得指向已有故事或无关安装 |

数据默认在程序根下的 `tavern-state`，显式映射时以真实 `stateRoot` 为准。示例端口为 8799，酒馆、MCP 和入口绑定须一致，不得占用其他实例端口。配置、密钥、世界和会话不属于程序资产。

运行时 `AGENTS.md` 全文受管，只保留上一版 `.bak`；自定义人格、问候及技能遵守[受管内容合同](../../specs/product/nora/skill-management/spec.md#n-16-08)，长期私人约束不要只写入受管文件。

<a id="paths-profile"></a>
## 核对路径、解释器与 profile

将下面占位符改成实际绝对路径，每条成功后再继续；不要为套示例搬动原实例绑定。普通或自定义根目录的 profile 为 `default`；已有 `<根>/profiles/<名称>` 时使用实际名称并保持原 `HERMES_HOME`，例如 `/opt/data/profiles/story` 使用 `story`。

固定版本 CLI 可能跟随 `active_profile`；仅设置 `HERMES_HOME` 或执行 `--version` 不证明后续命令选中了它，也不要修改原默认档案来绕过选择。详见[固定版本 profile 解析](https://github.com/NousResearch/hermes-agent/blob/2237be355906fbe6065ce1815711eee52b2d646e/hermes_cli/profiles.py)。

macOS／Linux：

```sh
export HERMES_HOME="/absolute/path/to/nora-home"
export TAVERN_PYTHON="/absolute/path/to/hermes-venv/bin/python"
nora_install_root="/absolute/path/to/nora-programs"
nora_profile="default"
"$TAVERN_PYTHON" -B -c 'import sys, hermes_cli; print(sys.executable); print(hermes_cli.__file__)'
"$TAVERN_PYTHON" -m hermes_cli.main --version
node -v
```

Windows PowerShell：

```powershell
$env:HERMES_HOME = 'D:\Nora\home'
$env:TAVERN_PYTHON = 'D:\Hermes\venv\Scripts\python.exe'
$noraInstallRoot = 'D:\Nora\programs'
$noraProfile = 'default'
& $env:TAVERN_PYTHON -B -c 'import sys, hermes_cli; print(sys.executable); print(hermes_cli.__file__)'
& $env:TAVERN_PYTHON -m hermes_cli.main --version
node -v
```

命名 profile 应先修改 `nora_profile`／`$noraProfile`。Hermes 无法导入、profile 与目录不能对应或环境不符时先处理前提，不新建空配置假装就绪。`--version` 仅核对版本。

<a id="fixed-release-install"></a>
## 下载、核验并安装固定核心

[v2.6.5 首装清单](https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/first-install-manifest.json)对应 bootstrap SHA256 为 `6ddd7f6c076dd831ce7765a0a59406e72fab627e4218ba3db1872b49131d78bb`，源码身份为 `4a0e17866131674c1ff03e29c5791f703a0e3957`，不等于当前文档提交。

在刚才的同一终端执行；仅在下载和摘要核验成功后执行入口，内部还会核验正式清单及组件。

macOS／Linux：

```sh
nora_work=$(mktemp -d) || exit 1
nora_bootstrap="$nora_work/first-install.py"
if curl -fL 'https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/nora-tavern-first-install-bootstrap.py' -o "$nora_bootstrap" &&
   "$TAVERN_PYTHON" -B -c 'import hashlib,sys; actual=hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest(); sys.exit(0 if actual=="6ddd7f6c076dd831ce7765a0a59406e72fab627e4218ba3db1872b49131d78bb" else "首装入口摘要不一致，停止。")' "$nora_bootstrap"
then
    "$TAVERN_PYTHON" -u -B "$nora_bootstrap" --tag v2.6.5 \
      --nora-home "$HERMES_HOME" --hermes-home "$HERMES_HOME" \
      --install-root "$nora_install_root" --port 8799 --skip-liveware --apply --confirm
fi
```

Windows PowerShell：

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $noraWork = Join-Path ([IO.Path]::GetTempPath()) ('nora-core-' + [guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $noraWork | Out-Null
    $noraBootstrap = Join-Path $noraWork 'first-install.py'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/nora-tavern-first-install-bootstrap.py' -OutFile $noraBootstrap
    if ((Get-FileHash -LiteralPath $noraBootstrap -Algorithm SHA256).Hash.ToLowerInvariant() -cne '6ddd7f6c076dd831ce7765a0a59406e72fab627e4218ba3db1872b49131d78bb') {
        throw '首装入口摘要不一致，停止。'
    }
    & $env:TAVERN_PYTHON -u -B $noraBootstrap --tag v2.6.5 --nora-home $env:HERMES_HOME --hermes-home $env:HERMES_HOME --install-root $noraInstallRoot --port 8799 --skip-liveware --apply --confirm
    if ($LASTEXITCODE -ne 0) { throw '核心安装未成功，保留原错误及恢复记录。' }
}
```

`--skip-liveware` 只把远程入口初始化留到配对之后，不跳过核心校验。`status: installed` 后仍须配置并核验模型、连接和入口。失败时保留首个错误、操作编号及恢复位置，不加 `--force-first-install`、删记录或重复提交来绕过未知状态。

<a id="installation-location"></a>
<a id="linux-cloud-installation"></a>
## 非默认目录与 Linux／云端

已有绑定优先沿用。需要声明分离的程序、数据和解释器时，将下节合并到本实例 `config.yaml`，不要覆盖其他设置：

```yaml
nora_tavern:
  installRoot: /srv/nora-programs
  stateRoot: /mnt/stories/nora-state
  hermesInstallDir: /opt/hermes
  python: /opt/hermes/.venv/bin/python
  port: 8799
  serviceOwner: external
```

这是目录映射，不是迁移命令。`installRoot` 包含 `apps/`，`stateRoot` 指向实际数据，MCP 与端口须一致；程序、技能和数据不能重叠。Windows YAML 路径可写为 `D:/Nora/programs`。需原子替换的目录应使用卷内子目录，不能直接使用卷挂载根；工具不会自动搬动旧数据。

Linux 的 systemd、容器或其他 supervisor 继续管理所属服务，不在其自动拉起服务时另启网关。源码适配、平台安装、真实模型及外部入口分别验收。

<a id="model-configuration"></a>
## 配置并验证诺拉模型

安装成功后，在交互终端运行已安装的模型向导。它复用本实例 Hermes 的服务、认证和候选验证，密钥不要写入命令参数。

macOS／Linux：

```sh
"$TAVERN_PYTHON" -B "$HERMES_HOME/skills/system/model-provider-config/scripts/configure_provider.py" --wizard
```

Windows PowerShell：

```powershell
& $env:TAVERN_PYTHON -B (Join-Path $env:HERMES_HOME 'skills\system\model-provider-config\scripts\configure_provider.py') --wizard
```

选择实际服务、认证方式和模型。自定义服务使用本人确认的 API 地址、模型 ID 和 Key；订阅／云服务遵循原生登录与地区流程，不用假 Key 代替。最后明确同意诊断验证，可能产生调用费用。

只有退出码 0 且结果含 `ok: true`、`verified: true`、`validation: api-response` 才算模型验证并保存。失败保留旧配置；保存默认不代表进行中的所有会话已经切换。酒馆文本模型在酒馆设置中另行核对，不能用诺拉回复代替。详情见[模型技能](../../nora/skills/system/model-provider-config/SKILL.md)。

<a id="connection"></a>
## 连接 ClawChat 与应用入口

1. 按 [ClawChat 官方连接码指引](https://clawling.com/zh/chat/docs/connect-code/)登录客户端，通过 Add Agent 取得本人的新连接码，不公开或使用文档演示码。
2. 使用已核对的解释器、`HERMES_HOME` 与显式 profile 运行交互式 `gateway setup`，选择 ClawChat 并按提示输入连接码。macOS／Linux：`"$TAVERN_PYTHON" -m hermes_cli.main -p "$nora_profile" gateway setup`；PowerShell：`& $env:TAVERN_PYTHON -m hermes_cli.main -p $noraProfile gateway setup`。此操作可能启动／重启所选网关，已有正常连接无需重复配对。
3. 在 ClawChat 向诺拉发送“你好”，确认实际回复。配对、模型调用和当前会话加载技能分别判断。
4. 对新实例可发送：“我授权初始化当前实例的 Tavern 和 Story Profile 应用入口。请按现有技能核对身份并复用已有 App，不创建重复入口；结果不明先查询。”由现有 `tavern-ops` 与平台技能完成，缺工具、登录或权限时报告缺项。
5. 分别打开 Tavern、Story Profile，核对酒馆、MCP 和远程入口指向同一数据实例。注册成功不等于客户端已刷新或公网可访问。

<a id="installation-acceptance"></a>
## 首装完成后

分别确认程序安装、诺拉真实回复、酒馆模型与故事、两个应用入口；保留未通过项。日常启停、日志和故障定位统一查[维护指南](maintain-core.md#runtime-services)，以后更新沿用原实例。

本次文档整理未执行空白 Windows／Mac／Linux 安装、真实账号或全部远程入口验收，不把手工步骤和静态核对写成实机通过。
