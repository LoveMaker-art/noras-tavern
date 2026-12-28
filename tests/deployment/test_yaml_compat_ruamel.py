from __future__ import annotations

import ast
import importlib.util
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]

# Map each source-layout path to its projected delivery-layout path so the test
# runs identically both in the author tree and inside tooling/run.mjs.
MANAGED_YAML_FILES = [
    ("deployment/shared/hermes_context_hygiene.py", "ops/updater/hermes_context_hygiene.py"),
    ("deployment/shared/liveware_notice.py", "ops/updater/liveware_notice.py"),
    ("deployment/shared/services.py", "ops/installer/launcher_services.py"),
    ("deployment/shared/model_config.py", "ops/installer/model_config.py"),
    ("deployment/shared/hermes_model_state.py", "ops/installer/hermes_model_state.py"),
    ("deployment/shared/hermes_model_config.py", "ops/installer/hermes_model_config.py"),
    ("deployment/shared/nora_system.py", "ops/installer/nora_system.py"),
    ("deployment/shared/nora_profile.py", "ops/installer/nora_profile.py"),
    ("deployment/runtime/nora-instance.py", "ops/scripts/nora-instance.py"),
    ("deployment/runtime/nora-tavern-update-check.py", "ops/scripts/nora-tavern-update-check.py"),
    ("deployment/runtime/nora-tavern-card-send.py", "ops/scripts/nora-tavern-card-send.py"),
    ("deployment/install/vanilla_st_template.py", "ops/installer/vanilla_st_template.py"),
    ("deployment/install/first_install.py", "ops/installer/first_install.py"),
    ("deployment/update/update.py", "ops/updater/update.py"),
    ("deployment/update/bootstrap.py", "ops/updater/bootstrap.py"),
    ("deployment/update/task.py", "ops/updater/task.py"),
    ("deployment/update/python_model.py", "ops/updater/python_model.py"),
    ("deployment/update/vanilla_st_migration.py", "ops/updater/vanilla_st_migration.py"),
    ("nora/skills/system/nora-updater/scripts/update.py", "ops/skills/system/nora-updater/scripts/update.py"),
    ("app/native_model_config.py", "app/native_model_config.py"),
    ("story-profile/core/story_profile.py", "app/story_profile_runtime/core/story_profile.py"),
    ("tooling/runtime/clawchat-bundle-audit.py", "ops/installer/clawchat-bundle-audit.py"),
]


def _resolve_file(source_rel: str, projected_rel: str) -> Path:
    src = REPO_ROOT / source_rel
    if src.is_file():
        return src
    return REPO_ROOT / projected_rel


def _resolve_dir(source_rel: str, projected_rel: str) -> str:
    src = REPO_ROOT / source_rel
    if src.is_dir():
        return str(src)
    return str(REPO_ROOT / projected_rel)


def _make_fake_ruamel_modules():
    """Build a fake ruamel.yaml module backed by PyYAML so tests run even without ruamel installed."""
    import yaml as real_yaml

    class FakeYAMLError(Exception):
        pass

    class FakeYAML:
        def __init__(self, *, typ="safe"):
            self.typ = typ
            self.default_flow_style = False
            self.allow_unicode = True
            self.sort_base_mapping_type_on_output = True

        def load(self, stream):
            try:
                return real_yaml.safe_load(stream)
            except real_yaml.YAMLError as exc:
                raise FakeYAMLError(str(exc)) from exc

        def dump(self, data, stream=None):
            text = real_yaml.safe_dump(
                data,
                allow_unicode=self.allow_unicode,
                sort_keys=self.sort_base_mapping_type_on_output,
                default_flow_style=self.default_flow_style,
            )
            if stream is not None:
                stream.write(text)
                return None
            return text

    ruamel_pkg = types.ModuleType("ruamel")
    ruamel_yaml = types.ModuleType("ruamel.yaml")
    ruamel_yaml.YAML = FakeYAML
    ruamel_yaml.YAMLError = FakeYAMLError
    ruamel_pkg.yaml = ruamel_yaml
    return {"ruamel": ruamel_pkg, "ruamel.yaml": ruamel_yaml}


def _has_unguarded_yaml_import(source: str) -> list[int]:
    """Return line numbers of `import yaml` nodes that are NOT inside a Try block with ModuleNotFoundError/ImportError."""
    tree = ast.parse(source)
    guarded_lines: set[int] = set()

    for node in ast.walk(tree):
        if isinstance(node, ast.Try):
            catches_import = any(
                handler.type is None
                or (
                    isinstance(handler.type, ast.Name)
                    and handler.type.id in {"ImportError", "ModuleNotFoundError", "Exception"}
                )
                or (
                    isinstance(handler.type, ast.Tuple)
                    and any(
                        isinstance(elt, ast.Name)
                        and elt.id in {"ImportError", "ModuleNotFoundError", "Exception"}
                        for elt in handler.type.elts
                    )
                )
                for handler in node.handlers
            )
            if catches_import:
                for sub in node.body:
                    for inner in ast.walk(sub):
                        if isinstance(inner, ast.Import) and any(a.name == "yaml" for a in inner.names):
                            guarded_lines.add(inner.lineno)

    unguarded: list[int] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import) and any(a.name == "yaml" for a in node.names):
            if node.lineno not in guarded_lines:
                unguarded.append(node.lineno)
    return sorted(unguarded)


def _load_module_from(name: str, path: Path, extra_sys_path: Path | None = None):
    if extra_sys_path is not None and str(extra_sys_path) not in sys.path:
        sys.path.insert(0, str(extra_sys_path))
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


class YamlCompatRuamelTests(unittest.TestCase):
    def test_no_unguarded_pyyaml_imports_in_runtime_and_deployment(self):
        offenders: dict[str, list[int]] = {}
        for source_rel, projected_rel in MANAGED_YAML_FILES:
            path = _resolve_file(source_rel, projected_rel)
            self.assertTrue(path.is_file(), f"Missing managed YAML file: {source_rel} / {projected_rel}")
            source = path.read_text(encoding="utf-8")
            bad = _has_unguarded_yaml_import(source)
            if bad or "ruamel.yaml" not in source:
                offenders[source_rel] = bad
        self.assertEqual(
            offenders,
            {},
            f"Files missing guarded ruamel.yaml fallback for Python 3.14 runtimes without PyYAML: {offenders}",
        )

    def test_liveware_notice_reads_config_without_pyyaml(self):
        fake_ruamel = _make_fake_ruamel_modules()
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / "config.yaml").write_text(
                "platforms:\n  clawchat:\n    extra:\n      user_id: u_test\n",
                encoding="utf-8",
            )
            with mock.patch.dict(sys.modules, {"yaml": None, **fake_ruamel}):
                notice_path = _resolve_file("deployment/shared/liveware_notice.py", "ops/updater/liveware_notice.py")
                liveware_notice = _load_module_from(
                    "_test_ruamel_liveware_notice", notice_path, notice_path.parent
                )
                data = liveware_notice._load_yaml_file(home / "config.yaml")
                self.assertEqual(
                    data["platforms"]["clawchat"]["extra"]["user_id"],
                    "u_test",
                )

    def test_nora_profile_reads_config_without_pyyaml(self):
        fake_ruamel = _make_fake_ruamel_modules()
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / "config.yaml").write_text(
                "model:\n  default: test-model\n",
                encoding="utf-8",
            )
            with mock.patch.dict(sys.modules, {"yaml": None, **fake_ruamel}):
                profile_path = _resolve_file("deployment/shared/nora_profile.py", "ops/installer/nora_profile.py")
                nora_profile = _load_module_from(
                    "_test_ruamel_nora_profile", profile_path, profile_path.parent
                )
                result = nora_profile._import_yaml().safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                self.assertEqual(result["model"]["default"], "test-model")

    def test_linux_ofd_lock_polyfill_for_python_314_standalone(self):
        for source_rel, projected_rel in (
            ("deployment/install/first_install.py", "ops/installer/first_install.py"),
            ("deployment/shared/hermes_model_config.py", "ops/installer/hermes_model_config.py"),
        ):
            target = _resolve_file(source_rel, projected_rel)
            text = target.read_text(encoding="utf-8")
            tree = ast.parse(text)
            fn_node = next(
                (n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_ensure_linux_ofd_lock_constants"),
                None,
            )
            self.assertIsNotNone(fn_node, f"missing _ensure_linux_ofd_lock_constants in {target}")
            # Verify the polyfill is actually invoked in the file before installation_lock
            calls = [
                n for n in ast.walk(tree)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "_ensure_linux_ofd_lock_constants"
            ]
            self.assertGreaterEqual(len(calls), 1, f"_ensure_linux_ofd_lock_constants is never called in {target}")
            ns = {"sys": sys}
            exec(compile(ast.Module(body=[fn_node], type_ignores=[]), str(target), "exec"), ns)
            fake_fcntl = types.ModuleType("fcntl")
            with mock.patch.object(sys, "platform", "linux"), mock.patch.dict(sys.modules, {"fcntl": fake_fcntl}):
                ns["_ensure_linux_ofd_lock_constants"]()
                self.assertEqual(getattr(fake_fcntl, "F_OFD_SETLK", None), 37)
                self.assertEqual(getattr(fake_fcntl, "F_OFD_SETLKW", None), 38)

    def test_npm12_shrinkwrap_compat_for_nora_mcp_ci(self):
        for source_rel, projected_rel in (
            ("deployment/install/first_install.py", "ops/installer/first_install.py"),
            ("deployment/update/update.py", "ops/updater/update.py"),
        ):
            target = _resolve_file(source_rel, projected_rel)
            text = target.read_text(encoding="utf-8")
            self.assertIn(
                "_npm_ci_lockfile_compat",
                text,
                f"missing npm 12 npm-shrinkwrap.json -> package-lock.json compat helper in {target}",
            )
            tree = ast.parse(text)
            fn_node = next(
                (n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_npm_ci_lockfile_compat"),
                None,
            )
            self.assertIsNotNone(fn_node, f"missing _npm_ci_lockfile_compat function in {target}")
            from contextlib import contextmanager
            import shutil as _shutil
            ns = {"Path": Path, "contextmanager": contextmanager, "shutil": _shutil}
            exec(compile(ast.Module(body=[fn_node], type_ignores=[]), str(target), "exec"), ns)
            with tempfile.TemporaryDirectory() as tmp:
                mcp_dir = Path(tmp)
                (mcp_dir / "npm-shrinkwrap.json").write_text('{"lockfileVersion":3}\n', encoding="utf-8")
                with ns["_npm_ci_lockfile_compat"](mcp_dir):
                    self.assertTrue((mcp_dir / "package-lock.json").is_file())
                    self.assertEqual(
                        (mcp_dir / "package-lock.json").read_text(encoding="utf-8"),
                        '{"lockfileVersion":3}\n',
                    )
                # Temporary package-lock.json must be cleaned up after npm ci finishes
                self.assertFalse((mcp_dir / "package-lock.json").exists())
                self.assertTrue((mcp_dir / "npm-shrinkwrap.json").is_file())

    def test_hermes_install_dir_prefers_actual_cloud_opt_hermes_over_nonexistent_default(self):
        # 1. install.sh must prefer /opt/hermes when $HERMES_HOME/hermes-agent does not exist
        install_sh = _resolve_file("deployment/install/install.sh", "ops/installer/install.sh")
        sh_text = install_sh.read_text(encoding="utf-8")
        self.assertIn("/opt/hermes", sh_text)
        self.assertIn("HERMES_INSTALL_DIR=/opt/hermes", sh_text)

        # 2. first_install.py _resolve_hermes_install_dir resolves actual loaded hermes_cli dir
        fi_path = _resolve_file("deployment/install/first_install.py", "ops/installer/first_install.py")
        fi_text = fi_path.read_text(encoding="utf-8")
        tree = ast.parse(fi_text)
        fn_node = next(
            (n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_resolve_hermes_install_dir"),
            None,
        )
        self.assertIsNotNone(fn_node, f"missing _resolve_hermes_install_dir in {fi_path}")
        import os as _os
        ns = {"Path": Path, "os": _os}
        exec(compile(ast.Module(body=[fn_node], type_ignores=[]), str(fi_path), "exec"), ns)
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            hermes_home = base / "opt-data"
            hermes_home.mkdir()
            real_hermes = base / "opt-hermes"
            (real_hermes / "hermes_cli").mkdir(parents=True)
            fake_cli = types.ModuleType("hermes_cli")
            fake_cli.__file__ = str(real_hermes / "hermes_cli" / "__init__.py")
            with mock.patch.dict(sys.modules, {"hermes_cli": fake_cli}), \
                 mock.patch.dict(_os.environ, {"HERMES_INSTALL_DIR": str(hermes_home / "hermes-agent")}, clear=False):
                resolved = ns["_resolve_hermes_install_dir"](hermes_home)
                self.assertEqual(resolved, real_hermes.resolve())

    def test_nora_updater_skill_probe_accepts_ruamel_without_pyyaml(self):
        skill_updater = _resolve_file(
            "nora/skills/system/nora-updater/scripts/update.py",
            "ops/skills/system/nora-updater/scripts/update.py",
        )
        text = skill_updater.read_text(encoding="utf-8")
        self.assertNotIn("import hermes_cli, yaml,", text)
        self.assertIn("import ruamel.yaml", text)

    def test_bootstrap_registers_yaml_compat_and_linux_ofd_constants_for_legacy_2x_instance_script(self):
        fake_ruamel = _make_fake_ruamel_modules()
        fake_fcntl = types.ModuleType("fcntl")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            home = root / "hermes"
            (home / "scripts").mkdir(parents=True)
            (home / "config.yaml").write_text(
                f"nora_tavern:\n  installRoot: {home}\n  stateRoot: {home / 'tavern-state'}\n",
                encoding="utf-8",
            )
            # Simulate a legacy 2.x scripts/nora-instance.py that directly imports yaml and reads fcntl.F_OFD_SETLK
            (home / "scripts" / "nora-instance.py").write_text(
                "import fcntl\n"
                "import yaml\n"
                "from pathlib import Path\n"
                "def verify_hermes_python():\n"
                "    return True\n"
                "def existing_configuration(h):\n"
                "    cfg = yaml.safe_load((Path(h) / 'config.yaml').read_text(encoding='utf-8'))\n"
                "    assert fcntl.F_OFD_GETLK == 36\n"
                "    assert fcntl.F_OFD_SETLK == 37\n"
                "    assert fcntl.F_OFD_SETLKW == 38\n"
                "    return {\n"
                "        'installRoot': cfg['nora_tavern']['installRoot'],\n"
                "        'stateRoot': cfg['nora_tavern']['stateRoot'],\n"
                "        'appRoot': str(Path(h) / 'apps/tavern-runtime'),\n"
                "        'hermesHome': str(Path(h)),\n"
                "        'noraHome': str(Path(h)),\n"
                "        'desktopManaged': False,\n"
                "        'port': 8799,\n"
                "    }\n",
                encoding="utf-8",
            )
            bootstrap_path = _resolve_file("deployment/update/bootstrap.py", "ops/updater/bootstrap.py")
            with mock.patch.object(sys, "platform", "linux"), \
                 mock.patch.dict(sys.modules, {"yaml": None, "fcntl": fake_fcntl, **fake_ruamel}):
                mod = _load_module_from("_test_bootstrap_py314_compat", bootstrap_path)
                self.assertIsNotNone(sys.modules.get("yaml"))
                self.assertEqual(getattr(fake_fcntl, "F_OFD_GETLK", None), 36)
                self.assertEqual(getattr(fake_fcntl, "F_OFD_SETLK", None), 37)
                self.assertEqual(getattr(fake_fcntl, "F_OFD_SETLKW", None), 38)
                # Ensure instance_paths does not hit shipped ops/scripts/nora-instance.py before home/scripts/nora-instance.py
                isolated_bootstrap = root / "standalone" / "updater" / "bootstrap.py"
                isolated_bootstrap.parent.mkdir(parents=True)
                isolated_bootstrap.write_text(bootstrap_path.read_text(encoding="utf-8"), encoding="utf-8")
                iso_mod = _load_module_from("_test_bootstrap_py314_isolated", isolated_bootstrap)
                result = iso_mod.instance_paths(home)
                self.assertEqual(result["installRoot"], str(home))
                self.assertEqual(result["port"], 8799)


if __name__ == "__main__":
    unittest.main()
