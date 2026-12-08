"""Deployment consumer regressions grouped by domain; native isolation remains separate."""


# test_cloud_instance_paths.py
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import yaml

ROOT = Path(__file__).resolve().parents[2]


def resolver():
    spec = importlib.util.spec_from_file_location('cloud_instance_paths', ROOT / 'ops/scripts/nora-instance.py')
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


class CloudInstancePathsTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('sh'), 'shell wrapper requires sh')
    def test_recovery_and_initialization_wrappers_forward_verified_instance(self):
        scripts = self.home / 'scripts'
        scripts.mkdir()
        shutil.copy2(ROOT / 'ops/scripts/nora-instance.py', scripts / 'nora-instance.py')
        entry = self.root / 'apps/tavern-ops/updater/liveware_integration.py'
        entry.parent.mkdir(parents=True)
        # Offline endpoint only: proves actual shell/resolver subprocess argv,
        # interpreter and environment, not public registration success.
        entry.write_text('import json,os,sys\nprint(json.dumps({"argv":sys.argv[1:],'
                         '"python":sys.executable,"state":os.environ["TAVERN_STATE_DIR"],'
                         '"app":os.environ["TAVERN_APP_DIR"]}))\n')
        for port in (8799, 18899):
            self.config['mcp_servers']['nora']['env']['NORA_MCP_BASE_URL'] = f'http://127.0.0.1:{port}'
            self.write_config()
            before = (self.home / 'config.yaml').read_bytes()
            for wrapper, operation in (('bringup-native.sh', 'recover-existing'), ('provision.sh', 'initialize')):
                with self.subTest(port=port, operation=operation):
                    result = subprocess.run(['sh', str(ROOT / 'ops/scripts' / wrapper)],
                        env={**os.environ, 'TAVERN_PYTHON': sys.executable, 'TAVERN_DATA_ROOT': '/stale/unused'},
                        capture_output=True, text=True, timeout=15)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    reply = json.loads(result.stdout)
                    self.assertEqual(reply['argv'], ['--home', str(self.root), '--hermes-home', str(self.home),
                                                    '--port', str(port), operation])
                    self.assertEqual(reply['python'], sys.executable)
                    self.assertEqual(reply['state'], str(self.state))
                    self.assertEqual(reply['app'], str(self.root / 'apps/tavern-runtime'))
                    self.assertEqual((self.home / 'config.yaml').read_bytes(), before)
        self.config['nora_tavern']['installRoot'] = str(self.base / 'conflicting')
        self.write_config()
        result = subprocess.run(['sh', str(ROOT / 'ops/scripts/bringup-native.sh')],
            env={**os.environ, 'TAVERN_PYTHON': sys.executable}, capture_output=True, text=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.base / 'conflicting').exists())

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='nora-paths-')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.home, self.root = self.base / 'agent-data', self.base / 'stories-programs'
        self.home.mkdir()
        self.root.mkdir()
        self.state = self.base / 'story-content'
        self.state.mkdir()
        self.config = {'nora_tavern': {'installRoot': str(self.root)}, 'mcp_servers': {'nora': {'env': {
            'NORA_MCP_PROJECT_ROOT': str(self.root / 'apps/tavern-runtime'),
            'NORA_MCP_STATE_ROOT': str(self.state), 'NORA_MCP_BASE_URL': 'http://127.0.0.1:18899'}}}}
        self.write_config()
        self.environment = patch.dict(os.environ, {'HERMES_HOME': str(self.home)}, clear=True)
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def write_config(self):
        (self.home / 'config.yaml').write_text(yaml.safe_dump(self.config), encoding='utf-8')

    def test_cloud_binding_accepts_separate_program_and_state_roots_without_writes(self):
        before = (self.home / 'config.yaml').read_bytes()
        value = resolver().configuration(self.home)
        self.assertEqual(value['installRoot'], str(self.root))
        self.assertEqual(value['stateRoot'], str(self.state))
        self.assertEqual(value['port'], 18899)
        self.assertFalse(value['desktopManaged'])
        self.assertEqual((self.home / 'config.yaml').read_bytes(), before)
        self.assertFalse((self.home / 'nora-instance.json').exists())

    def test_marker_is_identity_not_a_required_parent_directory(self):
        record = {'schema': 1, 'deployment': 'core', 'noraHome': str(self.home),
                  'hermesHome': str(self.home), 'installRoot': str(self.root), 'port': 18899}
        (self.home / 'nora-instance.json').write_text(json.dumps(record), encoding='utf-8')
        value = resolver().configuration(self.home)
        self.assertEqual(value['installRoot'], str(self.root))
        self.assertFalse(value['desktopManaged'])

    def test_conflicting_explicit_program_roots_are_rejected_before_writes(self):
        self.config['nora_tavern']['installRoot'] = str(self.base / 'other-instance')
        self.write_config()
        with self.assertRaisesRegex(RuntimeError, '冲突|conflict'):
            resolver().configuration(self.home)
        self.assertFalse((self.base / 'other-instance').exists())

    def test_first_install_keeps_bound_roots_and_port_and_refuses_overrides(self):
        from ops.installer import first_install
        args = SimpleNamespace(dedicated_nora=False, hermes_home=str(self.home),
                               nora_home=None, install_root=None, port=None)
        self.assertEqual(first_install.installation_paths(args), (self.home, self.home, self.root, 18899))
        args.port = 8799
        with self.assertRaisesRegex(RuntimeError, '端口.*冲突'):
            first_install.installation_paths(args)
        args.port = None
        args.install_root = str(self.base / 'wrong')
        with self.assertRaisesRegex(RuntimeError, '目标.*冲突'):
            first_install.installation_paths(args)
        self.assertFalse((self.base / 'wrong').exists())

    def test_invalid_external_config_target_is_rejected_before_install_configuration_writes(self):
        from ops.installer import first_install
        outside = self.base / 'unrelated'
        outside.mkdir()
        before = (self.home / 'config.yaml').read_bytes()
        args = SimpleNamespace(apply=True, confirm=True, dedicated_nora=False,
            hermes_home=str(self.home), nora_home=None, install_root=None, port=None)
        target = self.state / 'native-runtime'
        for redirected in (True, False):
            with self.subTest(redirected=redirected):
                if redirected:
                    target.symlink_to(outside, target_is_directory=True)
                else:
                    (target / 'config.yaml').mkdir(parents=True)
                with patch.object(first_install, 'validate_hermes') as validate:
                    with self.assertRaisesRegex(RuntimeError, '保留的酒馆配置'):
                        first_install.install(args)
                validate.assert_not_called()
                self.assertEqual((self.home / 'config.yaml').read_bytes(), before)
                self.assertEqual(list(outside.iterdir()), [])
                self.assertFalse((self.home / 'nora-instance.json').exists())
                target.unlink() if redirected else shutil.rmtree(target)

    def test_old_desktop_record_keeps_its_owner_and_layout(self):
        self.config = {}
        self.write_config()
        record = {'schema': 1, 'noraHome': str(self.base), 'hermesHome': str(self.home),
                  'installRoot': str(self.root), 'port': 18899}
        (self.home / 'nora-instance.json').write_text(json.dumps(record), encoding='utf-8')
        value = resolver().configuration(self.home)
        self.assertTrue(value['desktopManaged'])
        self.assertEqual(value['noraHome'], str(self.base))

    def test_headless_install_refuses_existing_desktop_before_entering_writer(self):
        from ops.installer import first_install
        self.config = {}
        self.write_config()
        marker = self.home / 'nora-instance.json'
        original = json.dumps({'schema': 1, 'noraHome': str(self.base),
            'hermesHome': str(self.home), 'installRoot': str(self.root), 'port': 18899})
        marker.write_text(original)
        args = SimpleNamespace(dedicated_nora=False, hermes_home=str(self.home),
                               nora_home=None, install_root=None, port=None)
        with patch.object(first_install, '_install', side_effect=AssertionError('desktop admitted as core')) as writer:
            with self.assertRaisesRegex(RuntimeError, '桌面|启动器'):
                first_install.install(args)
        writer.assert_not_called()
        self.assertEqual(marker.read_text(), original)
        self.assertFalse((self.base / 'installer').exists())

    def test_unmarked_query_and_installed_updater_reader_share_explicit_paths(self):
        functions = resolver()
        self.assertEqual(functions.query_configuration(self.home)['installRoot'], str(self.root))
        scripts = self.home / 'scripts'
        scripts.mkdir()
        shutil.copy2(ROOT / 'ops/scripts/nora-instance.py', scripts / 'nora-instance.py')
        entry = self.home / 'skills/system/nora-updater/scripts/update.py'
        entry.parent.mkdir(parents=True)
        shutil.copy2(ROOT / 'ops/skills/system/nora-updater/scripts/update.py', entry)
        spec = importlib.util.spec_from_file_location('cloud_query_skill', entry)
        skill = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(skill)
        inspected = []
        with patch.object(skill, 'query_helper', side_effect=lambda ops, *_args, **_kwargs: inspected.append(ops)):
            self.assertEqual(list(skill.query_entries(self.home, self.home)), [])
        self.assertEqual(inspected, [self.root / 'apps/tavern-ops'])
        self.assertFalse((self.home / 'nora-instance.json').exists())

    def test_marked_query_still_works_when_yaml_and_config_are_broken(self):
        record = {'schema': 1, 'deployment': 'core', 'noraHome': str(self.home),
                  'hermesHome': str(self.home), 'installRoot': str(self.root), 'port': 18899}
        (self.home / 'nora-instance.json').write_text(json.dumps(record))
        (self.home / 'config.yaml').write_text('invalid: [')
        with patch.dict('sys.modules', {'yaml': None}):
            value = resolver().query_configuration(self.home)
        self.assertEqual(value['installRoot'], str(self.root))
        self.assertFalse(value['desktopManaged'])

    def test_unbound_legacy_metadata_is_not_mistaken_for_an_invalid_explicit_binding(self):
        (self.home / 'config.yaml').write_text('legacy unbound configuration')
        functions = resolver()
        self.assertIsNone(functions.existing_configuration(self.home))
        with self.assertRaisesRegex(RuntimeError, '配置不是对象'):
            functions.configuration(self.home)
        (self.home / 'nora-instance.json').write_text(json.dumps({'schema': 1,
            'deployment': 'core', 'noraHome': str(self.home), 'hermesHome': str(self.home),
            'installRoot': str(self.root), 'port': 18899}))
        with self.assertRaisesRegex(RuntimeError, '配置不是对象'):
            functions.existing_configuration(self.home)

    def test_state_cannot_be_a_program_tree_or_an_entire_instance(self):
        for state in (self.root,self.home,self.root/'apps/tavern-runtime',self.home/'skills'):
            with self.subTest(path=state):
                self.config['nora_tavern']['stateRoot']=str(state)
                self.write_config()
                with self.assertRaisesRegex(RuntimeError,'重叠'):
                    resolver().configuration(self.home)

    def test_liveware_and_updater_use_the_same_separate_state_and_port(self):
        from ops.updater import update, liveware_integration
        self.assertEqual(update.standalone_port(self.home,self.root),18899)
        self.assertEqual(liveware_integration.state_root(self.root,hermes_home=self.home),self.state)
        env=liveware_integration.environment(self.root,hermes_home=self.home)
        self.assertEqual(env['TAVERN_STATE_DIR'],str(self.state))
        with liveware_integration.registration_lock(self.root,hermes_home=self.home):
            self.assertTrue((self.state/'liveware-registration.lock').is_file())
        self.assertFalse((self.root/'tavern-state').exists())

    def test_read_only_runtime_query_uses_bound_state_without_a_writer_context(self):
        from ops.updater import update
        app=self.root/'apps/tavern-runtime'
        app.mkdir(parents=True)
        for name in ('native_lifecycle.py','native-runtime.json'):
            shutil.copy2(ROOT/'app'/name,app/name)
        self.assertIsNone(update._standalone_execution)
        runtime=update.standalone_runtime(self.root,home=self.home)
        self.assertEqual(runtime.state_root,self.state)
        self.assertFalse((self.root/'tavern-state').exists())

    def test_cloud_history_never_reads_neighboring_desktop_operations(self):
        from ops.installer import update_recovery
        neighbor=self.base/'installer/operations/11111111-1111-4111-8111-111111111111'
        neighbor.mkdir(parents=True)
        file=neighbor/'operation.json'
        file.write_text('{"effectClosureRefs":"foreign invalid records"}')
        self.assertEqual(update_recovery.operation_owner(self.home,self.root),self.home)
        self.assertEqual(update_recovery.effect_closure_refs(self.home,self.root),[])
        self.assertIn('foreign invalid records',file.read_text())
        # Desktop-shaped directory names do not make a cloud instance desktop-owned.
        canonical=self.base/'canonical'
        canonical_home,canonical_root=canonical/'hermes',canonical/'tavern'
        self.assertEqual(update_recovery.operation_owner(canonical_home,canonical_root),canonical_home)

    def test_downloaded_bootstrap_can_discover_explicit_paths_before_resolver_is_installed(self):
        copied=self.base/'standalone/bootstrap.py'
        copied.parent.mkdir()
        shutil.copy2(ROOT/'ops/updater/bootstrap.py',copied)
        spec=importlib.util.spec_from_file_location('raw_cloud_bootstrap',copied)
        raw=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(raw)
        (self.home/'skills').mkdir()
        app=self.root/'apps/tavern-runtime'
        app.mkdir(parents=True)
        (app/'native-runtime.json').write_text('{}')
        self.assertFalse((self.home/'scripts/nora-instance.py').exists())
        warm, cold = resolver().configuration(self.home), raw.instance_paths(self.home)
        for name in ('installRoot', 'stateRoot', 'appRoot', 'desktopManaged'):
            self.assertEqual(cold[name], warm[name], name)
        self.assertEqual(raw.resolve_update_target(self.home,self.root),(self.home,self.root))
        self.assertEqual(raw.state_root(self.home,self.root),self.state)
        self.assertFalse((self.root/'tavern-state').exists())
        explicit=self.config.pop('nora_tavern')
        self.write_config()
        (self.home/'nora-instance.json').write_text(json.dumps({'schema':1,'deployment':'core',
            'hermesHome':str(self.home),'noraHome':str(self.home),'installRoot':str(self.root),'port':18899}))
        self.assertEqual(raw.resolve_update_target(self.home,self.root),(self.home,self.root))
        self.config['nora_tavern']=explicit
        self.config['nora_tavern']['stateRoot']=str(self.base/'conflicting-data')
        self.write_config()
        with self.assertRaisesRegex(RuntimeError,'MCP'):
            raw.resolve_update_target(self.home,self.root)

    def test_installed_and_cold_resolvers_reject_bad_config_without_exposing_credentials(self):
        copied = self.base / 'cold-runner/updater/bootstrap.py'
        copied.parent.mkdir(parents=True)
        shutil.copy2(ROOT / 'ops/updater/bootstrap.py', copied)
        spec = importlib.util.spec_from_file_location('cold_config_redaction', copied)
        cold = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cold)
        sentinel = 'SYNTHETIC_CONFIG_CREDENTIAL'
        file = self.home / 'config.yaml'
        for payload in ((f'api_key: [{sentinel}\n').encode(),
                        (f'api_key: {sentinel}\n').encode() + b'\xff'):
            for resolve in (resolver().configuration, cold.instance_paths):
                with self.subTest(payload=payload[-1:], resolver=resolve.__name__):
                    file.write_bytes(payload)
                    with self.assertRaisesRegex(RuntimeError, '配置格式无效') as rejected:
                        resolve(self.home)
                    self.assertNotIn(sentinel, str(rejected.exception))
                    self.assertEqual(file.read_bytes(), payload)
                    self.assertFalse((self.home / 'installer').exists())
                    self.assertFalse((self.home / 'nora-instance.json').exists())

    def test_first_install_journal_can_restore_bound_external_metadata(self):
        spec = importlib.util.spec_from_file_location('cloud_first_install', ROOT / 'ops/installer/first_install.py')
        first = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(first)
        metadata = self.state / 'native-runtime/config.yaml'
        metadata.parent.mkdir()
        metadata.write_text('original: true\n')
        story = self.state / 'chat-sentinel.txt'
        story.write_text('keep original chat')
        journal = first.FirstInstallJournal.create(self.home, self.home, self.root, state=self.state)
        journal.prepare({'state': [metadata]}, manifest={})
        journal.apply_bytes(metadata, b'new: true\n')
        first.resume_first_install(journal.file, stop=lambda: {'offline': True})
        self.assertEqual(metadata.read_text(), 'original: true\n')
        self.assertEqual(story.read_text(), 'keep original chat')

    def test_external_state_first_install_resumes_after_config_exchange_gap(self):
        from ops.installer import first_install
        original = (self.home / 'config.yaml').read_bytes()
        journal = first_install.FirstInstallJournal.create(self.home, self.home, self.root, state=self.state)
        journal.prepare({'hermes': [self.home / 'config.yaml']}, manifest={})
        replace = first_install.os.replace
        class PowerLoss(BaseException):
            pass
        def exchange_then_interrupt(source, target):
            replace(source, target)
            if Path(source) == Path(first_install.filesystem_path(self.home / 'config.yaml')):
                raise PowerLoss()
        with patch.object(first_install.os, 'replace', side_effect=exchange_then_interrupt):
            with self.assertRaises(PowerLoss):
                journal.apply_bytes(self.home / 'config.yaml', original + b'new_setting: true\n')
        self.assertFalse((self.home / 'config.yaml').exists())
        saved = journal.backup_target(journal.record['targets'][0])
        saved.write_bytes(original + b'changed_backup: true\n')
        with self.assertRaisesRegex(RuntimeError, '配置备份已变化'):
            first_install.resume_first_install(journal.file, stop=lambda: {'offline': True})
        self.assertFalse((self.home / 'config.yaml').exists())
        saved.write_bytes(original)
        result = first_install.resume_first_install(journal.file, stop=lambda: {'offline': True})
        self.assertEqual(result['status'], 'restored')
        self.assertEqual((self.home / 'config.yaml').read_bytes(), original)

    def test_update_journal_restores_program_and_keeps_separate_story_data(self):
        spec = importlib.util.spec_from_file_location('cloud_update', ROOT / 'ops/updater/update.py')
        update = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(update)
        app = self.root / 'apps/tavern-runtime'
        app.mkdir(parents=True)
        (app / 'program.txt').write_text('original program')
        (self.state / 'chat.txt').write_text('original chat')
        prepared = self.base / 'prepared'
        prepared.mkdir()
        (prepared / 'program.txt').write_text('new program')
        backup = self.root / 'tavern-backups/owned'
        backup.mkdir(parents=True)
        receipts = self.root / 'tavern-updates'
        receipts.mkdir()
        (receipts / 'installed.json').write_text('{"version":"2.4.2"}')
        update.record_backup(self.root, backup, 'prepared')
        helper = update.recovery_module()
        with patch.object(update, '_standalone_execution', {'home': self.home, 'root': self.root}):
            update.copy_host_backup(self.home, self.root, backup, None)
            update.snapshot_agents(self.home, backup / 'agents-rollback')
            journal = helper.Journal.create(self.home, self.root, backup, [('app', prepared, app)],
                version='2.5.2', before={'scope': 'standalone-tavern', 'version': '2.4.2', 'running': False}, state=self.state)
            journal.seal_offline({'offline': True})
            journal.snapshot_state()
            journal.swap('app')
            result = helper.recover(self.home, self.root, stop=lambda *_: {'offline': True},
                                    resume=lambda *_: None, verify=lambda *_: {'version': '2.4.2', 'running': False})
        self.assertEqual(result['status'], 'restored')
        self.assertEqual((app / 'program.txt').read_text(), 'original program')
        self.assertEqual((self.state / 'chat.txt').read_text(), 'original chat')
        self.assertFalse((self.root / 'tavern-state').exists())


# test_cloud_lifecycle_cli.py
import socket


from .core_test_environment import resolve_node

ROOT = Path(__file__).resolve().parents[2]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class CloudLifecycleCliTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='nora-cloud-cli-')
        self.base = Path(self.temporary.name).resolve()
        self.home, self.root, self.state = [self.base / name for name in ('agent', 'programs', 'stories')]
        self.app = self.root / 'apps/tavern-runtime'
        self.app.mkdir(parents=True)
        self.home.mkdir()
        self.state.mkdir()
        contract = json.loads((ROOT / 'app/native-runtime.json').read_text())
        self.engine = self.app / contract['source_dir']
        self.engine.mkdir(parents=True)
        # A local HTTP fixture proves actual spawn/listener/ownership/stop.
        # Full engine and real user data are verified separately on Linux.
        (self.engine / 'server.js').write_text("""
const http=require('node:http');
const port=Number(process.argv[process.argv.indexOf('--port')+1]);
http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');
res.end(JSON.stringify({token:'fixture-token'}));}).listen(port,'127.0.0.1');
""", encoding='utf-8')
        shutil.copy2(ROOT / 'app/native_lifecycle.py', self.app)
        shutil.copy2(ROOT / 'app/native-runtime.json', self.app)
        operations = self.root / 'apps/tavern-ops'
        shutil.copytree(ROOT / 'ops/updater', operations / 'updater')
        (operations / 'installer').mkdir()
        for name in ('operation_cli.py', 'operation_control.py', 'error_diagnostics.py'):
            shutil.copy2(ROOT / 'ops/installer' / name, operations / 'installer' / name)
        (self.home / 'scripts').mkdir()
        self.entry = self.home / 'scripts/nora-instance.py'
        shutil.copy2(ROOT / 'ops/scripts/nora-instance.py', self.entry)
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            self.port = listener.getsockname()[1]
        self.config = {'nora_tavern': {'installRoot': str(self.root),
            'stateRoot': str(self.state), 'appRoot': str(self.app), 'port': self.port}}
        self.save_config()
        (self.state / 'native-runtime').mkdir()
        (self.state / 'native-runtime/config.yaml').write_text('listen: false\n')
        self.story = self.state / 'chat.jsonl'
        self.story.write_text('{"text":"preserve original story"}\n', encoding='utf-8')
        self.before = {file: file.read_bytes() for file in
                       (self.home / 'config.yaml', self.state / 'native-runtime/config.yaml', self.story)}
        self.env = {name: value for name, value in os.environ.items()
                    if not name.startswith(('NORA_OPERATION_', 'TAVERN_', 'NORA_TAVERN_'))}
        self.env.update(HERMES_HOME=str(self.home), TAVERN_NODE_EXECUTABLE=resolve_node(required=True))
        self.addCleanup(self.cleanup_runtime)

    def save_config(self):
        (self.home / 'config.yaml').write_text(yaml.safe_dump(self.config), encoding='utf-8')

    def cleanup_runtime(self):
        module = load('cloud_cli_cleanup', self.app / 'native_lifecycle.py')
        runtime = module.NativeRuntime(self.root, self.app, self.state,
            module.RuntimeContract.from_dict(json.loads((self.app / 'native-runtime.json').read_text())))
        runtime.stop_run(port=self.port)
        self.temporary.cleanup()

    def command(self, action, *, env=None, direct=False, extra=()):
        command = [sys.executable, '-B', str(self.app / 'native_lifecycle.py' if direct else self.entry), action]
        environment = {**self.env, **(env or {})}
        if direct:
            environment.update(TAVERN_DATA_ROOT=str(self.root), TAVERN_APP_DIR=str(self.app),
                               TAVERN_STATE_DIR=str(self.state))
            environment.update(env or {})
        return subprocess.run([*command, *extra], env=environment, capture_output=True, text=True, timeout=30)

    def successful(self, action):
        result = self.command(action)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_bound_cloud_cli_starts_reuses_restarts_and_stops_without_an_app(self):
        started = self.successful('start')
        self.assertTrue(started['health']['ok'])
        self.assertEqual(self.successful('start')['native_pid'], started['native_pid'])
        restarted = self.command('restart', direct=True, extra=('--port', str(self.port)))
        self.assertEqual(restarted.returncode, 0, restarted.stderr)
        self.assertNotEqual(json.loads(restarted.stdout)['native_pid'], started['native_pid'])
        self.assertEqual(self.successful('stop')['stopped'], ['native'])
        self.assertFalse(self.successful('status')['processes']['native'])
        for file, original in self.before.items():
            self.assertEqual(file.read_bytes(), original, str(file))

    def test_same_writer_lease_blocks_start_and_stop_but_status_remains_readable(self):
        locks = load('cloud_cli_lock', ROOT / 'ops/updater/runtime_lock.py')
        with locks.installation_lock(self.home / 'installer/operations', '.writer.lock'):
            for action in ('start', 'stop'):
                result = self.command(action)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('OPERATION_BUSY', result.stderr)
            self.successful('status')
        self.assertFalse((self.state / 'native-runtime/runs').exists())

    def test_python_writer_and_actual_node_updater_lock_exclude_each_other(self):
        script = self.base / 'node-writer.cjs'
        script.write_text("""
const lock=require(process.argv[2]);
const lease=lock.acquire({directory:process.argv[3],probe:process.argv[4]==='probe'});
console.log(JSON.stringify({busy:lease.busy}));
if(process.argv[4]==='probe')lease.release();
else { process.stdin.resume();process.stdin.on('end',()=>lease.release()); }
""")
        command = [resolve_node(required=True), str(script),
                   str(ROOT / 'ops/installer/desktop/os-lock.js'), str(self.home / 'installer')]
        child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            self.assertEqual(json.loads(child.stdout.readline()), {'busy': False})
            result = self.command('start')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('OPERATION_BUSY', result.stderr)
        finally:
            child.communicate(timeout=10)
            self.assertEqual(child.returncode, 0)
        locks = load('cross_language_writer', ROOT / 'ops/updater/runtime_lock.py')
        with locks.installation_lock(self.home / 'installer/operations', '.writer.lock'):
            probe = subprocess.run([*command, 'probe'], capture_output=True, text=True, check=True, timeout=10)
            self.assertEqual(json.loads(probe.stdout), {'busy': True})
        probe = subprocess.run([*command, 'probe'], capture_output=True, text=True, check=True, timeout=10)
        self.assertEqual(json.loads(probe.stdout), {'busy': False})

    def test_lost_delegation_and_desktop_record_never_fall_back_to_cloud_writer(self):
        result = self.command('start', env={'NORA_OPERATION_ID': 'invalid-guard'})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('OPERATION_CAPABILITY_REQUIRED', result.stderr)
        (self.home / 'nora-instance.json').write_text(json.dumps({'schema': 1,
            'noraHome': str(self.home), 'hermesHome': str(self.home),
            'installRoot': str(self.root), 'port': self.port}))
        result = self.command('start')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('OPERATION_ENTRY_UNSUPPORTED', result.stderr)
        self.assertFalse((self.home / 'installer').exists())

    def test_direct_cli_cannot_select_another_state_or_port(self):
        for env, extra in (({'TAVERN_STATE_DIR': str(self.base / 'other')}, ('--port', str(self.port))),
                           ({}, ('--port', str(self.port + 1 if self.port < 65535 else self.port - 1)))):
            result = self.command('start', direct=True, env=env, extra=extra)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('CONDITIONS_CHANGED', result.stderr)
        self.assertFalse((self.home / 'installer').exists())

    def test_pending_program_transaction_blocks_but_completed_history_and_changed_stories_do_not(self):
        directory = self.root / 'tavern-updates'
        directory.mkdir()
        journal = directory / 'transaction.json'
        journal.write_text(json.dumps({'schema': 1, 'status': 'prepared'}))
        result = self.command('start')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('RECOVERY_REQUIRED', result.stderr)
        # Prepared resources/data backups are not unfinished program writes.
        record = {'schema': 1, 'status': 'prepared', 'recoveryPlan': {'schema': 1,
            'hermesHome': str(self.home), 'installRoot': str(self.root),
            'targets': [{'phase': 'pending'}], 'state': {'phase': 'saved', 'savedDigest': 'changed-user-backup'}}}
        journal.write_text(json.dumps(record))
        self.assertTrue(self.successful('start')['health']['ok'])
        self.successful('stop')
        record['recoveryPlan']['targets'][0]['phase'] = 'moving-old'
        journal.write_text(json.dumps(record))
        result = self.command('start')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('RECOVERY_REQUIRED', result.stderr)
        journal.write_text(json.dumps({'schema': 1, 'status': 'committed', 'backup': str(self.base / 'removed-backup')}))
        self.story.write_text('user changed their story\n', encoding='utf-8')
        self.assertTrue(self.successful('start')['health']['ok'])
        self.successful('stop')
        self.assertEqual(self.story.read_text(), 'user changed their story\n')


# test_cloud_volume_recovery.py
ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('cloud_volume_recovery', ROOT / 'ops/installer/update_recovery.py')
RECOVERY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RECOVERY)


class CloudVolumeRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='nora-core-volume-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        if not Path('/dev/shm').is_dir() or not os.access('/dev/shm', os.W_OK):
            self.skipTest('A second writable native filesystem is required')
        if Path('/dev/shm').stat().st_dev == self.base.stat().st_dev:
            self.skipTest('The native fixture needs two distinct filesystems')
        self.other = tempfile.TemporaryDirectory(prefix='nora-data-volume-', dir='/dev/shm')
        self.addCleanup(self.other.cleanup)
        self.volume = Path(self.other.name)
        self.home, self.state, self.root = self.volume/'agent', self.volume/'stories', self.base/'programs'
        for path in (self.home, self.state, self.root):path.mkdir()
        self.config = self.home/'config.yaml'
        self.config.write_text(yaml.safe_dump({'nora_tavern': {
            'installRoot': str(self.root), 'stateRoot': str(self.state), 'port': 18899}}))
        self.story = self.state/'story.txt'
        self.story.write_text('original story')
        self.app = self.root/'apps/tavern-runtime'
        self.skill = self.home/'skills/creative/tavern'
        for path in (self.app, self.skill):
            path.mkdir(parents=True)
            (path/'code.txt').write_text('old code')
        self.backup = self.root/'tavern-backups/fixture'
        (self.backup/'host/update-receipts').mkdir(parents=True)
        (self.backup/'agents-rollback').mkdir()
        updates = self.root/'tavern-updates'
        updates.mkdir()
        receipt = {'version': '2.4.2'}
        for path in (updates/'installed.json', self.backup/'host/update-receipts/installed.json'):
            path.write_text(json.dumps(receipt))
        shutil.copy2(self.config, self.backup/'host/config.yaml')
        (self.backup/RECOVERY.RECEIPT).write_text(json.dumps({
            'schema': 'nora-update-backup/1', 'owner': 'nora-tavern-updater',
            'installRoot': str(self.root), 'backupId': self.backup.name, 'status': 'prepared'}))
        self.sources = []
        for name, target in (('app', self.app), ('skill-creative-tavern', self.skill)):
            source = self.base/('new-'+name)
            source.mkdir()
            (source/'code.txt').write_text('new code')
            self.sources.append((name, source, target))

    def journal(self):
        return RECOVERY.Journal.create(self.home,self.root,self.backup,self.sources,
            version='2.5.8',before={'scope':'standalone-tavern','version':'2.4.2','running':False},state=self.state)

    def recover(self):
        return RECOVERY.recover(self.home,self.root,stop=lambda *_:{'offline':True},
            resume=lambda *_:None,verify=lambda *_:{'version':'2.4.2','running':False})

    def test_snapshot_program_config_and_data_recovery_across_real_volumes(self):
        original = self.config.read_bytes()
        journal = self.journal()
        journal.seal_offline({'offline':True})
        journal.snapshot_state()
        for name,_,_ in self.sources:journal.swap(name)
        journal.mark_metadata([self.config])
        value=yaml.safe_load(original)
        value['model']={'provider':'custom','default':'new'}
        self.config.write_text(yaml.safe_dump(value))
        journal.finish_metadata([self.config])
        (self.state/'new-cache.txt').write_text('runtime change')
        self.assertEqual(self.recover()['status'],'restored')
        self.assertEqual(self.config.read_bytes(),original)
        self.assertEqual(self.story.read_text(),'original story')
        self.assertEqual((self.state/'new-cache.txt').read_text(),'runtime change')
        for path in (self.app,self.skill):self.assertEqual((path/'code.txt').read_text(),'old code')
        self.assertNotEqual(self.root.stat().st_dev,self.state.stat().st_dev)
        self.assertFalse((self.root/'tavern-state').exists())
        # Re-reading the durable transaction is required, not just in-memory success.
        self.assertEqual(RECOVERY.load(self.home,self.root).record['status'],'restored')

    def test_migration_swap_and_interrupted_restore_resume_across_real_volumes(self):
        journal=self.journal()
        journal.seal_offline({'offline':True})
        prepared=self.base/'prepared-state'
        shutil.copytree(self.state,prepared)
        (prepared/'converted.txt').write_text('converted representation')
        journal.apply_state(prepared)
        self.assertTrue((self.state/'converted.txt').exists())
        replace=RECOVERY.os.replace
        failed=False
        def interrupted(source,target):
            nonlocal failed
            if Path(source)==journal.state_backup() and Path(target)==self.state and not failed:
                failed=True
                raise OSError('simulated interruption before original state publication')
            return replace(source,target)
        with patch.object(RECOVERY.os,'replace',side_effect=interrupted):
            with self.assertRaisesRegex(OSError,'simulated interruption'):self.recover()
        self.assertTrue(failed)
        self.assertEqual(self.recover()['status'],'restored')
        self.assertEqual(self.story.read_text(),'original story')
        self.assertFalse((self.state/'converted.txt').exists())

    def test_target_volume_backup_cleanup_requires_unchanged_owned_evidence(self):
        journal=self.journal()
        journal.seal_offline({'offline':True})
        journal.snapshot_state()
        journal.swap('skill-creative-tavern')
        journal.seal_volume_backups()
        state_workspace=journal.state_backup().parent
        changed=state_workspace/'user-added.txt'
        changed.write_text('keep unknown evidence')
        with self.assertRaisesRegex(RuntimeError,'已变化'):
            RECOVERY.retire_volume_backups(self.home,self.root,self.backup,self.state)
        self.assertTrue(changed.exists())
        changed.unlink()
        RECOVERY.retire_volume_backups(self.home,self.root,self.backup,self.state)
        self.assertFalse(state_workspace.exists())
        self.assertEqual(self.story.read_text(),'original story')
        self.assertEqual((self.skill/'code.txt').read_text(),'new code')

    def test_config_restore_resumes_after_its_own_archive_rename(self):
        original = self.config.read_bytes()
        journal = self.journal()
        journal.seal_offline({'offline': True})
        journal.snapshot_state()
        journal.mark_metadata([self.config])
        value = yaml.safe_load(original)
        value['model'] = {'default': 'owned-new-model'}
        self.config.write_text(yaml.safe_dump(value))
        journal.finish_metadata([self.config])
        replace = RECOVERY.os.replace
        interrupted = False
        def archive_then_interrupt(source, target):
            nonlocal interrupted
            replace(source, target)
            if Path(source) == self.config and not interrupted:
                interrupted = True
                raise OSError('interrupted after owned configuration archive')
        with patch.object(RECOVERY.os, 'replace', side_effect=archive_then_interrupt):
            with self.assertRaisesRegex(OSError, 'owned configuration archive'):
                self.recover()
        self.assertTrue(interrupted)
        self.assertFalse(self.config.exists())
        saved = self.backup / 'host/config.yaml'
        saved.write_bytes(original + b'changed_backup: true\n')
        with self.assertRaisesRegex(RuntimeError, '备份.*变化'):
            self.recover()
        self.assertFalse(self.config.exists())
        self.assertEqual(self.story.read_text(), 'original story')
        saved.write_bytes(original)
        self.assertEqual(self.recover()['status'], 'restored')
        self.assertEqual(self.config.read_bytes(), original)
        self.assertEqual(self.story.read_text(), 'original story')


if __name__ == '__main__':
    unittest.main()
