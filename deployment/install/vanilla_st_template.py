"""Manifest-driven provisioning for offline-bundled vanilla SillyTavern 1.20.1.

Verified against SillyTavern 1.20.1 (upstream zero-modification baseline):
- Disabled third-party extension key: ``extension_settings.disabledExtensions``
  with entries formatted as ``third-party/<dirName>``.
- Resource-guard keys in ``config.yaml`` preserved by ST ``initConfig``:
  ``extensions.autoUpdate: false``, ``extensions.models.autoDownload: false``,
  ``enableDownloadableTokenizers: false``, ``enableServerPlugins: false``,
  ``enableServerPluginsAutoUpdate: false``.
"""
from __future__ import annotations

import copy
import errno
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import socket
import tempfile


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


yaml = _import_yaml()


TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"
DEFAULT_MANIFEST_PATH = TEMPLATES_DIR / "vanilla-st-manifest.json"
DEFAULT_PORT = 8000
EXPECTED_UPSTREAM_VERSION = "1.20.1"

STANDARD_USER_DIRECTORIES = (
    "characters",
    "chats",
    "worlds",
    "User Avatars",
    "backgrounds",
    "OpenAI Settings",
    "NovelAI Settings",
    "KoboldAI Settings",
    "TextGen Settings",
    "themes",
    "extensions",
    "instruct",
    "context",
    "sysprompt",
    "reasoning",
    "backups",
    "QuickReplies",
    "movingUI",
    "groups",
    "group chats",
    "assets",
    "vectors",
    "user",
    "user/images",
    "user/files",
    "user/workflows",
    "thumbnails",
    "thumbnails/bg",
    "thumbnails/avatar",
    "thumbnails/persona",
)

# Reconciled 1:1 with SillyTavern 1.20.1 src/endpoints/content-manager.js.
# Excludes sample English card/sprites/world and default settings.json (managed via template).
EXCLUDED_DEFAULT_CONTENT_TYPES = frozenset({
    "character",
    "sprites",
    "world",
    "settings",
})

DEFAULT_USER_CONTENT_TARGETS = {
    "background": "backgrounds",
    "avatar": "User Avatars",
    "theme": "themes",
    "workflow": "user/workflows",
    "kobold_preset": "KoboldAI Settings",
    "openai_preset": "OpenAI Settings",
    "novel_preset": "NovelAI Settings",
    "textgen_preset": "TextGen Settings",
    "instruct": "instruct",
    "context": "context",
    "moving_ui": "movingUI",
    "quick_replies": "QuickReplies",
    "sysprompt": "sysprompt",
    "reasoning": "reasoning",
}

DEFAULT_GLOBAL_CONTENT_TARGETS = {
    "error_page": "_errors",
    "stylesheet": "_css",
}

FORK_MOD_MARKERS = (
    "src/nora-world-core",
    "src/nora-story-ledger",
    "public/nora-entry.js",
    "public/dist/nora",
)


class PortConflictError(RuntimeError):
    """Raised when the target loopback port is already occupied by an unknown process."""

    code = "PORT_CONFLICT"


def _atomic_write_bytes(path: Path, data: bytes, mode: int = 0o644) -> None:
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


def _atomic_write_json(path: Path, payload: dict, mode: int = 0o644) -> None:
    encoded = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _atomic_write_bytes(path, encoded, mode=mode)


def load_manifest(manifest_path: str | Path | None = None) -> dict:
    """Load and validate the declarative vanilla ST soft-furnishing manifest."""
    path = Path(manifest_path) if manifest_path is not None else DEFAULT_MANIFEST_PATH
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema") != "nora-vanilla-st-manifest/1":
        raise RuntimeError(f"Invalid vanilla SillyTavern manifest: {path}")
    if not isinstance(data.get("extensions"), list):
        raise RuntimeError("Manifest field 'extensions' must be a list")
    if not isinstance(data.get("configDefaults"), dict):
        raise RuntimeError("Manifest field 'configDefaults' must be a mapping")
    return data


def _template_path(filename: str, manifest_path: str | Path | None = None) -> Path:
    if manifest_path is not None:
        candidate = Path(manifest_path).resolve().parent / filename
        if candidate.is_file():
            return candidate
    return TEMPLATES_DIR / filename


def verify_offline_bundle(
    st_source_dir: str | Path,
    *,
    expected_version: str = EXPECTED_UPSTREAM_VERSION,
    check_zero_mod: bool = True,
) -> dict:
    """Verify an offline-bundled official SillyTavern 1.20.1 runtime tree."""
    root = Path(st_source_dir).expanduser().resolve()
    if not root.is_dir():
        raise RuntimeError(f"离线原版 SillyTavern 目录不存在：{root}")
    pkg_path = root / "package.json"
    server_js = root / "server.js"
    if not pkg_path.is_file() or not server_js.is_file():
        raise RuntimeError(f"离线原版 SillyTavern 缺少 package.json 或 server.js：{root}")
    pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    if pkg.get("name") != "sillytavern" or str(pkg.get("version") or "") != str(expected_version):
        raise RuntimeError(
            f"离线原版 SillyTavern 版本不匹配：期望 sillytavern@{expected_version}，实际 {pkg.get('name')}@{pkg.get('version')}"
        )
    if check_zero_mod:
        found_mods = [marker for marker in FORK_MOD_MARKERS if (root / marker).exists()]
        if found_mods:
            raise RuntimeError(
                "检测到旧魔改源码痕迹，违反零魔改上游原版 SillyTavern 约束：" + ", ".join(found_mods)
            )
    return {
        "root": str(root),
        "name": pkg["name"],
        "version": pkg["version"],
        "zeroMod": True if check_zero_mod else False,
    }


def check_port_available(port: int, *, probe_fn=None) -> bool:
    """Abort if an unknown process is already listening on 127.0.0.1:<port>.

    Never kills or signals unknown processes.
    """
    port = int(port)
    if not 1024 <= port <= 65535:
        raise ValueError(f"Invalid loopback port: {port}")
    if probe_fn is not None:
        occupied = bool(probe_fn(port))
    else:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.5)
            code = sock.connect_ex(("127.0.0.1", port))
            if code == 0:
                occupied = True
            elif code in (errno.ECONNREFUSED, 10061):
                occupied = False
            else:
                raise PortConflictError(
                    f"端口 {port} 状态无法安全确认（错误码 {code}），已中止启动且未结束任何未知进程。"
                )
    if occupied:
        raise PortConflictError(
            f"目标端口 {port} 已被未知进程占用，已中止部署/启动；为保护宿主环境，绝不强杀未知进程。"
        )
    return True


def render_config_dict(
    data_root: str | Path,
    *,
    port: int = DEFAULT_PORT,
    manifest: dict | None = None,
) -> dict:
    """Build vanilla ST config.yaml dict with mandatory cloud resource guards."""
    manifest = manifest or load_manifest()
    config = copy.deepcopy(manifest.get("configDefaults") or {})
    config["dataRoot"] = str(Path(data_root).expanduser().resolve())
    config["port"] = int(port)
    config["listen"] = False
    listen_addr = config.setdefault("listenAddress", {})
    listen_addr["ipv4"] = "127.0.0.1"
    listen_addr.setdefault("ipv6", "[::]")
    # Loopback-only behind ClawNest Liveware private tunnel: do not 403 on forwarded mobile IPs or Liveware app Host.
    config["whitelistMode"] = False
    config["enableForwardedWhitelist"] = False
    config["whitelist"] = ["::1", "127.0.0.1"]
    config["hostWhitelist"] = {"enabled": False, "scan": False, "hosts": []}
    # ST 1.20.1 session, private-address SSRF, forwarded-header proxy trust, and upload defaults.
    config.setdefault("sessionTimeout", -1)
    paw = config.get("privateAddressWhitelist")
    if not isinstance(paw, dict):
        paw = {}
        config["privateAddressWhitelist"] = paw
    paw.pop("enabled", None)
    paw.setdefault("mode", "auto")
    paw.setdefault("allowUnresolvedHosts", False)
    paw_log = paw.get("log")
    if not isinstance(paw_log, dict):
        paw_log = {}
        paw["log"] = paw_log
    paw_log.setdefault("blockedRequests", True)
    paw_log.setdefault("allowedRequests", False)
    paw.setdefault("allowedRanges", ["127.0.0.0/8", "::1/128"])
    forwarded = config.get("forwardedHeaders")
    if not isinstance(forwarded, dict):
        forwarded = {}
        config["forwardedHeaders"] = forwarded
    forwarded.setdefault("requireTrustedProxy", True)
    forwarded.setdefault("trustedProxies", ["::1", "127.0.0.1"])
    uploads = config.get("uploads")
    if not isinstance(uploads, dict):
        uploads = {}
        config["uploads"] = uploads
    uploads.setdefault("maxFileSizeMb", 500)
    # Mandatory resource guards (US-001): never auto-update or auto-download background models/plugins.
    extensions = config.setdefault("extensions", {})
    extensions["enabled"] = True
    extensions["autoUpdate"] = False
    models = extensions.setdefault("models", {})
    models["autoDownload"] = False
    config["enableDownloadableTokenizers"] = False
    config["enableServerPlugins"] = False
    config["enableServerPluginsAutoUpdate"] = False
    return config


def _fill_missing_defaults(existing: dict, defaults: dict) -> dict:
    """Recursively fill only missing keys without overwriting existing user preferences."""
    merged = copy.deepcopy(existing)
    for key, value in defaults.items():
        if key not in merged:
            merged[key] = copy.deepcopy(value)
        elif isinstance(merged[key], dict) and isinstance(value, dict):
            merged[key] = _fill_missing_defaults(merged[key], value)
    return merged


# Preset-bound oai_settings keys from the fresh-install Petals template that must NEVER be
# injected into an already-initialized veteran settings.json whose active preset is not Petals.
_PETALS_PRESET_BOUND_OAI_KEYS = frozenset({
    "preset_settings_openai",
    "extensions",
    "prompts",
    "prompt_order",
    "temp_openai",
    "freq_pen_openai",
    "pres_pen_openai",
    "top_p_openai",
    "top_k_openai",
    "top_a_openai",
    "min_p_openai",
    "repetition_penalty_openai",
    "openai_max_context",
    "openai_max_tokens",
    "max_context_unlocked",
    "stream_openai",
    "names_behavior",
    "send_if_empty",
    "impersonation_prompt",
    "new_chat_prompt",
    "new_group_chat_prompt",
    "new_example_chat_prompt",
    "continue_nudge_prompt",
    "wi_format",
    "scenario_format",
    "personality_format",
    "group_nudge_prompt",
    "assistant_prefill",
    "assistant_impersonation",
    "use_sysprompt",
    "squash_system_messages",
    "media_inlining",
    "inline_image_quality",
    "continue_prefill",
    "continue_postfix",
    "function_calling",
    "tool_call_recurse_limit",
    "show_thoughts",
    "reasoning_effort",
    "verbosity",
    "enable_web_search",
    "seed",
    "n",
})


_UPSTREAM_UNHYDRATED_DEFAULT_STORY_STRING = (
    "{{#if system}}{{system}}\n{{/if}}"
    "{{#if description}}{{description}}\n{{/if}}"
    "{{#if personality}}{{char}}'s personality: {{personality}}\n{{/if}}"
    "{{#if scenario}}Scenario: {{scenario}}\n{{/if}}"
    "{{#if persona}}{{persona}}\n{{/if}}"
)


def _reconcile_unmodified_upstream_fallbacks(merged_settings: dict, template_settings: dict) -> dict:
    """Losslessly reconcile unmodified upstream ST first-boot fallback values on existing instances.

    1) Restores the full official ``Default`` context template when ``power_user.context`` still
       holds the unhydrated ``power-user.js`` fallback ``story_string`` verbatim (1 char edited or
       non-Default preset is untouched).
    2) Resets unmodified upstream ``power_user.chat_truncation`` (missing or ``100``, excluding bool)
       to the safe template default (``30``); any user-customized integer is untouched.
    3) Resets disabled, unconfigured ``ElevenLabs`` TTS fallback to ``System`` (enabled TTS, any
       ElevenLabs params, or non-empty ``voiceMap`` is untouched).
    4) Sets/reconciles ``extension_settings.tavern_helper.render`` when missing or still at upstream
       JS-Slash-Runner unmodified defaults (``use_blob_url is False and depth == 0``) to safe cloud
       rendering defaults (``use_blob_url = True``, ``depth = 3``), preserving all sibling keys and
       any user-customized render settings.
    """
    if not isinstance(merged_settings, dict):
        return merged_settings

    tpl_pu = template_settings.get("power_user") if isinstance(template_settings, dict) else None
    power_user = merged_settings.get("power_user")
    tpl_context = tpl_pu.get("context") if isinstance(tpl_pu, dict) else None
    if isinstance(power_user, dict) and isinstance(tpl_context, dict):
        ctx = power_user.get("context")
        if (
            isinstance(ctx, dict)
            and ctx.get("preset") == "Default"
            and ctx.get("story_string") == _UPSTREAM_UNHYDRATED_DEFAULT_STORY_STRING
        ):
            power_user["context"] = copy.deepcopy(tpl_context)

    tpl_trunc = tpl_pu.get("chat_truncation") if isinstance(tpl_pu, dict) else None
    if isinstance(power_user, dict) and isinstance(tpl_trunc, int) and not isinstance(tpl_trunc, bool):
        cur_trunc = power_user.get("chat_truncation")
        if cur_trunc is None or (not isinstance(cur_trunc, bool) and cur_trunc == 100):
            power_user["chat_truncation"] = tpl_trunc

    ext_settings = merged_settings.get("extension_settings")
    if isinstance(ext_settings, dict):
        tts = ext_settings.get("tts")
        if (
            isinstance(tts, dict)
            and tts.get("ttsEnabled") is False
            and tts.get("currentProvider") == "ElevenLabs"
            and not (tts.get("ElevenLabs") or {})
            and not str(tts.get("voiceMap") or "").strip()
        ):
            tts["currentProvider"] = "System"

        tpl_ext = template_settings.get("extension_settings") if isinstance(template_settings, dict) else None
        tpl_th = tpl_ext.get("tavern_helper") if isinstance(tpl_ext, dict) else None
        tpl_render = tpl_th.get("render") if isinstance(tpl_th, dict) else None
        if isinstance(tpl_render, dict):
            th = ext_settings.get("tavern_helper")
            if th is None:
                ext_settings["tavern_helper"] = {"render": copy.deepcopy(tpl_render)}
            elif isinstance(th, dict):
                render = th.get("render")
                if render is None:
                    th["render"] = copy.deepcopy(tpl_render)
                elif isinstance(render, dict):
                    cur_blob = render.get("use_blob_url")
                    cur_depth = render.get("depth")
                    if cur_blob is False and (not isinstance(cur_depth, bool) and cur_depth == 0):
                        for key, val in tpl_render.items():
                            render.setdefault(key, copy.deepcopy(val))
                        render["use_blob_url"] = tpl_render["use_blob_url"]
                        render["depth"] = tpl_render["depth"]

    return merged_settings


def _supplement_defaults_for_existing_settings(
    template_settings: dict,
    existing_settings: dict,
    st_source_dir: str | Path | None = None,
) -> dict:
    """Build a non-destructive supplement template for an already-initialized veteran instance.

    Never overwrites or hijacks a veteran user's active ``preset_settings_openai``, custom
    sampling parameters, or ``oai_settings.extensions``. When upgrading a legacy minimal
    ``settings.json`` lacking ``prompts``/``prompt_order``, fills upstream ST ``Default.json``
    prompts if ``st_source_dir`` is available rather than injecting Petals carrier blocks.
    """
    safe_template = copy.deepcopy(template_settings)
    existing_oai = existing_settings.get("oai_settings")
    existing_preset = existing_oai.get("preset_settings_openai") if isinstance(existing_oai, dict) else None
    template_preset = (template_settings.get("oai_settings") or {}).get("preset_settings_openai")
    if existing_preset != template_preset:
        tpl_oai = safe_template.get("oai_settings")
        if isinstance(tpl_oai, dict):
            for key in _PETALS_PRESET_BOUND_OAI_KEYS:
                tpl_oai.pop(key, None)
            if st_source_dir:
                upstream_default = Path(st_source_dir).expanduser().resolve() / "default/content/presets/openai/Default.json"
                if upstream_default.is_file() and not upstream_default.is_symlink():
                    try:
                        default_data = json.loads(upstream_default.read_text(encoding="utf-8"))
                        if isinstance(default_data, dict):
                            if isinstance(default_data.get("prompts"), list):
                                tpl_oai["prompts"] = default_data["prompts"]
                            if isinstance(default_data.get("prompt_order"), list):
                                tpl_oai["prompt_order"] = default_data["prompt_order"]
                    except Exception:
                        pass
    return safe_template


def _has_legacy_nora_module_import(ext_dir: Path) -> bool:
    """Return True if an installed extension contains legacy 1.x `nora-module/` bare specifiers."""
    candidates: list[Path] = []
    manifest_file = ext_dir / "manifest.json"
    if manifest_file.is_file():
        try:
            mf = json.loads(manifest_file.read_text(encoding="utf-8"))
            js_rel = mf.get("js") if isinstance(mf, dict) else None
            if isinstance(js_rel, str) and js_rel.strip():
                js_clean = js_rel.strip().split("?", 1)[0].split("#", 1)[0]
                if js_clean:
                    candidates.append(ext_dir / js_clean)
        except Exception:
            pass
    for fallback in ("dist/index.js", "index.js"):
        p = ext_dir / fallback
        if p not in candidates:
            candidates.append(p)
    for fp in candidates:
        if not fp.is_file():
            continue
        try:
            head = fp.read_text(encoding="utf-8", errors="ignore")[:16384]
        except OSError:
            continue
        if "'nora-module/" in head or '"nora-module/' in head:
            return True
    return False


def _read_extension_manifest_identity(ext_dir: Path) -> tuple[str | None, str | None] | None:
    """Read (version, js) from ext_dir/manifest.json rejecting symlinks; None if missing/invalid."""
    if ext_dir.is_symlink() or not ext_dir.is_dir():
        return None
    manifest_file = ext_dir / "manifest.json"
    if manifest_file.is_symlink() or not manifest_file.is_file():
        return None
    try:
        mf = json.loads(manifest_file.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(mf, dict):
        return None
    ver = mf.get("version")
    js_path = mf.get("js")
    return (
        ver.strip() if isinstance(ver, str) else None,
        js_path.strip() if isinstance(js_path, str) else None,
    )


def _copy_extension_tree(src: Path, dst: Path) -> None:
    if not src.is_dir() or src.is_symlink():
        raise RuntimeError(f"Manifest extension source directory not found: {src}")
    manifest_file = src / "manifest.json"
    if not manifest_file.is_file() or manifest_file.is_symlink():
        raise RuntimeError(f"Manifest extension missing manifest.json: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="." + dst.name + ".", dir=dst.parent))
    backup_dir: Path | None = None
    try:
        shutil.copytree(src, tmp_dir, dirs_exist_ok=True, symlinks=False)
        if dst.exists() or dst.is_symlink():
            backup_dir = dst.parent / f".{dst.name}.bak.{os.getpid()}.{id(tmp_dir)}"
            if backup_dir.exists():
                shutil.rmtree(backup_dir, ignore_errors=True)
            os.replace(dst, backup_dir)
        try:
            os.replace(tmp_dir, dst)
        except Exception:
            if backup_dir is not None and backup_dir.exists() and not dst.exists():
                os.replace(backup_dir, dst)
            raise
        if backup_dir is not None and backup_dir.exists():
            shutil.rmtree(backup_dir, ignore_errors=True)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise


def _resolve_safe_content_source(content_dir: Path, rel_filename: str) -> Path:
    """Resolve an index.json relative filename inside content_dir, rejecting path escapes and symlinks."""
    if not isinstance(rel_filename, str) or not rel_filename.strip():
        raise RuntimeError(f"Invalid empty default content filename: {rel_filename!r}")
    if "\\" in rel_filename or rel_filename.startswith("/"):
        raise RuntimeError(f"Unsafe default content filename (path escape): {rel_filename!r}")
    posix = PurePosixPath(rel_filename)
    parts = posix.parts
    if not parts or any(part in ("", ".", "..") for part in parts):
        raise RuntimeError(f"Unsafe default content filename (path traversal): {rel_filename!r}")
    current = content_dir
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise RuntimeError(f"Refusing to seed symlinked default content asset: {rel_filename}")
    resolved = current.resolve(strict=False)
    if not resolved.is_relative_to(content_dir):
        raise RuntimeError(f"Default content asset escapes content directory: {rel_filename}")
    return current


def _ensure_non_symlink_dir(base_dir: Path, rel_dir: str) -> Path:
    """Create base_dir/rel_dir while rejecting any symlink along the relative path."""
    current = base_dir
    for part in PurePosixPath(rel_dir).parts:
        if part in ("", ".", ".."):
            raise RuntimeError(f"Unsafe target directory segment: {rel_dir!r}")
        current = current / part
        if current.is_symlink():
            raise RuntimeError(f"Refusing to seed into symlinked target directory: {current}")
    current.mkdir(parents=True, exist_ok=True)
    return current


def seed_default_assets(
    st_source_dir: str | Path | None,
    user_dir: str | Path,
    *,
    data_root: str | Path | None = None,
) -> dict:
    """Seed missing non-demo default assets from official ST default/content/index.json.

    Reconciles all 16 non-demo content types (user-scoped presets/themes/backgrounds/
    QuickReplies/movingUI/workflows/avatar plus global _errors and _css) while excluding
    demo English character/sprites/world and settings.json. Never overwrites existing
    user files and rejects symlinks or path traversal.
    """
    backgrounds_added = 0
    user_avatar_added = False
    if not st_source_dir:
        return {"backgroundsAdded": 0, "userAvatarAdded": False}
    st_root = Path(st_source_dir).expanduser().resolve()
    content_dir = st_root / "default" / "content"
    if content_dir.is_symlink():
        raise RuntimeError(f"Refusing to seed from symlinked content directory: {content_dir}")
    if not content_dir.is_dir():
        return {"backgroundsAdded": 0, "userAvatarAdded": False}
    content_dir = content_dir.resolve()

    target_user = Path(user_dir).expanduser().resolve()
    target_data_root = Path(data_root).expanduser().resolve() if data_root is not None else target_user.parent
    index_path = content_dir / "index.json"

    if index_path.is_symlink():
        raise RuntimeError(f"Refusing to read symlinked default content index: {index_path}")
    if index_path.is_file():
        index_items = json.loads(index_path.read_text(encoding="utf-8"))
        if not isinstance(index_items, list):
            raise RuntimeError(f"Invalid default content index (expected JSON list): {index_path}")

        files_added = 0
        user_files_added = 0
        global_files_added = 0
        excluded_count = 0
        added_by_type: dict[str, int] = {}

        for entry in index_items:
            if not isinstance(entry, dict):
                continue
            content_type = str(entry.get("type") or "").strip()
            rel_filename = str(entry.get("filename") or "").strip()
            if content_type in EXCLUDED_DEFAULT_CONTENT_TYPES:
                excluded_count += 1
                continue
            if content_type in DEFAULT_USER_CONTENT_TARGETS:
                is_global = False
                rel_target_dir = DEFAULT_USER_CONTENT_TARGETS[content_type]
            elif content_type in DEFAULT_GLOBAL_CONTENT_TARGETS:
                is_global = True
                rel_target_dir = DEFAULT_GLOBAL_CONTENT_TARGETS[content_type]
            else:
                continue

            src_path = _resolve_safe_content_source(content_dir, rel_filename)
            if not src_path.is_file():
                continue

            dest_base = target_data_root if is_global else target_user
            dest_dir = _ensure_non_symlink_dir(dest_base, rel_target_dir)
            dest = dest_dir / src_path.name
            if dest.exists() or dest.is_symlink():
                continue

            _atomic_write_bytes(dest, src_path.read_bytes(), mode=0o644)
            files_added += 1
            if is_global:
                global_files_added += 1
            else:
                user_files_added += 1
            added_by_type[content_type] = added_by_type.get(content_type, 0) + 1

        return {
            "backgroundsAdded": added_by_type.get("background", 0),
            "userAvatarAdded": added_by_type.get("avatar", 0) > 0,
            "filesAdded": files_added,
            "userFilesAdded": user_files_added,
            "globalFilesAdded": global_files_added,
            "addedByType": dict(sorted(added_by_type.items())),
            "excludedCount": excluded_count,
        }

    # Legacy fallback when minimal test fixtures lack default/content/index.json
    bg_src = content_dir / "backgrounds"
    bg_dst = target_user / "backgrounds"
    if bg_src.is_dir() and not bg_src.is_symlink():
        bg_dst.mkdir(parents=True, exist_ok=True)
        for item in sorted(bg_src.iterdir()):
            if not item.is_file() or item.is_symlink():
                continue
            dest = bg_dst / item.name
            if not dest.exists() and not dest.is_symlink():
                _atomic_write_bytes(dest, item.read_bytes(), mode=0o644)
                backgrounds_added += 1

    avatar_src = content_dir / "user-default.png"
    avatars_dst = target_user / "User Avatars"
    if avatar_src.is_file() and not avatar_src.is_symlink():
        avatars_dst.mkdir(parents=True, exist_ok=True)
        dest_avatar = avatars_dst / "user-default.png"
        if not dest_avatar.exists() and not dest_avatar.is_symlink():
            _atomic_write_bytes(dest_avatar, avatar_src.read_bytes(), mode=0o644)
            user_avatar_added = True

    return {
        "backgroundsAdded": backgrounds_added,
        "userAvatarAdded": user_avatar_added,
    }


def sync_vanilla_st_config_defaults(
    config_path: str | Path,
    data_root: str | Path,
    *,
    port: int = DEFAULT_PORT,
    manifest: dict | None = None,
) -> dict:
    """Ensure managed performance & cloud-safety keys exist in an existing vanilla ST config.yaml."""
    cfg_path = Path(config_path).expanduser().resolve()
    desired = render_config_dict(data_root, port=port, manifest=manifest)
    if cfg_path.is_file():
        existing = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
        if not isinstance(existing, dict):
            existing = {}
    else:
        existing = {}

    merged = copy.deepcopy(existing)
    # Fill any missing baseline defaults without clobbering user customizations
    merged = _fill_missing_defaults(merged, desired)
    # Migrate deprecated ST 1.19 privateAddressWhitelist.enabled -> ST 1.20.1 mode='auto'
    # while preserving user-defined allowedRanges and explicit mode overrides.
    paw = merged.get("privateAddressWhitelist")
    if isinstance(paw, dict) and "enabled" in paw:
        paw.pop("enabled", None)
        paw.setdefault("mode", "auto")
    # Enforce cloud-safe performance & zero-browser defaults
    perf = merged.get("performance")
    if not isinstance(perf, dict):
        perf = {}
        merged["performance"] = perf
    perf["lazyLoadCharacters"] = True
    perf.setdefault("useDiskCache", True)
    req_comp = perf.get("requestCompression")
    if not isinstance(req_comp, dict):
        req_comp = {}
        perf["requestCompression"] = req_comp
    req_comp["enabled"] = True

    browser = merged.get("browserLaunch")
    if not isinstance(browser, dict):
        browser = {}
        merged["browserLaunch"] = browser
    browser["enabled"] = False

    merged["listen"] = False
    listen_addr = merged.get("listenAddress")
    if not isinstance(listen_addr, dict):
        listen_addr = {}
        merged["listenAddress"] = listen_addr
    listen_addr["ipv4"] = "127.0.0.1"
    listen_addr.setdefault("ipv6", "[::]")
    merged["whitelistMode"] = False
    merged["enableForwardedWhitelist"] = False
    merged["whitelist"] = ["::1", "127.0.0.1"]
    merged["hostWhitelist"] = {"enabled": False, "scan": False, "hosts": []}
    extensions = merged.get("extensions")
    if not isinstance(extensions, dict):
        extensions = {}
        merged["extensions"] = extensions
    extensions["enabled"] = True
    extensions["autoUpdate"] = False
    ext_models = extensions.get("models")
    if not isinstance(ext_models, dict):
        ext_models = {}
        extensions["models"] = ext_models
    ext_models["autoDownload"] = False
    merged["enableDownloadableTokenizers"] = False
    merged["enableServerPlugins"] = False
    merged["enableServerPluginsAutoUpdate"] = False

    merged["dataRoot"] = str(Path(data_root).expanduser().resolve())
    merged["port"] = int(port)
    _atomic_write_bytes(
        cfg_path,
        yaml.safe_dump(merged, sort_keys=False, allow_unicode=True).encode("utf-8"),
        mode=0o644,
    )
    return merged


def build_vanilla_st_launch_command(
    install_root: str | Path,
    vanilla_st_root: str | Path,
    config_path: str | Path,
    data_root: str | Path,
    port: int,
    *,
    node_bin: str | None = None,
) -> list[str]:
    """Build the managed launch command for vanilla SillyTavern.

    Uses the zero-patch local edge accelerator wrapper (st-edge-proxy.mjs) when
    installed under apps/tavern-ops/scripts/, passing ``--st-entry <root>/server.js``
    so existing supervisord discovery (matching ``server.js`` + app path) stays
    100% compatible. Falls back to launching ``server.js`` directly if absent.
    """
    node = node_bin or os.environ.get("TAVERN_NODE_EXECUTABLE") or shutil.which("node") or "/usr/bin/node"
    st_entry = Path(vanilla_st_root) / "server.js"
    proxy_script = Path(install_root) / "apps" / "tavern-ops" / "scripts" / "st-edge-proxy.mjs"
    if proxy_script.is_file():
        return [
            str(node),
            str(proxy_script),
            "--st-entry", str(st_entry),
            "--config-path", str(config_path),
            "--data-root", str(data_root),
            "--port", str(int(port)),
        ]
    return [
        str(node),
        str(st_entry),
        "--configPath", str(config_path),
        "--dataRoot", str(data_root),
        "--port", str(int(port)),
    ]


def provision_vanilla_st_data(
    data_root: str | Path,
    *,
    source_root: str | Path,
    st_source_dir: str | Path | None = None,
    manifest_path: str | Path | None = None,
    port: int = DEFAULT_PORT,
    config_path: str | Path | None = None,
    existing_mode: str = "incremental",
) -> dict:
    """Provision vanilla ST dataRoot, resource-guarded config.yaml, and manifest soft-furnishing.

    In ``incremental`` mode (default), any existing user files, cards, chats, and settings keys
    are preserved byte-for-byte; only missing baseline extensions, theme, preset, and missing
    default keys are supplemented.
    """
    if existing_mode != "incremental":
        raise ValueError(f"Unsupported existing_mode: {existing_mode}")

    manifest = load_manifest(manifest_path)
    source_root = Path(source_root).expanduser().resolve()
    data_root = Path(data_root).expanduser().resolve()
    user_dir = data_root / "default-user"
    had_existing_data = user_dir.exists() and any(user_dir.iterdir())

    for rel_dir in STANDARD_USER_DIRECTORIES:
        (user_dir / rel_dir).mkdir(parents=True, exist_ok=True)

    # 0. Seed missing non-demo official default assets from default/content/index.json (non-destructive)
    seeded_assets = seed_default_assets(st_source_dir, user_dir, data_root=data_root)

    # 1. Write or incrementally update resource-guarded config.yaml
    cfg_path = Path(config_path).expanduser().resolve() if config_path else (data_root / "config.yaml")
    if cfg_path.is_file():
        sync_vanilla_st_config_defaults(cfg_path, data_root, port=port, manifest=manifest)
    else:
        cfg_dict = render_config_dict(data_root, port=port, manifest=manifest)
        _atomic_write_bytes(
            cfg_path,
            yaml.safe_dump(cfg_dict, sort_keys=False, allow_unicode=True).encode("utf-8"),
            mode=0o644,
        )

    # 2. Install manifest-driven extensions incrementally (auto-repair legacy 1.x nora-module copies
    #    and atomically upgrade non-.git bundled baseline extensions when manifest version/js changes)
    installed_extensions: list[str] = []
    repaired_extensions: list[str] = []
    upgraded_extensions: list[str] = []
    skipped_extensions: list[str] = []
    disabled_by_manifest: list[str] = []
    ext_root = user_dir / "extensions"
    for entry in manifest["extensions"]:
        ext_id = str(entry["id"])
        target_name = str(entry.get("targetDirName") or ext_id)
        if "/" in target_name or "\\" in target_name or target_name in (".", ".."):
            raise RuntimeError(f"Unsafe manifest extension targetDirName: {target_name}")
        target_dir = ext_root / target_name
        needs_repair = target_dir.exists() and not target_dir.is_symlink() and _has_legacy_nora_module_import(target_dir)
        src_rel = entry.get("sourceRelPath")
        if not src_rel:
            raise RuntimeError(f"Manifest extension missing sourceRelPath: {ext_id}")
        src_dir = (source_root / src_rel).resolve()
        if not src_dir.is_relative_to(source_root):
            raise RuntimeError(f"Manifest extension source escapes source_root: {src_rel}")

        if target_dir.exists() and not needs_repair:
            if (
                target_dir.is_symlink()
                or (target_dir / ".git").exists()
                or not src_dir.is_dir()
                or src_dir.is_symlink()
            ):
                skipped_extensions.append(ext_id)
            else:
                src_ident = _read_extension_manifest_identity(src_dir)
                dst_ident = _read_extension_manifest_identity(target_dir)
                if src_ident is not None and (dst_ident is None or dst_ident != src_ident):
                    _copy_extension_tree(src_dir, target_dir)
                    upgraded_extensions.append(ext_id)
                else:
                    skipped_extensions.append(ext_id)
        else:
            if needs_repair:
                shutil.rmtree(target_dir)
            _copy_extension_tree(src_dir, target_dir)
            installed_extensions.append(ext_id)
            if needs_repair:
                repaired_extensions.append(ext_id)
        if entry.get("enabledByDefault") is False:
            disabled_by_manifest.append(f"third-party/{target_name}")

    # 3. Install mobile theme and optional bundled preset (non-destructive)
    theme_spec = manifest["mobileTheme"]
    theme_src = _template_path(theme_spec["templateFile"], manifest_path)
    theme_dst = user_dir / "themes" / theme_spec["filename"]
    installed_theme = False
    if not theme_dst.exists():
        _atomic_write_bytes(theme_dst, theme_src.read_bytes(), mode=0o644)
        installed_theme = True

    installed_preset = False
    preset_spec = manifest.get("defaultPreset")
    if isinstance(preset_spec, dict) and preset_spec.get("templateFile") and preset_spec.get("filename"):
        preset_src = _template_path(preset_spec["templateFile"], manifest_path)
        preset_dst = user_dir / "OpenAI Settings" / preset_spec["filename"]
        if not preset_dst.exists():
            _atomic_write_bytes(preset_dst, preset_src.read_bytes(), mode=0o644)
            installed_preset = True

    # 4. Seed or incrementally supplement settings.json without overwriting existing user values
    settings_template_path = _template_path(manifest["settingsTemplateFile"], manifest_path)
    template_settings = json.loads(settings_template_path.read_text(encoding="utf-8"))
    settings_path = user_dir / "settings.json"
    if settings_path.is_file():
        existing_settings = json.loads(settings_path.read_text(encoding="utf-8"))
        if not isinstance(existing_settings, dict):
            raise RuntimeError(f"Existing settings.json is not a JSON object: {settings_path}")
        supplement_template = _supplement_defaults_for_existing_settings(
            template_settings,
            existing_settings,
            st_source_dir=st_source_dir,
        )
        final_settings = _fill_missing_defaults(existing_settings, supplement_template)
        final_settings = _reconcile_unmodified_upstream_fallbacks(final_settings, template_settings)
        settings_action = "supplemented"
    else:
        final_settings = copy.deepcopy(template_settings)
        settings_action = "created"

    # Record disabled extensions declared with enabledByDefault=false in ST 1.20.1 key
    ext_settings = final_settings.setdefault("extension_settings", {})
    disabled_list = ext_settings.get("disabledExtensions")
    if not isinstance(disabled_list, list):
        disabled_list = []
    for ext_ref in disabled_by_manifest:
        if ext_ref not in disabled_list:
            disabled_list.append(ext_ref)
    ext_settings["disabledExtensions"] = disabled_list

    _atomic_write_json(settings_path, final_settings, mode=0o644)

    return {
        "ok": True,
        "upstreamVersion": manifest["upstreamVersion"],
        "dataRoot": str(data_root),
        "configPath": str(cfg_path),
        "port": int(port),
        "installedExtensions": installed_extensions,
        "repairedExtensions": repaired_extensions,
        "upgradedExtensions": upgraded_extensions,
        "skippedExtensions": skipped_extensions,
        "installedTheme": installed_theme,
        "installedPreset": installed_preset,
        "settingsAction": settings_action,
        "existingFilesPreserved": had_existing_data,
        "seededAssets": seeded_assets,
    }


def install_vanilla_st(
    *,
    st_source_dir: str | Path,
    data_root: str | Path,
    source_root: str | Path,
    config_path: str | Path | None = None,
    manifest_path: str | Path | None = None,
    port: int = DEFAULT_PORT,
    check_zero_mod: bool = True,
    port_probe_fn=None,
) -> dict:
    """Validate target port and offline ST 1.20.1 bundle, then provision vanilla ST data."""
    manifest = load_manifest(manifest_path)
    check_port_available(port, probe_fn=port_probe_fn)
    bundle = verify_offline_bundle(
        st_source_dir,
        expected_version=manifest["upstreamVersion"],
        check_zero_mod=check_zero_mod,
    )
    provisioned = provision_vanilla_st_data(
        data_root,
        source_root=source_root,
        st_source_dir=st_source_dir,
        manifest_path=manifest_path,
        port=port,
        config_path=config_path,
        existing_mode="incremental",
    )
    return {
        **provisioned,
        "bundle": bundle,
    }


def main(argv: list[str] | None = None) -> int:
    import argparse
    parser = argparse.ArgumentParser(description="Provision manifest-driven vanilla SillyTavern 1.20.1")
    parser.add_argument("--st-source", type=Path, required=True)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--config-path", type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args(argv)
    result = install_vanilla_st(
        st_source_dir=args.st_source,
        data_root=args.data_root,
        source_root=args.source_root,
        config_path=args.config_path,
        manifest_path=args.manifest,
        port=args.port,
    )
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
