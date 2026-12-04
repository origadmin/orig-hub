---
status: decided
topic: media-library
module: shell
date: 2026-12-03
decided-by: 用户
decided-at: 2026-12-03
landed-in: —
superseded-by: —（BUG-1264 于 2026-12-04 恢复；BUG-1262 仅禁 TG「修正归属」跨模块，不禁媒体域功能标记本身）
scope: BUG-1254/1271/1272：剧集详情来源行「功能标记入口」——替换写死标脏按钮，只保留原厂/脏/清除三态；自定义标签不在本入口，归条目编辑 / 剧集编辑独立入口；zero 后端新表、zero verdict 语义变更
enforced-by: 规格先行于代码；watermarkVerdict 与 media_tag 正交且不同入口、不同浮层、不同保存动作；功能标记浮层零标签控件；主源与备用源同口径
ref: BUG-1254(0aed19d)；docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md §4.1/§5.3/WM7；docs/design/decisions/watermark-candidate-frontend-assessment-2026-12-02.md §3/§7/WM7
---

# 来源行功能标记入口（WM4 功能设计书）

> **BUG-1264 恢复（2026-12-04）**：2026-12-03 用户说的「功能标记是问题」指它和 TG「修正归属」被混写进同一动作区，不是删除媒体来源域能力。撤回 BUG-1259 对入口的删除；本文件重新成为剧集详情来源行功能标记的规格真源。TG 修正归属仍只在 TG 面板，禁止跨模块挂入来源行。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 剧集详情 · 来源行功能标记入口 |
| 入口组件 | `tauri-shell/src/components/media/SeriesDetail.tsx`（`markSourceWatermark` / `SRC_TID` / 主源与备用源两处来源行） |
| 关联文件 | `tauri-shell/src/components/media/SourceFunctionMarks.tsx`（verdict 三态唯一入口）；`tauri-shell/src/api/media.ts`（`patchMediaItem`；tag 走 `ItemEditDialog` / `SeriesEditPanel` 的 `setItemTags`）；`docs/standards/ui-entries.md`；`docs/audit/module-surfaces.md` |
| 关联 BUG / 决策档 | BUG-1254；BUG-1184（被取代的写死标脏按钮，CLOSED）；上述两份决策档 WM4/WM7 |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `WM4` | 来源行写死「标为第三方脏水印」按钮是功能缺失；「多配置功能标记」复用 `media_tag`，不另建表；`watermarkVerdict` 三态保留做筛选真源，二者正交 | 决策档 §4.1 / 前端评估 §3；本文件 §1/§6 | 2026-12-02「多配置功能标记(√)对应当前的错误(功能缺失)的->标为第三方脏水印 功能」 |
| `WM7` | 范围拍板＝**完整三态 + 自定义 tag**（非只补标原厂）；基座＝现成 `media_tag`；主备同口径；另立 BUG-1254 | 两份决策档 WM7；本文件 §1/§3/§6 | 2026-12-03 用户验收 NG「仍然存在之前提出的多状态标记未实现问题」+ 范围二选一回答「完整多配置功能标记」 |
| `M16` | 文件管理页零需求；BUG-1262 只禁 TG 修正归属跨模块；BUG-1264 恢复来源行功能标记入口，主备同口径三态 + tag | 本文件 §1/§3；`docs/design/specs/feature-media-sources.md`；`docs/standards/ui-entries.md` | 2026-12-03「修正归属/标记完全不在同一模块」；2026-12-04「标记功能完全被破坏失败! 这不是回退,这是项目破坏」 |
| `WM8` | 触发按钮高度必须与同排动作按钮一致：撤销本组件单独的「≥36px」例外，改用同排 `px-1.5 py-0.5 text-[10px]` token；36px 命中区只适用于独立控件 | 本文件 §3/§7；`SourceFunctionMarks.tsx`；`verify_bug1254_wm4_function_marks.cjs` S9 + `--ui` D1/D2；BUG-1271 `d622fe3` | 2026-12-04 04:04 用户截图 +「这么简单的高度问题也搞不定吗?」 |
| `WM9` | **推翻 WM7 的「同入口 + 自定义 tag」范围**：标记（verdict）与标签（tag）没有任何关系，功能标记浮层只保留三态 verdict，零 TagPicker / 零 tag 写入 / 零「应用」按钮；标签编辑只走既有独立入口 `ItemEditDialog` / `SeriesEditPanel` | 本文件 §1/§2/§3/§6/§7；`SourceFunctionMarks.tsx`；`docs/standards/ui-entries.md`；`verify_bug1254_wm4_function_marks.cjs` S3/S10 + 牙齿；BUG-1272 `dbee57b` | 2026-12-04 04:51 用户「标记 和标签 没有任何关系!!! 说了多少遍了,还在往里面怼标签! NG」 |
| `WM10` | **推翻 WM4 的数据层与 WM9 的「只留三态」**：标记是独立功能，**不复用 `media_tag`**。新建 `media_mark` + `media_item_mark` 独立表与端点；浮层恢复「输入 → 列表 → 显示」三段；`watermarkVerdict` 三态保留为**预设标记项**之一；标记与标签零共享 | 本文件 §1/§2/§3/§4.3/§6/§7；`schema.rs`；`media.rs`；`routes.rs`；`SourceFunctionMarks.tsx`；BUG-1274 `e5a652b` | 2026-12-04 16:46 用户「标记自定义呢? 输入->列表->显示,现在列表只有2个」+ 16:48「（复用 media_tag，不另建表）这是错误的. 完全不一样的功能需求」 |
| `WM11` | **撤销 WM10 的「chips 区 + 列表」双显示**（同一批标记渲染两遍，用户称 VVV 双重渲染）；补「删除标记项」（全局，二次确认，与「从本条移除」是两个动作）；误输入（空/超长/重名）必须内联提示；浮层分区标题由「自定义标记」改为「标记」，与「内容源判定」区分，避免两个「标记」互指 | 本文件 §2/§3/§4.3/§7；`SourceFunctionMarks.tsx`；i18n `media.watermark.marks*`；`verify_bug1274_marks_custom.cjs` S3/S3b/S8/T5/T6/T7/R3/R8/R9 | 2026-12-04 用户第四轮 NG「VVV出现了双重渲染显示…添加的标记不能删除的吗? 自定义可能错误输入」 |
| `WM12` | **推翻 §6.2「verdict 与自定义标记正交可共存」**：内置三态（原厂/脏/清除）与自定义标记**互斥**。勾选任一自定义标记 ⇒ verdict 清为 UNKNOWN(0)；点任一 verdict 三态 ⇒ 清空本条所有自定义标记。二者仍用各自真源字段（`watermarkVerdict` / `media_item_mark`），互斥是**写入时的配套动作**，不是合并字段。显示仍需正确反映当前唯一生效的那一类：浮层内列表勾选态 + 浮层关闭时来源行常驻摘要，二者同一时刻只呈现一处 | 本文件 §2/§3/§6.2/§6.4/§7；`SourceFunctionMarks.tsx`；`verify_bug1279_mark_verdict_exclusive.cjs`；BUG-1279 | 2026-12-04 晚 用户「标记还是有问题. 无法正确显示自定义标记,无法和内置排他」+ 选择题确认「内置=原厂/脏/清除三态」 |
| `WM13` | **WM12 NG 修正：互斥不变量必须覆盖存量共存态**。旧「正交可共存」留下 `markIds.length>0 && watermarkVerdict!=UNKNOWN` 的脏数据（实测 item 2066：`v` + 原厂1）。WM12 只在 0→≥1 时清 verdict，用户点已挂的 `V` 走取消分支，徽标继续显示「原厂·优质」。改为：只要最终仍有自定义标记就清 verdict；已挂标记 + 非 UNKNOWN 时点它＝保留标记并清 verdict，不是取消；打开来源行读到冲突态即自愈一次 | 本文件 §6.4/§7；`SourceFunctionMarks.tsx`（`legacyConflict` / `repairedRef` 自愈 effect）；`verify_bug1279_mark_verdict_exclusive.cjs` S8/S9/T6/T7/R6；BUG-1279 NG 评论 | 2026-12-04 21:15 用户「明确选了V 为什么显示的还是 原厂·优质」 |
| `WM14` | **推翻 WM12 的旁路摘要：显示必须是同一固定徽标位的 1:1 替换**。用户 21:46「「原厂·优质」显示在哪? v 替换效果在哪? 1:1 替换! 效果呢?」——`V` 必须出现在原来「原厂·优质」的徽标位置、用同一 testid 与几何；没有自定义标记才回落内置三态徽标。删掉入口按钮旁的 `episode-source-mark-picked-inline` 旁路 | 本文件 §2/§3/§6.4/§7；`FunctionMarkBadge.tsx` + `useItemMarkLabels.ts`；`SeriesDetail.tsx` 主备两处徽标位；判据 R4/R5/R6 改查徽标位；BUG-1279 NG | 2026-12-04 21:46 用户「1:1 替换! 效果呢?」 |

## 1. 模块定位与边界

- **职责**：在剧集详情的来源行就地完成人工标记，包含两类：① 预设三态 `watermarkVerdict`（原厂 1 / 第三方脏 2 / 未标注 0）；② **自定义标记项**（独立 `media_mark`，输入 → 列表 → 显示，WM10）。功能标记入口**不承载媒体库标签**（`media_tag`），但承载标记自己的自定义项。
- **不做什么**：
  - 不做自动检测、不判原厂/第三方（那是 BUG-1230 候选面板，机器只列候选、裁定权在人）。
  - 不改 `title` / `sourceTitle` / `contentType`（`markSourceWatermark` 只写 `watermarkVerdict` 的既有纪律继续有效）。
  - **不挂 `media_tag`、不渲染 `TagPicker`、不写 `setItemTags`**（WM9：标记与标签没有任何关系；用户 NG 原话再次确认）。
  - 不新建标记表、不给 verdict 造第二套持久化字段（`media_tag` + `media_item_tag` 是 tag 唯一真源；`media_item.watermark_verdict` 是判定唯一真源）。
  - 不在文件管理页出现（M16：文件管理零需求）。
- **单一真源**：
  - 预设判定：`MediaItem.watermarkVerdict`（`PATCH /api/media/items/:id`）；徽标 `watermarkVerdictBadge()` 与全域筛选 `GET /api/media/items?watermarkVerdict=` 共用它。
  - **自定义标记（WM10）**：`media_mark`（标记项定义）+ `media_item_mark`（item 挂载），经 `GET/POST/DELETE /api/media/marks` 与 `GET/PUT /api/media/items/:id/marks` 读写。**与 `media_tag` / `media_item_tag` 零共享**。
  - **显示唯一（WM11）**：标记项只在**列表**里出现一次（勾选态 + 计数 + 删除）；已挂数量只以计数文字呈现（`mark-picked-count`），**禁止**再另开 chips 区把同一批标记渲染第二遍。
  - 媒体库标签：`media_tag` / `media_item_tag`，只在条目编辑 `ItemEditDialog` 与剧集编辑 `SeriesEditPanel` 里经 `listTags()` / `createTag()` / `setItemTags()` 读写；功能标记组件不得 import 这些端点。
- **分层归属**：`tauri-shell/src/components/media`（UI）→ `tauri-shell/src/api/media.ts`（端点封装）；不改 engine 表结构。

## 2. 状态显示清单

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | 功能标记入口按钮 | 打开就地标记浮层的唯一入口（主源 + 备用源各一） | 无（纯动作） | 来源行展开态（`primarySourceOpen`）/备用源行常驻 | 按钮始终可点，失败只出错误提示不得静默 |
| 2 | 功能标记徽标（原 verdict 徽标位，WM14） | 同一固定位置的 1:1 替换：有自定义标记显示标记名，否则显示内置判定 | `FunctionMarkBadge`：`useItemMarkLabels()` 或 `watermarkVerdictBadge(cur.watermarkVerdict)` | 徽标位恒在；有自定义标记 ⇒ 只显示标记名；无标记且 `ORIGINAL/DIRTY` ⇒ 显示内置徽标；两者都无 ⇒ 不渲染 | 缺省 0 不显示；绝不显示成「原厂优质」；主备用同一组件同口径 |
| 3 | 三态动作 | 标原厂 / 标脏 / 清除 | `patchMediaItem(id,{watermarkVerdict})` | 浮层展开时 | 写入失败保留旧值并显示原因 |
| 4 | 自定义标记输入框（WM10） | 新建一个标记项并自动勾选 | `POST /api/media/marks` | 浮层展开时 | 重名大小写不敏感幂等；超 64 字禁用提交 |
| 5 | 标记列表（预设 + 自定义，WM10） | 可选标记项全集，多选 | `GET /api/media/marks` + `watermarkVerdict` | 浮层展开时 | 0 计数项照样列出；已挂项显示勾选 |
| 6 | 已挂计数 + 列表勾选（WM11，替代 WM10 的 chips 区） | 已挂数量与逐项勾选态 | `GET /api/media/items/:id/marks` | 计数恒在（0 时空白）；列表恒在 | 同一事实只渲染一处：列表行 `aria-pressed` 即「已挂」 |
| 6b | 删除标记项（WM11） | 从**所有**条目移除该标记项 | `DELETE /api/media/marks/:id` | 列表行尾 `×` → 二次确认 | 与「从本条移除」（勾选切换）语义不同，不得合并 |
| 6c | 误输入提示（WM11） | 空 / 超 64 字 / 重名 三种误用说明 | 无（纯前端拦截） | 点「添加」或回车且不合法 | 重名不新建，直接勾到本条（幂等） |
| 6d | 徽标位 1:1 替换（WM14，替代 WM12 旁路摘要） | 在主/备来源行原 verdict 徽标位显示已挂标记名，位置与 testid 不迁移 | `listMarks()` + `getItemMarks(itemId)` 交集（`useItemMarkLabels`） | `picked.length > 0` 时替换 verdict 徽标；无标记回落内置三态 | 不再有 `episode-source-mark-picked-inline`；同一事实只在徽标位与浮层列表各呈现一次，且不同屏重复 chips |
| 7 | 媒体库标签（本浮层恒不渲染） | `media_tag` 只在 `ItemEditDialog` / `SeriesEditPanel` 出现 | `setItemTags` / `GET /api/media/items/:id/tags` | 功能标记浮层恒不渲染 | WM9 继续有效：标签与标记零共享 |

## 3. 渲染规范

- **容器**：来源行操作区内，替换原 `episode-source-mark-dirty` 单按钮为 `episode-source-function-marks` 按钮；点击展开就地浮层（portal 到 body，非模态，BUG-701；点外面/Esc 关闭），不占据来源行常驻宽度。
- **1:1 替换（WM14，推翻 WM12 旁路摘要）**：来源行信息行的 `episode-source-verdict` / `episode-source-verdict-alt` 徽标位由 `FunctionMarkBadge` 统一渲染；有自定义标记时**就在该位置**显示标记名（多个用 ` · ` 连接），`data-mark-ids` 暴露 id，**不渲染内置 verdict 徽标**；无自定义标记时原样回落 `watermarkVerdictBadge`。位置、testid、几何 token（`shrink-0 rounded px-1.5 py-0.5 text-[10px]`）与内置徽标一致；入口按钮旁不再渲染 `episode-source-mark-picked-inline`。按钮自身文字恒为 `t('media.watermark.functionMarks')`。主备两处都走同一组件，读取共享 `useItemMarkLabels` 缓存，写入由 `notifyItemMarksChanged()` 广播刷新。
- **主备同口径**：备用源用 `altSourceTestId(...)` 生成同名后缀（BUG-687 / BUG-1184）；两处三态与 tag 写入走同一函数，不允许一份写 verdict、另一份写 tag。
- **视觉密度（BUG-1271 修订）**：来源行动作组内的触发按钮必须与同排「在 TG 中查看 / 在浏览器打开 / 切为主版本」等按钮使用**同一尺寸 token**：`rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px]`，不得单独写 `min-h-9`/36px（原「按钮 ≥36px 命中区」条款只适用于独立控件，不适用于同一动作组；保留整行可点作为命中区补偿）。正文 ≥13px、次级 ≥12px；徽标沿用 `watermarkVerdictBadge` 的 `text-[10px]` + emerald/rose token；浮层内三态按钮沿用既有 `min-h-9` 刻度（P8 浮层内独立控件），**但功能标记浮层内不得出现 `TagPicker` 或任何标签控件**（WM9）。同一动作组内出现两种高度即违规，判据须量 `getBoundingClientRect().height` 差 ≤2px。
- **交互**：`aria-expanded` / `aria-controls` 指向浮层；`data-verdict={0|1|2}` 回显当前判定；浮层关闭不改变任何状态（写入只在点三态按钮或「应用」时发生）。
- **浮层结构（WM10）**：三段自上而下——① 预设三态（原厂 / 脏 / 清除）；② 自定义标记输入框（回车即建并勾选）；③ 标记列表（预设 + 自定义同列多选）。浮层宽 280–320px 按内容自适应；浮层内按钮高 ≤28px、字 10–11px、padding ≤6px；同一行按钮高度差 ≤2px；**禁止 36px 大按钮换行**（BUG-1274 实测 36px/12px 三枚总宽 270px > 内容宽 240px 必换行）。
- **交叉引用**：`docs/standards/page-structure-standard.md`（P6 动作层不占常驻宽度）、`docs/standards/buttons.md`（尺寸刻度）、`docs/standards/status-presentation.md`（状态徽标统一几何）、`docs/standards/ui-entries.md`（testid 登记）。

## 4. 数据来源与接口

### 4.1 判定三态（已有端点，零改动）

- **端点**：`PATCH /api/media/items/:id`，body `{ watermarkVerdict: 0|1|2 }`。
- **客户端入口**：`src/api/media.ts#patchMediaItem` → `SeriesDetail.tsx#markSourceWatermark`。
- **响应字段**：`{ ok: boolean }`；失败保留旧值。
- **缓存**：`applyChange` 后按既有刷新链回读；不得在前端维护第二份 verdict 状态。

### 4.2 媒体库标签（superseded-by WM10）

> **WM10 推翻**：本节「复用 `media_tag`」的方案作废，保留作历史。标记走 §4.3 独立表；`media_tag` 只服务媒体库标签入口（`ItemEditDialog` / `SeriesEditPanel`）。

- **端点**：`GET /api/media/tags`（`listTags()`）、`POST /api/media/tags`（`createTag(name,color?)`，重名幂等）、`PUT /api/media/items/:id/tags`（`setItemTags(id,tagIds)`，覆盖式先清后写）。
- **已挂 tag 读回**：`GET /api/media/items/:id/tags` 只读返回该 item 的 `tagIds`；后端复用 `media_item_tag`，不新建表、不改 schema。
- **失败语义**：`createTag` 超长（`MAX_TAG_CHARS=64`）由 `TagPicker` 提前禁用；网络失败保留选中态并出错误提示，不假装写入成功。

### 4.3 自定义标记（独立表，WM10）

- **表**（`schema.rs`，`CREATE TABLE IF NOT EXISTS` 可重入）：
  - `media_mark(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, color TEXT, created_at INTEGER)`
  - `media_item_mark(item_id INTEGER NOT NULL, mark_id INTEGER NOT NULL, PRIMARY KEY(item_id, mark_id))`
- **端点**：
  - `GET /api/media/marks` → `[{id,name,color,itemCount}]`（LEFT JOIN 保 0 计数行）
  - `POST /api/media/marks {name,color?}` → `{id}`（重名大小写不敏感返回已有 id）
  - `DELETE /api/media/marks/:id`（关联一并解除）
  - `GET /api/media/items/:id/marks` → `{markIds:[...]}`
  - `PUT /api/media/items/:id/marks {markIds:[...]}`（覆盖式先清后写）
- **零共享**：不得读写 `media_tag` / `media_item_tag`；不得 import `TagPicker`。在标记入口新建的项不得出现在标签入口，反之亦然。
- **失败语义**：`name` 超 `MAX_MARK_CHARS=64` 拒绝；网络失败保留勾选态并出错误提示，不假装写入成功。

## 5. 更新频率与刷新模型

- **通道**：单次拉（组件挂载与每次打开浮层时 `listMarks()` + `getItemMarks(itemId)`，WM14 由 `useItemMarkLabels` 模块缓存共享给徽标位）+ 显式写入（点三态 / 勾选标记），写入成功后 `notifyItemMarksChanged()` 广播刷新徽标位。
- **节奏**：无轮询、无 SSE；徽标位沿用最后一次读回的标记名缓存，写入成功即同步所有挂载点。
- **门控**：只在剧集详情来源面板打开时挂载；主备同一浮层不同 target，`itemId` 变化必须重读已挂标记（禁止把主源选中态套到备用源）。
- **同源纪律**：无自定义标记时，徽标、浮层三态高亮、全域筛选三处共用 `watermarkVerdict` 一源；有自定义标记时，**同一徽标位**与浮层列表共用 `listMarks()` + `getItemMarks(itemId)` 一源（`useItemMarkLabels` 缓存），不得各自维护第二份状态；tag 只在独立标签入口维护。

## 6. 状态语义与判据

### 6.1 三态判定式

```
verdict = item.watermarkVerdict ?? UNKNOWN(0)
UNKNOWN  ⇒ 徽标不渲染；三态中「清除」高亮
ORIGINAL ⇒ 徽标 emerald「原厂·优质」；「标原厂」高亮
DIRTY    ⇒ 徽标 rose「第三方脏水印」；「标脏」高亮
```

### 6.2 互斥判据（WM12 推翻原「正交可共存」）

**verdict 三态（内置）与自定义标记互斥，不可共存**（2026-12-04 用户裁定）。注意这与
**媒体库标签（tag）** 的正交是两件事，不得混淆：

| 关系 | 语义 | 真源 |
|---|---|---|
| verdict（原厂/脏/清除） ↔ 自定义标记（media_mark） | **互斥**：勾任一自定义标记 ⇒ verdict=UNKNOWN(0)；点任一 verdict 三态 ⇒ 清空本条所有自定义标记 | 两个字段各自持久化，互斥靠写入时配套动作 |
| 功能标记（verdict + 自定义标记） ↔ 媒体库标签（tag） | **正交**：浮层零 tag 控件，写标记不碰 tag，写 tag 不碰标记（`media_tag` 另在独立入口） | `media_tag` 独立表/端点 |

**仍成立的约束**：
- 写 verdict / 标记不写 tag；`TagPicker` / `listTags` / `setItemTags` 不进本浮层（WM9）。
- 一个 item 的自定义标记可挂多个（多选），verdict 恒为单一三态值——互斥的是**两类之间**，不是同类内部。
- **标记与标签不同表**（WM10）：`media_mark` 与 `media_tag` 零共享；串台即 FAIL。

### 6.4 verdict ↔ 自定义标记互斥状态机（WM12 / WM13 / BUG-1279）

定义在 `SourceFunctionMarks.tsx`，全部走乐观更新 + 失败回滚（沿用既有纪律）。

**WM13 不变量（推翻 WM12 的 0→≥1 窄判据）**：任意时刻只要 `markIds.length > 0`，就必须 `watermarkVerdict=UNKNOWN(0)`；判据看**最终态**，不看「这次是否从 0 勾起」。旧「正交可共存」遗留的 `marks + verdict=1/2` 存量项也必须被同一不变量收口。

| 用户动作 / 场景 | 写入顺序（同一交互内两次写） | 最终态 |
|---|---|---|
| 勾选任一自定义标记 | 先 `setItemMarks(itemId, next)`，成功后只要 `next.length > 0` 且 `current != UNKNOWN` 就 `PATCH watermarkVerdict=UNKNOWN` | 自定义标记生效，verdict 清除 |
| 已挂标记 + 非 UNKNOWN verdict 时点该标记（存量冲突） | **保留该标记**（不按「已选中再点=取消」处理），只清 verdict | 标记仍在，verdict 清除，徽标消失 |
| 取消自定义标记（从 ≥1 → 0） | 只 `setItemMarks(itemId, [])`；verdict 保持 UNKNOWN，不猜测恢复原判定 | 两类都空 |
| 点「标原厂」/「标脏」 | 先 `PATCH watermarkVerdict=next`，成功后再 `setItemMarks(itemId, [])` | verdict 生效，自定义标记清空 |
| 点「清除」 | `PATCH watermarkVerdict=UNKNOWN` + `setItemMarks(itemId, [])` | 两类都空 |
| 新建标记自动勾选 / 重名输入命中已存在标记 | 走「勾选」同语义，只要最终 `next.length > 0` 就清 verdict | 同上第一行 |
| 打开来源行读到存量冲突（`picked.length>0 && verdict!=0`） | `repairedRef` 保证每个 `itemId` 自愈一次：`PATCH watermarkVerdict=UNKNOWN` → `onChanged()` 刷新 | 用户不必先点一下才看到正确状态 |

**原子性纪律**：两次写非单事务，故有先后：先写"用户直接点的那一类"（勾选 → 写 marks；点 verdict → 写 verdict），成功后写"被排他的另一类"；任一步失败回滚乐观态并报错，不留半截状态。存量自愈是后台单写，失败只报错不改 marks。
**显示纪律（用户三轮症状）**：浮层打开时列表必须反映 `listMarks()` + `getItemMarks(itemId)` 的真实结果；互斥只改写入，不改列表可见性——自定义标记项恒在列表里，勾选态由 `picked` 唯一决定。WM14 把生效状态**1:1 替换**到来源行原 verdict 徽标位（§2 行 2 / §3）：有自定义标记时该位置只显示标记名且 testid 不变，无标记才回落内置三态徽标；不再有旁路摘要。**存量冲突未自愈完成前不得把 `watermarkVerdict=1/2` 当作当前生效状态展示**——自愈完成后徽标位自然切到标记名。

### 6.3 不变量

- `primarySourceOpen` 折叠时入口按钮不常驻（动作层 P6）。
- 主源与备用源共用同一 `SourceFunctionMarks` / 同一 `markVerdict` 写入函数；判定按 `itemId` 落，不按展示位置落。
- 功能标记组件不得 import `TagPicker` / `listTags` / `createTag` / `getItemTags` / `setItemTags`；这些符号只允许出现在独立标签入口。

## 7. 验收判据

- **testid 清单**：`episode-source-function-marks`（主）、`episode-source-alt-function-marks`（备）、`episode-source-verdict-original|dirty|clear`（+ alt 后缀）、`episode-source-mark-float`、`episode-source-verdict` / `episode-source-verdict-alt`（徽标位，WM14 起有自定义标记时显示标记名，testid 不变）。全部先登记 `ui-entries.md` 与 `module-surfaces.md`。旧 `episode-source-mark-dirty`、`episode-source-tags-apply`、`episode-source-mark-picked-inline`（WM12 旁路摘要）退役；后两者判据改查「功能标记浮层零标签控件 + 徽标位 1:1 替换」。
- **判据脚本**：`tauri-shell/verify/verify_bug1254_wm4_function_marks.cjs`（静态 + 反向证伪 + 真栈 dev 5180 往返）；BUG-1271 几何必须带 `--ui` 跑 D1/D2；BUG-1272 必须验 S3 改为标签不在本组件、独立入口 presence、以及「把 TagPicker 塞回浮层」必红。
- **反向证伪（必须 FAIL + exit 1）**：① 删任一态按钮；② 主备不同口径；③ **把自定义标记写进 `media_tag`（而非 `media_mark`）**；④ 写 tag 同时覆盖 verdict（或反之）；⑤ 入口退回写死单按钮；⑥ 折叠态常驻占宽度；⑦ 功能标记浮层重新出现 `TagPicker` / `tag-picker-input` / `setItemTags` / 「应用」按钮；⑧ **浮层只剩三态、删掉自定义输入/列表**（WM10 回归）。
- **WM10 判据**：`verify_bug1274_marks_custom.cjs`——静态查 `listMarks` / `createMark` / `setItemMarks` 存在且 `media_tag` / `TagPicker` 不在组件；后端真栈建标记 → 挂载 → 回读 → 标签入口不可见；浮层按钮高度 ≤28px；牙齿 ③⑧ 必红。
- **WM12 互斥判据**（BUG-1279）：`verify_bug1279_mark_verdict_exclusive.cjs`——静态查 `markVerdict` 写 verdict 后清 marks、`toggleMark`/`addMark` 写 marks 后清 verdict、两类仍走各自真源字段、按钮文字不被污染；`--teeth` 装回正交（删清 marks / 删清 verdict）必红；`--live` 真栈勾自定义标记 ⇒ 读回 verdict=0、点标脏 ⇒ 读回 marks=[]，自清测试数据。
- **WM12 反向证伪**：① 勾选自定义标记后不清 verdict ⇒ FAIL；② 点三态后不清自定义标记 ⇒ FAIL；③ 把两类合并进同一字段（如把 mark 写进 `media_tag`）⇒ FAIL；④ 取消最后一个自定义标记时擅自恢复旧 verdict ⇒ FAIL（无法知道原值，保持 UNKNOWN）；⑤ 把标记名拼进按钮 textContent ⇒ FAIL。
- **WM13 存量共存判据**（BUG-1279 NG）：同一判据脚本新增静态 S8「`picked.length>0 && current!=UNKNOWN` 时用 `repairedRef` 自愈清 verdict」、S9「已挂标记 + 非 UNKNOWN 时点它走保留标记分支而非取消」；`--teeth` 新增 T6 删自愈 effect、T7 删 `legacyConflict` 保留分支必红；`--live` R6 构造 `marks=[测试标记] + verdict=1` 的存量冲突态，打开详情后断言 verdict 归 0 且原徽标位显示标记名（不再显示「原厂·优质」），结束自清。
- **WM13 反向证伪**：① 退回 WM12 的 `prev.length===0` 窄判据 ⇒ FAIL；② 冲突态点已挂标记变成取消 ⇒ FAIL；③ 删打开时的自愈 ⇒ FAIL；④ 自愈反复写（无 `repairedRef`）⇒ FAIL；⑤ 徽标仍把存量冲突的 `verdict=1/2` 当生效状态显示 ⇒ FAIL。
- **WM14 1:1 替换判据**（BUG-1279 NG）：静态 S10 `FunctionMarkBadge` 在 `SeriesDetail` 主备两处徽标位挂载、S11 `useItemMarkLabels` 从 `listMarks()+getItemMarks` 取标记名、S12 写入后 `notifyItemMarksChanged()` 广播、S13 旁路 `episode-source-mark-picked-inline` 已退役；`--teeth` T4 删徽标位包装、T8 把徽标位真源换成 `media_tag`、T9 在按钮旁装回旁路摘要必红；`--live` R4/R5/R6 一律查 `[data-testid="episode-source-verdict"]` 的文本与 `data-mark-ids`：勾 `V` ⇒ 该位显示 `V` 且无「原厂·优质」，点标脏 ⇒ 该位回落/消失，存量冲突自愈后同样显示 `V`。
- **WM14 反向证伪**：① 有自定义标记时徽标位仍显示 `原厂·优质` ⇒ FAIL；② 标记名出现在入口按钮旁而非徽标位 ⇒ FAIL；③ 主备用不同徽标组件 ⇒ FAIL；④ 写入后徽标位不刷新 ⇒ FAIL。
- **几何判据**：同一动作组内触发按钮与同排「在 TG 中查看 / 在浏览器打开 / 切为主版本」量得高度差 ≤2px；浮层内独立控件仍按 ≥36px；正文 ≥13px、徽标沿用既有 token；浮层非模态且点外可关。
- **门禁**：`check-docs.py --changed-only` C7、`verify_doc_first.py` V9、`module-boundary`；真栈按 BUG-1254 编号逐条交用户 bin 验收（`fixed` ≠ `closed`）。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-03 | 初版规格：WM4/WM7 拍板后的来源行功能标记入口契约 | BUG-1254(`0aed19d`)；两份决策档 WM7 |
| 2026-12-04 | BUG-1264 恢复来源行入口（主备同口径），BUG-1262 仅约束 TG 修正归属不得混写 | BUG-1264(`74f2efc`)；BUG-1262(`569d77a`) |
| 2026-12-04 | BUG-1266 浮层按 §3 落到 body 并做视口边界钳制：不再因来源行靠下而被裁出视口；写入语义零变更 | BUG-1266(`430bcaa`)；`verify_bug1266_function_marks_e2e.cjs` 三视口 10/10 |
| 2026-12-04 | WM9 推翻 WM7 的「同入口 + 自定义 tag」范围：功能标记浮层零标签控件，标签编辑只在独立入口；BUG-1272 NG 后规格先行 | BUG-1272 `dbee57b`；用户 04:51「标记 和标签 没有任何关系!!!…NG」；判据 `verify_bug1254_wm4_function_marks.cjs` S3/S10 + 牙齿 |
| 2026-12-04 | WM10 推翻 WM4 数据层与 WM9「只留三态」：标记独立建表 `media_mark`/`media_item_mark`，浮层恢复输入→列表→显示三段，与 `media_tag` 零共享 | BUG-1274 `e5a652b`；用户 16:46「标记自定义呢? 输入->列表->显示」+ 16:48「（复用 media_tag，不另建表）这是错误的」 |
| 2026-12-04 | WM12 推翻「正交可共存」，内置三态与自定义标记互斥；补来源行常驻摘要，避免清 verdict 后自定义标记在关闭浮层时完全不可见 | BUG-1279 `f798f3c`；用户晚间「无法正确显示自定义标记,无法和内置排他」；判据 `verify_bug1279_mark_verdict_exclusive.cjs` |
| 2026-12-04 | WM13（BUG-1279 NG）互斥不变量覆盖存量共存：最终有标记即清 verdict；冲突态点已挂标记＝保留标记清 verdict；打开详情自愈一次，徽标不再显示旧原厂/脏 | 用户 21:15「明确选了V 为什么显示的还是 原厂·优质」；release 实证 item 2066 `v + verdict=1`；判据 S8/S9/T6/T7/R6 |
| 2026-12-04 | WM14（BUG-1279 NG）显示改为原 verdict 徽标位 1:1 替换：有自定义标记就在该位显示标记名（同 testid/几何），删掉入口旁旁路摘要；主备同口径，写入广播刷新 | 用户 21:46「「原厂·优质」显示在哪? v 替换效果在哪? 1:1 替换! 效果呢?」；`FunctionMarkBadge.tsx` / `useItemMarkLabels.ts`；判据 S10–S13/T8/T9 |
