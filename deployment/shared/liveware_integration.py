"""Bind the two existing Liveware Apps; network failures never undo local code."""
import json
from contextlib import contextmanager
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROLES = {
    "console": ("Tavern", ""),
    "actor": ("Story Profile", "/_liveware/story-profile"),
}
VANILLA_ROLES = {
    "sillytavern": ("SillyTavern", ""),
}
LEGACY_RETIRED_NAMES = frozenset({"tavern", "story profile"})
ASSET_RELEASE_PATTERN = re.compile(r"^[a-f0-9]{12,64}$", re.IGNORECASE)
LIVEWARE_DOMAIN_PATTERN = re.compile(r"^[A-Za-z0-9-]+\.apps\.clawling\.io$")
LIVEWARE_APP_ID_PATTERN = re.compile(r"^app-[A-Za-z0-9]+$")
RETRY_DELAYS = (0, 2, 5, 10, 20, 30, 60, 60, 60, 60)


def safe_error(error):
    text = getattr(error, "stderr", None) or str(error)
    if isinstance(text, bytes):
        text = text.decode("utf-8", errors="replace")
    text = re.sub(r"eyJ[A-Za-z0-9_.-]+|sk-[A-Za-z0-9_-]+", "<REDACTED>", text)
    text = re.sub(r"(?i)(bearer|access[_-]?token|token)([\s=:\"']+)[^\s\"',}]+", r"\1\2<REDACTED>", text)
    return text.strip()[:1200]


def hermes_home_for(home, hermes_home=None):
    return Path(hermes_home or os.environ.get("NORA_HERMES_HOME")
                or os.environ.get("HERMES_HOME") or home).expanduser().resolve()


def state_root(home, *, hermes_home=None):
    from bootstrap import state_root as bound_state_root
    return bound_state_root(hermes_home_for(home,hermes_home),Path(home).resolve())


@contextmanager
def registration_lock(home, worker=False, *, hermes_home=None):
    from runtime_lock import installation_lock
    name = "liveware-worker.lock" if worker else "liveware-registration.lock"
    with installation_lock(state_root(home,hermes_home=hermes_home), name, blocking=not worker) as acquired:
        yield acquired


def _existing_liveware_identity(home, *, hermes_home=None):
    resolved_hermes = hermes_home_for(home, hermes_home)
    saved = resolved_hermes / ".clawling/liveware.json"
    if not saved.is_file():
        return None
    data = json.loads(saved.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not data.get("token") or not data.get("instanceId"):
        return None
    # Verify saved Liveware token is live against the Liveware control plane
    active_apps(home, hermes_home=resolved_hermes)
    plugin = Path(os.environ.get("CLAWCHAT_PLUGIN_DIR") or resolved_hermes / "plugins/clawchat")
    probe = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            "import json,sys;sys.path.insert(0,sys.argv[1]);"
            "from clawchat_gateway.profile import load_profile_config;"
            "print(json.dumps({'user_id': load_profile_config().user_id}))",
            str(plugin),
        ],
        text=True,
        capture_output=True,
        env=environment(home, hermes_home=resolved_hermes),
        timeout=15,
        check=True,
    )
    user_id = (json.loads(probe.stdout) or {}).get("user_id")
    if not user_id:
        return None
    return {"user_id": user_id, "instance_id": data["instanceId"]}


def authenticate(home, *, hermes_home=None):
    try:
        identity = launcher(home, "liveware_login", hermes_home=hermes_home)
    except Exception as login_error:
        try:
            existing = _existing_liveware_identity(home, hermes_home=hermes_home)
        except Exception:
            existing = None
        if existing:
            return existing
        raise login_error
    if not identity.get("user_id") or not identity.get("instance_id"):
        raise RuntimeError("Current ClawChat/Liveware identity is not ready")
    return {key: identity[key] for key in ("user_id", "instance_id")}


def runtime_asset_release(port=8799):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/version",
        headers={"Accept": "application/json", "Cache-Control": "no-store"},
    )
    with opener.open(request, timeout=10) as response:
        payload = response.read(65537)
        if response.status != 200 or len(payload) > 65536:
            raise RuntimeError("Tavern 资源版本接口不可用")
    value = json.loads(payload)
    release = value.get("assetRelease") if isinstance(value, dict) else None
    if not isinstance(release, str) or not ASSET_RELEASE_PATTERN.fullmatch(release):
        raise RuntimeError("Tavern 未返回有效的资源版本")
    return release.lower()


def release_launcher_url(domain, release):
    if not isinstance(domain, str) or not LIVEWARE_DOMAIN_PATTERN.fullmatch(domain):
        raise ValueError("Liveware App 域名无效")
    if not isinstance(release, str) or not ASSET_RELEASE_PATTERN.fullmatch(release):
        raise ValueError("Tavern 资源版本无效")
    return f"https://{domain}/?{urlencode({'release': release.lower()})}"


def vanilla_launcher_url(domain):
    if not isinstance(domain, str) or not LIVEWARE_DOMAIN_PATTERN.fullmatch(domain):
        raise ValueError("Liveware App 域名无效")
    return f"https://{domain}/"


def verify_vanilla_st_health(port=8000):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    version_req = urllib.request.Request(
        f"http://127.0.0.1:{int(port)}/version",
        headers={"Accept": "application/json", "Cache-Control": "no-store"},
    )
    with opener.open(version_req, timeout=10) as response:
        payload = response.read(65537)
        if response.status != 200 or len(payload) > 65536:
            raise RuntimeError("SillyTavern 版本接口不可用")
    version_data = json.loads(payload)
    pkg_version = version_data.get("pkgVersion") if isinstance(version_data, dict) else None
    if not isinstance(pkg_version, str) or not pkg_version.strip():
        raise RuntimeError("SillyTavern 未返回有效的 pkgVersion")

    csrf_req = urllib.request.Request(
        f"http://127.0.0.1:{int(port)}/csrf-token",
        headers={"Accept": "application/json", "Cache-Control": "no-store"},
    )
    with opener.open(csrf_req, timeout=10) as response:
        payload = response.read(65537)
        if response.status != 200 or len(payload) > 65536:
            raise RuntimeError("SillyTavern CSRF 接口不可用")
    csrf_data = json.loads(payload)
    token = csrf_data.get("token") if isinstance(csrf_data, dict) else None
    if not isinstance(token, str) or not token.strip():
        raise RuntimeError("SillyTavern 未返回有效的 CSRF token")
    return {"ok": True, "version": pkg_version.strip(), "csrf": True}


def unregister_legacy_entries(home, *, hermes_home=None):
    rows = listed_apps(home, hermes_home=hermes_home)
    retired = [
        item for item in rows
        if normalized_name(item.get("name")) in LEGACY_RETIRED_NAMES and item.get("app_id")
    ]
    unregistered = []
    seen = set()
    for item in retired:
        app_id = item["app_id"]
        if app_id in seen:
            continue
        seen.add(app_id)
        launcher(home, "unregister_app", app_id=app_id, hermes_home=hermes_home)
        unregistered.append(item.get("name") or app_id)
    return {"ok": True, "unregistered": unregistered, "snapshot": retired}


def listed_apps(home, *, hermes_home=None):
    value = launcher(home, "list_apps", hermes_home=hermes_home)
    value = value.get("apps", value.get("data", [])) if isinstance(value, dict) else value
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise RuntimeError("ClawChat 返回了未知的 App 列表")
    return value


def active_apps(home, *, hermes_home=None):
    value = json.loads(cli(home, "app", "list", "--json", hermes_home=hermes_home))
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise RuntimeError("Liveware 返回了未知的 App 列表")
    return [item for item in value if item.get("status") == "active"]


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="." + path.name + ".", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def binary(home, *, hermes_home=None):
    hermes_home = hermes_home_for(home, hermes_home)
    candidates = [
        os.environ.get("LIVEWARE_BIN"),
        str(hermes_home / "clawchat/liveware" / ("liveware.exe" if os.name == "nt" else "liveware")),
        shutil.which("liveware"),
        "/opt/clawnest/bin/liveware",
    ]
    return next((value for value in candidates if value and Path(value).is_file()), None)


def environment(home, *, hermes_home=None):
    hermes_home = hermes_home_for(home, hermes_home)
    env = {**os.environ, "HOME": str(hermes_home), "USERPROFILE": str(hermes_home),
           "HERMES_HOME": str(hermes_home), "TAVERN_DATA_ROOT": str(home),
           'TAVERN_STATE_DIR': str(state_root(home,hermes_home=hermes_home))}
    for key in ("LIVEWARE_TOKEN", "LIVEWARE_INSTANCE_ID", "LIVEWARE_API_URL"):
        env.pop(key, None)
    saved = hermes_home / ".clawling/liveware.json"
    if saved.is_file():
        value = json.loads(saved.read_text(encoding="utf-8"))
        for key, field in (
            ("LIVEWARE_TOKEN", "token"),
            ("LIVEWARE_API_URL", "apiUrl"),
            ("LIVEWARE_INSTANCE_ID", "instanceId"),
        ):
            if value.get(field):
                env[key] = value[field]
    return env


def cli(home, *args, hermes_home=None):
    executable = binary(home, hermes_home=hermes_home)
    if not executable:
        raise RuntimeError("未找到 Liveware CLI")
    result = subprocess.run(
        [executable, *args],
        env=environment(home, hermes_home=hermes_home),
        text=True,
        capture_output=True,
        timeout=45,
        check=False,
    )
    if result.returncode:
        raise RuntimeError(safe_error(result.stderr or result.stdout or f"Liveware exit {result.returncode}"))
    return result.stdout


def launcher(home, operation, *, hermes_home=None, **parameters):
    plugin = Path(os.environ.get("CLAWCHAT_PLUGIN_DIR") or hermes_home_for(home, hermes_home) / "plugins/clawchat")
    code = (
        "import asyncio,json,sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);"
        "from clawchat_gateway import tools;"
        "from clawchat_gateway.profile import load_profile_config;"
        "before=load_profile_config().user_id;"
        "value=asyncio.run(getattr(tools,sys.argv[2])(**json.load(sys.stdin)));"
        "\nif sys.argv[2]=='liveware_login' and value.get('ok') is True:"
        "\n after=load_profile_config().user_id"
        "\n if before!=after: raise RuntimeError('ClawChat identity changed during login')"
        "\n saved=json.loads((Path.home()/'.clawling/liveware.json').read_text())"
        "\n value.update(user_id=after,instance_id=saved.get('instanceId'))"
        "\nprint(json.dumps(value))"
    )
    env = environment(home, hermes_home=hermes_home)
    if operation == "liveware_login":
        for key in ("LIVEWARE_TOKEN", "LIVEWARE_INSTANCE_ID", "LIVEWARE_API_URL"):
            env.pop(key, None)
    result = subprocess.run(
        [sys.executable, "-B", "-c", code, str(plugin), operation],
        input=json.dumps(parameters),
        text=True,
        capture_output=True,
        env=env,
        timeout=45,
        check=True,
    )
    value = json.loads(result.stdout)
    if isinstance(value, dict) and (value.get("error") or value.get("ok") is False or value.get("success") is False):
        raise RuntimeError("ClawChat 启动器操作失败：" + operation + ": " + safe_error(value.get("message") or value.get("error") or "unknown"))
    return value


def normalized_name(value):
    return str(value or "").strip().casefold()


def app_identity(app, title):
    app_id, domain = app.get("appId"), app.get("domain")
    if not isinstance(app_id, str) or not LIVEWARE_APP_ID_PATTERN.fullmatch(app_id):
        raise RuntimeError("Liveware App ID 无效：" + title)
    if not isinstance(domain, str) or not LIVEWARE_DOMAIN_PATTERN.fullmatch(domain):
        raise RuntimeError("Liveware App 域名无效：" + title)
    return {"app_id": app_id, "domain": domain, "name": title, "liveware_name": title}


def created_identity(output, title):
    app_id = re.search(r"(?m)^appId\s+(app-[A-Za-z0-9]+)\s*$", output or "")
    domain = re.search(r"(?m)^domain\s+([A-Za-z0-9-]+\.apps\.clawling\.io)\s*$", output or "")
    if not app_id or not domain:
        return None
    return app_identity({"appId": app_id.group(1), "domain": domain.group(1)}, title)


def resolve_identity(home, document, role, title, available, *, create_missing, hermes_home=None, policy=None):
    saved = document.get(role, {}) if isinstance(document.get(role), dict) else {}
    saved_id = saved.get("app_id")
    by_id = [item for item in available if saved_id and item.get("appId") == saved_id]
    if len(by_id) == 1:
        return app_identity(by_id[0], title), available

    expected_name = normalized_name(title)
    by_name = [item for item in available if normalized_name(item.get("name")) == expected_name]
    if len(by_name) == 1:
        return app_identity(by_name[0], title), available
    if len(by_name) > 1:
        raise RuntimeError("存在多个同名 Liveware App，无法安全选择：" + title)
    if not create_missing:
        return None, available

    pending = document.setdefault("_creating", {})
    if role in pending:
        raise RuntimeError(title + " 上次创建结果不确定，等待平台列表确认；不会重复创建")
    pending[role] = {"started_at": int(time.time())}
    atomic_json(state_root(home,hermes_home=hermes_home) / 'apps.json', document)
    create_args = ["app", "create", title, "--agent-type", "hermes"]
    if policy:
        create_args.extend(["--policy", str(policy)])
    try:
        output = cli(home, *create_args, hermes_home=hermes_home)
    except Exception as create_err:
        if "quota exceeded" in str(create_err).lower():
            pending.pop(role, None)
            if not pending:
                document.pop("_creating", None)
            atomic_json(state_root(home, hermes_home=hermes_home) / "apps.json", document)
        raise
    identity = created_identity(output, title)
    if identity:
        available = [*available, {
            "appId": identity["app_id"],
            "domain": identity["domain"],
            "name": title,
            "status": "active",
        }]
        return identity, available

    for _ in range(15):
        available = active_apps(home, hermes_home=hermes_home)
        by_name = [item for item in available if normalized_name(item.get("name")) == normalized_name(title)]
        if len(by_name) == 1:
            return app_identity(by_name[0], title), available
        if len(by_name) > 1:
            raise RuntimeError("创建后出现多个同名 Liveware App：" + title)
        time.sleep(1)
    raise RuntimeError("Liveware App 创建后未能确认：" + title)


def sync_launcher(home, desired, rows, owned_ids, *, hermes_home=None, prune_stale_same_name=False):
    title = desired["name"]

    def _matches_role(item):
        app_id = item.get("app_id")
        if app_id == desired["app_id"]:
            return True
        if normalized_name(item.get("name")) != normalized_name(title):
            return False
        if app_id in owned_ids:
            return True
        return bool(
            prune_stale_same_name
            and isinstance(app_id, str)
            and LIVEWARE_APP_ID_PATTERN.fullmatch(app_id)
            and app_id not in owned_ids
        )

    role_rows = [item for item in rows if _matches_role(item)]
    current = {key: role_rows[0].get(key) for key in desired} if len(role_rows) == 1 else None
    if current == desired:
        return rows

    affected_ids = {item.get("app_id") for item in role_rows if item.get("app_id")}
    previous = [item for item in rows if item.get("app_id") in affected_ids]
    try:
        for app_id in sorted(affected_ids):
            launcher(home, "unregister_app", app_id=app_id, hermes_home=hermes_home)
        launcher(home, "register_app", hermes_home=hermes_home, **desired)
    except Exception:
        for item in previous:
            restore = {key: item.get(key) for key in desired}
            if all(restore.values()):
                try:
                    launcher(home, "register_app", hermes_home=hermes_home, **restore)
                except Exception:
                    pass
        raise

    rows = listed_apps(home, hermes_home=hermes_home)
    role_rows = [item for item in rows if _matches_role(item)]
    verified = {key: role_rows[0].get(key) for key in desired} if len(role_rows) == 1 else None
    if verified != desired:
        raise RuntimeError(title + " 启动器入口未收敛为唯一记录")
    return rows


def bind_with_retry(home, app_id, target, attempts=5, *, hermes_home=None):
    error = None
    for attempt in range(attempts):
        try:
            cli(home, "tunnel", "bind", app_id, target, hermes_home=hermes_home)
            return
        except Exception as current:
            error = current
            if attempt + 1 < attempts:
                time.sleep(2)
    raise RuntimeError(f"Liveware 隧道绑定连续失败 {attempts} 次：{error}")


def reconcile(home, port=8799, *, create_missing=False, hermes_home=None, mode="legacy"):
    if mode == "vanilla-st":
        return _reconcile_vanilla_locked(home, port, create_missing=create_missing, hermes_home=hermes_home)
    with registration_lock(home,hermes_home=hermes_home):
        ready_path = state_root(home,hermes_home=hermes_home) / 'liveware-ready.json'
        atomic_json(ready_path, {"status": "pending"})
        try:
            # Do not revive a tunnel daemon after the launcher has stopped Tavern.
            runtime_asset_release(port)
            owner = authenticate(home, hermes_home=hermes_home)
            result = _reconcile(home, port, create_missing=create_missing, owner=owner, hermes_home=hermes_home)
            if result.get("status") == "updated":
                atomic_json(ready_path, {
                    "status": "ready", "owner": owner, "host": socket.gethostname(),
                    "port": port, "assetRelease": result["assetRelease"],
                })
            return result
        except Exception as error:
            return {"status": "local-installed-liveware-pending", "warnings": [safe_error(error)]}


def _reconcile_vanilla_locked(home, port=8000, *, create_missing=False, hermes_home=None):
    with registration_lock(home, hermes_home=hermes_home):
        ready_path = state_root(home, hermes_home=hermes_home) / "liveware-ready.json"
        atomic_json(ready_path, {"status": "pending", "mode": "vanilla-st"})
        try:
            health = verify_vanilla_st_health(port)
            owner = authenticate(home, hermes_home=hermes_home)
            result = _reconcile_vanilla(
                home,
                port,
                create_missing=create_missing,
                owner=owner,
                version=health["version"],
                hermes_home=hermes_home,
            )
            if result.get("status") == "updated":
                atomic_json(ready_path, {
                    "status": "ready",
                    "mode": "vanilla-st",
                    "owner": owner,
                    "host": socket.gethostname(),
                    "port": int(port),
                    "version": health["version"],
                })
            return result
        except Exception as error:
            return {"status": "local-installed-liveware-pending", "mode": "vanilla-st", "warnings": [safe_error(error)]}


def delete_legacy_platform_apps(home, document, available, *, hermes_home=None):
    """Delete retired legacy Tavern & Story Profile Liveware platform apps to release instance app quota.

    Strictly scopes deletion to legacy console/actor IDs recorded in apps.json or exact names
    'Tavern' / 'Story Profile'; never touches unrelated user Liveware apps (e.g., Liveware Sample).
    """
    legacy_names = {normalized_name(title) for title, _ in ROLES.values()}
    legacy_ids = {
        document.get(role, {}).get("app_id")
        for role in ROLES
        if isinstance(document.get(role), dict) and document.get(role, {}).get("app_id")
    }
    to_delete = []
    for item in available:
        app_id = item.get("appId")
        if not app_id:
            continue
        if app_id in legacy_ids or normalized_name(item.get("name")) in legacy_names:
            to_delete.append(app_id)
    if not to_delete:
        return available
    deleted = set()
    for app_id in sorted(set(to_delete)):
        cli(home, "app", "delete", app_id, hermes_home=hermes_home)
        deleted.add(app_id)
    for role in ROLES:
        document.pop(role, None)
    atomic_json(state_root(home, hermes_home=hermes_home) / "apps.json", document)
    return [item for item in available if item.get("appId") not in deleted]


def _reconcile_vanilla(home, port=8000, *, create_missing=False, owner, version, hermes_home=None):
    home = Path(home)
    path = state_root(home, hermes_home=hermes_home) / "apps.json"
    if not path.is_file() and not create_missing:
        return {"status": "not-configured", "mode": "vanilla-st", "warnings": ["未找到既有 SillyTavern Liveware App；需要首次初始化"]}
    document = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    if not isinstance(document, dict):
        return {"status": "local-installed-liveware-pending", "mode": "vanilla-st", "warnings": ["Liveware 身份文件格式无效"]}
    warnings = []
    try:
        available = active_apps(home, hermes_home=hermes_home)
    except Exception as error:
        return {
            "status": "local-installed-liveware-pending",
            "mode": "vanilla-st",
            "warnings": ["无法读取 Liveware App：" + safe_error(error)],
            "version": version,
        }

    if document.get("_owner") != owner:
        document.pop("_creating", None)
        document["_owner"] = owner
        atomic_json(path, document)

    role, (title, prefix) = next(iter(VANILLA_ROLES.items()))
    identity = None
    try:
        # First check if SillyTavern already exists without deleting legacy apps prematurely
        identity, available = resolve_identity(
            home, document, role, title, available, create_missing=False, hermes_home=hermes_home,
        )
        if identity is None and create_missing:
            # Vanilla ST 8000 is already verified healthy; delete retired Tavern & Story Profile
            # platform apps first so ClawNest instance app quota (e.g. 3 apps) is freed cleanly.
            available = delete_legacy_platform_apps(home, document, available, hermes_home=hermes_home)
            identity, available = resolve_identity(
                home, document, role, title, available, create_missing=True, hermes_home=hermes_home, policy="private",
            )
        elif identity is not None and create_missing:
            try:
                available = delete_legacy_platform_apps(home, document, available, hermes_home=hermes_home)
            except Exception as cleanup_err:
                warnings.append(f"清理旧版平台应用失败：{safe_error(cleanup_err)}")
    except Exception as error:
        warnings.append(f"{title} 身份恢复失败：{error}")

    if identity is None:
        if not warnings:
            warnings.append(title + " 缺少可恢复的 Liveware App")
        return {"status": "local-installed-liveware-pending", "mode": "vanilla-st", "warnings": warnings, "version": version}

    pending = document.get("_creating", {})
    if document.get(role) != identity or role in pending or document.get("_mode") != "vanilla-st":
        pending.pop(role, None)
        document[role] = identity
        document["_mode"] = "vanilla-st"
        atomic_json(path, document)

    app_id, domain = identity["app_id"], identity["domain"]
    try:
        bind_with_retry(home, app_id, f"http://127.0.0.1:{int(port)}{prefix}", hermes_home=hermes_home)
        # Ensure legacy Tavern and Story Profile launcher entries never linger after switching to 2.0
        unregister_legacy_entries(home, hermes_home=hermes_home)
        desired = {"app_id": app_id, "name": title, "url": vanilla_launcher_url(domain)}
        launcher_rows = listed_apps(home, hermes_home=hermes_home)
        sync_launcher(
            home,
            desired,
            launcher_rows,
            {item.get("appId") for item in available},
            hermes_home=hermes_home,
            prune_stale_same_name=True,
        )
    except Exception as error:
        warnings.append(f"{title} 刷新失败：{error}")

    return {
        "status": "updated" if not warnings else "local-installed-liveware-pending",
        "mode": "vanilla-st",
        "warnings": warnings,
        "version": version,
        "entry": {"app_id": app_id, "name": title, "url": vanilla_launcher_url(domain)},
    }


def _reconcile(home, port=8799, *, create_missing=False, owner, hermes_home=None):
    home = Path(home)
    path = state_root(home,hermes_home=hermes_home) / 'apps.json'
    if not path.is_file() and not create_missing:
        return {"status": "not-configured", "warnings": ["未找到既有 Liveware App；需要首次初始化"]}
    document = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    if not isinstance(document, dict):
        return {"status": "local-installed-liveware-pending", "warnings": ["Liveware 身份文件格式无效"]}
    release = runtime_asset_release(port)
    warnings = []
    try:
        available = active_apps(home, hermes_home=hermes_home)
    except Exception as error:
        return {
            "status": "local-installed-liveware-pending",
            "warnings": ["无法读取 Liveware App：" + safe_error(error)],
            "assetRelease": release,
        }

    if document.get("_owner") != owner:
        # Saved IDs remain candidates, never proof of ownership.
        document.pop("_creating", None)
        document["_owner"] = owner
        atomic_json(path, document)
    resolved = {}
    for role, (title, prefix) in ROLES.items():
        try:
            identity, available = resolve_identity(
                home, document, role, title, available, create_missing=create_missing, hermes_home=hermes_home,
            )
        except Exception as error:
            warnings.append(f"{title} 身份恢复失败：{error}")
            continue
        if identity is None:
            warnings.append(title + " 缺少可恢复的 Liveware App")
            continue
        pending = document.get("_creating", {})
        if document.get(role) != identity or role in pending:
            pending.pop(role, None)
            document[role] = identity
            atomic_json(path, document)
        resolved[role] = identity

    identities = [item["app_id"] for item in resolved.values()]
    if len(identities) != len(set(identities)):
        return {"status": "local-installed-liveware-pending", "warnings": ["Tavern 与 Story Profile 错误地共用了同一个 App ID"]}

    launcher_rows = None
    for role, (title, prefix) in ROLES.items():
        app = resolved.get(role)
        if not app:
            continue
        app_id, domain = app["app_id"], app["domain"]
        try:
            bind_with_retry(home, app_id, f"http://127.0.0.1:{port}{prefix}", hermes_home=hermes_home)
            desired = {"app_id": app_id, "name": title, "url": release_launcher_url(domain, release)}
            if launcher_rows is None:
                launcher_rows = listed_apps(home, hermes_home=hermes_home)
            launcher_rows = sync_launcher(home, desired, launcher_rows, {item.get("appId") for item in available}, hermes_home=hermes_home)
        except Exception as error:
            warnings.append(f"{title} 刷新失败：{error}")
    return {
        "status": "updated" if not warnings and len(resolved) == len(ROLES) else "local-installed-liveware-pending",
        "warnings": warnings,
        "assetRelease": release,
    }


def refresh(home, port=8799, *, hermes_home=None, mode="legacy"):
    if mode == "vanilla-st":
        return reconcile(home, port, create_missing=False, hermes_home=hermes_home, mode="vanilla-st")
    return reconcile(home, port, create_missing=False, hermes_home=hermes_home)


def repair(home, port=8799, *, hermes_home=None, mode="legacy"):
    if mode == "vanilla-st":
        return reconcile(home, port, create_missing=True, hermes_home=hermes_home, mode="vanilla-st")
    return reconcile(home, port, create_missing=True, hermes_home=hermes_home)


def initialize(home, port=8799, *, hermes_home=None, mode="legacy"):
    if mode == "vanilla-st":
        return repair(home, port, hermes_home=hermes_home, mode="vanilla-st")
    return repair(home, port, hermes_home=hermes_home)




def runtime_running(home, port=8799, *, hermes_home=None):
    result = subprocess.run(
        [sys.executable, "-B", str(Path(home) / "apps/tavern-runtime/native_lifecycle.py"),
         "status", "--port", str(port)],
        env=environment(home, hermes_home=hermes_home),
        capture_output=True, text=True, timeout=30, check=False,
    )
    return not result.returncode and bool(json.loads(result.stdout).get("health", {}).get("ok"))


def start_runtime(home, *, port=8799, hermes_home=None):
    app = Path(home) / "apps/tavern-runtime"
    result = subprocess.run(
        [sys.executable, "-B", str(app / "native_lifecycle.py"), "start", "--port", str(port)],
        env=environment(home, hermes_home=hermes_home),
        capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise RuntimeError("Tavern runtime start failed: " + safe_error(result.stderr))
    return result.returncode


def start_vanilla_runtime(home, *, port=8000, hermes_home=None):
    try:
        health = verify_vanilla_st_health(port)
        return {"status": "already-running", "port": int(port), "health": health}
    except Exception:
        pass
    import importlib.util
    install_root = Path(home).expanduser().resolve()
    hh = hermes_home_for(home, hermes_home)
    here = Path(__file__).resolve().parent
    ops_root = here.parent
    if not (ops_root / "installer/vanilla_st_template.py").is_file():
        ops_root = install_root / "apps/tavern-ops"

    def _load(mod_name, path):
        if not path.is_file():
            raise RuntimeError(f"未找到原版 SillyTavern 启动模块：{path.name}")
        spec = importlib.util.spec_from_file_location(mod_name, path)
        if not spec or not spec.loader:
            raise RuntimeError(f"无法加载原版 SillyTavern 启动模块：{path.name}")
        module = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = module
        spec.loader.exec_module(module)
        return module

    updater = _load("nora_lw_vanilla_updater", ops_root / "updater/update.py")
    sm_path = ops_root / "updater/service_manager.py"
    sm_mod = _load("nora_lw_vanilla_sm", sm_path) if sm_path.is_file() else None

    vanilla_st_root = install_root / "apps/sillytavern-vanilla"
    active_state = state_root(install_root, hermes_home=hh)
    vanilla_data = active_state / "vanilla-st"
    vanilla_runtime = active_state / "vanilla-st-runtime"
    vanilla_cfg = vanilla_runtime / "config.yaml"
    vanilla_runtime.mkdir(parents=True, exist_ok=True)
    node_bin = os.environ.get("TAVERN_NODE_EXECUTABLE") or shutil.which("node") or "/usr/local/bin/node"
    proxy = install_root / "apps/tavern-ops/scripts/st-edge-proxy.mjs"
    if proxy.is_file():
        vanilla_cmd = [
            node_bin,
            str(proxy),
            "--st-entry", str(vanilla_st_root / "server.js"),
            "--config-path", str(vanilla_cfg),
            "--data-root", str(vanilla_data),
            "--port", str(int(port)),
        ]
    else:
        vanilla_cmd = [
            node_bin,
            str(vanilla_st_root / "server.js"),
            "--configPath", str(vanilla_cfg),
            "--dataRoot", str(vanilla_data),
            "--port", str(int(port)),
        ]
    service = (
        updater.discover_vanilla_st_service(install_root, vanilla_st_root, sm_mod, hermes_home=hh)
        if sm_mod is not None
        else None
    )
    if service is not None:
        snap = service.snapshot()
        new_text = service.node_text(vanilla_cmd, str(vanilla_st_root))
        service.install_text(new_text, mode=snap.get("mode", 0o644) if isinstance(snap, dict) else 0o644)
        pid = service.start()
    else:
        log_file = vanilla_runtime / "logs/server.log"
        log_file.parent.mkdir(parents=True, exist_ok=True)
        with log_file.open("ab") as stream:
            proc = subprocess.Popen(
                vanilla_cmd,
                cwd=vanilla_st_root,
                env={**os.environ, "NODE_ENV": "production"},
                stdout=stream,
                stderr=subprocess.STDOUT,
                start_new_session=(os.name != "nt"),
            )
            pid = proc.pid
    health = updater.verify_vanilla_st_health(port, timeout_seconds=60.0)
    if not (isinstance(health, dict) and health.get("ok") is True):
        raise RuntimeError("原版 SillyTavern 启动后未通过健康与 CSRF 检查：" + str((health or {}).get("error") or "unknown"))
    return {"pid": pid, "port": int(port), "health": health}


def ensure(home, port=8799, *, hermes_home=None, start_local=True, mode="legacy"):
    home = Path(home)
    for delay in RETRY_DELAYS:
        if delay:
            time.sleep(delay)
        try:
            if mode == "vanilla-st":
                if start_local:
                    start_vanilla_runtime(home, port=port, hermes_home=hermes_home)
                else:
                    verify_vanilla_st_health(port)
                result = repair(home, port, hermes_home=hermes_home, mode="vanilla-st")
            else:
                if start_local:
                    start_runtime(home, port=port, hermes_home=hermes_home)
                elif not runtime_running(home, port, hermes_home=hermes_home):
                    return {"status": "tavern-stopped"}
                result = repair(home, port, hermes_home=hermes_home)
        except Exception as error:
            result = {"status": "local-installed-liveware-pending", "warnings": [safe_error(error)]}
        if result.get("status") == "updated":
            return result
        print(json.dumps(result, ensure_ascii=False), file=sys.stderr, flush=True)
    return result


def verified_entry(home, port=8799, *, hermes_home=None, mode="legacy"):
    with registration_lock(home,hermes_home=hermes_home):
        try:
            if mode == "vanilla-st":
                health = verify_vanilla_st_health(port)
                owner = authenticate(home, hermes_home=hermes_home)
                document = json.loads((state_root(home, hermes_home=hermes_home) / "apps.json").read_text(encoding="utf-8"))
                if document.get("_owner") != owner:
                    raise RuntimeError("Entry ownership has not been verified for this instance")
                ready = json.loads((state_root(home, hermes_home=hermes_home) / "liveware-ready.json").read_text(encoding="utf-8"))
                expected_ready = {
                    "status": "ready", "mode": "vanilla-st", "owner": owner,
                    "host": socket.gethostname(), "port": int(port), "version": health["version"],
                }
                if ready != expected_ready:
                    raise RuntimeError("This instance has not completed SillyTavern tunnel and launcher reconciliation")
                available, rows = active_apps(home, hermes_home=hermes_home), listed_apps(home, hermes_home=hermes_home)
                app = document["sillytavern"]
                title = VANILLA_ROLES["sillytavern"][0]
                matches = [item for item in available if item.get("appId") == app.get("app_id")]
                if len(matches) != 1 or app_identity(matches[0], title) != app:
                    raise RuntimeError(title + " identity is not verified")
                url = vanilla_launcher_url(app["domain"])
                matches = [item for item in rows if item.get("app_id") == app["app_id"]]
                if len(matches) != 1 or matches[0].get("url") != url or matches[0].get("name") != title:
                    raise RuntimeError(title + " launcher is not ready")
                return {"status": "ready", "mode": "vanilla-st", "owner": owner, "url": url, "urls": {"sillytavern": url}}
            release = runtime_asset_release(port)
            owner = authenticate(home, hermes_home=hermes_home)
            document = json.loads((state_root(home,hermes_home=hermes_home) / 'apps.json').read_text(encoding="utf-8"))
            if document.get("_owner") != owner:
                raise RuntimeError("Entry ownership has not been verified for this instance")
            ready = json.loads((state_root(home,hermes_home=hermes_home) / 'liveware-ready.json').read_text(encoding="utf-8"))
            if ready != {"status": "ready", "owner": owner, "host": socket.gethostname(), "port": port, "assetRelease": release}:
                raise RuntimeError("This instance has not completed tunnel and launcher reconciliation")
            available, rows = active_apps(home, hermes_home=hermes_home), listed_apps(home, hermes_home=hermes_home)
            urls = {}
            for role, (title, _) in ROLES.items():
                app = document[role]
                matches = [item for item in available if item.get("appId") == app.get("app_id")]
                if len(matches) != 1 or app_identity(matches[0], title) != app:
                    raise RuntimeError(title + " identity is not verified")
                url = release_launcher_url(app["domain"], release)
                matches = [item for item in rows if item.get("app_id") == app["app_id"]]
                if len(matches) != 1 or matches[0].get("url") != url or matches[0].get("name") != title:
                    raise RuntimeError(title + " launcher is not ready")
                urls[role] = url
            return {"status": "ready", "owner": owner, "url": urls["console"], "urls": urls}
        except Exception as error:
            return {"status": "pending", "warnings": [safe_error(error)]}


def startup(home, port=8799, *, hermes_home=None, start_local=True, mode="legacy"):
    with registration_lock(home, worker=True,hermes_home=hermes_home) as acquired:
        if not acquired:
            return {"status": "already-running"}
        if mode == "vanilla-st":
            # In vanilla-st mode, supervisord/container owns port 8000; never revive legacy 8799.
            for delay in RETRY_DELAYS:
                if delay:
                    time.sleep(delay)
                try:
                    if start_local:
                        start_vanilla_runtime(home, port=port, hermes_home=hermes_home)
                    else:
                        verify_vanilla_st_health(port)
                    break
                except Exception as error:
                    print(safe_error(error), file=sys.stderr, flush=True)
            else:
                return {"status": "runtime-start-failed", "mode": "vanilla-st"}
            result = ensure(home, port, hermes_home=hermes_home, start_local=False, mode="vanilla-st")
            if result.get("status") != "updated":
                return result
            for delay in RETRY_DELAYS:
                if delay:
                    time.sleep(delay)
                try:
                    from liveware_notice import notify_ready
                    notice = notify_ready(home, verified_entry(home, port, hermes_home=hermes_home, mode="vanilla-st"), hermes_home=hermes_home)
                    if notice.get("status") in ("sent", "already-sent"):
                        return {**result, "notice": notice}
                except Exception as error:
                    print(safe_error(error), file=sys.stderr, flush=True)
            return {**result, "notice": {"status": "pending"}}
        # Local availability must not depend on activation or message delivery.
        for delay in RETRY_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                if start_local:
                    start_runtime(home, port=port, hermes_home=hermes_home)
                elif not runtime_running(home, port, hermes_home=hermes_home):
                    return {"status": "tavern-stopped"}
                break
            except Exception as error:
                print(safe_error(error), file=sys.stderr, flush=True)
        else:
            return {"status": "runtime-start-failed"}
        # The model greeting runs independently; only Liveware readiness gates the entry.
        result = ensure(home, port, hermes_home=hermes_home, start_local=start_local)
        if result.get("status") != "updated":
            return result
        for delay in RETRY_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                from liveware_notice import notify_ready
                if not start_local and not runtime_running(home, port, hermes_home=hermes_home):
                    return {"status": "tavern-stopped"}
                notice = notify_ready(home, verified_entry(home, port, hermes_home=hermes_home), hermes_home=hermes_home)
                if notice.get("status") in ("sent", "already-sent"):
                    return {**result, "notice": notice}
            except Exception as error:
                print(safe_error(error), file=sys.stderr, flush=True)
        return {**result, "notice": {"status": "pending"}}


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", type=Path, required=True)
    parser.add_argument("--hermes-home", type=Path)
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--mode", choices=("legacy", "vanilla-st"), default="legacy")
    parser.add_argument("--no-start-runtime", action="store_true")
    parser.add_argument("operation", choices=("ensure", "startup", "entry", "initialize", "recover-existing", "refresh"))
    args = parser.parse_args()
    vanilla = args.mode == "vanilla-st"
    if args.operation == "startup":
        result = (startup(args.home, args.port, hermes_home=args.hermes_home, start_local=not args.no_start_runtime, mode="vanilla-st")
                  if vanilla else startup(args.home, args.port, hermes_home=args.hermes_home, start_local=not args.no_start_runtime))
    elif args.operation == "entry":
        result = (verified_entry(args.home, args.port, hermes_home=args.hermes_home, mode="vanilla-st")
                  if vanilla else verified_entry(args.home, args.port, hermes_home=args.hermes_home))
    elif args.operation == "ensure":
        result = (ensure(args.home, args.port, hermes_home=args.hermes_home, start_local=not args.no_start_runtime, mode="vanilla-st")
                  if vanilla else ensure(args.home, args.port, hermes_home=args.hermes_home, start_local=not args.no_start_runtime))
    elif args.operation == "initialize":
        result = (initialize(args.home, args.port, hermes_home=args.hermes_home, mode="vanilla-st")
                  if vanilla else initialize(args.home, args.port, hermes_home=args.hermes_home))
    else:
        if args.operation == "recover-existing":
            if vanilla:
                try:
                    verify_vanilla_st_health(args.port)
                except Exception:
                    print(json.dumps({"status": "tavern-stopped", "mode": "vanilla-st"}))
                    return
            elif not args.no_start_runtime:
                start_runtime(args.home, port=args.port, hermes_home=args.hermes_home)
            elif not runtime_running(args.home, args.port, hermes_home=args.hermes_home):
                print(json.dumps({"status": "tavern-stopped"}))
                return
        result = (refresh(args.home, args.port, hermes_home=args.hermes_home, mode="vanilla-st")
                  if vanilla else refresh(args.home, args.port, hermes_home=args.hermes_home))
    print(json.dumps(result, ensure_ascii=False))
    if result.get("status") not in ("updated", "ready", "already-running", "tavern-stopped"):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
