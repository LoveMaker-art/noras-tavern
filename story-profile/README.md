# Story Profile（Wave 2 暂缓源码）

本目录是 Story Profile 的唯一手写作者源码（偏好提取、年表投影与原界面资产）。在 Nora Tavern v3.0 灰度期，旧 Story Profile 网页入口与后台静默复盘已停用，日常玩卡口味记忆由 Hermes `USER.md` 承担（详见 [口味记忆与 Story Profile 状态](../docs/product/nora.md#automatic-reflection-policy)）；本目录源码与离线测试继续保留，待 Wave 2 独立回归。

## 目录分工

- `core/`：偏好模型与复盘核心实现。
- `public/`：原 Story Profile 静态资源与图标（含主 README 头像 `story-profile-icon-v2.png`）。
- `adapters/nora/`：Nora 适配层与受管边界。
- `tests/`：独立 Python 离线单测集合。

> 请仅在 `story-profile/` 编辑源码，勿手改 `app/story_profile_runtime/` 快照目录。

## 离线测试

在仓库根目录执行：

```sh
python3 -m unittest discover -s story-profile/tests
```

历史阶段验收证据保留在 [偏好可靠性记录](../docs/verification/story-profile-reliability-20261021.json) 与 [偏好与剧情分工记录](../docs/verification/story-profile-plot-memory-flow-20261021.json)，具体阶段结论见 [历史主题索引](../docs/history/README.md)。
