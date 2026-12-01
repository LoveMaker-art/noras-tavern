# 历史追溯与保留证据

现行行为见[能力规格](../../specs/product/README.md)，架构与操作从[文档首页](../README.md)进入。本页仅记录已退出当前树的来源和必要的阶段结论。

## 如何读取更细的原始过程

下表文件完整固定于本地Git修订 `9f6d8a6537486bbf1c36ca0a29d13b67311c7c46`。当前树删除副本，不清除历史；原文件的blob、SHA与完整字节另有仓外私有留证。浅克隆缺少对象时先取得对应历史，不用今日代码伪造旧结果，也不假称本地修订已经公开推送。

读取原文：`git show 9f6d8a6537486bbf1c36ca0a29d13b67311c7c46:<下表路径>`；核对对象：`git rev-parse 9f6d8a6537486bbf1c36ca0a29d13b67311c7c46:<下表路径>`。

## 架构与故障复盘

- Linux原证据是四个旧2.x到候选及一次端口冲突回退。1.x Python旧架构当时尚未完成兼容，无法恢复的非受管Python服务会被拒绝升级，这是已知限制；原云端Supervisor、真实Liveware及全部旧版本组合则是未验。原候选 `candidate-db17f67290f4-1792147630631`，`formalPublication=false`、`allSourceFrozen=false`。
- 权限修复区分2.5.3候选与正式2.5.4交付；Nora旧N-D01～03一致性收敛不等于真实模型或部署验收。
- Tavern的T-D02/T-D03先复现后修复；1.20告知/按钮文案后被1.21撤回；自动偏好后来默认开启并保留旧关闭。最终仅本地合并 `1d467f0…`，没有新增真实模型、安装包或部署验收。
- Story Profile的真实Windows WinError5句柄反例及修复前后结果独立保留；最终本地合并 `89c5b032…` 不是推送、打包或部署。
- v2.6.4原run `41388316519` 汇总失败仍成立。同一产品 `8241b79…` 经工具 `522e878…` 重新验收，不重建成功平台；prepare `41393137021`、promote `41397222400` 后正式发布，不倒填原失败run。
- Python→Node仅覆盖原审计schema，不承诺全部1.x；真实模型和生产写入排空仍按原未验范围。

<a id="互补的验收证据"></a>
## 不同阶段的证据身份

SP-01～05原审查为“暂不建议直接合并”：旧关闭兼容、关后仍发请求、撤回文案被复原、缓存失败误报完成、来源修订不明仍删MEMORY。之后的Mac/Windows本地HTTP技术修复、默认策略53项Mac预览、最终本地合并分别成立；不能覆盖原失败，也不能扩成Windows安装器或付费模型验收。

保留被作者模块直接引用的两份原字节JSON：[偏好可靠性](../verification/story-profile-reliability-20261021.json)、[偏好与剧情分工](../verification/story-profile-plot-memory-flow-20261021.json)。

<a id="chat-backup-source"></a>
## 备份规则的来源

现行预算、尽力备份、save-only retry与失败/恢复保护已承接至[备份维护](../operations/chat-backups.md)，性能及门禁口径在[开发说明](../../CONTRIBUTING.md#聊天备份)。旧PID、端口、测试数量和560000旧预算只属原时点，不作为当前合同或本轮验收。

## 版本状态

v2.7.0、v2.7.1、v2.7.2原索引标为未正式发布；v2.7.3只记录批次说明。候选、构建失败、批次说明与有依据的正式发布分别保持；此前版本长表查原索引。

<a id="演进脉络"></a>
## 固定来源清单

| 退出当前树的路径 | 退役依据 |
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

上一轮四篇已整合技术/模板正文固定于 `0d4f68771cc0101afefb874f3c08119c98ace74f`；更早阶段原文固定于 `73220aea2ced9c24f24fe24fbcbbc5c89dbe0c3b`。当前设计取舍查[ADR索引](../adr/README.md)，不在当前架构页复制旧阶段流水。
