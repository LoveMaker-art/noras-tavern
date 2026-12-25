# 写前快照、聊天备份与恢复（v3.0）

本页说明 v3.0 `st-mcp` 写前滚动快照机制、1.x → 3.0 升级备份保护，以及保留兼容的聊天备份／恢复安全边界（早期 v2.x 历史记录可按需从 [固定来源](../history/README.md#chat-backup-source) 追溯）。

<a id="accepted-outcome"></a>
## Accepted Outcome

- **v3.0 `st-mcp` 写前 5 份零密钥滚动快照**：凡经 `st-mcp` 对官方原版 SillyTavern `1.19.1` 执行写操作前，自动保存零密钥滚动快照（最多保留 5 份），供 `st.snapshot.manage` 随时列出与安全恢复；快照严禁包含 `secrets.json` 或明文 API Key。
- **1.x → 3.0 升级与迁移保护**：老实例升级至 3.0 时，原 `tavern-state/native` 保持只读留存；核心更新自动备份位于 `<酒馆安装目录>/tavern-backups/`（可能含密钥与私人聊天，切勿上传），升级后 60 秒健康检查失败自动回滚。
- **历史 1.x/2.x 滚动聊天备份归档说明**：早期魔改引擎的 `nora.backup.*` 工具与 `chat-backup-store.js` 已随 [ADR 0015](../adr/0015-retire-modded-tavern-and-streamline-v3-release.md) 与 [ADR 0024](../adr/0024-nora-five-module-architecture-overhaul-and-edge-reload-pill.md) 退役归档（`archive/v2-modded-tavern-final`）；3.0 `st-mcp` 统一通过写前 5 份零密钥滚动快照与 `st.snapshot.manage` 提供受控恢复。

<a id="behavioral-changes"></a>
## 安全与恢复不变量

### 零密钥隔离与原子替换

- `st-mcp` 写前快照只覆盖受控 ST 状态对象，不复制凭据文件；恢复前强制校验快照身份与路径边界（拒绝 `..` 与软链逃逸）。
- 1.x 升级迁移对原始聊天、角色卡、世界书与用户设置仅做只读迁入，迁移失败或回滚不破坏原 `tavern-state/native`。

### 写前快照校验与历史 1.x 归档边界

- 写前滚动快照在写盘前校验路径与密钥脱敏边界，恢复前强制校验快照身份、域匹配与路径合法性（拒绝 `..` 与软链逃逸）。
- 早期 1.x/2.x 魔改引擎的聊天备份存储实现（`chat-backup-store.js`）与 `nora.backup.*` 契约仅作历史归档参考（位于 Git 标签 `archive/v2-modded-tavern-final`），3.0 不再暴露该旧接口。

<a id="release-gate"></a>
## Release Gate

备份安全门禁的精确命令统一维护于 [CONTRIBUTING 专项验证](../../CONTRIBUTING.md#专项验证)（`node tooling/checks/verify-backup-safety.mjs` 与 `node --test tests/backup-safety-gate.test.mjs tests/core/repository.test.mjs`）。该门禁覆盖 `nora-mcp` TypeScript 编译及 `tests/st-wave2a-hardening.test.mjs`、`tests/st-wave2b-runtime.test.mjs`、`tests/st-stage1-overhaul-contract.test.mjs`，任一失败、超时或编译错误均阻断通过；核心发布流程见 [发布流程](../release-process.md)。

## 回归覆盖范围

隔离回归覆盖：写前零密钥快照创建／恢复、非阻塞备份告警透传、非法路径／过时修订／并发冲突拒绝、以及 1.x → 3.0 只读留存与 60 秒失败回滚。
