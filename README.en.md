# Nora Tavern

[中文](README.md)

## About

Nora Tavern is an open-source project centered on **Nora, a personal roleplaying companion Agent**. Our goal is natural, ongoing, trustworthy companionship. Roleplay, creative work, content management, and maintenance are capabilities she can use as part of that experience.

Nora runs in **Hermes Agent**, with **ClawChat** as her conversation entry. You can chat, share ideas, and develop characters and stories with her, or ask her to carry out a specific task.

**Tavern**, built on a SillyTavern fork, provides the role-playing experience. It retains compatibility with complex character cards, lorebooks, scripts, and extensions while organizing stories around persistent Worlds. Nora uses **Nora MCP** to read and manage Tavern with the user's authorization. You can talk with Nora and open Tavern when you want to play; Tavern can also be installed on its own.

This core repository primarily develops, updates, and recovers existing Nora Tavern instances on the maintainer's Linux cloud server. It also supports users who install Hermes and Tavern directly on their own machines. The desktop launcher is maintained in a separate repository; core maintenance and direct installation have independent entry points.

## Features

- **Companionship and co-creation:** chat with Nora, share ideas, and develop stories together. Her personality is editable, and Story Profile supplies story preferences to support continued co-creation.
- **Creative work and authorized assistance:** Nora uses Hermes skills for creation and maintenance, and Nora MCP to work with Worlds, sessions, characters, memory, Story Profile, and application state.
- **World-centered stories:** characters, chats, resources, and persistent story state belong to a World.
- **SillyTavern compatibility:** support for the existing card, lorebook, Regex, script, and extension ecosystem, within the documented [compatibility boundaries (Chinese)](docs/product/nora.md#plugins).
- **Long-running role-play:** Story Ledger and Story Profile organize story context and preferences.
- **Cloud and local deployment:** installation, updates, backups, and migration separate application code from user data on the actual host.

<a id="installation"></a>
## Use, updates, and direct installation

| Your situation | Entry point |
| --- | --- |
| Use an existing cloud instance | Use its configured ClawChat conversation and Tavern / Story Profile entry. The device used to access it does not need Hermes or Tavern installed. |
| Maintain an existing cloud or local instance | [Core update and recovery guide (Chinese)](docs/operations/maintain-core.md); use the [legacy entry guide](docs/operations/maintain-core.md#legacy-core-entry) only when the installed updater requires it. |
| Install Nora + Tavern on your machine | Install Hermes and the required environment, then Tavern, Nora content, and Nora MCP. Configure models and pair ClawChat using the [direct installation guide (Chinese)](docs/operations/install-core.md). |
| Install Tavern without Nora | Follow the [source installation guide (Chinese)](docs/operations/source-tavern.md); Hermes and ClawChat are not required. |

For a new deployment, configure your own model account and the credentials required by its authentication method. External model calls follow the configured provider's pricing and data-handling rules. Services run on the deployment host: the server for cloud deployments, or your machine for local deployments. Phones and browsers provide access; they do not run the instance.

Authorize core updates in the Nora conversation for the intended instance, retain the task ID, and query that same task through completion. Core updates preserve configuration, Worlds, and sessions and do not automatically upgrade the entire Hermes runtime. The current Linux core release workflow and manual installation instructions describe different scopes; manual local installation does not imply a newly qualified three-platform installer.

## Repository

| Directory | Responsibility |
| --- | --- |
| `app/` | Tavern, SillyTavern compatibility engine, Nora UI, World Core, model and lifecycle code |
| `story-profile/` | Authoritative Story Profile source; `app/story_profile_runtime/` is its generated snapshot |
| `nora-mcp/` | Hermes-to-Tavern MCP integration |
| `nora/` | SOUL.md, AGENTS.md, localized greeting, skills, and Hook |
| `deployment/` | Core installation, updates, recovery, and runtime/configuration logic |
| `tooling/` | Build, release verification, and source-to-delivery layout mapping |
| `tests/` | Core business, deployment, data protection, and shared execution contract tests |
| `docs/` | User guides, architecture, decisions, and historical records |

The release's `ops/` directory is generated for compatibility with the established installed layout. It is not a second editable implementation. Shared maintenance execution is consumed through a version- and digest-pinned external input, without requiring an adjacent repository. Keys, chats, installed dependencies, and runtime data do not belong in source control or release assets.

See [repository navigation](docs/REPOSITORY.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for source ownership, development, testing, and packaging.

## Community and licensing

[Report an issue](https://github.com/LoveMaker-art/noras-tavern/issues) · [Contribute](CONTRIBUTING.md) · [Discord](https://discord.gg/2fxP9uYvpV2) · QQ group: 904830926

Include your operating system, version, and reproduction steps in feedback, and redact API keys, pairing codes, and other private information.

Nora Tavern is built on SillyTavern, and Nora runs in Hermes Agent. Preserve the licenses and attribution of the relevant components, including [SillyTavern's AGPL-3.0 license](app/engine/sillytavern/LICENSE).
