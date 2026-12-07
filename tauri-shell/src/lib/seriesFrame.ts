import { mediaItemStreamUrl, type MediaSeriesDetail } from '../api/media'

/**
 * 剧集封面「无图 ⇒ 从视频抽一帧」的**唯一判据**（返回可解码的 itemId）。
 *
 * 设计真源：`docs/design/decisions/episode-frame-poster.md` §2。
 * 用户 2026-11-06 第 3 条：「剧集中,当视频没图的时候应该抽出视频中的某一帧
 * 作为图片.当前显示无图ICON」。CDP 实测（verify_shots/diag_nocover_detail.png）：
 * 剧集详情左栏 `data-testid="series-cover"` 渲染 `<Film>` ICON；同一剧集右栏
 * 预览却已有画面 —— 左右两栏对「同一份内容」给出两个答案。
 *
 * 根因不是引擎缺抽帧能力：`lib/poster.ts#requestVideoPoster` 早已被
 * `MediaCard` / `SeriesCard` / `SeriesDetail.focusProbe` 三处调用；
 * `resolveSeriesCover()` 只回「已有图片」，返回 null 时左栏直接落到 ICON，
 * **没有任何一处为左栏发起抽帧**。缺的是一个所有封面消费点共用的目标选择函数。
 *
 * 纯函数：不碰 DOM、不碰网络；`canProbe` 由调用方注入（字节在盘的判据），
 * 便于验收脚本直接转译加载并做反向证伪。
 */
export function seriesFrameTarget(
  detail: Pick<
    MediaSeriesDetail,
    'coverKind' | 'coverItemId' | 'coverFrameIndex' | 'coverHasBytes' | 'episodes'
  >,
  cover: string | null,
  canProbe: (itemId: number) => boolean,
): number | null {
  // 已有封面 = 既有事实，不覆盖（BUG-709 C4「有图先用图」）。
  if (cover) return null
  // BUG-1300：用户已选定某一帧 ⇒ 直读 `/sprite/frame/N` 就是唯一真源。
  // 再去异步抽一帧会把选中的图覆盖成「10% 位置的另一帧」（用户报的换图不对）。
  if (detail.coverFrameIndex != null) return null
  // BUG-250：无字节条目的 /raw 实测必 404，发请求只制造失败。
  if (detail.coverHasBytes === false) return null
  // 后端显式登记的封面条目优先；它不是分集时也要能抽（故 canProbe 由调用方兜底）。
  const fromCover =
    detail.coverKind === 'video' && detail.coverItemId != null ? detail.coverItemId : null
  if (fromCover != null && canProbe(fromCover)) return fromCover
  // 否则退到第一条可解码的视频分集（图片集不抽帧）。
  for (const ep of detail.episodes ?? []) {
    if (ep.kind === 'photo' || !ep.itemId) continue
    if (canProbe(ep.itemId)) return ep.itemId
  }
  return null
}

/**
 * 抽帧位置：**片头 1s 常是黑场**（CDP 实测 `diag_nocover` → 修完第一版左栏仍是纯黑块）。
 * 取时长 10%，夹在 [3s, 30s]：短视频不越过片尾、长视频不拖到剧透段。
 * 无时长（旧引擎不下发）⇒ 3s，比 1s 更可能越过黑场。
 */
export function seriesFrameSeek(durationSec?: number | null): number {
  if (!durationSec || durationSec <= 0) return 3
  return Math.min(Math.max(3, Math.round(durationSec * 0.1)), 30)
}

/**
 * BUG-1122：视频抽帧缓存键，**卡片墙 / 内容卡 / 剧集详情共用**。
 *
 * 原写法刻意「按用途隔离」，理由是卡片墙用 `/raw` + seek 1s 会产出黑帧，
 * 同 key 会把详情的 10% seek 污染掉。BUG-1122 已把所有消费点统一到
 * `/stream` + `seriesFrameSeek()`（≥3s），黑帧来源消失；此时再隔离 key
 * 反而让同一条目被抽两次、两处画面不同。共用一个 key 后，先抽出的帧
 * 由 `lib/poster` 的 `doneCache` 复用，列表与详情逐字同源。
 */
export function seriesFrameKey(itemId: number): string {
  return `v-${itemId}-f10`
}

/**
 * BUG-1122：抽帧执行参数的**唯一真源**。任何 `requestVideoPoster` 调用
 * 都不许再自己拼 `mediaItemUrl` / 写死 1s / 自造 key。
 *
 * - 端点恒为 `mediaItemStreamUrl()`（`/stream`）：`/raw` 实测解出全黑帧
 *   （`docs/design/decisions/episode-frame-poster.md` §1 第二层根因）。
 * - seek 恒由 `seriesFrameSeek()` 给出（≥3s，避开片头黑场）。
 * - key 恒为 `seriesFrameKey()`，保证同条目只抽一次、跨视图复用。
 */
export function seriesFramePlan(
  itemId: number,
  durationSec?: number | null,
  maxW = 480,
): { key: string; src: string; seekTo: number; maxW: number } {
  return {
    key: seriesFrameKey(itemId),
    src: mediaItemStreamUrl(itemId),
    seekTo: seriesFrameSeek(durationSec),
    maxW,
  }
}
