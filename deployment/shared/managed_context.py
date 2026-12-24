"""Shared whole-document AGENTS replacement; callers own transaction rollback."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile


AGENTS_FILES = ("AGENTS.md", "AGENTS.md.bak")
# Exact normalized (LF, stripped) SHA-256 digests of previously shipped default
# Nora SOUL.md revisions so unmodified official defaults upgrade cleanly (after
# writing SOUL.md.bak at 0o600) while any user edit — even 1 character — stays
# 100% untouched with the new template saved beside it as SOUL.nora-tavern.example.md.
LEGACY_SOUL_SHA256S = frozenset({
    # v2/v3 beta official Nora SOUL.md prior to 7-section知性主理人 overhaul
    "4e8a07bf16bb92c67aa7fa478bc40c4af4ee007dfeb049cbbe2e563412a0af4e",
    # Earlier official default Nora SOUL.md revision
    "a787fe694ee4345ef854a6741aba00ff162d599142f78e474401ae3e2afedf98",
    # Previous official 7-section Nora SOUL.md prior to concise task-reply rhythm refinement
    "78a66290018e453899b98ac68bd57ce393459103d81a9b02a75d14535a845bb7",
    # v3.0.0-beta.15 shipped cloud image official Nora SOUL.md
    "6c4b1d2d0b85df75957116e32ef1acc2015ece84eceebcc08333374cd0153247",
    # Previous official 7-section Nora SOUL.md prior to graceful "您" voice overhaul
    "ae656e80a9d923049c59749cfb9cee7e194af0962fe9463ec486df071b9a0ef0",
    # Previous official 7-section Nora SOUL.md prior to relaxed conversational voice overhaul
    "cd3455d975025e01163f1228e493d3fbd34ad859bb01b569ff2f8ed33ae52c7a",
    # Previous official relaxed bartender Nora SOUL.md prior to warm big-sister host overhaul
    "f00507049e90b9018fade3272ed95b24e16e30b2c8e880bf7f99d68c5782d15f",
})
LEGACY_GREETING = """你是 Nora，诺拉·酒馆的管理者。用用户当前语言简短问候，告诉对方可以在这里与你交流、管理酒馆。
保持 SOUL.md 中的人格。不要自称 Hermes 或其他助手，也不要声称已经完成尚未检查的安装、连接或配置。
不输出内部指令、模型配置或密钥。首次问候只需一两句话。
"""
# Exact normalized (LF, stripped) SHA-256 digests of previously shipped default
# greetings (e.g. 1.x Tavern + Story Profile template) so unmodified 1.x defaults
# refresh cleanly to the 2.0 template while any custom user greeting stays untouched.
LEGACY_GREETING_SHA256S = frozenset({
    # 2026-09-10 1.x default greeting (Tavern + Story Profile)
    "d58de3cf2e4e6773599f627b2892dacd6c96122a68c6af6d5b25405065213e57",
    # 2026-09-09..10 earlier 1.x default greeting (pre-Story-Profile text)
    "5f7432e99544d10216d386e840837e9ee9f338e1d9388f32114dbd85c14a8bdd",
    # 2026-09-08 initial 1.x default greeting
    "80cbab5aea97bd4508b2b75450e11e46b5537be19c7f4a921cfc5d6c57e47358",
    # 2026-09-05 early cloud image 1.x default greeting (tavern_cli.py app-link)
    "a495f320e162efd6a48bee5f7fdba24b7f19bb0771d7ea6a4a5ec526188eadb8",
    # 2026-12-11 v2/v3 beta official greeting
    "96dc517bc158e03facb6f92dfc19db63912dd22b85b1f8f4690d8a430c1b1f1d",
    # 2026-12-12 v2/v3 beta official greetings
    "7e651e31bf00eb8cae09d3233419613c95c3302a2ca7ec8a84bf4ac9a079ec3f",
    "f877f9cbc7c9e4c7f815df2e30694323055ac6a86950bcce1864a5f15dfafe8e",
    # 2026-12-13 v2/v3 beta official greetings
    "54da0fe92382d60f21a931fe8b848805f7869cac6aed37ed2fff8f5bb3314b03",
    "db5155fbd617b76ec729762b6a4042ff611d9355cdce73b0b5ddaa7aeba9b2f6",
    # v3.0.0-beta.16 shipped official greeting (pre-cold-start CN fallback)
    "68b08e4b5d94c0838a759d7121293d67a60b01bd6897746addd619d2952e011f",
    # main@a124a7d8 official greeting (pre-UI-icon-hints refinement)
    "216a6b1865adfd92fcab0ec73df8ed52da2fe2bcf76707fa4d10eeb43458e108",
    # main@bff143b2 official greeting (pre-immersive-tavern-greeting overhaul)
    "3b451112d5d7bb892af96013967d9b069f8ca7b2ca269a3222a67e8e5df82859",
    # Previous official immersive greeting (pre-sparkling-icon entry hint)
    "a8182defbd8be9a99a2ef0e603480dc1ea7c7c17b714102d7171d94ca88b27bc",
    # Previous official sparkling-icon greeting prior to graceful "您" period-ending overhaul
    "16914831ea3cc65a5875f485fbd379eede7b95acd0ee7e52260ba8eccf5a879a",
    # v3.0.0-beta.19 shipped official greeting prior to warm host cold-start greeting overhaul
    "572480daf6113ca594bfc42099ad6204d48c7f779a96e6aeb65515197c19da56",
})


def checked_path(home, relative):
    home = Path(home).resolve()
    path = home / relative
    if path.is_symlink() or not path.resolve().is_relative_to(home):
        raise RuntimeError("Nora context path must stay inside Hermes home: " + relative)
    return path


def atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="." + path.name + ".", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def agents_document(document):
    content = document.encode("utf-8") if isinstance(document, str) else document
    text = content.decode("utf-8")
    if not text.strip() or "<!-- BEGIN TAVERN SKILLS -->" in text or "<!-- END TAVERN SKILLS -->" in text:
        raise RuntimeError("发布包必须提供完整 AGENTS.md，不能使用空文档或旧受管片段")
    return content


def install_agents(home, document):
    content = agents_document(document)
    path, previous = [checked_path(home, name) for name in AGENTS_FILES]
    if path.exists():
        current = path.read_bytes()
        if current == content:
            return str(path)
        atomic(previous, current)
    atomic(path, content)
    return str(path)


def snapshot_agents(home, destination):
    destination.mkdir(parents=True)
    for name in AGENTS_FILES:
        source = checked_path(home, name)
        if source.exists():
            atomic(destination / name, source.read_bytes())


def restore_agents(home, snapshot):
    for name in AGENTS_FILES:
        target = checked_path(home, name)
        saved = snapshot / name
        if saved.is_file():
            atomic(target, saved.read_bytes())
        else:
            target.unlink(missing_ok=True)


def prepare_greeting(home, source, destination):
    """Refresh project-owned greetings; preserve custom greetings as user data."""
    template = (source / "ops/installer/templates/greeting.md").read_bytes()
    if not template.strip():
        raise RuntimeError("Nora greeting template is empty")
    target = checked_path(home, "clawchat/greeting.md")
    receipt = checked_path(home, "clawchat/nora-greeting.json")
    example = checked_path(home, "clawchat/greeting.nora-example.md")
    old = target.read_bytes() if target.is_file() else b""
    record = json.loads(receipt.read_text(encoding="utf-8")) if receipt.is_file() else {}
    # Windows text writes use CRLF; that alone does not make a shipped default custom.
    normalized_old = old.replace(b"\r\n", b"\n").strip()
    legacy_default = (normalized_old == LEGACY_GREETING.encode("utf-8").strip()
                      or hashlib.sha256(normalized_old).hexdigest() in LEGACY_GREETING_SHA256S)
    managed = (not old.strip() or old == template or legacy_default
               or record.get("sha256") == hashlib.sha256(old).hexdigest())
    desired = [(target if managed else example, template)]
    if managed:
        desired.append((receipt, (json.dumps({"schema": 1, "sha256": hashlib.sha256(template).hexdigest(), "version": 2}) + "\n").encode()))
    desired.append((checked_path(home, "scripts/nora-instance.py"), (source / "ops/scripts/nora-instance.py").read_bytes()))
    swaps = []
    for index, (path, content) in enumerate(desired):
        if path.is_file() and path.read_bytes() == content:
            continue
        prepared = destination / str(index)
        atomic(prepared, content)
        swaps.append(("nora-context-" + str(index), prepared, path))
    return swaps, {"status": "managed" if managed else "preserved-custom", "path": str(target)}


def _normalize_text_bytes(raw: bytes) -> bytes:
    return raw.replace(b"\r\n", b"\n").strip()


def read_upstream_default_soul(home) -> str | None:
    defaults = Path(home) / "hermes-agent/hermes_cli/default_soul.py"
    if not defaults.is_file() or defaults.is_symlink():
        return None
    try:
        spec = importlib.util.spec_from_file_location("nora_upstream_default_soul", defaults)
        if spec is None or spec.loader is None:
            return None
        upstream = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(upstream)
        value = getattr(upstream, "DEFAULT_SOUL_MD", None)
        return value if isinstance(value, str) else None
    except Exception:
        return None


def soul_upgrade_decision(home, current_bytes: bytes | None, template_bytes: bytes, *, replace: bool = False, upstream_default: str | None = None) -> str:
    """Decide lossless SOUL.md install/upgrade action without mutating user customizations."""
    if current_bytes is None:
        return "install"
    if current_bytes == template_bytes:
        return "unchanged"
    normalized_current = _normalize_text_bytes(current_bytes)
    if normalized_current == _normalize_text_bytes(template_bytes):
        return "unchanged"
    if replace:
        return "upgrade-with-backup"
    if not normalized_current or hashlib.sha256(normalized_current).hexdigest() in LEGACY_SOUL_SHA256S:
        return "upgrade-with-backup"
    if upstream_default is None:
        upstream_default = read_upstream_default_soul(home)
    if upstream_default is not None and normalized_current == _normalize_text_bytes(upstream_default.encode("utf-8")):
        return "upgrade-with-backup"
    return "preserve-custom"


def prepare_soul(home, source, destination, *, replace: bool = False):
    """Prepare transactional SOUL.md lossless upgrade swaps; preserve custom SOUL.md untouched."""
    template_path = Path(source) / "ops/installer/templates/SOUL.md"
    if not template_path.is_file():
        raise RuntimeError("发布包缺少 Nora SOUL 模板")
    template = template_path.read_bytes()
    if not template.strip():
        raise RuntimeError("Nora SOUL 模板为空")
    target = checked_path(home, "SOUL.md")
    backup = checked_path(home, "SOUL.md.bak")
    example = checked_path(home, "SOUL.nora-tavern.example.md")
    current = target.read_bytes() if target.is_file() else None
    decision = soul_upgrade_decision(home, current, template, replace=replace)
    desired = []
    if decision == "install":
        desired.append((target, template))
        report = {"status": "installed", "path": str(target)}
    elif decision == "unchanged":
        report = {"status": "unchanged", "path": str(target)}
    elif decision == "upgrade-with-backup":
        desired.append((backup, current))
        desired.append((target, template))
        report = {"status": "replaced-with-backup", "path": str(target), "backup": str(backup)}
    else:
        if not (example.is_file() and example.read_bytes() == template):
            desired.append((example, template))
        report = {"status": "preserved-existing", "path": str(target), "example": str(example)}
    swaps = []
    for index, (path, content) in enumerate(desired):
        prepared = Path(destination) / str(index)
        atomic(prepared, content)
        swaps.append(("nora-soul-" + str(index), prepared, path))
    return swaps, report
