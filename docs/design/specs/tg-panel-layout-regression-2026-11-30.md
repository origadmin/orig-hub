---
status: decided
topic: ux
module: shell
date: 2026-11-30
decided-by: 用户（2026-11-30 附两图复报 BUG-1211：「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」；同日交付后判 NG「问题没任何修复.」）
decided-at: 2026-11-30
landed-in: tauri-shell/src/components/TgPanel.tsx, tauri-shell/src/components/tg/TgMediaCard.tsx, tauri-shell/src/components/tg/TgHitUnit.tsx, tauri-shell/src/components/TgFilterPanel.tsx, tauri-shell/verify/verify_bug1211_tg_layout.cjs
superseded-by: —
scope: TG 面板两处排版回退——命中卡片跳转入口脱离外壳、收集规则检索框被裁切且无清空键
enforced-by: 改 TgPanel 检索框 / TG 卡片外壳与动作行前先对齐本文件 §3
ref: git-bug BUG-1211；docs/design/specs/feature-tg.md；docs/standards/ui-entries.md
---

# TG 面板两处排版回退 · 规格（BUG-1211）

## 0. 一屏速查

| 用户报障 | 根因落点 | 裁定 |
|---|---|---|
| 「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」 | **真根因**：`TgFilterPanel` 把展开区（相册成员行 `variant='inline'`，无边框）作为 `TgHitRow` 的**兄弟节点**渲染，那颗「在 TG 中查看」因此落在卡片外壳之外；次因：`TgCardDetail` 动作行嵌在缩略图右侧列里随文字换行 | 给 `TgCardRow` / `TgHitRow` 加 `children`，把展开区收进卡片外壳内（inline 行仍不画自己的边框，BUG-1148 M5 不回退）；`TgCardDetail` 动作行另起外壳内独立底部行。不删入口、不改文案、不动内嵌链接卡 |
| 「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」 | `TgPanel.tsx` 节内检索框 `className="h-7 text-[12px]"`（28px）在折叠节里被裁，placeholder 只露上半；且清空键写成**仅检索词非空时渲染**——用户截图正是空框，所以完全看不到变化 | 检索框恢复 `h-9 pr-8`（≥36px）并包在 `relative` 容器内；清空键**常驻**（空态 `opacity-40` 但可见），点击后 `filterQuery` 清空且焦点回到输入框 |

## 1. 现象与证据

- 截图 `clipboard-2026-11-30T14-27-40-076Z-96c74ab1.png`：TG 卡片折叠行内有缩略图、标签、`Ai成人短剧精选 图片 11/27 00:00`、右上绿色「应用内打开」；绿色「在 TG 中查看」落在卡片圆角边框**外部**下方。
- 截图 `clipboard-2026-11-30T14-27-40-079Z-1affb468.png`：收集规则节内检索框下缘被切，placeholder `按名称 / 关键词检索规则…` 显示不全；无任何清空控件。
- 首轮交付（`e6d8330a`）后用户判 NG「问题没任何修复.」。实证 exe 资源清单指向新 bundle `main-B35I_twT.js`，代码确实送达；因此 NG 不是构建未生效，而是**根因判错**：首轮只动了 `TgCardDetail` 动作行与「非空才显示」的清空键，两者都不是用户截图里的实际落点（见 M3）。

## 2. 查重结论

- BUG-1148（OPEN）：TG 面板主次倒置（点图片跳转 / 入库按钮被藏 / 相册二级展开 / 服务消息未弱化）——非本次「卡片边界外多一行动作」。
- BUG-774（CLOSED）：下载列表「清空」按钮只在已完成档条件渲染——非本次「检索框缺清空键」。
- BUG-1003 / BUG-768：TG 卡片模板统一与三面同构——本次不是第二套模板复发，而是同一模板内部几何/控件缺口。
- 新号 BUG-1211（`8bfdb5c`），不复用旧号。

## 3. 实现标准

### 3.1 卡片跳转入口归位

| 判据 | 落点 | 标准 |
|---|---|---|
| C1 | `TgMediaCard.tsx :: TgCardDetail` | 动作行是卡片外壳内的**独立底部行**：`border-t border-border-subtle/40` + `pt-2` + `justify-end`；不再嵌在缩略图右侧列里随文字换行 |
| C2 | 范围纪律 | 内嵌链接卡 `LinkEmbeds` 与既有入口文案/行为**不动**——用户只报「在 TG 中查看」脱离排版，未报跳转入口重复；不借机删入口或改文案 |
| C3 | `TgMediaCard.tsx::TgCardRow` / `TgHitUnit.tsx::TgHitRow` / `TgFilterPanel.tsx` | 展开区作为 `children` 收进卡片外壳，不再作为兄弟节点脱离；inline 成员行仍不画第二张卡片边框（BUG-1148 M5 不回退） |

### 3.2 检索框完整与清空键

| 判据 | 落点 | 标准 |
|---|---|---|
| D1 | `TgPanel.tsx :: tg-filter-search-field` | 容器 `relative`，输入框 `h-9 pr-8 text-[12px]`；不得再用被裁的 `h-7` |
| D2 | `TgPanel.tsx :: tg-filter-search-clear` | **常驻渲染**（空态 `opacity-40`，非空态正常），位于输入框右侧 `absolute right-3 top-1/2 -translate-y-1/2`；`type="button"`；不得条件渲染 |
| D3 | 行为 | 点击 ⇒ `filterQuery=''`，焦点仍在输入框；Escape 仍关闭检索框（既有行为不变） |
| D4 | 登记 | `tg-filter-search` / `tg-filter-search-clear` 写入 `docs/standards/ui-entries.md` |

## 4. 验收判据

- `tauri-shell/verify/verify_bug1211_tg_layout.cjs` 四项源码结构判据：
  - A1：`relative` 容器 + `h-9 pr-8`，无 `h-7`。
  - A2：清空键常驻（源码不含 `{filterQuery.trim() ? (`），含 `setFilterQuery('')` 与 `input?.focus()`。
  - A3：`TgCardDetail` 动作行在缩略图右侧列闭合之后，带 `justify-end border-t border-border-subtle/40 pt-2`。
  - A4：`TgCardRow` 渲染 `{children}`、`TgHitRow` 透传 children、`TgFilterPanel` 用 `children={open ? (` 传入展开区。
- 反向证伪 `--teeth`：装回 `h-7` / 把清空键改回条件渲染 / 把动作行塞回右侧列 / 把展开区退回兄弟节点 ⇒ 四项必须 FAIL + exit 1。
- 真栈几何（按钮矩形是否落在卡片外壳内、检索框 bottom 是否在父容器内）待 dev 栈起来后 CDP 复验；当前 5180 下线，脚本以源码结构判据覆盖。

## 5. 讨论节点台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M1` | 2026-11-30「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」 | 首轮判为 `TgCardDetail` 动作行随文字换行，**判错**；用户 NG 后重新定位为展开区兄弟节点脱离外壳，改为 `TgCardRow`/`TgHitRow` 的 `children` 收口 | 本文件 §3.1 C3；`TgMediaCard.tsx` / `TgHitUnit.tsx` / `TgFilterPanel.tsx`；BUG-1211 `8bfdb5c` |
| `M2` | 2026-11-30「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」 | `h-7` 裁切 + 清空键条件渲染（空框截图下不可见）；恢复 `h-9` 并让清空键常驻（空态淡化） | 本文件 §3.2；`TgPanel.tsx`；BUG-1211 `8bfdb5c` |
| `M3` | 2026-11-30 首轮交付后「问题没任何修复.」 | 实证 exe 含新 bundle ⇒ 不是构建未生效；撤回首轮根因，按截图重新定位为「展开区兄弟节点」与「清空键条件渲染」。规格先修正，再改代码，四项判据全绿 + `--teeth` 全红后才重建交付 | 本文件 §1 / §4；git-bug BUG-1211 复报评论；commit `e6d8330a`（判错轮）与其后修正轮 |
