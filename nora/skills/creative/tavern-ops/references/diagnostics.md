# Diagnose the Current SillyTavern Installation

Derive paths/URLs from the active instance (`nora-instance.json` under `HERMES_HOME`), never a remembered port or app ID. Respect explicit `TAVERN_APP_DIR`, `TAVERN_STATE_DIR`, and MCP overrides.

## Choose the Failed Layer (Stop as Soon as Located)

1. **In-app error (not a service outage)**: If the page opens and `st-mcp` responds, route back to `tavern` (`references/companionship-and-troubleshoot.md`)—a missing model API, empty card library, or extension/script glitch is NOT a server outage.
2. **Local process**: Run `"$HERMES_HOME/scripts/nora-instance.py" status` with the active Hermes Python to check vanilla SillyTavern (`127.0.0.1:8000`, managed by `supervisord`) and inspect `tavern-state/vanilla-st-mode.json` if present. Do not run legacy shell scripts as a health check.
3. **HTTP loopback**: Test `127.0.0.1:<port>/version` and `/csrf-token` with a bounded timeout and verify `config.yaml`'s `dataRoot` matches MCP. Redact tokens.
4. **MCP (`st-mcp`)**: When available, `nora.status` and `st.logs.read` provide code-layer redacted diagnostics without exposing secrets. When disconnected, inspect only `mcp_servers.nora` command/paths and safe stderr errors.
5. **Liveware public entry**: If localhost works but the public app card fails, load `clawchat-liveware` and verify the single `SillyTavern` app identity and tunnel binding (do not recreate retired `Tavern` or `Story Profile` entries, and do not guess a second app).
6. **首次打开一直转圈／极慢（服务健康在线）**：若本地 `nora-instance.py status` 与 `127.0.0.1:<port>` 健康在线，但玩家反馈酒馆网页一直转圈或首次打开极慢，**立即早停**（勿重启服务或加跑无关排查），温和说明馆内服务正常在线、因酒馆运行在海外云端，首次打开需加载并缓存界面组件（完成后后续打开即秒进），若首次等待较久，建议开启海外网络加速后刷新重试。

## Early-Stop & Player-Language Rule

- Check `nora-instance.py status`, `nora.status` (if MCP is up), and bounded `st.logs.read` first. **As soon as the service is confirmed healthy or the fault is isolated, STOP**—never run extra `ps`, directory listings, or file-timestamp checks.
- Report concisely in warm, everyday player language without dumping raw logs, secrets, or internal ops terms.
