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
 * 引擎任务的**列表分区**（BUG-295 建立，2026-12-01 用户裁定改为三阶段）。
 *
 * ## 三阶段的定义（用户 2026-12-01 原话）
 *
 * > 「现在排序逻辑存在严重问题和错误. 3阶段: 下载中,等待中,暂停/错误.
 * >   每阶段按照时间倒序排列.」
 *
 * 追问「已完成/已取消放哪」时用户裁定：**并入第三阶段，与暂停/错误同级**。
 *
 * 因此阶段是**互斥三值**，不是旧的 active/action/settled 三档：
 *   - `downloading` 下载中 —— 真在传字节，有进度可看；
 *   - `waiting`     等待中 —— 已入队但还没轮到（排队），没有进度可看；
 *   - `stopped`     其余全部 —— 已暂停 / 错误 / 已完成 / 已取消。
 *
 * ## 与旧 active/action/settled 的差别（为什么必须改，不是改名）
 *
 * 旧模型把 `queued` 塞进 `active`（「在传」）—— 于是「下载中」档里混着一堆
 * 进度条动都没动的排队行，用户看到的是「下载中 12 个」但只有一个在跑，这正是
 * 他说的「排序逻辑存在严重问题和错误」的直接来源。排队和在传是**两种可见性
 * 需求**：在传要看速度和进度，排队要知道「还要等几个」。
 *
 * 旧模型还把 `completed`/`cancelled` 摘去 `settled`（独立第三组），于是失败行和
 * 已完成行分处两组 —— 用户裁定把它们**同级混排**在第三阶段，靠时间倒序区分
 * 「刚完成的」和「刚失败的」，不再用阶段边界替用户做优先级判断。
 *
 * 这里只做**呈现层**的分区，不改 `CACHE_TASK_ACTIVE_STATES` / `ENGINE_ACTIVE`
 * 这类被入队去重与运行判据依赖的契约常量。
 */
export type DlSection = 'downloading' | 'waiting' | 'stopped'

/** 阶段标题（渲染用；`null` = 不显示标题）。顺序即渲染顺序。 */
export const DL_SECTION_ORDER: readonly DlSection[] = ['downloading', 'waiting', 'stopped']

/** 待处理：不推进、且**用户有动作可做**的状态（`cancelled` 不算，它已结束）。 */
export const ENGINE_ACTIONABLE: readonly DownloadStatusValue[] = [
  'interrupted',
  'error',
  'paused',
]

/**
 * 引擎任务归入哪个阶段。
 *
 * 未知状态进 `stopped` 而不是静默丢弃：它既没跑完也不在传，正是需要用户看见的
 * 那一类（沿用 BUG-295 的兜底判据）。
 */
export function engineSection(status: DownloadStatusValue): DlSection {
  // `resolving` = 正在解析直链，已经在干活了，属于「下载中」而不是「等待中」
  // （BUG-567 的语义：占位记录已落库、后台正在探测，用户看得到它在动）。
  if (status === 'downloading' || status === 'resolving') return 'downloading'
  // `idle` 是排队前的初态，与 `queued` 同语义：都在等，都不推进字节。
  if (status === 'queued' || status === 'idle') return 'waiting'
  return 'stopped'
}

/**
 * 阶段内排序用的时间戳（**秒**，引擎与 TG 统一到秒）。
 *
 * 用户 2026-12-01 裁定：阶段内按**最后更新时间**倒序。
 *
 * 为什么不用创建时间：创建时间在整个生命周期里不变，一个在传的文件排到列表
 * 首位之后，用户永远看到同一批行霸占前面；用最后更新时间，最近有动作的浮上
 * 来，符合「我刚点的那条应该在最上面」。
 *
 * 排序必须**稳定**：`updated_at` 相同的两条不能因为比较返回 0 就按引擎内部顺序
 * 漂移（同一份数据两次渲染行序不同 = 用户观感「列表在自己跳」）。调用方用
 * `id` 兜底，见 `sortSection`。
 */
export function engineSortTime(d: { updated_at?: number; added_at?: number }): number {
  // `updated_at` 缺失（旧记录 / 某些路径不写）时回退 `added_at` —— 不能回退 0，
  // 那会把这条行整体压到最底，看起来像「它从没被更新过」。
  return d.updated_at ?? d.added_at ?? 0
}

/**
 * 一个阶段内的行**时间倒序**排序（就地返回新数组，不改入参）。
 *
 * `tieBreak` 是同一时刻的定序键：引擎用 `id`、入库用 `key`，两条数据都拿得到
 * 稳定字符串。没有它，`updated_at` 并列的行序取决于底层遍历顺序 —— 每次轮询
 * 拉回来的数组顺序未必一样，界面于是「自己跳」。
 */
export function sortSection<T>(
  rows: readonly T[],
  timeOf: (r: T) => number,
  tieBreak: (r: T) => string,
  /** 可选优先级键（BUG-1335）：越大越靠前；不传 = 全部 0，旧调用行为不变。 */
  priorityOf: (r: T) => number = () => 0,
): T[] {
  return [...rows].sort((a, b) => {
    /* ★ BUG-1335：同一阶段内，被置顶（priority>0）的算“更靠前”——与引擎队列
       `CACHE_TASK_QUEUE_ORDER = priority DESC, id ASC` 同向。此前展示层只按时间倒序，
       用户「设了高优先级还排最后」即源于此。终态任务 priority 已归零，不影响完成档。 */
    const dp = priorityOf(b) - priorityOf(a)
    if (dp !== 0) return dp
    const dt = timeOf(b) - timeOf(a)
    if (dt !== 0) return dt
    return tieBreak(a).localeCompare(tieBreak(b))
  })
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
