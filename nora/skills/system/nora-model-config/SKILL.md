---
name: nora-model-config
description: "Configure, log in to, or switch Nora's own Hermes main conversation model/provider (native services, OpenCode Go, OAuth/subscriptions, cloud credentials, or custom relays) with candidate verification before saving. Do NOT trigger on an ambiguous API key meant for SillyTavern—confirm whether the user wants Tavern, Nora, or both first."
version: 4.4.0
author: Nora Tavern
metadata:
  hermes:
    tags: [诺拉模型, 主模型配置, 供应商登录, OpenCode Go]
    category: system
    related_skills: [tavern]
---

# 配置诺拉主对话模型

仅配置当前实例中**诺拉自身的 Hermes 主对话模型**（与酒馆故事生成模型完全独立，不影响酒馆配置、人格与故事存档）。

## 1. 调用入口与凭据隔离

使用能加载当前实例 Hermes 程序的已核验 Python 解释器执行本技能脚本，通过标准输入首行传入 JSON（凭据绝不拼入命令行参数、持久文件或聊天回复，也不从历史聊天记录搜旧 Key）：

`"<当前Hermes Python绝对路径>" -B "<本技能目录>/scripts/configure_provider.py"`

| 操作模式 | 标准输入 JSON / 参数与作用 |
| --- | --- |
| **查可用服务目录** | `{"action":"catalog"}`：只读返回本机支持的原生服务 ID、`aliases` 与认证方式（零计费；玩家说别名时映射到对应服务 ID） |
| **查当前与已存模型** | `{"action":"inspect"}`：只读返回当前生效主模型及已保存的 `models` 列表（零凭据回显、零计费） |
| **切回已存模型** | `{"action":"switch","id":"<inspect返回的id>","verify_authorized":true}`：免重输仍有效的已存凭据，验证通过后切换全局默认 |
| **直接配置新模型/Key** | `{"action":"save","verify_authorized":true,"provider":"...","model":"...",...}`：候选沙盒真实调用验证通过后才落盘 |
| **原生登录向导** | 同一脚本加 `--wizard`（用 `terminal` 后台 PTY 启动，配合 `process` 轮询/输入）：用于 OAuth、设备码、订阅或云厂商专属登录流 |

## 2. 执行规程与字段准则

1. **先读现状再确认验证计费**：先跑 `catalog` / `inspect` 核清目标服务、模型 ID 与所需认证（仅给 Key 未说厂商时先问清；OpenCode Go 与 Zen 不混用）。修改前自然得体地说明“会发一次极短的诊断请求核验模型可用性，可能产生少量调用额度”，经玩家同意后再传 `verify_authorized: true`。
2. **保留原生自动路由**：
   - 原生服务在玩家未显式指定地址时**不要传 `base_url`**（交由 Hermes 按账号/地区自动解析，DeepSeek 未指定模型时默认 `deepseek-chat`）；
   - OpenAI 兼容第三方中转传 `provider: "custom"` + `base_url` + `api_key` + `model`（仅明确免认证本地端点传 `auth_mode: "none"`）；
   - 高级原生配置（`model` / `providers` / `custom_providers` / `moa` 或区域环境变量）仅按需放入 `native_config` 与 `environment` 增量合并，不重建无关配置。
3. **PTY 向导边界（`--wizard`）**：MiniMax 国内区加 `--region cn`；将向导生成的授权网址或设备码原样交玩家本人完成登录，不伪造登录态、不转发整段终端原始噪音；句柄中断时先查进程状态，不并发起第二个写进程。

## 3. 结果判定与事务保护

- **成功标准**：仅当退出码为 `0` 且返回同时满足 `ok: true`、`verified: true`、`validation: "api-response"` 时，告知玩家“新主模型已验证并保存，下次新开会话即生效”（不重启当前网关打断对话）。
- **失败无损**：验证失败、取消或中途冲突时，正式 `config.yaml`、`.env`、`auth.json` 原配置保持不变，如实说明具体失败原因，不拿备用模型成功冒充所选模型通过。
