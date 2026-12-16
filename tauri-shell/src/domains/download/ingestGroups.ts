import type { GroupManifest, TgCacheTask } from '../../types'
import type { DlFilter } from '../../nav'
import { t } from '../../i18n'
// BUG-1223：活跃态/终态判据单一真源在 lib/cacheStatus.ts（无 React 依赖、可被判据直载）。
import { isCacheActive } from '../../lib/cacheStatus'
export { isCacheActive }

/**
 * TG 入库任务的**聚合层**（BUG-300 / M3 修正）。
 *
 * 为什么要有这一层：`cache_task` 是**一次入库操作**的记录，不是内容对象。
 * 同一批内容被重复点入库，库里就会留下多条 `itemKey` 相同的行 —— 实测
 * 137 条任务只有 104 个键，最多的键重复 7 次。按原始任务行平铺，用户会把
 * 「同一内容的 7 次入库」读成 7 个不同任务；而另一端把每条消息单列，又退化成
 * 「把种子里的每个文件都当顶层行」。
 *
 * BT 类比（本缺陷的判据来源）：种子是一个顶层行，里面的文件是明细；
 * 重复下载同一内容合并为一个种子。故这里把**同键的批次合并为一个入库对象**：
 * `latest` 代表当前状态，其余进 `history` 折叠展示；条目级明细（文件清单）
 * 由展开时按任务 id 拉取（BUG-296 组清单）。
 *
 * 纯函数、无 React 依赖 —— 排序与合组都能被单测直接驱动。
 */

/** `cache_task` 原生状态词。 */
export type CacheStatus = TgCacheTask['status']

/** 一个入库对象（= BT 里的一个种子）。 */
export interface IngestGroup {
  /** 聚合键（`cache_task.itemKey`）；空键回退任务 id，保证唯一。 */
  key: string
  /** 代表任务 = 同键里**最需要关注**的一条（有活跃取最新活跃，否则取最新；BUG-318）。 */
  latest: TgCacheTask
  /** 同键的其余历史批次（新→旧）。 */
  history: TgCacheTask[]
  /** 该对象被入队的次数（= 1 + history.length）。 */
  runs: number
}

/**
 * 待处理：失败 / 中断。
 *
 * 它们不是「已结束」而是**停滞的在途**（TG 无真续传，只能整任务重跑），
 * 不摊在概览里用户就不知道有活卡住了。
 */
export function isCacheStalled(status: string): boolean {
  return status === 'failed' || status === 'interrupted'
}

/** 已结束且无需处理。 */
export function isCacheSettled(status: string): boolean {
  return status === 'done' || status === 'cancelled'
}

/**
 * 「已优先」是否成立 —— **前端唯一判据**（BUG-396 收口）。
 *
 * 用户裁定：任务一旦离开队列（终态：done/cancelled/failed/interrupted），它就
 * **没有优先状态** —— 排序只对还排得上队的东西有意义，跑完的行挂个「优先」是
 * 界面在撒谎。此前三个呈现面各自写 `priority > 0`（有的加 `isCacheSettled`
 * 门控、有的没加），同一份数据两种读法 ⇒ 修一处漏一处。现在只有这一处判：
 *
 *   `priority > 0` **且**任务仍在队列里（`queued`/`running`）。
 *
 * 与后端 `cache::prioritizable`、启动迁移 `migrate_cache_task_priority` 的终态
 * 口径一致：三者对同一行的回答必须相同。
 */
export function hasPriorityPin(status: string, priority = 0): boolean {
  return priority > 0 && isCacheActive(status)
}

/**
 * 已停止 = **非在传、非完成**（BUG-377，2026-10-22 用户裁定）。
 *
 * 用户原话：「全部下载 -> 已暂停没有看到暂停内容（失败、取消、错误），
 * **所有停止项都应该在里面**」。
 *
 * 写成「取反」而不是「列举 failed/interrupted/cancelled」：后端将来多一个终态词
 * （历史上就新增过 `interrupted`，BUG-319），列举式会静默漏掉它 ⇒ 那条记录
 * 既不在在传、也不在完成、也不在停止 ⇒ 从所有视图消失。取反式天然兜住新词。
 */
export function isCacheStopped(status: string): boolean {
  return !isCacheActive(status) && status !== 'done'
}

/**
 * 排行序：与引擎侧**共用同一套三阶段**（2026-12-01 用户裁定）。
 *
 * > 「3阶段: 下载中,等待中,暂停/错误. 每阶段按照时间倒序排列.」
 *
 * 引擎侧的真源是 `dlBuckets.ts::engineSection`；这里必须与它**同形**，否则
 * 同一次渲染里 engine 行和 TG 入库行会落在不同阶段分组中，用户看到「入库的
 * 在传任务被排到下载中组的末尾」这类错位。
 *
 * 三档而不是旧的四档（0 在传 / 1 暂停取消 / 2 停滞 / 3 完成）：
 *   - `0` 下载中 —— `running`（TG 侧没有「解析中」这种中间态）；
 *   - `1` 等待中 —— `queued`（已入队没轮到）；
 *   - `2` 其余 —— 暂停 / 取消 / 失败 / 中断 / 已完成，**同级混排**。
 *
 * BUG-944 / BUG-947 当年为了「暂停项和刚取消的项不要沉底」单独切出的 1/2/3 档，
 * 现在由「第三阶段不分档 + 阶段内按 `updatedAt` 倒序」统一解决：最后一次写操作
 * （取消 / 暂停）自然把它顶到第三阶段首位，而不需要额外档位来表达「它最近动过」。
 */
export function rank(status: string): number {
  if (status === 'running') return 0
  if (status === 'queued') return 1
  return 2
}

/**
 * 按 `itemKey` 聚合成入库对象，并按「活跃 → 停滞 → 新→旧」排序。
 *
 * 排序键与服务端 `merge()` 的口径一致（在途优先、时间倒序、键定序），
 * 避免前端再排一套导致行序在两次请求间抖动。
 *
 * **代表任务（`latest`）的选取（BUG-318）**：有活跃（queued/running）的同键批次时，
 * 取**最新的活跃**作代表；否则取最新。不能无条件按 `updatedAt` 取最新 —— 终态行
 * 被「取消优先」等写操作 bump `updated_at`（orig-tg `store.rs::set_cache_task_priority`）
 * 后，更早入队的活跃任务会不再是「最新」，被掩蔽进 `history`：组行显示终态、
 * 「下载中」档看不到它、行上没有「取消」按钮 —— 用户观感即「数据/控制丢失」。
 */
export function groupIngestTasks(tasks: TgCacheTask[]): IngestGroup[] {
  const buckets = new Map<string, TgCacheTask[]>()
  for (const t of tasks) {
    const key = t.itemKey?.trim() || `tg:${t.id}`
    const list = buckets.get(key)
    if (list) list.push(t)
    else buckets.set(key, [t])
  }

  const groups: IngestGroup[] = []
  for (const [key, list] of buckets) {
    const sorted = [...list].sort((a, b) => {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return b.id - a.id
    })
    const active = sorted.filter((t) => isCacheActive(t.status))
    const rep = active.length > 0 ? active[0] : sorted[0]
    const history = sorted.filter((t) => t !== rep)
    groups.push({ key, latest: rep, history, runs: sorted.length })
  }

  groups.sort((a, b) => {
    const byRank = rank(a.latest.status) - rank(b.latest.status)
    if (byRank !== 0) return byRank
    /* ★ BUG-1335：等待中档内按 priority 降序，与引擎队列 `CACHE_TASK_QUEUE_ORDER`
       （`priority DESC, id ASC`）同向 —— 用户「设了高优先级还排最后」的根因是此前
       展示排序完全不含 priority，与后台执行顺序分叉。终态任务 priority 已被迁移归零，
       故本键只作用于仍在排队的任务。 */
    const byPriority = (b.latest.priority ?? 0) - (a.latest.priority ?? 0)
    if (byPriority !== 0) return byPriority
    if (b.latest.updatedAt !== a.latest.updatedAt) {
      return b.latest.updatedAt - a.latest.updatedAt
    }
    return a.key.localeCompare(b.key)
  })

  return groups
}

/**
 * itemKey（`g:{chat}:{group}` / `m:{chat}:{msg}` / `b:{chat}:{first}`）→ 人话。
 *
 * 它是**存储层的定位键**，不是给用户看的；服务端标题缺失时前端才需要它兜底，
 * 这里只做展示层翻译，真源不变。
 */
export function describeItemKey(key: string): string {
  const m = /^([gmb]):(-?\d+):(.+)$/.exec(key)
  if (!m) return key
  const [, prefix, chat, tail] = m
  // BUG-141：展示文案走 i18n —— 此前是中文字面量，切 en-US 时这一行仍显示中文，
  // 与周围英文混排（调用方 IngestGroupRow / IngestDetailSheet 均用 useTranslation
  // 订阅语言，切换后会重渲染，所以这里用裸 t() 是安全的）。
  const kind =
    prefix === 'g'
      ? t('download.ingest.kindAlbum')
      : prefix === 'b'
        ? t('download.ingest.kindBatch')
        : t('download.ingest.kindMessage')
  return t('download.ingest.itemKeyLine', { kind, tail, chat })
}

/**
 * BUG-1380：`m:` / `g:` / `b:` 是缓存任务的**存储定位键**，不是内容标题。
 *
 * daemon `cache_view()` 在无标题时把 `item_key` 填进 `name`，前端 `toCacheTask()`
 * 又原样抄成 `title`。旧 `ingestDisplayName()` 只判「非空」，于是把裸键当用户标题。
 * 这里把「看起来像定位键」识别出来，交回 `describeItemKey()` 翻成人话；
 * `itemKey` 字段本身仍是聚合 / 定位真源，不受影响。
 */
export function isStorageLocatorKey(value: string | null | undefined): boolean {
  return /^[gmb]:-?\d+:.+$/.test((value ?? '').trim())
}

/** 入库对象标题：内容标题优先；定位键与空标题都回落人话定位行。 */
export function ingestDisplayName(task: TgCacheTask): string {
  const title = (task.title ?? '').trim()
  if (title && !isStorageLocatorKey(title)) return title
  // BUG-141：兜底文案同样走 i18n（原「未知内容」是硬编码中文）。
  return describeItemKey(task.itemKey ?? '') || t('download.ingest.unknownContent')
}

/**
 * BUG-1380：明细条目的标题 / 文件名兜底。
 *
 * `caption` / `fileName` 都没有时，**不存在文件名**——消息号 `#<id>` 是来源锚点，
 * 放进文件名列会让人误以为真的下载到了这个文件。此处如实说「未获取到文件名」，
 * 来源坐标仍由行内「查看来源」按钮承载。
 */
export function ingestEntryTitle(
  caption: string | null | undefined,
  fileName: string | null | undefined,
): string {
  for (const raw of [caption, fileName]) {
    const text = (raw ?? '').trim()
    if (text) return text
  }
  return t('download.ingest.entryNoName')
}

/**
 * BUG-793：条数的**唯一真源**。
 *
 * 用户 2026-11-04 原文「这里显示已下载8条,但是下载总览中显示 0/9」——
 * 同一个入库对象在两处报出互相矛盾的「条数」：明细 Sheet 用清单条目的
 * `hasBytes`（字节事实，8/9），折叠行用 `cache_task.done/total`（**本批次
 * 任务计数**，排队时为 0/9）。两个维度都叫「条数」，界面就把它们读成同一个数。
 *
 * 裁定：**「已下载几条」只认字节事实，且只允许一个出口** —— 明细 Sheet 拿到
 * 逐条清单时才有资格输出 `done/pending`；折叠行没有清单（也不该为每行再发一次
 * 请求，BUG-241），只报 `total`。这样「完成数」不再有第二个口径，`0/9` 这种
 * 由任务计数冒充的读数在结构上不可表达。
 *
 * 两处都调这一个函数，不许各自再算一遍。
 */
/**
 * 判别联合（不是三个可空的 number）：有清单时 `done/pending` 必然同时是数字，
 * 无清单时必然同时是 null。让 `counts.done === null` 这一判据在 TS 里真能收窄，
 * 否则插值传 `number | null` 给 `t()` 会编译失败（或被人随手 `?? 0` 掩盖成假数）。
 */
export type IngestEntryCounts =
  | { total: number; done: null; pending: null }
  | { total: number; done: number; pending: number }

export function ingestEntryCounts(
  latest: TgCacheTask,
  manifest: GroupManifest | null,
): IngestEntryCounts {
  if (!manifest) return { total: latest.total, done: null, pending: null }
  const total = manifest.entries.length
  const done = manifest.entries.filter((e) => e.hasBytes).length
  return { total, done, pending: total - done }
}

/**
 * BUG-947：入库字节读数的**唯一真源**（「全部下载」折叠行 + 明细 Sheet 共用）。
 *
 * 后端 `orig-media/src/routes.rs::task_with_progress` 对同一份 `cache_dl_progress`
 * 下发两把尺子：`progressBytes/progressBytesTotal` 是字节心跳（总量未知也如实下发，
 * 只是把 total 置 null），`itemBytes/itemBytesTotal` 是条目内进度（要求 total>0）。
 * 此前列表行只认后者、明细 Sheet 只认前者 ⇒ 两个面对同一任务算出两套读数；
 * 叠加 `IngestGroupRow` 里 `??` 与 `?:` 混用不加括号的优先级陷阱，列表行的绿条
 * 实际画的是 `done/total`（**任务计数口径**，BUG-793 已裁定不得冒充字节/条数），
 * 于是「明细快完成、列表条一小截」。
 *
 * 收敛为一个纯函数：字节心跳优先、旧口径回退；`total === null` 表示服务端显式
 * 「总量未知」，前端据此只报「已接收 X」而不拿 0 当分母（BUG-221 纪律）。
 */
export interface IngestByteReading {
  bytes: number
  /** `null` = 总量未知；不是 0，不参与百分比计算。 */
  total: number | null
}

export function ingestByteReading(task: TgCacheTask): IngestByteReading | null {
  if (typeof task.progressBytes === 'number') {
    return {
      bytes: task.progressBytes,
      total:
        typeof task.progressBytesTotal === 'number' && task.progressBytesTotal > 0
          ? task.progressBytesTotal
          : null,
    }
  }
  if (typeof task.itemBytes === 'number') {
    return {
      bytes: task.itemBytes,
      total:
        typeof task.itemBytesTotal === 'number' && task.itemBytesTotal > 0
          ? task.itemBytesTotal
          : null,
    }
  }
  return null
}

/**
 * BUG-947：入库进度百分比的**唯一真源**，两处进度条都必须调这一个函数。
 *
 * 优先级：字节读数（有 total）→ 条目数占比；全程 clamp 到 0..100。
 * 字节优先的理由见 `download-progress.md §2` / `download-row.md §3.1`：条目数
 * 只在条目边界跳一次，一条 200MB 视频传几分钟期间条子全程冻结（BUG-181）。
 * 与 `ingestEntryCounts` 同一手法 —— 两个呈现面共用一份判据，结构上杜绝再分叉。
 */
export function ingestProgressPct(task: TgCacheTask): number {
  const reading = ingestByteReading(task)
  if (reading?.total != null && reading.total > 0) {
    return Math.min(100, Math.max(0, (reading.bytes / reading.total) * 100))
  }
  return task.total > 0
    ? Math.min(100, Math.max(0, (task.done / task.total) * 100))
    : 0
}

/** 概览口径（「笼统的数据」）：一批内容算**一个对象**，不是 N 条记录。 */
export interface IngestOverview {
  /** 全部入库对象数 */
  total: number
  /** 在传（queued | running） */
  active: number
  /** 待处理（failed | interrupted） */
  stalled: number
  /** 已完成 */
  done: number
  /** 已取消 */
  cancelled: number
}

export function summarizeGroups(groups: IngestGroup[]): IngestOverview {
  const o: IngestOverview = {
    total: groups.length,
    active: 0,
    stalled: 0,
    done: 0,
    cancelled: 0,
  }
  for (const g of groups) {
    const s = g.latest.status
    if (isCacheActive(s)) o.active += 1
    else if (isCacheStalled(s)) o.stalled += 1
    else if (s === 'done') o.done += 1
    else o.cancelled += 1
  }
  return o
}

/**
 * 该入库对象**真实具备**的动作（与 daemon `actions_for` / 缓存管理面板同口径）。
 *
 * - 活跃（queued/running）→ 取消（orig-tg `DELETE /api/tg/cache/tasks/:id`）；
 * - 停住（failed/interrupted）→ **重试 + 取消**（BUG-976）：它们不是终点，一次重试
 *   就能复活；取消把它们推到 `cancelled` 终态（记录保留、仍可重试），与「删除」严格
 *   区分 —— 用户选中失败行点取消是合法诉求，不该被一句「未在传输队列中」挡回；
 * - `cancelled` → 重试（取消对终态无可观察变化）；
 * - **永不返回 pause/resume**（TG 无真续传，给了就是假按钮）。
 *
 * 优先下载（BUG-277）的两条判定与后端 `cache::prioritizable` 逐字同源：
 *   - `prefer`：**排队中**且尚未优先下载（`priority <= 0`）—— 已跑/已终态的任务
 *     改顺序没有任何可观察效果，给按钮就是骗人；
 *   - `unprefer`：**已优先下载**（`priority > 0`）随时可撤销，哪怕它已不在排队
 *     （否则点过优先下载就再也撤不回来，按钮还在、点了却 422 = 界面与端点判据分裂）。
 */
export function ingestActionsFor(status: string, priority = 0): IngestAction[] {
  const acts: IngestAction[] = []
  if (isCacheActive(status)) acts.push('cancel')
  if (isCacheStalled(status)) {
    acts.push('retry')
    acts.push('cancel')
  }
  if (status === 'cancelled') acts.push('retry')
  // BUG-396：pin 是否成立走唯一判据 `hasPriorityPin`（离开队列即无优先状态）。
  // 终态任务即使残留 priority>0，也不给「取消优先」钮 —— 优先是队列里的排序
  // 状态，任务都已经跑完了，「取消」没有任何可观察效果。
  if (hasPriorityPin(status, priority)) acts.push('unprefer')
  else if (status === 'queued') acts.push('prefer')
  return acts
}

/** 入库对象可执行动作（见 `ingestActionsFor`）。 */
export type IngestAction = 'retry' | 'cancel' | 'prefer' | 'unprefer'

/**
 * 树档过滤：入库对象归入哪个状态档。
 *
 * 档位集合单一真源 = `DlFilter`（`nav/index.ts`）。2026-10-15 曾按 BUG-300 复报③
 * 增设 `cancelled` 独立档，因越权解读用户「取消后记录不消失」的诉求（用户要的是
 * 记录可见，不是新导航位）已于 BUG-314 撤档：取消/中止记录在 `all` 档可见、可数、
 * 可重试，概览区另有「已取消」读数 —— 不设独立树档。
 *
 * **`paused` 档 = 所有停止项**（BUG-377）：原实现 `return false`（「paused 无对应
 * ⇒ 恒不显示」），导致 failed/cancelled/interrupted **任何档都看不见** ——
 * 用户报「已暂停没有看到暂停内容（失败、取消、错误）」。现按 `isCacheStopped` 收，
 * 与引擎侧 `dlBuckets.ts::engineInBucket` 同构。
 */
export function groupInBucket(status: string, f: DlFilter): boolean {
  switch (f) {
    case 'running':
      return isCacheActive(status)
    case 'paused':
      return isCacheStopped(status)
    case 'failed':
      // BUG-565：与引擎侧 ENGINE_FAILED 同构的**子集视图**（failed | interrupted），
      // 不重排 `paused` 语义（isCacheStopped 仍收它们 + cancelled）。
      return isCacheStalled(status)
    case 'done':
      return status === 'done'
    case 'all':
    default:
      return true
  }
}
