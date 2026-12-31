---
name: nora-updater
description: "检查或升级诺拉+官方SillyTavern 3.0核心版本与更新状态(非网页扩展或重启)"
version: 4.1.0
author: Nora Tavern
license: AGPL-3.0-only
metadata:
  hermes:
    category: system
    requires_tools: [terminal]
---

# Nora Updater（3.0 统一核心查版与升级）

配合每日 09:00 纯脚本（`--no-agent` 零模型消耗）通道版本检查与 4 级渠道解析（`stable` / `beta`），负责在主人同意后原位更新当前实例的 **诺拉 + 官方原版 SillyTavern 3.0 统一核心**。

## 1. 先定位已核验解释器

首次执行前先用当前可用 Python 运行环境探测：

`"<可用Python>" "<本技能目录>/scripts/update.py" --check-environment`

读取返回 JSON 中的 `python` 字段绝对路径（不要解析软链，也不要在后续命令中退回裸 `python3`）；若环境探测报错，直接如实汇报缺项并停止。

## 2. 查版、授权升级与状态核验

全程使用上一步返回的 `"<已核验Python绝对路径>"` 调用 `"<本技能目录>/scripts/update.py"`：

1. **检查版本（`--check`）**：只读返回当前版本、渠道与最新可用版本，直接自然得体地汇报结果，**不要在 `--check` 后多此一举轮询 `--status`**。
2. **提交核心升级（`--apply --confirm`）**：
   - 提交前用一两句自然话告知玩家：升级会原位保留全部角色卡、聊天记录、世界书、预设、主题以及诺拉人设（`SOUL.md`）、口味记忆（`USER.md`）与开场白，若中途健康核验不过会在 60 秒内自动回滚恢复；同时提醒提交后诺拉网关可能会短暂重连几秒钟。
   - 获玩家明确同意后执行 `--apply --confirm`（退出码 `0` 代表独立后台更新任务已接单，记录返回的 `requestId` / `operationId`；云端更新完成后后台会自动重启受管网关使新工具与技能生效）。
3. **查询升级结果（`--status`）**：
   - 每次 `terminal` 调用只跑一条字面量 `--status` 命令（**严禁写 Shell 轮询死循环或自定义解析脚本**），一旦返回 `settled: true` 立即停止查询；
   - 仅当 `status: "succeeded"` 且版本匹配、`systemReady: true` 时报告升级成功；若返回 `status: "rolled-back"`，如实说明升级未通过校验且已自动安全回滚至原版本，不盲目重交任务；
   - **升级成功后的剧情账本实态定心（1 句零打扰交底）**：当 `status: "succeeded"` 且版本匹配、`systemReady: true` 准备汇报升级成功时，若当前会话可用 `st.ledger.manage`，顺手执行 1 次只读 `st.ledger.manage(action="status")`（若无头上下文不可用或报错则静默略过，绝不阻塞升级成功汇报），按回执真实状态在升级成功回复末尾自然带 **1 句**零压力近况交底（**严禁**抛出配置问卷催玩家当场选模型，**严禁**对客外溢 `autoYielded`、`follow_main`、`skip_history` 等英文键名）：
     - 若 `autoYielded: true`（检测到老用户装有在役记忆插件/脚本或开启了原版总结）：自然提一句看到馆里正在用对应的记忆插件，内置的诺拉剧情账本已自动避让暂停、不会打架或重复扣费，哪张卡想换诺拉接管随时说一声即可；
     - 若 `autoYielded: false`（默认就绪）：自然提一句内置的零侵入长剧情账本已默认就绪、聊长篇会自动帮记早期伏笔，以后若换较贵的主模型或打开上百楼老存档，随时喊一声就能绑轻快副模型或跳过旧楼。

## 3. 终态阻断当轮早停（严格）

当 `--check`、`--apply --confirm` 或 `--status` 返回 `stopAndReport: true`、`terminal: true` 或任何终态阻断码（`UPDATER_IDENTITY_INVALID`、`DESKTOP_SUNSET_UNSUPPORTED`、`UPDATE_RECOVERY_REQUIRED`、`VERIFICATION_FAILED`）时，**必须在当轮立即停止，零追加工具调用**（绝不翻查更新器源码或全盘 `grep`/`find`），用安心自然的中文把阻断原因、现有程序与用户数据毫发无损以及回执给出的下一步建议转述给玩家，**不向玩家原样抛大写错误码、JSON 键名或 CLI 参数**。
