# 架构决策索引

[返回文档入口](../README.md) · [源码地图](../REPOSITORY.md) · [运行边界](../product/README.md)

ADR保留作出决策时的背景、备选项和取舍。当前适用范围同时查看正文状态及后续取代关系；已被取代的原文继续留作追溯。

| 决策 | 状态与阅读提示 |
| --- | --- |
| [ADR 0001: Store World Identity With The Chat](0001-store-world-identity-with-chat.md) | 已由[0007](0007-make-world-manifest-authoritative.md)取代。 |
| [ADR 0002: Single Node Runtime](0002-single-node-runtime.md) | 仓内魔改引擎承载决定已由[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)取代；Python 仅作确定性生命周期工具边界仍适用。 |
| [ADR 0003: Isolate The ST Compatibility Boundary](0003-isolate-st-compatibility.md) | 仓内魔改前端兼容层已由[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)退役归档（`archive/v2-modded-tavern-final`）。 |
| [ADR 0004: Split Nora UI Workflows Into Deep Modules](0004-split-nora-ui-workflows.md) | `nora-ui` 已由[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)退役归档（`archive/v2-modded-tavern-final`）。 |
| [ADR 0005: Separate Product Brand from Compatibility Identity](0005-separate-product-brand-from-compatibility-identity.md) | 仓内魔改外壳实现已由[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)取代；品牌与兼容身份分离原则留作追溯。 |
| [ADR 0006: Own Core Startup and Use Immutable Critical Assets](0006-own-core-startup-and-use-immutable-critical-assets.md) | 按正文的决策及适用范围使用。 |
| [Make The World Manifest Authoritative](0007-make-world-manifest-authoritative.md) | 取代0001中的世界身份权威存储选择；仓内魔改引擎实现已由[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)归档。 |
| [Separate World Readiness From Capability Readiness](0008-separate-world-readiness-from-capabilities.md) | v2.x 魔改引擎归档参考，见[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [Use Atomic JSON Manifests With An In-Memory Index](0009-use-json-manifests-with-an-in-memory-index.md) | v2.x 魔改引擎归档参考，见[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [Create Blank Worlds Through World Core](0010-create-blank-worlds-through-world-core.md) | v2.x 魔改引擎归档参考，见[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [Preserve Python story identities in a World-owned cast](0011-world-owned-cast-for-python-data.md) | v2.x 魔改引擎归档参考，见[0015](0015-retire-modded-tavern-and-streamline-v3-release.md)。 |
| [ADR 0012: Separate Runtime Ownership from Process Instance Identity](0012-separate-runtime-ownership-from-process-instance.md) | 核心进程身份与实际归属；恢复适用正文，保留原修订来源。 |
| [ADR 0013: Snapshot Replaceable Code at Maintenance](0013-snapshot-replaceable-code-at-maintenance.md) | 核心程序替换、快照与数据保护；历史事务按其协议阅读。 |
| [ADR 0014: Repair Derived Operational State Instead of Treating It as Authority](0014-repair-derived-operational-state.md) | 派生运行状态与权威数据分开；原时点实现缺口不冒充当前验收。 |
| [ADR 0015: 退役仓内魔改酒馆引擎并精简 3.0 核心发布流水线](0015-retire-modded-tavern-and-streamline-v3-release.md) | Accepted；剥离 v2.x 魔改引擎与 4 个旧扩展（归档于 `archive/v2-modded-tavern-final`），保留 `tavern-release/v2` 三包协议与 3.0 原版 ST 兼容迁移。 |

<a id="core-scope"></a>
## 核心适用范围与来源

0012～0014于2026-11-10从原修订09b9895恢复：桌面源码迁出不取消核心进程归属、程序替换与派生状态规则。当前产品及[维护合同](../core-maintenance.md)优先；正文中的旧时点实现缺口不等于本轮新验收。三份ADR共同使用本说明，不在各文件重复维护来源段落。
