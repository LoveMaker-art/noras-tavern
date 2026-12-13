"""Nora installation facts, independent of launcher UI and process state."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile

SKILLS = ("creative/tavern", "creative/tavern-ops", "creative/nora-cardforge", "system/nora-updater",
          "system/model-provider-config", "creative/nora-skill-library")
MANAGED_FILES = ("hooks/tavern-liveware-register/HOOK.yaml", "hooks/tavern-liveware-register/handler.py",
                 "scripts/nora-instance.py", "scripts/nora-tavern-update-check.py", "scripts/nora-tavern-card-send.py")
CLAWCHAT_SKILLS = ("clawchat-core", "clawchat-liveware", "clawchat-liveware-dev",
                   "clawchat-liveware-sample", "clawchat-set-greeting")
PROOFS = ("hermesContext", "mcpInstanceRead", "managedConfiguration", "clawchatRegistration")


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


def maintenance_run(command, **options):
    delegate = getattr(sys, '_nora_operation_delegate', None)
    if delegate is not None:
        # The validated delegate belongs to the stable APP wrapper. This module
        # can come from a prepared tree that is moved during a system exchange.
        delegate.assert_active()
        return delegate.run(command, **options)
    if any(name.startswith('NORA_OPERATION_') for name in os.environ):
        source = Path(__file__).with_name('operation_control.py')
        spec = importlib.util.spec_from_file_location('nora_system_control', source)
        control = importlib.util.module_from_spec(spec); spec.loader.exec_module(control)
        return control.managed_run(command, **options)
    return subprocess.run(command, **options)


def install_greeting(home, source):
    spec = importlib.util.spec_from_file_location("nora_managed_context", source / "ops/updater/managed_context.py")
    context = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(context)
    with tempfile.TemporaryDirectory(prefix="greeting-", dir=home) as temporary:
        swaps, report = context.prepare_greeting(home, source, Path(temporary))
        for _, prepared, target in swaps:
            context.atomic(target, prepared.read_bytes())
    return report


def record_files_ready(home, journal=None):
    files = inventory(home)
    files.update({name: digest(home / name) for name in MANAGED_FILES})
    save_json(home / "nora-installation.json", {"schema": 1, "files": files}, journal=journal)


def files_ready(home):
    record = read_json(home / "nora-installation.json")
    files = record.get("files")
    if record.get("schema") != 1 or not isinstance(files, dict) or not files:
        return False
    for name, expected in files.items():
        path = (home / name).resolve()
        if not path.is_relative_to(home.resolve()) or not path.is_file() or digest(path) != expected:
            return False
    return all((home / name).is_file() and (home / name).stat().st_size for name in ("SOUL.md", "AGENTS.md", "clawchat/greeting.md"))


def configure_managed(home, root, nora_home, port, source, python, env, *, journal=None, work=None):
    if journal is not None:
        for prepared, target in prepare_managed(home, root, nora_home, port, source, python, env, Path(work) / 'managed'):
            journal.apply(prepared, target)
        return
    save_json(home / "nora-instance.json", {"schema": 1, "noraHome": str(nora_home),
              "hermesHome": str(home), "installRoot": str(root), "port": port,
              "releaseChannel": os.environ.get("NORA_RELEASE_CHANNEL", "stable")})
    install_greeting(home, source)
    seed_clawchat_skills(home, python, env)


def prepare_managed(home, root, nora_home, port, source, python, env, destination):
    """Use the supported seeder in an isolated home, then expose owned swaps."""
    destination.mkdir(parents=True, exist_ok=True)
    instance = destination / 'instance.json'
    save_json(instance, {'schema': 1, 'noraHome': str(nora_home), 'hermesHome': str(home),
        'installRoot': str(root), 'port': port, 'releaseChannel': os.environ.get('NORA_RELEASE_CHANNEL', 'stable')})
    spec = importlib.util.spec_from_file_location('nora_prepared_context', source / 'ops/updater/managed_context.py')
    context = importlib.util.module_from_spec(spec); spec.loader.exec_module(context)
    greeting, _report = context.prepare_greeting(home, source, destination / 'greeting')
    seed_home = destination / 'seed-home'; seed_home.mkdir()
    config = home / 'config.yaml'
    if config.exists():
        recovery_module().reject_links(config)
        shutil.copy2(config, seed_home / 'config.yaml')
    existing = home / 'clawchat-skills'
    if existing.exists():
        recovery_module().reject_links(existing)
        shutil.copytree(existing, seed_home / 'clawchat-skills')
    seed_clawchat_skills(home, python, env, destination=seed_home)
    configuration = [(seed_home / 'config.yaml', config)] if (seed_home / 'config.yaml').is_file() else []
    return [(instance, home / 'nora-instance.json'), *[(prepared, target) for _, prepared, target in greeting], *configuration,
        (seed_home / 'clawchat-skills', home / 'clawchat-skills')]


def seed_clawchat_skills(home, python, env, *, destination=None):
    # Use the plugin's supported seeding/registration API, retaining newer managed skills.
    probe = '''
import sys
from pathlib import Path
home = Path.cwd()
sys.path.insert(0, sys.argv[1])
from clawchat_gateway import skill_update as skills
assert skills.bundled_skill_ids(), "No bundled ClawChat skills"
for name in skills.bundled_skill_ids():
    skills.seed_managed_skill(name, skills.bundled_skills_dir() / name / "SKILL.md")
skills.ensure_external_skills_dir()
'''
    working = Path(destination or home)
    environment = {**env, **({'HOME': str(working), 'HERMES_HOME': str(working), 'NORA_HERMES_HOME': str(working)} if destination else {})}
    result = maintenance_run([python, "-B", "-c", probe, str(home / 'plugins/clawchat')],
        cwd=working, env=environment, capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError("ClawChat 技能初始化失败")


def managed_problems(home, root, port):
    yaml = _import_yaml()
    problems = []
    instance = read_json(home / "nora-instance.json")
    if (instance.get("schema") != 1 or instance.get("port") != port
            or instance.get("hermesHome") != str(home) or instance.get("installRoot") != str(root)):
        problems.append("Hook / 定时任务未绑定当前实例")
    for name in MANAGED_FILES:
        if not (home / name).is_file():
            problems.append("缺少托管组件：" + name)
    try:
        hook = yaml.safe_load((home / MANAGED_FILES[0]).read_text(encoding="utf-8"))
        if hook.get("events") != ["gateway:startup"]:
            problems.append("Nora 启动 Hook 未注册")
        config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
        external = config.get("skills", {}).get("external_dirs", [])
        if not any((home / item).resolve() == (home / "clawchat-skills").resolve() for item in external):
            problems.append("ClawChat 技能未加入 Hermes 搜索路径")
    except (OSError, ValueError, TypeError, AttributeError, yaml.YAMLError):
        problems.append("Hook / ClawChat 技能配置无效")
    for name in CLAWCHAT_SKILLS:
        file = home / "clawchat-skills" / name / "SKILL.md"
        if not file.is_file() or not file.read_text(encoding="utf-8").strip():
            problems.append("缺少 ClawChat 技能：" + name)
    greeting = home / "clawchat/greeting.md"
    if not greeting.is_file() or not greeting.read_text(encoding="utf-8").strip():
        problems.append("缺少 Nora 首次问候配置")
    samples = home / "skills/creative/nora-cardforge/resources/starter-stories"
    stories = read_json(samples / "manifest.json").get("stories", [])
    expected = {"suzhou-rain", "xiamen-breeze"}
    if not isinstance(stories, list) or {item.get("id") for item in stories if isinstance(item, dict)} != expected:
        problems.append("内置故事资源清单不完整")
    else:
        for item in stories:
            if not isinstance(item, dict):
                problems.append("内置故事清单格式错误")
                continue
            file = (samples / str(item.get("file", ""))).resolve()
            if not file.is_relative_to(samples.resolve()) or not file.is_file() or digest(file) != item.get("sha256"):
                problems.append("内置故事资源校验失败")
                continue
            card = read_json(file)
            data = card.get("data", {})
            if card.get("spec") != "chara_card_v2" or not all(data.get(key) for key in ("name", "description", "scenario", "first_mes")):
                problems.append("内置故事卡内容不完整")
    for name in ("references/starter-stories.md", "scripts/starter-story.py"):
        if not (home / "skills/creative/nora-cardforge" / name).is_file():
            problems.append("缺少故事按需导入组件：" + name)
    jobs = read_json(home / "cron/jobs.json").get("jobs", [])
    if not isinstance(jobs, list):
        problems.append("Nora 定时任务记录格式错误")
        jobs = []
    selected = [job for job in jobs if isinstance(job, dict) and
                job.get("script") in ("nora-tavern-update-check.py", "nora-tavern-update-check.sh")]
    if len(selected) != 1 or not all((
            selected[0].get("script") == "nora-tavern-update-check.py",
            selected[0].get("enabled") is True, selected[0].get("no_agent") is True,
            selected[0].get("deliver") == "local",
            isinstance(selected[0].get("schedule"), dict) and selected[0]["schedule"].get("expr") == "0 9 * * *")):
        problems.append("Nora 定时检查任务缺失、重复或配置错误")
    return problems


def read_json(path):
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def save_json(path, value, *, journal=None):
    path = Path(path)
    if journal is not None:
        journal.apply_bytes(path, json.dumps(value, ensure_ascii=False, indent=2).encode('utf-8'))
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".nora-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def recovery_module():
    here = Path(__file__).resolve().parent
    source = here / 'update_recovery.py'
    if not source.is_file():
        source = here.parent / 'update/recovery.py'
    spec = importlib.util.spec_from_file_location('nora_update_recovery', source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def update_recovery(root, home=None):
    root = Path(root)
    file = root / 'tavern-updates/transaction.json'
    if not os.path.lexists(file):
        return None
    record = read_json(file)
    if record.get('schema') == 1 and record.get('status') in ('committed', 'restored'):
        return None
    # Keep the durable service plan/configuration hashes in the backend. The
    # renderer only needs the available action and its explanation.
    result = {'status': record.get('status', 'unknown'),
              'backup': record.get('backup', str(root / 'tavern-backups'))}
    try:
        result.update(recovery_module().assess(home or root.parent / 'hermes', root))
    except (OSError, ImportError, ValueError):
        result.update(canRecover=False, reason='恢复组件不可用，请保留日志和备份。')
    return result


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(home):
    files = {}
    for skill in SKILLS:
        root = home / "skills" / skill
        if not (root / "SKILL.md").is_file():
            raise RuntimeError("缺少 Nora 技能：" + skill)
        for file in root.rglob("*"):
            if file.is_file():
                files[str(file.relative_to(home)).replace(os.sep, "/")] = digest(file)
    compatibility = home / "skills/system/tavern-updater"
    for file in compatibility.rglob("*"):
        if file.is_file():
            files[str(file.relative_to(home)).replace(os.sep, "/")] = digest(file)
    return files


def valid_version(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-beta\.[0-9]+)?", value) is not None


def valid_commit(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{40}", value) is not None


def acceptance_record_problems(record):
    """Validate historical proof, without reading or rewriting user files."""
    problems = []
    if type(record.get("schema")) is not int or record["schema"] != 1:
        problems.append("Nora 初始化验收记录格式无效或尚未验证")
    proof = record.get("proof") if isinstance(record.get("proof"), dict) else {}
    if any(proof.get(name) is not True for name in PROOFS):
        problems.append("缺少 Nora 实际加载检查结果")
    if type(record.get("setupCompleted")) is not bool:
        problems.append("Nora 首次配置完成记录格式无效")
    if not valid_version(record.get("version")) or not valid_commit(record.get("commit")):
        problems.append("Nora 初始化验收记录的版本或提交标识无效")
    return problems


def acceptance_records(root):
    """Both readiness levels require the same supported, consistent receipts.

    Schema 1 is written by first installation; schema 2 by the updater. The
    initialization record remains schema 1. Extra historical metadata is not a
    requirement for either level, and malformed evidence is never repaired here.
    """
    record = read_json(root / "tavern-updates/nora-system.json")
    receipt = read_json(root / "tavern-updates/installed.json")
    problems = acceptance_record_problems(record)
    if type(receipt.get("schema")) is not int or receipt["schema"] not in (1, 2):
        problems.append("系统版本安装记录格式无效或不受支持")
    if not valid_version(receipt.get("version")) or not valid_commit(receipt.get("commit")):
        problems.append("系统版本安装记录的版本或提交标识无效")
    if "candidate" in receipt and type(receipt["candidate"]) is not bool:
        problems.append("系统版本候选标识格式无效")
    if record.get("version") != receipt.get("version") or record.get("commit") != receipt.get("commit"):
        problems.append("系统版本与初始化记录不一致")
    return record, receipt, problems


def installation_state(home, root):
    """Read historical acceptance only; user files are not an installation lock.

    Used by status polling and normal startup. Delivery validation belongs to
    install/update transactions (inspect and verify_runtime), not this path.
    """
    record, receipt, problems = acceptance_records(root)
    files = read_json(home / "nora-installation.json")
    accepted = not problems
    return {
        "ready": accepted,
        "problems": problems,
        "version": receipt.get("version"),
        "setupCompleted": accepted and record.get("setupCompleted") is True,
        "noraInstalled": files.get("schema") == 1 and bool(files.get("files")),
    }


def inspect(home, root, port):
    """Strict delivery acceptance for explicit installation/update, not polling."""
    yaml = _import_yaml()
    record, receipt, problems = acceptance_records(root)
    problems.extend(managed_problems(home, root, port))
    managed = record.get("managed") if isinstance(record.get("managed"), dict) else {}
    for name in MANAGED_FILES:
        file = home / name
        if not file.is_file() or managed.get(name) != digest(file):
            problems.append("托管组件未通过完整性检查：" + name)
    skills = record.get("skills") if isinstance(record.get("skills"), dict) else {}
    if not skills:
        problems.append("缺少技能完整性记录")
    for relative, expected in skills.items():
        file = (home / relative).resolve()
        if not file.is_relative_to((home / "skills").resolve()):
            problems.append("技能路径超出安装目录：" + relative)
        elif not file.is_file():
            problems.append("技能文件缺失：" + relative)
        else:
            try:
                if digest(file) != expected:
                    problems.append("技能文件内容与安装记录不一致：" + relative)
            except OSError:
                problems.append("技能文件无法读取：" + relative)
    for skill in SKILLS:
        if not (home / "skills" / skill / "SKILL.md").is_file():
            problems.append("缺少技能：" + skill)
    soul = home / "SOUL.md"
    if not soul.is_file() or not soul.read_text(encoding="utf-8").strip():
        problems.append("缺少 Nora SOUL")
    agents = home / "AGENTS.md"
    if not agents.is_file() or not agents.read_text(encoding="utf-8").strip():
        problems.append("缺少 Nora AGENTS 指令")
    try:
        config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8")) or {}
        mcp = config["mcp_servers"]["nora"]
        env = mcp["env"]
        if env.get("NORA_MCP_BASE_URL") != f"http://127.0.0.1:{port}" or Path(env.get("NORA_MCP_STATE_ROOT", "")).resolve() != (root / "tavern-state").resolve():
            problems.append("MCP 未绑定当前酒馆实例")
        if mcp.get("args") != [str(root / "apps/nora-mcp/dist/server.js")] or not Path(mcp["command"]).is_file():
            problems.append("MCP 启动配置无效")
    except (OSError, ValueError, KeyError, TypeError, yaml.YAMLError):
        problems.append("MCP 配置缺失或无效")
    for name in ("apps/nora-mcp/dist/server.js", "apps/tavern-runtime/native_lifecycle.py", "apps/tavern-runtime/story_profile_runtime/manifest.json"):
        if not (root / name).is_file():
            problems.append("缺少系统组件：" + name)
    runtime = read_json(home / "hermes-agent/.hermes-bootstrap-complete")
    components = read_json(home / "nora-components.json")
    if not runtime.get("sha256") or not components.get("files"):
        problems.append("缺少完整 Hermes / ClawChat 运行环境记录")
    component_files = components.get("files") if isinstance(components.get("files"), dict) else {}
    if not component_files:
        problems.append("运行组件清单无效")
    for relative in component_files:
        file = (home / relative).resolve()
        if not file.is_relative_to(home.resolve()) or not file.is_file():
            problems.append("运行组件缺失或越界：" + relative)
    venv = home / "hermes-agent/venv"
    if not any((venv / relative).is_file() for relative in ("bin/python3", "Scripts/python.exe")):
        problems.append("Hermes Python 运行环境缺失")
    return {"ready": not problems, "problems": problems, "version": receipt.get("version"),
            "setupCompleted": record.get("setupCompleted") is True and not problems}


def verify_runtime(home, root, port, python, env):
    """Exercise Hermes loaders, the MCP handshake and its live instance binding."""
    yaml = _import_yaml()

    def reject_probe(message, result):
        detail = getattr(result, 'stderr', None)
        if isinstance(detail, bytes):
            detail = detail.decode('utf-8', errors='replace')
        detail = detail.replace('\x00', '').strip() if isinstance(detail, str) else ''
        if len(detail) > 1200:
            boundary = detail.find('\n', len(detail) - 1200)
            detail = detail[boundary + 1:] if boundary >= 0 else detail[:1200]
        if detail:
            raise RuntimeError(message) from RuntimeError(detail)
        raise RuntimeError(message)

    problems = managed_problems(home, root, port)
    if problems:
        raise RuntimeError("；".join(problems))
    result = maintenance_run([python, "-B", str(home / "scripts/nora-instance.py"), "check"],
                            cwd=home, env=env, capture_output=True, timeout=30)
    if result.returncode:
        reject_probe("Nora 跨平台实例入口检查失败", result)
    result = maintenance_run([python, "-B", str(home / "nora-clawchat-check.py")],
                            cwd=home, env=env, capture_output=True,
                            timeout=180 if sys.platform == "win32" else 60)
    if result.returncode:
        reject_probe("ClawChat 插件、工具或 Liveware 运行环境检查失败", result)
    prompt_probe = '''
from pathlib import Path
from agent.prompt_builder import load_soul_md, build_context_files_prompt, build_skills_system_prompt
home = Path.cwd()
soul = home.joinpath("SOUL.md").read_text().strip()
assert soul and soul in (load_soul_md(home_override=home) or ""), "SOUL not loaded"
context = build_context_files_prompt(cwd=str(home), home_override=home)
agents = home.joinpath("AGENTS.md").read_text(encoding="utf-8").strip()
assert agents and agents in context, "Complete AGENTS not loaded"
skills = build_skills_system_prompt(skills_dir_override=home / "skills")
assert all(name in skills for name in ("tavern", "tavern-ops", "nora-cardforge", "nora-updater", "model-provider-config", "nora-skill-library")), "skills not loaded"
external = build_skills_system_prompt(skills_dir_override=home / "clawchat-skills")
assert all(name in external for name in ("clawchat-core", "clawchat-liveware", "clawchat-set-greeting")), "ClawChat skills not loaded"
from unittest.mock import patch
from gateway.hooks import _load_hook_dir
loaded = _load_hook_dir(home / "hooks/tavern-liveware-register")
assert loaded and "gateway:startup" in loaded[1], "Hook not loaded by Hermes"
handle = loaded[2]
with patch.object(handle.__globals__["subprocess"], "Popen") as spawn:
    handle("gateway:startup", {})
    command = spawn.call_args.args[0]
    assert command[1:] == ["-B", str(home / "scripts/nora-instance.py"), "startup"], "Hook runner mismatch"
'''
    result = maintenance_run([python, "-B", "-c", prompt_probe], cwd=home, env=env, capture_output=True, timeout=60)
    if result.returncode:
        reject_probe("Hermes 未能加载完整 Nora 身份、指令或技能；初始化未完成。", result)
    config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
    mcp = config["mcp_servers"]["nora"]
    if mcp["env"].get("NORA_MCP_BASE_URL") != f"http://127.0.0.1:{port}":
        raise RuntimeError("MCP 端口与当前酒馆不一致")
    # The installed or release-verified nora_system and its probe are one
    # contract. An older APP may still supply the guarded process delegate.
    probe = Path(__file__).resolve().with_name('mcp_probe.mjs')
    if not probe.is_file() or probe.is_symlink():
        error = RuntimeError('运行资源不完整，请使用匹配平台的完整安装包。')
        error.code = 'RESOURCE_INCOMPLETE'
        raise error
    try:
        result = maintenance_run([mcp['command'], str(probe)], input=json.dumps({
            'command': mcp['command'], 'args': mcp['args'], 'env': mcp['env']}),
            text=True, cwd=root / 'apps/nora-mcp', env=env, capture_output=True, timeout=60, check=True)
    except subprocess.CalledProcessError as error:
        raise RuntimeError('Nora MCP 未能读取当前酒馆实例；初始化未完成。') from error
    if result.returncode:
        raise RuntimeError("Nora MCP 未能读取当前酒馆实例；初始化未完成。")
    return {name: True for name in PROOFS}


def record_initialization(home, root, manifest, proof, *, journal=None):
    save_json(root / "tavern-updates/nora-system.json", {
        "schema": 1, "version": manifest.get("versions", {}).get("tavern"), "commit": manifest.get("commit"),
        "skills": inventory(home), "soulSha256": digest(home / "SOUL.md"), "proof": proof,
        "managed": {name: digest(home / name) for name in MANAGED_FILES},
        "setupCompleted": False,
    }, journal=journal)


def mark_setup_complete(root):
    file = root / "tavern-updates/nora-system.json"
    record = read_json(file)
    # An update writes its newly verified initialization before its new version
    # receipt. Validate this record here; readiness still requires both records
    # to agree once the transaction finishes publishing its metadata.
    if acceptance_record_problems(record):
        raise RuntimeError("Nora 初始化未通过验证")
    save_json(file, {**record, "setupCompleted": True})
