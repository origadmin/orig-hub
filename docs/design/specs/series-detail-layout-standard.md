---
status: draft
author: 主理人（补标，未考据）
date: —
topic: media-episode
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# 媒体库详情页布局标准（Series Detail Layout Standard）

> 关联缺陷：BUG-936 / 937 / 938 / 939 / 940 / 941。
> 关联既有设计：`docs/design/decisions/series-detail-ia-revision-proposal-2026-10-29.md`
> 适用窗口：**APP 标准 1200×780**；dev WEB 视口可缩放，**不作标准**。
> **基准视口的全局权威真源是 `docs/standards/page-structure-standard.md §0`**（2026-11-20 用户裁定：所有页面统一按 1200×780 设计）；本头注是详情页对全局基准的实例引用，非独立真源。

## 1. 目的

详情页近期反复出现「不该出现的滚动条」「组件归属错乱」「空间被层层吃掉」。根因不是某一次调参，**而是没有参考标准**：没有 px 基本定义、没有原型基线、没有组件位置归属。本标准把约定**编码成可执行的硬契约 + 令牌**，作为后续所有详情页改动的对拍基准，避免再次回归。

## 2. 左栏硬契约（最高优先级，BUG-936）

左栏 = `series-detail-layout` 左格（宽 340px），内部 `<aside className="flex flex-col">`：

- **上半信息区 `series-info-region`：固定、绝不滚动。**
  - `shrink-0 + overflow-hidden`：吃多少高度占多少；超界**裁剪**，但**不出现滚动条**。
  - 自然高度即可，不设刚性封顶；多选态的选择条 / 缺口条是**独立 `shrink-0` 行**，与本块并列，不进入本块。
- **下半 `episode-picker`：唯一可滚区。**
  - `flex-1 + min-h-0 + overflow-y-auto`：恒定拿左栏剩余高度，按需求滚动。
  - **禁止**任何 `min-h-[Npx]` 地板（顶栏较高时会反挤 picker 致溢出）。
- 可用高度概算：≈ 780 − 顶栏(~40) − 布局 `p-4`(32) − 卡片 `p-3`(24) ≈ 684px，picker 恒定拿剩余。

**判据（终验）**：上半信息区无任何滚动条；仅 picker 可滚；多选态下列表行数不低于改动前。

## 3. px 基本样式定义（令牌，待落地到 `tauri-shell/src/theme/`）

| 令牌 | 建议值 | 说明 |
|---|---|---|
| `detail-toolbar-h` | 40px | 顶部动作工具条高度（primary 主操作行） |
| `detail-status-row-h` | 36px | 缺口 / 补缺条高度（secondary 内联） |
| `detail-select-row-h` | 32px | 多选态选择条高度（纯播放语义） |
| `detail-cover-max-h` | 200px | 海报槽最大高度（防止信息区过高挤占 picker） |
| `detail-picker-min-rows` | 8 | picker 至少可见行数（由剩余高度保证，非 px 地板） |

> 这些是**约束值**，不是一次改完的清单。当前先把硬契约（§2）落地；`detail-cover-max-h` 是下一步若 picker 仍偏挤时的杠杆。

## 4. 主次层级（BUG-937）

- **动作工具条 = primary**：详情页主操作行，视觉权重最高，**带文字标签**（图标 + 短文字，分组：结构 / 编辑 / 合集 / 危险）。
- **TG 未连接状态 = secondary**：弱化内联提示（小字 / 弱化色），**不单独成块、不抢视觉**。当前「来源服务未连接（TG）…」横幅与工具条主次颠倒，需翻转。

## 5. 组件位置归属（解耦，BUG-940 / 941）

- **整理（移到指定集 / 打包选中）**：顶栏右上角「批量整理」按钮 → `DialogShell` 弹窗，弹窗内**自有勾选清单**（`organizePicked` 与播放 `pickedEp` 解耦）；testid `series-move-selected` / `series-pack-selected` 保留。
- **转码**：分集行「转码」按钮（`episode-row-transcode`）外观 / 位置**不变**，点击改为弹出显示**视频信息 + 处理按钮**（转码预设 / 重建缓存等视频单独功能收进该弹窗）。
- **状态行口径**：数字行（国内总量 vs 已入库可选集）统一口径或加一句说明，且**样式不可破坏**。

## 6. 原型基线（守护，不靠口头描述）

- 真渲染截图基线放 `tauri-shell/verify/evidence/`（非 `.md`），由现有真栈门禁（`gate_ui_regression.sh` 等）守护。
- 任何改动须通过 §2 判据 + 真渲染终验（用户双击 `bin/orig-hub.exe`）。

## 7. 禁区

- **不在 `docs/bugs/` 写缺陷镜像 `.md`（禁止错误管理）**；缺陷方案只进 git-bug（BUG-936–941 已建）。
- 普通设计 / 规格 / 说明 `.md`（如本文件）照常编写。
