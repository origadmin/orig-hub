/**
 * 缓存入库的「标题猜测」纯函数（BUG-1201 / M6-3，2026-11-30）。
 *
 * 用户裁定：多个组、每组 1..N 个视频时，组标题 / 批次默认标题必须来自
 * **清理后的公共标题**，不能把纯集号 caption（如 `EP23`）当剧名。
 *
 * 本文件不新增正则口径：集号 / 推广语 / 装饰器的清理统一复用
 * `lib/titleClean.ts::cleanTitle()`（BUG-264 唯一实现）。禁止在
 * `TgPanel.tsx` / `TgFilterPanel.tsx` 再写第二套「标题 → 剧名」逻辑。
 */
import { cleanTitle } from '../../lib/titleClean'

/** caption / fileName 只取首行：TG 相册 caption 后续行是弹尾，不是剧名。 */
function firstTitleLine(raw: string | null | undefined): string {
  return (raw ?? '').split(/\r?\n/)[0].trim()
}

/**
 * 从单条 caption / fileName 猜剧名。
 *
 * - 清理结果非空 ⇒ 返回清理后的标题（即使与原文相同，说明本来就是干净标题）。
 * - `cleanTitle().fellBack=true`（剥完为空，例如 `EP23` / `EP23 原档`）⇒ 返回 `fallback`。
 * - 空输入 ⇒ 返回 `fallback`。
 */
export function guessIngestTitle(
  raw: string | null | undefined,
  fallback = '',
): string {
  const line = firstTitleLine(raw)
  if (!line) return fallback
  const result = cleanTitle(line)
  if (result.fellBack || !result.text) return fallback
  return result.text
}

/**
 * 多组批次默认标题。
 *
 * 用户显式筛选词（`filter.keyword || filter.label`）优先级最高；只有它为空时，
 * 才从各组的清理标题里取出现次数最多的候选（平票取首次出现）。
 * 全空时返回 ''，由调用方提示用户手填，不编造标题。
 */
export function guessBatchTitle(
  fallback: string,
  candidates: readonly string[],
): string {
  const explicit = fallback.trim()
  if (explicit) return explicit

  const counts = new Map<string, number>()
  const order: string[] = []
  for (const raw of candidates) {
    const title = guessIngestTitle(raw)
    if (!title) continue
    if (!counts.has(title)) order.push(title)
    counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  if (order.length === 0) return ''

  let best = order[0]
  let bestCount = counts.get(best) ?? 0
  for (const title of order.slice(1)) {
    const count = counts.get(title) ?? 0
    if (count > bestCount) {
      best = title
      bestCount = count
    }
  }
  return best
}
