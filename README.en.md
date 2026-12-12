# Nora Tavern

[中文](README.md)

## About

Nora Tavern is an open-source project centered on **Nora, a personal roleplaying companion Agent**. Natural, ongoing, trustworthy companionship is the core goal; roleplay, creative co-authoring, content management, and maintenance are capabilities she uses on demand.

Nora runs in **Hermes Agent** with **ClawChat** as her conversation interface. You can chat casually, share ideas, co-create characters and stories, or delegate specific tasks.

**Tavern**, built on a SillyTavern fork, hosts your role-playing sessions. It keeps compatibility with complex character cards, lorebooks, scripts, and extensions while organizing stories around persistent **Worlds**. Nora reads and manages Tavern through **Nora MCP** with your authorization. Tavern can also be installed and used standalone.

This core repository develops, updates, and maintains Nora, Tavern, MCP, Story Profile, and core deployment tools—primarily serving existing Linux cloud instances while supporting direct local installation.

## Features

- **Companionship & co-creation:** chat with Nora, customize her personality, and let Story Profile surface stable story preferences for ongoing co-creation.
- **Creative authoring & authorized help:** Nora uses Hermes skills for card authoring and maintenance, and Nora MCP to manage Worlds, sessions, cast, memory, and app state.
- **World-centered stories:** characters, chats, lorebooks, and persistent state belong cleanly to each World.
- **SillyTavern ecosystem compatibility:** supports character cards, lorebooks, Regex, Tavern Helper, and MVU within documented [compatibility boundaries (Chinese)](docs/product/nora.md#plugins).
- **Long-running roleplay:** Story Ledger tracks long-story continuity, and Story Profile organizes preferences and personality editing out of the box.
- **Clean cloud & local hosting:** application assets and user story data stay separated on the deployment host.

<a id="installation"></a>
## Use, updates, and direct installation

| Your situation | Entry point |
| --- | --- |
| Use an existing cloud instance | Open its ClawChat conversation and Tavern / Story Profile URLs—no local install needed. |
| Maintain an existing cloud or local instance | [Core update & recovery guide (Chinese)](docs/operations/maintain-core.md) (use the [legacy entry](docs/operations/maintain-core.md#legacy-core-entry) only for older updater skills). |
| Install Nora + Tavern locally | Follow the [direct installation guide (Chinese)](docs/operations/install-core.md). |
| Install Tavern standalone (without Nora) | Follow the [source installation guide (Chinese)](docs/operations/source-tavern.md). |

Bring your own model accounts and API keys; external model calls follow your provider's pricing and privacy terms. Services run on the deployment host (cloud server or your computer), while phones and browsers act as clients. Core updates preserve existing configurations, Worlds, and sessions without upgrading the entire Hermes runtime.

## Repository

| Directory | Responsibility |
| --- | --- |
| `app/` | Tavern, SillyTavern compatibility engine, Nora UI, World Core, model and lifecycle code |
| `story-profile/` | Authoritative Story Profile source (`app/story_profile_runtime/` is its generated snapshot) |
| `nora-mcp/` | Hermes-to-Tavern MCP integration |
| `nora/` | `SOUL.md`, `AGENTS.md`, localized greeting, skills, and Hook |
| `deployment/` | Core installation, updates, recovery, and runtime logic |
| `tooling/` | Build, release verification, and source-to-delivery layout mapping |
| `tests/` | Business, deployment, data protection, and contract tests |
| `docs/` | User guides, architecture, ADRs, and historical records |

`ops/` in packaged releases is a generated layout view, and shared maintenance executors are pinned via `tooling/maintenance-input.lock.json`. Never commit credentials, chats, dependencies, or runtime data.

See [repository navigation](docs/REPOSITORY.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for source ownership, development, testing, and packaging.

## Community and licensing

[Report an issue](https://github.com/LoveMaker-art/noras-tavern/issues) · [Contribute](CONTRIBUTING.md) · [Discord](https://discord.gg/2fxP9uYvpV2) · QQ group: 904830926

Include your OS, version, and reproduction steps when reporting issues, and redact API keys, pairing codes, or private content.

Nora Tavern builds on SillyTavern and runs Nora in Hermes Agent. Respect all component licenses, including [SillyTavern's AGPL-3.0 license](https://github.com/SillyTavern/SillyTavern/blob/release/LICENSE).
