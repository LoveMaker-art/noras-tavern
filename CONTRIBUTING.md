# Core development

Start with [AGENTS.md](AGENTS.md) and the [SDD entry](specs/README.md). Product behavior has one source in [capability specifications](specs/product/README.md); old product paths retain links for compatibility. This document remains the sole maintenance location for development and validation commands. New task requirements, plans and evidence use the active SDD task; installation and release procedures remain in their dedicated guides.

Edit authored core source in this repository. `tooling/source-layout.json` maps it to the established installed layout; generated views and installed resources are not additional author copies. The core runtime depends on a fixed shared maintenance input declared in `tooling/maintenance-input.lock.json`.

Prioritize maintenance of existing Linux cloud instances while retaining direct local Hermes/Tavern installation. The desktop launcher has a separate author repository. Deployment and support scope is defined in the [product overview](docs/product/README.md#repository-scope); the current release workflow qualifies Linux core components. Development commands for other hosts do not establish installer acceptance on those platforms.

## Prepare

Use real Node.js 24 with npm, Python 3.11+ and tar. The root npm lock is for core development tools; production maintenance dependencies come from the fixed external input and are not regenerated from development dependencies.

Run from the Git repository root. Use a Python 3.11 interpreter explicitly;
the system `python3` on macOS may be an older version. These are development
dependencies, separate from Hermes' installed runtime.

macOS / Linux:

```sh
node -v
python3.11 --version
npm ci
node tooling/maintenance-input.mjs fetch
python3.11 -m venv .cache/test-venv
.cache/test-venv/bin/python -m pip install -r requirements-core-test.txt
export NORA_TEST_PYTHON="$PWD/.cache/test-venv/bin/python"
npm --prefix app/engine/sillytavern ci
npm --prefix nora-mcp ci
```

Windows PowerShell (with Python 3.11 registered in the Python launcher):

```powershell
node -v
py -3.11 --version
npm.cmd ci
node tooling/maintenance-input.mjs fetch
py -3.11 -m venv .cache/test-venv
& .\.cache\test-venv\Scripts\python.exe -m pip install -r requirements-core-test.txt
$env:NORA_TEST_PYTHON = (Resolve-Path .\.cache\test-venv\Scripts\python.exe).Path
npm.cmd --prefix app/engine/sillytavern ci
npm.cmd --prefix nora-mcp ci
```

If the Python launcher is unavailable, invoke the absolute installed Python 3.11
executable to create the same venv. Stop on a failed command before continuing;
PowerShell does not turn every native program's nonzero exit into an exception.

`NORA_TEST_PYTHON` selects the qualified interpreter. `NORA_MAINTENANCE_CACHE` may select a verified artifact cache; it must not be a source checkout. Fetching is explicit; normal source projection never discovers a latest input or falls back to another repository.

## Local run and debug

To build and run the authored Tavern checkout, use a private test data directory
and free port. The example below uses `.cache/dev-tavern-data` and port 18899;
change the port if occupied. User installation is documented separately in the
[source installation guide](docs/install-tavern.md). From the repository root:

```sh
npm --prefix app/engine/sillytavern run build:nora
npm --prefix app/engine/sillytavern start -- --dataRoot "$PWD/.cache/dev-tavern-data" --port 18899
```

Use `npm.cmd` for these commands in PowerShell. Stop with Ctrl+C. For Node
debugging, replace the start command with
`npm --prefix app/engine/sillytavern run debug -- --dataRoot "$PWD/.cache/dev-tavern-data" --port 18899`;
it starts the existing inspector entry with the same isolated data and port.
Do not start a second server against user data to debug an installed instance.
MCP has a separate stdio entry and requires explicit instance configuration;
follow [nora-mcp/README.md](nora-mcp/README.md#实例配置), not a bare server launch.

## Test and run

Choose the level needed for the change; the rows below are not a requirement to
repeat every narrower suite after the full gate has passed.

| Entry | Evidence provided | Output |
| --- | --- | --- |
| Root `npm test` | Core ownership, fixed-input and documentation contracts; not all product tests | Console result |
| `node tooling/checks/verify-core.mjs` | Deployment `.test.cjs` and `.test.mjs` plus Python consumer suites using one projected source identity | `.cache/core-source-result.json` and referenced run receipts |
| `node tooling/checks/core-source-gate.mjs` | Backup safety, fixed-input/release contracts, deployment consumers, full MCP unit/integration suites, Story Profile Python tests and Tavern workflows | `.cache/core-qualification.json` plus the source result |
| `node tooling/release/build-core-components.mjs --output NEW_DIRECTORY` | Committed source, fixed legacy-client inputs and Linux component packaging | The requested output's component acceptance receipt |

Real model providers, account pairing, historical upgrades, interruptions and
remote entry access need their own applicable target-environment evidence.
Fixture success, source success and deployed user success are separate states.
Documentation-only edits need the relevant document/reference checks, not a
three-platform product rebuild.

Examples of the existing entries, not a mandatory sequential checklist:

```sh
npm test
node tooling/checks/verify-core.mjs
node tooling/checks/core-source-gate.mjs
node tooling/run.mjs node --test tests/deployment/core_releases.test.cjs
node tooling/run.mjs python -B -m unittest tests.deployment.test_first_install tests.deployment.test_nora_system
node tooling/run.mjs npm --prefix app/engine/sillytavern run test:nora
```

Deployment helpers run in the disposable installed-layout view generated by `tooling/run.mjs`. The actual core and tests cross the same shared execution interface. Keep unit fixtures, actual native executors, complete installations and external-account acceptance separate. Run native process-inspection suites sequentially on a host; paths alone cannot isolate their process-table observations.

For Story Profile, edit `story-profile/` and explicitly run the engine's `sync:story-profile` and `check:story-profile-source` scripts. Do not edit `app/story_profile_runtime/` independently.

## Accepted component construction

After committing the source and passing `core-source-gate.mjs`, construct the Linux cloud core batch:

```sh
node tooling/release/build-core-components.mjs --output "$PWD/.cache/accepted-core-components-new"
```

The output must be new. This entry builds core archives/modules, verifies the fixed legacy-client delivery inputs and records source/input/package digests. It does not fetch a Hermes runtime, create platform `nora-system` metadata, execute desktop/native installation acceptance or publish. The GitHub `core-build.yml` workflow uses this component path on Ubuntu 24.04.

## Build

Run the core packager from this Git checkout:

```sh
node tooling/release/package-release.mjs --candidate --components-only
```

This command builds core archives/modules and the Tavern/MCP artifacts while preserving existing installed paths, source hashes, file allowlists and dependency receipts. Use the packager directly for local candidates; accepted batches use `build-core-components.mjs`. The packager does not execute tests; its manifest says `packaging-only`.

Candidate mode includes unignored source and records dirty status. Stable construction requires a clean committed tree. Construction never constitutes publication permission; pushing, uploading, tagging and promotion require explicit authorization and exact accepted artifacts. Do not commit credentials, runtime homes, dependencies, logs or release outputs.

See [core maintenance](docs/core-maintenance.md), [source map](docs/REPOSITORY.md), and [release process](docs/release-process.md).
