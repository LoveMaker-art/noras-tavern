# Core development

Start with the [source map](docs/REPOSITORY.md) and the commands below. Installation and release procedures remain in their dedicated guides. Public documentation and checks work in a fresh clone without local planning files.

The maintainer keeps `AGENTS.md`, `CONTEXT.md`, `.sdd.json`, `specs/` and root `product/` as local governance, excluded through `.git/info/exclude`. They are optional for public contributors and must not be force-added. `nora/AGENTS.md` is product runtime content and remains tracked. To use the maintainer's SDD process, restore its private files locally and read its root entry; published user and source guides remain here.

Edit authored core source in this repository. `tooling/source-layout.json` maps it to the established installed layout; generated views and installed resources are not additional author copies. The core runtime depends on a fixed shared maintenance input declared in `tooling/maintenance-input.lock.json`.

Prioritize maintenance of existing Linux cloud instances while retaining direct local Hermes/Tavern installation. The desktop launcher has a separate author repository. The [source map](docs/REPOSITORY.md) describes ownership; the current release workflow qualifies Linux core components. Development commands for other hosts do not establish installer acceptance on those platforms.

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
[source installation guide](docs/operations/source-tavern.md). From the repository root:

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

1. For bug fixes and small features, prefer extending the existing suite for the owning business domain. Do not create single-case files by phase number or patch topic unless independent runtime isolation is required, such as long timeouts, real subprocesses or native locks.
2. New engine tests in `app/engine/sillytavern/tests/` must match `nora-*.test.mjs` and register cases with `test()` from `node:test`. Do not add top-level test scripts without `test()` or orphan files outside discovery.
3. Prefer adding static architecture boundary checks to an existing domain contract script instead of another standalone `*-contract.mjs` subprocess.
4. When renaming or merging files explicitly listed by `tooling/checks/verify-backup-safety.mjs` or `tooling/checks/verify-product-workflows.mjs`, update the gate lists in the same commit.

Use the [deployment test and acceptance navigation](tests/deployment/README-nora-acceptance.md)
to locate consumer suites and distinguish source checks from native acceptance.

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

## 专项验证

按实际改动选择专项入口；以下是验证命令，不会因出现在文档中取得安装、部署或发布授权。先完成上方固定输入与独立环境准备。

### 文档与规格

```sh
npm test
node --test .githooks/tests/staged.test.mjs
node .githooks/verify-specs.mjs --if-present
sh .githooks/pre-commit
```

最后一条读取实际暂存快照。公开文档检查不依赖本机治理文件；冻结来源的路径及 SHA-256 由 `.githooks/policy.json` 独立保护。`verify-specs` 在有本机 `specs/` 时完整检查能力规格与映射，无本机规格时 `--if-present` 只核对公开来源；本机治理者用不带该参数的命令要求规格必须存在。一次性接管脚本按 `9f6d8a65:.githooks/verify-migration.mjs` 追溯。

### Liveware 启动与入口投递

```sh
node tooling/run.mjs python -B -m unittest tests.deployment.test_liveware_independent_startup
node tooling/run.mjs python -B -m unittest tests.deployment.test_liveware_greeting_order
node tooling/run.mjs python -B -m unittest discover -s tests/deployment -p 'test_liveware*.py'
```

保留字面参数 `python`，由源码助手选择 `NORA_TEST_PYTHON` 或本树已准备的测试 venv；不替换为任意裸 `python3`。这些夹具和模拟网络检查不能代替真实注册、模型问候、入口投递及打开验收。

### 聊天备份

```sh
node --test tests/backup-safety-gate.test.mjs tests/core/repository.test.mjs
node tooling/checks/verify-backup-safety.mjs
```

使用真实 Node.js 24。第二条运行引擎备份／界面／账本专项、MCP TypeScript、单元和实际 stdio→HTTP 集成，并核对现有首屏资源预算；任一失败、终止、编译错误或超时都必须阻止门禁通过。当前参数和证据解释见[备份维护](docs/operations/chat-backups.md)。

现有备份开发回归目标为两秒：采集性能取 P95，大清单读取取三次样本的中位数；最大采集耗时和全部清单样本仍须记录。测试应先建立已完成快照，再核对一秒前台截止及过期任务不得晚提交／清理的保护，超时警告不计创建成功。这是现行测试口径，不表示本次文档整理重新运行了该性能验收。

世界资源隔离与 MVU 采集回归属于上方 Tavern 工作流入口；诊断事件、资源权限和真实页面／模型分别核对，不能只看源码测试通过。

## 工程门禁配置

仓库启用 `extensions.worktreeConfig`；在选定工作树执行 `git config --worktree core.hooksPath .githooks`，避免common/local配置影响并行任务。新克隆先核对worktreeConfig条件再显式启用；hook入Git，配置不随提交传播。

最小 hook 只用 Git、POSIX shell 和 Node 内置模块读取暂存快照，不安装依赖、不自动修复、不跑全量业务回归。公开文档入链、工程脚本、冻结来源及本机治理文件强制入库由永久守卫检查；本机规格另用上方显式命令核对。新增克隆如需本机治理，先把五类根路径写入 `.git/info/exclude`；误暂存时用 `git rm --cached` 保留文件并移出索引，禁止 `git add -f`。

## 源码索引

需要重新生成本机源码索引时运行：

```sh
node tooling/checks/index-project.mjs
```

输出在忽略的 `.codebase-memory/project-index.json`，不复制进受管文档。作者模块的物理边界仍由[仓库地图](docs/REPOSITORY.md)维护，历史生成索引不作为当前地图。

## Accepted component construction

After committing the source and passing `core-source-gate.mjs`, construct the Linux cloud core batch:

```sh
node tooling/release/build-core-components.mjs --output "$PWD/.cache/accepted-core-components-new"
```

The output must be new. This entry builds core archives/modules, verifies the fixed legacy-client delivery inputs and records source/input/package digests. It does not fetch a Hermes runtime, create platform `nora-system` metadata, execute desktop/native installation acceptance or publish. The GitHub `core-build.yml` workflow uses this component path on Ubuntu 24.04.

## Build

The [tooling navigation](tooling/README.md) describes source projection, build
tools, and the CI/build/publication workflow boundaries.

Run the core packager from this Git checkout:

```sh
node tooling/release/package-release.mjs --candidate --components-only
```

This command builds core archives/modules and the Tavern/MCP artifacts while preserving existing installed paths, source hashes, file allowlists and dependency receipts. Use the packager directly for local candidates; accepted batches use `build-core-components.mjs`. The packager does not execute tests; its manifest says `packaging-only`.

Candidate mode includes unignored source and records dirty status. Stable construction requires a clean committed tree. Construction never constitutes publication permission; pushing, uploading, tagging and promotion require explicit authorization and exact accepted artifacts. Do not commit credentials, runtime homes, dependencies, logs or release outputs.

See [core maintenance](docs/core-maintenance.md), [source map](docs/REPOSITORY.md), and [release process](docs/release-process.md).
