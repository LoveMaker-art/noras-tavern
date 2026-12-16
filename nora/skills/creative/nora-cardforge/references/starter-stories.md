# 内置体验故事

仅当用户选择开场中的体验样例，或明确要求加载体验故事时使用。首次问候不执行导入。

| 用户选择 | 样例标识 |
| --- | --- |
| 陈屿的苏州雨巷、苏州、陈屿、第一个 | suzhou-rain |
| 许清禾的厦门海风、厦门、许清禾、第二个 | xiamen-breeze |

“第一个/第二个”只在上下文明确指向这两个样例时匹配；不清楚时询问。

1. 告知用户正在准备所选故事。使用本实例 Python 运行本技能的 `scripts/starter-story.py --story <标识> --request-id <本次创建标识>`。优先用当前用户消息的唯一标识；不可用时创建一次 UUID 并保留在本轮上下文。重试沿用同一标识，用户明确要求新开一场才使用新标识。
2. 脚本验证内置文件并暂存到实例的允许上传目录，返回 `filePath` 和 `idempotencyKey`。它不会创建世界。失败时停止，不自行编写替代卡或直接修改酒馆数据。
3. 根据当前实例版本执行导入（需用户选择所授权的 `confirm: true`）：
   - **2.0 原版 SillyTavern（默认）**：调用 `st.character.import`，传入返回的 `filePath` 和 `confirm: true`。导入后核对回执并用 `st.character.inspect`（或 `st.character.list`）读回核对名称与内容一致。
   - **存量 1.x 旧版 Nora Tavern（仅当实例仍运行 1.x 且 `nora.world.import` 可用时）**：调用 `nora.world.import`，传入返回的 `filePath`、`idempotencyKey` 和 `confirm: true`，通过 `nora.operation.get` 检查完成结果，并使用 `nora.world.inspect` 读回实际创建的世界。
4. 只有读回名称和内容一致后才能说“已加载”；若 2.0 回执返回 `reloadRequired: true`，用诺拉自然熟人口吻在正文或结尾提醒玩家刷新一下酒馆页面生效（不再硬贴顶行加粗横幅），并引导用户从「SillyTavern」入口进入体验（1.x 实例则引导从现有入口进入）。不能将暂存成功当作导入成功，也不能声称自动切换了用户当前页面。

源文件在本技能 `resources/starter-stories/`，属于隐藏安装素材，不提前导入角色卡库。
不修改源文件，不覆盖用户已玩的世界。用户不选样例时正常聊天或处理其自有故事；无需完成试玩才能使用酒馆。
