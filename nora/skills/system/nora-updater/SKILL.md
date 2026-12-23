---
name: nora-updater
description: "Check or upgrade the unified Nora + official SillyTavern 3.0 core release and inspect update task status. Do NOT use for SillyTavern webpage extensions or service restarts (use tavern), or Nora main model changes (use nora-model-config)."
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
   - 仅当 `status: "succeeded"` 且版本匹配、`systemReady: true` 时报告升级成功；若返回 `status: "rolled-back"`，如实说明升级未通过校验且已自动安全回滚至原版本，不盲目重交任务。

## 3. 终态阻断当轮早停（严格）

当 `--check`、`--apply --confirm` 或 `--status` 返回 `stopAndReport: true`、`terminal: true` 或任何终态阻断码（`UPDATER_IDENTITY_INVALID`、`DESKTOP_SUNSET_UNSUPPORTED`、`UPDATE_RECOVERY_REQUIRED`、`VERIFICATION_FAILED`）时，**必须在当轮立即停止，零追加工具调用**（绝不翻查更新器源码或全盘 `grep`/`find`），自然得体地如实告知阻断原因、现有程序与用户数据毫发无损，以及回执给出的 `nextAction` 处理建议。
