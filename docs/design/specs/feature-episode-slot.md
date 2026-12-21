---
status: decided
topic: media-episode
module: engine+shell
date: 2026-12-22
decided-by: 主理人 2026-12-22 拍板 R-A 全链根治（见决策档 §5）
decided-at: 2026-12-22
landed-in: tauri-shell/src/domains/media/episodeSlot.ts；tauri-shell/src/components/MediaLibraryPanel.tsx；tauri-shell/src/components/media/SeriesDetail.tsx；download-engine/crates/orig-media/src/media.rs；docs/standards/feature-contract/examples/media-episode-slot.contract.json；tauri-shell/verify/verify_episode_slot_logic_chain.cjs
superseded-by: —
scope: 分集槽位聚合真源与删除/播放/入库三链的对象层级身份；同号多 part 收敛为一集、主条目正片优先、删除作用域声明与确认回显
enforced-by: `tauri-shell/verify/verify_episode_slot_logic_chain.cjs`（L1 真跑纯函数 + L2 接线 + L3 后端 + T 反向）；`python scripts/check-fcs.py --root . --adapter docs/standards/feature-contract/fcs.adapter.json`；后端单测 `remove_episode_deletes_whole_slot_no_residue_bug1394`
ref: docs/design/decisions/episode-delete-play-ingest-logic-chain-assessment-2026-12-22.md；docs/design/specs/feature-content-types.md §9；docs/design/specs/feature-media-sources.md「删除作用域与确认回显」；git-bug BUG-1394 c55dea3、BUG-1393 a0f5b6d、BUG-1356 db6ec49、BUG-1051
---

# 分集槽位聚合真源（BUG-1394 R-A）

## §0 一屏速查

| 概念 | 唯一真源 | 消费方 |
|---|---|---|
| 一集的身份 | `(series_id, season, episode_no)` 槽位，可含多个 `episode_part` | 选集器 / 播放序列 / 删除链 |
| 槽位主条目 | `aggregateEpisodeSlots::primary`（正片 main 优先，否则 part 升序、id 升序） | UI 聚焦 / 删除目标 / 播放条目 |
| 播放序列内容类型 | `episodesToItems` 透传 `contentType` → `playableEpisodes` 过滤 | 全局播放器 |
| 删除作用域 | `episode-remove=data-scope=episode`、`series-delete=data-scope=series`；剧级确认框回显目标 | 删除动作与确认框 |

## §1 根因

内容（item）、槽位（episode 行，含 part）、剧集（series）三层身份与动作作用域没有单一真源，UI 按钮、播放序列、删除链各自直接消费裸 episode 行：

- 播放链：`episodesToItems` 丢 `contentType` ⇒ `playableEpisodes` 按 `?? 'main'` 兜底，PT 分集（如剧 1541 item4476）进播放造成 E3X2。
- 删除链：同号多 part（BUG-1051）⇒ `remove_episode` 只删一条裸行，part=2 仍占 E3、后续集号重排把 E4 变 E3 ⇒ 表现为「错误集无法删除」；剧集级删除按钮与集级操作混区 ⇒ 误点删整剧。
- 入库链：升主只换主条目，不消解同号多 part 错槽（BUG-1393）。

不是三个独立 bug，是一个「对象层级身份缺失」根因在三入口的投影。

## §2 领域层真源

`tauri-shell/src/domains/media/episodeSlot.ts` 是零 React / 零 API 依赖的纯函数模块：

- `aggregateEpisodeSlots(rows)`：按 `(season, episode_no)` 分组，每组挑主条目 `primary`（正片 main 优先、再 part 升序、再 id 升序确定性兜底），挂上按 part 升序的 `parts`，并标 `hasExtra`；按 `season`、`episodeNo` 数值升序返回，输入顺序不影响输出，不改入参。
- `slotContentTypes(slot)`：该集全部内容类型去重稳定序，供附带桶判定。
- `flattenSlots(slots)`：展开全部 part 行，供需要逐 part 操作的场景。

## §3 接线层

- `MediaLibraryPanel.tsx::episodesToItems`：先 `aggregateEpisodeSlots(d.episodes).map(slot => slot.primary)` 再映射 MediaItem，**透传 `contentType: e.contentType ?? 'main'`**；播放序列唯一入口 `playableEpisodes(episodesToItems(d))` / `playableEpisodes(episodesToItems(detail))` 不变（BUG-1356 判据兼容）。
- `SeriesDetail.tsx::mainEps`：消费 `aggregateEpisodeSlots(detail.episodes)`，同号多 part 只出一个正片集行；`extraEps` 仍列非 main 附带内容。

## §4 后端删除作用域

`download-engine/crates/orig-media/src/media.rs::remove_episode` 按 `(series_id, season, episode_no)` 删同号全部 part 行：

1. 先查目标行的 `(series_id, season, episode_no)`；不存在直接返回。
2. 删行前读出该槽位所有 part 行 `(id, item_id)` 及其 `media_episode_source` 备用源（避免 `trg_media_episode_cleanup_sources` 触发器清源后反查不到）。
3. `DELETE FROM media_episode WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3`。
4. 对全部 `item_id` 写墓碑（`media_episode_removed`，带 `source_key` 快照跨剪枝存活）。
5. 重排后续 `episode_no = episode_no - 1`，更新 `media_series.updated_at`，`prune_empty_series`。

## §5 删除确认回显

- `episode-remove` 声明 `data-scope="episode"`；`series-delete` 声明 `data-scope="series"`。
- `confirmDelete` 状态机 `kind:'series'` 带 `scope:'series'`；确认框回显 `data-testid="confirmDeleteTarget" data-scope="series"` 的作用域声明与将删剧名/集数（`media.confirmDeleteScopeSeries`，zh-CN/en-US 双语）。

## §6 验收与反向证伪

`node tauri-shell/verify/verify_episode_slot_logic_chain.cjs`

- L1 真跑聚合纯函数（剧 1541 形态夹具 7 条 + 边界）；L2 静态接线 4 条；L3 后端按槽位删 2 条；T 反向变异 5 条；D 真 DOM `--live` 未接线前 SKIP 不假绿。
- 反向证伪：去掉 contentType 透传 / 去聚合真源 / 去作用域声明 / 后端删回裸行，对应断言必红。
- 后端单测 `remove_episode_deletes_whole_slot_no_residue_bug1394`：删 part=1 后同号 part=2 不残留、原 E4 重排为 E3、两 item 均写墓碑。
