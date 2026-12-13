#!/usr/bin/env python3
"""Persist a verified Nora model selection through Hermes' own config APIs."""

from __future__ import annotations

import json
import importlib.util
import hmac
from datetime import datetime, timezone
import os
from pathlib import Path
import sys
import traceback
from urllib.parse import urlparse


PROVIDER_KEYS = {
    "openrouter": "OPENROUTER_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "openai-api": "OPENAI_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "custom": "",
}

LAUNCHER_CUSTOM_PROVIDER = "custom:nora-launcher"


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


def assign_custom_model(model: str, base_url: str, secret: str) -> dict:
    from hermes_cli.config import load_config, save_config
    from hermes_cli.web_server_config import _apply_model_assignment_sync

    config = load_config()
    providers = config.setdefault("providers", {})
    if not isinstance(providers, dict):
        raise ValueError("现有服务配置格式无效，未替换模型。")
    existing = providers.get(LAUNCHER_CUSTOM_PROVIDER)
    if existing is not None and (not isinstance(existing, dict) or existing.get("nora_launcher_managed") != 1):
        raise ValueError("启动器服务名称已被其他配置占用，未替换模型。")
    # A stable owned identity avoids Hermes' bare-custom fallback to an old
    # provider. Its config-seeded credential pool also follows key rotations.
    providers[LAUNCHER_CUSTOM_PROVIDER] = {
        "name": "Nora Launcher", "base_url": base_url, "api_key": secret,
        "default_model": model, "transport": "openai_chat", "api_mode": "chat_completions",
        "nora_launcher_managed": 1,
    }
    save_config(config)
    return _apply_model_assignment_sync(scope="main", provider=LAUNCHER_CUSTOM_PROVIDER,
        model=model, task="", base_url=base_url, api_key=secret)


def verify_custom_runtime(model: str, base_url: str, secret: str) -> None:
    from hermes_cli.runtime_provider import resolve_runtime_provider

    try:
        runtime = resolve_runtime_provider()
    except Exception:
        raise ValueError("实际模型服务无法解析，未确认模型切换。") from None
    if (str(runtime.get("base_url") or "").rstrip("/") != base_url.rstrip("/")
            or not isinstance(runtime.get("api_key"), str)
            or not hmac.compare_digest(runtime["api_key"].encode(), secret.encode())
            or runtime.get("model") != model
            or runtime.get("api_mode") != "chat_completions"):
        raise ValueError("实际模型服务与新配置不一致，未确认模型切换。")


def local_selection_record(home: Path) -> Path:
    """Resolve the launcher's record from this managed instance, not defaults."""
    instance = json.loads((home / "nora-instance.json").read_text(encoding="utf-8"))
    root = Path(instance["noraHome"])
    if (instance.get("schema") != 1 or not root.is_absolute()
            or root.resolve() != home.parent
            or Path(instance["hermesHome"]).resolve() != home):
        raise ValueError("当前目录不是启动器管理的 Nora 实例。")
    marker = root / "installer/model.json"
    for file in [marker, *(home / name for name in ("config.yaml", ".env", "auth.json"))]:
        if file.is_symlink() or not file.resolve().is_relative_to(root.resolve()):
            raise ValueError("模型配置路径越过当前安装目录。")
    # Validate before Hermes loads config: malformed input must not trigger its
    # automatic corrupt-config backup or overwrite a user's broken file.
    yaml = _import_yaml()
    config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))
    if not isinstance(config, dict):
        raise ValueError("现有模型配置格式无效，未修改配置。")
    return marker


def fail(message: str, secret: str = "") -> None:
    clean = str(message).replace(secret, "***") if secret else str(message)
    result={"ok":False,"error":clean[:300]}
    status = getattr(message, 'http_status', None)
    if isinstance(status, int) and 100 <= status <= 599:
        result.update(httpStatus=status, source='model_service')
    code = getattr(message, 'code', '')
    if isinstance(code, str) and code.startswith('MODEL_') and len(code) <= 80:
        result['code'] = code
    if getattr(message, 'failure_phase', '') in ('candidate', 'restored'):
        result['failureStage'] = message.failure_phase
    if isinstance(message,BaseException):
        # Keep the real exception chain on stderr; stdout remains the private
        # JSON response protocol. No locals or configuration body are emitted.
        trace=''.join(traceback.format_exception(type(message),message,message.__traceback__))
        sys.stderr.write(trace.replace(secret,'***') if secret else trace)
        try:
            from .error_diagnostics import exception_diagnostic
        except ImportError:
            from error_diagnostics import exception_diagnostic
        detail=exception_diagnostic(message,project_root=Path(__file__).resolve().parent)
        def redact(value):
            if isinstance(value,str):return value.replace(secret,'***') if secret else value
            if isinstance(value,list):return [redact(item) for item in value]
            if isinstance(value,dict):return {key:redact(item) for key,item in value.items()}
            return value
        result['diagnostic']=redact(detail)
    else:
        sys.stderr.write(clean+'\n')
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(1)


def main() -> None:
    secret = ""
    try:
        body = json.load(sys.stdin)
        action = str(body.get("action") or "save").strip()
        if action not in ('normalize', 'verify-runtime', 'inspect', 'inspect-outcome'):
            spec = importlib.util.spec_from_file_location('nora_model_operation_cli', Path(__file__).with_name('operation_cli.py'))
            cli = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(cli)
            cli.ensure_operation('model', nora_home=os.environ.get('NORA_TAVERN_HOME'), stdin=json.dumps(body))
        if action == 'inspect-outcome':
            from hermes_model_config import inspect_outcome
            print(json.dumps(inspect_outcome(Path(os.environ['HERMES_HOME']),
                Path(os.environ['NORA_TAVERN_HOME']), body.get('operationId')), ensure_ascii=False))
            return
        if action == 'inspect':
            from hermes_model_state import public_model_state
            result = public_model_state(Path(os.environ['NORA_TAVERN_HOME']), Path(os.environ['HERMES_HOME']))
            if result.get('configurationStatus') == 'unknown':
                raise ValueError(result.get('validationProblem') or '模型配置暂时无法读取。')
            print(json.dumps({'ok': True, **result}, ensure_ascii=False))
            return
        if action in ('switch', 'delete'):
            home = Path(os.environ['HERMES_HOME']).resolve()
            local_selection_record(home)
            import hermes_model_config as native_config
            instance = json.loads((home / 'nora-instance.json').read_text(encoding='utf-8'))
            result = (native_config.delete(home, instance, body.get('id')) if action == 'delete'
                      else native_config.switch(home, instance, body.get('id'), verify_authorized=True))
            print(json.dumps(result, ensure_ascii=False))
            return
        if action == "verify-runtime":
            home = Path(os.environ["HERMES_HOME"]).resolve()
            sys.path.insert(0, str(home / "hermes-agent"))
            yaml = _import_yaml()
            model_config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))["model"]
            provider = str(model_config.get("provider") or "")
            if provider == "custom" or provider.startswith("custom:"):
                secret = str(model_config.get("api_key") or "")
                verify_custom_runtime(model_config["default"], model_config.get("base_url", ""), secret)
            print(json.dumps({"ok": True}))
            return
        if action == "sync-saved-tavern":
            # Read credentials only in the local helper, never return them to the
            # renderer or logs. Verify the saved selection before resuming it.
            from launcher_bridge import read_verified_model
            yaml = _import_yaml()
            from dotenv import dotenv_values
            home = Path(os.environ["HERMES_HOME"]).resolve()
            problems = []
            saved = read_verified_model(Path(os.environ["NORA_TAVERN_HOME"]), home, problems, allow_pending=True)
            if not saved:
                fail("无法继续同步：" + "；".join(problems))
            custom = saved["provider"] == "custom" or saved["provider"].startswith("custom:")
            config = yaml.safe_load((home / "config.yaml").read_text())
            secret = config["model"].get("api_key", "") if custom else dotenv_values(home / ".env").get(saved["keyEnv"], "")
            body = {**body, "provider": "custom" if custom else saved["provider"], "model": saved["model"],
                    "keyEnv": saved["keyEnv"], "key": secret, "baseUrl": saved["baseUrl"]}
            action = "sync-tavern"
        provider = str(body.get("provider") or "").strip()
        model = str(body.get("model") or "").strip()
        secret = str(body.get("key") or "").strip()
        base_url = str(body.get("baseUrl") or "").strip().rstrip("/")
        expected_key = PROVIDER_KEYS.get(provider)
        if expected_key is None or body.get("keyEnv") != expected_key:
            fail("不支持这个模型服务。")
        if not model or len(model) > 240 or "\n" in model or "\r" in model:
            fail("模型名称无效。")
        if provider == "custom":
            parsed = urlparse(base_url)
            if (
                len(base_url) > 2048
                or parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or (action == "save-local" and (parsed.query or parsed.fragment))
            ):
                fail("中转地址格式不正确。")

        if action == "sync-tavern":
            root = Path(os.environ["TAVERN_DATA_ROOT"]).resolve()
            script = root / "apps/tavern-runtime/native_model_config.py"
            if not script.is_file() or not script.resolve().is_relative_to(root):
                fail("未找到酒馆模型配置程序，请先完成酒馆安装。")
            port = body.get("port")
            if not isinstance(port, int) or not 1024 <= port <= 65535:
                fail("酒馆端口无效。")
            spec = importlib.util.spec_from_file_location("nora_tavern_model", script)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            if not hasattr(module, "initialize_launcher_model"):
                fail("当前酒馆版本不支持安装时同步模型，请更新酒馆后重试。")
            marker = root / "tavern-state/launcher-model.json"
            if marker.is_symlink() or not marker.resolve().is_relative_to(root):
                fail("酒馆模型记录路径无效。")
            result = module.initialize_launcher_model(module.launcher_config(provider, model, secret, base_url),
                marker, f"http://127.0.0.1:{port}")
            print(json.dumps(result, ensure_ascii=False))
            return

        hermes_home = Path(os.environ["HERMES_HOME"]).resolve()
        agent_root = hermes_home / "hermes-agent"
        if not agent_root.is_dir():
            fail("没有找到 Nora 核心。")
        marker = local_selection_record(hermes_home) if action == "save-local" else None
        sys.path.insert(0, str(agent_root))

        from hermes_cli.web_server_config import _apply_model_assignment_sync, _normalize_main_model_assignment

        if provider == "custom":
            normalized_provider, normalized_model = provider, model
        else:
            normalized_provider, normalized_model = _normalize_main_model_assignment(provider, model)
        if action == "normalize":
            print(json.dumps({
                "ok": True,
                "provider": normalized_provider,
                "model": normalized_model,
                "keyEnv": expected_key,
                "baseUrl": base_url,
            }, ensure_ascii=False))
            return
        if action not in {"save", "save-local", "configure"}:
            fail("不支持这个配置操作。")
        if not secret or len(secret) > 8192 or "\n" in secret or "\r" in secret:
            fail("API Key 无效。")
        if action == "save-local" and any(char.isspace() for char in secret):
            fail("API Key 不能包含空白字符。", secret)

        if action == 'configure':
            # The existing form keeps its supported providers and fields; its
            # actual probe and commit are exactly the chat skill's native path.
            local_selection_record(hermes_home)
            import hermes_model_config as native_config
            instance = json.loads((hermes_home / 'nora-instance.json').read_text(encoding='utf-8'))
            request = {'provider': provider, 'model': model, 'api_key': secret,
                       'verify_authorized': True}
            if provider == 'custom':
                request.update(base_url=base_url, auth_mode=body.get('authMode', 'key'))
            native_config.remember(secret)
            result = native_config.configure(hermes_home, instance, request,
                tavern_sync_pending=body.get('tavernSyncPending') is True)
            print(json.dumps(result, ensure_ascii=False))
            return

        # Keep the previous credentials usable if a later config write fails.
        paths = [hermes_home / name for name in (".env", "config.yaml", "auth.json")]
        if marker:
            paths.append(marker)
        previous = {path: path.read_bytes() if path.exists() else None for path in paths}
        try:
            if provider == "custom":
                result = assign_custom_model(normalized_model, base_url, secret)
                verify_custom_runtime(normalized_model, base_url, secret)
            else:
                from hermes_cli.credential_lifecycle import save_provider_env_credential
                save_provider_env_credential(expected_key, secret)
                result = _apply_model_assignment_sync(scope="main", provider=normalized_provider,
                                                      model=normalized_model, task="", base_url="", api_key="")
            if marker:
                yaml = _import_yaml()
                config = yaml.safe_load((hermes_home / "config.yaml").read_text(encoding="utf-8"))
                saved = config.get("model", {})
                if (saved.get("provider") != result.get("provider")
                        or saved.get("default") != result.get("model")):
                    raise ValueError("模型配置写入后复核失败。")
                from nora_system import save_json
                save_json(marker, {
                    "schema": 1, "provider": result["provider"], "model": result["model"],
                    "keyEnv": expected_key, "baseUrl": base_url,
                    "validation": "configuration-only",
                    "savedAt": datetime.now(timezone.utc).isoformat(),
                })
        except Exception:
            for path, contents in previous.items():
                if contents is None:
                    path.unlink(missing_ok=True)
                else:
                    temporary = path.with_name(path.name + ".nora-rollback")
                    path.parent.mkdir(parents=True, exist_ok=True)
                    temporary.write_bytes(contents)
                    os.chmod(temporary, 0o600)
                    temporary.replace(path)
            raise
        print(json.dumps({
            "ok": True,
            "provider": result.get("provider", provider),
            "model": result.get("model", model),
            "keyEnv": expected_key,
            "baseUrl": base_url,
            **({"activation": "next-session", "validation": "configuration-only"} if marker else {}),
        }, ensure_ascii=False))
    except SystemExit:
        raise
    except Exception as error:
        fail(error, secret)


if __name__ == "__main__":
    main()
