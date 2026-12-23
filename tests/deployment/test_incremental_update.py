import hashlib
from contextlib import ExitStack
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest import mock
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[2]


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


BUNDLE = load("nora_incremental_bundle", "ops/updater/bundle.py")
BOOTSTRAP = load("nora_incremental_bootstrap", "ops/updater/bootstrap.py")
UPDATER = load("nora_incremental_updater", "ops/updater/update.py")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def archive(path, members):
    with tarfile.open(path, "w:gz") as package:
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755 if name.endswith(".py") else 0o644
            package.addfile(info, io.BytesIO(data))


class IncrementalUpdateTests(unittest.TestCase):
    def test_default_skills_are_in_standalone_and_local_update_with_bounded_recovery(self):
        from ops.installer import update_recovery
        for local in (False, True):
            with self.subTest(local=local), tempfile.TemporaryDirectory() as temporary:
                prepared = UPDATER.prepare_skills(ROOT, Path(temporary) / "skills", local=local)
                self.assertEqual(
                    set(prepared),
                    {"creative/tavern", "creative/nora-cardforge", "system/nora-model-config", "system/nora-updater"},
                )
                skill = prepared["creative/nora-cardforge"]
                for relative in ("SKILL.md", "references/mvu-and-frontend-cli.md", "references/prose-polishing.md"):
                    self.assertEqual(
                        (skill / relative).read_bytes(),
                        (ROOT / "ops/skills/creative/nora-cardforge" / relative).read_bytes(),
                    )
                self.assertTrue(update_recovery.allowed_target("skill-creative-nora-cardforge", "hermes", "skills/creative/nora-cardforge"))
                self.assertTrue(update_recovery.allowed_target("st-kb", "hermes", "st-kb"))
                self.assertFalse(update_recovery.allowed_target("skill-creative-nora-cardforge", "hermes", "skills/creative/custom"))
                self.assertFalse(update_recovery.allowed_target("skill-creative-custom", "hermes", "skills/creative/custom"))

    def test_backup_cleanup_preserves_unowned_and_failed_recovery_directories(self):
        with tempfile.TemporaryDirectory(prefix="nora-owned-retention-") as temporary:
            home = Path(temporary)
            current = home / "tavern-backups/current"
            manual = home / "tavern-backups/my-manual-copy"
            failed = home / "tavern-backups/failed-update"
            for directory in (current, manual, failed):
                directory.mkdir(parents=True)
                (directory / "user-file").write_text("must survive")
            result = UPDATER.prune_backup_history(home, current)
            self.assertTrue(manual.is_dir())
            self.assertTrue(failed.is_dir())
            self.assertEqual(result["removed"], [])
            UPDATER.record_backup(home, current, "committed")
            UPDATER.record_backup(home, failed, "prepared")
            result = UPDATER.prune_backup_history(home, current)
            self.assertEqual(result["removed"], [])
            self.assertEqual(len(result["retained"]), 2)
            for state in ("restored", "recovery-failed"):
                UPDATER.record_backup(home, failed, state)
                self.assertEqual(UPDATER.prune_backup_history(home, current)["removed"], [])
                self.assertTrue(failed.joinpath("user-file").is_file())

    def test_backup_cleanup_rejects_foreign_receipts_and_linked_directories(self):
        with tempfile.TemporaryDirectory(prefix="nora-backup-safety-") as temporary:
            home = Path(temporary) / "install"
            current, old = home / "tavern-backups/current", home / "tavern-backups/old"
            for directory in (current, old):
                directory.mkdir(parents=True)
                UPDATER.record_backup(home, directory, "committed")
            marker = old / UPDATER.BACKUP_RECEIPT
            receipt = json.loads(marker.read_text())
            marker.write_text(json.dumps({**receipt, "installRoot": "/another-install"}))
            outside = Path(temporary) / "manual"
            outside.mkdir()
            (outside / "keep").write_text("user data")
            (home / "tavern-backups/linked").symlink_to(outside, target_is_directory=True)
            (home / "tavern-updates").symlink_to(outside, target_is_directory=True)
            result = UPDATER.prune_backup_history(home, current)
            self.assertEqual(result["removed"], [])
            self.assertTrue(marker.is_file())
            self.assertEqual((outside / "keep").read_text(), "user data")
            marker.unlink()
            marker.symlink_to(current / UPDATER.BACKUP_RECEIPT)
            self.assertEqual(UPDATER.prune_backup_history(home, current)["removed"], [])
            self.assertTrue(old.is_dir())

    def test_install_prunes_backups_under_tavern_not_hermes(self):
        with tempfile.TemporaryDirectory(prefix="nora-install-retention-") as temporary, ExitStack() as stack:
            root = Path(temporary).resolve()
            hermes, tavern = root / "hermes", root / "tavern"
            (hermes / "skills").mkdir(parents=True)
            (tavern / "apps/tavern-runtime").mkdir(parents=True)
            (tavern / "apps/tavern-runtime/native-runtime.json").write_text("{}")
            (tavern / "tavern-state").mkdir()
            old = tavern / "tavern-backups/old"
            unrelated = hermes / "tavern-backups/preserve"
            old.mkdir(parents=True)
            UPDATER.record_backup(tavern, old, "committed")
            unrelated.mkdir(parents=True)
            manifest = {"versions": {"tavern": "2.2.9"}, "commit": "a" * 40, "artifacts": {}}

            def extract(_release, source, _manifest, **_kwargs):
                agents = source / "ops/skills/agents-tavern.md"
                agents.parent.mkdir(parents=True)
                agents.write_text("managed instructions")
                return {"changedModules": []}

            modules = SimpleNamespace(RETIRED=[], ManagedService=SimpleNamespace(discover=lambda *_: None),
                                      prepare=lambda *_: ([], {"status": "not-installed"}),
                                      prepare_greeting=lambda *_: ([], {"status": "managed"}))
            original_module_at = UPDATER.module_at
            replacements = {
                "python_layout": None, "changed_roots": set(), "roots_with_unmanaged_files": set(),
                "prepare_dependencies": {}, "prepare_skills": {}, "merged_agents": b"managed instructions",
                "render_mcp": b"mcp_servers: {}", "prepare_host_hook_swap": None,
                "prepare_voice_echo_plugin_swap": None,
                "copy_host_backup": None, "port_open": False,
            }
            stack.enter_context(mock.patch.dict("os.environ"))
            stack.enter_context(mock.patch.dict(sys.modules, bundle=BUNDLE))
            stack.enter_context(mock.patch.object(BUNDLE, "read_bundle", return_value=manifest))
            stack.enter_context(mock.patch.object(BUNDLE, "extract_bundle", side_effect=extract))
            stack.enter_context(mock.patch.object(UPDATER, "module_at", side_effect=lambda name, path:
                original_module_at(name, path) if name in ("tavern_update_recovery", "update_skill_target_validation") else modules))
            for name, result in replacements.items():
                stack.enter_context(mock.patch.object(UPDATER, name, return_value=result))
            output = io.StringIO()
            stack.enter_context(mock.patch("sys.stdout", output))
            stack.enter_context(mock.patch.object(UPDATER, "log"))

            UPDATER.install(SimpleNamespace(home=hermes, install_root=tavern,
                                          release_dir=root / "release", manifest_sha256=None))

            result = json.loads(output.getvalue())
            self.assertEqual(result["backupRetention"]["status"], "pruned")
            self.assertFalse(old.exists())
            self.assertTrue(unrelated.is_dir())
            self.assertEqual(list((tavern / "tavern-backups").iterdir()), [Path(result["backup"])])

    def test_successful_update_retains_only_the_current_backup(self):
        with tempfile.TemporaryDirectory(prefix="nora-backup-retention-") as temporary:
            home = Path(temporary)
            current = home / "tavern-backups/20260907-120000-2.2.8-current"
            old = home / "tavern-backups/20260906-120000-2.2.7-old"
            legacy = home / "tavern-updates/backups/1.24.12-old"
            unrelated = home / "tavern-state/worlds.json"
            for path in (current, old, legacy):
                path.mkdir(parents=True)
                path.joinpath("marker").write_text(path.name, encoding="utf-8")
                UPDATER.record_backup(home, path, "committed")
            unrelated.parent.mkdir(parents=True)
            unrelated.write_text("preserve", encoding="utf-8")

            result = UPDATER.prune_backup_history(home, current)

            self.assertEqual(result["status"], "pruned")
            self.assertEqual(result["kept"], str(current))
            self.assertEqual(set(result["removed"]), {str(old), str(legacy)})
            self.assertTrue(current.joinpath("marker").is_file())
            self.assertFalse(old.exists())
            self.assertFalse(legacy.exists())
            self.assertEqual(unrelated.read_text(encoding="utf-8"), "preserve")

    def test_backup_retention_rejects_a_keep_path_outside_the_backup_root(self):
        with tempfile.TemporaryDirectory(prefix="nora-backup-retention-") as temporary:
            home = Path(temporary)
            old = home / "tavern-backups/20260906-120000-2.2.7-old"
            invalid = home / "tavern-state/not-a-backup"
            old.mkdir(parents=True)
            invalid.mkdir(parents=True)

            with self.assertRaisesRegex(RuntimeError, "invalid keep path"):
                UPDATER.prune_backup_history(home, invalid)

            self.assertTrue(old.is_dir())
            self.assertTrue(invalid.is_dir())

    def test_same_commit_exits_before_release_download(self):
        with tempfile.TemporaryDirectory(prefix="nora-current-version-") as temporary:
            home = Path(temporary)
            (home / "skills").mkdir()
            (home / "tavern-state").mkdir()
            record = home / "tavern-updates/installed.json"
            record.parent.mkdir(parents=True)
            record.write_text(json.dumps({"version": "2.1.2", "commit": "abc123"}), encoding="utf-8")
            for relative in (
                    "apps/tavern-runtime/native-runtime.json",
                    "apps/tavern-runtime/engine/sillytavern/server.js",
                    "apps/tavern-ops/updater/update.py",
                    "apps/nora-mcp/dist/server.js"):
                path = home / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("fixture", encoding="utf-8")
            with mock.patch.object(sys, "argv", [
                    "bootstrap.py", "--hermes-home", str(home), "--target-commit", "abc123",
                    "--apply", "--confirm"]), \
                    mock.patch.dict(sys.modules, operation_cli=SimpleNamespace(ensure_operation=mock.Mock())), \
                    mock.patch.object(BOOTSTRAP, "download", side_effect=AssertionError("must not download")):
                BOOTSTRAP.main()

    def test_native_install_downloads_only_changed_modules_and_target_updater(self):
        with tempfile.TemporaryDirectory(prefix="nora-incremental-plan-") as temporary:
            home = Path(temporary)
            app = home / "apps/tavern-runtime"
            ops = home / "apps/tavern-ops"
            app.mkdir(parents=True)
            ops.joinpath("updater").mkdir(parents=True)
            app.joinpath("native-runtime.json").write_bytes(b"target")
            ops.joinpath("updater/update.py").write_bytes(b"old updater")
            manifest = {
                "artifacts": {
                    "app/native-runtime.json": digest(b"target"),
                    "ops/updater/update.py": digest(b"new updater"),
                },
                "modules": {
                    "nora-runtime": {"name": "nora-tavern-module-nora-runtime.tar.gz", "artifacts": ["app/native-runtime.json"]},
                    "updater": {"name": "nora-tavern-module-updater.tar.gz", "artifacts": ["ops/updater/update.py"]},
                },
            }
            names, mode = BOOTSTRAP.required_archives(home, manifest)
            self.assertEqual(mode, "incremental")
            self.assertEqual(names, ["nora-tavern-module-updater.tar.gz"])

    def test_desktop_plan_uses_same_selector_without_downloading_or_applying(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            manifest = {"versions": {"tavern": "2.3.7"}}
            sums = {"module.tar.gz": "a" * 64}
            output = io.StringIO()
            with mock.patch.object(sys, "argv", ["bootstrap.py", "--managed-home", str(root),
                    "--release-dir", str(root), "--plan", "--apply", "--confirm"]), \
                    mock.patch.object(BOOTSTRAP, "resolve_update_target", return_value=(root, root)), \
                    mock.patch.object(BOOTSTRAP, "verify_metadata", return_value=(manifest, "sha", sums)), \
                    mock.patch.object(BOOTSTRAP, "required_archives", return_value=(["module.tar.gz"], "incremental")) as selector, \
                    mock.patch.object(BOOTSTRAP, "download", side_effect=AssertionError("no network")), \
                    mock.patch.dict(sys.modules, operation_cli=SimpleNamespace(ensure_operation=mock.Mock(side_effect=AssertionError("no apply")))), \
                    mock.patch("sys.stdout", output):
                BOOTSTRAP.main()
            selector.assert_called_once_with(root, manifest)
            self.assertEqual(json.loads(output.getvalue())["archives"], [{"name": "module.tar.gz", "sha256": "a" * 64}])

    def test_windows_module_comparison_does_not_require_posix_executable_bits(self):
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / "file.py"
            file.write_bytes(b"same")
            file.chmod(0o644)
            with mock.patch.object(sys, "platform", "win32"):
                self.assertTrue(BOOTSTRAP.matches(file, digest(b"same"), 0o755))
                self.assertTrue(BUNDLE.file_matches(file, digest(b"same"), 0o755))
                self.assertFalse(BUNDLE.file_matches(file, digest(b"changed"), 0o755))

    def test_runtime_npm_fallback_is_rejected_without_a_shell_or_subprocess(self):
        for name in ('npm', 'npm.cmd', 'npm.exe'):
            with self.subTest(command=name), mock.patch.object(UPDATER.subprocess, 'run') as run:
                with self.assertRaises(RuntimeError) as raised:
                    UPDATER.run([name, 'ci', '--ignore-scripts'])
                self.assertEqual(raised.exception.code, 'RESOURCE_INCOMPLETE')
                run.assert_not_called()

    def test_exact_node_version_probe_is_read_only_but_node_scripts_are_guarded(self):
        with mock.patch.object(UPDATER.subprocess, 'run') as probe, mock.patch.object(UPDATER._operation_control, 'managed_run') as managed:
            UPDATER.run(['node', '--version'], capture=True)
            probe.assert_called_once()
            UPDATER.run(['node', '/fixture/verify-worlds.mjs'], capture=True)
            managed.assert_called_once_with(['node', '/fixture/verify-worlds.mjs'], cwd=None, env=None, timeout=None,
                                           check=True, text=True, capture_output=True)

    def test_python_install_uses_complete_release_archives(self):
        with tempfile.TemporaryDirectory(prefix="nora-full-plan-") as temporary:
            names, mode = BOOTSTRAP.required_archives(Path(temporary), {"modules": {"updater": {}}})
            self.assertEqual(mode, "full")
            self.assertEqual(names, list(BOOTSTRAP.FULL_ARCHIVES))

    def test_mode_change_selects_modules_according_to_platform_permissions(self):
        with tempfile.TemporaryDirectory(prefix="nora-mode-plan-") as temporary:
            home = Path(temporary)
            target = home / "apps/tavern-runtime/native-runtime.json"
            target.parent.mkdir(parents=True)
            target.write_bytes(b"target")
            target.chmod(0o644)
            manifest = {
                "artifacts": {"app/native-runtime.json": digest(b"target")},
                "artifactModes": {"app/native-runtime.json": 0o755},
                "modules": {
                    "updater": {
                        "name": "nora-tavern-module-updater.tar.gz",
                        "artifacts": ["ops/updater/update.py"],
                    },
                    "nora-runtime": {
                        "name": "nora-tavern-module-nora-runtime.tar.gz",
                        "artifacts": ["app/native-runtime.json"],
                    },
                },
            }
            # Add a declared updater artifact so bootstrap can select the target runner.
            manifest["artifacts"]["ops/updater/update.py"] = digest(b"updater")
            manifest["artifactModes"]["ops/updater/update.py"] = 0o644
            names, mode = BOOTSTRAP.required_archives(home, manifest)
            self.assertEqual(mode, "incremental")
            expected = [
                "nora-tavern-module-nora-runtime.tar.gz",
                "nora-tavern-module-updater.tar.gz",
            ]
            if sys.platform == 'win32':
                expected.remove('nora-tavern-module-nora-runtime.tar.gz')
            self.assertEqual(names, expected)

    def test_incremental_extraction_reuses_matching_files_and_replaces_changed_module(self):
        required = {
            "app/native-runtime.json": b"new runtime",
            "app/story_profile_runtime/manifest.json": b"{}",
            "nora-mcp/dist/server.js": b"server",
            "nora-mcp/npm-shrinkwrap.json": b"{}",
            "ops/scripts/install-hermes-skills.py": b"skills",
            "ops/updater/update.py": b"updater",
            "ops/updater/hermes_context_hygiene.py": b"hygiene",
            "ops/plugins/nora-voice-echo/plugin.yaml": b"name: nora-voice-echo\n",
            "ops/plugins/nora-voice-echo/__init__.py": b"def register(ctx): pass\n",
            "ops/skills/agents-tavern.md": b"agents",
            "ops/skills/creative/nora-cardforge/SKILL.md": b"cardforge",
        }
        groups = {
            "nora-runtime": ["app/native-runtime.json", "app/story_profile_runtime/manifest.json"],
            "nora-mcp": ["nora-mcp/dist/server.js", "nora-mcp/npm-shrinkwrap.json"],
            "operations": [
                "ops/scripts/install-hermes-skills.py",
                "ops/plugins/nora-voice-echo/plugin.yaml",
                "ops/plugins/nora-voice-echo/__init__.py",
            ],
            "updater": ["ops/updater/update.py", "ops/updater/hermes_context_hygiene.py"],
            "skills": ["ops/skills/agents-tavern.md", "ops/skills/creative/nora-cardforge/SKILL.md"],
        }
        with tempfile.TemporaryDirectory(prefix="nora-incremental-extract-") as temporary:
            root = Path(temporary)
            home = root / "home"
            roots = BUNDLE.installed_roots(home)
            for name, data in required.items():
                path = BUNDLE.artifact_path(name, roots)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"old runtime" if name == "app/native-runtime.json" else data)
            release = root / "release"
            release.mkdir()
            changed_name = "nora-tavern-module-nora-runtime.tar.gz"
            archive(release / changed_name, {name: required[name] for name in groups["nora-runtime"]})
            modules = {}
            for name, members in groups.items():
                archive_name = f"nora-tavern-module-{name}.tar.gz"
                modules[name] = {
                    "name": archive_name,
                    "sha256": digest((release / archive_name).read_bytes()) if (release / archive_name).is_file() else "0" * 64,
                    "artifacts": members,
                }
            manifest = {
                "artifacts": {name: digest(data) for name, data in required.items()},
                "modules": modules,
                "archives": {
                    "app": {"name": "nora-tavern-app.tar.gz", "sha256": "0" * 64},
                    "ops": {"name": "nora-tavern-ops.tar.gz", "sha256": "0" * 64},
                    "nora-mcp": {"name": "nora-tavern-nora-mcp.tar.gz", "sha256": "0" * 64},
                },
            }
            destination = root / "stage"
            report = BUNDLE.extract_bundle(release, destination, manifest, roots=roots)
            self.assertEqual(report["mode"], "incremental")
            self.assertEqual(report["changedModules"], ["nora-runtime"])
            for name, data in required.items():
                self.assertEqual(destination.joinpath(*Path(name).parts).read_bytes(), data)

    def test_dependencies_are_reused_when_lock_is_unchanged(self):
        with tempfile.TemporaryDirectory(prefix="nora-dependency-reuse-") as temporary:
            root = Path(temporary)
            current = root / "current"
            target = root / "target"
            for base in (current, target):
                base.mkdir()
                base.joinpath("package-lock.json").write_text('{"lockfileVersion":3}\n', encoding="utf-8")
            for relative in ("express/package.json", "webpack/package.json"):
                path = current / "node_modules" / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("{}\n", encoding="utf-8")
            result = UPDATER.reuse_dependencies(
                target,
                current,
                "package-lock.json",
                ("express/package.json", "webpack/package.json"),
            )
            self.assertEqual(result, "reused")
            self.assertTrue((target / "node_modules/express/package.json").is_file())

    def test_dependencies_are_not_reused_when_a_direct_dependency_is_missing(self):
        with tempfile.TemporaryDirectory(prefix="nora-dependency-incomplete-") as temporary:
            root = Path(temporary)
            current = root / "current"
            target = root / "target"
            package = {
                "dependencies": {
                    "express": "1.0.0",
                    "image-size": "file:vendor/image-size",
                    "showdown": "file:vendor/showdown",
                    "webpack": "1.0.0",
                },
            }
            for base in (current, target):
                base.mkdir()
                base.joinpath("package.json").write_text(json.dumps(package), encoding="utf-8")
                base.joinpath("package-lock.json").write_text('{"lockfileVersion":3}\n', encoding="utf-8")
            for relative in ("express/package.json", "webpack/package.json"):
                path = current / "node_modules" / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("{}\n", encoding="utf-8")

            required = UPDATER.package_dependency_manifests(target)
            with mock.patch.object(UPDATER, "run") as run:
                with self.assertRaises(RuntimeError) as raised:
                    UPDATER.reuse_dependencies(target, current, "package-lock.json", required)
                self.assertEqual(raised.exception.code, "RESOURCE_INCOMPLETE")
            run.assert_not_called()

    def test_dependency_marker_reads_the_installed_app_layout(self):
        with tempfile.TemporaryDirectory(prefix="nora-dependency-marker-") as temporary:
            app = Path(temporary) / "apps/tavern-runtime"
            lock = app / "engine/sillytavern/package-lock.json"
            lock.parent.mkdir(parents=True)
            lock.write_text('{"lockfileVersion":3}\n', encoding="utf-8")
            with mock.patch.object(UPDATER, "run") as run:
                run.return_value.stdout = "v22.22.0\n"
                marker = UPDATER.dependency_marker(app)
            self.assertEqual(marker["lock_sha256"], digest(lock.read_bytes()))
            self.assertEqual(marker["node_major"], 22)

    def test_legacy_fallback_preserves_all_user_and_liveware_state(self):
        with tempfile.TemporaryDirectory(prefix="nora-legacy-fallback-") as temporary:
            home = Path(temporary) / "home"
            old = home / "tavern-state"
            old.joinpath("cards").mkdir(parents=True)
            old.joinpath("cards/card.json").write_text("{}\n", encoding="utf-8")
            old.joinpath("apps.json").write_text('{"console":{"app_id":"app-1"}}\n', encoding="utf-8")
            old.joinpath("model_configs.json").write_text('{"models":[]}\n', encoding="utf-8")
            old.joinpath("story_profile.json").write_text("{}\n", encoding="utf-8")
            prepared, report = UPDATER.fallback_python_state(home, Path(temporary) / "work", "unsupported")
            self.assertEqual(report["status"], "archived")
            for relative in ("cards/card.json", "apps.json", "model_configs.json", "story_profile.json"):
                self.assertEqual((prepared / relative).read_bytes(), (old / relative).read_bytes())

    def test_agents_replacement_is_idempotent_and_removes_unmanaged_rules(self):
        with tempfile.TemporaryDirectory(prefix="nora-agents-merge-") as temporary:
            home = Path(temporary)
            path = home / "AGENTS.md"
            path.write_text("# Personal rules\n\nKeep this.\n", encoding="utf-8")
            managed = b"# AGENTS.md\n\nTavern rules.\n"
            first = UPDATER.merged_agents(home, managed)
            path.write_bytes(first)
            second = UPDATER.merged_agents(home, managed)
            self.assertEqual(second, first)
            self.assertEqual(first, managed)
            self.assertNotIn(b"Keep this.", first)

    def test_legacy_instructions_are_replaced_by_plain_document_without_duplicates(self):
        document = (ROOT / "ops/skills/agents-tavern.md").read_bytes()
        self.assertNotIn(b"TAVERN SKILLS", document)
        for existing in (b"personal rules\n", b"personal rules\n<!-- BEGIN TAVERN SKILLS -->\nold rules\n<!-- END TAVERN SKILLS -->\npersonal suffix\n"):
            with self.subTest(existing=existing), tempfile.TemporaryDirectory() as temporary:
                home = Path(temporary)
                path = home / "AGENTS.md"
                path.write_bytes(existing)
                first = UPDATER.merged_agents(home, document)
                path.write_bytes(first)
                self.assertEqual(UPDATER.merged_agents(home, document), first)
                self.assertEqual(first.count(document.strip()), 1)
                self.assertEqual(first, document)
                self.assertNotIn(b"personal rules", first)
                self.assertNotIn(b"personal suffix", first)
                self.assertNotIn(b"old rules", first)

    def test_small_update_scopes_content_skip_without_rewriting_config(self):
        with tempfile.TemporaryDirectory(prefix="nora-content-check-") as temporary:
            config = Path(temporary) / "config.yaml"
            original = b"port: 8000\nskipContentCheck: false\n"
            config.write_bytes(original)
            key = 'SILLYTAVERN_SKIPCONTENTCHECK'
            with mock.patch.dict(os.environ, {key: 'false'}):
                with UPDATER.temporary_content_check_skip(True):
                    self.assertEqual(os.environ[key], 'true')
                    self.assertEqual(config.read_bytes(), original)
                    config.write_bytes(b"skipContentCheck: false\n# later edit\n")
                self.assertEqual(os.environ[key], 'false')
            self.assertEqual(config.read_bytes(), b"skipContentCheck: false\n# later edit\n")

    def test_engine_update_keeps_normal_content_check(self):
        key = 'SILLYTAVERN_SKIPCONTENTCHECK'
        with mock.patch.dict(os.environ, {key: 'false'}), UPDATER.temporary_content_check_skip(False):
            self.assertEqual(os.environ[key], 'false')

    def test_supervisor_receives_one_start_content_flag_without_editing_config(self):
        with tempfile.TemporaryDirectory(prefix='nora-supervisor-content-') as temporary:
            engine = Path(temporary)
            config = engine / 'config.yaml'
            config.write_bytes(b'skipContentCheck: false\n')
            flag = engine / '.nora-skip-content-check-once'
            for consume in (False, True):
                with UPDATER.temporary_content_check_skip(True, supervisor_engine=engine):
                    self.assertEqual(flag.read_bytes(), b'')
                    self.assertEqual(config.read_bytes(), b'skipContentCheck: false\n')
                    if consume:
                        flag.unlink()
                self.assertFalse(flag.exists())

    def test_extra_managed_file_forces_clean_root_replacement_but_node_modules_do_not(self):
        with tempfile.TemporaryDirectory(prefix="nora-extra-file-") as temporary:
            home = Path(temporary)
            app = home / "apps/tavern-runtime"
            ops = home / "apps/tavern-ops"
            mcp = home / "apps/nora-mcp"
            for root in (app, ops, mcp):
                root.mkdir(parents=True)
            app.joinpath("native-runtime.json").write_text("{}", encoding="utf-8")
            app.joinpath("node_modules/runtime/package.json").parent.mkdir(parents=True)
            app.joinpath("node_modules/runtime/package.json").write_text("{}", encoding="utf-8")
            manifest = {"artifacts": {"app/native-runtime.json": digest(b"{}")}}
            self.assertEqual(UPDATER.roots_with_unmanaged_files(home, manifest), set())
            ops.joinpath("obsolete.py").write_text("old", encoding="utf-8")
            self.assertEqual(UPDATER.roots_with_unmanaged_files(home, manifest), {"ops"})


if __name__ == "__main__":
    unittest.main()
