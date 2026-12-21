# ADR 0020: 跨重启持久恢复身份契约、3.0 独立更新事务状态机与单一真源发布渠道解析

日期：2026-12-18
状态：Accepted

## 背景

在云端 2.x 存量实例跨代升至 3.0 原版 SillyTavern（`vanilla-st`）以及 3.0 测试版自身增量升级过程中，线上真实排障与静态源码审计暴露出三类根源性架构冲突：

1. **同进程竞态防护与跨重启持久身份混为一谈**：`deployment/update/recovery.py` 将 `[st_dev, st_ino]` 持久化作为目录唯一身份。在 Linux 容器／overlayfs／挂载卷重建后，内核动态重新分配的 `st_dev` 会合法漂移（例如 `11113 → 11122`），即使整树 SHA-256 与 `st_ino` 100% 一致也会触发 `旧文件备份身份或内容不一致`，将老用户永久锁死在 `UPDATE_RECOVERY_REQUIRED`（`canRecover=False`）；同时，历史已完整落地并长期稳定运行的 2.x 失败收据缺乏“全量正证据核验后归档放行”机制。
2. **3.0 `vanilla-st` 事务缺少独立闭环状态机**：`deployment/update/update.py` 写出的极简 `schema: 1, runtimeMode: "vanilla-st"` 事务在 `task_backend.py` 中仅特判了 `committed`，一旦遭遇健康检查回滚（`restored`）、写盘中断（`prepared`/`applying`）或恢复失败（`recovery-failed`），会跌落进 1.x 旧 `recovery.py` 因缺少 `recoveryPlan` 而永久自锁死；此外还存在前缀猜词遗漏受管插件/人格重载、纯版本号收据变更被 `up-to-date` 提前返回误伤、纯技能/MCP 更新被固定 `3.0s` ST 在线探测卡死、以及 1.x→2.0 退场迁移后置异常窗口遗漏服务与 Liveware 逆序撤回等一致性缺口。
3. **发布渠道解析多入口漂移**：`deployment/update/task.py` 写死读环境变量默认 `stable` 而无视显式 `--tag vX.Y.Z-beta.N` 与实例已装版本；`deployment/runtime/nora-tavern-update-check.py` 只读 `nora-instance.json`，导致无 `nora-instance.json` 的扁平云端 Beta 实例无法自动续追 Beta 渠道；`deployment/update/releases.js` 在显式 `--tag` 与渠道不匹配时给出模糊报错。

## 决策

围绕三条正交契约做结构性收拢（同时零修改外部固定共享维护输入 `tooling/maintenance-input.lock.json`）：

1. **同进程 `st_dev` 防竞态 vs 跨重启 `device_map + st_ino + SHA-256` 持久身份（`deployment/update/recovery.py`）**：
   - 同一次运行内的 TOCTOU 与同卷原子发布校验（`_publish_json`、`stage_program_for_publication`、`seal_offline`、`prepare_metadata_file`、`restore_legacy_extensions`）保持严格 `[st_dev, st_ino]` 比对不变；
   - 跨重启核验与恢复路径（`Journal.validate`、`check_tree`、`restore_tree`、`metadata_restore_entry`、`check_owned_metadata`、`checked_program_stage`、`legacy_state_paths`、`preserve_legacy_state`、`retire_volume_backups`）引入事务级**一致单射重映射表 `_DeviceMap`**（`old_dev <-> new_dev`）：
     - 若 `[st_dev, st_ino]` 精确相等则零额外开销直接通过并绑定 `old_dev -> old_dev`；
     - 若 `st_ino` 严格一致而 `st_dev` 漂移，必须同时满足路径无软链（`state`/配置快照额外执行 `reject_links`）、存在预期摘要时整树/文件 SHA-256 100% 匹配（即使 `full=False` 也不得跳过）、且 `old_dev <-> new_dev` 在本事务全局一致且单射；无内容摘要的活目标（`newIdentity`）仅在同设备对已由至少一处 SHA-256 核验通过的条目证实后才接受重映射；
   - 2.x 历史未关闭 `standalone-tavern` 事务（含 `status='failed'`）在新任务发起时，经 `deployment/update/task_backend.py:verify_prior_landed_installation()` 的 **6 重正证据全量核验**（完整 `recovery.load(full=True)`、非空 `targets` 全达 `applied` 且 `metadataPhase != 'restored'`、`installed_identity(verify_contents=True)` 全量通过、`installed.json['version'] == previous['version']`、`status(verify=True)` 无 `inspection_error` 且运行态正常、核验前后 `transaction.json` 未被并发修改）全部通过后，准入放行并由 `deployment/update/update.py:install()` 原子归档至 `backup/transaction-superseded.json`；任一条件未通过即 fail-closed 拦停（备份完好时返 `canRecover=True` 供恢复，备份损坏时返 `unknown` / `canRecover=False`）。

2. **3.0 `vanilla-st` 独立 `schema: 2` 事务状态机、声明式重载与完整逆序回滚（`deployment/update/update.py`、`deployment/update/task_backend.py`、`deployment/update/vanilla_st_migration.py`）**：
   - `_install_vanilla_st()` 写入 `schema: 2, runtimeMode: "vanilla-st"` 自洽事务，在替换前原子推进 `status='applying', phase='swapping'` 并逐项持久化 `appliedSwaps`（白名单 `namespace + relative`）；
   - `task_backend.py:_vanilla_st_effects()` 独立闭环处理全部 `runtimeMode == 'vanilla-st'`（向下兼容 `schema: 1` 与 `schema: 2`）的 `committed`、`restored`（含 `files-restored-start-failed`）、`prepared`（空写盘放行归档 `transaction-retired.json` vs `schema: 1` 非空 `backup/trees/` fail-closed）、`applying`（`canRecover=True`）及 `recovery-failed`（fail-closed），**彻底切断跌落 1.x `recovery.py` 的路径**；
   - 新增 `update.py:recover_vanilla_st()` 并接入 `recover_standalone()` 路由，按 `appliedSwaps` 逆序经 `allowed_target + safe_path` 校验还原文件树、`host` 与 `AGENTS.md`，恢复服务并验证 `installed_identity(verify_contents=True)`；
   - 引入不可变 `SwapItem(name, prepared, target, reload_gateway=False)` 替代前缀猜词，覆盖 `nora-mcp`、`host-hook-*`、`plugin-*`、`skill-*`、`retired-*`、`nora-context-*`、`nora-soul-*`、`clawchat-greeting-*`；`up-to-date` 门禁同步核验 `installed.json` 的 `version` 与 `commit`；`task_backend.py:verify_committed()` 放宽健康探测至 `10.0s` 并按 `isSunsetMigration / runtimeChanged / beforeRunning` 判定 ST 在线要求；
   - 在 `vanilla_st_migration.py` 抽出共享入口 `rollback_vanilla_st_migration()`，`_install_vanilla_st()` 在 `run_vanilla_st_migration()` 返回 `ok=True` 后立即置位 `migration_switched = True`，若在提交前抛异常则先停 `8000` 撤回服务与旧 Liveware 再逆序还原文件树，仅在 `restored` 与 `legacyHealthy` 均确认通过时记 `status='restored'`，否则记 `status='recovery-failed'`。

3. **单一真源 4 级发布渠道解析契约（`deployment/shared/release_channel.py` 与 `deployment/update/releases.js`）**：
   - 新增纯标准库模块 `deployment/shared/release_channel.py`（通过 `tooling/source-layout.json` 投影至 `ops/updater/release_channel.py` 并纳入 `tooling/release/release-source.mjs` 必选清单），由 `deployment/update/task.py` 与 `deployment/runtime/nora-tavern-update-check.py` 共用；
   - 严格按 **显式 `--tag`（与矛盾环境变量硬报冲突）→ 显式 `NORA_RELEASE_CHANNEL`（非法值硬报错）→ 只读持久状态（`nora-instance.json` `releaseChannel` 优先，其次 `installed.json` `-beta.<N>` 自动推导，绝不新建 `nora-instance.json`）→ 默认 `stable`** 四级优先级解析；
   - `deployment/update/releases.js` 保持既有 `accepts(release, channel)` 过滤合同不变，仅在显式 `--tag` 命中非草稿发布但被当前渠道拒绝时输出精确渠道不匹配诊断文案。

## 备选方案

1. **无条件忽略 `st_dev` 或按容器环境跳过备份身份检查**：
   - 未采用原因：易受跨卷 `inode` 碰撞伪造，削弱防篡改与防覆盖安全基线。
2. **在 `task_backend.py` 零散堆叠 `if status == 'restored'` 特判并保留 `schema: 1` 极简记录**：
   - 未采用原因：无法处理写盘中途强杀（`applying`）与启动失败重试（`files-restored-start-failed`），也无法区分 `beforeRunning` 与 `runtimeChanged`。
3. **通过引导扁平云端用户新建 `nora-instance.json` 或仅在 `task.py` 硬判 `-beta.`**：
   - 未采用原因：扁平目录无 `deployment: "core"` 的 `nora-instance.json` 会触发托管实例路径校验死锁，且仅改 `task.py` 会导致定时更新检查器继续漂移。

## 后果

- **收益**：彻底消除容器重启 `st_dev` 漂移死锁与 3.0 回滚后自锁死；2.x 历史已落地用户可经严格 6 重核验一步平滑升 3.0；受管插件/人格升级、纯版本 bump、离线 ST 增量更新与 1.x→2.0 后置故障窗口全部闭环；扁平云端 Beta 实例无需环境变量或伪造配置即可自动续追 Beta 并在正式版发布后通过 `--tag v3.0.0` 或 `NORA_RELEASE_CHANNEL=stable` 一键回切正式轨道。
- **代价与风险**：跨重启发生 `st_dev` 漂移时，即使 `full=False` 也会对漂移备份执行一次整树 SHA-256 校验（常规无漂移场景零额外开销）；`schema: 1` 遗留 `prepared` 若存在非空 `backup/trees/` 仍保守 fail-closed 需要人工核对备份路径。
- **验证方式**：
  - `node tooling/run.mjs python -m unittest tests/deployment/test_update_recovery.py tests/deployment/test_updater_task_backend.py -v`
  - `node tooling/run.mjs python -m unittest tests/deployment/test_vanilla_st_release_update.py tests/deployment/test_vanilla_st_migration.py -v`
  - `node tooling/run.mjs node --test tests/deployment/core_operation_policy.test.cjs tests/deployment/core_operation_state.test.cjs tests/deployment/core_operation_cli.test.cjs`
  - `node tooling/run.mjs python -m unittest tests/deployment/test_standalone_release_sources.py tests/deployment/test_update_check.py -v && node tooling/run.mjs node --test tests/deployment/core_releases.test.cjs`
  - `npm test && node --test .githooks/tests/staged.test.mjs`
- **重新决策触发条件**：若未来 1.x/2.x 彻底停止维护且不再支持跨代退场迁移，可评估移除旧 `recoveryPlan` 6 重核验与 1.x 退场回滚分支，仅保留 3.0 `vanilla-st` `schema: 2` 状态机。
