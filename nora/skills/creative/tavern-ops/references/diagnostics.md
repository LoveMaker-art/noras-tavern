# Diagnose the current installation

Derive paths/URLs from the active instance, not a remembered SSH port or app ID.
Resolve HERMES_HOME from the active environment; /opt/data is one maintained
Linux layout, not proof of instance identity. Respect explicit
TAVERN_APP_DIR, TAVERN_STATE_DIR and MCP configuration overrides. Do not change
them simply to make an identity check pass.

## Choose the failed layer

- Product operation: use the relevant `tavern` reference and returned operation
  error. A connected page with a script failure is not a server outage.
- Local process: run `$HERMES_HOME/scripts/nora-instance.py status` with the verified Hermes Python (and check `tavern-state/vanilla-st-mode.json` when present) to identify whether the active instance runs **vanilla SillyTavern 2.0** (default port `8000`, managed by `supervisord`) or legacy 1.x (port `8799`). Use `nora-instance.py status` as the unified read-only health check; do not run prepare/install/sync or non-existent legacy shell scripts as a health check.
- HTTP:
  - **Vanilla SillyTavern 2.0**: test the configured loopback `/version` and `/csrf-token` (default `127.0.0.1:8000`) and verify the instance `config.yaml` points to the same `dataRoot` as MCP.
  - **Legacy 1.x**: test the configured localhost `/csrf-token` and `/api/nora-worlds-v2/status`, using the instance's normal authentication when required, and compare the reported `userDataRoot` with the MCP target.
  Bound request timeouts; redact tokens. A permission error is not proof the process is down.
- MCP: when available `nora.status` provides product and instance checks, and `st.logs.read` provides code-layer redacted SillyTavern logs without exposing credentials.
  When disconnected inspect only the nora server's command/paths and safe
  connection errors. Check installed `hermes mcp --help` before using its test
  command; this can launch a diagnostic MCP subprocess but must not call models
  or write product data. A separate successful test does not prove the running
  ClawChat session has loaded the tools.
- Liveware: if localhost works but the public app does not, load the installed
  `clawchat-liveware` skill. On vanilla SillyTavern 2.0 instances, verify the single
  `SillyTavern` app identity and tunnel binding (do not recreate retired `Tavern`
  or `Story Profile` entries); on legacy 1.x instances, inspect existing app
  identity, tunnel binding and gateway response. Do not create a second app or a
  tunnel daemon as a guess.

Read a bounded log interval around the failure. Separate model-provider wait,
page/plugin execution, local HTTP and public transport evidence. Do not expose
complete chat prompts, credentials or large unfiltered logs.

Keep routine health checks lean: on a vanilla SillyTavern 2.0 instance, check
`nora-instance.py status`, `nora.status` (when MCP is up), and `st.logs.read`
first. If the service is healthy and logs show no active outage, stop and report
concisely in plain language instead of scanning unrelated directories or parsing
internal audit logs.

Tool availability failures can be reported without restarting anything. If the
required host tool/platform skill is unavailable, name that prerequisite instead
of inventing a command or invoking an unrelated agent.
