/**
 * BUG-1391：TG 命中工作台统计读数唯一真源（2026-12-22）。
 *
 * 纯函数、无 React / DOM / API 依赖，供 `TgFilterPanel` 与验收脚本共用。
 * 单一根因：剧集条 count、工具行 data-visible/data-total、空态原因曾各自
 * 从过滤前 `units` 派生，导致「统计还在、点进去没数据」。
 *
 * 本文件把所有统计读数接到同一条派生链：
 *   units → scope（施加无媒体默认隐藏）→ episodeCounts（scope 的季集分布）
 *        → visible（scope 再施加 episodeChip / 登记态 / 字节态）
 *        → emptyReason（真实过滤状态）
 *
 * 约束：剧集条是「选季集」的入口，它的 count 必须基于**未选季集**的 scope，
 * 否则选中后各槽自指归零；点击某槽后的可见行数 = 该槽 count（其余开关不变）。
 */
import { hasIngestableMedia } from './filterMedia'

export interface CountMemberLike {
  type?: string | null
  mimeType?: string | null
  caption?: string | null
  downloaded?: boolean
  registered?: boolean
}

export interface CountUnitLike {
  key: string
  /** 该单元命中的季集槽键，形如 `1:3`（episodeSlotKey 真源）。 */
  slots: readonly string[]
  members: readonly CountMemberLike[]
}

export interface CountInput {
  units: readonly CountUnitLike[]
  /** 关键词 chip（含输入框草稿），与 `chipMatchesUnit` 同一 AND 口径。 */
  keywordChips?: readonly string[]
  episodeChip?: string | null
  showNoMediaUnits?: boolean
  onlyRegistered?: boolean
  onlyMissing?: boolean
  registeredUnsupported?: boolean
}

export interface EpisodeCount {
  key: string
  count: number
}

export type EmptyReason = 'no_hits' | 'filtered_empty' | 'all_registered' | 'all_present' | null

export interface FilterCountsResult {
  /** 统计基准集：施加无媒体默认隐藏后的单元数（剧集条与 data-total 的分母）。 */
  scope: number
  /** 当前可见单元数（data-visible）。 */
  visible: number
  /** 季集条计数：scope 内每个槽的单元数，按槽键排序。 */
  episodeCounts: EpisodeCount[]
  /** 空态原因；非空列表恒为 null。 */
  emptyReason: EmptyReason
}

/**
 * 统计口径归一。顺序固定：scope → episodeCounts → visible → emptyReason。
 * 任何一处读数不得绕过本函数直读 `units.length`。
 */
export function resolveFilterCounts(input: CountInput): FilterCountsResult {
  const {
    units,
    keywordChips = [],
    episodeChip = null,
    showNoMediaUnits = false,
    onlyRegistered = false,
    onlyMissing = false,
    registeredUnsupported = false,
  } = input

  // BUG-1391 复报：关键词 chip / 草稿是可见集的一等收敛条件，统计基准集必须同步施加，
  // 否则 data-total / 剧集条 count 停在过滤前全集（截图「5/76 条」的空收集）。
  // 与 `chipMatchesUnit` 同一口径：caption 折叠 ASCII 大小写、按 chip 全 AND。
  const foldAscii = (s: string | null | undefined) =>
    String(s ?? '').replace(/[A-Z]/g, (c) => c.toLowerCase())
  const chipText = (u: CountUnitLike) => u.members.map((m) => foldAscii(m.caption)).join('\n')

  // 1) 统计基准集：无媒体单元默认隐藏（D3-A），显式查看时回到全集；关键词 chip 恒施加。
  //    注意：这里**不**施加 episodeChip——剧集条是选季集入口，计数须基于未选季集。
  const scopeUnits = units.filter((u) => {
    if (!showNoMediaUnits && !hasIngestableMedia(u as never)) return false
    if (!keywordChips.every((chip) => chipText(u).includes(foldAscii(chip)))) return false
    return true
  })

  // 2) 季集条计数：从 scope 派生，与点击后的可见行数同一集合。
  const slotCounts = new Map<string, number>()
  for (const u of scopeUnits) {
    for (const slot of u.slots) {
      slotCounts.set(slot, (slotCounts.get(slot) ?? 0) + 1)
    }
  }
  // BUG-1387 二次 NG：槽键 `season:episode` 必须按两段数值排序，与 episodeSlotKey
  // 的上游 `a.season - b.season || a.n - b.n` 同序。字符串 localeCompare 会把
  // 1:10 排到 1:2 前、1:9 排最后（用户截图「S1E1 S1E10 … S1E9」即此回退）。
  const slotOrder = (key: string): [number, number] => {
    const [season, episode] = key.split(':').map(Number)
    return [season || 0, episode || 0]
  }
  const episodeCounts = [...slotCounts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => {
      const [as, ae] = slotOrder(a.key)
      const [bs, be] = slotOrder(b.key)
      return as - bs || ae - be
    })

  // 3) 可见集：scope 再施加季集 / 登记态 / 字节态（与 TgFilterPanel 的 visibleUnits 同序）。
  const visibleUnits = scopeUnits.filter((u) => {
    if (episodeChip !== null && !u.slots.includes(episodeChip)) return false
    if (onlyRegistered && !registeredUnsupported && !u.members.every((m) => m.registered === true)) return false
    if (onlyMissing && !u.members.some((m) => m.downloaded !== true)) return false
    return true
  })

  // 4) 空态原因：按真实过滤状态分支，不把「全下载」当万能解释。
  let emptyReason: EmptyReason = null
  if (visibleUnits.length === 0 && units.length > 0) {
    if (onlyMissing) emptyReason = 'all_present'
    else if (onlyRegistered) emptyReason = 'all_registered'
    else if (episodeChip !== null || !showNoMediaUnits || scopeUnits.length === 0) emptyReason = 'filtered_empty'
    else emptyReason = 'no_hits'
  } else if (units.length === 0) {
    emptyReason = 'no_hits'
  }

  return {
    scope: scopeUnits.length,
    visible: visibleUnits.length,
    episodeCounts,
    emptyReason,
  }
}
