"""Deployment consumer regressions grouped by domain; native isolation remains separate."""


# test_core_tracebacks.py
from pathlib import Path
import subprocess
import sys
import unittest
import io
import contextlib
import json
from unittest.mock import patch
import ast
import os
import tempfile

if __package__:
    from .core_test_environment import resolve_node
    from .core_fixture_lifecycle import owned_fixture_directory, require_fixture_closure
else:
    from core_test_environment import resolve_node
    from core_fixture_lifecycle import owned_fixture_directory, require_fixture_closure

class CoreTracebackTests(unittest.TestCase):
    def test_gateway_identity_failure_has_readable_json_and_permission_code_with_local_cause(self):
        script = Path(__file__).resolve().parents[1] / 'installer/launcher_bridge.py'
        tree = ast.parse(script.read_text(encoding='utf-8'))
        replacement = ast.parse('''
def main():
    import psutil
    from .launcher_services import GatewayIdentityError
    try:
        raise psutil.AccessDenied(5560)
    except psutil.AccessDenied as cause:
        raise GatewayIdentityError('无法确认安装记录中的后台进程。') from cause
''').body[0]
        tree.body = [replacement if isinstance(node, ast.FunctionDef) and node.name == 'main' else node
                     for node in tree.body]
        output, error_output = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output), \
             self.assertRaises(SystemExit) as failure:
            exec(compile(ast.fix_missing_locations(tree), str(script), 'exec'),
                 {'__name__': '__main__', '__file__': str(script), '__package__': 'ops.installer'})
        self.assertEqual(failure.exception.code, 1)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        event = events[-1]
        self.assertEqual(event, {'event': 'error', 'message': '无法确认安装记录中的后台进程。',
                                 'code': 'EACCES', 'userCode': 'GATEWAY_IDENTITY'})
        self.assertIn('psutil.AccessDenied: (pid=5560)', error_output.getvalue())
        self.assertIn('GatewayIdentityError', error_output.getvalue())
        self.assertEqual(events[0]['component'], 'bridge')
        self.assertEqual(events[0]['error']['cause']['name'], 'AccessDenied')

    def test_status_keeps_its_single_json_document_contract(self):
        root = Path(__file__).resolve().parent
        script = root.parent / "installer/launcher_bridge.py"
        tree = ast.parse(script.read_text(encoding="utf-8"))
        # Keep the real CLI entrypoint, stubbing only inspection of installed services.
        tree.body = [ast.parse("def status_payload(*args): return {'installed': False}").body[0]
                     if isinstance(node, ast.FunctionDef) and node.name == "status_payload" else node
                     for node in tree.body]
        output = io.StringIO()
        with patch.object(sys, "argv", ["bridge", "--nora-home", str(root),
                                       "--hermes-home", str(root / "hermes"),
                                       "--install-root", str(root / "tavern"), "status"]), \
             contextlib.redirect_stdout(output):
            exec(compile(ast.fix_missing_locations(tree), str(script), "exec"),
                 {"__name__": "__main__", "__file__": str(script), "__package__": "ops.installer"})
        self.assertEqual(json.loads(output.getvalue()), {"event": "result", "installed": False})

    def test_entrypoints_report_exception_type_and_call_site(self):
        installer = Path(__file__).resolve().parents[1] / "installer"
        cases = [
            ("first_install.py", [], "首次安装必须显式传入"),
            ("launcher_bridge.py", ["--nora-home", str(installer), "--hermes-home", str(installer),
                                    "--install-root", str(installer / "tavern"), "status"], "必须是隔离目录内的子目录"),
        ]
        for name, args, message in cases:
            with self.subTest(entrypoint=name):
                if name == 'first_install.py':
                    node = resolve_node(required=True)
                    with owned_fixture_directory(prefix='nora-traceback-owner-') as fixture:
                        fixture.closed = False
                        result = subprocess.run([node, str(Path(__file__).with_name('core_owned_test_actor.cjs')),
                            str(installer / 'desktop/operation-lock.js'), str(fixture.root),
                            sys.executable, str(installer / name), *args],
                            env={**os.environ, 'NORA_TEST_VENV_HOME': sys.prefix},
                            capture_output=True, text=True, timeout=20, input='')
                        require_fixture_closure(fixture, result.stderr)
                else:
                    result = subprocess.run([sys.executable, "-B", str(installer / name), *args],
                                            capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("Traceback (most recent call last):", result.stderr)
                self.assertIn(name, result.stderr)
                self.assertIn("RuntimeError", result.stderr)
                self.assertIn(message, result.stderr)


# test_native_program_evidence.py
from ops.installer import first_install
from ops.tests import test_native_startup_evidence as fixtures


@unittest.skipUnless(fixtures.NODE, 'requires NORA_TEST_NODE or a local Node executable')
class NativeProgramEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.NativeStartupEvidenceTests('test_real_node_exit_preserves_exit_code_and_program_locations')
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)

    def test_unknown_type_error_has_safe_program_header_locations_and_launch_facts(self):
        self.fixture.script('setTimeout(() => { const broken = undefined; broken.fixture; }, 100);\n')
        error = self.fixture.failure()
        detail = first_install._error_diagnostics.exception_diagnostic(error)
        program = next(item['error'] for item in detail['secondaryErrors'] if item['error']['name'] == 'TypeError')
        self.assertIn('Cannot read properties of undefined', program['message'])
        self.assertIn('server.js', program['stack'])
        self.assertEqual(program['context']['exitCode'], 1)
        self.assertEqual(program['context']['stage'], 'native_start')
        self.assertTrue(program['context']['loopback'])
        self.assertGreater(program['context']['pid'], 0)
        self.assertNotIn(str(self.fixture.base), json.dumps(detail))
        self.assertNotIn('const broken', json.dumps(detail))
        self.assertIsNotNone(error.__cause__)

    def test_replaced_log_filename_cannot_supply_evidence_for_the_owned_launch(self):
        self.fixture.script('setTimeout(() => { const broken = undefined; broken.PRIVATE_PROPERTY; }, 150);\n')
        original = self.fixture.runtime.spawn
        replacement = []
        def spawn(command, env, log_path):
            child = original(command, env, log_path)
            try:
                log_path.unlink()
            except PermissionError as error:
                # Windows protects the child's open output handle from unlink.
                # The actual launch must still return and retain its evidence.
                if os.name != 'nt' or error.winerror != 32:
                    raise
                replacement.append('blocked-by-open-handle')
            else:
                log_path.write_text('Error [EACCES]: PRIVATE_REPLACEMENT_LOG\n')
                replacement.append('replaced')
            return child
        self.fixture.runtime.spawn = spawn
        detail = first_install._error_diagnostics.exception_diagnostic(self.fixture.failure())
        serialized = json.dumps(detail)
        self.assertIn('TypeError', serialized)
        self.assertIn('server.js', serialized)
        self.assertNotIn('PRIVATE_', serialized)
        self.assertNotIn('EACCES', serialized)
        self.assertEqual(replacement, ['blocked-by-open-handle' if os.name == 'nt' else 'replaced'])


# test_native_cli_diagnostics.py
import shutil
import socket

from ops.installer import launcher_bridge as bridge

if __package__:
    from .core_test_environment import resolve_node
    from .core_fixture_lifecycle import owned_fixture_directory, require_fixture_closure, CLOSURE_PREFIX
else:
    from core_test_environment import resolve_node
    from core_fixture_lifecycle import owned_fixture_directory, require_fixture_closure, CLOSURE_PREFIX

ROOT = Path(__file__).resolve().parents[2]
NODE = resolve_node()


class NativeCliDiagnosticTests(unittest.TestCase):
    def collect(self, command, *, env=None, native_cli=False):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), self.assertRaises(SystemExit):
            bridge.run_stream(command, env=env, native_cli=native_cli)
        return [json.loads(line) for line in output.getvalue().splitlines()]

    def faults(self, events, directory):
        script = '''
const fs = require('node:fs');
const {createFaultPackets} = require(process.argv[1]);
const {createTelemetry} = require(process.argv[2]);
const events = JSON.parse(fs.readFileSync(0, 'utf8'));
const packets = createFaultPackets();
const collector = packets.collector(true, {output:false});
for (const event of events) collector.observe(event);
const error = collector.attach(new Error('Native startup failed.'));
const fault = packets.packet(error,{action:'start',history:[]});
const disabledCollector = packets.collector(false,{output:false});
for (const event of events) disabledCollector.observe(event);
const disabled = disabledCollector.attach(new Error('Native startup failed.'));
const telemetry = createTelemetry({file:process.argv[3],launcherVersion:'1.1.2',automatic:false});
telemetry.begin('start'); telemetry.report(disabled); telemetry.finish('failed',disabled);
console.log(JSON.stringify({fault,queue:JSON.parse(fs.readFileSync(process.argv[3],'utf8')).queue}));
telemetry.close();
'''
        desktop = Path(bridge.__file__).parent / 'desktop'
        result = subprocess.run([NODE, '-e', script,
                                 str(desktop / 'fault-packet.js'), str(desktop / 'telemetry.js'),
                                 str(directory / 'telemetry.json')], input=json.dumps(events),
                                text=True, capture_output=True, check=True, timeout=30)
        return json.loads(result.stdout)

    @unittest.skipUnless(NODE, 'requires a local Node executable')
    def test_real_native_cli_node_failure_reaches_fault_without_service_output(self):
        with owned_fixture_directory(prefix='nora-native-cli-') as fixture:
            root = fixture.root
            app = root / 'apps/tavern-runtime'
            app.mkdir(parents=True)
            shutil.copy2(ROOT / 'app/native_lifecycle.py', app / 'native_lifecycle.py')
            operations = root / 'apps/tavern-ops'
            for name in ('runtime_lock', 'runtime_process'):
                target = operations / 'updater' / (name + '.py')
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / 'ops/updater' / (name + '.py'), target)
            helper = operations / 'installer'; helper.mkdir(parents=True)
            for name in ('error_diagnostics.py', 'operation_cli.py', 'operation_control.py'):
                shutil.copy2(ROOT / 'ops/installer' / name, helper / name)
            (app / 'native-runtime.json').write_text(json.dumps({
                'schema': 2, 'engine': 'SillyTavern',
                'upstream_repository': 'https://github.com/SillyTavern/SillyTavern',
                'upstream_tag': 'fixture', 'upstream_commit': 'a' * 40,
                'node_min_major': 20, 'source_dir': 'engine',
            }), encoding='utf-8')
            engine = app / 'engine'
            engine.mkdir()
            private = 'PRIVATE_NATIVE_STARTUP_MESSAGE_6942'
            (engine / 'server.js').write_text(
                f"setTimeout(() => {{ console.error('{private}'); require('nora-intentionally-missing-fixture'); }}, 150);\n",
                encoding='utf-8')
            config = root / 'tavern-state/native-runtime/config.yaml'
            config.parent.mkdir(parents=True)
            config.write_text('fixture config', encoding='utf-8')
            with socket.socket() as listener:
                listener.bind(('127.0.0.1', 0))
                port = listener.getsockname()[1]
            env = {**os.environ, 'TAVERN_DATA_ROOT': str(root), 'TAVERN_APP_DIR': str(app),
                   'TAVERN_STATE_DIR': str(root / 'tavern-state'),
                   'HERMES_HOME': str(root / 'hermes'), 'NORA_TAVERN_HOME': str(root),
                   'NORA_TEST_VENV_HOME': sys.prefix, 'TAVERN_NODE_EXECUTABLE': NODE}
            fixture.closed = False
            events = self.collect([NODE, str(Path(__file__).with_name('core_owned_test_actor.cjs')),
                                   str(ROOT / 'ops/installer/desktop/operation-lock.js'), str(root.resolve()),
                                   sys.executable, str(app / 'native_lifecycle.py'),
                                   'start', '--run-id', 'fixture', '--port', str(port)],
                                  env=env, native_cli=True)
            # The real bridge keeps the combined stderr untouched as log events.
            # Validate its test-only receipt without filtering any diagnostics.
            closure_output = '\n'.join(event.get('line', '') for event in events
                                       if event.get('event') == 'log' and event.get('line', '').startswith(CLOSURE_PREFIX))
            require_fixture_closure(fixture, closure_output)
            diagnostics = [event['error'] for event in events
                           if event.get('event') == 'diagnostic' and event.get('component') == 'bridge']
            native = diagnostics[0]
            self.assertEqual(native['name'], 'NativeLifecycleError')
            self.assertEqual(native['code'], 'TAVERN_PROCESS_EXITED')
            self.assertEqual(native['context']['stage'], 'native_start')
            self.assertEqual(native['context']['port'], port)
            self.assertEqual(native['context']['exitCode'], 1)
            self.assertTrue(native['context']['loopback'])
            self.assertGreater(native['context']['pid'], 0)
            self.assertIn('cause', native)
            self.assertIn('MODULE_NOT_FOUND', json.dumps(native['secondaryErrors']))
            self.assertIn('server.js', json.dumps(native['secondaryErrors']))
            self.assertNotIn(private, json.dumps(diagnostics))
            self.assertNotIn('nora-intentionally-missing-fixture', json.dumps(diagnostics))
            result = self.faults(events, root)
            fault = result['fault']
            self.assertTrue(any('MODULE_NOT_FOUND' in error['message'] for error in fault['errors']))
            self.assertTrue(any('server.js' in frame for error in fault['errors'] for frame in error['frames']))
            self.assertEqual(fault['output'], [])
            self.assertNotIn(private, json.dumps(fault))
            self.assertTrue(all(event['fault'] is None for event in result['queue']))

    def test_untrusted_native_event_is_not_promoted_to_bridge(self):
        detail = {'name': 'RuntimeError', 'message': 'UNTRUSTED_NATIVE_CONTENT',
                  'code': None, 'stack': 'File "plugin.py", line 1, in run'}
        command = [sys.executable, '-c', 'import json,sys; '
                   f'print(json.dumps({{"event":"diagnostic","component":"native","error":{detail!r}}})); sys.exit(1)']
        events = self.collect(command)
        trusted = [event['error'] for event in events
                   if event.get('event') == 'diagnostic' and event.get('component') == 'bridge']
        self.assertEqual(len(trusted), 1)
        self.assertNotIn('UNTRUSTED_NATIVE_CONTENT', json.dumps(trusted))

    def test_invalid_native_event_retains_only_legacy_scalar_diagnostic(self):
        original = {'name': 'NativeLifecycleError', 'message': 'UNTRUSTED_INVALID_NATIVE',
                    'code': 'TAVERN_PROCESS_EXITED', 'stack': 'File "native_lifecycle.py", line 3, in run'}
        malformed = [{**original, 'locals': {'secret': 'private'}},
                     {**original, 'stack': 'File "/private/chat.json", line 1, in run'},
                     {**original, 'truncated': 'yes'},
                     {**original, 'context': {'pid': True}},
                     {**original, 'context': {'pid': -1}},
                     {**original, 'context': {'port': 65536}},
                     {**original, 'context': {'exitCode': 2 ** 40}},
                     {**original, 'context': {'loopback': 'yes'}},
                     {**original, 'context': {'stage': 'PRIVATE_STAGE'}},
                     {**original, 'context': {'path': '/private/chat.json'}},
                     {**original, 'missingReasons': ['private content']},
                     {**original, 'missingReasons': ['a' * 97]},
                     {**original, 'missingReasons': ['launch_log_unavailable'] * 17},
                     {**original, 'secondaryErrors': [{'error': original}] * 3}]
        chain = original
        for _ in range(4):
            chain = {**original, 'cause': chain}
        malformed.append(chain)
        for detail in malformed:
            with self.subTest(detail=detail):
                command = [sys.executable, '-c', 'import json,sys; '
                           f'print(json.dumps({{"event":"diagnostic","component":"native","error":{detail!r}}})); '
                           'print(json.dumps({"ok":False,"error":"legacy native error","code":"TAVERN_OWNERSHIP"})); sys.exit(1)']
                events = self.collect(command, native_cli=True)
                trusted = [event['error'] for event in events
                           if event.get('event') == 'diagnostic' and event.get('component') == 'bridge']
                self.assertEqual(len(trusted), 1)
                self.assertIn('legacy native error', trusted[0]['message'])
                self.assertNotIn('UNTRUSTED_INVALID_NATIVE', json.dumps(trusted))

    def test_reviewed_native_missing_reasons_and_secondary_context_are_accepted(self):
        detail = {'name': 'NativeLifecycleError', 'message': 'Native startup failed.',
                  'code': 'TAVERN_PROCESS_EXITED', 'stack': 'File "native_lifecycle.py", line 3, in run',
                  'context': {'pid': 42, 'exitCode': -1, 'port': 12345, 'loopback': True, 'stage': 'native_start'},
                  'missingReasons': ['launch_log_unavailable'], 'truncated': True,
                  'secondaryErrors': [{'error': {'name': 'Error', 'message': 'Node syntax validation failed.',
                     'code': None, 'stack': 'File "server.js", line 1, in node',
                     'context': {'pid': 42, 'exitCode': -1, 'stage': 'native_start'},
                     'missingReasons': ['non_project_frames_omitted']}}]}
        command = [sys.executable, '-c', 'import json,sys; '
                   f'print(json.dumps({{"event":"diagnostic","component":"native","error":{detail!r}}})); sys.exit(1)']
        events = self.collect(command, native_cli=True)
        trusted = [event['error'] for event in events
                   if event.get('event') == 'diagnostic' and event.get('component') == 'bridge']
        self.assertEqual(trusted[0], detail)

    def test_missing_optional_helper_keeps_actual_native_cli_scalar_failure(self):
        with tempfile.TemporaryDirectory(prefix='nora-native-cli-legacy-') as temporary:
            root = Path(temporary)
            app = root / 'apps/tavern-runtime'
            app.mkdir(parents=True)
            target = app / 'native_lifecycle.py'
            shutil.copy2(ROOT / 'app/native_lifecycle.py', target)
            events = self.collect([sys.executable, str(target), 'start'],
                                  env={**os.environ, 'TAVERN_APP_DIR': str(app)}, native_cli=True)
            trusted = [event['error'] for event in events
                       if event.get('event') == 'diagnostic' and event.get('component') == 'bridge']
            self.assertEqual(len(trusted), 1)
            self.assertIn('cannot read native runtime contract', trusted[0]['message'])


if __name__ == '__main__':
    unittest.main()
