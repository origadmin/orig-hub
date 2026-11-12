import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchDownloads, downloadControl, removeDownload, type ActivityTask, type ActivitySourceHealth } from '../../api/daemon'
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
    // BUG-744：透传 daemon 权威 `actions`（取消/重试唯一真源），不再用 status 重算。
    // 与引擎行 `DownloadRow.actions` 同口径，彻底收口「取消按来源归因」（BUG-500）。
    actions: t.actions ?? undefined,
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
    /*
     * BUG-793：字节心跳三个字段必须同样透传。此前白名单漏了它们，
     * `IngestDetailSheet` 读到的 `latest.progressAt` 恒 undefined ⇒ `speedFresh`
     * 恒 false ⇒ `liveSpeed` 恒 0 ⇒ 速度槽永远只有「速度 -」这一个占位，
     * 再叠加队列原因就成了用户截图的「速度 - 排队中」（两个状态挤一个槽）。
     * 断链在供给端，不在呈现端；只改样式等于把真速度永远藏起来。
     */
    progressAt: t.progressAt ?? undefined,
    progressBytes: t.progressBytes ?? undefined,
    progressBytesTotal: t.progressBytesTotal ?? undefined,
    /*
     * BUG-946：透传 daemon 权威 `currentId`（「正在缓存的消息号」）。
     *
     * 此前白名单漏了它 ⇒ `TgCacheTask.currentId` 恒 undefined，下游 `TgPanel` 的
     * pick / `CacheManagerDialog` 的签名都读不到真值；而 `IngestDetailSheet` 只能退而
     * 用条目 `startedAt` 推断在途，续跑起点时 `startedAt` 可能过期 ⇒ 与 daemon 的
     * `currentId` 矛盾（状态矛盾缺陷）。这里补抄，让权威在传标记走到 UI。
     */
    currentId: t.currentId ?? undefined,
  }
}

/**
 * 【已退役（BUG-520 / M-P0）】`signature` 等值短路随「事件路径回拉」一起删除：
 * 差分只在内容真变了时才到达（daemon 逐行指纹 diff），投影层天然等值，
 * 不再需要前端二次防抖。原签名纪律的教训（priority/itemBytes 必须参与变化检测）
 * 已由 daemon 侧 `row_fingerprint`（整行序列化哈希）永久继承 —— 挑字段必漏，
 * 整行哈希不会。
 */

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
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /**
   * BUG-520 / M-P0：数据**不再经本 hook 发请求获得**。
   *
   * `activity` 事件现在携带差分载荷 `{rev, rows, removed, sources}`（`data-refresh.md`
   * §4.1），由 `useStore` 的 SSE 处理器**单点合并**进 `activityRows` / `activitySources`。
   * 本 hook 只做投影：从 store 行里挑 `kind === 'cache'` 的投影成 `TgCacheTask`。
   * 事件路径上**零 HTTP**——「收到事件 → 回拉全量」的写法是 §0.2 明令的回归。
   *
   * `activityRev` 仍订阅：它还负责「对齐前（`activitySources === null`）」的兜底拉取
   * 节奏 —— 见下方 effect。
   */
  const activityRows = useStore((s) => s.activityRows)
  const activitySources = useStore((s) => s.activitySources)
  const activityRev = useStore((s) => s.activityRev)
  /** 旧引擎（空载荷脏信号）兼容模式：允许每拍兜底拉取，见 effect。 */
  const activityLegacy = useStore((s) => s.activityLegacy)
  /** 对齐标志：`activitySources` 非 null = 至少收到过一份快照（hello 或差分）。 */
  const aligned = activitySources !== null

  /**
   * 兜底快照（旧引擎兼容 + SSE 断连保底）：`activitySources === null`（从没对齐过）
   * 或用户手动刷新时，发**一次** `/api/downloads?scope=all` 并把整份快照写回 store。
   * 旧引擎（事件载荷是空 `{}`）永远到不了对齐态 ⇒ 每次事件触发一次兜底 —— 行为
   * 退化为旧轮询，宁可多请求，不可丢数据（§4.2 兼容纪律）。
   */
  const [fallback, setFallback] = useState<{
    tasks: ActivityTask[]
    sources: ActivitySourceHealth[]
  } | null>(null)

  const inFlight = useRef(false)
  const [tick, setTick] = useState(0)
  /**
   * BUG-568：legacy 兜底限频。旧引擎事件驱动的兜底拉取限 ≥3s 一次
   * （对齐 M3·BUG-300 的旧轮询节奏）——下载进行中引擎每拍进度都发事件，
   * 不限频就是「请求量 = 事件量」。手动刷新（tick 变化）不受限。
   */
  const LEGACY_PULL_INTERVAL_MS = 3000
  const lastPullAt = useRef(0)
  const prevTick = useRef(0)

  // —— 投影：store 差分行 → TgCacheTask（M-P0：纯派生，事件路径零请求）——
  const storeTasks = useMemo(
    () =>
      Object.values(activityRows)
        .filter((t) => t.kind === 'cache')
        .map(toCacheTask),
    [activityRows],
  )
  const fbTasks = useMemo(
    () =>
      (fallback?.tasks ?? [])
        .filter((t) => t.kind === 'cache')
        .map(toCacheTask),
    [fallback],
  )
  const tasks = aligned ? storeTasks : fbTasks
  const effSources = aligned ? (activitySources ?? []) : (fallback?.sources ?? [])

  /**
   * BUG-318 / BUG-355：健康横幅改为**纯投影**。
   * 未知（从未对齐且无兜底快照）= 空表 ⇒ 两横幅都 null —— 「未知」不再被读成
   * 「没有」，也不撒谎说「不可用」。
   */
  const cacheSrc = effSources.find((s) => s.kind === 'cache') ?? null
  const dlSrc = effSources.find((s) => s.kind === 'download') ?? null
  const unavailable =
    cacheSrc != null && cacheSrc.available === false
      ? (cacheSrc.error ?? translate('download.ingest.errTgUnavailable'))
      : null
  const downloadUnavailable =
    dlSrc != null && dlSrc.available === false
      ? (dlSrc.error ?? translate('download.ingest.errDlUnavailable'))
      : null

  useEffect(() => {
    // 按视图在场门控（2026-10-16）：下载域不在场 ⇒ 不拉。store 里的行是全应用
    // 单点合并的（MainLayout 常驻订阅 SSE），在场与否只影响兜底拉取的必要性。
    if (!enabled) return
    // 手动刷新（tick 变化）不受限频；事件驱动（rev 变化）在 legacy 模式限 ≥3s。
    const manual = tick !== prevTick.current
    prevTick.current = tick
    // 对齐后且非手动刷新 ⇒ **零请求**（M-P0 核心纪律：事件路径不发 HTTP）。
    // BUG-568 教训：判据必须是「这一拍**是不是手动**」（manual），不能是
    // 「从没手动过」（tick===0）——否则手动刷新一次之后，每一个事件驱动的
    // rev 跳变都会穿透早退、裸拉全量（实测 15s 内 9 个请求）。
    // BUG-564 例外：旧引擎只发空载荷信号，事件里没有数据可合并 —— 兜底拉取
    // 保留，但限频 ≥3s（不限频 = 请求量随事件量爆炸，用户实测 1w+）。
    if (aligned && !manual && !activityLegacy) {
      setLoading(false)
      return
    }
    if (!manual && activityLegacy && Date.now() - lastPullAt.current < LEGACY_PULL_INTERVAL_MS) {
      setLoading(false)
      return
    }
    lastPullAt.current = Date.now()
    let cancelled = false
    /** 兜底/手动刷新：发**一次**权威快照并写回 store（整表替换语义见下）。 */
    const pull = async () => {
      if (inFlight.current) return
      inFlight.current = true
      try {
        // 健康与任务同源：`/api/downloads?scope=all` 的 `sources` 恒含
        // download/cache 两条（BUG-519），不为健康单独发请求。
        const data = await fetchDownloads()
        if (cancelled) return
        // BUG-564：一份快照同时写 downloads（引擎行）与 activityRows（全来源行），
        // 单一入口把「正常下载先显示 / TG 行等第二个请求」的两段式彻底合流。
        useStore.getState().applyActivitySnapshot(data)
        // 兜底成功也算对齐过一次：把快照同时存成本地 fallback，供「aligned 仍为
        // false」（旧引擎）时投影使用。
        setFallback({
          tasks: Array.isArray(data?.tasks) ? data.tasks : [],
          sources: data.sources ?? [],
        })
        setError(null)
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
    void pull()
    return () => {
      cancelled = true
      // BUG-509：作废的一拍必须同时释放防重入闩（原注释教训，不再展开）。
      inFlight.current = false
    }
  }, [aligned, activityRev, tick, enabled])

  const groups = useMemo(() => groupIngestTasks(tasks), [tasks])
  const overview = useMemo(() => summarizeGroups(groups), [groups])

  /**
   * 手动刷新（页面级刷新按钮 / 动作后的即时校正）：+tick ⇒ effect 走兜底分支
   * 拉一次权威快照写回 store（对齐态下这是唯一合法的按需请求）。
   */
  const refresh = useCallback(() => {
    setTick((n) => n + 1)
  }, [])

  const run = useCallback(
    async (task: TgCacheTask, action: IngestAction) => {
      // BUG-744：传输动词（cancel/retry）以 daemon `actions` 为权威；prefer/unprefer
      // 是队列排序态，仍由 ingestActionsFor 按 status+priority 派生。二者并集即允许集。
      const allowed: string[] = [
        ...(task.actions ?? []),
        ...ingestActionsFor(task.status, task.priority ?? 0),
      ]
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
