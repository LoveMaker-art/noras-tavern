#!/usr/bin/env python3
"""Resolve the Hermes interpreter before entering the installed updater."""
import json
import argparse
import hashlib
import importlib.util
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import re
import runpy


TERMINAL_BLOCK_GUIDANCE = {
    'UPDATER_IDENTITY_INVALID': (
        '安装文件或签名清单存在修改，官方更新器出于安全原因停止了操作；你的角色卡、聊天记录和现有程序均未被改动。'
        '请联系维护者处理，或由维护者通过官方独立更新入口恢复干净安装后再试。'
    ),
    'DESKTOP_SUNSET_UNSUPPORTED': (
        '当前为已停止 2.0/3.0 迭代的托管桌面版安装，更新器已主动拦截并保留现有程序与全部用户数据。'
        '请勿在当前实例重试云端 3.0 升级。'
    ),
    'UPDATE_RECOVERY_REQUIRED': (
        '检测到上一次未完成的更新事务，更新器已停止本次更新并保留现场与备份，用户数据未受影响。'
        '请先按恢复提示或联系维护者完成旧事务恢复，切勿清空重装。'
    ),
    'VERIFICATION_FAILED': (
        '已安装程序文件与发布清单校验不一致，更新器已停止执行，现有程序和用户数据均未被改动。'
        '请保留日志并联系维护者处理，切勿手动修改或覆盖系统文件。'
    ),
}


def _extract_terminal_block(stdout_text, stderr_text):
    for stream in (stderr_text, stdout_text):
        for raw_line in reversed(stream.splitlines()):
            line = raw_line.strip()
            if not line.startswith('{'):
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if not isinstance(obj, dict):
                continue
            operation = obj.get('operation') if isinstance(obj.get('operation'), dict) else {}
            current_failure = operation.get('currentFailure') if isinstance(operation.get('currentFailure'), dict) else {}
            primary_failure = operation.get('primaryFailure') if isinstance(operation.get('primaryFailure'), dict) else {}
            code = next(
                (
                    candidate
                    for candidate in (
                        obj.get('code'),
                        current_failure.get('code'),
                        primary_failure.get('code'),
                        operation.get('failureCode'),
                    )
                    if isinstance(candidate, str) and candidate in TERMINAL_BLOCK_GUIDANCE
                ),
                None,
            )
            if not code:
                continue
            guidance = current_failure.get('guidance') if isinstance(current_failure.get('guidance'), dict) else {}
            message = next(
                (
                    text.strip()
                    for text in (obj.get('message'), obj.get('error'), guidance.get('title'))
                    if isinstance(text, str) and text.strip()
                ),
                TERMINAL_BLOCK_GUIDANCE[code],
            )
            envelope = {
                'event': obj.get('event') if isinstance(obj.get('event'), str) else 'error',
                'status': 'blocked',
                'code': code,
                'message': message,
                'terminal': True,
                'stopAndReport': True,
                'userDataTouched': False,
                'nextAction': TERMINAL_BLOCK_GUIDANCE[code],
            }
            if isinstance(obj.get('log'), str) and obj['log'].strip():
                envelope['log'] = obj['log'].strip()
            return envelope
    return None


def _write_json_line(stream, payload):
    try:
        stream.write(json.dumps(payload, ensure_ascii=False) + '\n')
    except UnicodeEncodeError:
        stream.write(json.dumps(payload, ensure_ascii=True) + '\n')
    stream.flush()


def invoke_task(command, environment):
    with tempfile.TemporaryFile(mode='w+b') as stdout_buf, tempfile.TemporaryFile(mode='w+b') as stderr_buf:
        exit_code = subprocess.call(command, env=environment, stdout=stdout_buf, stderr=stderr_buf)
        stdout_buf.seek(0)
        stderr_buf.seek(0)
        stdout_text = stdout_buf.read().decode('utf-8', errors='replace')
        stderr_text = stderr_buf.read().decode('utf-8', errors='replace')
    if exit_code != 0:
        envelope = _extract_terminal_block(stdout_text, stderr_text)
        if envelope is not None:
            _write_json_line(sys.stderr, envelope)
            return exit_code
    if stdout_text:
        sys.stdout.write(stdout_text)
        sys.stdout.flush()
    if stderr_text:
        sys.stderr.write(stderr_text)
        sys.stderr.flush()
    return exit_code


def instance_paths(home, *, query=False):
    resolver = Path(__file__).resolve().parents[4] / 'scripts/nora-instance.py'
    if resolver.is_symlink() or not resolver.is_file():
        raise RuntimeError('当前核心缺少实例定位组件，未修改安装。')
    functions = runpy.run_path(str(resolver))
    if query:
        return functions['query_configuration'](home)
    binding = functions['existing_configuration'](home)
    if binding is None:
        # A task-state read or legacy bootstrap discovery needs no model/runtime
        # configuration. Actual update admission still verifies the installation.
        return {'noraHome': str(home), 'installRoot': str(Path(os.environ.get('TAVERN_DATA_ROOT') or home)),
                'desktopManaged': False}
    return binding


def candidates(home):
    try:
        binding = instance_paths(home)
    except ModuleNotFoundError as error:
        if error.name != 'yaml':raise
        # The discovery caller may be system Python. Only each candidate's
        # actual Hermes process parses YAML and verifies its complete binding.
        binding = instance_paths(home,query=True)
    if os.environ.get('NORA_PYTHON'):
        yield Path(os.environ['NORA_PYTHON']).expanduser()
    if binding.get('python'):
        yield Path(binding['python'])
    if binding['desktopManaged']:
        yield home / 'hermes-agent/venv/Scripts/python.exe'
        yield home / 'hermes-agent/venv/bin/python3'
        yield home / 'hermes-agent/venv/bin/python'
    # Ask the running gateway, rather than trusting a stale PID file or PATH.
    if hasattr(socket, 'AF_UNIX'):
        try:
            address = home / 'gateway.sock'
            pointer = home / 'gateway.sock.path'
            if pointer.is_file():
                address = Path(pointer.read_text().strip())
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(3)
                client.connect(str(address))
                client.sendall(b'{"verb":"status"}\n')
                with client.makefile('rb') as stream:
                    response = json.loads(stream.readline(65536))
            state = response.get('result', {})
            if response.get('ok') and Path(state['hermes_home']).resolve() == home:
                pid = int(state['answering_pid'])
                argv = Path('/proc/{}/cmdline'.format(pid)).read_bytes().split(b'\0')
                executable = Path(os.fsdecode(argv[0]))
                if executable.is_absolute():
                    yield executable
        except (OSError, ValueError, KeyError, TypeError):
            pass
    yield Path(sys.executable)
    installation = Path(os.environ.get('HERMES_INSTALL_DIR') or home / 'hermes-agent').expanduser()
    if binding.get('hermesInstallDir'):
        installation = Path(binding['hermesInstallDir'])
    yield installation / '.venv/bin/python3'
    yield installation / '.venv/bin/python'
    yield installation / 'venv/Scripts/python.exe'
    yield installation / 'venv/bin/python3'
    yield installation / 'venv/bin/python'
    command = shutil.which('hermes')
    if command:
        yield Path(command).parent / ('python.exe' if os.name == 'nt' else 'python3')


def select_python(home):
    failures = []
    seen = set()
    resolver = Path(__file__).resolve().parents[4] / 'scripts/nora-instance.py'
    probe = ('import hermes_cli, runpy, pathlib, sys\n'
             'try:\n'
             '    import yaml\n'
             'except ModuleNotFoundError:\n'
             '    import ruamel.yaml\n'
             'f=runpy.run_path(sys.argv[1]); h=pathlib.Path(sys.argv[2])\n'
             'f["verify_hermes_python"](h, f["existing_configuration"](h) or {})')
    for candidate in candidates(home):
        # Do not resolve venv symlinks: their location selects site-packages.
        path = str(candidate.absolute())
        if path in seen or not candidate.is_file():
            continue
        seen.add(path)
        try:
            result = subprocess.run(
                [path, '-B', '-c', probe, str(resolver), str(home)],
                capture_output=True, text=True, timeout=10, env={**os.environ,'HERMES_HOME':str(home)},
            )
            if result.returncode == 0:
                return path
            lines = (result.stderr or result.stdout or '').strip().splitlines()
            failures.append(path + ': ' + (lines[-1] if lines else 'exit ' + str(result.returncode)))
        except (OSError, subprocess.TimeoutExpired) as error:
            failures.append(path + ': ' + type(error).__name__)
    raise SystemExit('No verified Hermes Python (hermes_cli + yaml). Checked: '
                     + '; '.join(failures) + '. Stop; do not install into system Python.')


def managed_root(home):
    return Path(instance_paths(home, query=True)['noraHome'])


def query_helper(ops, manifest_file, *, installed_receipt=None):
    """Authenticate only the bootstrap pair; Node verifies its reader closure.

    This wrapper never interprets task records. The two builtin-only files must
    be trusted before Node can safely run their own dependency verification.
    """
    try:
        if manifest_file.is_symlink():
            return None
        raw = manifest_file.read_bytes()
        manifest = json.loads(raw)
        if manifest.get('schema') != 'tavern-release/v2':
            return None
        if installed_receipt is not None:
            receipt = json.loads(installed_receipt.read_text(encoding='utf-8'))
            if (receipt.get('version') != manifest.get('versions', {}).get('tavern')
                    or receipt.get('commit') != manifest.get('commit')
                    or receipt.get('releaseManifestSha256', hashlib.sha256(raw).hexdigest()) != hashlib.sha256(raw).hexdigest()):
                return None
        for name in ('installer/desktop/updater-task.js', 'installer/desktop/updater-capability.js'):
            file = ops / name
            for parent in (file, *file.parents):
                if parent.is_symlink():
                    return None
                if parent == ops:
                    break
            if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != manifest['artifacts'].get('ops/' + name):
                return None
        return ops / 'installer/desktop/updater-task.js'
    except (OSError, ValueError, KeyError, TypeError):
        return None


def same_absolute_path(value, expected):
    # Windows short names and full names can identify the same directory.
    return isinstance(value, str) and Path(value).is_absolute() and Path(value).resolve() == expected.resolve()


def query_entries(home, root):
    # Choose code, not task state. Prefer the current installed reader; immutable
    # snapshots are only a fallback while the installed ops tree is being swapped.
    installs = [Path(instance_paths(home, query=True)['installRoot'])]
    snapshots = []
    directory = root / 'installer/update-jobs'
    jobs = sorted((entry for entry in directory.iterdir()
                   if re.fullmatch(r'[a-fA-F0-9-]{36}', entry.name) and entry.is_dir() and not entry.is_symlink()),
                  key=lambda entry: entry.stat().st_mtime, reverse=True) if directory.is_dir() else []
    for job in jobs:
        snapshot, manifest = job / 'runner/ops', job / 'runner/release-manifest.json'
        try:
            receipt = json.loads((job / 'updater-control.json').read_text(encoding='utf-8'))
            if (not same_absolute_path(receipt.get('noraHome'), root) or not same_absolute_path(receipt.get('hermesHome'), home)
                    or not same_absolute_path(receipt.get('opsRoot'), snapshot)
                    or not same_absolute_path(receipt.get('sourceManifest', {}).get('path'), manifest)
                    or receipt['sourceManifest']['sha256'] != hashlib.sha256(manifest.read_bytes()).hexdigest()):
                continue
            install = Path(receipt['installRoot'])
            if install.is_absolute() and not install.is_symlink():
                installs.append(install)
            entry = query_helper(snapshot, manifest)
            if entry:
                snapshots.append(entry)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    entries = []
    for install in installs:
        entry = query_helper(install / 'apps/tavern-ops', install / 'tavern-updates/installed-manifest.json',
                             installed_receipt=install / 'tavern-updates/installed.json')
        if entry and entry not in entries:
            entries.append(entry)
    yield from entries
    yield from (entry for entry in snapshots if entry not in entries)


def task_status(home):
    root = managed_root(home)
    unavailable = {'status': 'inspection-required', 'settled': False, 'busy': None,
                   'error': '无法核验更新任务是否结束，请保留日志，暂勿重复更新。'}
    nodes = []
    if os.environ.get('TAVERN_NODE_EXECUTABLE'):
        nodes.append(Path(os.environ['TAVERN_NODE_EXECUTABLE']))
    for base in (root, home):
        nodes.extend((base / 'node/node.exe', base / 'node/bin/node'))
    command = shutil.which('node')
    if command:
        nodes.append(Path(command))
    node = next((candidate for candidate in nodes if candidate.is_absolute() and candidate.is_file()), None)
    if node is None:
        return unavailable
    for entry in query_entries(home, root):
        try:
            result = subprocess.run([str(node), str(entry)], input=json.dumps({'action': 'status', 'noraHome': str(root)}),
                                    text=True, encoding='utf-8', capture_output=True, timeout=15, check=False)
            reply = json.loads(result.stdout)
            # Compatibility check for the public reply, not a second task state
            # machine. An older reader without the settled/lock contract cannot
            # claim completion during automatic recovery.
            if (not isinstance(reply.get('settled'), bool)
                    or not (isinstance(reply.get('busy'), bool) or reply.get('busy') is None)
                    or reply['settled'] and reply.get('busy') is not False
                    or reply.get('status') in ('succeeded', 'failed', 'rolled-back', 'blocked', 'cancelled', 'interrupted') and not reply['settled']):
                continue
            # An independent core task owns its result, even if an old desktop
            # request is still saved. Only an explicit, verified absence of a
            # core task permits the read-only historical desktop fallback.
            if reply.get('status') == 'none':
                desktop = desktop_transport(home, 'status')
                if desktop is not None and desktop.get('status') != 'none':
                    return desktop
            return reply
        except (OSError, ValueError, TypeError, subprocess.TimeoutExpired):
            continue
    return unavailable


def desktop_transport(home, action, confirm=False):
    """Read an old desktop result; never submit or resume a desktop update."""
    if action != 'status' or confirm:
        raise RuntimeError('旧桌面任务仅供查询；诺拉更新只提交独立核心任务。')
    if not (home / 'nora-instance.json').is_file():
        return None
    binding = instance_paths(home, query=True)
    if not binding['desktopManaged']:
        return None
    root = Path(binding['noraHome'])
    if not (root / 'installer/launcher-control.json').is_file():
        return None
    nodes = [Path(os.environ['TAVERN_NODE_EXECUTABLE'])] if os.environ.get('TAVERN_NODE_EXECUTABLE') else []
    nodes.extend((home / 'node/node.exe', home / 'node/bin/node'))
    node = next((candidate for candidate in nodes if candidate.is_absolute() and candidate.is_file()), None)
    if node is None:
        raise RuntimeError('未找到桌面更新查询所需的独立Node，原数据已保留。')
    for entry in query_entries(home, root):
        probe = subprocess.run([str(node), '-e',
            'const m=require(process.argv[1]);console.log(JSON.stringify({desktopProtocol:m.desktopProtocol||null}))', str(entry)],
            text=True, encoding='utf-8', capture_output=True, timeout=10, check=False)
        try:
            if json.loads(probe.stdout).get('desktopProtocol') != 'nora-desktop-update/1':
                continue
        except (ValueError, TypeError):
            continue
        reply = subprocess.run([str(node), str(entry)], input=json.dumps({'scope': 'desktop', 'action': action,
            'confirm': confirm, 'noraHome': str(root)}), text=True, encoding='utf-8', capture_output=True,
            timeout=45, check=False)
        try:
            result = json.loads(reply.stdout)
        except (ValueError, TypeError):
            # A reader which advertised this protocol actually ran. Preserve
            # its failure rather than misreporting it as an unsupported version.
            for line in reversed(reply.stderr.splitlines()):
                try:
                    failure = json.loads(line)
                    if failure.get('event') == 'error' and isinstance(failure.get('message'), str):
                        return {'scope': 'desktop', 'status': 'error', 'settled': False, 'busy': None,
                                'code': failure.get('code', 'DESKTOP_UPDATE_UNCONFIRMED'), 'error': failure['message']}
                except (ValueError, TypeError):
                    pass
            raise RuntimeError('桌面更新查询未返回可核验结果，请保留原任务并查看日志。')
        if result.get('scope') != 'desktop':
            continue
        return result
    raise RuntimeError('当前旧更新器无法查询历史桌面任务，请保留原记录和日志。核心更新使用独立核心入口。')


def standalone_entry(home):
    # Importing the verified bootstrap must not add undeclared .pyc files to
    # its authenticated program tree, including when this skill ran without -B.
    sys.dont_write_bytecode = True
    try:
        import yaml
    except ModuleNotFoundError:
        from ruamel.yaml import YAML as _RuamelYAML

        class _RuamelYamlCompat:
            @staticmethod
            def safe_load(stream):
                return _RuamelYAML(typ="safe").load(stream)

        yaml = _RuamelYamlCompat
    binding = instance_paths(home)
    roots = [Path(binding['installRoot'])]
    managed = Path(binding['noraHome']) if binding['desktopManaged'] else None
    config = home / 'config.yaml'
    if config.is_file():
        value = yaml.safe_load(config.read_text(encoding='utf-8')) or {}
        project = value.get('mcp_servers', {}).get('nora', {}).get('env', {}).get('NORA_MCP_PROJECT_ROOT')
        if project:
            roots.append(Path(project).parent.parent)
    for root in roots:
        entry = root / 'apps/tavern-ops/updater/bootstrap.py'
        if entry.is_file():
            spec = importlib.util.spec_from_file_location('nora_skill_bootstrap', entry)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            _, verified_root = module.resolve_update_target(home, managed_home=managed)
            if verified_root != root.resolve():
                raise RuntimeError('Updater location differs from verified installation')
            task = entry.with_name('task.py')
            if not task.is_file():
                raise RuntimeError('当前更新器尚未包含独立任务入口，请使用新版官方独立更新命令接入；原数据未修改。')
            return task, verified_root
    raise RuntimeError('未找到已安装的更新器，请检查 HERMES_HOME 和 TAVERN_DATA_ROOT。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check-environment', action='store_true')
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--status', action='store_true')
    mode.add_argument('--apply', action='store_true')
    parser.add_argument('--confirm', action='store_true')
    args = parser.parse_args()
    if args.apply and not args.confirm:
        raise RuntimeError('更新需要用户明确授权，并带 --apply --confirm。')
    home = Path(os.environ.get('HERMES_HOME', Path(__file__).resolve().parents[4])).expanduser().resolve()
    if args.status:
        result = task_status(home)
        # JSON escapes preserve Unicode even when an isolated Windows caller uses a legacy pipe encoding.
        print(json.dumps(result))
        if result.get('status') in ('error', 'inspection-required', 'interrupted', 'failed', 'blocked', 'cancelled', 'rolled-back'):
            raise SystemExit(1)
        return
    python = select_python(home)
    if args.check_environment:
        print(json.dumps({'python': python, 'hermesHome': str(home),
                          'managed': (home / 'nora-instance.json').is_file()}))
        return
    environment = dict(os.environ, HERMES_HOME=str(home))
    environment['PATH'] = str(Path(python).parent) + os.pathsep + environment.get('PATH', '')
    if os.path.abspath(sys.executable) != python:
        raise SystemExit(subprocess.call([python, '-B', str(Path(__file__).absolute()), *sys.argv[1:]], env=environment))
    entry, root = standalone_entry(home)
    environment['TAVERN_DATA_ROOT'] = str(root)
    command = [str(entry), '--hermes-home', str(home), '--install-root', str(root)]
    command += ['--check'] if args.check else ['--apply', '--confirm']
    raise SystemExit(invoke_task([python, '-u', '-B', *command], environment))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        print(json.dumps({'status': 'error', 'error': str(error)}))
        raise SystemExit(1)
