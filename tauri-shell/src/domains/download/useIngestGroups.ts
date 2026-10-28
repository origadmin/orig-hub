import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchDownloads, fetchSources, downloadControl, removeDownload, type ActivityTask } from '../../api/daemon'
import type { TgCacheTask } from '../../types'
import { t as translate } from '../../i18n'
import { useStore } from '../../store/useStore'
import {
  groupIngestTasks,
  ingestActionsFor,
  summarizeGroups,
  type IngestAction,
  type IngestGroup,
  type IngestOverview,
} from './ingestGroups'

/**
 * TG 入库任务的**单一数据源**（BUG-300 / M3 修正，2026-10-15 复报后收敛）。
 * 自 BUG-505 起**不再是轮询点**：节奏由 daemon 的 `activity` 事件决定。
 *
 * 数据源 = daemon `GET /api/activity`（`scope=all`）：
 *   - 这是为「引擎下载 + orig-tg 缓存」统一设计的只读聚合端点（五铁律：不改存储、
 *     写操作各走原路径、不造统一删除、不造假暂停/继续、跨进程容错恒 200）。
 *   - `cache` 任务的 `groupKey` 现在 == orig-tg `itemKey`（本轮补的字段），前端据此
 *     把「同一内容的多次入库」合并成一行（BT 的「种子」粒度）。
 *   - 写操作（重试/取消）仍按 `control`（side=native_id）指回 orig-tg 原端点，
 *     本模块不另起写路径。
 *   - 比首版的 orig-tg 直连更贴近「单一聚合入口」裁定；orig-tg 不可达时端点仍 200，
 *     仅 `sources.cache.available=false`，前端照常渲染其余来源。
 *
 * 刷新三律（AGENTS.md §5，BUG-505 改写）：
 *   ① **事件驱动**：数据变化只由 daemon 的 `activity` 事件驱动（它每 2s 算一次
 *      全来源活动快照，变了才发）。本 hook 不再持有任何定时器 —— 空闲时零请求，
 *      有任务时事件密度自动跟着任务走。
 *      旧实现是「有活才轮 / 未知态退避续轮」，那套逻辑连同 `hasWork`、
 *      `unknownStreak` 一起删了：它存在的唯一理由是「没人告诉前端什么时候变了」，
 *      而现在有人告诉了。来源恢复也不再靠前端定时空转发现 —— daemon 的探测任务
 *      会发现 `available` 翻转并广播，恢复延迟更短。
 *   ② **等值短路**：签名（id|status|done|error|priority）不变则不 setState，避免重渲染；
 *   ③ **卸载即停**：组件卸载后不再回写状态。
 *
 * ## BUG-343：未知态退避续轮 + 停滞不停轮（2026-10-20 用户报障「一直在请求、
 * ## 数据永远不动」——报障时的活库状态：一条 interrupted 任务躺在feed 里）
 *
 * ①的例外在 orig-tg 不可用窗口（监督重启实测约每 10-15 分钟一次）会 3s 一次
 * 死磕一个连不上的端口：请求不停、行冻结、用户完全看不出在干什么。修法三档——
 *   - **有活（queued/running）** ⇒ 3s 基础节奏不变（进度要跟手）；
 *   - **无活 + 来源未知** ⇒ 续轮但退避 3s→15s→30s（自动回血保留，请求量降一个
 *     量级；恢复后最多迟 30s 被看见，期间 banner 一直直出不可用原因）；
 *   - **无活 + 来源已知** ⇒ **停轮休眠**（一个请求都不发，等 `refresh()` /
 *     切回在场 / 用户动作再拉）——用户口径「更不需要调用任何接口」。
 *
 * 「无活」的判定因此从「在传/停滞」收紧为**只在传**：停滞任务不会自己变好
 * （重启只把残留降级成 interrupted，不自动重跑），3s 轮询它正是用户报障的
 * 「一直在请求、数据完全不更新」。显示不变（行照常摊在概览），只是不轮。
 *
 * ## 按视图在场门控（2026-10-16 用户裁定「不在其位不谋其政」）
 *
 * 本 hook 挂在**常驻的 MainLayout** 上（侧栏徽标/状态栏/下载面板三处同源），
 * 若不在场也轮询 ⇒ 用户在媒体库/设置/TG 任何视图都在每 3s 拉 `/api/activity`
 * （每次读 SQLite）—— 模块不在场却持续干活，且是跨视图卡顿的请求面来源之一。
 *
 * 故 `enabled=false`（下载域不在场）时：**不拉、不起轮**，已拉到的行与 overview
 * 原样保留（侧栏徽标/状态栏显示最后已知值）；切回下载域（`enabled=true`）立即
 * 拉一次 + 起轮。数据归属 = 下载域，消费方（徽标/状态栏）只读快照，不驱动拉取。
 *
 * ## 「取不到」≠「没有」（BUG-318；BUG-176 在下载域的复发）
 *
 * daemon `GET /api/activity` 恒 200，orig-tg 不可用时 `tasks` 里就是没有 cache 条
 * （`sources[1].available=false` + 原因，BUG-077 铁律 5）。若只读 `tasks`，前端会把
 * 「取不到」渲染成「暂无传输任务」—— 无 banner、无错误、行全消，且空 groups 让
 * 门禁停轮。故本模块：
 *   - cache 来源 `available === false` ⇒ 置 `unavailable`（banner 直出原因），
 *     **保留 last-known 行不清空**（用户观感即「数据丢失」；不清空 + 明示才是诚实降级）；
 *   - `tg plugin disabled` 同路径标注（用户主动关闭不是故障，但同样读不到）；
 *   - 未知态续轮 ⇒ orig-tg 恢复后**自动回血**，无需手动刷新。
 */

/** 把 daemon 聚合视图里的 cache 任务投影成前端聚合层需要的 `TgCacheTask` 形状。
 * `groupKey` 即 orig-tg `itemKey`（合并键）；`control.native_id` 即缓存任务整数 id（写操作真身）。
 *
 * `chatId`/`messageIds`/`priority` 由 daemon 从 orig-tg 任务载荷原样转发（2026-10-15 补）：
 * 前两者是「去媒体库查看」拼 `ref={chat}:{msg}` 的唯一坐标来源（相册/批量组的
 * `itemKey` 给不出 msg），后者是优先下载（BUG-277）的排序状态。 */
function toCacheTask(t: ActivityTask): TgCacheTask {
  return {
    id: Number(t.control.native_id) || 0,
    chatId: t.chatId ?? 0,
    itemKey: t.groupKey,
    messageIds: t.messageIds ?? [],
    total: t.total,
    done: t.done,
    status: t.status as TgCacheTask['status'],
    error: t.error ?? undefined,
    createdAt: t.updated_at,
    updatedAt: t.updated_at,
    title: t.name,
    priority: t.priority ?? 0,
    /*
     * BUG-492 ②：条目内字节必须**显式透传**。
     *
     * 这里是白名单式构造（逐字段抄），漏一个字段就等于该字段在 UI 世界不存在 ——
     * 上一轮「逐条下载进度」改在消费端（IngestDetailSheet 读 `latest.itemBytes`），
     * 而供给端这一行没抄，读数恒 undefined、界面永远显示「在途/—」。用户报的
     * 「进度仍然没有添加」正是这条断链。
     *
     * `?? undefined` 而不是 `?? 0`：缺读数就是缺读数（同 daemon 侧的 skip 语义）。
     */
    itemBytes: t.itemBytes ?? undefined,
    itemBytesTotal: t.itemBytesTotal ?? undefined,
  }
}

/** 同键批次的任务签名（用于等值短路与变化检测）。
 * `priority` 必须进签名（BUG-277 同款教训）：只看进度会漏掉「只有优先下载变了」
 * 的刷新 —— 顺序与徽标都不更新，用户点了像没点。 */
function signature(tasks: TgCacheTask[]): string {
  return tasks
    .map(
      (t) =>
        // BUG-492 ②：`itemBytes` 必须进签名。签名相同 ⇒ `setTasks` 被短路，而条目内
        // 字节是**唯一**会在「同一条目内部」变的量：不计它，一条 200MB 视频下载的
        // 5 分钟里每次拉回都判「没变」，进度条永远停在打开时那一格。这与 BUG-277
        // （priority 必须进签名）是同一个坑的第二次踩。
        `${t.id}|${t.status}|${t.done}|${t.total}|${t.error ?? ''}|${t.priority ?? 0}|${t.itemBytes ?? ''}|${t.itemBytesTotal ?? ''}`,
    )
    .join(';')
}

export interface UseIngestGroupsResult {
  /** 聚合后的入库对象（一个 `itemKey` 一行），已排序 */
  groups: IngestGroup[]
  /** 原始任务记录（未聚合） */
  tasks: TgCacheTask[]
  /** 概览口径（「笼统的数据」） */
  overview: IngestOverview
  loading: boolean
  /** 最近一次拉取失败的原因；`null` = 正常（orig-tg 可达） */
  error: string | null
  /**
   * 「取不到」态（BUG-318）：daemon 可达但 cache 来源 `available=false` 的原因。
   *
   * 与 `error` 分工：`error` = 整个聚合端点失败（daemon 都没通）；`unavailable` =
   * 端点成功但 orig-tg 这一侧没取到（可能不可达、可能被用户关闭）。两者都**不清空**
   * 已拉到的行 —— 清空即用户观感的「数据丢失」。
   */
  unavailable: string | null
  /**
   * 下载源（引擎）不可用：来自 `/api/activity` 的 `sources` 中 `download` 项。
   * 与 `unavailable`（cache/orig-tg 侧）并列 —— 两源都不可用时横幅须如实报
   * 「TG 入库与普通下载均不可用」，而非写死「普通下载不受影响」（BUG-355）。
   */
  downloadUnavailable: string | null
  refresh: () => void
  run: (task: TgCacheTask, action: IngestAction) => Promise<void>
  remove: (task: TgCacheTask) => Promise<void>
}

export function useIngestGroups(enabled: boolean = true): UseIngestGroupsResult {
  const [tasks, setTasks] = useState<TgCacheTask[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [downloadUnavailable, setDownloadUnavailable] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  /**
   * BUG-505：数据变化的**唯一驱动**是 daemon 的 `activity` 事件（全来源活动集
   * 变了才发）。此前这里有一套自调度轮询（3s 起、未知态退避到 30s），与
   * TgPanel 的 5s/60s、缓存弹窗的定时器并存 ⇒ 同一份 `/api/activity` 被多条
   * 链以不同节奏重复拉取。现在节奏由 daemon 决定，前端零定时器。
   */
  const activityRev = useStore((s) => s.activityRev)

  const inFlight = useRef(false)
  const lastSig = useRef<string | null>(null)
  useEffect(() => {
    // 按视图在场门控（2026-10-16）：下载域不在场 ⇒ 不拉、不起轮。已拉到的行与
    // overview 保留（徽标/状态栏只读快照），切回下载域时本 effect 重建立即补拉。
    // `refresh()` 在场外被调用（如面板挂载 effect）只会 +tick，effect 重建后
    // 仍被本门控挡住 —— 语义正确：调用方在场才需要刷新。
    if (!enabled) return
    let cancelled = false
    /**
     * 事件驱动的拉取**仍然要防重入**：一次活动变化可能连带多次事件（例如一批
     * 任务同时结束），上一拍没回就再发一遍等于自己造出脉冲式请求。
     * 注意第一次拉取（挂载时）必须放行 —— `inFlight` 初始为 false，天然放行。
     */
    const pull = async () => {
      if (inFlight.current) return
      inFlight.current = true
      try {
        // BUG-395 第一步：健康从独立的 `/api/sources`（~200B）取，与 58KB 任务列表解耦；
        // 任务列表仍走 `/api/downloads?scope=all`。两者并行，健康判据与任务保持同步。
        const [data, health] = await Promise.all([
          fetchDownloads('all'),
          fetchSources(),
        ])
        // BUG-318：先问「这一侧取到了吗」，再决定 tasks 能不能当「没有」读。
        // orig-tg 不可用（监督重启实测约每 10-15 分钟一次）时端点恒 200 但
        // cache 零条 —— 只读 tasks 就会把「取不到」渲染成「暂无传输任务」。
        const cacheSrc = (health.sources ?? []).find((s) => s.kind === 'cache')
        const srcUnavailable = cacheSrc != null && cacheSrc.available === false
        if (cancelled) return
        // BUG-355：下载源可用性也纳入横幅判据（不再只盯 cache）。全 outage 时两侧都
        // 不可用，横幅须如实报「TG 与普通下载均不可用」，而非写死「普通下载不受影响」。
        const dlSrc = (health.sources ?? []).find((s) => s.kind === 'download')
        const dlDown = dlSrc != null && dlSrc.available === false
        // BUG-141：兜底文案走 i18n（原中文字面量在 en-US 下混排中文）。
        setDownloadUnavailable(dlDown ? (dlSrc?.error ?? translate('download.ingest.errDlUnavailable')) : null)
        if (srcUnavailable) {
          // 取到不取到都不知道 ⇒ 绝不清空已拉到的行（清空即用户观感的数据丢失），
          // 只把原因交给 banner；行继续显示为「断开前的最后快照」。
          // BUG-141：兜底文案走 i18n。
          setUnavailable(cacheSrc?.error ?? translate('download.ingest.errTgUnavailable'))
          setError(null)
          return
        }
        setUnavailable(null)
        setError(null)
        const next = (Array.isArray(data?.tasks) ? data.tasks : [])
          .filter((t) => t.kind === 'cache')
          .map(toCacheTask)
        if (cancelled) return
        const sig = signature(next)
        if (sig !== lastSig.current) {
          lastSig.current = sig
          setTasks(next)
        }
      } catch (e) {
        if (cancelled) return
        // daemon 都没通：同样是「未知」⇒ 行不动、只留原因。恢复由 daemon 侧的
        // 探测任务发现（它每 2s 算一次快照，恢复即广播），这里不需要自己回血。
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        inFlight.current = false
        if (!cancelled) setLoading(false)
      }
    }

    /*
     * BUG-505：**没有定时器**。事件（daemon `activity`）→ `activityRev` 变化 →
     * 本 effect 重建 → 拉一次权威快照。`tick` 只服务手动刷新（`refresh()`）。
     *
     * 为什么这样比退避轮询更稳：旧实现在「来源未知」时要靠自己定时空转去
     * 发现 orig-tg 恢复（3s→15s→30s）；现在 daemon 每 2s 探一次快照，
     * 恢复那一刻 `available` 翻转 ⇒ 指纹变 ⇒ 广播 ⇒ 这里立刻重拉。
     * 恢复延迟**更短**，且不依赖前端窗口是否开着。
     */
    void pull()
    return () => {
      cancelled = true
      /**
       * BUG-509：作废的一拍必须**同时释放防重入闩**。
       *
       * 原来只置 `cancelled`，闩留在 `true` 上：下一次 effect（StrictMode 的开发期
       * 重挂、或 enabled/tick 变化）走进 `pull()` 时被 `if (inFlight.current) return`
       * 挡死，而作废那一拍的 `finally` 又因 `cancelled` 跳过 `setLoading(false)`
       * ⇒ `loading` 永远停在初始 `true`，下载页永久「加载中…」（实测 20s 不消失，
       * 端点是 200/10ms，纯前端闩锁）。Production 构建不重挂 effect，所以只有
       * 开发栈暴露 —— 但「开发栈看不见内容」等于验收入口被废，必须从根修掉。
       */
      inFlight.current = false
    }
  }, [activityRev, tick, enabled])

  const groups = useMemo(() => groupIngestTasks(tasks), [tasks])
  const overview = useMemo(() => summarizeGroups(groups), [groups])

  /**
   * 手动刷新（页面级刷新按钮 / 动作后的即时校正）。
   * 自动刷新不再由本 hook 自己排期，见 effect 上方的 BUG-505 说明。
   */
  const refresh = useCallback(() => {
    setTick((n) => n + 1)
  }, [])

  const run = useCallback(
    async (task: TgCacheTask, action: IngestAction) => {
      const allowed = ingestActionsFor(task.status, task.priority ?? 0)
      if (!allowed.includes(action)) {
        // BUG-141：错误文案走 i18n（错误文本会直出到界面）。
        throw new Error(translate('download.ingest.errActionUnsupported', { action }))
      }
      switch (action) {
        // BUG-392：统一状态变更入口 —— 行 id 带来源前缀（`tg:` = 插件入库），
        // 由 daemon 服务端分流到 orig-tg；前端不再自己认 orig-tg 端口。
        case 'retry':
        case 'cancel':
        case 'prefer':
        case 'unprefer':
          await downloadControl(`tg:${task.id}`, action)
          break
        // 优先下载（BUG-277）：置顶数值由**后端**算（当前最大 + 1），前端只表达
        // 意图；语义是「当前任务跑完后下一个跑它」，不抢占正在跑的任务。
      }
      refresh()
    },
    [refresh],
  )

  const remove = useCallback(
    async (task: TgCacheTask) => {
      // BUG-392：删除同属状态变更，走同一入口。
      await removeDownload(`tg:${task.id}`)
      refresh()
    },
    [refresh],
  )

  return { groups, tasks, overview, loading, error, unavailable, downloadUnavailable, refresh, run, remove }
}
