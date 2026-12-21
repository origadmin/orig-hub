---
status: decided
topic: tg
module: shell
date: 2026-12-21
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-21 自行定案 R2-A（R2-B 推翻 BUG-1387 定稿、R2-C 放着确凿回归不修；唯一可证回退是排序）
decided-at: 2026-12-21
landed-in: tauri-shell/src/domains/tg/filterCounts.ts；tauri-shell/verify/verify_tg_filter_count_source.cjs；docs/design/specs/feature-tg.md；docs/standards/feature-contract/examples/tg-filter.contract.json
scope: TG 命中工作台三行几何与剧集槽排序复报；只覆盖本轮 BUG-1391 引入的排序回退，不含三行 h-10 布局（BUG-1387 已定稿且未回退）
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、scripts/check-fcs.py
ref: docs/design/specs/feature-tg.md §9.13/§5.4；docs/design/decisions/tg-filter-count-source-assessment-2026-12-22.md；git-bug BUG-1387 `f1f7242`、BUG-1391 `68365a2`
created: 2026-12-21
---

# TG 工作台「3 行高度、2 行宽度回退」复报评审（2026-12-21）

> 用户原话：「3行高度,2行宽度都出现回退,问题了.」并附截图。
>
> 截图事实：TG 命中工作台规则「为母则xz」（152 条），三行结构完整——第一行标题栏（返回内容 / 关键词 chip / 输入即搜索 / 缺失 / 已入库），第二行剧集条 `剧集 S1E1(1) S1E10(6) S1E11(1) S1E12(2) S1E13(10) S1E14(10) S1E15(8) S1E9(1)` + 横向滚动，第三行工具行（探测当前筛选 / 显示无媒体命中 / 跳过命中水印的集 / `39 条`）。
>
> 本轮命中 `multi-review.md` T1（BUG-1387 三行几何二次 NG 复报）与 T3（判据假绿：上一轮统计判据全绿却漏掉排序回退）。三视角独立评审。**本档只交付评审与裁定，判据先行证红后才动产品代码。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T1 二次 NG 复报 + T3 判据假绿 |
| 用户原话 | 「3行高度,2行宽度都出现回退,问题了」 |
| 截图对象 | TG 命中工作台三行（标题栏 / 剧集条 / 工具行），规则「为母则xz」 |
| 本轮口径 | 从「三行几何与剧集槽顺序的真实派生链」重评，不从「按钮/文案」补丁出发 |
| 取证基线 | `TgFilterPanel.tsx:1683/1764/1819`（三行容器 h-10）、`:1764-1768`（剧集条 overflow-x-auto）、`filterCounts.ts:87-89`（排序）、`verify_bug1360_toolbar_density.cjs`、`verify_bug1387_tg_panel_capacity.cjs`、`verify_tg_filter_count_source.cjs`、release 新 bin 截图 |
| 查重结论 | 复报 BUG-1387（三行几何 `f1f7242`）；本轮 BUG-1391（`68365a2`）引入的排序回退为新增事实，追加而非另开号 |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（先分清「几何回退」与「顺序回退」）

- 三行几何：三行容器 `TgFilterPanel.tsx:1683/1764/1819` 全部 `h-10`（40px），剧集条内层 `overflow-x-auto overflow-y-hidden`（`:1765`）。真栈实测 header/bar/tools 高度 40/40/40，宽度同 960px，剧集条无纵向滚动箭头。CSS 文件 `git diff 645f4cb3..HEAD -- tauri-shell/src/**/*.css` 为空——**三行高度与宽度口径本轮未发生任何改动**。
- 剧集槽顺序：截图 `S1E1 S1E10 S1E11 S1E12 S1E13 S1E14 S1E15 S1E9` 是字符串字典序。上一版 `episodeBarEntries` 用 `a.season - b.season || a.n - b.n` 按数值序；本轮 BUG-1391 把计数派生搬到 `filterCounts.ts`，`:89` 用 `a.key.localeCompare(b.key)`，key 形如 `1:1`/`1:10`/`1:2` ⇒ `1:10 < 1:2`、`1:9` 最后。**这与截图逐字一致，是本轮确凿引入的回归。**
- 用户说的「2 行宽度」在仓内没有同名词义；截图第二行右侧确有横向滚动条，但 BUG-1387 定稿明确「第二行只有横向滚动、无纵向箭头」，故横向滚动不是回退。可核实的宽度事实只有：三行同宽 960px、剧集槽按错误顺序排列导致用户观感「乱/回退」。

### 2.2 V2 规则 / 契约视角（规格写了数值序，判据没守住）

- `feature-tg.md:427` 定季维度 `S<n>E<m>(count)`，`:392` 定聚合键按季/集解析——都隐含 `season/n` 数值序；`episodeSlotKey` 上游 `.sort((a,b)=>a.season-b.season||a.n-b.n)` 是唯一真源。
- 本轮 `filterCounts.ts` 新建时把排序换成 `localeCompare`，没有契约约束，也没有判据守——FCL `tg-filter.contract.json` 的 D5 只声明 `episodeCounts` 字段，未声明其顺序口径。
- BUG-1387 的三行几何判据（`verify_bug1360`/`verify_bug1387_tg_panel_capacity`）全绿，但它们不测剧集槽顺序；BUG-1391 的统计判据测了 count 来源，也没测顺序——两条判据各自守一段，中间「顺序」无人守，正是判据假绿。

### 2.3 V3 验收判据视角（判据没测用户读的那串顺序）

- 现有统计判据只断言 `episodeCounts` 各槽 count 与 `data-visible/total` 一致性，未断言 `episodeCounts` 的**输出顺序**。
- 真 DOM 判据 `verify_tg_filter_count_source_live.cjs` 用「红尘之殇」夹具，该规则无剧集槽，：`slots=2` 且顺序恰好不出错，漏检。
- 修复判据必须：① L1 纯函数喂 `1:1,1:2,1:9,1:10..1:15`，断言输出 `1:2` 在 `1:10` 前；② 反向牙齿把排序改回 `localeCompare` 必 FAIL + exit 1；③ 三行几何判据继续全绿作为回归基线。

---

## 3. 根因归一

三视角共识的唯一根因：**本轮 BUG-1391 把剧集条计数派生从组件搬到 `filterCounts.ts` 时，把唯一的 `season/n` 数值序换成了字符串 `localeCompare`，且统计判据只测 count 一致性、不测输出顺序，三行几何判据又只测高度/滚动——顺序这条派生链无人守，于是 `S1E10` 排到 `S1E2` 前，用户观感为「三行布局回退」。** 三行 h-10 几何本身没有回退。

---

## 4. 整体方案

| 层 | 方案 |
|---|---|
| 领域 | `filterCounts.ts` 的 `episodeCounts` 排序改回按 `season:episode` 两段数值比较，与 `episodeSlotKey` 上游同序 |
| 契约 | `tg-filter.contract.json` D5 补 `episodeCounts` 顺序口径断言（数值序，非字典序） |
| 判据 | `verify_tg_filter_count_source.cjs` 加 L1 排序断言 + teeth 反向变异；先证红再改代码（已完成） |
| 文档 | `feature-tg.md` §9.13 补「剧集槽按数值序」判据；本档拍板后转 decided |
| 验证 | 跑统计判据 + 三行几何判据 + 构建 + 门禁；提交并回填 BUG-1387 / BUG-1391 |

---

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **R2-A（推荐）** | 确认唯一回退是剧集槽排序，按数值序修复；三行 h-10 几何不动，作为回归基线继续全绿 | 修复确凿回归；不动已定稿布局；判据牙齿锁住顺序 |
| R2-B | 同时把三行高度/宽度改成用户截图中「看起来」的样式（第一行加高、剧集条加宽） | 违反 BUG-1387 定稿三行统一 h-10 与横向滚动口径，属功能回退，不推荐 |
| R2-C | 只出说明、不改代码，等用户补充「2 行宽度」具体所指 | 排序回归仍在，用户主诉未解，不推荐 |

**推荐 R2-A**：截图里唯一能被证据坐实的回退是剧集槽字符串序；三行几何实测 40/40/40 且 CSS 未动，无回退。R2-B 会推翻定稿，R2-C 放着确凿回归不修。

---

## 6. 证据

- 截图顺序：`S1E1(1) S1E10(6) S1E11(1) S1E12(2) S1E13(10) S1E14(10) S1E15(8) S1E9(1)`。
- 判据证红：`FAIL L1 剧集槽必须按数值序…实为 1:1,1:10,1:11,1:12,1:13,1:14,1:15,1:2,1:9`（与截图逐字一致）。
- 三行几何：真栈 header/bar/tools 均 40px、同宽 960px；`git diff 645f4cb3..HEAD -- *.css` 为空。
- 判据基线：`verify_bug1360` 9/9、`verify_bug1387_tg_panel_capacity` 10/10、`verify_bug1388` 7/7、`verify_bug1368` 11/11。
