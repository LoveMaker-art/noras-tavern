import ast
import io
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]

MANAGED_YAML_FILES = [
    "deployment/shared/liveware_notice.py",
    "deployment/shared/services.py",
    "deployment/shared/model_config.py",
    "deployment/shared/hermes_model_state.py",
    "deployment/shared/hermes_model_config.py",
    "deployment/shared/nora_system.py",
    "deployment/shared/nora_profile.py",
    "deployment/runtime/nora-instance.py",
    "deployment/runtime/nora-tavern-update-check.py",
    "deployment/runtime/nora-tavern-card-send.py",
    "deployment/install/vanilla_st_template.py",
    "deployment/install/first_install.py",
    "deployment/update/update.py",
    "deployment/update/bootstrap.py",
    "deployment/update/task.py",
    "deployment/update/python_model.py",
    "deployment/update/vanilla_st_migration.py",
    "nora/skills/system/nora-updater/scripts/update.py",
    "app/native_model_config.py",
    "story-profile/core/story_profile.py",
    "tooling/runtime/clawchat-bundle-audit.py",
]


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


class YamlCompatRuamelTests(unittest.TestCase):
    def test_no_unguarded_pyyaml_imports_in_runtime_and_deployment(self):
        offenders: dict[str, list[int]] = {}
        for rel in MANAGED_YAML_FILES:
            path = REPO_ROOT / rel
            source = path.read_text(encoding="utf-8")
            bad = _has_unguarded_yaml_import(source)
            if bad or "ruamel.yaml" not in source:
                offenders[rel] = bad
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
                shared_dir = str(REPO_ROOT / "deployment/shared")
                if shared_dir not in sys.path:
                    sys.path.insert(0, shared_dir)
                import importlib
                import liveware_notice

                importlib.reload(liveware_notice)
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
                shared_dir = str(REPO_ROOT / "deployment/shared")
                if shared_dir not in sys.path:
                    sys.path.insert(0, shared_dir)
                import importlib
                import nora_profile

                importlib.reload(nora_profile)
                # Ensure config reading does not fail with ModuleNotFoundError
                result = nora_profile.load_hermes_config(home) if hasattr(nora_profile, "load_hermes_config") else nora_profile._import_yaml().safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                self.assertEqual(result["model"]["default"], "test-model")


if __name__ == "__main__":
    unittest.main()
