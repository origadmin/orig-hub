/**
 * BUG-1382：单元级 EP 提示来源。
 *
 * 相册形态里 EP 号常写在封面 photo 的 caption，而视频成员只有
 * `12月12日(35).mp4` 这类通用文件名。组徽标遍历全单元成员，入库种子却只看视频自身，
 * 两条解析链因此分叉。本文件把「哪一条原文可作为本视频的 EP 提示」收敛成一个纯函数，
 * 批量入库与重归共用；photo 只作提示供体，不占 LandingSeed 行。
 */
import type { TgMonitorFilterHit } from '../../types'
import type { EpisodeParseRules } from './ingestLanding'
import { parseEpisodeRange } from './ingestLanding'

function firstLine(value?: string | null): string {
  return (value ?? '').split(/\r?\n/)[0]
}

interface HintDonor {
  caption: string
  hint: number
  hintEnd: number | null
}

/** 视频自身原文优先；无 EP 提示时，才从同一单元其他成员的 caption 继承。 */
export function episodeHintSourceOfUnit(
  members: readonly TgMonitorFilterHit[],
  video: TgMonitorFilterHit,
  rules: EpisodeParseRules = {},
): string {
  const own = firstLine(video.caption || video.fileName)
  if (parseEpisodeRange(own, rules).hint != null) return own

  const donors: HintDonor[] = []
  for (const m of members) {
    if (m.messageId === video.messageId) continue
    const caption = firstLine(m.caption)
    if (!caption) continue
    const { hint, hintEnd } = parseEpisodeRange(caption, rules)
    if (hint != null) donors.push({ caption, hint, hintEnd })
  }
  // 多个供体同号（封面重复）可合并；不同 EP 属歧义，禁止挑第一条静默落号。
  const first = donors[0]
  if (!first) return own
  const consistent = donors.every(
    (d) => d.hint === first.hint && d.hintEnd === first.hintEnd,
  )
  return consistent ? first.caption : own
}
