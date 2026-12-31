# Core development

Start with the [source map](docs/REPOSITORY.md) and the commands below. Installation and release guides live under `docs/operations/` and `docs/release-process.md`. Public documentation and checks work in a fresh clone without local planning files.

Maintainer governance files (`AGENTS.md`, `CONTEXT.md`, `.sdd.json`, `pm/`, `ops/`, `specs/`, and root `product/`) stay local via `.git/info/exclude` and must not be force-added. `nora/AGENTS.md` is product runtime content and remains tracked.

Edit authored core source only. `tooling/source-layout.json` projects it to the installed `ops/` compatibility layout; generated views are not editable copies. Shared maintenance executors are pinned in `tooling/maintenance-input.lock.json`, and the official unmodified SillyTavern `1.20.1` runtime is pinned in `tooling/vanilla-st-upstream.lock.json` (see [ADR 0015](docs/adr/0015-retire-modded-tavern-and-streamline-v3-release.md) and [ADR 0027](docs/adr/0027-upgrade-vanilla-st-1-20-1-and-three-state-worldbook-filter.md)).

<a id="prepare"></a>
## Prepare

Requires Node.js 24 (with npm), Python 3.11+, and `tar`. Run from the repository root using an explicit Python 3.11 interpreter (separate from Hermes' runtime).

macOS / Linux:

```sh
node -v
python3.11 --version
npm ci --ignore-scripts
node tooling/maintenance-input.mjs fetch
node tooling/vanilla-st-input.mjs fetch
python3.11 -m venv .cache/test-venv
.cache/test-venv/bin/python -m pip install -r requirements-core-test.txt
export NORA_TEST_PYTHON="$PWD/.cache/test-venv/bin/python"
npm --prefix nora-mcp ci --ignore-scripts
```

Windows PowerShell (with Python 3.11 registered in `py`):

```powershell
node -v
py -3.11 --version
npm.cmd ci --ignore-scripts
node tooling/maintenance-input.mjs fetch
node tooling/vanilla-st-input.mjs fetch
py -3.11 -m venv .cache/test-venv
& .\.cache\test-venv\Scripts\python.exe -m pip install -r requirements-core-test.txt
$env:NORA_TEST_PYTHON = (Resolve-Path .\.cache\test-venv\Scripts\python.exe).Path
npm.cmd --prefix nora-mcp ci --ignore-scripts
```

- `NORA_TEST_PYTHON` selects the Python 3.11 test interpreter.
- `NORA_MAINTENANCE_CACHE` optionally points to a verified maintenance artifact cache (never a source checkout).
- `NORA_VANILLA_ST_ARCHIVE` or `NORA_VANILLA_ST_CACHE` optionally points to a verified offline `nora-vanilla-st-1.20.1.tar.gz` archive/cache.

## Local run and debug

Verify pinned offline inputs and build `st-mcp` (`nora-mcp/`) before local testing:

```sh
node tooling/vanilla-st-input.mjs verify
npm --prefix nora-mcp run build
```

For local edge-proxy or `st-mcp` development, always point at an isolated state directory and a free loopback port rather than live user data. To launch the `st-edge-proxy.mjs` sidecar against an unpacked official SillyTavern `1.20.1` tree, pass `--st-root`, `--data-root`, and `--port` (for example port `18000`); for `st-mcp` stdio configuration, see [nora-mcp/README.md](nora-mcp/README.md#实例配置).

<a id="test-and-run"></a>
## Test and run

Pick the suite that matches your change (see [deployment test navigation](tests/deployment/README-nora-acceptance.md) for consumer suites):

1. Extend the existing suite for the owning domain rather than creating per-patch single-case files (unless independent runtime isolation is required).
2. Add static architecture boundary checks to an existing domain contract script instead of spawning new standalone contract subprocesses.
3. Keep `tooling/checks/verify-backup-safety.mjs` and `tooling/checks/core-source-gate.mjs` updated in the same commit when renaming gate targets.

| Entry | Coverage | Output |
| --- | --- | --- |
| `npm test` | Core ownership, fixed-input, skill, edge-proxy, default API, telemetry, and documentation contracts | Console |
| `npm --prefix nora-mcp test` | `st-mcp` TypeScript build and unit suites (55 orthogonal tools, 12 domains, guardrails, telemetry, pre-write snapshots) | Console |
| `npm --prefix nora-mcp run test:integration` | `st-mcp` stdio→loopback-HTTP integration tests against isolated fixtures | Console |
| `node tooling/checks/verify-core.mjs` | Deployment `.test.cjs`/`.test.mjs` and Python consumer suites on one projected source view | `.cache/core-source-result.json` |
| `node tooling/checks/core-source-gate.mjs` | Full core source qualification: backup safety, core & delivery tests, deployment consumers, MCP unit/integration, Story Profile, and spec/doc checks | `.cache/core-qualification.json` |
| `node tooling/release/build-core-components.mjs --output NEW_DIRECTORY --require-vanilla-st` | Committed source, fixed inputs, official ST `1.20.1` archive, and Linux cloud component packaging | Component acceptance receipt |

Common commands:

```sh
npm test
npm --prefix nora-mcp test
npm --prefix nora-mcp run test:integration
node tooling/checks/verify-core.mjs
node tooling/checks/core-source-gate.mjs
node tooling/run.mjs node --test tests/deployment/core_releases.test.cjs
node tooling/run.mjs python -B -m unittest tests.deployment.test_first_install tests.deployment.test_nora_system
python3 -m unittest discover -s story-profile/tests
```

Deployment suites run inside the disposable layout projected by `tooling/run.mjs`; run process-inspection suites sequentially on a host.

<a id="专项验证"></a>
## 专项验证

按实际改动选用对应命令（先完成上方环境与固定输入准备）：

### 文档与规格

```sh
npm test
node --test .githooks/tests/staged.test.mjs
node .githooks/verify-specs.mjs --if-present
sh .githooks/pre-commit
```

`pre-commit` 检查当前暂存快照；公开文档门禁不依赖本机治理文件，冻结原文件哈希由 `.githooks/policy.json` 保护。含本机治理目录的环境同样使用 `node .githooks/verify-specs.mjs --if-present` 校验全部本机文档与 `product/*.md` 源码映射。

### Liveware 启动与入口投递

```sh
node tooling/run.mjs python -B -m unittest tests.deployment.test_liveware_independent_startup
node tooling/run.mjs python -B -m unittest tests.deployment.test_liveware_greeting_order
node tooling/run.mjs python -B -m unittest discover -s tests/deployment -p 'test_liveware*.py'
```

命令中保留字面 `python`，由 `tooling/run.mjs` 自动选择已配置的测试解释器。

<a id="聊天备份"></a>
### 聊天备份

```sh
node --test tests/backup-safety-gate.test.mjs tests/core/repository.test.mjs
node tooling/checks/verify-backup-safety.mjs
```

使用 Node.js 24 执行。`verify-backup-safety.mjs` 编译 `nora-mcp` 并运行备份安全与恢复门禁（`nora-mcp/tests/st-wave2a-hardening.test.mjs`、`nora-mcp/tests/st-wave2b-runtime.test.mjs` 与 `nora-mcp/tests/st-stage1-overhaul-contract.test.mjs`），保护 `st-mcp` 写前 5 份零密钥滚动快照与受控恢复合同（详细规则见 [备份维护](docs/operations/chat-backups.md)）。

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
node tooling/vanilla-st-input.mjs fetch
node tooling/release/build-core-components.mjs --output "$PWD/.cache/accepted-core-components-new" --require-vanilla-st
```

This builds `nora-tavern-app.tar.gz`, `nora-tavern-ops.tar.gz`, `nora-tavern-nora-mcp.tar.gz`, embeds `nora-vanilla-st-1.20.1.tar.gz`, and writes source/package digests (matching `.github/workflows/core-build.yml` on Ubuntu 24.04).

## Build

For local candidate packaging (no tests executed; see [tooling navigation](tooling/README.md)):

```sh
node tooling/release/package-release.mjs --candidate --components-only --require-vanilla-st
```

Stable builds require a clean committed tree; pushing, tagging, and publishing require explicit authorization. Never commit credentials, runtime homes, dependencies, logs, or release outputs.

See [core maintenance](docs/core-maintenance.md), [source map](docs/REPOSITORY.md), and [release process](docs/release-process.md).
