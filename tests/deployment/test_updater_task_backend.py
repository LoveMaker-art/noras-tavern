"""Standalone task adapter uses existing identity checks and journal ownership."""
import importlib.util
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


class UpdaterTaskBackendTests(unittest.TestCase):
    def setUp(self):
        env_patch = patch.dict(os.environ, {}, clear=False)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.temporary = tempfile.TemporaryDirectory(prefix='nora-task-backend-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.backend = load('task_backend_test', 'ops/updater/task_backend.py')
        self.update = load('task_backend_updater_test', 'ops/updater/update.py')
        self.home = self.root / 'hermes'
        self.home.mkdir()
        self.args = SimpleNamespace(nora_home=self.root, hermes_home=self.home,
            install_root=self.root, port=18999, operation_id='575d9fda-ed38-4b96-93fd-3b39a34148e7')

    def identity(self):
        app = self.root / 'apps/tavern-runtime'
        app.mkdir(parents=True)
        (app / 'program.js').write_text('original program')
        metadata = self.root / 'tavern-updates'
        metadata.mkdir()
        manifest = {'schema': 'tavern-release/v2', 'commit': 'a' * 40, 'versions': {'tavern': '2.4.2'},
            'artifacts': {'app/program.js': self.update.file_sha(app / 'program.js')}}
        (metadata / 'installed-manifest.json').write_text(json.dumps(manifest))
        receipt = {'schema': 2, 'version': '2.4.2', 'commit': 'a' * 40,
            'releaseManifestSha256': self.update.file_sha(metadata / 'installed-manifest.json')}
        (metadata / 'installed.json').write_text(json.dumps(receipt))
        return app, metadata

    def test_fixed_standalone_target_uses_publication_batch_separate_from_core_version(self):
        from contextlib import nullcontext
        release = self.root / 'release'
        release.mkdir()
        self.args.command = 'update'
        self.args.release_dir = release
        self.args.manifest_sha256 = None
        self.args.target_commit = 'b' * 40
        self.args.allow_candidate = False
        for publication, requested, allowed in [(None, 'v2.5.2', True),
                ({'schema': 'nora-component-publication/1', 'tag': 'v2.5.3'}, 'v2.5.3', True),
                ({'schema': 'nora-component-publication/1', 'tag': 'v2.5.3'}, 'v2.5.2', False)]:
            with self.subTest(publication=publication, requested=requested):
                manifest = {'versions': {'tavern': '2.5.2'}, 'commit': 'b' * 40}
                if publication:
                    manifest['publication'] = publication
                (release / 'release-manifest.json').write_text(json.dumps(manifest))
                self.args.tag = requested
                with patch.object(self.backend, 'updater', return_value=self.update), \
                        patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                        patch.object(self.backend, 'require_owner'), \
                        patch.object(self.update, 'guarded_standalone_execution', return_value=nullcontext()), \
                        patch.object(self.update._operation_control, 'managed_run') as run, \
                        patch.object(self.backend, 'verify_committed', return_value={'updateVerified': True}):
                    if allowed:
                        self.assertTrue(self.backend.execute(self.args)['updateVerified'])
                        run.assert_called_once()
                    else:
                        with self.assertRaisesRegex(RuntimeError, '固定发布身份'):
                            self.backend.execute(self.args)
                        run.assert_not_called()

    def test_status_requires_receipt_manifest_and_program_without_reading_worlds(self):
        app, metadata = self.identity()
        unreadable = self.root / 'tavern-state/native/default-user/nora-world-core/worlds/legacy.json'
        unreadable.parent.mkdir(parents=True)
        unreadable.write_text('invalid historical world')
        runtime = SimpleNamespace(verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}})
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime):
            current = self.backend.status(self.args, self.update)
            self.assertIsNone(current['worldVerification'])
            self.assertEqual(unreadable.read_text(),'invalid historical world')
            self.assertIsNone(current['gatewayRunning'])
            self.assertFalse(current['gatewayManaged'])
            (app / 'program.js').write_text('damaged but still healthy')
            with self.assertRaisesRegex(RuntimeError, '程序文件'):
                self.backend.status(self.args, self.update)
            (app / 'program.js').write_text('original program')
            receipt = json.loads((metadata / 'installed.json').read_text())
            receipt['commit'] = 'b' * 40
            (metadata / 'installed.json').write_text(json.dumps(receipt))
            with self.assertRaisesRegex(RuntimeError, '收据'):
                self.backend.status(self.args, self.update)

    def test_completed_legacy_journal_allows_new_task_only_after_real_installation_verification(self):
        app, metadata = self.identity()
        transaction = metadata / 'transaction.json'
        legacy = {'schema': 1, 'status': 'committed', 'version': '2.4.2',
            'backup': str(self.root / 'unavailable-historical-backup/old-update')}
        transaction.write_text(json.dumps(legacy))
        saved = transaction.read_bytes()
        runtime = SimpleNamespace(verify_install=lambda: None,
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}})
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime):
            effects = self.backend.effects(self.args, self.update)
            self.assertEqual(effects['effectState'], 'untouched')
            self.assertEqual(effects['recoveryOutcome'], 'not-required')
            self.assertFalse(effects['canResume'])
            self.assertEqual(transaction.read_bytes(), saved)
            (app / 'program.js').write_text('damaged but healthy process')
            with self.assertRaisesRegex(RuntimeError, '程序文件'):
                self.backend.effects(self.args, self.update)
            (app / 'program.js').write_text('original program')
            transaction.write_text(json.dumps({**legacy, 'version': '2.4.1'}))
            with self.assertRaisesRegex(RuntimeError, '历史事务'):
                self.backend.effects(self.args, self.update)

    def test_pending_or_malformed_journals_never_use_completed_legacy_acceptance(self):
        _, metadata = self.identity()
        legacy = {'schema': 1, 'status': 'committed', 'version': '2.4.2', 'backup': str(self.root / 'old/backup')}
        for record in ({**legacy, 'status': 'prepared'}, {**legacy, 'status': 'restored'},
                {**legacy, 'recoveryPlan': None}, {**legacy, 'operationId': self.args.operation_id}):
            with self.subTest(record=record), \
                    patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                    patch.object(self.backend, 'status', side_effect=AssertionError('must retain strict recovery path')):
                (metadata / 'transaction.json').write_text(json.dumps(record))
                effects = self.backend.effects(self.args, self.update)
                self.assertEqual(effects['effectState'], 'unknown')
                self.assertEqual(effects['recoveryOutcome'], 'recovery-required')

    def test_closed_prior_task_uses_current_program_not_obsolete_backup_or_story_checksums(self):
        app, metadata = self.identity()
        runtime = SimpleNamespace(verify_install=lambda: None,
            status=lambda: {'port': 18999, 'processes': {'native': False}, 'health': {'ok': False}})
        record = {'schema': 1, 'status': 'committed', 'version': '2.4.2',
            'operationId': 'b2dd5218-6375-453a-bc40-e20e20312344', 'backup': str(self.root / 'removed-backup'),
            'recoveryPlan': {'schema': 1, 'hermesHome': str(self.home), 'installRoot': str(self.root),
                'before': {'scope': 'standalone-tavern', 'version': '2.4.2', 'running': True}}}
        file = metadata / 'transaction.json'
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime):
            for state in ('committed', 'restored'):
                file.write_text(json.dumps({**record, 'status': state}))
                before = file.read_bytes()
                effects = self.backend.effects(self.args, self.update)
                self.assertEqual(effects['effectState'], 'untouched')
                self.assertEqual(effects['recoveryOutcome'], 'not-required')
                self.assertEqual(file.read_bytes(), before)
            (app / 'program.js').write_text('wrong current program')
            with self.assertRaisesRegex(RuntimeError, '程序文件'):
                self.backend.effects(self.args, self.update)

    def test_own_or_foreign_incomplete_history_cannot_borrow_closed_prior_task_admission(self):
        _, metadata = self.identity()
        record = {'schema': 1, 'status': 'committed', 'version': '2.4.2',
            'operationId': self.args.operation_id, 'backup': str(self.root / 'missing'),
            'recoveryPlan': {'schema': 1, 'hermesHome': str(self.home), 'installRoot': str(self.root),
                'before': {'scope': 'standalone-tavern', 'version': '2.4.2'}}}
        for previous in (record, {**record, 'status': 'prepared', 'operationId': 'other'},
                         {**record, 'operationId': 'other', 'recoveryPlan': {**record['recoveryPlan'], 'installRoot': '/other'}}):
            with self.subTest(previous=previous), \
                    patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                    patch.object(self.backend, 'status', side_effect=AssertionError('strict recovery remains required')):
                (metadata / 'transaction.json').write_text(json.dumps(previous))
                self.assertEqual(self.backend.effects(self.args, self.update)['effectState'], 'unknown')

    def test_legacy_journal_change_during_read_only_verification_is_rejected(self):
        _, metadata = self.identity()
        transaction = metadata / 'transaction.json'
        legacy = {'schema': 1, 'status': 'committed', 'version': '2.4.2', 'backup': str(self.root / 'old/backup')}
        transaction.write_text(json.dumps(legacy))
        def changed(*_args, **_kwargs):
            transaction.write_text(json.dumps({**legacy, 'status': 'prepared'}))
            return {'version': '2.4.2'}
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.backend, 'status', side_effect=changed):
            with self.assertRaisesRegex(RuntimeError, '历史事务'):
                self.backend.effects(self.args, self.update)

    def test_guarded_standalone_context_keeps_children_under_the_existing_owner(self):
        gate = SimpleNamespace(operation_id=self.args.operation_id, owner_epoch=7, assert_active=lambda: None)
        with patch.object(self.update, 'resolve_update_target', return_value=(self.home, self.root)), \
                patch.object(self.update._operation_control, 'require_operation', return_value=gate), \
                patch.object(self.update._operation_control, 'managed_run', return_value='owned child') as run, \
                patch.object(self.update.subprocess, 'Popen', side_effect=AssertionError('unguarded child')):
            with self.update.guarded_standalone_execution(self.home, self.root):
                self.assertTrue(self.update._standalone_execution['guarded'])
                self.assertEqual(self.update.standalone_run(['owned-command'], check=True), 'owned child')
                with self.assertRaisesRegex(RuntimeError, '第二个执行者'):
                    with self.update.guarded_standalone_execution(self.home, self.root):
                        pass
            self.assertIsNone(self.update._standalone_execution)
            run.assert_called_once()
        with patch.object(self.update._operation_control, 'require_operation', side_effect=RuntimeError('guard lost')):
            with self.assertRaisesRegex(RuntimeError, 'guard lost'):
                with self.update.guarded_standalone_execution(self.home, self.root):
                    pass

    def test_standalone_children_never_escape_the_task_owner(self):
        lease = SimpleNamespace(closed=False, fileno=lambda: 123)
        child = SimpleNamespace(returncode=0, communicate=lambda **_options: ('', ''))
        for state in (None, {'home': self.home, 'root': self.root, 'lock': lease}):
            with self.subTest(state=state), \
                    patch.object(self.update, '_standalone_execution', state), \
                    patch.object(self.update.subprocess, 'Popen', return_value=child) as spawn, \
                    patch.object(self.update._operation_control, 'managed_run') as delegated:
                with self.assertRaisesRegex(RuntimeError, '现有任务'):
                    self.update.standalone_run(['maintenance-command'], check=True)
                spawn.assert_not_called()
                delegated.assert_not_called()

    def test_preflight_preserves_damaged_program_for_transactional_repair_but_rejects_bad_receipt(self):
        app, metadata = self.identity()
        (app / 'program.js').write_text('damaged program awaiting replacement')
        chat = self.root / 'tavern-state/native/default-user/chats/story.jsonl'
        chat.parent.mkdir(parents=True)
        chat.write_text('original chat remains here')
        runtime = SimpleNamespace(verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': False}, 'health': {'ok': False}})
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime):
            current = self.backend.status(self.args, self.update, verify=False)
            self.assertEqual(current['version'], '2.4.2')
            self.assertIsNone(current['worldVerification'])
            self.assertEqual(chat.read_text(), 'original chat remains here')
            self.assertEqual((app / 'program.js').read_text(), 'damaged program awaiting replacement')
            self.assertFalse((metadata / 'transaction.json').exists())
            with self.assertRaisesRegex(RuntimeError, '程序文件'):
                self.backend.status(self.args, self.update)
            receipt = json.loads((metadata / 'installed.json').read_text())
            receipt['commit'] = 'b' * 40
            (metadata / 'installed.json').write_text(json.dumps(receipt))
            with self.assertRaisesRegex(RuntimeError, '收据'):
                self.backend.status(self.args, self.update, verify=False)

    def test_current_version_acceptance_is_guarded_checks_real_files_and_does_not_create_a_journal(self):
        app, _ = self.identity()
        self.args.command = 'verify-current-update'
        self.args.version = 'v2.4.2'
        gate = SimpleNamespace(operation_id=self.args.operation_id, owner_epoch=7, assert_active=lambda: None)
        runtime = SimpleNamespace(verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}})
        with patch.object(self.backend, 'updater', return_value=self.update), \
                patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'resolve_update_target', return_value=(self.home, self.root)), \
                patch.object(self.update._operation_control, 'require_operation', return_value=gate), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime):
            result = self.backend.execute(self.args)
            self.assertTrue(result['noUpdate'])
            self.assertTrue(result['updateVerified'])
            self.assertFalse((self.root / 'tavern-updates/transaction.json').exists())
            self.args.version = '2.5.2'
            with self.assertRaisesRegex(RuntimeError, '固定验收版本'):
                self.backend.execute(self.args)
            self.args.version = '2.4.2'
            (app / 'program.js').write_text('wrong bytes')
            with self.assertRaisesRegex(RuntimeError, '程序文件'):
                self.backend.execute(self.args)

    def test_guarded_standalone_journal_keeps_operation_identity_and_recovers_real_program_bytes(self):
        app, _ = self.identity()
        state = self.root / 'tavern-state/native/default-user/chats/chat.jsonl'
        state.parent.mkdir(parents=True)
        state.write_text('original chat')
        gate = SimpleNamespace(operation_id=self.args.operation_id, owner_epoch=7, assert_active=lambda: None)
        helper = self.update.recovery_module()
        backup = self.root / 'tavern-backups/owned'
        backup.mkdir(parents=True)
        self.update.record_backup(self.root, backup, 'prepared')
        self.update.copy_host_backup(self.home, self.root, backup, None)
        self.update.snapshot_agents(self.home, backup / 'agents-rollback')
        stage = self.root / 'prepared'
        stage.mkdir()
        (stage / 'program.js').write_text('replacement')
        with patch.object(sys, '_nora_operation_delegate', gate, create=True), \
                patch.object(self.update, 'resolve_update_target', return_value=(self.home, self.root)):
            with self.update.guarded_standalone_execution(self.home, self.root):
                journal = helper.Journal.create(self.home, self.root, backup, [('app', stage, app)], version='2.5.2',
                    before={'scope': 'standalone-tavern', 'version': '2.4.2', 'running': False}, state=self.root / 'tavern-state')
                self.assertEqual(journal.record['operationId'], gate.operation_id)
                self.assertEqual(journal.record['ownerEpoch'], gate.owner_epoch)
                journal.seal_offline({'offline': True})
                journal.snapshot_state()
                journal.swap('app')
                self.assertEqual((app / 'program.js').read_text(), 'replacement')
                restored = helper.recover(self.home, self.root, stop=lambda *_: {'offline': True}, resume=lambda *_: None,
                    verify=lambda *_: {'version': '2.4.2', 'running': False})
                self.assertEqual(restored['status'], 'restored')
                self.assertEqual((app / 'program.js').read_text(), 'original program')
                self.assertEqual(state.read_text(), 'original chat')
                self.assertEqual(helper.effects(self.home, self.root)['recoveryOutcome'], 'restored-and-verified')

    def test_previously_offline_installation_is_stopped_after_temporary_acceptance(self):
        stopped = []
        runtime = SimpleNamespace(stop_run=lambda: stopped.append(True))
        with patch.object(self.update, 'standalone_runtime', return_value=runtime), \
                patch.object(self.update, 'standalone_snapshot', return_value={'running': False}):
            self.update.restore_standalone_running_state(self.root, {'running': False})
            self.assertEqual(stopped, [True])
            self.update.restore_standalone_running_state(self.root, {'running': True})
            self.assertEqual(stopped, [True])
        with patch.object(self.update, 'standalone_runtime', return_value=runtime), \
                patch.object(self.update, 'standalone_snapshot', return_value={'running': True}):
            with self.assertRaisesRegex(RuntimeError, '停止状态'):
                self.update.restore_standalone_running_state(self.root, {'running': False})

    def test_shared_root_evidence_stays_outside_replaceable_program_tree_and_preserves_user_bytes(self):
        chat = self.root / 'tavern-state/native/default-user/chats/story.jsonl'
        chat.parent.mkdir(parents=True)
        chat.write_text('user story remains unchanged')
        before = self.update.file_sha(chat)
        evidence = self.update._operation_evidence
        saved = evidence.freeze(RuntimeError('temporary failure'), nora_home=self.root,
            operation_id=self.args.operation_id, install_root=self.root / 'apps')
        file = self.root / 'installer/operations' / self.args.operation_id / 'evidence/python.json'
        self.assertTrue(file.is_file())
        self.assertEqual(json.loads(file.read_text())['operationId'], self.args.operation_id)
        self.assertFalse(any(reason.startswith('save_failed:') for reason in saved.get('missingReasons', [])))
        self.assertEqual(self.update.file_sha(chat), before)
        with self.assertRaisesRegex(ValueError, '恢复目录之外'):
            evidence.operation_directory(self.root, operation_id=self.args.operation_id,
                installer_directory=self.root / 'apps/installer', install_root=self.root / 'apps')
        self.assertFalse((self.root / 'apps/installer').exists())

    def test_native_process_discovery_uses_the_existing_cross_platform_reader(self):
        app, _ = self.identity()
        (app / 'native-runtime.json').write_text('{}')
        records = [{'pid': 7711, 'script': str(app / 'engine/sillytavern/server.js')}]
        reader = SimpleNamespace(find_processes=lambda script: records)
        with patch.object(self.update, 'module_at', return_value=reader) as loaded:
            self.assertEqual(self.update.process_rows(app), [7711])
            self.assertEqual(loaded.call_args.args[1], self.update.HERE / 'runtime_process.py')

    def test_native_stop_uses_existing_runtime_ownership_and_refuses_unconfirmed_shutdown(self):
        app, _ = self.identity()
        (app / 'native-runtime.json').write_text('{}')
        (app / 'native_lifecycle.py').write_text('')
        stopped = []
        runtime = SimpleNamespace(stop_run=lambda: stopped.append(True))
        with patch.object(self.update, 'standalone_runtime', return_value=runtime), \
                patch.object(self.update, 'process_rows', side_effect=[[7711], []]), \
                patch.object(self.update.os, 'kill', side_effect=AssertionError('native stop escaped ownership')):
            self.assertEqual(self.update.stop_unmanaged(app), [7711])
            self.assertEqual(stopped, [True])
        with patch.object(self.update, 'standalone_runtime', return_value=runtime), \
                patch.object(self.update, 'process_rows', return_value=[7711]):
            with self.assertRaisesRegex(RuntimeError, '仍有'):
                self.update.stop_unmanaged(app)

    def _setup_landed_2x_failed_transaction(self, *, tx_status='failed', drift_st_dev=True,
                                            installed_version='2.7.3', old_op_id='11111111-1111-4111-8111-111111111111'):
        helper = self.update.recovery_module()
        (self.home / 'skills').mkdir(parents=True, exist_ok=True)
        (self.home / 'config.yaml').write_text('model: old\n')
        (self.home / 'AGENTS.md').write_text('old agents\n')
        app = self.root / 'apps/tavern-runtime'
        ops = self.root / 'apps/tavern-ops'
        mcp = self.root / 'apps/nora-mcp'
        skill = self.home / 'skills/system/tavern-updater'
        for folder, filename, old_text in (
            (app, 'program.js', 'old app 2.7.2'),
            (ops, 'runner.py', 'old ops 2.7.2'),
            (mcp, 'server.js', 'old mcp 2.7.2'),
            (skill, 'SKILL.md', 'old skill 2.7.2'),
        ):
            folder.mkdir(parents=True, exist_ok=True)
            (folder / filename).write_text(old_text)
        metadata = self.root / 'tavern-updates'
        metadata.mkdir(parents=True, exist_ok=True)
        (metadata / 'installed.json').write_text(json.dumps({'schema': 2, 'version': '2.7.2', 'commit': '0' * 40}))
        backup = self.root / 'tavern-backups/20261124-2.7.3-deadbeef'
        backup.mkdir(parents=True)
        self.update.record_backup(self.root, backup, 'prepared')
        self.update.copy_host_backup(self.home, self.root, backup, None)
        self.update.snapshot_agents(self.home, backup / 'agents-rollback')
        stage = self.root / 'staged-273'
        swaps = []
        for name, target, filename, new_text in (
            ('app', app, 'program.js', 'new app 2.7.3'),
            ('ops', ops, 'runner.py', 'new ops 2.7.3'),
            ('nora-mcp', mcp, 'server.js', 'new mcp 2.7.3'),
            ('skill-system-tavern-updater', skill, 'SKILL.md', 'new skill 2.7.3'),
        ):
            src = stage / name
            src.mkdir(parents=True, exist_ok=True)
            (src / filename).write_text(new_text)
            swaps.append((name, src, target))
        gate = SimpleNamespace(operation_id=old_op_id, owner_epoch=3, assert_active=lambda: None)
        with patch.object(sys, '_nora_operation_delegate', gate, create=True):
            journal = helper.Journal.create(
                self.home, self.root, backup, swaps, version='2.7.3',
                before={'scope': 'standalone-tavern', 'version': '2.7.2', 'running': False})
            for name, _, _ in swaps:
                journal.swap(name)
            journal.save(tx_status)
        if drift_st_dev:
            record = json.loads(journal.file.read_text(encoding='utf-8'))
            real_dev = (backup / 'trees/app').lstat().st_dev
            old_dev = 11113 if real_dev != 11113 else 11114
            for item in record['recoveryPlan']['targets']:
                item['oldIdentity'] = [old_dev, item['oldIdentity'][1]]
                item['newIdentity'] = [old_dev, item['newIdentity'][1]]
            helper.atomic_json(journal.file, record)
        # Write matching installed-manifest.json and installed.json for the landed version.
        manifest = {
            'schema': 'tavern-release/v2',
            'commit': 'b' * 40,
            'versions': {'tavern': installed_version},
            'artifacts': {
                'app/program.js': self.update.file_sha(app / 'program.js'),
                'ops/runner.py': self.update.file_sha(ops / 'runner.py'),
                'nora-mcp/server.js': self.update.file_sha(mcp / 'server.js'),
            },
        }
        (metadata / 'installed-manifest.json').write_text(json.dumps(manifest))
        receipt = {
            'schema': 2,
            'version': installed_version,
            'commit': 'b' * 40,
            'releaseManifestSha256': self.update.file_sha(metadata / 'installed-manifest.json'),
        }
        (metadata / 'installed.json').write_text(json.dumps(receipt))
        return app, metadata, backup, journal.file

    def test_prior_landed_failed_2x_transaction_with_st_dev_drift_admits_new_task(self):
        _, _, _, tx_file = self._setup_landed_2x_failed_transaction(tx_status='failed', drift_st_dev=True)
        before_bytes = tx_file.read_bytes()
        runtime = SimpleNamespace(
            verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}},
        )
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime):
            observed = self.backend.effects(self.args, self.update)
        self.assertEqual(observed['effectState'], 'untouched', observed)
        self.assertEqual(observed['recoveryOutcome'], 'not-required', observed)
        self.assertFalse(observed['canRecover'])
        self.assertFalse(observed['canResume'])
        self.assertEqual(observed['reason'], 'prior_landed_installation_verified')
        self.assertEqual(tx_file.read_bytes(), before_bytes)

    def test_prior_landed_failed_transaction_missing_any_evidence_blocks_with_can_recover_true(self):
        runtime_ok = SimpleNamespace(
            verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}},
        )
        runtime_err = SimpleNamespace(
            verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'inspection_error': 'process owner mismatch'},
        )
        for case in ('moving-old', 'empty-targets', 'metadata-restored', 'old-receipt-version', 'damaged-program', 'inspection-error', 'concurrent-tx-change'):
            with self.subTest(case=case):
                self.setUp()
                app, metadata, _, tx_file = self._setup_landed_2x_failed_transaction(
                    tx_status='failed',
                    drift_st_dev=True,
                    installed_version='2.7.2' if case == 'old-receipt-version' else '2.7.3',
                )
                if case == 'moving-old':
                    record = json.loads(tx_file.read_text(encoding='utf-8'))
                    record['recoveryPlan']['targets'][0]['phase'] = 'moving-old'
                    tx_file.write_text(json.dumps(record))
                elif case == 'empty-targets':
                    record = json.loads(tx_file.read_text(encoding='utf-8'))
                    record['recoveryPlan']['targets'] = []
                    record['recoveryPlan']['metadataPhase'] = 'applying'
                    tx_file.write_text(json.dumps(record))
                elif case == 'metadata-restored':
                    record = json.loads(tx_file.read_text(encoding='utf-8'))
                    record['recoveryPlan']['metadataPhase'] = 'restored'
                    tx_file.write_text(json.dumps(record))
                elif case == 'damaged-program':
                    (app / 'program.js').write_text('corrupted partial file')

                active_runtime = runtime_err if case == 'inspection-error' else runtime_ok
                real_status = self.backend.status

                def mutating_status(args, upd, *, verify=True):
                    result = real_status(args, upd, verify=verify)
                    record = json.loads(tx_file.read_text(encoding='utf-8'))
                    record['concurrentProbe'] = True
                    tx_file.write_text(json.dumps(record))
                    return result

                with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                        patch.object(self.update, 'standalone_runtime', return_value=active_runtime):
                    if case == 'concurrent-tx-change':
                        with patch.object(self.backend, 'status', side_effect=mutating_status):
                            observed = self.backend.effects(self.args, self.update)
                    else:
                        observed = self.backend.effects(self.args, self.update)
                self.assertEqual(observed['effectState'], 'changed', observed)
                self.assertEqual(observed['recoveryOutcome'], 'recovery-required', observed)
                self.assertTrue(observed['canRecover'], observed)
                self.assertFalse(observed['canResume'])

        # Criterion 1 failure (tampered backup under st_dev drift) must remain fail-closed unknown.
        self.setUp()
        _, _, backup, _ = self._setup_landed_2x_failed_transaction(tx_status='failed', drift_st_dev=True)
        (backup / 'trees/app/program.js').write_text('tampered backup bytes')
        with patch.object(self.backend, 'roots', return_value=(self.home, self.root, self.root)), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime_ok):
            observed = self.backend.effects(self.args, self.update)
        self.assertEqual(observed['effectState'], 'unknown', observed)
        self.assertEqual(observed['recoveryOutcome'], 'recovery-required', observed)
        self.assertFalse(observed['canRecover'], observed)
        self.assertFalse(observed['canResume'])

    def test_update_install_archives_verified_landed_prior_transaction_to_superseded(self):
        _, _, backup, tx_file = self._setup_landed_2x_failed_transaction(tx_status='failed', drift_st_dev=True)
        old_tx = json.loads(tx_file.read_text(encoding='utf-8'))
        release_dir = self.root / 'release-300'
        release_dir.mkdir()
        vanilla_manifest = {'versions': {'tavern': '3.0.0-beta.17'}, 'commit': 'c' * 40, 'vanillaSt': {'version': '1.19.1'}}
        runtime_ok = SimpleNamespace(
            verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}},
        )
        new_gate = SimpleNamespace(operation_id=self.args.operation_id, owner_epoch=4, assert_active=lambda: None)
        bundle_mod = load('task_backend_bundle_test', 'ops/updater/bundle.py')
        with patch.object(sys, '_nora_operation_delegate', new_gate, create=True), \
                patch.dict(sys.modules, {'bundle': bundle_mod}), \
                patch.object(self.update, '_standalone_execution', {'home': self.home, 'root': self.root, 'lock': None, 'guarded': True}), \
                patch.object(self.update, 'resolve_update_target', return_value=(self.home, self.root)), \
                patch.object(self.update, 'instance_paths', return_value=None), \
                patch.object(self.update, 'standalone_port', return_value=18999), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime_ok), \
                patch.object(bundle_mod, 'read_bundle', return_value=vanilla_manifest), \
                patch.object(self.update, 'recover_standalone', side_effect=AssertionError('must not rollback verified landed 2.x')) as rec_mock, \
                patch.object(self.update, '_install_vanilla_st') as install_v3:
            self.update.install(SimpleNamespace(
                home=self.home, install_root=self.root, managed_home=None,
                release_dir=release_dir, manifest_sha256='d' * 64, allow_candidate=False))
        rec_mock.assert_not_called()
        install_v3.assert_called_once()
        archived = backup / 'transaction-superseded.json'
        self.assertTrue(archived.is_file())
        self.assertEqual(json.loads(archived.read_text(encoding='utf-8')), old_tx)
        self.assertTrue((backup / 'trees/app/program.js').is_file())

    def test_update_install_does_not_supersede_incomplete_prior_transaction(self):
        _, _, backup, tx_file = self._setup_landed_2x_failed_transaction(
            tx_status='failed', drift_st_dev=True, installed_version='2.7.2')
        release_dir = self.root / 'release-300'
        release_dir.mkdir()
        vanilla_manifest = {'versions': {'tavern': '3.0.0-beta.17'}, 'commit': 'c' * 40, 'vanillaSt': {'version': '1.19.1'}}
        runtime_ok = SimpleNamespace(
            verify_install=lambda: {'dependencies': 'ready'},
            status=lambda: {'port': 18999, 'processes': {'native': True}, 'health': {'ok': True}},
        )
        new_gate = SimpleNamespace(operation_id=self.args.operation_id, owner_epoch=4, assert_active=lambda: None)
        bundle_mod = load('task_backend_bundle_test_neg', 'ops/updater/bundle.py')
        with patch.object(sys, '_nora_operation_delegate', new_gate, create=True), \
                patch.dict(sys.modules, {'bundle': bundle_mod}), \
                patch.object(self.update, '_standalone_execution', {'home': self.home, 'root': self.root, 'lock': None, 'guarded': True}), \
                patch.object(self.update, 'resolve_update_target', return_value=(self.home, self.root)), \
                patch.object(self.update, 'instance_paths', return_value=None), \
                patch.object(self.update, 'standalone_port', return_value=18999), \
                patch.object(self.update, 'standalone_runtime', return_value=runtime_ok), \
                patch.object(bundle_mod, 'read_bundle', return_value=vanilla_manifest), \
                patch.object(self.update, '_install_vanilla_st', side_effect=AssertionError('must not proceed to v3')):
            with self.assertRaisesRegex(RuntimeError, '另一次操作|未完成'):
                self.update.install(SimpleNamespace(
                    home=self.home, install_root=self.root, managed_home=None,
                    release_dir=release_dir, manifest_sha256='d' * 64, allow_candidate=False))
        self.assertFalse((backup / 'transaction-superseded.json').exists())


if __name__ == '__main__':
    unittest.main()
