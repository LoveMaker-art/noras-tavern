# 首次安装 Hermes 与诺拉酒馆核心

本页用于新建完整核心实例：准备 Hermes，安装 Tavern、诺拉运行内容、技能和 MCP，然后配置模型并配对 ClawChat。

- 已有实例升级或排查，请看 [核心维护指南](maintain-core.md)。
- 只想安装酒馆游玩（不含诺拉），请看 [独立源码酒馆](source-tavern.md)。
- 仅使用他人已部署好的云端实例，直接打开对话与网页入口即可，无需本地安装。

<a id="scope"></a>
## 确认安装场景与版本

| 你的情况 | 建议做法 |
| --- | --- |
| 还没装 Hermes | 按下一节先准备 Hermes、ClawChat 插件和 Node.js 24 |
| 已有兼容 Hermes（Linux 云端或本机） | 核对本实例路径与服务管理器后安装固定版本核心 |
| Windows x64 / macOS（Apple 芯片或 Intel） | 参考下方对应平台的 PowerShell / Shell 命令 |
| 已有诺拉、酒馆和故事数据 | 改走 [核心更新指南](maintain-core.md#update-route)，避免覆盖原数据 |

下文以已发布的稳定版本 **v2.6.5** 为例（若你实例当前版本更高，请勿降级；安装其他版本请使用对应版本的官方清单与 SHA256）。

<a id="prerequisites"></a>
## 准备环境与本实例

1. 按 [Hermes 官方安装说明](https://github.com/NousResearch/hermes-agent/blob/2237be355906fbe6065ce1815711eee52b2d646e/README.md#quick-install) 安装 Hermes（项目参考基线为 Hermes 0.21.1 + Python 3.11，见 [hermes-bootstrap.lock.json](../../tooling/runtime/hermes-bootstrap.lock.json)）。
2. 按 [ClawChat 插件说明](https://github.com/clawling/clawchat-plugin-hermes-agent/blob/8651f7078916e60ed1da9f78ec4d1278fef49dd9/docs/install.md) 安装插件（参考版本见 [clawchat-bundle.lock.json](../../tooling/runtime/clawchat-bundle.lock.json)，已有兼容插件无需重装）。
3. 准备 **Node.js 24**（运行 `node -v` 确认）。
4. 使用日常运行账户操作即可，不需要额外 `sudo` 或管理员权限。

先核对本实例的 3 个关键路径：

| 路径 | 说明 |
| --- | --- |
| `HERMES_HOME` | 本实例的配置、凭据、人格与技能目录（不是 Hermes 源码目录） |
| `TAVERN_PYTHON` | 能导入本实例 `hermes_cli` 的虚拟环境 Python 可执行文件 |
| 酒馆程序根目录 | 首装会建立 `apps/tavern-runtime`、`apps/tavern-ops`、`apps/nora-mcp`，请选用独立新目录 |

故事数据默认位于程序根下的 `tavern-state`（可通过 `stateRoot` 自定义）；示例端口为 `8799`，确保未被本机其他实例占用。运行时 `AGENTS.md` 由项目托管，自定义人格与问候会保留（详见 [受管文件说明](maintain-core.md#受管文件与用户自定义)）。

<a id="paths-profile"></a>
## 核对路径、解释器与 profile

将下方占位符替换为你的真实绝对路径。若使用自定义 profile 目录（如 `<根>/profiles/story`），将 `nora_profile` 改为对应名称（如 `story`）；普通根目录保持 `default`。固定版本 CLI 请始终显式传入 `-p` 参数（详见 [Hermes profile 解析](https://github.com/NousResearch/hermes-agent/blob/2237be355906fbe6065ce1815711eee52b2d646e/hermes_cli/profiles.py)）。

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

确认上述命令全部成功输出 `hermes_cli` 路径、Hermes 版本和 Node 24 版本后再继续。

<a id="fixed-release-install"></a>
## 下载、核验并安装固定核心

[v2.6.5 首装清单](https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/first-install-manifest.json) 对应的 bootstrap SHA256 为 `6ddd7f6c076dd831ce7765a0a59406e72fab627e4218ba3db1872b49131d78bb`（对应源码提交 `4a0e17866131674c1ff03e29c5791f703a0e3957`）。在刚才的同一终端执行：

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

> `--skip-liveware` 会把远程入口初始化留到配对 ClawChat 之后执行。若安装中断或报错，请保留首个报错信息与操作编号排查，不要强制重装或删除记录。

<a id="installation-location"></a>
<a id="linux-cloud-installation"></a>
## 非默认目录与 Linux／云端说明

如需将程序、故事数据与解释器分开放置，可将下段配置合并到本实例 `config.yaml`（保留其他已有项；需原子替换的目录请使用卷内子目录，不要直接用挂载根）：

```yaml
nora_tavern:
  installRoot: /srv/nora-programs
  stateRoot: /mnt/stories/nora-state
  hermesInstallDir: /opt/hermes
  python: /opt/hermes/.venv/bin/python
  port: 8799
  serviceOwner: external
```

若 Linux 云端已由 `systemd`、容器或其他 supervisor 管理服务，请继续由原管理器启停，无需重复手动拉起网关。

<a id="model-configuration"></a>
## 配置并验证诺拉模型

安装完成后，运行交互式模型向导配置诺拉使用的模型（复用本实例 Hermes 认证与服务配置，密钥通过交互安全输入）：

macOS／Linux：

```sh
"$TAVERN_PYTHON" -B "$HERMES_HOME/skills/system/model-provider-config/scripts/configure_provider.py" --wizard
```

Windows PowerShell：

```powershell
& $env:TAVERN_PYTHON -B (Join-Path $env:HERMES_HOME 'skills\system\model-provider-config\scripts\configure_provider.py') --wizard
```

按提示选择服务商、认证方式与模型，并同意执行一次 API 连通性验证（会产生极少量测试调用）。看到 `ok: true`、`verified: true` 与 `validation: api-response` 即表示保存成功；酒馆内写故事用的文本模型可在打开酒馆后再按需配置。更多说明见 [模型配置技能](../../nora/skills/system/model-provider-config/SKILL.md)。

<a id="connection"></a>
## 连接 ClawChat 与应用入口

1. 按 [ClawChat 连接码指引](https://clawling.com/zh/chat/docs/connect-code/) 登录客户端，点击 **Add Agent** 获取连接码。
2. 在同一终端运行交互式配对命令，选择 ClawChat 并输入连接码：
   - macOS／Linux：`"$TAVERN_PYTHON" -m hermes_cli.main -p "$nora_profile" gateway setup`
   - Windows PowerShell：`& $env:TAVERN_PYTHON -m hermes_cli.main -p $noraProfile gateway setup`
3. 在 ClawChat 中向诺拉发送“你好”，确认能正常收到回复。
4. 如需初始化远程应用入口，可在对话中告诉诺拉：“帮我初始化当前实例的 Tavern 和 Story Profile 应用入口（优先复用已有入口）。”
5. 分别打开 Tavern 与 Story Profile 确认正常进入。

<a id="installation-acceptance"></a>
## 安装完成后

确认诺拉对话、酒馆模型配置与应用入口均正常即可开始使用。日常启停、日志排查与后续更新见 [核心维护指南](maintain-core.md#runtime-services)。
