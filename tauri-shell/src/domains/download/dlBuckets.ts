import type { DownloadStatusValue } from '../../types'
import type { DlFilter } from '../../nav'

/**
 * 下载域**引擎任务**的树档归属（单一真源，BUG-377）。
 *
 * 为什么要有这个文件：档位语义原先散落在两处各写一份 ——
 * `DownloadPanel` 里的 `engineRows` switch 决定**列表**显示谁，
 * `MainLayout` 里的 `downloads.filter(...)` 决定**侧栏徽标/状态栏**数谁。
 * 两处各写一份条件，改一处就分裂成「徽标 3、列表 0」这种假数据。
 * 现在两者共用本文件，判据 `verify_dl_buckets.mjs` 直接驱动这些纯函数。
 *
 * ## 「已暂停」档的语义 = **所有停止项**（2026-10-22 用户裁定）
 *
 * 用户原话：「全部下载 -> 已暂停没有看到暂停内容（失败、取消、错误），
 * **所有停止项都应该在里面**」。
 *
 * 旧实现只收 `status === 'paused'`，代价是 `error` / `cancelled` / `interrupted`
 * **任何档位都看不见**：不在「下载中」（它们不推进）、不在「已完成」（它们没成），
 * 「已暂停」又不收 ⇒ 用户观感就是「内容丢了」。而 BUG-314 已裁定「取消记录不设
 * 独立树档」（可见性由「全部」承担），所以停止项的家只能是这一档。
 *
 * 档位标签仍叫「已暂停」（用户没要求改名，最小改动）；语义是「非在传、非完成」。
 */

/** 在传：需要看进度。`idle` 是排队前的初态，同样属于「还没结束」。
 *  BUG-567：`resolving`（解析中占位）也是活跃态 —— 记录刚落库、后台正在探测，
 *  必须留在首屏，不能落进「已暂停」。 */
export const ENGINE_ACTIVE: readonly DownloadStatusValue[] = ['downloading', 'queued', 'idle', 'resolving']

/**
 * 已停止：不推进、也不再产生进度 —— 全部收进「已暂停」档。
 *
 * `paused` 是用户主动停的，`error`/`interrupted` 是被动的，`cancelled` 是取消的；
 * 对用户而言都是「这条不在跑了，我要能看见它、能重试/删除」。
 */
export const ENGINE_STOPPED: readonly DownloadStatusValue[] = [
  'paused',
  'error',
  'cancelled',
  'interrupted',
]

/**
 * BUG-565：「失败」档 = 停止项的**子集视图**（error / interrupted）。
 *
 * 与 FluxDown 侧栏独立「失败」入口同形（用户 2026-10-29 点名参照），但刻意做成
 * **子集而非互斥拆分**：`error`/`interrupted` 仍留在 `paused` 档里，不挪走、不改
 * `paused` 语义。理由：2026-10-22 用户裁定「已暂停 = 所有停止项（失败/取消/错误）」
 * 的核心承诺是「任何停止项至少一个档可见」—— 互斥拆分会让 `paused` 档少掉错误行，
 * 正是 BUG-314 反复撤销的「分区重排」副作用。子集视图给用户一个直达错误的入口，
 * 同时不破坏既有可见性。`cancelled` 是用户主动取消、不是「失败」，故不收。
 */
export const ENGINE_FAILED: readonly DownloadStatusValue[] = ['error', 'interrupted']

/**
 * 引擎任务的**列表分区**（BUG-295）。
 *
 * 用户原话「下载中任务找不到，感觉还是要置顶。内容太多了」——「找不到」的机制是
 * 双层：①「在传」的语义集合漏了 `interrupted`（重启后 running→interrupted 就掉出
 * 第一屏）；② 116 行扁平列表没有分区，用户无法一眼数出「还有几件要处理」。
 *
 * 这里只做**呈现层**的分区，不改 `CACHE_TASK_ACTIVE_STATES` / `ENGINE_ACTIVE`
 * 这类被入队去重与运行判据依赖的契约常量：
 *   - `active`  在传（要跟进度）；
 *   - `action`  待处理（中断 / 失败 / 已暂停 —— 必须有人点重试或恢复）；
 *   - `settled` 已结束（完成 / 取消 —— 只作历史）。
 */
export type DlSection = 'active' | 'action' | 'settled'

/** 待处理：不推进、且**用户有动作可做**的状态（`cancelled` 不算，它已结束）。 */
export const ENGINE_ACTIONABLE: readonly DownloadStatusValue[] = [
  'interrupted',
  'error',
  'paused',
]

/** 引擎任务归入哪个列表分区（BUG-295：未知状态归「待处理」，绝不从所有分区消失）。 */
export function engineSection(status: DownloadStatusValue): DlSection {
  if (ENGINE_ACTIVE.includes(status)) return 'active'
  if (status === 'completed' || status === 'cancelled') return 'settled'
  // 余下 = ENGINE_ACTIONABLE ∪ 未知状态。未知状态进「待处理」而不是静默丢弃：
  // 它既没跑完也不在传，正是需要用户看见的那一类。
  return 'action'
}

/** 引擎任务是否属于该树档。 */
export function engineInBucket(status: DownloadStatusValue, f: DlFilter): boolean {
  switch (f) {
    case 'running':
      return ENGINE_ACTIVE.includes(status)
    case 'paused':
      return ENGINE_STOPPED.includes(status)
    case 'failed':
      // BUG-565：停止项子集视图，见 ENGINE_FAILED 注释（paused 语义不变）。
      return ENGINE_FAILED.includes(status)
    case 'done':
      return status === 'completed'
    case 'all':
    default:
      // 未知状态也归「全部」：宁可多显示一条，也不能让它从所有视图里消失。
      return true
  }
}

/** 该档下的引擎任务行（列表与徽标共用，保证「数出来的 = 筛出来的」）。 */
export function engineRowsInBucket<T extends { status: DownloadStatusValue }>(
  items: readonly T[],
  f: DlFilter,
): T[] {
  return items.filter((d) => engineInBucket(d.status, f))
}

/** 该档下的引擎任务数（侧栏徽标 / 状态栏读数用）。 */
export function countEngineBucket<T extends { status: DownloadStatusValue }>(
  items: readonly T[],
  f: DlFilter,
): number {
  let n = 0
  for (const d of items) if (engineInBucket(d.status, f)) n += 1
  return n
}
