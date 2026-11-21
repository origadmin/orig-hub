---
status: draft
author: 主理人（补标，未考据）
date: 2026-11-20
topic: media-library
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# 媒体库整理（library organize）规格 · 2026-11-20

> 承接 BUG-1120。这里的「整理」是**库内数据治理**：多剧集合并、单一标题、集顺序、图片归属、重复/冲突预览与事务执行。
> 与 `crate::organize` 的「发布层整理」（把 blob 以硬链接/副本铺到用户目录，BUG-311/469）**不是同一件事**，禁止复用其语义宣称完成。

## 1. 不变量

1. **合并**：`seriesIds` 至少 2 条，用户显式选择 `targetSeriesId`；其余为 source。执行采用现有 `merge_one_source_in_tx` 语义：分集、备用源、挂图随分集迁移；同集同 hash 归并为多源，不静默覆盖；source 剧集行删除，`media_item` 与字节不动。
2. **标题**：默认保留目标剧名。只有同时满足 `confirmTitle=true` 且 `targetTitle` 非空（trim 后）才写标题；脚本、验收夹具、批处理一律不得写标题（BUG-1114 铁律）。`confirmTitle=true` 但未给标题 → 422。
3. **集顺序**：`sortMode` 三档唯一：`episode`（保留真实季/集号，冲突由合并的多源语义处理）、`source`（目标先、source 按传入顺序，重编号 1..N）、`manual`（按 `order` 数组重编号 1..N；必须覆盖全部条目且无重复）。排序结果写回 `media_episode.season/episode_no`，不是只改展示数组。
4. **图片归属**：已挂图由合并逻辑跟随原分集迁移；`coverItemId` 是用户对**剧集主图**的显式选择，必须是参与剧集内的条目 id，写 `media_series.cover_item_id`（BUG-537 的实际契约；**不是** `media_episode.poster_item_id`，那是分集抽帧图），不传则保持原值。
5. **重复/冲突**：预览列出 `contentHash`、`filePath`、`source/ref`、集号冲突，并给出 before/after 条目数、标题、集序、图片映射。只登记与人工确认，绝不自动删字节。
6. **安全**：preview 只读；apply 必须回传 preview 的 `planHash`。执行前在**同一事务**内重算计划，hash 不一致返回 409（TOCTOU 防护）。任一步失败 `ROLLBACK`，不留半截状态。事务内写一条 `media_organize_snapshot`，保存 before 状态与完整请求，供人工恢复，不做自动一键撤销（字节未动，快照足够）。
7. **可见性**：完成后列表/搜索/详情/播放器右栏都从同一 `media_series`/`media_episode` 真源读；前端在 apply 成功后使相关查询缓存失效并重读，不保留旧标题/旧集序。

## 2. API 契约

路径（与既有发布层 `/api/media/organize/*` 区分）：

- `POST /api/media/library/organize/preview`
- `POST /api/media/library/organize/apply`
- `GET /api/media/library/organize/snapshot/:id`（只读恢复记录）

请求（camelCase）：

```json
{
  "seriesIds": [1188, 1190],
  "targetSeriesId": 1188,
  "targetTitle": "整理后标题",
  "confirmTitle": true,
  "sortMode": "episode",
  "order": [{"itemId": 2807, "season": 1, "episodeNo": 1}],
  "coverItemId": 2807,
  "planHash": "..."
}
```

`planHash` 只由 apply 发送，preview 忽略。preview 响应含 `planHash`、`target`（before/after title）、`sources`、`episodes[]`（before/after 槽位、hash、path、source/ref）、`images[]`、`conflicts[]`、`summary`。apply 成功返回同结构 + `snapshotId`、`mergedAdded`、`mergedSkipped`。

## 3. 执行步骤（单事务）

1. `BEGIN IMMEDIATE`；重算 preview 并校验 `planHash`。
2. 写 before 快照到 `media_organize_snapshot`（id = `org-<unix-ms>-<rand>`，JSON 含 series/episodes/images/sources/title/poster）。
3. 若 `confirmTitle`：`update_series(target, title)`；否则不改标题。
4. 逐 source 调 `merge_one_source_in_tx(target, source)`；累计 added/skipped。
5. 按 `sortMode` 写回槽位：先全部改为负临时槽，再写最终槽，绕开 `UNIQUE(series_id, season, episode_no, episode_part)`。
6. 若 `coverItemId` 给定：`update_series(cover_item_id)`。
7. `COMMIT`；任何错误 `ROLLBACK`，error 原样回传，不吞异常。

## 4. UI 状态机

剧集墙多选 → `series-library-organize` 动作条按钮 → 整理向导：

1. `choose`：显式选目标 + 输入标题（默认目标原名，改动即视为显式意图）+ 排序口径 + 主图下拉。
2. `preview`：请求 preview，展示 before/after 表、冲突数、图片映射；标题变更单独以「我确认把标题改为 X」复述。
3. `confirm`：必须勾选「我已核对预览」才能提交；提交携带 `planHash`。
4. `done`：展示合并结果并刷新列表/详情/计数；失败保留在 `confirm` 并显示错误，不关闭弹窗。

禁止把标题变更藏在「批量操作」里默认执行；禁止脚本写标题；禁止用选择顺序代替目标选择。

## 5. 验收判据

- 静态：请求体字段、preview/apply 路径、标题确认双条件、planHash、事务 BEGIN/COMMIT/ROLLBACK、快照写入、排序三态、图片不丢、UI 显式确认；teeth 装回旧实现必须判红。
- 真栈：造 2 部临时剧集（各有集数与挂图）→ preview → apply → 断言目标标题、集序、图片归属、source 剧集消失、条目与字节数不变、冲突如实列出；再注入 hash 不一致必须 409；再注入中途失败必须整体回滚。
- 跨视图：apply 后列表/搜索/详情/播放器右栏读到同一标题与集序；CDP 截图存 `verify_shots/bug1120/`。
