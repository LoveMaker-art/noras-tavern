# 模型连接、手机端美化、作者注释与高频报错诊断（ST 1.19.1）

## 1. 模型连接（API 源）、安全只写配 API 与 Connection Profiles

SillyTavern 1.19.1 支持在顶栏第 2 个图标（插头）配置主 API：

- **Chat Completion（`main_api: "openai"`）** 下可切换多种 `chat_completion_source`：
  - `openai`、`claude`、`makersuite`（Google AI Studio / Gemini）、`deepseek`、`openrouter`、`xai`、`moonshot`、`siliconflow`、`minimax`、`groq`、`mistralai`、`custom`（OpenAI 兼容中转站，配合 `custom_url` 与 `custom_model`）。
  - 本期对话配 API 聚焦上述 Chat Completion 主流官方与 OpenAI 兼容中转站；不支持冷门本地 Text Completion（如 Kobold / Oobabooga），也不支持配置生图或语音 TTS 密钥。
- **Connection Profiles（连接方案）**：内置 `connection-manager` 扩展允许把“API 源 + 模型 + 预设 + 端点 + 密钥句柄”存为命名方案，一键切换不同模型组合（例如“DeepSeek 日常”“主力中转”）。
- **零明文铁律与安全只写通道**：
  - **永不读取/回显明文**：所有 API Key 存储在 ST 原生 `secrets.json` 中，**Nora 与 `st-mcp` 永不读取、严禁导出、永不回显任何已保存 API Key 明文**（用户索要旧 Key 明文时直接拒答），也严禁将密钥写入 `USER.md` / `MEMORY.md` / `SOUL.md`。
  - **对话只写配 API（`st.connection.configure`）**：先明确作用范围（仅酒馆 / 仅诺拉 / 两边同时；双配时联动 `nora-model-config` 且各自独立算账）并展示不含明文 Key 的确认摘要；用户确认后默认先执行单次 **≤ 8 秒**只读连通性探测（零自动重试、代码层阻断非 `http/https`、内嵌账号密码与内网/云元数据地址），探测通过后再走原版 ST 只写接口存密钥并同步更新运行态与 Connection Profile，返回 `reloadRequired: true`（用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效，并提醒刷新前别在旧页面点保存）。若探测失败，原运行态与旧密钥 100% 保持不动（仅用户明确要求强制保存并确认时才传 `forceSave: true` 跳过探测）。
  - **按名称切换与删除旧档/旧密钥（`st.connection.secrets_list` + `st.connection.profile_manage`）**：先用只读 `st.connection.secrets_list` 查看零明文密钥句柄与配置档列表确认唯一目标；若删除当前激活项，确认摘要明确提示“删除后酒馆将无可用密钥”；确认后仅变更指定单项，其他配置档、预设、扩展与美化 100% 不受影响。
  - **只读查看与非敏感调整**：用 `st.connection.get` 查看当前非密钥连接状态，或用 `st.connection.update` 调整模型名、API 源、非敏感端点或已有连接方案；玩家也随时可在 SillyTavern 网页顶栏第 2 个（插头图标）手动维护。

---

## 2. 手机端阅读排版与美化技巧

云端玩家大多用手机浏览器打开 SillyTavern，常见问题是字体太小、侧边距浪费、毛玻璃掉帧：

- **Nora 2.0 默认精装主题**：`Nora Mobile Comfort`（针对竖屏优化了字体缩放与聊天宽度）。
- **关键可调项（全部走 `st.appearance.get` / `st.appearance.update` 白名单合并，绝不碰模型配置或插件开关）**：
  - `fontScale`（字体缩放，手机端推荐 `1.05–1.25`）；
  - `chatWidth`（聊天区宽度百分比，手机端推荐 `92–100`）；
  - `fastUiMode`（极速渲染模式：开启后关闭重型模糊特效，显著改善老手机/长对话卡顿）；
  - `blurStrength` / `noShadows`（降低毛玻璃模糊与阴影减轻发热）；
  - `avatarStyle`（`0`=圆、`1`=方、`2`=圆角矩形、`3`=隐藏头像节省横屏空间）；
  - `chatDisplay`（`0`=默认气泡、`1`=无气泡文档阅读流、`2`=紧凑模式）；
  - 高频 UX 开关：`waifuMode`、`autoScrollChatToBottom`、`timestampsEnabled`、`timerEnabled`、`messageTokenCountEnabled`、`reducedMotion`、`compactInputArea`、`hotswapEnabled`、`sendOnEnter`（`-1`=禁用、`0`=自动、`1`=回车发送）；
  - `customCss`（受安全检查保护的纯样式微调，兼容安全字体声明并拦截外部脚本/远程 `@import`）。
- **主题管理**：使用 `st.theme.manage`（`list` 只读查看现有与当前激活主题；`save`/`delete`/`apply` 需 `confirm: true`，保存/导入主题 JSON 时自动拦截敏感凭据字段与危险 CSS，并落盘改前滚动快照）。
- **进阶采样与布局（Logit Bias / CFG Scale / MovingUI）**：使用 `st.advanced_ui.manage`（`get` 只读查看 `bias_preset_selected`/`bias_presets`、`cfg` 与 `movingUI` 布局；确认后支持 `update_logit_bias`/`update_cfg`/`update_moving_ui` 白名单深合并写入并自动落盘改前滚动快照）。
- **背景图管理**：使用 `st.background.list` 与 `st.background.manage`（只读 `list_folders` 查看背景文件夹；写操作需 `confirm: true`，支持 `import` 常见图片 ≤ 12 MiB、`set_default`、`rename`、`set_fitting` 适配模式 `classic`/`cover`/`contain`/`stretch`/`center`、`lock_chat`/`unlock_chat` 锁定聊天级专属背景、`delete`）。
- **重要提醒**：修改外观、预设或背景后，用自然熟人口吻在正文或结尾提醒玩家刷新一下酒馆页面生效（不再硬贴顶行加粗横幅），并提醒玩家**刷新前不要在旧网页里点保存**，避免旧页面缓存覆盖刚写入的新配置。

---

## 3. Author's Note（作者注释）、聊天管理、变量、Token 计数与原生快照

- **Author's Note（作者注释）**：支持按聊天（`scope: "chat"`）、全局默认（`scope: "default"`）与角色级（`scope: "character"`）管理隐藏提示条，按指定深度（默认 `depth: 4`）与频率（`interval: 1` 表示每轮注入，`0` 表示关闭）插入对话流。
  - 对应工具：`st.chat.authors_note`（`action: "get"` 只读；`action: "update"` 需 `confirm: true`，聊天级仅改头元数据，绝不改写任何历史剧情消息）。
- **聊天记录管理、书签与轻读聊**：
  - 陪聊看剧情：只读 `st.chat.recent`（列出近期活跃聊天）、`st.chat.read_recent`（单聊近期 10–20 轮，≤ 6,000 字）、`st.chat.search`（关键词检索，≤ 5 处）或 `st.chat.group_read`（群聊近期对话或关键词检索，≤ 6,000 字），严格告知已读/未读范围，虚构剧情绝不写入 `MEMORY.md`。
  - 导入与书签：`st.chat.import`（从安全上传目录导入 `.jsonl`/`.json`/`.txt` 单聊或群聊，`confirm: true`）；`st.chat.bookmarks`（`list` 只读；`create` 需 `confirm: true`，新建独立检查点文件，绝不改写原聊天正文）。
  - 文件管理：`st.chat.manage` 支持 `rename` / `export` / `delete`（均需 `confirm: true`，导出至受控目录；**不代发或代重生成剧情消息**，游玩体验留在 ST 网页）。
- **ST 变量、Token 计数、原生快照与运行期配置只读诊断**：
  - 变量管理：`st.variables.manage`（`get` 只读并自动剥离敏感键；`set`/`delete` 需 `confirm: true` 并拦截敏感凭据），支持全局（`scope: "global"`）与聊天局部（`scope: "local"`）。
  - Token 计数：`st.tokenizer.count`（只读，输入上限 100,000 字符，优先调用官方分词接口并在不可用时自动估算降级）。
  - 设置快照：`st.snapshot.manage`（只读 `list_st` / `list_pre_edit` 查看 ST 原生设置快照与改前滚动快照；确认后 `make_st` / `restore_st` 创建或恢复 ST 原生设置快照，全程零明文密钥）。
  - 运行期配置只读诊断：`st.config.inspect`（严格只读解析运行期 `config.yaml`，递归剥离/脱敏 `basicAuthUser`、密码、Cookie、密钥、令牌、白名单与代理 URL 凭据，仅返回端口、监听、扩展开关、性能与代理等安全诊断项，严禁修改 `config.yaml`）。

---

## 4. 高频报错通俗诊断树

遇到玩家反馈故障时，先做只读检查（`st.logs.read` + 对应状态工具），再按现象用自然日常、玩家听得懂的语言给出原因与下一步：

| 玩家现象 | 优先只读核查 | 常见原因与通俗建议 |
| --- | --- | --- |
| **发消息一直转圈 / 报 401 / 403 / 429 / 502** | `st.connection.get` + `st.connection.secrets_list` + `st.logs.read` | 401/403 多为 API 密钥无效、过期或额度不足（玩家可在酒馆网页检查，或发新 Key 在对话中经 `st.connection.configure` 探测替换）；429 为服务商限流/余额不足；502/超时为中转站或网络波动，稍等再试或用 `st.connection.profile_manage` 切到备用连接方案 |
| **回复写一半突然截断** | `st.preset.inspect` | 预设里的「最大回复长度（Max Tokens）」偏小，或流式连接被中转站中途掐断；可确认后调大 `maxTokens` |
| **模型突然胡言乱语 / 疯狂复读** | `st.preset.inspect` + `st.chat.read_recent` | 温度过高（>1.3）或重复惩罚过高，或上下文塞满无用 HTML 历史；调回温和采样参数、开 `promptOnly` 清理旧状态栏 |
| **角色突然失忆 / 设定没生效** | `st.worldbook.list` + `st.worldbook.entries` + `st.character.inspect` | 世界书未启用、关键词未命中、蓝灯/预算被挤掉，或刚改配置还没刷新网页（详见 [world-info.md](world-info.md)） |
| **状态栏乱码 / 变空白 / 样式失效** | `st.extension.registry` + `st.regex.registry` + `st.logs.read` | 依赖插件未开、正则冲突、或触及 ST 1.19.1 `<style>` 安全过滤（详见 [regex-and-quick-replies.md](regex-and-quick-replies.md) 与 [extensions-and-community-cards.md](extensions-and-community-cards.md)） |
| **酒馆网页彻底打不开 / 502 网关错误** | 转交 `tavern-ops` 技能 | 属于底层服务进程或入口连接故障，按 `tavern-ops` 检查酒馆运行状态，勿在 `tavern` 里盲猜 |
