"""Single source of truth for Hermes context hygiene and memory convergence."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
from urllib.parse import urlsplit

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX fallback
    fcntl = None


MANAGED_AGENT_FLAGS = {
    "tool_use_enforcement": False,
    "execution_guidance": False,
    "task_completion_guidance": False,
    "parallel_tool_call_guidance": True,
}

# 6 coding / desktop-automation / headless-browser toolsets disabled for Nora Tavern.
# Retains delegation (controlled single-depth async heavy tasks), cronjob, web, vision, terminal, file, memory, skills, nora-mcp.
MANAGED_DISABLED_TOOLSETS = (
    "code_execution",
    "browser",
    "todo",
    "kanban",
    "desktop_ui",
    "computer_use",
)

MANAGED_DELEGATION_DEFAULTS = {
    "max_spawn_depth": 1,
    "inherit_mcp_toolsets": True,
}

MANAGED_IGNORE_BEGIN = "# BEGIN NORA TAVERN MANAGED IGNORE"
MANAGED_IGNORE_END = "# END NORA TAVERN MANAGED IGNORE"
MANAGED_IGNORE_ENTRIES = (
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
)

MANAGED_LOCKED_SKILLS = (
    "tavern",
    "nora-cardforge",
    "nora-model-config",
    "nora-updater",
)

MANAGED_SKILLS_CREATION_NUDGE_INTERVAL = 0

# Exact 62 unrelated / retired skills disabled incrementally:
# 45 Hermes 0.22+ skills + 12 Hermes 0.21.0 legacy container built-in skills + 2 ClawChat host dev skills + 3 retired Nora skills.
# Explicitly preserves nora-model-config, Nora 4 active skills, clawchat-core, blocked-page-recovery, pdf, and user skills.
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
    # ClawChat dev/host-managed platform skills (5; preserves clawchat-core)
    "clawchat-liveware",
    "clawchat-set-greeting",
    "clawchat-liveware-dev",
    "clawchat-liveware-sample",
    "clawchat-orchestration",
    # Retired Nora 1.x / merged skills (3; prevents stale skill resurgence on upgrades)
    "tavern-ops",
    "nora-skill-library",
    "tavern-updater",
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

MANAGED_DEFAULT_WEB_BACKEND = "exa"

_WEB_EXPLICIT_BACKEND_KEYS = ("backend", "search_backend", "extract_backend")
_WEB_EXA_PLUGIN_NAMES = ("web-exa", "web_exa")
_USER_WEB_CREDENTIAL_ENV_KEYS = (
    "TAVILY_API_KEY",
    "PERPLEXITY_API_KEY",
    "EXA_API_KEY",
    "PARALLEL_API_KEY",
    "KEENABLE_API_KEY",
    "SEARXNG_URL",
    "BRAVE_SEARCH_API_KEY",
)
_CLAWNEST_PLATFORM_DOMAINS = ("clawling.io", "clawling.com")
_CLAWNEST_PLATFORM_TOKEN_PREFIX = "sk-cr-"
_ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")
_ENV_MAX_BYTES = 1024 * 1024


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


def _parse_env_value(raw: str) -> str:
    value = raw.strip()
    if not value:
        return ""
    if value[0] in ("'", '"'):
        quote = value[0]
        end = 1
        while end < len(value):
            if quote == '"' and value[end] == "\\" and end + 1 < len(value):
                end += 2
                continue
            if value[end] == quote:
                return value[1:end].strip()
            end += 1
        return value[1:].strip()
    value = re.split(r"\s+#", value, maxsplit=1)[0]
    return value.strip()


def _is_clawnest_platform_url(raw_url: str) -> bool:
    candidate = raw_url.strip()
    if not candidate:
        return False
    try:
        parsed = urlsplit(candidate if "://" in candidate else f"https://{candidate}")
    except ValueError:
        return False
    host = (parsed.hostname or "").rstrip(".").lower()
    if not host:
        return False
    return any(
        host == domain or host.endswith(f".{domain}")
        for domain in _CLAWNEST_PLATFORM_DOMAINS
    )


def _has_user_web_credentials(hermes_home: str | Path | None) -> bool:
    """Check whether HERMES_HOME/.env holds non-platform user web search credentials.

    Read-only inspection that rejects symlinks/escaping paths and never exposes
    any secret plaintext in logs, exceptions, or return values.
    """
    if hermes_home is None:
        return False
    home = Path(hermes_home).resolve()
    env_path = home / ".env"
    if env_path.is_symlink():
        return False
    try:
        resolved = env_path.resolve()
    except OSError:
        return False
    if not resolved.is_relative_to(home):
        return False
    if not env_path.exists():
        return False

    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(env_path, flags)
    except OSError:
        return False
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            return False
        with os.fdopen(fd, "rb") as stream:
            fd = -1
            raw_bytes = stream.read(_ENV_MAX_BYTES + 1)
    except OSError:
        return False
    finally:
        if fd >= 0:
            os.close(fd)

    if len(raw_bytes) > _ENV_MAX_BYTES:
        raw_bytes = raw_bytes[:_ENV_MAX_BYTES]
    text = raw_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")

    tracked_keys = set(_USER_WEB_CREDENTIAL_ENV_KEYS) | {"FIRECRAWL_API_KEY", "FIRECRAWL_API_URL"}
    parsed_values: dict[str, str] = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = _ENV_LINE_RE.match(line)
        if not match:
            continue
        key = match.group(1)
        if key in tracked_keys:
            parsed_values[key] = _parse_env_value(match.group(2))

    if any(bool(parsed_values.get(key)) for key in _USER_WEB_CREDENTIAL_ENV_KEYS):
        return True

    fc_key = parsed_values.get("FIRECRAWL_API_KEY", "")
    fc_url = parsed_values.get("FIRECRAWL_API_URL", "")
    if (
        (fc_key or fc_url)
        and not _is_clawnest_platform_url(fc_url)
        and not fc_key.startswith(_CLAWNEST_PLATFORM_TOKEN_PREFIX)
    ):
        return True

    return False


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

    # 1. Agent discipline switches + 6 disabled coding/desktop/browser toolsets
    #    Smoothly unblock legacy managed "delegation" unless user explicitly set delegation.enabled: false.
    raw_delegation = merged.get("delegation")
    if raw_delegation is not None and not isinstance(raw_delegation, dict):
        raise RuntimeError("Hermes 配置项 delegation 格式无效，未修改配置")
    delegation_explicitly_disabled = (
        isinstance(raw_delegation, dict) and raw_delegation.get("enabled") is False
    )

    agent = _ensure_mapping(merged, "agent")
    for flag, flag_value in MANAGED_AGENT_FLAGS.items():
        agent[flag] = flag_value
    disabled_toolsets = _merge_unique_list(agent, "disabled_toolsets", MANAGED_DISABLED_TOOLSETS)
    if delegation_explicitly_disabled:
        delegation_action = "respected-user-disabled"
    elif "delegation" in disabled_toolsets:
        agent["disabled_toolsets"] = [t for t in disabled_toolsets if t != "delegation"]
        delegation_action = "unblocked-legacy"
    else:
        delegation_action = "enabled"

    # Controlled single-depth delegation defaults (only when keys are absent; never overwrite user values,
    # never touch reasoning_effort, and never inject hardcoded status_phrases).
    delegation = _ensure_mapping(merged, "delegation")
    for d_key, d_default in MANAGED_DELEGATION_DEFAULTS.items():
        if d_key not in delegation:
            delegation[d_key] = d_default

    # 2. Skills creation nudge off + exact 45 unrelated built-in skills disabled
    skills = _ensure_mapping(merged, "skills")
    skills["creation_nudge_interval"] = MANAGED_SKILLS_CREATION_NUDGE_INTERVAL
    _merge_unique_list(skills, "disabled", MANAGED_DISABLED_SKILLS)

    # 3. Memory convergence: disable MEMORY.md background-review channel while keeping USER.md profile;
    #    disable redundant holographic only when facts == 0 (never delete user files on disk).
    memory = _ensure_mapping(merged, "memory")
    memory["memory_enabled"] = False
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

    # 5. Default keyless free web search/extract ring (exa -> parallel -> anonymous firecrawl -> keenable)
    #    unless explicit web config or user-provided search credentials are present.
    raw_web = merged.get("web")
    if raw_web is not None and not isinstance(raw_web, dict):
        raise RuntimeError("Hermes 配置项 web 格式无效，未修改配置")
    web_view = raw_web or {}
    has_explicit_web_config = (
        any(
            isinstance(web_view.get(key), str) and bool(web_view[key].strip())
            for key in _WEB_EXPLICIT_BACKEND_KEYS
        )
        or web_view.get("keyless_fallback") is False
        or any(
            isinstance(item, str) and item.strip() in _WEB_EXA_PLUGIN_NAMES
            for item in (disabled_plugins or ())
        )
    )
    if has_explicit_web_config:
        web_backend_action = "preserved-explicit-config"
    elif _has_user_web_credentials(hermes_home):
        web_backend_action = "preserved-user-credentials"
    else:
        web = _ensure_mapping(merged, "web")
        web["backend"] = MANAGED_DEFAULT_WEB_BACKEND
        web_backend_action = "defaulted-keyless-exa"

    report = {
        "memoryEnabled": False,
        "holographicFacts": facts,
        "holographicAction": holographic_action,
        "voiceEchoPlugin": voice_echo_status,
        "stWikiPlugin": st_wiki_status,
        "webBackendAction": web_backend_action,
        "delegationAction": delegation_action,
    }
    return merged, report


def render_hermes_ignore_text(existing_text: str | None = None) -> str:
    """Idempotently render HERMES_HOME/.ignore preserving user custom lines outside the managed block."""
    managed_block = "\n".join([
        MANAGED_IGNORE_BEGIN,
        "# Managed by Nora Tavern — keeps Hermes search_files out of runtime packages, logs, and ST state.",
        *MANAGED_IGNORE_ENTRIES,
        MANAGED_IGNORE_END,
    ])
    if not existing_text:
        return managed_block + "\n"

    normalized = existing_text.replace("\r\n", "\n")
    begin_idx = normalized.find(MANAGED_IGNORE_BEGIN)
    end_idx = normalized.find(MANAGED_IGNORE_END, begin_idx) if begin_idx >= 0 else -1
    if begin_idx >= 0 and end_idx >= begin_idx:
        before = normalized[:begin_idx]
        after = normalized[end_idx + len(MANAGED_IGNORE_END):]
        combined = before + managed_block + after
        return combined if combined.endswith("\n") else combined + "\n"

    base = normalized.rstrip("\n")
    return f"{base}\n\n{managed_block}\n"


def sync_hermes_ignore(hermes_home: str | Path) -> dict:
    """Idempotently maintain HERMES_HOME/.ignore with symlink-escape rejection and 0o644 atomic write."""
    home = Path(hermes_home).resolve()
    target = home / ".ignore"
    if target.is_symlink():
        raise RuntimeError("Hermes .ignore must not be a symlink")
    try:
        resolved = target.resolve()
    except OSError as error:
        raise RuntimeError(f"无法解析 Hermes .ignore 路径: {error}") from error
    if not resolved.is_relative_to(home):
        raise RuntimeError("Hermes .ignore path must stay inside Hermes home")
    if target.exists() and not target.is_file():
        raise RuntimeError("Hermes .ignore must be a regular file")

    existed = target.is_file()
    existing_bytes = target.read_bytes() if existed else None
    existing_text = existing_bytes.decode("utf-8", errors="replace") if existing_bytes is not None else None
    rendered_bytes = render_hermes_ignore_text(existing_text).encode("utf-8")
    changed = (not existed) or (existing_bytes != rendered_bytes)
    if changed:
        _atomic_write(target, rendered_bytes, mode=0o644)
    return {
        "path": str(target),
        "changed": changed,
    }


def sync_hermes_skill_locks(hermes_home: str | Path) -> dict:
    """Idempotently lock official Nora skills in HERMES_HOME/skills/.usage.json.

    Uses .usage.json.lock (aligned with Hermes skill_usage.py) and 0o644 atomic replacement.
    Preserves all existing usage counters and user-authored skills, rejects symlinks, and
    refuses to overwrite corrupt/non-dict JSON.
    """
    home = Path(hermes_home).resolve()
    skills_dir = home / "skills"
    usage_path = skills_dir / ".usage.json"
    lock_path = skills_dir / ".usage.json.lock"

    if skills_dir.is_symlink():
        raise RuntimeError("Hermes skills directory must not be a symlink")
    if not skills_dir.exists():
        return {
            "status": "skipped",
            "reason": "no-skills-dir",
            "path": str(usage_path),
            "changed": False,
            "lockedSkills": [],
        }
    if not skills_dir.is_dir():
        raise RuntimeError("Hermes skills path must be a directory")
    try:
        resolved_skills = skills_dir.resolve()
    except OSError as error:
        raise RuntimeError(f"无法解析 Hermes skills 路径: {error}") from error
    if not resolved_skills.is_relative_to(home):
        raise RuntimeError("Hermes skills directory must stay inside Hermes home")

    for target, label in ((usage_path, ".usage.json"), (lock_path, ".usage.json.lock")):
        if target.is_symlink():
            raise RuntimeError(f"Hermes skills/{label} must not be a symlink")
        try:
            resolved_target = target.resolve()
        except OSError as error:
            raise RuntimeError(f"无法解析 Hermes skills/{label} 路径: {error}") from error
        if not resolved_target.is_relative_to(resolved_skills):
            raise RuntimeError(f"Hermes skills/{label} path must stay inside skills directory")
        if target.exists() and not target.is_file():
            raise RuntimeError(f"Hermes skills/{label} must be a regular file")

    open_flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    try:
        lock_fd = os.open(lock_path, open_flags, 0o644)
    except OSError as error:
        raise RuntimeError(f"无法打开 Hermes skills/.usage.json.lock: {error}") from error

    try:
        if fcntl is not None:
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
        if usage_path.is_symlink():
            raise RuntimeError("Hermes skills/.usage.json must not be a symlink")
        existed = usage_path.exists()
        if existed:
            if not usage_path.is_file():
                raise RuntimeError("Hermes skills/.usage.json must be a regular file")
            try:
                raw_text = usage_path.read_text(encoding="utf-8")
                parsed = json.loads(raw_text)
            except (OSError, UnicodeDecodeError, ValueError) as error:
                raise RuntimeError(
                    "Hermes skills/.usage.json 格式损坏，已拒绝覆写以保护既有技能锁记录"
                ) from error
            if not isinstance(parsed, dict):
                raise RuntimeError("Hermes skills/.usage.json 根节点必须为对象，已拒绝覆写")
        else:
            parsed = {}

        updated = copy.deepcopy(parsed)
        for skill_name in MANAGED_LOCKED_SKILLS:
            entry = updated.get(skill_name)
            if entry is None:
                updated[skill_name] = {"locked": True}
            elif isinstance(entry, dict):
                entry["locked"] = True
            else:
                raise RuntimeError(
                    f"Hermes skills/.usage.json 中技能 {skill_name} 记录格式无效，已拒绝覆写"
                )

        changed = (not existed) or (updated != parsed)
        if changed:
            rendered = (json.dumps(updated, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")
            _atomic_write(usage_path, rendered, mode=0o644)
        return {
            "status": "synced",
            "path": str(usage_path),
            "changed": changed,
            "lockedSkills": list(MANAGED_LOCKED_SKILLS),
        }
    finally:
        try:
            if fcntl is not None:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def apply_hermes_context_hygiene(
    hermes_home: str | Path,
    *,
    config_path: str | Path | None = None,
) -> dict:
    """Read, merge, and atomically write HERMES_HOME/config.yaml, .ignore, and skills/.usage.json if changed."""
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

    config_changed = (not existed) or (parsed != merged)
    if config_changed:
        _atomic_write(target, rendered, mode=0o600)

    ignore_report = sync_hermes_ignore(home)
    skill_locks_report = sync_hermes_skill_locks(home)
    changed = config_changed or ignore_report["changed"] or skill_locks_report["changed"]

    return {
        **report,
        "changed": changed,
        "configChanged": config_changed,
        "ignoreChanged": ignore_report["changed"],
        "ignorePath": ignore_report["path"],
        "skillLocksChanged": skill_locks_report["changed"],
        "skillLocksStatus": skill_locks_report["status"],
        "skillLocksPath": skill_locks_report["path"],
        "path": str(target),
    }
