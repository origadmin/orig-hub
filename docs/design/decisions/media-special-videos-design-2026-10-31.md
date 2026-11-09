---
status: draft
author: 主理人（补标，未考据）
date: 2026-10-31
topic: governance
module: docs
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# 媒体库「特别影像」（PV / PT / 花絮）支持：评估与设计

- 状态: 设计稿（doc-first，未落实现；批准后按条拆 BUG / 决策文档再动代码）
- 日期: 2026-10-31
- 范围: 仅评估 + 页面排版 + 接口定义；不含代码改动
- 依据: `AGENTS.md` §5–§8、标准三件套（`docs/standards/{dev,style,module}.md`）、`series-module-boundary.md`(B 方案：媒体库一级导航含 剧集/影片/图集)、既有 `media_*` 数据模型与 `/api/media/series/:id/episodes` 链路

---

## 1. 背景与目标

用户需求：媒体库视频需要支持 **PV、PT、花絮** 三类「特别影像」。它们都从属于某部剧集，是**非正片序列**的附属视频（宣传片、预告、幕后），不应进入「N 集」正片计数与连播序列，但应能像正片一样**单点播放 / 批量播放**。

设计目标：

1. 数据层新增「剧集 → 特别影像」关联，不污染既有 `media_episode`（正片序列）与 `episodeCount`。
2. 播放严格复用既有**单入口**（`store.openViewer` → `MediaViewer` → `media/VideoPlayer`），不新增第二套播放器或第二份 `<video>`。
3. 接口遵守契约铁律（一动词一端点、同域单列表单状态变更、路径 `/` 出网、非法值 422）。
4. UI 复用既有 token 与共享组件（SectionCard / Button / SelectionBar / RowCheckbox），符合样式标准。

---

## 2. 术语与假设（待用户确认）

| 标签 | 假设语义 | 落库 `category` | 备注 |
|---|---|---|---|
| PV | Promotional Video（宣传影像） | `pv` | 日文メディア惯例 |
| PT | Preview / Trailer（预告片 / 先导） | `pt` | **语义待确认**：可能指 pilot / 站点特定分类 |
| 花絮 | Making / Behind-the-scenes（幕后花絮） | `making` | — |
| 其他 | 兜底开放分类 | `other` | 保底，避免硬编死三类的边界 |

> 设计把分类建模为**可扩展的小枚举**，UI 文案走 i18n（见 §8）。`pt` 的精确定义不影响表结构，确认后只改标签与文档。

---

## 3. 评估：三个方案对比

### 方案 A — 新增 `media_special` 关联表（**推荐**）

剧集级独立关联表，字节真源仍指向既有 `media_item`。

- 优点：正片序列（`media_episode`）、`episodeCount` 完全不受影响；特别影像自成列表/状态端点；复用 `media_item` 的字节、投递（`/raw`、`/stream`）、转码流、内容身份；播放走单入口，零新增播放代码。
- 代价：一张新表 + 一组端点 + 一个面板。中低。

### 方案 B — 给 `media_episode` 加 `category` 列

把特别影像当作「带分类的分集」。

- 优点：复用 episode 机器（sources/images/order）。
- 代价（致命）：污染正片序列——「N 集」计数、`episodesToItems`、`openViewer` 全量序列、连播都要额外过滤；season/episode_no 对 PV 没有意义；与 BUG-540「结构≠可播序列」纪律冲突。**否决**。

### 方案 C — 仅作为独立 `media_item`（无剧集关联）

- 优点：零新表。
- 代价：丢失「属于哪部剧集」的归属，无法在剧集详情内呈现，与需求相悖。**否决**。

**结论：方案 A。** 与 `series-module-boundary.md` 的「剧集 = 带信息和图片加视频的浏览页面」定位一致。

---

## 4. 数据模型

### 4.1 新表 `media_special`

落点：`download-engine/crates/orig-tg/src/media.rs` 的建表批（与 `media_episode` 同处，走 `CREATE TABLE IF NOT EXISTS`，旧库自动带出，无需改列迁移）。

```sql
CREATE TABLE IF NOT EXISTS media_special (
  id          INTEGER PRIMARY KEY,
  series_id   INTEGER NOT NULL REFERENCES media_series(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES media_item(id)   ON DELETE CASCADE,
  category    TEXT    NOT NULL,            -- pv | pt | making | other
  title       TEXT,                        -- 展示名覆盖；NULL 回退 item.title
  sort_order  INTEGER NOT NULL DEFAULT 0,
  episode_ref INTEGER REFERENCES media_episode(id) ON DELETE SET NULL, -- 可选：关联到某一集
  added_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_media_special_series_item
  ON media_special(series_id, item_id);
CREATE INDEX IF NOT EXISTS idx_media_special_series_cat
  ON media_special(series_id, category, sort_order);
```

- `UNIQUE(series_id, item_id)`：同一 item 在一部剧里只挂一次（幂等，冲突返回 409）。
- `item_id ON DELETE CASCADE`：底层条目被删时关联自动消失，无孤儿；`series_id ON DELETE CASCADE`：删剧集连带清理。
- `episode_ref` 仅作展示/排序线索（如「第 3 集 PV」），可为空。

### 4.2 枚举校验（mirror `SERIES_KINDS`）

`media.rs:88` 已有 `SERIES_KINDS` 与 `is_valid_series_kind()`。新增：

```rust
pub const SPECIAL_CATEGORIES: [&str; 4] = ["pv", "pt", "making", "other"];
pub fn is_valid_special_category(c: &str) -> bool {
    SPECIAL_CATEGORIES.contains(&c)
}
```

### 4.3 迁移纪律

纯新增表，无既有列改动，`CREATE TABLE IF NOT EXISTS` 同时覆盖新库与旧库 → 满足「建表批只允许新旧库都有的列 / 新表无需列迁移」。补一条单测：旧库启动 + INSERT/SELECT `media_special` 通过。

---

## 5. 接口定义（REST 契约）

对照既有端点（`routes.rs`：`/api/media/series/:id/episodes` 210、`/append` 214、`PUT /episodes/:id` 246、`/move` 250）。遵守「同一域单列表 + 一动词一端点」。

### 5.1 列表（域唯一列表端点）

`GET /api/media/series/:id/specials`

- Query：`category`（pv|pt|making|other，可选）、`hasBytes`（true|false|null，可选，过滤字节态）。
- 200：`{ specials: MediaSpecial[] }`。
- 404：series 不存在。

```ts
// tauri-shell/src/api/media.ts 新增
export type SpecialCategory = 'pv' | 'pt' | 'making' | 'other'
export interface MediaSpecial {
  id: number
  seriesId: number
  itemId: number
  category: SpecialCategory
  title?: string | null          // 展示名覆盖，NULL 回退 item.title
  sortOrder: number
  episodeRef?: number | null
  item: {                        // 下钻条目摘要，避免二次拉取
    id: number
    title: string
    kind: MediaKind
    poster?: string | null
    duration?: number | null
    bytesPresence: 'present' | 'absent' | null
    source: string
    ref: string
    contentHash?: string | null
  }
  addedAt: number
}
// MediaSeriesDetail 增加字段：
//   specials?: MediaSpecial[]
```

### 5.2 关联（attach）

`POST /api/media/series/:id/specials`
Body：`{ item_id: number, category: string, title?: string|null, episode_ref?: number|null }`

- 200：`{ special: MediaSpecial }`
- 404：series 或 item 不存在。
- 409：`(series_id, item_id)` 已存在（UNIQUE 冲突，幂等）。
- 422：`category` 非法（经 `is_valid_special_category`）。

### 5.3 编辑元数据

`PUT /api/media/series/:id/specials/:id`
Body（部分更新）：`{ title?: string|null, category?: string, episode_ref?: number|null }`

- 200：`{ special }`；422 非法 category；404。

### 5.4 重排

`POST /api/media/series/:id/specials/:id/move`
Body：`{ before_id?: number|null, after_id?: number|null }`（mirror `episodes/:id/move`），服务端按 `sort_order` 重算。200 ok。

### 5.5 摘除（detach）

`DELETE /api/media/series/:id/specials/:id`

- 204：仅删除关联行。
- **不删除底层 `media_item`、不回收字节**（删除纪律：清缓存只回收字节、条目永不删除；要连带字节走既有条目删除流程）。UI 文案必须讲清这一点（见 §8 `special.detachConfirm`）。

> 投递端点**不新增**：特别影像的字节就是 `media_item` 的字节，复用既有 `/api/media/items/:id/raw` 与 `/stream`（同一 `serve_local_file` 背压与 ETag 契约），单投递路径不变。

> 范围纪律：v1 仅 series-scoped 列表（§5.1）。若后续要在「媒体库/影片」顶层浏览特别影像，再开 `GET /api/media/specials?category=&seriesId=` 全局端点，不并入本域列表。

---

## 6. 播放集成（单入口纪律）

前端 `tauri-shell/src/components/MediaLibraryPanel.tsx`：

- 在 `episodesToItems`（931 行）旁新增 `specialsToItems(d: MediaSeriesDetail): MediaItem[]`，字段映射同构（id=item.id、source/ref 来自摘要、title=`special.title ?? item.title`、kind/poster/duration/bytesPresence、seriesId/seriesTitle）。**复用 `toViewerItem`（161 行）**，不新建适配器。
- 「播放全部特别影像」：
  ```ts
  const playable = specialsToItems(d).filter(x => x.bytesPresence === 'present')
  openViewer({ items: toViewerItems(playable), index: 0,
               title: `${d.title} · ${t('special.tab')}`, continuous: true })
  ```
- 单条点击：下标在**过滤后**数组里算（mirror BUG-540 `playItems` 的 `findIndex < 0 → setError(t('media.playNoBytes'))`，**不静默播别的**）。
- 反向证伪（验收必含）：把 `filter(bytesPresence==='present')` 去掉 → 无字节特别影像被塞进播放器、点下去播不出 → 用例变红。

---

## 7. 页面排版

目标容器：`tauri-shell/src/components/media/SeriesDetail.tsx`。

### 7.1 布局策略（最小差异优先）

`series-module-boundary.md` 已规划 hero + tab 形态。推荐**分阶段**：

- **v1（最小 blast radius）**：在现有「分集选择器 + 右栏」之上，新增一个 `specials` 折叠区段（与现有「图册 / 介绍」同级），不重构 SeriesDetail 整体。
- **v2（对齐边界文档）**：把 分集 / 特别影像 / 图册 / 介绍 收为顶部 tab 条（tab 形态已在边界文档裁定）。

### 7.2 特别影像面板（`SpecialsPanel`）

- 顶部 sticky 行 `series-specials-header`：标题「特别影像」(`text-[13px] font-semibold text-fg-strong`) + 计数徽标 + 右端 `series-specials-playall`（Button primary，`size=default`，无可播项时 `disabled`）+ `series-specials-add`（Button subtle）。
- 网格 `series-specials-grid`：`grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3`。
- 卡片 `special-card`（复用 SectionCard token：`rounded-2xl border bg-surface`，`hover:border-accent/50`，focus ring；命中区 ≥36×36，整卡可点）：
  - `special-card-poster`：16:9 封面（item.poster 或首帧）。
  - `special-card-badge`：分类 chip（PV / PT / 花絮 / 其他）左上角叠层，用既有 chip token。
  - `special-card-title`：`text-[13px] text-fg-strong line-clamp-2`。
  - `special-card-meta`：`text-[12px] text-muted`（时长 · 来源）。
  - 字节缺失态（BUG-327「存在≠可用」）：叠「未缓存」+ 重新缓存入口；不消失、只禁用。
  - `special-card-checkbox`：RowCheckbox 16×16（批量）。
- 批量：选中 ≥1 时用 **SelectionBar**（复用，视口底部居中，BUG-393 几何契约）→ 取消关联 / 重新缓存。
- 空态 `series-specials-empty`：真为「暂无特别影像」+ 添加动作（真空允许）；若加载失败 → 错误 banner + 重试（数据呈现铁律：不可用≠没有，不得用「暂无」掩盖不可达）。

### 7.3 添加对话框（`SpecialAttachDialog`）

- 来源选择：从媒体库已有 `media_item` 检索/选择（复用既有条目选择/导入 UI）。
- 分类：PV / PT / 花絮 / 其他 单选 chip（默认 PV）。
- 可选：展示名覆盖输入、关联分集下拉。
- 确认 → `POST /api/media/series/:id/specials`。

---

## 8. i18n 键（zh-CN / en-US 双包，随 `check-i18n-keys` 门禁）

命名空间 `special`：

| 键 | zh-CN | en-US |
|---|---|---|
| `special.tab` | 特别影像 | Specials |
| `special.empty` | 暂无特别影像 | No special videos yet |
| `special.add` | 添加特别影像 | Add special |
| `special.playAll` | 播放全部 | Play all |
| `special.category.pv` | PV | PV |
| `special.category.pt` | PT | PT |
| `special.category.making` | 花絮 | Making |
| `special.category.other` | 其他 | Other |
| `special.attach` | 关联 | Attach |
| `special.detachConfirm` | 确定取消关联「{title}」？仅移除关联，不删除媒体文件。 | Remove the link to “{title}”? Only the association is removed; the media file is kept. |
| `special.reCache` | 重新缓存 | Re-cache |

落点：`tauri-shell/src/i18n/locales/zh-CN.json`、`en-US.json`（目录自动发现，键集合须完备）。

---

## 9. 验收判据（含反向证伪）

新增 `tauri-shell/verify/verify_special_videos.cjs`，断言须非恒绿、带验牙：

1. **关联幂等**：POST 同 (series,item) 两次 → 第二次 409；列表含该条且 `category` 正确。
2. **非法分类**：POST `category:'xxx'` → 422。
3. **摘除纪律**：DELETE 后关联消失；底层 `media_item` 仍在库（条目计数不变）；可再次关联（无孤儿）。
4. **播放序列纪律（mirror BUG-540）**：`openViewer` 只收到 `bytesPresence==='present'` 的特别影像；下标在过滤后数组计算；点无字节项 → `media.playNoBytes` 错误提示，**不静默播别的**。验牙：去掉 filter 用例必红。
5. **UI 几何**：tab/区段存在；SelectionBar 视口底部居中（复用 BUG-393 探针）；分类 badge 渲染；真空间 `series-specials-empty` 出现。

门禁：`tsc=0`、vite build OK、`check-i18n-keys` 双包 OK。本设计不提交、不建 BUG；批准后由实现阶段按「动代码前三步」建档。

---

## 10. 风险与待确认

1. **PT 语义**：当前假设为「预告/先导」，待用户确认（pilot？站点特定分类？）。枚举可扩展，标签 i18n 可调，不影响表结构。
2. **范围**：v1 仅剧集内（series-scoped）。是否在「媒体库/影片」顶层也能浏览特别影像？建议 v1 不做（避免破坏「同域单列表」铁律）。
3. **摄取方式**：v1 仅关联**已有** `media_item`（贴合 content-hash 身份模型）。是否要从 TG 消息/外部文件直接摄入新字节并关联？走既有 import 流程后关联即可，v1 不另开上传入口。
4. **删除纪律**：摘除特别影像 ≠ 删文件；要一并回收字节走既有条目删除（连带清字节）。UI 文案（`special.detachConfirm`）必须讲清。

---

## 11. 落地拆分建议（批准后）

- 决策文档（D-n）：固化 §3 方案 A 与 §10 三项待确认结论。
- BUG 拆分：`media_special` 表 + 枚举校验（engine）、5 个端点（engine）、`SpecialsPanel` + 添加对话框（shell）、单入口适配器（shell）、i18n 双包、验收脚本。
- 验收脚本随 `verify/MANIFEST.md` 入表，S2 域回归覆盖。
