"""Byte ownership, real install swaps and legacy CLI compatibility for DEV-001."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from ops.installer import first_install
from ops.installer import update_recovery as recovery

ROOT = Path(__file__).resolve().parents[2]
INSTALLER = first_install.module_at("updater_migration_installer", ROOT / "ops/scripts/install-hermes-skills.py")
NEW, OLD = "system/nora-updater", "system/tavern-updater"


class UpdaterSkillMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="nora updater migration ")
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.home = self.base / "home"
        self.home.mkdir()
        (self.home / "config.yaml").write_text("{}\n")
        self.prepared = INSTALLER.prepare_skill_trees(ROOT, self.base / "prepared")

    def legacy(self):
        # Older full skill, identified by its complete installed inventory.
        path = self.home / "skills" / OLD
        shutil.copytree(ROOT / "ops/skills" / NEW, path)
        file = path / "SKILL.md"
        file.write_text(file.read_text().replace("name: nora-updater", "name: tavern-updater"))
        files = {"skills/" + OLD + "/" + name: digest for name, digest in INSTALLER.tree_hashes(path).items()}
        (self.home / "nora-installation.json").write_text(json.dumps({"schema": 1, "files": files}))
        return path

    def snapshot(self):
        return {p.relative_to(self.home).as_posix(): p.read_bytes()
                for p in self.home.rglob("*") if p.is_file() and not p.is_symlink()}

    def test_fresh_install_has_one_default_identity_and_callable_old_path(self):
        first_install.install_skills(self.home, self.prepared)
        skills = self.home / "skills"
        self.assertTrue((skills / NEW / "SKILL.md").is_file())
        self.assertFalse((skills / OLD / "SKILL.md").exists())
        self.assertEqual((skills / NEW / "scripts/update.py").read_bytes(),
                         (ROOT / "ops/skills" / NEW / "scripts/update.py").read_bytes())
        original = self.snapshot()
        for name in (NEW, OLD):
            result = subprocess.run([sys.executable, "-B", str(skills / name / "scripts/update.py"), "--apply"],
                                    capture_output=True, text=True, env={**os.environ, "HERMES_HOME": str(self.home)})
            self.assertEqual(result.returncode, 1)
            self.assertIn("授权", json.loads(result.stdout)["error"])
        self.assertEqual(self.snapshot(), original)

    def test_official_legacy_migrates_without_touching_task_history_or_models(self):
        self.legacy()
        task = self.home / "installer/update-jobs/original-task/result.json"
        task.parent.mkdir(parents=True)
        task.write_text('{"requestId":"original-task","status":"recovering"}')
        config = (self.home / "config.yaml").read_bytes()
        first_install.install_skills(self.home, self.prepared)
        self.assertFalse((self.home / "skills" / OLD / "SKILL.md").exists())
        self.assertEqual(task.read_text(), '{"requestId":"original-task","status":"recovering"}')
        self.assertEqual((self.home / "config.yaml").read_bytes(), config)
        self.assertEqual(INSTALLER.tree_hashes(self.home / "skills" / OLD), INSTALLER.tree_hashes(self.prepared[OLD]))

    def test_new_custom_old_custom_and_extra_files_refuse_before_any_skill_write(self):
        for relative in (OLD, NEW):
            with self.subTest(relative=relative):
                target = self.home / "skills" / relative
                target.mkdir(parents=True)
                (target / "SKILL.md").write_text("private custom skill")
                original = self.snapshot()
                with self.assertRaisesRegex(RuntimeError, "原内容已保留"):
                    first_install.install_skills(self.home, self.prepared)
                self.assertEqual(self.snapshot(), original)
                shutil.rmtree(target)
        old = self.legacy()
        (old / "user-notes.txt").write_text("preserve me")
        original = self.snapshot()
        with self.assertRaisesRegex(RuntimeError, "原内容已保留"):
            INSTALLER.validate_updater_targets(self.home, self.prepared)
        self.assertEqual(self.snapshot(), original)

    def test_modified_official_content_refuses_even_with_old_inventory(self):
        old = self.legacy()
        (old / "scripts/update.py").write_text("# private modification\n")
        original = self.snapshot()
        with self.assertRaisesRegex(RuntimeError, "原内容已保留"):
            INSTALLER.validate_updater_targets(self.home, self.prepared)
        self.assertEqual(self.snapshot(), original)

    def test_linked_and_non_directory_targets_refuse_without_following_them(self):
        outside = self.base / "outside"
        outside.mkdir()
        (outside / "private").write_text("untouched")
        parent = self.home / "skills/system"
        parent.mkdir(parents=True)
        target = parent / "nora-updater"
        for link in (True, False):
            if link:
                target.symlink_to(outside, target_is_directory=True)
            else:
                target.write_text("unknown target")
            with self.assertRaisesRegex(RuntimeError, "原内容已保留"):
                INSTALLER.validate_updater_targets(self.home, self.prepared)
            self.assertEqual((outside / "private").read_text(), "untouched")
            target.unlink()

    def test_retry_with_identical_candidate_is_idempotent(self):
        first_install.install_skills(self.home, self.prepared)
        original = self.snapshot()
        first_install.install_skills(self.home, self.prepared)
        self.assertEqual(self.snapshot(), original)

    def test_cloud_release_inventory_allows_only_exact_historical_bytes(self):
        self.legacy()
        inventory = json.loads((self.home / 'nora-installation.json').read_text())['files']
        (self.home / 'nora-installation.json').unlink()
        receipts = self.home / 'tavern-updates'
        receipts.mkdir()
        manifest = {'schema': 'tavern-release/v2', 'versions': {'tavern': '2.7.3'},
                    'commit': 'a' * 40, 'artifacts': {'ops/' + key: value for key, value in inventory.items()}}
        raw = json.dumps(manifest).encode()
        (receipts / 'installed-manifest.json').write_bytes(raw)
        (receipts / 'installed.json').write_text(json.dumps({'schema': 2, 'version': '2.7.3',
            'commit': 'a' * 40, 'releaseManifestSha256': hashlib.sha256(raw).hexdigest()}))
        INSTALLER.validate_updater_targets(self.home, self.prepared)
        (self.home / 'skills' / OLD / 'SKILL.md').write_text('private change')
        before = self.snapshot()
        with self.assertRaisesRegex(RuntimeError, '原内容已保留'):
            first_install.install_skills(self.home, self.prepared)
        self.assertEqual(self.snapshot(), before)

    def test_interrupted_migration_restores_both_names_with_existing_transaction(self):
        self.legacy()
        original = self.snapshot()
        prepared = {name: self.prepared[name] for name in (NEW, OLD)}
        tavern = self.base / 'tavern'
        with patch.dict(os.environ, {'NORA_INSTALLER_DIRECTORY': str(self.base / 'installer')}):
            journal = first_install.FirstInstallJournal.create(self.base, self.home, tavern)
            journal.prepare({'hermes': [self.home / 'skills' / name for name in prepared], 'tavern': []}, manifest={})
            journal.checkpoint('apply', 'intent')
            first_install.install_skills(self.home, prepared, journal)
            self.assertFalse((self.home / 'skills' / OLD / 'SKILL.md').exists())
            result = first_install.resume_first_install(journal.file, stop=lambda: {'offline': True})
        self.assertEqual(result['status'], 'restored')
        self.assertEqual(self.snapshot(), original)

    def test_both_names_are_allowed_in_existing_recovery_protocol(self):
        for name in (NEW, OLD):
            self.assertTrue(recovery.allowed_target("skill-" + name.replace("/", "-"), "hermes", "skills/" + name))
        self.assertFalse(recovery.allowed_target("skill-system-nora-updater", "hermes", "skills/foreign"))


if __name__ == "__main__":
    unittest.main()
