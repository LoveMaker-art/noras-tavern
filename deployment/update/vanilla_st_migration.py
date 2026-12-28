"""Single-process smooth replacement from legacy 1.x Tavern (8799) to vanilla ST 1.20.1 (8000).

Implements US-002 deterministic controls:
- Explicit pre-authorization gate with four mandatory disclosures
- Single-instance exclusive lock & durable task tracking (dedupes concurrent triggers)
- Read-only preservation of legacy data directory (/opt/data/tavern-state/native)
- SHA-256 asset deduplication and conflict-preserving ``-legacy-<YYYYMMDD>`` copies
- Model whitelist merge into vanilla ``settings.json`` (never clobbering mobile theme or plugins)
- Union merge of ``secrets.json`` with strict ``0600`` permissions (never overwriting existing new keys)
- Zero mutation of protected Hermes files (SOUL.md, USER.md, greeting.md, Hermes main model)
- Atomic switch of supervisord, MCP config, nora-instance.json, and Liveware entries
- Automatic rollback to legacy 8799 on any start/health/CSRF failure within 60s
"""
from __future__ import annotations

import base64
from contextlib import contextmanager
import copy
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid
import zlib

try:
    import yaml
except ModuleNotFoundError:
    from io import StringIO as _StringIO
    from ruamel.yaml import YAML as _RuamelYAML, YAMLError as _RuamelYAMLError

    class _RuamelYamlShim:
        YAMLError = _RuamelYAMLError

        @staticmethod
        def safe_load(stream):
            return _RuamelYAML(typ="safe").load(stream)

        @staticmethod
        def safe_dump(data, stream=None, **kwargs):
            y = _RuamelYAML(typ="safe")
            y.allow_unicode = bool(kwargs.get("allow_unicode", True))
            y.default_flow_style = False
            if stream is not None:
                y.dump(data, stream)
                return None
            buf = _StringIO()
            y.dump(data, buf)
            return buf.getvalue()

    yaml = _RuamelYamlShim()


HERE = Path(__file__).resolve().parent
INSTALLER_DIR = HERE.parent / "installer"
if not (INSTALLER_DIR / "vanilla_st_template.py").is_file():
    INSTALLER_DIR = HERE.parent / "install"

FOUR_DISCLOSURES = (
    "酒馆底座将切换为官方零魔改原版 SillyTavern（端口 8000）；",
    "旧版酒馆数据目录原地只读留存绝不删除，角色卡、聊天记录、世界书、预设与模型配置将无损迁入新目录；",
    "旧 Tavern 与 Story Profile 两个 Liveware 入口将被注销，并新建单一 SillyTavern 入口；",
    "故事档案（Story Profile）网页在灰度期暂下线升级，老用户既有 SOUL.md 与 USER.md 完整保留不被清空。",
)

STANDARD_MIGRATION_SUBDIRS = (
    "characters",
    "chats",
    "worlds",
    "User Avatars",
    "backgrounds",
    "OpenAI Settings",
    "NovelAI Settings",
    "KoboldAI Settings",
    "TextGen Settings",
    "instruct",
    "context",
    "sysprompt",
    "reasoning",
)

TOP_LEVEL_MODEL_WHITELIST = (
    "main_api",
    "api_server",
    "proxies",
    "selected_proxy",
)

# Verified against SillyTavern 1.20.1 upstream baseline.
OAI_MODEL_WHITELIST = (
    "chat_completion_source",
    "custom_url",
    "custom_model",
    "openai_model",
    "claude_model",
    "google_model",
    "vertexai_model",
    "ai21_model",
    "mistralai_model",
    "cohere_model",
    "perplexity_model",
    "groq_model",
    "chutes_model",
    "siliconflow_model",
    "siliconflow_endpoint",
    "minimax_model",
    "minimax_endpoint",
    "electronhub_model",
    "nanogpt_model",
    "nanogpt_provider",
    "deepseek_model",
    "aimlapi_model",
    "xai_model",
    "pollinations_model",
    "pollinations_endpoint",
    "cometapi_model",
    "moonshot_model",
    "fireworks_model",
    "zai_model",
    "zai_endpoint",
    "workers_ai_model",
    "workers_ai_account_id",
    "azure_base_url",
    "azure_deployment_name",
    "azure_api_version",
    "azure_openai_model",
    "openrouter_model",
    "openrouter_use_fallback",
    "openrouter_providers",
    "openrouter_allow_fallbacks",
    "reverse_proxy",
    "proxy_password",
    "custom_include_body",
    "custom_exclude_body",
    "custom_include_headers",
    "vertexai_auth_mode",
    "vertexai_region",
    "vertexai_express_project_id",
    "openai_max_context",
    "openai_max_tokens",
    "stream_openai",
)

NORA_ONLY_SECRET_KEYS = frozenset({"api_key_nora_mvu"})

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_MVU_RUNTIME_SCRIPT_RE = re.compile(
    r"MagicalAstrogy/MagVarUpdate(?:@[^/'\"\s]+)?/artifact/bundle\.js",
    re.IGNORECASE,
)


def _parse_png_chunks(data: bytes) -> list[tuple[bytes, bytes]] | None:
    if not data.startswith(_PNG_SIGNATURE):
        return None
    chunks: list[tuple[bytes, bytes]] = []
    offset = len(_PNG_SIGNATURE)
    saw_iend = False
    while offset < len(data):
        if offset + 12 > len(data):
            return None
        length = struct.unpack(">I", data[offset:offset + 4])[0]
        chunk_type = data[offset + 4:offset + 8]
        chunk_end = offset + 8 + length
        if chunk_end + 4 > len(data):
            return None
        chunk_data = data[offset + 8:chunk_end]
        stored_crc = struct.unpack(">I", data[chunk_end:chunk_end + 4])[0]
        calc_crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        if stored_crc != calc_crc:
            return None
        chunks.append((chunk_type, chunk_data))
        offset = chunk_end + 4
        if chunk_type == b"IEND":
            saw_iend = True
            break
    return chunks if saw_iend else None


def _encode_png_chunks(chunks: list[tuple[bytes, bytes]]) -> bytes:
    out = bytearray(_PNG_SIGNATURE)
    for chunk_type, chunk_data in chunks:
        crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        out.extend(struct.pack(">I", len(chunk_data)))
        out.extend(chunk_type)
        out.extend(chunk_data)
        out.extend(struct.pack(">I", crc))
    return bytes(out)


def _decode_png_text_chunk(chunk_data: bytes) -> tuple[str, str] | None:
    sep = chunk_data.find(b"\x00")
    if sep <= 0:
        return None
    try:
        keyword = chunk_data[:sep].decode("latin-1")
        text = chunk_data[sep + 1:].decode("latin-1")
    except UnicodeDecodeError:
        return None
    return keyword, text


def _encode_png_text_chunk(keyword: str, text: str) -> bytes:
    return keyword.encode("latin-1") + b"\x00" + text.encode("latin-1")


def _decode_card_base64_json(text: str) -> dict | None:
    cleaned = "".join(text.split())
    if not cleaned:
        return None
    pad = (-len(cleaned)) % 4
    if pad:
        cleaned += "=" * pad
    try:
        raw = base64.b64decode(cleaned)
        parsed = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _encode_card_base64_json(card: dict) -> str:
    encoded = json.dumps(card, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return base64.b64encode(encoded).decode("ascii")


def _card_data_section(card: dict) -> dict:
    data = card.get("data")
    return data if isinstance(data, dict) else card


def _collect_script_nodes(items, out: list[dict]) -> None:
    if not isinstance(items, list):
        return
    for item in items:
        if not isinstance(item, dict):
            continue
        item_type = item.get("type")
        if item_type == "folder":
            _collect_script_nodes(item.get("scripts"), out)
            _collect_script_nodes(item.get("value"), out)
        elif item_type == "script" and isinstance(item.get("value"), dict):
            out.append(item["value"])
        elif item_type == "script" or "content" in item or "enabled" in item:
            out.append(item)


def _collect_tavern_helper_scripts(extensions: dict) -> list[dict]:
    scripts_out: list[dict] = []
    if "tavern_helper" in extensions:
        helper = extensions.get("tavern_helper")
        if isinstance(helper, dict):
            _collect_script_nodes(helper.get("scripts"), scripts_out)
        elif isinstance(helper, list):
            for entry in helper:
                if isinstance(entry, list) and len(entry) >= 2 and entry[0] == "scripts":
                    _collect_script_nodes(entry[1], scripts_out)
    elif isinstance(extensions.get("TavernHelper_scripts"), list):
        _collect_script_nodes(extensions.get("TavernHelper_scripts"), scripts_out)
    return scripts_out


def restore_suppressed_mvu_card_dict(card: dict) -> tuple[dict, bool]:
    """Restore 1.x-suppressed embedded tavern_helper scripts on a target card copy.

    Only mutates cards carrying ``nora_mvu_compatibility.embedded_runtime_suppressed: true``.
    Normal cards without this marker are returned untouched with ``changed=False``.
    """
    if not isinstance(card, dict):
        return card, False
    extensions = _card_data_section(card).get("extensions")
    if not isinstance(extensions, dict):
        return card, False
    compat = extensions.get("nora_mvu_compatibility")
    if not (isinstance(compat, dict) and compat.get("embedded_runtime_suppressed") is True):
        return card, False

    restored = copy.deepcopy(card)
    restored_ext = _card_data_section(restored)["extensions"]
    scripts = _collect_tavern_helper_scripts(restored_ext)
    disabled = [script for script in scripts if script.get("enabled") is False]
    mvu_disabled = [
        script for script in disabled
        if _MVU_RUNTIME_SCRIPT_RE.search(str(script.get("content") or ""))
    ]
    targets = mvu_disabled if mvu_disabled else disabled
    for script in targets:
        script["enabled"] = True

    restored_compat = restored_ext.get("nora_mvu_compatibility")
    if isinstance(restored_compat, dict):
        restored_compat.pop("embedded_runtime_suppressed", None)
        if restored_compat.get("managed_runtime") is True:
            restored_compat.pop("managed_runtime", None)
        if not (set(restored_compat.keys()) - {"schema"}):
            restored_ext.pop("nora_mvu_compatibility", None)
    return restored, True


def restore_suppressed_mvu_card_bytes(raw_bytes: bytes, suffix: str) -> bytes | None:
    """Return restored PNG/JSON bytes for a 1.x suppressed MVU card, or None if unchanged."""
    ext = suffix.lower()
    if ext == ".png":
        chunks = _parse_png_chunks(raw_bytes)
        if chunks is None:
            return None
        new_chunks: list[tuple[bytes, bytes]] = []
        any_changed = False
        for chunk_type, chunk_data in chunks:
            if chunk_type == b"tEXt":
                decoded_text = _decode_png_text_chunk(chunk_data)
                if decoded_text is not None:
                    keyword, text = decoded_text
                    if keyword.lower() in ("chara", "ccv3"):
                        card = _decode_card_base64_json(text)
                        if card is not None:
                            restored_card, changed = restore_suppressed_mvu_card_dict(card)
                            if changed:
                                new_b64 = _encode_card_base64_json(restored_card)
                                chunk_data = _encode_png_text_chunk(keyword, new_b64)
                                any_changed = True
            new_chunks.append((chunk_type, chunk_data))
        return _encode_png_chunks(new_chunks) if any_changed else None

    if ext == ".json":
        try:
            card = json.loads(raw_bytes.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None
        if not isinstance(card, dict):
            return None
        restored_card, changed = restore_suppressed_mvu_card_dict(card)
        if not changed:
            return None
        return (json.dumps(restored_card, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    return None


def _card_has_regex_scripts(card: dict) -> bool:
    if not isinstance(card, dict):
        return False
    extensions = _card_data_section(card).get("extensions")
    if not isinstance(extensions, dict):
        return False
    regex_scripts = extensions.get("regex_scripts")
    return isinstance(regex_scripts, list) and len(regex_scripts) > 0


def _card_has_tavern_helper_scripts(card: dict) -> bool:
    if not isinstance(card, dict):
        return False
    extensions = _card_data_section(card).get("extensions")
    if not isinstance(extensions, dict):
        return False
    return len(_collect_tavern_helper_scripts(extensions)) > 0


def _read_card_dict_from_file(path: Path) -> dict | None:
    ext = path.suffix.lower()
    if ext not in (".png", ".json"):
        return None
    try:
        raw_bytes = path.read_bytes()
    except OSError:
        return None
    if ext == ".png":
        chunks = _parse_png_chunks(raw_bytes)
        if chunks is None:
            return None
        parsed_by_key: dict[str, dict] = {}
        for chunk_type, chunk_data in chunks:
            if chunk_type != b"tEXt":
                continue
            decoded_text = _decode_png_text_chunk(chunk_data)
            if decoded_text is None:
                continue
            keyword, text = decoded_text
            key_lower = keyword.lower()
            if key_lower in ("chara", "ccv3") and key_lower not in parsed_by_key:
                card = _decode_card_base64_json(text)
                if card is not None:
                    parsed_by_key[key_lower] = card
        # Match SillyTavern character-card-parser.js precedence: ccv3 overrides chara.
        return parsed_by_key.get("ccv3") or parsed_by_key.get("chara")

    try:
        card = json.loads(raw_bytes.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return card if isinstance(card, dict) else None


def _card_file_has_regex_scripts(path: Path) -> bool:
    card = _read_card_dict_from_file(path)
    return _card_has_regex_scripts(card) if card is not None else False


def _card_file_has_tavern_helper_scripts(path: Path) -> bool:
    card = _read_card_dict_from_file(path)
    return _card_has_tavern_helper_scripts(card) if card is not None else False


def collect_character_regex_avatars(character_files) -> list[str]:
    """Return deduplicated avatar filenames for character cards carrying non-empty regex_scripts."""
    avatars: list[str] = []
    seen: set[str] = set()
    for item in character_files or ():
        path = Path(item)
        if not path.is_file():
            continue
        if _card_file_has_regex_scripts(path):
            avatar = path.name
            if avatar and avatar not in seen:
                seen.add(avatar)
                avatars.append(avatar)
    return avatars


def collect_character_tavern_helper_avatars(character_files) -> list[str]:
    """Return deduplicated avatar filenames for character cards carrying non-empty tavern_helper scripts."""
    avatars: list[str] = []
    seen: set[str] = set()
    for item in character_files or ():
        path = Path(item)
        if not path.is_file():
            continue
        if _card_file_has_tavern_helper_scripts(path):
            avatar = path.name
            if avatar and avatar not in seen:
                seen.add(avatar)
                avatars.append(avatar)
    return avatars


def _dedupe_str_list(entries) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    if not isinstance(entries, list):
        return out
    for entry in entries:
        if isinstance(entry, str) and entry.strip() and entry not in seen:
            seen.add(entry)
            out.append(entry)
    return out


def merge_tavern_helper_allowed_characters(settings: dict, avatars) -> tuple[dict, list[str]]:
    """Incrementally merge character avatars into extension_settings.tavern_helper.script.{enabled,popuped}.characters.

    Only creates/updates ``tavern_helper`` when ``avatars`` is non-empty, preserves all
    existing ``tavern_helper`` keys, and never overwrites user-disabled global switches
    (``render.enabled = False`` or ``script.enabled.global = False``).
    """
    merged = copy.deepcopy(settings) if isinstance(settings, dict) else {}
    incoming = _dedupe_str_list(list(avatars or ()))
    if not incoming:
        return merged, []

    ext_settings = merged.setdefault("extension_settings", {})
    if not isinstance(ext_settings, dict):
        ext_settings = {}
        merged["extension_settings"] = ext_settings

    th = ext_settings.get("tavern_helper")
    if not isinstance(th, dict):
        th = {}
        ext_settings["tavern_helper"] = th

    script = th.get("script")
    if not isinstance(script, dict):
        script = {}
        th["script"] = script

    enabled = script.get("enabled")
    if not isinstance(enabled, dict):
        enabled = {}
        script["enabled"] = enabled

    popuped = script.get("popuped")
    if not isinstance(popuped, dict):
        popuped = {}
        script["popuped"] = popuped

    enabled_chars = _dedupe_str_list(enabled.get("characters"))
    enabled_seen = set(enabled_chars)
    added: list[str] = []
    for avatar in incoming:
        if avatar not in enabled_seen:
            enabled_seen.add(avatar)
            enabled_chars.append(avatar)
            added.append(avatar)
    enabled["characters"] = enabled_chars

    popuped_chars = _dedupe_str_list(popuped.get("characters"))
    popuped_seen = set(popuped_chars)
    for avatar in incoming:
        if avatar not in popuped_seen:
            popuped_seen.add(avatar)
            popuped_chars.append(avatar)
    popuped["characters"] = popuped_chars

    return merged, added


def merge_character_allowed_regex(settings: dict, avatars) -> tuple[dict, list[str]]:
    """Merge character avatar filenames into extension_settings.character_allowed_regex (deduplicated)."""
    merged = copy.deepcopy(settings) if isinstance(settings, dict) else {}
    incoming = [str(a) for a in (avatars or ()) if isinstance(a, str) and a.strip()]
    if not incoming:
        return merged, []

    ext_settings = merged.setdefault("extension_settings", {})
    if not isinstance(ext_settings, dict):
        ext_settings = {}
        merged["extension_settings"] = ext_settings

    raw_existing = ext_settings.get("character_allowed_regex")
    existing_list = raw_existing if isinstance(raw_existing, list) else []
    deduped: list[str] = []
    seen: set[str] = set()
    for entry in existing_list:
        if isinstance(entry, str) and entry.strip() and entry not in seen:
            seen.add(entry)
            deduped.append(entry)

    added: list[str] = []
    for avatar in incoming:
        if avatar not in seen:
            seen.add(avatar)
            deduped.append(avatar)
            added.append(avatar)

    ext_settings["character_allowed_regex"] = deduped
    return merged, added


def redact_error(error: object) -> str:
    text = getattr(error, "stderr", None) or str(error)
    if isinstance(text, bytes):
        text = text.decode("utf-8", errors="replace")
    text = re.sub(r"eyJ[A-Za-z0-9_.-]+|sk-[A-Za-z0-9_-]+", "<REDACTED>", text)
    text = re.sub(r"(?i)(bearer|access[_-]?token|token)([\s=:\"']+)[^\s\"',}]+", r"\1\2<REDACTED>", text)
    return text.strip()[:1200]


def _load_template_module():
    path = INSTALLER_DIR / "vanilla_st_template.py"
    spec = importlib.util.spec_from_file_location("nora_vanilla_st_template", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载原版 ST 模板模块：{path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ServiceManagerUnavailableError(RuntimeError):
    code = "SERVICE_MANAGER_UNAVAILABLE"


class _DropinVanillaService:
    """Manage a drop-in supervisord unit (sillytavern-vanilla.conf) on ClawNest 1.x pods.

    Used when legacy 8799 is owned by native_lifecycle.py rather than an existing supervisord
    program, while supervisord watches ``<install_root>/.clawling/supervisord/*.conf``.
    """

    def __init__(self, conf_path: Path, socket_path: str, *, name: str = "sillytavern-vanilla", log_path: Path | None = None, sm_mod=None):
        import xmlrpc.client
        self.file = Path(conf_path)
        self.name = name
        self.socket_path = socket_path
        self.log_path = Path(log_path) if log_path else None
        transport = sm_mod.UnixTransport(socket_path)
        self.rpc = xmlrpc.client.ServerProxy("http://localhost/RPC2", transport=transport).supervisor

    def snapshot(self) -> dict:
        descriptor = {"file": str(self.file), "name": self.name, "kind": "supervisord-dropin"}
        if self.file.is_file():
            return {
                "descriptor": descriptor,
                "existed": True,
                "text": self.file.read_text(encoding="utf-8"),
                "mode": self.file.stat().st_mode & 0o777,
            }
        return {"descriptor": descriptor, "existed": False, "text": "", "mode": 0o644}

    def _reload_and_sync_group(self) -> None:
        result = self.rpc.reloadConfig()
        if not (isinstance(result, (list, tuple)) and result and isinstance(result[0], (list, tuple)) and len(result[0]) == 3):
            return
        added, changed, removed = result[0]
        if self.name in removed or self.name in changed:
            try:
                self.rpc.stopProcessGroup(self.name, True)
            except Exception:
                pass
            try:
                self.rpc.removeProcessGroup(self.name)
            except Exception:
                pass
        if self.name in added or self.name in changed:
            try:
                self.rpc.addProcessGroup(self.name)
            except Exception:
                pass

    def node_text(self, command: list[str], directory: str) -> str:
        lines = [
            f"[program:{self.name}]",
            f"command={shlex.join(command)}",
            f"directory={directory}",
            "autostart=true",
            "autorestart=true",
            "startsecs=5",
            "stopasgroup=true",
            "killasgroup=true",
            "stopwaitsecs=20",
            'environment=NODE_ENV="production"',
        ]
        if self.log_path is not None:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            lines.extend([
                f"stdout_logfile={self.log_path}",
                "stdout_logfile_maxbytes=5MB",
                "stdout_logfile_backups=2",
                "redirect_stderr=true",
            ])
        return "\n".join(lines) + "\n"

    def install_text(self, text: str, *, mode: int = 0o644, **_kw) -> None:
        _atomic_write_bytes(self.file, text.encode("utf-8"), mode=mode)
        self._reload_and_sync_group()

    def stop(self) -> None:
        try:
            info = self.rpc.getProcessInfo(self.name)
            state = str(info.get("statename", "")).lower()
            if state in ("running", "starting"):
                self.rpc.stopProcess(self.name, True)
        except Exception:
            pass

    def start(self) -> int:
        try:
            state = str(self.rpc.getProcessInfo(self.name).get("statename", "")).lower()
        except Exception:
            self._reload_and_sync_group()
            state = str(self.rpc.getProcessInfo(self.name).get("statename", "")).lower()
        if state not in ("running", "starting"):
            self.rpc.startProcess(self.name, True)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            info = self.rpc.getProcessInfo(self.name)
            if str(info.get("statename", "")).lower() == "running" and info.get("pid"):
                return int(info["pid"])
            time.sleep(0.2)
        raise RuntimeError("原版 SillyTavern 托管进程未能在 30 秒内进入运行态")

    def restore(self, snap: dict) -> None:
        if isinstance(snap, dict) and snap.get("existed") and snap.get("text") is not None:
            _atomic_write_bytes(self.file, snap["text"].encode("utf-8"), mode=snap.get("mode", 0o644))
        else:
            self.file.unlink(missing_ok=True)
        self._reload_and_sync_group()


def _discover_clawnest_dropin_service(
    install_root: Path,
    *,
    vanilla_data: Path,
    sm_mod,
    manager_config: str | Path | None = None,
    require_legacy_lifecycle: bool = True,
    hermes_home: Path | None = None,
) -> _DropinVanillaService | None:
    """Detect ClawNest container layout: supervisord watches <install_root>/.clawling/supervisord/*.conf."""
    if require_legacy_lifecycle:
        native_lifecycle = install_root / "apps/tavern-runtime/native_lifecycle.py"
        if not native_lifecycle.is_file():
            return None
    if manager_config is None:
        try:
            argv = Path("/proc/1/cmdline").read_bytes().split(b"\0")
        except OSError:
            return None
        if not argv or Path(os.fsdecode(argv[0])).name != "supervisord":
            return None
        values = [os.fsdecode(value) for value in argv if value]
        manager_config = next(
            (values[index + 1] for index, value in enumerate(values[:-1]) if value in ("-c", "--configuration")),
            None,
        )
        if not manager_config:
            return None
    main_cfg = Path(manager_config)
    if not main_cfg.is_file():
        return None
    document = sm_mod.parse(main_cfg.read_text(encoding="utf-8"))
    socket_path = document.get("unix_http_server", "file", fallback="").strip()
    if not socket_path:
        return None
    include_patterns = shlex.split(document.get("include", "files", fallback=""))
    candidate_dirs = [(install_root / ".clawling/supervisord").resolve()]
    if hermes_home is not None:
        hh_dir = (Path(hermes_home) / ".clawling/supervisord").resolve()
        if hh_dir not in candidate_dirs:
            candidate_dirs.append(hh_dir)
    target_dir = None
    for candidate in candidate_dirs:
        for pattern in include_patterns:
            pat_path = Path(pattern)
            if not pat_path.is_absolute():
                pat_path = (main_cfg.parent / pat_path).resolve()
            if pat_path.parent.resolve() == candidate:
                target_dir = candidate
                break
        if target_dir is not None:
            break
    if target_dir is None:
        return None
    target_dir.mkdir(parents=True, exist_ok=True)
    log_path = install_root / "tavern-state/vanilla-st-runtime/logs/server.log"
    return _DropinVanillaService(
        target_dir / "sillytavern-vanilla.conf",
        socket_path,
        name="sillytavern-vanilla",
        log_path=log_path,
        sm_mod=sm_mod,
    )


def _run_legacy_native_lifecycle(
    install_root: Path,
    hermes_home: Path,
    operation: str,
    *,
    port: int | None = None,
) -> None:
    app_dir = install_root / "apps/tavern-runtime"
    script = app_dir / "native_lifecycle.py"
    contract_file = app_dir / "native-runtime.json"
    # When running inside a delegated update operation (NORA_OPERATION_* active),
    # spawning native_lifecycle.py as a CLI subprocess inherits the parent update's
    # operation-control socket and gets rejected with OPERATION_CAPABILITY_REJECTED.
    # Mirror update.py's standalone_runtime() pattern: invoke NativeRuntime in-process
    # when the full contract is present, and strip NORA_OPERATION_* in the subprocess fallback.
    if operation in ("stop", "start") and script.is_file() and contract_file.is_file():
        spec = importlib.util.spec_from_file_location("nora_legacy_native_lifecycle_inproc", script)
        if spec and spec.loader:
            module = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = module
            spec.loader.exec_module(module)
            if hasattr(module, "RuntimeContract") and hasattr(module, "NativeRuntime"):
                contract = module.RuntimeContract.from_dict(json.loads(contract_file.read_text(encoding="utf-8")))
                runtime = module.NativeRuntime(install_root, app_dir, install_root / "tavern-state", contract)
                if operation == "stop":
                    runtime.stop_run()
                else:
                    runtime.start(port=int(port or 8799))
                return
    cmd = [sys.executable, "-B", str(script), operation]
    if operation != "stop" and port is not None:
        cmd.extend(["--port", str(int(port))])
    env = {
        **{k: v for k, v in os.environ.items() if not k.startswith("NORA_OPERATION_")},
        "HERMES_HOME": str(hermes_home),
        "TAVERN_DATA_ROOT": str(install_root),
        "TAVERN_STATE_DIR": str(install_root / "tavern-state"),
        "TAVERN_APP_DIR": str(app_dir),
    }
    res = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=60, check=False)
    if res.returncode != 0:
        raise RuntimeError(redact_error(res.stderr or res.stdout or f"native_lifecycle {operation} exit {res.returncode}"))


def _load_service_manager_module():
    candidates = (
        HERE / "service_manager.py",
        HERE.parent / "shared/service_manager.py",
    )
    for path in candidates:
        if path.is_file():
            spec = importlib.util.spec_from_file_location("nora_vanilla_service_manager", path)
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                return module
    raise RuntimeError("无法加载 service_manager.py")


def _load_liveware_module():
    candidates = (
        HERE / "liveware_integration.py",
        HERE.parent / "shared/liveware_integration.py",
    )
    for path in candidates:
        if path.is_file():
            spec = importlib.util.spec_from_file_location("nora_vanilla_liveware", path)
            if spec and spec.loader:
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                return module
    raise RuntimeError("无法加载 liveware_integration.py")


def _atomic_write_bytes(path: Path, data: bytes, mode: int = 0o600) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix="." + path.name + ".", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def _atomic_write_json(path: Path, payload: dict, mode: int = 0o600) -> None:
    encoded = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _atomic_write_bytes(path, encoded, mode=mode)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


@contextmanager
def migration_lock(state_dir: str | Path, name: str = "vanilla-st-migration.lock"):
    """Non-blocking single-instance exclusive lock for 2.0 replacement."""
    state_dir = Path(state_dir)
    state_dir.mkdir(parents=True, exist_ok=True)
    lock_path = state_dir / name
    handle = lock_path.open("a+b")
    acquired = False
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            if lock_path.stat().st_size == 0:
                handle.write(b"\0")
                handle.flush()
            handle.seek(0)
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                acquired = True
            except OSError:
                acquired = False
        else:
            import fcntl
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
            except BlockingIOError:
                acquired = False
        yield acquired
    finally:
        if acquired:
            try:
                if os.name == "nt":
                    import msvcrt
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
        handle.close()


def _read_json_safe(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _check_no_inflight_update(install_root: Path) -> None:
    tx_path = install_root / "tavern-updates/transaction.json"
    if not tx_path.is_file():
        return
    record = _read_json_safe(tx_path)
    status = str(record.get("status") or "")
    if status and status not in ("committed", "restored", "rolled_back", "completed"):
        raise RuntimeError(f"检测到在途系统更新任务（状态：{status}），请等待该任务结束后再执行 2.0 替换。")


def migrate_standard_assets(
    legacy_user_dir: Path,
    target_user_dir: Path,
    *,
    date_tag: str | None = None,
    migrated_character_files: list[Path] | None = None,
) -> dict:
    """Copy standard ST assets read-only from legacy to target with SHA-256 dedupe & conflict preservation."""
    ymd = date_tag or dt.date.today().strftime("%Y%m%d")
    counts = {
        "characters": 0,
        "chats": 0,
        "worlds": 0,
        "avatars": 0,
        "backgrounds": 0,
        "presets": 0,
        "other": 0,
        "duplicatesSkipped": 0,
        "conflictsRenamed": 0,
        "mvuCardsRestored": 0,
    }
    category_map = {
        "characters": "characters",
        "chats": "chats",
        "worlds": "worlds",
        "User Avatars": "avatars",
        "backgrounds": "backgrounds",
        "OpenAI Settings": "presets",
        "NovelAI Settings": "presets",
        "KoboldAI Settings": "presets",
        "TextGen Settings": "presets",
    }

    legacy_root = legacy_user_dir.resolve()
    target_root = target_user_dir.resolve()
    if not legacy_root.is_dir():
        return counts

    for subdir in STANDARD_MIGRATION_SUBDIRS:
        src_base = legacy_root / subdir
        if not src_base.is_dir() or src_base.is_symlink():
            continue
        bucket = category_map.get(subdir, "other")
        for item in sorted(src_base.rglob("*")):
            if item.is_symlink() or not item.is_file():
                continue
            resolved = item.resolve()
            if not resolved.is_relative_to(legacy_root):
                continue
            rel = item.relative_to(legacy_root)
            dst = target_root / rel
            dst.parent.mkdir(parents=True, exist_ok=True)

            restored_bytes: bytes | None = None
            if subdir == "characters" and item.suffix.lower() in (".png", ".json"):
                raw_bytes = item.read_bytes()
                src_hash = hashlib.sha256(raw_bytes).hexdigest()
                restored_bytes = restore_suppressed_mvu_card_bytes(raw_bytes, item.suffix)
                effective_hash = (
                    hashlib.sha256(restored_bytes).hexdigest()
                    if restored_bytes is not None
                    else src_hash
                )
            else:
                src_hash = _sha256_file(item)
                effective_hash = src_hash

            target_path: Path | None = None
            if not dst.exists():
                if restored_bytes is not None:
                    _atomic_write_bytes(dst, restored_bytes, mode=0o644)
                    counts["mvuCardsRestored"] += 1
                else:
                    shutil.copy2(item, dst)
                counts[bucket] += 1
                target_path = dst
            else:
                dst_hash = _sha256_file(dst) if dst.is_file() else None
                if dst_hash == effective_hash:
                    counts["duplicatesSkipped"] += 1
                    target_path = dst
                elif restored_bytes is not None and dst_hash == src_hash:
                    # Target already holds an un-restored legacy copy from an earlier migration: repair target copy in-place.
                    _atomic_write_bytes(dst, restored_bytes, mode=0o644)
                    counts["duplicatesSkipped"] += 1
                    counts["mvuCardsRestored"] += 1
                    target_path = dst
                else:
                    # Conflict with different content: keep both by appending -legacy-<YYYYMMDD>
                    stem, suffix = dst.stem, dst.suffix
                    candidate = dst.with_name(f"{stem}-legacy-{ymd}{suffix}")
                    counter = 2
                    while candidate.exists():
                        cand_hash = _sha256_file(candidate) if candidate.is_file() else None
                        if cand_hash == effective_hash:
                            counts["duplicatesSkipped"] += 1
                            target_path = candidate
                            candidate = None
                            break
                        if restored_bytes is not None and cand_hash == src_hash:
                            _atomic_write_bytes(candidate, restored_bytes, mode=0o644)
                            counts["duplicatesSkipped"] += 1
                            counts["mvuCardsRestored"] += 1
                            target_path = candidate
                            candidate = None
                            break
                        candidate = dst.with_name(f"{stem}-legacy-{ymd}-{counter}{suffix}")
                        counter += 1
                    if candidate is not None:
                        if restored_bytes is not None:
                            _atomic_write_bytes(candidate, restored_bytes, mode=0o644)
                            counts["mvuCardsRestored"] += 1
                        else:
                            shutil.copy2(item, candidate)
                        counts[bucket] += 1
                        counts["conflictsRenamed"] += 1
                        target_path = candidate

            if (
                subdir == "characters"
                and migrated_character_files is not None
                and target_path is not None
                and target_path.parent == target_root / "characters"
            ):
                migrated_character_files.append(target_path)
    return counts


def merge_model_settings_whitelist(template_settings: dict, legacy_settings: dict) -> tuple[dict, str]:
    """Merge ONLY whitelisted model connection & selected-model fields into vanilla settings.

    Never copies ``extension_settings`` (preventing legacy ``nora_ui`` or disabled-list pollution)
    and never overwrites vanilla mobile ``power_user`` styling.
    """
    merged = copy.deepcopy(template_settings)
    if not isinstance(legacy_settings, dict) or not legacy_settings:
        return merged, "none"

    copied_any = False
    for key in TOP_LEVEL_MODEL_WHITELIST:
        if key in legacy_settings and legacy_settings[key] not in (None, "", []):
            merged[key] = copy.deepcopy(legacy_settings[key])
            if key in ("api_server", "proxies"):
                copied_any = True

    legacy_oai = legacy_settings.get("oai_settings")
    if isinstance(legacy_oai, dict):
        target_oai = merged.setdefault("oai_settings", {})
        for key in OAI_MODEL_WHITELIST:
            if key in legacy_oai and legacy_oai[key] not in (None, ""):
                target_oai[key] = copy.deepcopy(legacy_oai[key])
                if key.endswith("_model") or key in ("custom_url", "azure_base_url", "reverse_proxy"):
                    copied_any = True

    if copied_any:
        return merged, "merged"

    # Legacy user might only have Nora-specific model profiles without standard ST fields
    nora_ui = (legacy_settings.get("extension_settings") or {}).get("nora_ui")
    if isinstance(nora_ui, dict) and (nora_ui.get("modelProfiles") or nora_ui.get("activeModel")):
        return merged, "needs-reselect"
    return merged, "none"


def _has_nonempty_secret(value) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, list):
        return any(isinstance(entry, dict) and str(entry.get("value") or "").strip() for entry in value)
    return bool(value)


def merge_secrets_union(legacy_secrets_path: Path, target_secrets_path: Path) -> dict:
    """Union-merge secrets.json: preserve existing target keys, add missing legacy keys, chmod 0600."""
    target_data = _read_json_safe(target_secrets_path) if target_secrets_path.is_file() else {}
    legacy_data = _read_json_safe(legacy_secrets_path) if legacy_secrets_path.is_file() else {}

    merged = copy.deepcopy(target_data)
    added_keys: list[str] = []
    preserved_keys: list[str] = []

    for key, value in legacy_data.items():
        if key in NORA_ONLY_SECRET_KEYS:
            continue
        if not _has_nonempty_secret(value):
            continue
        if key in merged and _has_nonempty_secret(merged[key]):
            preserved_keys.append(key)
            continue
        merged[key] = copy.deepcopy(value)
        added_keys.append(key)

    for forbidden in NORA_ONLY_SECRET_KEYS:
        merged.pop(forbidden, None)

    if merged or target_secrets_path.is_file():
        _atomic_write_json(target_secrets_path, merged, mode=0o600)
    return {"addedCount": len(added_keys), "preservedCount": len(preserved_keys)}


def verify_vanilla_st_health(port: int, *, timeout_seconds: float = 60.0, poll_interval: float = 0.5) -> dict:
    """Poll vanilla ST standard /version and /csrf-token endpoints on 127.0.0.1."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + max(0.1, float(timeout_seconds))
    last_error = "vanilla ST did not respond before timeout"
    while True:
        try:
            req_ver = urllib.request.Request(
                f"http://127.0.0.1:{int(port)}/version",
                headers={"Accept": "application/json", "Cache-Control": "no-store"},
            )
            with opener.open(req_ver, timeout=5) as res:
                if res.status != 200:
                    raise RuntimeError(f"/version status {res.status}")
                ver_data = json.loads(res.read(65536))
            pkg_version = str((ver_data or {}).get("pkgVersion") or "")
            if not pkg_version:
                raise RuntimeError("/version missing pkgVersion")

            req_csrf = urllib.request.Request(
                f"http://127.0.0.1:{int(port)}/csrf-token",
                headers={"Accept": "application/json", "Cache-Control": "no-store"},
            )
            with opener.open(req_csrf, timeout=5) as res:
                if res.status != 200:
                    raise RuntimeError(f"/csrf-token status {res.status}")
                csrf_data = json.loads(res.read(65536))
            token = str((csrf_data or {}).get("token") or "")
            if not token:
                raise RuntimeError("/csrf-token missing token")
            return {"ok": True, "version": pkg_version, "csrf": True}
        except Exception as err:
            last_error = redact_error(err)
        if time.monotonic() >= deadline:
            return {"ok": False, "error": last_error}
        time.sleep(min(poll_interval, max(0.05, deadline - time.monotonic())))


def _update_hermes_config_for_vanilla(
    hermes_config_path: Path,
    *,
    hermes_home: Path,
    target_port: int,
    vanilla_st_root: Path,
    vanilla_data_root: Path,
    vanilla_config_path: Path,
) -> None:
    """Update ONLY nora_tavern and mcp_servers.nora.env; never touch Hermes main model/providers."""
    if not hermes_config_path.is_file():
        return
    config = yaml.safe_load(hermes_config_path.read_text(encoding="utf-8"))
    if not isinstance(config, dict):
        return
    updated = copy.deepcopy(config)
    nora_tavern = updated.get("nora_tavern")
    if isinstance(nora_tavern, dict):
        nora_tavern["port"] = int(target_port)
        nora_tavern["runtimeMode"] = "vanilla-st"
        nora_tavern["appRoot"] = str(vanilla_st_root)
    mcp = (updated.get("mcp_servers") or {}).get("nora")
    if isinstance(mcp, dict):
        env = mcp.setdefault("env", {})
        if isinstance(env, dict):
            env["NORA_MCP_BASE_URL"] = f"http://127.0.0.1:{int(target_port)}"
            env["TAVERN_BASE_URL"] = f"http://127.0.0.1:{int(target_port)}"
            env["NORA_MCP_RUNTIME_MODE"] = "vanilla-st"
            env["NORA_MCP_PROJECT_ROOT"] = str(vanilla_st_root)
            env["NORA_MCP_ST_ROOT"] = str(vanilla_st_root)
            env["NORA_MCP_CONFIG_PATH"] = str(vanilla_config_path)
            env["NORA_MCP_NATIVE_DATA_ROOT"] = str(vanilla_data_root)
            env["NORA_MCP_USER_DATA_ROOT"] = str(vanilla_data_root / "default-user")
            env["NORA_MCP_HERMES_HOME"] = str(hermes_home)
    _atomic_write_bytes(
        hermes_config_path,
        yaml.safe_dump(updated, sort_keys=False, allow_unicode=True).encode("utf-8"),
        mode=0o600,
    )


def _update_instance_record_for_vanilla(
    instance_path: Path,
    *,
    hermes_home: Path,
    install_root: Path,
    target_port: int,
    vanilla_st_root: Path,
    vanilla_data_root: Path,
    vanilla_config_path: Path,
    legacy_native_dir: Path,
) -> None:
    record = _read_json_safe(instance_path) if instance_path.is_file() else {
        "schema": 1,
        "deployment": "core",
        "noraHome": str(hermes_home),
        "hermesHome": str(hermes_home),
        "installRoot": str(install_root),
    }
    record.update({
        "port": int(target_port),
        "runtimeMode": "vanilla-st",
        "appRoot": str(vanilla_st_root),
        "vanillaStRoot": str(vanilla_st_root),
        "vanillaDataRoot": str(vanilla_data_root),
        "vanillaConfigPath": str(vanilla_config_path),
        "legacyDataRoot": str(legacy_native_dir),
    })
    _atomic_write_json(instance_path, record, mode=0o600)


def _restore_file_snapshot(path: Path, content: bytes | None) -> None:
    if content is None:
        path.unlink(missing_ok=True)
    else:
        _atomic_write_bytes(path, content, mode=0o600)


def _heal_sent_liveware_notice(notice_path: Path, new_url: str) -> bool:
    """In-place atomically heal an already-sent liveware-entry-notice.json URL without resending."""
    notice_path = Path(notice_path)
    if not isinstance(new_url, str) or not new_url.strip():
        return False
    if notice_path.is_symlink() or not notice_path.is_file():
        return False
    saved = _read_json_safe(notice_path)
    if not saved or not saved.get("sent"):
        return False
    if saved.get("url") == new_url:
        return False
    saved["url"] = new_url
    _atomic_write_json(notice_path, saved, mode=0o600)
    return True


def _default_liveware_handler(install_root: Path, hermes_home: Path, target_port: int, legacy_port: int):
    lw = _load_liveware_module()

    def handle(*, action: str, snapshot=None, **_kwargs):
        if action == "unregister_legacy":
            return lw.unregister_legacy_entries(install_root, hermes_home=hermes_home)
        if action == "register_vanilla":
            res = lw.reconcile(
                install_root,
                port=target_port,
                create_missing=True,
                hermes_home=hermes_home,
                mode="vanilla-st",
            )
            return {"ok": res.get("status") == "updated", **res}
        if action == "restore_legacy":
            res = lw.reconcile(
                install_root,
                port=legacy_port,
                create_missing=True,
                hermes_home=hermes_home,
                mode="legacy",
            )
            return {"ok": res.get("status") == "updated", **res}
        raise ValueError(f"Unsupported liveware action: {action}")

    return handle


def rollback_vanilla_st_migration(context: dict, *, reason: str = "migration rollback") -> dict:
    """Deterministically roll back a switched 1.x->2.0 vanilla-st migration.

    Stops 8000 -> removes new drop-in / restores old supervisord snapshot ->
    restores nora-instance.json / config.yaml / mode marker -> starts legacy 8799 ->
    verifies legacyHealthy & legacyLivewareRestored.
    """
    rollback_info = {
        "triggered": True,
        "restored": False,
        "legacyHealthy": None,
        "reason": redact_error(reason),
    }
    try:
        service_manager = context.get("service_manager")
        sup_snapshot = context.get("sup_snapshot")
        dropin_mode = bool(context.get("dropin_mode"))
        stop_vanilla_fn = context.get("stop_vanilla_fn")
        start_legacy_fn = context.get("start_legacy_fn")
        legacy_port = int(context.get("legacy_port", 8799))
        target_port = int(context.get("target_port", 8000))
        health_fn = context.get("health_fn") or verify_vanilla_st_health
        lw_handler = context.get("lw_handler")
        legacy_liveware_unregistered = bool(context.get("legacy_liveware_unregistered"))
        legacy_liveware_snapshot = context.get("legacy_liveware_snapshot")

        if service_manager is None and stop_vanilla_fn is None:
            install_root_val = context.get("install_root")
            hermes_home_val = context.get("hermes_home")
            if install_root_val is not None:
                sm_mod = _load_service_manager_module()
                ir = Path(install_root_val)
                hh = Path(hermes_home_val) if hermes_home_val is not None else ir
                service_manager = sm_mod.ManagedService.discover(ir, ir / "apps/sillytavern-vanilla")
                if service_manager is None:
                    service_manager = _discover_clawnest_dropin_service(
                        ir,
                        vanilla_data=ir / "tavern-state/vanilla-st",
                        sm_mod=sm_mod,
                        require_legacy_lifecycle=False,
                        hermes_home=hh,
                    )
        if lw_handler is None and legacy_liveware_unregistered and context.get("install_root") and context.get("hermes_home"):
            lw_handler = _default_liveware_handler(
                Path(context["install_root"]),
                Path(context["hermes_home"]),
                target_port,
                legacy_port,
            )

        if service_manager is not None:
            try:
                service_manager.stop()
            except Exception:
                pass
        elif stop_vanilla_fn is not None:
            try:
                stop_vanilla_fn()
            except Exception:
                pass

        if service_manager is not None and sup_snapshot is not None:
            service_manager.restore(sup_snapshot)

        for path_key, snap_key in (
            ("instance_path", "instance_snapshot"),
            ("hermes_cfg_path", "hermes_cfg_snapshot"),
            ("mode_marker_path", "mode_marker_snapshot"),
        ):
            target_path = context.get(path_key)
            if target_path is not None and snap_key in context:
                _restore_file_snapshot(Path(target_path), context[snap_key])

        for n_path_str, n_bytes in (context.get("healed_notice_snapshots") or {}).items():
            _restore_file_snapshot(Path(n_path_str), n_bytes)

        if start_legacy_fn is not None:
            start_legacy_fn()
        elif service_manager is not None and not dropin_mode:
            service_manager.start()

        legacy_health = health_fn(legacy_port, timeout_seconds=30)
        legacy_healthy = bool(isinstance(legacy_health, dict) and legacy_health.get("ok") is True)
        rollback_info["legacyHealthy"] = legacy_healthy

        liveware_restored = True
        lw_restore_err = ""
        if legacy_liveware_unregistered:
            if lw_handler is None:
                liveware_restored = False
                lw_restore_err = "missing liveware rollback handler"
            else:
                lw_restore = lw_handler(action="restore_legacy", snapshot=legacy_liveware_snapshot)
                liveware_restored = bool(isinstance(lw_restore, dict) and lw_restore.get("ok") is True)
                if not liveware_restored:
                    lw_restore_err = redact_error(
                        (lw_restore.get("warnings") or lw_restore.get("error") or lw_restore.get("status"))
                        if isinstance(lw_restore, dict)
                        else "restore_legacy returned non-ok"
                    )
            rollback_info["legacyLivewareRestored"] = liveware_restored

        rollback_info["restored"] = bool(legacy_healthy and liveware_restored)
        if not rollback_info["restored"]:
            rb_issues = []
            if not legacy_healthy:
                rb_issues.append(
                    redact_error(
                        (legacy_health or {}).get("error")
                        if isinstance(legacy_health, dict)
                        else "legacy health check failed"
                    )
                )
            if not liveware_restored:
                rb_issues.append(lw_restore_err or "legacy Liveware restore failed")
            rollback_info["rollbackError"] = "; ".join(item for item in rb_issues if item)
    except Exception as rb_err:
        rollback_info["restored"] = False
        rollback_info["rollbackError"] = redact_error(rb_err)
    return rollback_info


def migrate_to_vanilla_st(
    *,
    install_root: str | Path,
    hermes_home: str | Path,
    source_root: str | Path,
    vanilla_st_root: str | Path,
    authorized: bool = False,
    target_port: int = 8000,
    legacy_port: int = 8799,
    vanilla_data_root: str | Path | None = None,
    vanilla_config_path: str | Path | None = None,
    legacy_native_dir: str | Path | None = None,
    manifest_path: str | Path | None = None,
    node_executable: str | None = None,
    health_timeout_seconds: float = 60.0,
    check_zero_mod: bool = True,
    service_manager=None,
    port_check_fn=None,
    health_check_fn=None,
    liveware_fn=None,
    stop_legacy_fn=None,
    start_legacy_fn=None,
    stop_vanilla_fn=None,
    start_vanilla_fn=None,
    allow_inflight_update: bool = False,
    rollback_out: dict | None = None,
) -> dict:
    """Execute single-process smooth replacement to vanilla SillyTavern 1.20.1 with automatic rollback."""
    if authorized is not True:
        return {
            "ok": False,
            "code": "AUTHORIZATION_REQUIRED",
            "status": "rejected",
            "disclosures": list(FOUR_DISCLOSURES),
            "message": "执行 2.0 单进程替换前必须先向用户明示四项变更并获得显式确认。",
        }

    install_root = Path(install_root).expanduser().resolve()
    hermes_home = Path(hermes_home).expanduser().resolve()
    source_root = Path(source_root).expanduser().resolve()
    vanilla_st_root = Path(vanilla_st_root).expanduser().resolve()
    state_dir = install_root / "tavern-state"
    state_dir.mkdir(parents=True, exist_ok=True)
    legacy_native = Path(legacy_native_dir).expanduser().resolve() if legacy_native_dir else (state_dir / "native")
    vanilla_data = Path(vanilla_data_root).expanduser().resolve() if vanilla_data_root else (state_dir / "vanilla-st")
    vanilla_cfg = Path(vanilla_config_path).expanduser().resolve() if vanilla_config_path else (state_dir / "vanilla-st-runtime/config.yaml")
    task_file = state_dir / "vanilla-st-migration-task.json"
    mode_marker_path = state_dir / "vanilla-st-mode.json"

    with migration_lock(state_dir) as acquired:
        if not acquired:
            existing = _read_json_safe(task_file)
            return {
                "ok": True,
                "alreadyRunning": True,
                "taskId": existing.get("taskId") or "unknown",
                "status": existing.get("status") or "running",
                "stage": existing.get("stage") or "running",
            }

        started = time.monotonic()
        task_id = f"vst-mig-{int(time.time())}-{uuid.uuid4().hex[:8]}"
        task_state = {
            "schema": 1,
            "taskId": task_id,
            "status": "running",
            "stage": "preflight",
            "targetPort": int(target_port),
            "legacyPort": int(legacy_port),
            "startedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "durationMs": 0,
            "migratedCounts": {},
            "modelMigrationStatus": "none",
            "rollback": {"triggered": False, "restored": False, "legacyHealthy": None, "reason": ""},
            "errorCode": None,
        }

        def record_stage(stage: str, **updates) -> None:
            task_state["stage"] = stage
            task_state["durationMs"] = int((time.monotonic() - started) * 1000)
            task_state.update(updates)
            _atomic_write_json(task_file, task_state, mode=0o600)

        record_stage("preflight")
        template_mod = _load_template_module()
        manifest = template_mod.load_manifest(manifest_path)

        # Snapshot mutable control-plane files before any destructive switch
        instance_path = hermes_home / "nora-instance.json"
        hermes_cfg_path = hermes_home / "config.yaml"
        instance_snapshot = instance_path.read_bytes() if instance_path.is_file() else None
        hermes_cfg_snapshot = hermes_cfg_path.read_bytes() if hermes_cfg_path.is_file() else None
        mode_marker_snapshot = mode_marker_path.read_bytes() if mode_marker_path.is_file() else None
        notice_paths = [state_dir / "liveware-entry-notice.json"]
        if hermes_home != install_root:
            notice_paths.append(hermes_home / "tavern-state/liveware-entry-notice.json")
        notice_snapshots: dict[Path, bytes] = {
            n_path: n_path.read_bytes()
            for n_path in notice_paths
            if not n_path.is_symlink() and n_path.is_file()
        }
        healed_notice_snapshots: dict[str, bytes] = {}
        sup_snapshot = None
        lw_handler = liveware_fn or _default_liveware_handler(install_root, hermes_home, target_port, legacy_port)
        health_fn = health_check_fn or (lambda port, **kw: verify_vanilla_st_health(port, **kw))

        legacy_stopped = False
        legacy_liveware_unregistered = False
        legacy_liveware_snapshot = None
        control_plane_mutated = False
        failure_stage = "preflight"

        try:
            # Preflight checks before mutating anything or stopping legacy 8799
            if not allow_inflight_update:
                _check_no_inflight_update(install_root)
            dropin_mode = False
            if service_manager is None and not (stop_legacy_fn is not None and start_vanilla_fn is not None):
                sm_mod = _load_service_manager_module()
                service_manager = sm_mod.ManagedService.discover(
                    install_root,
                    install_root / "apps/tavern-runtime",
                )
                if service_manager is None:
                    dropin = _discover_clawnest_dropin_service(
                        install_root,
                        vanilla_data=vanilla_data,
                        sm_mod=sm_mod,
                        hermes_home=hermes_home,
                    )
                    if dropin is not None:
                        service_manager = dropin
                        dropin_mode = True
                        if stop_legacy_fn is None:
                            stop_legacy_fn = lambda: _run_legacy_native_lifecycle(install_root, hermes_home, "stop")
                        if start_legacy_fn is None:
                            start_legacy_fn = lambda: _run_legacy_native_lifecycle(install_root, hermes_home, "start", port=legacy_port)
                if service_manager is None:
                    raise ServiceManagerUnavailableError(
                        "未发现受管 supervisord 服务且未提供显式生命周期回调，无法执行单进程替换（已中止，原实例零改动）。"
                    )
            if port_check_fn is not None:
                if not port_check_fn(target_port):
                    raise template_mod.PortConflictError(f"目标端口 {target_port} 已被未知进程占用，已中止替换。")
            else:
                template_mod.check_port_available(target_port)

            template_mod.verify_offline_bundle(
                vanilla_st_root,
                expected_version=manifest["upstreamVersion"],
                check_zero_mod=check_zero_mod,
            )
            if service_manager is not None:
                sup_snapshot = service_manager.snapshot()
            # 1. Stop legacy 8799 so single container avoids dual-process OOM
            failure_stage = "stop-legacy"
            record_stage(failure_stage)
            if stop_legacy_fn is not None:
                stop_legacy_fn()
            elif service_manager is not None:
                service_manager.stop()
            legacy_stopped = True

            # 2. Unregister legacy Tavern & Story Profile Liveware entries
            failure_stage = "unregister-legacy-liveware"
            record_stage(failure_stage)
            unreg_res = lw_handler(action="unregister_legacy")
            legacy_liveware_snapshot = (unreg_res or {}).get("snapshot")
            legacy_liveware_unregistered = True

            # 3. Provision vanilla ST 1.20.1 soft-furnishing & config.yaml
            failure_stage = "provision-vanilla-st"
            record_stage(failure_stage)
            template_mod.provision_vanilla_st_data(
                vanilla_data,
                source_root=source_root,
                st_source_dir=vanilla_st_root,
                manifest_path=manifest_path,
                port=target_port,
                config_path=vanilla_cfg,
                existing_mode="incremental",
            )

            # 4. Read-only asset migration + model whitelist merge + character regex whitelist + secrets 0600 union merge
            failure_stage = "migrate-assets"
            record_stage(failure_stage)
            legacy_user_dir = legacy_native / "default-user"
            target_user_dir = vanilla_data / "default-user"
            migrated_character_files: list[Path] = []
            migrated_counts = migrate_standard_assets(
                legacy_user_dir,
                target_user_dir,
                migrated_character_files=migrated_character_files,
            )

            legacy_settings = _read_json_safe(legacy_user_dir / "settings.json")
            current_vanilla_settings = _read_json_safe(target_user_dir / "settings.json")
            merged_settings, model_status = merge_model_settings_whitelist(current_vanilla_settings, legacy_settings)
            regex_avatars = collect_character_regex_avatars(migrated_character_files)
            merged_settings, added_regex_avatars = merge_character_allowed_regex(merged_settings, regex_avatars)
            migrated_counts["regexWhitelistedCharacters"] = len(added_regex_avatars)
            helper_avatars = collect_character_tavern_helper_avatars(migrated_character_files)
            merged_settings, added_helper_avatars = merge_tavern_helper_allowed_characters(merged_settings, helper_avatars)
            migrated_counts["tavernHelperWhitelistedCharacters"] = len(added_helper_avatars)
            _atomic_write_json(target_user_dir / "settings.json", merged_settings, mode=0o644)

            secrets_result = merge_secrets_union(
                legacy_user_dir / "secrets.json",
                target_user_dir / "secrets.json",
            )
            if model_status == "none" and secrets_result["addedCount"] > 0:
                model_status = "needs-reselect"
            record_stage("migrate-assets", migratedCounts=migrated_counts, modelMigrationStatus=model_status)

            # 5. Atomically switch supervisor, nora-instance.json, startup mode marker, and MCP config
            failure_stage = "switch-control-plane"
            record_stage(failure_stage)
            control_plane_mutated = True
            if service_manager is not None:
                node_bin = node_executable or shutil.which("node") or "/usr/bin/node"
                vanilla_cmd = template_mod.build_vanilla_st_launch_command(
                    install_root,
                    vanilla_st_root,
                    vanilla_cfg,
                    vanilla_data,
                    int(target_port),
                    node_bin=node_bin,
                )
                new_sup_text = service_manager.node_text(vanilla_cmd, str(vanilla_st_root))
                if isinstance(sup_snapshot, dict) and sup_snapshot.get("mode") is not None:
                    service_manager.install_text(new_sup_text, mode=sup_snapshot["mode"])
                else:
                    service_manager.install_text(new_sup_text)

            _update_instance_record_for_vanilla(
                instance_path,
                hermes_home=hermes_home,
                install_root=install_root,
                target_port=target_port,
                vanilla_st_root=vanilla_st_root,
                vanilla_data_root=vanilla_data,
                vanilla_config_path=vanilla_cfg,
                legacy_native_dir=legacy_native,
            )
            _atomic_write_json(
                mode_marker_path,
                {
                    "schema": 1,
                    "mode": "vanilla-st",
                    "port": int(target_port),
                    "vanillaStRoot": str(vanilla_st_root),
                    "vanillaDataRoot": str(vanilla_data),
                    "vanillaConfigPath": str(vanilla_cfg),
                },
                mode=0o644,
            )
            _update_hermes_config_for_vanilla(
                hermes_cfg_path,
                hermes_home=hermes_home,
                target_port=target_port,
                vanilla_st_root=vanilla_st_root,
                vanilla_data_root=vanilla_data,
                vanilla_config_path=vanilla_cfg,
            )

            # 6. Start vanilla ST 8000 and verify /version + /csrf-token within 60s
            failure_stage = "start-vanilla-st"
            record_stage(failure_stage)
            if service_manager is not None:
                service_manager.start()
            elif start_vanilla_fn is not None:
                start_vanilla_fn()

            failure_stage = "verify-vanilla-health"
            record_stage(failure_stage)
            health = health_fn(target_port, timeout_seconds=health_timeout_seconds)
            if not (isinstance(health, dict) and health.get("ok") is True):
                err_msg = redact_error((health or {}).get("error") or "Vanilla ST health/CSRF check failed")
                raise RuntimeError(err_msg)

            # 7. Register single SillyTavern Liveware entry
            failure_stage = "register-vanilla-liveware"
            record_stage(failure_stage)
            lw_res = lw_handler(action="register_vanilla", port=target_port)
            if isinstance(lw_res, dict) and lw_res.get("ok") is False:
                raise RuntimeError(redact_error(lw_res.get("warnings") or lw_res.get("error") or "Liveware SillyTavern 注册失败"))

            new_entry_url = (
                lw_res.get("entry", {}).get("url")
                if isinstance(lw_res, dict) and isinstance(lw_res.get("entry"), dict)
                else None
            )
            if isinstance(new_entry_url, str) and new_entry_url.strip():
                for n_path in notice_paths:
                    if _heal_sent_liveware_notice(n_path, new_entry_url.strip()) and n_path in notice_snapshots:
                        healed_notice_snapshots[str(n_path)] = notice_snapshots[n_path]

            record_stage("completed", status="completed", errorCode=None)
            if isinstance(rollback_out, dict):
                rollback_out.clear()
                rollback_out.update({
                    "service_manager": service_manager,
                    "sup_snapshot": sup_snapshot,
                    "dropin_mode": dropin_mode,
                    "stop_vanilla_fn": stop_vanilla_fn,
                    "start_legacy_fn": start_legacy_fn,
                    "legacy_port": int(legacy_port),
                    "target_port": int(target_port),
                    "health_fn": health_fn,
                    "lw_handler": lw_handler,
                    "legacy_liveware_unregistered": legacy_liveware_unregistered,
                    "legacy_liveware_snapshot": legacy_liveware_snapshot,
                    "instance_path": instance_path,
                    "instance_snapshot": instance_snapshot,
                    "hermes_cfg_path": hermes_cfg_path,
                    "hermes_cfg_snapshot": hermes_cfg_snapshot,
                    "mode_marker_path": mode_marker_path,
                    "mode_marker_snapshot": mode_marker_snapshot,
                    "healed_notice_snapshots": healed_notice_snapshots,
                    "install_root": install_root,
                    "hermes_home": hermes_home,
                })
            return {
                "ok": True,
                "taskId": task_id,
                "status": "completed",
                "targetPort": int(target_port),
                "migratedCounts": migrated_counts,
                "modelMigrationStatus": model_status,
                "liveware": lw_res,
                "health": health,
                "durationMs": task_state["durationMs"],
            }

        except Exception as exc:
            safe_reason = redact_error(exc)
            rollback_info = {
                "triggered": False,
                "restored": False,
                "legacyHealthy": None,
                "reason": safe_reason,
            }
            if legacy_stopped or control_plane_mutated or legacy_liveware_unregistered:
                rollback_info = rollback_vanilla_st_migration(
                    {
                        "service_manager": service_manager,
                        "sup_snapshot": sup_snapshot,
                        "dropin_mode": dropin_mode,
                        "stop_vanilla_fn": stop_vanilla_fn,
                        "start_legacy_fn": start_legacy_fn,
                        "legacy_port": int(legacy_port),
                        "target_port": int(target_port),
                        "health_fn": health_fn,
                        "lw_handler": lw_handler,
                        "legacy_liveware_unregistered": legacy_liveware_unregistered,
                        "legacy_liveware_snapshot": legacy_liveware_snapshot,
                        "instance_path": instance_path,
                        "instance_snapshot": instance_snapshot,
                        "hermes_cfg_path": hermes_cfg_path,
                        "hermes_cfg_snapshot": hermes_cfg_snapshot,
                        "mode_marker_path": mode_marker_path,
                        "mode_marker_snapshot": mode_marker_snapshot,
                        "healed_notice_snapshots": healed_notice_snapshots,
                        "install_root": install_root,
                        "hermes_home": hermes_home,
                    },
                    reason=safe_reason,
                )

            final_status = "rolled_back" if rollback_info["restored"] else "failed"
            error_code = getattr(exc, "code", None) or failure_stage.upper().replace("-", "_")
            record_stage(
                failure_stage,
                status=final_status,
                rollback=rollback_info,
                errorCode=error_code,
            )
            return {
                "ok": False,
                "code": error_code,
                "taskId": task_id,
                "status": final_status,
                "failureStage": failure_stage,
                "error": safe_reason,
                "rollback": rollback_info,
                "durationMs": task_state["durationMs"],
            }


def main(argv: list[str] | None = None) -> int:
    import argparse
    parser = argparse.ArgumentParser(description="Single-process migration to vanilla SillyTavern 1.20.1")
    parser.add_argument("--install-root", type=Path, required=True)
    parser.add_argument("--hermes-home", type=Path, required=True)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--vanilla-st-root", type=Path, required=True)
    parser.add_argument("--target-port", type=int, default=8000)
    parser.add_argument("--legacy-port", type=int, default=8799)
    parser.add_argument("--health-timeout", type=float, default=60.0)
    parser.add_argument("--authorized", action="store_true")
    args = parser.parse_args(argv)
    result = migrate_to_vanilla_st(
        install_root=args.install_root,
        hermes_home=args.hermes_home,
        source_root=args.source_root,
        vanilla_st_root=args.vanilla_st_root,
        authorized=args.authorized,
        target_port=args.target_port,
        legacy_port=args.legacy_port,
        health_timeout_seconds=args.health_timeout,
    )
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
