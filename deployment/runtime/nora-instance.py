"""Resolve and operate the explicitly configured Nora instance on its host."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from urllib.parse import urlparse
import urllib.request

# Dynamically loading helpers from the sealed apps/tavern-ops tree must never
# write undeclared __pycache__/*.pyc files that break updater inventory checks.
sys.dont_write_bytecode = True


def query_configuration(home):
    """Find only the operation reader, even when Hermes dependencies are broken."""
    home = Path(home).resolve()
    file = home / 'nora-instance.json'
    if not file.exists():
        try:
            binding = existing_configuration(home)
        except ModuleNotFoundError as error:
            if error.name != 'yaml':
                raise
            binding = None
        if binding is not None:
            return binding
        return {'hermesHome': str(home), 'noraHome': str(home),
                'installRoot': str(Path(os.environ.get('TAVERN_DATA_ROOT') or home)), 'desktopManaged': False}
    record = json.loads(file.read_text(encoding='utf-8'))
    if not isinstance(record, dict) or record.get('schema') != 1:
        raise RuntimeError('Invalid Nora instance configuration')
    for name in ('hermesHome', 'noraHome', 'installRoot'):
        value = record.get(name)
        if not isinstance(value, str) or not Path(value).is_absolute() or Path(value) == Path(Path(value).anchor):
            raise RuntimeError('Invalid Nora instance configuration')
    if Path(record['hermesHome']).resolve() != home:
        raise RuntimeError('Invalid Nora instance configuration')
    return {**record, 'desktopManaged': record.get('deployment', 'desktop') == 'desktop'}


def _load_yaml_safe(text):
    try:
        import yaml
    except ModuleNotFoundError:
        try:
            from ruamel.yaml import YAML, YAMLError
        except ModuleNotFoundError as error:
            raise ModuleNotFoundError("No module named 'yaml'", name='yaml') from error
        try:
            return YAML(typ='safe').load(text)
        except YAMLError:
            raise RuntimeError('Hermes 配置格式无效，未修改实例。') from None
    try:
        return yaml.safe_load(text)
    except yaml.YAMLError:
        raise RuntimeError('Hermes 配置格式无效，未修改实例。') from None


def _configuration_inputs(home, config_path=None):
    home = Path(home).resolve()
    file = Path(config_path) if config_path is not None else home / 'config.yaml'
    try:
        config = _load_yaml_safe(file.read_text(encoding='utf-8')) if file.is_file() else {}
    except UnicodeError:
        # Parser excerpts may contain credentials. Preserve refusal without
        # leaking raw config lines or treating malformed content as missing.
        raise RuntimeError('Hermes 配置格式无效，未修改实例。') from None
    record_file = home / 'nora-instance.json'
    record = json.loads(record_file.read_text(encoding='utf-8')) if record_file.is_file() else {}
    return home, config, record


def configuration(home, *, config_path=None):
    # Recovery callers authenticate a before-image before supplying its path.
    return _configuration(*_configuration_inputs(home, config_path))


def _configuration(home, config, record):
    """Read one binding without moving data or requiring a desktop layout.

    nora_tavern describes explicit nonstandard paths. Existing MCP configuration
    and schema-1 instance records remain valid inputs; disagreement is an error.
    A legacy desktop record retains its service owner. New core records declare
    deployment=core rather than borrowing desktop ownership.
    """
    home = Path(home).resolve()
    if not isinstance(config, dict):
        raise RuntimeError('Hermes 配置不是对象，未修改实例。')
    def absolute(value, label):
        if not isinstance(value, str) or not Path(value).expanduser().is_absolute():
            raise RuntimeError(label + ' 必须是明确的绝对路径。')
        result = Path(value).expanduser().resolve()
        if result == Path(result.anchor):
            raise RuntimeError(label + ' 不能是文件系统根目录。')
        return result

    declared = config.get('nora_tavern') or {}
    mcp = ((config.get('mcp_servers') or {}).get('nora') or {}).get('env') or {}
    if not isinstance(declared, dict) or not isinstance(mcp, dict):
        raise RuntimeError('实例路径配置不是对象，未修改实例。')
    record_file = home / 'nora-instance.json'
    if record_file.exists() and (not isinstance(record, dict) or record.get('schema') != 1
            or absolute(record.get('hermesHome'), 'hermesHome') != home
            or record.get('deployment', 'desktop') not in ('core', 'desktop')):
        raise RuntimeError('Invalid Nora instance configuration')
    roots = {}
    def add(label, value):
        if value is not None:
            roots[label] = absolute(value, label)
    add('instance.installRoot', record.get('installRoot'))
    add('nora_tavern.installRoot', declared.get('installRoot'))
    project = mcp.get('NORA_MCP_PROJECT_ROOT')
    if project:
        app = absolute(project, 'NORA_MCP_PROJECT_ROOT')
        if app.name == 'tavern-runtime' and app.parent.name == 'apps':
            add('MCP.installRoot', str(app.parent.parent))
    if not roots and os.environ.get('TAVERN_DATA_ROOT'):
        add('TAVERN_DATA_ROOT', os.environ['TAVERN_DATA_ROOT'])
    state_value = declared.get('stateRoot') or mcp.get('NORA_MCP_STATE_ROOT')
    if not roots and state_value and Path(state_value).name == 'tavern-state':
        add('MCP.stateParent', str(absolute(state_value, 'stateRoot').parent))
    if not roots:
        raise RuntimeError('缺少当前实例 installRoot；请核对已有 MCP 或 nora_tavern 路径配置。')
    if len(set(roots.values())) != 1:
        raise RuntimeError('实例程序目录冲突，未修改任何文件：' + ', '.join(roots))
    root = next(iter(roots.values()))
    state = absolute(str(state_value or root / 'tavern-state'), 'stateRoot')
    if (state in (root, home) or root.is_relative_to(state) or home.is_relative_to(state)
            or any(state.is_relative_to(directory) for directory in
                   (root/'apps',home/'skills',home/'scripts',home/'hooks',home/'plugins'))):
        raise RuntimeError('数据目录与受管程序重叠；请将 stateRoot 指向独立的数据目录，原文件未移动。')
    if declared.get('stateRoot') and mcp.get('NORA_MCP_STATE_ROOT') and state != absolute(mcp['NORA_MCP_STATE_ROOT'], 'MCP.stateRoot'):
        raise RuntimeError('实例数据目录冲突，未修改任何文件。')
    explicit_modes = {
        value for value in (
            record.get('runtimeMode'),
            declared.get('runtimeMode'),
            mcp.get('NORA_MCP_RUNTIME_MODE'),
        )
        if value in ('vanilla-st', 'legacy')
    }
    if len(explicit_modes) > 1:
        raise RuntimeError('实例运行模式冲突，未修改任何文件。')
    runtime_mode = next(iter(explicit_modes), None)
    app_fallback = record.get('appRoot') if runtime_mode == 'vanilla-st' else None
    app = absolute(str(declared.get('appRoot') or project or app_fallback or root / 'apps/tavern-runtime'), 'appRoot')
    if declared.get('appRoot') and project and app != absolute(project, 'MCP.appRoot'):
        raise RuntimeError('实例程序入口冲突，未修改任何文件。')
    ports = []
    if 'port' in record:
        ports.append(record['port'])
    if 'port' in declared:
        ports.append(declared['port'])
    if mcp.get('NORA_MCP_BASE_URL'):
        url = urlparse(mcp['NORA_MCP_BASE_URL'])
        if (url.scheme != 'http' or url.hostname not in ('127.0.0.1', 'localhost', '::1')
                or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment):
            raise RuntimeError('MCP 必须绑定当前主机明确的酒馆端口。')
        ports.append(url.port)
    if not ports or any(type(port) is not int or not 1024 <= port <= 65535 for port in ports) or len(set(ports)) != 1:
        raise RuntimeError('实例端口缺失或冲突，未修改任何文件。')
    desktop = bool(record) and record.get('deployment', 'desktop') == 'desktop'
    owner = absolute(record.get('noraHome', str(home)), 'noraHome')
    if record and os.environ.get('NORA_TAVERN_HOME') and owner != absolute(os.environ['NORA_TAVERN_HOME'], 'NORA_TAVERN_HOME'):
        raise RuntimeError('实例操作目录冲突，未修改任何文件。')
    result = {**record, 'schema': 1 if record else 0, 'noraHome': str(owner), 'hermesHome': str(home),
              'installRoot': str(root), 'stateRoot': str(state), 'appRoot': str(app),
              'port': ports[0], 'desktopManaged': desktop,
              'serviceOwner': 'desktop' if desktop else declared.get('serviceOwner', 'external')}
    if runtime_mode:
        result['runtimeMode'] = runtime_mode
    for key in ('hermesInstallDir', 'python'):
        value = declared.get(key) or record.get(key)
        if value:
            result[key] = str(absolute(value, key))
    return result


def existing_configuration(home):
    """No binding is distinct from a present, invalid/conflicting binding."""
    home, config, record = _configuration_inputs(home)
    if not (home/'nora-instance.json').exists() and not (isinstance(config,dict) and (
            config.get('nora_tavern') or (config.get('mcp_servers') or {}).get('nora',{}).get('env'))):
        return None
    return _configuration(home, config, record)


def verify_hermes_python(home, binding):
    """Verify loaded Hermes code/config, not a venv's directory spelling."""
    import hermes_cli
    from hermes_constants import get_hermes_home
    actual = Path(hermes_cli.__file__).resolve().parent.parent
    requested = binding.get('hermesInstallDir') or os.environ.get('HERMES_INSTALL_DIR')
    legacy = Path(home) / 'hermes-agent'
    if not requested and legacy.is_dir():
        requested = str(legacy)
    if requested and Path(requested).resolve() != actual:
        raise RuntimeError('Hermes Python 加载的程序与本实例绑定不一致。')
    # Native config.get_config_path is get_hermes_home()/config.yaml. Loading
    # the complete config module just to locate it can initialize native home
    # directories; identity verification itself must remain read-only.
    if Path(get_hermes_home()).resolve() != Path(home).resolve():
        raise RuntimeError('Hermes Python 加载的配置不属于本实例。')
    if binding.get('python') and Path(binding['python']).resolve() != Path(sys.executable).resolve():
        raise RuntimeError('请使用实例明确配置的 Hermes Python。')
    return {**binding, 'hermesInstallDir': str(actual), 'python': str(Path(sys.executable).absolute())}


def _load_service_manager(root):
    import importlib.util
    here = Path(__file__).resolve().parent
    candidates = (
        Path(root) / "apps/tavern-ops/updater/service_manager.py",
        here.parent / "updater/service_manager.py",
        here.parent / "shared/service_manager.py",
    )
    for script in candidates:
        if script.is_file():
            spec = importlib.util.spec_from_file_location("nora_vanilla_service_manager", script)
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                return module
    raise RuntimeError("未找到 service_manager.py，无法控制原版 SillyTavern 托管进程。")


class LegacyAssetError(RuntimeError):
    def __init__(self, code, message, *, extra=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = dict(extra) if extra else {}

    def to_payload(self, operation):
        payload = {
            "ok": False,
            "operation": operation,
            "code": self.code,
            "error": self.message,
            "legacyStatePreserved": True,
        }
        payload.update(self.extra)
        return payload


def _path_is_within(path, root):
    return path == root or root in path.parents


def _collect_safe_tree(root_dir):
    """Walk root_dir strictly read-only, rejecting any symlink or special file."""
    root_dir = Path(root_dir)
    if root_dir.is_symlink():
        raise LegacyAssetError("SYMLINK_ESCAPE_REJECTED", f"拒绝符号链接路径：{root_dir}")
    if not root_dir.exists():
        raise LegacyAssetError("LEGACY_STATE_NOT_FOUND", f"旧版数据目录不存在：{root_dir}")
    root_stat = root_dir.lstat()
    if not stat.S_ISDIR(root_stat.st_mode):
        raise LegacyAssetError("LEGACY_STATE_NOT_FOUND", f"旧版数据路径不是有效目录：{root_dir}")
    root_resolved = root_dir.resolve()
    entries = []

    def walk(current_dir):
        with os.scandir(current_dir) as iterator:
            children = sorted(iterator, key=lambda item: item.name)
        for child in children:
            child_path = Path(child.path)
            st = child.stat(follow_symlinks=False)
            if stat.S_ISLNK(st.st_mode):
                raise LegacyAssetError("SYMLINK_ESCAPE_REJECTED", f"旧版数据目录包含符号链接，已拒绝归档：{child.path}")
            resolved = child_path.resolve()
            if not _path_is_within(resolved, root_resolved):
                raise LegacyAssetError("SYMLINK_ESCAPE_REJECTED", f"旧版数据路径发生越界逃逸：{child.path}")
            rel_posix = resolved.relative_to(root_resolved).as_posix()
            if stat.S_ISDIR(st.st_mode):
                entries.append((rel_posix, resolved, True))
                walk(resolved)
            elif stat.S_ISREG(st.st_mode):
                entries.append((rel_posix, resolved, False))
            else:
                raise LegacyAssetError("UNSUPPORTED_FILE_TYPE", f"旧版数据目录包含不支持的特殊文件：{child.path}")

    walk(root_resolved)
    return root_resolved, entries


def _sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def archive_legacy_state(state_root, output_path):
    """Read-only archive export of <state_root>/native into a verified .tar.gz."""
    if not isinstance(output_path, (str, os.PathLike)) or not str(output_path).strip():
        raise LegacyAssetError("INVALID_OUTPUT_PATH", "archive-legacy-state 必须通过 --output 指定输出归档路径。")

    raw_output = Path(output_path).expanduser()
    if raw_output.is_symlink():
        raise LegacyAssetError("SYMLINK_ESCAPE_REJECTED", f"拒绝写入符号链接输出路径：{raw_output}")
    if raw_output.exists() and raw_output.is_dir():
        raise LegacyAssetError("INVALID_OUTPUT_PATH", f"输出路径不能是目录：{raw_output}")

    state_resolved = Path(state_root).expanduser().resolve()
    legacy_dir = state_resolved / "native"
    legacy_resolved, entries = _collect_safe_tree(legacy_dir)

    output_resolved = raw_output.resolve(strict=False)
    if _path_is_within(output_resolved, legacy_resolved):
        raise LegacyAssetError("INVALID_OUTPUT_PATH", "输出归档路径不能位于旧版数据目录内部，原目录必须保持只读。")
    if raw_output.parent.is_symlink():
        raise LegacyAssetError("SYMLINK_ESCAPE_REJECTED", f"输出父目录为符号链接，已拒绝写入：{raw_output.parent}")

    output_resolved.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".legacy-state-archive-", suffix=".tmp", dir=output_resolved.parent)
    tmp_path = Path(tmp_name)
    entry_count = 0
    file_count = 0
    try:
        os.close(fd)
        with tarfile.open(tmp_path, "w:gz") as archive:
            root_info = tarfile.TarInfo(name="native")
            root_info.type = tarfile.DIRTYPE
            root_info.mode = 0o755
            root_info.uid = 0
            root_info.gid = 0
            root_info.uname = ""
            root_info.gname = ""
            archive.addfile(root_info)
            entry_count += 1

            for rel_posix, full_path, is_dir in entries:
                st = full_path.lstat()
                if stat.S_ISLNK(st.st_mode):
                    raise LegacyAssetError("SYMLINK_ESCAPE_REJECTED", f"归档过程中检测到符号链接：{full_path}")
                info = tarfile.TarInfo(name=f"native/{rel_posix}")
                info.mtime = int(st.st_mtime)
                info.mode = stat.S_IMODE(st.st_mode)
                info.uid = 0
                info.gid = 0
                info.uname = ""
                info.gname = ""
                if is_dir:
                    info.type = tarfile.DIRTYPE
                    archive.addfile(info)
                    entry_count += 1
                else:
                    if not stat.S_ISREG(st.st_mode):
                        raise LegacyAssetError("UNSUPPORTED_FILE_TYPE", f"不支持的文件类型：{full_path}")
                    info.type = tarfile.REGTYPE
                    info.size = st.st_size
                    with full_path.open("rb") as stream:
                        archive.addfile(info, stream)
                    entry_count += 1
                    file_count += 1
        with tmp_path.open("rb") as sync_stream:
            os.fsync(sync_stream.fileno())
        os.chmod(tmp_path, 0o600)
        archive_size = tmp_path.stat().st_size
        archive_sha256 = _sha256_file(tmp_path)
        os.replace(tmp_path, output_resolved)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    return {
        "ok": True,
        "operation": "archive-legacy-state",
        "source": str(legacy_resolved),
        "output": str(output_resolved),
        "size": archive_size,
        "entries": entry_count,
        "files": file_count,
        "sha256": archive_sha256,
        "legacyStatePreserved": True,
    }


def _verify_vanilla_st_health(root, port):
    """Verify vanilla SillyTavern /version and /csrf-token on local port."""
    import importlib.util
    here = Path(__file__).resolve().parent
    candidates = (
        Path(root) / "apps/tavern-ops/updater/liveware_integration.py",
        here.parent / "updater/liveware_integration.py",
        here.parent / "shared/liveware_integration.py",
    )
    for script in candidates:
        if script.is_file():
            spec = importlib.util.spec_from_file_location("nora_vanilla_health_check", script)
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                if hasattr(module, "verify_vanilla_st_health"):
                    return module.verify_vanilla_st_health(port)

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    version_req = urllib.request.Request(
        f"http://127.0.0.1:{int(port)}/version",
        headers={"Accept": "application/json", "Cache-Control": "no-store"},
    )
    with opener.open(version_req, timeout=10) as response:
        payload = response.read(65537)
        if response.status != 200 or len(payload) > 65536:
            raise RuntimeError("SillyTavern 版本接口不可用")
    version_data = json.loads(payload)
    pkg_version = version_data.get("pkgVersion") if isinstance(version_data, dict) else None
    if not isinstance(pkg_version, str) or not pkg_version.strip():
        raise RuntimeError("SillyTavern 未返回有效的 pkgVersion")

    csrf_req = urllib.request.Request(
        f"http://127.0.0.1:{int(port)}/csrf-token",
        headers={"Accept": "application/json", "Cache-Control": "no-store"},
    )
    with opener.open(csrf_req, timeout=10) as response:
        payload = response.read(65537)
        if response.status != 200 or len(payload) > 65536:
            raise RuntimeError("SillyTavern CSRF 接口不可用")
    csrf_data = json.loads(payload)
    token = csrf_data.get("token") if isinstance(csrf_data, dict) else None
    if not isinstance(token, str) or not token.strip():
        raise RuntimeError("SillyTavern 未返回有效的 CSRF token")
    return {"ok": True, "version": pkg_version.strip(), "csrf": True}


@contextmanager
def _hold_inflight_locks(install_root, state_root, nora_home):
    """Verify no update/migration transaction is active and hold existing locks non-blockingly."""
    tx_path = Path(install_root) / "tavern-updates/transaction.json"
    if tx_path.is_file():
        try:
            tx_record = json.loads(tx_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise LegacyAssetError("INFLIGHT_OPERATION_LOCKED", "无法确认系统更新事务状态，拒绝清理旧程序。")
        if isinstance(tx_record, dict):
            tx_status = str(tx_record.get("status") or "")
            if tx_status and tx_status not in ("committed", "restored", "rolled_back", "completed"):
                raise LegacyAssetError(
                    "INFLIGHT_OPERATION_LOCKED",
                    f"检测到进行中的系统更新事务（状态：{tx_status}），拒绝清理旧程序。",
                )

    mig_task = Path(state_root) / "vanilla-st-migration-task.json"
    if mig_task.is_file():
        try:
            task_record = json.loads(mig_task.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise LegacyAssetError("INFLIGHT_OPERATION_LOCKED", "无法确认 2.0 迁移任务状态，拒绝清理旧程序。")
        if isinstance(task_record, dict) and str(task_record.get("status") or "") in ("running", "in_progress", "pending"):
            raise LegacyAssetError(
                "INFLIGHT_OPERATION_LOCKED",
                "检测到进行中的 2.0 迁移任务，拒绝清理旧程序。",
            )

    lock_paths = (
        Path(install_root) / "tavern-installer.lock",
        Path(state_root) / "vanilla-st-migration.lock",
        Path(nora_home) / "installer/operations/.writer.lock",
    )
    handles = []
    try:
        for lock_path in lock_paths:
            if not lock_path.is_file() or lock_path.is_symlink():
                continue
            handle = lock_path.open("r+b")
            try:
                if os.name == "nt":
                    import msvcrt
                    handle.seek(0)
                    if lock_path.stat().st_size == 0:
                        handle.write(b"\0")
                        handle.flush()
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                handle.close()
                raise LegacyAssetError(
                    "INFLIGHT_OPERATION_LOCKED",
                    f"检测到进行中的更新或迁移锁（{lock_path.name}），拒绝清理旧程序。",
                )
            handles.append(handle)
        yield
    finally:
        for handle in reversed(handles):
            try:
                if os.name == "nt":
                    import msvcrt
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            handle.close()


def _cmdline_references_target(argv, cwd, target):
    target_str = str(target)
    if cwd is not None and _path_is_within(cwd, target):
        return True
    for raw in argv or ():
        if not raw:
            continue
        candidates = [raw]
        if "=" in raw:
            candidates.append(raw.split("=", 1)[1])
        for token in candidates:
            if not token:
                continue
            if token == target_str or token.startswith(target_str + os.sep):
                return True
            try:
                candidate = Path(token)
                if candidate.is_absolute():
                    if _path_is_within(candidate.resolve(), target):
                        return True
                elif cwd is not None:
                    if _path_is_within((cwd / candidate).resolve(), target):
                        return True
            except (OSError, RuntimeError, ValueError):
                continue
    return False


def _find_legacy_runtime_processes(legacy_runtime):
    """Return sorted list of live PIDs bound to legacy apps/tavern-runtime."""
    target = Path(legacy_runtime).resolve()
    current_pid = os.getpid()
    active_pids = set()

    try:
        import psutil
    except ImportError:
        psutil = None

    if psutil is not None:
        for proc in psutil.process_iter(["pid", "status"]):
            pid = proc.info.get("pid")
            if not pid or pid == current_pid:
                continue
            try:
                if proc.info.get("status") == psutil.STATUS_ZOMBIE:
                    continue
                try:
                    cwd_raw = proc.cwd()
                    cwd = Path(cwd_raw).resolve() if cwd_raw else None
                except (OSError, psutil.Error):
                    cwd = None
                try:
                    argv = proc.cmdline()
                except (OSError, psutil.Error):
                    argv = []
                if _cmdline_references_target(argv, cwd, target):
                    active_pids.add(int(pid))
            except (OSError, psutil.Error):
                continue
        return sorted(active_pids)

    proc_root = Path("/proc")
    if proc_root.is_dir() and (proc_root / "self").exists():
        for entry in proc_root.iterdir():
            if not entry.name.isdigit():
                continue
            pid = int(entry.name)
            if pid == current_pid:
                continue
            try:
                stat_text = (entry / "stat").read_text(encoding="utf-8", errors="replace")
                state = stat_text.rsplit(")", 1)[1].split()[0]
                if state in ("Z", "X"):
                    continue
                try:
                    cwd = (entry / "cwd").resolve(strict=True)
                except OSError:
                    cwd = None
                argv = [os.fsdecode(part) for part in (entry / "cmdline").read_bytes().split(b"\0") if part]
                if _cmdline_references_target(argv, cwd, target):
                    active_pids.add(pid)
            except (OSError, IndexError, ValueError):
                continue
        return sorted(active_pids)

    if os.name != "nt":
        try:
            proc_list = subprocess.run(
                ["ps", "-ax", "-o", "pid=,command="],
                capture_output=True, text=True, timeout=15, check=False,
            )
            if proc_list.returncode == 0:
                for line in proc_list.stdout.splitlines():
                    stripped = line.strip()
                    if not stripped:
                        continue
                    parts = stripped.split(None, 1)
                    if len(parts) < 2 or not parts[0].isdigit():
                        continue
                    pid = int(parts[0])
                    if pid == current_pid:
                        continue
                    try:
                        argv = shlex.split(parts[1])
                    except ValueError:
                        argv = parts[1].split()
                    if _cmdline_references_target(argv, None, target):
                        active_pids.add(pid)
        except (OSError, subprocess.SubprocessError):
            pass
    return sorted(active_pids)


def _directory_bytes(directory):
    total = 0
    for dirpath, _dirnames, filenames in os.walk(directory, followlinks=False):
        for name in filenames:
            full = Path(dirpath) / name
            try:
                st = full.lstat()
                if stat.S_ISREG(st.st_mode):
                    total += st.st_size
            except OSError:
                continue
    return total


def cleanup_legacy_runtime(home, config, *, confirm=False):
    """Remove retired apps/tavern-runtime only when all 4 hard gates pass."""
    # Gate 1: explicit --confirm required
    if confirm is not True:
        raise LegacyAssetError(
            "CONFIRMATION_REQUIRED",
            "清理旧版酒馆程序（apps/tavern-runtime）必须显式传入 --confirm 确认，未删除任何文件。",
        )

    # Gate 2: nora-instance.json must declare runtimeMode == "vanilla-st"
    home_resolved = Path(home).resolve()
    instance_file = home_resolved / "nora-instance.json"
    if instance_file.is_symlink() or not instance_file.is_file():
        raise LegacyAssetError(
            "NOT_VANILLA_ST_MODE",
            "缺少有效的 nora-instance.json（runtimeMode=vanilla-st），拒绝清理旧程序。",
        )
    try:
        record = json.loads(instance_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise LegacyAssetError(
            "NOT_VANILLA_ST_MODE",
            "无法读取 nora-instance.json，拒绝清理旧程序。",
        )
    if (not isinstance(record, dict) or record.get("schema") != 1
            or record.get("runtimeMode") != "vanilla-st"
            or config.get("runtimeMode") != "vanilla-st"
            or config.get("desktopManaged")):
        raise LegacyAssetError(
            "NOT_VANILLA_ST_MODE",
            "当前实例未处于 2.0 原版 SillyTavern（runtimeMode=vanilla-st）模式，拒绝清理旧程序。",
        )

    install_root = Path(config["installRoot"]).resolve()
    state_root = Path(config["stateRoot"]).resolve()
    nora_home = Path(config["noraHome"]).resolve()
    active_app = Path(config["appRoot"]).resolve()
    legacy_runtime = install_root / "apps/tavern-runtime"

    if legacy_runtime.is_symlink():
        raise LegacyAssetError(
            "SYMLINK_ESCAPE_REJECTED",
            f"拒绝清理符号链接路径：{legacy_runtime}",
        )
    legacy_resolved = legacy_runtime.resolve(strict=False)
    if legacy_resolved == active_app or _path_is_within(state_root, legacy_resolved) or _path_is_within(legacy_resolved, state_root):
        raise LegacyAssetError(
            "NOT_VANILLA_ST_MODE",
            "旧程序路径与活动程序或数据目录重叠，拒绝清理。",
        )

    # Gate 3: no in-flight update/migration lock + vanilla ST health check passes
    with _hold_inflight_locks(install_root, state_root, nora_home):
        try:
            _verify_vanilla_st_health(install_root, config["port"])
        except Exception as error:
            raise LegacyAssetError(
                "VANILLA_ST_UNHEALTHY",
                f"原版 SillyTavern（端口 {config['port']}）健康检查未通过，拒绝清理旧程序：{error}",
            ) from None

        # Gate 4: no live process bound to apps/tavern-runtime
        active_pids = _find_legacy_runtime_processes(legacy_runtime)
        if active_pids:
            raise LegacyAssetError(
                "LEGACY_RUNTIME_PROCESS_ACTIVE",
                f"检测到仍有存活进程占用旧版酒馆程序目录（PID: {active_pids}），拒绝清理。",
                extra={"activePids": active_pids},
            )

        if not legacy_runtime.exists():
            return {
                "ok": True,
                "operation": "cleanup-legacy-runtime",
                "path": str(legacy_resolved),
                "removed": False,
                "alreadyAbsent": True,
                "freedBytes": 0,
                "legacyStatePreserved": True,
            }
        if not legacy_runtime.is_dir():
            raise LegacyAssetError(
                "INVALID_LEGACY_RUNTIME",
                f"旧版程序路径不是目录，拒绝清理：{legacy_runtime}",
            )

        freed_bytes = _directory_bytes(legacy_runtime)
        shutil.rmtree(legacy_runtime)

    return {
        "ok": True,
        "operation": "cleanup-legacy-runtime",
        "path": str(legacy_resolved),
        "removed": True,
        "alreadyAbsent": False,
        "freedBytes": freed_bytes,
        "legacyStatePreserved": True,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "operation",
        choices=(
            "check", "status", "start", "stop",
            "recover-existing", "initialize", "startup", "app-link",
            "archive-legacy-state", "cleanup-legacy-runtime",
        ),
    )
    parser.add_argument("--output", dest="output", default=None)
    parser.add_argument("--confirm", action="store_true")
    args = parser.parse_args()
    home = Path(os.environ.get("HERMES_HOME", Path(__file__).resolve().parents[1])).resolve()
    config = configuration(home)
    root, port = Path(config["installRoot"]), config["port"]
    runtime_mode = config.get("runtimeMode", "legacy")
    if args.operation == "check":
        payload = {"ok": True, "port": port}
        if runtime_mode == "vanilla-st":
            payload["runtimeMode"] = "vanilla-st"
        print(json.dumps(payload))
        return 0
    if args.operation == "archive-legacy-state":
        try:
            result = archive_legacy_state(config["stateRoot"], args.output)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        except LegacyAssetError as error:
            print(json.dumps(error.to_payload("archive-legacy-state"), ensure_ascii=False))
            return 1
    if args.operation == "cleanup-legacy-runtime":
        try:
            result = cleanup_legacy_runtime(home, config, confirm=args.confirm)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        except LegacyAssetError as error:
            print(json.dumps(error.to_payload("cleanup-legacy-runtime"), ensure_ascii=False))
            return 1
    env = {**os.environ, "HERMES_HOME": str(home), "TAVERN_DATA_ROOT": str(root),
           "TAVERN_STATE_DIR": config['stateRoot'], "TAVERN_APP_DIR": config['appRoot']}
    if args.operation == "app-link":
        import importlib.util
        script = root / "apps/tavern-ops/updater/liveware_integration.py"
        spec = importlib.util.spec_from_file_location("nora_entry", script)
        integration = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(integration)
        entry = (integration.verified_entry(root, port, hermes_home=home, mode="vanilla-st")
                 if runtime_mode == "vanilla-st"
                 else integration.verified_entry(root, port, hermes_home=home))
        if entry.get("status") != "ready":
            print(json.dumps(entry, ensure_ascii=False))
            return 1
        print(entry["url"])
        return 0
    if args.operation in ("recover-existing", "initialize", "startup"):
        # The shared registration worker owns retries and App identity, not greetings.
        script = root / "apps/tavern-ops/updater/liveware_integration.py"
        command = [str(script), "--home", str(root), "--hermes-home", str(home),
                   "--port", str(port)]
        if runtime_mode == "vanilla-st":
            command += ["--mode", "vanilla-st"]
        elif config['desktopManaged'] and args.operation != 'initialize':
            command.append("--no-start-runtime")
        command.append(args.operation)
    elif runtime_mode == "vanilla-st" and args.operation == "status":
        import importlib.util
        script = root / "apps/tavern-ops/updater/liveware_integration.py"
        spec = importlib.util.spec_from_file_location("nora_vanilla_status", script)
        integration = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(integration)
        try:
            health = integration.verify_vanilla_st_health(port)
            print(json.dumps({"ok": True, "mode": "vanilla-st", "port": port, "health": health}, ensure_ascii=False))
            return 0
        except Exception as error:
            print(json.dumps({"ok": False, "mode": "vanilla-st", "port": port, "error": integration.safe_error(error)}, ensure_ascii=False))
            return 1
    elif runtime_mode == "vanilla-st" and args.operation in ("start", "stop"):
        try:
            sm = _load_service_manager(root)
            service = sm.ManagedService.discover(root, Path(config["appRoot"]))
            if service is None:
                print(json.dumps({
                    "ok": False,
                    "mode": "vanilla-st",
                    "operation": args.operation,
                    "port": port,
                    "error": "未找到托管原版 SillyTavern 的 supervisord 服务，未执行操作。",
                }, ensure_ascii=False))
                return 1
            if args.operation == "start":
                pid = service.start()
                print(json.dumps({
                    "ok": True,
                    "mode": "vanilla-st",
                    "operation": "start",
                    "port": port,
                    "pid": pid,
                }, ensure_ascii=False))
            else:
                service.stop()
                print(json.dumps({
                    "ok": True,
                    "mode": "vanilla-st",
                    "operation": "stop",
                    "port": port,
                }, ensure_ascii=False))
            return 0
        except Exception as error:
            print(json.dumps({
                "ok": False,
                "mode": "vanilla-st",
                "operation": args.operation,
                "port": port,
                "error": str(error),
            }, ensure_ascii=False))
            return 1
    else:
        command = [str(Path(config['appRoot']) / 'native_lifecycle.py'), args.operation]
        if args.operation != "stop":
            command += ["--port", str(port)]
    return subprocess.run([sys.executable, "-B", *command], env=env, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
