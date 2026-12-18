# 16：角色表情、画廊、翻译、生图与语音扩展（ST 1.19.1）

> **定位与职责**：本篇唯一承载顶栏左 7【三个立体小方块 `fa-cubes` · `扩展程序`】下的 6 大多媒体内置扩展——**`角色表情`**（Character Expressions）、**`画廊`/`展示图库`**（Gallery）、**`聊天翻译`**（Chat Translation）、**`图像生成`**（Image Generation）、**`图片描述`**（Image Captioning）与 **TTS（语音朗读）**，以及外部服务商密钥边界与 `st.sprites.manage` / `st.gallery.manage` / `st.assets.manage` / `st.translate.manage` 工具。用户主题与背景图详见 [15-appearance.md](15-appearance.md)，Token 计数器与维护详见 [17-maintenance.md](17-maintenance.md)。

---

## 1. `角色表情`（Character Expressions：28 默认情绪槽位与自定义立绘）

路径：顶栏左 7【三个立体小方块 `fa-cubes` · `扩展程序`】→ 展开 **`角色表情`**（配合左 5 视觉小说模式可在聊天区背后固定展示角色立绘）。

- **28 个官方内置默认情绪槽位（`DEFAULT_EXPRESSIONS`）**：
  - `admiration`、`amusement`、`anger`、`annoyance`、`approval`、`caring`、`confusion`、`curiosity`、`desire`、`disappointment`、`disapproval`、`disgust`、`embarrassment`、`excitement`、`fear`、`gratitude`、`grief`、`joy`、`love`、`nervousness`、`optimism`、`pride`、`realization`、`relief`、`remorse`、`sadness`、`surprise`、`neutral`；
  - 除上述 28 个默认槽位外，还支持新增 **`自定义情绪`** 并上传对应立绘，或配置 **`默认/后备情绪`**（未命中时回退立绘）。
- **分类器与刷新行为**：
  - **`分类器 API`**：支持 **`本地`** / **`更多`** / **`当前连接的 API`** / **`WebLLM 扩展程序`**；
  - 常用开关：`分类之前将文本翻译成英文`（提升中文聊天使用本地英文情绪分类器时的准确度）、`允许关键词重复`（同一情绪槽上传多张立绘随机轮换）、`再次使用相同关键词时刷新表情包`；
  - 亦可在聊天或快速回复中用斜杠命令 `/expression-set` 手动切换指定立绘（见 [14-macros.md](14-macros.md)）。

---

## 2. `画廊` / `展示图库`（Gallery）与本地资产

路径：顶栏左 7【`扩展程序`】→ **`画廊`**，或在底栏左侧【魔法棒 `fa-wand-magic-sparkles`】点击 **`展示图库`**（亦可用 `/show-gallery` 打开）：

- 按角色文件夹集中浏览、上传与管理本地角色相册、CG 插图与附加图片资源；
- 手机端直接点击上传按钮调起相册/文件选择器，不要求桌面端拖拽。

---

## 3. `聊天翻译`（Chat Translation）

路径：顶栏左 7【`扩展程序`】→ 展开 **`聊天翻译`**：

- 选择翻译 **`提供商`** 与 **`目标语言`**；
- **`自动模式`** 4 档控制：
  1. **`关闭`**：仅在手动点击时翻译；
  2. **`仅翻译回复`**：自动将 AI 输出的英文/外文回复翻译为目标语言；
  3. **`仅翻译输入`**：自动将玩家输入的中文翻译后发给偏英文语料的模型；
  4. **`翻译两者`**：输入与回复双向自动翻译。
- **手动触发入口**：底栏【魔法棒】点击 `翻译聊天` / `翻译输入`，或在单条消息右上 `...` `消息操作` 菜单点击 **`翻译消息`**（见 [03-chat.md](03-chat.md)）。

---

## 4. `图像生成`、`图片描述` 与 TTS 语音朗读（外部服务商能力边界）

以下三项内置扩展均位于顶栏左 7【`扩展程序`】，且**均需要玩家按需另接独立外部服务商或本机服务**：

1. **`图像生成`**（Image Generation）：
   - 对接 Stable Diffusion（Automatic1111/Forge）、ComfyUI、OpenAI、NovelAI 等外部画图后端；
   - 面板支持 `生成前编辑提示词`、`使用函数工具`、`交互模式`、`对图片使用多模态模型生成描述`、`自动调整分辨率`、`最小化提示词处理`；
   - 可从底栏【魔法棒】或单条消息 `...` 菜单点 **`生成图片`**（或 `/imagine`）触发。
2. **`图片描述`**（Image Captioning）：
   - 用于给上传的聊天图片自动生成文字描述以便纯文本模型理解画面；
   - 支持 `本地` / `多模态` / `Horde` / `自定义（兼容 OpenAI）` 等来源，可配置 `图片描述提示词` 与 `消息模板`。
3. **TTS（文本转语音朗读）**：
   - 点击 **`选择文本转语音服务商`** 配置语音后端与角色音色映射（支持为不同角色绑定不同音色）；
   - 朗读过滤开关：`朗读用户消息`、`自动生成`（新消息自动播报）、`按段朗读`、`只朗读引号内文本`、`不朗读所有*星号内文本*`、`只朗读翻译后文本`、`跳过代码块`、`跳过标签块里的内容`、`应用正则过滤` 与 `音频播放速度`；
   - 可在单条消息 `...` 菜单点 **`朗读`**（或 `/speak`）手动播报。

> **重要能力边界**：主聊天模型与 Nora 对话代配 API（`st.connection.configure`）**不覆盖**生图、独立识图或语音 TTS 密钥；如需使用，由玩家在左 7 对应扩展面板自行填写外部服务商地址与密钥。

---

## 5. 对应 `st-mcp` 工具与护栏

以下工具严格遵守**零外部网络调用、零明文凭据、绝不调用模型生图、写操作强制 `confirm: true` 与改前滚动快照**红线：

- **`st.sprites.manage`**：`list` 只读查看角色立绘列表；确认后支持 `upload`（单文件 ≤12 MiB 本地图片）、`delete`、`update_settings`（管理情绪表情设置，绝不代调生图模型）；
- **`st.gallery.manage`**：`list_folders` / `list` 只读查看画廊目录与图片；确认后支持 `upload`（≤12 MiB 本地图片）、`delete`；
- **`st.assets.manage`**：`list` / `list_character` 只读清点本地媒体/角色资产；确认后支持 `delete`；
- **`st.translate.manage`**：`get_settings` 只读查看翻译扩展设置（自动剥离一切翻译 API 密钥）；确认后 `update_settings` 仅改非敏感项（如自动模式与目标语言）。
- **刷新提醒**：写操作回执返回 `reloadRequired: true` 时，用自然熟人口吻提醒玩家刷新一下酒馆页面生效。
