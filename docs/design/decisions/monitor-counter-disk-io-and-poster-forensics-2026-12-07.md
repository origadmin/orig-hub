---
status: decided
topic: governance
module: engine+shell
date: 2026-12-07
decided-by: 用户（2026-12-07「监控频道的显示+XXX的机制需要升级……不能一直累加……当前所有数据基本都已经全炸了」/「下载……需要磁盘保护……大缓存减少读写」/「换图逻辑仍然有严重问题……连图片对应都做不到……怎么通过验收的」）
decided-at: 2026-12-07
landed-in: 取证档（本轮只做查重、根因定位、判据回溯与建号；不补丁、不自选起点语义、不改产品代码）
superseded-by: —
scope: 监控计数模型 / 下载写放大 / 浏览图与换图候选对应性三条问题的根因、既有判据漏覆盖点与待拍板项
enforced-by: 改 TG 计数 / 下载写入链 / 浏览图生成与换图候选前，先对齐本文 §2 各条根因与 §3 判据缺口；禁止用「clamp 显示」「再写一次游标」「补一张图」代替模型层收口
ref: docs/rules/automated-fix-executor.md §1/§4（硬停点①与 G3 判据覆盖）；docs/design/specs/feature-preview-frames.md；docs/standards/ohc-format.md（无关，仅排除）；git-bug BUG-329/765/945/1201/1206/1215/1236/1240/1268/1286
---

# 监控计数 · 磁盘保护 · 换图对应性 三点取证档（2026-12-07）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| G1 | 三点按查重结果分流：第 1/2 点新建 `BUG-1292`/`BUG-1293`；第 3 点归仍 OPEN 的 `BUG-1268` + `BUG-1240`，不重复建号 | 本文 §1 / §4 | 用户 2026-12-07 三点报障 + git-bug 全量标题查重（1293 条） |
| G2 | `+XXX` 的根因是 `message_id > last_read_message_id` **单调累计**：游标只在点开时推进，不点就永不归零；`9999+` clamp 只藏症状 | 本文 §2-P1；`store.rs:85-92/1831-1846`、`TgPanel.tsx:3079-3090/2128-2140` | 用户第 1 点 + 源码 |
| G3 | 下载写侧 `CountingWriter` 是**透传代理**，每 chunk 直接 `inner.poll_write`，无写合并缓冲；进度靠 metadata/计数，简单插缓冲会重蹈 BUG-945 | 本文 §2-P2；`orig-core/engine.rs:218-235/520-565/669` | 用户第 2 点 + 源码 |
| G4 | 「生成浏览图」每张视频只产 **1 张中间帧**（`count/2`）；该 poster 是独立 data-uri，换图候选池是 `sprite.jpg` 帧格，两者无 id/index 映射 | 本文 §2-P3；`routes.rs:7275-7278/7310-7345`、`media.ts:1078-1090` | 用户第 3 点 + 源码 |
| G5 | 判据「怎么通过验收」的答案：只断言存在性（poster 存在 / has_poster / frameIndex 落库），**没有一条断言「生成图 ∈ 候选池且选中同帧」**；这正是 BUG-1291 刚固化的 G3 缺口，老判据未追溯补强 | 本文 §3；`verify_bug1201_preview_frames.cjs`、`verify_bug1206_preview_artifacts.cjs`、`verify_bug1240_episode_poster_pick.cjs` | 用户第 3 点质疑 + 判据源码 |

## §1 三点原文与映射

| # | 报障 | 查重结论 | 处置号 |
|---|---|---|---|
| P1 | 「监控频道的显示+XXX……需要一个从某个点开始的重新统计时间，不能一直累加……数据基本都已经全炸了」 | `BUG-329`（未读条数）、`BUG-1286`（置顶排序）均不覆盖统计起点/时间窗；无 OPEN 重复 | `BUG-1292`(b8cb09f) 新建 |
| P2 | 「下载……需要磁盘保护，频繁的读写会破坏磁盘……大缓存减少读写」 | 全量按磁盘/缓存/读写/IO 过滤的 140 条命中全是「缓存入库」语义，无下载写放大/磁盘寿命单 | `BUG-1293`(edc7f39) 新建 |
| P3 | 「换图逻辑仍然有严重问题。生成浏览图生成多少张？换图选择生成图，连图片对应都做不到……怎么通过验收？」 | `BUG-1268`(b86fe50, OPEN) 首报即「雪碧图成封面但候选没有它」；`BUG-1240`(8d82ae1, OPEN/`WAIT:ASYNC`) 覆盖选 video 后画面不变 | 证据追加到两单，**不新建** |

## §2 逐条根因

### P1 — 未读计数是单调累计，不是窗口增量（BUG-1292）

- `download-engine/crates/orig-media/src/store.rs:85-92`：`new_count` 字段注释写明「自上次点开以来新增的媒体条数（`message_id > last_read_message_id`）」；列表 SQL 在 `:1746 / :1792` 用该条件做标量子查询。
- `store.rs:1831-1846`：`mark_channel_read()` 用 `MAX(MAX(message_id), last_read_message_id)` 推进游标，**只有用户点开该频道行才调用**。前端 `TgPanel.tsx:2128-2140` 的 `openMonitored()` 同时本地清 `newCount` 并调 `markTgChannelRead(id)`。
- 因此「长期不点 = 永不归零」：消息持续入库而计数单调累加。`TgPanel.tsx:3086-3089` 注释已实证「newCount 累计至 4 万余，徽标宽度随位数增长会压掉频道标题（BUG-765 前科）」，当前处理是显示 clamp 成 `9999+`，`data-count` 仍保留真值——**只藏宽度，不改模型**。
- 用户要的「从某个点开始的重新统计时间」与「自上次点开以来」不是同一语义，不能靠再调一次 `mark_channel_read` 解决；需要独立的统计起点与窗口内增量。

### P2 — 逐 chunk 透传写盘，无写合并（BUG-1293）

- `download-engine/crates/orig-core/src/engine.rs:218-235`：`CountingWriter::poll_write` 把收到的 buf 计数后直接 `inner.poll_write(buf)`，是**透传代理**，没有缓冲/合并。注释「每个 chunk 写盘即累加，进度即为连续 MB」说明设计目标就是立即落盘。
- `engine.rs:565-585`：worker 对每个块 `file.seek(block.offset)` 后包 `CountingWriter`，交给 `Source::fetch_block`；Range 模式多个块按序写同一输出文件，产生 seek + 多次小 write。
- `engine.rs:669` 只有读缓冲 `1 << 16`（64 KiB），写侧无等价大缓冲；`engine.rs:528-552` 的非 Range 进度直接读 `std::fs::metadata(&output).len()`，因此「在写路径插大缓冲」若不改进度口径，会把连续 MB 变成阶梯跳变，重蹈 BUG-945。
- 这是真缺口，不是复报；但改动触及断点续传与崩溃安全，属硬停点④高风险。

### P3 — 生成图数量与换图候选不是同一集合（BUG-1268 / BUG-1240）

- **数量**：`routes.rs:7275-7278` 的 `sprite_poster_tile_index(count) = count / 2`，`persist_browse_poster()`（`:7310-7345`）只裁**中间一格**写 `media_item.poster` 并落 `.poster.done` 标记。「生成浏览图」对每条视频的产物是 **1 张**，不是 N 张。
- **对应性**：这张图是 data-uri 写进 `media_item.poster`；换图候选池另走 `GET /api/media/items/:id/sprite/meta`（`media.ts:1078-1082`）与 `/sprite.jpg`（`:1090`）读 manifest + 帧格。两条路径没有共享 id/index，`BUG-1268` 首报「雪碧图会成为封面，但选择图片里面没有雪碧图」正是这个断口，至今 OPEN。
- **帧号**：`BUG-1240` 已定位「只写 `posterItemId` 缺 `posterFrameIndex` ⇒ 渲染回退到旧帧」，修复在 `SeriesDetail.tsx:2201-2209/335`，但判据只覆盖 `SpriteThumb` 预览帧路径，不覆盖「选刚生成的浏览图」这一路径。

## §3 判据为什么没拦住（回答「怎么通过验收的」）

| 判据 | 断言了什么 | 没断言什么 |
|---|---|---|
| `verify_bug1201_preview_frames.cjs` | 生成入口存在、逐条 POST、AbortController 可取消、poster 落库 | 生成的 poster 是否在换图候选池中可枚举；选中后是否与预览同帧 |
| `verify_bug1206_preview_artifacts.cjs` A2 | 后端返回 `has_sprite` / `has_poster`、前端按事实渲染 | 两个产物与候选 id 的映射关系；`poster` 与 `sprite.jpg` 是否同一张 |
| `verify_bug1240_episode_poster_pick.cjs` A1/B5b | `posterFrameIndex` 写入并回读、`SpriteThumb` 回传帧号 | 走「生成浏览图」产物作候选时是否也写对帧号；候选池是否包含该产物 |

结论：**判据问的是「有没有」，不是「是不是同一张」**。这是 BUG-1291 已固化的 G3 缺口（存在性断言不足以通过、必须覆盖用户可见形态与实际字节源），但这些老判据写于规则固化之前，未被追溯补强。不是「判据跑了没过」，是「判据根本没问这个问题」。

## §4 待拍板（硬停点①/④，不自选）

### P1 · 统计起点（BUG-1292）
- **现象**：不点开就一直累加到 4 万+，UI 只能 clamp 成 `9999+`。
- **处置**：建议双游标——保留 `last_read_message_id` 兼容「点开归零」，新增可重置统计起点，`newCount` 改报窗口内增量并显示起点时间。候选：A＝手动「从此重新统计」（起点=操作时刻，可审计）；B＝固定滚动时间窗（24h/7d）；C＝每次进入面板自动重置。
- **请求**：回 `A` / `B` / `C`。未拍板不改产品代码。

### P2 · 磁盘保护（BUG-1293）
- **现象**：`CountingWriter` 每 chunk 直接写盘，无写合并；进度靠 metadata，简单插缓冲会破坏 BUG-945 的连续性。
- **处置**：候选 A＝在写路径加大缓冲（默认 4–16MB，可配置），进度改为缓冲入口计数；B＝块级临时文件聚合后顺序拼接（改断点续传格式，风险高）；C＝仅调块大小/并发行数（治标）。
- **请求**：回方案字母，并给出缓冲大小与是否接受「写入缓冲即计入进度」。未拍板不改产品代码。

### P3 · 无需拍板方向
归 `BUG-1268` + `BUG-1240`，按既有关联性语义修：生成图必须进换图候选池、候选 id 与 `posterFrameIndex` 同源；判据补「生成图 ∈ 候选池且选中同帧」断言与反向证伪。

## §5 自我证伪

- **可能错在「P3 是判据缺口而非产品缺陷」**：`BUG-1268` 本身是产品行为缺陷（隐式成为封面 + 候选缺失），判据缺口只是解释了它为什么能过闸；修产品代码的同时必须补判据，否则还会复发。
- **可能错在「P1 一定要双游标」**：若用户要的是「每次进入重新数」（C），双游标是过度设计；这就是 §4 必须先拍板的原因。
- **可能错在「大缓冲一定减写放大」**：若 `Source::fetch_block` 本身已按大块吞吐（如 HTTP range 整块回调），写 syscall 数本就不高，瓶颈可能在网络而非磁盘。落地前必须先量真实 syscall/平均写大小基线，不能凭直觉改。
