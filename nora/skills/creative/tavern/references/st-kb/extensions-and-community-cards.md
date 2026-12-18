# 扩展程序全景、社区卡协同与 ST 1.19.1 安全限制

本文采用「网页/手机手把手按钮路径 + `st-mcp` 后台代办工具 + 踩坑防呆」双轨结构，完整对齐 SillyTavern `1.19.1` 顶栏左 7【三个立体小方块 · `扩展程序`】全部内置面板与云端预装基线。

---

## 1. 顶栏左 7（`扩展程序`）网页全景与三层扩展架构

### 网页 / 手机手把手入口

点顶栏左起第 7 个**【三个立体小方块 `fa-cubes` · `扩展程序`】**（未进聊天时空白欢迎页正中也有 `[扩展程序]` 快捷入口）：
- **抽屉顶部管理按钮**：
  - **`下载扩展程序和资源`**：浏览官方/社区资产列表一键安装；
  - **`安装扩展程序`**：粘贴第三方扩展的 Git 仓库链接手动安装；
  - **`管理扩展程序`**：统一查看全部已装扩展、检查更新、禁用或卸载第三方扩展。
- 手机端操作完成后，**再点一下顶栏左 7 方块图标**收起抽屉回到聊天。

### 官方内置扩展中文面板速查（均在左 7 折叠面板，严禁卸载）

| 界面中文名称 | 网页手把手位置与核心功能 | 边界 / 对应 `st-mcp` 工具 |
| --- | --- | --- |
| **`正则`** / **`快速回复`** | 管全局/预设/局部正则与测试模式、全局与聊天快速回复集 | 详查 [regex-and-quick-replies.md](regex-and-quick-replies.md) |
| **`总结`**（Summarize） | 选 **`主要 API`**（或独立摘要源），自动/手动压缩长对话并可在 **`当前总结`** 框里查看或手改；也可从底栏【魔法棒】快捷打开 | `st.summarize.manage`（仅改设置/头元数据，不触发后台模型调用） |
| **`数据库`**（Data Bank） | 点 **`打开数据库`** 管理参考文档/设定资料；或在底栏左侧【魔法棒】点 **`附加文件`** 直接给当前聊天挂临时文件 | `st.databank.manage`（`list`/`upload` ≤12 MiB/`delete`/`set_disabled`） |
| **`向量存储`**（Vector Storage） | 对长聊天记录或数据库文档做语义检索召回，减少长剧情忘事 | `st.vectors.manage`（`get_settings`/`list`/`update_settings`/`delete`/`purge`/`purge_all`） |
| **`聊天翻译`**（Chat Translation） | 选翻译提供商与目标语言，设置 **`自动模式`**（`关闭` / **`仅翻译回复`** / **`仅翻译输入`** / **`翻译两者`**）；也可在底栏【魔法棒】或单条消息菜单里手动翻译 | `st.translate.manage`（自动剥离凭据，不发外部调用） |
| **`角色表情`**（Character Expressions） | 按角色当前情绪自动切换立绘表情图 | `st.sprites.manage`（`list`/`upload` ≤12 MiB/`delete`/`update_settings`） |
| **`展示图库`**（Gallery） | 浏览与管理已上传的角色图库图片 | `st.gallery.manage`（仅管理已有本地图片，绝不生图） |
| **`Token 计数器`**（Token Counter） | 输入文本估算 Token 占用，辅助排查上下文超限 | `st.tokenizer.count` |
| **`图像生成`** / **`图片描述`** / **`文本转语音（TTS）`** | 需玩家另行接入对应的外部生图、识图或语音服务商接口与密钥 | **能力边界**：主聊天模型与 Nora 对话配 API 不覆盖生图/TTS 密钥；如需使用由玩家在各自扩展面板自配外部服务商 |

### 预装保留基线扩展 vs 第三方社区扩展

1. **云端精装预装基线扩展（离线预置、默认启用，代码层硬禁止卸载）**：
   - **`酒馆助手`**（`JS-Slash-Runner`）：绝大多数中文重度社区卡（类脑卡等）的运行基座，提供增强前端脚本、HTML 状态栏渲染容器、变量接口与辅助命令；
   - **`Prompt Template/提示词模板`**（`ST-Prompt-Template`）：支持在世界书/提示词中使用 EJS 动态条件语法（`<% if (...) { %>`），大量中文复杂世界观卡依赖它。
   - 保护规则：这两项属于保留基线组件，`st.extension.uninstall` 在代码层硬禁止卸载，避免破坏玩家现有重度卡生态。
2. **第三方社区扩展**（如 MVU 变量更新器 `MagVarUpdate` 等，在 `extension_settings.disabledExtensions` 中以 `third-party/<目录名>` 记录禁用状态）：
   - **禁用即默认安全**：通过 `st.extension.install` 安装任何第三方扩展时，底层会先隔离拉取（60s 超时）、校验扩展清单，并**先写入禁用列表再发布**，经玩家二次确认后才用 `st.extension.set_enabled` 启用。

---

## 2. 外部公开找卡、直拉暂存与社区卡三大件协同（酒馆助手 + 提示词模板 + MVU）

当玩家想按口味外部找卡、贴来公开卡站链接，或自带复杂中文社区卡（如带属性面板、好感度、背包、任务栏的 RPG/恋爱卡）时：

0. **公开免登录找卡与直拉暂存预检**：
   - 按题材/关键词/标签找卡：调用只读 `st.card.search_public` 对接免登录公开源（Chub，≤8 秒超时、默认过滤 NSFW、最多返回 10 条精简摘要，不写入酒馆或磁盘），向玩家展示候选供挑选；绝不绕过需登录或带验证码的站点。
   - 拉取选定卡或公开链接：调用 `st.card.fetch_public({ urlOrPath })`（支持 Chub 链接/`fullPath` 与公开 HTTPS `.png`/`.json` 卡直链，严格校验 HTTPS/SSRF），仅落盘至受控暂存目录并自动串联依赖预检，**绝不静默导入酒馆或静默安装插件**；向玩家如实说明卡内世界书、局部正则与缺失/未启用插件，经玩家确认后再按需补齐插件并调用 `st.character.import({ filePath: stagedFilePath, confirm: true })` 导入。
1. **先做只读依赖预检**：对本地自带的 PNG/JSON 角色卡调用 `st.card.preflight` 检查卡片声明依赖（是否用到 `JS-Slash-Runner`、`ST-Prompt-Template`、`MVU`、局部正则与绑卡世界书），再用 `st.extension.registry` 对照当前启用状态。
2. **各司其职**：
   - `Prompt Template/提示词模板`（`ST-Prompt-Template`）负责把提示词/世界书里的条件模板渲染成最终发给模型的文本；
   - `酒馆助手`（`JS-Slash-Runner`）负责前端渲染卡片自带的交互面板、变量操作命令与局部前端逻辑；
   - **MVU（`MagVarUpdate`）** 负责在每轮剧情后解析并更新 `stat_data` 变量（通常通过世界书里的 `[InitVar]`、`[mvu_update]` 条目和可选的独立解析小模型协作）。
3. **排查“变量不更新 / 面板没数据”**：
   - 先用 `st.extension.registry` 确认 `JS-Slash-Runner`、`ST-Prompt-Template`（以及如需要时的 MVU）都已启用；
   - 用 `st.mvu.settings.get` 与 `st.mvu.entries` 查看 MVU 更新方式与世界书内 `[InitVar]` / `[mvu_update]` 条目是否误被禁用；
   - 用 `st.logs.read` 查脱敏运行日志，确认不是独立解析模型超时或卡脚本报错。

---

## 3. SillyTavern 1.19.1 安全更新：`style` 标签与 CharX 导入限制

升级至官方 **SillyTavern 1.19.1** 后，官方修复了两项高危安全漏洞，玩家可能会在少数老旧社区卡上遇到现象变化，需用自然日常、玩家听得懂的语言精准解释：

1. **聊天消息 / 角色卡内 `<style>` 块脚本执行拦截（XSS 修复）**：
   - **现象**：极少数写法不规范的老美化卡或老状态栏正则，在 `<style>` 块里混写了非法内容、危险协议或试图借样式标签执行脚本时，1.19.1 的 HTML 净化器（DOMPurify + 样式过滤）会自动剥离或拦截危险片段，表现为局部样式不生效。
   - **解释与建议**：这是官方 1.19.1 为保护账号与设备安全新增的防护，**绝不要关闭安全净化或修改 ST 源码**；如果只是普通 CSS 排版失效，可用标准 `st.appearance.update`（白名单 `customCss`）或符合规范的正则样式替代，老卡自身不兼容脚本则如实告知玩家需等待原作者更新。
2. **CharX / BYAF 导卡路径覆盖修复**：
   - 1.19.1 收紧了导入 CharX/BYAF 压缩包时内嵌资产的文件名校验，防止同名或特殊路径覆盖其他角色的资源文件。若极少数打包不规范的 `.charx` 报错，建议玩家先转存标准 PNG/JSON 角色卡再导入。

---

## 4. 对应 `st-mcp` 工具与硬护栏

- 只读 / 仅暂存不写酒馆：`st.card.search_public`、`st.card.fetch_public`（仅暂存并自动预检，不静默导入）、`st.card.preflight`、`st.extension.registry`、`st.extension.git`（`version`/`branches` 查看当前提交与可用分支，自动脱敏远端凭据）、`st.extension.settings_get`（递归剥离所有 `key`/`token`/`secret`/`password`/`auth` 凭据字段）、`st.mvu.settings.get`、`st.mvu.entries`、`st.plugin.registry`。
- 写入（均需 `confirm: true`）：
  - `st.extension.install`（>10s 操作，先告知预计等待 15–60 秒；隔离暂存、默认禁用安装）；
  - `st.extension.set_enabled`（二次确认启停）；
  - `st.extension.update`（>10s 操作，60s 超时拉取更新）；
  - `st.extension.git`（`switch_branch` 切换第三方扩展分支，硬禁止修改内置/保留扩展）；
  - `st.extension.uninstall`（硬禁止卸载内置/保留扩展并自动清理禁用列表）；
  - `st.extension.settings_update`（仅改非敏感配置，代码层硬拒一切密钥/令牌字段）。
- **内置进阶模块全覆盖（全部遵守只读放行、写入需 `confirm: true`、零明文凭据、绝不生图与零后台模型调用）**：
  - **Data Bank 数据库附件**：`st.databank.manage`（只读 `list`；确认后 `upload` ≤12 MiB 安全本地文件、`delete`、`set_disabled`）；
  - **Summarize 总结设置与聊天摘要**：`st.summarize.manage`（只读 `get_settings`/`get_chat_memory`；确认后 `update_settings`/`set_chat_memory`，仅改聊天头元数据、绝不改消息正文、绝不触发后台摘要模型调用）；
  - **Vector Storage 向量存储**：`st.vectors.manage`（只读 `get_settings`/`list`；确认后 `update_settings`/`delete`/`purge`/`purge_all`）；
  - **Translate 聊天翻译配置**：`st.translate.manage`（只读 `get_settings` 自动剥离凭据；确认后 `update_settings` 仅改非敏感项且不做外部调用）；
  - **Sprites 角色表情立绘**：`st.sprites.manage`（只读 `list`；确认后 `upload` ≤12 MiB 图片、`delete`、`update_settings`）；
  - **Gallery 展示图库文件管理**：`st.gallery.manage`（只读 `list_folders`/`list`；确认后 `upload` ≤12 MiB 已有本地图片、`delete`——严格仅做已有文件管理，绝不生图）；
  - **Assets 资源包**：`st.assets.manage`（只读 `list`/`list_character`；确认后 `delete`）。
- **刷新提醒**：扩展安装、更新、启停、卸载或配置修改后（`reloadRequired: true`），不再硬贴顶行加粗横幅，用自然熟人口吻在正文或结尾提醒玩家刷新一下酒馆页面生效（如同时涉及连接、美化或预设，顺带提醒刷新前别在旧页面点保存）。
