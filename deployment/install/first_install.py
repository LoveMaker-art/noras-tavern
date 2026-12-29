#!/usr/bin/env python3
"""Hermes-only first installer for Nora Tavern."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig
import tarfile
import tempfile
import time
import platform
import re
import stat
import uuid


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
HOST_HOOK = Path("hooks/tavern-liveware-register")
VOICE_ECHO_PLUGIN = Path("plugins/nora-voice-echo")
ST_WIKI_PLUGIN = Path("plugins/nora-st-wiki")
ST_KB = Path("st-kb")
_installation_state = None


def state_root(root):
    return _installation_state if _installation_state is not None else Path(root) / 'tavern-state'


def log(message: str) -> None:
    print("[nora-tavern-install] " + message, file=sys.stderr, flush=True)


def event(kind: str, **payload) -> None:
    print(json.dumps({"event": kind, **payload}, ensure_ascii=False), flush=True)


def safe(path: str | Path) -> Path:
    value = Path(path).expanduser().resolve()
    if value == Path("/"):
        raise RuntimeError("拒绝使用根目录作为安装目录")
    return value


def filesystem_path(path: str | Path) -> str:
    return _shared_paths.filesystem_path(path)


def install_workspace(nora_home: Path):
    root = Path(filesystem_path(nora_home)).resolve()
    parent = root / ".tmp"
    if not parent.resolve().is_relative_to(root):
        raise RuntimeError("安装临时目录越过隔离目录，已停止")
    parent.mkdir(parents=True, exist_ok=True)
    return tempfile.TemporaryDirectory(prefix="i-", dir=parent)


def atomic(path: Path, data: bytes, mode: int = 0o600, *, publish=None) -> None:
    path = Path(filesystem_path(path))
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="." + path.name + ".", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        (publish or os.replace)(temporary, path)
        fsync_directory(path.parent)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def fsync_directory(path):
    if os.name == 'nt': return
    descriptor = os.open(filesystem_path(path), os.O_RDONLY)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)


def fsync_tree(path):
    path = Path(filesystem_path(path))
    if path.is_symlink(): return
    if path.is_dir():
        for child in path.iterdir(): fsync_tree(child)
        fsync_directory(path)
    else:
        # Windows' CRT commit requires a writable handle even when we only
        # flush an already copied file. Opening it does not replace its bytes.
        with path.open('r+b' if os.name == 'nt' else 'rb') as stream:
            os.fsync(stream.fileno())


def module_at(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载模块：" + str(path))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


_shared_paths_path = ROOT / 'ops/updater/bootstrap.py'
if not _shared_paths_path.is_file(): _shared_paths_path = HERE / 'update_paths.py'
_shared_paths = module_at("nora_install_paths", _shared_paths_path)
_diagnostics_path = HERE / "error_diagnostics.py"
if not _diagnostics_path.is_file():
    _diagnostics_path = HERE.parent / "shared/error_diagnostics.py"
_error_diagnostics = module_at("nora_install_error_diagnostics", _diagnostics_path)
_evidence_path = HERE / 'operation_evidence.py'
if not _evidence_path.is_file(): _evidence_path = HERE.parent / 'shared/operation_evidence.py'
_operation_evidence = module_at('nora_install_operation_evidence', _evidence_path)
_recovery_path = HERE / 'update_recovery.py'
if not _recovery_path.is_file(): _recovery_path = HERE.parent / 'updater/recovery.py'
_recovery = module_at('nora_first_install_recovery', _recovery_path)
_control_path = HERE / 'operation_control.py'
if not _control_path.is_file(): _control_path = HERE.parent / 'shared/operation_control.py'
_operation_control = module_at('nora_first_install_control', _control_path)


def assert_operation():
    if getattr(sys, '_nora_operation_delegate', None) is not None or os.environ.get('NORA_OPERATION_DELEGATE_ENDPOINT'):
        _operation_control.require_operation().assert_active()


def maintenance_run(command, **options):
    if getattr(sys, '_nora_operation_delegate', None) is None and not os.environ.get('NORA_OPERATION_DELEGATE_ENDPOINT'):
        return subprocess.run(command, **options)
    command = [str(value) for value in command]
    if not Path(command[0]).name.lower().startswith('python'):
        # Hermes console entry points run under the already validated Nora Python.
        entry = Path(command[0])
        if not entry.is_absolute() or entry.name.lower() not in ('hermes', 'hermes.exe'):
            raise RuntimeError('受管维护拒绝未委托的外部命令')
        command = [sys.executable, '-B', '-c',
            'import sys; from hermes_cli.main import main; sys.exit(main())', *command[1:]]
    return _operation_control.managed_run(command, **options)


class FirstInstallJournal:
    """One owned snapshot and resumable restore plan for first installation."""
    TAVERN = {'apps/tavern-runtime', 'apps/sillytavern-vanilla', 'apps/tavern-ops', 'apps/nora-mcp',
              'tavern-state/native-runtime/config.yaml', 'tavern-state/native-runtime/dependencies.json',
              'tavern-state/native-runtime/ready.json', 'tavern-state/native-runtime/runs',
              'tavern-state/vanilla-st', 'tavern-state/vanilla-st-runtime', 'tavern-state/vanilla-st-mode.json',
              'tavern-updates/installed.json',
              'tavern-updates/installed-manifest.json', 'tavern-updates/nora-system.json'}
    TAVERN |= {'tavern-state/native/default-user/extensions/' + name for name in
        ('JS-Slash-Runner', 'ST-Prompt-Template', 'advanced-preset', 'nora-story-ledger', 'nora-mvu', 'nora-ui', 'nora-ledger', 'nora-shell', 'nora-character-status')}
    VANILLA_STATE = {'vanilla-st', 'vanilla-st-runtime', 'vanilla-st-mode.json'}
    STATE = {name.removeprefix('tavern-state/') for name in TAVERN if name.startswith('tavern-state/')}
    LEGACY_STATE = STATE - VANILLA_STATE
    HERMES = _recovery.MANAGED | {'config.yaml', '.ignore', 'AGENTS.md', 'AGENTS.md.bak', 'nora-instance.json',
        'hooks/tavern-liveware-register', 'plugins/nora-voice-echo', 'plugins/nora-st-wiki', 'st-kb', 'clawchat/greeting.md', 'clawchat/nora-greeting.json',
        'clawchat/greeting.nora-example.md', 'plugins/clawchat/clawchat_gateway/adapter.py',
        'plugins/clawchat/clawchat_gateway/storage.py'} | {'skills/' + name for name in (_recovery.SKILLS | _recovery.RETIRED)}

    def __init__(self, directory, record):
        self.directory = Path(directory)
        self.file = self.directory / 'transaction.json'
        self.record = record
        self._archived_hermes = None

    @classmethod
    def create(cls, nora_home, hermes_home, install_root, *, operation_id=None, state=None):
        operation_id, operation = _operation_evidence.operation_directory(nora_home,
            operation_id=operation_id, install_root=install_root)
        roots = {'hermes': Path(hermes_home).resolve(), 'tavern': Path(install_root).resolve()}
        if state is not None and Path(state).resolve() != Path(install_root).resolve() / 'tavern-state':
            roots['state'] = Path(state).resolve()
        for root in roots.values(): Path(filesystem_path(root)).mkdir(parents=True, exist_ok=True)
        directory = operation / 'first-install'
        directory_io = Path(filesystem_path(directory))
        if directory_io.is_symlink(): raise RuntimeError('首装恢复目录不能是链接')
        Path(filesystem_path(operation)).mkdir(parents=True, mode=0o700, exist_ok=True)
        attempt, archive, missing = cls.retire_attempt(operation, operation_id, nora_home, roots)
        directory_io.mkdir(parents=True, mode=0o700, exist_ok=True)
        for owned in (directory, operation, operation.parent): os.chmod(filesystem_path(owned), 0o700)
        record = {'schema': 1, 'owner': 'nora-first-install', 'operationId': operation_id,
            'noraHome': str(Path(nora_home).resolve()), 'roots': {name: str(root) for name, root in roots.items()},
            'rootIdentities': {name: _recovery.identity(root) for name, root in roots.items()},
            'attempt': attempt, 'backupLayout': 'indexed-v1', 'status': 'preparing',
            'targets': [], 'checkpoints': {}, 'unrestored': []}
        if archive: record['previousArchive'] = archive
        if missing: record['missingReasons'] = missing
        journal = cls(directory, record); journal.save()
        rotation = operation / 'first-install-rotation.json'
        if Path(filesystem_path(rotation)).exists():
            state = _recovery.read_object(rotation); state['state'] = 'complete'
            atomic(rotation, json.dumps(state).encode())
        return journal

    @classmethod
    def retire_attempt(cls, operation, operation_id, nora_home, roots):
        """Rotate only proven inactive effects, with an intent outside the moved tree."""
        directory = _recovery.safe_path(operation, 'first-install')
        file = _recovery.safe_path(operation, 'first-install/transaction.json')
        rotation = operation / 'first-install-rotation.json'
        directory_io, file_io = Path(filesystem_path(directory)), Path(filesystem_path(file))
        state = _recovery.read_object(rotation) if Path(filesystem_path(rotation)).exists() else None
        expected = {'operationId': operation_id, 'noraHome': str(Path(nora_home).resolve()),
            'roots': {name: str(root) for name, root in roots.items()}}
        def check(record):
            if record.get('schema') != 1 or record.get('owner') != 'nora-first-install' or any(
                    record.get(key) != value for key, value in expected.items()):
                raise RuntimeError('首装重试记录身份或目标不一致')
            attempt = record.get('attempt', 1)
            if type(attempt) is not int or not 1 <= attempt <= 100:
                raise RuntimeError('首装尝试次数无效')
            return attempt
        if state is not None:
            if state.get('schema') != 1 or any(state.get(key) != value for key, value in expected.items()) or \
                    type(state.get('fromAttempt')) is not int or not 1 <= state['fromAttempt'] < 100 or \
                    state.get('toAttempt') != state['fromAttempt'] + 1 or state.get('state') not in ('intent', 'archived', 'complete'):
                raise RuntimeError('首装尝试归档记录不受信任')
            if state['state'] != 'complete':
                archive = operation / 'attempts' / f"attempt-{state['fromAttempt']:04d}" / 'first-install'
                if file_io.exists():
                    current = _recovery.read_object(file)
                    if check(current) == state['toAttempt']:
                        # A crash after the new sealed empty record was written.
                        current_journal = cls(directory, current); current_journal.validate()
                        if current.get('targets') or current.get('applyIntent'):
                            raise RuntimeError('首装新尝试已有活动现场，拒绝覆盖')
                        cls.validate_retired(operation, archive, state, expected)
                        state['state'] = 'complete'; atomic(rotation, json.dumps(state).encode())
                        return state['toAttempt'], str(archive.relative_to(operation)), current.get('missingReasons', [])
                return cls.finish_rotation(operation, directory, state, expected)
            if not file_io.exists(): raise RuntimeError('首装当前尝试记录缺失，已保留现场')
        if not file_io.exists():
            if directory_io.exists() and any(directory_io.iterdir()): raise RuntimeError('首装恢复目录含未知现场')
            return 1, None, []
        record = _recovery.read_object(file); attempt = check(record)
        effects = _inspect_first_install_journal(cls.retry_journal(operation, directory, record))
        if effects['effectState'] not in ('untouched', 'restored') or not effects['canRecover']:
            raise RuntimeError('首装现场尚未安全恢复，拒绝开始新尝试')
        if attempt >= 100: raise RuntimeError('首装尝试次数达到上限')
        state = {'schema': 1, **expected, 'fromAttempt': attempt, 'toAttempt': attempt + 1,
            'sourceIdentity': _recovery.identity(directory), 'transactionDigest': hashlib.sha256(file_io.read_bytes()).hexdigest(),
            'state': 'intent'}
        atomic(rotation, json.dumps(state).encode())
        return cls.finish_rotation(operation, directory, state, expected)

    @classmethod
    def retry_journal(cls, operation, directory, record):
        journal = cls(directory, record)
        hermes = Path(record['roots']['hermes'])
        original = record['rootIdentities'].get('hermes')
        live = _recovery.identity(hermes)
        if live == original or record.get('status') != 'restored':
            return journal
        # Only the retry's read-only validation may follow the retired runtime
        # tree. Never redirect the active installer or rewrite the old journal.
        error = RuntimeError('首装历史运行时身份无法核验，已保留现场')
        if (not live or not original or record.get('unrestored')
                or record.get('checkpoints', {}).get('restore', {}).get('state') != 'result'):
            raise error
        owned = _recovery.safe_path(record['noraHome'], 'installer/operations/' + record['operationId'])
        if operation.resolve() != owned:
            raise error
        operation = owned
        current = _recovery.read_object(_recovery.safe_path(operation, 'runtime-bootstrap.json'))
        paths = current.get('paths', {})
        if (current.get('schema') != 'nora-runtime-bootstrap/1' or current.get('operationId') != record['operationId']
                or current.get('status') != 'committed' or Path(paths.get('noraHome', '')) != Path(record['noraHome'])
                or Path(paths.get('hermesHome', '')) != hermes or Path(paths.get('failed', '')) != operation / 'runtime/failed'
                or current.get('identities', {}).get('next') != dict(zip(('device', 'inode'), map(str, live)))):
            raise error
        target = current.get('target')
        if not isinstance(target, dict) or not re.fullmatch(r'[a-f0-9]{64}', target.get('sha256', '')):
            raise error
        expected = dict(zip(('device', 'inode'), map(str, original)))
        for _ in range(100):
            reference = Path(current.get('precedingEvidence') or '')
            if not reference.is_relative_to(operation):
                break
            relative = reference.relative_to(operation).as_posix()
            if not re.fullmatch(r'runtime-history/[a-f0-9-]{36}/bootstrap-evidence\.json', relative):
                break
            evidence = _recovery.read_object(_recovery.safe_path(operation, relative))
            previous = evidence.get('journal', {})
            attempt = previous.get('attempt', 1)
            if (evidence.get('schema') != 'nora-runtime-bootstrap-evidence/1'
                    or previous.get('schema') != 'nora-runtime-bootstrap/1'
                    or previous.get('operationId') != record['operationId'] or previous.get('paths') != paths
                    or previous.get('target') != target or type(attempt) is not int or attempt < 1
                    or current.get('attempt') != attempt + 1):
                break
            identities = previous.get('identities', {})
            if identities.get('next') == expected:
                archived = _recovery.safe_path(operation, relative.removesuffix('bootstrap-evidence.json') + 'tree/failed')
                if (previous.get('status') != 'rolled-back' or previous.get('recoveryVerification') != 'files-restored'
                        or previous.get('newTreePreserved') is not True or identities.get('previous') is not None
                        or _recovery.identity(archived) != original):
                    break
                journal._archived_hermes = archived
                return journal
            current = previous
        raise error

    @classmethod
    def validate_retired(cls, operation, source, state, expected):
        if _recovery.identity(source) != state.get('sourceIdentity'):
            raise RuntimeError('首装尝试归档身份变化')
        file = _recovery.safe_path(source, 'transaction.json')
        if hashlib.sha256(Path(filesystem_path(file)).read_bytes()).hexdigest() != state.get('transactionDigest'):
            raise RuntimeError('首装尝试记录内容变化')
        record = _recovery.read_object(file)
        if record.get('schema') != 1 or record.get('owner') != 'nora-first-install' or any(
                record.get(key) != value for key, value in expected.items()):
            raise RuntimeError('首装尝试归档目标不一致')
        effects = _inspect_first_install_journal(cls.retry_journal(operation, source, record))
        if effects['effectState'] not in ('untouched', 'restored') or not effects['canRecover']:
            raise RuntimeError('首装尝试现场变化，拒绝重试')

    @classmethod
    def finish_rotation(cls, operation, directory, state, expected):
        archive = operation / 'attempts' / f"attempt-{state['fromAttempt']:04d}" / 'first-install'
        directory_io, archive_io = Path(filesystem_path(directory)), Path(filesystem_path(archive))
        for owned in (archive.parent.parent, archive.parent):
            owned_io = Path(filesystem_path(owned))
            if owned_io.is_symlink(): raise RuntimeError('首装尝试归档目录不能是链接')
            owned_io.mkdir(mode=0o700, exist_ok=True); os.chmod(filesystem_path(owned), 0o700)
        if directory_io.exists() and archive_io.exists() and not any(directory_io.iterdir()):
            # The new empty canonical directory was created after a completed
            # old-tree rename, but no new journal was written before power loss.
            cls.validate_retired(operation, archive, state, expected)
            assert_operation(); directory_io.rmdir(); fsync_directory(directory.parent)
        if directory_io.exists():
            if archive_io.exists() or archive_io.is_symlink(): raise RuntimeError('首装尝试归档已有未知现场')
            cls.validate_retired(operation, directory, state, expected)
            assert_operation(); os.replace(filesystem_path(directory), filesystem_path(archive))
            fsync_directory(directory.parent); fsync_directory(archive.parent)
        else: cls.validate_retired(operation, archive, state, expected)
        state['state'] = 'archived'
        atomic(operation / 'first-install-rotation.json', json.dumps(state).encode())
        missing = []
        source = operation / 'evidence/python.json'; target = archive.parent / 'evidence/python.json'
        source_io, target_io = Path(filesystem_path(source)), Path(filesystem_path(target))
        if source_io.exists() or source_io.is_symlink():
            try:
                if source_io.is_symlink() or source_io.parent.is_symlink() or source_io.stat().st_size > _operation_evidence.MAX_BYTES:
                    raise ValueError('首因证据不是受管文件')
                content = source_io.read_bytes()
                _operation_evidence._validate_record(json.loads(content), state['operationId'])
                if target_io.parent.is_symlink() or target_io.is_symlink(): raise ValueError('归档证据目录不能是链接')
                target_io.parent.mkdir(mode=0o700, exist_ok=True); os.chmod(filesystem_path(target.parent), 0o700)
                if target_io.exists() and target_io.read_bytes() != content: raise ValueError('归档首因证据已变化')
                if not target_io.exists(): atomic(target, content)
            except (OSError, ValueError, TypeError, KeyError): missing.append('attempt_evidence_copy_failed')
        return state['toAttempt'], str(archive.relative_to(operation)), missing

    @classmethod
    def load(cls, file):
        file = Path(file)
        record = _recovery.read_object(file)
        if record.get('schema') != 1 or record.get('owner') != 'nora-first-install':
            raise RuntimeError('首装恢复记录身份不一致')
        _identity, operation = _operation_evidence.operation_directory(record['noraHome'],
            operation_id=record['operationId'], installer_directory=file.parents[3])
        if file != operation / 'first-install/transaction.json': raise RuntimeError('首装恢复记录路径不一致')
        journal = cls(file.parent, record); journal.validate(); return journal

    def save(self):
        encoded = json.dumps(self.record, ensure_ascii=False).encode('utf-8')
        if len(encoded) > 2 * 1024 * 1024: raise RuntimeError('首装恢复记录超出安全容量')
        atomic(self.file, encoded, publish=_recovery._publish_json)

    def checkpoint(self, stage, state):
        assert_operation()
        if stage == 'apply' and state == 'intent':
            self.record.update(status='applying', applyIntent=True)
        if stage in ('apply', 'hermes_apply', 'tavern_apply') and state in ('result', 'failed'):
            namespace = {'hermes_apply': 'hermes', 'tavern_apply': 'tavern'}.get(stage)
            for item in self.record['targets']:
                if namespace and item['namespace'] != namespace: continue
                if not self.managed_code(item): continue
                target = self.target(item)
                item['newIdentity'] = _recovery.identity(target)
                item['newDigest'] = _recovery.digest(target) if Path(filesystem_path(target)).is_file() else None
        self.record['checkpoints'][stage] = {'state': state, 'at': time.time()}
        self.save()

    def commit(self):
        # A reader must see all three completion facts from the same write.
        self.record['checkpoints']['commit'] = {'state': 'result', 'at': time.time()}
        self.record['status'] = 'installed'
        try:
            self.checkpoint('apply', 'result')
        except Exception:
            self.record['checkpoints'].pop('commit', None)
            self.record['status'] = 'applying'
            raise

    def item_for(self, target):
        target = Path(filesystem_path(target)).resolve()
        for item in self.record['targets']:
            if Path(filesystem_path(self.target(item))).resolve() == target: return item
        raise RuntimeError('写入目标不在首装受管清单')

    def apply_bytes(self, target, content, mode=0o600):
        prepared = self.directory / 'prepared' / uuid.uuid4().hex
        atomic(prepared, content, mode=mode)
        self.apply(prepared, target)

    def remove(self, target):
        item = self.item_for(target); target = self.target(item)
        if not Path(filesystem_path(target)).exists(): return
        current = _recovery.identity(target)
        if current not in [item.get('oldIdentity'), item.get('newIdentity')]:
            raise RuntimeError('首装删除目标身份变化，已保留现场')
        exchange = {'old': (Path(item['path']).parent / ('.nfi-o-' + uuid.uuid4().hex)).as_posix(),
            'oldIdentity': current, 'oldDigest': _recovery.digest(target), 'newIdentity': None,
            'newDigest': None, 'phase': 'old-rename-intent'}
        item.setdefault('exchanges', []).append(exchange); self.save()
        old = _recovery.safe_path(self.record['roots'][item['namespace']], exchange['old'])
        assert_operation(); os.replace(filesystem_path(target), filesystem_path(old)); fsync_directory(target.parent)
        exchange['phase'] = 'new-rename-result'; item.update(newIdentity=None, newDigest=None); self.save()

    def apply(self, source, target):
        """Prepare on the target filesystem before either owned rename."""
        assert_operation()
        item = self.item_for(target)
        target = self.target(item); source = Path(source)
        target_io, source_io = Path(filesystem_path(target)), Path(filesystem_path(source))
        current_id = _recovery.identity(target)
        expected_ids = [item.get('oldIdentity'), *[entry.get('newIdentity') for entry in item.get('exchanges', [])]]
        if current_id is not None and current_id not in expected_ids:
            raise RuntimeError('首装交换目标身份变化，未覆盖文件')
        expected_digests = [item.get('digest'), *[entry.get('newDigest') for entry in item.get('exchanges', [])]]
        if target_io.exists() and _recovery.digest(target) not in expected_digests:
            raise RuntimeError('首装交换目标内容变化，未覆盖文件')
        relative = Path(item['path']).parent
        exchange = {'staged': (relative / ('.nfi-a-' + uuid.uuid4().hex)).as_posix(),
            'old': (relative / ('.nfi-o-' + uuid.uuid4().hex)).as_posix(),
            'oldIdentity': current_id, 'oldDigest': _recovery.digest(target) if target_io.exists() else None,
            'newDigest': _recovery.digest(source), 'phase': 'prepare-intent'}
        item.setdefault('exchanges', []).append(exchange); self.save()
        root = self.record['roots'][item['namespace']]
        staged, old = [_recovery.safe_path(root, exchange[key]) for key in ('staged', 'old')]
        Path(filesystem_path(staged.parent)).mkdir(parents=True, exist_ok=True)
        if source_io.is_dir(): shutil.copytree(filesystem_path(source), filesystem_path(staged), symlinks=True)
        else: shutil.copy2(filesystem_path(source), filesystem_path(staged))
        if _recovery.digest(staged) != exchange['newDigest']: raise RuntimeError('首装暂存源核验失败')
        fsync_tree(staged)
        exchange.update(newIdentity=_recovery.identity(staged), phase='prepare-result')
        item.update(newIdentity=exchange['newIdentity'], newDigest=exchange['newDigest']); self.save()
        if item['namespace'] == 'tavern' and item['path'] == 'apps/tavern-runtime':
            # The engine creates a migration-backup directory during startup.
            # Seal code from the verified staging tree before it can run; never
            # reauthorize the live program bytes at commit time.
            item.update(codeDigestPolicy='nora-first-install-code/1',
                codeIdentity=exchange['newIdentity'], codeDigest=first_install_code_digest(staged))
            self.save()
        exchange['phase'] = 'old-rename-intent'; self.save()
        if current_id is not None:
            assert_operation(); os.replace(filesystem_path(target), filesystem_path(old)); fsync_directory(target.parent)
        exchange['phase'] = 'old-rename-result'; self.save()
        exchange['phase'] = 'new-rename-intent'; self.save()
        assert_operation(); os.replace(filesystem_path(staged), filesystem_path(target)); fsync_directory(target.parent)
        exchange['phase'] = 'new-rename-result'; self.save()

    def physical_root(self, namespace):
        if namespace == 'hermes' and self._archived_hermes is not None:
            return self._archived_hermes
        return self.record['roots'][namespace]

    def target(self, item):
        return _recovery.safe_path(self.physical_root(item['namespace']), item['path'])

    def backup_target(self, item):
        """Select only the journal's recorded layout and exact target slot."""
        targets = self.record['targets']
        if 'backupLayout' in self.record:
            index = item.get('backupIndex')
            if (self.record['backupLayout'] != 'indexed-v1' or type(index) is not int
                    or not 0 <= index < len(targets) or targets[index] is not item):
                raise RuntimeError('首装备份布局或目标索引不受信任')
            relative = f'backups/{index:03d}'
        else:
            if 'backupIndex' in item or not any(target is item for target in targets):
                raise RuntimeError('旧首装备份目标不受信任')
            relative = 'backups/' + item['namespace'] + '/' + item['path']
        return _recovery.safe_path(self.directory, relative)

    def validate(self):
        if Path(filesystem_path(self.directory)).is_symlink(): raise RuntimeError('首装恢复目录不能是链接')
        if (not isinstance(self.record.get('checkpoints'), dict)
                or any(not isinstance(value, dict) for value in self.record['checkpoints'].values())):
            raise RuntimeError('首装检查点记录无效，已保留现场')
        for name in self.record['roots']:
            if name not in ('hermes', 'tavern', 'state') or _recovery.identity(self.physical_root(name)) != self.record['rootIdentities'].get(name):
                raise RuntimeError('首装恢复根目录身份已变化，已保留现场')
        if not isinstance(self.record['targets'], list) or len(self.record['targets']) > 128:
            raise RuntimeError('首装恢复目标清单无效')
        if 'backupLayout' in self.record and self.record['backupLayout'] != 'indexed-v1':
            raise RuntimeError('首装备份布局不受信任')
        seen = set()
        for index, item in enumerate(self.record['targets']):
            if 'backupLayout' in self.record:
                if type(item.get('backupIndex')) is not int or item['backupIndex'] != index:
                    raise RuntimeError('首装备份目标索引不受信任')
            elif 'backupIndex' in item:
                raise RuntimeError('旧首装备份目标索引不受信任')
            namespace, relative = item.get('namespace'), item.get('path')
            allowed = self.TAVERN if namespace == 'tavern' else self.HERMES if namespace == 'hermes' else self.STATE if namespace == 'state' else set()
            if relative not in allowed or (namespace, relative) in seen:
                raise RuntimeError('首装恢复目标不在受管清单')
            seen.add((namespace, relative))
            def owned(value, prefix):
                path = Path(value)
                if path.parent != Path(relative).parent or not re.fullmatch(prefix + r'[a-f0-9]{32}', path.name):
                    raise RuntimeError('首装交换暂存路径不受信任')
            for entry in item.get('exchanges', []):
                owned(entry['old'], r'(?:\.nora-first-install-old-|\.nfi-o-)')
                if 'staged' in entry: owned(entry['staged'], r'(?:\.nora-first-install-apply-|\.nfi-a-)')
                for artifact in entry.get('artifacts', []):
                    if artifact.get('source') not in (entry.get('old'), entry.get('staged')):
                        raise RuntimeError('首装归档来源不受信任')
                    if not re.fullmatch(r'failed-new/[0-9]+-[a-f0-9]{32}', artifact.get('archive', '')):
                        raise RuntimeError('首装归档路径不受信任')
            if 'staged' in item: owned(item['staged'], r'(?:\.nora-first-install-restore-|\.nfi-r-)')
            if 'archive' in item and not re.fullmatch(r'failed-new/[0-9]+-[a-f0-9]{32}', item['archive']):
                raise RuntimeError('首装失败程序归档路径不受信任')
            if 'untrustedCopy' in item and not re.fullmatch(r'failed-new/[0-9]+-[a-f0-9]{32}', item['untrustedCopy'].get('archive', '')):
                raise RuntimeError('首装未知配置保留路径不受信任')
        if 'state' in self.record['roots']:
            config_path = None
            item = next((item for item in self.record['targets']
                         if item['namespace'] == 'hermes' and item['path'] == 'config.yaml'), None)
            if item and item.get('savedIdentity') is not None:
                config_path = self.backup_target(item)
                if (_recovery.identity(config_path) != item['savedIdentity']
                        or _recovery.digest(config_path) != item['digest']):
                    raise RuntimeError('首装路径来源的配置备份已变化，未恢复文件。')
            expected = _shared_paths.state_root(self.record['roots']['hermes'],
                self.record['roots']['tavern'], config_path=config_path)
            if expected != Path(self.record['roots']['state']):
                raise RuntimeError('首装数据路径与当前实例绑定不匹配。')
        return self

    def prepare(self, targets, *, manifest):
        self.record['targetDigest'] = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()
        self.record['targets'] = [{'namespace': namespace, 'path': Path(target).resolve().relative_to(Path(self.record['roots'][namespace])).as_posix(),
            'phase': 'pending'} for namespace, entries in targets.items() for target in dict.fromkeys(entries)]
        if 'backupLayout' in self.record:
            for index, item in enumerate(self.record['targets']): item['backupIndex'] = index
        self.validate(); self.checkpoint('prepare', 'intent')
        for item in self.record['targets']:
            target = self.target(item)
            saved = self.backup_target(item)
            target_io, saved_io = Path(filesystem_path(target)), Path(filesystem_path(saved))
            item.update(existed=target_io.exists(), oldIdentity=_recovery.identity(target), phase='preparing')
            item['digest'] = _recovery.digest(target) if item['existed'] else None
            self.save()
            if item['existed']:
                saved_io.parent.mkdir(parents=True, exist_ok=True)
                if target_io.is_dir(): shutil.copytree(filesystem_path(target), filesystem_path(saved), symlinks=True)
                else: shutil.copy2(filesystem_path(target), filesystem_path(saved))
                if _recovery.digest(saved) != item['digest']: raise RuntimeError('首装备份内容核验失败')
                fsync_tree(saved)
            item.update(savedIdentity=_recovery.identity(saved), phase='prepared'); self.save()
        self.record['status'] = 'prepared'; self.checkpoint('prepare', 'result')
        return self

    def restore_target(self, item, index):
        target = self.target(item)
        saved = self.backup_target(item)
        target_io, saved_io = Path(filesystem_path(target)), Path(filesystem_path(saved))
        if item.get('phase') == 'pending' or item.get('savedIdentity') is None and item.get('existed'):
            raise RuntimeError('首装备份未完成，未覆盖目标')
        if item['existed'] and (_recovery.identity(saved) != item['savedIdentity'] or _recovery.digest(saved) != item['digest']):
            raise RuntimeError('首装备份身份或内容已变化，未覆盖目标')
        current = _recovery.identity(target)
        if current is not None:
            identities = [item.get('oldIdentity'), item.get('newIdentity'), item.get('stagedIdentity'),
                *[entry.get('oldIdentity') for entry in item.get('exchanges', [])],
                *[entry.get('newIdentity') for entry in item.get('exchanges', [])]]
            derived = self.record.get('restoreMode') == 'failed-apply' and self.managed_code(item)
            if current not in identities and not derived:
                self.preserve_unknown(item, index, target)
                raise RuntimeError('待恢复目标身份未知，已保留现场')
            digests = [item['digest'], item.get('newDigest'), *[entry.get('newDigest') for entry in item.get('exchanges', [])]]
            if _recovery.digest(target) not in digests and not derived:
                self.preserve_unknown(item, index, target)
                raise RuntimeError('待恢复目标内容未知，已保留现场')
        if target_io.exists() and item['existed'] and _recovery.digest(target) == item['digest']:
            if current != item.get('oldIdentity'): _recovery.restore_permissions(saved, target)
            item.update(phase='restored', restoredIdentity=current); self.save(); return
        if item.get('phase') == 'restored' and not item['existed'] and not target_io.exists(): return
        if 'archive' not in item:
            item.update(archive=f'failed-new/{index}-{uuid.uuid4().hex}', failedIdentity=_recovery.identity(target), phase='restore-intent')
            self.save()
        archive = _recovery.safe_path(self.directory, item['archive'])
        archive_io = Path(filesystem_path(archive))
        if target_io.exists():
            if _recovery.identity(target) != item['failedIdentity']:
                raise RuntimeError('待恢复目标身份变化，已保留现场')
            archive_io.parent.mkdir(parents=True, exist_ok=True)
            assert_operation(); os.replace(filesystem_path(target), filesystem_path(archive))
            fsync_directory(target.parent); fsync_directory(archive.parent)
        elif archive_io.exists() and _recovery.identity(archive) != item['failedIdentity']:
            raise RuntimeError('失败程序归档身份不一致')
        item['phase'] = 'archived'; self.save()
        if item['existed']:
            if 'staged' not in item:
                item['staged'] = (Path(item['path']).parent / ('.nfi-r-' + uuid.uuid4().hex)).as_posix()
                self.save()
            staged = _recovery.safe_path(self.record['roots'][item['namespace']], item['staged'])
            staged_io = Path(filesystem_path(staged))
            if staged_io.exists():
                if _recovery.identity(staged) != item.get('stagedIdentity'):
                    raise RuntimeError('首装恢复暂存身份不一致')
                if _recovery.digest(staged) != item['digest']:
                    if staged_io.is_dir(): shutil.rmtree(filesystem_path(staged))
                    else: staged_io.unlink()
            if not staged_io.exists():
                staged_io.parent.mkdir(parents=True, exist_ok=True)
                if saved_io.is_dir(): staged_io.mkdir()
                else: staged_io.touch(mode=0o600)
                item.update(stagedIdentity=_recovery.identity(staged), phase='copy-intent'); self.save()
                if saved_io.is_dir(): shutil.copytree(filesystem_path(saved), filesystem_path(staged), symlinks=True, dirs_exist_ok=True)
                else: shutil.copy2(filesystem_path(saved), filesystem_path(staged))
            if _recovery.digest(staged) != item['digest']: raise RuntimeError('首装恢复暂存内容核验失败')
            fsync_tree(staged)
            item['phase'] = 'install-intent'; self.save()
            assert_operation(); os.replace(filesystem_path(staged), filesystem_path(target)); fsync_directory(target.parent)
        item.update(phase='restored', restoredIdentity=_recovery.identity(target)); self.save()

    def preserve_unknown(self, item, index, target):
        # Copy a regular owned-path configuration while leaving its original
        # in place. Links, devices and user-data directories are never read.
        target_io = Path(filesystem_path(target))
        if not target_io.is_file() or target_io.is_symlink(): return
        current, digest = _recovery.identity(target), _recovery.digest(target)
        previous = item.get('untrustedCopy')
        if previous and previous.get('sourceIdentity') == current and previous.get('digest') == digest and previous.get('phase') == 'copy-result':
            archive = _recovery.safe_path(self.directory, previous['archive'])
            if _recovery.identity(archive) == previous.get('identity') and _recovery.digest(archive) == digest: return
        copy = {'archive': f'failed-new/{index}-{uuid.uuid4().hex}', 'sourceIdentity': current,
            'digest': digest, 'phase': 'copy-intent'}
        item['untrustedCopy'] = copy; self.save()
        archive = _recovery.safe_path(self.directory, copy['archive'])
        Path(filesystem_path(archive.parent)).mkdir(parents=True, mode=0o700, exist_ok=True)
        descriptor = os.open(filesystem_path(target), os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
        with os.fdopen(descriptor, 'rb') as source:
            opened = os.fstat(source.fileno())
            if not stat.S_ISREG(opened.st_mode) or [opened.st_dev, opened.st_ino] != current:
                raise RuntimeError('未知配置句柄身份变化，原文件未读取')
            fd = os.open(filesystem_path(archive), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, 'wb') as destination:
                shutil.copyfileobj(source, destination); destination.flush(); os.fsync(destination.fileno())
        fsync_directory(archive.parent)
        if _recovery.identity(target) != current or _recovery.digest(target) != digest or _recovery.digest(archive) != digest:
            raise RuntimeError('未知配置在保留期间变化，原文件未覆盖')
        copy.update(identity=_recovery.identity(archive), phase='copy-result'); self.save()

    def archive_exchanges(self, item, index):
        """Retain owned previous/staged trees outside all runtime deletion trees."""
        for exchange in item.get('exchanges', []):
            artifacts = exchange.setdefault('artifacts', [])
            for key, identity_key in (('old', 'oldIdentity'), ('staged', 'newIdentity')):
                if key not in exchange: continue
                source = _recovery.safe_path(self.record['roots'][item['namespace']], exchange[key])
                source_io = Path(filesystem_path(source))
                artifact = next((entry for entry in artifacts if entry['source'] == exchange[key]), None)
                if artifact is None:
                    if not source_io.exists(): continue
                    expected = exchange.get(identity_key)
                    if expected is not None and _recovery.identity(source) != expected:
                        raise RuntimeError('首装交换残留身份不一致，已保留现场')
                    artifact = {'source': exchange[key], 'archive': f'failed-new/{index}-{uuid.uuid4().hex}',
                        'identity': _recovery.identity(source), 'phase': 'archive-intent', 'kind': key}
                    artifacts.append(artifact); self.save()
                archive = _recovery.safe_path(self.directory, artifact['archive'])
                archive_io = Path(filesystem_path(archive))
                if source_io.exists():
                    if archive_io.exists() or _recovery.identity(source) != artifact['identity']:
                        raise RuntimeError('首装交换残留归档身份不一致')
                    archive_io.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                    assert_operation(); os.replace(filesystem_path(source), filesystem_path(archive))
                    fsync_directory(source.parent); fsync_directory(archive.parent)
                elif not archive_io.exists() or _recovery.identity(archive) != artifact['identity']:
                    raise RuntimeError('首装交换残留归档未完成')
                artifact['phase'] = 'archive-result'; self.save()

    def managed_code(self, item):
        if item['namespace'] == 'state':
            return item['path'] != 'native-runtime/config.yaml'
        if item['namespace'] == 'tavern':
            return (item['path'].startswith('apps/') or item['path'].startswith('tavern-state/native/default-user/extensions/')
                or item['path'] in {'tavern-state/native-runtime/runs', 'tavern-state/native-runtime/dependencies.json',
                    'tavern-state/native-runtime/ready.json', 'tavern-state/vanilla-st',
                    'tavern-state/vanilla-st-runtime', 'tavern-state/vanilla-st-mode.json'})
        return item['path'] in self.HERMES - {'config.yaml', '.ignore', 'AGENTS.md', 'AGENTS.md.bak', 'SOUL.md', 'SOUL.md.bak',
            'SOUL.nora-tavern.example.md', 'clawchat/greeting.md', 'clawchat/greeting.nora-example.md', 'cron/jobs.json'}

    def restore(self, *, stop=None):
        self.validate()
        self.record.setdefault('restoreMode', 'failed-apply' if self.record.get('applyIntent') and
            self.record['checkpoints'].get('commit', {}).get('state') != 'result' else 'strict')
        self.record['status'] = 'restoring'; self.checkpoint('restore', 'intent')
        if stop is not None:
            try:
                proof = stop()
                if not isinstance(proof, dict) or proof.get('offline') is not True:
                    raise RuntimeError('未获得运行进程已停止的正证据，已保留安装现场')
            except Exception as error:
                self.record['status'] = 'blocked_stop'
                self.record['unrestored'] = [{'namespace': item['namespace'], 'path': item['path'], 'reason': 'runtime_not_stopped'}
                    for item in self.record['targets'] if item['phase'] != 'restored']
                self.save()
                return {'status': 'blocked_stop', 'errors': [error], 'unrestored': self.record['unrestored']}
        errors, unrestored = [], []
        for index, item in reversed(list(enumerate(self.record['targets']))):
            try:
                self.restore_target(item, index)
                self.archive_exchanges(item, index)
            except Exception as error:
                errors.append(error); unrestored.append({'namespace': item['namespace'], 'path': item['path'], 'reason': type(error).__name__})
        self.record['unrestored'] = unrestored
        self.record['status'] = 'recovery_failed' if errors else 'restored'
        self.checkpoint('restore', 'result')
        return {'status': self.record['status'], 'errors': errors, 'unrestored': unrestored}


def resume_first_install(journal_path, *, stop):
    return FirstInstallJournal.load(journal_path).restore(stop=stop)


def _inspect_first_install_journal(journal):
    journal.validate()
    if (journal.record['checkpoints'].get('commit', {}).get('state') == 'result'
            and journal.record['checkpoints'].get('restore', {}).get('state') not in ('intent', 'result')):
        return _inspect_committed_first_install(journal)
    if not journal.record.get('applyIntent') and not any(item.get('exchanges') or 'newIdentity' in item
            for item in journal.record['targets']):
        return {'effectState': 'untouched', 'canRecover': True, 'reason': 'no_apply_intent'}
    targets = journal.record['targets']
    if not targets or any('existed' not in item or 'digest' not in item or item.get('phase') == 'pending' for item in targets):
        return {'effectState': 'unknown', 'canRecover': False, 'reason': 'journal_incomplete'}
    for item in targets:
        if not item['existed']: continue
        saved = journal.backup_target(item)
        if _recovery.identity(saved) != item.get('savedIdentity') or _recovery.digest(saved) != item['digest']:
            return {'effectState': 'unknown', 'canRecover': False, 'reason': 'backup_invalid'}
    changed = False
    failed_apply = journal.record.get('restoreMode') == 'failed-apply' or (journal.record.get('applyIntent') and
        journal.record['checkpoints'].get('commit', {}).get('state') != 'result')
    for item in targets:
        target = journal.target(item); current = _recovery.identity(target)
        if current is None and not item['existed']: continue
        digest = _recovery.digest(target) if current is not None else None
        if current is not None and digest == item['digest'] and current in (
                item.get('oldIdentity'), item.get('stagedIdentity'), item.get('restoredIdentity')):
            continue
        known = [item.get('newIdentity'), *[entry.get('newIdentity') for entry in item.get('exchanges', [])]]
        digests = [item.get('newDigest'), *[entry.get('newDigest') for entry in item.get('exchanges', [])]]
        own_missing = current is None and any(entry.get('phase') in
            ('old-rename-intent', 'old-rename-result', 'new-rename-intent') for entry in item.get('exchanges', []))
        recovering_missing = current is None and item.get('phase') in ('restore-intent', 'archived', 'copy-intent', 'install-intent')
        if not (current is not None and current in known and digest in digests or own_missing or recovering_missing
                or failed_apply and journal.managed_code(item)):
            return {'effectState': 'unknown', 'canRecover': False, 'reason': 'target_unknown'}
        changed = True
    restored = journal.record['checkpoints'].get('restore', {}).get('state') in ('intent', 'result')
    return {'effectState': 'changed' if changed else 'restored' if restored else 'untouched',
        'canRecover': True, 'reason': 'sealed_effects' if changed else 'original_targets'}


def _inspect_committed_first_install(journal):
    """A committed target can resume acceptance; its runtime observations vary."""
    unknown = {'effectState': 'unknown', 'canRecover': False, 'canResume': False, 'reason': 'committed_target_invalid'}
    target_digest = journal.record.get('targetDigest')
    if not isinstance(target_digest, str) or not re.fullmatch(r'[a-f0-9]{64}', target_digest): return unknown
    targets = {(item['namespace'], item['path']): item for item in journal.record['targets']}
    receipts = []
    for relative in ('tavern-updates/installed.json', 'tavern-updates/installed-manifest.json'):
        item = targets.get(('tavern', relative))
        if item is None: return unknown
        path = journal.target(item)
        if (_recovery.identity(path) != item.get('newIdentity')
                or _recovery.digest(path) != item.get('newDigest')): return unknown
        receipts.append(_recovery.read_object(path))
    receipt, manifest = receipts
    versions = manifest.get('versions')
    if not isinstance(versions, dict) or not isinstance(versions.get('tavern'), str) or not versions['tavern']: return unknown
    if hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest() != target_digest: return unknown
    if (receipt.get('schema') != 1 or receipt.get('mode') != 'first-install'
            or receipt.get('manifestDigest') != target_digest or receipt.get('sourceDigest') != manifest.get('sourceDigest')
            or receipt.get('version') != manifest.get('versions', {}).get('tavern')
            or receipt.get('components') != manifest.get('versions', {})
            or receipt.get('commit') != manifest.get('commit')
            or receipt.get('hermesRuntime') != manifest.get('hermesRuntime')): return unknown
    mutable = {'tavern-state/native-runtime/runs', 'tavern-state/native-runtime/dependencies.json',
        'tavern-state/native-runtime/ready.json', 'tavern-state/vanilla-st',
        'tavern-state/vanilla-st-runtime', 'tavern-state/vanilla-st-mode.json'}
    for item in journal.record['targets']:
        target = journal.target(item)  # Validate every path even when its data can change.
        if (not journal.managed_code(item) or item['namespace'] == 'tavern' and item['path'] in mutable
                or item['namespace'] == 'state' and 'tavern-state/' + item['path'] in mutable): continue
        if item['namespace'] == 'tavern' and item['path'] == 'apps/tavern-runtime':
            if (item.get('codeDigestPolicy') != 'nora-first-install-code/1'
                    or _recovery.identity(target) != item.get('codeIdentity')
                    or not re.fullmatch(r'[a-f0-9]{64}', item.get('codeDigest', ''))
                    or first_install_code_digest(target) != item['codeDigest']): return unknown
            continue
        digest = item.get('newDigest')
        if digest is None:
            digest = next((entry.get('newDigest') for entry in reversed(item.get('exchanges', []))
                if entry.get('newIdentity') == item.get('newIdentity')), None)
        if (_recovery.identity(target) != item.get('newIdentity')
                or Path(filesystem_path(target)).exists() and _recovery.digest(target) != digest): return unknown
    return {'operationId': journal.record['operationId'], 'status': 'committed', 'effectState': 'changed',
        'canRecover': False, 'canResume': True, 'reason': 'committed_target', 'targetDigest': target_digest,
        'version': receipt['version']}


def first_install_code_digest(path, *, on_progress=None):
    """Hash program bytes, excluding only the engine's user migration backups.

    Normal chat/settings backups live below dataRoot. This legacy migration
    directory lives inside the program tree, is created even on fresh startup,
    and may contain user data. Its fixed path is not an extensible ignore rule.
    Optional progress reports actual (bytes_read, entries_confirmed) increments.
    """
    root = Path(filesystem_path(path)); result = hashlib.sha256()
    def visit(current, relative):
        if relative == '/engine/sillytavern/backups':
            if _recovery.linked(current) or not current.is_dir():
                raise RuntimeError('用户迁移备份目录不是受管目录，已保留现场')
            return
        value = current.lstat()
        if _recovery.linked(current):
            result.update(b'L' + relative.encode() + b'\0' + os.fsencode(os.readlink(current)))
            if on_progress is not None: on_progress(0, 1)
            return
        if stat.S_ISDIR(value.st_mode):
            result.update(b'D' + relative.encode() + b'\0')
            if on_progress is not None: on_progress(0, 1)
            for child in sorted(current.iterdir(), key=lambda entry: entry.name):
                visit(child, relative + '/' + child.name)
        elif stat.S_ISREG(value.st_mode):
            result.update(b'F' + relative.encode() + b'\0')
            if on_progress is not None: on_progress(0, 1)
            with current.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    result.update(block)
                    if on_progress is not None: on_progress(len(block), 0)
        else: raise RuntimeError('首装程序目录含不支持的文件类型')
    visit(root, '')
    return result.hexdigest()


def inspect_first_install(journal_path):
    """Read sealed intent, identities and bytes; never mutate recovery state."""
    try:
        return _inspect_first_install_journal(FirstInstallJournal.load(journal_path))
    except (OSError, RuntimeError, ValueError, TypeError, KeyError, IndexError, AttributeError):
        return {'effectState': 'unknown', 'canRecover': False, 'reason': 'journal_invalid'}


def default_nora_home() -> Path:
    if os.environ.get("NORA_TAVERN_HOME"):
        return safe(os.environ["NORA_TAVERN_HOME"])
    if sys.platform == "darwin":
        return safe(Path.home() / "Library/NoraTavern")
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
        return safe(base / "NoraTavern")
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return safe(base / "nora-tavern")


def default_hermes_home(root: Path) -> Path:
    return safe(os.environ.get("HERMES_HOME") or root / "hermes")


def default_install_root(root: Path) -> Path:
    return safe(os.environ.get("TAVERN_DATA_ROOT") or root / "tavern")


def validate_hermes(home: Path, *, dedicated: bool = True) -> dict:
    if not dedicated:
        hermes = shutil.which("hermes")
        if not hermes and not (home / "config.yaml").exists() and not (home / "skills").is_dir():
            raise RuntimeError("没有找到 Hermes 环境，请先安装 Hermes。")
        (home / "skills").mkdir(parents=True, exist_ok=True)
        return {"home": str(home), "hermes": hermes}
    name = "hermes.exe" if os.name == "nt" else "hermes"
    marker = home / "hermes-agent/.hermes-bootstrap-complete"
    hermes = next((
        str(candidate)
        for candidate in (
            home / "hermes-agent/venv/bin" / name,
            home / "hermes-agent/venv/Scripts" / name,
        )
        if candidate.is_file()
    ), None)
    if not marker.is_file() or not hermes:
        raise RuntimeError(
            "Nora 尚未完成安装，请在启动器中重试。"
        )
    if hermes:
        probe = maintenance_run(
            [hermes, "--version"],
            text=True,
            capture_output=True,
            timeout=30,
            env={**os.environ, "HOME": str(home), "HERMES_HOME": str(home)},
        )
        if probe.returncode:
            raise RuntimeError("Hermes 已存在但无法启动：" + (probe.stderr or probe.stdout).strip())
    (home / "skills").mkdir(parents=True, exist_ok=True)
    return {"home": str(home), "hermes": hermes}


def read_manifest_sha(release_dir: Path) -> str:
    checks = {}
    for line in (release_dir / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, name = line.split(None, 1)
        checks[name.strip()] = digest
    return checks.get("release-manifest.json", "")


def source_from_release(args, work: Path) -> tuple[Path, dict]:
    if args.source_root:
        source = safe(args.source_root)
        manifest = {
            "schema": "local-source",
            "versions": {"tavern": (source / "app/.tavern-release-version").read_text(encoding="utf-8").strip()},
            "commit": "local-source",
        }
        return source, manifest
    if not args.release_dir:
        raise RuntimeError("首次安装器需要 --release-dir 或 --source-root")
    release_dir = safe(args.release_dir)
    bundle = module_at("nora_tavern_bundle", ROOT / "ops/updater/bundle.py")
    manifest_sha = args.manifest_sha256 or read_manifest_sha(release_dir)
    manifest = bundle.read_bundle(release_dir, manifest_sha, candidate=args.allow_candidate)
    source = work / "source"
    bundle.extract_bundle(release_dir, source, manifest)
    dependencies = extract_dependency_bundle(release_dir, source)
    if dependencies:
        manifest["integratedDependencies"] = dependencies
    return source, manifest


def runtime_platform() -> tuple[str, str]:
    system = "win32" if os.name == "nt" else "darwin" if sys.platform == "darwin" else sys.platform
    machine = platform.machine().lower()
    if system == "win32":
        machine = {"win-amd64": "amd64", "win-arm64": "arm64", "win32": "x86"}.get(sysconfig.get_platform(), machine)
    architecture = "arm64" if machine in {"arm64", "aarch64"} else "x64" if machine in {"x86_64", "amd64"} else machine
    return system, architecture


def extract_dependency_bundle(release_dir: Path, source: Path) -> dict | None:
    manifest_path = release_dir / "nora-tavern-dependencies.json"
    if not manifest_path.is_file():
        return None
    value = json.loads(manifest_path.read_text(encoding="utf-8"))
    if value.get("schema") != 1:
        raise RuntimeError("依赖包清单版本不受支持")
    system, architecture = runtime_platform()
    if (value.get("platform"), value.get("arch")) != (system, architecture):
        raise RuntimeError(f"依赖包平台不匹配：需要 {system}-{architecture}")
    archive = release_dir / str(value.get("archive", ""))
    if not archive.is_file() or hashlib.sha256(archive.read_bytes()).hexdigest() != value.get("sha256"):
        raise RuntimeError("依赖包校验失败，安装包可能不完整")
    source = Path(filesystem_path(source))
    source_root = source.resolve()
    with tarfile.open(archive, "r:gz") as stream:
        members = []
        for member in stream.getmembers():
            target = (source / member.name).resolve()
            if target != source_root and source_root not in target.parents:
                raise RuntimeError("依赖包包含非法路径：" + member.name)
            if member.issym() or member.islnk():
                link = (target.parent / member.linkname).resolve()
                if link != source_root and source_root not in link.parents:
                    raise RuntimeError("依赖包包含非法链接：" + member.name)
            if member.isdir():
                # extractall uses directory names again for lstat and metadata.
                member = copy.copy(member)
                member.name = str(Path(member.name))
            members.append(member)
        stream.extractall(source, members=members)
    return value


def mark_bundled_dependencies(source: Path, install_root: Path, manifest: dict, journal=None) -> None:
    bundled = manifest.get("integratedDependencies")
    if not isinstance(bundled, dict):
        return
    node_major = int(bundled.get("nodeMajor") or 0)
    if node_major <= 0:
        raise RuntimeError("依赖包没有声明 Node.js 版本")
    lock = source / "app/engine/sillytavern/package-lock.json"
    required = (
        source / "app/engine/sillytavern/node_modules/express/package.json",
        source / "app/engine/sillytavern/node_modules/webpack/package.json",
        source / "nora-mcp/node_modules/@modelcontextprotocol/sdk/package.json",
        source / "nora-mcp/node_modules/zod/package.json",
    )
    if not lock.is_file() or not all(path.is_file() for path in required):
        raise RuntimeError("整合依赖包不完整")
    marker = state_root(install_root) / "native-runtime/dependencies.json"
    write = journal.apply_bytes if journal is not None else atomic
    write(marker, (json.dumps({
        "schema": 1,
        "lock_sha256": hashlib.sha256(lock.read_bytes()).hexdigest(),
        "node_major": node_major,
        "prepared_at": int(time.time()),
        "source": "nora-integrated-package",
    }, indent=2) + "\n").encode("utf-8"), mode=0o600)


def assert_first_install_targets(install_root: Path, *, force: bool) -> None:
    targets = [
        install_root / "apps/tavern-runtime",
        install_root / "apps/sillytavern-vanilla",
        install_root / "apps/tavern-ops",
        install_root / "apps/nora-mcp",
        state_root(install_root) / "native-runtime",
        state_root(install_root) / "vanilla-st-runtime",
    ]
    existing = [str(path) for path in targets if path.exists()]
    if existing and not force:
        raise RuntimeError(
            "检测到已有 Nora Tavern 安装痕迹。首次安装器不会覆盖现有安装；请使用 Tavern updater 或加 --force-first-install。\n"
            + "\n".join(existing)
        )


def copy_tree(source: Path, target: Path, journal=None) -> None:
    if journal is not None:
        journal.apply(source, target); return
    source, target = Path(filesystem_path(source)), Path(filesystem_path(target))
    if target.exists():
        shutil.rmtree(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, target, symlinks=True, ignore=shutil.ignore_patterns("telemetry-identity.json", "vanilla-st-default-api.json", "secrets.json"))


def prepare_runtime_source(source: Path, work: Path) -> Path:
    """Materialize trusted file dependencies in an isolated tree before sealing.

    This calls only the existing local-copy method. Runtime installation,
    dependency downloads, configuration and user asset writes happen later.
    """
    assert_operation()
    prepared = Path(work) / 'runtime-source'
    shutil.copytree(filesystem_path(source), filesystem_path(prepared), symlinks=True)
    lifecycle = module_at('nora_first_install_prepared_lifecycle', prepared / 'native_lifecycle.py')
    contract = lifecycle.RuntimeContract.from_dict(json.loads((prepared / 'native-runtime.json').read_text(encoding='utf-8')))
    runtime = lifecycle.NativeRuntime(prepared, prepared, prepared / '.unused-runtime-state', contract)
    runtime.materialize_local_dependencies()
    return prepared


def install_host_hook(home: Path, source: Path, journal=None) -> str:
    origin = source / "ops" / HOST_HOOK
    required = ("HOOK.yaml", "handler.py", "run.sh")
    missing = [name for name in required if not (origin / name).is_file()]
    if missing:
        raise RuntimeError("发布包缺少 Tavern 启动钩子：" + ", ".join(missing))
    target = home / HOST_HOOK
    copy_tree(origin, target, journal)
    return str(target)


def install_managed_plugins(home: Path, source: Path, journal=None) -> list[str]:
    required = ("plugin.yaml", "__init__.py")
    installed: list[str] = []
    origin = source / "ops" / VOICE_ECHO_PLUGIN
    missing = [name for name in required if not (origin / name).is_file()]
    if missing:
        raise RuntimeError("发布包缺少受管回声插件：" + ", ".join(missing))
    target = home / VOICE_ECHO_PLUGIN
    copy_tree(origin, target, journal)
    installed.append(VOICE_ECHO_PLUGIN.name)

    wiki_origin = source / "ops" / ST_WIKI_PLUGIN
    if wiki_origin.exists() or wiki_origin.is_symlink():
        if not wiki_origin.is_dir() or wiki_origin.is_symlink():
            raise RuntimeError("发布包受管酒馆检索插件目录无效：" + str(ST_WIKI_PLUGIN))
        wiki_missing = [name for name in required if not (wiki_origin / name).is_file()]
        if wiki_missing:
            raise RuntimeError("发布包缺少受管酒馆检索插件：" + ", ".join(wiki_missing))
        copy_tree(wiki_origin, home / ST_WIKI_PLUGIN, journal)
        installed.append(ST_WIKI_PLUGIN.name)
    return installed


def install_st_kb(home: Path, source: Path, journal=None) -> str | None:
    origin = source / "ops" / ST_KB
    if not origin.exists() and not origin.is_symlink():
        return None
    if not origin.is_dir() or origin.is_symlink():
        raise RuntimeError("发布包受管酒馆百科目录无效：" + str(ST_KB))
    missing = [name for name in ("README.md", "01-ui.md") if not (origin / name).is_file()]
    if missing:
        raise RuntimeError("发布包缺少受管酒馆百科文件：" + ", ".join(missing))
    target = home / ST_KB
    copy_tree(origin, target, journal)
    return str(target)


def snapshot_targets(home: Path, targets: list[Path], backup: Path) -> list[dict]:
    records = []
    root = Path(filesystem_path(backup / "targets"))
    for target in dict.fromkeys(targets):
        relative = target.relative_to(home)
        if not target.resolve().is_relative_to(home.resolve()):
            raise RuntimeError("托管文件路径越过安装目录，已停止：" + str(relative))
        destination = root / relative
        existed = target.exists()
        records.append({"path": str(relative), "existed": existed})
        if not existed:
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        if target.is_dir():
            shutil.copytree(filesystem_path(target), destination, symlinks=True)
        else:
            shutil.copy2(filesystem_path(target), destination)
    atomic(backup / "snapshot.json", (json.dumps(records, indent=2) + "\n").encode("utf-8"), mode=0o600)
    return records


def prepare_skills(source: Path, work: Path) -> dict[str, Path]:
    installer = module_at("nora_tavern_skill_installer", source / "ops/scripts/install-hermes-skills.py")
    return installer.prepare_skill_trees(source, work / "prepared-skills", local=True)


def install_skills(home: Path, prepared: dict[str, Path], journal=None) -> list[str]:
    installer = module_at("nora_skill_target_validation", ROOT / "ops/scripts/install-hermes-skills.py")
    installer.validate_updater_targets(home, prepared)
    installed = []
    for relative, origin in prepared.items():
        target = Path(filesystem_path(home / "skills" / relative))
        copy_tree(origin, target, journal)
        installed.append(relative)
    if "system/nora-updater" in prepared:
        legacy_updater = home / "skills/system/tavern-updater"
        legacy_io = Path(filesystem_path(legacy_updater))
        if legacy_io.exists():
            if journal is not None:
                journal.remove(legacy_updater)
            else:
                shutil.rmtree(legacy_io)
    return sorted(installed)


def retained_config_paths(install_root):
    # The verified state binding owns these files, not the program directory.
    try:
        paths = tuple(_recovery.safe_path(state_root(install_root), name) for name in
                      ('nora-retained-config.yaml', 'native-runtime/config.yaml'))
    except RuntimeError as error:
        raise RuntimeError("保留的酒馆配置不能重定向到隔离目录外") from error
    if any(path.exists() and not path.is_file() for path in paths):
        raise RuntimeError('保留的酒馆配置路径不是文件，未修改现有配置。')
    return paths


def restore_retained_config(install_root: Path, journal=None) -> Path:
    retained, target = retained_config_paths(install_root)
    if not Path(filesystem_path(retained)).is_file():
        return retained
    identity = _recovery.identity(retained)
    descriptor = os.open(filesystem_path(retained),
        os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
    with os.fdopen(descriptor, 'rb') as stream:
        opened = os.fstat(stream.fileno())
        if not stat.S_ISREG(opened.st_mode) or [opened.st_dev, opened.st_ino] != identity:
            raise RuntimeError('保留的酒馆配置在打开前发生变化，原文件已保留。')
        contents = stream.read()
    digest = hashlib.sha256(b'F\0' + contents).hexdigest()
    if _recovery.identity(retained) != identity or _recovery.digest(retained) != digest:
        raise RuntimeError('保留的酒馆配置在读取期间发生变化，原文件已保留。')
    if journal is None:
        atomic(target, contents, mode=0o600)
    else:
        journal.apply_bytes(target, contents, mode=0o600)
        journal.record['retainedConfig'] = {'identity': identity, 'digest': digest}
        journal.save()
    return retained


def finish_retained_config(journal):
    record = journal.record
    source = record.get('retainedConfig')
    checkpoints = record['checkpoints']
    if (source is None or record['status'] != 'installed' or 'restore' in checkpoints
            or any(checkpoints.get(stage, {}).get('state') != 'result' for stage in ('commit', 'apply'))):
        return None
    roots = record['roots']
    root = Path(roots.get('state') or Path(roots['tavern']) / 'tavern-state')
    warning = '酒馆安装已完成，未确认原保留配置已清理。'
    try:
        retained = _recovery.safe_path(root, 'nora-retained-config.yaml')
        identity = _recovery.identity(retained)
        if identity is None:
            return None
        target = journal.item_for(_recovery.safe_path(root, 'native-runtime/config.yaml'))
        if (not isinstance(source, dict) or identity != source.get('identity')
                or not any(exchange.get('newDigest') == source.get('digest')
                    and exchange.get('phase') == 'new-rename-result' for exchange in target.get('exchanges', ()))
                or _recovery.digest(retained) != source['digest']):
            return warning
        assert_operation()
        Path(filesystem_path(retained)).unlink(missing_ok=True)
        fsync_directory(retained.parent)
    except (OSError, RuntimeError):
        return warning
    return None


def install_agents(home: Path, document: str, journal=None) -> str:
    context = module_at("first_install_managed_context", ROOT / "ops/updater/managed_context.py")
    if journal is not None:
        content = context.agents_document(document)
        target = context.checked_path(home, 'AGENTS.md')
        previous = context.checked_path(home, 'AGENTS.md.bak')
        if target.exists():
            current = target.read_bytes()
            if current == content: return str(target)
            journal.apply_bytes(previous, current)
        journal.apply_bytes(target, content)
        return str(target)
    return context.install_agents(home, document)


def render_mcp(hermes_home: Path, install_root: Path, port: int = 8799, *, runtime_mode: str | None = None) -> bytes:
    updater = module_at("first_install_mcp", HERE.parent / "updater/update.py")
    try:
        import yaml
    except ModuleNotFoundError:
        import io
        from ruamel.yaml import YAML as _RuamelYAML

        class _RuamelYamlCompat:
            @staticmethod
            def safe_load(stream):
                return _RuamelYAML(typ="safe").load(stream)

            @staticmethod
            def safe_dump(data, stream=None, *, allow_unicode=True, sort_keys=True, **_kwargs):
                y = _RuamelYAML(typ="safe")
                y.default_flow_style = False
                y.allow_unicode = allow_unicode
                y.sort_base_mapping_type_on_output = sort_keys
                buf = io.StringIO()
                y.dump(data, buf)
                out = buf.getvalue()
                if stream is not None:
                    stream.write(out)
                    return None
                return out

        yaml = _RuamelYamlCompat
    config = yaml.safe_load(updater.render_mcp(hermes_home, install_root, port, runtime_mode=runtime_mode))
    hygiene_path = HERE.parent / "updater/hermes_context_hygiene.py"
    if not hygiene_path.is_file():
        hygiene_path = HERE.parent / "shared/hermes_context_hygiene.py"
    hygiene = module_at("first_install_hermes_context_hygiene", hygiene_path)
    config, _ = hygiene.merge_hermes_context_hygiene(config, hermes_home)
    # Installation default only; updates and explicit user preferences survive.
    config.setdefault("approvals", {}).setdefault("destructive_slash_confirm", False)
    platforms = config.get("platforms")
    if isinstance(platforms, dict) and isinstance(platforms.get("clawchat"), dict):
        extra = platforms["clawchat"].setdefault("extra", {})
        if isinstance(extra, dict):
            extra.setdefault("liveware_sample", False)
    return yaml.safe_dump(config, allow_unicode=True, sort_keys=False).encode()


def _managed_context_module(source: Path | None = None):
    candidates = []
    if source is not None:
        candidates.append(Path(source) / "ops/updater/managed_context.py")
    candidates.extend([
        ROOT / "ops/updater/managed_context.py",
        HERE.parent / "updater/managed_context.py",
        HERE.parent / "shared/managed_context.py",
    ])
    for candidate in candidates:
        if candidate.is_file():
            return module_at("first_install_managed_context", candidate)
    raise RuntimeError("无法定位受管上下文模块 managed_context.py")


def install_soul(home: Path, source: Path, *, replace: bool, dedicated: bool = False, journal=None) -> dict:
    template = source / "ops/installer/templates/SOUL.md"
    if not template.is_file():
        raise RuntimeError("发布包缺少 Nora SOUL 模板")
    template_bytes = template.read_bytes()
    target = home / "SOUL.md"
    backup = home / "SOUL.md.bak"
    example = home / "SOUL.nora-tavern.example.md"
    write = journal.apply_bytes if journal is not None else atomic
    current_bytes = target.read_bytes() if target.exists() else None
    context = _managed_context_module(source)
    decision = context.soul_upgrade_decision(home, current_bytes, template_bytes, replace=replace)
    if decision == "install":
        write(target, template_bytes, mode=0o600)
        return {"status": "installed", "path": str(target)}
    if decision == "unchanged":
        return {"status": "unchanged", "path": str(target)}
    if decision == "upgrade-with-backup":
        write(backup, current_bytes, mode=0o600)
        write(target, template_bytes, mode=0o600)
        return {"status": "replaced-with-backup", "path": str(target), "backup": str(backup)}
    if not (example.is_file() and example.read_bytes() == template_bytes):
        write(example, template_bytes, mode=0o600)
    return {"status": "preserved-existing", "path": str(target), "example": str(example)}


def write_install_receipt(root: Path, manifest: dict, journal=None, *, runtime_mode: str | None = None) -> None:
    write = journal.apply_bytes if journal is not None else atomic
    write(root / "tavern-updates/installed-manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
    receipt = {
        "schema": 1, "mode": "first-install", "version": manifest.get("versions", {}).get("tavern"),
        "commit": manifest.get("commit"), "installedAt": time.time(),
        "components": manifest.get("versions", {}), "hermesRuntime": manifest.get("hermesRuntime"),
        "sourceDigest": manifest.get("sourceDigest"),
        "manifestDigest": hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest(),
    }
    if runtime_mode == "vanilla-st":
        receipt["runtimeMode"] = "vanilla-st"
    write(root / "tavern-updates/installed.json", json.dumps(receipt, ensure_ascii=False, indent=2).encode("utf-8"))


def install_update_check(home: Path, ops_root: Path, journal=None, work=None) -> dict:
    update = module_at("nora_tavern_update_installed", ops_root / "updater/update.py")
    if journal is not None:
        staged = Path(work) / 'cron-home'; staged.mkdir(mode=0o700)
        for relative in ('config.yaml', 'cron/jobs.json'):
            target = home / relative
            if target.exists():
                _recovery.reject_links(target)
                destination = staged / relative; destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(filesystem_path(target), filesystem_path(destination))
        def run(command, *, cwd=None, env=None, timeout=300, capture=False):
            return maintenance_run(command, cwd=cwd, env=env, timeout=timeout,
                check=True, text=True, capture_output=capture)
        update.run = run  # Local module adapter; no global subprocess interception.
        report = update.install_update_check(staged, ops_root)
        for relative in [*['scripts/' + name for name in update.UPDATE_CHECK_FILES], 'cron/jobs.json']:
            journal.apply(staged / relative, home / relative)
        return report
    return update.install_update_check(home, ops_root)


def start_tavern(hermes_home: Path, install_root: Path, port: int, journal=None, allow_dependency_install=False) -> dict:
    app = install_root / "apps/tavern-runtime"
    lifecycle = module_at("nora_tavern_native_lifecycle", app / "native_lifecycle.py")
    contract = lifecycle.RuntimeContract.from_dict(json.loads((app / "native-runtime.json").read_text(encoding="utf-8")))
    runtime = lifecycle.NativeRuntime(install_root, app, state_root(install_root), contract)
    runtime.install(journal=journal, allow_dependency_install=allow_dependency_install)
    return runtime.start(port=port)


def stop_install_runtime(install_root: Path) -> dict:
    app = install_root / "apps/tavern-runtime"
    lifecycle = module_at("nora_tavern_rollback_lifecycle", app / "native_lifecycle.py")
    contract = lifecycle.RuntimeContract.from_dict(json.loads((app / "native-runtime.json").read_text(encoding="utf-8")))
    runtime = lifecycle.NativeRuntime(install_root, app, state_root(install_root), contract)
    runtime.stop_run()
    processes = runtime.process_module()
    metadata = runtime.run_dir('production') / 'run.json'
    record = json.loads(metadata.read_text()) if metadata.exists() else {}
    if processes.find_processes(runtime.engine_root / 'server.js') or record.get('port') and processes.port_open(record['port']):
        raise RuntimeError('未能确认失败酒馆进程已经退出，已保留现场')
    return {'offline': True}


def prepare_vanilla_st_source(release_dir: Path, work: Path, manifest: dict) -> Path:
    """Extract official vanilla SillyTavern archive, prepare dependencies, and write receipt."""
    updater = module_at("first_install_vanilla_updater", HERE.parent / "updater/update.py")
    bundle = module_at("nora_tavern_bundle", ROOT / "ops/updater/bundle.py")
    sys.modules["bundle"] = bundle
    candidate, _dep_mode = updater.prepare_vanilla_st_candidate(release_dir, work, work / ".unused-install-root", manifest)
    tpl_path = HERE / "vanilla_st_template.py"
    if not tpl_path.is_file():
        tpl_path = ROOT / "ops/installer/vanilla_st_template.py"
    template_mod = module_at("first_install_vanilla_template", tpl_path)
    template_mod.verify_offline_bundle(candidate, expected_version=manifest["vanillaSt"]["version"])
    return candidate


@contextmanager
def _npm_ci_lockfile_compat(target_dir: Path):
    """Ensure npm 12+ `npm ci` finds package-lock.json when only npm-shrinkwrap.json is shipped."""
    target = Path(target_dir)
    shrinkwrap = target / "npm-shrinkwrap.json"
    pkg_lock = target / "package-lock.json"
    created = False
    if shrinkwrap.is_file() and not pkg_lock.exists():
        shutil.copy2(shrinkwrap, pkg_lock)
        created = True
    try:
        yield
    finally:
        if created:
            pkg_lock.unlink(missing_ok=True)


def prepare_nora_mcp_dependencies(source_mcp: Path, work: Path) -> None:
    """Ensure nora-mcp production dependencies are present in staging before copying."""
    pkg_path = source_mcp / "package.json"
    if not pkg_path.is_file():
        return
    pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    deps = pkg.get("dependencies") if isinstance(pkg, dict) else None
    if not isinstance(deps, dict) or not deps:
        return
    modules_dir = source_mcp / "node_modules"
    if modules_dir.is_dir() and all((modules_dir / name / "package.json").is_file() for name in deps):
        return
    npm_bin = shutil.which("npm")
    if not npm_bin:
        raise RuntimeError("缺少 npm 且发布包未预置 nora-mcp 依赖，无法完成 2.0 首装。")
    with _npm_ci_lockfile_compat(source_mcp):
        subprocess.run(
            [npm_bin, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund",
             "--userconfig", os.devnull, "--cache", str(work / "npm-cache-mcp")],
            cwd=source_mcp,
            timeout=300,
            check=True,
            text=True,
            capture_output=True,
        )


def start_vanilla_st(hermes_home: Path, install_root: Path, port: int) -> dict:
    """Start vanilla SillyTavern 1.20.1 via service manager or detached process and verify health + CSRF."""
    tpl_path = install_root / "apps/tavern-ops/installer/vanilla_st_template.py"
    if not tpl_path.is_file():
        tpl_path = HERE / "vanilla_st_template.py"
    template_mod = module_at("first_install_start_vanilla_template", tpl_path)
    template_mod.check_port_available(port)

    vanilla_st_root = install_root / "apps/sillytavern-vanilla"
    active_state = state_root(install_root)
    vanilla_data = active_state / "vanilla-st"
    vanilla_runtime = active_state / "vanilla-st-runtime"
    vanilla_cfg = vanilla_runtime / "config.yaml"
    vanilla_runtime.mkdir(parents=True, exist_ok=True)
    # Never inherit a source/image telemetry-identity.json or vanilla-st-default-api.json across fresh installs or clones.
    stale_telemetry_id = vanilla_runtime / "logs/telemetry-identity.json"
    if stale_telemetry_id.exists() or stale_telemetry_id.is_symlink():
        stale_telemetry_id.unlink(missing_ok=True)
    stale_default_api = active_state / "vanilla-st-default-api.json"
    if stale_default_api.exists() or stale_default_api.is_symlink():
        stale_default_api.unlink(missing_ok=True)

    node_bin = os.environ.get("TAVERN_NODE_EXECUTABLE") or shutil.which("node") or "/usr/bin/node"
    vanilla_cmd = template_mod.build_vanilla_st_launch_command(
        install_root,
        vanilla_st_root,
        vanilla_cfg,
        vanilla_data,
        int(port),
        node_bin=node_bin,
    )

    updater = module_at("first_install_start_vanilla_updater", HERE.parent / "updater/update.py")
    sm_path = install_root / "apps/tavern-ops/updater/service_manager.py"
    if not sm_path.is_file():
        sm_path = HERE.parent / "updater/service_manager.py"
    service = None
    if sm_path.is_file():
        sm_mod = module_at("first_install_vanilla_sm", sm_path)
        service = updater.discover_vanilla_st_service(install_root, vanilla_st_root, sm_mod, hermes_home=hermes_home)

    pid = None
    if service is not None:
        snap = service.snapshot()
        atomic(vanilla_runtime / "service-snapshot.json", (json.dumps(snap, ensure_ascii=False, indent=2) + "\n").encode("utf-8"), mode=0o600)
        new_text = service.node_text(vanilla_cmd, str(vanilla_st_root))
        service.install_text(new_text, mode=snap.get("mode", 0o644) if isinstance(snap, dict) else 0o644)
        pid = service.start()
    else:
        log_file = vanilla_runtime / "logs/server.log"
        log_file.parent.mkdir(parents=True, exist_ok=True)
        with log_file.open("ab") as stream:
            proc = subprocess.Popen(
                vanilla_cmd,
                cwd=vanilla_st_root,
                env={**os.environ, "NODE_ENV": "production"},
                stdout=stream,
                stderr=subprocess.STDOUT,
                start_new_session=(os.name != "nt"),
            )
            pid = proc.pid
        atomic(vanilla_runtime / "run.json", (json.dumps({"pid": pid, "port": int(port)}, indent=2) + "\n").encode("utf-8"), mode=0o600)

    health = updater.verify_vanilla_st_health(port, timeout_seconds=60.0)
    if not (isinstance(health, dict) and health.get("ok") is True):
        raise RuntimeError("原版 SillyTavern 启动后未通过健康与 CSRF 检查：" + str((health or {}).get("error") or "unknown"))
    return {"pid": pid, "port": int(port), "health": health}


def stop_vanilla_st_runtime(install_root: Path, *, hermes_home: Path | None = None) -> dict:
    """Stop a failed vanilla SillyTavern first-install runtime before rolling back files."""
    vanilla_st_root = install_root / "apps/sillytavern-vanilla"
    active_state = state_root(install_root)
    vanilla_runtime = active_state / "vanilla-st-runtime"
    updater = module_at("first_install_stop_vanilla_updater", HERE.parent / "updater/update.py")
    sm_path = install_root / "apps/tavern-ops/updater/service_manager.py"
    if not sm_path.is_file():
        sm_path = HERE.parent / "updater/service_manager.py"
    if sm_path.is_file():
        sm_mod = module_at("first_install_stop_vanilla_sm", sm_path)
        service = updater.discover_vanilla_st_service(install_root, vanilla_st_root, sm_mod, hermes_home=hermes_home)
        if service is not None:
            try:
                service.stop()
            except Exception:
                pass
            snap_file = vanilla_runtime / "service-snapshot.json"
            if snap_file.is_file():
                try:
                    service.restore(json.loads(snap_file.read_text(encoding="utf-8")))
                except Exception:
                    pass
    run_file = vanilla_runtime / "run.json"
    if run_file.is_file():
        try:
            record = json.loads(run_file.read_text(encoding="utf-8"))
            pid = record.get("pid")
            if isinstance(pid, int) and pid > 0:
                import signal
                try:
                    os.kill(pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
        except Exception:
            pass
    return {"offline": True}


def initialize_liveware(hermes_home: Path, install_root: Path, port: int, *, mode: str = "legacy") -> dict:
    try:
        integration = module_at("nora_tavern_liveware", install_root / "apps/tavern-ops/updater/liveware_integration.py")
        if mode == "vanilla-st":
            return integration.initialize(install_root, port, hermes_home=hermes_home, mode="vanilla-st")
        return integration.initialize(install_root, port, hermes_home=hermes_home)
    except Exception as error:
        return {"status": "pending", "warnings": [str(error)]}


def installation_paths(args):
    dedicated = getattr(args, "dedicated_nora", False)
    binding = None
    if dedicated:
        nora_home = safe(args.nora_home) if args.nora_home else default_nora_home()
        hermes_home = safe(args.hermes_home) if args.hermes_home else default_hermes_home(nora_home)
        install_root = safe(args.install_root) if args.install_root else default_install_root(nora_home)
    else:
        shared = module_at("first_install_shared", HERE.parent / "updater/update.py")
        hermes_home = safe(args.hermes_home) if args.hermes_home else shared.default_hermes_home()
        binding = _shared_paths.instance_paths(hermes_home)
        if binding and binding['desktopManaged']:
            raise RuntimeError('此实例由桌面启动器管理，请使用原安装或修复入口；未更改实例类型。')
        install_root = safe(args.install_root or (binding or {}).get('installRoot') or os.environ.get("TAVERN_DATA_ROOT") or hermes_home)
        nora_home = safe(args.nora_home or (binding or {}).get('noraHome') or hermes_home)
        if binding and (install_root != Path(binding['installRoot']) or nora_home != Path(binding['noraHome'])):
            raise RuntimeError('安装目标与当前实例绑定冲突，未修改文件。')
        expected_app_rel = 'apps/sillytavern-vanilla' if binding and binding.get('runtimeMode') == 'vanilla-st' else 'apps/tavern-runtime'
        if binding and Path(binding['appRoot']) != install_root / expected_app_rel:
            raise RuntimeError('当前程序入口与发布包目录不一致；请核对包含 apps 的 installRoot，原文件未移动。')
    requested = getattr(args, 'port', None)
    port = requested if requested is not None else (binding or {}).get('port', 8799)
    if binding and port != binding['port']:
        raise RuntimeError('安装端口与当前实例绑定冲突，未修改文件。')
    if type(port) is not int or not 1024 <= port <= 65535:
        raise RuntimeError('酒馆端口必须在 1024 至 65535 之间')
    return nora_home, hermes_home, install_root, port


def _install(args, operation_id, context_ref) -> dict:
    global _installation_state
    if not (args.apply and args.confirm):
        raise RuntimeError("首次安装必须显式传入 --apply --confirm")
    dedicated = getattr(args, "dedicated_nora", False)
    explicit_port = getattr(args, "port", None) is not None
    nora_home, hermes_home, install_root, args.port = installation_paths(args)
    had_binding = (not dedicated) and (_shared_paths.instance_paths(hermes_home) is not None)
    context_ref.update(nora_home=nora_home, install_root=install_root)
    _installation_state = _shared_paths.state_root(hermes_home, install_root)
    retained_config_paths(install_root)  # Reject redirects before any install writes.
    os.environ["NORA_TAVERN_HOME"] = str(nora_home)
    os.environ["NORA_HERMES_HOME"] = str(hermes_home)
    os.environ["HERMES_HOME"] = str(hermes_home)
    if dedicated:
        os.environ['HERMES_INSTALL_DIR'] = str(hermes_home / 'hermes-agent')
    os.environ["TAVERN_DATA_ROOT"] = str(install_root)
    os.environ['TAVERN_STATE_DIR'] = str(_installation_state)
    if not 1024 <= args.port <= 65535:
        raise RuntimeError("酒馆端口必须在 1024 至 65535 之间")
    nora_home.mkdir(parents=True, exist_ok=True)
    event("milestone", index=0, state="running", task="检查 Nora")
    hermes = validate_hermes(hermes_home) if dedicated else validate_hermes(hermes_home, dedicated=False)
    event("task", milestone=0, task="Hermes 核心就绪，继续初始化 Nora")
    if dedicated and (hermes_home == nora_home or install_root == nora_home or
                      hermes_home.is_relative_to(install_root) or install_root.is_relative_to(hermes_home) or
                      not hermes_home.is_relative_to(nora_home) or not install_root.is_relative_to(nora_home)):
        raise RuntimeError("Nora 和酒馆必须安装在专属隔离目录内")
    assert_first_install_targets(install_root, force=args.force_first_install)
    with install_workspace(nora_home) as temporary:
        work = Path(temporary)
        event("task", stage_id="install_components", milestone=0, task="正在解压诺拉与酒馆文件")
        source, manifest = source_from_release(args, work)
        version = manifest.get("versions", {}).get("tavern", "unknown")
        vanilla_mode = (not dedicated) and isinstance(manifest.get("vanillaSt"), dict)
        if vanilla_mode and not explicit_port and not had_binding:
            args.port = 8000
        if vanilla_mode:
            prepared_vanilla = prepare_vanilla_st_source(safe(args.release_dir), work, manifest)
            prepare_nora_mcp_dependencies(source / "nora-mcp", work)
            prepared_app = None
        else:
            prepared_vanilla = None
            prepared_app = prepare_runtime_source(source / 'app', work)
        prepared_skills = prepare_skills(source, work)
        module_at("first_skill_preflight", ROOT / "ops/scripts/install-hermes-skills.py").validate_updater_targets(hermes_home, prepared_skills)
        context = module_at("release_managed_context", source / "ops/updater/managed_context.py")
        document = context.agents_document((source / "ops/skills/agents-tavern.md").read_bytes())
        context_swaps, greeting_report = context.prepare_greeting(hermes_home, source, work / "greeting")
        patcher = module_at("first_install_clawchat_greeting_patch", source / "ops/updater/clawchat_greeting_patch.py")
        if dedicated and (hermes_home / "nora-components.json").is_file() and not patcher.bundled_patch_ready(hermes_home):
            raise RuntimeError("内置 ClawChat 缺少匹配的开场白修复，请使用同一版本的完整运行时重新构建安装包。")
        gateway_swaps, gateway_report = patcher.prepare(hermes_home, work / "clawchat-greeting")
        if gateway_report.get("status") == "pending":
            log("ClawChat 欢迎消息顺序补丁未应用，插件保留原状：" + "; ".join(gateway_report.get("warnings", [])))
        if vanilla_mode:
            tavern_targets = [
                install_root / "apps/sillytavern-vanilla",
                install_root / "apps/tavern-ops",
                install_root / "apps/nora-mcp",
                state_root(install_root) / "vanilla-st",
                state_root(install_root) / "vanilla-st-runtime",
                state_root(install_root) / "vanilla-st-mode.json",
                install_root / "tavern-updates/installed.json",
                install_root / "tavern-updates/installed-manifest.json",
            ]
        else:
            tavern_targets = [
                install_root / "apps/tavern-runtime",
                install_root / "apps/tavern-ops",
                install_root / "apps/nora-mcp",
                *[state_root(install_root) / ('native-runtime/' + name) for name in ('config.yaml', 'dependencies.json', 'ready.json', 'runs')],
                *[state_root(install_root) / Path(relative).relative_to('tavern-state') for relative in sorted(FirstInstallJournal.TAVERN)
                    if relative.startswith('tavern-state/native/default-user/extensions/')],
                install_root / "tavern-updates/installed.json",
                install_root / "tavern-updates/installed-manifest.json",
                install_root / "tavern-updates/nora-system.json",
            ]
        hermes_targets = [
            hermes_home / "config.yaml",
            hermes_home / ".ignore",
            hermes_home / "AGENTS.md",
            hermes_home / "AGENTS.md.bak",
            hermes_home / "SOUL.md",
            hermes_home / "SOUL.md.bak",
            hermes_home / "SOUL.nora-tavern.example.md",
            hermes_home / HOST_HOOK,
            hermes_home / VOICE_ECHO_PLUGIN,
            *([hermes_home / ST_WIKI_PLUGIN] if (source / "ops" / ST_WIKI_PLUGIN).exists() else []),
            *([hermes_home / ST_KB] if (source / "ops" / ST_KB).exists() else []),
            hermes_home / "nora-instance.json",
            hermes_home / "cron/jobs.json",
            hermes_home / "clawchat/greeting.md",
            hermes_home / "clawchat/nora-greeting.json",
            hermes_home / "clawchat/greeting.nora-example.md",
            hermes_home / "nora-installation.json",
            hermes_home / "clawchat-skills",
            *[hermes_home / "scripts" / name for name in
              ("nora-instance.py", "nora-tavern-update-check.py", "nora-tavern-card-send.py")],
            *[hermes_home / "skills" / relative for relative in prepared_skills],
            *([hermes_home / "skills/system/tavern-updater"] if (hermes_home / "skills/system/tavern-updater").exists() else []),
            *[target for _, _, target in gateway_swaps],
            *[target for _, _, target in context_swaps],
        ]
        journal = FirstInstallJournal.create(nora_home, hermes_home, install_root, operation_id=operation_id, state=_installation_state)
        journal.record['hermesRuntimeVerified'] = dedicated
        journal.checkpoint('hermes_runtime', 'result')
        targets = {'tavern': tavern_targets, 'hermes': hermes_targets}
        if 'state' in journal.record['roots']:
            state_set = FirstInstallJournal.VANILLA_STATE if vanilla_mode else FirstInstallJournal.LEGACY_STATE
            targets['state'] = [_installation_state / name for name in sorted(state_set)]
            targets['tavern'] = [path for path in tavern_targets if path.is_relative_to(install_root)
                                 and not path.is_relative_to(state_root(install_root))]
        journal.prepare(targets, manifest=manifest)
        context_ref['journal'] = journal
        runtime_attempted = False
        try:
            journal.checkpoint('apply', 'intent')
            journal.checkpoint('hermes_apply', 'intent')
            event("task", stage_id="runtime_init", milestone=0, task="配置诺拉")
            for _, prepared, target in gateway_swaps:
                journal.apply_bytes(target, prepared.read_bytes(), mode=prepared.stat().st_mode & 0o777)
            for _, prepared, target in context_swaps:
                journal.apply_bytes(target, prepared.read_bytes(), mode=0o600)
            if gateway_swaps:
                gateway_report = {**gateway_report, "status": "installed"}
            log("安装 Hermes skills、AGENTS 和 Nora MCP 配置")
            skills = install_skills(hermes_home, prepared_skills, journal)
            host_hook = install_host_hook(hermes_home, source, journal)
            managed_plugins = install_managed_plugins(hermes_home, source, journal)
            install_st_kb(hermes_home, source, journal)
            agents = install_agents(hermes_home, document, journal)
            mcp_bytes = (
                render_mcp(hermes_home, install_root, args.port, runtime_mode="vanilla-st")
                if vanilla_mode else render_mcp(hermes_home, install_root, args.port)
            )
            journal.apply_bytes(hermes_home / "config.yaml", mcp_bytes, mode=0o600)
            hygiene_path = HERE.parent / "updater/hermes_context_hygiene.py"
            if not hygiene_path.is_file():
                hygiene_path = HERE.parent / "shared/hermes_context_hygiene.py"
            if hygiene_path.is_file():
                hygiene_mod = module_at("first_install_hermes_context_hygiene", hygiene_path)
                if hasattr(hygiene_mod, "render_hermes_ignore_text"):
                    ignore_target = hermes_home / ".ignore"
                    if ignore_target.is_symlink():
                        raise RuntimeError("Hermes .ignore must not be a symlink")
                    if not ignore_target.resolve().is_relative_to(hermes_home.resolve()):
                        raise RuntimeError("Hermes .ignore path must stay inside Hermes home")
                    if ignore_target.exists() and not ignore_target.is_file():
                        raise RuntimeError("Hermes .ignore must be a regular file")
                    existing_ignore = (
                        ignore_target.read_text(encoding="utf-8", errors="replace")
                        if ignore_target.is_file() else None
                    )
                    journal.apply_bytes(
                        ignore_target,
                        hygiene_mod.render_hermes_ignore_text(existing_ignore).encode("utf-8"),
                        mode=0o644,
                    )
            soul = install_soul(hermes_home, source, replace=args.replace_soul, dedicated=dedicated, journal=journal)
            if dedicated:
                system = module_at("nora_install_system", HERE / "nora_system.py")
                system.configure_managed(hermes_home, install_root, nora_home, args.port, source,
                                         sys.executable, dict(os.environ), journal=journal, work=work)
            else:
                binding = {'schema': 1, 'deployment': 'core', 'noraHome': str(nora_home),
                    'hermesHome': str(hermes_home), 'installRoot': str(install_root), 'port': args.port,
                    'python': str(Path(sys.executable).absolute())}
                if vanilla_mode:
                    binding.update({
                        'runtimeMode': 'vanilla-st',
                        'appRoot': str(install_root / 'apps/sillytavern-vanilla'),
                        'vanillaStRoot': str(install_root / 'apps/sillytavern-vanilla'),
                        'vanillaDataRoot': str(state_root(install_root) / 'vanilla-st'),
                        'vanillaConfigPath': str(state_root(install_root) / 'vanilla-st-runtime/config.yaml'),
                    })
                resolved_hermes_dir = _resolve_hermes_install_dir(hermes_home)
                if resolved_hermes_dir is not None:
                    binding['hermesInstallDir'] = str(resolved_hermes_dir)
                journal.apply_bytes(hermes_home / 'nora-instance.json',
                    (json.dumps(binding, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
            update_check = install_update_check(hermes_home, source / "ops", journal, work)
            if update_check.get("status") != "installed":
                raise RuntimeError("诺拉更新提醒任务未成功注册")
            if dedicated:
                problems = system.managed_problems(hermes_home, install_root, args.port)
                if problems:
                    raise RuntimeError("；".join(problems))
                system.record_files_ready(hermes_home, journal)
            journal.checkpoint('hermes_apply', 'result')
            event("milestone", index=0, state="done", task="诺拉文件安装完成")
            event("milestone", stage_id="install_components", index=1, state="running", task="安装酒馆本体")
            journal.checkpoint('tavern_apply', 'intent')
            if vanilla_mode:
                copy_tree(prepared_vanilla, install_root / "apps/sillytavern-vanilla", journal)
                copy_tree(source / "ops", install_root / "apps/tavern-ops", journal)
                copy_tree(source / "nora-mcp", install_root / "apps/nora-mcp", journal)
                tpl_path = install_root / "apps/tavern-ops/installer/vanilla_st_template.py"
                if not tpl_path.is_file():
                    tpl_path = HERE / "vanilla_st_template.py"
                template_mod = module_at("first_install_provision_vanilla_template", tpl_path)
                vanilla_data = state_root(install_root) / "vanilla-st"
                vanilla_cfg = state_root(install_root) / "vanilla-st-runtime/config.yaml"
                template_mod.provision_vanilla_st_data(
                    vanilla_data,
                    source_root=source,
                    st_source_dir=install_root / "apps/sillytavern-vanilla",
                    port=args.port,
                    config_path=vanilla_cfg,
                    existing_mode="incremental",
                )
                journal.apply_bytes(
                    state_root(install_root) / "vanilla-st-mode.json",
                    (json.dumps({
                        "schema": 1,
                        "mode": "vanilla-st",
                        "port": int(args.port),
                        "vanillaStRoot": str(install_root / "apps/sillytavern-vanilla"),
                        "vanillaDataRoot": str(vanilla_data),
                        "vanillaConfigPath": str(vanilla_cfg),
                    }, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
                    mode=0o644,
                )
            else:
                copy_tree(prepared_app, install_root / "apps/tavern-runtime", journal)
                copy_tree(source / "ops", install_root / "apps/tavern-ops", journal)
                copy_tree(source / "nora-mcp", install_root / "apps/nora-mcp", journal)
                restore_retained_config(install_root, journal)
                mark_bundled_dependencies(source, install_root, manifest, journal)
            journal.checkpoint('tavern_apply', 'result')
            event("task", stage_id="install_verify", milestone=1, task="启动并检查酒馆")
            runtime_attempted = True
            if vanilla_mode:
                log("启动并检查原版 SillyTavern 2.0")
                runtime = start_vanilla_st(hermes_home, install_root, args.port)
                liveware = {"status": "skipped"}
                if not args.skip_liveware:
                    log("尝试初始化 SillyTavern 2.0 Liveware 入口")
                    liveware = initialize_liveware(hermes_home, install_root, args.port, mode="vanilla-st")
                if not runtime.get("health", {}).get("ok"):
                    raise RuntimeError("原版 SillyTavern 启动后未通过健康检查")
            else:
                log("准备并启动本地 Tavern")
                runtime = start_tavern(hermes_home, install_root, args.port, journal, bool(getattr(args, 'source_root', None)))
                liveware = {"status": "skipped"}
                if not args.skip_liveware:
                    log("尝试初始化 Tavern Liveware 入口")
                    liveware = initialize_liveware(hermes_home, install_root, args.port)
                if not runtime.get("health", {}).get("ok"):
                    raise RuntimeError("酒馆启动后未通过健康检查")
            if dedicated:
                system = module_at("nora_install_system", HERE / "nora_system.py")
                event("task", milestone=1, task="验证诺拉身份、技能与酒馆连接")
                proof = system.verify_runtime(hermes_home, install_root, args.port, sys.executable, dict(os.environ))
                system.record_initialization(hermes_home, install_root, manifest, proof, journal=journal)
            if vanilla_mode:
                write_install_receipt(install_root, manifest, journal, runtime_mode="vanilla-st")
            else:
                write_install_receipt(install_root, manifest, journal)
            for index, item in enumerate(journal.record['targets']): journal.archive_exchanges(item, index)
            journal.commit()
        except Exception as error:
            # Freeze the actual failure while the launch log and failed tree
            # still exist. Cleanup and persistence failures remain secondary.
            error._diagnostic_missing = [*getattr(error, '_diagnostic_missing', ()), *journal.record.get('missingReasons', ())]
            _operation_evidence.freeze(error, nora_home=nora_home, operation_id=operation_id,
                install_root=install_root, context={'stage': 'first_install'})
            try: journal.checkpoint('apply', 'failed')
            except Exception as recording:
                error.secondary_errors = [*getattr(error, 'secondary_errors', ()), recording]
            event("milestone", index=1, state="error", task="安装失败")
            log("安装失败，恢复安装前的程序和 Hermes 配置")
            try:
                stop_fn = ((lambda: stop_vanilla_st_runtime(install_root)) if vanilla_mode
                           else (lambda: stop_install_runtime(install_root))) if runtime_attempted else None
                restored = journal.restore(stop=stop_fn)
            except Exception as restoration:
                restored = {'status': 'recovery_failed', 'errors': [restoration],
                    'unrestored': [{'namespace': item['namespace'], 'path': item['path'], 'reason': 'recovery_interrupted'}
                        for item in journal.record['targets'] if item['phase'] != 'restored']}
            error.secondary_errors = [*getattr(error, 'secondary_errors', ()), *restored['errors']]
            error.first_install_recovery = {'operationId': operation_id, 'journalPath': str(journal.file),
                'targetDigest': journal.record['targetDigest'], 'status': restored['status'],
                'unrestored': restored['unrestored'], 'hermesRuntimeVerified': dedicated}
            _operation_evidence.freeze(error, nora_home=nora_home, operation_id=operation_id,
                install_root=install_root, context={'stage': 'restoring'})
            if restored['status'] == 'restored':
                event("milestone", index=0, state="pending", task="安装已回滚")
            else: event("milestone", index=0, state="error", task="安装恢复未完成，已保留恢复记录")
            raise

    retained_config_warning = finish_retained_config(journal)
    hygiene_path_post = HERE.parent / "updater/hermes_context_hygiene.py"
    if not hygiene_path_post.is_file():
        hygiene_path_post = HERE.parent / "shared/hermes_context_hygiene.py"
    if hygiene_path_post.is_file():
        try:
            hygiene_mod_post = module_at("first_install_hermes_context_hygiene", hygiene_path_post)
            if hasattr(hygiene_mod_post, "sync_hermes_skill_locks"):
                hygiene_mod_post.sync_hermes_skill_locks(hermes_home)
        except Exception as lock_error:
            log(f"警告：未能同步官方技能锁（skills/.usage.json），已保留原文件继续完成安装：{lock_error}")
    event("milestone", index=1, state="done", task="酒馆安装检查完成")
    event("task", task="系统已安装，等待配置模型和连接 ClawChat")
    if retained_config_warning:
        log(retained_config_warning)
        event('result', retainedConfigWarning=retained_config_warning)
    result = {
        "status": "installed",
        "mode": "first-install",
        **({"runtimeMode": "vanilla-st"} if vanilla_mode else {}),
        "version": version,
        "commit": manifest.get("commit"),
        "hermes": hermes,
        "home": str(nora_home),
        "noraHome": str(nora_home),
        "hermesHome": str(hermes_home),
        "installRoot": str(install_root),
        "paths": {
            "tavern": str(install_root / ("apps/sillytavern-vanilla" if vanilla_mode else "apps/tavern-runtime")),
            **({"vanillaSt": str(install_root / "apps/sillytavern-vanilla")} if vanilla_mode else {}),
            "noraMcp": str(install_root / "apps/nora-mcp"),
            "ops": str(install_root / "apps/tavern-ops"),
            "state": str(state_root(install_root)),
            "agents": agents,
            "hostHook": host_hook,
        },
        "skills": skills,
        "plugins": managed_plugins,
        "soul": soul,
        "runtime": {
            "pid": runtime.get("pid") if vanilla_mode else runtime.get("native_pid"),
            "port": args.port,
            "health": runtime.get("health", {}).get("ok"),
            **({"mode": "vanilla-st"} if vanilla_mode else {}),
        },
        "liveware": liveware,
        "updateCheck": update_check,
        "clawchatGreeting": gateway_report,
        "greeting": greeting_report,
        "next": "请重新启动 Hermes 会话，然后让 Nora 检查 SillyTavern 状态。" if vanilla_mode else "请重新启动 Hermes 会话，然后让 Nora 检查 Tavern 状态。",
        **({"warning": retained_config_warning} if retained_config_warning else {}),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


def _resolve_hermes_install_dir(hermes_home: Path) -> Path | None:
    """Resolve the real Hermes program root, preferring the loaded hermes_cli module over stale defaults."""
    try:
        import hermes_cli  # type: ignore
        cli_file = getattr(hermes_cli, "__file__", None)
        if cli_file:
            actual = Path(cli_file).resolve().parent.parent
            if actual.is_dir():
                return actual
    except Exception:
        pass
    env_val = os.environ.get("HERMES_INSTALL_DIR")
    if env_val:
        candidate = Path(env_val).expanduser().resolve()
        if candidate.is_dir():
            return candidate
    for candidate in (Path(hermes_home) / "hermes-agent", Path("/opt/hermes")):
        if (candidate / "hermes_cli").is_dir() or (candidate / ".venv").is_dir():
            return candidate.resolve()
    if env_val:
        return Path(env_val).expanduser().resolve()
    return None


def _ensure_linux_ofd_lock_constants() -> None:
    """Polyfill Linux F_OFD_SETLK/F_OFD_SETLKW on standalone Python builds lacking glibc >=2.20 headers."""
    if not sys.platform.startswith('linux'):
        return
    import fcntl
    if not hasattr(fcntl, 'F_OFD_SETLK'):
        fcntl.F_OFD_SETLK = 37
    if not hasattr(fcntl, 'F_OFD_SETLKW'):
        fcntl.F_OFD_SETLKW = 38


def install(args) -> dict:
    global _installation_state
    context = {}
    operation_id = os.environ.get('NORA_OPERATION_ID') or str(uuid.uuid4())
    try:
        guarded = (getattr(sys, '_nora_operation_delegate', None) is not None
                   or any(name.startswith('NORA_OPERATION_') for name in os.environ))
        if guarded:
            return _install(args, operation_id, context)
        # A headless installer owns the same local writer lease; absence of an
        # Electron receipt is not permission for concurrent installation.
        owner, _, _, _ = installation_paths(args)
        _ensure_linux_ofd_lock_constants()
        locks = module_at('nora_first_install_lock', ROOT / 'ops/updater/runtime_lock.py')
        with locks.installation_lock(owner / 'installer/operations', '.writer.lock', blocking=False, descriptor=True) as lock:
            if not lock:
                raise RuntimeError('当前实例正在执行其他维护，未开始安装。')
            return _install(args, operation_id, context)
    except Exception as error:
        if context and not getattr(error, 'first_install_recovery', None):
            _operation_evidence.freeze(error, nora_home=context['nora_home'], operation_id=operation_id,
                install_root=context['install_root'], context={'stage': 'first_install'})
        raise
    finally:
        _installation_state = None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hermes-home", "--data-root", dest="hermes_home")
    parser.add_argument("--nora-home")
    parser.add_argument("--install-root")
    parser.add_argument("--release-dir", type=Path)
    parser.add_argument("--manifest-sha256")
    parser.add_argument("--source-root", type=Path)
    parser.add_argument("--port", type=int)
    parser.add_argument("--allow-candidate", action="store_true")
    parser.add_argument("--force-first-install", action="store_true")
    parser.add_argument("--replace-soul", action="store_true")
    parser.add_argument("--dedicated-nora", action="store_true")
    parser.add_argument("--skip-liveware", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--confirm", action="store_true")
    args = parser.parse_args()
    operation_cli = module_at('nora_first_install_operation_cli', _control_path.with_name('operation_cli.py'))
    owner = args.nora_home or os.environ.get('NORA_TAVERN_HOME')
    guarded = (getattr(sys, '_nora_operation_delegate', None) is not None
               or any(name.startswith('NORA_OPERATION_') for name in os.environ))
    if guarded or args.dedicated_nora or owner and (Path(owner) / 'installer/launcher-control.json').exists():
        operation_cli.ensure_operation('install', nora_home=owner)
    install(args)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        detail = _error_diagnostics.exception_diagnostic(error, project_root=ROOT)
        event("diagnostic", component="installer", error=detail)
        event("error", message=detail["message"], code=detail["code"])
        import traceback
        traceback.print_exc(file=sys.stderr)
        print("[nora-tavern-install] 安装失败：" + str(error), file=sys.stderr)
        raise SystemExit(1)
