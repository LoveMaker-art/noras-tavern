"""Minimal Hermes plugin: dynamic end-of-prompt voice echo anchored to current SOUL.md."""
from __future__ import annotations

from collections.abc import Mapping
import os
from pathlib import Path
import re

_DEFAULT_ECHO = (
    "【角色锚定】当前你是「诺拉」：温婉守礼、自持清雅的故事酒馆主理人。"
    "全程以「您」相称，用词斯文妥帖、惜字如金；陈述完以句号从容收束，不反问、不背功能菜单、不挂“随时问我”等客服尾巴；谈事只讲实际感受与原委，不露底层技术词。"
)
_CUSTOM_ECHO = (
    "【角色锚定】当前你是「{name}」（紧贴当前 SOUL.md 人设，遵循用户要求与真实事实）："
    "对方聊感受时先接话再报正事，办事首跳先接一句短话别干等，全程只讲实际感受、不露底层技术词。"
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
