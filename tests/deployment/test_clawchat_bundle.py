"""Deployment consumer regressions grouped by domain; native isolation remains separate."""


# test_clawchat_bundle.py
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import sys
import types
import unittest
from unittest.mock import patch

from ops.installer import launcher_bridge

SPEC = importlib.util.spec_from_file_location(
    'clawchat_bundle_check', Path(__file__).parents[1] / 'installer/clawchat-bundle-check.py')
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


class ClawchatBundleTests(unittest.TestCase):
    def _run_probe_with_isolated_components(self, failure_step=None):
        """Exercise the real probe ordering without loading Hermes or running binaries."""
        class Progress(io.StringIO):
            flushes = 0

            def flush(self):
                self.flushes += 1
                super().flush()

        def check_step(step):
            if step == failure_step:
                raise RuntimeError('synthetic probe interruption')

        async def wait_ready():
            check_step('liveware_ready')

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / 'nora-components.json').write_text(json.dumps({
                'liveware': {'path': 'clawchat/liveware/liveware'}, 'files': {}}))
            manager = types.SimpleNamespace(
                discover_and_load=lambda: check_step('plugin_discovery'),
                list_plugins=lambda: [{'name': 'clawchat', 'enabled': True, 'error': None,
                                       'tools': 1, 'hooks': 1, 'version': 'fixture'}])
            modules = {
                'hermes_cli': types.ModuleType('hermes_cli'),
                'hermes_cli.plugins_cmd': types.SimpleNamespace(
                    cmd_enable=lambda *args, **kwargs: check_step('plugin_enable')),
                'hermes_cli.plugins': types.SimpleNamespace(get_plugin_manager=lambda: manager),
                'clawchat_gateway': types.ModuleType('clawchat_gateway'),
                'clawchat_gateway.adapter': types.SimpleNamespace(ClawChatAdapter=object),
                'clawchat_gateway.liveware_cli': types.SimpleNamespace(
                    wait_liveware_cli_ready=wait_ready,
                    resolve_liveware_path=lambda: str(home / 'clawchat/liveware/liveware')),
            }
            # Keep the probe's platform branch isolated from the host's real sys module.
            isolated_sys = types.SimpleNamespace(platform='win32', path=[], addaudithook=lambda fn: None)
            stdout, stderr = io.StringIO(), Progress()
            isolated_sys.stderr = stderr
            with patch.dict(sys.modules, modules), patch.object(CHECK, 'sys', isolated_sys), \
                    patch.object(CHECK, 'check_files', side_effect=lambda *args: check_step('components_files')), \
                    patch.object(CHECK, 'check_terminal', side_effect=lambda *args: check_step('windows_terminal')), \
                    patch.object(CHECK.subprocess, 'run', side_effect=lambda *args, **kwargs:
                                 (check_step('liveware_help'), types.SimpleNamespace(returncode=0))[1]), \
                    contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                if failure_step:
                    with self.assertRaisesRegex(RuntimeError, 'synthetic probe interruption'):
                        CHECK.check(home)
                else:
                    CHECK.check(home)
            return stdout.getvalue(), stderr.getvalue(), stderr.flushes, str(home)

    def test_probe_flushes_the_last_fixed_stage_before_an_interrupted_check(self):
        stages = ['components_files', 'liveware_help', 'windows_terminal', 'plugin_enable',
                  'plugin_discovery', 'adapter_import', 'liveware_ready']
        for failed in ['components_files', 'liveware_help', 'windows_terminal',
                       'plugin_discovery', 'liveware_ready']:
            with self.subTest(failed=failed):
                stdout, stderr, flushes, home = self._run_probe_with_isolated_components(failed)
                expected = [f'NORA_BUNDLE_STEP={step}' for step in stages[:stages.index(failed) + 1]]
                self.assertEqual(stderr.splitlines(), expected)
                self.assertEqual(flushes, len(expected))
                self.assertEqual(stdout, '')
                self.assertNotIn(home, stderr)

    def test_probe_progress_does_not_replace_the_final_result_or_disclose_runtime_paths(self):
        stdout, stderr, flushes, home = self._run_probe_with_isolated_components()
        stages = ['components_files', 'liveware_help', 'windows_terminal', 'plugin_enable',
                  'plugin_discovery', 'adapter_import', 'liveware_ready', 'liveware_resolve', 'complete']
        self.assertEqual(stderr.splitlines(), [f'NORA_BUNDLE_STEP={step}' for step in stages])
        self.assertEqual(flushes, len(stages))
        self.assertEqual(json.loads(stdout), {'ok': True, 'clawchat': 'fixture', 'liveware': 'ready',
                                             'tools': 1, 'hooks': 1})
        self.assertNotIn(home, stderr)

    def test_windows_terminal_must_be_sealed_before_backend_is_imported(self):
        for metadata in ({'files': {}}, {'terminal': {'kind': 'git-bash',
                'command': 'hermes-agent/vendor/git/bin/bash.exe'}, 'files': {}}):
            with self.subTest(metadata=metadata), self.assertRaisesRegex(RuntimeError, 'Git Bash'):
                CHECK.check_terminal(Path('/fixture'), metadata)

    def test_windows_gateway_receives_owned_bash_without_overwriting_old_host_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home = root / 'hermes'
            bash = home / 'hermes-agent/vendor/git/bin/bash.exe'
            with patch.object(launcher_bridge, 'os', types.SimpleNamespace(
                    name='nt', pathsep=';', environ={'PATH': '', 'HERMES_GIT_BASH_PATH': 'host-bash'})):
                self.assertEqual(launcher_bridge.env_for(root, home, root / 'tavern')['HERMES_GIT_BASH_PATH'], 'host-bash')
                bash.parent.mkdir(parents=True)
                bash.write_bytes(b'fixture')
                self.assertEqual(launcher_bridge.env_for(root, home, root / 'tavern')['HERMES_GIT_BASH_PATH'], str(bash))

    def test_bundled_liveware_precedes_host_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            env = launcher_bridge.env_for(root, root / 'hermes', root / 'tavern')
            self.assertEqual(env['PATH'].split(__import__('os').pathsep)[0], str(root / 'hermes/clawchat/liveware'))

    def test_missing_plugin_is_actionable_and_never_downloads(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(launcher_bridge, 'run_stream') as run:
            output = io.StringIO()
            with contextlib.redirect_stdout(output), self.assertRaises(SystemExit) as stopped:
                launcher_bridge.require_bundled_clawchat(Path(tmp))
            run.assert_not_called()
            self.assertEqual(stopped.exception.code, 1)
            events = [json.loads(line) for line in output.getvalue().splitlines() if line]
            self.assertEqual([event['event'] for event in events], ['diagnostic', 'error'])
            self.assertEqual(events[0]['component'], 'bridge')
            self.assertEqual(events[0]['error']['name'], 'RuntimeError')
            self.assertIn('新版完整安装包', events[-1]['message'])
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_probe_rejects_missing_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(RuntimeError, 'Missing'):
                CHECK.check_files(Path(tmp), {'files': {'plugins/clawchat/plugin.yaml': 'a'}})

    def test_probe_rejects_modified_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / 'file').write_text('changed')
            with self.assertRaisesRegex(RuntimeError, 'checksum mismatch'):
                CHECK.check_files(Path(tmp), {'files': {'file': 'a'}})

    def test_probe_rejects_path_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(RuntimeError, 'unsafe'):
                CHECK.check_files(Path(tmp), {'files': {'../secret': 'a'}})

    def test_probe_requires_core_files_even_with_empty_inventory(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(RuntimeError, 'required'):
                CHECK.check_files(Path(tmp), {'files': {}, 'liveware': {'path': 'clawchat/liveware/liveware'}})


# test_clawchat_bundle_check.py
import hashlib
import os

REPO = Path(__file__).resolve().parents[2]


def module_path(*candidates):
    for candidate in candidates:
        if candidate.exists():
            return candidate
    raise FileNotFoundError(candidates)


PROBE_PATH = module_path(REPO / "tooling" / "runtime" / "clawchat-bundle-check.py",
                         REPO / "ops" / "installer" / "clawchat-bundle-check.py")
spec = importlib.util.spec_from_file_location("clawchat_bundle_check", PROBE_PATH)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def sha256_of(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class ClawchatBundleCheckTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.home = Path(self.temporary.name)
        self.cache = self.home / "probe-cache.json"

    def tearDown(self):
        self.temporary.cleanup()

    def write_file(self, relative, data=b"fixture"):
        target = self.home / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return target

    def components(self, files, terminal=None):
        value = {"schema": 1, "files": files,
                 "liveware": {"path": "clawchat/liveware/liveware", "sha256": files.get("clawchat/liveware/liveware", "0" * 64)}}
        if terminal:
            value["terminal"] = terminal
        return value

    PLUGIN_CONTENT = {
        "plugins/clawchat/plugin.yaml": b"yaml",
        "plugins/clawchat/__init__.py": b"init",
        "plugins/clawchat/clawchat_cli.py": b"cli",
        "clawchat/liveware/liveware": b"liveware",
    }

    def plugin_files(self):
        return {relative: sha256_of(data) for relative, data in self.PLUGIN_CONTENT.items()}

    def write_plugins(self):
        return {relative: self.write_file(relative, data) for relative, data in self.PLUGIN_CONTENT.items()}

    def test_hashed_files_pass_when_all_match(self):
        files = self.plugin_files()
        self.write_plugins()
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            probe.check_files(self.home, self.components(files))

    def test_hashed_files_reject_corrupt_content(self):
        files = self.plugin_files()
        self.write_plugins()
        (self.home / "clawchat/liveware/liveware").write_bytes(b"tampered")
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
                probe.check_files(self.home, self.components(files))

    def test_hashed_files_reject_missing_file(self):
        files = self.plugin_files()
        self.write_file("plugins/clawchat/plugin.yaml", b"yaml")
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            with self.assertRaisesRegex(RuntimeError, "Missing or unsafe"):
                probe.check_files(self.home, self.components(files))

    def test_resume_cache_skips_unchanged_files(self):
        files = self.plugin_files()
        self.write_plugins()
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            probe.check_files(self.home, self.components(files))
            self.assertTrue(self.cache.is_file(), "probe persists a resume cache")
            with patch.object(probe, "_hash_verified_file", side_effect=AssertionError("re-hash")):
                probe.check_files(self.home, self.components(files))

    def test_resume_cache_invalidates_after_change(self):
        files = self.plugin_files()
        targets = self.write_plugins()
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            probe.check_files(self.home, self.components(files))
            changed = targets["plugins/clawchat/clawchat_cli.py"]
            os.utime(changed, ns=(changed.stat().st_atime_ns + 1, changed.stat().st_mtime_ns + 1))
            calls = []
            with patch.object(probe, "_hash_verified_file", side_effect=lambda file: calls.append(file) or sha256_of(file.read_bytes())):
                probe.check_files(self.home, self.components(files))
            self.assertEqual(len(calls), 1, "only the touched file is re-hashed")

    def test_progress_heartbeats_emit_to_stderr(self):
        files = {f"dir/file-{index}": sha256_of(f"content-{index}".encode()) for index in range(5)}
        for relative, digest in files.items():
            self.write_file(relative, f"content-{relative.removeprefix('dir/file-')}".encode())
        stderr = io.StringIO()
        with patch.object(probe, "_PROGRESS_INTERVAL_FILES", 2), \
                patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}), \
                contextlib.redirect_stderr(stderr):
            probe._check_hashed_files(self.home, files, str(self.cache), {})
        lines = [line for line in stderr.getvalue().splitlines() if line.startswith("NORA_BUNDLE_PROGRESS=")]
        self.assertTrue(lines, "heartbeats are emitted")
        self.assertTrue(lines[-1].endswith("/5"), "final heartbeat reports completion")

    def tree_components(self):
        self.write_plugins()
        self.write_file("hermes-agent/vendor/git/bin/bash.exe", b"bash")
        self.write_file("hermes-agent/vendor/git/usr/bin/msys-2.0.dll", b"dll")
        self.write_file("hermes-agent/vendor/git/share/doc/manual.html", b"doc")
        seal = probe._seal_tree(self.home.resolve(), (self.home / "hermes-agent/vendor/git").resolve())
        terminal = {"kind": "git-bash", "command": "hermes-agent/vendor/git/bin/bash.exe", "tree": seal}
        return None, self.components(self.plugin_files(), terminal=terminal)

    def test_tree_seal_passes_for_intact_tree(self):
        _, components = self.tree_components()
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            probe.check_files(self.home, components)

    def test_tree_seal_rejects_deleted_file(self):
        _, components = self.tree_components()
        (self.home / "hermes-agent/vendor/git/share/doc/manual.html").unlink()
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            with self.assertRaisesRegex(RuntimeError, "tree seal mismatch"):
                probe.check_files(self.home, components)

    def test_tree_seal_rejects_resized_file(self):
        _, components = self.tree_components()
        (self.home / "hermes-agent/vendor/git/share/doc/manual.html").write_bytes(b"doc resized")
        with patch.dict(os.environ, {"NORA_PROBE_CACHE": str(self.cache)}):
            with self.assertRaisesRegex(RuntimeError, "tree seal mismatch"):
                probe.check_files(self.home, components)

    def test_legacy_terminal_files_still_fully_hashed(self):
        bash = self.write_file("hermes-agent/vendor/git/bin/bash.exe", b"bash")
        files = self.plugin_files()
        self.write_plugins()
        terminal = {"kind": "git-bash", "command": "hermes-agent/vendor/git/bin/bash.exe",
                    "files": {"hermes-agent/vendor/git/bin/bash.exe": sha256_of(b"bash")}}
        calls = []
        with patch.object(probe, "_hash_verified_file", side_effect=lambda file: calls.append(file) or sha256_of(file.read_bytes())):
            probe.check_files(self.home, self.components(files, terminal=terminal))
        self.assertEqual(len(calls), 5, "plugin and legacy terminal files are all hashed")

    def test_required_component_checksum_presence(self):
        files = {"clawchat/liveware/liveware": sha256_of(b"liveware")}
        self.write_file("clawchat/liveware/liveware", b"liveware")
        with self.assertRaisesRegex(RuntimeError, "Missing required component checksum"):
            probe.check_files(self.home, self.components(files))


if __name__ == '__main__':
    unittest.main()
