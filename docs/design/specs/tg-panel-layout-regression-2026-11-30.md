---
status: decided
topic: ux
module: shell
date: 2026-11-30
decided-by: 用户（2026-11-30 附两图复报 BUG-1211：「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」；同日两次交付后均判 NG「问题没任何修复.」）
decided-at: 2026-11-30
landed-in: tauri-shell/src/components/TgPanel.tsx, tauri-shell/src/components/tg/TgMediaCard.tsx, tauri-shell/src/components/tg/TgHitUnit.tsx, tauri-shell/src/components/TgFilterPanel.tsx, tauri-shell/src/components/ui/input.tsx, tauri-shell/verify/verify_bug1211_tg_layout.cjs
superseded-by: —
scope: TG 面板两处排版回退——命中卡片跳转入口脱离外壳、收集规则检索框被裁切且无清空键；M4 覆盖 TgPanel 三处漏改调用点与真实几何判据
enforced-by: 改 TgPanel 检索框 / TG 卡片外壳与动作行前先对齐本文件 §3
ref: git-bug BUG-1211；docs/design/specs/feature-tg.md；docs/standards/ui-entries.md
---

# TG 面板两处排版回退 · 规格（BUG-1211）

## 0. 一屏速查

| 用户报障 | 根因落点 | 裁定 |
|---|---|---|
| 「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」 | **M4 真根因**：`TgPanel.tsx` 的链接卡（约 4667）、`MessageBubble`（约 4824）、查询命中（约 3988）三处仍把 `TgCardDetail` / `TgHitDetail` 渲染为 `TgCardRow` / `TgHitRow` 的**兄弟节点**——M3 的 `children` 改造只覆盖 `TgFilterPanel` 一处，故三处按钮仍掉出外壳；次因 `TgCardDetail` inline 外壳只有 `border-t`，视觉上更像脱离 | 四处调用点**全部**改为 `children` 传进唯一模板；inline 行仍不画第二张卡片边框（BUG-1148 M5 不回退）。不删入口、不改文案、不动内嵌链接卡 |
| 「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」 | `tg-filter-search-field` 位于 `#tg-filter-list-body`（`min-h-0 flex-1 overflow-y-auto`）内，真几何实测 body 仅 25px，裁掉输入框右/下边框；`Input.stripSizing()` 又把调用方 `h-9` / `text-[12px]` 静默剥掉（实际 computed height 15px）；清空键 `right` 落在输入框右边界之外 | 检索框**移出滚动体**，置于节头与滚动体之间；用 `Input bare` 复合字段，外层容器自绘唯一完整可见框并给足 36px；清空键常驻且收进外层容器内 |

## 1. 现象与证据

- 截图 `clipboard-2026-11-30T14-27-40-076Z-96c74ab1.png`：TG 卡片边框内是「应用内打开」，绿色「在 TG 中查看」落在圆角边框**外部**下方。放大 4 倍后两颗按钮文案仍可辨，确认是两颗不同来源的按钮，不是同一颗错位。
- 截图 `clipboard-2026-11-30T14-27-40-079Z-1affb468.png`：检索框只有左边与上边可见（focus 态），下/右边框完全消失；无任何清空控件。
- 首轮交付（`e6d8330a`）后用户判 NG「问题没任何修复.」。实证 exe 资源清单指向新 bundle `main-B35I_twT.js`，代码确实送达；因此 NG 不是构建未生效，而是**根因判错**。
- 第二轮交付（`1a46190`）后用户再次判 NG。静态判据 A1–A4 全绿但真几何不符 —— 静态结构判据只能证明「代码写了」，不能证明「按钮真的在卡片内」。

## 2. 查重结论

- BUG-1148（OPEN）：TG 面板主次倒置（点图片跳转 / 入库按钮被藏 / 相册二级展开 / 服务消息未弱化）——非本次「卡片边界外多一行动作」。
- BUG-774（CLOSED）：下载列表「清空」按钮只在已完成档条件渲染——非本次「检索框缺清空键」。
- BUG-1003 / BUG-768：TG 卡片模板统一与三面同构——本次不是第二套模板复发，而是**同一模板的调用点漏改**。
- 新号 BUG-1211（`8bfdb5c`），不复用旧号。

## 3. 实现标准

### 3.1 卡片跳转入口归位

| 判据 | 落点 | 标准 |
|---|---|---|
| C1 | `TgMediaCard.tsx :: TgCardDetail` | 动作行是卡片外壳内的**独立底部行**：`border-t border-border-subtle/40` + `pt-2` + `justify-end`；不再嵌在缩略图右侧列里随文字换行 |
| C2 | 范围纪律 | 内嵌链接卡 `LinkEmbeds` 与既有入口文案/行为**不动**——用户只报「在 TG 中查看」脱离排版，未报跳转入口重复；不借机删入口或改文案 |
| C3 | `TgMediaCard.tsx::TgCardRow` / `TgHitUnit.tsx::TgHitRow` / **`TgPanel.tsx` 四处调用点** | 展开区作为 `children` 收进卡片外壳，**禁止**任何调用点把 `TgCardDetail` / `TgHitDetail` 写成 `TgCardRow` / `TgHitRow` 的兄弟节点；inline 成员行仍不画第二张卡片边框（BUG-1148 M5 不回退） |

### 3.2 检索框完整与清空键

| 判据 | 落点 | 标准 |
|---|---|---|
| D1 | `TgPanel.tsx :: tg-filter-search-field` | **移出 `#tg-filter-list-body`**（其 `overflow-y-auto` 在 flex 里被挤成 25px 并裁掉输入框右/下边框），置于节头与滚动体之间；外层自绘完整可见框 `relative flex h-9 items-center rounded border border-border-subtle bg-surface px-2 focus-within:ring-2 focus-within:ring-accent/50` |
| D2 | `TgPanel.tsx :: tg-filter-search`（Input） | 必须用 `bare` 复合字段变体（`Input` 模板的合法变体，见 `ui/input.tsx`）：内层不画框/不设高，外层才是唯一可见框；禁止继续传 `h-9`（会被 `stripSizing` 静默剥掉）或 `text-[12px]` |
| D3 | `TgPanel.tsx :: tg-filter-search-clear` | **常驻渲染**（空态 `opacity-40`，非空态正常），位于**外层容器内** `absolute right-1 top-1/2 -translate-y-1/2`；`type="button"`；不得条件渲染；真实矩形必须落在输入框 `right` 之内 |
| D4 | 行为 | 点击 ⇒ `filterQuery=''`，焦点仍在输入框；Escape 仍关闭检索框（既有行为不变） |
| D5 | 登记 | `tg-filter-search` / `tg-filter-search-clear` 写入 `docs/standards/ui-entries.md` |

## 4. 验收判据

- **判据升级（M4）**：源码结构判据只能证明「代码写了」，不能证明「真实 DOM 几何修好」——前三轮源码判据全绿但用户两次判 NG，故以**发布 dist 的真实 CSS 注入等价 DOM** 量几何为准：
  - G1 检索框：外层容器四边框齐全（computed border-width ≥ 1px），矩形完全落在 `#tg-section-filter` 内，不被裁。
  - G2 清空键：可见（宽高 > 0、opacity > 0），矩形 `right <= input.right + 2px` 且落在输入框垂直范围内。
  - G3 卡片：展开详情矩形必须落在折叠行外壳矩形内（`detail.top >= row.top` 且 `detail.bottom <= row.bottom + 2px`）；不得有按钮落在 `data-card-shell="row"` 之外。
  - G4 四处调用点（链接卡 / MessageBubble / 查询命中 / 收集命中）全部用 `children`，源码不得再有 `TgCardDetail` / `TgHitDetail` 兄弟节点。
- 反向证伪 `--teeth`：退回 `h-7` / 条件渲染清空键 / 展开区退回兄弟节点 / 删 children ⇒ 对应几何判据与结构判据必须 FAIL + exit 1。
- 真机终验仍交用户双击 `bin/orig-hub.exe`；dev 5180 只作功能闸门。

## 讨论节点台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M1` | 2026-11-30「卡片内容排版出现问题. 在 TG 中查看 完全脱离排版.」 | 首轮判为 `TgCardDetail` 动作行随文字换行，**判错**；用户 NG 后重新定位为展开区兄弟节点脱离外壳，改为 `TgCardRow`/`TgHitRow` 的 `children` 收口 | 本文件 §3.1 C3；`TgMediaCard.tsx` / `TgHitUnit.tsx` / `TgFilterPanel.tsx`；BUG-1211 `8bfdb5c` |
| `M2` | 2026-11-30「过滤排版出现问题,没有清空按钮,框被切断,内容显示不全.」 | `h-7` 裁切 + 清空键条件渲染（空框截图下不可见）；恢复 `h-9` 并让清空键常驻（空态淡化） | 本文件 §3.2；`TgPanel.tsx`；BUG-1211 `8bfdb5c` |
| `M3` | 2026-11-30 首轮交付后「问题没任何修复.」 | 实证 exe 含新 bundle ⇒ 不是构建未生效；撤回首轮根因，按截图重新定位为「展开区兄弟节点」与「清空键条件渲染」。规格先修正，再改代码，四项判据全绿 + `--teeth` 全红后才重建交付 | 本文件 §1 / §4；git-bug BUG-1211 复报评论；commit `e6d8330a`（判错轮）与其后修正轮 |
| `M4` | 2026-11-30 第二次交付后再次「问题没任何修复.」；两图放大确认卡片内「应用内打开」、外壳外下方「在 TG 中查看」，检索框仅左上边框且无清空键 | M3 的 `children` 改造**只覆盖 `TgFilterPanel` 一处**，`TgPanel` 链接卡 / MessageBubble / 查询命中三处仍是兄弟节点 ⇒ 真根因未修；静态判据 A4 也只查那一处，构成假绿。真几何探针：`Input.stripSizing()` 剥掉 `h-9`，`#tg-filter-list-body` 实测 25px 裁掉右/下边框，清空键在 input right 之外。裁定：四处调用点全改 `children`；检索框移出滚动体并用 `bare` 复合字段；验收升级为真实 CSS 几何判据 | 本文件 §0 / §3 / §4；`TgPanel.tsx` / `ui/input.tsx` / `verify_bug1211_tg_layout.cjs`；git-bug BUG-1211 复报评论 |
| `M5` | BUG-1148 的历史节点（非本轮），正文引用它来约束 inline 外观 | 展开区内的行不是第二张卡片：inline 变体不画圆角/边框/底色，靠间距与分隔线表达层级；M4 收口卡片外壳时**保留**该纪律，不回退成三层卡片 | `TgMediaCard.tsx::TgCardDetail variant='inline'` / `TgFilterPanel.tsx` 成员行；git-bug BUG-1148 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-30 | 用户两图复报，建立 BUG-1211 规格 | 用户原话；本文件；git-bug BUG-1211 |
| 2026-11-30 | M3 撤回首轮误判，改 children 收口 + 清空键常驻 | 用户 NG；commit `1a46190` |
| 2026-11-30 | M4 再撤回 M3 的部分覆盖：TgPanel 三处兄弟节点 + 检索框真几何裁切；验收升级为真实 CSS 几何判据 | 用户再次 NG；放大截图；CSS 注入探针实测；本文件 §5 |
