# 工程门禁

`pre-commit` 仅调用 Git 和 Node 内置能力：暂存空白、根 AGENTS 行数、工程 JSON／脚本语法、改动文档及受影响入链，以及产品规格结构。所有内容与链接目标读取 Git index，部分暂存时也以实际提交内容为准；不会安装依赖、自动修复或运行全量产品回归。

独立工程回归：从仓库根运行 `node --test .githooks/tests/*.test.mjs`。产品规格结构与迁移源摘要检查：`node .githooks/verify-specs.mjs`。这些检查不能替代现有核心 CI、业务测试或真实目标环境验收。

本次一次性迁移验收使用 `node .githooks/verify-migration.mjs`，比较固定基点的文件白名单、原术语表、原文摘要和新旧章节锚点；它不进入永久 hook，以免阻止之后正常业务开发。

本仓已启用 `extensions.worktreeConfig`，在需要的工作树运行 `git config --worktree core.hooksPath .githooks`；避免 common/local 配置影响其他并行工作树。新克隆应先核对其 worktreeConfig 条件，再由维护者显式启用。hook 文件入 Git，Git 配置不随提交传播。

原测试与依赖锁保持不变；迁移期的零业务改动比较属于一次性验收，不写成永久禁止业务提交的 hook。
