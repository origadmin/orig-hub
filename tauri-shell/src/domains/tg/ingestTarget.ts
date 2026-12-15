/**
 * BUG-1378：入库弹窗目标剧集的预选真源。
 *
 * 用户 2026-12-16 裁定：从「筛选 → 入库」进入时，筛选名对应的同名剧集必须优先于
 * 同 chat+组的上次入库记忆。BUG-595 的 localStorage 记忆只是便利预选：只有默认
 * 标题在剧集目录里没有精确同名候选时才回落，不能把筛选入库钉到上次剧集。
 */
export interface IngestTargetCandidate {
  id: number
  title: string
}

/**
 * 从剧集目录里挑预选目标：`defaultName` 精确同名 > `memoryTitle` 记忆同名 > 不选。
 * 不改入参；同名比较按 trim 后的完整字符串，不做模糊匹配。
 */
export function pickIngestTarget<T extends IngestTargetCandidate>(
  rows: readonly T[],
  defaultName: string | null | undefined,
  memoryTitle: string | null | undefined,
): T | null {
  const wanted = defaultName?.trim() ?? ''
  const same = wanted ? rows.find((row) => row.title === wanted) : undefined
  if (same) return same
  const remembered = memoryTitle?.trim() ?? ''
  return remembered ? rows.find((row) => row.title === remembered) ?? null : null
}
