---
id: "sillytavern-memorybooks"
kind: "plugin"
name: "记忆书 / 世界书记忆库（SillyTavern-MemoryBooks (Memory Books)）"
aliases: ["记忆书", "MemoryBooks", "Memory Books", "世界书记忆库", "SillyTavern-MemoryBooks", "SillyTavern-MemoryBooks (Memory Books)"]
creator: "aikohanasaki"
recommendable: true
lifecycleStatus: "active"
qualityBand: "solid"
reviewedVersion: "8971577"
updatedAt: "2026-12-31"
l1Tagline: "世界书驱动的多阶合卷记忆引擎，支持分支世界书自动克隆与删楼级联回滚"
styleTags: ["分层摘要", "长剧情压缩"]
cautionFlags: ["与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开", "遇到内容风控与限流时的自动退避保护相对薄弱"]
pluginCategory: "summary_memory"
compat: "ledger_overlap_choose_one"
compatLabel: "与诺拉剧情账本同属长记忆层（启用后诺拉账本默认自动避让，普通卡按需单卡接管）"
repoUrl: "https://github.com/aikohanasaki/SillyTavern-MemoryBooks"
runtimeCarrier: "st_extension"
---

# 记忆书 / 世界书记忆库（SillyTavern-MemoryBooks (Memory Books)）

> 世界书驱动的大型记忆与多阶合卷引擎（Tier 0 Memory 至 Tier 6 Epic），集成 Side Prompts 追踪器、分支世界书自动克隆、级联删楼回滚与写前恢复检查点，但在核心内容风控破局、开箱即用输入去噪、429 指数退避及改词/Swipe 感知方面存在明显短板。

## 亮点与特色
- withStmbWriteLane 异步互斥写通道，彻底避免并发写入世界书与聊天元数据的竞态覆盖
- WeakMap + 内容指纹删楼差分追踪器 + 合卷父节点级联解包 + 崩溃安全 /unhide 收据
- branchLorebooks.js 自动检测原生分支、深度克隆独立世界书并自动裁掉分支点后的防剧透回滚
- /stmb-catchup 非交互预检机制（提前验证所有分片 Token 与配置）

## 避坑与运行注意
- isRetryableError 默认返回 true 且不区分 HTTP 400/401/403，导致风控硬拦截与鉴权失败仍盲目重试 2 次
- 全拼单条 user 消息且零破限/零 Prefill/零脱敏降级，面对敏感题材极易拒答或 400 卡死
- 无 429 指数退避与 Retry-After 解析，固定 2s 间隔在大批量追赶时易持续撞限流
- 无内置重前端/状态栏/MVU 去噪且不调用 ST promptOnly 正则引擎，全靠用户手工配正则

- **诺拉兼容提示**：与诺拉剧情账本同属长记忆层，启用本插件后诺拉剧情账本默认已自动避让暂停防冲突双扣费；若其他普通卡单独开启「对当前这张卡生效」交由诺拉接管，注意在本插件面板按卡停用避免双开
- **诺拉兼容提示**：遇到内容风控与限流时的自动退避保护相对薄弱

## 诺拉入馆与调优建议
- **与诺拉剧情账本（`nora-story-ledger`）协同与自动避让**：诺拉已出厂预装零侵入、免配置的剧情账本；日常玩普通剧情卡无需额外折腾第三方记忆插件，仅当你正在玩强绑定该表格/记忆格式的社区卡或偏好特定归档形态时再按需安装。启用该插件后，诺拉剧情账本默认已自动避让暂停以防冲突与双扣费；其他普通卡如果想改由诺拉接管，按卡开启「对当前这张卡生效」即可。
- **安装与启用方式**：确认需要后可直接让诺拉走后台异步安装（默认安装为禁用态，装妥后再由你点头启用），全程保留写前快照可安全回退。
- **官方开源仓库**：`https://github.com/aikohanasaki/SillyTavern-MemoryBooks`
