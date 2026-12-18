# 模型连接、用户设置、背景、底栏菜单与报错诊断（ST 1.19.1）

本文采用「网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆」双轨结构，严格对齐官方 SillyTavern `1.19.1` 中文界面。

---

## 1. 顶栏左 2 插头（`API 连接`）：网页 5 步亮绿灯与安全只写代办

### 网页 / 手机自填 API 5 步亮绿灯完整防呆路线（缺一不可）

玩家想自己在酒馆网页配 DeepSeek / OpenAI / 中转站等自备 Key 时，按以下 5 步走，**绝对不能漏掉第 4 步点【连接】看绿点和第 5 步点【文件带加号】新建连接配置**：

1. **打开插头抽屉**：点顶栏左起第 2 个**【插头 `fa-plug-circle-exclamation` · `API 连接`】**（未进聊天时也可点空白欢迎页正中的 `[API 连接]`）。
2. **选对大类与来源**：
   - 最顶上 `API` 大类确认选 **`聊天补全`**（主流对话模型均走此项，不要误切文本补全）；
   - 下方 **`聊天补全来源`** 选对应服务商（如 **DeepSeek**、OpenAI、Claude、Google AI Studio、OpenRouter 等；第三方 OpenAI 兼容中转站选 **`自定义`** 并填入接口地址）。
3. **填 Key 并选模型**：粘贴 **`API 密钥`**，在模型下拉框选好要用的模型（如 DeepSeek 跑古风/日常剧情优先选更快更省的 `deepseek-chat`）。
4. **点底部【`连接`】按钮看亮绿点**：填完 Key 后必须**点击底部的【`连接`】按钮，等状态圆点变绿（显示已连接）**才算真正接通，仅粘贴保存不会生效。
5. **点【文件带加号】另存新配置档保住自带默认模型**：
   - 回到抽屉上部的 **`API 连接配置`** 栏，点击下拉框右侧的**【文件带加号 `fa-file-circle-plus`（`新建一个 API连接配置`）】**起名保存（例如“DeepSeek 日常”）；
   - **关键防呆**：**别直接点软盘图标（`更新 API连接配置`）**，否则会覆盖云端自带的 **`ClawNest 平台默认`** 配置档；新建独立档后，自带默认模型原封不动保留，随时可在下拉框切回；
   - 同排其余按钮依次为：`i`（查看 API 连接配置详情）、铅笔（`编辑 API连接配置`）、回收箭头（`重载 API连接配置`）、垃圾桶（`删除 API连接配置`）。
   - 手机端配完后再点一下顶栏左 2 插头图标收起抽屉回到聊天。

### 支持的 Chat Completion 来源与 `st-mcp` 安全只写通道

- **Chat Completion（`main_api: "openai"`）** 下支持的 `chat_completion_source`：
  - `openai`、`claude`、`makersuite`（Google AI Studio / Gemini）、`deepseek`、`openrouter`、`xai`、`moonshot`、`siliconflow`、`minimax`、`groq`、`mistralai`、`custom`（OpenAI 兼容中转站，配合 `custom_url` 与 `custom_model`）。
  - 本期对话配 API 聚焦上述 Chat Completion 主流官方与 OpenAI 兼容中转站；不支持冷门本地 Text Completion（如 Kobold / Oobabooga），也不支持配置生图或语音 TTS 密钥。
- **零明文铁律与安全只写通道**：
  - **永不读取/回显明文**：所有 API Key 存储在 ST 原生 `secrets.json` 中，**Nora 与 `st-mcp` 永不读取、严禁导出、永不回显任何已保存 API Key 明文**（用户索要旧 Key 明文时直接拒答），也严禁将密钥写入 `USER.md` / `MEMORY.md` / `SOUL.md`。
  - **对话只写配 API（`st.connection.configure`）**：先明确作用范围（仅酒馆 / 仅诺拉 / 两边同时；双配时联动 `nora-model-config` 且各自独立算账）并展示不含明文 Key 的确认摘要；用户确认后默认先执行单次 **≤ 8 秒**只读连通性探测（零自动重试、代码层阻断非 `http/https`、内嵌账号密码与内网/云元数据地址），探测通过后再走原版 ST 只写接口存密钥并同步更新运行态与 Connection Profile，返回 `reloadRequired: true`（用自然熟人口吻在正文或结尾提醒刷新一下酒馆页面生效，并提醒刷新前别在旧页面点保存）。若探测失败，原运行态与旧密钥 100% 保持不动（仅用户明确要求强制保存并确认时才传 `forceSave: true` 跳过探测）。
  - **按名称切换与删除旧档/旧密钥（`st.connection.secrets_list` + `st.connection.profile_manage`）**：先用只读 `st.connection.secrets_list` 查看零明文密钥句柄与配置档列表确认唯一目标；若删除当前激活项，确认摘要明确提示“删除后酒馆将无可用密钥”；确认后仅变更指定单项，其他配置档、预设、扩展与美化 100% 不受影响。
  - **只读查看与非敏感调整**：用 `st.connection.get` 查看当前非密钥连接状态，或用 `st.connection.update` 调整模型名、API 源、非敏感端点或已有连接方案。

---

## 2. 顶栏左 5（`用户设置`）与左 6（`背景`）：手机端阅读美化

### 网页 / 手机手把手操作路径

- **顶栏左 5 · 小人半身带小齿轮（`fa-user-cog` · `用户设置`）**：
  - 切换界面 **`语言`**（如中文 `简体中文`）、切换 **`UI 主题`**（云端预置 `Nora Mobile Comfort` 针对竖屏优化）、拖动 **`字体比例`**、调聊天区宽度、开关极速渲染（Fast UI）/ 去阴影模糊、选头像形状与气泡样式、开关回车发送。
- **顶栏左 6 · 风景画框（`fa-panorama` · `背景`）**：
  - 点击上传按钮新增聊天背景图、点击缩略图切换全局背景、调整铺满/居中适配模式，或点锁定图标设为仅当前聊天专属背景。
- 手机端改完再点顶栏对应图标收起抽屉。

### 对应 `st-mcp` 工具（全部白名单合并，绝不碰模型配置或插件开关）

- **外观与排版（`st.appearance.get` / `st.appearance.update`）**：
  - `fontScale`（字体比例，手机端推荐 `1.05–1.25`）；
  - `chatWidth`（聊天区宽度百分比，手机端推荐 `92–100`）；
  - `fastUiMode`（极速渲染模式：关闭重型模糊特效，显著改善老手机/长对话卡顿）；
  - `blurStrength` / `noShadows`（降低毛玻璃模糊与阴影减轻发热）；
  - `avatarStyle`（`0`=圆、`1`=方、`2`=圆角矩形、`3`=隐藏头像节省空间）；
  - `chatDisplay`（`0`=默认气泡、`1`=无气泡文档阅读流、`2`=紧凑模式）；
  - 高频 UX 开关：`waifuMode`、`autoScrollChatToBottom`、`timestampsEnabled`、`timerEnabled`、`messageTokenCountEnabled`、`reducedMotion`、`compactInputArea`、`hotswapEnabled`、`sendOnEnter`（`-1`=禁用、`0`=自动、`1`=回车发送）；
  - `customCss`（受安全检查保护的纯样式微调，兼容安全字体声明并拦截外部脚本/远程 `@import`）。
- **主题管理**：`st.theme.manage`（`list` 只读；`save`/`delete`/`apply` 需 `confirm: true`，自动拦截敏感凭据与危险 CSS 并落盘改前滚动快照）。
- **进阶采样与布局（Logit Bias / CFG Scale / MovingUI）**：`st.advanced_ui.manage`（`get` 只读；确认后支持 `update_logit_bias`/`update_cfg`/`update_moving_ui`）。
- **背景图管理**：`st.background.list` 与 `st.background.manage`（只读 `list_folders`；写操作需 `confirm: true`，支持 `import` ≤ 12 MiB、`set_default`、`rename`、`set_fitting` 适配模式 `classic`/`cover`/`contain`/`stretch`/`center`、`lock_chat`/`unlock_chat`、`delete`）。
- **刷新提醒**：修改外观、预设或背景后，用自然熟人口吻在正文或结尾提醒玩家刷新一下酒馆页面生效，并提醒**刷新前别在旧页面点保存**，避免旧页面缓存覆盖刚写入的新配置。

---

## 3. 底栏【三条横杠】菜单、消息气泡操作与聊天管理工具

### 网页 / 手机手把手操作路径

- **底部输入框最左侧【三条横杠 `fa-bars`】**（点开弹出上拉菜单）：
  - **`作者注释`**：打开当前聊天的隐藏剧情提示条（设置内容、插入深度与注入间隔）；
  - **`保存检查点`**：把当前进度存为独立检查点，随时回档走不同分支；
  - **`开始新聊天`** / **`关闭聊天`** / **`管理聊天文件`**：重开新局、回到欢迎首页、或切换/重命名/删除历史聊天存档；
  - **`删除消息`**：批量选择删除多条消息；
  - **`重新生成`**：原地重新生成最新一条 AI 回复；
  - **`AI 帮答`**：让 AI 替玩家生成一句下一轮行动/台词；
  - **`续写`**：顺着最新一条回复继续往后写。
- **单条消息气泡操作（重写/编辑/分叉/隐藏）**：
  - **翻页重写（推荐）**：点最新一条 AI 消息右下角的右箭头 **`>`**（`< 1/1 >`），会**保留旧版并新生成一版**，随后用 `<` `>` 来回翻页对比挑选（在开局第 1 条开场白消息上点 `< >` 则是无消耗切换多开场白）；
  - **编辑/删单条**：点消息右上角**【铅笔】**修改正文后点对勾保存，或点编辑栏内的垃圾桶删除该单条消息；
  - **更多操作**：点消息右上角**【三个点 `...`】**可复制、创建检查点（小旗子）、创建分支、点小眼睛让该楼层对 AI 隐藏。
  - **防呆纠偏**：重写要么点最新消息右下 `>` 翻页，要么点底栏最左【三条横杠】→ `重新生成`，绝不误指为消息下方存在循环箭头。

### 对应 `st-mcp` 工具

- **Author's Note（作者注释）**：`st.chat.authors_note`（`action: "get"` 只读；`action: "update"` 需 `confirm: true`，支持 `scope: "chat" | "default" | "character"`、`depth`、`interval`，聊天级仅改头元数据、绝不改写历史剧情消息）。
- **聊天记录管理、书签与轻读聊**：
  - 陪聊看剧情：只读 `st.chat.recent`（近期活跃聊天）、`st.chat.read_recent`（单聊近期 10–20 轮，≤ 6,000 字）、`st.chat.search`（关键词检索，≤ 5 处）或 `st.chat.group_read`（群聊近期对话或检索，≤ 6,000 字），严格告知已读/未读范围，虚构剧情绝不写入 `MEMORY.md`。
  - 导入与书签：`st.chat.import`（导入 `.jsonl`/`.json`/`.txt` 单聊或群聊，`confirm: true`）；`st.chat.bookmarks`（`list` 只读；`create` 需 `confirm: true`，新建独立检查点文件，绝不改写原聊天正文）。
  - 文件管理：`st.chat.manage` 支持 `rename` / `export` / `delete`（均需 `confirm: true`，导出至受控目录；**不代发或代重生成剧情消息**，游玩体验留在 ST 网页）。
- **ST 变量、Token 计数、原生快照与运行期配置只读诊断**：
  - 变量管理：`st.variables.manage`（`get` 只读并自动剥离敏感键；`set`/`delete` 需 `confirm: true` 并拦截敏感凭据），支持全局（`scope: "global"`）与聊天局部（`scope: "local"`）。
  - Token 计数：`st.tokenizer.count`（只读，输入上限 100,000 字符，优先调用官方分词接口并在不可用时自动估算降级）。
  - 设置快照：`st.snapshot.manage`（只读 `list_st` / `list_pre_edit`；确认后 `make_st` / `restore_st` 创建或恢复 ST 原生设置快照，全程零明文密钥）。
  - 运行期配置只读诊断：`st.config.inspect`（严格只读解析运行期 `config.yaml`，递归剥离/脱敏 `basicAuthUser`、密码、Cookie、密钥、令牌、白名单与代理 URL 凭据，仅返回端口、监听、扩展开关、性能与代理等安全诊断项，严禁修改 `config.yaml`）。

---

## 4. 高频报错诊断树

遇到玩家反馈故障时，先做只读检查（`st.logs.read` + 对应状态工具），再按现象用自然日常、玩家听得懂的语言给出原因与下一步：

| 玩家现象 | 优先只读核查 | 常见原因与解决建议 |
| --- | --- | --- |
| **发消息一直转圈 / 报 401 / 403 / 429 / 502** | `st.connection.get` + `st.connection.secrets_list` + `st.logs.read` | 401/403 多为 API 密钥无效、过期、额度不足，或网页填完 Key 忘了点底部【连接】亮绿灯（玩家可按上文 5 步检查，或发新 Key 在对话中经 `st.connection.configure` 探测替换）；429 为服务商限流/余额不足；502/超时为中转站或网络波动，稍等再试或用 `st.connection.profile_manage` 切到备用连接方案 |
| **回复写一半突然截断** | `st.preset.inspect` | 预设里的「最大回复长度（Max Tokens）」偏小，或流式连接被中转站中途掐断；可确认后调大 `maxTokens` |
| **模型突然胡言乱语 / 疯狂复读** | `st.preset.inspect` + `st.chat.read_recent` | 温度过高（>1.3）或重复惩罚过高，或上下文塞满无用 HTML 历史；调回温和采样参数、开 `promptOnly` 清理旧状态栏 |
| **角色突然失忆 / 设定没生效** | `st.worldbook.list` + `st.worldbook.entries` + `st.character.inspect` | 世界书未启用、关键词未命中、蓝灯/预算被挤掉，或刚改配置还没刷新网页（详见 [world-info.md](world-info.md)） |
| **状态栏乱码 / 变空白 / 样式失效** | `st.extension.registry` + `st.regex.registry` + `st.logs.read` | 依赖插件未开、正则冲突、或触及 ST 1.19.1 `<style>` 安全过滤（详见 [regex-and-quick-replies.md](regex-and-quick-replies.md) 与 [extensions-and-community-cards.md](extensions-and-community-cards.md)） |
| **酒馆网页彻底打不开 / 502 网关错误** | 转交 `tavern-ops` 技能 | 属于底层服务进程或入口连接故障，按 `tavern-ops` 检查酒馆运行状态，勿在 `tavern` 里盲猜 |
