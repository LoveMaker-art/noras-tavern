#!/usr/bin/env python3
"""Read and adapt a standalone Tavern through the existing updater transaction."""
from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path, PurePosixPath
import re
import sys

HERE = Path(__file__).resolve().parent


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def updater():
    return module('nora_task_standalone_updater', HERE / 'update.py')


def failure(message, code='VERIFICATION_FAILED'):
    error = RuntimeError(message)
    error.code = code
    return error


def read(file):
    file = Path(file)
    for part in (file, *file.parents):
        if part.is_symlink():
            raise failure('独立更新目录包含链接，未修改现有安装。')
    value = json.loads(file.read_text(encoding='utf-8'))
    if not isinstance(value, dict):
        raise failure('独立更新记录不是对象，现有文件已保留。')
    return value


def roots(args, update):
    binding = update.instance_paths(args.hermes_home)
    if (Path(args.hermes_home) / 'nora-instance.json').exists() and (not binding or binding['desktopManaged']):
        raise failure('受管实例必须使用原系统后端，未切换为独立更新。')
    home, root = update.resolve_update_target(args.hermes_home, args.install_root)
    nora = Path(args.nora_home).expanduser().absolute()
    if not nora.is_absolute() or nora == Path(nora.anchor) or any(part.is_symlink() for part in (nora, *nora.parents)):
        raise failure('更新任务所属目录无法核验。')
    port = update.standalone_port(home, root)
    if port != args.port:
        tx_file = root / 'tavern-updates/transaction.json'
        tx_ok = False
        if tx_file.is_file():
            try:
                tx_record = read(tx_file)
                active_op = args.operation_id or getattr(getattr(sys, '_nora_operation_delegate', None), 'operation_id', None)
                if (tx_record.get('schema') in (1, 2)
                        and tx_record.get('runtimeMode') == 'vanilla-st'
                        and tx_record.get('status') == 'committed'
                        and (active_op is None or tx_record.get('operationId') == active_op)
                        and binding and binding.get('runtimeMode') == 'vanilla-st'
                        and port == binding.get('port')):
                    tx_ok = True
            except Exception:
                tx_ok = False
        if not tx_ok:
            raise failure('任务端口与原酒馆配置不一致，未修改安装。', 'CONDITIONS_CHANGED')
    return home, root, nora


def installed_identity(update, root, *, verify_contents=True):
    directory = root / 'tavern-updates'
    receipt = read(directory / 'installed.json')
    manifest_file = directory / 'installed-manifest.json'
    manifest = read(manifest_file)
    if (receipt.get('schema') not in (1, 2) or manifest.get('schema') != 'tavern-release/v2'
            or not re.fullmatch(r'[a-f0-9]{40}', str(receipt.get('commit', '')))
            or receipt['commit'] != manifest.get('commit')
            or not re.fullmatch(r'\d+\.\d+\.\d+(?:-beta\.\d+)?', str(receipt.get('version', '')))
            or receipt['version'] != manifest.get('versions', {}).get('tavern')
            or receipt.get('releaseManifestSha256') is not None
            and receipt['releaseManifestSha256'] != update.file_sha(manifest_file)):
        raise failure('已安装版本收据与发布清单不一致，现有数据和备份已保留。')
    artifacts = manifest.get('artifacts')
    if not isinstance(artifacts, dict) or not artifacts:
        raise failure('已安装程序缺少可核验文件清单。')
    vanilla_mode = receipt.get('runtimeMode') == 'vanilla-st'
    mapping = {'ops': root / 'apps/tavern-ops', 'nora-mcp': root / 'apps/nora-mcp'}
    if not vanilla_mode:
        mapping['app'] = root / 'apps/tavern-runtime'
    for name, digest in artifacts.items():
        relative = PurePosixPath(name)
        if (not isinstance(name, str) or relative.is_absolute() or '..' in relative.parts
                or len(relative.parts) < 2 or relative.parts[0] not in ('app', 'ops', 'nora-mcp')
                or not re.fullmatch(r'[a-f0-9]{64}', str(digest))):
            raise failure('已安装程序清单路径无效。')
        if relative.parts[0] not in mapping:
            continue
        file = mapping[relative.parts[0]].joinpath(*relative.parts[1:])
        if any(part.is_symlink() for part in (file, *file.parents)):
            raise failure('已安装程序目录包含链接，未修改现有安装：' + name)
        if verify_contents and (not file.is_file() or update.file_sha(file) != digest):
            raise failure('已安装程序文件与发布清单不一致：' + name)
    if vanilla_mode and isinstance(manifest.get('vanillaSt'), dict):
        bundle_mod = module('nora_task_standalone_bundle', HERE / 'bundle.py')
        if verify_contents and not bundle_mod.vanilla_st_matches(root, manifest):
            raise failure('已安装原版 SillyTavern 与发布清单不一致。')
    return receipt, manifest


def status(args, update, *, verify=True, health_timeout=3.0):
    home, root, nora = roots(args, update)
    # Admission proves ownership without requiring bytes that this transaction
    # is about to repair. Final/current/recovery verification remains strict.
    receipt, manifest = installed_identity(update, root, verify_contents=verify)
    if receipt.get('runtimeMode') == 'vanilla-st' or update.detect_runtime_mode(home, root) == 'vanilla-st':
        active_port = update.standalone_port(home, root)
        health = update.verify_vanilla_st_health(active_port, timeout_seconds=health_timeout)
        running = bool(isinstance(health, dict) and health.get('ok') is True)
        return {'standalone': True, 'installed': True, 'hermesInstalled': True, 'noraInstalled': True,
            'systemReady': True, 'setupCompleted': None, 'version': receipt['version'], 'commit': manifest['commit'],
            'port': active_port, 'running': running, 'runtimeMode': 'vanilla-st',
            'gatewayRunning': None, 'clawchatConnected': None, 'gatewayManaged': False,
            'noraHome': str(nora), 'hermesHome': str(home), 'installRoot': str(root),
            'worldVerification': None}
    runtime = update.standalone_runtime(root,home=home)
    runtime.verify_install()
    facts = runtime.status()
    if facts.get('inspection_error'):
        raise failure('无法核验原酒馆进程归属：' + facts['inspection_error'])
    running = facts.get('processes', {}).get('native') is True
    if running and (facts.get('port') != args.port or facts.get('health', {}).get('ok') is not True):
        raise failure('原酒馆进程未通过当前实例的健康与端口检查。')
    return {'standalone': True, 'installed': True, 'hermesInstalled': True, 'noraInstalled': True,
        'systemReady': True, 'setupCompleted': None, 'version': receipt['version'], 'commit': manifest['commit'],
        'port': args.port, 'running': running, 'gatewayRunning': None, 'clawchatConnected': None,
        'gatewayManaged': False, 'noraHome': str(nora), 'hermesHome': str(home), 'installRoot': str(root),
        'worldVerification': None}


def verify_closed_history(args, update, root, file, previous, expected_version):
    # A completed old task does not own the operator's data or backups. Verify
    # today's actual program, receipt and service instead of its discarded inputs.
    current = status(args, update, verify=False)
    receipt, _ = installed_identity(update, root)
    if (current['version'] != expected_version or current['version'] != receipt['version']
            or current.get('commit') != receipt['commit'] or read(file) != previous):
        raise failure('历史事务与当前真实安装不一致，未修改文件。')


def verify_prior_landed_installation(args, update, home, root, file, previous, *, helper=None):
    """Verify all 6 positive proofs that an unclosed 2.x standalone transaction landed intact.

    Returns (outcome, detail):
    - ('verified', full_journal) when all 6 proofs hold;
    - ('unrecoverable', reason) when Criterion 1 (full recovery.load) fails;
    - ('recovery-required', reason) when backup/journal is valid and recoverable,
      but any of Criteria 2-6 failed.
    """
    helper = helper or update.recovery_module()
    try:
        before_raw = file.read_bytes()
    except OSError as error:
        return 'unrecoverable', str(error)
    # 1. Historical transaction passes full recovery.load (with consistent device_map + backup SHA-256).
    try:
        full_journal = helper.load(home, root, full=True)
    except Exception as error:
        return 'unrecoverable', str(error)
    if full_journal.plan.get('before', {}).get('scope') != 'standalone-tavern':
        return 'unrecoverable', 'transaction_scope_mismatch'
    # 4. All targets reached phase=='applied', metadataPhase != 'restored', and state is not mid-swap/restored.
    targets = full_journal.plan.get('targets')
    state = full_journal.plan.get('state')
    if (not isinstance(targets, list) or not targets
            or not all(isinstance(item, dict) and item.get('phase') == 'applied' for item in targets)
            or full_journal.plan.get('metadataPhase') == 'restored'
            or (isinstance(state, dict) and state.get('phase') not in ('applied', 'untouched'))):
        return 'recovery-required', 'prior_transaction_incomplete_phase'
    # 2 & 3. Full installed_identity(verify_contents=True) and version matches prior target version.
    try:
        receipt, _ = installed_identity(update, root, verify_contents=True)
    except Exception as error:
        return 'recovery-required', str(error)
    expected_version = previous.get('version')
    if not isinstance(expected_version, str) or not expected_version or receipt.get('version') != expected_version:
        return 'recovery-required', 'prior_transaction_version_mismatch'
    # 5. Live status(verify=True) has no inspection_error and valid port/runtime state.
    try:
        current = status(args, update, verify=True)
    except Exception as error:
        return 'recovery-required', str(error)
    if current.get('version') != receipt['version'] or current.get('commit') != receipt['commit']:
        return 'recovery-required', 'prior_transaction_status_mismatch'
    # 6. Original transaction.json was not concurrently modified during verification.
    try:
        if read(file) != previous or file.read_bytes() != before_raw:
            return 'recovery-required', 'prior_transaction_changed_during_verification'
    except Exception as error:
        return 'recovery-required', str(error)
    return 'verified', full_journal


def _vanilla_st_effects(args, update, home, root, file, previous):
    """Self-contained state machine for all 3.0 vanilla-st transactions (schema 1 & 2).

    Never falls back to legacy 1.x recovery.py.
    """
    schema = previous.get('schema')
    backup_str = previous.get('backup')
    if (type(schema) is not int or schema not in (1, 2)
            or not isinstance(backup_str, str) or not backup_str
            or not Path(backup_str).is_absolute()):
        return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
            'canRecover': False, 'canResume': False, 'reason': 'vanilla_st_transaction_invalid'}
    backup_dir = Path(backup_str)
    tx_status = previous.get('status')
    tx_op = previous.get('operationId')
    same_op = args.operation_id is not None and tx_op == args.operation_id

    def _backup_owned_dir():
        if backup_dir.parent != root / 'tavern-backups':
            return False
        if any(part.is_symlink() for part in (backup_dir, *backup_dir.parents)):
            return False
        return backup_dir.is_dir()

    if tx_status == 'committed':
        if same_op:
            current = status(args, update)
            if current['version'] != previous.get('version'):
                raise failure('已提交事务与当前已安装版本不一致。')
            return {'effectState': 'changed', 'recoveryOutcome': 'not-required', 'canRecover': False,
                'canResume': True, 'status': 'committed', 'operationId': args.operation_id,
                'version': current['version'], 'commit': current['commit']}
        verify_closed_history(args, update, root, file, previous, previous.get('version'))
        return {'effectState': 'untouched', 'recoveryOutcome': 'not-required', 'canRecover': False,
            'canResume': False, 'status': 'committed', 'operationId': tx_op,
            'reason': 'vanilla_st_committed_verified'}

    if tx_status == 'restored':
        recovery_val = previous.get('recovery')
        if isinstance(recovery_val, str) and recovery_val.startswith('files-restored-start-failed'):
            return {'effectState': 'restored', 'recoveryOutcome': 'files-restored-start-failed',
                'canRecover': True, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                'reason': 'vanilla_st_start_failed'}
        if recovery_val == 'restored' or (schema == 1 and recovery_val is None):
            try:
                receipt, _ = installed_identity(update, root, verify_contents=True)
            except Exception as error:
                return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                    'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                    'reason': str(error)}
            if schema == 2:
                before_ver = previous.get('beforeVersion')
                if before_ver is not None and receipt.get('version') != before_ver:
                    return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                        'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                        'reason': 'vanilla_st_restored_version_mismatch'}
            b_receipt = update.backup_receipt(root, backup_dir) if _backup_owned_dir() else None
            if not b_receipt or b_receipt.get('status') != 'restored':
                return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                    'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                    'reason': 'vanilla_st_backup_receipt_unverified'}
            try:
                if read(file) != previous:
                    return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                        'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                        'reason': 'vanilla_st_transaction_changed'}
            except Exception as error:
                return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                    'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                    'reason': str(error)}
            if same_op:
                return {'effectState': 'restored', 'recoveryOutcome': 'restored-and-verified',
                    'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                    'reason': 'vanilla_st_restored_verified'}
            return {'effectState': 'untouched', 'recoveryOutcome': 'not-required',
                'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
                'reason': 'vanilla_st_restored_verified'}
        return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
            'canRecover': False, 'canResume': False, 'status': 'restored', 'operationId': tx_op,
            'backup': backup_str, 'reason': f'vanilla_st_restored_unrecognized: {recovery_val}; backup={backup_str}'}

    if tx_status == 'prepared':
        trees_dir = backup_dir / 'trees'
        if not _backup_owned_dir() or trees_dir.is_symlink():
            return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                'canRecover': False, 'canResume': False, 'status': 'prepared', 'operationId': tx_op,
                'backup': backup_str, 'reason': f'vanilla_st_prepared_backup_invalid: {backup_str}'}
        has_trees = trees_dir.exists() and (not trees_dir.is_dir() or any(trees_dir.iterdir()))
        has_swaps = bool(previous.get('appliedSwaps'))
        phase_ok = (previous.get('phase') == 'prepared') if schema == 2 else (previous.get('phase') in (None, 'prepared'))
        if phase_ok and not has_swaps and not has_trees:
            try:
                installed_identity(update, root, verify_contents=True)
                if read(file) != previous:
                    raise failure('事务记录在核验期间变化')
            except Exception as error:
                return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
                    'canRecover': False, 'canResume': False, 'status': 'prepared', 'operationId': tx_op,
                    'backup': backup_str, 'reason': str(error)}
            return {'effectState': 'untouched', 'recoveryOutcome': 'not-required',
                'canRecover': False, 'canResume': False, 'status': 'prepared', 'operationId': tx_op,
                'reason': 'vanilla_st_prepared_untouched'}
        return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
            'canRecover': False, 'canResume': False, 'status': 'prepared', 'operationId': tx_op,
            'backup': backup_str, 'reason': f'vanilla_st_prepared_with_backup_trees: {backup_str}'}

    if tx_status == 'applying':
        if (schema == 2 and isinstance(previous.get('appliedSwaps'), list)
                and _backup_owned_dir() and update.backup_receipt(root, backup_dir) is not None):
            return {'effectState': 'changed', 'recoveryOutcome': 'recovery-required',
                'canRecover': True, 'canResume': False, 'status': 'applying', 'operationId': tx_op,
                'reason': 'vanilla_st_interrupted'}
        return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
            'canRecover': False, 'canResume': False, 'status': 'applying', 'operationId': tx_op,
            'backup': backup_str, 'reason': f'vanilla_st_applying_unrecoverable: {backup_str}'}

    if tx_status == 'recovery-failed':
        return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
            'canRecover': False, 'canResume': False, 'status': 'recovery-failed', 'operationId': tx_op,
            'backup': backup_str,
            'reason': f'vanilla_st_recovery_failed: {previous.get("error") or ""}; backup={backup_str}'}

    return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required',
        'canRecover': False, 'canResume': False, 'status': tx_status, 'operationId': tx_op,
        'backup': backup_str, 'reason': f'vanilla_st_unknown_status: {tx_status}; backup={backup_str}'}


def effects(args, update):
    home, root, _ = roots(args, update)
    file = root / 'tavern-updates/transaction.json'
    if not file.exists():
        return {'effectState': 'untouched', 'recoveryOutcome': 'not-required', 'canRecover': False,
            'canResume': False, 'reason': 'no_journal'}
    previous = read(file)
    # Early standalone updaters committed without a recovery plan. They never
    # belong to this actor. Verify the live installation instead of attempting
    # to load them as a resumable modern transaction; keep the old record intact.
    if (set(previous) == {'schema', 'status', 'version', 'backup'}
            and previous['schema'] == 1 and previous['status'] == 'committed'
            and isinstance(previous['backup'], str) and Path(previous['backup']).is_absolute()):
        verify_closed_history(args, update, root, file, previous, previous['version'])
        return {'effectState': 'untouched', 'recoveryOutcome': 'not-required', 'canRecover': False,
            'canResume': False, 'status': 'committed', 'operationId': None,
            'reason': 'legacy_committed_verified'}
    if previous.get('runtimeMode') == 'vanilla-st':
        return _vanilla_st_effects(args, update, home, root, file, previous)
    plan = previous.get('recoveryPlan')
    if (args.operation_id is not None and previous.get('operationId') != args.operation_id
            and previous.get('schema') == 1 and previous.get('status') in ('committed', 'restored')
            and isinstance(plan, dict) and plan.get('schema') == 1
            and plan.get('hermesHome') == str(home) and plan.get('installRoot') == str(root)
            and isinstance(plan.get('before'), dict) and plan['before'].get('scope') == 'standalone-tavern'):
        expected = previous.get('version') if previous['status'] == 'committed' else plan['before'].get('version')
        verify_closed_history(args, update, root, file, previous, expected)
        return {'effectState': 'untouched', 'recoveryOutcome': 'not-required', 'canRecover': False,
            'canResume': False, 'status': previous['status'], 'operationId': previous.get('operationId'),
            'reason': 'prior_transaction_verified'}
    helper = update.recovery_module()
    observed = helper.effects(home, root)
    if observed.get('effectState') == 'unknown':
        return {**observed, 'canResume': False}
    journal = helper.load(home, root, full=False)
    if journal.plan['before'].get('scope') != 'standalone-tavern':
        return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required', 'canRecover': False,
            'canResume': False, 'reason': 'transaction_scope_mismatch'}
    same_operation = args.operation_id is None or journal.record.get('operationId') == args.operation_id
    if not same_operation:
        if journal.record.get('status') not in ('committed', 'restored'):
            outcome, detail = verify_prior_landed_installation(
                args, update, home, root, file, previous, helper=helper)
            if outcome == 'verified':
                return {'effectState': 'untouched', 'recoveryOutcome': 'not-required', 'canRecover': False,
                    'canResume': False, 'status': previous.get('status'), 'operationId': previous.get('operationId'),
                    'reason': 'prior_landed_installation_verified'}
            if outcome == 'unrecoverable':
                return {'effectState': 'unknown', 'recoveryOutcome': 'recovery-required', 'canRecover': False,
                    'canResume': False, 'reason': detail}
            if observed.get('effectState') != 'untouched':
                return {**observed, 'effectState': 'changed', 'recoveryOutcome': 'recovery-required',
                    'canRecover': bool(observed.get('canRecover')), 'canResume': False,
                    'reason': detail}
        return {**observed, 'canRecover': False, 'canResume': False, 'reason': 'other_operation'}
    if journal.record.get('status') == 'committed':
        current = status(args, update)
        if current['version'] != journal.record['version']:
            raise failure('已提交事务与当前已安装版本不一致。')
        return {**observed, 'effectState': 'changed', 'recoveryOutcome': 'not-required', 'canRecover': False,
            'canResume': True, 'version': current['version'], 'commit': current['commit']}
    return {**observed, 'canResume': False}


def require_owner(args, update):
    gate = update._operation_control.require_operation()
    gate.assert_active()
    if args.operation_id and args.operation_id != gate.operation_id:
        raise failure('此任务不属于当前执行者，未修改文件。', 'OPERATION_REQUEST_CONFLICT')
    return gate


def verify_committed(args, update):
    require_owner(args, update)
    home, root, _ = roots(args, update)
    gate = getattr(sys, '_nora_operation_delegate')
    tx_file = root / 'tavern-updates/transaction.json'
    if tx_file.exists():
        tx_record = read(tx_file)
        if (tx_record.get('schema') in (1, 2) and tx_record.get('runtimeMode') == 'vanilla-st'
                and tx_record.get('status') == 'committed'):
            if tx_record.get('operationId') != gate.operation_id:
                raise failure('未找到属于当前任务的已提交独立更新，禁止重复更新。')
            current = status(args, update, health_timeout=10.0)
            if tx_record.get('schema') == 2:
                require_running = bool(
                    tx_record.get('isSunsetMigration')
                    or tx_record.get('runtimeChanged')
                    or tx_record.get('beforeRunning') is not False
                )
            else:
                require_running = True
            if (current['version'] != tx_record['version']
                    or current.get('runtimeMode') != 'vanilla-st'
                    or (require_running and current.get('running') is not True)):
                raise failure('新版原版 SillyTavern 文件或服务状态尚未通过验收。')
            return {**current, 'updateVerified': True, 'operationVerified': True}
    helper = update.recovery_module()
    journal = helper.load(home, root)
    if (journal.record.get('operationId') != gate.operation_id or journal.record.get('status') != 'committed'
            or journal.plan['before'].get('scope') != 'standalone-tavern'):
        raise failure('未找到属于当前任务的已提交独立更新，禁止重复更新。')
    current = status(args, update)
    if current['version'] != journal.record['version'] or current['running'] != journal.plan['before']['running']:
        raise failure('新版文件或原有服务状态尚未通过验收。')
    return {**current, 'updateVerified': True, 'operationVerified': True}


def release_bootstrap(args, update):
    """Prefer the verified release-bundled bootstrap when present so newer releases govern planning/execution."""
    candidate = args.release_dir / 'tavern-updater-bootstrap.py'
    manifest_file = args.release_dir / 'release-manifest.json'
    if candidate.is_file() and manifest_file.is_file():
        manifest = read(manifest_file)
        expected = (manifest.get('bootstrap') or {}).get('sha256')
        if not isinstance(expected, str) or not re.fullmatch(r'[a-f0-9]{64}', expected):
            raise failure('发布清单缺少有效的更新器校验值，当前安装未修改。')
        if update.file_sha(candidate) != expected:
            raise failure('更新器校验失败，当前安装未修改。')
        return candidate
    return HERE / 'bootstrap.py'


def execute(args):
    update = updater()
    home, root, _ = roots(args, update)
    if args.command in ('status', 'repair-preflight'):
        return status(args, update, verify=args.command == 'status')
    if args.command == 'operation-effects':
        return {'effects': effects(args, update)}
    if args.command == 'plan-update':
        bootstrap = module('nora_task_standalone_bootstrap', release_bootstrap(args, update))
        manifest, _, sums = bootstrap.verify_metadata(args.release_dir, args.manifest_sha256,
            allow_candidate=args.allow_candidate)
        archives, mode = bootstrap.required_archives(root, manifest)
        return {'archives': [{'name': name, 'sha256': sums[name]} for name in archives],
            'mode': mode, 'version': manifest['versions']['tavern']}
    require_owner(args, update)
    with update.guarded_standalone_execution(home, root):
        if args.command == 'verify-current-update':
            current = status(args, update)
            if not args.version or args.version.removeprefix('v') != current['version']:
                raise failure('当前安装与固定验收版本不一致，未创建更新事务。', 'CONDITIONS_CHANGED')
            return {**current, 'updateVerified': True, 'operationVerified': True, 'noUpdate': True}
        if args.command == 'update':
            bootstrap = release_bootstrap(args, update)
            manifest_sha = args.manifest_sha256 or update.file_sha(args.release_dir / 'release-manifest.json')
            selected = read(args.release_dir / 'release-manifest.json')
            if (args.tag and args.tag.removeprefix('v') != update.publication_tag(selected).removeprefix('v')
                    or args.target_commit and args.target_commit != selected.get('commit')):
                raise failure('固定发布身份与更新任务不一致，未修改安装。', 'CONDITIONS_CHANGED')
            command = [sys.executable, '-B', '-u', str(bootstrap), '--hermes-home', str(home),
                '--install-root', str(root), '--release-dir', str(args.release_dir),
                '--manifest-sha256', manifest_sha, '--apply', '--confirm']
            if args.allow_candidate:
                command.append('--allow-candidate')
            # The downloaded verified release runner performs the transaction;
            # this adapter does not replace files, start services or own a log.
            update._operation_control.managed_run(command, check=True)
            return verify_committed(args, update)
        if args.command == 'recover-update':
            with update.installer_lock(root):
                update.recover_standalone(home, root)
            current = status(args, update)
            observed = effects(args, update)
            if observed.get('effectState') != 'restored' or observed.get('recoveryOutcome') != 'restored-and-verified':
                raise failure('独立更新恢复结果尚未通过验证。')
            return {**current, 'updateRecovered': True, 'recoveryVerification': 'confirmed', 'effects': observed}
        if args.command == 'resume-committed-update':
            return verify_committed(args, update)
    raise failure('不支持的独立更新命令。', 'OPERATION_ENTRY_UNSUPPORTED')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('nora-home', 'hermes-home', 'install-root'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--release-dir', type=Path)
    parser.add_argument('--manifest-sha256')
    parser.add_argument('--allow-candidate', action='store_true')
    parser.add_argument('--operation-id')
    parser.add_argument('--kind')
    parser.add_argument('--tag')
    parser.add_argument('--target-commit')
    parser.add_argument('--version')
    parser.add_argument('command', choices=('status', 'repair-preflight', 'plan-update', 'update', 'operation-effects',
        'recover-update', 'resume-committed-update', 'verify-current-update'))
    args = parser.parse_args(argv)
    if not 1024 <= args.port <= 65535 or args.kind not in (None, 'update', 'repair', 'recover'):
        raise failure('更新任务参数无效。')
    if args.command in ('plan-update', 'update') and args.release_dir is None:
        raise failure('更新缺少固定发布目录。')
    print(json.dumps({'event': 'result', **execute(args)}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'event': 'error', 'code': getattr(error, 'code', 'VERIFICATION_FAILED'),
            'message': str(error)}, ensure_ascii=False), flush=True)
        raise SystemExit(1)
