---
status: decided
topic: tg
module: shell
date: 2026-12-21
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-21 自行定案 R3-A（R3-B 违反 BUG-1387 定稿横向滚动口径；R3-C 放着确凿收缩不修）
decided-at: 2026-12-21
landed-in: tauri-shell/src/components/TgFilterPanel.tsx；tauri-shell/verify/verify_bug1387_tg_panel_capacity.cjs；docs/design/specs/feature-tg.md；docs/standards/feature-contract/examples/tg-filter.contract.json
scope: TG 命中工作台剧集条内层横向滚动区宽度收缩；只覆盖内层滚动区未撑满父容器，不含三行 h-10 高度与剧集槽数值序（均已定稿）
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、scripts/check-fcs.py
ref: docs/design/decisions/tg-workbench-layout-regression-ng-assessment-2026-12-21.md；docs/design/specs/feature-tg.md §9.13；git-bug BUG-1387 `f1f7242`、BUG-1391 `68365a2`
created: 2026-12-21
---

# TG 工作台剧集条「宽度没有撑满，收缩是错误样式」评审（2026-12-21）

> 用户原话：「宽度还是有问题,没有撑满,收缩是错误样式.」并附截图。
>
> 截图事实：剧集条（第二行）横向滚动条灰段止于 x≈611，整图宽 717px，右侧留白约 106px；剧集槽已按数值序 `S1E1(1) S1E9(1) S1E10(6) … S1E15(8)` 排列，`S1E15(8)` 选中且「取消按集」可见。
>
> 本轮命中 `multi-review.md` T1（同一「宽度」问题第三次报障，前两轮分别误判为排序回退 / 未出 bin）与 T3（判据假绿：三行判据全绿却漏量内层滚动区宽度）。三视角独立评审。**判据先行证红后才动产品代码。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T1 二次 NG 复报 + T3 判据假绿 |
| 用户原话 | 「宽度还是有问题,没有撑满,收缩是错误样式」 |
| 截图对象 | TG 命中工作台剧集条（第二行）横向滚动区，规则「为母则xz」 |
| 本轮口径 | 从「剧集条外层容器 → 内层滚动区」的真实宽度派生链重评，不沿用「三行同宽即无回退」的旧结论 |
| 取证基线 | `_diag_episode_bar_width.cjs` 真 DOM 宽度链；`TgFilterPanel.tsx:1764-1765`；`verify_bug1387_tg_panel_capacity.cjs:190-214`；`verify_bug1360_toolbar_density.cjs:216` |
| 查重结论 | 复报 BUG-1387（三行几何 `f1f7242`）；本轮为内层滚动区宽度收缩的新事实，追加而非另开号 |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（内层滚动区是 flex item，缺伸展与最小宽约束）

- `TgFilterPanel.tsx:1764` 父容器 `tg-workbench-row flex h-10 shrink-0 items-center … px-3` 是 flex 容器；`:1765` 唯一子元素内层滚动 div 为 `flex h-full items-center gap-1.5 overflow-x-auto overflow-y-hidden whitespace-nowrap`。
- 真 DOM 计算样式：内层 `flexGrow: 0`、`flexShrink: 1`、`flexBasis: auto`、`width: 146.766px`——即按内容宽度收缩（shrink-to-fit），不伸展到父容器可用宽度。
- `_diag_episode_bar_width.cjs` 实测：viewport 1440 时父容器可用宽 936px、内层仅 147px（右侧留白 789px）；viewport 900 时可用 396px、内层 147px；viewport 717 时可用 213px、内层 147px。宽度完全不随父容器变化，只随内容（剧集槽数量）变化。
- 用户截图场景槽位多（S1E1…S1E15 + 取消按集），内容宽约 584px < 父容器可用宽约 690px，内层收缩到 584px，滚动条轨道只画到 584px，右侧留白约 106px——与像素解析逐字吻合。
- 根治结构：内层须同时具备「伸展占满父容器剩余空间」（`flex-1`）与「允许收缩到小于内容宽度以让 `overflow-x-auto` 生效」（`min-w-0`）。缺 `flex-1` 则内容少时收缩留白；缺 `min-w-0` 则内容多时 flex item 的 `min-width:auto` 会把父容器撑破。

### 2.2 V2 规则 / 契约视角（规格与契约定义了横向滚动，未定义滚动区宽度）

- `feature-tg.md` §9.13 定「三行 `h-10` 几何与剧集条横向滚动口径不变（BUG-1387 已定稿）」，但「横向滚动」只约束了 `overflow-x-auto`，未约束**滚动区本身占满整行可用宽度**。
- `tg-filter.contract.json` D5 声明 `same_source` 与 `episode_bar.order`，无 `episode_bar` 宽度契约；FCL 契约缺这条几何语义，导致「滚动条只画到内容宽度」无人拦。
- 上一份评审档 V1 写「三行同宽 960px」量的是外层 `tg-workbench-row`（960px），内层滚动区 147px 从未被规格、契约或判据覆盖——这是「宽度同宽」结论的盲点，不是已证无回退。

### 2.3 V3 验收判据视角（判据量了外层宽度，没量内层滚动区宽度）

- `verify_bug1387_tg_panel_capacity.cjs` L3 `geo` 只量 `ep`（外层 bar）的高度、内层 `epOverflowY/epScrollH/epClientH`（纵向滚动），**未量 `inner.clientWidth` 与 `bar.available` 的关系**；`verify_bug1360_toolbar_density.cjs` 同样只量外层高度。
- 因此内层收缩到 147px、滚动条只画到内容宽度时，两条判据全绿——典型判据假绿：测的是外层容器，不是用户看到的滚动条对象。
- 修复判据必须：① 真 DOM 断言 `inner.clientWidth ≈ bar.clientWidth - paddingLeft - paddingRight`（±2px），且覆盖「内容少」与「选中剧集槽」两态；② 静态 teeth 反转（删掉 `flex-1` 或 `min-w-0`）必 FAIL + exit 1；③ 三行 `h-10`、无纵向滚动、剧集槽数值序、统计同源继续全绿作回归基线。

---

## 3. 根因归一

三视角共识的唯一根因：**剧集条内层横向滚动 div（`TgFilterPanel.tsx:1765`）在父 flex 容器里是 `flex-grow: 0` 的 shrink-to-fit 项，既没有 `flex-1` 撑满父容器可用宽度，也没有 `min-w-0` 允许内容溢出时收缩；而三行几何判据只量外层容器宽度与内层纵向滚动，从未量内层滚动区宽度，于是内层按内容宽度收缩、滚动条只画到内容宽度、右侧留白，判据却全绿。** 三行 `h-10` 高度、剧集槽数值序、统计同源均未回退。

---

## 4. 整体方案

| 层 | 方案 |
|---|---|
| 领域 | `TgFilterPanel.tsx:1765` 内层 div 加 `flex-1 min-w-0`，伸展占满父容器可用宽度且内容溢出时可收缩滚动 |
| 契约 | `tg-filter.contract.json` D5 补 `episode_bar.width` 口径（内层滚动区宽度 = 外层可用宽度，禁 shrink-to-fit） |
| 判据 | `verify_bug1387_tg_panel_capacity.cjs` L3 加真 DOM 宽度撑满断言 + teeth 静态反向；先证红再改代码 |
| 文档 | `feature-tg.md` §9.13 补「剧集条内层滚动区撑满整行」判据；本档拍板后转 decided |
| 验证 | 跑宽度判据 + 统计/排序判据 + 三行几何判据 + 构建 + 门禁；提交并回填 BUG-1387 / BUG-1391 |

---

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **R3-A（推荐）** | 内层滚动 div 加 `flex-1 min-w-0`，判据钉死「内层宽度 = 父容器可用宽度」，三行 `h-10` 与横向滚动口径不变 | 修复确凿收缩；保持 BUG-1387 定稿；判据牙齿锁住宽度 |
| R3-B | 去掉剧集条横向滚动，把所有剧集槽换行平铺以填满宽度 | 推翻 BUG-1387「第二行单行横向滚动」定稿，行高会撑破三行 `h-10`，属功能回退，不推荐 |
| R3-C | 只出说明、不改宽度，等用户补充截图尺寸 | 收缩确凿且已量化，用户主诉未解，不推荐 |

**推荐 R3-A**：真 DOM 已量化内层 147px vs 可用 936px，根因唯一且修复最小；R3-B 推翻定稿，R3-C 放着确凿收缩不修。

---

## 6. 证据

- 截图像素：717×85，滚动条灰段 y=33..38 x≈27..611，右侧留白约 106px。
- `_diag_episode_bar_width.cjs` 真 DOM：viewport 1440 → `bar.available=936, inner.w=147 (flexGrow:0)`；viewport 900 → `396 / 147`；viewport 717 → `213 / 147`。
- 根因行：`TgFilterPanel.tsx:1765`（`git blame` 来自 `ce786bd2c` BUG-1387 返工提交）。
- 判据基线（修复前）：`verify_bug1387_tg_panel_capacity.cjs` 10/10 全绿却漏检内层宽度（判据假绿）。
