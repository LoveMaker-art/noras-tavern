import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import socketserver
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]


class _HealthyVanillaHandler(http.server.BaseHTTPRequestHandler):
    version_payload = {"pkgVersion": "1.19.0"}
    csrf_payload = {"token": "test-csrf-token"}
    status_code = 200

    def do_GET(self):
        if self.path == "/version":
            body = json.dumps(self.version_payload).encode("utf-8")
            self.send_response(self.status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/csrf-token":
            body = json.dumps(self.csrf_payload).encode("utf-8")
            self.send_response(self.status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        pass


class _ReusableTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


def _start_stub_vanilla_server(*, status_code=200, version_payload=None, csrf_payload=None):
    handler = type(
        "StubVanillaHandler",
        (_HealthyVanillaHandler,),
        {
            "status_code": status_code,
            "version_payload": version_payload if version_payload is not None else {"pkgVersion": "1.19.0"},
            "csrf_payload": csrf_payload if csrf_payload is not None else {"token": "tok-123"},
        },
    )
    server = _ReusableTCPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def _setup_vanilla_instance(root: Path, *, port: int, runtime_mode: str | None = "vanilla-st"):
    hermes = root / "hermes"
    install_root = root / "tavern"
    state_root = install_root / "tavern-state"
    legacy_native = state_root / "native"
    legacy_runtime = install_root / "apps/tavern-runtime"
    vanilla_app = install_root / "apps/sillytavern-vanilla"

    hermes.mkdir(parents=True)
    (legacy_native / "default-user/characters").mkdir(parents=True)
    (legacy_native / "default-user/chats/alice").mkdir(parents=True)
    (legacy_native / "story-profile").mkdir(parents=True)
    (legacy_native / "empty-dir").mkdir(parents=True)
    (legacy_native / "default-user/characters/alice.png").write_bytes(b"\x89PNG\r\n\x1a\nfake-card")
    (legacy_native / "default-user/chats/alice/chat.jsonl").write_text('{"mes":"hello"}\n', encoding="utf-8")
    (legacy_native / "story-profile/ledger.json").write_text('{"version":1}\n', encoding="utf-8")

    legacy_runtime.mkdir(parents=True)
    (legacy_runtime / "server.js").write_text("console.log('legacy');\n", encoding="utf-8")
    (legacy_runtime / "nested").mkdir()
    (legacy_runtime / "nested/blob.bin").write_bytes(b"A" * 4096)

    vanilla_app.mkdir(parents=True)
    (vanilla_app / "server.js").write_text("console.log('vanilla');\n", encoding="utf-8")

    record = {
        "schema": 1,
        "deployment": "core",
        "noraHome": str(hermes),
        "hermesHome": str(hermes),
        "installRoot": str(install_root),
        "port": port,
    }
    if runtime_mode is not None:
        record["runtimeMode"] = runtime_mode
        if runtime_mode == "vanilla-st":
            record["appRoot"] = str(vanilla_app)
    (hermes / "nora-instance.json").write_text(json.dumps(record), encoding="utf-8")
    return {
        "hermes": hermes,
        "install_root": install_root,
        "state_root": state_root,
        "legacy_native": legacy_native,
        "legacy_runtime": legacy_runtime,
        "vanilla_app": vanilla_app,
    }


def _snapshot_tree(directory: Path) -> dict[str, bytes]:
    snapshot = {}
    for item in sorted(directory.rglob("*")):
        rel = item.relative_to(directory).as_posix()
        snapshot[rel] = item.read_bytes() if item.is_file() else b"<DIR>"
    return snapshot


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class InstanceTests(unittest.TestCase):
    def test_recovery_startup_and_initialization_keep_distinct_effects(self):
        module = load('instance_scoped_recovery', ROOT / 'ops/scripts/nora-instance.py')
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary).resolve()
            binding = {'installRoot': str(home / 'programs'), 'port': 18899,
                       'stateRoot': str(home / 'private-state'), 'appRoot': str(home / 'programs/apps/tavern-runtime'),
                       'desktopManaged': False}
            for operation in ('recover-existing', 'startup', 'initialize'):
                with patch.dict(os.environ, {'HERMES_HOME': str(home)}), \
                     patch.object(module, 'configuration', return_value=binding), \
                     patch.object(sys, 'argv', ['nora-instance.py', operation]), \
                     patch.object(module.subprocess, 'run', return_value=SimpleNamespace(returncode=0)) as run:
                    self.assertEqual(module.main(), 0)
                self.assertEqual(run.call_args.args[0], [sys.executable, '-B',
                    str(home / 'programs/apps/tavern-ops/updater/liveware_integration.py'),
                    '--home', str(home / 'programs'), '--hermes-home', str(home), '--port', '18899', operation])

    def test_existing_recovery_respects_desktop_stopped_runtime(self):
        integration = load('liveware_desktop_recovery', ROOT / 'ops/updater/liveware_integration.py')
        with tempfile.TemporaryDirectory() as temporary, \
             patch.object(sys, 'argv', ['liveware_integration.py', '--home', temporary,
                                       '--no-start-runtime', 'recover-existing']), \
             patch.object(integration, 'runtime_running', return_value=False), \
             patch.object(integration, 'start_runtime') as start, \
             patch.object(integration, 'refresh') as refresh, patch('builtins.print'):
            integration.main()
        start.assert_not_called()
        refresh.assert_not_called()

    def test_legacy_recovery_uses_existing_mcp_port_without_creating_a_home(self):
        import yaml
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            config = {"mcp_servers": {"nora": {"env": {"NORA_MCP_BASE_URL": "http://127.0.0.1:18899",
                      "NORA_MCP_STATE_ROOT": str(home / "tavern-state")}}}}
            (home / "config.yaml").write_text(yaml.safe_dump(config))
            module = load("instance_legacy", ROOT / "ops/scripts/nora-instance.py")
            value = module.configuration(home)
            self.assertEqual(value["port"], 18899)
            self.assertEqual(value["installRoot"], str(home.resolve()))
            self.assertFalse((home / "nora-instance.json").exists())

    def test_windows_lock_uses_one_byte_at_stable_offset(self):
        module = load("nora_lock_test", ROOT / "ops/updater/runtime_lock.py")
        from unittest.mock import Mock
        windows = SimpleNamespace(LK_NBLCK=1, LK_UNLCK=2, locking=Mock())
        with tempfile.TemporaryDirectory() as temporary, \
             patch.object(module, "os", SimpleNamespace(name="nt")), \
             patch.dict(sys.modules, msvcrt=windows):
            with module.installation_lock(Path(temporary)):
                pass
        self.assertEqual([call.args[1:] for call in windows.locking.call_args_list], [(1, 1), (2, 1)])

    def test_legacy_updater_refuses_managed_nora_before_mutation(self):
        module = load("nora_legacy_updater_test", ROOT / "ops/updater/update.py")
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            (home / "nora-instance.json").write_text(json.dumps({'schema':1,'noraHome':str(home.parent),
                'hermesHome':str(home),'installRoot':str(home/'tavern'),'port':8799}))
            with self.assertRaisesRegex(RuntimeError, "禁止"):
                module.install(SimpleNamespace(home=str(home), install_root=str(home / "tavern")))
            self.assertEqual(sorted(file.name for file in home.iterdir()), ["nora-instance.json"])

    def test_check_uses_instance_file_not_stale_environment(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            home = root / "hermes"
            home.mkdir()
            config = {"schema": 1, "noraHome": str(root), "hermesHome": str(home),
                      "installRoot": str(root / "tavern"), "port": 18899}
            (home / "nora-instance.json").write_text(json.dumps(config))
            result = subprocess.run([sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"), "check"],
                env={**os.environ, "HERMES_HOME": str(home), "TAVERN_DATA_ROOT": "/unrelated"},
                capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"ok": True, "port": 18899})
            config["installRoot"] = str(root.parent / "other")
            config["hermesHome"] = str(root / "wrong-instance")
            (home / "nora-instance.json").write_text(json.dumps(config))
            module = load("nora_instance", ROOT / "ops/scripts/nora-instance.py")
            with self.assertRaises(RuntimeError):
                module.configuration(home)

    def test_liveware_recovery_propagates_nondefault_port(self):
        integration = load("liveware_test", ROOT / "ops/updater/liveware_integration.py")
        with patch.object(integration, "start_runtime") as start, \
             patch.object(integration, "repair", return_value={"status": "updated"}) as repair:
            integration.ensure(Path("/isolated/tavern"), 18899, hermes_home=Path("/isolated/hermes"))
        self.assertEqual(start.call_args.kwargs["port"], 18899)
        self.assertEqual(repair.call_args.args[1], 18899)

    def test_hook_uses_hermes_python_without_shell(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, HERMES_HOME=temporary):
            (Path(temporary) / "nora-instance.json").write_text("{}")
            hook = load("hook_test", ROOT / "ops/hooks/tavern-liveware-register/handler.py")
            with patch.object(hook.subprocess, "Popen") as spawn:
                hook.handle("irrelevant", {})
                spawn.assert_not_called()
                hook.handle("gateway:startup", {})
                self.assertEqual(spawn.call_args.args[0], [sys.executable, "-B",
                    str(Path(temporary).resolve() / "scripts/nora-instance.py"), "startup"])

    def test_existing_recovery_cli_preserves_nondefault_port(self):
        integration = load("liveware_recovery_port", ROOT / "ops/updater/liveware_integration.py")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            tavern, hermes = root / "tavern", root / "hermes"
            state = tavern / "tavern-state/apps.json"
            state.parent.mkdir(parents=True)
            state.write_text(json.dumps({
                "console": {"app_id": "app-tavern", "domain": "app-tavern.apps.clawling.io"},
                "actor": {"app_id": "app-profile", "domain": "app-profile.apps.clawling.io"},
            }))
            with patch.object(sys, "argv", ["liveware_integration.py", "--home", str(tavern),
                    "--hermes-home", str(hermes), "--port", "18899", "recover-existing"]), \
                 patch.object(integration, "start_runtime") as start, \
                 patch.object(integration, "repair") as repair, \
                 patch.object(integration, "refresh", return_value={"status": "updated"}) as refresh, \
                 patch("builtins.print"):
                integration.main()
            start.assert_called_once_with(tavern, port=18899, hermes_home=hermes)
            refresh.assert_called_once_with(tavern, 18899, hermes_home=hermes)
            repair.assert_not_called()

    def test_archive_legacy_state_packs_readonly_and_verifies_sha256(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            fx = _setup_vanilla_instance(root, port=18800, runtime_mode="vanilla-st")
            before = _snapshot_tree(fx["legacy_native"])
            output_path = root / "exports/legacy-native-archive.tar.gz"

            result = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(output_path)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            payload = json.loads(result.stdout)
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["operation"], "archive-legacy-state")
            self.assertTrue(payload["legacyStatePreserved"])
            self.assertTrue(output_path.is_file())
            self.assertEqual(payload["size"], output_path.stat().st_size)
            self.assertEqual(payload["sha256"], hashlib.sha256(output_path.read_bytes()).hexdigest())
            self.assertGreaterEqual(payload["files"], 3)

            with tarfile.open(output_path, "r:gz") as archive:
                members = archive.getmembers()
                self.assertEqual(payload["entries"], len(members))
                names = {member.name for member in members}
                for member in members:
                    self.assertFalse(member.name.startswith("/"))
                    self.assertNotIn("..", member.name.split("/"))
                    self.assertFalse(member.issym() or member.islnk())
                self.assertIn("native/default-user/characters/alice.png", names)
                self.assertIn("native/default-user/chats/alice/chat.jsonl", names)
                self.assertIn("native/story-profile/ledger.json", names)
                extracted = archive.extractfile("native/default-user/characters/alice.png").read()
                self.assertEqual(extracted, b"\x89PNG\r\n\x1a\nfake-card")

            # Original legacy state directory must remain untouched
            self.assertEqual(_snapshot_tree(fx["legacy_native"]), before)

    def test_archive_legacy_state_rejects_symlinks_escape_and_invalid_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            fx = _setup_vanilla_instance(root, port=18800, runtime_mode="vanilla-st")
            outside_secret = root / "outside-secret.txt"
            outside_secret.write_text("top-secret", encoding="utf-8")

            # 1. Missing --output
            res_missing_out = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state"],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_missing_out.returncode, 0)

            # 2. Output inside legacy_native must be refused (read-only guarantee)
            inside_out = fx["legacy_native"] / "self.tar.gz"
            res_inside = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(inside_out)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_inside.returncode, 0)
            self.assertFalse(inside_out.exists())

            # 3. Symlink file and symlink dir inside legacy_native must be rejected
            evil_link = fx["legacy_native"] / "evil.txt"
            evil_link.symlink_to(outside_secret)
            out1 = root / "out-evil.tar.gz"
            res_symlink_file = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(out1)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_symlink_file.returncode, 0)
            self.assertEqual(json.loads(res_symlink_file.stdout)["code"], "SYMLINK_ESCAPE_REJECTED")
            self.assertFalse(out1.exists())
            evil_link.unlink()

            outside_nested = root / "outside-nested"
            outside_nested.mkdir()
            (outside_nested / "leak.txt").write_text("leak", encoding="utf-8")
            evil_dir_link = fx["legacy_native"] / "evil-dir"
            evil_dir_link.symlink_to(outside_nested)
            res_symlink_dir = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(out1)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_symlink_dir.returncode, 0)
            self.assertEqual(json.loads(res_symlink_dir.stdout)["code"], "SYMLINK_ESCAPE_REJECTED")
            self.assertFalse(out1.exists())
            evil_dir_link.unlink()

            # 4. Output path itself is a symlink -> rejected and target untouched
            out_symlink = root / "out-link.tar.gz"
            out_symlink.symlink_to(outside_secret)
            res_out_symlink = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(out_symlink)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_out_symlink.returncode, 0)
            self.assertEqual(json.loads(res_out_symlink.stdout)["code"], "SYMLINK_ESCAPE_REJECTED")
            self.assertEqual(outside_secret.read_text(encoding="utf-8"), "top-secret")

            # 5. legacy_native itself replaced with symlink -> rejected
            import shutil
            outside_dir = root / "outside-dir"
            outside_dir.mkdir()
            (outside_dir / "a.txt").write_text("x", encoding="utf-8")
            shutil.rmtree(fx["legacy_native"])
            fx["legacy_native"].symlink_to(outside_dir)
            out2 = root / "out-root-link.tar.gz"
            res_root_symlink = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(out2)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_root_symlink.returncode, 0)
            self.assertEqual(json.loads(res_root_symlink.stdout)["code"], "SYMLINK_ESCAPE_REJECTED")
            self.assertFalse(out2.exists())

            # 6. Missing legacy_native -> rejected cleanly
            fx["legacy_native"].unlink()
            out3 = root / "out-missing.tar.gz"
            res_missing = subprocess.run(
                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                 "archive-legacy-state", "--output", str(out3)],
                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                capture_output=True, text=True, timeout=60,
            )
            self.assertNotEqual(res_missing.returncode, 0)
            self.assertEqual(json.loads(res_missing.stdout)["code"], "LEGACY_STATE_NOT_FOUND")
            self.assertFalse(out3.exists())

    def test_cleanup_legacy_runtime_enforces_four_hard_gates_and_preserves_state(self):
        server, port = _start_stub_vanilla_server()
        try:
            with tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                fx = _setup_vanilla_instance(root, port=port, runtime_mode="vanilla-st")
                native_before = _snapshot_tree(fx["legacy_native"])
                expected_freed = sum(
                    p.lstat().st_size for p in fx["legacy_runtime"].rglob("*") if p.is_file()
                )

                # Gate 1: missing --confirm must refuse
                res_no_confirm = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                     "cleanup-legacy-runtime"],
                    env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                    capture_output=True, text=True, timeout=60,
                )
                self.assertNotEqual(res_no_confirm.returncode, 0)
                payload = json.loads(res_no_confirm.stdout)
                self.assertFalse(payload["ok"])
                self.assertEqual(payload["code"], "CONFIRMATION_REQUIRED")
                self.assertTrue(payload["legacyStatePreserved"])
                self.assertTrue(fx["legacy_runtime"].is_dir())

                # Gate 2: non-vanilla-st runtimeMode must refuse
                inst_path = fx["hermes"] / "nora-instance.json"
                saved_inst = inst_path.read_text(encoding="utf-8")
                legacy_inst = json.loads(saved_inst)
                legacy_inst["runtimeMode"] = "legacy"
                inst_path.write_text(json.dumps(legacy_inst), encoding="utf-8")
                res_legacy_mode = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                     "cleanup-legacy-runtime", "--confirm"],
                    env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                    capture_output=True, text=True, timeout=60,
                )
                self.assertNotEqual(res_legacy_mode.returncode, 0)
                self.assertEqual(json.loads(res_legacy_mode.stdout)["code"], "NOT_VANILLA_ST_MODE")
                self.assertTrue(fx["legacy_runtime"].is_dir())
                inst_path.write_text(saved_inst, encoding="utf-8")

                # Gate 3a: unhealthy vanilla ST must refuse
                bad_server, bad_port = _start_stub_vanilla_server(status_code=503)
                try:
                    bad_inst = json.loads(saved_inst)
                    bad_inst["port"] = bad_port
                    inst_path.write_text(json.dumps(bad_inst), encoding="utf-8")
                    res_unhealthy = subprocess.run(
                        [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                         "cleanup-legacy-runtime", "--confirm"],
                        env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                        capture_output=True, text=True, timeout=60,
                    )
                    self.assertNotEqual(res_unhealthy.returncode, 0)
                    self.assertEqual(json.loads(res_unhealthy.stdout)["code"], "VANILLA_ST_UNHEALTHY")
                    self.assertTrue(fx["legacy_runtime"].is_dir())
                finally:
                    bad_server.shutdown()
                    bad_server.server_close()
                    inst_path.write_text(saved_inst, encoding="utf-8")

                # Gate 3b: in-flight update transaction / lock must refuse
                tx_path = fx["install_root"] / "tavern-updates/transaction.json"
                tx_path.parent.mkdir(parents=True, exist_ok=True)
                tx_path.write_text(json.dumps({"status": "applying"}), encoding="utf-8")
                res_inflight_tx = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                     "cleanup-legacy-runtime", "--confirm"],
                    env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                    capture_output=True, text=True, timeout=60,
                )
                self.assertNotEqual(res_inflight_tx.returncode, 0)
                self.assertEqual(json.loads(res_inflight_tx.stdout)["code"], "INFLIGHT_OPERATION_LOCKED")
                self.assertTrue(fx["legacy_runtime"].is_dir())
                tx_path.unlink()

                if os.name != "nt":
                    import fcntl
                    for lock_file in (
                        fx["state_root"] / "vanilla-st-migration.lock",
                        fx["install_root"] / "tavern-installer.lock",
                    ):
                        with lock_file.open("a+b") as lock_handle:
                            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                            res_locked = subprocess.run(
                                [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                                 "cleanup-legacy-runtime", "--confirm"],
                                env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                                capture_output=True, text=True, timeout=60,
                            )
                            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)
                        self.assertNotEqual(res_locked.returncode, 0)
                        self.assertEqual(json.loads(res_locked.stdout)["code"], "INFLIGHT_OPERATION_LOCKED")
                        self.assertTrue(fx["legacy_runtime"].is_dir())

                # Gate 4: live process bound to apps/tavern-runtime must refuse
                sleeper_script = fx["legacy_runtime"] / "server.py"
                sleeper_script.write_text("import time\ntime.sleep(60)\n", encoding="utf-8")
                expected_freed += sleeper_script.lstat().st_size
                proc = subprocess.Popen(
                    [sys.executable, "-B", str(sleeper_script)],
                    cwd=str(fx["legacy_runtime"]),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                try:
                    res_active_proc = subprocess.run(
                        [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                         "cleanup-legacy-runtime", "--confirm"],
                        env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                        capture_output=True, text=True, timeout=60,
                    )
                    self.assertNotEqual(res_active_proc.returncode, 0)
                    proc_payload = json.loads(res_active_proc.stdout)
                    self.assertEqual(proc_payload["code"], "LEGACY_RUNTIME_PROCESS_ACTIVE")
                    self.assertIn(proc.pid, proc_payload["activePids"])
                    self.assertTrue(fx["legacy_runtime"].is_dir())
                finally:
                    proc.terminate()
                    proc.wait(timeout=10)

                # All 4 gates satisfied -> deletes ONLY apps/tavern-runtime, preserves tavern-state/native
                res_ok = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                     "cleanup-legacy-runtime", "--confirm"],
                    env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                    capture_output=True, text=True, timeout=60,
                )
                self.assertEqual(res_ok.returncode, 0, res_ok.stderr + res_ok.stdout)
                ok_payload = json.loads(res_ok.stdout)
                self.assertTrue(ok_payload["ok"])
                self.assertTrue(ok_payload["removed"])
                self.assertEqual(ok_payload["freedBytes"], expected_freed)
                self.assertTrue(ok_payload["legacyStatePreserved"])
                self.assertFalse(fx["legacy_runtime"].exists())
                self.assertTrue(fx["vanilla_app"].is_dir())
                self.assertEqual(_snapshot_tree(fx["legacy_native"]), native_before)

                # Idempotent second run when already absent
                res_again = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                     "cleanup-legacy-runtime", "--confirm"],
                    env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                    capture_output=True, text=True, timeout=60,
                )
                self.assertEqual(res_again.returncode, 0, res_again.stderr + res_again.stdout)
                again_payload = json.loads(res_again.stdout)
                self.assertTrue(again_payload["ok"])
                self.assertFalse(again_payload["removed"])
                self.assertTrue(again_payload["alreadyAbsent"])
                self.assertEqual(again_payload["freedBytes"], 0)
                self.assertTrue(again_payload["legacyStatePreserved"])
                self.assertEqual(_snapshot_tree(fx["legacy_native"]), native_before)

                # Symlink guard: apps/tavern-runtime replaced by symlink must be refused without touching target
                decoy_target = root / "decoy-target"
                decoy_target.mkdir()
                (decoy_target / "keep.txt").write_text("do-not-delete", encoding="utf-8")
                fx["legacy_runtime"].symlink_to(decoy_target)
                res_symlink_rt = subprocess.run(
                    [sys.executable, "-B", str(ROOT / "ops/scripts/nora-instance.py"),
                     "cleanup-legacy-runtime", "--confirm"],
                    env={**os.environ, "HERMES_HOME": str(fx["hermes"])},
                    capture_output=True, text=True, timeout=60,
                )
                self.assertNotEqual(res_symlink_rt.returncode, 0)
                self.assertEqual(json.loads(res_symlink_rt.stdout)["code"], "SYMLINK_ESCAPE_REJECTED")
                self.assertTrue((decoy_target / "keep.txt").is_file())
        finally:
            server.shutdown()
            server.server_close()

    def test_status_without_dash_b_writes_no_pyc_into_sealed_tavern_ops(self):
        import shutil
        server, port = _start_stub_vanilla_server()
        try:
            with tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                fx = _setup_vanilla_instance(root, port=port, runtime_mode="vanilla-st")
                ops_updater = fx["install_root"] / "apps/tavern-ops/updater"
                ops_updater.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / "ops/updater/liveware_integration.py", ops_updater / "liveware_integration.py")
                env = {k: v for k, v in os.environ.items() if k != "PYTHONDONTWRITEBYTECODE"}
                env["HERMES_HOME"] = str(fx["hermes"])
                # Deliberately omit -B so only nora-instance.py's own sys.dont_write_bytecode protects apps/tavern-ops
                res = subprocess.run(
                    [sys.executable, str(ROOT / "ops/scripts/nora-instance.py"), "status"],
                    env=env, capture_output=True, text=True, timeout=30,
                )
                self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
                self.assertTrue(json.loads(res.stdout)["ok"])
                leaked = list((fx["install_root"] / "apps/tavern-ops").rglob("*.pyc")) + list(
                    (fx["install_root"] / "apps/tavern-ops").rglob("__pycache__")
                )
                self.assertEqual(leaked, [], f"Unexpected bytecode written inside sealed apps/tavern-ops: {leaked}")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
