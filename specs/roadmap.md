# Nora Tavern 功能树与路线图

围绕 Nora 的专属陪伴体验组织功能；`[x]` 表示已定位实现入口或条目注明的工程阶段，`[ ]` 表示待规划或待验，真实模型、平台与体验以对应任务证据为准。

25 项规格、324 条需求的 [覆盖映射](archive/2026-12-02-roadmap-product-coverage/coverage.md) 记录功能、横向约束和验收要求的去向；本页维护功能状态与优先顺序。

## Nora 的人格与日常陪伴

### 认识与日常交流

- [x] **人格与交流**：保留默认或自定义人格，按用户分享、闲聊和交办意图交流（[依据](product/nora/conversation/spec.md)）。
- [x] **配对与首次问候**：完成 ClawChat 配对、语言问候及联系人资料初始化（[依据](product/nora/connection/spec.md)）。
- [x] **应用入口交付**：核对当前实例，登记、送达并恢复 Tavern 与档案入口（[依据](product/nora/connection/spec.md)）。
- [x] **人格文本编辑**：在已配置部署中编辑并保存 Nora 人格文本（[依据](product/nora/profile-page/spec.md)）。
- [ ] **真实陪伴验收**：核验人格连续性、分享回应及闲聊与交办的自然衔接（[依据](product/nora/conversation/spec.md)）。

### 模型与技能

- [x] **Nora 模型配置**：发现原生服务与认证，验证候选并保存、切换模型（[依据](product/nora/model-configuration/spec.md)）。
- [x] **技能发现与使用**：查询、校验、安装、启用技能，并由 Nora 按需衔接使用（[依据](product/nora/skill-management/spec.md)）。
- [x] **授权操作接口**：通过同一实例的 MCP 业务管理内容，查询实际操作回执（[依据](product/nora/authorized-management/spec.md)）。

## 记忆、偏好与持续相处

### 偏好与记忆

- [x] **稳定偏好提炼**：按增量故事证据整理偏好，保留学习与阶段记录（[依据](product/nora/story-profile/spec.md)）。
- [x] **自动偏好设置**：提供全局开关及用途费用说明，保留已有关闭选择（[依据](product/nora/story-profile/spec.md)）。
- [x] **记忆投影与整理**：有界同步 USER 偏好，并分别处理旧剧情块与提示缓存（[依据](product/nora/story-profile/spec.md)）。
- [ ] **偏好采用验收**：核验偏好在真实对话中的恰当采用和人格编辑后的表现（[依据](product/nora/profile-page/spec.md)）。

### 故事进度与档案

- [x] **按需了解故事**：按明确世界与会话读取有效账本及必要近期原文（[依据](product/nora/story-profile/spec.md)）。
- [x] **故事档案与年表**：展示真实偏好、累计记录及滚动年表，交接整理故事草稿（[依据](product/nora/profile-page/spec.md)）。
- [x] **剧情账本管理**：提供自动或手动整理、状态与参数设置及独立重置（[依据](product/tavern/persistence/spec.md#ledger)）。
- [ ] **长故事记忆验收**：核验多批账本的事实保真、模型预算和真实续写连续性（[依据](product/tavern/persistence/spec.md#ledger)）。

## 角色扮演游玩与产品接入

### 世界与内容

- [x] **故事导航与续接**：提供正式故事界面、最后世界续接及有条件的新手初始化（[依据](product/tavern/interface-maintenance/spec.md)）。
- [x] **世界与会话管理**：创建、打开、有限修复稳定世界，并管理会话显示名（[依据](product/tavern/world-lifecycle/spec.md)）。
- [x] **预览与导入**：按对象类型预览、导入角色卡及资料，续接原失败操作（[依据](product/tavern/world-lifecycle/spec.md)）。
- [x] **保留原故事重开**：从设定重新开局，保留原世界及其进展（[依据](product/tavern/world-lifecycle/spec.md)）。
- [x] **世界删除**：预览并确认专属删除范围，中断后查询原任务（[依据](product/tavern/world-lifecycle/spec.md)）。
- [x] **卡库管理与清理**：分类搜索、存库导出，并按引用保护清理原件或等价副本（[依据](product/tavern/content-library/spec.md)）。
- [x] **角色与玩家资料库**：创建、导入、另存、导出及应用可复用资料（[依据](product/tavern/content-library/spec.md)）。
- [x] **世界人物与玩家**：独立编辑玩家身份、人物档案和常驻或触发参与规则（[依据](product/tavern/content-library/spec.md)）。
- [x] **世界书与设定**：管理独立世界书、背景、常驻或触发设定及单条追加（[依据](product/tavern/content-library/spec.md)）。
- [x] **提示词预设**：管理库模板及世界副本的导入、编辑、应用与另存（[依据](product/tavern/content-library/spec.md)）。

### 故事生成与阅读

- [x] **Tavern 文本模型**：管理文本连接、模型清单、验证与当前用途选择（[依据](product/tavern/story-play/spec.md#models)）。
- [x] **故事生成与输入**：提供格式输入、正文生成、停止及智能回复草稿（[依据](product/tavern/story-play/spec.md)）。
- [x] **消息与候选**：读取历史、编辑消息、重生成并切换已有候选（[依据](product/tavern/story-play/spec.md)）。
- [x] **保存与失败续接**：分阶段保存故事，已生成内容优先只补保存（[依据](product/tavern/story-play/spec.md#save-and-retry)）。
- [x] **外观与阅读偏好**：管理明暗主题、背景、字体配色及全局或世界阅读参数（[依据](product/tavern/interface-maintenance/spec.md#visuals)）。
- [x] **编辑与访问适配**：保护编辑草稿，提供键盘焦点、抽屉及移动视口布局（[依据](product/tavern/interface-maintenance/spec.md#interaction)）。
- [ ] **真实阅读验收**：核验手机软键盘、WebView、辅助访问及实际阅读和交互（[依据](product/tavern/interface-maintenance/spec.md#interaction)）。

### 扩展与玩法

- [x] **前端插件**：管理受支持插件的安装、更新、卸载、启停及配置（[依据](product/tavern/extensions/spec.md)）。
- [x] **Helper 脚本**：按范围导入、编辑、启停普通脚本并处理已有按钮（[依据](product/tavern/extensions/spec.md)）。
- [x] **正则与模板**：管理支持范围内的正则规则、模板与原生许可（[依据](product/tavern/extensions/spec.md)）。
- [x] **卡片动作**：将受信任卡片的受支持动作接入原有调度和授权流程（[依据](product/tavern/extensions/spec.md)）。
- [x] **MVU 运行管理**：区分运行时、卡脚本及额外模型，管理变量、开关和重试（[依据](product/tavern/extensions/spec.md)）。

### 产品选择与独立 ST

- [ ] **产品选择与隔离**：核验默认切换、并存及各产品模型、内容与维护归属（[依据](product/core/scope/spec.md)）。
- [ ] **ST 从零使用**：核验独立 ST 安装与模型配置的实际支持范围（[依据](product/core/scope/spec.md#pb-02-05)）。
- [ ] **ST 已有安装接入**：核验原实例识别、连接及原内容保护（[依据](product/core/scope/spec.md#pb-02-05)）。
- [ ] **ST 原生操作**：核验角色、聊天、世界书与预设等日常操作（[依据](product/nora/skill-management/spec.md)）。
- [ ] **ST 维护**：收敛独立 ST 更新与恢复的实际支持范围（[依据](product/nora/skill-management/spec.md#n-16-02)）。

## 故事共创与制卡

### 制作与交付

- [x] **ST／NT 目标制作**：通过统一入口确认作品目标，按目标组织人物、设定和依赖（[依据](product/nora/card-authoring/spec.md)）。
- [x] **轻量与文件交付**：支持纯叙事、轻量状态及离线 JSON／PNG 文件制作（[依据](product/nora/card-authoring/spec.md)）。
- [x] **旧卡评估与润色**：评估真实原件，按请求保结构润色并生成复核副本（[依据](product/nora/card-authoring/spec.md)）。
- [x] **内置体验故事**：按选择暂存 NT 样例，续接同一导入请求（[依据](product/nora/card-authoring/spec.md)）。
- [x] **按目标交接**：准备作品导出、存库及授权导入材料，并分阶段回读（[依据](product/nora/card-authoring/spec.md)）。

### 变量视觉与复杂玩法

- [x] **变量引导与定义**：制作前讨论跨轮状态，并共用定义进行生成与检查（[依据](product/nora/card-variables-visuals/spec.md)）。
- [ ] **玩法闭环与真实交互**：按作品串联玩家行为、分支成败、按钮物品任务及跨轮后果（实现与玩法待核验，[依据](product/nora/complex-card-delivery/spec.md)）。
- [x] **整体阅读视觉**：提供正文、对白、场景及状态布局的设计参考和可改编示例（[依据](product/nora/card-variables-visuals/spec.md)）。
- [x] **复杂变量结算**：落实状态写入分工、跨字段结算及历史一致性实现（[依据](archive/2026-12-02-dev009-cardforge-integration/validation.md)）。
- [ ] **复杂成品验收**：完成 ST／NT 代表作的真实模型长线游玩、技能复用与用户审美终审 **[下一顺位]**（[依据](external-work.md)）。

## 稳定运行与维护

### 部署与恢复

- [x] **安装与原实例接入**：提供兼容 Hermes 上的核心首装和已有部署识别入口（[依据](product/core/scope/spec.md)）。
- [x] **服务与状态**：按实际服务控制权管理启停，并分别查询安装、配对和运行事实（[依据](product/core/maintenance/spec.md)）。
- [x] **分层诊断与恢复**：定位业务、服务、模型与外部入口故障，恢复获授权目标（[依据](product/nora/maintenance/spec.md)）。
- [x] **核心更新**：检查适用版本、提交独立任务，并查询真实更新与恢复结果（[依据](archive/2026-12-02-batch-001-skills-integration/validation.md)）。
- [x] **聊天备份管理**：查询、预览、完整下载、保留及轮换辅助副本（[依据](product/tavern/persistence/spec.md#backups)）。
- [x] **聊天恢复**：预览并确认同一世界和会话的备份恢复，回查未知结果（[依据](product/tavern/persistence/spec.md)）。
- [x] **可信下载**：按固定资源查询版本、切换可信来源并核验适用续传与完整性（[依据](product/core/delivery/spec.md)）。
- [ ] **真实使用验收**：核验首次设置、Nora 到业务的实际调用及更新恢复后的继续使用（[依据](product/nora/acceptance/spec.md)）。

### 共同约束与交付

全树遵循实例与授权、模型用途与费用、内容与凭据保护、并发和未知结果等 [共同规则](product/README.md#共同规则)；逐条归属见 [覆盖映射](archive/2026-12-02-roadmap-product-coverage/coverage.md)，已定位入口与实际行为验收分别记录。

- [x] **组件构建与交付**：按实际变化固定组件、源码与同批资源身份，保留兼容入口（[依据](product/core/delivery/spec.md)）。
- [ ] **交付组合验收**：按具体制品、安装或升级组合、平台和外部入口取得证据（[依据](product/core/delivery/spec.md)）。

### 工程与待规划优化

- [ ] **更新器修复与重构**：按完整候选记录规划六项反例修复及职责整理（[依据](backlog/updater-refactor.md)）。
- [ ] **共享纯逻辑归属**：梳理 public 中前后端共用的世界设定和故事上下文代码（低优先级、待规划，见[依据](../app/engine/sillytavern/src/nora-world-core/service.js)）。
- [x] **SDD 工程基础**：完成能力规格、工程入口与最小门禁迁移（已签收并合入本地 main，见[依据](archive/2026-12-01-brownfield-sdd/validation.md)）。
- [x] **现行文档整理**：完成入口清理并保留必要追溯（已合入本地 main，见[依据](archive/2026-12-01-documentation-consolidation/validation.md)）。
