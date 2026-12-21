---
status: active
author: 高见远（架构师）
date: 2026-12-22
topic: governance
module: engine
decided-by: 主理人 2026-12-22 批准「修复 + 根治」
decided-at: 2026-12-22
landed-in: scripts/check-episode-delete-identity.py · download-engine/crates/orig-media/src/media.rs::remove_episode
---

# 分集删除身份判据统一（Episode Delete Identity）

## 一、为什么需要这条规则

BUG-1397：用户在剧集详情删 PT 附带内容，正片主集被连带删除。此前 BUG-1394 已修显示层 `aggregateEpisodeSlots` 的 contentType 分桶，BUG-1397 又修删除层 `remove_episode` 的 content_type 过滤——两次都是「报一个维度、补一个维度」，属补丁式收敛。

根因不是缺某个维度，而是 **`remove_episode` 动词内部身份判据分裂**：

- 读阶段：`SELECT ... WHERE e.id = ?1` 用槽位 id 认身份，再派生出 `slot_rows`（同号多 part 集合）。
- 写阶段（旧）：`DELETE FROM media_episode WHERE series_id=? AND season=? AND episode_no=? AND content_type=?` 改用属性组合**重新匹配**。

读用 id、写用属性组合，两套判据。任何新增隔离维度（kind / source / 未来维度）只要漏进写阶段的 WHERE，就会误删另一个维度的内容。BUG-1397 只是给写阶段补了 content_type，下一维度仍会漏。

## 二、不变量（第一性）

**删除动词的读阶段与写阶段必须用同一身份判据。**

- 身份的唯一决策点是**读**：`WHERE e.id = ?1` 定位单个槽位，派生出要删的槽位 id 集合 `slot_rows`。
- 写阶段只**消费**读阶段产出的 id：`DELETE FROM media_episode WHERE id = ?1`，逐 id 执行。
- 属性组合（series_id / season / episode_no / content_type）只允许出现在**读**（SELECT）里，禁止出现在任何 `DELETE FROM media_episode` 的 WHERE 里。

这样未来新增任何隔离维度，只需在读阶段查询加过滤，写阶段按 id 自动跟随——**误删在结构上不可表达**，无需再为每个维度补写阶段的 WHERE。

## 三、判据（门禁 `scripts/check-episode-delete-identity.py`）

| 编号 | 判据 |
|---|---|
| D1 | `remove_episode` 函数体存在 |
| D2 | 函数体内 `DELETE FROM media_episode` 的 WHERE 不得含 `series_id` / `season` / `episode_no` / `content_type` 属性列，也不得用 `item_id IN (SELECT ...)` 做二次身份判定 |
| D3 | 必须存在按槽位 id 删除（`DELETE FROM media_episode WHERE id = ?1`） |
| D4 | 删除必须消费读阶段派生的 `slot_rows` 集合（逐 id 循环） |
| D5 | `--self-test` 两类反向变异各必 FAIL（属性组合删除 / slot_rows 空壳） |

`--self-test` 为 pre-push 必需。

## 四、为什么不采用「给 media_episode 加 content_type 列」

槽位表 `media_episode` 是 (series, season, episode_no, part) → item 的**关系表**，content_type 是 `media_item`（内容）的属性。把内容属性复制到关系表会造成 item / episode 双写，两者可能不一致，反而违背单一真源。按 id 删除从根上让删除作用域跟随读阶段的任何过滤，不需要冗余列，也不需要老库迁移。

## 五、与其他规则的关系

- 隔离矩阵（`docs/rules/test-matrix.md`）是**回归网**：验证已知维度在各动词下的取值隔离。
- 本规则是**结构防线**：保证删除动词身份判据不分裂。两者互补——矩阵挡已知维度，本规则挡未知维度。
- 墓碑身份 `(series_id, item_id)` 保持不变：墓碑写的是「哪个内容从哪部剧摘除」，与槽位删除身份是两个语义，不混用。
