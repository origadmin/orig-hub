---
status: decided
topic: media-library
module: engine
date: 2026-12-07
decided-by: 用户（2026-12-07「大量这种 -> 10月7日(6) 没源,没视频的错误剧集. 这是之前逻辑未完善入库导致的错误数据. 怎么处理? 已经影响正常内容浏览了.」/「清理错误数据. 然后再做其他」）
decided-at: 2026-12-07
landed-in: 活库清理（44 剧集 / 24 死分集）+ 墓碑补齐 + 启动自愈字节闸 + 行为判据；dev 真栈验证四部复活剧集删除后不再出现
superseded-by: —
scope: 无源无视频空壳剧集的成因、清理口径、防复发闸门落点，以及「字节闸为何不能放进通用归档器」的撤回记录
enforced-by: 改动 `reconcile_unfiled_items` / `file_items_into_series` / `media_item` 字节口径前先对齐本文 §2–§4；禁止以「浏览面藏掉 hasBytes=false」代替数据清理，禁止把无字节 T0 条目在启动自愈里归成剧集
ref: docs/design/specs/feature-media-library-visibility.md §1/§4（剧集墙禁止按 hasBytes 隐藏整部剧）；docs/design/architecture/ingest-fact-layer-2026-10-13.md（T0 登记与字节异步）；docs/rules/automated-fix-executor.md §4（判据先于交付）；git-bug BUG-1294
---

# 空壳剧集清理与启动自愈字节闸（2026-12-07）

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| N1 | 用户报障的是**数据错误**而非展示问题：浏览面已有剧集/分集，但点开无源无视频；先清数据，不在 UI 层按 `hasBytes` 藏剧 | 本文 §1 / §2；活库清理清单 | 2026-12-07「没源,没视频的错误剧集…已经影响正常内容浏览了」「清理错误数据. 然后再做其他」 |
| N2 | 清完仍复活的根因是启动自愈 `reconcile_unfiled_items` 只看「零认领」不看字节存在性 ⇒ T0 元数据条目每次重启被重新归集 | 本文 §3；`media.rs::reconcile_unfiled_items` | 删除 44 部后重启，1529–1532 四部于 20:18 当场复活 |
| N3 | **AI 初判被全量回归推翻**：初版把字节闸同时加进 `file_items_into_series`，导致 9 条 BUG-292/595/596 分组判据 FAIL；撤回通用闸，只保留自愈入口闸 | 本文 §4；`media.rs::file_items_into_series` 文档段 | `cargo test -p orig-media --lib`：527 passed / 9 failed；判据指出 T0 语义被破坏 |
| N4 | 闸放在 Rust 侧按 `kind == "video"` 判 `file_path` 空值，SQL 层不先滤，以保留 photo 的 `skipped` 计数（BUG-255 判据） | 本文 §4；行为判据 `bug1294_reconcile_skips_items_without_bytes` | 首轮 SQL 闸把 `skipped` 从 3 打成 0，暴露计数语义 |

## §1 报障与处置边界

活库实测（清理前）：243 剧集 / 44 部全不可播 / 808 分集 / 83 条零可播分集；83 条空壳全部 `source='tg'`，76 条对应 `media_message.downloaded=0`。同族旧单 `BUG-334/254/240/250` 均已 CLOSED ⇒ 属复发，新建 `BUG-1294` 而非复用。

用户裁定「清理错误数据. 然后再做其他」⇒ 本轮处置顺序：

1. 在线备份 `media_library.before-cleanup-20261207-201614.db`（SQLite backup API，57,540,608 B）。
2. 生成可审计清单：38 全废 + 6 探针 + 10 部分废，共 24 条死分集。
3. 走既有 API 删除 44 剧集（`DELETE /api/media/series/:id` + `deleteSource:true`）与 24 死分集；复核零可播分集 83→0、全不可播剧集 44→0、零分集剧集 6→0。部分废剧集保留可播集（959 25→14、1124 15→12、439 8→5、1493 2→1）。
4. 补写 38 条 `tg:named:*` 剧集墓碑（旧 daemon 只写 `item:{id}`，导致 `source_key` 形态缺失）。
5. 重启后四部复活（1532/1531/1530/1529，`createdAt=1796645881`）⇒ 转入防复发根因修复。

**不采用的处置**：按 `hasBytes` 在剧集墙隐藏整部剧。该口径已被 `feature-media-library-visibility.md` V1/V2 明确废止；本轮的数据错误要在数据层清理，不是展示层遮掩。

## §2 根因：T0 元数据与字节存在性是两件事

入库链路允许「先登记元数据、字节后落盘」（T0）。`media_item.file_path IS NOT NULL` 是 SQL 可表达的「有字节」口径，与 `ZERO_CLAIM_SQL`、`unassigned` 过滤共用。旧 `reconcile_unfiled_items` 只按「三张认领表全空」选候选，不区分字节是否已落盘，于是把 T0 条目按标题/组归成剧集；浏览面出现「有剧集、有分集、没源没视频」的空壳。

字节后到的条目由入库路径自己归集，不依赖启动自愈补跑 —— 这是把闸放在自愈入口而不影响正常入库的前提。

## §3 复活链与闸的落点

`Store::open()` → `reconcile_unfiled_items()` 每次启动重跑。清库后旧二进制仍在跑，重启即把同一批无字节条目再次归集，表现为「删了又回来」。

**最终落点**：只在 `reconcile_unfiled_items` 内拒收无字节 video。

- 候选 SQL 保留 `SELECT i.id, i.kind, i.file_path`，**不在 SQL 层加 `file_path IS NOT NULL`**。原因：`skipped` 要继续统计非 video 条目；SQL 先滤会把 BUG-255 的 `skipped=3` 打成 0。
- Rust 循环：`kind != "video"` → `skipped += 1`；`kind == "video"` 且 `file_path` 为 `NULL`/空串 → `skipped += 1`；其余才进 `episodic`。
- `file_items_into_series` 保持字节无关：它是通用归档器，还被 `/api/media/items` 导入与转码产物回收复用，这些路径按 T0 语义允许元数据先行。

## §4 撤回记录（判据推翻初判）

初版按「双闸」实现：除自愈 SQL 外，还在 `file_items_into_series` 内按 `file_path` 拦截。全量回归 **527 passed / 9 failed**，失败集中在 BUG-292/595/596 分组、BUG-810 转码产物、BUG-441 任务索引，以及 BUG-255 照片组计数。

归因：这些判据用 `file_path=None` 的元数据条目压分组/键推导语义，正是 T0 允许的状态；通用闸把它们全拦掉。这是**判据推翻实现假设**，不是产品回归，撤回通用闸属必要纠正。

撤回后语义：

| 路径 | 字节闸 | 理由 |
|---|---|---|
| `reconcile_unfiled_items`（启动自愈） | **有** | 复活只从这条路径来；空壳由它制造 |
| `file_items_into_series`（通用归档） | 无 | 导入/转码/T0 条目复用；强制有字节会破坏既有语义 |
| 剧集墙 `hasBytes` 过滤 | 禁止 | 规格已废止该口径 |

## §5 判据与真栈证据

- Rust 行为判据 `bug1294_reconcile_skips_items_without_bytes`：有字节条目 `found=1/created=1`；无字节条目 `skipped=1` 且 `!item_is_claimed`；全库只一部剧。
- 反向证伪（初版双闸阶段已跑）：SQL 闸改 `1 = 1` FAIL 于 `found` 断言；函数闸改 `if false && …` FAIL 于直接调用断言。撤回通用闸后，判据改为只压自愈路径。
- 真栈：dev 以新二进制重启后 `GET /api/media/series` 返回 119 条、`zero-bytes []`、目标 id 1529–1532 全无 —— 四部删除后未复活。

## §6 遗留（超出本次报障范围）

284 条未归集无字节条目（272 photo / 7 file / 5 video，279 条 ref 仍在 `media_message`，72 条被 `media_episode_image` 引用、146 条挂标签）保留作库内内容；是否清理另议，不在 BUG-1294 本轮处置内。
