---
status: decided
author: 主理人（2026-11-06 裁定）/ AI 落地
date: 2026-11-06
topic: media-library
module: shell
decided-by: 用户 2026-11-06 原文「剧集中,当视频没图的时候应该抽出视频中的某一帧作为图片.当前显示无图ICON」
decided-at: 2026-11-06
landed-in: tauri-shell/src/lib/seriesFrame.ts · tauri-shell/src/components/media/SeriesDetail.tsx
superseded-by: —
---

# 设计：剧集封面无图时的抽帧兜底（唯一真源）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 用户要求无图剧集抽帧，不得停在 ICON；定位为左栏消费点漏接唯一真源 + 端点用错（`/raw` 黑帧） | 本文 §1–§3 | 「剧集中,当视频没图的时候应该抽出视频中的某一帧作为图片.当前显示无图ICON」 |
| `M2` | 详情页改用 `/stream` + 10% seek，缓存键刻意与卡片墙隔离；卡片墙 `/raw` + 1s 被明确记为**已知存量欠账**，不在该档扩大改动面 | 本文 §2 第 4/6 条 | 2026-11-06 裁定 |
| `M3` | 用户报「媒体库和详情数据内容不一致」。复核证明后端 `poster` 同源、真实库 229 部剧 0 条不一致；真缺口是卡片墙仍走已判错的 `/raw` + 1s，且与详情各自抽帧 ⇒ 同一部剧两处两帧。建 BUG-1122，把卡片墙/内容卡/详情收敛到 `seriesFramePlan()`，共用 key | 本文 §5 / BUG-1122 | 「之前就有媒体库和详情数据内容不一致的问题」+ 2026-11-20 续评 |

## 1. 现状与根因（CDP 实测，非推测）

`verify_shots/diag_nocover_detail.png`（真实浏览器截图）：剧集详情**左栏** `data-testid="series-cover"` 是一整块灰底 + `<Film>` ICON；同一剧集**右栏** `episode-preview-poster` 已有画面。列表页 `series-card` 也有 10 张卡停在同一 ICON。

| 位置 | 实现 | 结果 |
| --- | --- | --- |
| 右栏焦点预览 `SeriesDetail.focusProbe` | `requestVideoPoster()` seek 1s | 有画面 |
| 剧集卡片 `SeriesCard` | `coverKind === 'video' && coverItemId` ⇒ 抽帧 + 回写 | 部分有画面 |
| **左栏剧集封面** `SeriesDetail.tsx` `series-cover` | `resolveSeriesCover(detail)` 返回 null ⇒ 直接 `<Film>` | **无图 ICON** |

`lib/poster.ts` 的抽帧能力（预算队列 + `doneCache` 按 key 去重 + 播放让路）早已存在，三处都在调用；`resolveSeriesCover()` 只负责回「已有图片」，**没有任何一处为左栏发起抽帧**。所以「无图 ICON」不是引擎缺能力，是左栏这个消费点漏接唯一真源。

**第二层根因（CDP 实测）**：抽帧用错了端点。`mediaItemUrl()` 返回 `/raw`，`mediaItemStreamUrl()` 返回 `/stream`。同一条目 2187 实测：`/raw` 在 seek 0 与 30 两处画面亮度均为 **0（全黑）**；`/stream` 对应 **36.9 / 41.9**。两者 `duration=766.6s`、`seekable=[0,766.6]` 都正常 ⇒ 不是 seek 能力问题，是 `/raw` 投递的字节解码出黑帧（与 BUG-122「MPEG-TS 伪装 .mp4」同族）。只把 ICON 换成 `<img>` 而不换端点，用户看到的是一块纯黑，等于没修。

⚠️ `EpisodeExpanded.tsx` 与 `SeriesHero.tsx` 里也有同类 ICON 分支，但 CDP 实测 `episode-expanded` 节点不存在、全仓 0 处 `<SeriesHero` 挂载 —— 二者是**未挂载代码**，改它们对用户所见零效果，不得据此宣称修复。

## 2. 裁定

1. **目标选择单点**：`lib/seriesFrame.ts#seriesFrameTarget(detail, cover, canProbe)` 是全仓唯一判据，返回可解码的 `itemId`（或 `null`）；任何封面消费点不得另写一遍条件。
2. **选择顺序**：有 `cover` ⇒ 不抽（BUG-709 C4「有图先用图」）→ `coverHasBytes === false` ⇒ 不抽（BUG-250：无字节 `/raw` 必 404）→ 后端登记的 `coverItemId`（`coverKind === 'video'` 且可解码）→ 第一条非 photo、字节在盘的分集 → `null`。
3. **渲染优先级**：`cover` ＞ 本地抽帧 `dataUrl` ＞ 无图 ICON。ICON 只允许出现在「无可解码条目 / 解码失败」，且必须可观测：`data-testid="series-cover-fallback"` + `data-reason`；抽帧结果带 `data-testid="series-cover-frame"`。
4. **抽帧位置与缓存键**：seek **1s 命中片头黑场**（CDP 实测修完第一版左栏仍是纯黑块 ⇒ 等于没给画面）⇒ 改取时长 10%，夹在 `[3s, 30s]`（`seriesFrameSeek()`）。key 用 `v-<itemId>-f10` **按用途隔离**，不复用卡片墙的 `v-<itemId>`：卡片墙的 1s 黑帧会进 `doneCache`，同 key 会让从列表点进详情的用户直接拿到缓存黑帧、新 seek 永不生效。`PosterBudgetDropped`（队列满 / 播放让路）**不是失败**，有限重试；真实解码失败才 `markPosterFailed` 并保留 ICON。
5. **端点纪律**：剧集详情两处抽帧（左栏 `seriesFrame`、右栏 `focusProbe`）统一走 `mediaItemStreamUrl()`（`/stream`），**不得用 `mediaItemUrl()`（`/raw`）**。位置统一由 `seriesFrameSeek()` 给出，避免两栏对同一视频给出两个时间点的帧。
6. **不写库**：抽出的帧只作本次会话展示（`dataUrl`），不改 `media_item.poster`、不新增主图条目 —— 运行时预览不是内容事实。（列表卡的 `onCoverReady` 回写是既有的另一条路径，本裁定不改动它；卡片墙仍走 `/raw`，属**已知存量欠账**，不在本档内悄悄扩大改动面。）

## 3. 验收口径

- 纯函数判据 6 组输入 + 反向变异（装回「一律返回 null」旧实现必须判红）。
- vite 实际服务模块码含 `seriesFrameTarget` / `series-cover-frame`（防 BUG-400 陈旧模块假绿）。
- CDP 真实渲染：进入真实无封面剧集，断言左栏 `series-cover-frame` 是 `data:image/*`、ICON 不在，**并用 canvas 采样平均亮度证明画面不是黑帧**（装回 `/raw` 或 seek 1s 都必判红）；截图落 `verify_shots/series_frame_poster.png`。
- vite 服务模块码断言：剧集详情所有 `requestVideoPoster` 调用都传 `mediaItemStreamUrl`，无一处传 `mediaItemUrl`。
- 找不到夹具时输出 `NO_FIXTURE` 并以非零退出，**不得假绿**。

## 5. BUG-1122 更正：抽帧参数跨视图单一真源（2026-11-20，M3）

**推翻的旧裁定**：§2 第 4 条「key 按用途隔离」与第 6 条「卡片墙仍走 `/raw`，属已知存量欠账」。这两条在 2026-11-06 是为了保住详情页的非黑帧；BUG-1122 把卡片墙也迁到正确端点后，隔离的前提消失，继续隔离反而造成同一条目抽两次、两处画面不同。

**新裁定**：
1. `lib/seriesFrame.ts#seriesFramePlan(itemId, durationSec, maxW)` 是抽帧执行参数唯一真源，返回 `{key, src, seekTo, maxW}`。`src` 恒为 `mediaItemStreamUrl()`（`/stream`），`seekTo` 恒由 `seriesFrameSeek()`，`key` 恒由 `seriesFrameKey()`。
2. 所有 `requestVideoPoster` 调用点（`SeriesCard` / `MediaCard` / `SeriesDetail` 左栏 + 焦点预览 + 人定主图抽帧）只消费 plan 的四个字段，禁止自拼 `mediaItemUrl`、写死 1s 或自造 `v-<id>` key。
3. 所有视频抽帧共用 `v-<itemId>-f10` 一个 key：先抽的帧进 `lib/poster` 的 `doneCache`，后到的视图直接复用 ⇒ 列表卡与详情**同一帧**。条目时长在详情侧可细化 seek，但同 key 保证结果不漂移。
4. BUG-239（进视口才抽帧、预算/播放让路）、BUG-250（无字节不抽帧）继续由 `seriesFrameTarget()` + 预算层守门，不因本次收敛回退。

**判据**：`node tauri-shell/verify/verify_bug1122_frame_single_source.cjs --teeth` 全 PASS；把任一消费点装回 `/raw` + 1s 或自造 key 必须判红（exit 1）。CDP 真渲染沿用 §3 与 `verify_series_frame_poster.cjs`。

## 6. 关联

- `docs/design/decisions/media-episode-image-handover-2026-09-28.md` §3.1.1（封面方向与裁切）
- `docs/design/architecture/frontend-perf-modularization-2026-10-30.md`（抽帧预算、BUG-239 请求放大）
- `docs/standards/interfaces.md`（`/api/media/items/:id/raw` 端点契约）
- BUG-608 / BUG-619（右栏预览抽帧已修）、BUG-841（未缓存集图破图 ICON）、BUG-250（无字节不发 `/raw`）、BUG-734（卡片封面按来源解析）
