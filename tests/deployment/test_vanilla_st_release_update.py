"""Automated tests for Stage 2.1 & 2.2: bundle/bootstrap vanillaSt handling & update.py 2.0 lifecycle."""
from __future__ import annotations

from contextlib import ExitStack
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

import yaml


ROOT = Path(__file__).resolve().parents[2]


def load_module(name: str, relative: str):
    path = ROOT / relative
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Missing module at {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


BUNDLE = load_module("nora_vst_rel_bundle", "ops/updater/bundle.py")
BOOTSTRAP = load_module("nora_vst_rel_bootstrap", "ops/updater/bootstrap.py")
UPDATER = load_module("nora_vst_rel_updater", "ops/updater/update.py")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def make_tar_gz(path: Path, entries: list[tuple[str, bytes | None, str, int]]) -> tuple[str, int]:
    """Create a .tar.gz with explicit types: ('file'|'dir'|'symlink'|'hardlink'|'fifo')."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(path, "w:gz") as tar:
        for name, payload, kind, mode in entries:
            info = tarfile.TarInfo(name)
            info.mode = mode
            if kind == "dir":
                info.type = tarfile.DIRTYPE
                tar.addfile(info)
            elif kind == "symlink":
                info.type = tarfile.SYMTYPE
                info.linkname = payload.decode("utf-8") if isinstance(payload, bytes) else str(payload or "")
                tar.addfile(info)
            elif kind == "hardlink":
                info.type = tarfile.LNKTYPE
                info.linkname = payload.decode("utf-8") if isinstance(payload, bytes) else str(payload or "")
                tar.addfile(info)
            elif kind == "fifo":
                info.type = tarfile.FIFOTYPE
                tar.addfile(info)
            else:
                data = payload or b""
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    raw = path.read_bytes()
    return sha256_bytes(raw), len(raw)


def build_vanilla_st_archive(
    release_dir: Path,
    *,
    version: str = "1.20.1",
    top_prefix: str = "SillyTavern-1.20.1/",
    commit: str = "591f1ebe607ef8939317be695b4c6235b98ae4fc",
    archive_name: str = "nora-vanilla-st-1.20.1.tar.gz",
    dependencies: dict | None = None,
    bundle_node_modules: bool = False,
    server_js_body: bytes = b"// official vanilla SillyTavern 1.20.1\n",
) -> dict:
    pkg_obj = {
        "name": "sillytavern",
        "version": version,
        "dependencies": dependencies if dependencies is not None else {"express": "4.21.0"},
    }
    pkg_bytes = (json.dumps(pkg_obj, indent=2) + "\n").encode("utf-8")
    lock_obj = {
        "name": "sillytavern",
        "version": version,
        "lockfileVersion": 3,
        "packages": {"": {"name": "sillytavern", "version": version}},
    }
    lock_bytes = (json.dumps(lock_obj, indent=2) + "\n").encode("utf-8")
    entries: list[tuple[str, bytes | None, str, int]] = []
    if top_prefix:
        entries.append((top_prefix.rstrip("/"), None, "dir", 0o755))
    entries.extend([
        (f"{top_prefix}package.json", pkg_bytes, "file", 0o644),
        (f"{top_prefix}package-lock.json", lock_bytes, "file", 0o644),
        (f"{top_prefix}server.js", server_js_body, "file", 0o644),
        (f"{top_prefix}public/index.html", b"<!doctype html><title>SillyTavern</title>\n", "file", 0o644),
    ])
    if bundle_node_modules:
        for dep_name in (dependencies or {"express": "4.21.0"}):
            entries.append((
                f"{top_prefix}node_modules/{dep_name}/package.json",
                json.dumps({"name": dep_name, "version": "1.0.0"}).encode("utf-8"),
                "file",
                0o644,
            ))
    archive_sha, archive_size = make_tar_gz(release_dir / archive_name, entries)
    return {
        "schema": "nora-vanilla-st-archive/1",
        "version": version,
        "upstreamCommit": commit,
        "archive": archive_name,
        "sha256": archive_sha,
        "size": archive_size,
        "packageLockSha256": sha256_bytes(lock_bytes),
    }


def make_simple_tar(path: Path, files: dict[str, bytes]) -> tuple[str, int]:
    entries = [(name, data, "file", 0o755 if name.endswith((".py", ".sh")) else 0o644) for name, data in sorted(files.items())]
    return make_tar_gz(path, entries)


def build_release_bundle(
    release_dir: Path,
    *,
    version: str = "2.6.0",
    commit: str = "b" * 40,
    candidate: bool = True,
    include_vanilla_st: bool = True,
    vanilla_st_kwargs: dict | None = None,
    ops_marker: bytes = b"# ops-v2\n",
    mcp_marker: bytes = b"// mcp-v2\n",
    agents_content: bytes = b"# Managed Nora AGENTS v2\n",
    skill_content: bytes = b"# Updater Skill v2\n",
) -> tuple[dict, str]:
    release_dir.mkdir(parents=True, exist_ok=True)
    app_files = {
        "app/native-runtime.json": b'{"schema":1,"nodeMajor":22}\n',
        "app/story_profile_runtime/manifest.json": b'{"schema":1}\n',
        "app/native-extensions/JS-Slash-Runner-vanilla/manifest.json": json.dumps({"display_name": "JS-Slash-Runner", "js": "index.js"}).encode("utf-8"),
        "app/native-extensions/ST-Prompt-Template/manifest.json": json.dumps({"display_name": "ST-Prompt-Template", "js": "index.js"}).encode("utf-8"),
        "app/native-extensions/advanced-preset/manifest.json": json.dumps({"display_name": "Advanced Preset", "js": "dist/index.js", "auto_update": False}).encode("utf-8"),
        "app/native-extensions/nora-story-ledger/manifest.json": json.dumps({"display_name": "诺拉剧情账本", "loading_order": 50, "js": "index.js", "css": "style.css", "auto_update": False, "generate_interceptor": "noraStoryLedgerInterceptor"}).encode("utf-8"),
    }
    ops_files = {
        "ops/marker.txt": ops_marker,
    }
    for top_file in sorted((ROOT / "ops").iterdir()):
        if top_file.is_file() and not top_file.is_symlink():
            ops_files["ops/" + top_file.name] = top_file.read_bytes()
    for sub in ("scripts", "updater", "installer", "hooks", "plugins", "skills"):
        sub_root = ROOT / "ops" / sub
        for src_file in sorted(sub_root.rglob("*")):
            if src_file.is_file() and not src_file.is_symlink():
                rel = "ops/" + sub + "/" + src_file.relative_to(sub_root).as_posix()
                if "node_modules" in rel or rel.endswith(".pyc"):
                    continue
                ops_files[rel] = src_file.read_bytes()
    ops_files["ops/skills/agents-tavern.md"] = agents_content
    ops_files["ops/skills/system/nora-updater/SKILL.md"] = skill_content
    mcp_files = {
        "nora-mcp/dist/server.js": mcp_marker,
        "nora-mcp/package.json": json.dumps({"name": "nora-mcp", "version": "1.0.0", "dependencies": {}}).encode("utf-8"),
        "nora-mcp/npm-shrinkwrap.json": json.dumps({"name": "nora-mcp", "lockfileVersion": 3, "packages": {}}).encode("utf-8"),
        "nora-mcp/node_modules/.package-lock.json": b"{}\n",
    }

    all_files = {**app_files, **ops_files, **mcp_files}
    artifacts = {name: sha256_bytes(data) for name, data in all_files.items()}
    modes = {name: (0o755 if name.endswith((".py", ".sh")) else 0o644) for name in all_files}

    archives = {}
    sums_lines = []
    for part, part_files in (("app", app_files), ("ops", ops_files), ("nora-mcp", mcp_files)):
        arc_name = f"nora-tavern-{part}.tar.gz"
        arc_sha, arc_size = make_simple_tar(release_dir / arc_name, part_files)
        archives[part] = {"name": arc_name, "sha256": arc_sha, "size": arc_size}
        sums_lines.append(f"{arc_sha}  {arc_name}")

    modules = {}
    for mod_name, mod_files in (("tavern-app", app_files), ("tavern-ops", ops_files), ("nora-mcp", mcp_files)):
        mod_arc = f"nora-tavern-module-{mod_name}.tar.gz"
        mod_sha, mod_size = make_simple_tar(release_dir / mod_arc, mod_files)
        modules[mod_name] = {
            "name": mod_arc,
            "sha256": mod_sha,
            "size": mod_size,
            "artifacts": sorted(mod_files.keys()),
        }
        sums_lines.append(f"{mod_sha}  {mod_arc}")

    manifest = {
        "schema": "tavern-release/v2",
        "versions": {"tavern": version},
        "commit": commit,
        "candidate": bool(candidate),
        "archives": archives,
        "modules": modules,
        "artifacts": artifacts,
        "artifactModes": modes,
    }
    if include_vanilla_st:
        vst = build_vanilla_st_archive(release_dir, **(vanilla_st_kwargs or {}))
        manifest["vanillaSt"] = vst
        sums_lines.append(f"{vst['sha256']}  {vst['archive']}")

    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    manifest_sha = sha256_bytes(manifest_bytes)
    (release_dir / "release-manifest.json").write_bytes(manifest_bytes)
    sums_lines.append(f"{manifest_sha}  release-manifest.json")
    (release_dir / "SHA256SUMS").write_text("\n".join(sums_lines) + "\n", encoding="utf-8")
    return manifest, manifest_sha


class FakeService:
    def __init__(self, initial_text: str = "[program:tavern]\ncommand=node /old/server.js\n", *, conf_path: Path | None = None):
        self.text = initial_text
        self.conf_path = conf_path
        self.mode = 0o644
        self.running = True
        self.events: list[str] = []

    def snapshot(self) -> dict:
        file_str = str(self.conf_path) if self.conf_path is not None else str(Path(tempfile.gettempdir()).resolve() / "fake-supervisord.conf")
        return {"descriptor": {"file": file_str, "name": "sillytavern-vanilla"}, "text": self.text, "mode": self.mode}

    def node_text(self, command: list[str], directory: str) -> str:
        return f"[program:sillytavern-vanilla]\ncommand={' '.join(command)}\ndirectory={directory}\n"

    def install_text(self, text: str, *, mode: int = 0o644, **_kw) -> None:
        self.text = text
        self.mode = mode
        self.events.append("install_text")

    def stop(self) -> None:
        self.running = False
        self.events.append("stop")

    def start(self) -> int:
        self.running = True
        self.events.append("start")
        return 42420

    def restore(self, snap: dict) -> None:
        self.text = snap["text"]
        self.mode = snap.get("mode", 0o644)
        self.events.append("restore")


def tree_hashes(root: Path) -> dict[str, str]:
    result = {}
    if not root.exists():
        return result
    for item in sorted(root.rglob("*")):
        if item.is_file() and not item.is_symlink():
            result[item.relative_to(root).as_posix()] = sha256_bytes(item.read_bytes())
    return result


class BundleAndBootstrapVanillaStTests(unittest.TestCase):
    def test_read_bundle_validates_vanilla_st_descriptor(self):
        with tempfile.TemporaryDirectory() as tmp:
            release = Path(tmp) / "release"
            manifest, manifest_sha = build_release_bundle(release, include_vanilla_st=True)
            parsed = BUNDLE.read_bundle(release, manifest_sha, candidate=True)
            self.assertEqual(parsed["vanillaSt"]["version"], "1.20.1")
            self.assertEqual(parsed["vanillaSt"]["schema"], "nora-vanilla-st-archive/1")

            # Mutate individual invalid fields and confirm rejection
            bad_cases = [
                {"schema": "bad/1"},
                {"version": "1.19"},
                {"upstreamCommit": "not-a-sha"},
                {"archive": "../escape.tar.gz"},
                {"sha256": "1234"},
                {"size": 0},
                {"size": True},
                {"packageLockSha256": "deadbeef"},
            ]
            for patch_dict in bad_cases:
                with self.subTest(patch=patch_dict):
                    bad = json.loads(json.dumps(manifest))
                    bad["vanillaSt"].update(patch_dict)
                    raw = (json.dumps(bad) + "\n").encode("utf-8")
                    (release / "release-manifest.json").write_bytes(raw)
                    with self.assertRaises(ValueError):
                        BUNDLE.read_bundle(release, sha256_bytes(raw), candidate=True)

            # Without vanillaSt remains 100% valid
            legacy_rel = Path(tmp) / "legacy-release"
            _, legacy_sha = build_release_bundle(legacy_rel, include_vanilla_st=False)
            legacy_parsed = BUNDLE.read_bundle(legacy_rel, legacy_sha, candidate=True)
            self.assertNotIn("vanillaSt", legacy_parsed)

    def test_extract_vanilla_st_strips_top_dir_and_rejects_unsafe_members(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            release = base / "release"
            manifest, _ = build_release_bundle(release, include_vanilla_st=True)
            dest = base / "extracted"
            info = BUNDLE.extract_vanilla_st(release, dest, manifest)
            self.assertTrue((dest / "server.js").is_file())
            self.assertTrue((dest / "package.json").is_file())
            self.assertTrue((dest / "public/index.html").is_file())
            self.assertFalse((dest / "SillyTavern-1.20.1").exists())
            self.assertEqual(info["version"], "1.20.1")

            # Tampered archive fails SHA-256/size verification
            tampered = base / "tampered"
            shutil.copytree(release, tampered)
            arc = tampered / manifest["vanillaSt"]["archive"]
            arc.write_bytes(arc.read_bytes() + b"X")
            with self.assertRaises(ValueError):
                BUNDLE.extract_vanilla_st(tampered, base / "bad-dest", manifest)

            # Unsafe member cases: traversal, absolute path, symlink, hardlink, fifo
            unsafe_cases = [
                ("traversal", [("SillyTavern-1.20.1/../evil.js", b"x", "file", 0o644)]),
                ("absolute", [("/etc/passwd", b"x", "file", 0o644)]),
                ("symlink", [("SillyTavern-1.20.1/link", b"/etc/passwd", "symlink", 0o777)]),
                ("hardlink", [("SillyTavern-1.20.1/hlink", b"SillyTavern-1.20.1/server.js", "hardlink", 0o644)]),
                ("fifo", [("SillyTavern-1.20.1/pipe", None, "fifo", 0o644)]),
            ]
            for label, extra in unsafe_cases:
                with self.subTest(case=label):
                    bad_rel = base / f"unsafe-{label}"
                    bad_rel.mkdir()
                    entries = [
                        ("SillyTavern-1.20.1/server.js", b"// ok\n", "file", 0o644),
                        ("SillyTavern-1.20.1/package.json", b'{"name":"sillytavern","version":"1.20.1"}\n', "file", 0o644),
                        *extra,
                    ]
                    arc_name = "nora-vanilla-st-1.20.1.tar.gz"
                    arc_sha, arc_size = make_tar_gz(bad_rel / arc_name, entries)
                    bad_manifest = {
                        "vanillaSt": {
                            "schema": "nora-vanilla-st-archive/1",
                            "version": "1.20.1",
                            "upstreamCommit": "591f1ebe607ef8939317be695b4c6235b98ae4fc",
                            "archive": arc_name,
                            "sha256": arc_sha,
                            "size": arc_size,
                            "packageLockSha256": "a" * 64,
                        }
                    }
                    with self.assertRaises(ValueError):
                        BUNDLE.extract_vanilla_st(bad_rel, base / f"out-{label}", bad_manifest)

    def test_vanilla_st_matches_and_bootstrap_required_archives(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            release = base / "release"
            manifest, _ = build_release_bundle(release, include_vanilla_st=True)
            home = base / "install"
            (home / "apps/tavern-runtime").mkdir(parents=True)
            (home / "apps/tavern-runtime/native-runtime.json").write_text("{}", encoding="utf-8")

            # 1.x instance without apps/sillytavern-vanilla -> must include vanillaSt archive
            self.assertFalse(BUNDLE.vanilla_st_matches(home, manifest))
            archives, mode = BOOTSTRAP.required_archives(home, manifest)
            self.assertEqual(mode, "incremental")
            self.assertIn(manifest["vanillaSt"]["archive"], archives)

            # Full mode (missing native-runtime.json and missing vanilla-st) -> still includes vanillaSt archive
            (home / "apps/tavern-runtime/native-runtime.json").unlink()
            full_archives, full_mode = BOOTSTRAP.required_archives(home, manifest)
            self.assertEqual(full_mode, "full")
            self.assertIn(manifest["vanillaSt"]["archive"], full_archives)

            # 2.0 instance WITHOUT apps/tavern-runtime, WITH matching apps/sillytavern-vanilla
            # and matching nora-mcp -> incremental mode, skips vanillaSt archive & unchanged nora-mcp!
            shutil.rmtree(home / "apps/tavern-runtime")
            vanilla_root = home / "apps/sillytavern-vanilla"
            BUNDLE.extract_vanilla_st(release, vanilla_root, manifest)
            BUNDLE.write_vanilla_st_receipt(vanilla_root, manifest)
            self.assertTrue(BUNDLE.vanilla_st_matches(home, manifest))

            # Install matching nora-mcp files so nora-mcp module is unchanged
            mcp_root = home / "apps/nora-mcp"
            (mcp_root / "dist").mkdir(parents=True)
            (mcp_root / "node_modules").mkdir(parents=True)
            (mcp_root / "dist/server.js").write_bytes(b"// mcp-v2\n")
            (mcp_root / "package.json").write_bytes(json.dumps({"name": "nora-mcp", "version": "1.0.0", "dependencies": {}}).encode("utf-8"))
            (mcp_root / "npm-shrinkwrap.json").write_bytes(json.dumps({"name": "nora-mcp", "lockfileVersion": 3, "packages": {}}).encode("utf-8"))
            (mcp_root / "node_modules/.package-lock.json").write_bytes(b"{}\n")

            inc_archives, inc_mode = BOOTSTRAP.required_archives(home, manifest)
            self.assertEqual(inc_mode, "incremental")
            self.assertNotIn(manifest["vanillaSt"]["archive"], inc_archives)
            self.assertNotIn("nora-tavern-module-nora-mcp.tar.gz", inc_archives)
            self.assertIn("nora-tavern-module-tavern-ops.tar.gz", inc_archives)

            # If vanilla-st version/sha changes in new manifest, vanillaSt archive IS downloaded again
            next_manifest = json.loads(json.dumps(manifest))
            next_manifest["vanillaSt"]["sha256"] = "f" * 64
            self.assertFalse(BUNDLE.vanilla_st_matches(home, next_manifest))
            next_archives, next_mode = BOOTSTRAP.required_archives(home, next_manifest)
            self.assertEqual(next_mode, "incremental")
            self.assertIn(next_manifest["vanillaSt"]["archive"], next_archives)

    def test_bootstrap_resolve_update_target_accepts_2_0_without_legacy_runtime(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            home = base / "opt/data"
            (home / "skills").mkdir(parents=True)
            (home / "tavern-state/vanilla-st/default-user").mkdir(parents=True)
            (home / "tavern-state/vanilla-st-runtime").mkdir(parents=True)
            (home / "apps/sillytavern-vanilla").mkdir(parents=True)
            (home / "apps/sillytavern-vanilla/server.js").write_text("// st\n", encoding="utf-8")
            (home / "apps/sillytavern-vanilla/package.json").write_text('{"name":"sillytavern","version":"1.20.1"}\n', encoding="utf-8")
            (home / "nora-instance.json").write_text(json.dumps({
                "schema": 1,
                "deployment": "core",
                "noraHome": str(home),
                "hermesHome": str(home),
                "installRoot": str(home),
                "appRoot": str(home / "apps/sillytavern-vanilla"),
                "port": 8000,
                "runtimeMode": "vanilla-st",
            }), encoding="utf-8")
            (home / "config.yaml").write_text(yaml.safe_dump({
                "nora_tavern": {
                    "installRoot": str(home),
                    "stateRoot": str(home / "tavern-state"),
                    "appRoot": str(home / "apps/sillytavern-vanilla"),
                    "port": 8000,
                    "runtimeMode": "vanilla-st",
                },
                "mcp_servers": {
                    "nora": {
                        "command": "node",
                        "args": [str(home / "apps/nora-mcp/dist/server.js")],
                        "env": {
                            "NORA_MCP_PROJECT_ROOT": str(home / "apps/sillytavern-vanilla"),
                            "NORA_MCP_ST_ROOT": str(home / "apps/sillytavern-vanilla"),
                            "NORA_MCP_STATE_ROOT": str(home / "tavern-state"),
                            "NORA_MCP_NATIVE_DATA_ROOT": str(home / "tavern-state/vanilla-st"),
                            "NORA_MCP_USER_DATA_ROOT": str(home / "tavern-state/vanilla-st/default-user"),
                            "NORA_MCP_CONFIG_PATH": str(home / "tavern-state/vanilla-st-runtime/config.yaml"),
                            "NORA_MCP_UPLOAD_ROOT": str(home / "tavern-state/imports"),
                            "NORA_MCP_BASE_URL": "http://127.0.0.1:8000",
                            "NORA_MCP_RUNTIME_MODE": "vanilla-st",
                            "NORA_MCP_HERMES_HOME": str(home),
                        },
                    }
                },
            }), encoding="utf-8")
            resolved_home, resolved_root = BOOTSTRAP.resolve_update_target(home, home)
            self.assertEqual(resolved_home, home)
            self.assertEqual(resolved_root, home)


class UpdateVanillaStLifecycleTests(unittest.TestCase):
    def _seed_legacy_1x_instance(self, base: Path) -> dict:
        home = base / "opt/data"
        (home / "skills/system/nora-updater").mkdir(parents=True)
        (home / "skills/system/nora-updater/SKILL.md").write_text("# Old 1.x skill\n", encoding="utf-8")
        (home / "apps/tavern-runtime/engine/sillytavern").mkdir(parents=True)
        (home / "apps/tavern-runtime/native-runtime.json").write_text('{"schema":1}\n', encoding="utf-8")
        (home / "apps/tavern-ops").mkdir(parents=True)
        (home / "apps/tavern-ops/marker.txt").write_text("# ops-v1\n", encoding="utf-8")
        (home / "apps/nora-mcp/dist").mkdir(parents=True)
        (home / "apps/nora-mcp/dist/server.js").write_text("// mcp-v1\n", encoding="utf-8")
        (home / "tavern-updates").mkdir(parents=True)
        old_skill_bytes = b"# Old 1.x skill\n"
        (home / "skills/system/nora-updater/SKILL.md").write_bytes(old_skill_bytes)
        old_manifest = {
            "schema": "tavern-release/v2",
            "versions": {"tavern": "1.9.9"},
            "commit": "a" * 40,
            "artifacts": {
                "ops/skills/system/nora-updater/SKILL.md": sha256_bytes(old_skill_bytes),
            },
        }
        old_manifest_bytes = json.dumps(old_manifest).encode("utf-8")
        (home / "tavern-updates/installed-manifest.json").write_bytes(old_manifest_bytes)
        (home / "tavern-updates/installed.json").write_text(json.dumps({
            "schema": 2, "version": "1.9.9", "commit": "a" * 40,
            "releaseManifestSha256": sha256_bytes(old_manifest_bytes),
        }), encoding="utf-8")

        legacy_user = home / "tavern-state/native/default-user"
        for sub in ("characters", "chats/Hero", "worlds", "OpenAI Settings"):
            (legacy_user / sub).mkdir(parents=True, exist_ok=True)
        (legacy_user / "characters/Hero.png").write_bytes(b"HERO-PNG-BYTES")
        (legacy_user / "chats/Hero/chat1.jsonl").write_text('{"mes":"hello from 1.x"}\n', encoding="utf-8")
        (legacy_user / "worlds/Lore.json").write_text('{"entries":{}}\n', encoding="utf-8")
        (legacy_user / "settings.json").write_text(json.dumps({
            "main_api": "openai",
            "oai_settings": {
                "chat_completion_source": "custom",
                "custom_url": "https://relay.example.test/v1",
                "custom_model": "claude-sonnet-4",
            },
        }), encoding="utf-8")
        (legacy_user / "secrets.json").write_text(json.dumps({
            "api_key_custom": [{"id": "k1", "value": "sk-legacy-secret", "active": True}],
        }), encoding="utf-8")

        (home / "SOUL.md").write_text("# My Custom Nora Soul\n", encoding="utf-8")
        (home / "USER.md").write_text("# My User Profile\n", encoding="utf-8")
        (home / "clawchat").mkdir(parents=True, exist_ok=True)
        (home / "clawchat/greeting.md").write_text("My custom greeting\n", encoding="utf-8")
        (home / "AGENTS.md").write_text("# Old AGENTS v1\n", encoding="utf-8")
        (home / "nora-instance.json").write_text(json.dumps({
            "schema": 1,
            "deployment": "core",
            "noraHome": str(home),
            "hermesHome": str(home),
            "installRoot": str(home),
            "appRoot": str(home / "apps/tavern-runtime"),
            "port": 8799,
        }), encoding="utf-8")
        (home / "config.yaml").write_text(yaml.safe_dump({
            "model": {"provider": "custom:keep", "default": "hermes-main-model"},
            "nora_tavern": {
                "installRoot": str(home),
                "stateRoot": str(home / "tavern-state"),
                "appRoot": str(home / "apps/tavern-runtime"),
                "port": 8799,
            },
            "mcp_servers": {
                "nora": {
                    "command": "node",
                    "args": [str(home / "apps/nora-mcp/dist/server.js")],
                    "env": {
                        "NORA_MCP_PROJECT_ROOT": str(home / "apps/tavern-runtime"),
                        "NORA_MCP_ST_ROOT": str(home / "apps/tavern-runtime/engine/sillytavern"),
                        "NORA_MCP_STATE_ROOT": str(home / "tavern-state"),
                        "NORA_MCP_NATIVE_DATA_ROOT": str(home / "tavern-state/native"),
                        "NORA_MCP_USER_DATA_ROOT": str(home / "tavern-state/native/default-user"),
                        "NORA_MCP_CONFIG_PATH": str(home / "tavern-state/native-runtime/config.yaml"),
                        "NORA_MCP_UPLOAD_ROOT": str(home / "tavern-state/imports"),
                        "NORA_MCP_BASE_URL": "http://127.0.0.1:8799",
                    },
                }
            },
        }), encoding="utf-8")
        return {"home": home, "legacy_native": home / "tavern-state/native"}

    def _seed_vanilla_20_instance(self, base: Path, release_v1: Path, manifest_v1: dict) -> dict:
        home = base / "opt/data"
        (home / "skills/system/nora-updater").mkdir(parents=True)
        (home / "skills/system/nora-updater/SKILL.md").write_text("# Old 2.0 skill\n", encoding="utf-8")
        (home / "apps/tavern-ops").mkdir(parents=True)
        (home / "apps/tavern-ops/marker.txt").write_text("# ops-2.0.0\n", encoding="utf-8")
        (home / "apps/nora-mcp/dist").mkdir(parents=True)
        (home / "apps/nora-mcp/dist/server.js").write_text("// mcp-2.0.0\n", encoding="utf-8")
        (home / "tavern-updates").mkdir(parents=True)
        old_skill_bytes = b"# Old 2.0 skill\n"
        (home / "skills/system/nora-updater/SKILL.md").write_bytes(old_skill_bytes)
        old_manifest = {
            "schema": "tavern-release/v2",
            "versions": {"tavern": "2.5.0"},
            "commit": "a" * 40,
            "artifacts": {
                "ops/skills/system/nora-updater/SKILL.md": sha256_bytes(old_skill_bytes),
            },
        }
        old_manifest_bytes = json.dumps(old_manifest).encode("utf-8")
        (home / "tavern-updates/installed-manifest.json").write_bytes(old_manifest_bytes)
        (home / "tavern-updates/installed.json").write_text(json.dumps({
            "schema": 2, "version": "2.5.0", "commit": "a" * 40, "runtimeMode": "vanilla-st",
            "releaseManifestSha256": sha256_bytes(old_manifest_bytes),
        }), encoding="utf-8")

        vanilla_root = home / "apps/sillytavern-vanilla"
        BUNDLE.extract_vanilla_st(release_v1, vanilla_root, manifest_v1)
        (vanilla_root / "node_modules/express").mkdir(parents=True, exist_ok=True)
        (vanilla_root / "node_modules/express/package.json").write_text('{"name":"express","version":"4.21.0"}\n', encoding="utf-8")
        BUNDLE.write_vanilla_st_receipt(vanilla_root, manifest_v1)

        user_dir = home / "tavern-state/vanilla-st/default-user"
        for sub in ("characters", "chats/Aria", "themes", "OpenAI Settings"):
            (user_dir / sub).mkdir(parents=True, exist_ok=True)
        (user_dir / "characters/Aria.png").write_bytes(b"USER-ARIA-CARD")
        (user_dir / "chats/Aria/session1.jsonl").write_text('{"mes":"user chat"}\n', encoding="utf-8")
        (user_dir / "themes/Nora Mobile Comfort.json").write_text('{"name":"User Custom Theme"}\n', encoding="utf-8")
        (user_dir / "OpenAI Settings/Nora-CN-RP-Default.json").write_text('{"temperature":0.77}\n', encoding="utf-8")
        (user_dir / "settings.json").write_text(json.dumps({
            "main_api": "openai",
            "power_user": {"theme": "User Custom Theme"},
            "oai_settings": {
                "preset_settings_openai": "Default",
                "temp_openai": 0.77,
            },
        }), encoding="utf-8")
        (home / "tavern-state/vanilla-st-runtime").mkdir(parents=True, exist_ok=True)
        (home / "tavern-state/vanilla-st-mode.json").write_text(json.dumps({
            "schema": 1, "mode": "vanilla-st", "port": 8000,
        }), encoding="utf-8")

        (home / "SOUL.md").write_text("# Preserved 2.0 Soul\n", encoding="utf-8")
        (home / "USER.md").write_text("# Preserved 2.0 User\n", encoding="utf-8")
        (home / "clawchat").mkdir(parents=True, exist_ok=True)
        (home / "clawchat/greeting.md").write_text("Preserved 2.0 Greeting\n", encoding="utf-8")
        (home / "AGENTS.md").write_text("# Old AGENTS 2.0.0\n", encoding="utf-8")

        (home / "nora-instance.json").write_text(json.dumps({
            "schema": 1,
            "deployment": "core",
            "noraHome": str(home),
            "hermesHome": str(home),
            "installRoot": str(home),
            "appRoot": str(home / "apps/sillytavern-vanilla"),
            "vanillaStRoot": str(home / "apps/sillytavern-vanilla"),
            "vanillaDataRoot": str(home / "tavern-state/vanilla-st"),
            "vanillaConfigPath": str(home / "tavern-state/vanilla-st-runtime/config.yaml"),
            "port": 8000,
            "runtimeMode": "vanilla-st",
        }), encoding="utf-8")
        (home / "config.yaml").write_text(yaml.safe_dump({
            "model": {"provider": "custom:keep", "default": "hermes-main-model"},
            "nora_tavern": {
                "installRoot": str(home),
                "stateRoot": str(home / "tavern-state"),
                "appRoot": str(home / "apps/sillytavern-vanilla"),
                "port": 8000,
                "runtimeMode": "vanilla-st",
            },
            "mcp_servers": {
                "nora": {
                    "command": "node",
                    "args": [str(home / "apps/nora-mcp/dist/server.js")],
                    "env": {
                        "NORA_MCP_PROJECT_ROOT": str(home / "apps/sillytavern-vanilla"),
                        "NORA_MCP_ST_ROOT": str(home / "apps/sillytavern-vanilla"),
                        "NORA_MCP_STATE_ROOT": str(home / "tavern-state"),
                        "NORA_MCP_NATIVE_DATA_ROOT": str(home / "tavern-state/vanilla-st"),
                        "NORA_MCP_USER_DATA_ROOT": str(home / "tavern-state/vanilla-st/default-user"),
                        "NORA_MCP_CONFIG_PATH": str(home / "tavern-state/vanilla-st-runtime/config.yaml"),
                        "NORA_MCP_UPLOAD_ROOT": str(home / "tavern-state/imports"),
                        "NORA_MCP_BASE_URL": "http://127.0.0.1:8000",
                        "TAVERN_BASE_URL": "http://127.0.0.1:8000",
                        "NORA_MCP_RUNTIME_MODE": "vanilla-st",
                        "NORA_MCP_HERMES_HOME": str(home),
                    },
                }
            },
        }), encoding="utf-8")
        return {"home": home, "user_dir": user_dir, "vanilla_root": vanilla_root}

    def test_render_mcp_preserves_vanilla_st_8000_and_hermes_home(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp).resolve() / "opt/data"
            home.mkdir(parents=True)
            (home / "nora-instance.json").write_text(json.dumps({
                "schema": 1, "deployment": "core", "noraHome": str(home),
                "hermesHome": str(home), "installRoot": str(home),
                "appRoot": str(home / "apps/sillytavern-vanilla"),
                "port": 8000, "runtimeMode": "vanilla-st",
            }), encoding="utf-8")
            initial = yaml.safe_dump({
                "model": {"default": "my-hermes-model"},
                "nora_tavern": {
                    "installRoot": str(home),
                    "stateRoot": str(home / "tavern-state"),
                    "appRoot": str(home / "apps/sillytavern-vanilla"),
                    "port": 8000,
                    "runtimeMode": "vanilla-st",
                },
            }).encode("utf-8")
            rendered = yaml.safe_load(UPDATER.render_mcp(home, home, 8000, config_source=initial))
            env = rendered["mcp_servers"]["nora"]["env"]
            self.assertEqual(env["NORA_MCP_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env["TAVERN_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env["NORA_MCP_RUNTIME_MODE"], "vanilla-st")
            self.assertEqual(env["NORA_MCP_HERMES_HOME"], str(home))
            self.assertEqual(env["NORA_MCP_PROJECT_ROOT"], str(home / "apps/sillytavern-vanilla"))
            self.assertEqual(env["NORA_MCP_ST_ROOT"], str(home / "apps/sillytavern-vanilla"))
            self.assertEqual(env["NORA_MCP_NATIVE_DATA_ROOT"], str(home / "tavern-state/vanilla-st"))
            self.assertEqual(env["NORA_MCP_USER_DATA_ROOT"], str(home / "tavern-state/vanilla-st/default-user"))
            self.assertEqual(env["NORA_MCP_CONFIG_PATH"], str(home / "tavern-state/vanilla-st-runtime/config.yaml"))
            self.assertEqual(rendered["nora_tavern"]["port"], 8000)
            self.assertEqual(rendered["nora_tavern"]["runtimeMode"], "vanilla-st")
            self.assertEqual(rendered["model"]["default"], "my-hermes-model")

    def test_managed_desktop_rejects_vanilla_st_release_with_DESKTOP_SUNSET_UNSUPPORTED(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            nora_home = base / "nora"
            hermes = nora_home / "hermes"
            tavern = nora_home / "tavern"
            (hermes / "skills").mkdir(parents=True)
            (tavern / "apps/tavern-runtime").mkdir(parents=True)
            (tavern / "apps/tavern-runtime/native-runtime.json").write_text("{}", encoding="utf-8")
            (tavern / "tavern-state").mkdir(parents=True)
            (tavern / "tavern-updates").mkdir(parents=True)
            (tavern / "tavern-updates/nora-system.json").write_text(json.dumps({"schema": 1}), encoding="utf-8")
            (hermes / "nora-instance.json").write_text(json.dumps({
                "schema": 1,
                "noraHome": str(nora_home),
                "hermesHome": str(hermes),
                "installRoot": str(tavern),
                "port": 18799,
            }), encoding="utf-8")
            (hermes / "config.yaml").write_text(yaml.safe_dump({
                "mcp_servers": {"nora": {"env": {"NORA_MCP_BASE_URL": "http://127.0.0.1:18799"}}}
            }), encoding="utf-8")
            release = base / "release"
            _, manifest_sha = build_release_bundle(release, include_vanilla_st=True)
            before_hashes = tree_hashes(nora_home)

            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "log"))
            with self.assertRaises(RuntimeError) as caught:
                UPDATER.install(SimpleNamespace(
                    home=hermes,
                    install_root=tavern,
                    managed_home=nora_home,
                    release_dir=release,
                    manifest_sha256=manifest_sha,
                    allow_candidate=True,
                ))
            self.assertEqual(getattr(caught.exception, "code", None), "DESKTOP_SUNSET_UNSUPPORTED")
            self.assertIn("DESKTOP_SUNSET_UNSUPPORTED", str(caught.exception))
            self.assertEqual(tree_hashes(nora_home), before_hashes)
            self.assertFalse((tavern / "apps/sillytavern-vanilla").exists())

    def test_legacy_1x_to_20_sunset_update_succeeds_and_preserves_legacy_state(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            legacy_before = tree_hashes(fx["legacy_native"])
            release = base / "release"
            manifest, manifest_sha = build_release_bundle(
                release,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
            )
            fake_service = FakeService()
            lw_calls = []

            def fake_liveware(*, action: str, **_kw):
                lw_calls.append(action)
                if action == "unregister_legacy":
                    return {"ok": True, "unregistered": ["Tavern", "Story Profile"], "snapshot": []}
                if action == "register_vanilla":
                    return {"ok": True, "status": "updated", "mode": "vanilla-st", "entry": {"name": "SillyTavern"}}
                return {"ok": True, "status": "updated"}

            def fake_health(port: int, **_kw):
                return {"ok": True, "version": "1.20.1", "csrf": True}

            mig_mod = load_module("test_real_vanilla_mig_1", "ops/updater/vanilla_st_migration.py")
            orig_migrate = mig_mod.migrate_to_vanilla_st

            def run_migration(**kwargs):
                kwargs.pop("ops_root", None)
                kwargs.setdefault("service_manager", fake_service)
                kwargs.setdefault("port_check_fn", lambda _p: True)
                kwargs.setdefault("health_check_fn", fake_health)
                kwargs.setdefault("liveware_fn", fake_liveware)
                return orig_migrate(**kwargs)

            stdout = io.StringIO()
            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "run_vanilla_st_migration", side_effect=run_migration))
            stack.enter_context(mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(UPDATER, "log"))
            stack.enter_context(mock.patch("sys.stdout", stdout))

            UPDATER.install(SimpleNamespace(
                home=home,
                install_root=home,
                managed_home=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                allow_candidate=True,
            ))

            output = json.loads(stdout.getvalue())
            self.assertEqual(output["status"], "installed")
            self.assertEqual(output["runtimeMode"], "vanilla-st")
            self.assertEqual(output["runtime"]["port"], 8000)
            self.assertTrue(output["runtime"]["health"])

            # apps/sillytavern-vanilla installed with receipt; legacy apps/tavern-runtime preserved for rollback
            self.assertTrue((home / "apps/sillytavern-vanilla/server.js").is_file())
            self.assertTrue(BUNDLE.vanilla_st_matches(home, manifest))
            self.assertTrue((home / "apps/tavern-runtime/native-runtime.json").is_file())

            # Legacy native directory untouched byte-for-byte; user assets migrated to vanilla-st
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)
            self.assertEqual((home / "tavern-state/vanilla-st/default-user/characters/Hero.png").read_bytes(), b"HERO-PNG-BYTES")
            self.assertTrue((home / "tavern-state/vanilla-st/default-user/extensions/JS-Slash-Runner/manifest.json").is_file())
            self.assertTrue((home / "tavern-state/vanilla-st/default-user/extensions/advanced-preset/manifest.json").is_file())
            self.assertTrue((home / "tavern-state/vanilla-st/default-user/extensions/nora-story-ledger/manifest.json").is_file())

            # nora-instance.json & config.yaml switched to 8000 vanilla-st + NORA_MCP_HERMES_HOME
            inst = json.loads((home / "nora-instance.json").read_text(encoding="utf-8"))
            self.assertEqual(inst["runtimeMode"], "vanilla-st")
            self.assertEqual(inst["port"], 8000)
            cfg = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
            env = cfg["mcp_servers"]["nora"]["env"]
            self.assertEqual(env["NORA_MCP_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env["TAVERN_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env["NORA_MCP_RUNTIME_MODE"], "vanilla-st")
            self.assertEqual(env["NORA_MCP_HERMES_HOME"], str(home))
            self.assertEqual(cfg["model"]["default"], "hermes-main-model")

            # Protected Hermes persona files untouched; ops/mcp/skill/AGENTS updated
            self.assertEqual((home / "SOUL.md").read_text(encoding="utf-8"), "# My Custom Nora Soul\n")
            self.assertEqual((home / "USER.md").read_text(encoding="utf-8"), "# My User Profile\n")
            self.assertEqual((home / "clawchat/greeting.md").read_text(encoding="utf-8"), "My custom greeting\n")
            self.assertIn("Managed Nora AGENTS v2", (home / "AGENTS.md").read_text(encoding="utf-8"))
            self.assertEqual((home / "apps/tavern-ops/marker.txt").read_bytes(), b"# ops-v2\n")
            self.assertEqual((home / "apps/nora-mcp/dist/server.js").read_bytes(), b"// mcp-v2\n")
            self.assertEqual(lw_calls, ["unregister_legacy", "register_vanilla"])
            sunset_rev_path = home / "tavern-state/logs/mcp-reload-rev.json"
            self.assertTrue(sunset_rev_path.is_file(), "1.x -> 3.0 sunset migration must advance mcp-reload-rev.json")
            sunset_rev = json.loads(sunset_rev_path.read_text(encoding="utf-8"))
            self.assertEqual(sunset_rev["schema"], "nora-mcp-reload-rev/1")
            self.assertEqual(sunset_rev["tool"], "nora.updater")
            self.assertGreater(sunset_rev["rev"], 0)

    def test_legacy_1x_to_20_health_failure_triggers_full_rollback(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            legacy_before = tree_hashes(fx["legacy_native"])
            orig_config = (home / "config.yaml").read_text(encoding="utf-8")
            orig_instance = (home / "nora-instance.json").read_text(encoding="utf-8")
            orig_agents = (home / "AGENTS.md").read_text(encoding="utf-8")
            release = base / "release"
            _, manifest_sha = build_release_bundle(
                release,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
            )
            fake_service = FakeService()
            lw_calls = []

            def fake_liveware(*, action: str, **_kw):
                lw_calls.append(action)
                return {"ok": True, "status": "updated", "snapshot": []}

            def fake_health(port: int, **_kw):
                if port == 8000:
                    return {"ok": False, "error": "simulated 8000 health timeout"}
                return {"ok": True, "version": "1.9.9", "csrf": True}

            mig_mod = load_module("test_real_vanilla_mig_rb", "ops/updater/vanilla_st_migration.py")
            orig_migrate = mig_mod.migrate_to_vanilla_st

            def run_migration(**kwargs):
                kwargs.pop("ops_root", None)
                kwargs.setdefault("service_manager", fake_service)
                kwargs.setdefault("port_check_fn", lambda _p: True)
                kwargs.setdefault("health_check_fn", fake_health)
                kwargs.setdefault("liveware_fn", fake_liveware)
                return orig_migrate(**kwargs)

            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "run_vanilla_st_migration", side_effect=run_migration))
            stack.enter_context(mock.patch.object(UPDATER, "log"))

            with self.assertRaisesRegex(RuntimeError, "simulated 8000 health timeout"):
                UPDATER.install(SimpleNamespace(
                    home=home,
                    install_root=home,
                    managed_home=None,
                    release_dir=release,
                    manifest_sha256=manifest_sha,
                    allow_candidate=True,
                ))

            # Everything rolled back cleanly to 1.x
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), "# ops-v1\n")
            self.assertEqual((home / "apps/nora-mcp/dist/server.js").read_text(encoding="utf-8"), "// mcp-v1\n")
            self.assertEqual((home / "skills/system/nora-updater/SKILL.md").read_text(encoding="utf-8"), "# Old 1.x skill\n")
            self.assertEqual((home / "AGENTS.md").read_text(encoding="utf-8"), orig_agents)
            self.assertEqual((home / "config.yaml").read_text(encoding="utf-8"), orig_config)
            self.assertEqual((home / "nora-instance.json").read_text(encoding="utf-8"), orig_instance)
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)
            self.assertIn("restore", fake_service.events)
            self.assertTrue(fake_service.running)
            self.assertIn("restore_legacy", lw_calls)

    def test_20_to_20_inplace_upgrade_reuses_deps_preserves_user_data_and_rolls_back_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            release_v1 = base / "release-v1"
            manifest_v1, _ = build_release_bundle(
                release_v1,
                version="2.5.0",
                commit="1" * 40,
                include_vanilla_st=True,
                vanilla_st_kwargs={"server_js_body": b"// vanilla st 1.20.1 build 1\n"},
            )
            # v2 has same package-lock.json -> should reuse existing node_modules (zero npm ci!)
            release_v2 = base / "release-v2"
            manifest_v2, manifest_v2_sha = build_release_bundle(
                release_v2,
                version="2.6.0",
                commit="2" * 40,
                include_vanilla_st=True,
                vanilla_st_kwargs={"server_js_body": b"// vanilla st 1.20.1 build 2\n"},
                ops_marker=b"# ops-2.6.0\n",
                mcp_marker=b"// mcp-2.6.0\n",
                agents_content=b"# Managed Nora AGENTS 2.6.0\n",
            )

            # Case 1: Successful 2.0 -> 2.0 in-place upgrade
            case1 = base / "case-success"
            fx1 = self._seed_vanilla_20_instance(case1, release_v1, manifest_v1)
            home1 = fx1["home"]
            service1 = FakeService("[program:sillytavern-vanilla]\ncommand=node old\n")
            npm_mock = mock.MagicMock(side_effect=AssertionError("npm ci must not run when package-lock matches"))

            with ExitStack() as stack:
                stdout = io.StringIO()
                stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
                stack.enter_context(mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=service1))
                stack.enter_context(mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}))
                stack.enter_context(mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated", "mode": "vanilla-st"}))
                stack.enter_context(mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}))
                stack.enter_context(mock.patch.object(UPDATER, "_run_vanilla_npm_ci", npm_mock))
                stack.enter_context(mock.patch.object(UPDATER, "log"))
                stack.enter_context(mock.patch("sys.stdout", stdout))

                UPDATER.install(SimpleNamespace(
                    home=home1,
                    install_root=home1,
                    managed_home=None,
                    release_dir=release_v2,
                    manifest_sha256=manifest_v2_sha,
                    allow_candidate=True,
                ))

            out1 = json.loads(stdout.getvalue())
            self.assertEqual(out1["status"], "installed")
            self.assertEqual(out1["runtimeMode"], "vanilla-st")
            self.assertEqual(out1["dependencies"]["vanillaSt"], "reused")
            npm_mock.assert_not_called()
            self.assertTrue(BUNDLE.vanilla_st_matches(home1, manifest_v2))
            self.assertEqual((home1 / "apps/sillytavern-vanilla/server.js").read_bytes(), b"// vanilla st 1.20.1 build 2\n")
            self.assertTrue((home1 / "apps/sillytavern-vanilla/node_modules/express/package.json").is_file())
            # Must NEVER install legacy apps/tavern-runtime
            self.assertFalse((home1 / "apps/tavern-runtime").exists())
            # User cards/chats/custom theme/preset/SOUL/USER/greeting preserved; missing baseline extensions supplemented
            self.assertEqual((fx1["user_dir"] / "characters/Aria.png").read_bytes(), b"USER-ARIA-CARD")
            self.assertEqual((fx1["user_dir"] / "themes/Nora Mobile Comfort.json").read_text(encoding="utf-8"), '{"name":"User Custom Theme"}\n')
            self.assertEqual((fx1["user_dir"] / "OpenAI Settings/Nora-CN-RP-Default.json").read_text(encoding="utf-8"), '{"temperature":0.77}\n')
            self.assertTrue((fx1["user_dir"] / "extensions/JS-Slash-Runner/manifest.json").is_file())
            self.assertTrue((fx1["user_dir"] / "extensions/advanced-preset/manifest.json").is_file())
            self.assertTrue((fx1["user_dir"] / "extensions/nora-story-ledger/manifest.json").is_file())
            self.assertTrue((fx1["user_dir"] / "OpenAI Settings/AP · Petals Preset.json").is_file())
            upgraded_st_settings = json.loads((fx1["user_dir"] / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(upgraded_st_settings["oai_settings"]["preset_settings_openai"], "Default")
            self.assertEqual(upgraded_st_settings["oai_settings"]["temp_openai"], 0.77)
            self.assertNotIn("extensions", upgraded_st_settings["oai_settings"])
            self.assertEqual((home1 / "SOUL.md").read_text(encoding="utf-8"), "# Preserved 2.0 Soul\n")
            self.assertEqual((home1 / "USER.md").read_text(encoding="utf-8"), "# Preserved 2.0 User\n")
            self.assertEqual((home1 / "clawchat/greeting.md").read_text(encoding="utf-8"), "Preserved 2.0 Greeting\n")
            # config.yaml stays on 8000 + vanilla-st + NORA_MCP_HERMES_HOME (NEVER reverts to 8799!)
            cfg1 = yaml.safe_load((home1 / "config.yaml").read_text(encoding="utf-8"))
            env1 = cfg1["mcp_servers"]["nora"]["env"]
            self.assertEqual(env1["NORA_MCP_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env1["TAVERN_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(env1["NORA_MCP_RUNTIME_MODE"], "vanilla-st")
            self.assertEqual(env1["NORA_MCP_HERMES_HOME"], str(home1))
            self.assertIn("stop", service1.events)
            self.assertIn("start", service1.events)

            # Case 2: Health check fails during 2.0 -> 2.0 upgrade -> rolls back to v1 cleanly
            case2 = base / "case-rollback"
            fx2 = self._seed_vanilla_20_instance(case2, release_v1, manifest_v1)
            home2 = fx2["home"]
            service2 = FakeService("[program:sillytavern-vanilla]\ncommand=node old-2.0\n")
            with ExitStack() as stack:
                stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
                stack.enter_context(mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=service2))
                stack.enter_context(mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": False, "error": "csrf check failed"}))
                stack.enter_context(mock.patch.object(UPDATER, "log"))

                with self.assertRaisesRegex(RuntimeError, "csrf check failed"):
                    UPDATER.install(SimpleNamespace(
                        home=home2,
                        install_root=home2,
                        managed_home=None,
                        release_dir=release_v2,
                        manifest_sha256=manifest_v2_sha,
                        allow_candidate=True,
                    ))

            self.assertTrue(BUNDLE.vanilla_st_matches(home2, manifest_v1))
            self.assertEqual((home2 / "apps/sillytavern-vanilla/server.js").read_bytes(), b"// vanilla st 1.20.1 build 1\n")
            self.assertEqual((home2 / "apps/tavern-ops/marker.txt").read_bytes(), b"# ops-2.0.0\n")
            self.assertEqual((home2 / "apps/nora-mcp/dist/server.js").read_bytes(), b"// mcp-2.0.0\n")
            self.assertIn("restore", service2.events)
            self.assertTrue(service2.running)

    def test_npm_ci_failure_aborts_before_stopping_service_or_mutating_files(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            before_ops = (home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8")
            release = base / "release"
            # No bundled node_modules and no existing apps/sillytavern-vanilla -> must invoke _run_vanilla_npm_ci
            _, manifest_sha = build_release_bundle(
                release,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": False},
            )
            mig_mock = mock.MagicMock(side_effect=AssertionError("migration must not run if npm ci fails"))

            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "_run_vanilla_npm_ci", side_effect=RuntimeError("offline npm ci failed")))
            stack.enter_context(mock.patch.object(UPDATER, "run_vanilla_st_migration", mig_mock))
            stack.enter_context(mock.patch.object(UPDATER, "log"))

            with self.assertRaisesRegex(RuntimeError, "offline npm ci failed"):
                UPDATER.install(SimpleNamespace(
                    home=home,
                    install_root=home,
                    managed_home=None,
                    release_dir=release,
                    manifest_sha256=manifest_sha,
                    allow_candidate=True,
                ))

            mig_mock.assert_not_called()
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), before_ops)

    def test_release_without_vanilla_st_keeps_legacy_1x_behavior(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            release = base / "legacy-release"
            _, manifest_sha = build_release_bundle(release, version="1.9.10", include_vanilla_st=False)

            stdout = io.StringIO()
            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "prepare_dependencies", return_value={"tavern": "reused", "mcp": "reused"}))
            stack.enter_context(mock.patch.object(UPDATER, "dependency_marker", return_value={"schema": 1}))
            stack.enter_context(mock.patch.object(UPDATER, "stop_unmanaged", return_value=[]))
            stack.enter_context(mock.patch.object(UPDATER, "install_runtime", return_value={"native_pid": 999, "health": {"ok": True}}))
            stack.enter_context(mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated"}))
            stack.enter_context(mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(UPDATER, "log"))
            stack.enter_context(mock.patch("sys.stdout", stdout))

            UPDATER.install(SimpleNamespace(
                home=home,
                install_root=home,
                managed_home=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                allow_candidate=True,
            ))

            out = json.loads(stdout.getvalue())
            self.assertEqual(out["status"], "installed")
            self.assertNotIn("runtimeMode", out)
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            cfg = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
            self.assertEqual(cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_BASE_URL"], "http://127.0.0.1:8799")

    def test_pilot_20_sillytavern_standalone_upgrades_cleanly_to_sillytavern_vanilla(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            release = base / "release-v2"
            manifest, manifest_sha = build_release_bundle(
                release,
                version="2.7.3",
                commit="3" * 40,
                include_vanilla_st=True,
                vanilla_st_kwargs={"server_js_body": b"// official 1.20.1\n"},
            )
            fx = self._seed_vanilla_20_instance(base, release, manifest)
            home = fx["home"]
            # Simulate early 2.0 pilot migrated with apps/sillytavern-standalone
            standalone_dir = home / "apps/sillytavern-standalone"
            shutil.move(str(home / "apps/sillytavern-vanilla"), str(standalone_dir))
            (standalone_dir / ".nora-vanilla-st.json").unlink(missing_ok=True)
            inst_path = home / "nora-instance.json"
            inst = json.loads(inst_path.read_text(encoding="utf-8"))
            inst["appRoot"] = str(standalone_dir)
            inst["vanillaStRoot"] = str(standalone_dir)
            inst_path.write_text(json.dumps(inst, indent=2), encoding="utf-8")
            cfg_path = home / "config.yaml"
            cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            if isinstance(cfg.get("nora_tavern"), dict):
                cfg["nora_tavern"]["appRoot"] = str(standalone_dir)
            cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"] = str(standalone_dir)
            cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_ST_ROOT"] = str(standalone_dir)
            cfg_path.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")

            fake_service = FakeService()
            stdout = io.StringIO()
            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service))
            stack.enter_context(mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}))
            stack.enter_context(mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated"}))
            stack.enter_context(mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(UPDATER, "_run_vanilla_npm_ci", side_effect=AssertionError("should reuse node_modules from sillytavern-standalone")))
            stack.enter_context(mock.patch.object(UPDATER, "log"))
            stack.enter_context(mock.patch("sys.stdout", stdout))

            UPDATER.install(SimpleNamespace(
                home=home,
                install_root=home,
                managed_home=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                allow_candidate=True,
            ))

            out = json.loads(stdout.getvalue())
            self.assertEqual(out["status"], "installed")
            self.assertEqual(out["dependencies"]["vanillaSt"], "reused")
            self.assertTrue((home / "apps/sillytavern-vanilla/server.js").is_file())
            updated_inst = json.loads(inst_path.read_text(encoding="utf-8"))
            self.assertEqual(updated_inst["appRoot"], str(home / "apps/sillytavern-vanilla"))
            self.assertEqual(updated_inst["vanillaStRoot"], str(home / "apps/sillytavern-vanilla"))
            updated_cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            self.assertEqual(updated_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_PROJECT_ROOT"], str(home / "apps/sillytavern-vanilla"))
            self.assertEqual(updated_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_BASE_URL"], "http://127.0.0.1:8000")
            self.assertEqual(updated_cfg["mcp_servers"]["nora"]["env"]["NORA_MCP_HERMES_HOME"], str(home))

    def test_discover_vanilla_st_service_prefers_runner_module_over_older_installed_ops(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            # Put an older stub vanilla_st_migration.py inside installed apps/tavern-ops that rejects require_legacy_lifecycle
            old_mig = base / "apps/tavern-ops/updater/vanilla_st_migration.py"
            old_mig.parent.mkdir(parents=True)
            old_mig.write_text(
                "def _discover_clawnest_dropin_service(install_root, *, vanilla_data, sm_mod, manager_config=None):\n"
                "    raise AssertionError('must not load stale installed vanilla_st_migration.py')\n",
                encoding="utf-8",
            )
            fake_sm = SimpleNamespace(ManagedService=SimpleNamespace(discover=lambda *_a, **_kw: None))
            # Should call runner's HERE/vanilla_st_migration.py (returns None cleanly on temp dir without crashing)
            res = UPDATER.discover_vanilla_st_service(base, base / "apps/sillytavern-vanilla", fake_sm)
            self.assertIsNone(res)

    def test_dropin_vanilla_service_snapshot_matches_space_contract_and_syncs_changed_group(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            conf = base / ".clawling/supervisord/sillytavern-vanilla.conf"
            conf.parent.mkdir(parents=True)
            conf.write_text("[program:sillytavern-vanilla]\ncommand=node old/server.js\n", encoding="utf-8")
            mig_mod = load_module("test_dropin_snap_mod", "ops/updater/vanilla_st_migration.py")
            rpc_calls = []

            class FakeRpc:
                def reloadConfig(self):
                    rpc_calls.append(("reloadConfig",))
                    return [[[], ["sillytavern-vanilla"], []]]

                def stopProcessGroup(self, name, wait):
                    rpc_calls.append(("stopProcessGroup", name, wait))

                def removeProcessGroup(self, name):
                    rpc_calls.append(("removeProcessGroup", name))

                def addProcessGroup(self, name):
                    rpc_calls.append(("addProcessGroup", name))

            svc = mig_mod._DropinVanillaService.__new__(mig_mod._DropinVanillaService)
            svc.file = conf
            svc.name = "sillytavern-vanilla"
            svc.socket_path = "/tmp/fake.sock"
            svc.log_path = None
            svc.rpc = FakeRpc()

            snap = svc.snapshot()
            self.assertIsInstance(snap.get("descriptor"), dict)
            self.assertEqual(snap["descriptor"]["file"], str(conf))
            self.assertIsInstance(snap.get("text"), str)

            # Verify update_space_tasks accepts this snapshot without raising SPACE_UNCONFIRMED
            tasks = UPDATER.update_space_tasks(
                base, base, base / "backup", base / "work",
                managed=False, runtime_changed=True, migration=False,
                service_snapshot=snap, swaps=[],
            )
            self.assertTrue(any(t["label"] == "service-backup" for t in tasks))

            # Verify install_text syncs changed supervisord group
            svc.install_text("[program:sillytavern-vanilla]\ncommand=node new/server.js\n", mode=0o644)
            self.assertEqual(
                rpc_calls,
                [
                    ("reloadConfig",),
                    ("stopProcessGroup", "sillytavern-vanilla", True),
                    ("removeProcessGroup", "sillytavern-vanilla"),
                    ("addProcessGroup", "sillytavern-vanilla"),
                ],
            )

    def test_task_backend_accepts_committed_vanilla_st_transaction_for_next_update_and_verify(self):
        tb = load_module("test_tb_vanilla_tx", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            home = base / "opt/data"
            (home / "tavern-updates").mkdir(parents=True)
            (home / "skills").mkdir(parents=True)
            (home / "config.yaml").write_text("nora_tavern:\n  port: 8000\n", encoding="utf-8")
            (home / "apps/nora-mcp/dist").mkdir(parents=True)
            (home / "apps/tavern-ops").mkdir(parents=True)
            (home / "apps/sillytavern-vanilla").mkdir(parents=True)
            (home / "apps/sillytavern-vanilla/server.js").write_text("// st\n", encoding="utf-8")
            (home / "apps/sillytavern-vanilla/package.json").write_text('{"name":"sillytavern","version":"1.19.0"}\n', encoding="utf-8")
            (home / "tavern-state/vanilla-st/default-user").mkdir(parents=True)
            (home / "tavern-state/vanilla-st-runtime").mkdir(parents=True)
            (home / "apps/nora-mcp/dist/server.js").write_text("// mcp\n", encoding="utf-8")
            (home / "apps/tavern-ops/flag.txt").write_text("ok\n", encoding="utf-8")
            (home / "nora-instance.json").write_text(json.dumps({
                "schema": 1,
                "deployment": "core",
                "noraHome": str(home),
                "hermesHome": str(home),
                "installRoot": str(home),
                "port": 8000,
                "runtimeMode": "vanilla-st",
                "appRoot": str(home / "apps/sillytavern-vanilla"),
            }), encoding="utf-8")

            commit = "a" * 40
            manifest = {
                "schema": "tavern-release/v2",
                "commit": commit,
                "versions": {"tavern": "2.7.3"},
                "artifacts": {
                    "nora-mcp/dist/server.js": UPDATER.file_sha(home / "apps/nora-mcp/dist/server.js"),
                    "ops/flag.txt": UPDATER.file_sha(home / "apps/tavern-ops/flag.txt"),
                },
            }
            manifest_file = home / "tavern-updates/installed-manifest.json"
            manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
            (home / "tavern-updates/installed.json").write_text(json.dumps({
                "schema": 2,
                "version": "2.7.3",
                "commit": commit,
                "runtimeMode": "vanilla-st",
                "releaseManifestSha256": UPDATER.file_sha(manifest_file),
            }), encoding="utf-8")

            # Prior 2.0 committed transaction.json WITHOUT operationId / recoveryPlan
            (home / "tavern-updates/transaction.json").write_text(json.dumps({
                "schema": 1,
                "status": "committed",
                "version": "2.7.3",
                "runtimeMode": "vanilla-st",
                "backup": str(home / "tavern-backups/20261210-072903-2.7.3"),
            }), encoding="utf-8")

            fake_args = SimpleNamespace(
                nora_home=home,
                hermes_home=home,
                install_root=home,
                port=8000,
                operation_id="new-op-id-2222",
            )
            orig_health = UPDATER.verify_vanilla_st_health
            orig_port = UPDATER.standalone_port
            try:
                UPDATER.verify_vanilla_st_health = lambda port, timeout_seconds=3.0: {"ok": True}
                UPDATER.standalone_port = lambda _h, _r: 8000
                obs = tb.effects(fake_args, UPDATER)
                self.assertEqual(obs["effectState"], "untouched")
                self.assertEqual(obs["recoveryOutcome"], "not-required")
                self.assertEqual(obs["reason"], "vanilla_st_committed_verified")

                # Same-operation committed vanilla-st transaction -> canResume=True & verify_committed passes
                (home / "tavern-updates/transaction.json").write_text(json.dumps({
                    "schema": 1,
                    "status": "committed",
                    "version": "2.7.3",
                    "runtimeMode": "vanilla-st",
                    "backup": str(home / "tavern-backups/20261210-085500-2.7.3"),
                    "operationId": "new-op-id-2222",
                }), encoding="utf-8")
                obs_same = tb.effects(fake_args, UPDATER)
                self.assertEqual(obs_same["effectState"], "changed")
                self.assertTrue(obs_same["canResume"])

                fake_gate = SimpleNamespace(operation_id="new-op-id-2222", assert_active=lambda: None)
                orig_require = UPDATER._operation_control.require_operation
                orig_delegate = getattr(sys, "_nora_operation_delegate", None)
                try:
                    UPDATER._operation_control.require_operation = lambda: fake_gate
                    sys._nora_operation_delegate = fake_gate
                    verified = tb.verify_committed(fake_args, UPDATER)
                    self.assertTrue(verified["updateVerified"])
                    self.assertTrue(verified["operationVerified"])
                    self.assertEqual(verified["runtimeMode"], "vanilla-st")

                    # 1.x (port 8799) -> 2.0 (port 8000) sunset port transition must pass verify_committed and probe port 8000
                    probed_ports = []
                    UPDATER.verify_vanilla_st_health = lambda port, timeout_seconds=3.0: (probed_ports.append(port) or {"ok": True})
                    fake_args_1x = SimpleNamespace(
                        nora_home=home,
                        hermes_home=home,
                        install_root=home,
                        port=8799,
                        operation_id="new-op-id-2222",
                    )
                    verified_1x = tb.verify_committed(fake_args_1x, UPDATER)
                    self.assertTrue(verified_1x["updateVerified"])
                    self.assertEqual(verified_1x["port"], 8000)
                    self.assertEqual(probed_ports, [8000])
                    obs_1x = tb.effects(fake_args_1x, UPDATER)
                    self.assertEqual(obs_1x["effectState"], "changed")
                finally:
                    UPDATER._operation_control.require_operation = orig_require
                    if orig_delegate is None:
                        if hasattr(sys, "_nora_operation_delegate"):
                            delattr(sys, "_nora_operation_delegate")
                    else:
                        sys._nora_operation_delegate = orig_delegate
            finally:
                UPDATER.verify_vanilla_st_health = orig_health
                UPDATER.standalone_port = orig_port

    def test_task_backend_release_bootstrap_prefers_verified_bundled_bootstrap(self):
        tb = load_module("nora_vst_tb_bootstrap_sel", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            release = Path(tmp).resolve()
            bundled = release / "tavern-updater-bootstrap.py"
            body = b"# verified release bootstrap\n"
            bundled.write_bytes(body)
            digest = hashlib.sha256(body).hexdigest()
            (release / "release-manifest.json").write_text(
                json.dumps({"bootstrap": {"sha256": digest}}), encoding="utf-8"
            )
            args = SimpleNamespace(release_dir=release)
            self.assertEqual(tb.release_bootstrap(args, UPDATER), bundled)

            # Tampered bundled bootstrap must be rejected strictly
            bundled.write_bytes(b"# tampered\n")
            with self.assertRaisesRegex(RuntimeError, "更新器校验失败"):
                tb.release_bootstrap(args, UPDATER)

            # Without bundled bootstrap in release_dir, fall back to installed HERE/bootstrap.py
            bundled.unlink()
            self.assertEqual(tb.release_bootstrap(args, UPDATER), tb.HERE / "bootstrap.py")

    def test_legacy_1x_updater_without_vanilla_archive_fails_fast_with_bootstrap_hint(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            installer_sh = home / "apps/tavern-ops/updater/install.sh"
            installer_sh.parent.mkdir(parents=True, exist_ok=True)
            installer_sh.write_text("#!/bin/sh\n", encoding="utf-8")
            orig_config = (home / "config.yaml").read_text(encoding="utf-8")
            release = base / "release"
            manifest, manifest_sha = build_release_bundle(
                release,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
            )
            # Simulate 1.x task_backend plan-update omitting the vanillaSt archive
            (release / manifest["vanillaSt"]["archive"]).unlink()
            with mock.patch.dict(os.environ, {}, clear=False), mock.patch.object(UPDATER, "log"):
                with self.assertRaises(RuntimeError) as ctx:
                    UPDATER.install(SimpleNamespace(
                        home=home,
                        install_root=home,
                        managed_home=None,
                        release_dir=release,
                        manifest_sha256=manifest_sha,
                        allow_candidate=True,
                    ))
            self.assertEqual(getattr(ctx.exception, "code", None), "LEGACY_UPDATER_BOOTSTRAP_REQUIRED")
            self.assertIn(f'sh "{installer_sh}" --apply --confirm', str(ctx.exception))
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            self.assertEqual((home / "config.yaml").read_text(encoding="utf-8"), orig_config)

    def test_legacy_1x_updater_auto_fetches_missing_vanilla_archive_for_published_release(self):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            legacy_before = tree_hashes(fx["legacy_native"])
            release = base / "release"
            manifest, manifest_sha = build_release_bundle(
                release,
                version="3.0.0-beta.13",
                candidate=False,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
            )
            archive_name = manifest["vanillaSt"]["archive"]
            saved_archive = base / "mirror" / archive_name
            saved_archive.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(release / archive_name), str(saved_archive))
            self.assertFalse((release / archive_name).exists())

            download_calls = []

            class FakeBootstrap:
                REPO = "LoveMaker-art/noras-tavern"

                @staticmethod
                def publication_tag(m):
                    return "v" + m["versions"]["tavern"]

                @staticmethod
                def download(url, target, *, expected_sha256=None, expected_size=None):
                    download_calls.append((url, Path(target), expected_sha256, expected_size))
                    shutil.copy2(saved_archive, target)

                @staticmethod
                def select_release(_tag):
                    raise AssertionError("direct canonical download should succeed without hitting GitHub API")

            fake_service = FakeService()

            def fake_liveware(*, action: str, **_kw):
                if action == "unregister_legacy":
                    return {"ok": True, "unregistered": ["Tavern", "Story Profile"], "snapshot": []}
                if action == "register_vanilla":
                    return {"ok": True, "status": "updated", "mode": "vanilla-st", "entry": {"name": "SillyTavern"}}
                return {"ok": True, "status": "updated"}

            mig_mod = load_module("test_real_vanilla_mig_autofetch", "ops/updater/vanilla_st_migration.py")
            orig_migrate = mig_mod.migrate_to_vanilla_st

            def run_migration(**kwargs):
                kwargs.pop("ops_root", None)
                kwargs.setdefault("service_manager", fake_service)
                kwargs.setdefault("port_check_fn", lambda _p: True)
                kwargs.setdefault("health_check_fn", lambda _p, **_k: {"ok": True, "version": "1.20.1", "csrf": True})
                kwargs.setdefault("liveware_fn", fake_liveware)
                return orig_migrate(**kwargs)

            stdout = io.StringIO()
            stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
            stack.enter_context(mock.patch.object(UPDATER, "_load_bootstrap_module", return_value=FakeBootstrap))
            stack.enter_context(mock.patch.object(UPDATER, "run_vanilla_st_migration", side_effect=run_migration))
            stack.enter_context(mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}))
            stack.enter_context(mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "restarted", "previousPid": 4242}))
            stack.enter_context(mock.patch.object(UPDATER, "log"))
            stack.enter_context(mock.patch("sys.stdout", stdout))

            UPDATER.install(SimpleNamespace(
                home=home,
                install_root=home,
                managed_home=None,
                release_dir=release,
                manifest_sha256=manifest_sha,
                allow_candidate=False,
            ))

            self.assertEqual(len(download_calls), 1)
            dl_url, _dl_target, dl_sha, dl_size = download_calls[0]
            self.assertEqual(dl_url, f"https://github.com/LoveMaker-art/noras-tavern/releases/download/v3.0.0-beta.13/{archive_name}")
            self.assertEqual(dl_sha, manifest["vanillaSt"]["sha256"])
            self.assertEqual(dl_size, manifest["vanillaSt"]["size"])
            # Must not mutate caller-owned release_dir
            self.assertFalse((release / archive_name).exists())
            output = json.loads(stdout.getvalue())
            self.assertEqual(output["status"], "installed")
            self.assertEqual(output["runtimeMode"], "vanilla-st")
            self.assertEqual(output["gatewayReload"], {"status": "restarted", "previousPid": 4242})
            self.assertIn("已自动重启", output["next"])
            self.assertEqual(tree_hashes(fx["legacy_native"]), legacy_before)
            self.assertTrue(BUNDLE.vanilla_st_matches(home, manifest))

    def test_legacy_1x_updater_auto_fetch_network_failure_falls_back_to_bootstrap_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            orig_config = (home / "config.yaml").read_text(encoding="utf-8")
            release = base / "release"
            manifest, manifest_sha = build_release_bundle(
                release,
                version="3.0.0-beta.13",
                candidate=False,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
            )
            (release / manifest["vanillaSt"]["archive"]).unlink()

            class BrokenBootstrap:
                REPO = "LoveMaker-art/noras-tavern"

                @staticmethod
                def publication_tag(m):
                    return "v" + m["versions"]["tavern"]

                @staticmethod
                def download(*_a, **_kw):
                    raise OSError("network offline")

                @staticmethod
                def select_release(_tag):
                    raise OSError("api offline")

            with (
                mock.patch.dict(os.environ, {}, clear=False),
                mock.patch.object(UPDATER, "_load_bootstrap_module", return_value=BrokenBootstrap),
                mock.patch.object(UPDATER, "log"),
            ):
                with self.assertRaises(RuntimeError) as ctx:
                    UPDATER.install(SimpleNamespace(
                        home=home,
                        install_root=home,
                        managed_home=None,
                        release_dir=release,
                        manifest_sha256=manifest_sha,
                        allow_candidate=False,
                    ))
            self.assertEqual(getattr(ctx.exception, "code", None), "LEGACY_UPDATER_BOOTSTRAP_REQUIRED")
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            self.assertEqual((home / "config.yaml").read_text(encoding="utf-8"), orig_config)

    def test_legacy_v273_operation_cli_without_vanilla_archive_blocks_before_mutating(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_legacy_1x_instance(base)
            home = fx["home"]
            orig_config = (home / "config.yaml").read_text(encoding="utf-8")
            release = base / "release"
            manifest, manifest_sha = build_release_bundle(
                release,
                version="3.0.0-beta.14",
                candidate=False,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
            )
            (release / manifest["vanillaSt"]["archive"]).unlink()

            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-legacy-273"}, clear=False),
                mock.patch.object(UPDATER, "_load_bootstrap_module") as mock_loader,
                mock.patch.object(UPDATER, "log"),
            ):
                with self.assertRaises(RuntimeError) as ctx:
                    UPDATER.install(SimpleNamespace(
                        home=home,
                        install_root=home,
                        managed_home=None,
                        release_dir=release,
                        manifest_sha256=manifest_sha,
                        allow_candidate=False,
                    ))
                mock_loader.assert_not_called()
            self.assertEqual(getattr(ctx.exception, "code", None), "LEGACY_UPDATER_BOOTSTRAP_REQUIRED")
            self.assertNotIn("自动补拉失败", str(ctx.exception))
            self.assertFalse((home / "apps/sillytavern-vanilla").exists())
            self.assertEqual((home / "config.yaml").read_text(encoding="utf-8"), orig_config)

    def test_restart_hermes_gateway_if_safe_restarts_detached_and_skips_same_pgrp(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            sup_bin = base / "supervisord"
            sup_conf = base / "supervisord.conf"
            sup_bin.write_text("#!/bin/sh\n", encoding="utf-8")
            sup_conf.write_text("[supervisord]\n", encoding="utf-8")

            calls = []
            kill_calls = []

            def fake_run(cmd, **_kw):
                calls.append(cmd)
                return SimpleNamespace(returncode=0, stdout="hermes-agent  Running  pid 99999, uptime 1:00:00\n", stderr="")

            def fake_kill(pid, sig):
                kill_calls.append((pid, sig))

            # Detached worker (different process group) -> sends SIGUSR1 graceful drain (never supervisord ctl restart)
            with (
                mock.patch.object(UPDATER.subprocess, "run", side_effect=fake_run),
                mock.patch.object(UPDATER.os, "getpgrp", return_value=11111),
                mock.patch.object(UPDATER.os, "getpgid", return_value=99999),
                mock.patch.object(UPDATER.os, "kill", side_effect=fake_kill),
            ):
                res = UPDATER.restart_hermes_gateway_if_safe(
                    base, supervisord_bin=sup_bin, supervisord_conf=sup_conf
                )
            self.assertEqual(res, {"status": "signaled", "signal": "SIGUSR1", "previousPid": 99999})
            self.assertEqual(len(calls), 1)
            self.assertIn("status", calls[0])
            self.assertEqual(kill_calls, [(99999, UPDATER.signal.SIGUSR1)])

            # Same process group -> MUST NOT self-kill
            calls.clear()
            kill_calls.clear()
            with (
                mock.patch.object(UPDATER.subprocess, "run", side_effect=fake_run),
                mock.patch.object(UPDATER.os, "getpgrp", return_value=99999),
                mock.patch.object(UPDATER.os, "getpgid", return_value=99999),
                mock.patch.object(UPDATER.os, "kill", side_effect=fake_kill),
            ):
                res_same = UPDATER.restart_hermes_gateway_if_safe(
                    base, supervisord_bin=sup_bin, supervisord_conf=sup_conf
                )
            self.assertEqual(res_same["status"], "skipped")
            self.assertEqual(res_same["reason"], "same-process-group")
            self.assertEqual(len(calls), 1)
            self.assertEqual(kill_calls, [])

            # ProcessLookupError -> skipped/not-running
            with (
                mock.patch.object(UPDATER.subprocess, "run", side_effect=fake_run),
                mock.patch.object(UPDATER.os, "getpgrp", return_value=11111),
                mock.patch.object(UPDATER.os, "getpgid", return_value=99999),
                mock.patch.object(UPDATER.os, "kill", side_effect=ProcessLookupError("no such process")),
            ):
                res_gone = UPDATER.restart_hermes_gateway_if_safe(
                    base, supervisord_bin=sup_bin, supervisord_conf=sup_conf
                )
            self.assertEqual(res_gone, {"status": "skipped", "reason": "not-running"})

            # Non-ProcessLookupError exception -> non-fatal failed status (never raises)
            with (
                mock.patch.object(UPDATER.subprocess, "run", side_effect=fake_run),
                mock.patch.object(UPDATER.os, "getpgrp", return_value=11111),
                mock.patch.object(UPDATER.os, "getpgid", return_value=99999),
                mock.patch.object(UPDATER.os, "kill", side_effect=PermissionError("permission denied")),
            ):
                res_fail = UPDATER.restart_hermes_gateway_if_safe(
                    base, supervisord_bin=sup_bin, supervisord_conf=sup_conf
                )
            self.assertEqual(res_fail["status"], "failed")
            self.assertIn("permission denied", res_fail["error"])


class VanillaStStateMachineTests(unittest.TestCase):
    """US-003: 3.0 vanilla-st schema:2 state machine, schema:1/2 compatibility, and recover_vanilla_st."""

    def setUp(self):
        env_patcher = mock.patch.dict(os.environ, {}, clear=False)
        env_patcher.start()
        self.addCleanup(env_patcher.stop)
        for key in ("HERMES_HOME", "NORA_HERMES_HOME", "TAVERN_DATA_ROOT", "TAVERN_STATE_DIR", "NORA_OPERATION_ID"):
            os.environ.pop(key, None)

    def _seed_vanilla_20_instance(self, base: Path, *, version: str = "3.0.0-beta.16", commit: str = "a" * 40) -> dict:
        home = base / "opt/data"
        (home / "skills/system/nora-updater").mkdir(parents=True)
        (home / "skills/system/nora-updater/SKILL.md").write_text("# v3 skill\n", encoding="utf-8")
        (home / "tavern-state/vanilla-st/default-user").mkdir(parents=True)
        (home / "tavern-state/vanilla-st-runtime").mkdir(parents=True)
        (home / "tavern-updates").mkdir(parents=True)
        (home / "apps/tavern-ops").mkdir(parents=True)
        (home / "apps/tavern-ops/marker.txt").write_text("# ops-v1\n", encoding="utf-8")
        (home / "apps/tavern-ops/skills/system/nora-updater").mkdir(parents=True)
        (home / "apps/tavern-ops/skills/system/nora-updater/SKILL.md").write_text("# v3 skill\n", encoding="utf-8")
        (home / "apps/nora-mcp/dist").mkdir(parents=True)
        (home / "apps/nora-mcp/dist/server.js").write_text("// mcp-v1\n", encoding="utf-8")
        (home / "apps/nora-mcp/package.json").write_text(json.dumps({"name": "nora-mcp", "version": "1.0.0", "dependencies": {}}), encoding="utf-8")
        (home / "apps/nora-mcp/npm-shrinkwrap.json").write_text(json.dumps({"name": "nora-mcp", "lockfileVersion": 3, "packages": {}}), encoding="utf-8")
        (home / "apps/nora-mcp/node_modules").mkdir(parents=True)
        (home / "apps/nora-mcp/node_modules/.package-lock.json").write_text("{}\n", encoding="utf-8")

        vst_rel = base / "seed-vst-rel"
        vst_desc = build_vanilla_st_archive(vst_rel, bundle_node_modules=True)
        vst_root = home / "apps/sillytavern-vanilla"
        BUNDLE.extract_vanilla_st(vst_rel, vst_root, {"vanillaSt": vst_desc})
        BUNDLE.write_vanilla_st_receipt(vst_root, {"vanillaSt": vst_desc})

        (home / "AGENTS.md").write_text("# Old AGENTS\n", encoding="utf-8")
        (home / "config.yaml").write_text(yaml.safe_dump({
            "nora_tavern": {
                "installRoot": str(home),
                "stateRoot": str(home / "tavern-state"),
                "appRoot": str(vst_root),
                "port": 8000,
                "runtimeMode": "vanilla-st",
            },
            "mcp_servers": {
                "nora": {
                    "command": "node",
                    "args": [str(home / "apps/nora-mcp/dist/server.js")],
                    "env": {
                        "NORA_MCP_BASE_URL": "http://127.0.0.1:8000",
                        "NORA_MCP_RUNTIME_MODE": "vanilla-st",
                        "NORA_MCP_HERMES_HOME": str(home),
                    },
                }
            },
        }), encoding="utf-8")
        (home / "nora-instance.json").write_text(json.dumps({
            "schema": 1,
            "deployment": "core",
            "noraHome": str(home),
            "hermesHome": str(home),
            "installRoot": str(home),
            "port": 8000,
            "runtimeMode": "vanilla-st",
            "appRoot": str(vst_root),
        }), encoding="utf-8")

        manifest = {
            "schema": "tavern-release/v2",
            "commit": commit,
            "versions": {"tavern": version},
            "vanillaSt": vst_desc,
            "artifacts": {
                "ops/marker.txt": UPDATER.file_sha(home / "apps/tavern-ops/marker.txt"),
                "ops/skills/system/nora-updater/SKILL.md": UPDATER.file_sha(home / "skills/system/nora-updater/SKILL.md"),
                "nora-mcp/dist/server.js": UPDATER.file_sha(home / "apps/nora-mcp/dist/server.js"),
            },
        }
        manifest_file = home / "tavern-updates/installed-manifest.json"
        manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
        receipt = {
            "schema": 2,
            "version": version,
            "commit": commit,
            "runtimeMode": "vanilla-st",
            "vanillaSt": vst_desc,
            "releaseManifestSha256": UPDATER.file_sha(manifest_file),
        }
        (home / "tavern-updates/installed.json").write_text(json.dumps(receipt), encoding="utf-8")
        return {"home": home, "manifest": manifest, "vst_desc": vst_desc}

    def test_effects_closes_all_six_vanilla_st_states_without_falling_into_legacy_recovery(self):
        tb = load_module("nora_vst_tb_sm_all6", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base)
            home = fx["home"]
            tx_file = home / "tavern-updates/transaction.json"

            def make_backup(name: str, status: str) -> Path:
                b = home / "tavern-backups" / name
                b.mkdir(parents=True, exist_ok=True)
                UPDATER.record_backup(home, b, status)
                return b

            fake_args_new = SimpleNamespace(
                nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-new-2222"
            )
            fake_args_same = SimpleNamespace(
                nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-old-1111"
            )

            with (
                mock.patch.object(UPDATER, "recovery_module", side_effect=AssertionError("must never fall into legacy recovery.py")),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                # 1. restored (schema:1 & schema:2) -> new op admitted, same op restored-and-verified
                for schema in (1, 2):
                    b = make_backup(f"b-restored-s{schema}", "restored")
                    tx = {
                        "schema": schema,
                        "runtimeMode": "vanilla-st",
                        "status": "restored",
                        "version": "3.0.0-beta.17",
                        "backup": str(b),
                        "operationId": "op-old-1111",
                    }
                    if schema == 2:
                        tx.update({"phase": "restored", "beforeVersion": "3.0.0-beta.16", "recovery": "restored"})
                    tx_file.write_text(json.dumps(tx), encoding="utf-8")
                    obs_new = tb.effects(fake_args_new, UPDATER)
                    self.assertEqual(obs_new["effectState"], "untouched", (schema, obs_new))
                    self.assertEqual(obs_new["recoveryOutcome"], "not-required", (schema, obs_new))
                    self.assertFalse(obs_new["canRecover"])
                    obs_same = tb.effects(fake_args_same, UPDATER)
                    self.assertEqual(obs_same["effectState"], "restored", (schema, obs_same))
                    self.assertEqual(obs_same["recoveryOutcome"], "restored-and-verified", (schema, obs_same))

                # 2. restored with files-restored-start-failed -> canRecover=True
                b_sf = make_backup("b-start-failed", "restored")
                tx_file.write_text(json.dumps({
                    "schema": 2, "runtimeMode": "vanilla-st", "status": "restored", "phase": "restored",
                    "beforeVersion": "3.0.0-beta.16", "version": "3.0.0-beta.17", "backup": str(b_sf),
                    "recovery": "files-restored-start-failed: supervisor timeout", "operationId": "op-old-1111",
                }), encoding="utf-8")
                obs_sf = tb.effects(fake_args_new, UPDATER)
                self.assertEqual(obs_sf["effectState"], "restored", obs_sf)
                self.assertEqual(obs_sf["recoveryOutcome"], "files-restored-start-failed", obs_sf)
                self.assertTrue(obs_sf["canRecover"], obs_sf)

                # 3. prepared (empty trees/) -> untouched / not-required
                b_prep_empty = make_backup("b-prep-empty", "prepared")
                tx_file.write_text(json.dumps({
                    "schema": 2, "runtimeMode": "vanilla-st", "status": "prepared", "phase": "prepared",
                    "beforeVersion": "3.0.0-beta.16", "version": "3.0.0-beta.17", "backup": str(b_prep_empty),
                    "appliedSwaps": [], "operationId": "op-old-1111",
                }), encoding="utf-8")
                obs_pe = tb.effects(fake_args_new, UPDATER)
                self.assertEqual(obs_pe["effectState"], "untouched", obs_pe)
                self.assertEqual(obs_pe["recoveryOutcome"], "not-required", obs_pe)

                # 4. schema:1 prepared with non-empty backup/trees/ -> fail-closed unknown with backup path
                b_prep_dirty = make_backup("b-prep-dirty", "prepared")
                (b_prep_dirty / "trees/ops").mkdir(parents=True)
                (b_prep_dirty / "trees/ops/marker.txt").write_text("old", encoding="utf-8")
                tx_file.write_text(json.dumps({
                    "schema": 1, "runtimeMode": "vanilla-st", "status": "prepared",
                    "version": "3.0.0-beta.17", "backup": str(b_prep_dirty), "operationId": "op-old-1111",
                }), encoding="utf-8")
                obs_pd = tb.effects(fake_args_new, UPDATER)
                self.assertEqual(obs_pd["effectState"], "unknown", obs_pd)
                self.assertEqual(obs_pd["recoveryOutcome"], "recovery-required", obs_pd)
                self.assertFalse(obs_pd["canRecover"])
                self.assertIn(str(b_prep_dirty), obs_pd["reason"])

                # 5. schema:2 applying (killed mid-swap) -> changed / recovery-required / canRecover=True
                b_app = make_backup("b-applying", "prepared")
                tx_file.write_text(json.dumps({
                    "schema": 2, "runtimeMode": "vanilla-st", "status": "applying", "phase": "swapping",
                    "beforeVersion": "3.0.0-beta.16", "version": "3.0.0-beta.17", "backup": str(b_app),
                    "appliedSwaps": [{"name": "ops", "namespace": "install", "relative": "apps/tavern-ops", "hadOriginal": True}],
                    "operationId": "op-old-1111",
                }), encoding="utf-8")
                obs_app = tb.effects(fake_args_new, UPDATER)
                self.assertEqual(obs_app["effectState"], "changed", obs_app)
                self.assertEqual(obs_app["recoveryOutcome"], "recovery-required", obs_app)
                self.assertTrue(obs_app["canRecover"])
                self.assertEqual(obs_app["reason"], "vanilla_st_interrupted")

                # 6. recovery-failed -> fail-closed unknown / canRecover=False
                b_rf = make_backup("b-rec-failed", "recovery-failed")
                tx_file.write_text(json.dumps({
                    "schema": 2, "runtimeMode": "vanilla-st", "status": "recovery-failed", "phase": "restoring",
                    "version": "3.0.0-beta.17", "backup": str(b_rf), "error": "disk full", "operationId": "op-old-1111",
                }), encoding="utf-8")
                obs_rf = tb.effects(fake_args_new, UPDATER)
                self.assertEqual(obs_rf["effectState"], "unknown", obs_rf)
                self.assertEqual(obs_rf["recoveryOutcome"], "recovery-required", obs_rf)
                self.assertFalse(obs_rf["canRecover"])
                self.assertIn(str(b_rf), obs_rf["reason"])

    def test_failed_health_rollback_allows_immediate_retry_and_writes_schema_2(self):
        tb = load_module("nora_vst_tb_sm_retry", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base)
            home = fx["home"]
            release = base / "release-beta17"
            manifest, manifest_sha = build_release_bundle(
                release,
                version="3.0.0-beta.17",
                commit="c" * 40,
                candidate=True,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
                ops_marker=b"# ops-v2-beta17\n",
            )
            fake_service = FakeService(conf_path=base / "sillytavern-vanilla.conf")

            # First attempt fails health check -> auto rollback sets status=restored (schema:2)
            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-attempt-1"}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": False, "error": "timeout"}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "skipped"}),
                mock.patch.object(UPDATER, "log"),
            ):
                with self.assertRaisesRegex(RuntimeError, "recovery=restored"):
                    UPDATER.install(SimpleNamespace(
                        home=home, install_root=home, managed_home=None,
                        release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                    ))

            tx1 = json.loads((home / "tavern-updates/transaction.json").read_text(encoding="utf-8"))
            self.assertEqual(tx1["schema"], 2)
            self.assertEqual(tx1["runtimeMode"], "vanilla-st")
            self.assertEqual(tx1["status"], "restored")
            self.assertEqual(tx1["beforeVersion"], "3.0.0-beta.16")
            self.assertEqual(tx1["beforeCommit"], "a" * 40)
            self.assertEqual(tx1["beforeRuntimeMode"], "vanilla-st")
            self.assertEqual(tx1["targetCommit"], "c" * 40)
            self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), "# ops-v1\n")

            # effects() for a brand-new operation MUST admit immediately!
            new_args = SimpleNamespace(
                nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-attempt-2"
            )
            with (
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                obs = tb.effects(new_args, UPDATER)
            self.assertEqual(obs["effectState"], "untouched", obs)
            self.assertEqual(obs["recoveryOutcome"], "not-required", obs)

            # Second attempt succeeds!
            stdout = io.StringIO()
            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-attempt-2"}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "skipped"}),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", stdout),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                ))
            tx2 = json.loads((home / "tavern-updates/transaction.json").read_text(encoding="utf-8"))
            self.assertEqual(tx2["schema"], 2)
            self.assertEqual(tx2["status"], "committed")
            self.assertEqual(tx2["phase"], "committed")
            self.assertEqual(tx2["operationId"], "op-attempt-2")
            self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), "# ops-v2-beta17\n")

    def test_recover_vanilla_st_restores_interrupted_applying_transaction_and_unlocks_next_upgrade(self):
        tb = load_module("nora_vst_tb_sm_recover", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base)
            home = fx["home"]
            fake_service = FakeService(conf_path=base / "sillytavern-vanilla.conf")

            # Simulate a process killed mid-swap after swapping apps/tavern-ops and modifying config.yaml
            backup = home / "tavern-backups/20261218-3.0.0-beta.17-deadbeef"
            backup.mkdir(parents=True)
            UPDATER.record_backup(home, backup, "prepared")
            UPDATER.copy_host_backup(home, home, backup, fake_service.snapshot())
            UPDATER.snapshot_agents(home, backup / "agents-rollback")
            saved_ops = backup / "trees/ops"
            saved_ops.parent.mkdir(parents=True, exist_ok=True)
            os.replace(home / "apps/tavern-ops", saved_ops)
            (home / "apps/tavern-ops").mkdir(parents=True)
            (home / "apps/tavern-ops/marker.txt").write_text("# corrupted new ops\n", encoding="utf-8")
            (home / "AGENTS.md").write_text("# corrupted new agents\n", encoding="utf-8")

            tx_file = home / "tavern-updates/transaction.json"
            tx_file.write_text(json.dumps({
                "schema": 2,
                "runtimeMode": "vanilla-st",
                "status": "applying",
                "phase": "swapping",
                "isSunsetMigration": False,
                "beforeVersion": "3.0.0-beta.16",
                "beforeCommit": "a" * 40,
                "beforeRuntimeMode": "vanilla-st",
                "beforeRunning": True,
                "runtimeChanged": True,
                "version": "3.0.0-beta.17",
                "targetCommit": "c" * 40,
                "backup": str(backup),
                "operationId": "op-killed-1111",
                "appliedSwaps": [
                    {"name": "ops", "namespace": "install", "relative": "apps/tavern-ops", "hadOriginal": True},
                ],
            }), encoding="utf-8")

            # effects reports interrupted & recoverable
            args_same = SimpleNamespace(
                nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-killed-1111"
            )
            obs_before = tb.effects(args_same, UPDATER)
            self.assertEqual(obs_before["effectState"], "changed")
            self.assertTrue(obs_before["canRecover"])
            self.assertEqual(obs_before["reason"], "vanilla_st_interrupted")

            # recover_standalone routes to recover_vanilla_st and restores everything cleanly
            with (
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1"}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                rec = UPDATER.recover_standalone(home, home)
                self.assertEqual(rec["status"], "restored")
                self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), "# ops-v1\n")
                self.assertEqual((home / "AGENTS.md").read_text(encoding="utf-8"), "# Old AGENTS\n")
                self.assertIn("stop", fake_service.events)
                self.assertIn("restore", fake_service.events)
                self.assertIn("start", fake_service.events)

                obs_after_same = tb.effects(args_same, UPDATER)
                self.assertEqual(obs_after_same["effectState"], "restored", obs_after_same)
                self.assertEqual(obs_after_same["recoveryOutcome"], "restored-and-verified", obs_after_same)

                args_next = SimpleNamespace(
                    nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-next-2222"
                )
                obs_after_next = tb.effects(args_next, UPDATER)
                self.assertEqual(obs_after_next["effectState"], "untouched", obs_after_next)
                self.assertEqual(obs_after_next["recoveryOutcome"], "not-required", obs_after_next)

    def test_recover_vanilla_st_retries_files_restored_start_failed_and_install_handles_prepared_and_recovery_failed(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base)
            home = fx["home"]
            fake_service = FakeService(conf_path=base / "sillytavern-vanilla.conf")
            backup = home / "tavern-backups/20261218-3.0.0-beta.17-cafebabe"
            backup.mkdir(parents=True)
            UPDATER.record_backup(home, backup, "restored")
            UPDATER.copy_host_backup(home, home, backup, fake_service.snapshot())

            tx_file = home / "tavern-updates/transaction.json"
            tx_file.write_text(json.dumps({
                "schema": 2, "runtimeMode": "vanilla-st", "status": "restored", "phase": "restored",
                "beforeVersion": "3.0.0-beta.16", "beforeRuntimeMode": "vanilla-st", "beforeRunning": True,
                "version": "3.0.0-beta.17", "backup": str(backup),
                "recovery": "files-restored-start-failed: initial supervisor error",
                "operationId": "op-sf-1111", "appliedSwaps": [],
            }), encoding="utf-8")

            with (
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1"}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                res = UPDATER.recover_standalone(home, home)
            self.assertEqual(res["status"], "restored")
            tx_after = json.loads(tx_file.read_text(encoding="utf-8"))
            self.assertEqual(tx_after["recovery"], "restored")
            self.assertIn("start", fake_service.events)

            # recovery-failed MUST block install() and keep backup path in error
            b_rf = home / "tavern-backups/20261218-3.0.0-beta.17-fail0001"
            b_rf.mkdir(parents=True)
            UPDATER.record_backup(home, b_rf, "recovery-failed")
            tx_file.write_text(json.dumps({
                "schema": 2, "runtimeMode": "vanilla-st", "status": "recovery-failed", "phase": "restoring",
                "version": "3.0.0-beta.17", "backup": str(b_rf), "error": "disk error",
            }), encoding="utf-8")
            release = base / "rel-dummy"
            manifest, manifest_sha = build_release_bundle(release, version="3.0.0-beta.17", include_vanilla_st=True,
                                                          vanilla_st_kwargs={"bundle_node_modules": True})
            with self.assertRaisesRegex(RuntimeError, "禁止覆盖恢复现场"):
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                ))

            # prepared (empty trees/) is archived to transaction-retired.json before next install
            b_prep = home / "tavern-backups/20261218-3.0.0-beta.17-prep0001"
            b_prep.mkdir(parents=True)
            UPDATER.record_backup(home, b_prep, "prepared")
            prep_tx = {
                "schema": 2, "runtimeMode": "vanilla-st", "status": "prepared", "phase": "prepared",
                "version": "3.0.0-beta.17", "backup": str(b_prep), "appliedSwaps": [],
            }
            tx_file.write_text(json.dumps(prep_tx), encoding="utf-8")
            with mock.patch.object(UPDATER, "_install_vanilla_st") as install_v3:
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                ))
            install_v3.assert_called_once()
            retired_file = b_prep / "transaction-retired.json"
            self.assertTrue(retired_file.is_file())
            self.assertEqual(json.loads(retired_file.read_text(encoding="utf-8")), prep_tx)

    def test_us004_plugin_and_soul_only_updates_trigger_gateway_reload(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base)
            home = fx["home"]
            release = base / "release-plugin"
            manifest, manifest_sha = build_release_bundle(
                release,
                version="3.0.0-beta.17",
                commit="d" * 40,
                candidate=True,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
                ops_marker=b"# ops-v1\n",
                mcp_marker=b"// mcp-v1\n",
                agents_content=b"# Old AGENTS\n",
                skill_content=b"# v3 skill\n",
            )
            # Make ops, nora-mcp, skills, AGENTS, config all unchanged — only plugin-nora-st-wiki changes!
            # First run a baseline install so everything matches the bundle.
            fake_service = FakeService(conf_path=base / "sillytavern-vanilla.conf")
            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-base-1"}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "restarted", "previousPid": 1}),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", io.StringIO()),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                ))

            # Now mutate only the installed plugin-nora-st-wiki so the next run ONLY swaps plugin-nora-st-wiki.
            wiki_init = home / "plugins/nora-st-wiki/__init__.py"
            self.assertTrue(wiki_init.is_file())
            wiki_init.write_text("# older plugin\n", encoding="utf-8")

            reload_calls = []
            stdout = io.StringIO()
            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-plugin-only"}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "unchanged"}),
                mock.patch.object(
                    UPDATER,
                    "restart_hermes_gateway_if_safe",
                    side_effect=lambda *a, **kw: (reload_calls.append(True) or {"status": "signaled", "signal": "SIGUSR1", "previousPid": 2}),
                ),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", stdout),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                ))
            output = json.loads(stdout.getvalue())
            self.assertEqual(output["status"], "installed")
            self.assertEqual(len(reload_calls), 1, f"plugin-only update must trigger gateway reload: {output}")
            self.assertEqual(output["gatewayReload"], {"status": "signaled", "signal": "SIGUSR1", "previousPid": 2})
            self.assertNotIn("/restart", output["next"])
            usage_after = json.loads((home / "skills/.usage.json").read_text(encoding="utf-8"))
            for official in ("tavern", "nora-cardforge", "nora-model-config", "nora-updater"):
                self.assertIs(usage_after[official]["locked"], True)

    def test_us004_pure_version_bump_commits_receipt_and_passes_verify_committed(self):
        tb = load_module("nora_vst_tb_us004_bump", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base)
            home = fx["home"]
            rel1 = base / "release-b17"
            m1, sha1 = build_release_bundle(
                rel1, version="3.0.0-beta.17", commit="c" * 40, candidate=True,
                include_vanilla_st=True, vanilla_st_kwargs={"bundle_node_modules": True},
            )
            fake_service = FakeService(conf_path=base / "sillytavern-vanilla.conf")
            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-b17"}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "skipped"}),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", io.StringIO()),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=rel1, manifest_sha256=sha1, allow_candidate=True,
                ))

            # Pure version + commit bump release with 100% identical file bytes!
            rel2 = base / "release-b18"
            m2, sha2 = build_release_bundle(
                rel2, version="3.0.0-beta.18", commit="e" * 40, candidate=True,
                include_vanilla_st=True, vanilla_st_kwargs={"bundle_node_modules": True},
            )
            stdout = io.StringIO()
            with (
                mock.patch.dict(os.environ, {"NORA_OPERATION_ID": "op-b18-bump"}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "unchanged"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "not-required"}),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", stdout),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home, install_root=home, managed_home=None,
                    release_dir=rel2, manifest_sha256=sha2, allow_candidate=True,
                ))
            output = json.loads(stdout.getvalue())
            self.assertEqual(output["status"], "installed", output)
            installed = json.loads((home / "tavern-updates/installed.json").read_text(encoding="utf-8"))
            self.assertEqual(installed["version"], "3.0.0-beta.18")
            self.assertEqual(installed["commit"], "e" * 40)
            tx = json.loads((home / "tavern-updates/transaction.json").read_text(encoding="utf-8"))
            self.assertEqual(tx["operationId"], "op-b18-bump")
            self.assertEqual(tx["status"], "committed")

            # verify_committed passes for the bump operation!
            fake_gate = SimpleNamespace(operation_id="op-b18-bump", assert_active=lambda: None)
            args_b18 = SimpleNamespace(
                nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-b18-bump"
            )
            with (
                mock.patch.object(UPDATER._operation_control, "require_operation", return_value=fake_gate),
                mock.patch.object(sys, "_nora_operation_delegate", fake_gate, create=True),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1"}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                verified = tb.verify_committed(args_b18, UPDATER)
            self.assertTrue(verified["updateVerified"])
            self.assertEqual(verified["version"], "3.0.0-beta.18")

    def test_us004_verify_committed_respects_action_and_uses_10s_health_timeout(self):
        tb = load_module("nora_vst_tb_us004_verify", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            fx = self._seed_vanilla_20_instance(base, version="3.0.0-beta.17", commit="c" * 40)
            home = fx["home"]
            tx_file = home / "tavern-updates/transaction.json"
            fake_gate = SimpleNamespace(operation_id="op-mcp-only", assert_active=lambda: None)
            args = SimpleNamespace(
                nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-mcp-only"
            )

            # Case 1: runtimeChanged=False, beforeRunning=False, isSunsetMigration=False -> ST stopped is OK!
            tx_file.write_text(json.dumps({
                "schema": 2, "runtimeMode": "vanilla-st", "status": "committed", "phase": "committed",
                "isSunsetMigration": False, "runtimeChanged": False, "beforeRunning": False,
                "version": "3.0.0-beta.17", "backup": str(home / "tavern-backups/b1"), "operationId": "op-mcp-only",
            }), encoding="utf-8")
            seen_timeouts = []
            with (
                mock.patch.object(UPDATER._operation_control, "require_operation", return_value=fake_gate),
                mock.patch.object(sys, "_nora_operation_delegate", fake_gate, create=True),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", side_effect=lambda _p, timeout_seconds=3.0: (seen_timeouts.append(timeout_seconds) or {"ok": False})),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                verified = tb.verify_committed(args, UPDATER)
            self.assertTrue(verified["updateVerified"])
            self.assertFalse(verified["running"])
            self.assertEqual(seen_timeouts, [10.0])

            # Case 2: runtimeChanged=True -> ST stopped MUST still fail verification!
            tx_file.write_text(json.dumps({
                "schema": 2, "runtimeMode": "vanilla-st", "status": "committed", "phase": "committed",
                "isSunsetMigration": False, "runtimeChanged": True, "beforeRunning": False,
                "version": "3.0.0-beta.17", "backup": str(home / "tavern-backups/b2"), "operationId": "op-mcp-only",
            }), encoding="utf-8")
            with (
                mock.patch.object(UPDATER._operation_control, "require_operation", return_value=fake_gate),
                mock.patch.object(sys, "_nora_operation_delegate", fake_gate, create=True),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": False}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                with self.assertRaisesRegex(RuntimeError, "尚未通过验收"):
                    tb.verify_committed(args, UPDATER)

    def test_us005_sunset_post_migration_exception_rolls_back_services_liveware_and_files(self):
        mig_mod = load_module("test_us005_mig_mod", "ops/updater/vanilla_st_migration.py")
        orig_migrate = mig_mod.migrate_to_vanilla_st

        for legacy_healthy_on_rb in (True, False):
            with self.subTest(legacy_healthy_on_rb=legacy_healthy_on_rb), tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
                base = Path(tmp).resolve()
                fx = UpdateVanillaStLifecycleTests()._seed_legacy_1x_instance(base)
                home = fx["home"]
                orig_config = (home / "config.yaml").read_text(encoding="utf-8")
                orig_instance = (home / "nora-instance.json").read_text(encoding="utf-8")
                orig_ops = (home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8")
                release = base / "release-v3"
                manifest, manifest_sha = build_release_bundle(
                    release, version="3.0.0-beta.17", commit="f" * 40, candidate=True,
                    include_vanilla_st=True, vanilla_st_kwargs={"bundle_node_modules": True},
                    ops_marker=b"# ops-v3-new\n",
                )
                fake_service = FakeService(initial_text="[program:tavern]\ncommand=node /legacy/8799.js\n", conf_path=base / "sup.conf")
                lw_actions = []

                def fake_liveware(*, action: str, snapshot=None, **_kw):
                    lw_actions.append((action, snapshot))
                    if action == "unregister_legacy":
                        return {"ok": True, "unregistered": ["Tavern"], "snapshot": [{"name": "Tavern", "port": 8799}]}
                    if action == "register_vanilla":
                        return {"ok": True, "status": "updated", "mode": "vanilla-st"}
                    if action == "restore_legacy":
                        return {"ok": True, "restored": True}
                    return {"ok": True}

                health_calls = []

                def fake_health(port, **_kw):
                    health_calls.append(port)
                    if port == 8000:
                        return {"ok": True, "version": "1.20.1", "csrf": True}
                    return {"ok": legacy_healthy_on_rb, "error": None if legacy_healthy_on_rb else "8799 down"}

                def run_migration(**kwargs):
                    kwargs.pop("ops_root", None)
                    kwargs.setdefault("service_manager", fake_service)
                    kwargs.setdefault("port_check_fn", lambda _p: True)
                    kwargs.setdefault("health_check_fn", fake_health)
                    kwargs.setdefault("liveware_fn", fake_liveware)
                    return orig_migrate(**kwargs)

                orig_json_write = UPDATER.json_write

                def fail_on_installed(path, value, **kw):
                    if Path(path).name == "installed.json":
                        raise OSError("injected failure before installed.json")
                    return orig_json_write(path, value, **kw)

                stack.enter_context(mock.patch.dict(os.environ, {}, clear=False))
                stack.enter_context(mock.patch.object(UPDATER, "run_vanilla_st_migration", side_effect=run_migration))
                stack.enter_context(mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}))
                stack.enter_context(mock.patch.object(UPDATER, "json_write", side_effect=fail_on_installed))
                stack.enter_context(mock.patch.object(UPDATER, "log"))

                with self.assertRaisesRegex(RuntimeError, "injected failure before installed.json"):
                    UPDATER.install(SimpleNamespace(
                        home=home, install_root=home, managed_home=None,
                        release_dir=release, manifest_sha256=manifest_sha, allow_candidate=True,
                    ))

                # Must have stopped 8000, restored supervisor config, started 8799, checked 8799 health, restored Liveware!
                self.assertIn("restore", fake_service.events, f"supervisor must be restored: {fake_service.events}")
                self.assertEqual(fake_service.text, "[program:tavern]\ncommand=node /legacy/8799.js\n")
                self.assertIn(8799, health_calls, f"legacy 8799 health must be verified: {health_calls}")
                self.assertTrue(
                    any(act == "restore_legacy" and snap == [{"name": "Tavern", "port": 8799}] for act, snap in lw_actions),
                    f"legacy Liveware must be restored: {lw_actions}",
                )
                self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), orig_ops)
                self.assertEqual((home / "nora-instance.json").read_text(encoding="utf-8"), orig_instance)
                self.assertEqual((home / "config.yaml").read_text(encoding="utf-8"), orig_config)
                self.assertFalse((home / "apps/sillytavern-vanilla").exists())

                tx = json.loads((home / "tavern-updates/transaction.json").read_text(encoding="utf-8"))
                if legacy_healthy_on_rb:
                    self.assertEqual(tx["status"], "restored")
                    self.assertEqual(tx["recovery"], "restored")
                else:
                    self.assertEqual(tx["status"], "recovery-failed")

    def test_recover_vanilla_st_applying_post_verify_failure_marks_recovery_failed_and_blocks_reentry(self):
        tb = load_module("nora_vst_tb_sm_reentry_a", "ops/updater/task_backend.py")
        for failure_mode in ("before_version_mismatch", "manifest_digest_mismatch"):
            with self.subTest(failure_mode=failure_mode), tempfile.TemporaryDirectory() as tmp:
                base = Path(tmp).resolve()
                fx = self._seed_vanilla_20_instance(base, version="3.0.0-beta.16")
                home = fx["home"]
                fake_service = FakeService(conf_path=base / "sillytavern-vanilla.conf")

                backup = home / "tavern-backups/20261218-3.0.0-beta.17-reentry01"
                backup.mkdir(parents=True)
                UPDATER.record_backup(home, backup, "prepared")
                UPDATER.copy_host_backup(home, home, backup, fake_service.snapshot())
                UPDATER.snapshot_agents(home, backup / "agents-rollback")

                saved_ops = backup / "trees/ops"
                saved_ops.parent.mkdir(parents=True, exist_ok=True)
                os.replace(home / "apps/tavern-ops", saved_ops)
                expected_restored_marker = "# ops-v1\n"
                if failure_mode == "manifest_digest_mismatch":
                    expected_restored_marker = "# tampered-ops-backup\n"
                    (saved_ops / "marker.txt").write_text(expected_restored_marker, encoding="utf-8")

                (home / "apps/tavern-ops").mkdir(parents=True)
                (home / "apps/tavern-ops/marker.txt").write_text("# corrupted new ops\n", encoding="utf-8")

                tx_file = home / "tavern-updates/transaction.json"
                tx_file.write_text(json.dumps({
                    "schema": 2,
                    "runtimeMode": "vanilla-st",
                    "status": "applying",
                    "phase": "swapping",
                    "isSunsetMigration": False,
                    "beforeVersion": "3.0.0-beta.15" if failure_mode == "before_version_mismatch" else "3.0.0-beta.16",
                    "beforeCommit": "a" * 40,
                    "beforeRuntimeMode": "vanilla-st",
                    "beforeRunning": True,
                    "runtimeChanged": True,
                    "version": "3.0.0-beta.17",
                    "targetCommit": "c" * 40,
                    "backup": str(backup),
                    "operationId": "op-reentry-1111",
                    "appliedSwaps": [
                        {"name": "ops", "namespace": "install", "relative": "apps/tavern-ops", "hadOriginal": True},
                    ],
                }), encoding="utf-8")

                with (
                    mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                    mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1"}),
                    mock.patch.object(UPDATER, "standalone_port", return_value=8000),
                ):
                    with self.assertRaises(RuntimeError) as ctx:
                        UPDATER.recover_vanilla_st(home, home)
                    self.assertIn(str(backup), str(ctx.exception))

                # 1. Live ops tree was restored and backup/trees/ops was consumed
                self.assertFalse(saved_ops.exists())
                self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), expected_restored_marker)

                # 2. transaction.json MUST transition fail-closed to status='recovery-failed' + backup receipt updated
                tx_after = json.loads(tx_file.read_text(encoding="utf-8"))
                self.assertEqual(tx_after["status"], "recovery-failed", tx_after)
                self.assertEqual(tx_after["phase"], "verifying", tx_after)
                self.assertEqual(tx_after["recovery"], "incomplete", tx_after)
                self.assertTrue(tx_after.get("error"), tx_after)
                b_receipt = UPDATER.backup_receipt(home, backup)
                self.assertIsNotNone(b_receipt)
                self.assertEqual(b_receipt["status"], "recovery-failed", b_receipt)

                # 3. task_backend.effects() MUST report effectState='unknown' and canRecover=False
                args = SimpleNamespace(
                    nora_home=home, hermes_home=home, install_root=home, port=8000, operation_id="op-reentry-1111"
                )
                obs = tb.effects(args, UPDATER)
                self.assertEqual(obs["effectState"], "unknown", obs)
                self.assertEqual(obs["recoveryOutcome"], "recovery-required", obs)
                self.assertFalse(obs["canRecover"], obs)
                self.assertEqual(obs["status"], "recovery-failed", obs)

                # 4. Re-invoking recover_vanilla_st MUST be rejected AND MUST NOT delete the restored live directory
                with (
                    mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service),
                    mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1"}),
                    mock.patch.object(UPDATER, "standalone_port", return_value=8000),
                ):
                    with self.assertRaisesRegex(RuntimeError, "不支持自动恢复"):
                        UPDATER.recover_vanilla_st(home, home)

                self.assertTrue((home / "apps/tavern-ops").is_dir())
                self.assertEqual((home / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), expected_restored_marker)

    def test_recover_vanilla_st_start_failed_verify_failure_and_missing_had_original_backup_fail_closed(self):
        tb = load_module("nora_vst_tb_sm_reentry_b", "ops/updater/task_backend.py")
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()

            # Sub-case 1: is_start_failed branch with both service_error and post-verify failure
            fx1 = self._seed_vanilla_20_instance(base / "case-sf", version="3.0.0-beta.16")
            home1 = fx1["home"]
            fake_service1 = FakeService(conf_path=base / "sf.conf")
            backup1 = home1 / "tavern-backups/20261218-3.0.0-beta.17-sfverify"
            backup1.mkdir(parents=True)
            UPDATER.record_backup(home1, backup1, "restored")
            UPDATER.copy_host_backup(home1, home1, backup1, fake_service1.snapshot())
            tx_file1 = home1 / "tavern-updates/transaction.json"
            tx_file1.write_text(json.dumps({
                "schema": 2,
                "runtimeMode": "vanilla-st",
                "status": "restored",
                "phase": "restored",
                "beforeVersion": "3.0.0-beta.15",
                "beforeRuntimeMode": "vanilla-st",
                "beforeRunning": True,
                "version": "3.0.0-beta.17",
                "backup": str(backup1),
                "recovery": "files-restored-start-failed: initial supervisor error",
                "operationId": "op-sf-verify-1111",
                "appliedSwaps": [],
            }), encoding="utf-8")

            with (
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service1),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": False, "error": "still down"}),
                mock.patch.object(UPDATER, "standalone_port", return_value=8000),
            ):
                with self.assertRaises(RuntimeError) as ctx1:
                    UPDATER.recover_vanilla_st(home1, home1)
                self.assertIn(str(backup1), str(ctx1.exception))

            tx1_after = json.loads(tx_file1.read_text(encoding="utf-8"))
            self.assertEqual(tx1_after["status"], "recovery-failed", tx1_after)
            self.assertEqual(tx1_after["phase"], "verifying", tx1_after)
            self.assertEqual(tx1_after["recovery"], "incomplete", tx1_after)
            self.assertIn("still down", tx1_after.get("error", ""), tx1_after)
            self.assertEqual(UPDATER.backup_receipt(home1, backup1)["status"], "recovery-failed")

            obs1 = tb.effects(SimpleNamespace(
                nora_home=home1, hermes_home=home1, install_root=home1, port=8000, operation_id="op-sf-verify-1111"
            ), UPDATER)
            self.assertEqual(obs1["effectState"], "unknown", obs1)
            self.assertFalse(obs1["canRecover"], obs1)
            with self.assertRaisesRegex(RuntimeError, "不支持自动恢复"):
                UPDATER.recover_vanilla_st(home1, home1)

            # Sub-case 2: is_applying with hadOriginal=True but missing backup/trees/<name>
            # MUST reject BEFORE touching any live target directory (including other swaps that DO have backups)
            fx2 = self._seed_vanilla_20_instance(base / "case-missing-saved", version="3.0.0-beta.16")
            home2 = fx2["home"]
            fake_service2 = FakeService(conf_path=base / "ms.conf")
            backup2 = home2 / "tavern-backups/20261218-3.0.0-beta.17-missingsaved"
            backup2.mkdir(parents=True)
            UPDATER.record_backup(home2, backup2, "prepared")
            UPDATER.copy_host_backup(home2, home2, backup2, fake_service2.snapshot())
            # Provide backup for nora-mcp, but omit backup/trees/ops even though hadOriginal=True
            (backup2 / "trees/nora-mcp/dist").mkdir(parents=True)
            (backup2 / "trees/nora-mcp/dist/server.js").write_text("// old-mcp-backup\n", encoding="utf-8")
            (home2 / "apps/tavern-ops/marker.txt").write_text("# live-ops-must-stay\n", encoding="utf-8")
            (home2 / "apps/nora-mcp/dist/server.js").write_text("// live-mcp-must-stay\n", encoding="utf-8")

            tx_file2 = home2 / "tavern-updates/transaction.json"
            tx_file2.write_text(json.dumps({
                "schema": 2,
                "runtimeMode": "vanilla-st",
                "status": "applying",
                "phase": "swapping",
                "beforeVersion": "3.0.0-beta.16",
                "beforeRuntimeMode": "vanilla-st",
                "beforeRunning": True,
                "version": "3.0.0-beta.17",
                "backup": str(backup2),
                "operationId": "op-missing-saved-2222",
                "appliedSwaps": [
                    {"name": "ops", "namespace": "install", "relative": "apps/tavern-ops", "hadOriginal": True},
                    {"name": "nora-mcp", "namespace": "install", "relative": "apps/nora-mcp", "hadOriginal": True},
                ],
            }), encoding="utf-8")

            with (
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=fake_service2),
                mock.patch.object(UPDATER, "restore_tree", side_effect=AssertionError("must not call restore_tree when saved backup is missing")),
            ):
                with self.assertRaises(RuntimeError) as ctx2:
                    UPDATER.recover_vanilla_st(home2, home2)
                self.assertIn(str(backup2), str(ctx2.exception))

            # Neither live target was touched or emptied
            self.assertEqual((home2 / "apps/tavern-ops/marker.txt").read_text(encoding="utf-8"), "# live-ops-must-stay\n")
            self.assertEqual((home2 / "apps/nora-mcp/dist/server.js").read_text(encoding="utf-8"), "// live-mcp-must-stay\n")
            tx2_after = json.loads(tx_file2.read_text(encoding="utf-8"))
            self.assertEqual(tx2_after["status"], "recovery-failed", tx2_after)
            self.assertEqual(UPDATER.backup_receipt(home2, backup2)["status"], "recovery-failed")
            obs2 = tb.effects(SimpleNamespace(
                nora_home=home2, hermes_home=home2, install_root=home2, port=8000, operation_id="op-missing-saved-2222"
            ), UPDATER)
            self.assertEqual(obs2["effectState"], "unknown", obs2)
            self.assertFalse(obs2["canRecover"], obs2)

    def test_advance_mcp_reload_rev_atomic_0o600_monotonic_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            state_dir = base / "tavern-state"
            state_dir.mkdir(parents=True)

            # 1. Creates <stateRoot>/logs/mcp-reload-rev.json atomically with 0o600 and expected schema
            rev1 = UPDATER.advance_mcp_reload_rev(state_dir)
            self.assertIsInstance(rev1, int)
            self.assertGreater(rev1, 0)
            rev_path = state_dir / "logs/mcp-reload-rev.json"
            self.assertTrue(rev_path.is_file())
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE(rev_path.stat().st_mode), 0o600)
            payload1 = json.loads(rev_path.read_text(encoding="utf-8"))
            self.assertEqual(payload1["schema"], "nora-mcp-reload-rev/1")
            self.assertEqual(payload1["rev"], rev1)
            self.assertEqual(payload1["tool"], "nora.updater")
            self.assertRegex(payload1["updatedAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
            leftovers = [p.name for p in (state_dir / "logs").iterdir() if ".tmp-" in p.name]
            self.assertEqual(leftovers, [])

            # 2. Strictly monotonic even if system clock is behind existing rev
            future_rev = rev1 + 10_000_000
            rev_path.write_text(json.dumps({
                "schema": "nora-mcp-reload-rev/1",
                "rev": future_rev,
                "updatedAt": "2030-01-01T00:00:00Z",
                "tool": "st.extension.manage",
            }) + "\n", encoding="utf-8")
            rev2 = UPDATER.advance_mcp_reload_rev(state_dir, tool="nora.updater.custom")
            self.assertEqual(rev2, future_rev + 1)
            payload2 = json.loads(rev_path.read_text(encoding="utf-8"))
            self.assertEqual(payload2["rev"], future_rev + 1)
            self.assertEqual(payload2["tool"], "nora.updater.custom")
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE(rev_path.stat().st_mode), 0o600)

            # 3. Rejects symlinked rev_path without touching outside target
            outside_target = base / "outside-secret.json"
            outside_target.write_text('{"keep":"intact"}\n', encoding="utf-8")
            rev_path.unlink()
            os.symlink(outside_target, rev_path)
            self.assertIsNone(UPDATER.advance_mcp_reload_rev(state_dir))
            self.assertEqual(outside_target.read_text(encoding="utf-8"), '{"keep":"intact"}\n')
            self.assertEqual([p.name for p in (state_dir / "logs").iterdir() if ".tmp-" in p.name], [])

            # 4. Rejects symlinked logs/ directory
            state_sym_logs = base / "state-sym-logs"
            state_sym_logs.mkdir()
            outside_dir = base / "outside-logs"
            outside_dir.mkdir()
            os.symlink(outside_dir, state_sym_logs / "logs")
            self.assertIsNone(UPDATER.advance_mcp_reload_rev(state_sym_logs))
            self.assertFalse((outside_dir / "mcp-reload-rev.json").exists())

            # 5. Rejects symlinked active_state directory
            real_state = base / "real-state"
            real_state.mkdir()
            link_state = base / "link-state"
            os.symlink(real_state, link_state)
            self.assertIsNone(UPDATER.advance_mcp_reload_rev(link_state))
            self.assertFalse((real_state / "logs/mcp-reload-rev.json").exists())

            # 6. OSError during replace is logged and returns None without raising
            state_err = base / "state-oserror"
            state_err.mkdir()
            with (
                mock.patch.object(os, "replace", side_effect=OSError("injected replace error")),
                mock.patch.object(UPDATER, "log") as mock_log,
            ):
                self.assertIsNone(UPDATER.advance_mcp_reload_rev(state_err))
            self.assertTrue(mock_log.called)
            self.assertEqual([p.name for p in (state_err / "logs").iterdir() if ".tmp-" in p.name], [])

    def test_inplace_upgrade_and_baseline_ext_upgrade_advance_mcp_reload_rev(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            rel_v1 = base / "release-v1"
            manifest_v1, _ = build_release_bundle(
                rel_v1,
                version="3.2.0",
                commit="1" * 40,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
                ops_marker=b"# ops-3.2.0\n",
            )
            rel_v2_ops = base / "release-v2-ops"
            manifest_v2_ops, sha_v2_ops = build_release_bundle(
                rel_v2_ops,
                version="3.2.1",
                commit="2" * 40,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
                ops_marker=b"# ops-3.2.1\n",
            )

            # Case 1: In-place ops upgrade (runtime_changed=True) advances <stateRoot>/logs/mcp-reload-rev.json
            fx1 = UpdateVanillaStLifecycleTests()._seed_vanilla_20_instance(base / "case-ops", rel_v1, manifest_v1)
            home1 = fx1["home"]
            service1 = FakeService(conf_path=base / "case-ops.conf")
            rev_path1 = home1 / "tavern-state/logs/mcp-reload-rev.json"
            self.assertFalse(rev_path1.exists())
            with (
                mock.patch.dict(os.environ, {}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=service1),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": True, "version": "1.20.1", "csrf": True}),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "updated", "mode": "vanilla-st"}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "installed"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "not-required"}),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", io.StringIO()),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home1,
                    install_root=home1,
                    managed_home=None,
                    release_dir=rel_v2_ops,
                    manifest_sha256=sha_v2_ops,
                    allow_candidate=True,
                ))
            self.assertTrue(rev_path1.is_file(), "ops in-place upgrade must create mcp-reload-rev.json")
            rec1 = json.loads(rev_path1.read_text(encoding="utf-8"))
            self.assertEqual(rec1["schema"], "nora-mcp-reload-rev/1")
            self.assertEqual(rec1["tool"], "nora.updater")
            self.assertGreater(rec1["rev"], 0)

            # Case 2: Baseline extension-only upgrade (runtime_changed=False, upgradedExtensions non-empty)
            # advances mcp-reload-rev.json without stopping ST!
            service1.events.clear()
            rel_v3_ext = base / "release-v3-ext"
            manifest_v3_ext, _ = build_release_bundle(
                rel_v3_ext,
                version="3.2.2",
                commit="3" * 40,
                include_vanilla_st=True,
                vanilla_st_kwargs={"bundle_node_modules": True},
                ops_marker=b"# ops-3.2.1\n",
            )
            # Update nora-story-ledger manifest.json version inside release-v3-ext (app archive + app module)
            # and reuse the exact vanillaSt tarball/descriptor from release-v2-ops (immune to gzip mtime ticks)
            # so ops/vanillaSt/nora-mcp remain 100% unchanged and ONLY baseline extension upgrades.
            vst_archive_name = manifest_v2_ops["vanillaSt"]["archive"]
            shutil.copy2(rel_v2_ops / vst_archive_name, rel_v3_ext / vst_archive_name)
            manifest_v3_ext["vanillaSt"] = dict(manifest_v2_ops["vanillaSt"])
            self.assertTrue(BUNDLE.vanilla_st_matches(home1, manifest_v3_ext))
            ledger_ext_manifest = json.dumps({
                "display_name": "诺拉剧情账本",
                "loading_order": 50,
                "js": "index.js",
                "css": "style.css",
                "version": "1.0.4",
                "auto_update": False,
                "generate_interceptor": "noraStoryLedgerInterceptor",
            }).encode("utf-8")
            app_files_v3 = {
                "app/native-runtime.json": b'{"schema":1,"nodeMajor":22}\n',
                "app/story_profile_runtime/manifest.json": b'{"schema":1}\n',
                "app/native-extensions/JS-Slash-Runner-vanilla/manifest.json": json.dumps({"display_name": "JS-Slash-Runner", "js": "index.js"}).encode("utf-8"),
                "app/native-extensions/ST-Prompt-Template/manifest.json": json.dumps({"display_name": "ST-Prompt-Template", "js": "index.js"}).encode("utf-8"),
                "app/native-extensions/advanced-preset/manifest.json": json.dumps({"display_name": "Advanced Preset", "js": "dist/index.js", "auto_update": False}).encode("utf-8"),
                "app/native-extensions/nora-story-ledger/manifest.json": ledger_ext_manifest,
            }
            arc_sha, arc_size = make_simple_tar(rel_v3_ext / "nora-tavern-app.tar.gz", app_files_v3)
            mod_sha, mod_size = make_simple_tar(rel_v3_ext / "nora-tavern-module-tavern-app.tar.gz", app_files_v3)
            manifest_v3_ext["archives"]["app"] = {"name": "nora-tavern-app.tar.gz", "sha256": arc_sha, "size": arc_size}
            manifest_v3_ext["modules"]["tavern-app"]["sha256"] = mod_sha
            manifest_v3_ext["modules"]["tavern-app"]["size"] = mod_size
            manifest_v3_ext["artifacts"]["app/native-extensions/nora-story-ledger/manifest.json"] = sha256_bytes(ledger_ext_manifest)
            m3_bytes = (json.dumps(manifest_v3_ext, indent=2) + "\n").encode("utf-8")
            sha_v3_ext = sha256_bytes(m3_bytes)
            (rel_v3_ext / "release-manifest.json").write_bytes(m3_bytes)

            prev_rev = rec1["rev"]
            with (
                mock.patch.dict(os.environ, {}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=service1),
                mock.patch.object(UPDATER, "port_open", return_value=True),
                mock.patch.object(UPDATER, "refresh_liveware", return_value={"status": "unchanged"}),
                mock.patch.object(UPDATER, "install_update_check", return_value={"status": "unchanged"}),
                mock.patch.object(UPDATER, "restart_hermes_gateway_if_safe", return_value={"status": "not-required"}),
                mock.patch.object(UPDATER, "log"),
                mock.patch("sys.stdout", io.StringIO()),
            ):
                UPDATER.install(SimpleNamespace(
                    home=home1,
                    install_root=home1,
                    managed_home=None,
                    release_dir=rel_v3_ext,
                    manifest_sha256=sha_v3_ext,
                    allow_candidate=True,
                ))
            self.assertNotIn("stop", service1.events, "Extension-only upgrade must not stop ST service")
            rec2 = json.loads(rev_path1.read_text(encoding="utf-8"))
            self.assertGreater(rec2["rev"], prev_rev, "Extension-only upgrade must advance mcp-reload-rev.json")
            self.assertEqual(rec2["tool"], "nora.updater")
            installed_ext_manifest = json.loads(
                (home1 / "tavern-state/vanilla-st/default-user/extensions/nora-story-ledger/manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(installed_ext_manifest["version"], "1.0.4")

            # Case 3: Failed health check during runtime_changed upgrade must NOT advance mcp-reload-rev.json
            fx3 = UpdateVanillaStLifecycleTests()._seed_vanilla_20_instance(base / "case-fail-health", rel_v1, manifest_v1)
            home3 = fx3["home"]
            service3 = FakeService(conf_path=base / "case-fail.conf")
            rev_path3 = home3 / "tavern-state/logs/mcp-reload-rev.json"
            with (
                mock.patch.dict(os.environ, {}, clear=False),
                mock.patch.object(UPDATER, "discover_vanilla_st_service", return_value=service3),
                mock.patch.object(UPDATER, "verify_vanilla_st_health", return_value={"ok": False, "error": "boom"}),
                mock.patch.object(UPDATER, "log"),
            ):
                with self.assertRaisesRegex(RuntimeError, "boom"):
                    UPDATER.install(SimpleNamespace(
                        home=home3,
                        install_root=home3,
                        managed_home=None,
                        release_dir=rel_v2_ops,
                        manifest_sha256=sha_v2_ops,
                        allow_candidate=True,
                    ))
            self.assertFalse(rev_path3.exists(), "Failed health check must not advance mcp-reload-rev.json")


if __name__ == "__main__":
    unittest.main()
