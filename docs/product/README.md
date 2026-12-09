# 运行与验证边界

本页提供公开运行说明与既有 ADR 锚点。运维指南见 [文档入口](../README.md)，工程测试入口见 [贡献指南](../../CONTRIBUTING.md#test-and-run)。

<a id="validation-boundaries"></a>
## 验证边界

局部检查失败仅阻断依赖该条件的操作，不影响已确认可用的基础功能。安装、配对、服务健康、模型调用、故事保存与外部入口按各自环节排查，详情见 [诊断指南](../operations/diagnostics.md) 与 [发布流程](../release-process.md)。
