#!/usr/bin/env python3
"""Send the Nora Tavern update notice as one Markdown chat bubble."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sqlite3
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

HERMES_HOME = Path(os.environ.get("HERMES_HOME") or Path(__file__).resolve().parents[1]).expanduser().resolve()
PLUGIN_ROOT = HERMES_HOME / "plugins" / "clawchat"
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))


def _locale_code(value: str | None) -> str:
    raw = str(value or "").strip().replace("_", "-").lower()
    if raw in {"zh-hant", "zh-tw", "zh-hk", "zh-mo"}:
        return "zh-Hant"
    if raw == "zh" or raw.startswith("zh-"):
        return "zh"
    return "en"


def _read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _is_launcher_managed() -> bool:
    """Return True only for legacy 1.x desktop launcher-managed instances."""
    mode_marker = _read_json(HERMES_HOME / "tavern-state" / "vanilla-st-mode.json")
    if mode_marker.get("mode") == "vanilla-st":
        return False
    instance_path = HERMES_HOME / "nora-instance.json"
    if not instance_path.is_file():
        return False
    instance = _read_json(instance_path)
    if instance.get("runtimeMode") == "vanilla-st" or instance.get("deployment") == "core":
        return False
    return True


def _owner_locale() -> str:
    path = HERMES_HOME / "memories" / "owner.md"
    try:
        in_metadata = False
        for line in path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped == "<!-- clawchat:metadata:start -->":
                in_metadata = True
                continue
            if stripped == "<!-- clawchat:metadata:end -->":
                break
            if in_metadata and stripped.startswith("agent_owner_locale:"):
                return _locale_code(stripped.split(":", 1)[1])
    except OSError:
        pass
    if (HERMES_HOME / "nora-instance.json").is_file():
        return "zh"
    return "en"


def _load_extra_config() -> dict[str, Any]:
    try:
        import yaml
    except ModuleNotFoundError:
        from ruamel.yaml import YAML as _RuamelYAML

        class _RuamelYamlCompat:
            @staticmethod
            def safe_load(stream):
                return _RuamelYAML(typ="safe").load(stream)

        yaml = _RuamelYamlCompat

    path = HERMES_HOME / "config.yaml"
    if not path.is_file():
        return {}
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return (((raw.get("platforms") or {}).get("clawchat") or {}).get("extra") or {})


def _owner_conversation_id(account_id: str) -> str:
    db_path = HERMES_HOME / "clawchat" / "clawchat.sqlite"
    with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as connection:
        row = connection.execute(
            """
            SELECT conversation_id
              FROM activations
             WHERE account_id = ?
               AND conversation_id IS NOT NULL
               AND conversation_id <> ''
             LIMIT 1
            """,
            (account_id,),
        ).fetchone()
    if row is None:
        raise RuntimeError("ClawChat owner conversation is not available")
    return str(row[0])


def _markdown(
    installed: str,
    latest: str,
    summary: str = "",
    locale: str | None = None,
    launcher_managed: bool | None = None,
) -> str:
    language = _locale_code(locale)
    summary = str(summary or "").strip()
    use_launcher = _is_launcher_managed() if launcher_managed is None else launcher_managed
    if language == "en":
        cta = (
            "**Open the Nora launcher and check versions before updating.**"
            if use_launcher
            else "**To update, just tell me right here in chat and I'll run the upgrade after your confirmation.**"
        )
        return "\n".join(
            (
                "## Tavern update available",
                "",
                f"**Current version:** {installed}",
                f"**Latest version:** {latest}",
                "",
                "### Update summary",
                "",
                summary or "No update summary was provided.",
                "",
                cta,
            )
        )
    cta = (
        "**请打开诺拉启动器检查版本，再选择更新方式。**"
        if use_launcher
        else "**如需更新，直接在这里告诉我即可，我会在你确认后自动完成升级。**"
    )
    return "\n".join(
        (
            "## 酒馆发现新版本",
            "",
            f"**当前版本：** {installed}",
            f"**最新版本：** {latest}",
            "",
            "### 更新摘要",
            "",
            summary or "发布页暂未提供更新摘要。",
            "",
            cta,
        )
    )


async def _send(
    installed: str,
    latest: str,
    account_id: str,
    summary: str = "",
    locale: str | None = None,
) -> None:
    from clawchat_gateway.standalone_send import standalone_send

    result = await standalone_send(
        SimpleNamespace(extra=_load_extra_config()),
        _owner_conversation_id(account_id),
        _markdown(installed, latest, summary, locale or _owner_locale()),
    )
    if not result.get("success"):
        raise RuntimeError(str(result.get("error") or "ClawChat delivery failed"))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--installed", required=True)
    parser.add_argument("--latest", required=True)
    parser.add_argument("--summary", default="")
    parser.add_argument("--account-id", default="default")
    parser.add_argument("--locale", help="Override owner locale for tests/dry-runs")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    locale = args.locale or _owner_locale()
    if args.dry_run:
        print(
            json.dumps(
                {
                    "kind": "text",
                    "locale": _locale_code(locale),
                    "text": _markdown(args.installed, args.latest, args.summary, locale),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0
    asyncio.run(_send(args.installed, args.latest, args.account_id, args.summary, locale))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        # Cron records stderr locally; stdout stays empty so failures are not
        # delivered as a misleading update notification.
        print(f"ClawChat update notice delivery failed: {exc}", file=sys.stderr)
        raise SystemExit(1)
