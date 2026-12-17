# Authorized service operations

Resolve HERMES_HOME and the installed script path as described in diagnostics.md.
Use the existing lifecycle; keep the configured instance and production run ID.

## Start or restart

Use the maintained Python lifecycle entrypoint `$HERMES_HOME/scripts/nora-instance.py` with the verified Hermes Python:

- **Vanilla SillyTavern 3.0 instances (default, port `8000`, managed by `supervisord`)**: use `nora-instance.py status` (read-only) and, only when explicitly authorized, `nora-instance.py start` / `stop` / `startup` / `recover-existing`. Do **not** look for or run historical `skills/creative/tavern/scripts/runtime.sh` (removed in v3.0).
- **Legacy 1.x instances (port `8799`)**: also prefer `nora-instance.py status` / `start` / `stop`; only use a legacy `runtime.sh` if it actually exists on an un-upgraded 1.x host.

Inspect current activity and source/managed-file differences before restarting.
A restart is not a read-only diagnostic and must not discard active generation.

For an authorized restart, record current status, back up any affected managed
files/configuration and run the maintained command for the selected instance. Check
local HTTP health and instance identity afterward. If startup fails, inspect
the actual error; do not loop restarts or run dependency installers blindly.

Changing Hermes MCP configuration affects the host, not just Tavern. Inspect
the installed host's supported reload mechanism before proposing it; restart a
gateway only when necessary and explicitly authorized. Never terminate it just
because Tavern's frontend is slow.

## Liveware setup or binding recovery

Load `clawchat-liveware` for current platform procedures. Keep `clawchat-core`
for platform operations it owns.

- **Vanilla SillyTavern 3.0 instances**: only a single `SillyTavern` Liveware
  entry is exposed on the configured vanilla ST port (default `8000`). Startup
  and binding recovery (`nora-instance.py startup` / `recover-existing`) must
  preserve that single `SillyTavern` entry and **never** revive legacy port
  `8799` or recreate retired `Tavern` / `Story Profile` entries. When checking
  a 3.0 single-process upgrade or rollback, note that migration takes >10s,
  uses a single-instance exclusive lock (repeated triggers query the existing
  task ID rather than starting a second run), keeps legacy data read-only, and
  automatically rolls back to `8799` if the 60s health check fails.

For **vanilla SillyTavern 3.0** (and managed 1.x instances), use `$HERMES_HOME/scripts/nora-instance.py`:
- `startup` retains the startup hook's registration/retry policy (may initialize missing entries).
- `recover-existing` restores saved bindings without creating new apps, synchronizing models, logging in, or restarting Hermes; it is not a read-only check.

Only on un-upgraded legacy 1.x hosts where historical `provision.sh` / `bringup-native.sh` scripts still exist on disk should they ever be referenced (they are not shipped on 3.0 instances). Never recreate retired two-entry (`Tavern` + `Story Profile`) bindings on a 3.0 instance.

Use those scripts only when all their effects are approved and dependencies
are present. For a narrower binding repair prefer the platform's supported
operation rather than running full provisioning. Reuse existing App IDs.
Read only needed apps.json fields; preserve names/icons/access policy unless
the request includes changing them. Recheck bindings and public response;
registration success does not prove the user's launcher has refreshed.
The installed Liveware CLI cannot read the original local tunnel target.
`binding-acknowledged` is therefore limited evidence. `integration-pending`
requires explicit platform review, not another blind provision/recovery run.

## Configuration and recovery boundaries

Use currently supported semantic configuration interfaces. Scope credential
changes separately from UI selections; real model tests may be paid. Maintenance
does not authorize rewriting world/chat/profile files, deleting broad caches,
upgrading packages or applying a new application version. Release backups belong
to `nora-updater`; do not improvise a file restore.
