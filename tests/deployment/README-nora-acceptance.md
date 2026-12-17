# 核心测试与部署验收导航

本页索引核心合同测试与部署消费者回归入口；环境准备与完整命令见 [CONTRIBUTING.md](../../CONTRIBUTING.md)，构建发布流程见 [发布流程](../../docs/release-process.md)。

## 常用门禁入口

| 层级 | 命令 | 覆盖范围 |
| --- | --- | --- |
| 核心合同快检 | `npm test` | 仓库归属、固定输入、技能合同、`st-edge-proxy`、云端默认 API、遥测与公开文档门禁 |
| 暂存与规格门禁 | `node --test .githooks/tests/staged.test.mjs` | 预提交链接检查、1.65 冻结 SHA-256、本机隔离与规格/文档校验 |
| 部署消费者全集 | `node tooling/checks/verify-core.mjs` | 单次源码投影下运行 `tests/deployment/` 全部 JS 与 Python 消费者用例 |
| 全量源码门禁 | `node tooling/checks/core-source-gate.mjs` | 备份安全、核心与交付合同、部署消费者、`st-mcp` 单元/集成、Story Profile 与规格校验 |

## `tests/deployment/` 专题索引

部署用例须在 `tooling/run.mjs` 投影的隔离布局下运行（涉及宿主进程表检查的用例须串行执行）：

| 领域 | 代表测试文件 |
| --- | --- |
| 原版 ST 软装与 1.x→3.0 升级 | `test_vanilla_st_template.py`、`test_vanilla_st_migration.py`、`test_vanilla_st_release_update.py` |
| Hermes 上下文瘦身与受管内容 | `test_hermes_context_hygiene.py`、`test_managed_context.py`、`test_nora_system.py` |
| 核心首装、事务与独立更新 | `test_first_install.py`、`test_first_install_transaction.py`、`test_managed_update.py`、`test_standalone_update_entry.py`、`test_standalone_update_recovery.py` |
| Liveware 独立启动与补丁兼容 | `test_liveware_independent_startup.py`、`test_liveware_greeting_order.py`、`test_liveware_cache_release.py` |
| 模型配置与安全探活 | `test_model_candidate_commit.py`、`test_model_provider_skill.py`、`test_core_model_status.py` |
| 核心发布与跨语言合同 | `core_releases.test.cjs`、`cloud_core_release.test.cjs`、`core_operation_cli.test.cjs`、`core_operation_policy.test.cjs` |
| 完整隔离原生冒烟（可选） | `core_product_refactor_smoke.cjs`（需给定真实 `core-payload`，非默认云端组件构建步骤） |

示例定向运行命令：

```sh
node tooling/run.mjs node --test tests/deployment/core_releases.test.cjs
node tooling/run.mjs python -B -m unittest tests.deployment.test_vanilla_st_template tests.deployment.test_hermes_context_hygiene
```

> 源码合同、真实 Hermes 解释器（`--native`）、完整安装、真实付费模型及云端环境分别举证，不以静态盘点或离线夹具替代实机验收；`restored-core-protections.json` 记录历史恢复的核心保护基线。
