---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-05
decided-by: 用户（2026-12-05 00:55「选 D，回填到 other，只禁用」；此前「番外肯定和正片没关系」「特典这些都是不可直接播放的，只有源浏览」「不可能多一个需求就改一次代码吧」）
decided-at: 2026-12-05
landed-in: download-engine/crates/orig-media/src/{schema.rs,media.rs,routes.rs}；download-engine/crates/orig-daemon/src/routes.rs；tauri-shell/src/api/media.ts；tauri-shell/src/components/ContentTypeSettings.tsx；tauri-shell/src/components/{SettingsPanel.tsx,MediaLibraryPanel.tsx,TgPanel.tsx}；tauri-shell/src/components/media/{EpisodeEditPanel.tsx,ItemEditDialog.tsx,SeriesDetail.tsx}；tauri-shell/verify/verify_bug1283_content_types.cjs
superseded-by: —
scope: 内容类型从编译期常量改为可增删改列表；校验、下拉、播放判据三处共用同一张表
enforced-by: `tauri-shell/verify/verify_bug1283_content_types.cjs`（静态 + 6 条反向证伪 + 真栈 API + 真栈 CDP）
ref: AGENTS.md §5；docs/design/INDEX.md；git-bug BUG-1283 f320c28
---

# 内容类型（可管理列表与播放判据）

## §0 一屏速查

| 问题 | 答案 |
|---|---|
| 入口 | 设置 → 内容类型（新分区 `contentTypes`） |
| 按钮 | 新增 / 改显示名 / 可播放开关 / 启用开关 / 删除（仅自定义） |
| 展示 | 列表按 `sort, code`；内置项标「内置」且只可禁用 |
| 组件 | `ContentTypeSettings.tsx`；下拉统一 `useContentTypes()` |
| 后端 | `media_content_type` 表；`GET/POST/PATCH/DELETE /api/media/content-types` |
| 接口字段 | `code / label / playable / sort / builtin / enabled` |
| 频率 | 进页/写后拉取；写后广播失效，不轮询 |
| 字段真源 | 写路径查 `enabled`；播放查 `playable`；界面显示名查 `label` |

## §1 用户裁定（不可回退）

1. **番外与正片无关** —— 撤回 A（S0 魔法季）与 B′（类型进槽位主键）。番外是独立剧集，不占正片季集。
2. **不为每种附带内容改一次代码** —— 类型必须是可增删改的列表，内置七项只是种子。
3. **可播放由类型项控制** —— 此前 `canPlay = !photo && withBytes` 是隐式副作用，特典「只有源浏览」并非哪个开关所致。现在显式归 `playable`。
4. **内置只禁用不删；自定义可删且存量回填 `other`** —— 存量永远可读，禁用只拦新写入。

## §2 数据契约

```sql
CREATE TABLE media_content_type (
  code     TEXT PRIMARY KEY,        -- 落库值，一经写入禁止修改
  label    TEXT NOT NULL,           -- 界面显示名，用户可改
  playable INTEGER NOT NULL DEFAULT 1,
  sort     INTEGER NOT NULL DEFAULT 0,
  builtin  INTEGER NOT NULL DEFAULT 0,  -- 1 = 内置，删除端点返回 400
  enabled  INTEGER NOT NULL DEFAULT 1   -- 0 = 拦新写入，存量照常显示
);
```

内置种子（`INSERT OR IGNORE`，幂等，不覆盖用户改过的值）：

`main/正片/可播`、`pv/PV/可播`、`pt/PT/可播`、`trailer/预告/可播`、
`special/特典/**不可播**`、`omake/花絮/可播`、`other/其他/可播`。

自定义 code 白名单 `[a-z0-9_-]{1,32}`；label 1–32 字符。番外由用户新增（建议 `spinoff`），**无代码改动**。

## §3 写路径校验真源

- `validate_ingest_content_type_store()` 从 `Store::enabled_content_type_codes()` 取启用 code，
  在**任务入队之前**校验；三处写路径（入库 / 导入 / PATCH）共用同一函数。
- `ITEM_CONTENT_TYPES` 常量**降级为内置基线**，仅供单测与迁移种子自检；写路径不得再引用。
- **只在本次确实改 `content_type` 时校验**：禁用类型条目的标题/介绍仍可编辑（存量永远可读）。

## §4 播放判据

```
canPlay = !photo && withBytes && contentTypePlayable(ep.contentType, contentTypes)
```

- `playable=false`（特典默认）⇒ 行内 ▶ 不渲染；来源行「预览来源」始终可用，即用户所说的「只有源浏览」。
- 未知 code 一律按**不可直放**处理，禁止把脏值变成可播放（BUG-258 纪律）。
- 前端 `contentTypePlayable()` 与后端 `Store::content_type_playable()` 同一口径；后者供读路径/诊断使用。

## §5 前端消费点

五个下拉/展示点全部订阅 `useContentTypes()`，禁止再用编译期 `CONTENT_TYPES.map`：
`MediaLibraryPanel`（筛选 + chip）、`ItemEditDialog`、`EpisodeEditPanel`、`TgPanel.FilterCacheDialog`、`SeriesDetail`。

- 显示名走 `contentTypeLabel(code, types)`，未知 code 落回「其他」，不裸透枚举。
- 回显以**落库值**为准，不用静态集合做门禁（否则新加的番外会被静默改成 main）。
- 下拉只列启用项，但为存量禁用项保留当前值一行，避免空白。

写后 `fetchContentTypes(force=true)` 统一失效并广播，所有订阅组件同源刷新。

## §6 删除语义

| 类型 | 删除 | 禁用 |
|---|---|---|
| 内置 `builtin=1` | 端点 400，只可禁用 | 允许（拦新写入，存量可读） |
| 自定义 `builtin=0` | 允许；先把 `media_item.content_type` 全量回填 `other`，再删定义 | 允许 |

内置项改 label/playable/sort **允许**（用户可把它改成可播放）；只有删除被禁。

## §7 验收与反向证伪

`node tauri-shell/verify/verify_bug1283_content_types.cjs`

- 静态：表 + 7 项种子 + 4 个端点 + 5 个前端消费点 + 设置页分区 + i18n。
- 牙齿 6 条：删种子 / 特典改可播 / 恢复编译期常量校验 / 恢复隐式播放判据 / 撤设置页分区 / 撤内置禁删 —— 装回旧实现必败。
- 真栈 API：GET 7 项 → POST 自建夹具 → PATCH → 内置删除 400 → 夹具清理残留 0。
- 真栈 CDP：设置页列表 7 行、特典行 `data-playable=0`、新增类型后广播刷新即时出现。

后端单测 `bug1283_content_type_table_is_runtime_source_of_truth` 覆盖禁用拦截、内置禁删、自定义删回填。

## §8 变更记录

| 时间 | 变更 |
|---|---|
| 2026-12-05 | 首版：方案 D 落地，内置只禁用、自定义删回填 other；替代 BUG-1283 前三轮草案 |
| 2026-12-22 | §9 增播放序列内容类型接线（BUG-1394 R-A）：episodesToItems 透传 contentType 并消费聚合真源 |

## §9 播放序列内容类型接线（BUG-1394 R-A）

> 内容类型表本身（§1–§8）不变；本节钉死「内容类型如何一路传到播放序列」的接线判据，
> 消解 BUG-1356 判据假绿与真库 PT 分集（item4476）进播放造成 E3X2 的根因。

- **真源**：`MediaEpisode.contentType`（`api/media.ts:579`）由主版本 `media_item.content_type` 投影。
- **唯一接线**：`MediaLibraryPanel.tsx::episodesToItems` 先经 `aggregateEpisodeSlots(d.episodes)` 取每集主条目（正片 main 优先），**透传 `contentType: e.contentType ?? 'main'`** 到 MediaItem；播放序列唯一入口 `playableEpisodes(episodesToItems(d))` / `playableEpisodes(episodesToItems(detail))` 只收 `isMainPlaylistItem && bytesPresence === 'present'`。
- **禁止**：裸 `d.episodes.map(...)` 直出 MediaItem 而不透传 contentType（会把 `?? 'main'` 兜底施加在 PT 上）；旁路拼装播放序列；判据只测 `playableEpisodes` 纯函数而不测 `episodesToItems` 接线（BUG-1356 T3 假绿机制）。
- **契约 / 判据**：`docs/standards/feature-contract/examples/media-episode-slot.contract.json` D2；`tauri-shell/verify/verify_episode_slot_logic_chain.cjs` A1/W1/T3。
