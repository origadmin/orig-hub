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

## 1. 模块定位与边界

- **职责**：在剧集详情的来源行就地完成**一类**人工标记——`watermarkVerdict` 三态（原厂 1 / 第三方脏 2 / 未标注 0）。功能标记入口不承载自定义标签。
- **不做什么**：
  - 不做自动检测、不判原厂/第三方（那是 BUG-1230 候选面板，机器只列候选、裁定权在人）。
  - 不改 `title` / `sourceTitle` / `contentType`（`markSourceWatermark` 只写 `watermarkVerdict` 的既有纪律继续有效）。
  - **不挂 `media_tag`、不渲染 `TagPicker`、不写 `setItemTags`**（WM9：标记与标签没有任何关系；用户 NG 原话再次确认）。
  - 不新建标记表、不给 verdict 造第二套持久化字段（`media_tag` + `media_item_tag` 是 tag 唯一真源；`media_item.watermark_verdict` 是判定唯一真源）。
  - 不在文件管理页出现（M16：文件管理零需求）。
- **单一真源**：
  - 判定：`MediaItem.watermarkVerdict`（`PATCH /api/media/items/:id`）；徽标 `watermarkVerdictBadge()` 与全域筛选 `GET /api/media/items?watermarkVerdict=` 共用它。
  - 自定义标记：`media_tag` / `media_item_tag`，只在条目编辑 `ItemEditDialog` 与剧集编辑 `SeriesEditPanel` 里经 `listTags()` / `createTag()` / `setItemTags()` 读写；功能标记组件不得 import 这些端点。
- **分层归属**：`tauri-shell/src/components/media`（UI）→ `tauri-shell/src/api/media.ts`（端点封装）；不改 engine 表结构。

## 2. 状态显示清单

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | 功能标记入口按钮 | 打开就地标记浮层的唯一入口（主源 + 备用源各一） | 无（纯动作） | 来源行展开态（`primarySourceOpen`）/备用源行常驻 | 按钮始终可点，失败只出错误提示不得静默 |
| 2 | verdict 徽标 | 「一眼见真」的只读判定标签 | `watermarkVerdictBadge(cur.watermarkVerdict)` | 仅 `ORIGINAL(1)` / `DIRTY(2)` 渲染；`UNKNOWN(0)` 不渲染 | 缺省 0 不显示，绝不显示成「原厂优质」 |
| 3 | 三态动作 | 标原厂 / 标脏 / 清除 | `patchMediaItem(id,{watermarkVerdict})` | 浮层展开时 | 写入失败保留旧值并显示原因 |
| 4 | 已挂 tag 列表（已从本浮层退役） | 自定义标签只在 `ItemEditDialog` / `SeriesEditPanel` 出现 | `setItemTags` / `GET /api/media/items/:id/tags` | 功能标记浮层恒不渲染 | WM9：标记与标签没有任何关系 |
| 5 | TagPicker（已从本浮层退役） | 搜索 / 多选 / 就地新建 tag | `listTags()` / `createTag()` | 功能标记浮层恒不渲染 | 独立标签入口仍可用；本浮层出现即 FAIL |

## 3. 渲染规范

- **容器**：来源行操作区内，替换原 `episode-source-mark-dirty` 单按钮为 `episode-source-function-marks` 按钮；点击展开就地浮层（portal 到 body，非模态，BUG-701；点外面/Esc 关闭），不占据来源行常驻宽度。
- **主备同口径**：备用源用 `altSourceTestId(...)` 生成同名后缀（BUG-687 / BUG-1184）；两处三态与 tag 写入走同一函数，不允许一份写 verdict、另一份写 tag。
- **视觉密度（BUG-1271 修订）**：来源行动作组内的触发按钮必须与同排「在 TG 中查看 / 在浏览器打开 / 切为主版本」等按钮使用**同一尺寸 token**：`rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px]`，不得单独写 `min-h-9`/36px（原「按钮 ≥36px 命中区」条款只适用于独立控件，不适用于同一动作组；保留整行可点作为命中区补偿）。正文 ≥13px、次级 ≥12px；徽标沿用 `watermarkVerdictBadge` 的 `text-[10px]` + emerald/rose token；浮层内三态按钮沿用既有 `min-h-9` 刻度（P8 浮层内独立控件），**但功能标记浮层内不得出现 `TagPicker` 或任何标签控件**（WM9）。同一动作组内出现两种高度即违规，判据须量 `getBoundingClientRect().height` 差 ≤2px。
- **交互**：`aria-expanded` / `aria-controls` 指向浮层；`data-verdict={0|1|2}` 回显当前判定；浮层关闭不改变任何状态（写入只在点三态按钮或「应用」时发生）。
- **交叉引用**：`docs/standards/page-structure-standard.md`（P6 动作层不占常驻宽度）、`docs/standards/buttons.md`（尺寸刻度）、`docs/standards/ui-entries.md`（testid 登记）。

## 4. 数据来源与接口

### 4.1 判定三态（已有端点，零改动）

- **端点**：`PATCH /api/media/items/:id`，body `{ watermarkVerdict: 0|1|2 }`。
- **客户端入口**：`src/api/media.ts#patchMediaItem` → `SeriesDetail.tsx#markSourceWatermark`。
- **响应字段**：`{ ok: boolean }`；失败保留旧值。
- **缓存**：`applyChange` 后按既有刷新链回读；不得在前端维护第二份 verdict 状态。

### 4.2 自定义标记（复用既有端点，零新表）

- **端点**：`GET /api/media/tags`（`listTags()`）、`POST /api/media/tags`（`createTag(name,color?)`，重名幂等）、`PUT /api/media/items/:id/tags`（`setItemTags(id,tagIds)`，覆盖式先清后写）。
- **已挂 tag 读回**：`GET /api/media/items/:id/tags` 只读返回该 item 的 `tagIds`；后端复用 `media_item_tag`，不新建表、不改 schema。
- **失败语义**：`createTag` 超长（`MAX_TAG_CHARS=64`）由 `TagPicker` 提前禁用；网络失败保留选中态并出错误提示，不假装写入成功。

## 5. 更新频率与刷新模型

- **通道**：单次拉（打开浮层时 `listTags()` + 已挂 tag 读回）+ 显式写入（点三态 / 应用 tag）。
- **节奏**：无轮询、无 SSE；面板关闭即止。
- **门控**：只在剧集详情来源面板打开时拉；主备同一浮层不同 target，切换 target 必须重读已挂 tag（禁止把主源选中态套到备用源）。
- **同源纪律**：徽标、浮层三态高亮、全域筛选三处共用 `watermarkVerdict` 一源；tag 只在 TagPicker 一处选中态。

## 6. 状态语义与判据

### 6.1 三态判定式

```
verdict = item.watermarkVerdict ?? UNKNOWN(0)
UNKNOWN  ⇒ 徽标不渲染；三态中「清除」高亮
ORIGINAL ⇒ 徽标 emerald「原厂·优质」；「标原厂」高亮
DIRTY    ⇒ 徽标 rose「第三方脏水印」；「标脏」高亮
```

### 6.2 正交判据（不可漂移）

- 写 verdict 不得改 tag；写 tag 不得改 verdict。两条路径分别走 `patchMediaItem` 与 `setItemTags`，不得合并成一个 payload。
- **正交还要求不同入口、不同浮层、不同保存动作**（WM9）：功能标记浮层只发 `PATCH watermarkVerdict`；标签读写只在独立编辑入口发 `PUT /tags`。二者语义无关系，任何“同屏挂标签/顺手打标签”都是 NG。
- 一个 item 的自定义 tag 可挂多个；verdict 恒为单一三态值——不会出现「两个 verdict」或「tag 决定 verdict」。

### 6.3 不变量

- `primarySourceOpen` 折叠时入口按钮不常驻（动作层 P6）。
- 主源与备用源共用同一 `SourceFunctionMarks` / 同一 `markVerdict` 写入函数；判定按 `itemId` 落，不按展示位置落。
- 功能标记组件不得 import `TagPicker` / `listTags` / `createTag` / `getItemTags` / `setItemTags`；这些符号只允许出现在独立标签入口。

## 7. 验收判据

- **testid 清单**：`episode-source-function-marks`（主）、`episode-source-alt-function-marks`（备）、`episode-source-verdict-original|dirty|clear`（+ alt 后缀）、`episode-source-mark-float`。全部先登记 `ui-entries.md` 与 `module-surfaces.md`。旧 `episode-source-mark-dirty` 与 `episode-source-tags-apply` 退役；后者判据改查「功能标记浮层零标签控件 + 独立标签入口仍可用」。
- **判据脚本**：`tauri-shell/verify/verify_bug1254_wm4_function_marks.cjs`（静态 + 反向证伪 + 真栈 dev 5180 往返）；BUG-1271 几何必须带 `--ui` 跑 D1/D2；BUG-1272 必须验 S3 改为标签不在本组件、独立入口 presence、以及「把 TagPicker 塞回浮层」必红。
- **反向证伪（必须 FAIL + exit 1）**：① 删任一态按钮；② 主备不同口径；③ 另建标记表 / 绕过 `media_tag`；④ 写 tag 同时覆盖 verdict（或反之）；⑤ 入口退回写死单按钮；⑥ 折叠态常驻占宽度；⑦ 功能标记浮层重新出现 `TagPicker` / `tag-picker-input` / `setItemTags` / 「应用」按钮。
- **几何判据**：同一动作组内触发按钮与同排「在 TG 中查看 / 在浏览器打开 / 切为主版本」量得高度差 ≤2px；浮层内独立控件仍按 ≥36px；正文 ≥13px、徽标沿用既有 token；浮层非模态且点外可关。
- **门禁**：`check-docs.py --changed-only` C7、`verify_doc_first.py` V9、`module-boundary`；真栈按 BUG-1254 编号逐条交用户 bin 验收（`fixed` ≠ `closed`）。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-03 | 初版规格：WM4/WM7 拍板后的来源行功能标记入口契约 | BUG-1254(`0aed19d`)；两份决策档 WM7 |
| 2026-12-04 | BUG-1264 恢复来源行入口（主备同口径），BUG-1262 仅约束 TG 修正归属不得混写 | BUG-1264(`74f2efc`)；BUG-1262(`569d77a`) |
| 2026-12-04 | BUG-1266 浮层按 §3 落到 body 并做视口边界钳制：不再因来源行靠下而被裁出视口；写入语义零变更 | BUG-1266(`430bcaa`)；`verify_bug1266_function_marks_e2e.cjs` 三视口 10/10 |
| 2026-12-04 | WM9 推翻 WM7 的「同入口 + 自定义 tag」范围：功能标记浮层零标签控件，标签编辑只在独立入口；BUG-1272 NG 后规格先行 | BUG-1272 `dbee57b`；用户 04:51「标记 和标签 没有任何关系!!!…NG」；判据 `verify_bug1254_wm4_function_marks.cjs` S3/S10 + 牙齿 |
