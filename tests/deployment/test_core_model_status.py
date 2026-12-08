"""Deployment consumer regressions grouped by domain; native isolation remains separate."""


# test_core_model_status.py
import json
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from ops.installer.launcher_bridge import read_verified_model
from ops.installer import launcher_bridge
from unittest.mock import patch
from types import SimpleNamespace
import contextlib
import io

if __package__:
    from .core_test_environment import resolve_node
    from .core_fixture_lifecycle import owned_fixture_directory, require_fixture_closure
else:
    from core_test_environment import resolve_node
    from core_fixture_lifecycle import owned_fixture_directory, require_fixture_closure

class VerifiedModelStatusTests(unittest.TestCase):
    def test_bridge_status_preserves_native_checkpoint_and_reports_the_current_selection(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            home = root / 'hermes'; home.mkdir()
            (root / 'installer').mkdir()
            (home / 'config.yaml').write_text('model: {provider: openai-codex, default: codex-model}')
            marker = root / 'installer/model.json'
            marker.write_text(json.dumps({'schema': 1, 'provider': 'openai-codex', 'model': 'codex-model',
                'authMode': 'native', 'validation': 'api-response'}))
            with patch.object(launcher_bridge, 'installed', return_value=False), \
                 patch.object(launcher_bridge.nora_system, 'installation_state', return_value={'noraInstalled': True}), \
                 patch.object(launcher_bridge.nora_system, 'update_recovery', return_value=None), \
                 patch.object(launcher_bridge, 'hermes_command', return_value=None), \
                 patch.object(launcher_bridge, 'gateway_status', return_value={'gatewayRunning': False, 'clawchatConnected': False}), \
                 patch.object(launcher_bridge, 'clawchat_paired', return_value=False):
                state = launcher_bridge.status_payload(root, home, root / 'tavern', 18999)
                self.assertTrue(state['modelConfigured'])
                self.assertEqual(state['modelProvider'], 'openai-codex')
                self.assertEqual(state['modelState']['credentialStatus'], 'unknown')
                self.assertEqual(state['modelState']['validation'], 'api-response')
                (home / 'config.yaml').write_text('model: {provider: opencode-go, default: new-model}')
                state = launcher_bridge.status_payload(root, home, root / 'tavern', 18999)
                self.assertFalse(state['modelConfigured'])
                self.assertTrue(state['modelState']['configured'])
                self.assertEqual(state['modelProvider'], 'opencode-go')
                self.assertEqual(state['modelName'], 'new-model')
                self.assertEqual(state['modelState']['validationStatus'], 'stale')

    def test_first_start_reports_typed_setup_blocker_without_starting_a_service(self):
        args = SimpleNamespace(nora_home=Path('/fixture'), hermes_home=Path('/fixture/hermes'),
                               install_root=Path('/fixture/tavern'), service='nora')
        for model, code, message in (({}, 'MODEL_SETUP_REQUIRED', '请先配置并测试模型。'),
                                     ({'model': 'verified'}, 'CLAWCHAT_PAIR_REQUIRED', '请先连接 ClawChat。')):
            with self.subTest(code=code), patch.object(launcher_bridge.nora_system, 'update_recovery', return_value=None), \
                 patch.object(launcher_bridge, 'installed', return_value=True), \
                 patch.object(launcher_bridge.nora_system, 'installation_state', return_value={'ready': True, 'setupCompleted': False}), \
                 patch.object(launcher_bridge, 'read_verified_model', return_value=model), \
                 patch.object(launcher_bridge, 'clawchat_paired', return_value=False), \
                 patch.object(launcher_bridge, 'start_gateway') as start, \
                 contextlib.redirect_stdout(io.StringIO()) as output, self.assertRaises(SystemExit) as stopped:
                launcher_bridge.command_start(args)
            self.assertEqual(stopped.exception.code, 1)
            start.assert_not_called()
            events = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual(events[-1]['userCode'], code)
            self.assertEqual(events[-1]['message'], message)
            self.assertIn('command_start', str(events[0]['error']))

    def test_pending_sync_resumes_with_saved_credentials_and_rejects_changed_key(self):
        with owned_fixture_directory(prefix='nora-model-resume-') as fixture:
            root = fixture.root
            home = root / 'hermes'; home.mkdir()
            (root / 'installer').mkdir()
            key = 'nora-local-no-auth'
            config = {'provider': 'custom:local', 'default': 'local-model',
                      'base_url': 'http://127.0.0.1:8080/v1', 'api_key': key}
            (home / 'config.yaml').write_text(json.dumps({'model': config}))
            marker = {'schema': 1, 'provider': config['provider'], 'model': config['default'],
                      'baseUrl': config['base_url'], 'keyEnv': '', 'authMode': 'none',
                      'credentialSha256': hashlib.sha256(key.encode()).hexdigest(), 'tavernSyncPending': True}
            (root / 'installer/model.json').write_text(json.dumps(marker))
            self.assertFalse(read_verified_model(root, home))
            self.assertTrue(read_verified_model(root, home, allow_pending=True)['tavernSyncPending'])
            runtime = root / 'tavern/apps/tavern-runtime'; runtime.mkdir(parents=True)
            (runtime / 'native_model_config.py').write_text(
                'def launcher_config(provider, model, key, base):\n'
                '    assert provider == "custom" and model == "local-model"\n'
                '    assert key == "nora-local-no-auth"\n'
                '    return {}\n'
                'def initialize_launcher_model(config, marker, url):\n'
                '    return {"ok": True, "changed": True}\n')
            env = {**os.environ, 'HERMES_HOME': str(home), 'NORA_TAVERN_HOME': str(root),
                   'TAVERN_DATA_ROOT': str(root / 'tavern')}
            script = Path(__file__).resolve().parents[1] / 'installer/model_config.py'
            def resume():
                entry = script.parent / 'desktop/operation-lock.js'
                actor = Path(__file__).with_name('core_owned_test_actor.cjs')
                node = resolve_node(required=True)
                fixture.closed = False
                result = subprocess.run([node, str(actor), str(entry), str(root), sys.executable, str(script)],
                    env={**env, 'NORA_TEST_VENV_HOME': sys.prefix}, capture_output=True,
                    text=True, timeout=20, input=json.dumps({'action': 'sync-saved-tavern', 'port': 18999}))
                require_fixture_closure(fixture, result.stderr)
                return result
            result = resume()
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertTrue(json.loads(result.stdout)['ok'])
            self.assertNotIn(key, result.stdout + result.stderr)
            config['api_key'] = 'changed-fixture-key'
            (home / 'config.yaml').write_text(json.dumps({'model': config}))
            result = resume()
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('密钥已更改', result.stdout)
            self.assertNotIn('changed-fixture-key', result.stdout + result.stderr)

    def test_named_custom_mismatches_still_fail_without_exposing_values(self):
        import yaml
        for field, replacement in (("provider", "custom:other"), ("default", "wrong-model"),
                                   ("base_url", "http://127.0.0.1:9000/v1"), ("api_key", "")):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                hermes = root / "hermes"
                hermes.mkdir()
                (root / "installer").mkdir()
                config = {"provider": "custom:local", "default": "local-model", "base_url": "http://127.0.0.1:8080/v1", "api_key": "fixture-secret-only"}
                (root / "installer/model.json").write_text(json.dumps({"schema": 1,
                    "provider": config["provider"], "model": config["default"], "baseUrl": config["base_url"], "keyEnv": ""}), encoding="utf-8")
                config[field] = replacement
                (hermes / "config.yaml").write_text(yaml.safe_dump({"model": config}), encoding="utf-8")
                problems = []
                self.assertEqual(read_verified_model(root, hermes, problems), {})
                self.assertTrue(problems)
                self.assertNotIn("fixture-secret-only", str(problems))

    def test_arbitrary_custom_prefix_is_not_treated_as_custom_provider(self):
        for provider in ("custom-invalid", "customized", "custom:"):
            with self.subTest(provider=provider), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                (root / "hermes").mkdir()
                (root / "installer").mkdir()
                (root / "installer/model.json").write_text(json.dumps({"schema": 1, "provider": provider,
                    "model": "fixture", "baseUrl": "http://127.0.0.1/v1", "keyEnv": ""}), encoding="utf-8")
                (root / "hermes/config.yaml").write_text(json.dumps({"model": {"provider": provider,
                    "default": "fixture", "base_url": "http://127.0.0.1/v1", "api_key": "fixture"}}), encoding="utf-8")
                self.assertEqual(read_verified_model(root, root / "hermes"), {})


    def test_named_custom_provider_is_verified_without_an_env_key(self):
        for provider in ("custom", "custom:local-(127.0.0.1:8080)", "custom:my-relay"):
            with self.subTest(provider=provider), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                hermes = root / "hermes"
                hermes.mkdir()
                (root / "installer").mkdir()
                marker = {"schema": 1, "provider": provider, "model": "local-model.gguf",
                          "keyEnv": "", "baseUrl": "http://127.0.0.1:8080/v1/"}
                (root / "installer/model.json").write_text(json.dumps(marker), encoding="utf-8")
                (hermes / "config.yaml").write_text(
                    f"model:\n  provider: {provider}\n  default: local-model.gguf\n"
                    "  base_url: http://127.0.0.1:8080/v1\n  api_key: fixture-only\n", encoding="utf-8")
                self.assertEqual(read_verified_model(root, hermes).get("provider"), provider)

    def test_requires_matching_marker_key_and_config(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            hermes = root / "hermes"
            installer = root / "installer"
            hermes.mkdir()
            installer.mkdir()
            (hermes / ".env").write_text("DEEPSEEK_API_KEY=secret\n", encoding="utf-8")
            (hermes / "config.yaml").write_text(
                "model:\n  provider: deepseek\n  default: deepseek-chat\n",
                encoding="utf-8",
            )

            self.assertEqual(read_verified_model(root, hermes), {})
            (installer / "model.json").write_text(json.dumps({
                "schema": 1,
                "provider": "deepseek",
                "model": "deepseek-chat",
                "keyEnv": "DEEPSEEK_API_KEY",
            }), encoding="utf-8")
            self.assertEqual(read_verified_model(root, hermes)["model"], "deepseek-chat")

            (hermes / "config.yaml").write_text(
                "model:\n  provider: deepseek\n  default: another-model\n",
                encoding="utf-8",
            )
            self.assertEqual(read_verified_model(root, hermes), {})

    def test_accepts_matching_custom_endpoint_without_env_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            hermes = root / "hermes"
            installer = root / "installer"
            hermes.mkdir()
            installer.mkdir()
            (hermes / "config.yaml").write_text(
                "model:\n"
                "  provider: custom\n"
                "  default: relay-model\n"
                "  base_url: https://relay.example/v1\n"
                "  api_key: local-secret\n",
                encoding="utf-8",
            )
            (installer / "model.json").write_text(json.dumps({
                "schema": 1,
                "provider": "custom",
                "model": "relay-model",
                "keyEnv": "",
                "baseUrl": "https://relay.example/v1",
            }), encoding="utf-8")

            verified = read_verified_model(root, hermes)
            self.assertEqual(verified["model"], "relay-model")
            self.assertEqual(verified["baseUrl"], "https://relay.example/v1")

            (hermes / "config.yaml").write_text(
                "model:\n"
                "  provider: custom\n"
                "  default: relay-model\n"
                "  base_url: https://another.example/v1\n"
                "  api_key: local-secret\n",
                encoding="utf-8",
            )
            self.assertEqual(read_verified_model(root, hermes), {})


# test_model_diagnostics.py
from contextlib import redirect_stdout, redirect_stderr
from ops.installer import model_config


class ModelDiagnosticTests(unittest.TestCase):
    def test_program_failure_preserves_code_cause_and_project_location_without_key(self):
        secret='diagnostic-test-key-private'
        try:
            try:
                raise PermissionError(13, 'configuration write denied '+secret)
            except PermissionError as cause:
                raise RuntimeError('could not save '+secret) from cause
        except RuntimeError as error:
            output=io.StringIO(); stderr=io.StringIO()
            with redirect_stdout(output),redirect_stderr(stderr),self.assertRaises(SystemExit):
                model_config.fail(error,secret)
        encoded=output.getvalue();self.assertNotIn(secret,encoded)
        result=json.loads(encoded)
        self.assertEqual(result['diagnostic']['cause']['code'],'EACCES')
        self.assertNotIn('config.yaml',result)
        self.assertFalse(result['ok'])
        self.assertIn('Traceback (most recent call last):',stderr.getvalue())
        self.assertIn('test_program_failure_preserves',stderr.getvalue())
        self.assertIn('PermissionError',stderr.getvalue())
        self.assertIn('RuntimeError',stderr.getvalue())
        self.assertNotIn(secret,stderr.getvalue())


if __name__ == '__main__':
    unittest.main()
