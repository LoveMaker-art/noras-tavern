---
name: tavern-ops
description: "Diagnose and restore SillyTavern host outages: page completely unreachable (502/503/timeout), local port 8000 down, st-mcp disconnected, or Liveware entry genuinely missing from both nora.status (livewareUrl null) and the top-right panel. Do NOT use for plain entry-card scroll-up inquiries, in-app chat errors, missing model APIs, status-bar/regex/extension glitches, or card/preset tasks (use tavern instead)."
version: 3.0.0
author: ClawChat Tavern
license: AGPL-3.0-only
metadata:
  hermes:
    category: creative
    tags: [tavern, 运维, 诊断, 服务故障, liveware]
    revision: st-first-ops-boundary-20261213
    requires_tools: [terminal]
---

# Tavern Operations（酒馆底层服务排障与恢复）

仅用于排查和恢复**当前 SillyTavern 服务本身不可用**的底层故障。An application bug report does not itself authorize a restart or source change.

## When to Use / When NOT to Use

- **使用本技能**：SillyTavern 网页完全打不开（502/503/超时）、本地端口不通、`st-mcp` 工具连接失败、或 `nora.status` 缺失 `livewareUrl` 且右上角面板里确无 `SillyTavern`（入口真丢失），以及用户明确授权的启停/恢复操作。
- **不要使用本技能**：
  - 玩家仅问酒馆在哪打开、怎么进或入口卡片被聊天记录刷上去了 → 留在 `tavern` 调 `nora.status` 指路右上角带星芒的图标并末行重递 `livewareUrl`，**不要加载本技能去翻进程和系统文件**；
  - 玩家在酒馆里发消息转圈报错、还没配模型、角色不回复、状态栏乱码、插件/正则异常 → 这些属于玩法层问题，留在 `tavern` 用轻量只读工具 10 秒定位，**不要加载本技能去翻进程和系统文件**；
  - 检查或升级诺拉/酒馆核心版本 → `nora-updater`；
  - 更改诺拉主对话模型 → `nora-model-config`。

## Prerequisites & Entrypoint

Use Hermes `terminal`, `read_file`, and `search_files` on the host owning the installation. Resolve the active `HERMES_HOME` and existing lifecycle scripts; `st-mcp` (registered under `mcp_servers.nora`) is optional because diagnosis must still work when MCP is down.

Read-only health check entrypoint: invoke the active Hermes Python with `"$HERMES_HOME/scripts/nora-instance.py" status` (pass absolute paths as separate arguments). Its port and root come from `nora-instance.json`, never a guessed default. `start` / `stop` / `recover-existing` require explicit user authorization. Never invoke legacy shell provision/update scripts as a health check.

## Quick Reference

| Need | Read before acting |
| --- | --- |
| Process, HTTP, `st-mcp`, log or Liveware outage diagnosis | [diagnostics](references/diagnostics.md) |
| Authorized restart, binding or configuration recovery | [service operations](references/service-operations.md) |

## Procedure

1. Identify the failing layer: local SillyTavern process/port, `st-mcp` connection, or public Liveware entry. Inspect the **smallest relevant evidence** using [references/diagnostics.md](references/diagnostics.md) and **stop as soon as the root cause is established**—never scan unrelated directories or file timestamps.
2. Translate findings into warm, everyday player language (never recite raw host jargon like `进程正常`, `空实例`, `dataRoot`, or file timestamps to the player). State what is confirmed vs. still unknown.
3. For an authorized repair, read [references/service-operations.md](references/service-operations.md) first, preserve user cards/chats/settings/credentials/identity, and back up affected config before writing. Do not turn diagnosis into provision, dependency install, or gateway restart.
4. Recheck only the failed layer via `nora-instance.py status` (and public reachability if relevant). Do not run an implicit paid model test.
5. Never mention feedback channels unprompted; only when the same outage still cannot be restored after 2 consecutive attempts or the user asks to reach the author, naturally guide them to 「退回当前 ClawChat 聊天列表，找到平台官方助手 Milo」 or join QQ 群 904830926 (no ticket template or boilerplate).
