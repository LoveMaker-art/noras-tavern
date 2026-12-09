# 运行与验证边界

本页为公开说明及旧 ADR 的兼容入口。安装与维护见[操作指南](../README.md)，工程验证范围见[贡献指南](../../CONTRIBUTING.md#test-and-run)；本机设计合同与任务记录不随公开克隆分发。

<a id="validation-boundaries"></a>
## 验证边界

某项检查失败只阻断依赖该条件的操作。安装、配对、服务健康、模型调用、保存与外部访问分别确认；源码测试通过不表示真实用户体验已经验收。具体排查见[诊断指南](../operations/diagnostics.md)，发行证据见[发布流程](../release-process.md)。
