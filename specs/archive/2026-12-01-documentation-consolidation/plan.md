# 文档存量删除计划

## 当前决定

按用户最新要求实施真实删除，复用同一任务。此前整合记录从基点9f6d8a65追溯；本轮完整盘点156份文档类输入，并核对docs内JSON/图片的消费关系。运行输入、许可、当前合同和独立模块接口分别保留。

## 删除清单

| 文件 | 确定退役的理由 |
| --- | --- |
| `docs/reports/20261016-linux-historical-update-acceptance.md` | 旧候选升级流水，当前维护指南已承接，候选与未验身份固定来源 |
| `docs/reports/20261019-cloud-update-permission-repair.md` | 权限修复已由现行维护规格承接；候选与正式交付分别保留身份 |
| `docs/reports/20261020-nora-design-coverage.md` | 旧1.16接口盘点和1.17收敛已被现行能力规格取代 |
| `docs/reports/20261020-tavern-design-coverage.md` | 多轮盘点、修复、撤回与本地合并流水已由现行规格及回归承接 |
| `docs/reports/20261021-story-profile-main-integration.md` | 单次本地整合过程，原故障和未发布边界按固定来源追溯 |
| `docs/reports/20261102-v2.6.4-release-preparation.md` | 旧发布流水，现行发布流程已承接同源同批和未知上传拒绝 |
| `docs/architecture/PYTHON-TO-NODE-MIGRATION-20260831.md` | 旧更新入口和ops作者命令已退出，当前边界由架构及ADR承接 |
| `docs/verification/chat-backup-retention-safety-20261008.md` | 现行规则及验收口径已提炼，旧PID端口和旧预算不作当前指南 |
| `docs/releases/README.md` | 旧版本长汇总并入精简追溯索引，不持续携带旧全文 |
| `docs/releases/v2.7.0.md` | 已过时批次说明，保留未正式发布状态 |
| `docs/releases/v2.7.1.md` | 已过时批次说明，保留未正式发布状态 |
| `docs/releases/v2.7.2.md` | 已过时批次说明，保留未正式发布状态 |
| `docs/releases/v2.7.3.md` | Linux流水线范围已承接，原批次说明不补正式发布事实 |
| `docs/reports/20261016-linux-historical-update-evidence.json` | 已完成候选批次产物，无现行工具或模块消费 |
| `docs/verification/story-profile-default-on-20261021.json` | 旧默认策略专项产物，无现行模块消费 |
| `docs/verification/story-profile-premerge-design-review-20261021.json` | 旧SP-01至05负向审查保留原对象，不以之后通过覆盖 |
| `docs/verification/story-profile-postreview-fixes-20261021.json` | 旧技术修复阶段产物，原限定验收范围继续独立 |
| `docs/verification/story-profile-main-integration-20261021.json` | 单次本地合并和118文件指纹，不作当前运行状态 |
| `docs/install-nora-tavern.md` | 纯兼容页无受保护硬引用，现行入链直达完整首装 |
| `docs/install-tavern.md` | 纯兼容页无受保护硬引用，现行入链直达源码指南 |
| `docs/update-standalone-tavern.md` | 纯兼容页无受保护硬引用，现行入链直达维护指南 |
| `docs/product/history/README.md` | 三份来源的导航包装，说明合并至产品规格索引 |
| `.githooks/README.md` | 独有配置并入CONTRIBUTING，其他内容为命令清单重复 |
| `.githooks/verify-migration.mjs` | 固定首次基点的一次性验收已过期，永久守卫不依赖 |

## 实施组

- [x] 逐份审查历史MD/JSON、兼容依赖与永久守卫，固定blob/SHA和仓外原字节包。
- [x] 迁移入链并压缩历史索引，保全原负向发现、未验和未发布身份。
- [x] 实际删除24文件，4必要兼容页仅留8个活ID，清除空目录。
- [x] 合并hook独有配置到CONTRIBUTING，迁移文档契约而不改业务测试。
- [x] 核验删除、保护摘要、合同语义及其他工作树，运行适用检查。
- [x] 收口结果、快进合入本地main并归档同一任务；未推送或部署。

## 明确保留

14份ADR保留独立取舍及编号；25项能力规格保留行为合同；3份冻结txt及迁移映射由永久摘要/章节守卫使用；2份Story Profile JSON被受保护作者README实际引用；4兼容页承担保护入链。其余当前入口和运行内容的逐份理由在仓外盘点清单中登记。
