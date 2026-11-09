---
status: decided
author: 主理人（2026-11-06「全做」裁定）/ AI 落地
date: 2026-11-06
topic: media-library
module: engine+shell
decided-by: 用户 2026-11-06「2>c 3>授权」「全做」
decided-at: 2026-11-06
landed-in: download-engine/crates/orig-media/src/media.rs · routes.rs · tauri-shell/src/api/media.ts · tauri-shell/src/components/media/*
superseded-by: —
---

# 设计：内容类型（PV/PT/花絮）与缓存状态单一真源

> 前期文档依存：`docs/rules/doc-first.md`、`docs/rules/bug-lifecycle.md`、`AGENTS.md §3/§6.2`、
> `docs/standards/interfaces.md`、`docs/standards/module.md`、`docs/standards/module-interface-boundary.md`。
> 关联缺陷：git-bug `b57a43a6`（BUG-845 缓存/可播状态三真源分裂）、
> BUG-837（播完仍显示待缓存）、BUG-783（有字节 ≠ 放得动）。

## 一、问题

用户 2026-11-06 原话：「入库的 PV,PT,花絮为什么之前实现了好久但是没有体现?」
实测：后端曾有按标题猜类型的零散逻辑，但 **`media_item` 没有类型列、前端没有任何入口**，
所以「实现了好久」的东西在界面上不可表达。同时缓存态由前端 `episodePlayState.tsx`
拿 `cacheTasks` 现拼 6 档，与后端 `file_path` / `stream_ready` 三真源分裂，
播放完成后零写回 ⇒ 播完仍显示「待缓存」。

## 二、裁定（用户已定案，不抛选项）

### 2.1 内容类型契约

- 列：`media_item.content_type TEXT NOT NULL DEFAULT 'main'`。
- 枚举（**唯一真源**，前后端逐字一致）：
  `main`（正片）/ `pv`（PV）/ `pt`（PT）/ `omake`（花絮）/
  `trailer`（预告）/ `special`（特典）/ `other`（其它）。
- 非枚举值 PATCH 一律 **422**（`routes.rs::patch_media_item`）；
  导入请求带非法值按 `main` 兜底，不静默写入脏值。
- `content_type` 属于**内容（条目）**，不属于分集槽位；
  `media_episode` 不复制该列，剧集视图从 `JOIN media_item i` 投影。
- 落库入口两处，共用同一个 `contentType` 字段：
  ① `POST /api/media/items`（批量导入，`ImportEntry.contentType` 作为该批默认值）；
  ② `PATCH /api/media/items/:id`（条目编辑对话框单条改写）。
- 列表筛选：`GET /api/media/items?contentType=<枚举>` 与 `count_media_items`
  **逐字相同谓词**（延续 BUG-304 的分页同规铁律）。

### 2.2 展示契约

- 剧集详情按类型**分桶**：`main` 进正片分集序列（集号/排序不变）；
  其余类型归入「附带内容」桶，按 `pv → pt → trailer → special → omake → other` 固定顺序。
  不得把 PV 挤进正片集号，否则集号与真实内容错位。
- 媒体库工具条加「内容类型」下拉；空串 = 不过滤。
  该控件与排序下拉共用同一 `NativeSelect`（组件样式统一铁律），不另造尺寸/配色。
- 条目编辑对话框加同一份下拉；`hasWatermark` 同框提供（冲突对比维度）。

### 2.3 缓存状态单一真源

- 后端**一处**函数 `derive_cache_status(has_bytes, stream_ready, task_state)` 产出
  `cached / queued / caching / failed / uncached`；`media_item.cache_status` 是
  **派生落列**，真源仍是 `file_path` + `cache_task.status` + 转码代理落盘。
- 列表出口与剧集视图出口都调用同一函数，禁止第二份拼装。
- 前端 `episodePlayState.tsx` 只消费 `MediaEpisode.cacheStatus` 单字段；
  旧后端不下发该字段时按 last-known 兜底（「取不到 ≠ 没有」），
  兜底路径必须能被反向证伪命中，且不得在新字段到位时参与判定。
- `data-state` / `data-cached` 验收锚点语义不变。

### 2.4 入库冲突与更优源

- 冲突 = 同槽位已存在主源时再挂来源。比对维度以**可文字对照**为准：
  是否带水印 / 视频大小 / 码流 / 清晰度（宽×高）/ 内容指纹。
- 主源由**用户选择**：弹 `SourceCompareDialog` 并排展示，确认后调
  `attachEpisodeSource` / `switchEpisodeSource`；未确认不改动任何一行。

## 三、迁移与兼容

- 三列均走 `pragma_table_info` 探查 + `ALTER TABLE`（BUG-032 铁律，
  不得写进 `CREATE TABLE IF NOT EXISTS` 批次）。
- 列索引统一在 `ITEM_SELECT` 单一投影与 `media_item_from_row` 单一映射里接线。
- 引擎二进制尚未重建时，前端新字段为 `undefined`；所有新增判定必须带
  last-known 兜底，GUI 终验在用户 dev/bin 更新后做，不靠代码层猜。

## 四、验收口径

- 反向变异：把 `contentType` 改成非法值 → PATCH 必 422；把筛选参数撤掉 → 列表必回到全集。
- 缓存状态：装回旧「前端现拼」实现后，`cacheStatus` 断言必败。
- `cargo check -p orig-media`、`tsc --noEmit`、
  `tauri-shell/verify/verify_bug_import_conflict.cjs` 与新增内容类型 verify 脚本全绿。
