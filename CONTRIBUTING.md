# Core development

Start with the [source map](docs/REPOSITORY.md) and the commands below. Installation and release guides live under `docs/operations/` and `docs/release-process.md`. Public documentation and checks work in a fresh clone without local planning files.

Maintainer governance files (`AGENTS.md`, `CONTEXT.md`, `.sdd.json`, `specs/`, and root `product/`) stay local via `.git/info/exclude` and must not be force-added. `nora/AGENTS.md` is product runtime content and remains tracked.

Edit authored core source only. `tooling/source-layout.json` projects it to the installed layout; generated views are not editable copies. Shared maintenance executors are pinned in `tooling/maintenance-input.lock.json`. This repository prioritizes Linux cloud core instances while preserving direct local Hermes/Tavern installation.

## Prepare

Requires Node.js 24 (with npm), Python 3.11+, and `tar`. Run from the repository root using an explicit Python 3.11 interpreter (separate from Hermes' runtime).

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

Windows PowerShell (with Python 3.11 registered in `py`):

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

`NORA_TEST_PYTHON` selects the test interpreter; `NORA_MAINTENANCE_CACHE` optionally points to a verified artifact cache (never a source checkout).

## Local run and debug

Build and run Tavern against an isolated data directory and free port (for example `.cache/dev-tavern-data` on port `18899`; use `npm.cmd` on PowerShell):

```sh
npm --prefix app/engine/sillytavern run build:nora
npm --prefix app/engine/sillytavern start -- --dataRoot "$PWD/.cache/dev-tavern-data" --port 18899
```

For Node debugging, replace `start` with `run debug` using the same isolated `--dataRoot` and `--port`. Do not run a second server against live user data. For MCP stdio setup, follow [nora-mcp/README.md](nora-mcp/README.md#实例配置).

## Test and run

Pick the suite that matches your change (see [deployment test navigation](tests/deployment/README-nora-acceptance.md) for consumer suites):

1. Extend the existing suite for the owning domain rather than creating per-patch single-case files (unless independent runtime isolation is required).
2. Engine tests under `app/engine/sillytavern/tests/` must match `nora-*.test.mjs` and register cases via `test()` from `node:test`.
3. Add static architecture boundary checks to an existing domain contract script instead of spawning new standalone contract subprocesses.
4. When renaming or merging files referenced by `tooling/checks/verify-backup-safety.mjs` or `tooling/checks/verify-product-workflows.mjs`, update those gate lists in the same commit.

| Entry | Coverage | Output |
| --- | --- | --- |
| `npm test` | Core ownership, fixed-input, and documentation contracts (not full product tests) | Console |
| `node tooling/checks/verify-core.mjs` | Deployment `.test.cjs`/`.test.mjs` and Python consumer suites on one projected source view | `.cache/core-source-result.json` |
| `node tooling/checks/core-source-gate.mjs` | Backup safety, release contracts, deployment consumers, MCP unit/integration, Story Profile, and Tavern workflows | `.cache/core-qualification.json` |
| `node tooling/release/build-core-components.mjs --output NEW_DIRECTORY` | Committed source, fixed legacy inputs, and Linux component packaging | Component acceptance receipt |

Common commands:

```sh
npm test
node tooling/checks/verify-core.mjs
node tooling/checks/core-source-gate.mjs
node tooling/run.mjs node --test tests/deployment/core_releases.test.cjs
node tooling/run.mjs python -B -m unittest tests.deployment.test_first_install tests.deployment.test_nora_system
node tooling/run.mjs npm --prefix app/engine/sillytavern run test:nora
```

Deployment suites run inside the disposable layout projected by `tooling/run.mjs`; run process-inspection suites sequentially on a host. For Story Profile changes, edit `story-profile/` and run `sync:story-profile` + `check:story-profile-source` in `app/engine/sillytavern` rather than editing `app/story_profile_runtime/` directly.

## 专项验证

按实际改动选用对应命令（先完成上方环境与固定输入准备）：

### 文档与规格

```sh
npm test
node --test .githooks/tests/staged.test.mjs
node .githooks/verify-specs.mjs --if-present
sh .githooks/pre-commit
```

`pre-commit` 检查当前暂存快照；公开文档门禁不依赖本机治理文件，冻结原文件哈希由 `.githooks/policy.json` 保护。本机治理者在含 `specs/` 的环境中直接运行 `node .githooks/verify-specs.mjs`。

### Liveware 启动与入口投递

```sh
node tooling/run.mjs python -B -m unittest tests.deployment.test_liveware_independent_startup
node tooling/run.mjs python -B -m unittest tests.deployment.test_liveware_greeting_order
node tooling/run.mjs python -B -m unittest discover -s tests/deployment -p 'test_liveware*.py'
```

命令中保留字面 `python`，由 `tooling/run.mjs` 自动选择已配置的测试解释器。

### 聊天备份

```sh
node --test tests/backup-safety-gate.test.mjs tests/core/repository.test.mjs
node tooling/checks/verify-backup-safety.mjs
```

使用 Node.js 24 执行。`verify-backup-safety.mjs` 同时覆盖引擎备份／界面／账本回归、MCP 编译与 stdio→HTTP 集成及现行首屏资源预算（详细规则见 [备份维护](docs/operations/chat-backups.md)）。备份回归目标为 2 秒（采集取 P95、大清单读取取三次中位数），并校验 1 秒前台截止与过期任务拦截保护。

## 工程门禁配置

在工作树中启用最小钩子（避免影响并行工作树）：

```sh
git config --worktree core.hooksPath .githooks
```

钩子仅使用 Git、POSIX shell 与 Node 内置模块，校验暂存快照的链接、脚本语法、冻结来源及本机治理隔离。若误暂存本机治理文件，用 `git rm --cached` 移出索引并保留本地文件。

## 源码索引

按需更新本机源码索引（输出在忽略目录 `.codebase-memory/project-index.json`）：

```sh
node tooling/checks/index-project.mjs
```

## Accepted component construction

After committing source and passing `core-source-gate.mjs`, build Linux cloud core components into a new output directory:

```sh
node tooling/release/build-core-components.mjs --output "$PWD/.cache/accepted-core-components-new"
```

This builds core archives/modules, validates fixed legacy inputs, and writes source/package digests (matching GitHub's `core-build.yml` workflow on Ubuntu 24.04).

## Build

For local candidate packaging (no tests executed; see [tooling navigation](tooling/README.md)):

```sh
node tooling/release/package-release.mjs --candidate --components-only
```

Stable builds require a clean committed tree; pushing, tagging, and publishing require explicit authorization. Never commit credentials, runtime homes, dependencies, logs, or release outputs.

See [core maintenance](docs/core-maintenance.md), [source map](docs/REPOSITORY.md), and [release process](docs/release-process.md).
