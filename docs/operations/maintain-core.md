# 已有核心实例的更新、运行与恢复（v3.0）

本页用于维护已部署在云端或本机的诺拉与原版 SillyTavern 实例（操作请在运行该实例的主机上完成）。核心更新会保留原有配置、配对、角色卡与故事进度，不会升级整个 Hermes 环境。

- 全新安装请看 [首次安装指南](install-core.md)；
- 写前快照与聊天备份／恢复请看 [备份维护指南](chat-backups.md)；
- 边车代理与 Liveware 排查请看 [运行诊断指南](diagnostics.md)；
- 工程维护与发布流程见 [维护合同](../core-maintenance.md) 与 [发布流程](../release-process.md)。

<a id="update-route"></a>
## 先选择更新入口

| 当前情况 | 推荐入口 |
| --- | --- |
| 诺拉正常在线，已装独立更新技能（含 1.x → 3.0 升级） | [正常更新](#normal-update)：先查版本，再确认更新一次 |
| 诺拉离线，或上次更新结果不明 | [查询与诊断](#offline-query)：按原任务编号查询结果，不重复提交 |
| 旧版技能提示缺少更新器或仍要求桌面启动器 | [旧版接入](#legacy-core-entry)：按固定示例完成一次性接入 |
| 已有独立部署的 Linux／macOS 主机 | [独立部署稳定入口](#standalone-core-entry)：使用原目录与解释器更新 |

更新前建议先保存正在编辑的内容并结束当前故事生成。程序升级或回退均会保留用户配置、密钥、角色卡、世界书、聊天记录与用户自定义人格／问候／遥测开关。

### 1.x 老实例升级至 v3.0 的兼容与回滚保护

- **无损迁入与只读归档**：单进程原地替换至官方原版 SillyTavern `1.20.1`（端口 `8000`）与单一 `SillyTavern` Liveware 入口；原有 `tavern-state/native` 保持只读留存，不删除旧数据，且重启后不再复活旧 `8799` 进程或旧双入口。
- **60 秒自动回滚**：启动后 60 秒健康检查失败时自动回滚至原实例；升级过程带单实例互斥锁，重复触发仅查询原任务编号。
- **桌面启动器保护**：旧桌面启动器托管实例触发 3.0 升级时会返回 `DESKTOP_SUNSET_UNSUPPORTED` 并安全中止，避免破坏桌面客户端环境。
- **升后清理（可选）**：确认 3.0 稳定运行后，可通过 `nora-updater` 引导的 `archive-legacy-state` 与 `cleanup-legacy-runtime --confirm` 按四道门禁安全归档或清理已退役运行时目录。

<a id="normal-update"></a>
## 正常更新：先检查，再确认一次

1. **检查版本**：在要更新的诺拉对话中发送：
   > “帮我检查当前诺拉和酒馆的版本以及最新可用版本，先不要安装。”
2. **确认更新**：核对返回的当前实例、目标版本及 1.x 升级变更告知无误后发送：
   > “确认把当前实例的核心更新到这个版本，保留原有配置和故事，并把本次更新任务编号发给我。”
3. **保存编号并等待完成**：更新期间诺拉可能会短暂重连，请记下返回的 `requestId` / `operationId`。重连后若未收到终态，发送：
   > “帮我查一下刚才编号为 …… 的更新任务进度，不要重新提交。”
4. **核对结果**：按下方 [结果判定](#result-status) 确认更新完成。

<a id="result-status"></a>
## 判断原任务的结果

| 返回状态 | 含义与下一步 |
| --- | --- |
| `selecting` / `downloading` / `prepared` / `applying` / `verifying` / `recovering` | 任务仍在执行，继续查询同一编号，不要重复提交 |
| `succeeded` | 核对目标核心版本与 `systemReady: true`，随后打开 `SillyTavern` 确认角色卡与故事正常 |
| `rolled-back` | 更新失败并已回退旧程序；检查原程序、配置与服务是否恢复正常 |
| `partial` | 存在未完成的迁移项，按返回提示继续处理 |
| 失败、恢复未完成、`unknown` 或查询异常 | 保留首个错误与任务编号，按 [故障定位](#troubleshooting) 排查，不要删数据重装 |

<a id="offline-query"></a>
## 无法对话或断线：终端查询与检查

若诺拉离线，先按 [日常启停](#runtime-services) 检查服务，再在已配置真实 `HERMES_HOME` 与 `TAVERN_PYTHON` 的终端运行已安装的更新技能（路径核对见 [安装指南路径章节](install-core.md#paths-profile)）：

macOS／Linux：

```sh
"$TAVERN_PYTHON" -B "$HERMES_HOME/skills/system/nora-updater/scripts/update.py" --check-environment
```

Windows PowerShell：

```powershell
& $env:TAVERN_PYTHON -B (Join-Path $env:HERMES_HOME 'skills\system\nora-updater\scripts\update.py') --check-environment
```

环境核验通过后，使用返回的绝对 `python` 路径运行同一脚本的 `--check`（查版本）或 `--status`（查最近独立任务状态），核对返回的任务编号与原编号一致。遇到错误时请保留原现场与任务记录，不要手工删除锁文件或事务目录；只有确认原任务已结束，才可重新发起新的更新。

<a id="runtime-services"></a>
## 日常使用、停止与重启

在新终端先恢复本实例的 `HERMES_HOME`、`TAVERN_PYTHON` 与 `profile`。以下命令通过统一生命周期入口控制**酒馆服务**（v3.0 原版 ST 端口 `8000` 与存量 1.x 实例均适用）：

| 操作 | macOS／Linux | Windows PowerShell |
| --- | --- | --- |
| 查看状态 | `"$TAVERN_PYTHON" -B "$HERMES_HOME/scripts/nora-instance.py" status` | `& $env:TAVERN_PYTHON -B (Join-Path $env:HERMES_HOME 'scripts\nora-instance.py') status` |
| 启动酒馆 | 同上，末尾改为 `start` | 同上，末尾改为 `start` |
| 停止酒馆 | 同上，末尾改为 `stop` | 同上，末尾改为 `stop` |

重启前先结束正在进行的故事生成，确认 `stop` 完成后再 `start`。

**诺拉网关**若由 `supervisord`、`systemd` 或容器服务管理器托管，请通过原管理器操作。手工前台运行方式（确认无其他网关运行中）：
- macOS／Linux：`"$TAVERN_PYTHON" -m hermes_cli.main -p "$nora_profile" gateway run`
- Windows PowerShell：`& $env:TAVERN_PYTHON -m hermes_cli.main -p $noraProfile gateway run`

前台停止请按 `Ctrl+C` 等待正常退出。酒馆与诺拉网关相互独立，关闭酒馆不会关闭诺拉；主机关机或休眠后将暂停远程访问。

<a id="troubleshooting"></a>
## 故障定位与日志

| 现象 | 首先检查 |
| --- | --- |
| 首装失败 | 查看首个错误、操作编号与恢复记录，不要删数据重装 |
| 本地酒馆打不开 / 502 | 运行 `nora-instance.py status` 检查端口 `8000`、边车与 ST 日志（见 [运行诊断](diagnostics.md)） |
| 诺拉不回复 | 检查本实例网关状态、ClawChat 连接与诺拉模型配置 |
| 本地正常但远程打不开 | 检查单一 `SillyTavern` Liveware 绑定、账号登录与外部隧道状态 |
| 更新失败或中断 | 按 [终端查询](#offline-query) 回查原任务状态与首个错误 |

- **v3.0 原版 ST 日志**：通过诺拉调用 `st.logs.read` 查看，或在宿主检查 `<stateRoot>/vanilla-st-runtime/` 及 `supervisord` 日志（存量 1.x 日志位于 `<stateRoot>/native-runtime/runs/production/native.log`）。
- **网关日志**：按当前 Hermes 或系统服务管理器查看（受管执行者启动的网关位于 `<noraHome>/installer/gateway.log`）。
- 反馈问题时请提供时间段、版本号与脱敏错误日志，切勿附带 API Key、连接码、私人聊天或完整备份目录。

<a id="legacy-core-entry"></a>
## 旧技能要求启动器时的一次接入

如果旧版技能提示“缺少更新器模块”或仍要求桌面启动器，按下方固定 **v2.6.5** 示例完成一次独立升级即可接入新更新器（当前版本高于 `2.6.5` 时请勿降级；其他目标版本请替换对应官方入口与摘要）。

[v2.6.5 官方 bootstrap](https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py) SHA256：

```text
3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1
```

<a id="legacy-owner-text"></a>
### 让当前诺拉执行

若旧版诺拉能正常对话并具备终端工具，可直接发送以下一次性升级指令：

> 我授权将当前实例核心更新到 v2.6.5，保留原配置、配对与故事数据。请跳过旧启动器联合更新：先确认当前版本不高于 2.6.5 并核对原 Hermes、酒馆目录和 Python，再下载 `https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py` 并核验 SHA256 为 `3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1`。生成唯一 `requestId`（UUID）告诉我，使用 `--tag v2.6.5` 与 `--request-id` 提交一次；重连后按同一编号查到 `succeeded`、`2.6.5` 且 `systemReady: true` 再汇报完成，失败则保留现场并告知原错误。

若诺拉离线，请按下方原安装账户终端步骤执行。

<a id="legacy-terminal"></a>
### 在原安装账户的终端接入

使用普通账户执行，路径始终指向原数据目录（不是桌面启动器安装位置），每一步成功后再执行下一步。

<a id="legacy-windows"></a>
#### Windows 正式桌面安装

**1. 定位原安装及 Python：**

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

**2. 下载、核验并提交一次（保存输出的目录与任务编号）：**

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

**3. 查询同一任务（新终端先填回保存的 `$noraRoot` 和 `$requestId`）：**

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

**1. 定位原安装及 Python：**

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

**2. 下载、核验并提交一次（保存输出的目录与任务编号）：**

```sh
bootstrap=$(mktemp "${TMPDIR:-/tmp}/nora-v265.XXXXXX") || exit 1
curl -fsSL 'https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/tavern-updater-bootstrap.py' -o "$bootstrap" || exit 1
actual_sha=$(shasum -a 256 "$bootstrap" | cut -d ' ' -f 1)
[ "$actual_sha" = 3036ad49e1489e5b653dd72f8218351a2652e7071f8a2a9ac7f2543546ff94b1 ] || { printf '入口摘要不一致，停止执行。\n'; exit 1; }
request_id=$("$python" -B -c 'import uuid; print(uuid.uuid4())') || exit 1
printf '请保存原数据目录：%s\n请保存本次任务编号：%s\n' "$nora_root" "$request_id"
"$python" -B "$bootstrap" --tag v2.6.5 --hermes-home "$hermes_home" --install-root "$install_root" --request-id "$request_id" --apply --confirm || { printf '提交结果需检查；保留本次编号和错误，不要重新提交。\n'; exit 1; }
```

**3. 查询同一任务（新终端先填回保存的 `nora_root`、`request_id` 与 `python`）：**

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

在最终 `event: result` 中，查看顶层 `status`、`busy`、`settled` 以及 `operation.result.version` 与 `operation.result.systemReady`，再对照 [结果判定](#result-status) 与 [更新后核对](#post-update) 确认。

<a id="standalone-core-entry"></a>
## 独立部署的稳定入口（Linux／macOS）

适用于已有独立部署的 Linux／macOS 主机（macOS 桌面安装请走上一节）。若实例采用默认目录（`~/.hermes` 或 Linux `/opt/data`）：

```sh
curl -fsSL https://github.com/LoveMaker-art/noras-tavern/releases/latest/download/install-tavern-updater.sh | sh -s -- --apply --confirm
```

若使用自定义目录与虚拟环境，请显式传入真实绝对路径：

```sh
curl -fsSL https://github.com/LoveMaker-art/noras-tavern/releases/latest/download/install-tavern-updater.sh | TAVERN_PYTHON="/absolute/path/to/venv/bin/python" sh -s -- --apply --confirm --hermes-home "/absolute/path/to/hermes" --install-root "/absolute/path/to/tavern"
```

入口会自动核验发布清单、摘要与最新含核心资源的稳定批次；Linux 更新先在临时目录就绪再切换程序，准备失败会完整保留原程序与数据。

<a id="post-update"></a>
## 更新后核对

- 任务终态为 `succeeded`，`operation.result.version` 为目标版本且 `systemReady: true`，写入进程已结束；
- 酒馆能正常读取原有角色卡、世界书、会话与模型配置，配对和用户自定义偏好／遥测开关保持不变；
- 分别打开诺拉对话与单一 `SillyTavern` 入口确认访问正常；
- 如上次更新曾触发自动回退，确认旧版健康后如需再次升级，请重新发起一次新的授权更新；
- 自动备份存放在 `<酒馆安装目录>/tavern-backups/`（可能含密钥与私人故事，切勿整体上传）。

<a id="managed-files"></a>
## 受管文件与用户自定义

- 运行时 `AGENTS.md` 由项目全文维护（请勿在其中存放长期私人规则，更新前自动保留 `AGENTS.md.bak`）；
- `SOUL.md` 与 `greeting.md` 仅在规范化 SHA-256 严格命中已知旧官方未改稿或上游默认时备份（`SOUL.md.bak`）后升级，用户改 1 字即 100% 保留并在旁侧写入参考稿（见 [ADR 0017](../adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)）；
- `config.yaml` 经 `hermes_context_hygiene.py` 幂等收敛并注册 `nora-voice-echo` 与 `nora-st-wiki`（保留用户模型、密钥、第三方插件及显式 `plugins.disabled` 选择），同时同步双分区动态知识库 `st-kb/`（20 篇操作百科 + `catalog/` 多品类品鉴图鉴）至 `$HERMES_HOME/st-kb/`；
- `telemetry-config.json`（`source: "user"`）跨升级永久保留用户关闭遥测的选择；
- 目录职责见 [仓库地图](../REPOSITORY.md)；遇到异常可提交 [脱敏反馈](https://github.com/LoveMaker-art/noras-tavern/issues)。
