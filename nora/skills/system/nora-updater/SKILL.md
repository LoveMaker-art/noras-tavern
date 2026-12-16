---
name: nora-updater
description: "Check or update the unified Nora + official SillyTavern core, deliver mandatory pre-upgrade sunset disclosures for legacy 1.x instances, read maintenance status, and run owner-confirmed legacy archive/cleanup commands. Do NOT use for SillyTavern extensions, presets, or ordinary troubleshooting (use tavern or tavern-ops)."
version: 4.0.1
author: Tavern Project
license: AGPL-3.0-only
metadata:
  hermes:
    category: system
    requires_tools: [terminal]
---

# Nora Updater

Use for checks, owner-authorized updates of the unified 2.0 Nora core (including
the managed official zero-modification SillyTavern runtime on cloud instances),
reading maintenance results, and running owner-confirmed legacy asset commands.

## Unified 2.0 core scope and retirement policy

- **Unified cloud core**: Cloud core updates now package and deliver the
  official zero-modification SillyTavern (`1.19.1`, default port `8000`)
  together with Nora's skills, MCP manager, and operations scripts in one
  release. Do not refuse a cloud Nora 2.0 SillyTavern core update as a separate
  product. Only completely external, unmanaged third-party SillyTavern
  installations outside this Nora instance remain separate.
- **Legacy NoraTavern permanently retired**: The legacy 1.x forked NoraTavern
  backend (port `8799`) and legacy Story Profile web UI are permanently retired.
  They are **never** packaged or offered inside `nora-skill-library` (which
  hosts only lightweight pure skills ≤10 MB). If the owner asks to reinstall
  legacy NoraTavern via the skill library, explain this clearly.
- **Desktop 1.x protection (`DESKTOP_SUNSET_UNSUPPORTED`)**: Managed 1.x
  desktop installations have ended iteration for 2.0 sunset releases. When a
  release includes `vanillaSt`, the updater rejects a managed desktop instance
  before stopping services or writing files with `DESKTOP_SUNSET_UNSUPPORTED`,
  leaving the local 1.x installation untouched.

## Pre-upgrade sunset disclosures (mandatory before `--apply --confirm`)

Before executing `--apply --confirm` on a legacy 1.x cloud instance (where
`runtimeMode != "vanilla-st"`), Nora **must** explain all 4 items below in
plain, player-friendly language (avoid internal terms such as `dataRoot`,
`manifest.json`, `JSONL`, `CSRF`, `MCP`, `supervisord`) and wait for the
owner's explicit confirmation in this conversation. 面向玩家转述时，请将版本统一表述为「新版原版 SillyTavern（v3.0）」，并用自然日常的说法替代下方参考条款里的文件名、端口号和内部名称（例如说“你原来给诺拉设的性格、偏好和开场白都会保留”，不要直接念出 `SOUL.md`、`USER.md`、`greeting.md`、`8000` 端口或技能包名）：

1. **底座统一切换为官方原版 SillyTavern**：酒馆底座将切换为官方零魔改原版
   SillyTavern（端口 `8000`）；旧版魔改 NoraTavern 彻底退役，不会放进技能库
   （`nora-skill-library`）。
2. **旧数据原地只读冷归档、内容无损迁入**：旧版数据目录原地只读留存、绝不自动
   删除；你原有的角色卡、聊天记录、世界书、预设与模型配置会无损迁入新目录，
   后续随时可以打包导出旧数据归档。
3. **入口合并为单一入口**：旧的 `Tavern` 与 `Story Profile` 两个入口将被注销，
   合并为一个单一的 `SillyTavern` 入口。
4. **故事档案随旧版退役、诺拉与你的既有设定完整保留**：旧版故事档案
   （Story Profile）网页随旧版一并下线退役；你原有的诺拉人设（`SOUL.md`）、
   用户档案（`USER.md`）与开场设定（`greeting.md`）完整保留，不会被清空。
   同时提醒切换过程通常需要超过 10 秒，如健康核验失败会自动回滚回旧版。

Never skip these 4 disclosures or auto-supply `--confirm` for a 1.x → 2.0
upgrade.

For an instance already running 2.0 (`runtimeMode == "vanilla-st"`), explain
that the update performs an in-place 2.0 upgrade preserving user themes,
presets, characters, chats, `SOUL.md`, `USER.md`, `greeting.md`, and the port
`8000` binding, and still obtain explicit owner confirmation before running
`--apply --confirm`.

## Resolve the execution environment

Resolve the active HERMES_HOME and this skill's absolute directory first.
Run `scripts/update.py --check-environment` from this skill with an available
Python interpreter. The discovery caller can use the standard library; the
selected candidate must load Hermes and YAML and verify its own program/home
binding. Read its JSON `python`, `hermesHome` and `managed` fields. An explicitly
known interpreter can be supplied through `NORA_PYTHON`; it is still verified.
On desktop installations the launcher's isolated Python is one possible source,
not a requirement for Windows or any other host.
If discovery fails, report the checked paths and missing module and stop.

Use the returned absolute Python path, quoted as one argument, for every later
Python command, including background jobs. Do not resolve its virtualenv symlink.
Foreground and background PATH may differ; never substitute bare `python3` after
the probe. Do not install packages into system Python to bypass a failed check.
No cloud-machine absolute path belongs in a portable command template.
In PowerShell, prefix a quoted executable with `&`.

## Commands

Use the verified interpreter to run this skill's `scripts/update.py`:

- `--check`: check core versions without querying or opening the APP, or applying updates.
- `--apply --confirm`: submit a core update only after presenting the required disclosures and receiving explicit owner authorization in this Nora conversation.
- `--status`: read the last independent task and its canonical operation result.

After a cloud core update commits MCP, skill, or 1.x → v3.0 changes, the detached updater automatically restarts the managed gateway (`gatewayReload.status == "restarted"`) so the updated tools and skills take effect without manual container reboot. Only if `gatewayReload.status` is not `"restarted"` (e.g., non-supervisord environments), remind the owner in plain language to restart once so new capabilities load cleanly.

## Post-upgrade legacy asset operations

After a 1.x → 2.0 upgrade, legacy user data (`tavern-state/native`) remains
read-only in place and is never deleted automatically; the retired legacy
program (`apps/tavern-runtime`) is kept temporarily so 60s rollback remains
safe. Use the verified Hermes Python to run `$HERMES_HOME/scripts/nora-instance.py`
when the owner explicitly requests either follow-up action:

- **Read-only cold archive export**:
  `"$NORA_PYTHON" "$HERMES_HOME/scripts/nora-instance.py" archive-legacy-state --output <path.tar.gz>`
  Packages `tavern-state/native` into a verified `.tar.gz` archive (rejecting
  symlinks or path escapes), prints file size, entry count and SHA-256, and
  never modifies or deletes the original directory.
- **Explicit disk cleanup of retired legacy runtime**:
  `"$NORA_PYTHON" "$HERMES_HOME/scripts/nora-instance.py" cleanup-legacy-runtime --confirm`
  Run only after 2.0 has been verified stable and the owner explicitly confirms
  freeing disk space. It enforces four hard gates (`--confirm`,
  `nora-instance.json` `runtimeMode == "vanilla-st"`, port `8000` health check
  passing with no in-flight update/migration lock, and no live process bound to
  `apps/tavern-runtime`), deletes **only** `apps/tavern-runtime`, and never
  touches `tavern-state/native` (`legacyStatePreserved: true`).

## Keep core and APP updates separate

On desktop and cloud/source installations, `--check` uses the independent core
entry and returns the version result directly. It does not inspect APP capability,
query APP updates, submit an update or change an existing request. Report that
result without polling `--status`; status reads an update task, not a version check.

An owner-authorized `--apply --confirm` submits only the Nora/Tavern core to the
existing independent task. It never submits to the desktop receiver, opens the
APP, replaces it or adds an APP update. Missing, closed, damaged or old APPs do
not remove core update eligibility. Verify the actual core instance, interpreter,
resources, dependencies and competing writers. A concrete compatibility problem
must identify its affected capability; do not make an APP version a blanket core
admission condition or silently update another component.

APP updates belong to the launcher's own update action. If the user asks Nora
to update the APP, explain that entry rather than submitting or opening it.
Report core and APP results separately; core success never means the APP updated.

`--status` prefers the independent core task, including failures, recovery and
unconfirmed states. Only when a trusted core reader confirms there is no core
task may it return a historical desktop result. That fallback is read-only:
report its scope, actual versions and original failure; never resume its old
two-component plan or interpret it as a newly submitted core task. A new core
attempt requires explicit owner authorization; an APP attempt uses its own entry.

Run one literal `--status` command per terminal call. If it is still running,
wait briefly and make another status call; stop as soon as `settled: true` is
returned. Do not generate shell polling loops, inline Python/Node parsers,
encoded commands or a fixed series of polls that continues after completion.
The skill already returns structured state. A terminal security rejection is
not an updater failure: report it and use the plain supported command without
changing security settings or bypassing the guard.

## Independent core updater

Nora submits the core update to the existing independent updater.
An installed, open, online or recent desktop APP is not a prerequisite for a
Nora/Tavern component update. An instance marker binds directories and the port;
it does not transfer execution authority to a GUI session.

The task snapshots the verified updater closure, acquires the same native writer
lock and uses the existing update transaction and recovery records. A detached
owner continues after Nora disconnects or the caller closes. It preserves chats,
characters, worlds, model configuration and credentials. It does not upgrade the
external Hermes runtime. APP replacement remains a separate task initiated in
the launcher, using its established helper and recovery rules. Both tasks still
respect the same installation writer lock and actual unfinished program effects.

Before submission tell the owner that Nora may briefly disconnect. Submission
returning exit code zero means the request was handed off, not that the update
succeeded. Read the returned requestId/operationId. After reconnection run
`--status`; report success only for `status: succeeded` with a matching canonical
operation result, the expected version and `systemReady: true`.
`selecting`, `downloading`, `prepared`, `applying`, `verifying` and `recovering`
are in progress. `rolled-back` means the original program was restored, not
that the requested upgrade succeeded. Report the original failure and recovery
result. Never silently resubmit an interrupted task, delete task history or
call raw installers to bypass admission. A network error does not mean up to date.

An older installed entry cannot obtain new logic until updated. If it fails
before obtaining the independent runner, read the historical-entry procedure in
`references/release-compatibility.md`. Use the official current standalone entry
with verified original paths; do not install a desktop APP as a workaround.
Fresh entry code checks installation ownership and downloads a hash-verified
runner before transferring to the same independent task. Source-only changes
have not changed the public download until released.

## Terminal block early-stop (strict)

When `--check`, `--apply --confirm`, or `--status` returns `stopAndReport: true`,
`terminal: true`, or any terminal admission/integrity block code
(`UPDATER_IDENTITY_INVALID`, `DESKTOP_SUNSET_UNSUPPORTED`,
`UPDATE_RECOVERY_REQUIRED`, `VERIFICATION_FAILED`), **stop immediately in the
current turn with zero additional tool calls**. Report to the owner in plain
language: (1) the error code and why the updater stopped, (2) that existing
programs and user data were not modified, and (3) the returned `nextAction` /
recovery guidance (and log path if present).

Never read updater source files, run scripts to diff `installed-manifest.json`,
or run directory-wide searches (`rg`, `grep`, `find`) across `$HERMES_HOME` or
`/opt/data` to diagnose a terminal block. Only if the owner explicitly asks in a
later turn to inspect the failure log may you read the exact `log` file returned
by the updater—still never scan `$HERMES_HOME` or `/opt/data`.

Report progress before starting, when a stage changes, and during long waits.
On any non-terminal error, report the failure clearly before deciding whether to
retry; distinguish network/dependency failure, startup failure and rollback.
Preserve credentials, worlds and chats. Confirm the installed version and
service health, then report the actual result and backup path. Downloaded files
alone do not establish a successful update.
