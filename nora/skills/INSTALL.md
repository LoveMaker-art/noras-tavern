# Hermes skill installation

A full core release directly replaces these 4 active official skill directories (and syncs the dual-partition dynamic `st-kb/` knowledge base — 20 operational wiki docs + `catalog/` multi-category curation catalog — to `$HERMES_HOME/st-kb/`):

| Source | Target below HERMES_HOME |
| --- | --- |
| creative/tavern | skills/creative/tavern |
| creative/nora-cardforge | skills/creative/nora-cardforge |
| system/nora-model-config | skills/system/nora-model-config |
| system/nora-updater | skills/system/nora-updater |

These skills are delivered to cloud and local installations. Their availability
depends on the current instance and actual tools; they do not filter hosts by OS.
The instance resolver reads existing MCP/installation bindings and explicit
`nora_tavern` paths; no desktop application or fixed venv directory is required.

The release replaces the entire `AGENTS.md` with the concise 15-line project
document (`<= 1,500` UTF-8 bytes), keeping only the previous revision in
`AGENTS.md.bak`. Existing extra rules are not merged. Identical content is a
no-op; a failed transaction restores both the document and its previous backup.
This whole-file ownership is limited to `AGENTS.md`.
The release installs Nora MCP configuration while preserving all unrelated
Hermes configuration, disables host developer-oriented skills (`clawchat-liveware`,
`clawchat-set-greeting`) and retired legacy skill names via `hermes_context_hygiene.py`,
and safely retires historical legacy skill directories after placing them in the
release backup.

Every successful installation also refreshes the program-only daily release
checker in `$HERMES_HOME/scripts` and idempotently maintains one no-agent Hermes
cron job at 09:00 local time. It only sends a ClawChat notice when the configured
official release sources have a newer stable Tavern release; it never installs
updates automatically.

`ops/scripts/install-hermes-skills.py` only prepares the canonical skill trees
inside the direct updater's private staging directory. It has no review/apply
mode and is not a standalone host mutation command.

`nora-updater` is the sole core maintenance skill. First install and update
preflight ownership before replacing the tree: exact candidate bytes, or a
complete matching inventory in the existing Nora installation/release receipt,
establish managed ownership. Modified, extra, unknown or linked content blocks
replacement and remains intact. Old bootstrap asset names, schemas, owners and
task history remain unchanged.

After a successful full update, follow the updater's actual reload result. An
externally supervised cloud gateway remains owned by that supervisor; a model
selection normally applies to the next session. A successful save alone does
not establish that an existing conversation has reloaded its skills or context.
