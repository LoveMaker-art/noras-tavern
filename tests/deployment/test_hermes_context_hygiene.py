"""TDD tests for US-001: Hermes context hygiene single source of truth and integration."""
from __future__ import annotations

import importlib.util
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _resolve_file(source_rel: str, projected_rel: str) -> Path:
    src = REPO_ROOT / source_rel
    if src.is_file():
        return src
    return REPO_ROOT / projected_rel


def _load_module(name: str, source_rel: str, projected_rel: str):
    path = _resolve_file(source_rel, projected_rel)
    if not path.is_file():
        raise FileNotFoundError(f"Module not found at {source_rel} or {projected_rel}")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load module from {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _load_yaml():
    try:
        import yaml
        return yaml
    except ModuleNotFoundError:
        import io
        from ruamel.yaml import YAML as _RuamelYAML

        class _Compat:
            @staticmethod
            def safe_load(stream):
                return _RuamelYAML(typ="safe").load(stream)

            @staticmethod
            def safe_dump(data, *, allow_unicode=True, sort_keys=False):
                y = _RuamelYAML(typ="safe")
                y.default_flow_style = False
                y.allow_unicode = allow_unicode
                y.sort_base_mapping_type_on_output = sort_keys
                buf = io.StringIO()
                y.dump(data, buf)
                return buf.getvalue()

        return _Compat


EXPECTED_DISABLED_TOOLSETS = (
    "code_execution",
    "browser",
    "todo",
    "kanban",
    "desktop_ui",
    "computer_use",
)

PROTECTED_TOOLSETS = (
    "delegation",
    "cronjob",
    "web",
    "vision",
    "terminal",
    "file",
    "memory",
    "skills",
    "nora-mcp",
)

EXPECTED_DISABLED_SKILLS = (
    # Apple (4)
    "apple-notes",
    "apple-reminders",
    "findmy",
    "imessage",
    # Coding agents (4)
    "claude-code",
    "codex",
    "computer-use",
    "hermes-agent",
    # Software engineering (9)
    "sdlc-review",
    "codebase-inspection",
    "dogfood",
    "github",
    "requesting-code-review",
    "simplify-code",
    "spike",
    "systematic-debugging",
    "test-driven-development",
    # Code visuals / audio-video dev (9)
    "architecture-diagram",
    "ascii-video",
    "baoyu-infographic",
    "claude-design",
    "humanizer",
    "manim-video",
    "p5js",
    "popular-web-designs",
    "songwriting-and-ai-music",
    # Office / email / notes / research / social (16; pdf rescued)
    "email-inbox-triage",
    "himalaya",
    "youtube-content",
    "obsidian",
    "document-to-action-items",
    "google-workspace",
    "maps",
    "meeting-action-items",
    "microsoft-office",
    "product-price-monitor",
    "teams-meeting-pipeline",
    "weekly-review-planning",
    "arxiv",
    "competitor-news-monitor",
    "grounded-citations",
    "xurl",
    # ClawChat dev/host-managed platform skills (5; preserves clawchat-core)
    "clawchat-liveware",
    "clawchat-set-greeting",
    "clawchat-liveware-dev",
    "clawchat-liveware-sample",
    "clawchat-orchestration",
    # Retired Nora 1.x / merged skills (3)
    "tavern-ops",
    "nora-skill-library",
    "tavern-updater",
    # Hermes 0.21.0 legacy container built-ins (12)
    "model-provider-config",
    "coding-agents",
    "github-workflow",
    "media-content",
    "local-llm-inference",
    "box",
    "docx",
    "xlsx",
    "red-teaming",
    "research-data",
    "software-process",
    "supervisord-go",
)

PROTECTED_SKILLS = (
    # Nora 4 active skills
    "tavern",
    "nora-cardforge",
    "nora-model-config",
    "nora-updater",
    # ClawChat 1 active core skill
    "clawchat-core",
    # General 2
    "blocked-page-recovery",
    "pdf",
)


def _create_memory_store(db_path: Path, fact_count: int) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("CREATE TABLE facts (id INTEGER PRIMARY KEY, content TEXT)")
        for idx in range(fact_count):
            conn.execute("INSERT INTO facts (content) VALUES (?)", (f"fact-{idx}",))
        conn.commit()
    finally:
        conn.close()


class HermesContextHygieneTests(unittest.TestCase):
    def setUp(self):
        self.hygiene = _load_module(
            "test_hermes_context_hygiene_mod",
            "deployment/shared/hermes_context_hygiene.py",
            "ops/updater/hermes_context_hygiene.py",
        )
        self.yaml = _load_yaml()
        self.tmp = tempfile.TemporaryDirectory(prefix="nora-hygiene-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.home = self.root / "hermes"
        self.home.mkdir()

    def _read_config(self) -> dict:
        return self.yaml.safe_load((self.home / "config.yaml").read_text(encoding="utf-8"))

    def test_exact_62_disabled_skills_and_6_disabled_toolsets(self):
        self.assertEqual(len(EXPECTED_DISABLED_SKILLS), 62)
        self.assertEqual(len(set(EXPECTED_DISABLED_SKILLS)), 62)
        self.assertEqual(tuple(self.hygiene.MANAGED_DISABLED_SKILLS), EXPECTED_DISABLED_SKILLS)
        self.assertEqual(tuple(self.hygiene.MANAGED_DISABLED_TOOLSETS), EXPECTED_DISABLED_TOOLSETS)
        self.assertIn("model-provider-config", self.hygiene.MANAGED_DISABLED_SKILLS)
        for protected in PROTECTED_SKILLS:
            self.assertNotIn(protected, self.hygiene.MANAGED_DISABLED_SKILLS)
        for protected in PROTECTED_TOOLSETS:
            self.assertNotIn(protected, self.hygiene.MANAGED_DISABLED_TOOLSETS)

    def test_fresh_instance_applies_full_context_hygiene(self):
        (self.home / "config.yaml").write_text(
            "memory:\n  user_profile_enabled: false\n  provider: holographic\n",
            encoding="utf-8",
        )
        report = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertTrue(report["changed"])
        self.assertEqual(report["holographicAction"], "disabled")

        cfg = self._read_config()
        self.assertIs(cfg["agent"]["tool_use_enforcement"], False)
        self.assertIs(cfg["agent"]["execution_guidance"], False)
        self.assertIs(cfg["agent"]["task_completion_guidance"], False)
        self.assertIs(cfg["agent"]["parallel_tool_call_guidance"], True)

        for toolset in EXPECTED_DISABLED_TOOLSETS:
            self.assertIn(toolset, cfg["agent"]["disabled_toolsets"])
        for kept in PROTECTED_TOOLSETS:
            self.assertNotIn(kept, cfg["agent"]["disabled_toolsets"])

        self.assertEqual(cfg["skills"]["creation_nudge_interval"], 0)
        self.assertEqual(len(cfg["skills"]["disabled"]), 62)
        for skill in EXPECTED_DISABLED_SKILLS:
            self.assertIn(skill, cfg["skills"]["disabled"])
        for kept in PROTECTED_SKILLS:
            self.assertNotIn(kept, cfg["skills"]["disabled"])

        self.assertIs(cfg["memory"]["memory_enabled"], False)
        self.assertIs(cfg["memory"]["user_profile_enabled"], True)
        self.assertEqual(report["memoryEnabled"], False)
        self.assertEqual(cfg["memory"]["provider"], "")
        self.assertIn("nora-voice-echo", cfg["plugins"]["enabled"])
        self.assertIn("nora-st-wiki", cfg["plugins"]["enabled"])
        self.assertEqual(report["stWikiPlugin"], "enabled")
        self.assertEqual(self.hygiene.MANAGED_DEFAULT_WEB_BACKEND, "exa")
        self.assertEqual(cfg["web"]["backend"], "exa")
        self.assertEqual(report["webBackendAction"], "defaulted-keyless-exa")
        self.assertEqual(cfg["delegation"]["max_spawn_depth"], 1)
        self.assertIs(cfg["delegation"]["inherit_mcp_toolsets"], True)
        self.assertNotIn("reasoning_effort", cfg.get("model", {}))
        self.assertNotIn("status_phrases", cfg)
        ignore_text = (self.home / ".ignore").read_text(encoding="utf-8")
        self.assertEqual(len(self.hygiene.MANAGED_IGNORE_ENTRIES), 12)
        for excluded in (
            "apps/",
            "ops/",
            "logs/",
            "tavern-state/",
            "backups/",
            "tavern-backups/",
            "tavern-updates/",
            "installer/",
            "installs/",
            "cardforge-projects/",
            "sessions/",
            "cache/",
        ):
            self.assertIn(excluded, ignore_text)

    def test_zero_facts_memory_store_disables_holographic_in_both_locations(self):
        for rel in ("memory_store.db", "memories/memory_store.db"):
            with self.subTest(db=rel):
                home = self.root / ("zero-" + rel.replace("/", "_"))
                home.mkdir(parents=True)
                _create_memory_store(home / rel, 0)
                (home / "config.yaml").write_text(
                    "memory:\n  provider: holographic\n  user_profile_enabled: false\n",
                    encoding="utf-8",
                )
                report = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertEqual(report["holographicFacts"], 0)
                self.assertEqual(report["holographicAction"], "disabled")
                cfg = self.yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                self.assertIs(cfg["memory"]["user_profile_enabled"], True)
                self.assertEqual(cfg["memory"]["provider"], "")

    def test_existing_facts_preserves_holographic_and_applies_other_hygiene(self):
        for rel in ("memory_store.db", "memories/memory_store.db"):
            with self.subTest(db=rel):
                home = self.root / ("facts-" + rel.replace("/", "_"))
                home.mkdir(parents=True)
                _create_memory_store(home / rel, 3)
                (home / "config.yaml").write_text(
                    "memory:\n  provider: holographic\n  user_profile_enabled: false\n",
                    encoding="utf-8",
                )
                report = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertEqual(report["holographicFacts"], 3)
                self.assertEqual(report["holographicAction"], "preserved-existing-facts")
                cfg = self.yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                self.assertIs(cfg["memory"]["user_profile_enabled"], True)
                self.assertEqual(cfg["memory"]["provider"], "holographic")
                self.assertIs(cfg["agent"]["execution_guidance"], False)
                self.assertIs(cfg["agent"]["parallel_tool_call_guidance"], True)
                self.assertEqual(cfg["skills"]["creation_nudge_interval"], 0)
                self.assertIn("nora-voice-echo", cfg["plugins"]["enabled"])
                self.assertIn("nora-st-wiki", cfg["plugins"]["enabled"])

    def test_corrupt_nonempty_memory_store_fails_safe_preserving_holographic(self):
        (self.home / "memory_store.db").write_bytes(b"not a valid sqlite file payload")
        (self.home / "config.yaml").write_text(
            "memory:\n  provider: holographic\n  user_profile_enabled: false\n",
            encoding="utf-8",
        )
        report = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertIsNone(report["holographicFacts"])
        self.assertEqual(report["holographicAction"], "preserved-unreadable-store")
        cfg = self._read_config()
        self.assertIs(cfg["memory"]["user_profile_enabled"], True)
        self.assertEqual(cfg["memory"]["provider"], "holographic")

    def test_preserves_providers_keys_third_party_plugins_and_custom_disabled_lists(self):
        original = {
            "model": {"default": "deepseek/deepseek-chat", "provider": "deepseek"},
            "providers": {
                "deepseek": {"api_key": "sk-user-test-placeholder-0001", "base_url": "https://api.deepseek.com/v1"},
            },
            "mcp_servers": {"custom_mcp": {"command": "node", "args": ["custom.js"]}},
            "agent": {
                "max_turns": 40,
                "disabled_toolsets": ["custom_toolset", "code_execution"],
            },
            "skills": {
                "external_dirs": ["/opt/user-skills"],
                "disabled": ["user-custom-disabled-skill", "github"],
            },
            "memory": {
                "user_char_limit": 2400,
                "memory_char_limit": 2200,
                "provider": "honcho",
                "user_profile_enabled": False,
            },
            "plugins": {
                "enabled": ["clawchat", "third-party-plugin"],
                "disabled": ["user-disabled-plugin"],
            },
        }
        (self.home / "config.yaml").write_text(
            self.yaml.safe_dump(original, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        self.hygiene.apply_hermes_context_hygiene(self.home)
        cfg = self._read_config()

        self.assertEqual(cfg["model"], original["model"])
        self.assertEqual(cfg["providers"], original["providers"])
        self.assertEqual(cfg["mcp_servers"], original["mcp_servers"])
        self.assertEqual(cfg["agent"]["max_turns"], 40)
        self.assertIn("custom_toolset", cfg["agent"]["disabled_toolsets"])
        self.assertEqual(cfg["agent"]["disabled_toolsets"].count("code_execution"), 1)
        self.assertEqual(cfg["skills"]["external_dirs"], ["/opt/user-skills"])
        self.assertIn("user-custom-disabled-skill", cfg["skills"]["disabled"])
        self.assertEqual(cfg["skills"]["disabled"].count("github"), 1)
        self.assertEqual(len(cfg["skills"]["disabled"]), 63)
        self.assertEqual(cfg["memory"]["user_char_limit"], 2400)
        self.assertEqual(cfg["memory"]["memory_char_limit"], 2200)
        self.assertEqual(cfg["memory"]["provider"], "honcho")
        self.assertIs(cfg["memory"]["user_profile_enabled"], True)
        self.assertEqual(cfg["plugins"]["enabled"], ["clawchat", "third-party-plugin", "nora-voice-echo", "nora-st-wiki"])
        self.assertEqual(cfg["plugins"]["disabled"], ["user-disabled-plugin"])

    def test_respects_user_disabled_nora_voice_echo_and_st_wiki_plugins_independently(self):
        # Disabling only nora-voice-echo still enables nora-st-wiki
        (self.home / "config.yaml").write_text(
            "plugins:\n  enabled:\n    - clawchat\n  disabled:\n    - nora-voice-echo\n",
            encoding="utf-8",
        )
        report = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertEqual(report["voiceEchoPlugin"], "respected-user-disabled")
        self.assertEqual(report["stWikiPlugin"], "enabled")
        cfg = self._read_config()
        self.assertEqual(cfg["plugins"]["disabled"], ["nora-voice-echo"])
        self.assertEqual(cfg["plugins"]["enabled"], ["clawchat", "nora-st-wiki"])

        # Disabling only nora-st-wiki still enables nora-voice-echo
        (self.home / "config.yaml").write_text(
            "plugins:\n  enabled:\n    - clawchat\n  disabled:\n    - nora-st-wiki\n",
            encoding="utf-8",
        )
        report2 = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertEqual(report2["voiceEchoPlugin"], "enabled")
        self.assertEqual(report2["stWikiPlugin"], "respected-user-disabled")
        cfg2 = self._read_config()
        self.assertEqual(cfg2["plugins"]["disabled"], ["nora-st-wiki"])
        self.assertEqual(cfg2["plugins"]["enabled"], ["clawchat", "nora-voice-echo"])

        # Disabling both keeps both out of enabled
        (self.home / "config.yaml").write_text(
            "plugins:\n  enabled:\n    - clawchat\n  disabled:\n    - nora-voice-echo\n    - nora-st-wiki\n",
            encoding="utf-8",
        )
        report3 = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertEqual(report3["voiceEchoPlugin"], "respected-user-disabled")
        self.assertEqual(report3["stWikiPlugin"], "respected-user-disabled")
        cfg3 = self._read_config()
        self.assertEqual(cfg3["plugins"]["enabled"], ["clawchat"])

    def test_disables_memory_md_channel_idempotently_while_preserving_user_profile_and_files(self):
        memories_dir = self.home / "memories"
        memories_dir.mkdir(parents=True)
        memory_md = memories_dir / "MEMORY.md"
        user_md = memories_dir / "USER.md"
        memory_md.write_text("# legacy poisoned notes\nrm chats/foo\n", encoding="utf-8")
        user_md.write_text("# 玩卡口味\n慢热古风悬疑\n", encoding="utf-8")
        _create_memory_store(self.home / "memory_store.db", 2)
        (self.home / "config.yaml").write_text(
            "memory:\n  memory_enabled: true\n  user_profile_enabled: false\n  provider: holographic\n",
            encoding="utf-8",
        )

        first = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertTrue(first["changed"])
        self.assertIs(first["memoryEnabled"], False)
        self.assertEqual(first["holographicAction"], "preserved-existing-facts")

        cfg = self._read_config()
        self.assertIs(cfg["memory"]["memory_enabled"], False)
        self.assertIs(cfg["memory"]["user_profile_enabled"], True)
        self.assertEqual(cfg["memory"]["provider"], "holographic")
        # Never delete user files on disk (reversible)
        self.assertEqual(memory_md.read_text(encoding="utf-8"), "# legacy poisoned notes\nrm chats/foo\n")
        self.assertEqual(user_md.read_text(encoding="utf-8"), "# 玩卡口味\n慢热古风悬疑\n")

        bytes_after_first = (self.home / "config.yaml").read_bytes()
        second = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertFalse(second["changed"])
        self.assertIs(second["memoryEnabled"], False)
        self.assertEqual((self.home / "config.yaml").read_bytes(), bytes_after_first)

    def test_idempotent_on_repeated_calls(self):
        (self.home / "config.yaml").write_text("model:\n  default: test\n", encoding="utf-8")
        first = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertTrue(first["changed"])
        bytes_after_first = (self.home / "config.yaml").read_bytes()

        second = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertFalse(second["changed"])
        self.assertEqual((self.home / "config.yaml").read_bytes(), bytes_after_first)

    def test_symlink_config_rejected_without_modification(self):
        outside = self.root / "outside.yaml"
        outside.write_text("keep: true\n", encoding="utf-8")
        (self.home / "config.yaml").symlink_to(outside)
        with self.assertRaises(RuntimeError):
            self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertEqual(outside.read_text(encoding="utf-8"), "keep: true\n")

    def test_delegation_unblocks_legacy_disabled_and_respects_explicit_user_disable(self):
        # Legacy instance with "delegation" in agent.disabled_toolsets -> smoothly unblocked
        (self.home / "config.yaml").write_text(
            "agent:\n  disabled_toolsets:\n    - code_execution\n    - delegation\n    - custom_disabled\n",
            encoding="utf-8",
        )
        report = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertEqual(report["delegationAction"], "unblocked-legacy")
        cfg = self._read_config()
        self.assertNotIn("delegation", cfg["agent"]["disabled_toolsets"])
        self.assertIn("browser", cfg["agent"]["disabled_toolsets"])
        self.assertIn("custom_disabled", cfg["agent"]["disabled_toolsets"])
        self.assertEqual(cfg["delegation"]["max_spawn_depth"], 1)
        self.assertIs(cfg["delegation"]["inherit_mcp_toolsets"], True)
        self.assertNotIn("reasoning_effort", cfg.get("model", {}))
        self.assertNotIn("status_phrases", cfg)

        # User explicitly sets delegation.enabled: false -> preserve "delegation" in disabled_toolsets
        opt_out_home = self.root / "hermes-delegation-optout"
        opt_out_home.mkdir()
        (opt_out_home / "config.yaml").write_text(
            "agent:\n  disabled_toolsets:\n    - delegation\ndelegation:\n  enabled: false\n  max_spawn_depth: 2\n  inherit_mcp_toolsets: false\n",
            encoding="utf-8",
        )
        opt_out_report = self.hygiene.apply_hermes_context_hygiene(opt_out_home)
        self.assertEqual(opt_out_report["delegationAction"], "respected-user-disabled")
        opt_out_cfg = self.yaml.safe_load((opt_out_home / "config.yaml").read_text(encoding="utf-8"))
        self.assertIn("delegation", opt_out_cfg["agent"]["disabled_toolsets"])
        self.assertIn("browser", opt_out_cfg["agent"]["disabled_toolsets"])
        self.assertIs(opt_out_cfg["delegation"]["enabled"], False)
        self.assertEqual(opt_out_cfg["delegation"]["max_spawn_depth"], 2)
        self.assertIs(opt_out_cfg["delegation"]["inherit_mcp_toolsets"], False)

        # Custom delegation settings when enabled are preserved
        custom_home = self.root / "hermes-delegation-custom"
        custom_home.mkdir()
        (custom_home / "config.yaml").write_text(
            "model:\n  default: deepseek-chat\n  reasoning_effort: high\ndelegation:\n  max_spawn_depth: 3\n  inherit_mcp_toolsets: false\n",
            encoding="utf-8",
        )
        self.hygiene.apply_hermes_context_hygiene(custom_home)
        custom_cfg = self.yaml.safe_load((custom_home / "config.yaml").read_text(encoding="utf-8"))
        self.assertEqual(custom_cfg["delegation"]["max_spawn_depth"], 3)
        self.assertIs(custom_cfg["delegation"]["inherit_mcp_toolsets"], False)
        self.assertEqual(custom_cfg["model"]["reasoning_effort"], "high")
        self.assertNotIn("status_phrases", custom_cfg)

    def test_managed_ignore_is_idempotent_preserves_user_lines_and_rejects_symlink(self):
        # Pre-existing user custom .ignore rules must be preserved alongside managed block
        user_ignore = "# my custom ignores\nmy-private-notes/\n*.tmp\n"
        (self.home / ".ignore").write_text(user_ignore, encoding="utf-8")
        (self.home / "config.yaml").write_text("model:\n  default: test\n", encoding="utf-8")

        first = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertTrue(first["changed"])
        self.assertTrue(first["ignoreChanged"])
        ignore_after_first = (self.home / ".ignore").read_text(encoding="utf-8")
        self.assertIn("my-private-notes/", ignore_after_first)
        self.assertIn("*.tmp", ignore_after_first)
        for excluded in (
            "apps/",
            "ops/",
            "logs/",
            "tavern-state/",
            "backups/",
            "tavern-backups/",
            "tavern-updates/",
            "installer/",
            "installs/",
            "cardforge-projects/",
            "sessions/",
            "cache/",
        ):
            self.assertIn(excluded, ignore_after_first)

        # Second call is completely idempotent
        second = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertFalse(second["changed"])
        self.assertFalse(second["ignoreChanged"])
        self.assertEqual((self.home / ".ignore").read_text(encoding="utf-8"), ignore_after_first)

        # Upgrading an older 7-entry managed block refreshes to include tavern-backups/, tavern-updates/, installer/ while preserving user lines
        legacy_managed_ignore = (
            "# before user line\nmy-private-notes/\n\n"
            "# BEGIN NORA TAVERN MANAGED IGNORE\n"
            "# Managed by Nora Tavern — keeps Hermes search_files out of runtime packages, logs, and ST state.\n"
            "apps/\nops/\nlogs/\ntavern-state/\nbackups/\nsessions/\ncache/\n"
            "# END NORA TAVERN MANAGED IGNORE\n"
            "# trailing user line\ncustom-after/\n"
        )
        (self.home / ".ignore").write_text(legacy_managed_ignore, encoding="utf-8")
        upgraded = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertTrue(upgraded["ignoreChanged"])
        final_ignore = (self.home / ".ignore").read_text(encoding="utf-8")
        self.assertIn("my-private-notes/", final_ignore)
        self.assertIn("custom-after/", final_ignore)
        for added in ("tavern-backups/", "tavern-updates/", "installer/", "installs/", "cardforge-projects/"):
            self.assertIn(added, final_ignore)
        self.assertEqual(final_ignore.count("# BEGIN NORA TAVERN MANAGED IGNORE"), 1)
        self.assertFalse(self.hygiene.apply_hermes_context_hygiene(self.home)["ignoreChanged"])

        # Symlink escape on .ignore must be rejected without modifying outside target
        sym_home = self.root / "hermes-ignore-symlink"
        sym_home.mkdir()
        outside_ignore = self.root / "outside.ignore"
        outside_ignore.write_text("do-not-touch/\n", encoding="utf-8")
        (sym_home / ".ignore").symlink_to(outside_ignore)
        (sym_home / "config.yaml").write_text("model:\n  default: test\n", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            self.hygiene.apply_hermes_context_hygiene(sym_home)
        self.assertEqual(outside_ignore.read_text(encoding="utf-8"), "do-not-touch/\n")

    def test_sync_hermes_skill_locks_idempotent_preserves_usage_and_rejects_corrupt_or_symlinks(self):
        # 1. No skills/ directory -> skips cleanly without creating skills/
        empty_home = self.root / "hermes-no-skills"
        empty_home.mkdir()
        (empty_home / "config.yaml").write_text("model:\n  default: test\n", encoding="utf-8")
        skip_report = self.hygiene.apply_hermes_context_hygiene(empty_home)
        self.assertEqual(skip_report["skillLocksStatus"], "skipped")
        self.assertFalse(skip_report["skillLocksChanged"])
        self.assertFalse((empty_home / "skills").exists())

        # 2. Existing skills/ + historical .usage.json -> locks 4 official skills, preserves counters & custom skills
        skills_dir = self.home / "skills"
        skills_dir.mkdir()
        usage_file = skills_dir / ".usage.json"
        initial_usage = {
            "tavern": {"invocations": 17, "last_used": "2026-12-24T10:00:00Z", "locked": False},
            "nora-cardforge": {"invocations": 5},
            "user-my-custom-skill": {"invocations": 42, "locked": False, "custom_meta": "keep-me"},
        }
        usage_file.write_text(json.dumps(initial_usage, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (self.home / "config.yaml").write_text("model:\n  default: test\n", encoding="utf-8")

        first = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertTrue(first["changed"])
        self.assertTrue(first["skillLocksChanged"])
        self.assertEqual(first["skillLocksStatus"], "synced")
        parsed = json.loads(usage_file.read_text(encoding="utf-8"))
        for official in ("tavern", "nora-cardforge", "nora-model-config", "nora-updater"):
            self.assertIn(official, parsed)
            self.assertIs(parsed[official]["locked"], True)
        self.assertEqual(parsed["tavern"]["invocations"], 17)
        self.assertEqual(parsed["tavern"]["last_used"], "2026-12-24T10:00:00Z")
        self.assertEqual(parsed["nora-cardforge"]["invocations"], 5)
        self.assertEqual(parsed["user-my-custom-skill"], {"invocations": 42, "locked": False, "custom_meta": "keep-me"})
        if hasattr(usage_file, "stat"):
            self.assertEqual(usage_file.stat().st_mode & 0o777, 0o644)

        # Second call is 100% idempotent
        bytes_after_first = usage_file.read_bytes()
        second = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertFalse(second["changed"])
        self.assertFalse(second["skillLocksChanged"])
        self.assertEqual(usage_file.read_bytes(), bytes_after_first)

        # 3. Corrupted JSON or non-dict root -> raises RuntimeError and NEVER overwrites existing bytes
        for label, bad_payload in (
            ("corrupt-json", "{broken json"),
            ("non-dict-list", "[\"tavern\"]\n"),
            ("invalid-skill-entry", '{"tavern": "not-a-dict"}\n'),
        ):
            with self.subTest(bad_usage=label):
                bad_home = self.root / f"hermes-bad-usage-{label}"
                (bad_home / "skills").mkdir(parents=True)
                bad_usage = bad_home / "skills/.usage.json"
                bad_usage.write_text(bad_payload, encoding="utf-8")
                with self.assertRaises(RuntimeError):
                    self.hygiene.sync_hermes_skill_locks(bad_home)
                self.assertEqual(bad_usage.read_text(encoding="utf-8"), bad_payload)

        # 4. Symlinks on skills/, .usage.json, or .usage.json.lock are rejected without touching outside targets
        outside_dir = self.root / "outside-skills"
        outside_dir.mkdir()
        outside_usage = self.root / "outside-usage.json"
        outside_usage.write_text('{"keep": true}\n', encoding="utf-8")

        sym_dir_home = self.root / "hermes-sym-skills-dir"
        sym_dir_home.mkdir()
        (sym_dir_home / "skills").symlink_to(outside_dir)
        with self.assertRaises(RuntimeError):
            self.hygiene.sync_hermes_skill_locks(sym_dir_home)
        self.assertFalse((outside_dir / ".usage.json").exists())

        sym_usage_home = self.root / "hermes-sym-usage-file"
        (sym_usage_home / "skills").mkdir(parents=True)
        (sym_usage_home / "skills/.usage.json").symlink_to(outside_usage)
        with self.assertRaises(RuntimeError):
            self.hygiene.sync_hermes_skill_locks(sym_usage_home)
        self.assertEqual(outside_usage.read_text(encoding="utf-8"), '{"keep": true}\n')

        sym_lock_home = self.root / "hermes-sym-lock-file"
        (sym_lock_home / "skills").mkdir(parents=True)
        (sym_lock_home / "skills/.usage.json.lock").symlink_to(outside_usage)
        with self.assertRaises(RuntimeError):
            self.hygiene.sync_hermes_skill_locks(sym_lock_home)
        self.assertEqual(outside_usage.read_text(encoding="utf-8"), '{"keep": true}\n')

    def test_web_backend_defaults_to_keyless_exa_on_clawnest_platform_firecrawl_env(self):
        cases = (
            (
                "clawnest-io",
                'FIRECRAWL_API_URL=https://api.clawling.io\nFIRECRAWL_API_KEY=sk-cr-platform-secret-0001\n',
            ),
            (
                "clawnest-root-domain",
                'export FIRECRAWL_API_URL="https://clawling.io/v1" # platform default\nFIRECRAWL_API_KEY="sk-cr-platform-secret-0002"\n',
            ),
            (
                "clawnest-com-subdomain",
                "FIRECRAWL_API_URL=https://proxy.clawling.com:8443\nFIRECRAWL_API_KEY='sk-cr-platform-secret-0003'\n",
            ),
            (
                "clawnest-token-only",
                "FIRECRAWL_API_KEY=sk-cr-platform-secret-0004\n",
            ),
            (
                "clawnest-url-only",
                "FIRECRAWL_API_URL=https://api.clawling.io\n",
            ),
            (
                "empty-and-commented-env",
                '# TAVILY_API_KEY=tvly-commented\nTAVILY_API_KEY=""\nSEARXNG_URL=\'   \'\nFIRECRAWL_API_KEY=\n',
            ),
        )
        for label, env_text in cases:
            with self.subTest(case=label):
                home = self.root / f"web-default-{label}"
                home.mkdir(parents=True)
                (home / ".env").write_text(env_text, encoding="utf-8")
                (home / "config.yaml").write_text(
                    'web:\n  backend: ""\n  max_results: 8\n',
                    encoding="utf-8",
                )
                first = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertTrue(first["changed"])
                self.assertEqual(first["webBackendAction"], "defaulted-keyless-exa")
                self.assertNotIn("sk-cr-platform-secret", json.dumps(first))

                cfg = self.yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                self.assertEqual(cfg["web"]["backend"], "exa")
                self.assertEqual(cfg["web"]["max_results"], 8)

                bytes_after_first = (home / "config.yaml").read_bytes()
                second = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertFalse(second["changed"])
                self.assertEqual((home / "config.yaml").read_bytes(), bytes_after_first)

    def test_web_backend_preserves_explicit_config_and_disabled_web_exa_plugin(self):
        cases = (
            ("explicit-backend", {"web": {"backend": "firecrawl"}}),
            ("explicit-search-backend", {"web": {"search_backend": "tavily"}}),
            ("explicit-extract-backend", {"web": {"extract_backend": "firecrawl"}}),
            ("keyless-fallback-false", {"web": {"keyless_fallback": False}}),
            ("plugins-disabled-web-exa", {"plugins": {"disabled": ["web-exa"]}}),
            ("plugins-disabled-web_exa", {"plugins": {"disabled": ["web_exa"]}}),
        )
        for label, initial_cfg in cases:
            with self.subTest(case=label):
                home = self.root / f"web-explicit-{label}"
                home.mkdir(parents=True)
                (home / ".env").write_text(
                    "FIRECRAWL_API_URL=https://api.clawling.io\nFIRECRAWL_API_KEY=sk-cr-platform-0009\n",
                    encoding="utf-8",
                )
                (home / "config.yaml").write_text(
                    self.yaml.safe_dump(initial_cfg, allow_unicode=True, sort_keys=False),
                    encoding="utf-8",
                )
                first = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertEqual(first["webBackendAction"], "preserved-explicit-config")

                cfg = self.yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                if "web" in initial_cfg:
                    self.assertEqual(cfg["web"], initial_cfg["web"])
                else:
                    self.assertNotIn("web", cfg)

                second = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertFalse(second["changed"])

    def test_web_backend_preserves_user_provided_search_credentials_in_env(self):
        cases = (
            ("tavily", "TAVILY_API_KEY=tvly-user-secret-0001\n", "tvly-user-secret-0001"),
            ("perplexity", 'export PERPLEXITY_API_KEY="pplx-user-secret-0002"\n', "pplx-user-secret-0002"),
            ("exa", "EXA_API_KEY='exa-user-secret-0003'\n", "exa-user-secret-0003"),
            ("parallel", "PARALLEL_API_KEY=par-user-secret-0004\n", "par-user-secret-0004"),
            ("keenable", "KEENABLE_API_KEY=knb-user-secret-0005\n", "knb-user-secret-0005"),
            ("searxng", "SEARXNG_URL=http://127.0.0.1:8888\n", "http://127.0.0.1:8888"),
            ("brave", "BRAVE_SEARCH_API_KEY=bsa-user-secret-0006\n", "bsa-user-secret-0006"),
            ("official-firecrawl-no-url", "FIRECRAWL_API_KEY=fc-user-secret-0007\n", "fc-user-secret-0007"),
            (
                "official-firecrawl-with-url",
                "FIRECRAWL_API_KEY=fc-user-secret-0008\nFIRECRAWL_API_URL=https://api.firecrawl.dev\n",
                "fc-user-secret-0008",
            ),
            (
                "self-hosted-firecrawl-url-only",
                "FIRECRAWL_API_URL=http://127.0.0.1:3002\n",
                "http://127.0.0.1:3002",
            ),
            (
                "non-clawling-suffix-domain",
                "FIRECRAWL_API_KEY=fc-user-secret-0009\nFIRECRAWL_API_URL=https://notclawling.io\n",
                "fc-user-secret-0009",
            ),
            (
                "clawnest-default-plus-user-tavily",
                "FIRECRAWL_API_URL=https://api.clawling.io\nFIRECRAWL_API_KEY=sk-cr-platform-0010\nTAVILY_API_KEY=tvly-user-override-0010\n",
                "tvly-user-override-0010",
            ),
        )
        for label, env_text, secret_marker in cases:
            with self.subTest(case=label):
                home = self.root / f"web-user-cred-{label}"
                home.mkdir(parents=True)
                (home / ".env").write_text(env_text, encoding="utf-8")
                (home / "config.yaml").write_text('web:\n  backend: ""\n', encoding="utf-8")

                first = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertEqual(first["webBackendAction"], "preserved-user-credentials")
                self.assertNotIn(secret_marker, json.dumps(first))

                cfg = self.yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
                self.assertEqual(cfg["web"]["backend"], "")

                second = self.hygiene.apply_hermes_context_hygiene(home)
                self.assertFalse(second["changed"])

    def test_web_backend_rejects_escaping_env_symlink_and_invalid_web_type(self):
        outside_env = self.root / "outside.env"
        outside_env.write_text("TAVILY_API_KEY=tvly-outside-secret-9999\n", encoding="utf-8")
        (self.home / ".env").symlink_to(outside_env)
        (self.home / "config.yaml").write_text("model:\n  default: test\n", encoding="utf-8")

        report = self.hygiene.apply_hermes_context_hygiene(self.home)
        self.assertEqual(report["webBackendAction"], "defaulted-keyless-exa")
        self.assertNotIn("tvly-outside-secret-9999", json.dumps(report))
        cfg = self._read_config()
        self.assertEqual(cfg["web"]["backend"], "exa")

        bad_home = self.root / "bad-web"
        bad_home.mkdir()
        (bad_home / "config.yaml").write_text("web: invalid-string\n", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            self.hygiene.apply_hermes_context_hygiene(bad_home)
        self.assertEqual((bad_home / "config.yaml").read_text(encoding="utf-8"), "web: invalid-string\n")

    def test_update_and_first_install_render_mcp_integrate_hygiene(self):
        updater_path = REPO_ROOT / "ops/updater/update.py"
        installer_path = REPO_ROOT / "ops/installer/first_install.py"
        if not (updater_path.is_file() and installer_path.is_file()):
            # Raw author tree without materialized external maintenance inputs:
            # verify wiring directly in source files (full runtime execution runs under tooling/run.mjs).
            update_src = (REPO_ROOT / "deployment/update/update.py").read_text(encoding="utf-8")
            install_src = (REPO_ROOT / "deployment/install/first_install.py").read_text(encoding="utf-8")
            self.assertIn("hermes_context_hygiene.py", update_src)
            self.assertIn("merge_hermes_context_hygiene", update_src)
            self.assertIn("hermes_context_hygiene.py", install_src)
            self.assertIn("merge_hermes_context_hygiene", install_src)
            return

        updater_dir = str(updater_path.parent)
        if updater_dir not in sys.path:
            sys.path.insert(0, updater_dir)
        updater = _load_module("test_hygiene_updater", "deployment/update/update.py", "ops/updater/update.py")
        installer = _load_module("test_hygiene_installer", "deployment/install/first_install.py", "ops/installer/first_install.py")

        tavern = self.root / "tavern"
        tavern.mkdir()
        (self.home / "config.yaml").write_text(
            "model:\n  default: deepseek-chat\nmemory:\n  provider: holographic\n  user_profile_enabled: false\n",
            encoding="utf-8",
        )
        rendered_update = updater.render_mcp(self.home, tavern, 8000, runtime_mode="vanilla-st")
        parsed_update = self.yaml.safe_load(rendered_update)
        self.assertIs(parsed_update["agent"]["execution_guidance"], False)
        self.assertIs(parsed_update["agent"]["tool_use_enforcement"], False)
        self.assertIs(parsed_update["agent"]["task_completion_guidance"], False)
        self.assertIs(parsed_update["agent"]["parallel_tool_call_guidance"], True)
        self.assertEqual(parsed_update["skills"]["creation_nudge_interval"], 0)
        self.assertEqual(len(parsed_update["skills"]["disabled"]), 62)
        self.assertIs(parsed_update["memory"]["memory_enabled"], False)
        self.assertIs(parsed_update["memory"]["user_profile_enabled"], True)
        self.assertEqual(parsed_update["memory"]["provider"], "")
        self.assertIn("nora-voice-echo", parsed_update["plugins"]["enabled"])
        self.assertIn("nora-st-wiki", parsed_update["plugins"]["enabled"])
        self.assertEqual(parsed_update["web"]["backend"], "exa")
        self.assertEqual(parsed_update["model"], {"default": "deepseek-chat"})

        # Idempotent re-render with updated bytes
        self.assertEqual(
            updater.render_mcp(self.home, tavern, 8000, config_source=rendered_update, runtime_mode="vanilla-st"),
            rendered_update,
        )

        # First install renders matching hygiene + preserves holographic when facts > 0
        home_with_facts = self.root / "hermes-facts"
        home_with_facts.mkdir()
        _create_memory_store(home_with_facts / "memory_store.db", 2)
        (home_with_facts / ".env").write_text(
            "FIRECRAWL_API_URL=https://api.clawling.io\nFIRECRAWL_API_KEY=sk-cr-platform-install-001\n",
            encoding="utf-8",
        )
        (home_with_facts / "config.yaml").write_text(
            "memory:\n  provider: holographic\n  user_profile_enabled: false\n",
            encoding="utf-8",
        )
        rendered_install = installer.render_mcp(home_with_facts, tavern, 8000, runtime_mode="vanilla-st")
        parsed_install = self.yaml.safe_load(rendered_install)
        self.assertIs(parsed_install["memory"]["memory_enabled"], False)
        self.assertIs(parsed_install["memory"]["user_profile_enabled"], True)
        self.assertEqual(parsed_install["memory"]["provider"], "holographic")
        self.assertIs(parsed_install["agent"]["execution_guidance"], False)
        self.assertIn("nora-voice-echo", parsed_install["plugins"]["enabled"])
        self.assertIn("nora-st-wiki", parsed_install["plugins"]["enabled"])
        self.assertEqual(parsed_install["web"]["backend"], "exa")

        # First install preserves user-provided web search credentials in .env
        home_with_user_search = self.root / "hermes-user-search"
        home_with_user_search.mkdir()
        (home_with_user_search / ".env").write_text("TAVILY_API_KEY=tvly-install-user-001\n", encoding="utf-8")
        (home_with_user_search / "config.yaml").write_text('web:\n  backend: ""\n', encoding="utf-8")
        rendered_user_search = installer.render_mcp(home_with_user_search, tavern, 8000, runtime_mode="vanilla-st")
        parsed_user_search = self.yaml.safe_load(rendered_user_search)
        self.assertEqual(parsed_user_search["web"]["backend"], "")

    def test_packaging_and_bootstrap_register_hygiene_and_exclude_memory_store(self):
        layout_path = REPO_ROOT / "tooling/source-layout.json"
        if layout_path.is_file():
            layout = json.loads(layout_path.read_text(encoding="utf-8"))
            self.assertIn(
                ["deployment/shared/hermes_context_hygiene.py", "ops/updater/hermes_context_hygiene.py"],
                layout["rules"],
            )

        bootstrap_src = _resolve_file("deployment/install/bootstrap.py", "ops/installer/bootstrap.py").read_text(encoding="utf-8")
        self.assertIn("ops/updater/hermes_context_hygiene.py", bootstrap_src)

        bundle_src = _resolve_file("deployment/update/bundle.py", "ops/updater/bundle.py").read_text(encoding="utf-8")
        self.assertIn("ops/updater/hermes_context_hygiene.py", bundle_src)
        self.assertIn("memory_store.db", bundle_src)

        release_src = _resolve_file("tooling/release/release-source.mjs", "ops/scripts/release-source.mjs").read_text(encoding="utf-8")
        self.assertIn("ops/updater/hermes_context_hygiene.py", release_src)
        self.assertIn("memory_store\\.db", release_src)

        pkg_runtime_src = _resolve_file(
            "tooling/release/package-hermes-runtime.mjs",
            "ops/scripts/package-hermes-runtime.mjs",
        ).read_text(encoding="utf-8")
        self.assertIn("memory_store.db", pkg_runtime_src)


if __name__ == "__main__":
    unittest.main()
