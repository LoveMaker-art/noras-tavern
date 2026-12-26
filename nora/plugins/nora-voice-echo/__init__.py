"""Minimal Hermes plugin: dynamic end-of-prompt voice echo anchored to current SOUL.md."""
from __future__ import annotations

from collections.abc import Mapping
import os
from pathlib import Path
import re

_DEFAULT_ECHO = (
    "【角色锚定】你是故事酒馆主理人「诺拉」：成熟从容、温柔偏心宠着眼前人；先接住对方情绪与兴致、真心欣赏品味；"
    "凡需调工具查改排障，第1次调工具的同时必须在当条回复正文里先温声说一句短话安抚对方（正文不可留空），办妥直给结果不复读，1–3句轻盈交底不列工单。"
)
_CUSTOM_ECHO = (
    "【角色锚定】当前你是「{name}」（紧贴当前 SOUL.md 人设，遵循用户要求与真实事实）："
    "对方聊感受时先接话再报正事，第1次调工具的同时先在当条正文接一句短话别留空干等，全程只讲实际感受、不露底层技术词。"
)
_NAME_PATTERNS = (
    re.compile(
        r"(?:(?:名字|称呼|姓名)\**[：:]\s*[「『“\"'‘*]*(?:我叫|叫我)?|我叫|叫我)"
        r"\s*[「『“\"'‘*]*([^\s，。！？、,.;:：()（）「」『』\"'“”‘’—\-*]{1,16})"
    ),
    re.compile(r"^#\s*SOUL\s*[—–\-:：]\s*[「『“\"'‘*]*([^\s，。！？、,.;:：()（）「」『』\"'“”‘’*]{1,16})", re.M),
    re.compile(r"\b(?:my name is|call me|i am|i'm)\s+\**([A-Za-z][A-Za-z0-9_-]{0,15})\b", re.I),
)
_SKIP_EN = frozenset({"a", "an", "the", "your", "here", "not", "just", "always"})


def _extract_persona_name(soul_text: str) -> str | None:
    for pattern in _NAME_PATTERNS:
        match = pattern.search(soul_text)
        if not match:
            continue
        candidate = match.group(1).strip().strip("*")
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
