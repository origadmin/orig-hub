/**
 * 播放时间轴一致性工具（BUG-817）。
 *
 * 合并连播（timeline）模式下：
 *   - 分母 `timeline.total` 是「可播轴」——跳过区间已被压缩掉（Σ 各集可播长度）。
 *   - 因此分子（已播位置）也必须走可播轴：把 `<video>.currentTime`（源内容轴，含跳过
 *     区间）换算成「已播可播秒数」，否则在带跳过区间的集末尾，分子会越过分母 ⇒ 显示
 *     `当前 > 总时长`（如 `40:36 / 37:22`，差值恰为该集的跳过长度）。
 *
 * 非 timeline 模式：分母是源内容轴（含跳过区间的总时长），分子走源内容轴
 * （跳过只影响播放、不影响读数），两轴一致，无需换算。
 */

export interface Seg {
  start: number
  end: number
}

/**
 * 源内容秒 → 本集「已播可播秒数」（可播轴上自 0 起的已播长度）。
 * `played` 为本集可播区间（绝对内容秒，升序不重叠）。`contentSec` 为绝对内容位置
 * （已含锚点偏移）。位于跳过区间内时取该区间前的可播累计，不会把跳过区间算进已播。
 */
export function playedAxisElapsed(played: Seg[], contentSec: number): number {
  if (!played.length || contentSec <= 0) return 0
  let acc = 0
  for (const p of played) {
    if (contentSec <= p.start) break
    acc += Math.max(0, Math.min(p.end, contentSec) - p.start)
  }
  return acc
}

/**
 * 媒体元素时间 → 显示秒（与 `total` 同分母）。
 * - timeline 模式：`usePlayedAxis=true`，`base` = 段的可播轴基准（`timeline.offset`=curSeg.start），
 *   `anchor` = 锚点偏移（`contentOffsetRef.current`，冷缓存深位起转时 > 0），分子 =
 *   `base + 已播可播秒数(本集可播区间, anchor + currentTime*timeScale)`。
 * - 非 timeline 模式：`usePlayedAxis=false`，分子 = `base + currentTime*timeScale`。
 */
export function displayCurrentSeconds(opts: {
  currentTime: number
  timeScale: number
  /** timeline 模式 = 段可播轴基准；非 timeline = contentOffset（含锚点）。 */
  base: number
  /** timeline 模式：本集可播区间；非 timeline 模式：忽略。 */
  played: Seg[]
  /** timeline 模式为 true。 */
  usePlayedAxis: boolean
  /** 锚点偏移（contentOffsetRef.current），timeline 模式下并入绝对内容秒。 */
  anchor?: number
}): number {
  if (!opts.usePlayedAxis || !opts.played.length) {
    return opts.base + opts.currentTime * opts.timeScale
  }
  const absContentSec = (opts.anchor ?? 0) + opts.currentTime * opts.timeScale
  return opts.base + playedAxisElapsed(opts.played, absContentSec)
}
