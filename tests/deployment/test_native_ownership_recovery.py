"""Recover the local Node instance only through the explicit start transaction."""
import contextlib
import importlib.util
import json
import os
import shutil
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

if __package__:
    from .core_test_environment import resolve_node
else:
    from core_test_environment import resolve_node

if __package__:
    from .core_fixture_lifecycle import close_fixture_child
else:
    from core_fixture_lifecycle import close_fixture_child

ROOT = Path(__file__).resolve().parents[2]
PROCESS_MODULE = ROOT / 'ops/updater/runtime_process.py'
if not PROCESS_MODULE.is_file():
    PROCESS_MODULE = ROOT / 'deployment/shared/runtime_process.py'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class NativeOwnershipRecoveryTests(unittest.TestCase):
    def setUp(self):
        root = self.fixture_root = Path(tempfile.mkdtemp(prefix='nora-owned-node-'))
        self.fixture_children = []
        self.addCleanup(self.cleanup_fixture)
        self.lifecycle = load('native_ownership_lifecycle_test', ROOT / 'app/native_lifecycle.py')
        self.processes = load('native_ownership_process_test', PROCESS_MODULE)
        r = self.runtime = self.lifecycle.NativeRuntime.__new__(self.lifecycle.NativeRuntime)
        r.data_root = root
        r.state_root = root / 'state'
        r.runtime_state = r.state_root / 'native-runtime'
        r.native_data_root = r.state_root / 'native'
        r.engine_root = root / 'engine'
        r.engine_root.mkdir()
        (r.engine_root / 'server.js').write_text('// fixture')
        r.config_path = r.runtime_state / 'config.yaml'
        r.config_path.parent.mkdir(parents=True)
        r.config_path.write_text('fixture configuration')
        r.contract = types.SimpleNamespace(commit='fixture-commit')
        r.source_metadata = mock.Mock(return_value={'commit': r.contract.commit})
        r._children = {}
        r.managed_service = mock.Mock(return_value=None)
        r.operations_module = mock.Mock(return_value=types.SimpleNamespace(
            installation_lock=lambda _root: contextlib.nullcontext()))
        self.node = root / 'node'
        self.node.write_text('fixture executable')
        self.node.chmod(0o755)
        self.environment = mock.patch.dict(os.environ, {'TAVERN_NODE_EXECUTABLE': str(self.node)})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.run = r.run_dir('production')
        self.run.mkdir(parents=True)
        args = [str(self.node), str(r.engine_root / 'server.js'), '--configPath', str(r.config_path),
                '--port', '8799', '--dataRoot', str(r.native_data_root), '--listen', 'false', '--whitelist', 'false']
        self.current = {'pid': 200, 'cwd': str(r.engine_root), 'argv': args,
                        'script': str(r.engine_root / 'server.js')}
        saved = {**self.current, 'pid': 100, 'argv': [str(root / 'bun'), *args[1:]]}
        self.metadata = {'schema': 1, 'run_id': 'production', 'port': 8799,
                         'data_root': str(r.native_data_root), 'native_pid': 100,
                         'started_at': 100, 'contract_commit': r.contract.commit, 'process': saved}
        self.write_metadata()
        self.evidence = {**self.current, 'exe': str(self.node), 'owner': 'fixture-user', 'created_at': 200.5}
        self.operations = types.SimpleNamespace(
            process_record=mock.Mock(side_effect=lambda *_: self.current),
            find_processes=mock.Mock(side_effect=lambda *_, **_options: [self.current]),
            same_runtime=self.processes.same_runtime,
            require_listener=mock.Mock(side_effect=lambda *_: {**self.evidence}),
            verify_owned_listener=mock.Mock(side_effect=lambda *_: {**self.evidence}),
        )
        r.process_module = mock.Mock(return_value=self.operations)
        r.health = mock.Mock(return_value={'ok': True, 'checks': {'native': True}})
        r.spawn = mock.Mock(side_effect=AssertionError('recovery spawned a duplicate'))

    def cleanup_fixture(self):
        failures = []
        for child in self.fixture_children:
            try:
                close_fixture_child(child)
            except Exception as error:
                failures.append(error)
        if failures:
            raise RuntimeError(f'Retaining fixture with unconfirmed child closure: {self.fixture_root}') from failures[0]
        shutil.rmtree(self.fixture_root)

    def write_metadata(self):
        (self.run / 'run.json').write_text(json.dumps(self.metadata, indent=2) + '\n')
        self.original = (self.run / 'run.json').read_bytes()

    def start(self):
        return self.runtime.start('production', 8799)

    def assert_unchanged(self):
        self.assertEqual((self.run / 'run.json').read_bytes(), self.original)
        self.assertFalse((self.run / 'native.pid').exists())
        self.assertEqual(list(self.run.glob('run.json.before-recovery-*.bak')), [])
        self.runtime.spawn.assert_not_called()

    def test_start_recovers_current_node_from_old_bun_record_and_missing_pid(self):
        result = self.start()
        self.assertTrue(result['already_running'])
        self.assertTrue(result['ownership_recovered'])
        self.assertEqual(result['native_pid'], 200)
        updated = json.loads((self.run / 'run.json').read_text())
        self.assertEqual(updated['process'], self.evidence)
        self.assertEqual(updated['started_at'], 200)
        self.assertEqual((self.run / 'native.pid').read_text().strip(), '200')
        backups = list(self.run.glob('run.json.before-recovery-*.bak'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), self.original)
        self.assertEqual(self.operations.verify_owned_listener.call_count, 2)
        self.runtime.spawn.assert_not_called()
        # Repeating start uses the refreshed ownership without another recovery.
        self.assertTrue(self.start()['already_running'])
        self.assertEqual(len(list(self.run.glob('run.json.before-recovery-*.bak'))), 1)

    def test_status_and_stop_do_not_recover_or_signal_mismatched_ownership(self):
        status = self.runtime.status()
        self.assertFalse(status['health']['ok'])
        self.assertIn('ownership differs', status['inspection_error'])
        with self.assertRaisesRegex(self.lifecycle.NativeLifecycleError, 'ownership differs'):
            self.runtime.stop_run()
        self.assert_unchanged()
        self.operations.verify_owned_listener.assert_not_called()

    def test_recovery_rejects_other_commands_and_installation_metadata(self):
        variants = [
            ('other_node', lambda: self.current['argv'].__setitem__(0, str(self.node.parent / 'other-node'))),
            ('other_script', lambda: self.current['argv'].__setitem__(1, str(self.node.parent / 'other.js'))),
            ('other_data', lambda: self.current['argv'].__setitem__(7, str(self.node.parent / 'other-data'))),
            ('other_port', lambda: self.current['argv'].__setitem__(5, '8800')),
            ('extra_flag', lambda: self.current['argv'].extend(['--port', '8799'])),
            ('other_cwd', lambda: self.current.__setitem__('cwd', str(self.node.parent))),
            ('old_other_config', lambda: self.metadata['process']['argv'].__setitem__(3, 'other-config.yaml')),
            ('old_other_cwd', lambda: self.metadata['process'].__setitem__('cwd', str(self.node.parent))),
            ('other_run', lambda: self.metadata.__setitem__('run_id', 'canary')),
            ('other_metadata_data', lambda: self.metadata.__setitem__('data_root', str(self.node.parent))),
        ]
        original_current = json.loads(json.dumps(self.current))
        original_metadata = json.loads(json.dumps(self.metadata))
        for label, mutate in variants:
            with self.subTest(label=label):
                self.current = json.loads(json.dumps(original_current))
                self.metadata = json.loads(json.dumps(original_metadata))
                mutate()
                self.write_metadata()
                with self.assertRaises(self.lifecycle.NativeLifecycleError):
                    self.start()
                self.assert_unchanged()

    def test_recovery_rejects_multiple_instances(self):
        self.operations.find_processes.side_effect = lambda *_, **_options: [self.current, {**self.current, 'pid': 201}]
        with self.assertRaises(self.lifecycle.NativeLifecycleError):
            self.start()
        self.assert_unchanged()

    def test_old_release_receipt_is_recovered_using_the_current_source_contract(self):
        self.metadata['contract_commit'] = 'previous-release'
        self.write_metadata()
        result = self.start()
        self.assertTrue(result['ownership_recovered'])
        self.assertEqual(result['contract_commit'], self.runtime.contract.commit)
        self.runtime.source_metadata.assert_called_once_with()
        self.assertEqual(next(self.run.glob('run.json.before-recovery-*.bak')).read_bytes(), self.original)

    def test_invalid_current_source_contract_cannot_be_recovered(self):
        self.runtime.source_metadata.side_effect = self.lifecycle.NativeLifecycleError('current source contract differs')
        with self.assertRaisesRegex(self.lifecycle.NativeLifecycleError, 'source contract differs'):
            self.start()
        self.assert_unchanged()

    def test_failed_health_owner_or_listener_proof_never_refreshes_record(self):
        for failure in ['health', 'owner_or_listener']:
            with self.subTest(failure=failure):
                self.runtime.health.return_value = {'ok': failure != 'health'}
                self.operations.verify_owned_listener.side_effect = (
                    RuntimeError('unverified owner/listener') if failure == 'owner_or_listener'
                    else lambda *_: {**self.evidence})
                with self.assertRaises(self.lifecycle.NativeLifecycleError):
                    self.start()
                self.assert_unchanged()

    def test_pid_reuse_during_health_check_never_refreshes_record(self):
        self.operations.verify_owned_listener.side_effect = [self.evidence, {**self.evidence, 'created_at': 300.5}]
        with self.assertRaises(self.lifecycle.NativeLifecycleError):
            self.start()
        self.assert_unchanged()

    def test_concurrent_metadata_edit_is_preserved(self):
        def changed(_port):
            self.metadata['note'] = 'concurrent edit'
            self.write_metadata()
            return {'ok': True}
        self.runtime.health.side_effect = changed
        with self.assertRaises(self.lifecycle.NativeLifecycleError):
            self.start()
        self.assert_unchanged()

    def test_absolute_script_is_reused_with_matching_existing_ownership(self):
        self.metadata['process'] = self.current
        self.metadata['native_pid'] = 200
        self.write_metadata()
        self.assertTrue(self.start()['already_running'])
        self.assert_unchanged()

    def test_pinned_node_cannot_fall_back_to_path_or_missing_executable(self):
        with mock.patch.object(self.lifecycle.shutil, 'which', return_value=str(self.node.parent / 'bun')):
            self.assertEqual(self.runtime.node_command(8799, self.runtime.native_data_root)[0], str(self.node))
        with mock.patch.dict(os.environ, {'TAVERN_NODE_EXECUTABLE': str(self.node.parent / 'missing-node')}):
            with self.assertRaises(self.lifecycle.NativeLifecycleError):
                self.runtime.node_command(8799, self.runtime.native_data_root)

    def test_real_node_child_is_reused_and_remains_running(self):
        node = resolve_node()
        if not node:
            self.skipTest('requires NORA_TEST_NODE or a local Node executable')
        self.assertIsNotNone(self.processes.psutil, 'The real Node ownership fixture requires psutil')
        node = Path(node)
        r = self.runtime
        server = r.engine_root / 'server.js'
        server.write_text("const http=require('http'); const args=process.argv; "
                          "http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');"
                          "res.end(JSON.stringify({token:'fixture-token'}));})"
                          ".listen(Number(args[args.indexOf('--port')+1]),'127.0.0.1');")
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        args = [str(node), str(server), '--configPath', str(r.config_path), '--port', str(port),
                '--dataRoot', str(r.native_data_root), '--listen', 'false', '--whitelist', 'false']
        child = subprocess.Popen(args, cwd=r.engine_root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.fixture_children.append(child)
        self.metadata['port'] = port
        self.metadata['process']['argv'] = [str(self.node.parent / 'bun'), *args[1:]]
        self.write_metadata()
        r.process_module = mock.Mock(return_value=self.processes)
        r.health = types.MethodType(self.lifecycle.NativeRuntime.health, r)
        with mock.patch.dict(os.environ, {'TAVERN_NODE_EXECUTABLE': str(node)}):
            deadline = time.monotonic() + 5
            while not r.health(port)['ok'] and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertTrue(r.health(port)['ok'])
            result = r.start('production', port)
            self.assertTrue(result['ownership_recovered'])
            self.assertEqual(result['native_pid'], child.pid)
            self.assertIsNone(child.poll())
            self.assertTrue(r.status()['health']['ok'])
            self.assertTrue(r.start('production', port)['already_running'])
        r.spawn.assert_not_called()

    def test_foreign_listener_does_not_make_an_owned_unhealthy_node_ready(self):
        node = resolve_node()
        self.assertIsNotNone(node, 'requires NORA_TEST_NODE or a local Node executable')
        self.assertIsNotNone(self.processes.psutil, 'requires psutil')
        r = self.runtime
        server = r.engine_root / 'server.js'
        marker = r.engine_root / 'child-ready'
        server.write_text("require('fs').writeFileSync('child-ready','ready');setInterval(()=>{},1000);")
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            port = listener.getsockname()[1]
            args = [str(node), str(server), '--configPath', str(r.config_path), '--port', str(port),
                    '--dataRoot', str(r.native_data_root), '--listen', 'false', '--whitelist', 'false']
            child = subprocess.Popen(args, cwd=r.engine_root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.fixture_children.append(child)
            deadline = time.monotonic() + 5
            while not marker.exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertTrue(marker.is_file())
            process = self.processes.process_record(child.pid, server)
            self.assertIsNotNone(process)
            self.metadata.update(port=port, native_pid=child.pid, process=process)
            self.write_metadata()
            (self.run / 'native.pid').write_text(str(child.pid))
            r.process_module = mock.Mock(return_value=self.processes)
            with mock.patch.dict(os.environ, {'TAVERN_NODE_EXECUTABLE': str(node)}):
                status = r.status()
                self.assertTrue(status['process_running'])
                self.assertFalse(status['health']['ok'])
                r.health.assert_not_called()
                with self.assertRaises(RuntimeError):
                    r.start('production', port)
                self.assertIsNone(child.poll())
                with self.assertRaises(RuntimeError):
                    r.stop_run()
                self.assertIsNotNone(child.wait(timeout=5))
                self.assertTrue((self.run / 'native.pid').is_file())
            self.assertEqual(listener.getsockname()[1], port)
        with mock.patch.dict(os.environ, {'TAVERN_NODE_EXECUTABLE': str(node)}):
            self.assertTrue(r.stop_run()['offline'])
            self.assertFalse((self.run / 'native.pid').exists())
            self.assertIs(r.status()['process_running'], False)

    def test_idle_bound_port_survives_missing_and_stale_receipts_without_claiming_unknown(self):
        r = self.runtime
        r.process_module = mock.Mock(return_value=self.processes)
        with socket.socket() as reserve:
            reserve.bind(('127.0.0.1', 0))
            port = reserve.getsockname()[1]
        metadata = self.run / 'run.json'
        metadata.unlink()
        (self.run / 'native.pid').write_text(str(os.getpid()))
        self.assertIs(r.status(port=port)['process_running'], False)
        self.assertTrue(r.stop_run(port=port)['offline'])
        self.assertFalse((self.run / 'native.pid').exists())
        self.metadata['port'] = port - 1
        self.write_metadata()
        self.assertIs(r.status(port=port)['process_running'], False)
        self.assertTrue(r.stop_run(port=port)['offline'])
        self.assertEqual(metadata.read_bytes(), self.original)
        with mock.patch.object(self.processes, 'find_processes', side_effect=RuntimeError('process inspection denied')):
            self.assertIsNone(r.status(port=port)['process_running'])
            with self.assertRaisesRegex(RuntimeError, 'inspection denied'):
                r.stop_run(port=port)
        with mock.patch.object(self.processes, 'port_open', side_effect=OSError('listener inspection denied')):
            self.assertIsNone(r.status(port=port)['process_running'])
            with self.assertRaisesRegex(OSError, 'inspection denied'):
                r.stop_run(port=port)

    def test_windows_listener_snapshot_distinguishes_occupied_free_and_unknown(self):
        port = 18797
        psutil = self.processes.psutil
        def row(ip, state=psutil.CONN_LISTEN, local_port=port):
            return types.SimpleNamespace(status=state, laddr=types.SimpleNamespace(ip=ip, port=local_port))

        with mock.patch.object(self.processes, 'os', types.SimpleNamespace(name='nt')), \
                mock.patch.object(psutil, 'net_connections') as snapshot, \
                mock.patch.object(socket, 'socket') as socket_factory:
            snapshot.return_value = [row('127.0.0.1', psutil.CONN_TIME_WAIT), row('127.0.0.2'), row('::1'),
                                     row('0.0.0.0', local_port=port + 1)]
            self.assertIs(self.processes.port_open(port), False)
            for address in ('127.0.0.1', '0.0.0.0', '::ffff:7f00:1'):
                with self.subTest(address=address):
                    snapshot.return_value = [row(address)]
                    self.assertIs(self.processes.port_open(port), True)
            socket_factory.assert_not_called()

            snapshot.return_value = [row('::')]
            probe = socket_factory.return_value.__enter__.return_value
            for result, occupied in ((0, True), (10061, False)):
                probe.connect_ex.return_value = result
                self.assertIs(self.processes.port_open(port), occupied)
            probe.connect_ex.return_value = 10035
            with self.assertRaises(OSError) as unresolved:
                self.processes.port_open(port)
            self.assertEqual(unresolved.exception.errno, 10035)

            snapshot.side_effect = psutil.AccessDenied()
            with self.assertRaisesRegex(OSError, 'could not be confirmed') as denied:
                self.processes.port_open(port)
            self.assertIs(denied.exception.__cause__, snapshot.side_effect)

    @unittest.skipUnless(os.name == 'nt', 'requires the Windows TCP table')
    def test_windows_listener_snapshot_reports_actual_loopback_and_released_port(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
            listener.listen()
            self.assertIs(self.processes.port_open(port), True)
        self.assertIs(self.processes.port_open(port), False)

    def test_stopping_canary_does_not_stop_its_verified_production_peer(self):
        node = resolve_node()
        self.assertIsNotNone(node, 'requires NORA_TEST_NODE or a local Node executable')
        r = self.runtime
        server = r.engine_root / 'server.js'
        server.write_text(
            "const http=require('http');const args=process.argv;"
            "http.createServer((req,res)=>res.end(JSON.stringify({token:'fixture-token'})))"
            ".listen(Number(args[args.indexOf('--port')+1]),'127.0.0.1');"
        )
        r.process_module = mock.Mock(return_value=self.processes)
        r.health = types.MethodType(self.lifecycle.NativeRuntime.health, r)
        with mock.patch.dict(os.environ, {'TAVERN_NODE_EXECUTABLE': str(node)}):
            def launch(run_id, data):
                with socket.socket() as reserve:
                    reserve.bind(('127.0.0.1', 0))
                    port = reserve.getsockname()[1]
                child = subprocess.Popen(r.node_command(port, data), cwd=r.engine_root,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                self.fixture_children.append(child)
                deadline = time.monotonic() + 5
                while not r.health(port)['ok'] and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(r.health(port)['ok'])
                process = self.processes.process_record(child.pid, server)
                self.assertIsNotNone(process)
                run = r.run_dir(run_id)
                run.mkdir(exist_ok=True)
                (run / 'run.json').write_text(json.dumps({'schema': 1, 'run_id': run_id, 'port': port,
                    'data_root': str(data), 'native_pid': child.pid, 'process': process}))
                return child, port
            production, production_port = launch('production', r.native_data_root)
            canary, canary_port = launch('canary', r.state_root / 'native-canary')
            self.assertTrue(r.status(port=production_port)['health']['ok'])
            self.assertTrue(r.stop_run('canary', port=canary_port)['offline'])
            self.assertIsNotNone(canary.wait(timeout=5))
            self.assertIsNone(production.poll())
            self.assertTrue(r.status(port=production_port)['health']['ok'])
            self.assertTrue(r.stop_run(port=production_port)['offline'])
            self.assertIsNotNone(production.wait(timeout=5))

    def test_strict_scan_distinguishes_denied_foreign_node_from_unknown_local_node(self):
        processes = self.processes
        psutil = processes.psutil
        self.assertIsNotNone(psutil, 'requires psutil')
        foreign = mock.Mock()
        foreign.name.return_value = 'Node.exe'
        foreign.uids.return_value = types.SimpleNamespace(real=2000)
        foreign.cmdline.side_effect = psutil.AccessDenied(201)
        background = mock.Mock()
        background.name.return_value = 'System'
        background.cmdline.side_effect = psutil.AccessDenied(202)
        with mock.patch.object(psutil, 'pids', return_value=[201, 202]), \
             mock.patch.object(psutil, 'Process', side_effect=lambda pid: {201: foreign, 202: background}[pid]), \
             mock.patch.object(processes, 'os', types.SimpleNamespace(getuid=lambda: 1000)):
            self.assertEqual(processes.find_processes(self.current['script'], strict=True), [])
            background.cmdline.assert_not_called()
            foreign.uids.return_value.real = 1000
            with self.assertRaisesRegex(RuntimeError, 'candidate process inspection failed'):
                processes.find_processes(self.current['script'], strict=True)
            foreign.uids.side_effect = psutil.AccessDenied(201)
            with self.assertRaisesRegex(RuntimeError, 'candidate process inspection failed'):
                processes.find_processes(self.current['script'], strict=True)

    def test_pinned_scan_preserves_uncertainty_for_local_or_unknown_accounts(self):
        processes = self.processes
        psutil = processes.psutil
        self.assertIsNotNone(psutil, 'requires psutil')
        for field in ('create_time', 'cmdline', 'cwd'):
            for account in ('local', 'foreign', 'unknown'):
                with self.subTest(field=field, account=account):
                    candidate = mock.Mock()
                    candidate.name.side_effect = AssertionError('process name is not an ownership identity')
                    candidate.create_time.return_value = 200.5
                    candidate.cmdline.return_value = self.current['argv']
                    candidate.cwd.return_value = str(self.runtime.engine_root)
                    candidate.status.return_value = psutil.STATUS_RUNNING
                    candidate.uids.return_value = types.SimpleNamespace(real=2000 if account == 'foreign' else 1000)
                    if account == 'unknown':
                        candidate.uids.side_effect = psutil.AccessDenied(200)
                    getattr(candidate, field).side_effect = psutil.AccessDenied(200)
                    with mock.patch.object(psutil, 'pids', return_value=[200]), \
                         mock.patch.object(psutil, 'Process', return_value=candidate), \
                         mock.patch.object(processes, 'os', types.SimpleNamespace(getuid=lambda: 1000)):
                        if account == 'foreign':
                            self.assertEqual(processes.find_processes(
                                self.current['script'], strict=True, executable=str(self.node)), [])
                        else:
                            with self.assertRaisesRegex(RuntimeError, 'candidate process inspection failed'):
                                processes.find_processes(self.current['script'], strict=True, executable=str(self.node))
                    candidate.name.assert_not_called()

    def test_pinned_lifecycle_cannot_report_offline_or_start_when_scan_is_denied(self):
        processes = self.processes
        psutil = processes.psutil
        self.assertIsNotNone(psutil, 'requires psutil')
        candidate = mock.Mock()
        candidate.create_time.return_value = 200.5
        candidate.cmdline.side_effect = psutil.AccessDenied(200)
        candidate.uids.return_value = types.SimpleNamespace(real=1000)
        self.runtime.process_module.return_value = processes
        with mock.patch.object(psutil, 'pids', return_value=[200]), \
             mock.patch.object(psutil, 'Process', return_value=candidate), \
             mock.patch.object(processes, 'os', types.SimpleNamespace(getuid=lambda: 1000)), \
             mock.patch.object(processes, 'port_open', return_value=False):
            status = self.runtime.status()
            self.assertIsNone(status['process_running'])
            self.assertIn('candidate process inspection failed', status['inspection_error'])
            for action in (self.runtime.stop_run, self.start):
                with self.assertRaisesRegex(RuntimeError, 'candidate process inspection failed'):
                    action()
            self.assert_unchanged()
        candidate.terminate.assert_not_called()
        candidate.kill.assert_not_called()

    def test_pinned_scan_excludes_only_confirmed_linux_kernel_threads_with_empty_commands(self):
        processes = self.processes
        psutil = processes.psutil
        self.assertIsNotNone(psutil, 'requires psutil')
        proc = self.fixture_root / 'proc'
        entry = proc / '200'
        entry.mkdir(parents=True)
        candidate = mock.Mock()
        candidate.name.side_effect = AssertionError('process name is not an ownership identity')
        candidate.create_time.return_value = 200.5
        candidate.cmdline.return_value = []
        candidate.status.return_value = psutil.STATUS_RUNNING
        candidate.uids.return_value = types.SimpleNamespace(real=0)
        with mock.patch.object(psutil, 'pids', return_value=[200]), \
             mock.patch.object(psutil, 'Process', return_value=candidate), \
             mock.patch.object(psutil, 'PROCFS_PATH', str(proc), create=True), \
             mock.patch.object(processes, 'sys', types.SimpleNamespace(platform='linux'), create=True), \
             mock.patch.object(processes, 'os', types.SimpleNamespace(getuid=lambda: 0)):
            for flags in (2097152, 0):
                with self.subTest(flags=flags):
                    # Linux stat field 9 is task flags; PF_KTHREAD=0x00200000.
                    (entry / 'stat').write_text(f'200 (kernel worker) S 0 0 0 0 0 {flags} ' + '0 ' * 14)
                    if flags:
                        self.assertEqual(processes.find_processes(
                            self.current['script'], strict=True, executable=str(self.node)), [])
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'candidate process inspection failed'):
                            processes.find_processes(self.current['script'], strict=True, executable=str(self.node))
            with mock.patch.object(processes.Path, 'read_text', side_effect=PermissionError('stat denied')):
                with self.assertRaisesRegex(RuntimeError, 'candidate process inspection failed'):
                    processes.find_processes(self.current['script'], strict=True, executable=str(self.node))
        candidate.name.assert_not_called()

    def test_stop_rechecks_birth_and_waits_after_force_signal(self):
        processes = self.processes
        psutil = processes.psutil
        self.assertIsNotNone(psutil, 'requires psutil')
        for reuse in (True, False):
            with self.subTest(reused_after_term=reuse):
                candidate = mock.Mock(pid=200)
                candidate.status.return_value = psutil.STATUS_RUNNING
                candidate.create_time.return_value = self.evidence['created_at']
                if reuse:
                    candidate.terminate.side_effect = lambda: setattr(candidate.create_time, 'return_value', 999)
                clock = types.SimpleNamespace(monotonic=mock.Mock(side_effect=[0, 9, 10, 16]), sleep=mock.Mock())
                with mock.patch.object(psutil, 'Process', return_value=candidate), \
                     mock.patch.object(processes, 'verify_owned_process', return_value=self.evidence), \
                     mock.patch.object(processes, 'time', clock):
                    if reuse:
                        self.assertTrue(processes.stop_process(self.evidence, self.current['script'])['stopped'])
                        candidate.kill.assert_not_called()
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'has not stopped'):
                            processes.stop_process(self.evidence, self.current['script'])
                        candidate.kill.assert_called_once_with()
                candidate.terminate.assert_called_once_with()

    def test_stop_process_accepts_legacy_port_keyword_argument(self):
        # Legacy v2.x native_lifecycle.py callers pass port= during v2->v3 sunset migration.
        processes = self.processes
        psutil = processes.psutil
        self.assertIsNotNone(psutil, 'requires psutil')
        candidate = mock.Mock(pid=200)
        candidate.status.return_value = psutil.STATUS_RUNNING
        candidate.create_time.return_value = self.evidence['created_at']
        candidate.terminate.side_effect = lambda: setattr(candidate.create_time, 'return_value', 999)
        clock = types.SimpleNamespace(monotonic=mock.Mock(side_effect=[0, 1]), sleep=mock.Mock())
        with mock.patch.object(psutil, 'Process', return_value=candidate), \
             mock.patch.object(processes, 'verify_owned_process', return_value=self.evidence), \
             mock.patch.object(processes, 'time', clock):
            result = processes.stop_process(self.evidence, self.current['script'], port=8799, stop=None)
        self.assertEqual(result, {'pid': self.evidence['pid'], 'stopped': True})
        candidate.terminate.assert_called_once_with()
        candidate.kill.assert_not_called()

    def test_os_proof_rejects_foreign_owner_executable_listener_and_pid_reuse(self):
        psutil = self.processes.psutil
        if not psutil:
            self.skipTest('requires psutil')
        for failure in ['owner', 'executable', 'listener', 'pid_reuse', 'access_denied', 'prior_instance']:
            with self.subTest(failure=failure):
                candidate = mock.Mock(pid=200)
                candidate.username.return_value = 'fixture-user'
                candidate.uids.return_value = types.SimpleNamespace(real=1000 + (failure == 'owner'))
                candidate.exe.return_value = str(self.node.parent / 'bun' if failure == 'executable' else self.node)
                candidate.create_time.side_effect = [200.5, 300.5] if failure == 'pid_reuse' else None
                candidate.create_time.return_value = 200.5
                candidate.status.return_value = psutil.STATUS_RUNNING
                candidate.net_connections.return_value = [types.SimpleNamespace(
                    status=psutil.CONN_LISTEN, laddr=types.SimpleNamespace(
                        ip='127.0.0.1', port=8800 if failure == 'listener' else 8799))]
                if failure == 'access_denied':
                    candidate.exe.side_effect = psutil.AccessDenied(200)
                process = {**self.current, 'created_at': 100.5} if failure == 'prior_instance' else self.current
                with mock.patch.object(psutil, 'Process', return_value=candidate), \
                     mock.patch.object(self.processes, 'os', types.SimpleNamespace(getuid=lambda: 1000)), \
                     mock.patch.object(self.processes, 'process_record', return_value=self.current):
                    with self.assertRaises(RuntimeError):
                        self.processes.verify_owned_listener(process, self.runtime.engine_root / 'server.js', 8799)

    def test_windows_owner_comparison_uses_the_current_account(self):
        psutil = self.processes.psutil
        if not psutil:
            self.skipTest('requires psutil')
        candidate = mock.Mock(pid=200)
        candidate.exe.return_value = str(self.node)
        candidate.create_time.return_value = 200.5
        candidate.status.return_value = psutil.STATUS_RUNNING
        candidate.net_connections.return_value = [types.SimpleNamespace(
            status=psutil.CONN_LISTEN, laddr=types.SimpleNamespace(ip='127.0.0.1', port=8799))]
        current_account = mock.Mock()
        current_account.username.return_value = 'MACHINE\\User'
        for owner in ['machine\\user', 'MACHINE\\OtherUser']:
            candidate.username.return_value = owner
            with mock.patch.object(psutil, 'Process', side_effect=lambda pid: candidate if pid == 200 else current_account), \
                 mock.patch.object(self.processes, 'os', types.SimpleNamespace(getpid=lambda: 300)), \
                 mock.patch.object(self.processes, 'process_record', return_value=self.current):
                if owner == 'machine\\user':
                    self.assertEqual(self.processes.verify_owned_listener(
                        self.current, self.runtime.engine_root / 'server.js', 8799)['owner'], owner)
                else:
                    with self.assertRaises(RuntimeError):
                        self.processes.verify_owned_listener(self.current, self.runtime.engine_root / 'server.js', 8799)


if __name__ == '__main__':
    unittest.main()
