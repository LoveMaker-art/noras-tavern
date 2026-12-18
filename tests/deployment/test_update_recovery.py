import json
from contextlib import ExitStack, contextmanager, redirect_stdout
import io
import importlib.util
import multiprocessing
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from ops.installer import update_recovery as recovery
from ops.installer import first_install
from ops.installer import nora_system
from ops.installer import launcher_bridge as bridge
from ops.tests import test_nora_system as system_fixture
from ops.updater import bundle

PRESERVED_USER_FILES = {
    'tavern/tavern-state/native/default-user/characters/retained.json': b'{"name":"retained character"}',
    'tavern/tavern-state/native/worlds/retained.json': b'{"name":"retained world"}',
    'hermes/.env': b'USER_SETTING=retained\n',
    'installer/model.json': b'{"provider":"custom","model":"retained"}',
}
MANAGED_CONFIG = 'model: {default: fixture-old}\n'


def load_updater():
    path=Path(__file__).resolve().parents[2]/'ops/updater/update.py'
    spec=importlib.util.spec_from_file_location('integration_recovery_updater',path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


def install_fixture(base,*,interrupt=False,success=False,cron_mutation=None,resume_writes=False,
                    write_during_start=None, replace_operations=False, config_before_backup=None,
                    checker_receipt_failure=False, checker_after_stage_edit=False):
    """Run the real managed transaction, substituting only release/services."""
    updater=load_updater();base=Path(base).resolve();home=base/'hermes';root=base/'tavern'
    (home/'skills').mkdir(parents=True);(root/'apps/tavern-runtime').mkdir(parents=True)
    (root/'apps/tavern-runtime/program.txt').write_text('old program')
    (root/'apps/tavern-runtime/native-runtime.json').write_text('{}')
    if replace_operations:
        (root/'apps/tavern-ops/installer').mkdir(parents=True)
        (root/'apps/tavern-ops/installer/mcp_probe.mjs').write_text('old probe')
    (root/'tavern-state/native/default-user/chats').mkdir(parents=True)
    (root/'tavern-state/native/default-user/chats/story.jsonl').write_text('old story')
    for relative, content in PRESERVED_USER_FILES.items():
        file=base/relative;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(content)
    (root/'tavern-updates').mkdir()
    (root/'tavern-updates/installed.json').write_text('{"version":"2.3.17"}')
    if not checker_receipt_failure:
        (root/'tavern-updates/nora-system.json').write_text('{"schema":1,"setupCompleted":true}')
    (home/'config.yaml').write_text(MANAGED_CONFIG);(home/'AGENTS.md').write_text('old agents')
    (home/'SOUL.md').write_text('old soul')
    if success:
        for relative in [*(f'skills/{skill}/SKILL.md' for skill in nora_system.SKILLS),*nora_system.MANAGED_FILES]:
            file=home/relative;file.parent.mkdir(parents=True,exist_ok=True)
            file.write_text('fixture managed content')
    if cron_mutation:
        cron=home/'cron/jobs.json';cron.parent.mkdir(exist_ok=True)
        cron.write_text(json.dumps({'jobs':[{'id':'daily','script':'check.py','enabled':True,
            'schedule':{'kind':'cron','expr':'0 9 * * *'},'state':'scheduled',
            'fire_claim':{'by':'fixture-gateway'},'last_run_at':None}], 'updated_at':'before'}))
    if checker_receipt_failure:
        for name in updater.UPDATE_CHECK_FILES:
            target=home/'scripts'/name;target.parent.mkdir(exist_ok=True)
            target.write_text('old checker '+name)
        cron=home/'cron/jobs.json';cron.parent.mkdir()
        cron.write_text(json.dumps({'jobs':[
            {'id':'existing-check','name':updater.UPDATE_CHECK_JOB_NAME,'script':updater.UPDATE_CHECK_SCRIPT,
             'enabled':True,'no_agent':False,'deliver':'local','schedule':{'kind':'cron','expr':'0 8 * * *'}},
            {'id':'user-task','script':'custom.py','prompt':'custom definition'},
        ]}))
    before={'version':'2.3.17','running':True,'gatewayRunning':False,
            'clawchatConnected':False,'systemReady':True}
    instance={'schema':1,'noraHome':str(base),'hermesHome':str(home),'installRoot':str(root),'port':8799}
    if not checker_receipt_failure:(home/'nora-instance.json').write_text(json.dumps(instance))
    lifecycle={**instance,'before':before,'bridge':'unused-test-bridge'}
    manifest={'versions':{'tavern':'2.4.2'},'commit':'a'*40,'artifacts':{}}
    phases=[]
    def extract(_release,source,_manifest,**_kwargs):
        (source/'app').mkdir(parents=True);(source/'app/program.txt').write_text('new program')
        (source/'ops/skills').mkdir(parents=True)
        (source/'ops/skills/agents-tavern.md').write_text('old agents')
        if replace_operations:
            (source/'ops/installer').mkdir()
            (source/'ops/installer/mcp_probe.mjs').write_text('new probe')
        if checker_receipt_failure:
            for name in updater.UPDATE_CHECK_FILES:
                target=source/'ops/scripts'/name;target.parent.mkdir(exist_ok=True)
                target.write_text('new checker '+name)
        return {'changedModules':['nora-runtime']}
    def service(phase,*_):
        phases.append(phase)
        if phase=='stop':
            if cron_mutation:
                value=json.loads(cron.read_text());value['updated_at']='stopped'
                value['jobs'][0].update(fire_claim=None,last_run_at='2026-10-11T02:00:00Z',last_status='ok')
                if cron_mutation=='definition':value['jobs'][0]['script']='user-selected-private-task.py'
                cron.write_text(json.dumps(value))
            return {'offline':True}
        if phase=='recover-stop':
            evidence=base/'installer/operations/11111111-1111-4111-8111-111111111111/evidence/python.json'
            message=json.loads(evidence.read_text())['primary']['message']
            assert ('配置已发生变化' in message if cron_mutation=='definition' else message=='new runtime failed')
            return {'offline':True}
        if phase=='verify':return {**before,'version':manifest['versions']['tavern']}
        if phase=='rollback' and resume_writes:
            (root/'tavern-state/native/default-user/chats/story.jsonl').write_text('continued normal story')
            for relative in ('native/default-user/characters/retained.json','native/worlds/retained.json'):
                (root/'tavern-state'/relative).write_text('{"normal":"user edit"}')
        return dict(before)
    helpers=SimpleNamespace(extract_dependency_bundle=lambda *_:False,
        snapshot_targets=first_install.snapshot_targets,stop_install_runtime=lambda *_:None,
        install_soul=lambda home,*_args,**_kwargs:(home/'SOUL.md').write_text('new soul'))
    managed_source = None
    def verify_runtime(*_):
        if replace_operations and (managed_source.parent/'mcp_probe.mjs').read_text() != 'new probe':
            raise RuntimeError('runtime verifier selected the wrong release probe')
        return {name:True for name in nora_system.PROOFS}

    managed=SimpleNamespace(read_json=lambda path:json.loads(path.read_text()),
        seed_clawchat_skills=lambda *_:None,record_files_ready=lambda *_:None,
        verify_runtime=verify_runtime,
        record_initialization=nora_system.record_initialization,
        acceptance_record_problems=nora_system.acceptance_record_problems,
        mark_setup_complete=nora_system.mark_setup_complete)
    modules={'update_nora_system':managed,'update_install_helpers':helpers,
             'simple_service_manager':SimpleNamespace(ManagedService=SimpleNamespace(discover=lambda *_:None)),
             'release_managed_context':SimpleNamespace(prepare_greeting=lambda *_:([],{})),
             'release_clawchat_greeting_patch':SimpleNamespace(prepare=lambda *_:([],{'status':'unchanged'})),
             'simple_skill_names':SimpleNamespace(RETIRED=())}
    original_loader=updater.module_at
    helper=updater.recovery_module()
    def module(name,path):
        nonlocal managed_source
        if name=='update_nora_system':
            managed_source=Path(path)
        return helper if name=='tavern_update_recovery' else modules.get(name) or original_loader(name,path)
    original_replace=helper.os.replace
    original_copy_host=updater.copy_host_backup
    receipt_failed=False
    installed_receipt=Path(first_install.filesystem_path(root/'tavern-updates/installed.json'))
    def start_candidate(*_args, **_kwargs):
        if write_during_start is not None:
            write_during_start(root/'tavern-state')
        if not success:
            raise RuntimeError('new runtime failed')
        return {'native_pid':None,'health':{'ok':True}}

    def copy_host(*args):
        (home/'config.yaml').write_bytes(config_before_backup)
        return original_copy_host(*args)

    def cron_command(command, **options):
        assert list(map(str,command))[1:4]==['cron','edit','existing-check']
        target=Path(options['env']['HERMES_HOME'])/'cron/jobs.json'
        value=json.loads(target.read_text())
        value['jobs'][0].update(no_agent=True,prompt='',schedule={'kind':'cron','expr':updater.UPDATE_CHECK_SCHEDULE})
        target.write_text(json.dumps(value))
        if checker_after_stage_edit:
            active=json.loads(cron.read_text())
            active['jobs'][1]['prompt']='latest custom definition'
            cron.write_text(json.dumps(active))

    def replace(source,target):
        nonlocal receipt_failed
        if checker_receipt_failure and not receipt_failed and Path(target)==installed_receipt:
            assert (home/'scripts'/updater.UPDATE_CHECK_SCRIPT).read_text().startswith('new checker')
            assert json.loads(cron.read_text())['jobs'][0]['no_agent'] is True
            receipt_failed=True
            raise PermissionError('injected later receipt publish failure')
        original_replace(source,target)
        if interrupt is True and Path(first_install.filesystem_path(target))==Path(first_install.filesystem_path(root/'apps/tavern-runtime')):
            os._exit(91)
        if interrupt=='metadata' and Path(target)==Path(first_install.filesystem_path(home/'config.yaml')):
            os._exit(92)
    with ExitStack() as stack:
        stack.enter_context(patch.dict(os.environ,{'NORA_UPDATE_LIFECYCLE':json.dumps(lifecycle),'NORA_OPERATION_ID':'11111111-1111-4111-8111-111111111111','NORA_INSTALLER_DIRECTORY':str(base/'installer')}))
        stack.enter_context(patch.dict(sys.modules,{'bundle':bundle}))
        stack.enter_context(patch.object(updater,'resolve_update_target',return_value=(home,root)))
        stack.enter_context(patch.object(updater,'managed_instance',return_value=instance))
        stack.enter_context(patch.object(updater,'module_at',side_effect=module))
        stack.enter_context(patch.object(bundle,'read_bundle',return_value=manifest))
        stack.enter_context(patch.object(bundle,'extract_bundle',side_effect=extract))
        stack.enter_context(patch.object(updater,'prepare_dependencies',return_value={}))
        stack.enter_context(patch.object(updater,'changed_roots',return_value={'app','ops'} if replace_operations or checker_receipt_failure else {'app'}))
        stack.enter_context(patch.object(updater,'roots_with_unmanaged_files',return_value=set()))
        stack.enter_context(patch.object(updater,'prepare_skills',return_value={}))
        stack.enter_context(patch.object(updater,'prepare_host_hook_swap',return_value=None))
        stack.enter_context(patch.object(updater,'prepare_voice_echo_plugin_swap',return_value=None))
        if config_before_backup is None:
            candidate=MANAGED_CONFIG+'mcp_servers: {}\n' if interrupt=='metadata' else MANAGED_CONFIG
            stack.enter_context(patch.object(updater,'render_mcp',return_value=candidate.encode()))
        else:
            stack.enter_context(patch.object(updater,'copy_host_backup',side_effect=copy_host))
        stack.enter_context(patch.object(updater,'managed_lifecycle',side_effect=service))
        stack.enter_context(patch.object(updater,'verify_worlds',return_value={}))
        if not resume_writes:
            stack.enter_context(patch.object(updater,'verify_preserved_worlds',return_value={'status':'verified'}))
        stack.enter_context(patch.object(updater,'dependency_marker',return_value={}))
        if checker_receipt_failure:
            stack.enter_context(patch.object(updater,'_standalone_execution',{'home':home,'root':root,'lock':None,'guarded':True}))
            stack.enter_context(patch.object(updater,'instance_paths',return_value=None))
            stack.enter_context(patch.object(updater,'standalone_snapshot',return_value={'scope':'standalone-tavern','version':'2.3.17','running':False}))
            stack.enter_context(patch.object(updater,'standalone_runtime',return_value=SimpleNamespace(status=lambda:{'health':{'ok':False},'processes':{'native':False}})))
            stack.enter_context(patch.object(updater,'stop_unmanaged'))
            stack.enter_context(patch.object(updater,'process_rows',return_value=[]))
            stack.enter_context(patch.object(updater,'refresh_liveware',return_value={'status':'unchanged'}))
            stack.enter_context(patch.object(updater,'restore_standalone_running_state'))
            stack.enter_context(patch.object(updater,'hermes_command',return_value=home/'unused-cron-leaf'))
            stack.enter_context(patch.object(updater,'run',side_effect=cron_command))
        else:
            stack.enter_context(patch.object(updater,'install_update_check',return_value={'status':'installed'}))
        stack.enter_context(patch.object(updater,'install_runtime',side_effect=start_candidate))
        stack.enter_context(patch.object(helper.os,'replace',side_effect=replace))
        updater.install(SimpleNamespace(home=home,install_root=root,managed_home=None if checker_receipt_failure else base,
            release_dir=base/'release',manifest_sha256=None))
    return phases


@contextmanager
def interrupted_install_fixture(interrupt=True):
    base = Path(tempfile.mkdtemp(prefix='nora-managed-update-interrupted-')).resolve()
    process = None
    primary = None
    start_attempted = False
    started = False
    try:
        process = multiprocessing.get_context('spawn').Process(
            target=install_fixture, args=(str(base),), kwargs={'interrupt': interrupt})
        start_attempted = True
        process.start()
        started = True
        yield base, process
    except BaseException as error:
        primary = error
        raise
    finally:
        try:
            if start_attempted and not started and process.pid is None:
                raise RuntimeError('Interrupted worker startup has no confirmed child identity')
            if process is not None and process.pid is not None:
                if process.is_alive():
                    process.terminate()
                process.join(2)
                if process.is_alive():
                    process.kill()
                    process.join(2)
                if process.is_alive() or process.exitcode is None:
                    raise RuntimeError('Held update fixture process closure remains unconfirmed')
            if process is not None:
                process.close()
            # A started process must be joined and closed before deleting data.
            shutil.rmtree(base)
        except BaseException as error:
            message = f'Update fixture cleanup failed; retained: {base}; cause: {error}'
            if primary is None:
                raise RuntimeError(message) from error
            primary.add_note(message)


class ManagedInstallRecoveryTests(unittest.TestCase):
    def test_config_changed_between_mcp_render_and_backup_stays_active(self):
        with tempfile.TemporaryDirectory(prefix='nora-mcp-input-') as temporary:
            base=Path(temporary)
            current=b'model: {default: latest-user-model}\nuser_option: retain-current\n'
            with self.assertRaisesRegex(RuntimeError,'配置.*变化') as caught:
                install_fixture(base,success=True,config_before_backup=current)
            self.assertEqual(caught.exception.code,'CONDITIONS_CHANGED')
            self.assertEqual((base/'hermes/config.yaml').read_bytes(),current)
            self.assertEqual((base/'tavern/apps/tavern-runtime/program.txt').read_text(),'old program')

    def test_mcp_publish_cut_restores_owned_bytes_but_keeps_foreign_bytes(self):
        for foreign in (False,True):
            with self.subTest(foreign=foreign),interrupted_install_fixture('metadata') as (base,process):
                process.join(20)
                self.assertFalse(process.is_alive())
                self.assertEqual(process.exitcode,92)
                root=base/'tavern';home=base/'hermes';target=home/'config.yaml'
                self.assertIn('mcp_servers',target.read_text())
                if foreign:target.write_text('model: {default: latest-user-model}\n')
                def reopen():
                    return recovery.recover(home,root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                        verify=lambda plan,_:dict(plan['before']))
                if foreign:
                    with self.assertRaisesRegex(RuntimeError,'当前配置已保留'):reopen()
                    self.assertEqual(target.read_text(),'model: {default: latest-user-model}\n')
                else:
                    self.assertEqual(reopen()['status'],'restored')
                    self.assertEqual((root/'apps/tavern-runtime/program.txt').read_text(),'old program')
                    self.assertEqual(target.read_text(),MANAGED_CONFIG)

    def test_standalone_checker_and_custom_cron_after_later_receipt_failure(self):
        with tempfile.TemporaryDirectory(prefix='nora-standalone-checker-') as temporary:
            base=Path(temporary)
            with self.assertRaisesRegex(RuntimeError,'injected later receipt publish failure.*recovery=restored'):
                install_fixture(base,success=True,checker_receipt_failure=True)
            updater=load_updater()
            for name in updater.UPDATE_CHECK_FILES:
                self.assertEqual((base/'hermes/scripts'/name).read_text(),'old checker '+name)
            checker,custom=json.loads((base/'hermes/cron/jobs.json').read_text())['jobs']
            self.assertFalse(checker['no_agent'])
            self.assertEqual(checker['schedule']['expr'],'0 8 * * *')
            self.assertEqual(custom,{'id':'user-task','script':'custom.py','prompt':'custom definition'})
            self.assertEqual((base/'tavern/apps/tavern-runtime/program.txt').read_text(),'old program')

    def test_standalone_checker_preserves_cron_changed_while_preparing(self):
        with tempfile.TemporaryDirectory(prefix='nora-standalone-checker-conflict-') as temporary:
            base=Path(temporary)
            with self.assertRaisesRegex(RuntimeError,'当前配置已保留.*recovery=restored') as caught:
                install_fixture(base,success=True,checker_receipt_failure=True,checker_after_stage_edit=True)
            self.assertEqual(caught.exception.code,'CONDITIONS_CHANGED')
            updater=load_updater()
            for name in updater.UPDATE_CHECK_FILES:
                self.assertEqual((base/'hermes/scripts'/name).read_text(),'old checker '+name)
            checker,custom=json.loads((base/'hermes/cron/jobs.json').read_text())['jobs']
            self.assertFalse(checker['no_agent'])
            self.assertEqual(custom['prompt'],'latest custom definition')
            self.assertEqual((base/'tavern/apps/tavern-runtime/program.txt').read_text(),'old program')

    def test_installed_operations_tree_owns_the_probe_after_program_exchange(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-probe-') as temporary:
            base=Path(temporary)
            install_fixture(base,success=True,replace_operations=True)
            self.assertEqual((base/'tavern/apps/tavern-ops/installer/mcp_probe.mjs').read_text(),'new probe')

    def test_automatic_rollback_preserves_latest_active_user_files(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-live-edits-') as temporary:
            base=Path(temporary)
            state=base/'tavern/tavern-state'
            chat='native/default-user/chats/story.jsonl'
            settings='native/default-user/settings.json'
            character='native/default-user/characters/retained.json'

            def save_changes(active):
                (active/chat).write_text('story written after program swap')
                (active/settings).write_text('{"theme":"latest"}')
                (active/character).unlink()

            with self.assertRaisesRegex(RuntimeError,'new runtime failed; recovery=restored'):
                install_fixture(base,write_during_start=save_changes)
            self.assertEqual((base/'tavern/apps/tavern-runtime/program.txt').read_text(),'old program')
            self.assertEqual((state/chat).read_text(),'story written after program swap')
            self.assertEqual(json.loads((state/settings).read_text()),{'theme':'latest'})
            self.assertFalse((state/character).exists())

    def test_automatic_rollback_keeps_user_edits_after_reopening_and_closes_recovery(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-live-edits-') as temporary:
            base=Path(temporary)
            with self.assertRaisesRegex(RuntimeError,'recovery=restored'):
                install_fixture(base,resume_writes=True)
            self.assertEqual((base/'tavern/tavern-state/native/default-user/chats/story.jsonl').read_text(),'continued normal story')
            for relative in ('tavern/tavern-state/native/default-user/characters/retained.json',
                             'tavern/tavern-state/native/worlds/retained.json'):
                self.assertEqual(json.loads((base/relative).read_text()),{'normal':'user edit'})
            self.assertEqual(json.loads((base/'tavern/tavern-updates/transaction.json').read_text())['status'],'restored')

    def assert_preserved_user_files(self,base):
        for relative, content in PRESERVED_USER_FILES.items():
            self.assertEqual((base/relative).read_bytes(),content,relative)
        self.assertEqual((base/'tavern/tavern-state/native/default-user/chats/story.jsonl').read_text(),'old story')
        self.assertEqual((base/'hermes/config.yaml').read_text(),MANAGED_CONFIG)

    def test_real_install_allows_offline_cron_bookkeeping_and_commits_verified_version(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-update-cron-') as temporary:
            base=Path(temporary).resolve()
            self.assertEqual(install_fixture(base,success=True,cron_mutation='runtime'),['preflight','stop','verify'])
            transaction=json.loads((base/'tavern/tavern-updates/transaction.json').read_text())
            self.assertEqual(transaction['status'],'committed')
            backup=Path(transaction['backup'])
            original=json.loads((backup/'managed/targets/cron/jobs.json').read_text())
            stopped=json.loads((backup/'runtime-state/cron-jobs.json').read_text())
            self.assertIsNotNone(original['jobs'][0]['fire_claim'])
            self.assertIsNone(stopped['jobs'][0]['fire_claim'])
            self.assertEqual(json.loads((base/'hermes/cron/jobs.json').read_text()),stopped)

    def test_real_install_rejects_task_change_and_keeps_user_definition_while_resuming_old_version(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-update-cron-user-') as temporary:
            base=Path(temporary).resolve()
            with self.assertRaisesRegex(RuntimeError,'配置已发生变化.*recovery=restored'):
                install_fixture(base,success=True,cron_mutation='definition')
            self.assertEqual((base/'tavern/apps/tavern-runtime/program.txt').read_text(),'old program')
            self.assertEqual(json.loads((base/'hermes/cron/jobs.json').read_text())['jobs'][0]['script'],
                             'user-selected-private-task.py')
            self.assertEqual(json.loads((base/'tavern/tavern-updates/transaction.json').read_text())['status'],'restored')

    def test_real_install_committed_journal_keeps_sealed_metadata_after_success_cleanup(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-update-committed-') as temporary:
            base=Path(temporary).resolve();home=base/'hermes';root=base/'tavern'
            self.assertEqual(install_fixture(base,success=True),['preflight','stop','verify'])
            transaction_file=root/'tavern-updates/transaction.json'
            transaction=json.loads(transaction_file.read_text())
            self.assertEqual(transaction['status'],'committed')
            self.assertEqual(json.loads((root/'tavern-updates/installed.json').read_text())['commit'],'a'*40)
            backup=Path(transaction['backup'])
            receipt=backup/'nora-update-backup.json'
            self.assertEqual(json.loads(receipt.read_text())['status'],'committed')
            metadata=transaction['recoveryPlan']['metadata']
            self.assertEqual(set(metadata),{'host','agents-rollback','managed'})
            for name,expected in metadata.items():
                self.assertTrue((backup/name).is_dir(),name)
                self.assertEqual(recovery.digest(backup/name),expected,name)
            self.assertEqual((backup/'agents-rollback/AGENTS.md').read_text(),'old agents')
            previous={path:path.read_bytes() for path in (transaction_file,receipt)}
            self.assertEqual(recovery.load(home,root).record['status'],'committed')
            effects=recovery.effects(home,root)
            self.assertEqual(effects['effectState'],'changed')
            self.assertEqual(effects['status'],'committed')
            self.assertEqual(effects['reason'],'')
            self.assertFalse(effects['canRecover'])
            self.assertEqual(recovery.assess(home,root),
                             {'canRecover':False,'reason':'更新已提交，无需恢复'})
            self.assertEqual({path:path.read_bytes() for path in previous},previous)
            self.assert_preserved_user_files(base)

    def test_real_install_automatic_recovery_restores_before_reporting_failure(self):
        with tempfile.TemporaryDirectory(prefix='nora-managed-update-recovery-') as temporary:
            base=Path(temporary).resolve()
            with self.assertRaisesRegex(RuntimeError,'new runtime failed; recovery=restored'):
                install_fixture(base)
            root=base/'tavern'
            transaction=json.loads((root/'tavern-updates/transaction.json').read_text())
            self.assertEqual(transaction['status'],'restored')
            self.assertEqual((root/'apps/tavern-runtime/program.txt').read_text(),'old program')
            self.assertEqual((root/'tavern-state/native/default-user/chats/story.jsonl').read_text(),'old story')
            self.assertEqual((base/'hermes/SOUL.md').read_text(),'old soul')
            self.assertEqual(json.loads((root/'tavern-updates/installed.json').read_text())['version'],'2.3.17')
            self.assert_preserved_user_files(base)

    def test_real_install_process_death_after_new_rename_can_restore_from_journal(self):
        with interrupted_install_fixture() as (base, process):
            process.join(20)
            if process.is_alive():self.fail('isolated update worker did not finish')
            self.assertEqual(process.exitcode,91)
            root=base/'tavern';home=base/'hermes'
            transaction=json.loads((root/'tavern-updates/transaction.json').read_text())
            self.assertEqual(transaction['status'],'prepared')
            self.assertEqual(transaction['recoveryPlan']['targets'][0]['phase'],'installing-new')
            self.assertEqual((root/'apps/tavern-runtime/program.txt').read_text(),'new program')
            self.assertTrue(recovery.assess(home,root)['canRecover'])
            recovery.recover(home,root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                             verify=lambda plan,_:dict(plan['before']))
            self.assertEqual((root/'apps/tavern-runtime/program.txt').read_text(),'old program')
            self.assertEqual((root/'tavern-state/native/default-user/chats/story.jsonl').read_text(),'old story')
            self.assertEqual((home/'SOUL.md').read_text(),'old soul')
            self.assert_preserved_user_files(base)

    def test_unconfirmed_update_worker_preserves_root_and_primary_failure(self):
        calls = []
        child = SimpleNamespace(pid=123, exitcode=None, start=lambda: None,
            is_alive=lambda: True, terminate=lambda: calls.append('terminate'),
            kill=lambda: calls.append('kill'), join=lambda timeout: calls.append(('join', timeout)),
            close=lambda: calls.append('close'))
        primary = ValueError('original fixture failure')
        base = None
        try:
            with patch.object(multiprocessing, 'get_context',
                    return_value=SimpleNamespace(Process=lambda **_: child)):
                with self.assertRaises(ValueError) as failure:
                    with interrupted_install_fixture() as (base, _process):
                        (base/'evidence').write_text('retain until actual closure')
                        raise primary
            self.assertIs(failure.exception, primary)
            self.assertEqual(calls, ['terminate', ('join', 2), 'kill', ('join', 2)])
            self.assertEqual((base/'evidence').read_text(), 'retain until actual closure')
            self.assertIn(str(base), '\n'.join(primary.__notes__))
        finally:
            if base is not None:
                # This negative uses only the fake child above, never a PID.
                shutil.rmtree(base)

    def test_interrupted_worker_startup_keeps_unconfirmed_root(self):
        primary = KeyboardInterrupt('interrupted while starting worker')
        roots = []
        def create_process(**options):
            roots.append(Path(options['args'][0]))
            def start():
                raise primary
            return SimpleNamespace(pid=None, start=start,
                close=lambda: self.fail('Unconfirmed startup cannot authorize directory cleanup'))
        try:
            with patch.object(multiprocessing, 'get_context',
                    return_value=SimpleNamespace(Process=create_process)):
                with self.assertRaises(KeyboardInterrupt) as failure:
                    with interrupted_install_fixture():
                        self.fail('Interrupted startup must not enter the fixture body')
            self.assertIs(failure.exception, primary)
            self.assertEqual(len(roots), 1)
            self.assertTrue(roots[0].is_dir())
            self.assertIn(str(roots[0]), '\n'.join(primary.__notes__))
        finally:
            for root in roots:
                # The factory above never starts a real process.
                shutil.rmtree(root)


class SetupMetadataRecoveryTests(unittest.TestCase):
    @contextmanager
    def fixture(self, *, setup=False, gateway=True, running=True):
        """Actual bridge/receipt/journal; only external service/account leaves vary."""
        fixture = system_fixture.NoraSystemTests()
        temporary = tempfile.TemporaryDirectory(prefix='nora-update-setup-seal-')
        self.addCleanup(temporary.cleanup)
        holder = SimpleNamespace(name=str(Path(temporary.name).resolve()), cleanup=lambda: None)
        # Bind fixture-written MCP argv to the physical root from the outset;
        # macOS /var and Windows short TMP aliases are not product path changes.
        with patch.object(system_fixture.tempfile, 'TemporaryDirectory', return_value=holder):
            fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        home, root = fixture.home.resolve(), fixture.root.resolve()
        base = home.parent
        updater = load_updater()
        fixture.manifest = {'versions': {'tavern': '2.4.5'}, 'commit': 'a' * 40}
        fixture.initialize()
        (root/'apps/tavern-runtime/native-runtime.json').write_text('{}')
        if setup:
            nora_system.mark_setup_complete(root)
        for relative in ('plugins/clawchat/clawchat_cli.py', 'plugins/clawchat/plugin.yaml',
                         'nora-clawchat-check.py',
                         'clawchat/liveware/' + ('liveware.exe' if os.name == 'nt' else 'liveware')):
            target = home/relative; target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text('public controlled external fixture\n')
        lock = root/'apps/tavern-ops/updater/runtime_lock.py'
        lock.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(Path(updater.__file__).with_name('runtime_lock.py'), lock)
        (root/'tavern-state').mkdir()
        (home/'hermes-agent/venv/bin'/('hermes.exe' if os.name == 'nt' else 'hermes')).write_text('public fixture\n')
        sentinel = home/'memories/qa-retained.txt'
        sentinel.parent.mkdir(); sentinel.write_bytes(b'owned user data\n')
        state = {'running': running, 'gatewayRunning': gateway}
        calls = []
        def stream(command, **_kwargs):
            calls.append('external-process')
            if any(str(item).endswith('native_lifecycle.py') for item in command):
                state['running'] = 'start' in command
        def stop_gateway(*_args, **_kwargs): state['gatewayRunning'] = False
        def start_gateway(*_args, **_kwargs): state['gatewayRunning'] = True
        def runtime_status(*_args, **_kwargs):
            return {'health': {'ok': state['running']}, 'port': 18899,
                    'process_running': state['running'],
                    'native_pid': 111 if state['running'] else None}
        def gateway_status(*_args, **_kwargs):
            return {'gatewayRunning': state['gatewayRunning'], 'clawchatConnected': state['gatewayRunning']}
        def maintenance(command, **_kwargs):
            calls.append('external-mcp-probe')
            return subprocess.CompletedProcess(command, 0, stdout='', stderr='')
        with ExitStack() as stack:
            stack.enter_context(redirect_stdout(io.StringIO()))
            stack.enter_context(patch.object(bridge, 'run_stream', side_effect=stream))
            stack.enter_context(patch.object(bridge, 'run_json', side_effect=runtime_status))
            stack.enter_context(patch.object(bridge, 'stop_gateway', side_effect=stop_gateway))
            stack.enter_context(patch.object(bridge, 'start_gateway', side_effect=start_gateway))
            stack.enter_context(patch.object(bridge, 'stop_liveware', return_value=None))
            stack.enter_context(patch.object(bridge, 'gateway_status', side_effect=gateway_status))
            stack.enter_context(patch.object(bridge, 'check_gateway_control', return_value=None))
            stack.enter_context(patch.object(bridge, 'read_verified_model', return_value={'model': 'public fixture'}))
            stack.enter_context(patch.object(bridge, 'clawchat_paired', return_value=True))
            stack.enter_context(patch.object(bridge.nora_profile, 'ready', return_value=True))
            stack.enter_context(patch.object(nora_system, 'maintenance_run', side_effect=maintenance))
            acceptance = nora_system.inspect(home, root, 18899)
            self.assertTrue(acceptance['ready'], acceptance)
            before = bridge.status_payload(base, home, root, 18899)
            self.assertIs(before['setupCompleted'], setup)
            self.assertIs(before['gatewayRunning'], gateway)
            self.assertIs(before['running'], running)
            self.assertIs(before['tavernProcessRunning'], running)
            self.assertTrue(before['systemReady'])
            plan = {'noraHome': str(base), 'hermesHome': str(home), 'installRoot': str(root),
                    'port': 18899, 'before': before, 'bridge': str(Path(bridge.__file__))}
            args = SimpleNamespace(nora_home=base, hermes_home=home, install_root=root,
                                   port=18899, command='update-lifecycle')
            bridge.command_update_lifecycle(args, {**plan, 'phase': 'preflight', 'version': '2.4.6'})
            backup = root/'tavern-backups/setup-seal'; backup.mkdir(parents=True)
            updater.record_backup(root, backup, 'prepared')
            updater.copy_host_backup(home, root, backup, {})
            updater.snapshot_agents(home, backup/'agents-rollback')
            journal = recovery.Journal.create(home, root, backup, [], version='2.4.6',
                                              before=before, lifecycle=plan)
            manifest = {'versions': {'tavern': '2.4.6'}, 'commit': 'b' * 40}
            target = root/'tavern-updates/nora-system.json'
            journal.mark_metadata([target])
            nora_system.record_initialization(home, root, manifest, {name: True for name in nora_system.PROOFS})
            if setup:
                nora_system.mark_setup_complete(root)
            journal.finish_metadata([target])
            receipts = [root/'tavern-updates'/name for name in ('installed.json', 'installed-manifest.json')]
            journal.mark_metadata(receipts)
            updater.json_write(receipts[0], {'schema': 2, 'version': '2.4.6', 'commit': 'b' * 40, 'candidate': False})
            updater.json_write(receipts[1], manifest); journal.finish_metadata(receipts)
            key = 'install:tavern-updates/nora-system.json'
            yield SimpleNamespace(updater=updater, journal=journal, manifest=manifest, root=root,
                target=target, args=args, plan=plan, sentinel=sentinel, calls=calls, key=key,
                verify=lambda: bridge.command_update_lifecycle(args, {**plan, 'phase': 'verify', 'version': '2.4.6'}))
            self.assertEqual(sentinel.read_bytes(), b'owned user data\n')

    def test_plugin_probe_format_only_save_is_owned_even_when_probe_fails(self):
        with self.fixture(gateway=False) as case:
            target = case.journal.home / 'config.yaml'
            original = target.read_bytes()
            primary = RuntimeError('plugin probe failed')
            with self.assertRaises(RuntimeError) as caught:
                with case.updater.reconcile_probe_configuration(case.journal, case.journal.home):
                    target.write_bytes(b'# equivalent Hermes serialization\n' + original)
                    raise primary
            self.assertIs(caught.exception, primary)
            self.assertEqual(case.journal.plan['metadataWrites']['hermes:config.yaml']['after'], recovery.digest(target))
            case.journal.restore_metadata()
            self.assertEqual(target.read_bytes(), original)

    def test_plugin_probe_never_adopts_changed_user_settings(self):
        with self.fixture(gateway=False) as case:
            target = case.journal.home / 'config.yaml'
            with self.assertRaises(RuntimeError) as caught:
                with case.updater.reconcile_probe_configuration(case.journal, case.journal.home):
                    target.write_text('model: {default: changed-user-model}\n', encoding='utf-8')
            self.assertEqual(caught.exception.code, 'CONDITIONS_CHANGED')
            changed = target.read_bytes()
            with self.assertRaises(RuntimeError):
                case.journal.restore_metadata()
            self.assertEqual(target.read_bytes(), changed)

    def test_actual_first_setup_during_update_is_sealed_and_real_metadata_rollback_succeeds(self):
        with self.fixture() as case:
            original = case.journal.plan['metadataWrites'][case.key]['after']
            with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                case.verify()
            self.assertTrue(nora_system.read_json(case.target)['setupCompleted'])
            sealed = case.journal.plan['metadataWrites'][case.key]['after']
            self.assertNotEqual(sealed, original)
            self.assertEqual(sealed, recovery.digest(case.target))
            self.assertEqual(recovery.load(case.journal.home, case.root).plan['metadataWrites'][case.key]['after'], sealed)
            self.assertIn('external-mcp-probe', case.calls)
            case.journal.restore_metadata()
            self.assertEqual(nora_system.read_json(case.target)['version'], '2.4.5')
            self.assertFalse(nora_system.read_json(case.target)['setupCompleted'])

    def test_existing_setup_and_tavern_only_restore_do_not_invent_first_setup(self):
        for setup, gateway in ((True, True), (False, False)):
            with self.subTest(setup=setup, gateway=gateway), self.fixture(setup=setup, gateway=gateway) as case:
                sealed = case.journal.plan['metadataWrites'][case.key]['after']
                with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                    case.verify()
                self.assertIs(nora_system.read_json(case.target)['setupCompleted'], setup)
                self.assertNotIn('setupMetadataIntent', case.journal.plan)
                self.assertEqual(case.journal.plan['metadataWrites'][case.key]['after'], sealed)
                self.assertEqual(recovery.digest(case.target), sealed)
                case.journal.restore_metadata()

    def test_real_bridge_failure_after_mark_keeps_primary_and_seals_owned_write_for_rollback(self):
        with self.fixture() as case:
            primary = RuntimeError('later external status failed')
            actual_status = bridge.status_payload
            def status(*args, **kwargs):
                if nora_system.read_json(case.target)['setupCompleted'] is True:
                    raise primary
                return actual_status(*args, **kwargs)
            with patch.object(bridge, 'status_payload', side_effect=status):
                with self.assertRaises(RuntimeError) as caught:
                    with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                        case.verify()
            self.assertIs(caught.exception, primary)
            self.assertFalse(getattr(primary, 'secondary_errors', []))
            self.assertTrue(nora_system.read_json(case.target)['setupCompleted'])
            self.assertEqual(case.journal.plan['metadataWrites'][case.key]['after'], recovery.digest(case.target))
            case.journal.restore_metadata()

    def test_other_fields_and_types_never_gain_owned_metadata_authority(self):
        mutations = ({'version': '2.4.7'}, {'commit': 'c' * 40}, {'schema': 1.0},
                     {'setupCompleted': 1}, {'skills': {}}, {'unexpected': True})
        for mutation in mutations:
            with self.subTest(mutation=mutation), self.fixture() as case:
                sealed = case.journal.plan['metadataWrites'][case.key]['after']
                with self.assertRaises(RuntimeError) as caught:
                    with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                        case.verify()
                        nora_system.save_json(case.target, {**nora_system.read_json(case.target), **mutation})
                self.assertEqual(caught.exception.code, 'CONDITIONS_CHANGED')
                self.assertEqual(case.journal.plan['metadataWrites'][case.key]['after'], sealed)
                changed = case.target.read_bytes()
                with self.assertRaises(RuntimeError): case.journal.restore_metadata()
                self.assertEqual(case.target.read_bytes(), changed)

    def test_no_gateway_or_truthy_gateway_flag_cannot_authorize_setup_marker(self):
        for gateway in (False, 1):
            with self.subTest(gateway=gateway), self.fixture(gateway=False) as case:
                if gateway == 1:
                    case.journal.plan['before']['gatewayRunning'] = 1
                    case.journal.plan['lifecycle']['before']['gatewayRunning'] = 1
                with self.assertRaises(RuntimeError) as caught:
                    with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                        nora_system.mark_setup_complete(case.root)
                self.assertEqual(caught.exception.code, 'CONDITIONS_CHANGED')

    def test_nora_only_restore_leaves_setup_false_and_cannot_authorize_an_external_toggle(self):
        with self.fixture(running=False, gateway=True) as case:
            sealed = case.journal.plan['metadataWrites'][case.key]['after']
            with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                case.verify()
            self.assertFalse(nora_system.read_json(case.target)['setupCompleted'])
            self.assertEqual(case.journal.plan['metadataWrites'][case.key]['after'], sealed)
            with self.assertRaises(RuntimeError) as caught:
                with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                    nora_system.mark_setup_complete(case.root)
            self.assertEqual(caught.exception.code, 'CONDITIONS_CHANGED')
            self.assertEqual(case.journal.plan['metadataWrites'][case.key]['after'], sealed)

    def test_secondary_unowned_change_preserves_primary_error_and_current_file(self):
        with self.fixture() as case:
            primary = RuntimeError('external service failed'); previous = RuntimeError('prior leaf failure')
            primary.secondary_errors = [previous]
            sealed = case.journal.plan['metadataWrites'][case.key]['after']
            with self.assertRaises(RuntimeError) as caught:
                with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                    nora_system.save_json(case.target, {**nora_system.read_json(case.target), 'unexpected': True})
                    raise primary
            self.assertIs(caught.exception, primary)
            self.assertIs(primary.secondary_errors[0], previous)
            self.assertEqual(primary.secondary_errors[1].code, 'CONDITIONS_CHANGED')
            self.assertEqual(case.journal.plan['metadataWrites'][case.key]['after'], sealed)
            changed = case.target.read_bytes()
            with self.assertRaises(RuntimeError): case.journal.restore_metadata()
            self.assertEqual(case.target.read_bytes(), changed)

    def test_entry_requires_same_completed_postimage_and_existing_transaction_binding(self):
        for change in ('postimage', 'phase', 'completed', 'intent', 'root'):
            with self.subTest(change=change), self.fixture() as case:
                if change == 'postimage': case.journal.plan['metadataWrites'][case.key]['after'] = 'd' * 64
                if change == 'phase': case.journal.plan['metadataPhase'] = 'pending'
                if change == 'completed': case.journal.plan['metadataWrites'][case.key]['completed'] = False
                if change == 'intent': case.journal.plan['metadataIntents'].remove(case.key)
                if change == 'root': case.journal.plan['installRoot'] = str(case.root.parent)
                untouched = case.target.read_bytes()
                with self.assertRaises(RuntimeError) as caught:
                    with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                        self.fail('invalid transaction must not enter verifier')
                self.assertEqual(caught.exception.code, 'CONDITIONS_CHANGED')
                self.assertEqual(case.target.read_bytes(), untouched)

    def test_failed_postimage_checkpoint_reopens_and_restores_exact_owned_setup_write(self):
        for primary_failure in (False, True):
            with self.subTest(primary_failure=primary_failure), self.fixture() as case:
                durable = recovery.load(case.journal.home, case.root)
                original = durable.plan['metadataWrites'][case.key]['after']
                primary = RuntimeError('service check failed')
                storage = OSError('checkpoint storage unavailable')
                saved_metadata = (case.journal.backup/'host/update-receipts/nora-system.json').read_bytes()
                save = case.journal.save
                def fail_after_setup(*args, **kwargs):
                    if nora_system.read_json(case.target)['setupCompleted'] is True:
                        raise storage
                    return save(*args, **kwargs)
                with patch.object(case.journal, 'save', side_effect=fail_after_setup):
                    with self.assertRaises((RuntimeError, OSError)) as caught:
                        with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                            case.verify()
                            if primary_failure:
                                raise primary
                self.assertIs(caught.exception, primary if primary_failure else storage)
                if primary_failure:
                    self.assertEqual(primary.secondary_errors, [storage])
                self.assertTrue(nora_system.read_json(case.target)['setupCompleted'])
                loaded = recovery.load(case.journal.home, case.root)
                self.assertEqual(loaded.plan['metadataWrites'][case.key]['after'], original)
                loaded.restore_metadata()
                self.assertEqual(case.target.read_bytes(), saved_metadata)
                self.assertTrue(loaded.backup.is_dir())

    def test_persisted_setup_intent_rejects_operation_and_epoch_type_conflicts(self):
        changes = (('operationId', '22222222-2222-4222-8222-222222222222'),
                   ('ownerEpoch', 2), ('ownerEpoch', True), ('ownerEpoch', 1.0), ('ownerEpoch', None))
        for field, value in changes:
            with self.subTest(field=field, value=value), self.fixture() as case:
                case.journal.record.update(operationId='11111111-1111-4111-8111-111111111111', ownerEpoch=1)
                case.journal.save()
                save = case.journal.save
                def fail_after_setup(*args, **kwargs):
                    if nora_system.read_json(case.target)['setupCompleted'] is True:
                        raise OSError('postimage checkpoint unavailable')
                    return save(*args, **kwargs)
                with patch.object(case.journal, 'save', side_effect=fail_after_setup):
                    with self.assertRaises(OSError):
                        with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                            case.verify()
                loaded = recovery.load(case.journal.home, case.root)
                loaded.plan['setupMetadataIntent'][field] = value
                loaded.save()
                current = case.target.read_bytes()
                with self.assertRaises(RuntimeError):
                    recovery.load(case.journal.home, case.root).restore_metadata()
                self.assertEqual(case.target.read_bytes(), current)
                self.assertTrue(loaded.backup.is_dir())

    def test_intent_checkpoint_failure_never_enters_verifier_or_changes_metadata(self):
        with self.fixture() as case:
            current = case.target.read_bytes()
            durable = case.journal.file.read_bytes()
            calls = list(case.calls)
            storage = OSError('intent storage unavailable')
            with patch.object(case.journal, 'save', side_effect=storage):
                with self.assertRaises(OSError) as caught:
                    with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                        self.fail('verifier must not run without durable intent')
            self.assertIs(caught.exception, storage)
            self.assertEqual(case.target.read_bytes(), current)
            self.assertEqual(case.journal.file.read_bytes(), durable)
            self.assertEqual(case.calls, calls)
            self.assertNotIn('setupMetadataIntent', case.journal.plan)
            loaded = recovery.load(case.journal.home, case.root)
            self.assertNotIn('setupMetadataIntent', loaded.plan)
            loaded.restore_metadata()
            self.assertEqual(case.target.read_bytes(), (loaded.backup/'host/update-receipts/nora-system.json').read_bytes())

    def test_abrupt_native_exit_after_setup_write_reopens_and_restores_without_postimage_seal(self):
        with self.fixture() as case:
            case.journal.record.update(operationId='11111111-1111-4111-8111-111111111111', ownerEpoch=1)
            case.journal.save()
            original = case.journal.plan['metadataWrites'][case.key]['after']
            script = f'''
import importlib.util, json, os, signal
from pathlib import Path
from ops.installer import update_recovery, nora_system
spec = importlib.util.spec_from_file_location('setup_killed_updater', {str(case.updater.__file__)!r})
updater = importlib.util.module_from_spec(spec); spec.loader.exec_module(updater)
root = Path({str(case.root)!r})
journal = update_recovery.load(Path({str(case.journal.home)!r}), root)
manifest = json.loads({json.dumps(case.manifest)!r})
with updater.reconcile_setup_metadata(journal, nora_system, root, manifest):
    nora_system.mark_setup_complete(root)
    print('setup-owned-write-done', flush=True)
    if os.name == 'nt': os._exit(97)
    os.kill(os.getpid(), signal.SIGKILL)
'''
            result = subprocess.run([sys.executable, '-B', '-c', script], capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 97 if os.name == 'nt' else -signal.SIGKILL, result.stderr)
            self.assertEqual(result.stdout.strip(), 'setup-owned-write-done')
            self.assertTrue(nora_system.read_json(case.target)['setupCompleted'])
            loaded = recovery.load(case.journal.home, case.root)
            self.assertEqual(loaded.plan['metadataWrites'][case.key]['after'], original)
            loaded.restore_metadata()
            self.assertEqual(case.target.read_bytes(), (loaded.backup/'host/update-receipts/nora-system.json').read_bytes())
            self.assertTrue(loaded.backup.is_dir())

    def test_reopened_setup_write_requires_valid_intent_and_exact_postimage(self):
        changes = ('missing', 'schema', 'key', 'before', 'after', 'text', 'newline', 'extra', 'phase', 'format')
        for change in changes:
            with self.subTest(change=change), self.fixture() as case:
                save = case.journal.save
                def fail_after_setup(*args, **kwargs):
                    if nora_system.read_json(case.target)['setupCompleted'] is True:
                        raise OSError('postimage checkpoint unavailable')
                    return save(*args, **kwargs)
                with patch.object(case.journal, 'save', side_effect=fail_after_setup):
                    with self.assertRaises(OSError):
                        with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                            case.verify()
                loaded = recovery.load(case.journal.home, case.root)
                intent = loaded.plan['setupMetadataIntent']
                if change == 'missing': del loaded.plan['setupMetadataIntent']
                if change == 'schema': intent['schema'] = 'nora-setup-metadata-intent/0'
                if change == 'key': intent['key'] = 'hermes:config.yaml'
                if change == 'before': intent['before'] = 'a' * 64
                if change == 'after': intent['after'] = 'a' * 64
                if change == 'text': intent['beforeText'] += ' '
                if change == 'newline': intent['newline'] = '\r'
                if change == 'extra': intent['extra'] = True
                if change == 'phase': loaded.plan['metadataPhase'] = 'pending'
                if change == 'format': case.target.write_bytes(case.target.read_bytes() + b' ')
                loaded.save()
                current = case.target.read_bytes()
                with self.assertRaises(RuntimeError):
                    recovery.load(case.journal.home, case.root).restore_metadata()
                self.assertEqual(case.target.read_bytes(), current)
                self.assertTrue(loaded.backup.is_dir())

    def test_declared_setup_intent_restores_initial_false_metadata_when_verifier_fails_before_write(self):
        with self.fixture() as case:
            current = case.target.read_bytes()
            primary = RuntimeError('service verification failed before setup write')
            with self.assertRaises(RuntimeError) as caught:
                with case.updater.reconcile_setup_metadata(case.journal, nora_system, case.root, case.manifest):
                    raise primary
            self.assertIs(caught.exception, primary)
            self.assertEqual(case.target.read_bytes(), current)
            loaded = recovery.load(case.journal.home, case.root)
            loaded.restore_metadata()
            self.assertEqual(case.target.read_bytes(), (loaded.backup/'host/update-receipts/nora-system.json').read_bytes())


class DigestProgressTests(unittest.TestCase):
    def test_digest_progress_preserves_original_tree_hash_and_reports_actual_chunks(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);(root/'a-empty').write_bytes(b'');(root/'nested').mkdir()
            (root/'nested/big').write_bytes(b'x'*(1024*1024+7));(root/'nested/small').write_bytes(b'end')
            expected='f3ba1b2f46141fad5063c213f451a57ef5abac3ce5fe1e93f2e18c386da8358b'
            self.assertEqual(recovery.digest(root),expected)
            progress=[]
            self.assertEqual(recovery.digest(root,on_progress=lambda size,entries:progress.append((size,entries))),expected)
            self.assertEqual(progress,[(0,1),(0,1),(0,1),(0,1),(1024*1024,0),(7,0),(0,1),(3,0)])
            self.assertEqual((root/'nested/big').read_bytes(),b'x'*(1024*1024+7))
            progress=[]
            empty=root/'empty';empty.mkdir()
            self.assertEqual(recovery.digest(empty,on_progress=lambda size,entries:progress.append((size,entries))),recovery.digest(empty))
            self.assertEqual(progress,[(0,1)])

    def test_digest_progress_reports_no_bytes_for_a_failed_read(self):
        with tempfile.TemporaryDirectory() as temporary:
            file=Path(temporary)/'program';file.write_bytes(b'read must succeed before counting')
            progress=[]
            with patch.object(Path,'open',side_effect=OSError('read failed')):
                with self.assertRaisesRegex(OSError,'read failed'):
                    recovery.digest(file,on_progress=lambda size,entries:progress.append((size,entries)))
            self.assertEqual(progress,[(0,1)])

    def test_digest_progress_confirms_links_only_after_hashing_the_link_name(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);outside=root/'outside';outside.write_bytes(b'not followed')
            link=root/'link';link.symlink_to('outside');progress=[]
            self.assertEqual(recovery.digest(link,on_progress=lambda size,entries:progress.append((size,entries))),recovery.digest(link))
            self.assertEqual(progress,[(0,1)])
            progress=[]
            with patch.object(os,'readlink',side_effect=OSError('link read failed')):
                with self.assertRaisesRegex(OSError,'link read failed'):
                    recovery.digest(link,on_progress=lambda size,entries:progress.append((size,entries)))
            self.assertEqual(progress,[])


class CronMetadataClassificationTests(unittest.TestCase):
    def test_only_proven_unbounded_run_state_is_exempt_from_definition_digest(self):
        original={'jobs':[{'id':'daily','script':'private-task.py','prompt':'private-fixture',
            'enabled':True,'paused_at':None,'schedule':{'kind':'cron','expr':'0 9 * * *'},
            'state':'scheduled','repeat':{'times':None,'completed':0},'fire_claim':{'by':'scheduler'}}],
            'updated_at':'before'}
        mutations={
            'runtime':lambda item:item['jobs'][0].update(last_run_at='now',last_status='ok',fire_claim=None,
                next_run_at='later',state='error',repeat={'times':None,'completed':1}),
            'script':lambda item:item['jobs'][0].update(script='other.py'),
            'schedule':lambda item:item['jobs'][0].update(schedule={'kind':'cron','expr':'0 8 * * *'}),
            'enabled':lambda item:item['jobs'][0].update(enabled=False),
            'paused':lambda item:item['jobs'][0].update(state='paused'),
            'unknown-running':lambda item:item['jobs'][0].update(state='running'),
            'identity':lambda item:item['jobs'][0].update(id='different'),
            'unknown':lambda item:item['jobs'][0].update(new_user_field='private'),
            'top-level':lambda item:item.update(new_config='private'),
        }
        with tempfile.TemporaryDirectory(prefix='nora-cron-definition-') as temporary:
            path=Path(temporary)/'jobs.json';path.write_text(json.dumps(original))
            before=recovery.cron_definition(path)
            for name,mutate in mutations.items():
                with self.subTest(name=name):
                    candidate=json.loads(json.dumps(original));candidate['updated_at']='after';mutate(candidate)
                    path.write_text(json.dumps(candidate))
                    self.assertEqual(recovery.cron_definition(path)==before,name=='runtime')

    def test_finite_repeat_budget_and_malformed_or_duplicate_tasks_stay_protected(self):
        with tempfile.TemporaryDirectory(prefix='nora-cron-definition-invalid-') as temporary:
            path=Path(temporary)/'jobs.json'
            finite={'jobs':[{'id':'daily','enabled':True,'schedule':{'kind':'cron'},
                            'state':'scheduled','repeat':{'times':2,'completed':0}}]}
            path.write_text(json.dumps(finite));before=recovery.cron_definition(path)
            finite['jobs'][0]['repeat']['completed']=1;path.write_text(json.dumps(finite))
            self.assertNotEqual(recovery.cron_definition(path),before)
            for invalid in [[],{}, {'jobs':[{'id':'daily'},{'id':'daily'}]}, {'jobs':[{'id':None}]}]:
                with self.subTest(invalid=invalid):
                    path.write_text(json.dumps(invalid))
                    with self.assertRaises(ValueError):recovery.cron_definition(path)
            path.write_text('incomplete private-fixture')
            with self.assertRaises(ValueError):recovery.cron_definition(path)


class InterruptedRecoveryTests(unittest.TestCase):
    def test_program_publication_breaks_hardlinks_and_seals_new_identity_before_swap(self):
        journal=self.journal()
        source=journal._sources['app']
        os.link(self.old/'program.txt',source/'shared-dependency.txt')
        original=recovery.identity(self.old/'program.txt')
        with patch.object(recovery,'needs_program_publication',return_value=True):
            journal.swap('app')
        self.assertEqual(recovery.identity(self.old),journal.plan['targets'][0]['newIdentity'])
        self.assertEqual(recovery.identity(source/'shared-dependency.txt'),original)
        self.assertEqual(recovery.identity(self.backup/'trees/app/program.txt'),original)
        self.assertNotEqual(recovery.identity(self.old/'shared-dependency.txt'),original)
        self.assertEqual((self.old/'shared-dependency.txt').read_text(),'old program')
        self.assertEqual(list(self.old.parent.glob('.nora-program-*')),[])
        self.assertEqual(self.run_recover()['status'],'restored')
        self.assertEqual(recovery.identity(self.old/'program.txt'),original)

    def test_program_publication_copy_failure_preserves_old_tree(self):
        journal=self.journal()
        original=recovery.identity(self.old)
        with patch.object(recovery,'needs_program_publication',return_value=True), \
                patch.object(recovery.shutil,'copytree',side_effect=PermissionError('fixture stage copy denied')):
            with self.assertRaisesRegex(PermissionError,'fixture stage copy denied'):
                journal.swap('app')
        self.assertEqual(journal.plan['targets'][0]['phase'],'pending')
        self.assertEqual(recovery.identity(self.old),original)
        self.assertEqual((self.old/'program.txt').read_text(),'old program')
        self.assertFalse((self.backup/'trees/app').exists())
        self.assertEqual(list(self.old.parent.glob('.nora-program-*')),[])

    def test_recovery_removes_only_the_sealed_interrupted_program_stage(self):
        journal=self.journal(metadata_changes=False)
        item=journal.plan['targets'][0]
        staged=journal.program_stage_path(item)
        staged.mkdir()
        (staged/'partial-program.txt').write_text('incomplete candidate')
        item['programPublication']={'identity':recovery.identity(staged)}
        journal.save()
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'untouched')
        self.assertEqual(self.run_recover()['status'],'restored')
        self.assertFalse(staged.exists())
        self.assertEqual((self.old/'program.txt').read_text(),'old program')

    def test_recovery_refuses_an_unsealed_or_replaced_program_stage(self):
        journal=self.journal(metadata_changes=False)
        item=journal.plan['targets'][0]
        staged=journal.program_stage_path(item)
        staged.mkdir()
        (staged/'unconfirmed.txt').write_text('preserve evidence')
        for unknown in (None,[0,1]):
            with self.subTest(unknown=unknown):
                item['programPublication']={'identity':unknown}
                journal.save()
                self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'unknown')
                with self.assertRaisesRegex(RuntimeError,'正式程序暂存目录身份未知'):
                    self.run_recover()
                self.assertEqual(self.stop_calls,[])
                self.assertEqual((staged/'unconfirmed.txt').read_text(),'preserve evidence')
                self.assertEqual((self.old/'program.txt').read_text(),'old program')

    @unittest.skipUnless(os.name=='nt','requires NTFS security descriptors')
    def test_windows_program_publication_inherits_destination_dacl(self):
        journal=self.journal()
        source=journal._sources['app']
        current=subprocess.check_output(['whoami.exe','/user','/fo','csv','/nh'],timeout=10)
        sid=re.search(rb'S-1-(?:\d+-)+\d+',current)[0].decode('ascii')
        for program in (source,self.old):
            subprocess.run(['icacls.exe',str(program),'/inheritance:r','/grant:r',f'*{sid}:(OI)(CI)F'],
                           check=True,capture_output=True,timeout=10)
        reference=self.old.parent/'reference'
        reference.mkdir()
        (reference/'program.txt').write_text('reference')

        def acl(path):
            saved=self.base/'access-dacl.txt'
            subprocess.run(['icacls.exe',str(path),'/save',str(saved),'/L'],
                           check=True,capture_output=True,timeout=10)
            name,descriptor=saved.read_text(encoding='utf-16-le').lstrip('\ufeff').splitlines()
            self.assertEqual(name,path.name)
            self.assertTrue(descriptor.startswith('D:'))
            return descriptor

        private=acl(source)
        old_acl=acl(self.old)
        expected=acl(reference)
        self.assertNotEqual(private,expected)
        journal.swap('app')
        self.assertEqual(acl(self.old),expected)
        self.assertEqual(acl(self.old/'program.txt'),acl(reference/'program.txt'))
        self.assertEqual(acl(source),private)
        self.assertEqual(acl(self.backup/'trees/app'),old_acl)
        self.assertEqual((self.old/'program.txt').read_text(),'new program')

    def test_historical_copy_recovery_keeps_current_story_when_snapshot_has_drifted(self):
        journal=self.journal()
        journal.snapshot_state()
        journal.swap('app')
        (self.state/'chat.txt').write_text('current chat after failed update')
        (self.backup/'state/chat.txt').write_text('modified historical copy')
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'changed')
        result=self.run_recover()
        self.assertEqual(result['status'],'restored')
        self.assertEqual((self.old/'program.txt').read_text(),'old program')
        self.assertEqual((self.state/'chat.txt').read_text(),'current chat after failed update')
        self.assertEqual((self.backup/'state/chat.txt').read_text(),'modified historical copy')

    def test_historical_copy_reattaches_the_original_inode_if_old_recovery_moved_it(self):
        for copied_tree_published, user_edited in ((False, False), (True, False), (True, True)):
            with self.subTest(published=copied_tree_published, edited=user_edited):
                self.setUp()
                journal=self.journal()
                journal.snapshot_state()
                journal.swap('app')
                (self.state/'chat.txt').write_text('latest original chat')
                failed=journal.tree_storage(journal.plan['state'],'failed',state=True,create=True)
                failed.parent.mkdir(exist_ok=True)
                journal.plan['state']['phase']='restoring'
                journal.save('recovery-failed')
                self.state.rename(failed)
                if copied_tree_published:
                    journal.state_backup().rename(self.state)
                if user_edited:
                    (self.state/'chat.txt').write_text('newer chat after snapshot became active')
                self.assertEqual(self.run_recover()['status'],'restored')
                if user_edited:
                    self.assertEqual((self.state/'chat.txt').read_text(),'newer chat after snapshot became active')
                    self.assertEqual((failed/'chat.txt').read_text(),'latest original chat')
                else:
                    self.assertEqual((self.state/'chat.txt').read_text(),'latest original chat')
                    self.assertEqual((journal.state_backup()/'chat.txt').read_text(),'old chat')
                    self.assertFalse(failed.exists())

    def test_historical_recovery_repairs_only_extensions_owned_by_the_old_program(self):
        source=self.old/'native-extensions/nora-ui'
        source.mkdir(parents=True)
        (source/'version').write_text('old managed bytes')
        extensions=self.state/'native/default-user/extensions'
        for name in ('nora-ui','nora-ledger','MyPlugin'):
            target=extensions/name
            target.mkdir(parents=True)
            (target/'version').write_text('current '+name)
        config=self.state/'native-runtime/config.yaml'
        config.parent.mkdir()
        config.write_text('latest personal configuration')
        journal=self.journal()
        journal.snapshot_state()
        journal.swap('app')
        real_rename=recovery.os.rename
        def cut_after_moving_extension(source, target):
            real_rename(source,target)
            if Path(source)==Path(first_install.filesystem_path(extensions/'nora-ui')):
                raise KeyboardInterrupt('interrupted after archiving managed extension')
        with patch.object(recovery.os,'rename',side_effect=cut_after_moving_extension), self.assertRaises(KeyboardInterrupt):
            self.run_recover()
        self.assertEqual(recovery.effects(self.home,self.root)['recoveryOutcome'],'recovery-required')
        self.assertEqual(self.run_recover()['status'],'restored')
        self.assertEqual((extensions/'nora-ui/version').read_text(),'old managed bytes')
        self.assertFalse((extensions/'nora-ledger').exists())
        self.assertEqual((extensions/'MyPlugin/version').read_text(),'current MyPlugin')
        self.assertEqual(config.read_text(),'latest personal configuration')

    def test_historical_copy_rechecks_snapshot_after_archive_and_restart(self):
        journal=self.journal()
        journal.snapshot_state()
        journal.swap('app')
        (self.state/'chat.txt').write_text('original directory last chat')
        failed=journal.tree_storage(journal.plan['state'],'failed',state=True,create=True)
        failed.parent.mkdir(exist_ok=True)
        journal.plan['state']['phase']='restoring'
        journal.save('recovery-failed')
        self.state.rename(failed)
        saved=journal.state_backup()
        saved.rename(self.state)
        real_rename=recovery.os.rename
        def cut_after_archiving_copy(source, target):
            real_rename(source,target)
            if Path(target)==Path(first_install.filesystem_path(saved)):
                (saved/'chat.txt').write_text('new write through former active file')
                raise KeyboardInterrupt('interrupted between the two directory moves')
        with patch.object(recovery.os,'rename',side_effect=cut_after_archiving_copy), self.assertRaises(KeyboardInterrupt):
            self.run_recover()
        self.assertEqual(self.run_recover()['status'],'restored')
        self.assertEqual((self.state/'chat.txt').read_text(),'new write through former active file')
        self.assertEqual((failed/'chat.txt').read_text(),'original directory last chat')

    def test_historical_asset_workspace_can_retry_if_owner_record_was_not_published(self):
        source=self.old/'native-extensions/nora-ui'
        source.mkdir(parents=True)
        (source/'version').write_text('old managed bytes')
        journal=self.journal()
        journal.snapshot_state()
        journal.swap('app')
        original_write=recovery.atomic_json
        def cut(path, value):
            if Path(path).name=='owner.json':
                raise KeyboardInterrupt('cut before workspace ownership publication')
            original_write(path,value)
        with patch.object(recovery,'atomic_json',side_effect=cut), self.assertRaises(KeyboardInterrupt):
            self.run_recover()
        self.assertEqual(self.run_recover()['status'],'restored')
        target=self.state/'native/default-user/extensions/nora-ui/version'
        self.assertEqual(target.read_text(),'old managed bytes')

    def test_historical_copy_already_reopened_keeps_its_active_directory(self):
        journal=self.journal()
        journal.snapshot_state()
        journal.swap('app')
        (self.state/'chat.txt').write_text('original data preserved in archive')
        failed=journal.tree_storage(journal.plan['state'],'failed',state=True,create=True)
        failed.parent.mkdir(exist_ok=True)
        self.state.rename(failed)
        journal.state_backup().rename(self.state)
        journal.plan['state']['phase']='restored'
        journal.mark_story_verified()
        journal.save('recovery-failed')
        active=recovery.identity(self.state)
        self.assertEqual(self.run_recover()['status'],'restored')
        self.assertEqual(recovery.identity(self.state),active)
        self.assertEqual((self.state/'chat.txt').read_text(),'old chat')
        self.assertEqual((failed/'chat.txt').read_text(),'original data preserved in archive')

    def test_confirmed_recovery_does_not_freeze_normal_story_edits_in_status(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        self.run_recover();record=(self.root/'tavern-updates/transaction.json').read_bytes()
        (self.state/'chat.txt').write_text('continued normal chat')
        for relative in ('native/default-user/characters/edited.json','native/default-user/nora-world-core/worlds/edited/manifest.json'):
            file=self.state/relative;file.parent.mkdir(parents=True,exist_ok=True);file.write_text('{"normal":"user edit"}')
        original_digest=recovery.digest
        def no_live_story_hash(path,*args,**kwargs):
            if Path(path).is_relative_to(self.state):self.fail('normal reads must not hash active user stories')
            return original_digest(path,*args,**kwargs)
        with patch.object(recovery,'digest',side_effect=no_live_story_hash):
            self.assertIsNone(nora_system.update_recovery(self.root,self.home))
            self.assertEqual(recovery.effects(self.home,self.root)['recoveryOutcome'],'restored-and-verified')
            self.assertFalse(recovery.assess(self.home,self.root)['canRecover'])
            recovery.load(self.home,self.root,full=True)
        self.assertEqual((self.root/'tavern-updates/transaction.json').read_bytes(),record)
        self.assertEqual((self.state/'chat.txt').read_text(),'continued normal chat')

    def test_resumed_service_user_writes_do_not_reopen_verified_data_recovery(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        def resumed(*_):
            replacement=self.state/'chat-save.tmp';replacement.write_text('new chat after reopening')
            replacement.replace(self.state/'chat.txt')
            for relative in ('native/default-user/characters/edited.json','native/default-user/nora-world-core/worlds/edited/manifest.json'):
                file=self.state/relative;file.parent.mkdir(parents=True,exist_ok=True);file.write_text('{"normal":"user edit"}')
        self.assertEqual(self.run_recover(resume=resumed)['status'],'restored')
        self.assertEqual((self.state/'chat.txt').read_text(),'new chat after reopening')
        self.assertEqual(recovery.effects(self.home,self.root)['recoveryOutcome'],'restored-and-verified')

    def test_resumed_user_edits_survive_a_restart_cut_and_legacy_checkpoint_continuation(self):
        for legacy,untouched in ((False,False),(True,False),(False,True),(True,True)):
            with self.subTest(legacy=legacy,untouched=untouched):
                self.setUp();journal=self.journal(metadata_changes=not untouched);journal.snapshot_state()
                if not untouched:journal.swap('app')
                def cut(*_):
                    (self.state/'chat.txt').write_text('new user story after reopening')
                    raise KeyboardInterrupt('fixture cut after accepting new user writes')
                with self.assertRaises(KeyboardInterrupt):self.run_recover(resume=cut)
                if legacy:
                    record=json.loads(journal.file.read_text());record['recoveryPlan']['state'].pop('verifiedBeforeResume')
                    recovery.atomic_json(journal.file,record)
                # A resumed data check must not compare against the old story.
                result=recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                    verify=lambda *_:dict(self.before),verify_files=lambda *_:self.fail('data already verified before reopening'))
                self.assertEqual(result['status'],'restored')
                self.assertEqual((self.state/'chat.txt').read_text(),'new user story after reopening')
                self.assertIsNone(nora_system.update_recovery(self.root,self.home))

    def test_completed_recovery_keeps_edits_but_rejects_foreign_roots_and_corrupt_checkpoints(self):
        journal=self.journal();self.apply_data_migration(journal);journal.swap('app');self.run_recover()
        (self.state/'chat.txt').write_text('normal edited story')
        recovery.load(self.home,self.root,full=True)
        record=json.loads(journal.file.read_text())
        legacy=json.loads(json.dumps(record));legacy['recoveryPlan']['state'].pop('verifiedBeforeResume')
        recovery.atomic_json(journal.file,legacy);recovery.load(self.home,self.root,full=True)
        for key,value in (('inventorySha256','0'*64),('schema',True)):
            damaged=json.loads(json.dumps(record));damaged['recoveryPlan']['state']['verifiedBeforeResume'][key]=value
            recovery.atomic_json(journal.file,damaged)
            self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'unknown')
            with self.assertRaisesRegex(RuntimeError,'检查点'):recovery.load(self.home,self.root,full=True)
        recovery.atomic_json(journal.file,record)
        saved=self.backup/'state';self.state.rename(saved)
        with self.assertRaisesRegex(RuntimeError,'旧文件备份'):recovery.load(self.home,self.root,full=True)
        self.assertEqual((saved/'chat.txt').read_text(),'normal edited story')
        saved.rename(self.state)
        self.state.rename(self.root/'retained-user-state');self.state.mkdir();(self.state/'chat.txt').write_text('foreign state')
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'unknown')
        self.assertEqual((self.root/'retained-user-state/chat.txt').read_text(),'normal edited story')

    def rolling_chat_backup(self, mode):
        import hashlib
        import uuid
        user_root = self.state / 'native/default-user'
        chats = user_root / 'chats'
        backups = user_root / 'backups'
        records_dir = backups / '.nora-chat'
        chats.mkdir(parents=True, exist_ok=True)
        records_dir.mkdir(parents=True, exist_ok=True)
        if mode == 'capture':
            captured_at = 1788220800000  # 2026-09-01T00:00:00Z
            session_key = hashlib.sha256(b'fixture.jsonl').hexdigest()
            records = []
            for sequence, protect in enumerate((False, True), start=1):
                chat_file = chats / 'fixture.jsonl'
                data = (json.dumps({'chat_metadata': {}}) + '\n'
                        + json.dumps({'mes': 'kept' if protect else 'automatic'})).encode('utf-8')
                chat_file.write_bytes(data)
                backup_id = str(uuid.uuid4())
                (backups / f'chat_nora1_{backup_id}.jsonl').write_bytes(data)
                meta = {
                    'version': 1,
                    'id': backup_id,
                    'sha256': hashlib.sha256(data).hexdigest(),
                    'sessionKey': session_key,
                    'bytes': len(data),
                    'sequence': sequence,
                    'createdAt': captured_at,
                    'protected': protect,
                    'consistency': 'chat-only',
                    'mvuState': 'unverified',
                    'worldId': None,
                    'sessionId': None,
                }
                (records_dir / f'{backup_id}.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
                records.append(meta)
            return records
        maintained_at = 1793059200000  # 2026-10-27T00:00:00Z
        max_age_ms = 30 * 24 * 60 * 60 * 1000
        deleted = []
        for meta_file in sorted(records_dir.glob('*.json')):
            meta = json.loads(meta_file.read_text(encoding='utf-8'))
            if meta.get('protected') is False and maintained_at - meta.get('createdAt', 0) > max_age_ms:
                backup_id = meta['id']
                (backups / f'chat_nora1_{backup_id}.jsonl').unlink(missing_ok=True)
                meta_file.unlink(missing_ok=True)
                deleted.append(backup_id)
        return {'deleted': deleted}

    def test_recovery_accepts_real_automatic_backup_retention_and_preserves_originals(self):
        records=self.rolling_chat_backup('capture');automatic,kept=[item['id'] for item in records]
        original=self.state/'native/default-user/chats/fixture.jsonl';before=original.read_bytes()
        originals={}
        for relative in ('characters/retained.json','nora-world-core/worlds/retained/manifest.json',
                         'nora-story-ledger/retained.json'):
            file=self.state/'native/default-user'/relative;file.parent.mkdir(parents=True,exist_ok=True)
            file.write_text('{"fixture":"retained"}');originals[file]=file.read_bytes()
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        maintenance=[]
        result=self.run_recover(resume=lambda *_:maintenance.append(self.rolling_chat_backup('maintain')))
        self.assertEqual(result['status'],'restored');self.assert_restored()
        self.assertEqual(maintenance[0]['deleted'],[automatic]);self.assertEqual(original.read_bytes(),before)
        backups=self.state/'native/default-user/backups'
        self.assertFalse((backups/f'chat_nora1_{automatic}.jsonl').exists())
        self.assertFalse((backups/f'.nora-chat/{automatic}.json').exists())
        self.assertTrue((backups/f'chat_nora1_{kept}.jsonl').is_file())
        self.assertTrue((backups/f'.nora-chat/{kept}.json').is_file())
        for file,expected in originals.items():self.assertEqual(file.read_bytes(),expected)

    def test_retention_after_restart_cut_can_resume_same_recovery(self):
        self.rolling_chat_backup('capture')
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        def cut(*_):
            self.rolling_chat_backup('maintain');raise KeyboardInterrupt('fixture cut after backup retention')
        with self.assertRaises(KeyboardInterrupt):self.run_recover(resume=cut)
        self.assertEqual(self.run_recover()['status'],'restored');self.assert_restored()

    def test_backup_retention_exception_never_accepts_protected_unknown_or_changed_files(self):
        for kind in ('protected','legacy','invalid-record','changed-automatic','damaged-archive'):
            with self.subTest(kind=kind):
                self.setUp();records=self.rolling_chat_backup('capture')
                automatic,kept=[item['id'] for item in records];backups=self.state/'native/default-user/backups'
                target=backups/f'chat_nora1_{kept if kind=="protected" else automatic}.jsonl'
                if kind=='legacy':target=backups/'legacy-user-backup.json';target.write_text('unknown original')
                if kind=='invalid-record':
                    metadata=backups/f'.nora-chat/{automatic}.json';value=json.loads(metadata.read_text())
                    value['version']=True;metadata.write_text(json.dumps(value))
                journal=self.journal();self.apply_data_migration(journal);journal.swap('app')
                def mutate(*_):
                    if kind=='changed-automatic':target.write_text('changed')
                    elif kind=='damaged-archive':
                        self.rolling_chat_backup('maintain')
                        archived=self.backup/'startup-chat-backups/native/default-user/backups'/f'.nora-chat/{automatic}.json'
                        archived.write_text('{}')
                    else:target.unlink()
                if kind=='damaged-archive':
                    with self.assertRaises(RuntimeError):self.run_recover(resume=mutate)
                else:
                    original=recovery.Journal.restore_metadata
                    def before_reopening(current):
                        original(current);mutate()
                    with patch.object(recovery.Journal,'restore_metadata',before_reopening):
                        with self.assertRaises(RuntimeError):self.run_recover()
                    self.assertEqual(self.resume_calls,[])
                self.assertEqual((self.old/'program.txt').read_text(),'old program')
                self.assertEqual((self.state/'chat.txt').read_text(),'old chat')

    def test_unknown_backup_metadata_is_preserved_without_becoming_a_restart_gate(self):
        records=self.rolling_chat_backup('capture');backup_id=records[0]['id']
        metadata=self.state/f'native/default-user/backups/.nora-chat/{backup_id}.json'
        metadata.write_text('legacy unreadable metadata');original=metadata.read_bytes()
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        self.assertEqual(self.run_recover()['status'],'restored');self.assert_restored()
        self.assertEqual(metadata.read_bytes(),original)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='nora-recovery-test-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.home = self.base / 'hermes'
        self.root = self.base / 'tavern'
        self.home.mkdir(); self.root.mkdir()
        self.backup = self.root / 'tavern-backups/owned-backup'
        self.backup.mkdir(parents=True)
        (self.backup / 'host/update-receipts').mkdir(parents=True)
        (self.backup / 'host/update-receipts/installed.json').write_text('{"version":"2.3.17"}')
        (self.backup / 'agents-rollback').mkdir()
        (self.backup / 'host/config.yaml').write_text('old config')
        (self.backup / 'agents-rollback/AGENTS.md').write_text('old instructions')
        (self.home / 'config.yaml').write_text('failed version config')
        (self.home / 'AGENTS.md').write_text('failed version instructions')
        (self.backup / 'nora-update-backup.json').write_text(json.dumps({
            'schema':'nora-update-backup/1', 'owner':'nora-tavern-updater',
            'installRoot':str(self.root),'backupId':self.backup.name,'status':'prepared'}))
        self.old = self.root / 'apps/tavern-runtime'
        self.old.mkdir(parents=True)
        (self.old / 'program.txt').write_text('old program')
        self.new = self.base / 'prepared'
        self.new.mkdir(); (self.new / 'program.txt').write_text('new program')
        self.state = self.root / 'tavern-state'
        self.state.mkdir(); (self.state / 'chat.txt').write_text('old chat')
        self.before = {'version':'2.3.17','running':True,'gatewayRunning':False,'clawchatConnected':False}
        self.stop_calls = []; self.resume_calls = []

    def journal(self, *, state=True, metadata_changes=True):
        journal=recovery.Journal.create(self.home, self.root, self.backup,
            [('app',self.new,self.old)], version='2.4.2', before=self.before,
            state=self.state if state else None)
        if metadata_changes:
            journal.plan['metadataPhase']='applying'
            journal.plan['metadataIntents']=[journal.metadata_key(target) for target,_ in journal.metadata_items()]
            journal.finish_metadata([target for target,_ in journal.metadata_items()])
        return journal

    def committed_journal(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        journal.save('committed')
        load_updater().record_backup(self.root,self.backup,'committed')
        return journal

    def long_cache_file(self):
        directory=self.state/'native/_cache/nora-assets-v3/extensions/JS-Slash-Runner/package'
        while len(str(directory/'asset.woff2'))<=280:
            directory=directory/'nested-assets-0123456789'
        physical=Path(first_install.filesystem_path(directory))
        physical.mkdir(parents=True)
        (physical/'asset.woff2').write_bytes(b'cached font bytes')
        return directory/'asset.woff2'

    def test_independent_io_path_matches_installer_windows_namespace(self):
        cases=(r'C:\Nora Tavern\cache\..\source', r'\\server\share\Nora\source',
               r'\\?\C:\Nora\source', r'\\?\UNC\server\share\Nora')
        # PureWindowsPath tests conversion on any host without performing Win32 I/O.
        with patch.object(recovery.os,'name','nt'),patch.object(recovery,'Path',PureWindowsPath):
            for value in cases:
                self.assertEqual(str(recovery._io_path(value)),first_install.filesystem_path(value))

    def exercise_long_path_recovery(self,file):
        document=file.with_name('manifest.json')
        Path(first_install.filesystem_path(document)).write_text('{"retained":true}')
        self.assertEqual(recovery.read(document),{'retained':True})
        # Exercise a managed directory snapshot as well as the state cache.
        managed=self.backup/'managed';directory=managed/'targets/clawchat-skills'
        while len(str(directory/'skill.json'))<=280:directory=directory/'nested-skills-0123456789'
        physical=Path(first_install.filesystem_path(directory));physical.mkdir(parents=True)
        (physical/'skill.json').write_text('{"managed":"original"}')
        (managed/'snapshot.json').write_text('[{"path":"clawchat-skills","existed":true}]')
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        self.run_recover();self.assert_restored()
        self.assertEqual(Path(first_install.filesystem_path(file)).read_bytes(),b'cached font bytes')
        record=json.loads((self.root/'tavern-updates/transaction.json').read_text())
        self.assertEqual(record['backup'],str(self.backup))
        self.assertEqual(record['recoveryPlan']['installRoot'],str(self.root))
        self.assertEqual(record['recoveryPlan']['hermesHome'],str(self.home))
        self.assertNotIn('\\\\?\\',json.dumps(record))
        relative=directory.relative_to(managed/'targets/clawchat-skills')/'skill.json'
        self.assertEqual(recovery.read(self.home/'clawchat-skills'/relative),{'managed':'original'})

    @unittest.skipIf(os.name=='nt','Windows runs the real extended-path regression below')
    def test_long_path_recovery_with_legacy_stat_limit(self):
        file=self.long_cache_file()
        # A short alias stands in for Win32's extended-path namespace locally;
        # all bytes, copies, journal loading and recovery remain real filesystem I/O.
        with tempfile.TemporaryDirectory(prefix='nora-path-',dir='/tmp') as temporary:
            alias=Path(temporary)/'io';alias.symlink_to(self.base,target_is_directory=True)
            original_lstat=Path.lstat;original_stat=Path.stat
            def guarded(operation):
                def call(path,*args,**kwargs):
                    if path.is_relative_to(self.base) and len(str(path))>260:
                        raise FileNotFoundError(3,'simulated legacy Win32 path limit',str(path))
                    return operation(path,*args,**kwargs)
                return call
            def physical(path):
                path=Path(path)
                # The alias emulates the extended namespace for descendants.
                # The logical Nora root itself remains the original directory;
                # mapping it to the alias symlink would invent a redirected
                # installation root absent from Windows extended-path I/O.
                if path==self.base:return path
                return alias/path.relative_to(self.base) if path.is_relative_to(self.base) else path
            with patch.object(Path,'lstat',guarded(original_lstat)), \
                    patch.object(Path,'stat',guarded(original_stat)), \
                    patch.object(recovery,'_io_path',side_effect=physical,create=True):
                self.exercise_long_path_recovery(file)

    @unittest.skipUnless(os.name=='nt','requires actual Windows extended-path I/O')
    def test_windows_long_path_snapshot_and_recovery(self):
        # Cleanup must work even with LongPathsEnabled=0, as in the release CI.
        self.addCleanup(lambda:shutil.rmtree(first_install.filesystem_path(self.base),ignore_errors=False)
                        if Path(first_install.filesystem_path(self.base)).exists() else None)
        self.exercise_long_path_recovery(self.long_cache_file())

    def run_recover(self, *, resume=None):
        return recovery.recover(self.home,self.root,
            stop=lambda *_:(self.stop_calls.append(True) or {'offline':True}),
            resume=resume or (lambda *_:self.resume_calls.append(True)),
            verify=lambda *_:dict(self.before))

    def assert_restored(self):
        self.assertEqual((self.old/'program.txt').read_text(),'old program')
        self.assertEqual((self.state/'chat.txt').read_text(),'old chat')
        self.assertEqual((self.home/'config.yaml').read_text(),'old config')
        self.assertEqual((self.home/'AGENTS.md').read_text(),'old instructions')
        self.assertEqual(json.loads((self.root/'tavern-updates/transaction.json').read_text())['status'],'restored')

    def interrupt_replace(self, operation, wanted):
        replace = recovery.os.replace
        def abrupt(source, target):
            replace(source,target)
            if Path(first_install.filesystem_path(target)) == Path(first_install.filesystem_path(wanted)):
                raise KeyboardInterrupt('simulated hard interruption after rename')
        with patch.object(recovery.os,'replace',side_effect=abrupt):
            with self.assertRaises(KeyboardInterrupt): operation()

    def test_interrupted_after_old_swap_rename_restores_without_new_target(self):
        journal=self.journal(); journal.snapshot_state()
        self.interrupt_replace(lambda:journal.swap('app'),self.backup/'trees/app')
        self.assertFalse(self.old.exists())
        self.run_recover(); self.assert_restored()

    def test_interrupted_after_new_swap_rename_restores_before_journal_advances(self):
        journal=self.journal(); journal.snapshot_state()
        self.interrupt_replace(lambda:journal.swap('app'),self.old)
        self.run_recover(); self.assert_restored()
        self.assertEqual((self.backup/'failed-new/app/program.txt').read_text(),'new program')

    def test_interrupted_after_failed_target_rename_is_idempotent(self):
        journal=self.journal(); journal.snapshot_state(); journal.swap('app')
        self.interrupt_replace(self.run_recover,self.backup/'failed-new/app')
        self.run_recover(); self.assert_restored()

    def test_interrupted_after_old_restore_rename_preserves_restored_inode(self):
        journal=self.journal(); journal.snapshot_state(); journal.swap('app')
        self.interrupt_replace(self.run_recover,self.old)
        inode=self.old.stat().st_ino
        self.run_recover(); self.assert_restored()
        self.assertEqual(self.old.stat().st_ino,inode)

    def interrupt_metadata_restore(self,point,*,legacy=False):
        target=self.home/'config.yaml';saved=self.backup/'host/config.yaml'
        shutil.copy2(saved,target)
        shutil.copy2(self.backup/'agents-rollback/AGENTS.md',self.home/'AGENTS.md')
        journal=self.journal(metadata_changes=False)
        journal.mark_metadata([target]);target.write_text('owned failed configuration');journal.finish_metadata([target])
        journal.snapshot_state();journal.swap('app')
        interruptions=[]
        if point=='move':
            replace=recovery.os.replace
            def interrupt(source,destination):
                replace(source,destination)
                if Path(first_install.filesystem_path(source))==Path(first_install.filesystem_path(target)):
                    interruptions.append(point)
                    raise KeyboardInterrupt('metadata move completed')
            context=patch.object(recovery.os,'replace',side_effect=interrupt)
        else:
            copy=recovery.shutil.copy2
            def interrupt(source,destination,*args,**kwargs):
                if Path(first_install.filesystem_path(source))==Path(first_install.filesystem_path(saved)):
                    if point=='copied':copy(source,destination,*args,**kwargs)
                    interruptions.append(point)
                    raise KeyboardInterrupt('metadata copy interrupted')
                return copy(source,destination,*args,**kwargs)
            context=patch.object(recovery.shutil,'copy2',side_effect=interrupt)
        with context:
            with self.assertRaises(KeyboardInterrupt):self.run_recover()
        self.assertEqual(interruptions,[point])
        self.assertFalse(target.exists())
        if legacy:
            journal=recovery.load(self.home,self.root)
            journal.plan.pop('metadataWrites');journal.save()
        return journal,target

    def test_metadata_restore_retry_after_owned_archive_move_restores_original_configuration(self):
        self.interrupt_metadata_restore('move');self.run_recover();self.assert_restored()

    def test_metadata_restore_retry_before_copy_restores_original_configuration(self):
        self.interrupt_metadata_restore('copy');self.run_recover();self.assert_restored()

    def test_metadata_restore_retry_after_copy_before_replace_restores_original_configuration(self):
        self.interrupt_metadata_restore('copied');self.run_recover();self.assert_restored()

    def test_legacy_schema_one_metadata_restore_checkpoint_can_resume_its_owned_move(self):
        self.interrupt_metadata_restore('move',legacy=True);self.run_recover();self.assert_restored()

    def test_metadata_restore_checkpoint_cannot_overwrite_a_new_unknown_user_file(self):
        _,target=self.interrupt_metadata_restore('move')
        target.write_text('new private user configuration after interrupted recovery')
        with self.assertRaisesRegex(RuntimeError,'当前配置已保留'):self.run_recover()
        self.assertEqual(target.read_text(),'new private user configuration after interrupted recovery')

    def test_metadata_restore_retry_rejects_changed_owned_archive(self):
        journal,target=self.interrupt_metadata_restore('move')
        entry=json.loads(journal.file.read_text())['recoveryPlan']['metadataRestores']['hermes:config.yaml']
        (self.backup/entry['archive']).write_text('modified failed output')
        with self.assertRaisesRegex(RuntimeError,'配置恢复归档'):self.run_recover()
        self.assertFalse(target.exists())

    def test_metadata_restore_retry_rejects_same_bytes_under_a_different_archive_identity(self):
        journal,target=self.interrupt_metadata_restore('move')
        entry=json.loads(journal.file.read_text())['recoveryPlan']['metadataRestores']['hermes:config.yaml']
        archive=self.backup/entry['archive'];replacement=self.base/'replacement'
        replacement.write_bytes(archive.read_bytes());os.replace(replacement,archive)
        with self.assertRaisesRegex(RuntimeError,'配置恢复归档'):self.run_recover()
        self.assertFalse(target.exists())

    def test_service_restore_failure_can_retry_without_replacing_old_files(self):
        journal=self.journal(); journal.snapshot_state(); journal.swap('app')
        def fail(*_): raise RuntimeError('service restore failed')
        with self.assertRaisesRegex(RuntimeError,'service restore failed'):self.run_recover(resume=fail)
        self.assert_restored()
        facts = recovery.effects(self.home, self.root)
        self.assertEqual(facts['recoveryOutcome'], 'files-restored-start-failed')
        self.assertEqual(facts['status'], 'restored')
        self.assertFalse(facts['canRecover'])
        inode=self.old.stat().st_ino
        self.run_recover(); self.assert_restored()
        self.assertEqual(self.old.stat().st_ino,inode)
        self.assertEqual(recovery.effects(self.home, self.root)['recoveryOutcome'], 'restored-and-verified')

    def test_interrupted_service_resume_keeps_verified_program_terminal(self):
        journal = self.journal()
        journal.snapshot_state()
        journal.swap('app')

        def interrupted(*_):
            raise KeyboardInterrupt('interrupted service startup')

        with self.assertRaises(KeyboardInterrupt):
            self.run_recover(resume=interrupted)
        self.assert_restored()
        self.assertEqual(recovery.effects(self.home, self.root)['recoveryOutcome'], 'files-restored-start-failed')
        # Reading the durable result cannot replay service startup. An explicit
        # recovery request may finish only the service side of the transaction.
        self.assertFalse(recovery.assess(self.home, self.root)['canRecover'])
        self.assertEqual(self.resume_calls, [])
        self.run_recover()
        self.assertEqual(self.resume_calls, [True])
        self.assertEqual(recovery.effects(self.home, self.root)['recoveryOutcome'], 'restored-and-verified')

    def test_recovery_requires_explicit_offline_proof_before_restoring_files(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        with self.assertRaisesRegex(RuntimeError,'停止状态'):
            recovery.recover(self.home,self.root,stop=lambda *_:{'running':False},
                             resume=lambda *_:self.resume_calls.append(True),verify=lambda *_:dict(self.before))
        self.assertEqual((self.old/'program.txt').read_text(),'new program')
        self.assertEqual(self.resume_calls,[])

    def test_recovery_missing_service_facts_are_not_treated_as_stopped(self):
        self.before.update(running=False,gatewayRunning=False)
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        with self.assertRaisesRegex(RuntimeError,'服务状态'):
            recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                             verify=lambda *_:{'version':self.before['version']})

    def test_successful_start_may_change_managed_code_without_false_recovery_failure(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        def start(*_): (self.old/'generated.txt').write_text('runtime generated file')
        result=recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},resume=start,
                                verify=lambda *_:dict(self.before))
        self.assertEqual(result['status'],'restored')
        self.assertEqual((self.old/'generated.txt').read_text(),'runtime generated file')

    def test_user_config_change_before_first_write_is_retained_during_recovery(self):
        journal=self.journal(metadata_changes=False)
        (self.home/'config.yaml').write_text('user changed config after preparation')
        with self.assertRaises(RuntimeError) as raised: journal.seal_offline({'offline':True})
        self.assertEqual(raised.exception.code,'CONDITIONS_CHANGED')
        self.run_recover()
        self.assertEqual((self.home/'config.yaml').read_text(),'user changed config after preparation')

    def cron_journal(self):
        # Only the gateway's run bookkeeping changes while services stop.
        # The task definition and all user configuration remain unchanged.
        for name, saved in [('config.yaml','host/config.yaml'),('AGENTS.md','agents-rollback/AGENTS.md')]:
            shutil.copy2(self.backup/saved,self.home/name)
        (self.root/'tavern-updates').mkdir()
        shutil.copy2(self.backup/'host/update-receipts/installed.json',self.root/'tavern-updates/installed.json')
        cron=self.home/'cron/jobs.json';cron.parent.mkdir()
        prepared={'jobs':[{'id':'daily','script':'nora-tavern-update-check.py',
            'schedule':{'kind':'cron','expr':'0 9 * * *'},'enabled':True,'state':'scheduled',
            'run_claim':{'by':'fixture-gateway'},'last_run_at':None}], 'updated_at':'before-stop'}
        cron.write_text(json.dumps(prepared))
        first_install.snapshot_targets(self.home,[cron],self.backup/'managed')
        journal=self.journal(state=False,metadata_changes=False)
        offline={'jobs':[{**prepared['jobs'][0],'run_claim':None,'last_run_at':'2026-10-11T02:00:00Z',
            'last_status':'ok','next_run_at':'2026-10-12T01:00:00Z'}], 'updated_at':'after-stop'}
        cron.write_text(json.dumps(offline))
        return journal,cron,offline

    def test_offline_cron_runtime_updates_keep_task_definitions_and_latest_state_on_recovery(self):
        journal,cron,offline=self.cron_journal()
        journal.seal_offline({'offline':True})
        journal.mark_metadata([cron]);journal.swap('app')
        self.run_recover()
        self.assertEqual(json.loads(cron.read_text()),offline)
        self.assertEqual(len(journal.metadata_diagnostics()),1)
        self.assertIn('classification=runtime-state-only',journal.metadata_diagnostics()[0])
        self.assertNotIn(str(self.home),journal.metadata_diagnostics()[0])

    def test_runtime_snapshot_tampering_is_rejected_before_service_or_file_changes(self):
        journal,cron,_=self.cron_journal();journal.seal_offline({'offline':True})
        (self.backup/'runtime-state/cron-jobs.json').write_text('{"jobs":[]}')
        with self.assertRaisesRegex(RuntimeError,'运行状态恢复快照'):self.run_recover()
        self.assertEqual(self.stop_calls,[])
        self.assertEqual((self.old/'program.txt').read_text(),'old program')

    def test_cron_definition_change_is_rejected_and_unknown_user_content_survives_recovery(self):
        journal,cron,offline=self.cron_journal()
        offline['jobs'][0]['script']='user-selected-script.py'
        offline['jobs'][0]['prompt']='private user task secret-fixture'
        cron.write_text(json.dumps(offline))
        with self.assertRaises(RuntimeError) as raised:journal.seal_offline({'offline':True})
        self.assertEqual(raised.exception.code,'CONDITIONS_CHANGED')
        self.assertIn('path=hermes:cron/jobs.json',str(raised.exception))
        self.assertIn('type=task-definitions-and-runtime-state',str(raised.exception))
        self.assertNotIn('private user task',str(raised.exception))
        self.run_recover()
        self.assertEqual(json.loads(cron.read_text()),offline)

    def test_cron_definition_changed_after_updater_write_is_not_overwritten_by_recovery(self):
        journal,cron,offline=self.cron_journal();journal.seal_offline({'offline':True})
        journal.mark_metadata([cron])
        changed={**offline,'jobs':[{**offline['jobs'][0],'script':'new-updater-script.py'}]}
        cron.write_text(json.dumps(changed));journal.finish_metadata([cron])
        changed['jobs'][0]['script']='user-edited-after-update.py'
        cron.write_text(json.dumps(changed));journal.swap('app')
        with self.assertRaisesRegex(RuntimeError,'当前配置已保留'):self.run_recover()
        self.assertEqual(json.loads(cron.read_text()),changed)

    def test_unreceipted_deletion_is_not_assumed_to_be_an_owned_writer_output(self):
        journal,cron,_=self.cron_journal();journal.seal_offline({'offline':True})
        journal.mark_metadata([cron]);cron.unlink();journal.swap('app')
        with self.assertRaisesRegex(RuntimeError,'当前配置已保留'):self.run_recover()
        self.assertFalse(cron.exists())

    def test_interrupted_partial_owned_write_preserves_unknown_current_bytes_and_original_backup(self):
        journal,cron,_=self.cron_journal();journal.seal_offline({'offline':True})
        journal.mark_metadata([cron]);journal.swap('app')
        original=(self.backup/'managed/targets/cron/jobs.json').read_bytes()
        partial=b'{"jobs": [uncompleted writer output'
        cron.write_bytes(partial)
        with self.assertRaisesRegex(RuntimeError,'未归属的变化'):self.run_recover()
        self.assertEqual(cron.read_bytes(),partial)
        self.assertEqual((self.backup/'managed/targets/cron/jobs.json').read_bytes(),original)
        self.assertEqual(json.loads(journal.file.read_text())['status'],'recovery-failed')

    def test_schema_one_legacy_journal_without_receipts_closes_with_already_original_configuration(self):
        journal=self.journal();journal.plan.pop('metadataWrites');journal.save()
        shutil.copy2(self.backup/'host/config.yaml',self.home/'config.yaml')
        shutil.copy2(self.backup/'agents-rollback/AGENTS.md',self.home/'AGENTS.md')
        journal.snapshot_state();journal.swap('app');self.run_recover();self.assert_restored()

    def assert_legacy_config_is_preserved(self, *, explicit_intents):
        journal=self.journal();journal.plan.pop('metadataWrites')
        if not explicit_intents:journal.plan.pop('metadataIntents')
        journal.save();journal.swap('app')
        target=self.home/'config.yaml';target.write_text('latest user-owned configuration')
        self.assertEqual(self.run_recover()['status'],'restored')
        self.assertEqual(target.read_text(),'latest user-owned configuration')
        self.assertEqual((self.old/'program.txt').read_text(),'old program')
        self.assertEqual((self.backup/'host/config.yaml').read_text(),'old config')

    def test_legacy_journal_without_write_receipts_keeps_current_user_configuration(self):
        self.assert_legacy_config_is_preserved(explicit_intents=True)

    def test_legacy_journal_without_write_intents_keeps_current_user_configuration(self):
        self.assert_legacy_config_is_preserved(explicit_intents=False)

    def test_retry_after_metadata_restored_does_not_overwrite_new_user_configuration(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        with self.assertRaisesRegex(RuntimeError,'service restore failed'):
            self.run_recover(resume=lambda *_:(_ for _ in ()).throw(RuntimeError('service restore failed')))
        (self.home/'config.yaml').write_text('user changed config while recovery waits')
        self.run_recover()
        self.assertEqual((self.home/'config.yaml').read_text(),'user changed config while recovery waits')

    def test_pending_code_snapshot_is_sealed_after_offline_without_changing_identity(self):
        journal=self.journal(state=False,metadata_changes=False)
        # This simulates an ordinary file generated before service stop. It is
        # updater-managed code, while user configuration remains authoritative.
        (self.old/'generated.txt').write_text('generated before stop')
        (self.home/'config.yaml').write_text('old config')
        (self.home/'AGENTS.md').write_text('old instructions')
        (self.root/'tavern-updates/installed.json').write_text('{"version":"2.3.17"}')
        journal.seal_offline({'offline':True});journal.swap('app');self.run_recover()
        self.assertEqual((self.old/'generated.txt').read_text(),'generated before stop')

    def test_effects_require_trusted_intents_instead_of_nonterminal_status_alone(self):
        journal=self.journal(metadata_changes=False)
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'untouched')
        journal.swap('app')
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'changed')
        self.run_recover()
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'restored')
        record=json.loads(journal.file.read_text());record['recoveryPlan']['targets'][0]['phase']='invented';journal.file.write_text(json.dumps(record))
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'unknown')

    def test_effects_do_not_authorize_a_prepared_record_with_changed_backup_bytes(self):
        self.journal(metadata_changes=False)
        (self.backup/'host/config.yaml').write_text('tampered backup')
        self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'unknown')

    def test_committed_backup_can_be_observed_but_never_recovered(self):
        journal=self.committed_journal()
        receipt=self.backup/'nora-update-backup.json'
        self.assertEqual(json.loads(receipt.read_text())['status'],'committed')
        previous={path:path.read_bytes() for path in (journal.file,receipt,
            self.old/'program.txt',self.state/'chat.txt',self.home/'config.yaml')}
        self.assertEqual(recovery.load(self.home,self.root).record['status'],'committed')
        effects=recovery.effects(self.home,self.root)
        self.assertEqual(effects['effectState'],'changed')
        self.assertEqual(effects['status'],'committed')
        self.assertEqual(effects['reason'],'')
        self.assertFalse(effects['canRecover'])
        self.assertEqual(recovery.assess(self.home,self.root),
                         {'canRecover':False,'reason':'更新已提交，无需恢复'})
        with self.assertRaisesRegex(RuntimeError,'更新已提交，无需恢复'):self.run_recover()
        self.assertEqual(self.stop_calls,[]);self.assertEqual(self.resume_calls,[])
        self.assertEqual({path:path.read_bytes() for path in previous},previous)

    def test_committed_backup_tampering_still_refuses_before_stop(self):
        for mode in ('receipt','config','program','state'):
            with self.subTest(mode=mode):
                self.setUp();journal=self.committed_journal()
                self.assertEqual(recovery.effects(self.home,self.root)['effectState'],'changed')
                if mode=='receipt':
                    receipt=self.backup/'nora-update-backup.json'
                    record=json.loads(receipt.read_text());record['owner']='unknown-updater'
                    receipt.write_text(json.dumps(record))
                elif mode=='config':(self.backup/'host/config.yaml').write_text('tampered backup')
                elif mode=='program':(self.backup/'trees/app/program.txt').write_text('tampered backup')
                else:(self.backup/'state/chat.txt').write_text('tampered backup')
                effects=recovery.effects(self.home,self.root)
                self.assertEqual(effects['effectState'],'unknown')
                self.assertFalse(effects['canRecover'])
                self.assertIn('备份',effects['reason'])
                previous=journal.file.read_bytes()
                with self.assertRaisesRegex(RuntimeError,'备份'):self.run_recover()
                self.assertEqual(self.stop_calls,[]);self.assertEqual(self.resume_calls,[])
                self.assertEqual(journal.file.read_bytes(),previous)
                self.assertEqual((self.old/'program.txt').read_text(),'new program')
                self.assertEqual((self.state/'chat.txt').read_text(),'old chat')

    def test_recovery_never_overwrites_configuration_without_its_write_intent(self):
        journal=self.journal(metadata_changes=False);journal.swap('app')
        (self.home/'config.yaml').write_text('latest user-owned configuration')
        self.run_recover()
        self.assertEqual((self.home/'config.yaml').read_text(),'latest user-owned configuration')

    def test_failed_checkpoint_save_does_not_replace_recovery_primary_error(self):
        journal=self.journal();journal.swap('app')
        original_save=recovery.Journal.save
        def save(journal,status=None):
            if journal.record.get('error'): raise PermissionError('checkpoint write denied')
            return original_save(journal,status)
        failure=RuntimeError('actual service recovery failure')
        with patch.object(recovery.Journal,'save',save):
            with self.assertRaises(RuntimeError) as raised:
                recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},
                    resume=lambda *_:(_ for _ in ()).throw(failure),verify=lambda *_:dict(self.before))
        self.assertIs(raised.exception,failure)
        self.assertIsInstance(failure.secondary_errors[0],PermissionError)

    def test_partial_state_snapshot_keeps_original_state(self):
        journal=self.journal(); journal.swap('app')
        journal.plan['state']['phase']='copying';journal.save()
        (self.backup/'state').mkdir();(self.backup/'state/partial').write_text('partial')
        self.run_recover(); self.assert_restored()
        self.assertEqual((self.backup/'state/partial').read_text(),'partial')

    def test_migration_state_archive_interruption_restores_original_exactly(self):
        journal=self.journal();self.apply_data_migration(journal);journal.swap('app')
        (self.state/'chat.txt').write_text('changed by new runtime')
        self.interrupt_replace(self.run_recover,self.backup/'failed-new/state')
        self.run_recover();self.assert_restored()
        self.assertEqual((self.backup/'failed-new/state/chat.txt').read_text(),'changed by new runtime')

    def test_tampered_or_missing_backup_refuses_before_stop(self):
        for mode in ('receipt','program','missing','path'):
            with self.subTest(mode=mode):
                self.setUp()
                journal=self.journal();journal.snapshot_state();journal.swap('app')
                if mode=='receipt':(self.backup/'nora-update-backup.json').write_text('{}')
                if mode=='program':(self.backup/'trees/app/program.txt').write_text('tampered')
                if mode=='missing':(self.backup/'trees/app/program.txt').unlink()
                if mode=='path':
                    journal.plan['targets'][0]['relative']='../../outside';journal.save()
                with self.assertRaises(RuntimeError):self.run_recover()
                self.assertEqual(self.stop_calls,[])
                self.assertEqual((self.old/'program.txt').read_text(),'new program')

    def test_unknown_target_identity_refuses_without_deleting_it(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        outside=self.base/'outside'; self.old.rename(outside)
        self.old.mkdir();(self.old/'program.txt').write_text('unknown program')
        with self.assertRaises(RuntimeError):self.run_recover()
        self.assertEqual((self.old/'program.txt').read_text(),'unknown program')
        self.assertEqual(self.stop_calls,[])

    def test_old_schema_without_recovery_plan_stays_blocked(self):
        target=self.root/'tavern-updates/transaction.json';target.parent.mkdir()
        target.write_text(json.dumps({'schema':1,'status':'prepared','backup':str(self.backup),'version':'2.4.1'}))
        with self.assertRaisesRegex(RuntimeError,'恢复计划'):self.run_recover()
        self.assertEqual(self.stop_calls,[])

    def test_terminal_and_unknown_states_are_never_offered_or_rewritten(self):
        for status in ('committed','restored','unexpected',None):
            with self.subTest(status=status):
                self.setUp();journal=self.journal();journal.save(status)
                if status is None:
                    journal.record.pop('status');journal.save()
                previous=journal.file.read_bytes();callbacks=[]
                self.assertFalse(recovery.assess(self.home,self.root)['canRecover'])
                with self.assertRaises(RuntimeError):
                    recovery.recover(self.home,self.root,stop=lambda *_:(callbacks.append('stop') or {'offline':True}),
                        resume=lambda *_:callbacks.append('resume'),verify=lambda *_:callbacks.append('verify'))
                self.assertEqual(callbacks,[])
                self.assertEqual(journal.file.read_bytes(),previous)

    def test_prepared_and_failed_states_use_the_same_real_restore_contract(self):
        for status in ('prepared','recovery-failed'):
            with self.subTest(status=status):
                self.setUp();journal=self.journal();journal.snapshot_state();journal.swap('app');journal.save(status)
                self.assertTrue(recovery.assess(self.home,self.root)['canRecover'])
                self.run_recover();self.assert_restored()

    def test_nonobject_records_and_targets_refuse_before_stop(self):
        for mode in ('record','receipt','installed','targets','target','state','lifecycle'):
            with self.subTest(mode=mode):
                self.setUp();journal=self.journal();journal.snapshot_state();journal.swap('app')
                if mode=='record':recovery.atomic_json(journal.file,[])
                elif mode=='receipt':recovery.atomic_json(self.backup/'nora-update-backup.json',None)
                elif mode=='installed':recovery.atomic_json(self.backup/'host/update-receipts/installed.json',[])
                else:
                    journal.plan[mode if mode!='target' else 'targets']={
                        'targets':{},'target':[None],'state':[],'lifecycle':[]}[mode]
                    journal.save()
                self.assertFalse(recovery.assess(self.home,self.root)['canRecover'])
                with self.assertRaises(RuntimeError):self.run_recover()
                self.assertEqual(self.stop_calls,[])

    def test_offline_restore_damage_to_backups_ledgers_or_operations_is_rejected_before_reopening(self):
        for directory in ('backups','nora-story-ledger','nora-world-core/operations'):
            with self.subTest(directory=directory):
                self.setUp()
                document=self.state/'native/default-user'/directory/'saved.json'
                document.parent.mkdir(parents=True);document.write_text('original user data')
                journal=self.journal();self.apply_data_migration(journal);journal.swap('app')
                original=recovery.Journal.restore_metadata
                def damage(current):
                    original(current);document.write_text('damaged before verified reopening')
                with patch.object(recovery.Journal,'restore_metadata',damage):
                    with self.assertRaisesRegex(RuntimeError,'剧情数据发生变化'):self.run_recover()
                self.assertEqual(self.resume_calls,[])
                self.assertEqual(recovery.effects(self.home,self.root)['recoveryOutcome'],'recovery-required')
                self.assertEqual(json.loads(journal.file.read_text())['status'],'recovery-failed')
                self.assertEqual((self.old/'program.txt').read_text(),'old program')

    def apply_data_migration(self, journal):
        prepared=self.base/'migrated-state'
        shutil.copytree(self.state,prepared)
        journal.apply_state(prepared)

    def test_assessment_does_not_hash_program_or_state_trees(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        with patch.object(recovery,'digest',side_effect=AssertionError('poll must not hash trees')):
            self.assertTrue(recovery.assess(self.home,self.root)['canRecover'])

    def test_status_exposes_only_a_validated_recovery_operation_binding_without_writes(self):
        journal=self.journal(state=False)
        operation_id='11111111-1111-4111-8111-111111111111'
        journal.record.update(operationId=operation_id,ownerEpoch=1)
        journal.save('recovery-failed')
        before=journal.file.read_bytes()
        with patch.object(nora_system,'recovery_module',return_value=recovery):
            result=nora_system.update_recovery(self.root,self.home)
        self.assertTrue(result['canRecover'])
        self.assertEqual(result.get('operationId'),operation_id)
        self.assertEqual(journal.file.read_bytes(),before)
        journal.plan['installRoot']=str(self.base/'another-instance')
        journal.save()
        with patch.object(nora_system,'recovery_module',return_value=recovery):
            invalid=nora_system.update_recovery(self.root,self.home)
        self.assertFalse(invalid['canRecover'])
        self.assertNotIn('operationId',invalid,'an unvalidated raw transaction cannot release a recovery gate')

    def test_large_self_written_transaction_is_readable_and_cap_preserves_checkpoint(self):
        journal=self.journal()
        journal.record['capacityFixture']='x'*(2*1024*1024)
        journal.save();previous=journal.file.read_bytes()
        self.assertGreater(len(previous),2*1024*1024)
        self.assertEqual(recovery.load(self.home,self.root).record['capacityFixture'],journal.record['capacityFixture'])
        self.assertTrue(recovery.assess(self.home,self.root)['canRecover'])
        with patch.object(recovery,'MAX_TRANSACTION_BYTES',len(previous)+100):
            journal.record['capacityFixture']+='y'*1000
            with self.assertRaisesRegex(RuntimeError,'容量'):
                journal.save('recovery-failed')
            self.assertEqual(journal.file.read_bytes(),previous)
            self.assertEqual(recovery.load(self.home,self.root).record['status'],'prepared')

    def test_windows_managed_snapshot_paths_restore_using_exact_whitelist(self):
        managed=self.backup/'managed'
        (managed/'targets/cron').mkdir(parents=True)
        (managed/'targets/scripts').mkdir()
        (managed/'targets/cron/jobs.json').write_text('old jobs')
        (managed/'targets/scripts/nora-instance.py').write_text('old script')
        records=[{'path':'cron\\jobs.json','existed':True},
                 {'path':'scripts\\nora-instance.py','existed':True}]
        (managed/'snapshot.json').write_text(json.dumps(records))
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        (self.home/'cron').mkdir();(self.home/'cron/jobs.json').write_text('new jobs')
        journal.finish_metadata([self.home/'cron/jobs.json'])
        recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                         verify=lambda *_:dict(self.before))
        self.assertEqual((self.home/'cron/jobs.json').read_text(),'old jobs')
        self.assertEqual((self.home/'scripts/nora-instance.py').read_text(),'old script')
        self.assertEqual((managed/'targets/cron/jobs.json').read_text(),'old jobs')

    @unittest.skipIf(os.name=='nt','POSIX permission restoration')
    def test_identical_config_bytes_still_restore_original_permissions(self):
        saved=self.backup/'host/config.yaml';saved.write_text('same config');saved.chmod(0o600)
        active=self.home/'config.yaml';active.write_text('same config');active.chmod(0o644)
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                         verify=lambda *_:dict(self.before))
        self.assertEqual(active.stat().st_mode&0o777,0o600)

    def test_metadata_backup_link_is_rejected_before_stopping(self):
        managed=self.backup/'managed';(managed/'targets/clawchat-skills').mkdir(parents=True)
        (managed/'snapshot.json').write_text(json.dumps([{'path':'clawchat-skills','existed':True}]))
        outside=self.base/'outside-secret';outside.mkdir();(outside/'untouched').write_text('local-only')
        linked=managed/'targets/clawchat-skills/external'
        if os.name=='nt':
            import subprocess
            subprocess.run(['cmd.exe','/c','mklink','/J',str(linked),str(outside)],check=True,capture_output=True,timeout=30)
        else:linked.symlink_to(outside,target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError,'链接'):
            self.journal()
        self.assertEqual(self.stop_calls,[])
        self.assertEqual((outside/'untouched').read_text(),'local-only')

    def test_recovery_lock_conflicts_with_the_same_installer_lock(self):
        with recovery.recovery_lock(self.root):
            with self.assertRaisesRegex(RuntimeError,'更新.*正在进行'):
                with recovery.recovery_lock(self.root):pass
        with recovery.recovery_lock(self.root):pass

    def test_new_clawchat_connection_is_allowed_if_previously_disconnected(self):
        journal=self.journal();journal.snapshot_state();journal.swap('app')
        recovery.recover(self.home,self.root,stop=lambda *_:{'offline':True},resume=lambda *_:None,
                         verify=lambda *_:{**self.before,'clawchatConnected':True})
        self.assert_restored()

    def test_managed_instance_port_and_original_service_plan_are_required(self):
        instance={'schema':1,'noraHome':str(self.base),'hermesHome':str(self.home),
                  'installRoot':str(self.root),'port':8799}
        (self.home/'nora-instance.json').write_text(json.dumps(instance))
        lifecycle={**instance,'before':dict(self.before)}
        journal=recovery.Journal.create(self.home,self.root,self.backup,
            [('app',self.new,self.old)],version='2.4.2',before=self.before,lifecycle=lifecycle)
        for change in ({'port':True},{'port':80},{'before':{**self.before,'running':False}}):
            with self.subTest(change=change):
                journal.plan['lifecycle']={**lifecycle,**change};journal.save()
                with self.assertRaises(RuntimeError):self.run_recover()
                self.assertEqual(self.stop_calls,[])


class CrossRestartIdentityTests(unittest.TestCase):
    """US-001: Cross-restart persistent identity contract (device_map + st_ino + SHA-256)."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='nora-cross-restart-id-')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.home = self.base / 'hermes'
        self.root = self.base / 'tavern'
        self.home.mkdir()
        self.root.mkdir()
        (self.root / 'tavern-updates').mkdir()
        self.backup = self.root / 'tavern-backups/20261124-2.7.3-abcd1234'
        self.backup.mkdir(parents=True)
        self.before = {'scope': 'standalone-tavern', 'version': '2.7.2', 'running': False}
        self._init_backup_metadata()

    def _init_backup_metadata(self):
        receipt = {
            'schema': 'nora-update-backup/1',
            'owner': 'nora-tavern-updater',
            'installRoot': str(self.root),
            'backupId': self.backup.name,
            'status': 'prepared',
        }
        (self.backup / recovery.RECEIPT).write_text(json.dumps(receipt))
        (self.backup / 'host/update-receipts').mkdir(parents=True)
        (self.backup / 'host/update-receipts/installed.json').write_text(json.dumps({'version': '2.7.2'}))
        (self.backup / 'host/config.yaml').write_text('model: old\n')
        (self.home / 'config.yaml').write_text('model: old\n')
        (self.backup / 'agents-rollback').mkdir(parents=True)
        (self.backup / 'agents-rollback/AGENTS.md').write_text('old agents\n')
        (self.home / 'AGENTS.md').write_text('old agents\n')

    def _four_target_journal(self, *, include_npm_bin_symlink=False, status='prepared'):
        targets_spec = [
            ('app', self.root / 'apps/tavern-runtime', 'program.txt', 'old app 2.7.2', 'new app 2.7.3'),
            ('ops', self.root / 'apps/tavern-ops', 'runner.py', 'old ops 2.7.2', 'new ops 2.7.3'),
            ('nora-mcp', self.root / 'apps/nora-mcp', 'server.js', 'old mcp 2.7.2', 'new mcp 2.7.3'),
            ('skill-system-tavern-updater', self.home / 'skills/system/tavern-updater', 'SKILL.md', 'old skill', 'new skill'),
        ]
        swaps = []
        stage_root = self.base / 'staged'
        for name, target, filename, old_text, new_text in targets_spec:
            target.mkdir(parents=True, exist_ok=True)
            (target / filename).write_text(old_text)
            if include_npm_bin_symlink and name == 'nora-mcp' and os.name != 'nt':
                bin_dir = target / 'node_modules/.bin'
                bin_dir.mkdir(parents=True, exist_ok=True)
                (target / 'node_modules/yaml').mkdir(parents=True, exist_ok=True)
                (target / 'node_modules/yaml/bin.mjs').write_text('console.log(1)\n')
                (bin_dir / 'yaml').symlink_to('../yaml/bin.mjs')
            staged = stage_root / name
            staged.mkdir(parents=True, exist_ok=True)
            (staged / filename).write_text(new_text)
            swaps.append((name, staged, target))
        journal = recovery.Journal.create(
            self.home, self.root, self.backup, swaps, version='2.7.3', before=self.before)
        for name, _, _ in swaps:
            journal.swap(name)
        journal.save(status)
        return journal, targets_spec

    def _rewrite_recorded_device(self, journal, old_dev=11113, *, overrides=None):
        overrides = overrides or {}
        record = json.loads(journal.file.read_text(encoding='utf-8'))
        for item in record['recoveryPlan']['targets']:
            dev = overrides.get(item['name'], old_dev)
            if item.get('oldIdentity') is not None:
                item['oldIdentity'] = [dev, item['oldIdentity'][1]]
            if item.get('newIdentity') is not None:
                item['newIdentity'] = [dev, item['newIdentity'][1]]
        recovery.atomic_json(journal.file, record)

    def test_uniform_st_dev_drift_across_four_backups_allows_effects_and_recover(self):
        journal, targets_spec = self._four_target_journal(include_npm_bin_symlink=True)
        real_dev = (self.backup / 'trees/app').lstat().st_dev
        recorded_dev = 11113 if real_dev != 11113 else 11114
        self._rewrite_recorded_device(journal, old_dev=recorded_dev)

        observed = recovery.effects(self.home, self.root)
        self.assertEqual(observed['effectState'], 'changed', observed)
        self.assertEqual(observed['recoveryOutcome'], 'recovery-required', observed)
        self.assertTrue(observed['canRecover'], observed)

        loaded = recovery.load(self.home, self.root, full=True)
        self.assertEqual(len(loaded.plan['targets']), 4)

        restored = recovery.recover(
            self.home, self.root,
            stop=lambda *_: {'offline': True},
            resume=lambda *_: None,
            verify=lambda *_: {'version': '2.7.2', 'running': False},
        )
        self.assertEqual(restored['status'], 'restored')
        for _, target, filename, old_text, _ in targets_spec:
            self.assertEqual((target / filename).read_text(), old_text)

    def test_st_dev_drift_rejects_single_byte_tampering_in_backup(self):
        journal, _ = self._four_target_journal()
        real_dev = (self.backup / 'trees/app').lstat().st_dev
        recorded_dev = 11113 if real_dev != 11113 else 11114
        self._rewrite_recorded_device(journal, old_dev=recorded_dev)

        (self.backup / 'trees/app/program.txt').write_text('old app 2.7.X')
        observed = recovery.effects(self.home, self.root)
        self.assertEqual(observed['effectState'], 'unknown')
        self.assertFalse(observed['canRecover'])
        with self.assertRaises(RuntimeError):
            recovery.load(self.home, self.root, full=True)

    def test_st_dev_drift_rejects_inode_change_even_with_identical_bytes(self):
        journal, _ = self._four_target_journal()
        real_dev = (self.backup / 'trees/app').lstat().st_dev
        recorded_dev = 11113 if real_dev != 11113 else 11114
        self._rewrite_recorded_device(journal, old_dev=recorded_dev)

        saved_app = self.backup / 'trees/app'
        clone = self.base / 'cloned-app'
        shutil.copytree(saved_app, clone)
        shutil.rmtree(saved_app)
        os.replace(clone, saved_app)

        observed = recovery.effects(self.home, self.root)
        self.assertEqual(observed['effectState'], 'unknown')
        self.assertFalse(observed['canRecover'])
        with self.assertRaises(RuntimeError):
            recovery.load(self.home, self.root, full=True)

    @unittest.skipIf(os.name == 'nt', 'POSIX symlink test')
    def test_st_dev_drift_rejects_symlink_substitution_for_backup_dir_or_file(self):
        for mode in ('dir', 'file'):
            with self.subTest(mode=mode):
                self.setUp()
                journal, _ = self._four_target_journal()
                real_dev = (self.backup / 'trees/app').lstat().st_dev
                recorded_dev = 11113 if real_dev != 11113 else 11114
                self._rewrite_recorded_device(journal, old_dev=recorded_dev)

                if mode == 'dir':
                    outside = self.base / 'outside-app'
                    shutil.move(str(self.backup / 'trees/app'), str(outside))
                    (self.backup / 'trees/app').symlink_to(outside, target_is_directory=True)
                else:
                    outside_file = self.base / 'outside-program.txt'
                    outside_file.write_text('old app 2.7.2')
                    (self.backup / 'trees/app/program.txt').unlink()
                    (self.backup / 'trees/app/program.txt').symlink_to(outside_file)

                observed = recovery.effects(self.home, self.root)
                self.assertEqual(observed['effectState'], 'unknown')
                self.assertFalse(observed['canRecover'])
                with self.assertRaises(RuntimeError):
                    recovery.load(self.home, self.root, full=True)

    def test_st_dev_drift_rejects_conflicting_device_mappings(self):
        # Forward conflict: same old_dev=11113 observed on two different new_devs (11122 and 11123).
        journal, _ = self._four_target_journal()
        self._rewrite_recorded_device(journal, old_dev=11113)
        original_identity = recovery.identity

        def split_dev_identity(path):
            value = original_identity(path)
            if value is None:
                return None
            if Path(path).name == 'ops':
                return [11123, value[1]]
            return [11122, value[1]]

        with patch.object(recovery, 'identity', side_effect=split_dev_identity):
            observed = recovery.effects(self.home, self.root)
            self.assertEqual(observed['effectState'], 'unknown')
            self.assertFalse(observed['canRecover'])
            with self.assertRaises(RuntimeError):
                recovery.load(self.home, self.root, full=True)

        # Injectivity conflict: two distinct old_devs (11113 and 11114) mapped to same new_dev.
        self.setUp()
        journal, _ = self._four_target_journal()
        real_dev = (self.backup / 'trees/app').lstat().st_dev
        dev_a = 11113 if real_dev != 11113 else 11115
        dev_b = 11114 if real_dev != 11114 else 11116
        self._rewrite_recorded_device(journal, old_dev=dev_a, overrides={'ops': dev_b})
        observed = recovery.effects(self.home, self.root)
        self.assertEqual(observed['effectState'], 'unknown')
        self.assertFalse(observed['canRecover'])
        with self.assertRaises(RuntimeError):
            recovery.load(self.home, self.root, full=True)

        # Hybrid conflict: 3 backups unchanged (real_dev -> real_dev), 1 backup drifted (real_dev -> other_dev).
        self.setUp()
        journal, _ = self._four_target_journal()
        real_dev = (self.backup / 'trees/app').lstat().st_dev
        drifted_dev = 11123 if real_dev != 11123 else 11124

        def hybrid_identity(path):
            value = original_identity(path)
            if value is None:
                return None
            if Path(path).name == 'ops':
                return [drifted_dev, value[1]]
            return value

        with patch.object(recovery, 'identity', side_effect=hybrid_identity):
            observed = recovery.effects(self.home, self.root)
            self.assertEqual(observed['effectState'], 'unknown')
            self.assertFalse(observed['canRecover'])
            with self.assertRaises(RuntimeError):
                recovery.load(self.home, self.root, full=True)

    def test_unattested_digestless_target_rejected_under_st_dev_drift(self):
        # Only a newly created target (oldIdentity=None, no SHA-256 backup) cannot self-attest st_dev drift.
        target = self.home / 'skills/system/tavern-updater'
        staged = self.base / 'staged-new-skill'
        staged.mkdir(parents=True)
        (staged / 'SKILL.md').write_text('brand new skill')
        journal = recovery.Journal.create(
            self.home, self.root, self.backup,
            [('skill-system-tavern-updater', staged, target)],
            version='2.7.3', before=self.before)
        journal.swap('skill-system-tavern-updater')
        real_dev = target.lstat().st_dev
        recorded_dev = 11113 if real_dev != 11113 else 11114
        self._rewrite_recorded_device(journal, old_dev=recorded_dev)

        observed = recovery.effects(self.home, self.root)
        self.assertEqual(observed['effectState'], 'unknown')
        self.assertFalse(observed['canRecover'])
        with self.assertRaises(RuntimeError):
            recovery.load(self.home, self.root, full=True)

    def test_retire_volume_backups_accepts_consistent_st_dev_drift_and_rejects_conflict(self):
        app = self.root / 'apps/tavern-runtime'
        ops = self.root / 'apps/tavern-ops'
        app.mkdir(parents=True)
        ops.mkdir(parents=True)
        folder_app = recovery._volume_workspace(self.root, self.backup, app, create=True)
        folder_ops = recovery._volume_workspace(self.root, self.backup, ops, create=True)
        (folder_app / 'saved').write_text('app-v1')
        (folder_ops / 'saved').write_text('ops-v1')
        id_app = recovery.identity(folder_app)
        id_ops = recovery.identity(folder_ops)
        old_dev = 11113 if id_app[0] != 11113 else 11114
        index = {
            'schema': 1,
            'entries': [
                {'state': False, 'name': 'app', 'namespace': 'install', 'relative': 'apps/tavern-runtime',
                 'identity': [old_dev, id_app[1]], 'digest': recovery.digest(folder_app)},
                {'state': False, 'name': 'ops', 'namespace': 'install', 'relative': 'apps/tavern-ops',
                 'identity': [old_dev, id_ops[1]], 'digest': recovery.digest(folder_ops)},
            ],
        }
        recovery.atomic_json(self.backup / 'target-volume-backups.json', index)
        recovery.retire_volume_backups(self.home, self.root, self.backup, self.root / 'tavern-state')
        self.assertFalse(folder_app.exists())
        self.assertFalse(folder_ops.exists())

        # Conflicting old_dev -> same new_dev must fail and retain folders.
        folder_app = recovery._volume_workspace(self.root, self.backup, app, create=True)
        folder_ops = recovery._volume_workspace(self.root, self.backup, ops, create=True)
        (folder_app / 'saved').write_text('app-v2')
        (folder_ops / 'saved').write_text('ops-v2')
        id_app = recovery.identity(folder_app)
        id_ops = recovery.identity(folder_ops)
        index['entries'][0].update(identity=[old_dev, id_app[1]], digest=recovery.digest(folder_app))
        index['entries'][1].update(identity=[old_dev + 1, id_ops[1]], digest=recovery.digest(folder_ops))
        recovery.atomic_json(self.backup / 'target-volume-backups.json', index)
        with self.assertRaisesRegex(RuntimeError, '目标卷备份已变化'):
            recovery.retire_volume_backups(self.home, self.root, self.backup, self.root / 'tavern-state')
        self.assertTrue(folder_app.exists())
        self.assertTrue(folder_ops.exists())

    def test_digestless_new_target_succeeds_when_same_device_attested_by_later_target(self):
        # Put a newly created target BEFORE an existing digest-backed target in targets list.
        new_skill = self.home / 'skills/system/tavern-updater'
        staged_skill = self.base / 'staged-skill'
        staged_skill.mkdir(parents=True)
        (staged_skill / 'SKILL.md').write_text('new skill')
        app = self.root / 'apps/tavern-runtime'
        app.mkdir(parents=True)
        (app / 'program.txt').write_text('old app')
        staged_app = self.base / 'staged-app'
        staged_app.mkdir(parents=True)
        (staged_app / 'program.txt').write_text('new app')
        swaps = [
            ('skill-system-tavern-updater', staged_skill, new_skill),
            ('app', staged_app, app),
        ]
        journal = recovery.Journal.create(
            self.home, self.root, self.backup, swaps, version='2.7.3', before=self.before)
        for name, _, _ in swaps:
            journal.swap(name)
        real_dev = (self.backup / 'trees/app').lstat().st_dev
        recorded_dev = 11113 if real_dev != 11113 else 11114
        self._rewrite_recorded_device(journal, old_dev=recorded_dev)

        observed = recovery.effects(self.home, self.root)
        self.assertEqual(observed['effectState'], 'changed', observed)
        self.assertTrue(observed['canRecover'], observed)
        restored = recovery.recover(
            self.home, self.root,
            stop=lambda *_: {'offline': True},
            resume=lambda *_: None,
            verify=lambda *_: {'version': '2.7.2', 'running': False},
        )
        self.assertEqual(restored['status'], 'restored')
        self.assertEqual((app / 'program.txt').read_text(), 'old app')
        self.assertFalse(new_skill.exists())

    def test_metadata_restore_entry_accepts_consistent_st_dev_drift(self):
        journal, _ = self._four_target_journal()
        config = self.home / 'config.yaml'
        journal.mark_metadata([config])
        config.write_text('model: new\n')
        journal.finish_metadata([config])
        # Simulate an interrupted metadata restore that already moved config.yaml to archive.
        archive_rel = 'failed-new/metadata/' + ('a' * 32) + '/0'
        archive_path = self.backup / archive_rel
        archive_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(config, archive_path)
        archive_id = recovery.identity(archive_path)
        archive_digest = recovery.digest(archive_path)
        saved_digest = recovery.digest(self.backup / 'host/config.yaml')
        real_dev = archive_id[0]
        recorded_dev = 11113 if real_dev != 11113 else 11114
        self._rewrite_recorded_device(journal, old_dev=recorded_dev)
        record = json.loads(journal.file.read_text(encoding='utf-8'))
        record['recoveryPlan']['metadataRestores'] = {
            'hermes:config.yaml': {
                'archive': archive_rel,
                'currentDigest': archive_digest,
                'currentIdentity': [recorded_dev, archive_id[1]],
                'savedDigest': saved_digest,
                'phase': 'archived',
            }
        }
        recovery.atomic_json(journal.file, record)

        restored = recovery.recover(
            self.home, self.root,
            stop=lambda *_: {'offline': True},
            resume=lambda *_: None,
            verify=lambda *_: {'version': '2.7.2', 'running': False},
        )
        self.assertEqual(restored['status'], 'restored')
        self.assertEqual(config.read_text(), 'model: old\n')


if __name__=='__main__':unittest.main()
