"""Deployment consumer regressions grouped by domain; native isolation remains separate."""


# test_updater_host_hook.py
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "ops/updater/update.py"
HOST_HOOK_SPEC = importlib.util.spec_from_file_location("nora_updater_host_hook", MODULE_PATH)
MODULE = importlib.util.module_from_spec(HOST_HOOK_SPEC)
sys.modules[HOST_HOOK_SPEC.name] = MODULE
HOST_HOOK_SPEC.loader.exec_module(MODULE)


class UpdaterHostHookTests(unittest.TestCase):
    def test_marks_a_stale_runtime_hook_for_transactional_replacement(self):
        with tempfile.TemporaryDirectory(prefix="nora-update-hook-") as temporary:
            root = Path(temporary)
            home = root / "home"
            source = root / "source"
            current = home / "hooks/tavern-liveware-register"
            desired = source / "ops/hooks/tavern-liveware-register"
            prepared_root = root / "prepared"
            current.mkdir(parents=True)
            desired.mkdir(parents=True)
            (current / "run.sh").write_text("old provision\n", encoding="utf-8")
            (desired / "run.sh").write_text("ensure\n", encoding="utf-8")
            (desired / "handler.py").write_text("handler\n", encoding="utf-8")
            (desired / "HOOK.yaml").write_text("name: tavern-liveware-register\n", encoding="utf-8")

            swap = MODULE.prepare_host_hook_swap(home, source, prepared_root)

            self.assertEqual(
                swap,
                (
                    "host-hook-tavern-liveware-register",
                    prepared_root / "tavern-liveware-register",
                    current,
                ),
            )
            self.assertEqual((swap[1] / "run.sh").read_text(encoding="utf-8"), "ensure\n")

    def test_skips_an_identical_runtime_hook(self):
        with tempfile.TemporaryDirectory(prefix="nora-update-hook-") as temporary:
            root = Path(temporary)
            home = root / "home"
            source = root / "source"
            current = home / "hooks/tavern-liveware-register"
            desired = source / "ops/hooks/tavern-liveware-register"
            current.mkdir(parents=True)
            desired.mkdir(parents=True)
            for name in ("run.sh", "handler.py", "HOOK.yaml"):
                (current / name).write_text(name + "\n", encoding="utf-8")
                (desired / name).write_text(name + "\n", encoding="utf-8")

            self.assertIsNone(MODULE.prepare_host_hook_swap(home, source, root / "prepared"))

    def test_ops_swap_cannot_invalidate_the_prepared_runtime_hook(self):
        with tempfile.TemporaryDirectory(prefix="nora-update-hook-order-") as temporary:
            root = Path(temporary)
            home = root / "home"
            source = root / "source"
            current = home / "hooks/tavern-liveware-register"
            desired = source / "ops/hooks/tavern-liveware-register"
            current.mkdir(parents=True)
            desired.mkdir(parents=True)
            (source / "ops/updater").mkdir(parents=True)
            (source / "ops/updater/update.py").write_text("new updater\n", encoding="utf-8")
            for name in ("run.sh", "handler.py", "HOOK.yaml"):
                (current / name).write_text("old " + name + "\n", encoding="utf-8")
                (desired / name).write_text("new " + name + "\n", encoding="utf-8")

            hook_swap = MODULE.prepare_host_hook_swap(home, source, root / "prepared")
            MODULE.swap_tree(source / "ops", home / "apps/tavern-ops", root / "backup/ops")
            MODULE.swap_tree(hook_swap[1], hook_swap[2], root / "backup/host-hook")

            self.assertEqual(
                (home / "apps/tavern-ops/hooks/tavern-liveware-register/run.sh").read_text(encoding="utf-8"),
                "new run.sh\n",
            )
            self.assertEqual(current.joinpath("run.sh").read_text(encoding="utf-8"), "new run.sh\n")


# test_updater_task_entry.py
import json
import os
import subprocess
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
TASK_ENTRY_SPEC = importlib.util.spec_from_file_location('independent_updater_task_entry', ROOT / 'ops/updater/task.py')
TASK = importlib.util.module_from_spec(TASK_ENTRY_SPEC)
TASK_ENTRY_SPEC.loader.exec_module(TASK)


class UpdaterTaskEntryTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == 'win32', 'Requires the Windows Node entrypoint loader')
    def test_windows_submission_executes_the_namespaced_bootstrap_runner(self):
        node = os.environ['NORA_TEST_NODE']
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            home, install = root / 'home', root / 'tavern'
            # The standalone bootstrap uses extended paths for its extraction I/O.
            runner = Path('\\\\?\\' + str(root / 'runner' / 'ops'))
            entry = runner / 'installer/desktop/updater-task.js'
            entry.parent.mkdir(parents=True)
            entry.write_text("const assert = require('node:assert/strict');\n"
                             "const fs = require('node:fs');\n"
                             "const path = require('node:path');\n"
                             "const request = JSON.parse(fs.readFileSync(0, 'utf8'));\n"
                             "assert.equal(request.opsRoot, path.resolve(__dirname, '../..'));\n",
                             encoding='utf-8')
            command = ['task.py', '--apply', '--confirm', '--hermes-home', str(home),
                       '--install-root', str(install), '--port', '18799', '--runner-root', str(runner)]
            with patch.object(sys, 'argv', command),\
                    patch.object(TASK, 'installation', return_value=(home, install, home)),\
                    patch.object(TASK, 'node_for', return_value=node):
                with self.assertRaises(SystemExit) as result:
                    TASK.main()
            self.assertEqual(result.exception.code, 0)

    def test_submission_binds_actual_venv_and_base_python_paths_for_native_execution(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            home, install = root / 'home', root / 'tavern'
            entry = root / 'ops/installer/desktop/updater-task.js'
            entry.parent.mkdir(parents=True)
            entry.write_text('// submission fixture; no updater process is executed\n')
            command = ['task.py', '--apply', '--confirm', '--hermes-home', str(home),
                       '--install-root', str(install), '--port', '18799', '--runner-root', str(root / 'ops')]
            with patch.object(sys, 'argv', command),\
                    patch.object(TASK, 'installation', return_value=(home, install, home)),\
                    patch.object(TASK, 'node_for', return_value=os.environ.get('NORA_TEST_NODE', '/verified/node')),\
                    patch.object(TASK.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)) as submit:
                with self.assertRaises(SystemExit) as result:
                    TASK.main()
            self.assertEqual(result.exception.code, 0)
            payload = json.loads(submit.call_args.kwargs['input'])
            self.assertEqual(payload['python'], sys.executable)
            self.assertEqual(payload['venvHome'], sys.prefix)
            self.assertEqual(payload['managedPythonRoot'], sys.base_prefix)
            self.assertTrue(Path(payload['venvHome']).is_dir())
            self.assertTrue(Path(payload['managedPythonRoot']).is_dir())
            self.assertNotEqual(payload['venvHome'], str(home / 'hermes-agent/venv'))
            self.assertNotEqual(payload['managedPythonRoot'], str(home / 'python'))

    def test_fixed_target_hash_and_canonical_request_are_separate_from_runner_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            home, install = root / 'home', root / 'tavern'
            entry = root / 'ops/installer/desktop/updater-task.js'
            entry.parent.mkdir(parents=True)
            entry.write_text('// transport fixture\n')
            canonical = '11111111-1111-4111-8111-111111111111'
            command = ['task.py', '--apply', '--confirm', '--hermes-home', str(home),
                       '--install-root', str(install), '--port', '18799', '--runner-root', str(root / 'ops'),
                       '--target-manifest-sha256', 'a' * 64, '--operation-request-id', canonical]
            with patch.object(sys, 'argv', command),\
                    patch.object(TASK, 'installation', return_value=(home, install, home)),\
                    patch.object(TASK, 'node_for', return_value='/verified/node'),\
                    patch.object(TASK.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)) as submit:
                with self.assertRaises(SystemExit):
                    TASK.main()
            payload = json.loads(submit.call_args.kwargs['input'])
            self.assertEqual(payload['targetManifestSha256'], 'a' * 64)
            self.assertEqual(payload['operationRequestId'], canonical)
            self.assertNotIn('manifestSha256', payload)

    def test_archives_completed_cli_first_install_operations_and_preserves_incomplete_or_managed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            home, install = root / 'home', root / 'tavern'
            entry = root / 'ops/installer/desktop/updater-task.js'
            entry.parent.mkdir(parents=True)
            entry.write_text('// transport fixture\n')
            ops_dir = home / 'installer/operations'
            ops_dir.mkdir(parents=True)

            id_installed = '11111111-1111-4111-8111-111111111111'
            id_restored = '22222222-2222-4222-8222-222222222222'
            id_blocked = '33333333-3333-4333-8333-333333333333'
            id_preparing = '44444444-4444-4444-8444-444444444444'
            id_has_op = '55555555-5555-4555-8555-555555555555'
            id_extra_child = '66666666-6666-4666-8666-666666666666'
            id_wrong_op_id = '77777777-7777-4777-8777-777777777777'

            def make_tx(op_id, status, *, tx_op_id=None, extra_files=(), add_op_json=False):
                op_dir = ops_dir / op_id
                fi_dir = op_dir / 'first-install'
                fi_dir.mkdir(parents=True)
                (fi_dir / 'transaction.json').write_text(json.dumps({
                    'schema': 1,
                    'owner': 'nora-first-install',
                    'operationId': tx_op_id or op_id,
                    'status': status,
                }), encoding='utf-8')
                if add_op_json:
                    (op_dir / 'operation.json').write_text(json.dumps({'schema': 'nora-operation/1'}), encoding='utf-8')
                for rel in extra_files:
                    target = op_dir / rel
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text('{}', encoding='utf-8')

            make_tx(id_installed, 'installed', extra_files=('first-install-rotation.json', 'evidence/metadata.json', 'attempts/1.json'))
            make_tx(id_restored, 'restored')
            make_tx(id_blocked, 'blocked_stop')
            make_tx(id_preparing, 'preparing')
            make_tx(id_has_op, 'installed', add_op_json=True)
            make_tx(id_extra_child, 'installed', extra_files=('unexpected.txt',))
            make_tx(id_wrong_op_id, 'installed', tx_op_id='99999999-9999-4999-8999-999999999999')

            lock_spec = importlib.util.spec_from_file_location('nora_test_runtime_lock', ROOT / 'ops/updater/runtime_lock.py')
            lock_mod = importlib.util.module_from_spec(lock_spec)
            lock_spec.loader.exec_module(lock_mod)

            lock_free_during_node = []

            def fake_node_run(*_args, **_kwargs):
                # Lock must have been released BEFORE updater-task.js is invoked
                with lock_mod.installation_lock(ops_dir, '.writer.lock', blocking=False, descriptor=True) as acquired:
                    lock_free_during_node.append(bool(acquired))
                return subprocess.CompletedProcess([], 0)

            command = ['task.py', '--apply', '--confirm', '--hermes-home', str(home),
                       '--install-root', str(install), '--port', '18799', '--runner-root', str(root / 'ops')]
            with patch.object(sys, 'argv', command),\
                    patch.object(TASK, 'installation', return_value=(home, install, home)),\
                    patch.object(TASK, 'node_for', return_value='/verified/node'),\
                    patch.object(TASK.subprocess, 'run', side_effect=fake_node_run):
                with self.assertRaises(SystemExit) as result:
                    TASK.main()
            self.assertEqual(result.exception.code, 0)
            self.assertEqual(lock_free_during_node, [True])

            history = install / 'tavern-updates/first-install-history'
            self.assertFalse((ops_dir / id_installed).exists())
            self.assertFalse((ops_dir / id_restored).exists())
            self.assertTrue((history / id_installed / 'first-install/transaction.json').is_file())
            self.assertTrue((history / id_restored / 'first-install/transaction.json').is_file())

            # Incomplete/failed/operation.json/unexpected/mismatched records MUST remain in place
            for preserved in (id_blocked, id_preparing, id_has_op, id_extra_child, id_wrong_op_id):
                self.assertTrue((ops_dir / preserved).is_dir(), f'{preserved} must remain in operations/')
                self.assertFalse((history / preserved).exists(), f'{preserved} must not be archived')

            # Idempotent second run succeeds cleanly
            with patch.object(sys, 'argv', command),\
                    patch.object(TASK, 'installation', return_value=(home, install, home)),\
                    patch.object(TASK, 'node_for', return_value='/verified/node'),\
                    patch.object(TASK.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
                with self.assertRaises(SystemExit) as result2:
                    TASK.main()
            self.assertEqual(result2.exception.code, 0)

    def test_skips_cli_first_install_archiving_when_launcher_control_exists_or_lock_busy(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            home, install = root / 'home', root / 'tavern'
            entry = root / 'ops/installer/desktop/updater-task.js'
            entry.parent.mkdir(parents=True)
            entry.write_text('// transport fixture\n')
            ops_dir = home / 'installer/operations'
            id_installed = '11111111-1111-4111-8111-111111111111'
            fi_dir = ops_dir / id_installed / 'first-install'
            fi_dir.mkdir(parents=True)
            (fi_dir / 'transaction.json').write_text(json.dumps({
                'schema': 1,
                'owner': 'nora-first-install',
                'operationId': id_installed,
                'status': 'installed',
            }), encoding='utf-8')

            # Case 1: desktop-managed launcher-control.json present -> never archive
            launcher_control = home / 'installer/launcher-control.json'
            launcher_control.write_text('{}', encoding='utf-8')
            command = ['task.py', '--check', '--hermes-home', str(home),
                       '--install-root', str(install), '--port', '18799', '--runner-root', str(root / 'ops')]
            with patch.object(sys, 'argv', command),\
                    patch.object(TASK, 'installation', return_value=(home, install, home)),\
                    patch.object(TASK, 'node_for', return_value='/verified/node'),\
                    patch.object(TASK.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
                with self.assertRaises(SystemExit):
                    TASK.main()
            self.assertTrue((ops_dir / id_installed).is_dir())
            launcher_control.unlink()

            # Case 2: .writer.lock held by another writer -> non-blocking skip, do not move
            lock_spec = importlib.util.spec_from_file_location('nora_test_runtime_lock2', ROOT / 'ops/updater/runtime_lock.py')
            lock_mod = importlib.util.module_from_spec(lock_spec)
            lock_spec.loader.exec_module(lock_mod)
            with lock_mod.installation_lock(ops_dir, '.writer.lock', blocking=False, descriptor=True) as held:
                self.assertTrue(held)
                with patch.object(sys, 'argv', command),\
                        patch.object(TASK, 'installation', return_value=(home, install, home)),\
                        patch.object(TASK, 'node_for', return_value='/verified/node'),\
                        patch.object(TASK.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
                    with self.assertRaises(SystemExit):
                        TASK.main()
            self.assertTrue((ops_dir / id_installed).is_dir())


if __name__ == '__main__':
    unittest.main()
