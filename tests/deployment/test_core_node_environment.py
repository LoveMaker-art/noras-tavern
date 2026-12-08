"""Deployment consumer regressions grouped by domain; native isolation remains separate."""


# test_core_fixture_lifecycle.py
import json, shutil, subprocess, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from .core_fixture_lifecycle import CLOSURE_PREFIX, owned_fixture_directory, require_fixture_closure, close_fixture_child, cleanup_fixture_children

class FixtureChildLifecycleTests(unittest.TestCase):
    def test_missing_false_and_mismatched_receipts_preserve_the_fixture(self):
        for invalid in ('missing', 'false', 'wrong-root', 'duplicate'):
            with self.subTest(receipt=invalid):
                fixture = None
                try:
                    with self.assertRaises(RuntimeError), owned_fixture_directory('nora-pure-receipt-') as fixture:
                        (fixture.root / 'evidence').write_text('retain')
                        fixture.closed = False
                        record = {'schema': 'nora-fixture-closure/1', 'root': str(fixture.root), 'closed': True}
                        if invalid == 'false': record['closed'] = False
                        if invalid == 'wrong-root': record['root'] = str(fixture.root / 'other')
                        output = CLOSURE_PREFIX + json.dumps(record)
                        if invalid == 'missing': output = 'original stderr remains visible'
                        if invalid == 'duplicate': output += '\n' + output
                        require_fixture_closure(fixture, output)
                    self.assertFalse(fixture.closed)
                    self.assertEqual((fixture.root / 'evidence').read_text(), 'retain')
                finally:
                    # These pure cases admitted no actor; remove only their fresh roots.
                    if fixture and fixture.root.exists(): shutil.rmtree(fixture.root)

    def test_closed_receipt_allows_cleanup_after_an_expected_program_failure(self):
        fixture = None
        with self.assertRaisesRegex(ValueError, 'original expected program failure'):
            with owned_fixture_directory('nora-pure-closed-receipt-') as fixture:
                fixture.closed = False
                require_fixture_closure(fixture, CLOSURE_PREFIX + json.dumps({
                    'schema': 'nora-fixture-closure/1', 'root': str(fixture.root), 'closed': True}))
                raise ValueError('original expected program failure')
        self.assertTrue(fixture.closed)
        self.assertFalse(fixture.root.exists())

    def test_term_timeout_requires_kill_and_actual_wait(self):
        from unittest.mock import Mock
        child = Mock(stdin=None, stdout=None, stderr=None)
        child.poll.side_effect = [None, 0]
        child.wait.side_effect = [subprocess.TimeoutExpired('fixture', 2), 0]
        close_fixture_child(child)
        child.terminate.assert_called_once_with(); child.kill.assert_called_once_with()
        self.assertEqual(child.wait.call_count, 2)

    def test_missing_close_remains_a_failure_after_forced_stop(self):
        from unittest.mock import Mock
        child = Mock(stdin=None, stdout=None, stderr=None)
        child.poll.return_value = None
        child.wait.side_effect = subprocess.TimeoutExpired('fixture', 2)
        with self.assertRaises(subprocess.TimeoutExpired):
            close_fixture_child(child)
        child.kill.assert_called_once_with()

    def test_unconfirmed_child_keeps_its_fixture_root(self):
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory(prefix='nora-pure-cleanup-') as temporary:
            root = Path(temporary)
            evidence = root / 'evidence'; evidence.write_text('retain')
            child = Mock(stdin=None, stdout=None, stderr=None)
            child.poll.return_value = None
            child.wait.side_effect = subprocess.TimeoutExpired('fixture', 2)
            fixture = SimpleNamespace(root=root, fixture_children=[child])
            with self.assertRaisesRegex(RuntimeError, 'Retaining fixture'):
                cleanup_fixture_children(fixture)
            self.assertEqual(evidence.read_text(), 'retain')


# test_core_node_environment.py
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from .core_test_environment import NodeTestFixtureError, resolve_node
else:
    from core_test_environment import NodeTestFixtureError, resolve_node


class CoreNodeEnvironmentTests(unittest.TestCase):
    def test_explicit_real_node_runs_even_when_path_has_no_node(self):
        node = resolve_node()
        if not node:
            self.skipTest('requires NORA_TEST_NODE or a local Node executable')
        resolved = resolve_node(env={**os.environ, 'NORA_TEST_NODE': node, 'PATH': ''})
        self.assertEqual(Path(resolved).resolve(), Path(node).resolve())

    def test_invalid_explicit_node_never_falls_back_to_available_path_node(self):
        with tempfile.TemporaryDirectory() as directory:
            missing = str(Path(directory) / 'missing-node')
            with self.assertRaisesRegex(NodeTestFixtureError, 'LAUNCHER_TEST_NODE_INVALID') as failed:
                resolve_node(env={**os.environ, 'NORA_TEST_NODE': missing})
            self.assertEqual(failed.exception.context['node'], missing)
            self.assertEqual(failed.exception.context['pythonExecutable'], sys.executable)
            self.assertEqual(failed.exception.context['pythonPrefix'], sys.prefix)
            self.assertEqual(failed.exception.context['pythonBasePrefix'], sys.base_prefix)

    def test_no_node_is_optional_only_when_it_was_not_explicitly_configured(self):
        environment = {**os.environ, 'PATH': ''}
        environment.pop('NORA_TEST_NODE', None)
        self.assertIsNone(resolve_node(env=environment))
        with self.assertRaises(NodeTestFixtureError):
            resolve_node(required=True, env=environment)
        with self.assertRaisesRegex(NodeTestFixtureError, 'explicitly empty'):
            resolve_node(env={**environment, 'NORA_TEST_NODE': ''})

    def test_a_bun_process_cannot_certify_a_node_fixture(self):
        # Only the inspection response is mocked; no fake executable is placed
        # on PATH or used by a product test.
        with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess(
                ['inspection'], 0, '{"executable":"/fixture/bun","node":"24.3.0","bun":"1.3.13"}', '')):
            with self.assertRaisesRegex(NodeTestFixtureError, 'compatibility shim'):
                resolve_node(env={**os.environ, 'NORA_TEST_NODE': '/fixture/node'})

    def test_a_wrapper_cannot_certify_a_different_native_executable(self):
        node = resolve_node()
        if not node:
            self.skipTest('requires NORA_TEST_NODE or a local Node executable')
        with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess(
                ['inspection'], 0, json.dumps({'executable': sys.executable, 'node': '24.19.0'}), '')):
            with self.assertRaisesRegex(NodeTestFixtureError, 'another interpreter'):
                resolve_node(env={**os.environ, 'NORA_TEST_NODE': node})


if __name__ == '__main__':
    unittest.main()
