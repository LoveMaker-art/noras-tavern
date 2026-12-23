#!/usr/bin/env python3
"""Prepare the official Nora/Tavern skills independently of desktop delivery."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil

SKILLS = (
    "creative/tavern",
    "system/nora-updater",
    "creative/nora-cardforge",
    "system/nora-model-config",
)
COMPATIBILITY_SKILLS = ()
# Retain the callable preparation contract for old desktop adapters.
LOCAL_SKILLS = ()
RETIRED = (
    "tavern-world",
    "tavern-runtime-plugins",
    "tavern-continuity",
    "tavern-story-profile",
    "tavern-frontend",
    "tavern-world-visuals",
    "system/model-provider-config",
    "creative/tavern-ops",
    "creative/nora-skill-library",
    "system/tavern-updater",
)
TAVERN_SCRIPTS = (
    "runtime.sh",
    "provision.sh",
    "bringup-native.sh",
    "analyze-boot-metrics.mjs",
    "analyze-runtime-phases.mjs",
    "profile_memory.py",
)


def prepare_skill_trees(release, destination, *, local=False):
    release, destination = Path(release), Path(destination)
    source = release / "ops/skills"
    destination.mkdir(parents=True, exist_ok=True)
    prepared = {}
    for relative in SKILLS + COMPATIBILITY_SKILLS + (LOCAL_SKILLS if local else ()):
        origin = source / relative
        required = "scripts/update.py" if relative in COMPATIBILITY_SKILLS else "SKILL.md"
        if not (origin / required).is_file():
            raise RuntimeError("发布包缺少技能：" + relative)
        target = destination / relative
        shutil.copytree(origin, target)
        prepared[relative] = target
    tavern = prepared["creative/tavern"]
    scripts = tavern / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    for name in TAVERN_SCRIPTS:
        shutil.copy2(release / "ops/scripts" / name, scripts / name)
    hook_source = release / "ops/hooks/tavern-liveware-register"
    if hook_source.is_dir():
        shutil.copytree(hook_source, tavern / "hooks/tavern-liveware-register", dirs_exist_ok=True)
    shutil.copy2(release / "ops/eslint-owned.cjs", tavern / "eslint-owned.cjs")
    return prepared


def tree_hashes(root):
    """Refuse unknown links and file types, including empty redirected trees."""
    if root.is_symlink() or not root.is_dir():
        raise RuntimeError("技能目标不是普通目录，原内容已保留：" + str(root))
    result = {}
    for path in root.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise RuntimeError("技能包含未知目标，原内容已保留：" + str(path))
        if path.is_file():
            result[path.relative_to(root).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def validate_updater_targets(home, prepared):
    """Preflight both names before any install/update writes.

    Ownership is a complete byte inventory, never a directory name/frontmatter.
    Historical release artifacts are a fallback for cloud installs without the
    full Nora initialization inventory. Extra user files also refuse migration.
    """
    home = Path(home).absolute()
    updating = []
    if "system/nora-updater" in prepared:
        updating.extend(("system/nora-updater", "system/tavern-updater"))
    for relative in COMPATIBILITY_SKILLS:
        if relative in prepared and relative not in updating:
            updating.append(relative)
    if not updating:
        return
    inventories = []
    receipt = home / "nora-installation.json"
    if receipt.is_file() and not receipt.is_symlink():
        try:
            value = json.loads(receipt.read_text(encoding="utf-8"))
            if value.get("schema") == 1 and isinstance(value.get("files"), dict):
                inventories.append({"ops/" + key: digest for key, digest in value["files"].items()})
        except (ValueError, AttributeError):
            pass
    # A trusted installation binding, if available, supplies the old release.
    import runpy
    resolver = Path(__file__).resolve().with_name("nora-instance.py")
    binding = runpy.run_path(str(resolver))["query_configuration"](home)
    root = Path(binding["installRoot"])
    manifest, installed = root / "tavern-updates/installed-manifest.json", root / "tavern-updates/installed.json"
    if manifest.is_file() and installed.is_file() and not manifest.is_symlink() and not installed.is_symlink():
        try:
            raw = manifest.read_bytes()
            value, record = json.loads(raw), json.loads(installed.read_text(encoding="utf-8"))
            if (value.get("schema") == "tavern-release/v2" and record.get("version") == value.get("versions", {}).get("tavern")
                    and record.get("commit") == value.get("commit")
                    and record.get("releaseManifestSha256", hashlib.sha256(raw).hexdigest()) == hashlib.sha256(raw).hexdigest()
                    and isinstance(value.get("artifacts"), dict)):
                inventories.append(value["artifacts"])
        except (ValueError, AttributeError):
            pass
    for relative in updating:
        target = home / "skills" / relative
        for path in (target, *target.parents):
            if path.is_symlink():
                raise RuntimeError("更新技能路径包含链接，原内容已保留：" + str(path))
            if path == home:
                break
        if not target.exists():
            continue
        actual = tree_hashes(target)
        if relative in prepared and actual == tree_hashes(Path(prepared[relative])):
            continue
        prefix = "ops/skills/" + relative + "/"
        if actual and any(actual == {key[len(prefix):]: digest for key, digest in inventory.items()
                                     if key.startswith(prefix)} for inventory in inventories):
            continue
        raise RuntimeError("自定义或来源未知的更新技能阻断安装，原内容已保留：" + str(target))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args()
    prepared = prepare_skill_trees(args.source, args.destination)
    print(json.dumps({"prepared": sorted(prepared)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
