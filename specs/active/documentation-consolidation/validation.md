# 文档存量删除验证

## 当前状态

正在实施删除增量。基点 `9f6d8a6537486bbf1c36ca0a29d13b67311c7c46`，分支 `chore/documentation-pruning`。上一轮结果按该Git修订读取，不冒充本轮执行。

## 已固定证据

- 156份文档类输入及docs内JSON/图片分类；全部受管文件和其他4工作树内容/模式及配置指纹。
- 24候选的Git blob、SHA256、退役理由及完整仓外原字节包。
- 不同阶段和原失败状态独立保留，不称旧JSON彼此重复，也不以最后通过覆盖原失败。

## 必跑检查

- `npm test`：当前入口、全仓Markdown文件/锚点、原归属及固定输入合同。
- `node --test .githooks/tests/staged.test.mjs`：原9项工程回归。
- `node .githooks/verify-specs.mjs`：25项能力格式、来源摘要、章节映射。
- `sh .githooks/pre-commit`：真实暂存、空白、入链和永久守卫。
- 同一链接扫描器及逐项范围核验：原字节、合同去URL后语义、必要兼容和其他工作树。

本轮不改变业务实现，不重跑实机安装、付费模型或部署验收；未执行项目不计通过。
