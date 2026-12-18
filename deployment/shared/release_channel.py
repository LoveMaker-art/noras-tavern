#!/usr/bin/env python3
"""Single-source 4-level release channel resolution contract (US-006).

Priority (strictly outputs 'stable' or 'beta'; invalid explicit input fails closed):
1. Explicit target ``--tag`` (e.g. ``v3.0.0-beta.16`` -> ``beta``, ``v3.0.0`` -> ``stable``);
   conflicts with a contradictory non-empty ``NORA_RELEASE_CHANNEL`` raise ValueError.
2. Explicit non-empty ``NORA_RELEASE_CHANNEL`` env var (only 'stable' or 'beta').
3. Read-only existing instance state (never creates files):
   a) ``hermes_home/nora-instance.json`` valid ``releaseChannel``;
   b) ``install_root/tavern-updates/installed.json`` ``version`` matching ``-beta.<N>`` -> ``beta``.
4. Fallback default: ``'stable'``.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re

VALID_CHANNELS = ("stable", "beta")
STABLE_TAG_RE = re.compile(r"^v?\d+\.\d+\.\d+$")
BETA_TAG_RE = re.compile(r"^v?\d+\.\d+\.\d+-beta\.\d+$")
_UNSET = object()


def normalize_channel(value: str, *, source: str = "NORA_RELEASE_CHANNEL") -> str:
    """Validate and normalize an explicit channel name; reject invalid values."""
    text = str(value).strip() if value is not None else ""
    if text in VALID_CHANNELS:
        return text
    raise ValueError(f"{source} 渠道值无效：{value!r}（仅支持 'stable' 或 'beta'）。")


def channel_from_tag(tag: str) -> str:
    """Derive 'stable' or 'beta' from an explicit version/tag string."""
    text = str(tag).strip() if tag is not None else ""
    if BETA_TAG_RE.fullmatch(text):
        return "beta"
    if STABLE_TAG_RE.fullmatch(text):
        return "stable"
    raise ValueError(f"无法从目标版本 {tag!r} 推导发布渠道。")


def _read_json_dict(path: Path) -> dict | None:
    if not path.is_file() or path.is_symlink():
        return None
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def resolve_release_channel(
    *,
    tag: str | None = None,
    env_channel=_UNSET,
    hermes_home: str | Path | None = None,
    install_root: str | Path | None = None,
) -> str:
    """Resolve release channel ('stable' or 'beta') per the 4-level contract."""
    raw_env = os.environ.get("NORA_RELEASE_CHANNEL") if env_channel is _UNSET else env_channel
    explicit_env: str | None = None
    if raw_env is not None and str(raw_env).strip() != "":
        explicit_env = normalize_channel(str(raw_env), source="NORA_RELEASE_CHANNEL")

    raw_tag = str(tag).strip() if tag is not None else ""
    if raw_tag:
        tag_channel = channel_from_tag(raw_tag)
        if explicit_env is not None and explicit_env != tag_channel:
            raise ValueError(
                f"显式目标版本 {raw_tag} 属于 {tag_channel} 渠道，"
                f"与环境变量 NORA_RELEASE_CHANNEL={explicit_env} 冲突。"
            )
        return tag_channel

    if explicit_env is not None:
        return explicit_env

    if hermes_home is not None:
        instance = _read_json_dict(Path(hermes_home) / "nora-instance.json")
        if instance is not None:
            saved_channel = instance.get("releaseChannel")
            if isinstance(saved_channel, str) and saved_channel.strip() in VALID_CHANNELS:
                return saved_channel.strip()

    if install_root is not None:
        receipt = _read_json_dict(Path(install_root) / "tavern-updates/installed.json")
        if receipt is not None:
            installed_version = receipt.get("version")
            if isinstance(installed_version, str) and BETA_TAG_RE.fullmatch(installed_version.strip()):
                return "beta"

    return "stable"
