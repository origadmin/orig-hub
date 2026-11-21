---
status: superseded
topic: ux
module: engine+shell
date: 2026-11-21
decided-by: 用户（2026-11-21「从头评估 TG→入库→下载→媒体库整个流程，检查问题，给修复方案」）
decided-at: 2026-11-21
landed-in: 真库取证事实保留；修复方案与拍板项已撤回，不再作为执行依据
superseded-by: docs/design/decisions/ingest-decision-tree-current-2026-11-21.md
scope: 端到端四层链路的事实取证、问题清单、根因、修复方案与判据。真库只读，数据脱敏（不复现真实频道号/主键/路径）。
enforced-by: 改入库/worker/剧集归属任一层前先读本文；「入库后找不到」「内容不对」类问题按本文 §3 因果链定位。
ref: docs/design/architecture/tg-ingest-flow-analysis.md；docs/design/architecture/ingest-fact-layer-2026-10-13.md；docs/design/decisions/nine-point-ux-and-logic-ruling-2026-11-20.md §8；git-bug BUG-1121/1124/1125/1126。
---

# 全链路评估：TG → 入库 → 下载 → 媒体库（2026-11-21）

> 用户原话：「入库后视频还是找不到。进入媒体库（五个姐姐）唯一源，发现内容不对。现在整套都是乱七八糟的。视频入库后也是乱七八糟的。处于完全不可用的状态了。从头开始评估整个流程设计、方案。从 TG→入库→下载→媒体库，这四点，评估所有流程方案和设计、标准。检查问题。给出修复方案。」
>
> 本档只做**评估 + 方案**，不在本次改代码。所有结论来自真库只读取证 + 设计文档/代码判据复核；再强调一次：先取证后判断，不再凭直觉下结论（本轮已两次自我纠偏，见 §6）。
>
> 后续裁定（2026-11-21）：用户明确「需求都不清楚，方案拍板全错」。本档 §0–§2/§6 的真库取证事实保留；§3–§5/§7 的根因、修复方案、优先级与拍板项一律撤回，不再作为执行依据。当前现状决策树以 `docs/design/decisions/ingest-decision-tree-current-2026-11-21.md` 为准。

## 0. 取证口径

- 真库：`<app_data_dir>/media/media_library.db`（运行中 daemon `127.0.0.1:19786` 交叉验证）。
- 脱敏：保留条数/结构/因果，不复现真实聊天号、剧集主键、磁盘路径。
- 规模：229 剧 / 1408 item / 241 cache_task（220 done）/ 987 item 有 content_hash。

## 1. 四层事实基线（现状是什么）

| 层 | 数据对象 | 关键机制 | 判据真源 | 职责进程 |
|---|---|---|---|---|
| ① TG | `media_message`/`monitored_channel`/`sync_cursor`/`dialog_cache` | `sync_once`→`run_sync_pass` 按游标拉消息、`upsert_message` 幂等（`(channel_id,message_id)`）；caption 由 `split_caption` 拆首行标题+正文 | `orig-media/src/monitor.rs:95/126`、`store.rs:1814`、`media.rs:11985` | orig-tg 传输 + orig-media 落库 |
| ② 入库 | `cache_task`（itemKey `g:/m:/b:`） | 用户点缓存入库→建任务；去重按「消息集合重叠」非 itemKey 相等（BUG-220）；三键：`title_hint`（显式标题）/`series_hint`（剧名，不参与算键）/`series_key`（归档轴键，用户"归入已有剧集"选定） | `routes.rs:2364-2385`、`store.rs:3898-3923`、`routes.rs:6548 episodic_group_key` | orig-media |
| ③ 下载 | `media_item` 字节 + `.blobs/ab/cd/<hash>` | worker 单飞；**事实先登记**（T0 `register_item` 先写、再取字节）；流式 SHA-256 落 blob；`file_uid` 判重；落盘后按 hash 归并为备源 | `routes.rs:4406 run_one_cache_task`、`3797 register_item`、`1729 cache_one_bytes`、`grammers.rs:2199-2213` | orig-tg 传输 + orig-media 登记 |
| ④ 媒体库 | `media_series`/`media_episode`/`media_episode_source` | `ensure_series` 按 `series_key`→`episodic_group_key`→跨频道去重键建剧；槽位 `UNIQUE(series_id,season,episode_no,episode_part)`；集号落位 Append/FromStart/Custom；多来源挂 `media_episode_source` | `routes.rs:4096 ensure_series`、`media.rs:9311 append_episodes_ranged`、`schema.rs:115` | orig-media |

**四层是清晰分层的**：层与层之间用 `cache_task` 串起来，条目身份最终落在 `content_hash`，剧集身份落在 `source_key`。设计本身不是"一团乱麻"——问题出在几个具体断点。

## 2. 症状取证（用户报的三个现象分别对应什么）

### 2.1 「入库后视频找不到」——477 个孤儿条目

- **实测**：477 个 `media_item` 有 content_hash（字节在盘）、但既不出现在任何 `media_episode.item_id`、也不在 `media_episode_source`。它们**在内容视图里彻底不可见**。
- 「五个姐姐」孤儿举例：`item 2143/2173/2181/2422/2693…`（标题就是「有五个姐姐的我」），60+ 条。
- 这些条目对应的入库任务 `243/245/246/249/342/343…` **全部 `status=done`、`done=total`**——下载是成功的。**断在第③→④层的"编入剧集"**。

### 2.2 「唯一源内容不对」——同一剧里混进了别的内容

- `series 1124`（有五个姐姐的我）实测分集（脱敏后列关键字段）：
  - S1E1 主来源 item 标题 = **`proc 1`**（下载器内部文件名）
  - S1E7 主来源 = `ai短剧…EP7`
  - S2E1 主来源 = **`11月13日 (1)(7)`**（日期文件名）
  - S2E3 / S2E7 主来源 = 第二季内容（`第2季` 组）
- 即：**第一季的剧里混着第二季的集**，且多集的主来源是 `proc 1` / 日期名这种无意义标题。用户看到"唯一源内容不对"完全属实。

### 2.3 「入库显示多个剧集、媒体库显示一个」

- 已在 `nine-point-...md §8.1` 取证：入库任务 21 条 / 媒体库 `media_series` 11 条（五个姐姐）——两侧无共同身份（入库任务行 `TgCacheTask` 不下发 `seriesId`）。挂 BUG-1126。

### 2.4 集号断档（用户没点名但同族）

- 31 个季存在 `max(episode_no) > 实际集数`，例如《少妇白洁》只有 E29/E30 两集却标"完整版"，沉默的羔羊某剧只有 E13 一集。用户翻开来是"空空荡荡的剧"。

## 3. 根因链（为什么断）

### 3.1 主病根：墓碑保护拦掉了"用户明确重新发起的入库"

因果链（13 个任务、覆盖全部五个姐姐孤儿）：

```
用户曾在过去删除过剧「tg:named:<ch>:🌟【有五个姐姐的我】」
  → media_series_removed 写入该 source_key（墓碑，BUG-475 设计）
用户后来重新对同一批内容点了「缓存入库」（新建 task 243/245/…）
  → task.series_key 仍指向那个被删过的 source_key
worker 执行：ensure_series 按 series_key 反查 → 剧已删 →
  is_series_removed(key)=true → series_blocked=true → 拒绝建剧（routes.rs:4245-4254）
  → 但字节照常下载落盘（item 有 hash、task done）
  → 没有任何 media_episode 挂靠 ⇒ item 成孤儿 ⇒ 媒体库不可见
```

**这是设计冲突，不是单一 bug**：BUG-475「删过的剧不许自动复活」是对的；但**用户主动重新点入库**是新的、明确的重建意图，系统却仍用旧墓碑把他拦住。墓碑没有"被新入库意图覆盖"的语义。结果就是：**用户越点入库，孤儿越多，界面越乱**——完美解释用户"越修越乱、完全不可用"的观感。

### 3.2 次病根：条目标题取 file_name 而非组 caption 首行

- `proc 1` / `11月13日 (1)(7)` 这些 item 本身 caption 为空，但它们所在的 TG 相册组的第一条消息有正确 caption（《有五个姐姐的我》第10集 / 第二季 EP1）。
- 剧集靠 `group_caption_parts` 取组级 caption 定剧名（正确），所以内容归进了 1124（**归剧正确**）；
- 但**条目标题**用了 `file_name`（`proc_1.mp4`），没继承组 caption 首行（BUG-280 同族）⇒ 用户在剧里看到「proc 1」这种标题，判定"内容不对"。
- 真库验证：`item 2706` 同组 msg 102551 caption=《有五个姐姐的我》第10集，item 标题却是 `proc 1`。

### 3.3 第三病根：季判定不稳，第一季/第二季内容互串

- 组 caption 里同时出现「有五个姐姐的我」与「有五个姐姐的我2 第二季」「第2季」多种写法；`normalized_series_name` 只剥集号不剥季号，`seasons` 值由各批次独立推断。
- 结果：第二季的组（如 `14360164809169037`）被归进了第一季剧 1124 的 S2。到底是"同一剧的第二季"（正确）还是"不同剧"（用户可能认为是）——**没有统一判据**，当前是"按 key 碰运气"。

### 3.4 结构性病根：入库任务与剧集无共同身份（BUG-1126）

- `TgCacheTask` 类型无 `seriesId`；入库面板只显示 `title_hint`，无法告诉用户"这批内容已归入媒体库哪部剧、几集"。
- 用户在入库侧看到 N 条、媒体库侧看到 1 部，无法对应 ⇒ "根源性错误"的观感来源。

## 4. 修复方案

> 原则：**可逆的先做、不可逆的最后做且给界面操作由用户执行**；每条带反向证伪判据。

### P0 — 墓碑"重新入库意图"覆盖（可逆，代码）

- **改**：`ensure_series` 在 `is_series_removed(key)=true` 分支，区分"自动同步重建"与"用户显式重新入库"：
  - 若本次 task 带用户主动入库标志（新增 task 列 `explicit_reingest` 或复用现有 `priority>0`/来源标记，需选点）⇒ **清墓碑并允许重建**（或建新剧，不复活旧 id）；
  - 自动监控路径仍严守 BUG-475 拦截。
- **判据**：构造"删剧→对同 key 显式重新入库"⇒ item 编入新剧、可媒体库可见；自动监控同 key 仍被拦。反向证伪：去掉区分则重新入库仍出孤儿，判红。
- **存量修复**：对已 blocked 的 13 个 task，提供"重新归入"操作（复用 `file_items_into_series`，`media.rs:10244` 已有归集通路）⇒ 477 孤儿一次性可恢复。
- **风险**：墓碑是用户显式删除意愿，覆盖需产品裁定"重新入库是否等于撤销删除"。这是 P0 里唯一需要你拍板的语义点，其余是纯实现。

### P1 — 条目标题继承组 caption（可逆，代码）

- **改**：`register_item` / T0 登记时，若消息 caption 为空但所在组有 caption 首行，标题用组 caption 首行（去集号），仅 file_name 作 fallback；与剧集 `group_caption_parts` 同一真源（BUG-280 已立但只修了部分路径）。
- **判据**：`proc 1` / `11月13日(1)(7)` 这类 item 标题应显示为「有五个姐姐的我」；反向证伪：改回 file_name 则判红。

### P2 — 季判定统一判据（可逆，规格+代码）

- 把"第2季 / 第二季 / 我2 第二季 / S2"规范化为同一 `season` 信号，决定"归同一剧 S2"还是"独立剧"；写进 `feature-media-ingest-title.md`。当前无判据是乱源。
- **判据**：同内容 caption 的季号变体 → 同 season；去掉规范化则 S1/S2 互串判红。

### P3 — 入库任务下发剧集身份（可逆，三模块，挂 BUG-1126）

- daemon 投影层给 `TgCacheTask` 补 `seriesId`/`seriesTitle`/`episodeCount`（从 task→item→episode 反查）；前端入库行显示"已归入《X》N 集"。
- **判据**：入库行可见剧集身份；去掉字段则两侧仍各报各的数，判红。

### P4 — 存量数据整理（不可逆，界面操作，用户执行）

- 477 孤儿：P0 落地后用"重新归入"批量恢复；
- 11 条同名剧 / 4 条沉默的羔羊：`MergeSeriesMultiDialog` 多选合并（步骤见 `nine-point-...md §8.1`）；
- 集号断档：逐剧核对，缺失集从孤儿池补挂。
- 全部保留备份 `before-merge-*`，不代用户点。

## 5. 优先级与依赖

```
P0（墓碑 vs 重新入库）── 解 477 孤儿 + 越点越乱   [需拍板语义]
   └─ P4 存量恢复（依赖 P0）
P1（标题继承）── 解"唯一源内容不对"的观感
P2（季判据）── 解 S1/S2 互串
P3（入库带剧集身份）── 解入库/媒体库数量不一致（BUG-1126）
```

## 6. 本轮自我纠偏（讨论即档案）

| 代号 | 原判断 | 纠正 | 触发 |
|---|---|---|---|
| N1 | 「1124 里 ep1/ep7 各两条 = 同季重复槽位」 | 实为 **S1/S2 两季**，全库同剧同集号重复 = **0**；数据模型槽位唯一性是健康的 | 真库 group by 复核（第一次打印漏 season 列） |
| N2 | 「五个姐姐 11 条剧 = 11 份重复内容」 | 6 条主标题 + 5 条变体含第二季；用户要的是"同内容一实体"，但第二季边界需 P2 判据 | 逐条 caption/组取证 |

> 这两次纠偏说明：**必须先量数据再下结论**。本档所有数字均来自只读查询，可复现。

## 7. 需要用户拍板的一个语义点

P0 的唯一产品裁定：**"用户重新点了入库"是否等于"撤销之前的删除"**？
- 选项 A（推荐）：是——显式重新入库是新的重建意图，覆盖旧墓碑，item 编入新剧；
- 选项 B：否——删除永久有效，重新入库只下字节不建剧，但必须**明确告知用户**"已下载但未编入，需手动归入"，不再静默产出孤儿。

无论 A/B，我都能给出完整实现与反向证伪判据；区别只在墓碑是否被覆盖。
