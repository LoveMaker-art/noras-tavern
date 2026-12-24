"""Prepare and supervise Nora's bundled SillyTavern source engine.

SillyTavern source is part of the Nora repository and owns card parsing,
prompt assembly, chats, world info, and extension execution. This module only
verifies the source contract, prepares Node dependencies, installs user-scoped
Nora extensions, and runs the bundled engine as one Node process.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import shlex
import stat
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request


COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
MANAGED_EXTENSIONS = (
    "JS-Slash-Runner",
    "ST-Prompt-Template",
    "advanced-preset",
    "nora-mvu",
    "nora-ui",
    "nora-ledger",
)
OBSOLETE_MANAGED_EXTENSIONS = (
    "nora-shell",
    "nora-character-status",
)
MAX_NATIVE_LOG_BYTES = 4 * 1024 * 1024
MAX_STARTUP_EVIDENCE_BYTES = 16 * 1024
NODE_STARTUP_ERROR_CODES = frozenset({
    'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED',
    'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_IMPORT_NOT_DEFINED',
    'ERR_UNKNOWN_FILE_EXTENSION', 'ERR_REQUIRE_ESM', 'ERR_INVALID_PACKAGE_CONFIG',
    'ERR_UNSUPPORTED_DIR_IMPORT', 'ERR_UNSUPPORTED_ESM_URL_SCHEME',
    'ENOENT', 'EACCES', 'EPERM', 'EADDRINUSE',
})


class NativeLifecycleError(RuntimeError):
    def __init__(self, message, *, code=None):
        super().__init__(message)
        self.code = code


class NativeOwnershipError(NativeLifecycleError):
    """Saved ownership conflicts with the discovered instance."""
    def __init__(self, message):
        super().__init__(message, code='TAVERN_OWNERSHIP')


@dataclass(frozen=True)
class RuntimeContract:
    upstream_repository: str
    upstream_tag: str
    commit: str
    node_min_major: int
    source_dir: str

    @classmethod
    def from_dict(cls, value):
        if not isinstance(value, dict) or value.get("schema") != 2:
            raise NativeLifecycleError("unsupported native runtime contract")
        if value.get("engine") != "SillyTavern":
            raise NativeLifecycleError("native runtime must be SillyTavern")
        commit = str(value.get("upstream_commit") or "").lower()
        if not COMMIT_RE.fullmatch(commit):
            raise NativeLifecycleError("upstream runtime commit must be an exact SHA-1")
        repository = str(value.get("upstream_repository") or "")
        tag = str(value.get("upstream_tag") or "")
        source_dir = str(value.get("source_dir") or "")
        node_min_major = int(value.get("node_min_major") or 0)
        if not repository.startswith("https://github.com/SillyTavern/"):
            raise NativeLifecycleError("upstream runtime repository is not approved")
        source_path = Path(source_dir)
        if (
            not tag
            or not source_dir
            or source_path.is_absolute()
            or ".." in source_path.parts
            or node_min_major < 20
        ):
            raise NativeLifecycleError("native runtime contract is incomplete")
        return cls(repository, tag, commit, node_min_major, source_dir)


def render_native_config(source):
    """Render the config for a localhost-only runtime behind Liveware."""
    replacements = {
        "enableServerPlugins": "true",
        "enableServerPluginsAutoUpdate": "false",
        "whitelistMode": "false",
        "enableForwardedWhitelist": "false",
    }
    nested_replacements = {
        "performance.lazyLoadCharacters": "true",
        "extensions.autoUpdate": "false",
        "logging.enableAccessLog": "false",
        "logging.minLogLevel": "1",
    }
    found = set()
    output = []
    section = ""
    for line in source.splitlines():
        stripped = line.lstrip()
        indentation = line[:len(line) - len(stripped)]
        key = stripped.split(":", 1)[0] if stripped and not stripped.startswith("#") else ""
        if key and not indentation:
            section = key
        if not indentation and key in replacements:
            output.append(f"{key}: {replacements[key]}")
            found.add(key)
        elif indentation and f"{section}.{key}" in nested_replacements:
            path = f"{section}.{key}"
            output.append(f"{indentation}{key}: {nested_replacements[path]}")
            found.add(path)
        else:
            output.append(line)
    required = set(replacements) | set(nested_replacements)
    missing = required - found
    if missing:
        raise NativeLifecycleError(
            "official config is missing required keys: " + ", ".join(sorted(missing))
        )
    return "\n".join(output) + "\n"


def render_production_logging_config(source):
    """Keep existing installs quiet unless verbose logging is explicitly requested."""
    lines = source.splitlines()
    section_start = next((index for index, line in enumerate(lines)
                          if line and not line[0].isspace() and line.strip() == "logging:"), None)
    if section_start is None:
        if lines and lines[-1].strip():
            lines.append("")
        lines.extend(("logging:", "  enableAccessLog: false", "  minLogLevel: 1"))
        return "\n".join(lines) + "\n"

    section_end = len(lines)
    for index in range(section_start + 1, len(lines)):
        stripped = lines[index].strip()
        if stripped and not lines[index][0].isspace() and not stripped.startswith("#"):
            section_end = index
            break
    replacements = {"enableAccessLog": "false", "minLogLevel": "1"}
    found = set()
    for index in range(section_start + 1, section_end):
        stripped = lines[index].lstrip()
        key = stripped.split(":", 1)[0] if stripped and not stripped.startswith("#") else ""
        if key in replacements:
            indentation = lines[index][:len(lines[index]) - len(stripped)] or "  "
            lines[index] = f"{indentation}{key}: {replacements[key]}"
            found.add(key)
    missing = [key for key in replacements if key not in found]
    lines[section_end:section_end] = [f"  {key}: {replacements[key]}" for key in missing]
    return "\n".join(lines) + "\n"


def prepare_runtime_log(log_path, max_bytes=MAX_NATIVE_LOG_BYTES):
    """Rotate the previous native log before a new process inherits the file."""
    log_path = Path(log_path)
    log_path.parent.mkdir(parents=True, exist_ok=True)
    if log_path.is_file() and log_path.stat().st_size >= max_bytes:
        rotated = log_path.with_name(log_path.name + ".1")
        rotated.unlink(missing_ok=True)
        log_path.replace(rotated)
    return log_path


def _atomic_text(path, text, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    os.chmod(temporary, mode)
    temporary.replace(path)


def _is_directory_junction(path):
    """Recognize npm's Windows links even when their staging target is gone."""
    try:
        entry = path.lstat()
    except FileNotFoundError:
        return False
    return getattr(entry, "st_reparse_tag", 0) == getattr(
        stat, "IO_REPARSE_TAG_MOUNT_POINT", 0xA0000003,
    )


def _remove_dependency_node(path):
    """Remove the local node, never the destination of a directory link."""
    if _is_directory_junction(path):
        path.rmdir()
    elif path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


class NativeRuntime:
    def __init__(self, data_root, app_root, state_root, contract):
        self.data_root = Path(data_root).expanduser().resolve()
        self.app_root = Path(app_root).expanduser().resolve()
        self.state_root = Path(state_root).expanduser().resolve()
        self.contract = contract
        candidates = (
            self.app_root / contract.source_dir,
            self.app_root.parent / contract.source_dir,
        )
        self.engine_root = next(
            (path.resolve() for path in candidates if path.is_dir()),
            candidates[0].resolve(),
        )
        self.native_data_root = self.state_root / "native"
        self.runtime_state = self.state_root / "native-runtime"
        self.config_path = self.runtime_state / "config.yaml"
        self.ready_marker = self.runtime_state / "ready.json"
        self.dependencies_marker = self.runtime_state / "dependencies.json"
        self._children = {}
        self._runtime_modules = {}

    @classmethod
    def from_environment(cls):
        home = Path(os.environ.get("HERMES_HOME") or (
            "/opt/data" if sys.platform.startswith("linux") and Path("/opt/data/skills").is_dir()
            else Path.home() / ".hermes"
        ))
        data_root = Path(os.environ.get("TAVERN_DATA_ROOT", str(home)))
        app_root = Path(os.environ.get(
            "TAVERN_APP_DIR", str(data_root / "apps/tavern-runtime")
        ))
        state_root = Path(os.environ.get(
            "TAVERN_STATE_DIR", str(data_root / "tavern-state")
        ))
        contract_path = app_root / "native-runtime.json"
        if not contract_path.is_file():
            contract_path = app_root / "native/runtime.json"
        try:
            contract = RuntimeContract.from_dict(
                json.loads(contract_path.read_text(encoding="utf-8"))
            )
        except (OSError, ValueError) as error:
            raise NativeLifecycleError(f"cannot read native runtime contract: {error}")
        return cls(data_root, app_root, state_root, contract)

    @classmethod
    def for_test(cls, root, app_root, contract):
        root = Path(root)
        return cls(
            root,
            app_root,
            root / "state",
            RuntimeContract.from_dict(contract),
        )

    def node_executable(self):
        pinned = os.environ.get('TAVERN_NODE_EXECUTABLE')
        if pinned:
            path = Path(pinned)
            if not path.is_absolute() or not path.is_file() or not os.access(path, os.X_OK):
                raise NativeLifecycleError('Nora 自带的 Node 不可用，请修复启动器运行环境。', code='NODE_UNAVAILABLE')
            return str(path)
        node = shutil.which('node')
        if not node:
            raise NativeLifecycleError('Node executable is unavailable', code='NODE_UNAVAILABLE')
        return node

    def node_major(self):
        result = subprocess.run(
            [self.node_executable(), "--version"], check=True, text=True,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        match = re.fullmatch(r"v(\d+)(?:\.\d+){2}", result.stdout.strip())
        if not match:
            raise NativeLifecycleError("cannot parse Node.js version")
        return int(match.group(1))

    def source_metadata(self):
        marker = self.engine_root / ".nora-upstream.json"
        try:
            metadata = json.loads(marker.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise NativeLifecycleError(f"cannot read bundled engine metadata: {error}")
        if (
            metadata.get("schema") != 1
            or metadata.get("engine") != "SillyTavern"
            or metadata.get("integration") != "nora-source"
            or str(metadata.get("repository") or "") != self.contract.upstream_repository
            or str(metadata.get("tag") or "") != self.contract.upstream_tag
            or str(metadata.get("commit") or "").lower() != self.contract.commit
        ):
            raise NativeLifecycleError("bundled SillyTavern metadata does not match the source contract")
        return metadata

    def lock_digest(self):
        lock_path = self.engine_root / "package-lock.json"
        try:
            return hashlib.sha256(lock_path.read_bytes()).hexdigest()
        except OSError as error:
            raise NativeLifecycleError(f"cannot read bundled dependency lock: {error}")

    def package_dependencies(self):
        try:
            package = json.loads((self.engine_root / "package.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise NativeLifecycleError(f"cannot read bundled dependency manifest: {error}") from error
        dependencies = package.get("dependencies")
        if not isinstance(dependencies, dict):
            raise NativeLifecycleError("bundled dependency manifest is invalid")
        return dependencies

    def dependency_manifests(self):
        manifests = []
        for name in sorted(self.package_dependencies()):
            path = Path(name)
            if path.is_absolute() or not path.parts or ".." in path.parts:
                raise NativeLifecycleError(f"bundled dependency name is invalid: {name}")
            manifests.append(self.engine_root / "node_modules" / path / "package.json")
        return tuple(manifests)

    def materialize_local_dependencies(self):
        """Replace file dependency links with copies that survive volume restores."""
        repaired = []
        engine_root = self.engine_root.resolve()
        for name, value in sorted(self.package_dependencies().items()):
            if not isinstance(value, str) or not value.startswith("file:"):
                continue
            name_path = Path(name)
            source_path = Path(value[5:])
            if (
                name_path.is_absolute()
                or not name_path.parts
                or ".." in name_path.parts
                or source_path.is_absolute()
                or not source_path.parts
                or ".." in source_path.parts
            ):
                raise NativeLifecycleError(f"bundled local dependency is invalid: {name}")
            source = (engine_root / source_path).resolve()
            try:
                source.relative_to(engine_root)
            except ValueError as error:
                raise NativeLifecycleError(f"bundled local dependency escapes the engine: {name}") from error
            if not (source / "package.json").is_file():
                raise NativeLifecycleError(f"bundled local dependency source is missing: {name}")

            target = engine_root / "node_modules" / name_path
            if (
                target.is_dir()
                and not target.is_symlink()
                and not _is_directory_junction(target)
                and (target / "package.json").is_file()
            ):
                continue
            prepared = target.with_name(target.name + ".nora-prepared")
            _remove_dependency_node(prepared)
            prepared.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(source, prepared, symlinks=False)
            _remove_dependency_node(target)
            os.replace(prepared, target)
            repaired.append(name)
        return repaired

    def verify_source(self):
        required = (
            self.engine_root / "server.js",
            self.engine_root / "default/config.yaml",
            self.engine_root / "package.json",
            self.engine_root / "package-lock.json",
            self.engine_root / "public/index.html",
        )
        missing = [str(path) for path in required if not path.exists()]
        if missing:
            raise NativeLifecycleError("bundled native source is incomplete: " + ", ".join(missing))
        try:
            package = json.loads((self.engine_root / "package.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise NativeLifecycleError(f"cannot read bundled engine package: {error}")
        metadata = self.source_metadata()
        if str(package.get("version") or "") != str(metadata.get("version") or ""):
            raise NativeLifecycleError("bundled engine package version does not match its metadata")
        source_markers = (
            ("public/index.html", 'class="no-blur nora-product"'),
            ("src/server-main.js", "computeBrowserAssetManifest"),
            ("src/workspace.js", "function createExtensionsRouteHandler"),
            ("src/middleware/webpack-serve.js", "Nora pinned build output v4"),
        )
        for relative, marker in source_markers:
            try:
                source = (self.engine_root / relative).read_text(encoding="utf-8")
            except OSError as error:
                raise NativeLifecycleError(f"cannot read bundled Nora engine source {relative}: {error}")
            if marker not in source:
                raise NativeLifecycleError(f"bundled Nora engine source is missing integration marker: {relative}")
        return {
            "ok": True,
            "commit": self.contract.commit,
            "version": metadata["version"],
            "path": str(self.engine_root),
            "source": "bundled",
            "lock_sha256": self.lock_digest(),
        }

    def dependencies_ready(self, node_major=None):
        try:
            required = self.dependency_manifests()
        except NativeLifecycleError:
            return False
        if not all(path.is_file() for path in required):
            return False
        try:
            marker = json.loads(self.dependencies_marker.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        return (
            marker.get("schema") == 1
            and marker.get("lock_sha256") == self.lock_digest()
            and int(marker.get("node_major") or 0) == int(node_major or self.node_major())
        )

    def verify_install(self):
        report = self.verify_source()
        try:
            node_major = self.node_major()
        except (OSError, subprocess.SubprocessError) as error:
            raise NativeLifecycleError(f"cannot verify Node.js: {error}")
        if node_major < self.contract.node_min_major:
            raise NativeLifecycleError(
                f"Node.js {self.contract.node_min_major}+ is required; found {node_major}"
            )
        if not self.dependencies_ready(node_major):
            raise NativeLifecycleError("bundled SillyTavern dependencies are not prepared")
        return {**report, "node_major": node_major, "dependencies": "ready"}

    def install(self, *, allow_dependency_install=False, journal=None, prepare_assets=True):
        self.assert_operation()
        if journal is not None: self._install_journal = journal
        report = self.verify_source()
        try:
            node_major = self.node_major()
        except (OSError, subprocess.SubprocessError) as error:
            raise NativeLifecycleError(f"cannot verify Node.js: {error}")
        if node_major < self.contract.node_min_major:
            raise NativeLifecycleError(
                f"Node.js {self.contract.node_min_major}+ is required; found {node_major}"
            )
        installed = not self.dependencies_ready(node_major)
        if installed and (not allow_dependency_install or os.environ.get('NORA_OPERATION_DELEGATE_ENDPOINT')):
            raise NativeLifecycleError('运行资源不完整，请使用匹配平台的完整安装包。', code='RESOURCE_INCOMPLETE')
        materialized = self.materialize_local_dependencies()
        if installed:
            try:
                subprocess.run(
                    ["npm", "ci", "--omit=dev", "--no-audit", "--no-fund"],
                    cwd=self.engine_root,
                    check=True,
                )
            except (OSError, subprocess.SubprocessError) as error:
                raise NativeLifecycleError(f"cannot prepare bundled SillyTavern dependencies: {error}")
            materialized.extend(self.materialize_local_dependencies())
            _atomic_text(
                self.dependencies_marker,
                json.dumps({
                    "schema": 1,
                    "lock_sha256": self.lock_digest(),
                    "node_major": node_major,
                    "prepared_at": int(time.time()),
                }, indent=2) + "\n",
            )
        report = self.verify_install()
        if prepare_assets:
            self.sync_assets()
        else:
            # Program updates use the bundles inside the journaled app tree.
            # Leave prior per-user copies and configuration available to rollback.
            extension_source = self.app_root / "native-extensions"
            for name in MANAGED_EXTENSIONS:
                if not (extension_source / name / 'manifest.json').is_file():
                    raise NativeLifecycleError(f"managed Nora extension is missing: {name}")
        return {
            **report,
            "installed": installed,
            "materialized": sorted(set(materialized)),
            "path": str(self.engine_root),
        }

    def sync_assets(self, data_root=None):
        self.assert_operation()
        self.verify_source()
        data_root = Path(data_root or self.native_data_root)
        extension_source = self.app_root / "native-extensions"
        # Source-tree fallback keeps this module directly testable before packaging.
        if not extension_source.is_dir():
            extension_source = self.app_root / "native/extensions"
        if not extension_source.is_dir():
            raise NativeLifecycleError("Nora native extensions are missing")
        extension_target = data_root / "default-user/extensions"
        extension_target.mkdir(parents=True, exist_ok=True)
        journal = getattr(self, '_install_journal', None)
        for name in OBSOLETE_MANAGED_EXTENSIONS:
            self.assert_operation()
            if journal is not None: journal.remove(extension_target / name)
            else: shutil.rmtree(extension_target / name, ignore_errors=True)
        for name in MANAGED_EXTENSIONS:
            self.assert_operation()
            source = extension_source / name
            if not source.is_dir():
                raise NativeLifecycleError(f"managed Nora extension is missing: {name}")
            target = extension_target / name
            if journal is not None: journal.apply(source, target)
            else:
                shutil.rmtree(target, ignore_errors=True)
                shutil.copytree(source, target)
        # Initial installation owns defaults; subsequent starts/updates preserve
        # the operator's settings instead of silently resetting config.yaml.
        if not self.config_path.exists():
            config = render_native_config(
                (self.engine_root / "default/config.yaml").read_text(encoding="utf-8")
            )
            if journal is not None: journal.apply_bytes(self.config_path, config.encode('utf-8'))
            else: _atomic_text(self.config_path, config, mode=0o600)
        elif os.environ.get("TAVERN_VERBOSE_LOGGING") != "1":
            config = self.config_path.read_text(encoding="utf-8")
            production_config = render_production_logging_config(config)
            if production_config != config:
                if journal is not None: journal.apply_bytes(self.config_path, production_config.encode('utf-8'))
                else: _atomic_text(self.config_path, production_config, mode=0o600)
        return {
            "extensions": list(MANAGED_EXTENSIONS),
            "engine": str(self.engine_root),
            "source_mode": "bundled",
            "config": str(self.config_path),
        }

    def run_dir(self, run_id):
        if not RUN_ID_RE.fullmatch(run_id):
            raise NativeLifecycleError("invalid run id")
        return self.runtime_state / "runs" / run_id

    def spawn(self, command, env, log_path):
        log_path = prepare_runtime_log(log_path)
        log = open(log_path, "ab", buffering=0)
        reader = None
        try:
            # Keep an independent read handle to this exact launch's log file.
            # Reading must never move the child's stdout file position.
            try:
                entry = log_path.lstat()
                if (stat.S_ISREG(entry.st_mode)
                        and not getattr(entry, 'st_file_attributes', 0) & 0x400):
                    reader = open(log_path, 'rb', buffering=0)
                    saved = os.fstat(reader.fileno())
                    written = os.fstat(log.fileno())
                    if saved.st_ino <= 0 or (saved.st_dev, saved.st_ino) != (written.st_dev, written.st_ino):
                        reader.close(); reader = None
            except OSError:
                if reader is not None: reader.close()
                reader = None
            offset = written.st_size if reader else 0
            child = subprocess.Popen(
                command,
                cwd=self.engine_root,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            child._nora_startup_log = (reader, offset, (saved.st_dev, saved.st_ino)) if reader else None
            reader = None  # The start transaction now owns the read handle.
            return child
        finally:
            if reader is not None: reader.close()
            log.close()

    def close_startup_log(self, child):
        cursor = getattr(child, '_nora_startup_log', None)
        if isinstance(cursor, tuple) and len(cursor) == 3:
            try: cursor[0].close()
            except OSError: pass
            child._nora_startup_log = None

    def startup_failure(self, error, child):
        observed = child is not None
        try:
            status = child.poll() if child is not None else None
            if status is not None and type(status) is not int:
                status = None; observed = False
        except (AttributeError, OSError):
            status = None
            observed = False
        state = (f'started Tavern process exited with status {status}' if status is not None
                 else 'started Tavern process was still running' if observed
                 else 'Tavern exit status is unavailable')
        failure = NativeLifecycleError(f'{error}; {state}',
            code='TAVERN_PROCESS_EXITED' if status is not None else getattr(error, 'code', None))
        failure.secondary_errors = []
        context = {'stage': 'native_start', 'loopback': True}
        if type(getattr(child, 'pid', None)) is int: context['pid'] = child.pid
        if type(status) is int: context['exitCode'] = status
        context.update(getattr(child, '_nora_startup_context', {}))
        missing = []
        truncated = False
        cursor = getattr(child, '_nora_startup_log', None)
        if isinstance(cursor, tuple) and len(cursor) == 3:
            reader, offset, identity = cursor
            try:
                current = os.fstat(reader.fileno())
                if (current.st_dev, current.st_ino) == identity and current.st_size > offset:
                    truncated = current.st_size - offset > MAX_STARTUP_EVIDENCE_BYTES
                    reader.seek(max(offset, current.st_size - MAX_STARTUP_EVIDENCE_BYTES))
                    output = reader.read(MAX_STARTUP_EVIDENCE_BYTES).decode('utf-8', errors='replace')
                    codes, frames, header = set(), [], None
                    for line in output.splitlines():
                        candidate = re.match(r'^\s*(TypeError|RangeError|SyntaxError|ReferenceError|URIError|EvalError|AggregateError|Error)(?:\s*\[([A-Z_0-9]+)\])?:\s*(.*)$', line)
                        if candidate: header = candidate.groups()
                        match = re.match(r'\s*(?:\w*Error\s*\[([A-Z_]+)\]|code:\s*[\'"]([A-Z_]+)[\'"])', line)
                        if match:
                            code = next((value for value in match.groups() if value), None)
                            if code in NODE_STARTUP_ERROR_CODES: codes.add(code)
                        if re.match(r'\s*at\s', line):
                            candidate = line.strip()[3:].rsplit('(', 1)[-1]
                            location = re.fullmatch(r'(.+\.(?:js|cjs|mjs)):(\d+)(?::\d+)?\)?', candidate)
                            if location:
                                source = Path(location[1].removeprefix('file://'))
                                if source.resolve().is_relative_to(self.engine_root.resolve()):
                                    frames.append(traceback.FrameSummary(source.name, int(location[2]), 'node', lookup_line=False))
                                elif 'non_project_frames_omitted' not in missing: missing.append('non_project_frames_omitted')
                    if len(frames) > 12: truncated = True
                    message = 'Node startup program evidence: ' + ', '.join(sorted(codes)) if codes else None
                    if header and not codes:
                        name, _code, original = header
                        # Error text may echo arbitrary config or response values.
                        # Preserve reviewed engine summaries, never quoted data.
                        match = re.match(r'^Cannot read properties of (undefined|null)\b', original)
                        if name == 'TypeError' and match:
                            message = 'Cannot read properties of ' + match[1] + ' (property omitted).'
                        elif name == 'RangeError' and original == 'Maximum call stack size exceeded':
                            message = original
                        elif name == 'SyntaxError': message = 'Node JavaScript syntax validation failed.'
                        else:
                            message = f'Node program failed ({name}).'
                            missing.append('program_message_unreviewed')
                    if not message:
                        message = 'Node startup output has no recognized program error code'
                        missing.append('program_error_missing')
                    detail = RuntimeError(message)
                    if header: detail._diagnostic_name = header[0]
                    detail._bridge_diagnostic_stack = frames[-12:]
                    detail._diagnostic_context = context
                    detail._diagnostic_missing = missing
                    detail._diagnostic_truncated = truncated
                    failure.secondary_errors.append(detail)
                else: missing.append('launch_log_empty_or_changed')
            except (OSError, ValueError):
                missing.append('launch_log_unavailable')
        else: missing.append('launch_log_unavailable')
        failure._diagnostic_context = context
        failure._diagnostic_missing = missing
        failure._diagnostic_truncated = truncated
        return failure

    def wait_for_process_identity(self, processes, pid, script, *, child=None, timeout=5):
        """Wait for a newly spawned process to finish exec() into Tavern.

        Popen returns as soon as the child is forked. On a loaded host, /proc can
        therefore still describe the short-lived launcher when the first
        identity check runs. A bounded wait distinguishes that normal exec race
        from a child that really exited or never became the reviewed runtime.
        """
        deadline = time.monotonic() + timeout
        while True:
            process = processes.process_record(pid, script)
            if process:
                return process
            if child is not None:
                return_code = child.poll()
                if return_code is not None:
                    raise NativeLifecycleError(
                        f'Started Tavern process exited with status {return_code} '
                        'before identity verification'
                    )
            if time.monotonic() >= deadline:
                raise NativeLifecycleError(
                    'Started Tavern process did not establish the expected identity in time'
                )
            time.sleep(0.05)

    def cleanup_unverified_start(self, child=None, service=None):
        """Undo only the process started by the current failed start attempt."""
        if service is not None:
            service.stop()
            return
        if child is None:
            return
        self._children.pop(child.pid, None)
        if child.poll() is not None:
            return
        child.terminate()
        try:
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=3)

    def operations_module(self, name):
        folder = 'installer' if name in ('operation_control','operation_cli') else 'updater'
        source = Path(__file__).resolve().parents[1] / 'ops' / folder / (name + '.py')
        if not source.is_file():
            source = self.app_root.parent / 'tavern-ops' / folder / (name + '.py')
        # Updates replace the installed files at the same paths. A new runtime
        # must use its own readers while the updater keeps its existing lock.
        per_runtime = name in ('runtime_process', 'service_manager')
        existing = None if per_runtime else sys.modules.get(name)
        if existing and (name == 'runtime_lock' or Path(existing.__file__).resolve() == source.resolve()):
            return existing
        key = 'tavern_operations_' + name + '_' + hashlib.sha256(str(source).encode()).hexdigest()[:12]
        modules = self._runtime_modules if per_runtime else sys.modules
        if key not in modules:
            spec = importlib.util.spec_from_file_location(key, source)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            modules[key] = module
            if not per_runtime:
                sys.modules.setdefault(name, module)
        return modules[key]

    def assert_operation(self):
        if getattr(sys, '_nora_operation_delegate', None) is not None or os.environ.get('NORA_OPERATION_DELEGATE_ENDPOINT'):
            self.operations_module('operation_control').require_operation().assert_active()

    @contextmanager
    def cli_operation(self, args):
        """Share the instance writer with updates; never downgrade a lost guard."""
        cli = self.operations_module('operation_cli')
        guarded = (getattr(sys, '_nora_operation_delegate', None) is not None
                   or any(name.startswith('NORA_OPERATION_') for name in os.environ))
        if guarded:
            cli.ensure_operation('native', nora_home=os.environ.get('NORA_TAVERN_HOME'))
            yield
            return
        home = Path(os.environ.get('HERMES_HOME') or Path.home() / '.hermes').resolve()
        paths = self.operations_module('bootstrap')
        binding = paths.instance_paths(home)
        if (not binding or binding['desktopManaged'] or args.command not in ('start', 'stop', 'restart')
                or (Path(binding['noraHome']) / 'installer/launcher-control.json').exists()):
            # Desktop/internal maintenance continues to require its real owner.
            cli.ensure_operation('native', nora_home=os.environ.get('NORA_TAVERN_HOME'))
            yield
            return
        expected = {'installRoot': self.data_root, 'appRoot': self.app_root, 'stateRoot': self.state_root}
        requested_port = getattr(args, 'port', None)
        if (any(Path(binding[name]).resolve() != value for name, value in expected.items())
                or Path(__file__).resolve() != self.app_root / 'native_lifecycle.py'
                or args.run_id != 'production' or getattr(args, 'native_data_root', None) is not None
                or requested_port is not None and requested_port != binding['port']
                or os.environ.get('NORA_TAVERN_HOME') and
                   Path(os.environ['NORA_TAVERN_HOME']).resolve() != Path(binding['noraHome']).resolve()):
            raise NativeLifecycleError('启停目标与当前实例绑定不一致，未修改文件或进程。', code='CONDITIONS_CHANGED')
        owner = Path(binding['noraHome']).resolve()
        file = owner / 'installer/operations/.writer.lock'
        journal = self.data_root / 'tavern-updates/transaction.json'
        for target in (file, journal):
            if any(part.is_symlink() for part in (target, *target.parents)):
                raise NativeLifecycleError('维护路径包含链接，未执行启停。', code='CONDITIONS_CHANGED')
        locks = self.operations_module('runtime_lock')
        with locks.installation_lock(file.parent, file.name, blocking=False, descriptor=True) as lease:
            if not lease:
                raise NativeLifecycleError('当前实例正在维护，请结束后重试启停。', code='OPERATION_BUSY')
            opened, current = os.fstat(lease.fileno()), file.stat()
            if ((opened.st_dev, opened.st_ino) != (current.st_dev, current.st_ino)
                    or paths.instance_paths(home) != binding):
                raise NativeLifecycleError('实例或维护锁已变化，未执行启停。', code='CONDITIONS_CHANGED')
            if journal.exists():
                # Completed history is not a user-data checksum requirement.
                # Unfinished program writes still need the updater's recovery.
                try:
                    if journal.stat().st_size > 64 * 1024 * 1024:
                        raise ValueError('oversized maintenance record')
                    record = json.loads(journal.read_text(encoding='utf-8'))
                except (OSError, ValueError):
                    raise NativeLifecycleError('无法读取程序维护记录，请保留日志并恢复原任务。', code='RECOVERY_REQUIRED') from None
                if not isinstance(record, dict) or record.get('status') not in ('committed', 'restored'):
                    plan = record.get('recoveryPlan', {}) if isinstance(record, dict) else {}
                    targets = plan.get('targets') if isinstance(plan, dict) else None
                    # Inspect only this instance's program-swap intent. Story
                    # data/backups and personal metadata are not start criteria.
                    if (not isinstance(plan, dict) or plan.get('schema') != 1 or plan.get('hermesHome') != str(home)
                            or plan.get('installRoot') != str(self.data_root) or not isinstance(targets, list)
                            or not targets or any(not isinstance(target, dict)
                                or target.get('phase') not in ('pending', 'restored') for target in targets)):
                        raise NativeLifecycleError('存在尚未恢复的程序维护，请先恢复原任务。', code='RECOVERY_REQUIRED')
            if args.command == 'stop' and requested_port is None:
                args.port = binding['port']
            yield

    def service_module(self):
        return self.operations_module('service_manager')

    def process_module(self):
        return self.operations_module('runtime_process')

    def managed_service(self):
        # Standalone/local runtimes need no dependency on installed operations.
        try:
            args = Path('/proc/1/cmdline').read_bytes().split(b'\0')
        except FileNotFoundError:
            return None
        if Path(os.fsdecode(args[0])).name != 'supervisord':
            return None
        return self.service_module().ManagedService.discover(self.data_root, self.app_root)

    def node_command(self, port, native_data):
        return [self.node_executable(), 'server.js', '--configPath', str(self.config_path), '--port', str(port),
                '--dataRoot', str(native_data), '--listen', 'false', '--whitelist', 'false']

    def command_matches(self, process, expected, *, check_node=True):
        """Only normalize the executable, cwd and the known server entry path."""
        if not isinstance(process, dict):
            return False
        actual = process.get('argv') or []
        if (not isinstance(actual, list) or not all(isinstance(value, str) for value in actual)
                or not isinstance(process.get('cwd'), str)
                or len(actual) < 2 or len(expected) < 2 or actual[2:] != expected[2:]
                or Path(process.get('cwd') or '').resolve() != self.engine_root.resolve()):
            return False
        script = Path(actual[1])
        if not script.is_absolute():
            script = self.engine_root / script
        if script.resolve() != (self.engine_root / 'server.js').resolve():
            return False
        return not check_node or Path(actual[0]).resolve() == Path(expected[0]).resolve()

    def recover_local_ownership(self, run_id, port, native_data):
        """Refresh historical ownership only inside an explicit locked start."""
        run_dir = self.run_dir(run_id)
        path = run_dir / 'run.json'
        original = path.read_bytes()
        metadata = json.loads(original)
        processes = self.process_module()
        expected = self.node_command(port, native_data)
        saved = metadata.get('process')
        refused = '无法安全接管正在运行的酒馆：进程、配置或端口归属尚未确认，请保留日志。'
        if (metadata.get('schema') != 1 or metadata.get('run_id') != run_id
                or metadata.get('port') != port or metadata.get('data_root') != str(native_data)
                or not isinstance(saved, dict)
                or not self.command_matches(saved, expected, check_node=False)):
            raise NativeLifecycleError(refused, code='TAVERN_OWNERSHIP')
        # A historical receipt can describe the previous engine release. Check
        # the active source descriptor against today's authoritative contract.
        self.source_metadata()
        script = self.engine_root / 'server.js'
        found = processes.find_processes(script, strict=True, executable=expected[0])
        if len(found) != 1 or not self.command_matches(found[0], expected):
            raise NativeLifecycleError(refused, code='TAVERN_OWNERSHIP')
        try:
            process = processes.verify_owned_listener(found[0], script, port)
            health = self.health(port)
            if not health.get('ok'):
                raise NativeLifecycleError(refused, code='TAVERN_UNHEALTHY')
            confirmed = processes.verify_owned_listener(process, script, port)
        except (OSError, RuntimeError) as error:
            raise NativeLifecycleError(refused, code=getattr(error, 'code', None) or 'TAVERN_OWNERSHIP') from error
        found = processes.find_processes(script, strict=True, executable=expected[0])
        if (confirmed != process or len(found) != 1 or found[0]['pid'] != process['pid']
                or not processes.same_runtime(found[0], process)
                or path.read_bytes() != original):
            raise NativeLifecycleError(refused, code='TAVERN_OWNERSHIP')
        # Preserve the exact old receipt before updating either discovery hint.
        backup = path.with_name(f'run.json.before-recovery-{time.time_ns()}.bak')
        with backup.open('xb') as output:
            os.chmod(backup, 0o600)
            output.write(original)
        metadata.update(native_pid=process['pid'], process=process,
                        started_at=int(process['created_at']), contract_commit=self.contract.commit,
                        ownership_recovered_at=int(time.time()))
        _atomic_text(path, json.dumps(metadata, indent=2) + '\n')
        _atomic_text(run_dir / 'native.pid', str(process['pid']) + '\n')
        return {**metadata, 'already_running': True, 'ownership_recovered': True, 'health': health}

    def start(self, run_id="production", port=8799, data_root=None, *, assets_prepared=False):
        with self.operations_module('runtime_lock').installation_lock(self.data_root):
            return self._start(run_id, port, data_root, assets_prepared=assets_prepared)

    def _start(self, run_id, port, data_root, *, assets_prepared):
        # Installation/update owns source acceptance, dependency preparation and
        # extension delivery. Normal start must not undo local edits or run npm.
        # Keep assets_prepared for callers from older update bundles.
        if not (self.engine_root / 'server.js').is_file():
            raise NativeLifecycleError('Tavern startup entry is missing: server.js')
        if not self.config_path.is_file():
            raise NativeLifecycleError(f'Tavern configuration is missing: {self.config_path}')
        native_data = Path(data_root or self.native_data_root)
        run_dir = self.run_dir(run_id)
        run_dir.mkdir(parents=True, exist_ok=True)
        service = self.managed_service() if run_id == 'production' else None
        if service and data_root is not None and Path(data_root).resolve() != self.native_data_root:
            raise NativeLifecycleError('Managed service cannot use a different data root')
        if service and service.descriptor['command'] != shlex.join(self.node_command(port, native_data)):
            raise NativeLifecycleError('Managed start command differs; migrate it through the updater first')
        try:
            native_pid = None if service else self._read_pid(run_dir / "native.pid", port=port)
        except NativeOwnershipError:
            return self.recover_local_ownership(run_id, port, native_data)
        processes = self.process_module()
        script = self.engine_root / 'server.js'
        if native_pid:
            process = processes.process_record(native_pid, script)
            expected = self.node_command(port, native_data)
            if not self.command_matches(process, expected):
                raise NativeLifecycleError('Running Tavern configuration differs; stop the reviewed instance explicitly', code='TAVERN_OWNERSHIP')
            identity = processes.require_listener(process, script, port)
            current = self.health(port)
            if current["ok"]:
                processes.require_listener(identity, script, port)
                return {
                    "schema": 1,
                    "run_id": run_id,
                    "port": port,
                    "data_root": str(native_data),
                    "native_pid": native_pid,
                    "already_running": True,
                    "health": current,
                }
        if native_pid:
            raise NativeLifecycleError('Existing Tavern is unhealthy; explicit recovery is required', code='TAVERN_UNHEALTHY')
        if not service and processes.port_open(port):
            raise NativeLifecycleError('Tavern port is occupied; no process was started', code='TAVERN_PORT_OCCUPIED')
        env = os.environ.copy()
        # The descriptor is for short-lived launchers, not the running server.
        env.pop('TAVERN_MAINTENANCE_FD', None)
        env.setdefault(
            "TAVERN_PERSONALITY_FILE",
            str(Path(env.get("HERMES_HOME") or Path.home() / ".hermes") / "SOUL.md"),
        )
        pid_file = run_dir / 'native.pid'
        try:
            with pid_file.open('rb') as previous:
                previous_hint = previous.read(), stat.S_IMODE(os.fstat(previous.fileno()).st_mode)
        except FileNotFoundError:
            previous_hint = None
        child = None
        starting_service = False
        identity_verified = False
        try:
            self.assert_operation()
            if service:
                starting_service = not service.pid()
                native_pid = service.start()
            else:
                child = self.spawn(self.node_command(port, native_data), env, run_dir / 'native.log')
                child._nora_startup_context = {'port': port}
                native_pid = child.pid
                self._children[native_pid] = child
            process = self.wait_for_process_identity(
                processes,
                native_pid,
                script,
                child=child,
            )
            if not self.command_matches(process, self.node_command(port, native_data)):
                raise NativeOwnershipError('Started Tavern process configuration differs from this installation')
            process = processes.verify_owned_process(process, script)
            identity_verified = True
        except Exception as error:
            failure = self.startup_failure(error, child)
            try:
                self.cleanup_unverified_start(child=child, service=service if starting_service else None)
            except Exception as cleanup_error:
                failure.secondary_errors.append(cleanup_error)
            raise failure from error
        finally:
            if not identity_verified:
                self.close_startup_log(child)
        try:
            metadata = {
                "schema": 1,
                "run_id": run_id,
                "port": port,
                "data_root": str(native_data),
                "native_pid": native_pid,
                "started_at": int(time.time()),
                "contract_commit": self.contract.commit,
                "process": process,
            }
            hint_published = False
            try:
                _atomic_text(pid_file, str(native_pid) + "\n")
                hint_published = True
                _atomic_text(run_dir / 'run.json', json.dumps(metadata, indent=2) + "\n")
            except OSError as error:
                try:
                    if child is not None:
                        if child.poll() is None:
                            processes.stop_process(process, script)
                        child.wait(timeout=3)
                        self._children.pop(native_pid, None)
                    elif starting_service and service.pid():
                        processes.stop_process(process, script, stop=service.stop)
                        if service.pid():
                            raise NativeOwnershipError('New Tavern managed process has not stopped')
                    if hint_published:
                        self.restore_start_hint(pid_file, native_pid, previous_hint)
                except Exception as cleanup_error:
                    error.secondary_errors = [cleanup_error]
                raise
            try:
                health = self.wait_for_health(port, child=child)
                processes.require_listener(process, script, port)
            except Exception as error:
                # _start is always called while its owner already holds the
                # lifecycle lock. Cleanup must stay inside that transaction.
                failure = self.startup_failure(error, child)
                try:
                    self._stop_run(run_id)
                except Exception as cleanup_error:
                    failure.secondary_errors.append(cleanup_error)
                raise failure from error
            return {**metadata, "health": health}
        finally:
            self.close_startup_log(child)

    def restore_start_hint(self, path, pid, previous):
        if path.read_text(encoding='utf-8') != f'{pid}\n':
            raise NativeOwnershipError('Tavern PID hint changed during start cleanup')
        if previous is None:
            path.unlink()
            return
        content, mode = previous
        temporary = path.with_name(path.name + '.tmp')
        temporary.write_bytes(content)
        temporary.chmod(mode)
        temporary.replace(path)

    def request_json(self, url):
        request = urllib.request.Request(url, headers={"Accept": "application/json"})
        # Tavern health is local. System proxies must not redirect the check
        # or turn a healthy listener into a proxy connection failure.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request, timeout=3) as response:
            if response.status != 200:
                raise NativeLifecycleError(f"unexpected health status: {response.status}")
            return json.loads(response.read(1024 * 1024).decode("utf-8"))

    def health(self, port=8799):
        try:
            value = self.request_json(f"http://127.0.0.1:{port}/csrf-token")
            valid = bool(value.get("token"))
            return {
                "ok": valid,
                "checks": {"native": valid},
                "details": {"native": value},
            }
        except Exception as error:
            return {
                "ok": False,
                "checks": {"native": False},
                "details": {"native": {"error": str(error)}},
            }

    def wait_for_health(self, port, timeout=120, *, child=None):
        # First launch can be delayed by local file inspection or slow storage.
        # Keep one bounded readiness window for install, update and normal start.
        started = time.monotonic()
        deadline = started + timeout
        last = None
        child_state = 'unobserved'
        while (now := time.monotonic()) < deadline:
            if child is not None:
                status = child.poll()
                if type(status) is int:
                    raise NativeLifecycleError(f'Started Tavern process exited with status {status} before health verification',
                                               code='TAVERN_PROCESS_EXITED')
                child_state = 'running' if status is None else 'unobserved'
            last = self.health(port)
            if last["ok"]:
                return last
            time.sleep(1)
        raise NativeLifecycleError(
            f"native health check timed out after {now - started:.1f}s "
            f"(limit={timeout:g}s; child={child_state}): {last}",
            code='TAVERN_START_TIMEOUT')

    def _run_metadata(self, run_id, port=None):
        file = self.run_dir(run_id) / 'run.json'
        try:
            metadata = json.loads(file.read_text(encoding='utf-8'))
        except FileNotFoundError:
            metadata = {}
        if not isinstance(metadata, dict):
            raise NativeOwnershipError('Tavern run metadata is invalid')
        recorded_port = metadata.get('port')
        selected_port = port if port is not None else recorded_port
        if selected_port is None:
            selected_port = 18801 if run_id == 'canary' else 8799
        if (type(selected_port) is not int or not 1 <= selected_port <= 65535
                or metadata.get('run_id', run_id) != run_id):
            raise NativeOwnershipError('Tavern run metadata differs from the selected instance')
        return metadata, selected_port

    def _process_candidates(self, processes, script, run_id, port, hint=None):
        found = processes.find_processes(script, strict=True, hint=hint,
                                         executable=os.environ.get('TAVERN_NODE_EXECUTABLE'))
        # The built-in canary can share the engine script with production.
        # Exclude only another explicitly recorded, disjoint, owned run.
        if not found or run_id not in ('canary', 'production'):
            return found
        other = 'production' if run_id == 'canary' else 'canary'
        try:
            metadata, other_port = self._run_metadata(other)
        except (OSError, ValueError, RuntimeError):
            return found
        other_data = self.state_root / 'native-canary' if other == 'canary' else self.native_data_root
        saved = metadata.get('process')
        if other_port == port or metadata.get('data_root') != str(other_data) or not isinstance(saved, dict):
            return found
        matched = [process for process in found if processes.same_runtime(process, saved)]
        if len(matched) != 1:
            return found
        try:
            self._verify_runtime_process(processes, matched[0], script, metadata, other_port, other)
        except (OSError, ValueError, RuntimeError):
            return found
        return [process for process in found if process is not matched[0]]

    def _read_pid(self, path, *, port):
        try:
            hint = int(path.read_text(encoding='utf-8').strip())
        except (FileNotFoundError, ValueError):
            hint = None
        processes = self.process_module()
        script = self.engine_root / 'server.js'
        candidates = self._process_candidates(processes, script, path.parent.name, port, hint)
        if not candidates:
            return None
        metadata_path = path.parent / 'run.json'
        if len(candidates) != 1 or not metadata_path.is_file():
            raise NativeOwnershipError('Live Tavern process lacks unambiguous run ownership; review before changing it')
        process = candidates[0]
        metadata = json.loads(metadata_path.read_text())
        saved = metadata.get('process')
        if saved and not processes.same_runtime(process, saved):
            raise NativeOwnershipError('Tavern runtime ownership differs from the saved configuration')
        return process['pid']

    def _verify_runtime_process(self, processes, process, script, metadata, port, run_id):
        native_data = Path(metadata.get('data_root') or self.native_data_root)
        if run_id == 'production' and native_data.resolve() != self.native_data_root.resolve():
            raise NativeOwnershipError('Tavern process data root differs from this installation')
        if not self.command_matches(process, self.node_command(port, native_data)):
            raise NativeOwnershipError('Tavern process configuration differs from the selected runtime')
        return processes.verify_owned_process(process, script)

    def stop_run(self, run_id="production", *, port=None):
        with self.operations_module('runtime_lock').installation_lock(self.data_root):
            return self._stop_run(run_id, port=port)

    def _stop_run(self, run_id, *, port=None):
        self.assert_operation()
        run_dir = self.run_dir(run_id)
        processes = self.process_module()
        service = self.managed_service() if run_id == 'production' else None
        pid_path = run_dir / 'native.pid'
        metadata, port = self._run_metadata(run_id, port)
        pid = service.pid() if service else self._read_pid(pid_path, port=port)
        script = self.engine_root / 'server.js'
        result = {'ok': True, 'offline': True, 'run_id': run_id, 'stopped': []}
        if pid:
            process = processes.process_record(pid, script)
            evidence = self._verify_runtime_process(processes, process, script, metadata, port, run_id)
            result['evidence'] = processes.stop_process(evidence, script, stop=service.stop if service else None)
            child = self._children.pop(pid, None)
            if child:
                child.wait(timeout=3)
            result['stopped'] = ['native']
        if ((service and service.pid()) or self._process_candidates(processes, script, run_id, port)
                or processes.port_open(port)):
            raise NativeOwnershipError('Tavern process or listener is still present; stop is unconfirmed')
        pid_path.unlink(missing_ok=True)
        return result

    def status(self, run_id="production", *, port=None):
        metadata = {'run_id': run_id}
        process_running = None
        try:
            metadata, port = self._run_metadata(run_id, port)
            metadata = {'run_id': run_id, **metadata, 'port': port}
            service = self.managed_service() if run_id == 'production' else None
            pid = service.pid() if service else self._read_pid(self.run_dir(run_id) / 'native.pid', port=port)
            processes = self.process_module()
            script = self.engine_root / 'server.js'
            if service:
                metadata['manager'] = service.name
            if pid:
                process = processes.process_record(pid, script)
                evidence = self._verify_runtime_process(processes, process, script, metadata, port, run_id)
                process_running = True
                metadata['native_pid'] = pid
                processes.require_listener(evidence, script, port)
                health = self.health(port)
                if health['ok']:
                    process_running = None
                    processes.require_listener(evidence, script, port)
                    process_running = True
            else:
                if self._process_candidates(processes, script, run_id, port) or processes.port_open(port):
                    raise NativeOwnershipError('Tavern listener or process ownership could not be confirmed')
                process_running = False
                metadata['native_pid'] = None
                health = {'ok': False, 'checks': {}}
            return {**metadata, 'processes': {'native': process_running}, 'process_running': process_running, 'health': health}
        except (ValueError, TypeError, OSError, RuntimeError) as error:
            return {**metadata, 'processes': {'native': process_running is True}, 'process_running': process_running,
                    'health': {'ok': False, 'checks': {}}, 'inspection_error': str(error),
                    'inspection_error_code': getattr(error, 'code', None)}

    def write_ready_marker(self, health):
        if not isinstance(health, dict) or not health.get("ok"):
            raise NativeLifecycleError("cannot mark an unhealthy runtime ready")
        report = {
            "schema": 1,
            "contract_commit": self.contract.commit,
            "verified_at": int(time.time()),
            "health": health,
        }
        _atomic_text(self.ready_marker, json.dumps(report, indent=2) + "\n")
        return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("install")
    for command in ("start", "restart", "status"):
        child = subparsers.add_parser(command)
        child.add_argument("--run-id", default="production")
        child.add_argument("--port", type=int, default=None if command == "status" else 8799)
        child.add_argument("--native-data-root")
    stop = subparsers.add_parser("stop")
    stop.add_argument("--run-id", default="production")
    stop.add_argument("--port", type=int)
    sync = subparsers.add_parser("sync")
    sync.add_argument("--native-data-root")
    subparsers.add_parser("prepare")
    args = parser.parse_args(argv)
    runtime = NativeRuntime.from_environment()
    if args.command == 'status':
        print(json.dumps(runtime.status(args.run_id, port=args.port), ensure_ascii=False, indent=2))
        return
    with runtime.cli_operation(args):
        with runtime.operations_module('runtime_lock').installation_lock(runtime.data_root):
            result = execute(runtime, args)
    print(json.dumps(result, ensure_ascii=False, indent=2))


def execute(runtime, args):
    """Execute a CLI command while ``main`` owns the lifecycle lock."""
    if args.command == 'restart':
        runtime._stop_run(args.run_id)
        return runtime._start(
            args.run_id,
            args.port,
            args.native_data_root,
            assets_prepared=False,
        )
    if args.command == "install":
        result = runtime.install()
    elif args.command == "start":
        result = runtime._start(
            args.run_id,
            args.port,
            args.native_data_root,
            assets_prepared=False,
        )
    elif args.command == "stop":
        result = (runtime._stop_run(args.run_id) if args.port is None else
                  runtime._stop_run(args.run_id, port=args.port))
    elif args.command == "sync":
        result = runtime.sync_assets(args.native_data_root)
    else:
        runtime.install()
        canary_data = runtime.state_root / "native-canary"
        runtime.sync_assets(canary_data)
        result = runtime._start("canary", 18801, canary_data, assets_prepared=False)
        try:
            result = runtime.write_ready_marker(result["health"])
        finally:
            runtime._stop_run("canary")
    return result


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Keep the legacy scalar error below even if optional diagnostics are
        # unavailable in an older or partially restored operations tree.
        try:
            here = Path(__file__).resolve().parent
            candidates = (here.parent / 'deployment/shared/error_diagnostics.py',
                          here.parent / 'ops/installer/error_diagnostics.py',
                          here.parent / 'tavern-ops/installer/error_diagnostics.py')
            source = next(path for path in candidates if path.is_file())
            spec = importlib.util.spec_from_file_location('native_error_diagnostics', source)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            detail = module.exception_diagnostic(error, project_root=here)
            print(json.dumps({'event': 'diagnostic', 'component': 'native', 'error': detail},
                             ensure_ascii=False), file=sys.stderr, flush=True)
        except Exception:
            pass  # Diagnostic availability must never replace the startup error.
        print(json.dumps({"ok": False, "error": str(error), "code": getattr(error, 'code', None)}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
