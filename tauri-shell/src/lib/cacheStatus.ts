import type { CacheStatus, MediaEpisode } from '../api/media'
import type { TgCacheTask } from '../types'

/** 排队/在传：需要看到进度。单一真源，供状态灯、分组聚合与写事件判据共用。 */
export function isCacheActive(status: string): boolean {
  return status === 'queued' || status === 'running'
}

/**
 * BUG-1223：缓存任务刚刚从活跃态进入终态。
 *
 * 这是「字节可能刚落盘」的唯一事件判据：任务记录本身不是字节真值，
 * 但它标记了**必须重读字节真值**的时机。`done` / `failed` / `cancelled`
 * 都算终态 —— 失败/取消也要重读，因为同批次里其它条目可能已经落盘。
 * 本模块只依赖 type-only import，esbuild 转 CJS 后无运行时依赖，
 * verify 脚本可直接加载真实产物做正向/反向证伪。
 */
export function cacheTaskJustFinished(
  prev: { kind?: string; status: string } | undefined,
  next: { kind?: string; status: string },
): boolean {
  if (!prev || prev.kind !== 'cache' || next.kind !== 'cache') return false
  return isCacheActive(prev.status) && !isCacheActive(next.status)
}

/**
 * ★ BUG-845：缓存状态**唯一消费点**（纯函数，无 React 依赖 ⇒ 可被 verify 脚本直接加载做反向证伪）。
 *
 * 后端 `MediaEpisode.cacheStatus` 由 `derive_cache_status()` 一处派生，是单一真源。
 * 前端不再拿 `cacheTasks` 现拼 6 档 —— 旧的病症是「一个字段两个答案」：
 * 界面拿任务记录拼出 6 态，后端只认 `file_path`，播完仍显示「待缓存」。
 * 任务记录在这里只用来补 `queued` / `failed` 这类**实时态**，不定义状态本身。
 *
 * 用户 2026-11-06 原话：「未缓存,待缓存,缓存中,已缓存应该这4个状态吧?现在2个」——
 * `cached / queued / caching / uncached` 四档全部由本函数一处给出。
 *
 * 老后端不下发 `cacheStatus` 时按 last-known 兜底（「取不到 ≠ 没有」）；
 * 该分支是迁移期路径，可被 `verify_cache_status.cjs` 的反向证伪命中。
 */
export function resolveCacheStatus(
  ep: MediaEpisode,
  task: TgCacheTask | null,
): CacheStatus {
  const backend = ep.cacheStatus
  if (backend) {
    // 只有 `uncached`（后端无任何在途事实）才允许任务记录补实时态。
    // `caching` 是后端已证实的「预烤中」，不能被一条排队记录降级成 `queued` ——
    // 否则同一个字段又出现两个答案（verify_cache_status.cjs 的反向断言会抓到）。
    if (backend === 'uncached') {
      if (task?.status === 'queued') return 'queued'
      if (task?.status === 'running') return 'caching'
      if (
        task?.status === 'failed' ||
        task?.status === 'interrupted' ||
        task?.status === 'cancelled'
      ) return 'failed'
    }
    return backend
  }
  // ---- 迁移期兜底（仅老引擎；新字段一旦到位就不参与判定）----
  switch (task?.status) {
    case 'queued':
      return 'queued'
    case 'running':
      return 'caching'
    case 'failed':
    case 'interrupted':
    case 'cancelled':
      return 'failed'
    default:
      // 只用后端已下发的字节事实，不引入第二套字节判据。
      return ep.hasBytes === true ? 'cached' : 'uncached'
  }
}

/** 四态文案的唯一映射（状态灯 / 状态栏共用，不各写一份 switch）。 */
export function cacheStatusWord(
  cs: CacheStatus,
  t: (
    key: string,
    vars?: Record<string, string | number>,
    fallback?: string,
  ) => string,
): string {
  return t(`media.cacheStatus.${cs}`, undefined, cs)
}
