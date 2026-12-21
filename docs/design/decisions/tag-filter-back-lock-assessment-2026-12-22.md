---
status: decided
topic: media-library
module: shell
date: 2026-12-22
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-22 自行定案 R4-A（R4-B 下钻丢用户筛选、R4-C 仍双写非根治）
decided-at: 2026-12-22
landed-in: tauri-shell/src/components/MediaLibraryPanel.tsx；tauri-shell/src/shell/FilesGlobalSearch.tsx；tauri-shell/verify/verify_bug1392_tag_filter_back.cjs
scope: 媒体库点 #标签筛选 → 下钻剧集详情 → 返回后标签 chip 与清除入口丢失、内容锁死；只覆盖筛选态真源与搜索框投影的同步，不含标签筛选口径本身
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py
ref: docs/design/specs/feature-media-library-visibility.md；git-bug BUG-1392 `394e961`、BUG-1028 `80dac98`、BUG-1334
created: 2026-12-22
---

# 媒体库「点 #标签筛选 → 下钻 → 返回，标签丢失、内容锁死」评审（2026-12-22）

> 用户原话：「内容切换出问题了,点#标签过滤->点击过滤内容,返回->标签丢失,内容锁死,正常内容无法显示.」并附媒体库截图（剧集墙 137 项，卡片带 `#标签`）。
>
> 真栈复现（`_diag_tag_back.cjs`，dev 5180，点 `#AI短剧`）：A 全量 `chips=[] cards=137` → B 点标签 `chips=["AI短剧"] cards=42` → C 下钻详情 `chips=[] hasBack=true` → D 返回 `chips=[] cards=42`（标签与清除 X 消失，内容仍锁在过滤子集）。
>
> 本轮命中 `multi-review.md` T3（判据假绿：1028/1334/1257 判据只测「点标签→chips 出现」，全绿却漏掉「下钻→返回」往返）+ 状态双写（AGENTS.md §4「一个决策只许一个写入出口」）。三视角独立评审。**判据先行证红后才动产品代码。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T3 判据假绿 + AGENTS.md §4 状态双写 |
| 用户原话 | 「内容切换出问题了,点#标签过滤->点击过滤内容,返回->标签丢失,内容锁死,正常内容无法显示」 |
| 截图对象 | 媒体库剧集墙（137 项）卡片 `#标签` 与标题栏搜索框 |
| 本轮口径 | 从「筛选态真源 → 搜索框投影」的写入出口与往返时序重评，不从「返回时补一句 setChips」单点补丁出发 |
| 取证基线 | `MediaLibraryPanel.tsx:591/1834-1865/449-456`、`FilesGlobalSearch.tsx:86-93`、`ContextBar.tsx:384`、`verify_bug1028_filter_chips.cjs`、`verify_bug1334_search_chips.cjs`、`_diag_tag_back.cjs` |
| 查重结论 | git-bug 查重无同主题 OPEN 实体；新建 BUG-1392（`394e961`） |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（真源未清，投影被单点清掉）

- 标签筛选的决策真源是 `MediaLibraryPanel.tsx:591` 的 `activeTagId`。下钻详情（`view='seriesDetail'`）时面板不卸载，真源保留；`loadSeries()`（`:978-997`）依赖 `activeTagId`，故返回后仍按真源过滤出 42 条——这是「内容锁死」的一半：真源没错，用户却看不见它。
- `useFilesSearch.chips` 不是决策真源，而是把面板筛选态投影给 `ContextBar` 搜索框的**镜像**（`filesSearch.ts` 注释明示「筛选态真源在面板」）。`FilesGlobalSearch.tsx:87-93` 卸载时无条件 `clear()` + `setChips([], null)`，把镜像清成空；这是「标签丢失」的直接来源。
- 下钻详情时 `nav.smode` 变 `series:<id>`，`ContextBar.tsx:384` 门控使搜索框卸载；返回时 `backFromSeriesRef`（`:449-456`）设 `view='series'; onModeChange?.('lib-series')`，搜索框重挂。真源 `activeTagId` 未变，若投影刷新则一切自洽，问题全在投影的写入出口与时序。

### 2.2 V2 规则 / 契约视角（一个决策有两个写入出口）

- AGENTS.md §4「状态判断先三查」要求列「字段 / 写入点 / 读取点 / 提交派生」表，且「一个决策只许一个写入出口」。
- 本例字段 `chips`：写入点 ① `MediaLibraryPanel.tsx:1846` 推送 effect，② `FilesGlobalSearch.tsx:90` 卸载 cleanup；读取点 `FilesGlobalSearch.tsx:34`；提交派生本应只有面板一处。两处写入正是§4 明令禁止的双写：一处按真源推，一处无条件清，返回时谁后写谁赢。
- 推送 effect 依赖 `[activeTagId, contentType, watermarkVerdict, favOnly, tags, t, clearFilters, onModeChange, contentTypes]` 不含 `view` ⇒ 下钻往返（`view` 变 `seriesDetail` 再回 `series`）不触发重推，镜像永远回不来。

### 2.3 V3 验收判据视角（判据只测单向，没测往返）

- `verify_bug1028_filter_chips.cjs` / `verify_bug1334_search_chips.cjs` 只断言「点标签 → chips 出现 / 可清除」，不覆盖「下钻详情 → 返回」，所以真源与镜像在往返中失同步时判据全绿。
- 修复判据必须：① 真 DOM 走完整「全量 → 点标签 → 下钻 → 返回 → 点清除 X」五步，断言返回后 chips 恢复同名标签、清除 X 存在、卡片数等于过滤子集，点 X 后恢复全量；② L2 静态断言推送 effect 依赖含 `view`、detail 视图推空、卸载 cleanup 不写 chips；③ teeth 反向变异（去 `view` 依赖 / 注入卸载双写）必 FAIL + exit 1。
- 当前源码判据证红：`--live` 4 passed / 5 failed（L3 返回后 `chips=[] cards=42 hasClear=false`），`--teeth` 2 failed（当前源码缺 `view` 且卸载双写）。

---

## 3. 根因归一

三视角共识的唯一根因：**筛选态投影 `useFilesSearch.chips` 存在两个写入出口——面板推送 effect 按真源 `activeTagId` 推、`FilesGlobalSearch` 卸载时无条件 `setChips([], null)` 清；且推送 effect 依赖不含 `view`，下钻详情时搜索框卸载把镜像清空，返回时真源 `activeTagId` 未变故 effect 不重推、镜像不回填。于是真源仍锁在过滤子集（42 条），标签 chip 与清除 X 却消失，用户既看不到标签也无法一键清除回全量。**

---

## 4. 整体方案

| 层 | 方案 |
|---|---|
| 领域 | 真源 `activeTagId` 保持不动；chips 写入出口收敛到 `MediaLibraryPanel` 推送 effect 唯一一处 |
| 契约 | 推送 effect 依赖加 `view`；`view === 'seriesDetail'` 时推 `[]` + 撤回调，返回 `series` 时按真源重推回 chips + 回调 |
| 判据 | `verify_bug1392_tag_filter_back.cjs` 真 DOM 五步 + L2 静态 + teeth 反向；先证红后改代码（已完成） |
| 文档 | `FilesGlobalSearch.tsx` 卸载注释同步（只清 input/committed，chips 归面板）；本档拍板后转 decided |
| 验证 | 跑 1392 判据 + 1028/1334/1257 回归 + 构建 + 门禁；提交并回填 BUG-1392 |

---

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **R4-A（推荐）** | chips 单一写入出口归面板推送 effect，依赖加 `view`；detail 态推空、返回按真源重推；`FilesGlobalSearch` 卸载只 `clear()` | 根治双写；下钻不丢用户筛选；返回后标签可见、可一键清除回全量 |
| R4-B | 下钻详情时清空真源 `activeTagId`（`openSeries` 里 `setActiveTagId(null)`），返回全量墙 | 用户从筛选结果点进一部剧再返回，筛选莫名丢失，需重选；且双写仍在，不推荐 |
| R4-C | 只在 `backFromSeriesRef` 补一句重推 chips，不动卸载 cleanup | 仍两处写 chips，下一次切视图仍可能漂移，属补丁非根治，不推荐 |

**推荐 R4-A**：真源没错、错在投影双写与往返不回填；收敛写入出口 + 依赖加 `view` 一次根治，且尊重用户的筛选意图。

---

## 6. 证据

- 真栈复现：`_diag_tag_back.cjs` B `chips=["AI短剧"] cards=42` → C `chips=[] hasBack=true` → D `chips=[] cards=42 hasClear=false`。
- 判据证红：`verify_bug1392_tag_filter_back.cjs --live` 4 passed / 5 failed（L3 `want_tag=AI短剧 want_cards=42 got={"chips":[],"cards":42,"hasClear":false}`）；`--teeth` 2 failed。
- 关键代码：`MediaLibraryPanel.tsx:1865` 依赖数组无 `view`；`FilesGlobalSearch.tsx:90` 卸载 `setChips([], null)`；`ContextBar.tsx:384` 门控；`backFromSeriesRef` `:449-456`。
