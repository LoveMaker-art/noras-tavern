#!/usr/bin/env python3
"""Submit/query the same updater used by Nora and the desktop update button."""
import argparse
import errno
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

_OPERATION_ID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', re.IGNORECASE)
_CLI_FIRST_INSTALL_CHILDREN = frozenset({'first-install', 'first-install-rotation.json', 'attempts', 'evidence'})


def path_module():
    entry = Path(__file__).with_name('bootstrap.py')
    spec = importlib.util.spec_from_file_location('nora_task_bootstrap', entry)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def release_channel_module(ops=None):
    here = Path(__file__).resolve()
    candidates = [
        here.with_name('release_channel.py'),
        here.parents[1] / 'shared/release_channel.py',
    ]
    if ops is not None:
        candidates.append(Path(ops) / 'updater/release_channel.py')
    for entry in candidates:
        if entry.is_file():
            spec = importlib.util.spec_from_file_location('nora_task_release_channel', entry)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    raise RuntimeError('当前更新器缺少发布渠道解析模块，未修改数据。')


def runtime_lock_module(ops=None):
    here = Path(__file__).resolve()
    candidates = [here.with_name('runtime_lock.py')]
    if ops is not None:
        candidates.append(Path(ops) / 'updater/runtime_lock.py')
    for entry in candidates:
        if entry.is_file():
            spec = importlib.util.spec_from_file_location('nora_task_runtime_lock', entry)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    return None


def _is_completed_cli_first_install_dir(op_dir: Path) -> bool:
    if not _OPERATION_ID_RE.fullmatch(op_dir.name):
        return False
    if op_dir.is_symlink() or not op_dir.is_dir():
        return False
    op_json = op_dir / 'operation.json'
    if op_json.exists() or op_json.is_symlink():
        return False
    try:
        children = {child.name for child in op_dir.iterdir()}
    except OSError:
        return False
    if 'first-install' not in children or not children.issubset(_CLI_FIRST_INSTALL_CHILDREN):
        return False
    fi_dir = op_dir / 'first-install'
    if fi_dir.is_symlink() or not fi_dir.is_dir():
        return False
    tx_path = fi_dir / 'transaction.json'
    if tx_path.is_symlink() or not tx_path.is_file():
        return False
    try:
        if tx_path.stat().st_size > 4 * 1024 * 1024:
            return False
        tx = json.loads(tx_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return False
    return (
        isinstance(tx, dict)
        and type(tx.get('schema')) is int
        and tx['schema'] == 1
        and tx.get('owner') == 'nora-first-install'
        and tx.get('operationId') == op_dir.name
        and tx.get('status') in ('installed', 'restored')
    )


def _atomic_move_directory(src: Path, dst: Path) -> None:
    try:
        os.rename(src, dst)
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
        tmp_dir = Path(tempfile.mkdtemp(prefix=f'.{src.name}.', dir=dst.parent))
        try:
            shutil.copytree(src, tmp_dir, dirs_exist_ok=True, symlinks=True)
            os.rename(tmp_dir, dst)
        except Exception:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            raise
        shutil.rmtree(src)


def archive_completed_cli_first_installs(owner, root, *, ops=None) -> list[str]:
    """Archive terminal headless first-install directories lacking operation.json before updater-task.js runs."""
    owner = Path(owner)
    root = Path(root)
    installer_dir = owner / 'installer'
    launcher_control = installer_dir / 'launcher-control.json'
    if launcher_control.exists() or launcher_control.is_symlink():
        return []
    ops_dir = installer_dir / 'operations'
    if installer_dir.is_symlink() or ops_dir.is_symlink() or not ops_dir.is_dir():
        return []
    # Ensure Linux F_OFD_* constants are polyfilled before acquiring .writer.lock
    path_module()
    locks = runtime_lock_module(ops)
    if locks is None:
        return []
    archived: list[str] = []
    with locks.installation_lock(ops_dir, '.writer.lock', blocking=False, descriptor=True) as lock:
        if not lock:
            return []
        try:
            entries = sorted(ops_dir.iterdir(), key=lambda p: p.name)
        except OSError:
            return []
        updates_dir = root / 'tavern-updates'
        history_dir = updates_dir / 'first-install-history'
        for op_dir in entries:
            if not _is_completed_cli_first_install_dir(op_dir):
                continue
            if updates_dir.is_symlink() or history_dir.is_symlink():
                break
            history_dir.mkdir(parents=True, exist_ok=True)
            target = history_dir / op_dir.name
            if target.exists() or target.is_symlink():
                idx = 1
                while True:
                    candidate = history_dir / f'{op_dir.name}.{idx}'
                    if not candidate.exists() and not candidate.is_symlink():
                        target = candidate
                        break
                    idx += 1
            _atomic_move_directory(op_dir, target)
            archived.append(op_dir.name)
    return archived


def installation(home, root=None):
    module = path_module()
    home = Path(home).expanduser().resolve()
    marker = home / 'nora-instance.json'
    managed_home = None
    if marker.is_file() and json.loads(marker.read_text(encoding='utf-8')).get('deployment', 'desktop') != 'core':
        record = json.loads(marker.read_text(encoding='utf-8'))
        managed_home = Path(record['noraHome']).expanduser()
        module.managed_instance(home, managed_home)
    home, root = module.resolve_update_target(home, root, managed_home=managed_home)
    if managed_home is None:
        managed_home = home
    return home, root, managed_home


def node_for(home):
    explicit = os.environ.get('TAVERN_NODE_EXECUTABLE')
    candidates = ([Path(explicit)] if explicit else []) + [
        home / 'node/node.exe', home / 'node/bin/node',
    ]
    command = shutil.which('node')
    if command:
        candidates.append(Path(command))
    for candidate in candidates:
        if candidate.is_file():
            result = subprocess.run([str(candidate), '-p', 'JSON.stringify({v:process.versions.node,e:!!process.versions.electron})'],
                                    capture_output=True, text=True, timeout=10)
            try:
                value = json.loads(result.stdout)
                if result.returncode == 0 and not value['e'] and int(value['v'].split('.')[0]) >= 22:
                    return str(candidate.absolute())
            except (ValueError, KeyError):
                pass
    raise RuntimeError('未找到可独立执行更新器的 Node 运行环境；未修改现有程序和数据。')


def node_path(value):
    # Node's module loader needs ordinary paths; Python can still use extended paths for I/O.
    value = str(value)
    if sys.platform != 'win32':
        return value
    if value[:8].upper() == '\\\\?\\UNC\\':
        return '\\\\' + value[8:]
    if value.startswith('\\\\?\\') and value[5:7] == ':\\':
        return value[4:]
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    for option in ['apply', 'check', 'status', 'wait', 'recover']:
        mode.add_argument('--' + option, action='store_true')
    parser.add_argument('--confirm', action='store_true')
    parser.add_argument('--hermes-home', default=os.environ.get('HERMES_HOME'))
    parser.add_argument('--install-root')
    parser.add_argument('--port', type=int)
    parser.add_argument('--request-id')
    parser.add_argument('--operation-request-id')
    parser.add_argument('--operation-id')
    parser.add_argument('--snapshot-sequence', type=int)
    parser.add_argument('--release-dir')
    parser.add_argument('--allow-candidate', action='store_true')
    parser.add_argument('--tag')
    parser.add_argument('--manifest-sha256')
    parser.add_argument('--target-manifest-sha256')
    parser.add_argument('--target-commit')
    parser.add_argument('--runner-root', type=Path, help=argparse.SUPPRESS)
    parser.add_argument('--runner-manifest', type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if (args.apply or args.recover) and not args.confirm:
        raise RuntimeError('更新和恢复需要明确授权，请使用 --confirm。')
    if args.allow_candidate and not args.release_dir:
        raise RuntimeError('测试版本必须明确指定本地验收目录。')
    home, root, owner = installation(args.hermes_home, args.install_root)
    marker = home / 'nora-instance.json'
    binding = path_module().instance_paths(home)
    port = binding['port'] if binding else args.port
    if port is None:
        try:
            import yaml
        except ModuleNotFoundError:
            from ruamel.yaml import YAML as _RuamelYAML

            class _RuamelYamlCompat:
                @staticmethod
                def safe_load(stream):
                    return _RuamelYAML(typ="safe").load(stream)

            yaml = _RuamelYamlCompat
        config = yaml.safe_load((home / 'config.yaml').read_text(encoding='utf-8')) or {}
        from urllib.parse import urlparse
        base = config.get('mcp_servers', {}).get('nora', {}).get('env', {}).get('NORA_MCP_BASE_URL', '')
        port = urlparse(base).port or 8799
    if args.port is not None and args.port != port:
        raise RuntimeError('端口与现有安装配置不一致，未开始更新。')
    ops = args.runner_root.resolve() if args.runner_root else Path(__file__).resolve().parent.parent
    if args.runner_manifest is None and (ops.parent / 'release-manifest.json').is_file():
        args.runner_manifest = ops.parent / 'release-manifest.json'
    entry = ops / 'installer/desktop/updater-task.js'
    if not entry.is_file():
        raise RuntimeError('当前更新器缺少独立任务执行文件，未修改数据。')
    action = 'status' if args.status else 'wait' if args.wait else 'check' if args.check else 'recover' if args.recover else 'update'
    if binding:
        owner = Path(binding['noraHome'])
    channel = release_channel_module(ops).resolve_release_channel(
        tag=args.tag,
        hermes_home=home,
        install_root=root,
    )
    payload = {'action': action, 'noraHome': str(owner), 'hermesHome': str(home), 'installRoot': str(root),
               'port': port, 'python': sys.executable, 'node': node_for(home), 'opsRoot': node_path(ops),
               'venvHome': sys.prefix, 'managedPythonRoot': sys.base_prefix,
               'channel': channel,
               'hermesInstallDir': (binding or {}).get('hermesInstallDir') or os.environ.get('HERMES_INSTALL_DIR', str(home / 'hermes-agent'))}
    if args.allow_candidate:
        payload['allowCandidate'] = True
    for name, value in [('requestId', args.request_id), ('operationRequestId', args.operation_request_id), ('operationId', args.operation_id),
                        ('snapshotSequence', args.snapshot_sequence), ('releaseDir', args.release_dir),
                        ('tag', args.tag), ('manifestPath', str(args.runner_manifest.resolve()) if args.runner_manifest else None)]:
        if value is not None:
            payload[name] = value
    if args.manifest_sha256:
        import hashlib
        if not args.runner_manifest or hashlib.sha256(args.runner_manifest.read_bytes()).hexdigest() != args.manifest_sha256:
            raise RuntimeError('独立更新器清单摘要不匹配，未开始更新。')
        payload['manifestSha256'] = args.manifest_sha256
    if args.target_commit:
        payload['targetCommit'] = args.target_commit
    if args.target_manifest_sha256:
        if not re.fullmatch(r'[a-f0-9]{64}', args.target_manifest_sha256):
            raise RuntimeError('目标发布清单摘要格式无效，未开始更新。')
        payload['targetManifestSha256'] = args.target_manifest_sha256
    archive_completed_cli_first_installs(owner, root, ops=ops)
    result = subprocess.run([payload['node'], node_path(entry)], input=json.dumps(payload), text=True, check=False)
    raise SystemExit(result.returncode)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        print(json.dumps({'event': 'error', 'code': 'UPDATER_REQUEST_FAILED', 'message': str(error)}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
