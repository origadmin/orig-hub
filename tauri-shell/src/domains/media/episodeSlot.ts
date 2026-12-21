/**
 * BUG-1394：分集槽位聚合真源。
 *
 * 一个「集」的身份是 `(season, episode_no)`，不是一条裸 `media_episode` 行。
 * BUG-1051 允许同一集拆成多个 `episode_part`（如 E3 part=1 main + part=2 pt），
 * 于是同一集号会出现多条行。UI/播放/删除若直接消费裸行，就会出现：
 *   - E3 在选集器里显示两次（part1/part2 平铺）；
 *   - 附带内容（pt）被当成独立集进入播放序列；
 *   - 删掉 part=1 后 part=2 仍占 E3，表现为「错误集删不掉」。
 *
 * 本模块把「同一集号多行」收敛成「一个槽位 + 若干 part」的唯一真源：
 *   - `aggregateEpisodeSlots(rows)`：按 `(season, episode_no)` 分组，每组挑出
 *     **主条目**（正片 main 优先，否则 part 最小者），挂上全部 parts；
 *   - `slotPrimary(slot)` / `slotContentTypes(slot)` 供 UI、播放、删除共用。
 *
 * 这是纯函数，零 React / 零 API 依赖，供判据真跑。
 */

export interface EpisodeSlotRow {
  id: number
  season: number
  episodeNo: number
  episodePart?: number
  contentType?: string | null
}

export interface EpisodeSlot<T extends EpisodeSlotRow = EpisodeSlotRow> {
  key: string
  season: number
  episodeNo: number
  /** 该集的代表行（正片优先，否则 part 最小）—— UI 聚焦 / 删除目标用。 */
  primary: T
  /** 该集的全部 part 行（按 part 升序，part=0 视为单段）。 */
  parts: T[]
  /** 该集是否含非 main 的附带内容 part。 */
  hasExtra: boolean
}

const partOf = (r: EpisodeSlotRow): number => r.episodePart ?? 0
const isMain = (r: EpisodeSlotRow): boolean => (r.contentType ?? 'main') === 'main'

export function slotKey(season: number, episodeNo: number): string {
  return `${season}:${episodeNo}`
}

/**
 * 按 `(season, episode_no)` 聚合同一号的多 part 行。
 * 主条目挑选：先按「正片 main」优先，再按 part 升序，再按 id 升序（确定性兜底）。
 * 输入顺序不改变输出（稳定排序）。不修改入参。
 */
export function aggregateEpisodeSlots<T extends EpisodeSlotRow>(rows: readonly T[]): EpisodeSlot<T>[] {
  const buckets = new Map<string, T[]>()
  for (const r of rows) {
    const k = slotKey(r.season, r.episodeNo)
    const list = buckets.get(k)
    if (list) list.push(r)
    else buckets.set(k, [r])
  }
  const slots: EpisodeSlot<T>[] = []
  for (const [key, list] of buckets) {
    const parts = [...list].sort((a, b) => partOf(a) - partOf(b) || a.id - b.id)
    const mainParts = parts.filter(isMain)
    const pool = mainParts.length > 0 ? mainParts : parts
    const primary = [...pool].sort((a, b) => partOf(a) - partOf(b) || a.id - b.id)[0]
    slots.push({
      key,
      season: primary.season,
      episodeNo: primary.episodeNo,
      primary,
      parts,
      hasExtra: parts.some((p) => !isMain(p)),
    })
  }
  return slots.sort((a, b) => a.season - b.season || a.episodeNo - b.episodeNo)
}

/** 该集的全部内容类型（去重，稳定序），供附带桶判定。 */
export function slotContentTypes<T extends EpisodeSlotRow>(slot: EpisodeSlot<T>): string[] {
  const out: string[] = []
  for (const p of slot.parts) {
    const ct = p.contentType ?? 'main'
    if (!out.includes(ct)) out.push(ct)
  }
  return out
}

/** 展开该集的所有行（扁平化，供需要逐 part 操作的场景）。 */
export function flattenSlots<T extends EpisodeSlotRow>(slots: readonly EpisodeSlot<T>[]): T[] {
  return slots.flatMap((s) => s.parts)
}
