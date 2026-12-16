---
status: active
scope: tauri-shell（缓存入库弹窗；§0 的页面三件套模板适用于所有页面）
date: 2026-11-11
enforced-by: `tauri-shell/src/components/TgPanel.tsx` FilterCacheDialog + `docs/standards/ui-entries.md` 入口表 + 验收脚本几何断言
---

# 缓存入库弹窗页面标准（原型 / 设计标准 / 实现标准）

> 立项原因（用户 2026-11-11）：「问题很乱梳理下. 处理也很乱. 每个页面应该有原型,设计标准,
> 实现标准. 布局的每一个组件都应该有标准,参考,px级别位置定义. 感觉当前缺少这样一个
> 可直接观看的页面文档.」
>
> 取证结论：本弹窗此前**只有入口清单**（`ui-entries.md:34-46,146-171,399-401` 回答
> 「这个入口是什么 / 放哪里」），没有页面级原型、设计标准、实现标准与 px 级布局定义。
> 已有的 `docs/prototypes/tg-album-layout.html` 是**相册气泡**布局原型，不是本弹窗；
> `page-structure-standard.md` 管页头四件套，`dialog.md` 管关闭契约，均不覆盖弹窗内部布局。
> 缺判据的后果是同轮同时出现三种独立违反（常驻整句说明 / Unicode 字形图标 / 季集布局与推断错乱）。

## 0. 页面三件套模板（适用于所有页面，新增或重排页面前必须先落位）

| 件套 | 内容 | 判据 |
| --- | --- | --- |
| **原型** | 区块顺序 + 每块形状的可直接观看框图 | 框图里每个区块都能在代码中找到唯一容器 testid |
| **设计标准** | 信息层级、允许的信息形式、每行承载什么 | 每条规则都能回答「违反长什么样」 |
| **实现标准** | 每个组件的 testid / 尺寸 / 间距 / 字号 / 图标 px / 代码落点 | 一行一组件，px 级数值，可写进几何断言 |

**P0 先文档后代码。** 没有三件套的页面不得做布局改动；补完三件套后，实现改动必须逐行对得上
§3 的实现标准表，验收断言必须来自该表（不是来自「改完再看一眼」）。

---

## 1. 原型（可直接观看 · 缓存入库弹窗）

```
┌──────────────────────────────────────────────────────────────┐ 768px max-w-3xl
│ header  shrink-0  ·  p-4 = 16px                             │
│  缓存入库                                    [ ? ]  ← 带圈说明 │ 14px 标题
│  本批 6 条 · 频道名 · 组 42                                  │ 12px 内容
│  ┌────────────────────────────────────────────────────────┐  │
│  │ 筛选已有剧集，或输入新标题                            │  │ h-8 = 32px
│  └────────────────────────────────────────────────────────┘  │
├──────────────────────────────────────────────────────────────┤ body 唯一滚动区
│ 拆分（多选）    [我的剧集][EP3][第二季]     ↗ 选中即标题 A B │ 一行 · 28px
│ 已有剧集（单选列表）                                        │ 可变高度列表
│ ┌── 归属与编排 ──────────────────────────────────── [ ? ] ┐ │ 区块标题 + 说明
│ │ 季  [当前最末季] [新建下一季] [自定义]      季 1        │ │ ← 季：一行
│ │ 集  [自动推断 ▾]  推断依据：标题 EP3 / 顺序     集 3    │ │ ← 集：一行
│ │  ── 展开态（不算上面两行）────────────────────────────  │ │
│ │  集号覆盖  起始号 [  3  ]  手动逐行编辑                  │ │
│ └──────────────────────────────────────────────────────────┘ │
│ ┌── 顺序（只列视频）────────────────────────────── [ ? ] ┐  │
│ │ 1  ▢ 标题…                    EP3  [↑] [↓]             │  │ 行高 32px
│ │ 2  ▢ 标题…                    EP4  [↑] [↓]             │  │
│ └──────────────────────────────────────────────────────────┘ │
├──────────────────────────────────────────────────────────────┤ footer 恒定可达
│ 目标：《X》                         [ 取消 ] [ 缓存入库 ]  │
└──────────────────────────────────────────────────────────────┘
```

**原型三条硬约束**：

1. **三段式**（BUG-900）：`header` 固定 / `body` 唯一滚动 / `footer` 恒定可达。
2. **季一行、集一行**，两行各自独立、互不嵌套；下方展开的手动覆盖区不计入这两行。
3. 每个区块右端只允许一颗**带圈 ?**（说明入口），正文里没有整句说明。

---

## 2. 设计标准

### D1 一个区块只允许三种信息形式（用户 2026-11-11 定稿）

| 形式 | 定义 | 例子 |
| --- | --- | --- |
| ① **标题** | 区块名，14px，一行 | 「季」「集」「顺序」 |
| ② **内容** | 数据或控件，不是解释句 | 单选组、`季 1` 读数、`EP3` 徽标、调序按钮 |
| ③ **带圈 ? 说明** | 点击 / popover 展开的帮助，无边框圆形 | 规则解释、推断依据、图片挂图规则 |

**第三种形式不存在**：常驻正文的解释性整句（「将编号 6 条视频…」「顺序（6 条 · 传入顺序 =
集号顺序，可调）」「→ 将落入季 1」「追加：N 条视频接在…」）一律违规，收进带圈 ? 或改写为
结构化读数（② 内容）。依据：`docs/standards/buttons.md` §3、`BUG-531`、
`BUG-552`。

### D2 季 / 集各自占一行

- 季行 = 标签 + 三选 + 季号读数；集行 = 标签 + 推断结果 + 手动覆盖入口。
- 两行 `top` 不同、`height` 相同；任一行的高度变化不得把另一行挤成第二行。
- 展开态（编号三选、逐行覆盖、起始号）是**第三块**，不算进季/集两行。

### D3 自动推断优先，手动选择是覆盖层

推断信号按可信度降序：标题/文件名集号（`parseEpisodeHint`）→ 传入顺序 → 已有规则；
推断结果必须**逐行可见**（每行的 `EP N` 徽标即推断结果），并在带圈 ? 里给出依据。
手动选择只覆盖推断，不是第一入口。

### D4 季号真源 = 已有季号集合的最大值

`seasonCount` 是「季的计数」，不是「最大季号」。新建季 = `max(existingSeasonNos) + 1`；
`forecast` / 季行读数 / 提交值同源（唯一状态点）。季号不连续或曾自定义时不得用计数推导。

季号集合取自 `getSeries(id).episodes[].season`（选中剧集时拉一次详情）；**集号同理按季取**：
撞位判定与「追加起点」都用目标季内已有最大集号（引擎 `append_episodes_ranged` 的槽位分配就是
`WHERE series_id=?1 AND season=?2`），不得用全剧 `episodeCount`——否则「新建下一季」时 EP1
会被误判成撞位并强行展开手动三选。

### D5 拆分片段多选 = 标题；筛选永远按标题

> 2026-11-11 二次裁定（BUG-926）：「根据标题筛选是最初规则，从来没有变更过需求」，并且
> 「选中了 2 个，这时候标题应该是这 2 个 A+B，带空格」。BUG-912 把筛选真源换成「勾选的
> chip 集合」属于**回退错误**，已撤销。

因果链只有一条，任何一段被替换都会让行为跑偏：

```
勾选片段（多选） → 标题 query = 选中片段 join(' ') → splitTitleTokens(标题) → 命中集
```

- **勾选写标题**：勾 1 个 ⇒ 标题 = 该片段；勾 2 个 ⇒ 标题 = `A B`（空格连接）；
  逐个取消即时重算；全取消 ⇒ 标题回到**打开弹窗时**的值。
- **候选片段不缩水**：候选来自「用户最后一次手写标题」`splitBase`（打开弹窗 = `defaultName`，
  手写即更新），**不是当前标题**。否则勾第 1 个就把自己以外的片段从候选里抹掉，
  「选中 2 个」在物理上做不到（用户截图里做不到的正是这一步）。
- **筛选只由标题派生**：禁止再引入 `pickedTokens` 之类的第二个筛选真源；
  改标题即改命中集，勾选态与标题不一致时**清空勾选**（手写标题 ⇒ 旧勾选不再描述它）。
- **「筛掉」与「没有」分开说**：标题没命中提示「改标题或点拆分片段即可新建」；
  库里一条都没有才提示「输入标题即可新建」。

### D6 组件形态标准（引用既有，不另立口径）

| 项 | 标准 | 出处 |
| --- | --- | --- |
| 图标 | lucide 16px（`h-4 w-4`）或 14px；**禁止 Unicode 字形冒充图标** | `page-structure-standard.md` §4 |
| 图标钮热区 | ≥ 24×24；行内次要动作 ≥ 36×36 | 同上 / `buttons.md` §4 |
| 字号下限 | 12px（11px 不合格） | `page-structure-standard.md` §4 |
| 带圈 ? | `rounded-full` + hover 底、**无 border** | `buttons.md` §3 |
| 浮层关闭 | 遮罩不关闭、Esc 可关、显式关闭控件 | `dialog.md` D1–D3 |

### D7-a 多组标题猜测：清理后的公共标题优先（2026-11-30 M6-3）

> 用户原话：「标题逻辑失效,多个组,每个组包含一个或者多个视频,标题猜测完全无效化.」
> 截图：组行 `EP23 / EP22 / EP21…` + `组内序: EP1`。

- 组标题与批次默认标题统一走 `domains/tg/ingestTitle.ts`，清理实现复用 `lib/titleClean.ts::cleanTitle()`；
  禁止在 `TgFilterPanel` / `TgPanel` 里另写第二套正则。
- 纯集号 caption（如 `EP23`，`cleanTitle().fellBack=true`）**不得**当剧名；组标题回落到筛选词 / 显示名。
- 批次标题优先取用户显式筛选词 `filter.keyword || filter.label`；只有它为空时，才按多组清理标题多数投票。
- 组数、每组条数变化不得改变同一条 caption 的清理结果；集号推断仍由 `buildLandingRows` 负责，本条不改集号。

反向判据与纯函数夹具见 `docs/design/specs/ui-regression-fixes-2026-11-30.md §5`。

### D7 归属唯一入口：冲突不提供第二条通道（2026-11-25 用户裁定，取代同日早版双出口）

> 依据：`docs/rules/interaction-change-gate.md` §1/§2。用户原话：「顶部视频选择框代表内容加入这个剧集……
> 选中代表我要归入，然后我选择仍然新建，谁为主？……不能既要又要」。

固定页脚的主按钮（「新建 / 归入 / 确认重归」）**任何状态下点击都必须产生可见反馈**：
要么发请求，要么给出「为什么不能发 + 下一步点哪里」。禁止用 `disabled` 把冲突态吞掉。

- **顶部「拆分」选择框是唯一归属入口**：选中某剧集 = 归入该剧集；未选中 = 新建。
- 近似同名冲突只给**一条出路**：提示「已存在同名剧集，请在上方选择归入，或修改标题」；
  **禁止**同时渲染「归入它」/「仍然新建」两个相反出口，也禁止 `forceNew` 双通道。
- 冲突态主按钮保持可点；点击给出上述提示且**不发请求**，但不得把用户引向第二条通道。
- 用户改标题或到顶部选择框选定归属后，冲突态自然解除。

反例（已作废，禁止回退）：主按钮 `disabled={dupWarn}` 静默吞点击；以及黄色框双按钮 +
页脚 `tg-filter-cache-dup-hint` 把「仍然新建」做成第二条出口 —— 两者都属于「既要又要」。

---

## 3. 实现标准（px 级布局定义 · 一行一组件）

> 所有数值为 CSS 像素，来自当前 `TgPanel.tsx` 的真实 token；改动必须同步改本表。
>
> **行内小控件盒模型只有一个出口**（BUG-927）：`components/ui/input.tsx` 导出的
> `INLINE_CONTROL_GEOMETRY`（`h-[19px] rounded border px-1.5 py-0 font-mono text-[11px] leading-none tabular-nums`）。
> `EP n` 徽标、季号输入框、行内集号输入框**必须**消费它；高度取显式值是因为同一串
> padding/line-height 下 `<input>` 天然 19px、`<button>` 天然 17px（Blink 对文本输入框的
> 内部行盒另算 2px），不钉死就必然差一头 —— 这正是「季号输入框反复改不对」的根因。

| # | 组件 | testid | 位置 / px | 代码落点 | 验收判据 |
| --- | --- | --- | --- | --- | --- |
| 1 | 弹窗容器 | `tg-filter-cache-dialog` | `max-w-3xl` = 768px；`p-4` = 16px；`max-h-90vh`；`rounded-lg` | `:5278-5281` | 宽度 ≤768，内边距 16 |
| 2 | 固定头 | `tg-filter-cache-header` | `shrink-0`；不含可变高度列表 | `:5284` | 滚动时 `top` 不变 |
| 3 | 区块标题 | — | `text-sm` = 14px / 500 | `:5286-5288` | ≥14px |
| 4 | 本批读数 | `tg-filter-cache-meta` | `mt-1` = 4px；12px；单行 `truncate` | `:5290-5301` | 不换行 |
| 5 | 名称输入 | `tg-filter-cache-name` | `mt-3` = 12px；`h-8` = 32px；12px | `:5315-5330` | 高 32 |
| 6 | 唯一滚动体 | `tg-filter-cache-body` | `mt-2` = 8px；`min-h-0 flex-1 overflow-y-auto` | `:5336` | body 滚动时 footer 可见 |
| 7 | 拆分片段 chips | `tg-filter-cache-tokens` / `-token` / `-token-clear` | 一行 `min-h-7` = 28px；`gap-1.5` = 6px；chip `h-6 px-2`；**12px**（`text-xs`） | `splitBase` → `segments` / chips 渲染块 | 字号 ≥12；`data-picked-count` / `data-segment-count` 与状态同源；**点选写标题**（`A B`），候选片段不因点选而缩水 |
| 8 | 季行 | `tg-filter-cache-season-row`（radio `-season-mode-latest/append/custom`，读数 `-season-target`，说明 `-season-help`） | 高 28px；标签 `w-12` = 48px；radio `h-3.5 w-3.5` = 14px；`gap-x-3` = 12px；季号右对齐 | `:5793-5870` | 单行、`top` 与集行不同；读数 = 已有季号集合最大值 |
| 9 | 集行 | `tg-filter-cache-episode-row`（读数 `-episode-target`，说明 `-episode-help`，模式 `-episode-mode`，入口 `-num-advanced` / `-num-collapse`） | 高 28px；与季行 `mt-1` = 4px | `:5891-5975` | 单行、高度 = 季行；区间宽度 = 顺序区视频条数 |
| 10 | 展开态 | `tg-filter-cache-num-advanced-block`（内含 `-num-append/fromStart/custom`、`-num-start`） | 独立第三块，`mt-1` = 4px | `:5984+` | 不计入季/集两行；展开与否不改变两行的存在 |
| 11 | 顺序区 | `tg-filter-cache-order` | `mt-2` = 8px；`rounded-md`；边框 1px | `:5497-5500` | 只列视频 |
| 12 | 顺序表头 | 顺序区首行 | `px-2 py-1`；12px；`border-b` | `:5525-5533` | 只含标题 + 内容，无整句说明 |
| 13 | 顺序行 | `tg-filter-cache-order-row` | 高 32px；`px-2 py-1`；`gap-2` = 8px | `:5550-5555` | 行高 32 |
| 14 | 序号 | — | `w-5` = 20px；12px 等宽 | `:5556-5558` | 宽 20 |
| 15 | 集号徽标 | `tg-filter-cache-order-ep-{id}` | `INLINE_CONTROL_GEOMETRY` = **19px 高 / 11px 等宽** / `px-1.5`；`inline-flex items-center` 只做居中 | 顺序区每行 | 显示推断结果；与季号输入框**逐像素同盒模型**（±1px） |
| 16 | 上移 / 下移 | — | 钮 `h-7 w-7` = 28×28；`gap-1` = 4px | `:5600-5619` | 热区 ≥24×24 |
| 17 | 上移 / 下移图标 | — | **lucide 16×16**（`h-4 w-4`），`ArrowUp` / `ArrowDown`；**可见笔画高 ≥8px** | 同上 | SVG 16×16、所有 `path` 的**联合 bbox** 换算 ≥8px、无 `▲`/`▼`；Chevron 细笔画（~4px）判红。只量单条 path 会误读（ArrowUp 由竖线 + 箭头两条组成） |
| 18 | 带圈 ? 说明 | `tg-filter-cache-{order,season,episode}-help`（浮层 `-tip`） | `rounded-full`；直径 20px；**无 border**；hover 底；浮层 `position: fixed`、288px 宽、视口内夹取 | `components/ui/help-dot.tsx` | 每区块 ≤1；**点击必须出浮层**（`role="tooltip"`、文本非空、Esc/点外面关闭）；只挂 `title` 的原生悬停判红 |
| 19 | 固定底栏 | `tg-filter-cache-footer` | `shrink-0`；按钮 `h-9` = 36px | `:399-401` 入口表 | 恒定可达 |
| 20 | 冲突态提示 | `tg-filter-cache-dup-hint` | 页脚内、按钮左侧；12px `text-warning`；仅 `dupWarn` 时渲染 | 固定底栏 | 点主按钮零请求时必须可见；主按钮不得 `disabled` |

### 3.1 反向证伪清单（判据必须有牙）

| 变异 | 必须 FAIL 的断言 |
| --- | --- |
| 把 `▲`/`▼` 字形装回 | 图标为 SVG 16×16、正文无 Unicode 箭头 |
| 把任一整句说明装回正文 | 正文不含 `将编号` / `顺序（` / `→ 将落入季` / `接在季` |
| 季行与集行合并成同一行 | 两行 `top` 不同、等高（±2px）且各占一行 |
| 集号撞位改回全剧 `episodeCount` | 空季（EP1）下不得判撞位、不得强制展开 |
| 季号改回 `seasonCount + 1` | 季号不连续夹具下 = `max(seasonNos)+1`（季 {1,3} ⇒ 读数 3 / 新建 4，不是 2 / 3） |
| 逐行集号改回纯行序 `i+1` | 标题含 `EP3` 的行落位号 = 3 |
| 筛选真源改回「勾选集合」 | `filterFromTitle` 判红（`visible` 只由标题拆词驱动） |
| chip 不写标题 / 只写筛选词 | `chipWritesTitle` 判红；勾 2 个时标题必须是 `A B` |
| 候选片段改回「从当前标题拆词」 | `splitBaseSeparate` 判红；勾第 1 个后候选数不得变少 |
| 删掉带圈 ? | 每区块存在 1 颗、点击出浮层 |
| 带圈 ? 改回 `role="note"` + `title` | `isButton` / `hasAriaExpanded` 判红；点击不出浮层 |
| 季号输入框撑回 32px 或缩到 14px | 与 `EP n` 徽标等高（±1px）判红 |
| 主按钮改回 `disabled={dupWarn}` | 冲突态点击必须给可见提示；`disabled` 判红（`verify_bug1176_create_button_response.cjs --teeth`） |

---

## 4. 与既有标准的关系

- `ui-entries.md` 仍是**入口语义**唯一真源（这个入口是什么、受体是谁）；本文是**页面布局与实现**真源。
  两处冲突时：语义归 `ui-entries.md`，几何归本文。
- `page-structure-standard.md` 管页头四件套与节头预算；本文管弹窗内部区块，不重复定义图标 / 字号 / 热区，
  只在 D6 引用。
- `dialog.md` 管关闭契约；本文不改 D1–D7。
- 本文 §0 的模板适用于所有页面；其它页面按模板补齐时，实现标准表随该页面首次布局改动一同落地。

---

## 5. 批量入库编排块（BUG-965，用户 2026-11-16 拍板 A「排序对象切换」）

> 只出现在**批量入库**路径（`FilterCacheDialog` 收到 `ingestGroups` 时）。单条 / 相册路径保持
> §1–§3 现状不动（避免回归 BUG-766/902-B/927）。两层都要能调序，但**两套箭头物理不共存**
> —— 用户原话「上移/下移 X2 如何处理？这块不处理好界面和使用会非常丑陋」。

### 5.1 原型

```
┌── 批量编排 ──────────────────────────────────── [ ? ] ┐
│ 排序对象  [ 组 ]  [ 组内视频 ]        ← 二选一，互斥切换      │
│ ── sortScope=group（组级视图）──────────────────────────── │
│ 1  《剧A》  6条   组内序: EP1 EP2 EP3 EP4 EP5 EP6   [↑][↓] │
│ 2  《剧B》  4条   组内序: EP1 EP2 EP3 EP4            [↑][↓] │
│ ── sortScope=video（组内视频视图，先选目标组）──────────── │
│ 目标组 [ 《剧A》 ▾ ]                                    │
│ 1  ▢ EP01 标题…                                  [↑][↓] │
│ 2  ▢ EP02 标题…                                  [↑][↓] │
└──────────────────────────────────────────────────────────┘
```

### 5.2 设计标准

- **D1（互斥）**：任何时刻只渲染一套箭头。`sortScope=group` 只有组级箭头，`=video` 只有组内视频箭头。
- **D2（组级可预览组内序）**：组级视图每行必须显示该组**当前组内序**（EP 序列），不能只列组名——用户附加验收项。
- **D3（零后端改动）**：组级序 = 提交循环顺序；组内序 = 该组 `messageIds` 传入顺序。二者都在前端排序后写进入队参数，不发新端点。
- **D4（不碰既有门禁）**：组级箭头用独立函数 `moveGroup` / 独立几何 `h-6 w-6` / 独立 testid；不得复用 `moveItem(i,±1)`、`h-7 w-7 items-center justify-center`、`ArrowUp/ArrowDown className="h-4 w-4"` —— 这三类字面串被 `verify_bug914_move_icon_standard.cjs` 钉死为恰好 2/2/1 次。

### 5.3 实现标准

| # | 组件 | testid | 位置 / px | 代码落点 | 验收判据 |
| --- | --- | --- | --- | --- | --- |
| B1 | 批量编排容器 | `tg-batch-order` | `mt-2 rounded-md border` | TgPanel FilterCacheDialog | 仅批量路径渲染 |
| B2 | 排序对象切换 | `tg-batch-sort-scope-group` / `-video` | radio `h-3.5 w-3.5` = 14px | 同上 | 二选一互斥，`data-scope` 同源 |
| B3 | 组行 | `tg-batch-group-row`（+ `data-group-key`） | 高 32px；`px-2 py-1` | 同上 | 行高 32 |
| B4 | 组内序预览 | `tg-batch-group-preview`（行内） | 11px 等宽；只读 EP 序列 | 同上 | 文本 = 该组当前组内序，随组内排序变化 |
| B5 | 组级上移/下移 | `tg-batch-group-move-up-{key}` / `-down-{key}` | 钮 `h-6 w-6` = 24×24；lucide `h-3.5 w-3.5` = 14px | 同上 | 与组内箭头**不同几何**，不同函数 `moveGroup` |
| B6 | 目标组选择 | `tg-batch-video-group-select` | `h-8` = 32px | 同上 | 切换后组内视频列表随之切换 |
| B7 | 组内视频行 | `tg-batch-video-row`（+ `data-message-id`） | 高 32px | 同上 | 只列视频 |
| B8 | 组内上移/下移 | `tg-batch-video-move-up` / `-down`（+ `data-message-id`） | 钮 `h-6 w-6` = 24×24；**复用 IconArrow 但独立几何** | 同上 | 独立函数 `moveGroupVideo`，不触发 verify_bug914 计数 |
| B9 | 提交载荷 | — | `groupOrder` / `groupVideoOrder` | IngestChoice + TgFilterPanel.ingest | 组序 → 提交循环顺序；组内序 → messageIds 顺序 |

### 5.4 反向证伪清单

| 变异 | 必须 FAIL 的断言 |
| --- | --- |
| group 与 video 两套箭头同屏 | 「任何时刻只渲染一套箭头」判红 |
| 组级视图不显示组内序预览 | B4 判红 |
| groupOrder 不写进提交循环 | 组级排序不生效判红 |
| groupVideoOrder 不写进 messageIds | 组内排序不生效判红 |
| 组级箭头复用 `h-7 w-7` / `moveItem(i,±1)` | verify_bug914 既有断言判红 |

---

## 6. 集号识别规则配置（BUG-1192，2026-11-26）

### D6 规则必须可在配置中查看与增补

D3 的「自动推断优先」依赖 `parseEpisodeRange()` 的硬编码正则。用户 2026-11-26 明确要求「识别规则能在配置中展示编辑、修改，不用每次动代码」：

- 设置 → 插件管理提供「缓存入库集号识别」卡片：**内置规则只读展示** + 「启用内置规则」开关 + 自定义规则编辑框（每行一条 JS 正则，捕获组 1 = 起始集，捕获组 2 = 可选结束集）。
- 自定义规则**优先于**内置规则；内置规则关闭时只跑自定义规则。非法正则（编译失败 / 无捕获组 / 组值非 1–9999）不落盘，必须显示错误。
- 规则真源 = `AppSettings.episodePatterns` + `AppSettings.useBuiltinEpisodePatterns`（localStorage 持久化，即时生效）。`parseEpisodeRange(text, rules)` 是唯一消费口；前端所有集号提示、歧义判定、`landingRows` 种子的调用点必须传同一份规则。
- 后端 `media::parse_episode_range` 保留内置语法作为无显式落位路径的兜底；弹窗路径恒传 `explicitNumbering:true`，写库集号以 `landingRows` 为真源，不受后端兜底规则影响。

反向判据：设置页无规则卡片、自定义规则不参与解析、非法正则被静默保存、装回无 `rules` 参数的旧解析器时，对应验收必须 FAIL。

---

## 7. 单一真源纪律（BUG-1219，2026-12-01）

### D7 集号提示只读原文，不读展示标题

组预览（`TgFilterPanel`）与入库弹窗的 `rowSeeds`/`hintSlots` 必须从同一份原文 `caption/fileName` 派生 `hintSource`。`guessIngestTitle()` / `cleanTitle()` 的输出只用于**显示剧名**：`stripEpisodeMarkers()` 会剥掉 `EP16`，拿它再解析必然得到「标题无集号」。批量路径把 `hintSource` 经 `IngestGroupDesc.videos[].hintSource → FeedItem.episodeHintSource` 传进弹窗；单条/相册路径无 `episodeHintSource` 时回落到原始 `caption`。

### D7.1 相册封面 caption 可作为视频的集号提示供体（BUG-1382）

同一 `group_id` 的相册里，EP 号可能只写在 photo 封面的 caption，视频成员只有通用文件名。此时视频自身的 caption/fileName 无提示，组预览却遍历全单元成员能解析出 EP —— 这是 D7 的同一条真源在成员维度裂成两半，必须修。

- 提示源优先级：视频自身 caption/fileName 有 EP 提示时用它；否则取同单元其他成员 caption 中有 EP 提示的原文；仍无提示才回落视频自身原文。
- 多供体分支：多个供体解析出同一集号/区间时合并为同一提示；解析出不同集号属歧义，必须回落视频自身原文，禁止挑第一条静默落号，后续由 `resolveAutoRule()` 按歧义规则处理。
- 派生入口唯一：`domains/tg/ingestEpisodeHint.ts::episodeHintSourceOfUnit()`；批量入库与重归都调用它，禁止各自写「只解析 video」的过滤分支。
- photo 只作提示供体，**photo 不得占据 LandingSeed 行**；`IngestGroupDesc.videos` 仍只含视频，`photos` 仍只用于下载/挂图。
- `landingRows[].episodeNo` 继续是写入真源；本条只修进入 `buildLandingRows()` 之前的提示，不改编号算法，也不把展示标题当提示源。

反向判据：`verify_bug1382_album_ep_hint.cjs --teeth` 把继承分支移除、把消费路径改回「仅视频 caption/fileName」时，对应断言必须 FAIL 且 exit 1。

### D8 生效模式只有一个，自动计算是可见的第一模式（BUG-1288 修订）

`numberingMode` 五选一：`auto` / `append` / `byTitle` / `fromStart` / `custom`。用户 2026-12-07 选 A 落实 11-25 裁定：`auto` 是默认且**可见**的模式，`resolveAutoRule()` 按 `ingest-numbering-auto-evaluation-2026-11-25.md §4.3` 优先级链解析成一条严格规则，弹窗显示「自动计算·<规则名>」。禁止退回四选一 + 隐藏 `inferredNumbering` 的旧口径（BUG-1288 根因）；显式选择后自动规则不再覆盖用户值。

歧义（提示不连续 / 上下文不足 / 判据 7）必须强制展开手动三选并阻断提交，禁止静默落号。`ambiguous` 的 `fromStart` 仅供预览，不进提交通道。目标季已有集号未加载完成时不得用 `epMaxInSeason=0` 静默推断并提交。

反向判据：`verify_bug1219_ingest_numbering.cjs --teeth` 继续守卫单一真源；`verify_bug1288_auto_numbering.cjs` 把四选一、隐藏推断、默认追加、提示与生效规则相反装回时，对应断言必须 FAIL 且 exit 1。

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 集号识别从硬编码改为「内置只读 + 自定义可编辑」，自定义优先、非法不落盘；后端兜底不动 | §6 D6；`AppSettings` / 设置页 / `parseEpisodeRange(text, rules)` | 用户 2026-11-26「第6集 EP6这种无法识别. 这个识别规则能不在配置中展示编辑,修改? 这样不用每次动代码了」 |
| `M2` | 集号提示只读原文、四选一为唯一生效模式、自动推断退为推荐；季号未就绪禁提交 | §7 D7/D8；`verify_bug1219_ingest_numbering.cjs` | 用户 2026-12-01「组内序 EP16 却提示标题无集号、落位 EP18……追加/按标题/从1起和自动本身冲突」 |
| `M3` | 相册封面 caption 可继承为视频 EP 提示；photo 不占 LandingSeed 行 | §7 D7.1；`domains/tg/ingestEpisodeHint.ts`；`verify_bug1382_album_ep_hint.cjs` | 用户 2026-12-16「命名有EP了，为什么没有识别，多集入库从1开始了？」 |
