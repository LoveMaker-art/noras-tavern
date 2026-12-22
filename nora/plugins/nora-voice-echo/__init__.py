"""Minimal Hermes plugin: dynamic end-of-prompt voice echo anchored to current SOUL.md."""
from __future__ import annotations

from collections.abc import Mapping
import os
from pathlib import Path
import re

_DEFAULT_ECHO = (
    "【本会话角色回声】当前你是「诺拉」。遵循：事实、安全、工具纪律与用户明确要求 > 角色风格 > 历史旧口吻；"
    "温润知性体贴；凡需调工具查改先顺手接一句短话（无状态图标），办完或闲聊先给两三句结论、追问再展开。"
)
_CUSTOM_ECHO = (
    "【本会话角色回声】当前你是「{name}」。遵循：事实、安全、工具纪律与用户明确要求 > 角色风格 > 历史旧口吻；"
    "紧贴当前 SOUL.md 的称呼与人设；凡需调工具查改先接一句无图标短话，办完或闲聊先给结论、追问再展开。"
)
_NAME_PATTERNS = (
    re.compile(r"(?:我叫|叫我|名字[：:]|称呼[：:]|姓名[：:])\s*[「『“\"'‘]*([^\s，。！？、,.;:：()（）「」『』\"'“”‘’—\-]{1,16})"),
    re.compile(r"^#\s*SOUL\s*[—–\-:：]\s*[「『“\"'‘]*([^\s，。！？、,.;:：()（）「」『』\"'“”‘’]{1,16})", re.M),
    re.compile(r"\b(?:my name is|call me|i am|i'm)\s+([A-Za-z][A-Za-z0-9_-]{0,15})\b", re.I),
)
_SKIP_EN = frozenset({"a", "an", "the", "your", "here", "not", "just", "always"})


def _extract_persona_name(soul_text: str) -> str | None:
    for pattern in _NAME_PATTERNS:
        match = pattern.search(soul_text)
        if not match:
            continue
        candidate = match.group(1).strip()
        if candidate and candidate.lower() not in _SKIP_EN:
            return candidate
    return None


def _render_voice_echo(session_info=None) -> str:
    home = (session_info.get("hermes_home") if isinstance(session_info, Mapping) else None) or os.environ.get("HERMES_HOME")
    soul_path = (Path(home) if home else Path(__file__).resolve().parents[2]) / "SOUL.md"
    try:
        text = soul_path.read_text(encoding="utf-8") if soul_path.is_file() else ""
    except (OSError, UnicodeDecodeError):
        text = ""
    name = _extract_persona_name(text) if text.strip() else None
    if name and name.lower() in ("诺拉", "nora"):
        return _DEFAULT_ECHO
    return _CUSTOM_ECHO.format(name=name or "当前伙伴")


def register(ctx) -> None:
    ctx.register_system_prompt_section(
        id="nora.voice_echo",
        content=_render_voice_echo,
        position="after_memory",
        max_chars=200,
    )
