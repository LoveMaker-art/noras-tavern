# Nora Tavern (v3.0)

[中文](README.md)

## About

Nora Tavern 3.0 pairs **Nora**, a personal roleplaying companion Agent running in **Hermes Agent** via **ClawChat**, with an **unmodified official SillyTavern `1.20.1`** runtime (`127.0.0.1:8000`) controlled through **`st-mcp`** (compatible alias `nora-mcp`). See [ADR 0015](docs/adr/0015-retire-modded-tavern-and-streamline-v3-release.md) and [ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md) for the v3.0 transition from the retired v2.x modded Tavern engine (archived under Git tag `archive/v2-modded-tavern-final`) and the ST `1.20.1` baseline upgrade.

This core repository develops, packages, and maintains Nora's runtime content, `st-mcp`, the Vanilla ST 3.0 curated runtime templates/sidecars, and core deployment/update tooling—primarily serving Linux cloud instances while supporting direct local installation.

## Highlights

- **Focused companionship & dynamic voice anchor:** Hermes context hygiene (`hermes_context_hygiene.py`) trims unrelated coding/desktop prompts, toolsets, and built-in skills; the zero-dependency `nora-voice-echo` plugin dynamically anchors Nora's tone to live `SOUL.md`; lightweight play-card taste notes live in `USER.md` with zero background calls (see [ADR 0017](docs/adr/0017-hermes-native-context-hygiene-and-lossless-soul-upgrade.md)).
- **Unmodified SillyTavern `1.20.1` runtime:** delivered offline via `tooling/vanilla-st-upstream.lock.json` behind `st-edge-proxy.mjs` (deferred post-boot SW seeding, background `/lib.js` warmup, passive reload pill, zero-intrusion story ledger loopback bridge, and single `--policy private` entry), shipping with **0 built-in character cards** (upstream English demo card removed—import a card or have Nora author one to start playing), pre-installed with four protected baseline extensions (`JS-Slash-Runner`, `ST-Prompt-Template`, `Advanced Preset` with built-in `Petals Preset v7`, and `nora-story-ledger` for zero-intrusion long-story Ghost Window trimming, chapter TOC, and 3-plane active overlapping memory `auto_yielded` with per-card takeover), the `Nora Mobile Comfort` theme, `privateAddressWhitelist.mode: "auto"` / `forwardedHeaders` security defaults, and `AP · Petals Preset` active by default on blank installs while preserving upstream `Default` and leaving veteran upgrades untouched (see [ADR 0025](docs/adr/0025-builtin-petals-preset-and-center-chat-seeding.md), [ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md), [ADR 0028](docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md), and [ADR 0031](docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md)).
- **`st-mcp` 55-tool orthogonal control plane & Nora dynamic Frontmatter KB:** authorized loopback management for characters (auto-seeding floor-0 initial chats with full `swipes` for authored and non-`tavern_helper` imports so new cards appear front-and-center in Recent Chats, while skipping `tavern_helper` cards to preserve `CHAT_CREATED`), 5-dimension deep card preflight (`st.card.preflight`: 3-way `MagVarUpdate` TavernHelper global-script / embedded / extension detection and 1-step upsert action, 4-tier constant blue-light `contextLoad`, live `AP · Petals Preset` `petalsSyncHints`, `>=20 MiB` memory risk, and `packageHealthWarnings` for dirty ACU test saves / empty cloud shells / non-standard client bundles), login-free overseas Chub public card search & staging (`st.card.public` with zero-network Discord URL rejection), world info (including ST `1.20.1` three-state character/tag/persona `characterFilter`), presets, regex, quick replies, extensions (with `tavern_helper` global-script `upsert` and catalog-driven `runtimeCarrier` / `gitBranch` routing), personas, groups, backgrounds, lossless `customCssEnabled` toggle, write-only API connections (with `custom-connection` compatibility and `claude-fable` Petals alignment), bounded read-only chat review, long-story ledger inspection (`auto_yielded` active memory conflict detection & per-card takeover) & secret-free secondary-model routing (`st.ledger.{read,manage}` + `st.play.snapshot` `ledgerSummary`), and rolling 5-snapshot zero-secret pre-write recovery—paired with Nora's dual-partition Content-as-Code `nora/st-kb/` knowledge base and pure-stdlib `nora-st-wiki` tools (`st_wiki_search` for operational guides and query-less progressive `st_kb_catalog` for curated Chinese cards, presets, and plugins; see [ADR 0024](docs/adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md), [ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md), [ADR 0028](docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md), [ADR 0029](docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md), [ADR 0030](docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md), [ADR 0031](docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md), and [boundaries (Chinese)](docs/product/nora.md#plugins)).
- **Cloud default API with permanent user override:** blank ClawNest cloud instances seed the instance's `providers.clawling` default model before ST starts (consuming platform CSP credits), 100% skip existing veteran configs, and permanently yield (`userOverridden: true`) once the user edits or removes the connection (see [ADR 0016](docs/adr/0016-cloud-default-st-api-seeding-and-user-override.md)).
- **Opt-out zero-content telemetry (`tavern-telemetry/1`):** numeric-only daily retention counters with clone-safe local host-bound UUID; never collects chat text, card names, paths, or credentials; disable anytime via `nora.telemetry.manage` or `NORA_TELEMETRY=0` / `DO_NOT_TRACK=1`.

<a id="installation"></a>
## Use, updates, and direct installation

| Your situation | Entry point |
| --- | --- |
| Use an existing cloud instance | Open its ClawChat conversation and single `SillyTavern` URL—no local install needed. |
| Maintain or upgrade an existing instance (including 1.x → 3.0) | [Core maintenance guide (Chinese)](docs/operations/maintain-core.md) (use the [legacy entry](docs/operations/maintain-core.md#legacy-core-entry) only for older updater skills). |
| Install Nora + Vanilla ST 3.0 locally | Follow the [direct installation guide (Chinese)](docs/operations/install-core.md). |
| Run SillyTavern standalone without Nora | Install directly from [upstream SillyTavern](https://github.com/SillyTavern/SillyTavern). |

Local installs bring their own model accounts and API keys. Services run on the deployment host (cloud server or your computer), while phones and browsers act as clients. Core updates preserve configurations, user personas, and story data, keeping legacy 1.x `tavern-state/native` read-only with automatic 60s rollback on failure.

## Repository

| Directory | Responsibility |
| --- | --- |
| `app/` | Baseline Vanilla ST extensions (`JS-Slash-Runner-vanilla`, `ST-Prompt-Template`, `advanced-preset`, `nora-story-ledger`), version marker, and Story Profile runtime snapshot |
| `nora/` | `SOUL.md`, `AGENTS.md`, trilingual `greeting.md`, dynamic Frontmatter `st-kb/` (operational guides + `catalog/{taxonomy.yaml,cards,presets,plugins}`), 4 active orthogonal skills, hooks, and plugins (`nora-voice-echo/`, `nora-st-wiki/`) |
| `nora-mcp/` | `st-mcp` (compatible alias `nora-mcp`) 55-tool orthogonal TypeScript MCP server |
| `deployment/` | Core install, update/1.x migration, `st-edge-proxy`, `nora-ledger` story engine, default API seeding, telemetry, and Hermes hygiene ([inventory](deployment/README.md)) |
| `story-profile/` | Authoritative Story Profile source (retained for Wave 2 independent return) |
| `tooling/` | Pinned upstream/maintenance inputs, layout projection, build, release, and check gates ([inventory](tooling/README.md)) |
| `tests/` | Core contract, MCP, deployment consumer, and release tests |
| `docs/` | Operations guides, architecture, ADRs (`0001`–`0031`), and historical index |

Shared maintenance executors are pinned in `tooling/maintenance-input.lock.json`, and official SillyTavern `1.20.1` is pinned in `tooling/vanilla-st-upstream.lock.json`. Never commit credentials, chats, dependencies, or runtime data.

See [repository navigation](docs/REPOSITORY.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for source ownership, development, testing, and packaging.

## Community and licensing

[Report an issue](https://github.com/LoveMaker-art/noras-tavern/issues) · [Contribute](CONTRIBUTING.md) · [Discord](https://discord.gg/2fxP9uYvpV2) · QQ group: 904830926

Include your OS, version, and reproduction steps when reporting issues, and redact API keys, pairing codes, or private content.

Nora Tavern integrates official SillyTavern and runs Nora in Hermes Agent. Respect all component licenses, including [SillyTavern's AGPL-3.0 license](https://github.com/SillyTavern/SillyTavern/blob/release/LICENSE).
