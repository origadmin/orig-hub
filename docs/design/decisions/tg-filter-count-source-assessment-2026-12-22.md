---
status: decided
topic: tg
module: shell
date: 2026-12-22
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-22 自行定案 R1-A（AGENTS.md §7：R1-B 未解主诉、R1-C 回退 D3-A 定稿；唯一正确方案不抛回）
decided-at: 2026-12-22
landed-in: docs/design/specs/feature-tg.md；docs/standards/feature-contract/examples/tg-filter.contract.json；tauri-shell/src/domains/tg/filterCounts.ts；tauri-shell/src/components/TgFilterPanel.tsx；tauri-shell/src/i18n/locales/{zh-CN,en-US}.json；tauri-shell/verify/verify_tg_filter_count_source.cjs；tauri-shell/verify/verify_tg_filter_count_source_live.cjs
scope: TG 命中工作台「过滤后统计不随过滤收敛」回归；只覆盖可见集派生链上的计数读数，不含 SQL caption-only 口径、不含底栏任务栏槽位、不含入库编号
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、scripts/check-fcs.py
ref: docs/design/specs/feature-tg.md §5.4/§9.13；docs/design/decisions/tg-precheck-filter-numbering-assessment-2026-12-21.md；tauri-shell/src/components/TgFilterPanel.tsx
created: 2026-12-22
---

# TG 过滤后统计口径回归评审（2026-12-22）

> 用户原话：「之前的BUG，过滤了，但是统计还在，导致点进去没数据。」
>
> 截图事实：TG 命中工作台选中规则「红尘之殇」，左侧规则行显示 `15 条`；工具行计数 `0 / 15 条`，空态文案「15 条命中都已有字节，无需再下载」；剧集条 `S1E3(2)` 处于选中态。release 接口取证：规则 485（红尘之殇）`groups=15 / videoGroups=13 / noVideoGroups=2 / allDownloadedGroups=2`。即 15 个单元里只有 2 个全已下载、2 个无 video，空态却把 15 个全说成「都已有字节」。
>
> 本轮命中 `multi-review.md` T3（判据假绿：上一轮静态 11/11 + 真 DOM 10/10 全绿，用户仍能在 bin 复现）与 T1（同一统计口径问题此前被判过 NG）。三视角独立评审。**本档只交付评审、判据与缺陷归档建议，判据先行证红后才动产品代码。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T3 判据假绿 + T1 同主题复报 |
| 用户原话 | 「之前的BUG，过滤了，但是统计还在，导致点进去没数据」 |
| 本轮口径 | 从「计数读数是否与可见集同源」重评，不从当前按钮补丁出发 |
| 取证基线 | `TgFilterPanel.tsx:769-780`（episodeBarEntries）、`:782-787`（chipFilteredUnits）、`:817-833`（visibleUnits）、`:835`（hiddenByMissing）、`:1859-1869`（hit-count）、`:1883-1892`（空态）；`feature-tg.md:154/325/392/427`；`verify_bug1194_keyword_chips.cjs` R3；release TG 规则 485 接口 |
| 查重结论 | BUG-1194（过滤能力）、BUG-1307（同组未匹配成员）、BUG-1361（双显示）、BUG-1280（已入库过滤）主题均不同；本轮为新回归，新建 BUG-1391 |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（统计是可见集的派生，不是独立事实）

- `TgFilterPanel.tsx:771` 的 `episodeBarEntries` 从 `units`（`groupHits(hits)` 的已加载全集）派生，`:1863` 的 `data-total={units.length}` 与 `:1867` 的文案分母也是 `units.length`，`:1890-1891` 的空态把 `units.length` 念成「都已有字节」。三处都停在**过滤前**。
- 真正决定用户看到什么的是 `:817-833` 的 `visibleUnits`：先按 chip 与 `episodeChip` 收敛（`:782-787`），再叠加 `showNoMediaUnits` / `onlyRegistered` / `onlyMissing`（`:820-832`）。2026-12-21 D3-A 又把 `hasIngestableMedia` 加进 `:821`，无 video 单元默认退出可见集。
- 于是「剧集条 S1E3(2)」承诺 2 条，`episodeChip` 点下去后 `visibleUnits` 可能 0 条；工具行报 `0 / 15`，空态却说 `15` 条都已有字节——**点击前计数、点击后可见集、空态解释三者不同源**，正是用户「点进去没数据」的领域语义。
- release 实测把矛盾坐实：`allDownloadedGroups=2` 而空态念 `15 条都已有字节`；`noVideoGroups=2` 而剧集条计数仍把它们算进 `S1E3(2)`。

### 2.2 V2 规则 / 契约视角（规格已写同源，判据没守住）

- `feature-tg.md:325` 已定「头部 `tg-filter-hit-count` 显示可见单元 / 已加载单元；`data-visible` / `data-total` 与可见集同源」；`:392` 定「点 E6 的结果必须恰好等于 chip 输入第六集的结果」；`:427` 定季维度 `S<n>E<m>(count)` 的 count 是单元数。规则没缺，**缺的是把三处读数都接到同一派生链**。
- `verify_bug1194_keyword_chips.cjs` 的 R3 只断言 `before.visible === before.rows && before.total >= before.visible`，只锁住 `data-visible` 与 DOM 行数；空态文案、剧集条计数、左侧规则统计与过滤态的一致性全在判据之外——这是判据假绿的直接成因。
- `tg-filter.contract.json` 的 D4 / A8 只管批量预检态，没有「统计读数来源集合」字段；FCL 无法表达「剧集条 count / 工具行 total / 空态 n 必须来自 visibleUnits 的同一派生」。
- caption-only SQL（`store.rs:2892/2910`）与 D3-A 的 `hasIngestableMedia` 本地过滤是两套已定口径，不能为了修计数去改 SQL 或把 noVideo 单元塞回可见集——那会同时撞 BUG-1309 与 D3-A。

### 2.3 V3 验收判据视角（判据测的不是用户读的那串）

- 现有判据读的是 `data-visible` / `data-total` 属性与 DOM 行数，用户读的是**可见文本**：`0 / 15 条` 与「15 条命中都已有字节」。属性对了、文本错了，判据照样绿。
- 剧集条 `S1E3(2)` 的 `data-active=1` 只说明它被点了，没有断言「这条的 count 等于点击后可见行数」。用户点进去 0 条，判据仍能全绿。
- 真 DOM fixture 用的是小夹具「回复术士的重启人生」，没有「S1E3 选中后 0 条」这个几何/文本场景；反例注入只拆 `aria-busy`，没有拆三处同源。
- 判据必须做到：① 静态锁住三处读数的派生集合；② 真 DOM 在截图同款场景断言「剧集条 count = 点击后可见行 > 0」或「剧集条不出现该槽」；③ 反向变异（把空态改回 `units.length`、剧集条改回 `units`、工具行分母改回全集）逐一 FAIL + exit 1。

---

## 3. 根因归一

三视角共识的唯一根因：**计数读数散落在三条独立派生链上，只有 `visibleUnits` 是过滤后集合，剧集条 / 工具行分母 / 空态文案仍从过滤前 `units` 派生。** D3-A 把 `hasIngestableMedia` 加进 `visibleUnits` 时没有把这条派生链同步过去，于是「统计还在、点进去没数据」。这不是按钮错、不是 SQL 错、也不是 bug 文案错，是**同源纪律在统计展示面被绕过**。

---

## 4. 整体方案

| 层 | 方案 |
|---|---|
| 领域 | 引入单一「统计基准集」＝ `visibleUnits` 的上游过滤链；剧集条 count、工具行 `data-total` 文案分母、空态 n 都从它派生，不再各读 `units` |
| 契约 | `tg-filter.contract.json` 增 `countSource` / `emptyStateReason` 字段，声明读数来源集合与空态原因枚举（`filtered_empty` / `all_registered` / `all_present` / `no_hits`） |
| 判据 | 新增 `verify_tg_filter_count_source.cjs`（静态 + teeth）与 `verify_tg_filter_count_source_live.cjs`（真 DOM），先证红再改代码 |
| 文档 | `feature-tg.md` §5.4 补「三处读数同源」判据；本评审档拍板后转 `decided` |
| 验证 | 跑相关旧判据回归 + `npm run build` + `check-docs.py` + `check-fcs.py` + `check-multi-review.py`；提交并回填 BUG-1391 |

---

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **R1-A（推荐）** | 统计基准集＝过滤后 `visibleUnits` 的上游链；剧集条 count 随 chip / 无媒体开关收敛，工具行分母＝ `visibleUnits.length`，空态按真实原因分支 | 一次根治同源；剧集条 count 会随开关变化，用户能看懂「当前筛选下几集」；不动 SQL、不动底栏 |
| R1-B | 只改空态文案，剧集条与工具行分母保留 `units.length` | 改动最小，但剧集条仍承诺 2 条点进去 0 条，用户主诉未解，判据假绿继续 |
| R1-C | 统计基准集改回 `units`，同时把 D3-A 的 `hasIngestableMedia` 过滤撤回 | 计数恢复一致但纯媒体过滤回退，撞 D3-A 定稿，属功能回退，不推荐 |

**推荐 R1-A**：用户主诉是「点进去没数据＋统计还在」，只有基准集统一到可见链才能同时消掉三处矛盾；R1-B 没解主诉，R1-C 回退已定稿的 D3-A。

---

## 6. 证据

- 截图文字：规则「红尘之殇」`15 条`；工具行 `0 / 15 条`；空态「15 条命中都已有字节，无需再下载」；`S1E3(2)` 选中。
- release TG 规则 485：`groups=15 / videoGroups=13 / noVideoGroups=2 / allDownloadedGroups=2`。
- 代码：`TgFilterPanel.tsx:769-787 / 817-835 / 1859-1892`。
- 判据缺口：`verify_bug1194_keyword_chips.cjs` R3。
