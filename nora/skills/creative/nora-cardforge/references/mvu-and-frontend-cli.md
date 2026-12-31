# 重型 MVU 与自定义 HTML 前端 CLI 工程指南（原版 SillyTavern 1.20.1）

仅用于需要第三方 **`MagVarUpdate`（MVU）** 多变量程序结算、完整自定义 HTML 阅读前端或纯离线构建交付的重型项目；日常新建角色卡（含零插件 `<StatusData>` 轻量状态栏）直接走主技能 `st.card.create` 两步快车道。

## 1. 初始化与构建纯 ST 工程

在独立工作目录（如 `cardforge-projects/<slug>`）中执行：

```sh
node scripts/nora-cardforge.js init --project /创作目录/作品 --name "作品名"
node scripts/nora-cardforge.js build --project /创作目录/作品 --profile release
```

- `card.project.json` 固定面向原版 SillyTavern（`target: "st"`），不包含任何 1.x 世界卡扩展字段。
- `card.md` 映射标准 V2/V3 字段（`Description`、`Personality`、`Scenario`、`First Message`、`Alternate Greeting N`、`Example Dialogue`、`Lorebook`、`Creator Notes`）。
- 存在 `assets/cover.png` 时同时生成 `build/<slug>.v2.json` 与含 `chara`/`ccv3` 双元数据的 `build/<slug>.png`。

## 2. MVU 变量与程序结算契约（`features/mvu.json`）

- 在 `features/mvu.json` 中使用 `format: "nora-mvu-fields/v1"` 声明唯一字段清单与可选 `mechanics` 程序结算规则，编译产物自动生成标准 SillyTavern MVU（`<UpdateVariable><JSONPatch>`）、`[initvar]`、`[mvu_update]` 条目与 Zod Schema 脚本。
- 上游基线：`MagVarUpdate@7fe9ae7cfe01f13d606f7a2e533a458431fe318c`，Zod helper：`StageDog/tavern_resource@b0ee9f4a371e0ec61dbd361443de5539d557a871`。
- 完整纯 ST 程序结算参考工程可用 `node scripts/complex-example.js --output <新目录>` 拷贝后改编。

## 3. 状态栏与自定义 HTML 前端（`features/statusbar.html`）

- 声明式只读模板：`node scripts/nora-cardforge.js statusbar-template --vars features/mvu.json --output features/statusbar.html --title "状态栏"`。
- 静态语法与路径检查：`node scripts/nora-cardforge.js statusbar-validate --input build/<slug>.v2.json --html features/statusbar.html`。
- 风格参考速查：`node scripts/frontend-style.js --list` 与 `node scripts/frontend-style.js <styleId>`。
- 完整 ST 自定义阅读页参考例位于 `resources/frontend-examples/st-window-reader/`；复制到项目目录后替换剧情与资源，不保留演示文本。

## 4. 校验、运行协同与导入原版 SillyTavern

- 离线字段与结构诊断：`node scripts/nora-cardforge.js diagnose --input build/<slug>.png`。
- **MVU 扩展与花瓣预设协同**：若作品含 `<UpdateVariable>` MVU 规则，先核对预装酒馆助手（`JS-Slash-Runner`）全局脚本中已写入并启用 `MagVarUpdate`（MVU）（缺失时按 `tavern` §2 经玩家同意后用 `st.extension.manage` 的 `scriptPatch` `upsert` 一步写入启用，无需后台异步安装扩展）；若当前激活预设为 `AP · Petals Preset`，同步将花瓣切至 `plaintext` 通道并开启 `output-structure`，卡面自带状态栏或行动选项时按需收起花瓣默认 `status-bar`/`options`（对客只聊中文游玩体感，不外溢内部键名）。
- **导入与温软交房**：获玩家同意后，用 `st-mcp` 的 `st.character.import({ filePath })` 一步导入生成的 `.png` 或 `.v2.json`（自动提取绑定内嵌世界书并放行局部正则/脚本），`verified: true` 即完成交付；含 `tavern_helper` 脚本的卡刻意不预建首页第 0 楼存档，交房时温软指路进酒馆后点右上角名片抽屉首次点开，并在回复末行单独另起一行放 `livewareUrl`。
