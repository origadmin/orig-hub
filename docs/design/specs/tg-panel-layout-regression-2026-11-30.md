---
status: decided
topic: ux
module: shell
date: 2026-11-30
decided-by: 用户（2026-11-30 附两图复报 BUG-1211：「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」）
decided-at: 2026-11-30
landed-in: tauri-shell/src/components/TgPanel.tsx, tauri-shell/src/components/tg/TgMediaCard.tsx, tauri-shell/verify/verify_bug1211_tg_layout.cjs
superseded-by: —
scope: TG 面板两处排版回退——命中卡片跳转入口脱离外壳、收集规则检索框被裁切且无清空键
enforced-by: 改 TgPanel 检索框 / TG 卡片动作行前先对齐本文件 §3
ref: git-bug BUG-1211；docs/design/specs/feature-tg.md；docs/standards/ui-entries.md
---

# TG 面板两处排版回退 · 规格（BUG-1211）

## 0. 一屏速查

| 用户报障 | 根因落点 | 裁定 |
|---|---|---|
| 「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」 | `TgCardDetail` 动作行 `TG_CARD_SPEC.actionRowClass` 嵌在缩略图右侧列内随文字换行，窄列下视觉上落到卡片外壳底部边界之外 | 动作行移出缩略图右侧列，成为**外壳内独立的底部行**（分隔线 + 内距 + 右对齐）；不删入口、不改文案、不动内嵌链接卡 |
| 「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」 | `TgPanel.tsx` 节内检索框 `className="h-7 text-[12px]"`（28px）在折叠节里被裁，placeholder 只露上半；且 `Input` 孤立渲染，无清空键 | 检索框恢复常规高度（≥36px）并包在 `relative` 容器内；有输入时右侧出现清空按钮，点击后 `filterQuery` 清空且焦点回到输入框 |

## 1. 现象与证据

- 截图 `clipboard-2026-11-30T14-27-40-076Z-96c74ab1.png`：TG 卡片折叠行内有缩略图、标签、`Ai成人短剧精选 图片 11/27 00:00`、右上绿色「应用内打开」；绿色「在 TG 中查看」落在卡片圆角边框**外部**下方。
- 截图 `clipboard-2026-11-30T14-27-40-079Z-1affb468.png`：收集规则节内检索框下缘被切，placeholder `按名称 / 关键词检索规则…` 显示不全；无任何清空控件。

## 2. 查重结论

- BUG-1148（OPEN）：TG 面板主次倒置（点图片跳转 / 入库按钮被藏 / 相册二级展开 / 服务消息未弱化）——非本次「卡片边界外多一行动作」。
- BUG-774（CLOSED）：下载列表「清空」按钮只在已完成档条件渲染——非本次「检索框缺清空键」。
- BUG-1003 / BUG-768：TG 卡片模板统一与三面同构——本次不是第二套模板复发，而是同一模板内部几何/控件缺口。
- 新号 BUG-1211（`8bfdb5c`），不复用旧号。

## 3. 实现标准

### 3.1 卡片跳转入口归位

| 判据 | 落点 | 标准 |
|---|---|---|
| C1 | `TgMediaCard.tsx :: TgCardDetail` | 动作行必须是卡片外壳内的**独立底部行**：`border-t border-border-subtle/40` + `pt-2` + `justify-end`；不再嵌在缩略图右侧列里随文字换行 |
| C2 | 范围纪律 | 内嵌链接卡 `LinkEmbeds` 与既有入口文案/行为**不动**——用户只报「在 TG 中查看」脱离排版，未报跳转入口重复；不借机删入口或改文案 |

### 3.2 检索框完整与清空键

| 判据 | 落点 | 标准 |
|---|---|---|
| D1 | `TgPanel.tsx :: tg-filter-search-field` | 容器 `relative`，不再用 `h-7`；输入框 `h-9 text-[12px]`，父节不得 `overflow-hidden` 裁切 |
| D2 | `TgPanel.tsx :: tg-filter-search-clear` | `filterQuery.trim()` 非空时渲染清空按钮（`X` 图标），位于输入框右侧 `absolute right-2 top-1/2 -translate-y-1/2`；`type="button"` |
| D3 | 行为 | 点击清空 ⇒ `filterQuery=''`，`document.activeElement` 仍是输入框；Escape 仍关闭检索框（既有行为不变） |
| D4 | 登记 | 新入口 `tg-filter-search-clear` 写入 `docs/standards/ui-entries.md` |

## 4. 验收判据

- `tauri-shell/verify/verify_bug1211_tg_layout.cjs`：
  - A1：`tg-filter-search` 的 `getBoundingClientRect().height >= 34`，且其 bottom 在父容器 bottom 之内（不被裁切）。
  - A2：输入任意词后 `tg-filter-search-clear` 出现且在输入框矩形内；点击后输入框 value 为空、焦点仍在输入框。
  - A3：详情卡外壳 `data-card-shell="detail"` 的矩形必须包住 APP 内定位按钮矩形（按钮 bottom ≤ 外壳 bottom + 2px；按钮 left/right 在外壳内）。
- 反向证伪 `--teeth`：装回 `h-7` / 删掉清空键 / 把动作行塞回缩略图右侧列 ⇒ 对应断言必须 FAIL + exit 1。

## 5. 讨论节点台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M1` | 2026-11-30「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」 | 不是缺入口，是入口位置脱离卡片外壳；按外壳内唯一底部动作行收敛，内嵌链接卡不重复画跳转 | 本文件 §3.1；`TgMediaCard.tsx` / `TgPanel.tsx`；BUG-1211 `8bfdb5c` |
| `M2` | 2026-11-30「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」 | `h-7` 裁切 + 孤立 Input 无清空键；恢复 ≥36px 并加 `tg-filter-search-clear`，清空后焦点保留 | 本文件 §3.2；`TgPanel.tsx`；BUG-1211 `8bfdb5c` |
