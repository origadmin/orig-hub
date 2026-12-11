/**
 * BUG-1354 / D2：剧集聚合必须区分季。
 *
 * caption 里显式写了季（S1E2 / 第2季第3集 / Season 2 EP3）就取该季；
 * 没写季时归到第 1 季，保持旧行为（不把无季内容凭空造出新季）。
 * 纯函数：不读库、不碰 UI，可脱离 DOM 单测。
 */
export function parseSeasonOf(text?: string | null): number {
  if (!text) return 1
  const s = text.replace(/\s+/g, '')
  const patterns: RegExp[] = [
    /\bS(\d{1,2})\s*E\d{1,4}\b/i,
    /第(\d{1,2})季/,
    /Season[:：]?(\d{1,2})/i,
  ]
  for (const re of patterns) {
    const m = re.exec(s)
    if (!m) continue
    const n = Number(m[1])
    if (Number.isInteger(n) && n >= 1 && n <= 99) return n
  }
  return 1
}

/** 聚合条/筛选共用的槽位键，形如 `2:3`；不能用裸集号当键，否则跨季撞号。 */
export function episodeSlotKey(season: number, episode: number): string {
  return `${season}:${episode}`
}
