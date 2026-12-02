# 已有核心实例的更新、运行与恢复

本页用于已经部署在云端或本机的诺拉与酒馆。操作应在实际运行该实例的主机完成；浏览器或 ClawChat 的访问设备不决定程序更新位置。核心更新不附带升级整个 Hermes 环境或替换独立启动器。新实例使用[首次安装](install-core.md)，Git 源码酒馆使用[源码版更新](source-tavern.md#source-update)。

产品维护与数据保护分别见[维护规格](../../specs/product/core/maintenance/spec.md)和[数据安全规格](../../specs/product/core/data-safety/spec.md)；工程实现与发行见[维护合同](../core-maintenance.md)、[发布流程](../release-process.md)。下文操作不会扩张授权或替代目标环境验收。

<a id="update-route"></a>
## 先选择更新入口

| 原安装情况 | 使用哪一节 |
| --- | --- |
| 诺拉能正常对话，已装独立更新技能 | [正常更新](#normal-update)：先检查版本，再授权提交一次 |
| 诺拉无法对话，或原任务结果不明 | [查询与诊断](#offline-query)：先找回原结果，不重装或重复更新 |
| 旧技能缺少独立更新组件、仍要求启动器 | [旧版接入](#legacy-core-entry)：固定 v2.6.5 示例，核对旧布局和摘要 |
| 已有独立 Hermes 与酒馆的 Linux／macOS 部署 | [独立部署入口](#standalone-core-entry)：使用原目录及解释器，不要求桌面 APP 在线 |
| 仅用 Git 源码运行酒馆 | [源码指南](source-tavern.md#source-update)，不使用本页的发行资产更新 |

每次更新前先确认实例、当前版本、目标版本和正式来源，保存编辑内容并结束生成。保留原目录和备份，不为符合示例改绑路径。用户配置、密钥、世界、角色、会话、账本、偏好和记忆继续保留；程序恢复不自动回退这些内容。

<a id="normal-update"></a>
## 正常更新：先检查，再授权一次

1. 在**要更新的那套诺拉**对话中发送：“检查当前这套诺拉与酒馆的核心版本和可用正式版本，先不安装。请说明当前实例、目标版本及来源；检查失败不要说已经是最新版。”
2. 核对原实例与预期目标。main、Beta 与正式版分别成立，代码合并不代表已发布或用户程序已经更新。
3. 确认后发送：“我授权把刚才核对的当前实例核心更新到该目标版本，保留原配置、配对、世界和会话。只提交一次，告诉我本次 requestId／operationId；断线后查询同一任务，不重新提交。”
4. 保存编号和目标。诺拉短暂断线或提交命令返回 0 只说明可能已受理。重连后发送：“查询刚才编号为……的原更新任务，不要重新提交。”
5. 等待终态，按[结果判定](#result-status)核对。保留首个错误及恢复结果，不用后来重试覆盖前次失败。

<a id="result-status"></a>
## 判断原任务的结果

| 返回结果 | 含义与处理 |
| --- | --- |
| `selecting`／`downloading`／`prepared`／`applying`／`verifying`／`recovering` | 仍在处理，查询同一任务，不再次安装或另起更新 |
| `succeeded` | 核对原编号、目标核心版本、对应操作结果及 `systemReady: true`，再检查实际使用 |
| `rolled-back` | 目标更新失败并发生程序回退；分别检查原程序、当前配置、两个服务及原写者是否结束 |
| `partial` | 仍有数据待迁移，不表示全部迁移完成 |
| 失败、恢复未完成、`unknown` 或查询失败 | 保留现场、编号和首个错误；结果不明不能解释为尚未执行 |
| 其他编号或缺少可核对字段 | 不用“最新任务”替代原任务，先核对实例和操作身份 |

普通程序维护不要求会话、偏好或当前配置等于旧快照。只有实际文件、恢复记录和服务结果支持时才报告恢复完成；不能保证磁盘故障、备份缺失或未知状态时旧版必然可用。

<a id="offline-query"></a>
## 无法对话或断线：先查询与检查

先按[服务与日志](#runtime-services)检查原实例。酒馆 HTTP 健康不能证明诺拉能回复，诺拉断线也不是反复重启酒馆的理由。

在已设置实际 `HERMES_HOME` 和 `TAVERN_PYTHON` 的终端运行**已安装**技能，不从 Git 作者目录操作用户安装。路径与 profile 的核对规则见[安装指南的路径章节](install-core.md#paths-profile)，已有实例只核对原绑定，不执行首装。

macOS／Linux：

```sh
"$TAVERN_PYTHON" -B "$HERMES_HOME/skills/system/nora-updater/scripts/update.py" --check-environment
```

Windows PowerShell：

```powershell
& $env:TAVERN_PYTHON -B (Join-Path $env:HERMES_HOME 'skills\system\nora-updater\scripts\update.py') --check-environment
```

（未迁移或旧版脚本调用 `skills/system/tavern-updater/scripts/update.py` 时仍由兼容委托脚本转交同一入口。）

环境核验成功后，后续使用返回的绝对 `python` 路径，保留虚拟环境路径，不改用裸 `python3`。同一技能入口的 `--check` 只检查版本，`--status` 读取最近独立任务及其规范结果；每次只执行一条状态查询，核对返回编号是否等于原编号，不新增参数来猜测查询接口。

技能缺失、环境失败或编号不符时保留错误，由熟悉该部署的人核对原任务，或在确认适用后使用下方旧版接入。不要新建状态文件、删除锁或事务目录来绕过未知状态。失败恢复使用原执行器与已核对的恢复记录，并取得对应授权；原任务结束后，只有明确请求新一次更新才重新提交。

<a id="runtime-services"></a>
## 日常使用、停止与重启

新终端先恢复实际路径及显式 profile。以下入口只控制**酒馆**：

| 操作 | macOS／Linux | Windows PowerShell |
| --- | --- | --- |
| 查看状态 | `"$TAVERN_PYTHON" -B "$HERMES_HOME/scripts/nora-instance.py" status` | `& $env:TAVERN_PYTHON -B (Join-Path $env:HERMES_HOME 'scripts\nora-instance.py') status` |
| 启动酒馆 | 同一入口，最后参数改为 `start` | 同一入口，最后参数改为 `start` |
| 停止酒馆 | 同一入口，最后参数改为 `stop` | 同一入口，最后参数改为 `stop` |

重启前结束生成，确认 `stop` 成功且原写者结束后再 `start`。地址使用实际端口，示例 `http://127.0.0.1:8799/`；状态未知时保留记录，不另起实例。

**诺拉网关**由原 systemd、容器或其他服务管理器控制。手工前台实例先确认没有其他网关，再运行 `"$TAVERN_PYTHON" -m hermes_cli.main -p "$nora_profile" gateway run`；PowerShell 使用 `& $env:TAVERN_PYTHON -m hermes_cli.main -p $noraProfile gateway run`。保留已核对的 `HERMES_HOME` 与 profile，不跟随其他默认档案。停止时在该前台终端按 Ctrl+C，等待退出。关闭酒馆不代表关闭诺拉；运行主机关机或休眠后，本机服务不能继续提供远程访问。

<a id="troubleshooting"></a>
## 故障定位与日志

| 现象 | 首先检查 |
| --- | --- |
| 首装失败 | 首个错误、操作编号和恢复结果，仍在执行时不重提，不删除数据重装 |
| 本地酒馆打不开 | 酒馆状态、实际端口及日志，不先重新配对或重启诺拉 |
| 诺拉不回复 | 本实例网关、ClawChat 连接及所选模型 |
| 本地可用但远程打不开 | 既有 App、绑定、账号和公共入口，不盲目重复 provision |
| 更新失败或中断 | 查询[原任务](#offline-query)，保留原错误和恢复结果 |

酒馆日志通常位于实际 `stateRoot/native-runtime/runs/production/native.log`，自定义 run ID 时以其记录为准。网关日志按当前 Hermes 或服务管理器读取；只有受管执行者启动的网关使用 `noraHome/installer/gateway.log`。反馈提供故障时段、版本与脱敏错误，不公开配置、Key、连接码、私人会话或整个备份目录。

<a id="legacy-core-entry"></a>
## 旧技能要求启动器时的一次接入

本节处理旧技能“缺少更新器模块”、仍要求启动器或旧联合更新拒绝核心的情况。旧技能只有在更新后才获得新逻辑，无需先更换 APP；不能借本节绕过损坏或未知的安装归属。

以下是**固定 v2.6.5** 接入示例，更新原目录核心及受管技能，保留用户内容，不替换 APP 或升级整个 Hermes。实际核心高于 2.6.5 时停止；其他目标版本须核对该版本自己的入口与摘要。[v2.6.5 官方 bootstrap](https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py)的 SHA256 为：

```text
3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1
```

<a id="legacy-owner-text"></a>
### 让当前诺拉执行

诺拉须能正常对话并具备终端工具。可发送：

> 我授权将当前这套诺拉与酒馆核心更新到 v2.6.5，保留原模型配置、配对、世界和会话。旧入口无法继续，请使用官方独立入口，不调用启动器联合更新。先核对当前版本，高于 2.6.5 则停止；根据当前实例核对原 Hermes 目录、酒馆目录和 Hermes Python，再下载 https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py ，核对 SHA256 为 3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1。提交前生成并告诉我本次 requestId（UUID），以 --request-id 传入，使用 --tag v2.6.5、原目录和原解释器提交一次更新。断线重连后只查询这个编号，不重新提交；只有任务 succeeded、实际核心为 2.6.5 且 systemReady 为 true 时才报告成功。失败时告诉我原错误和恢复结果，不删除数据或任务记录。

断线后按保存编号查询，不重新提交。诺拉不能对话时，由熟悉原部署的人核对下列终端步骤。文本依赖实际工具和执行结果，不保证一键完成；以下命令按 v2.6.5 接口及发行摘要核对，本轮没有逐段执行三平台实机验收。

<a id="legacy-terminal"></a>
### 在原安装账户的终端接入

路径始终指向原数据目录，每段成功后再继续。使用普通账户；Windows 不需要改变执行策略或额外提权。诺拉根目录不是启动器 EXE／APP 的安装位置。

<a id="legacy-windows"></a>
#### Windows 正式桌面安装

**1. 定位原安装及 Python。** 按 UTF-8 读取自选位置记录；记录损坏、磁盘离线、环境缺失或打印位置不属于原实例时停止。

```powershell
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$defaultRoot = Join-Path $env:LOCALAPPDATA 'NoraTavern'
$locationFile = Join-Path $defaultRoot 'installer\location.json'
$noraRoot = $defaultRoot
if (Test-Path -LiteralPath $locationFile) {
    $location = Get-Content -LiteralPath $locationFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($location.schema -ne 1 -or $location.scope -ne 'stable' -or
        -not [IO.Path]::IsPathRooted($location.root)) { throw '安装位置记录无法核对，请保留现场。' }
    $noraRoot = $location.root
}
$hermesHome = Join-Path $noraRoot 'hermes'
$installRoot = Join-Path $noraRoot 'tavern'
$python = Join-Path $hermesHome 'hermes-agent\venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf) -or
    -not (Test-Path -LiteralPath $installRoot -PathType Container)) { throw '原环境不完整，请停止并核对原安装。' }
"原数据目录：$noraRoot"
"原 Python：$python"
```

**2. 下载、核验并提交一次。** 在同一 PowerShell 中继续，先保存打印的根目录和 requestId。

```powershell
$bootstrap = Join-Path ([IO.Path]::GetTempPath()) ('nora-v265-' + [guid]::NewGuid().ToString() + '.py')
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py' -OutFile $bootstrap
$expected = '3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1'
if ((Get-FileHash -LiteralPath $bootstrap -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected) { throw '入口摘要不一致，停止执行。' }
$requestId = [guid]::NewGuid().ToString()
"请保存原数据目录：$noraRoot"
"请保存本次任务编号：$requestId"
& $python -B $bootstrap --tag v2.6.5 --hermes-home $hermesHome --install-root $installRoot --request-id $requestId --apply --confirm
if ($LASTEXITCODE -ne 0) { throw '提交结果需检查；保留本次编号和错误，不要重新提交。' }
```

**3. 查询同一任务。** 重新打开终端时，先赋回已保存的 `$noraRoot` 和 `$requestId`，不要新生成编号。读取本次任务保留的官方查询代码，不从正在替换的程序目录启动旧 `task.py`。

```powershell
$controlFile = Join-Path $noraRoot "installer\update-jobs\$requestId\updater-control.json"
$control = Get-Content -LiteralPath $controlFile -Raw -Encoding UTF8 | ConvertFrom-Json
$entry = Join-Path $control.opsRoot 'installer\desktop\updater-task.js'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
@{ action = 'wait'; noraHome = $control.noraHome; requestId = $requestId } |
    ConvertTo-Json -Compress | & $control.executable.path $entry
if ($LASTEXITCODE -ne 0) { throw '原任务未成功或结果尚无法核验；保留输出和编号。' }
```

<a id="legacy-macos"></a>
#### macOS 正式桌面安装

**1. 定位原安装及 Python。** 自选位置从默认目录的记录取得，不用独立 Hermes 的 `~/.hermes` 猜测。打印结果与原记录、Hermes 及酒馆目录冲突时停止。

```sh
nora_root="$HOME/Library/NoraTavern"
location_file="$nora_root/installer/location.json"
if [ -f "$location_file" ]; then
    [ "$(/usr/bin/plutil -extract schema raw -o - "$location_file")" = 1 ] || exit 1
    [ "$(/usr/bin/plutil -extract scope raw -o - "$location_file")" = stable ] || exit 1
    nora_root=$(/usr/bin/plutil -extract root raw -o - "$location_file") || exit 1
fi
case "$nora_root" in /*) ;; *) printf '安装位置记录无效，请停止。\n'; exit 1 ;; esac
hermes_home="$nora_root/hermes"
install_root="$nora_root/tavern"
python="$hermes_home/hermes-agent/venv/bin/python"
[ -x "$python" ] && [ -d "$install_root" ] || { printf '原环境不完整，请停止并核对原安装。\n'; exit 1; }
printf '原数据目录：%s\n原 Python：%s\n' "$nora_root" "$python"
```

**2. 下载、核验并提交一次。** 在同一终端继续，保存原数据目录和 requestId。

```sh
bootstrap=$(mktemp "${TMPDIR:-/tmp}/nora-v265.XXXXXX") || exit 1
curl -fsSL 'https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py' -o "$bootstrap" || exit 1
actual_sha=$(shasum -a 256 "$bootstrap" | cut -d ' ' -f 1)
[ "$actual_sha" = 3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1 ] || { printf '入口摘要不一致，停止执行。\n'; exit 1; }
request_id=$("$python" -B -c 'import uuid; print(uuid.uuid4())') || exit 1
printf '请保存原数据目录：%s\n请保存本次任务编号：%s\n' "$nora_root" "$request_id"
"$python" -B "$bootstrap" --tag v2.6.5 --hermes-home "$hermes_home" --install-root "$install_root" --request-id "$request_id" --apply --confirm || { printf '提交结果需检查；保留本次编号和错误，不要重新提交。\n'; exit 1; }
```

**3. 查询同一任务。** 新终端先恢复保存的 `nora_root`、`request_id` 和原 `python`，不要生成新编号。

```sh
"$python" -B - "$nora_root/installer/update-jobs/$request_id/updater-control.json" "$request_id" <<'PY'
import json
from pathlib import Path
import subprocess
import sys

control = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
entry = Path(control['opsRoot']) / 'installer/desktop/updater-task.js'
query = {'action': 'wait', 'noraHome': control['noraHome'], 'requestId': sys.argv[2]}
result = subprocess.run([control['executable']['path'], str(entry)],
                        input=json.dumps(query), text=True, encoding='utf-8', check=False)
raise SystemExit(result.returncode)
PY
```

两个平台的最终 `event: result` 中，顶层 `status` 是任务状态，`busy`、`settled` 表示写入是否结束；实际版本和系统结果位于 `operation.result.version`、`operation.result.systemReady`。按[结果判定](#result-status)和[更新后核对](#post-update)确认；缺字段、失败、仍在写入或记录读取失败时保留原编号，不另起更新。

<a id="standalone-core-entry"></a>
## 独立部署的稳定入口（Linux／macOS）

本节面向已有独立部署，使用最新稳定核心入口，**不能用来猜测 macOS 桌面的默认目录**。在原部署主机核对实际 `HERMES_HOME`、酒馆根目录和 Hermes Python；Windows 不运行此 shell 入口，更新器不要求桌面 APP 在线。

仅当既有默认位置确实属于原实例时使用：

```sh
curl -fsSL https://github.com/LoveMaker-art/noras-tavern/releases/latest/download/install-tavern-updater.sh | sh -s -- --apply --confirm
```

未设置 `HERMES_HOME` 时，bootstrap 通常查找 `~/.hermes`；Linux 已有 `/opt/data/skills` 布局时采用 `/opt/data`。不符合原安装就不要使用无参数示例。自定义位置和解释器应明确填写，下面三个绝对路径都是占位符：

```sh
curl -fsSL https://github.com/LoveMaker-art/noras-tavern/releases/latest/download/install-tavern-updater.sh | TAVERN_PYTHON="/absolute/path/to/venv/bin/python" sh -s -- --apply --confirm --hermes-home "/absolute/path/to/hermes" --install-root "/absolute/path/to/tavern"
```

该入口核验发布目录、bootstrap 摘要和目标代码后提交。保存返回编号并查询同一结果；尚未发布的分支修复不会进入公开下载。稳定核心入口不会因后来只发布 APP 而选用缺少核心资源的 APP-only 批次。

Linux 原生 2.x 更新先在临时目录准备并核对依赖，成功后才停原服务及替换程序；准备失败保留原程序和数据。旧 Python 版迁移还受原服务归属与数据格式约束，不能将原生 2.x 证据外推到全部 1.x 部署。

<a id="post-update"></a>
## 更新后核对与恢复边界

- 原编号与目标一致，任务终态为 `succeeded`，实际核心版本符合目标且 `systemReady: true`，任务及写者已经结束；固定旧版示例的目标为 **2.6.5**。下载完成、清单存在、提交退出或窗口重开不代替这些结果。
- 酒馆能读取原世界、会话和模型配置；当前配对与偏好保留。程序回退不应回退用户新写的故事。
- 使用诺拉与远程应用时，分别核对真实回复、Tavern 和 Story Profile 入口。
- 若上次失败事务刚恢复，先确认旧版健康及数据；恢复完成不表示本次已升级，之后的新更新仍需重新明确授权。
- 失败或部分迁移时记录首个错误、编号、恢复状态和未通过项，不删数据重装。备份位于 `<酒馆安装目录>/tavern-backups/`，可能包含 Key 和私人会话，不上传整个目录。

<a id="managed-files"></a>
## 受管文件与用户自定义

运行时 `AGENTS.md` 由项目全文管理；自定义人格与开场问候按[受管内容合同](../../specs/product/nora/skill-management/spec.md#n-16-08)处理。核对[部署职责](../REPOSITORY.md)；旧配置管理原文仍可在 `09b9895:docs/launcher-managed-files.md` 追溯。

本文整理已有操作与判定条件，没有重新完成历史升级、目标机器恢复、真实模型或外部入口验收。仍有问题时提交[脱敏反馈](https://github.com/LoveMaker-art/noras-tavern/issues)。
