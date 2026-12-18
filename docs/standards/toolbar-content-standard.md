---
status: decided
topic: ux
module: shell
date: 2026-11-23
decided-by: 用户 2026-11-23 裁定（用户输入原文见 §0）；2026-12-18 复报推动 V1/V2 落地
decided-at: 2026-12-18
landed-in: 产品 UI（ContextBar/PluginPage/TemplateRenderer 标题归位，BUG-1135；TG 可变按钮下沉 TgDomainActions，BUG-1387）+ 标准 §3 L4/§8 + check_toolbar_content.py T6 + verify_bug1387_tg_workbench_layout.py/cjs
superseded-by: —
scope: 标题栏（工具栏）与次级工具栏的内容分级——哪一类控件只能放哪一层
enforced-by: scripts/check_toolbar_content.py（静态门禁，含反向证伪）+ 验收几何断言
ref: standards/ui-regions.md §1；standards/page-structure-standard.md §1；standards/context-actions.md §2；standards/tabs.md §1
---

# 工具栏内容分级标准（工具栏 / 次级工具栏）

## 0. 一句话与立项原因

**工具栏只放「标题 + 输入框 + 固定按钮」；功能按钮、可变按钮一律放次级工具栏。**

用户 2026-11-23 裁定原文：

> 还有工具栏内容违规。工具栏：标题，输入框，固定按钮。次级工具栏，功能按钮，可变按钮。
> 强制规则规范，标准出文档，禁止违反。目前大量乱写乱做，乱改，违反的情况存在。

同一轮两张截图定位到的违规（代码归属已逐项取证，见 §4）：

- Telegram 页工具栏里挂了「监控频道」（开合态）、「收集规则历史」（动态计数徽标）——两者都是**可变按钮**，按本规则必须在次级工具栏。
- 对照：格式转换页做对了——工具栏只有「格式转换」标题 + 「刷新」固定按钮；「选择片源去转换」「清空已完成」「自动:硬件×2/软件×1」「设置」四项都在次级工具栏（动作行）。
- 2026-12-18 用户复报（BUG-1387）：这两枚按钮在 1000+ 历史时继续膨胀，已挤到截图中的搜索框与刷新按钮；计数徽标必须封顶 `999+`，精确值留在 `data-exact` / `title`。V1/V2 不再作为存量豁免。

**这不是"再补一条约定"**：现有四份标准（区域术语 / 页面四件套 / 域动作归属 / Tab）没有一份回答「一个按钮按功能还是可变分类后归哪一层」，所以每一次新增都靠上一个人的写法决定——这就是用户说的"乱写乱做乱改"的机制性来源（§5）。

## 1. 术语（先定名，避免撞名）

| 术语 | 代码标识 / testid | 定义 | 不得混称 |
|---|---|---|---|
| **工具栏** | `context-bar-header`（`MainLayout.tsx:495`）+ `ContextBar` | 页面级头部横条。本标准的规范对象 | 不是窗口壳的「顶栏」（TitleBar），见 `ui-regions.md §1` |
| **次级工具栏** | `*-actions-row`（如 `transcode-actions-row`）/ `PageTemplate` 的 `toolbar` 槽 | 主内容区顶部的页面级动作行，紧邻工具栏下方 | **不是「次栏」**（SecondaryColumn，TgPanel 左列选择区）。两者都带"次"字但完全不同物 |
| **标题** | `page-title` | 回答"这是哪一屏"，每屏恰好 1 个，**且必须位于工具栏**（`context-bar-header` 子树内）；插件页无豁免（BUG-1135） | 不是内容区页壳标题；内容区不得再出 `page-title` / `plugin-page-title` |
| **输入框** | `page-filter` / 全局搜索框 | 过滤或检索输入，工具栏中槽 | — |
| **固定按钮** | 见 §2 | 行为恒定、无状态开合、无计数的按钮 | — |
| **功能按钮** | 见 §2 | 触发一次明确动作的按钮 | — |
| **可变按钮** | 见 §2 | 自身携带状态/读数/计数的按钮 | — |

> **撞名裁定**：本仓 `ui-regions.md §1` 已把「次栏」定为 TgPanel 左列选择区。用户本轮所说「次级工具栏」是页面顶部动作行（截图第二红框），与「次栏」无关。报障与写代码一律用本表 canonical 名；把动作行叫成"次栏"即错误定位。

## 2. 分类判据（一个控件归哪一类，只看这三问）

按顺序问，第一问命中即定类：

| 类 | 判据（可核） | 实例 |
|---|---|---|
| **固定按钮** | 点击行为恒定；不携带开合态、选中态、计数或读数；作用于全局或本页但状态不随内容变 | `global-refresh`（刷新）、`series-back`（返回） |
| **功能按钮** | 触发一次有明确宾语的动作；自身不显示状态/计数；点完不改变自己的形状 | `transcode-pick-source`、`transcode-clear-finished`、`transcode-settings-open`、`media-import`（导入目录） |
| **可变按钮** | 按钮自身显示状态、计数、读数或开合态；点击往往是切换而非一次性动作 | `tg-monitor-menu`（开合 + `text-accent`）、`tg-history-menu`（`tg-history-count` 徽标）、`transcode-concurrency`（`data-mode=auto` 读数）、`series-multi-play`（切换态） |

**判定红线**：一个按钮带 `aria-expanded` / 动态计数徽标 / `data-mode` / 选中高亮，就是可变按钮，不因为它"看起来像刷新"就算固定。

## 3. 层级白名单（强制，禁止违反）

| 层 | 只允许 | 明确禁止 |
|---|---|---|
| **工具栏**（`context-bar-header`） | ① 标题（`page-title`）<br>② 输入框（全局搜索 / `page-filter`）<br>③ 固定按钮（`global-refresh`、`series-back`） | ✗ 功能按钮 ✗ 可变按钮 ✗ 计数徽标 ✗ 读数 ✗ 状态点 |
| **次级工具栏**（`*-actions-row`） | ① 功能按钮（含唯一 `primary` 主操作）<br>② 可变按钮 / 读数 | ✗ 标题（`page-title`）✗ 搜索输入框（输入归工具栏中槽） |

三条推导律：

- **L1 上不下沉**：工具栏的输入框只有"全局搜索 / 本页过滤"一种，次级工具栏不复制第二个输入框（同一属性只输出一次，`page-structure-standard.md P3`）。
- **L2 下不越位**：功能/可变按钮一旦出现在工具栏即为违规，不因"这是本域私有动作"而豁免——归属（哪个域）由 `context-actions.md` 管，层级（哪一层）由本标准管，两件事。
- **L3 受体不决定层级**：过去用"受体是谁"决定放工具栏还是动作行是错的（受体决定的是"属于哪个域"，见 `context-actions.md A1`）；层级只由 §2 的按钮分类决定。
- **L4 标题唯一落位、插件无豁免（BUG-1135）**：标题 `page-title` 只能由工具栏的 `ContextBar > ViewTitle` 渲染一处。**插件视图 `plugin:<id>` 同样在工具栏出标题**（文案取 `pluginNav` 的注册表 label，与侧栏同源）；`PageTemplate title=` 与 `TemplateRenderer` 的 `plugin-page-title` 一律为违规，不得再以「插件域标题归插件页」为由把标题画进内容区。历史上的「插件模板页另计」判据（含门禁 T3 与验收 S6/S7 只数数量不验层级）已作废。
- **L5 工具栏输入框高度 = 32px（`h-8`），与 `style.md` §3 的 `sm` 按钮同源（BUG-1189）**：`ClearableInput` 的**容器**与插件列表搜索框一并锁 `h-8`；禁止某个域写 `h-7` / 36px 造成同排控件高低不齐。这条只约束高度 token，宽度与 adornment 仍按各域语义自定。
- **L6 TG 筛选工作台紧凑行（BUG-1360 / M39，2026-12-17；BUG-1387，2026-12-18 覆盖）**：三行统一 `h-10`（40px）——M39 的「各行不同紧凑高度」已被用户判为行高不一致；交互仍用 `.tg-compact-hit::after` 透明伪元素扩到 ≥36px，但在 `tg-workbench-row` 作用域内收紧为 `inset: -8px -3px`，避免伪元素越过 40px 行、在 `overflow-x-auto` 的剧集条上生成纵向滚动箭头。判据 `verify_bug1387_tg_workbench_layout.py` G2 + `verify_bug1360_toolbar_density.cjs` G1–G5。

## 4. 存量违规清单（从代码取证，非推测）

| # | 违规控件 | 所在层 | 分类 | 代码位置 | 状态 |
|---|---|---|---|---|---|
| V1 | `tg-monitor-menu`（监控频道） | 工具栏 | 可变（开合 + `text-accent`） | `ContextBar.tsx`（旧） → `TgDomainActions.tsx` | 已修（BUG-1387，下沉 `tg-actions-row`） |
| V2 | `tg-history-menu`（收集规则历史） | 工具栏 | 可变（`tg-history-count` 徽标） | `ContextBar.tsx`（旧） → `TgDomainActions.tsx` | 已修（BUG-1387，下沉 + 计数封顶 `999+`） |
| V3 | 下载域 `ContextBarActions`（新建/暂停/开始/清空） | 工具栏 | 功能 | `ContextBar.tsx:367-374` | 待拍板 |
| V4 | 媒体库域 `ContextBarSeriesActions`（导入目录/新建剧集/导出/标签管理/去重） | 工具栏 | 功能 | `ContextBar.tsx:391-393` | 待拍板 |
| V5 | 插件页 `actions[]` 直接渲染进卡片/表格，无次级工具栏层 | 页面壳 | 功能/可变无分层 | `TemplateRenderer.tsx:308-414` | 待拍板（属插件共通化，见关联计划档） |
| V6 | 插件页标题落在内容区（`PageTemplate title` + `TemplateRenderer` 双标题），工具栏左槽空白 | 标题→内容区 | 标题越层 | `ContextBar.tsx:253` / `PluginPage.tsx:73` / `TemplateRenderer.tsx:311` | 已修（BUG-1135，标题归位工具栏；同一批修掉门禁 T3「插件模板页另计」与验收只数不验层级） |

> V6 说明：这是用户 2026-11-23 两张对照截图（图一格式转换页合规 / 图二在线流入库页违规）直接暴露的违规。根因不是"没有规范"，而是 §3 白名单写对了、却被历史裁定（BUG-848 §3.4「插件标题归插件页」）、门禁 T3 豁免、验收 S6/S7 只数数量三重架空。修复同时改代码、标准、门禁、验收四处，不留豁免口子。

> V3/V4 说明：`context-actions.md §2` 当前把这些动作**规定**在顶栏，与本标准 L2 正面冲突。冲突不是"两个都对"，是旧标准在某些按钮上把"域归属"错当成了"层级"。修正需要同时改 `context-actions.md §2` 与代码，并推翻对应历史 BUG 裁定，因此列入待拍板项（§6 G5），本轮不擅自改产品代码。

## 5. 原因（为什么会"大量乱写乱做乱改"）

| # | 根因 | 证据 |
|---|---|---|
| R1 | **标准碎片化**：四份标准各管一段，没有一份定义"按钮分类 → 层级" | `ui-regions.md §1` 只定义区域本体；`page-structure-standard.md §1` 只定义四件套形状（标题/主操作/次级信息/过滤，其中"次级信息"还被定义为读数而非按钮）；`context-actions.md §2` 只定义域→动作；`tabs.md §1` 只定义 Tab 行 |
| R2 | **无唯一组件承载**：不存在 `SecondaryToolbar` 组件或 testid，各页自造动作行 | 全仓搜 `SecondaryToolbar/secondary-toolbar/sub-toolbar` 零命中；`transcode-actions-row`（`TranscodePanel.tsx:434`）、`series-actions-row` 各写一份 |
| R3 | **历史裁定只回答"左还是右"**：BUG-507/708/866 把监控/历史入口裁定在"域内右上角"，从未问过"这类按钮该在哪一层"，于是可变按钮被固化进工具栏 | `ContextBar.tsx:34-43,147-159` 大段注释记录该裁定过程 |
| R4 | **验收只验存在与几何，不验层级归属** | `verify_transcode_toolbars.cjs T1-T7` 验 DOM 顺序/高度/控件缺席，没有任何一条断言"工具栏内无功能/可变按钮" |
| R5 | **插件模板根本没有工具栏概念** | `TemplateRenderer.tsx:308-414` 只有 title + 布局 + actions，actions 直接进卡片/表格；三个已实现插件（stream-ingest/tg-ref/cdn-accel）无 `toolbar` 字段 |

## 6. 如何禁止（机制，不是口号）

| # | 机制 | 交付形态 | 状态 |
|---|---|---|---|
| G1 | 本标准确立唯一分类判据 + 层级白名单（§2/§3），以 `status: decided` 固化 | 本文件 | 本轮落地 |
| G2 | 静态门禁 `scripts/check_toolbar_content.py`：扫描标题栏组件内是否出现功能/可变按钮 testid、动作行是否缺席、插件模板是否声明工具栏；存量用 baseline 豁免、新增即判红；带 `--self-test` 反向证伪 | 脚本 | 本轮落地 |
| G3 | 新增唯一原语 `<SecondaryToolbar>` + `data-testid="secondary-toolbar"`，各页动作行改用它，禁止再自造 `*-actions-row` | 产品代码 | 待拍板（用户要求"先出计划再实现"） |
| G4 | 变更流程：`ui-entries.md` 登记项增加"按钮分类"列；新增按钮先分类再选层，未分类不得写代码（P9 同律） | 登记表 + 流程 | 待拍板 |
| G5 | 存量 V1–V5 逐项修：需同步改 `context-actions.md §2`、推翻 BUG-507/708/866 相关裁定、重建 release | 产品代码 + git-bug | V1/V2 已修（BUG-1387），V3–V5 仍待拍板 |

**门禁牙齿**：G2 的 `--self-test` 用四种变异验证——①把固定按钮换成可变按钮、②删掉动作行、③在次级工具栏加输入框、④插件页声明工具栏——四种都必须判红，少一种即门禁自身失效。

## 7. 变更流程

1. 新增/移动任何按钮：先用 §2 判据分类（固定/功能/可变），再查 §3 白名单选层，最后改代码。分类答不出 = 不许写。
2. 标准与代码冲突：以本标准 §3 为准；要改标准先改本文件并升 `decided-at`，再改代码。
3. 域归属问题查 `context-actions.md §2`，不在本标准重复裁定。

## 8. 反向证伪（验收判据）

1. 标题栏内 `data-testid` 命中功能/可变按钮清单 → FAIL（G2 静态）。
2. 任一有功能按钮的页面找不到次级工具栏容器 → FAIL。
3. 同一 `page-title` 出现 2 次（工具栏 + 动作行各一个）→ FAIL。
4. `aria-expanded` / 动态徽标 / `data-mode` 出现在工具栏容器子树 → FAIL。
5. 插件页 actions 仍直接渲染进卡片、无工具栏分层 → FAIL（V5）。
6. （BUG-1135）插件视图工具栏无 `page-title`，或内容区出现 `page-title` / `plugin-page-title` → FAIL。判据必须能杀红「把标题塞回 `PageTemplate title` / `TemplateRenderer`」的回退，且验收须断言标题元素位于 `context-bar-header` 子树内（只数数量不算）。

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 2026-11-26：顶部输入框高度以 TG 页 32px 为准，其他域的 28px 属于偏小；工具栏输入框与 `sm` 按钮共用 `h-8` 单一 token | §3 L5；`FilesGlobalSearch.tsx` 容器改 `h-8`；`verify_bug860_search_frame.cjs` 增高度验牙 | 用户「TG插件的框大小好像和其他不一样. 其他的好像偏小,TG的更契合按钮大小. 检查并批量修复下」 |
| `M2` | 2026-12-18：V1/V2 落地为 `TgDomainActions`（`tg-actions-row`），计数封顶 `999+`；同时 TG 筛选三行统一 `h-10`、伪命中区在作用域内收为 `-8px` | BUG-1387；`ContextBar.tsx` / `TgDomainActions.tsx` / `TgFilterPanel.tsx` / `styles.css`；§3 L6、§4 V1/V2 | 用户「监控和收集2个按钮的设计和展示有问题,没有考虑1000+情况」「1行高度和2,3不一致…2行出现了上下按钮」 |

## 关联

- `docs/design/specs/feature-plugins.md` §11（插件反推基线）：V5 的修复路径
- BUG-507 / BUG-708 / BUG-866：V1/V2 的历史裁定来源，需在本标准拍板后同步推翻
- `scripts/check_toolbar_content.py`：G2 门禁实现
