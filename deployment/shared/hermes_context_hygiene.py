"""Single source of truth for Hermes context hygiene and memory convergence."""
from __future__ import annotations

import copy
import os
from pathlib import Path
import sqlite3
import tempfile


MANAGED_AGENT_FLAGS = {
    "tool_use_enforcement": False,
    "execution_guidance": False,
    "task_completion_guidance": False,
    "parallel_tool_call_guidance": True,
}

# 6 pure coding / desktop-automation toolsets disabled for Nora Tavern.
# Retains browser, cronjob, web, vision, terminal, file, memory, skills, nora-mcp.
MANAGED_DISABLED_TOOLSETS = (
    "code_execution",
    "delegation",
    "todo",
    "kanban",
    "desktop_ui",
    "computer_use",
)

MANAGED_SKILLS_CREATION_NUDGE_INTERVAL = 0

# Exact 57 unrelated built-in skills disabled incrementally (prd.md §3.2):
# 45 Hermes 0.22+ skills + 12 Hermes 0.21.0 legacy container built-in skills.
# Explicitly preserves nora-model-config, Nora 6, ClawChat 3, blocked-page-recovery, pdf, and user skills.
MANAGED_DISABLED_SKILLS = (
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
    # Office / email / notes / research / social (16; pdf preserved)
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
    # ClawChat dev-oriented platform skills (3)
    "clawchat-liveware-dev",
    "clawchat-liveware-sample",
    "clawchat-orchestration",
    # Hermes 0.21.0 legacy container built-in skills (12; harmless on 0.22+)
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

MANAGED_VOICE_ECHO_PLUGIN = "nora-voice-echo"
MANAGED_ST_WIKI_PLUGIN = "nora-st-wiki"
MANAGED_PLUGINS = (
    MANAGED_VOICE_ECHO_PLUGIN,
    MANAGED_ST_WIKI_PLUGIN,
)


def _import_yaml():
    try:
        import yaml
        return yaml
    except ModuleNotFoundError:
        import io
        from ruamel.yaml import YAML as _RuamelYAML, YAMLError as _RuamelYAMLError

        class _RuamelYamlCompat:
            YAMLError = _RuamelYAMLError

            @staticmethod
            def safe_load(stream):
                return _RuamelYAML(typ="safe").load(stream)

            @staticmethod
            def safe_dump(data, stream=None, *, allow_unicode=True, sort_keys=True, **_kwargs):
                y = _RuamelYAML(typ="safe")
                y.default_flow_style = False
                y.allow_unicode = allow_unicode
                y.sort_base_mapping_type_on_output = sort_keys
                buf = io.StringIO()
                y.dump(data, buf)
                out = buf.getvalue()
                if stream is not None:
                    stream.write(out)
                    return None
                return out

        return _RuamelYamlCompat


def _atomic_write(path: Path, content: bytes, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="." + path.name + ".", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _ensure_mapping(parent: dict, key: str) -> dict:
    value = parent.get(key)
    if value is None:
        value = {}
        parent[key] = value
    if not isinstance(value, dict):
        raise RuntimeError(f"Hermes 配置项 {key} 格式无效，未修改配置")
    return value


def _merge_unique_list(parent: dict, key: str, additions: tuple[str, ...] | list[str]) -> list:
    existing = parent.get(key)
    if existing is None:
        merged = []
    elif isinstance(existing, list):
        merged = []
        for item in existing:
            if item not in merged:
                merged.append(item)
    else:
        raise RuntimeError(f"Hermes 配置项 {key} 必须为列表，未修改配置")
    for item in additions:
        if item not in merged:
            merged.append(item)
    parent[key] = merged
    return merged


def _candidate_memory_store_paths(hermes_home: Path, config: dict | None = None) -> list[Path]:
    home = Path(hermes_home).resolve()
    candidates: list[Path] = []
    if isinstance(config, dict):
        memory = config.get("memory")
        if isinstance(memory, dict):
            configured_paths = []
            holographic_cfg = memory.get("holographic")
            if isinstance(holographic_cfg, dict) and isinstance(holographic_cfg.get("db_path"), str):
                configured_paths.append(holographic_cfg["db_path"])
            if isinstance(memory.get("db_path"), str):
                configured_paths.append(memory["db_path"])
            for raw in configured_paths:
                raw = raw.strip()
                if not raw:
                    continue
                candidate = Path(raw).expanduser()
                if not candidate.is_absolute():
                    candidate = home / candidate
                candidates.append(candidate)
    candidates.extend([
        home / "memory_store.db",
        home / "memories/memory_store.db",
    ])
    unique: list[Path] = []
    seen: set[str] = set()
    for path in candidates:
        key = str(path)
        if key not in seen:
            seen.add(key)
            unique.append(path)
    return unique


def count_holographic_facts(hermes_home: str | Path, config: dict | None = None) -> int | None:
    """Count rows in holographic memory_store.db `facts` table in read-only mode.

    Returns:
      0: no memory_store.db exists, or exists with empty / 0 facts
      >0: total confirmed fact rows across existing stores
      None: an existing non-empty store could not be safely inspected (caller must fail-safe preserve)
    """
    total = 0
    for path in _candidate_memory_store_paths(Path(hermes_home), config):
        if path.is_symlink():
            return None
        if not path.exists():
            continue
        if not path.is_file():
            return None
        try:
            size = path.stat().st_size
        except OSError:
            return None
        if size == 0:
            continue
        uri = path.resolve().as_uri() + "?mode=ro"
        conn = None
        try:
            conn = sqlite3.connect(uri, uri=True, timeout=2.0)
            cursor = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='facts'"
            )
            if cursor.fetchone() is None:
                continue
            row = conn.execute("SELECT COUNT(*) FROM facts").fetchone()
            count = int(row[0]) if row and row[0] is not None else 0
            if count > 0:
                total += count
        except (sqlite3.Error, OSError, ValueError, TypeError):
            return None
        finally:
            if conn is not None:
                conn.close()
    return total


def merge_hermes_context_hygiene(
    config: dict | None,
    hermes_home: str | Path | None = None,
) -> tuple[dict, dict]:
    """Idempotently merge Nora Tavern Hermes context hygiene into a config dict."""
    if config is None:
        merged: dict = {}
    elif isinstance(config, dict):
        merged = copy.deepcopy(config)
    else:
        raise RuntimeError("Hermes 配置格式无效，未修改配置")

    # 1. Agent discipline switches + 6 disabled programming/desktop toolsets
    agent = _ensure_mapping(merged, "agent")
    for flag, flag_value in MANAGED_AGENT_FLAGS.items():
        agent[flag] = flag_value
    _merge_unique_list(agent, "disabled_toolsets", MANAGED_DISABLED_TOOLSETS)

    # 2. Skills creation nudge off + exact 45 unrelated built-in skills disabled
    skills = _ensure_mapping(merged, "skills")
    skills["creation_nudge_interval"] = MANAGED_SKILLS_CREATION_NUDGE_INTERVAL
    _merge_unique_list(skills, "disabled", MANAGED_DISABLED_SKILLS)

    # 3. Memory convergence: enable USER.md profile; disable redundant holographic only when facts == 0
    memory = _ensure_mapping(merged, "memory")
    memory["user_profile_enabled"] = True
    current_provider = memory.get("provider")
    provider_norm = (
        current_provider.strip().lower()
        if isinstance(current_provider, str)
        else ("" if current_provider is None else None)
    )
    if provider_norm in ("", "holographic"):
        facts = count_holographic_facts(hermes_home, merged) if hermes_home is not None else 0
        if facts == 0:
            memory["provider"] = ""
            holographic_action = "disabled"
        elif facts is None:
            holographic_action = "preserved-unreadable-store"
        else:
            holographic_action = "preserved-existing-facts"
    else:
        facts = None
        holographic_action = "preserved-custom-provider"

    # 4. Managed plugins registration (respects user plugins.disabled independently per plugin)
    plugins = _ensure_mapping(merged, "plugins")
    disabled_plugins = plugins.get("disabled")
    if disabled_plugins is not None and not isinstance(disabled_plugins, list):
        raise RuntimeError("Hermes 配置项 plugins.disabled 必须为列表，未修改配置")

    def _register_managed_plugin(plugin_name: str) -> str:
        if disabled_plugins and plugin_name in disabled_plugins:
            return "respected-user-disabled"
        _merge_unique_list(plugins, "enabled", (plugin_name,))
        return "enabled"

    voice_echo_status = _register_managed_plugin(MANAGED_VOICE_ECHO_PLUGIN)
    st_wiki_status = _register_managed_plugin(MANAGED_ST_WIKI_PLUGIN)

    report = {
        "holographicFacts": facts,
        "holographicAction": holographic_action,
        "voiceEchoPlugin": voice_echo_status,
        "stWikiPlugin": st_wiki_status,
    }
    return merged, report


def apply_hermes_context_hygiene(
    hermes_home: str | Path,
    *,
    config_path: str | Path | None = None,
) -> dict:
    """Read, merge, and atomically write HERMES_HOME/config.yaml if changed."""
    home = Path(hermes_home).resolve()
    if config_path is None:
        target = home / "config.yaml"
        if target.is_symlink() or not target.resolve().is_relative_to(home):
            raise RuntimeError("Hermes config.yaml path must stay inside Hermes home")
    else:
        target = Path(config_path)
        if target.is_symlink():
            raise RuntimeError("Hermes config.yaml must not be a symlink")

    yaml = _import_yaml()
    existed = target.is_file()
    existing_bytes = target.read_bytes() if existed else None
    parsed = yaml.safe_load(existing_bytes.decode("utf-8")) if existing_bytes is not None else {}
    if parsed is None:
        parsed = {}
    if not isinstance(parsed, dict):
        raise RuntimeError("Hermes 配置格式无效，未修改配置")

    merged, report = merge_hermes_context_hygiene(parsed, home)
    rendered = yaml.safe_dump(merged, allow_unicode=True, sort_keys=False).encode("utf-8")

    changed = (not existed) or (parsed != merged)
    if changed:
        _atomic_write(target, rendered, mode=0o600)

    return {
        **report,
        "changed": changed,
        "path": str(target),
    }
