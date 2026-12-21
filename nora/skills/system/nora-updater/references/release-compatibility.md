# Direct release contract

A 3.0 unified core release contains:

- `release-manifest.json` (including the `vanillaSt` descriptor for official SillyTavern `1.19.1`)
- `SHA256SUMS`
- `nora-vanilla-st-1.19.1.tar.gz` (official unmodified SillyTavern archive verified by `vanillaSt.sha256` and `vanillaSt.size`)
- `nora-tavern-app.tar.gz`
- `nora-tavern-ops.tar.gz`
- `nora-tavern-nora-mcp.tar.gz`
- `bootstrap-manifest.json`
- `tavern-updater-bootstrap.py`
- `install-tavern-updater.sh`
- content-addressed `nora-tavern-module-*.tar.gz` archives

Releases without `vanillaSt` remain supported for legacy 1.x / desktop compatibility.

## 3.0 unified cloud delivery, sunset replacement and in-place upgrade

When `release-manifest.json` includes `vanillaSt`:

- **Managed desktop guard (`DESKTOP_SUNSET_UNSUPPORTED`)**: Managed 1.x desktop
  installations are refused before stopping services or mutating any files and
  return `DESKTOP_SUNSET_UNSUPPORTED`, leaving the existing local 1.x
  installation untouched.
- **Pre-stop staging on independent Linux cloud instances**: Before stopping the
  running service, the updater verifies `vanillaSt` SHA-256 and size, extracts
  it into a temporary candidate directory (rejecting absolute paths, `..`,
  symlinks, hardlinks and special files), and prepares dependencies (reusing
  `apps/sillytavern-vanilla/node_modules` when `package-lock.json` SHA-256
  matches, otherwise running `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`).
- **Cloud 1.x → 3.0 unified sunset replacement**:
  1. Atomically updates `apps/tavern-ops`, `apps/nora-mcp`, managed skills,
     `AGENTS.md`, and `apps/sillytavern-vanilla` (recording `.nora-vanilla-st.json`).
  2. Executes `vanilla_st_migration.migrate_to_vanilla_st` to stop legacy `8799`,
     preserve `tavern-state/native` read-only in place, losslessly copy user
     characters, chats, worlds, presets and model credentials into
     `tavern-state/vanilla-st`, start official SillyTavern on port `8000`,
     verify `/version` and `/csrf-token` within 60 seconds, unregister legacy
     `Tavern` / `Story Profile` Liveware entries and register a single `private`
     `SillyTavern` entry, and update `nora-instance.json`
     (`runtimeMode: "vanilla-st"`, `port: 8000`) plus `config.yaml` MCP
     (`TAVERN_BASE_URL=http://127.0.0.1:8000`, `NORA_MCP_RUNTIME_MODE=vanilla-st`,
     `NORA_MCP_HERMES_HOME`).
  3. On any failure, rolls back both the migration and updated `ops`/`nora-mcp`/
     skills/`AGENTS.md`/`config.yaml`/`apps/sillytavern-vanilla` trees and
     restores legacy `8799`.
- **Cloud 3.0 → 3.0 in-place upgrade**:
  1. Replaces changed `apps/sillytavern-vanilla`, `apps/tavern-ops`,
     `apps/nora-mcp`, managed skills and `AGENTS.md`.
  2. Keeps `runtimeMode: "vanilla-st"`, `port: 8000`,
     `TAVERN_BASE_URL=http://127.0.0.1:8000`, `NORA_MCP_RUNTIME_MODE=vanilla-st`,
     and `NORA_MCP_HERMES_HOME` intact (never reverting to `8799`).
  3. Runs `vanilla_st_template.py` idempotently to add only newly introduced
     default assets without overwriting user themes, presets, characters, chats,
     `SOUL.md`, `USER.md`, or `greeting.md`.
  4. Restarts `sillytavern-vanilla` through the service manager and re-verifies
     port `8000` health and CSRF; rolls back automatically on failure.
- **Cloud 3.0 fresh first install**: Installs `apps/sillytavern-vanilla`,
  `apps/tavern-ops`, `apps/nora-mcp`, managed skills, `AGENTS.md`, `SOUL.md`,
  `greeting.md`, startup hooks and update checks directly on port `8000` with
  `runtimeMode: "vanilla-st"` and single `SillyTavern` entry, and **does not install** legacy `apps/tavern-runtime`.

## Legacy NoraTavern retirement, cold archive and disk cleanup

Legacy 1.x NoraTavern is permanently retired and is **never** distributed in
`nora-skill-library` (which hosts only lightweight pure skills ≤10 MB):

- **Legacy user data (`tavern-state/native`)**: Retained read-only in place
  after 1.x → 3.0 migration and never deleted automatically. Owners can export a
  verified archive anytime via
  `nora-instance.py archive-legacy-state --output <path.tar.gz>` (read-only,
  symlink-escape protected, reports size, entry count and SHA-256).
- **Legacy runtime (`apps/tavern-runtime`)**: Retained temporarily during a
  1.x → 3.0 switch so 60s rollback remains available. Once 3.0 is running
  stably, owners may explicitly free disk space via
  `nora-instance.py cleanup-legacy-runtime --confirm`. Cleanup enforces four
  hard gates (`--confirm`, `nora-instance.json` `runtimeMode == "vanilla-st"`,
  port `8000` health passing with no in-flight update/migration lock, and no
  live process bound to `apps/tavern-runtime`), removes only `apps/tavern-runtime`,
  and never touches `tavern-state/native` (`legacyStatePreserved: true`).

## Incremental assembly, dependencies and backups

The complete archives remain the first-install, Python migration and repair
fallback. Incremental updates compare target artifact hashes with installed
roots and download only changed modules, the small target updater module, and
`vanillaSt` whenever the local `apps/sillytavern-vanilla/.nora-vanilla-st.json`
receipt does not match the target manifest. A complete target tree is assembled
off-line from downloaded modules and matching local files, so files removed by
the release cannot survive the switch.

Changed application, operations and MCP roots are replaced atomically. Managed
skills and the full managed `AGENTS.md` are updated only when their target
content differs.

Tavern, vanilla SillyTavern and MCP dependencies are reused when their lock-file
hashes match the installed trees. Independent Linux updates can prepare missing
dependencies in the verified temporary target tree with
`npm ci --omit=dev --ignore-scripts`. The installation lock remains held; the
old service is still running. Both the dependency manifests and unchanged
package/lock files must pass before stopping or replacing the old program. Locks
requiring install scripts are rejected. Desktop-managed updates require bundled
or reusable dependencies; they do not enter this Linux preparation path.
Tavern stays running for operations-, MCP- and skill-only updates on standalone
installations. Launcher-managed updates restore the prior Nora/Tavern service
selection after validation.

The updater owns the `mcp_servers.nora` runtime paths and permission mode. It
sets the official Nora MCP to `operator`; write tools still enforce their own
explicit confirmation and model-call authorization requirements. Other MCP
servers and unrelated Hermes configuration remain unchanged.

For a Python-era installation, the updater converts a private state copy.
Compatible records become Node Worlds. Unsupported records are left in the
timestamped backup and reported; they do not prevent the program update.

The updater uses one direct installation flow. The only retained installation
backup is `<verified-install-root>/tavern-backups/<timestamp>-<version>-<id>`.
It is used immediately if the new local runtime fails to start and is kept for
manual recovery after success.

## Historical independent core entry

Old installed skills are immutable until the update runs. Some call the raw
installer; 2.4.3 and later published bootstraps also require desktop credentials
before obtaining the replacement runner. Installing a desktop launcher is not
the remedy for a standalone Linux instance.

After owner authorization to update, resolve the actual Hermes interpreter,
Hermes home and Tavern root from the existing configuration. Use the official
`install-tavern-updater.sh` from the selected published release with
`--apply --confirm --hermes-home <verified-home> --install-root <verified-root>`.
The official entry downloads and checks the release catalogue, bootstrap digest
and target runner, then updates the same installation. Do not execute a copied
raw `update.py`, invent its flags, erase retry/transaction records or replace
user configuration to make the update proceed.

If a prior owned transaction is incomplete, the standalone updater first restores
and ends that transaction. Verify the restored version, health and data before a
separate update attempt. Recovery completion alone is not a successful upgrade.
Python-era migrations have a distinct service/data contract; report an
unsupported layout explicitly instead of promising that every historical 1.x
layout is covered by the native 2.x path.

The skill submits only core tasks; the desktop UI submits only APP updates. They
retain the same instance's native writer lock without a joint update plan. Each
core submission lives under `<noraHome>/installer/update-jobs/<requestId>` and
points to the canonical `<noraHome>/installer/operations/<operationId>/operation.json`.
The submission directory holds a verified immutable runner and diagnostics; it is
not a second outcome journal. No GUI heartbeat or launcher session is needed. A
caller receives acceptance only after the controller owns the lock and durable
operation. Reconnecting callers read that same operation. APP replacement keeps
its separate guarded handoff and cannot become a prerequisite for content
updates. Old desktop results may be queried as read-only history when no
independent core task exists; they do not authorize resuming another component
or a joint plan.
