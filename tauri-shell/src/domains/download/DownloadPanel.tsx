import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DownloadStatus } from '../../types'
import type { DlFilter } from '../../nav'
import { DownloadItem } from './DownloadItem'
import { IngestGroupRow } from './IngestGroupRow'
import type { UseIngestGroupsResult } from './useIngestGroups'
import { groupInBucket, isCacheActive } from './ingestGroups'
import { engineRowsInBucket, engineSection, engineSortTime, sortSection, DL_SECTION_ORDER, type DlSection } from './dlBuckets'
import { useStore } from '../../store/useStore'
import { useGoLibrary } from '../../hooks/useGoLibrary'
import { enqueueCacheTask } from '../../api/tg'
import { VirtualList } from '../../components/ui/virtual-list'
import { Button } from '../../components/ui/button'
import { SelectAllButtons, SelectionBar } from '../../components/ui/selection-bar'
// BUG-848：页面壳唯一真源（本页即标准样板，见 shell/PageTemplate.tsx）。
import { PageEmpty, PageError, PageTemplate } from '../../shell/PageTemplate'
import { useTranslation } from '../../i18n'
import type { IngestGroup } from './ingestGroups'

/**
 * 下载域容器（模块重整 M0 · BUG-298 / M0-T02；M3 并入 TG 入库 · BUG-300）。
 *
 * **只换挂载与状态来源**（禁区原文）：列表组件本身不改、行内悬停操作不改、
 * DetailSheet 不改、「新建下载」仍在标题栏右侧、**页面内无 tabs** ——
 * 状态选择唯一载体是侧栏下载树（`nav.dlFilter`）。
 *
 * ## 呈现的「度」（BUG-300 复报修正的要点）
 *
 * 入库任务的**存储单位是一次入库操作**（`cache_task` 一行 = 一批消息的一次入队），
 * 不是内容对象。同一批内容被重复点入库会留下多条同 `itemKey` 的记录（实测
 * 137 条任务只有 104 个键，最多的键重复 7 次）。
 *
 * 因此下载域**不按原始任务行平铺**（那是把每次操作当成一个顶层任务，用户会把
 * 「同一内容的 7 次入库」误读成 7 个不同任务），而是按 BT 的粒度呈现：
 *
 * | BT             | 下载域里的 TG 入库                |
 * |----------------|-----------------------------------|
 * | 种子 = 顶层行   | 内容对象（`itemKey`）= 顶层行      |
 * | 文件 = 展开明细 | 每集消息 = 展开明细（BUG-296 组清单）|
 * | 历次做种记录     | 历史批次 = 折叠进展开区            |
 *
 * 顶层一行 = 一批内容（含「共 N 次」运行记录），顶层之上再给**概览口径**
 * （在传 / 待处理 / 已完成 / 已取消的对象数）—— 这就是「笼统的数据」。
 *
 * ## 数据源
 *   - **普通下载** = `props.items`（MainLayout 从 store 取，SSE 单一合并源，含块进度等细节）；
 *   - **TG 入库** = `props.ingest`（daemon `GET /api/activity`，`groupKey` = orig-tg `itemKey`
 *     作聚合依据；BUG-300 复报后切回的单一聚合入口）。
 */

interface Props {
  /** 侧栏下载树当前选择 */
  dlFilter: DlFilter
  /** 引擎任务全量（MainLayout 从 store 取，未过滤） */
  items: DownloadStatus[]
  /**
   * 入库任务快照（含聚合依据）——**由 MainLayout 轮询后下传**，本面板不自拉。
   *
   * 单一真源：侧栏徽标、状态栏读数与这里的行数必须来自**同一时刻的同一份数据**，
   * 各自拉一份会轮询两次、落后一个间隔不等（BUG-082 三处同源纪律）。
   */
  ingest: UseIngestGroupsResult
  /**
   * 「去媒体库查看」的跨视图出口（切到媒体库视图）。
   *
   * 由 MainLayout 提供（`view` 是它的局部 state）：入库行点了「去媒体库查看」，
   * 就地起播之后要落在成品所在的媒体库（而不是留在下载域），否则「查看」只是一次
   * 播放器弹出，用户从没到达过成品所在的地方。宿主没给时只在本地起播，能力不消失。
   */
  onOpenMedia?: () => void
  /**
   * BUG-550：「来源消息」跳转的跨域出口（切到 TG 插件视图）。
   * 与 `onOpenMedia`（handleOpenMedia）对称 —— MainLayout 的 `handleOpenTg`，
   * 域间零直接 import（设计原则 4）。
   */
  onOpenTg?: () => void
}

/**
 * BUG-372：下载域统一行模型 —— engine 下载行与 TG 入库组行**同表滚动**。
 *
 * 旧结构把 engine 行包在 `shrink-0` 块里钉在滚动器**外面**：入库源不可达时
 * （orig-tg 抖动期 `ingestRows=0`）整个面板没有任何 overflow 容器，鼠标滚轮
 * 压哪儿都不滚（用户 2026-10-22：「他为什么不滚」连问四遍）；两者都在时也
 * 只有入库那一条窄条能滚，engine 区是滚不动死区。
 *
 * BUG-500：**此处不再有「分区标题行」**。旧模型在三类 bitterác 分区前插一条
 * `kind: 'section'` 的标题行（「待处理 · 可重试 N / 已中断 N / 重试 N」），
 * 属错误设计已被撤销 —— 同一屏已有侧栏状态档（`nav.dlFilter`）、上下文栏
 * 「全部暂停 / 全部开始」、以及选中后的标准 `SelectionBar`（含重试），标题行
 * 是把同一份口径第三遍重实现。分区只保留**排序**（在传 → 待处理 → 已结束），
 * 不再出标题。
 *
 * ## BUG-1214（2026-12-01）重新引入标题行 —— 但只带**阶段名和条数**
 *
 * 用户裁定列表必须是「3阶段: 下载中,等待中,暂停/错误」，每阶段内部按时间倒序。
 * 没有边界标记的话，1200px 高的一屏里「下载中」和「等待中」的行长得几乎一样
 * （都有进度条、都有取消按钮），用户根本分不出分组在哪断开的 —— 那样「三阶段」
 * 只存在于代码里，不在界面上。
 *
 * 与 BUG-500 撤销的那版标题行的差别（为什么这次不是重蹈覆辙）：
 *   - 不再带任何**动作**（没有「重试 N」按钮，那仍归底部 SelectionBar）；
 *   - 不再带任何**跨行聚合口径**（没有「可重试 N / 已中断 N」这种需要数别的组的读数）；
 *   - 只出「阶段名 + 本阶段条数」，是行本身无法表达的最小信息。
 */
type DLRow =
  | { kind: 'section'; section: DlSection; count: number }
  | { kind: 'engine'; item: DownloadStatus }
  | { kind: 'ingest'; group: IngestGroup }

/** 任务行（= DLRow 去掉阶段标题行）。桶里只装这两种。 */
type TaskRow = Exclude<DLRow, { kind: 'section' }>

export function DownloadPanel({ dlFilter, items, ingest, onOpenMedia, onOpenTg }: Props) {
  /* 计数文案走 i18n（BUG-406）：裸数字「2」没有上下文，用户不知道它数的是什么。
     本文件其余按钮文案仍是历史硬编码中文（不在本条范围），新文案不再添一份。 */
  const { t, language } = useTranslation()
  const setError = useStore((s) => s.setError)
  const cancel = useStore((s) => s.cancel)
  const retry = useStore((s) => s.retry)
  const setPendingTgFocus = useStore((s) => s.setPendingTgFocus)
  const { groups, loading, error, unavailable, downloadUnavailable, refresh, run, remove } = ingest
  /**
   * BUG-353：下载域的**选中**控制面。
   *
   * 此前在传/待处理行只有行内「取消」按钮、没有任何选中能力 ⇒ 既不能批量干预、
   * 也无法表达「这些是我正在关注的内容」—— 用户原话「下载中内容，没有选中，
   * 无法过滤取消下载」（第二次强调）。现在每行一个 checkbox，选中的行进入此集合，
   * 底部出现批量条，可一次性「取消选中」。
   *
   * 选中键带来源前缀以避免引擎 id 与入库 key 撞名：`e:` + 引擎任务 id，
   * `i:` + 入库组 key。
   */
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  /**
   * 「去媒体库查看」（BUG-300 复报：入库流水线原先没有跳转查看）。与缓存管理面板
   * 共用 `useGoLibrary` 一份实现 —— ref 约定/ViewerItem 形状漂移就会一个宿主能跳、
   * 另一个跳错（BUG-082 同款分裂）。
   */
  const { goLibrary } = useGoLibrary({
    onOpenMedia,
    onError: (msg) => setError(msg),
  })

  /**
   * 本面板挂载时立即拉一次。
   *
   * 为什么需要：入库轮询遵守「有活才轮」（全部终态即停轮，省 DB 读），
   * 而 hook 挂在**常驻的 MainLayout** 上 —— 用户切走再切回下载域时面板重挂载、
   * hook 不重挂载，不补这一下就会拿着停轮前的旧快照，看起来像「数据没更新」。
   * `refresh` 是恒定引用（useCallback），故只在挂载时触发一次。
   */
  useEffect(() => {
    refresh()
  }, [refresh])

  /**
   * BUG-550：「来源消息」应用内跳转 —— 两步同媒体库的 `viewInTg`（BUG-305）：
   * ①把来源坐标设进 store 正向焦点（TgPanel 消费：选频道 + 定位消息 + 高亮）；
   * ②经 nav 契约切到 tg 域（`onOpenTg` 是 MainLayout 的唯一跨域通道）。
   * 稳定引用（useCallback）：`IngestGroupRow` memo，每次渲染新函数等于 memo 白做。
   */
  const viewInTg = useCallback(
    (coords: { chatId: number; messageId: number }) => {
      setPendingTgFocus(coords)
      onOpenTg?.()
    },
    [setPendingTgFocus, onOpenTg],
  )

  /**
   * 引擎任务按树档过滤。**条件不在本文件写第二份** —— 侧栏徽标与状态栏读数
   * 由 `MainLayout` 用同一个 `countEngineBucket` 数，两处共用 `dlBuckets.ts`
   * 才不会有「徽标 3、列表 0」（BUG-377）。
   */
  const engineRows = useMemo(() => engineRowsInBucket(items, dlFilter), [dlFilter, items])

  /** 入库对象：按 `itemKey` 聚合后的顶层行，再按树档过滤。 */
  const ingestRows = useMemo(
    () => groups.filter((g) => groupInBucket(g.latest.status, dlFilter)),
    [groups, dlFilter],
  )

  /**
   * BUG-372：engine 行 + 入库行合成**一个**窗口化列表（见 `DLRow` 注释）。
   * 行键带 `e:`/`i:` 前缀，与选中集合 `selected` 同一套命名空间。
   *
   * 行序沿用 BUG-295 的「在传 → 待处理 → 已结束」分区**排序**（順序有用：
   * 重启后从「下载中」降级成「已中断」的那条必须仍在第一屏，不被 90 条 done
   * 埋掉）；分区**标题行**已于 BUG-500 撤销 —— 它把计数与批量重试在第三处
   * 重实现，而状态档 / 全部开始 / 选中条三处已是唯一入口。
   */
  /**
   * 三阶段排序（2026-12-01 用户裁定）。
   *
   * > 「现在排序逻辑存在严重问题和错误. 3阶段: 下载中,等待中,暂停/错误.
   * >   每阶段按照时间倒序排列.」
   *
   * ## 旧实现的错在哪（不是「顺序不好看」，是没排序）
   *
   * 旧代码 `return [...buckets.active, ...buckets.action, ...buckets.settled]`
   * —— 只拼了三个桶，**桶内一条排序都没做**。行序于是等于 `items` 的原始顺序，
   * 也就是 daemon JSON 的序列化顺序（≈ 入库顺序）。用户看到的「下载中的最新任务
   * 沉在中间、刚失败的行找不到」全部来自这里：不是排序规则错，是**压根没排**。
   *
   * ## 现在的判据（三条，全部可验）
   *
   * 1. 阶段顺序固定 `下载中 → 等待中 → 停止/结束`，由 `DL_SECTION_ORDER` 唯一定义；
   * 2. 每个阶段内按**最后更新时间倒序**（用户裁定），引擎取 `updated_at` 回退
   *    `added_at`，入库取 `latest.updatedAt`；
   * 3. 同一时刻用稳定键定序（引擎 `id` / 入库 `key`）—— 没有它，`updated_at`
   *    并列的行序取决于轮询返回的数组顺序，界面会「自己跳」。
   *
   * engine 行与 ingest 行**同阶段混排**（不是先排完引擎再排入库）：两来源对用户
   * 是同一件事（一个下载任务），阶段内理应只按时间说话。
   */
  const dlRows = useMemo<DLRow[]>(() => {
    const buckets: Record<DlSection, TaskRow[]> = { downloading: [], waiting: [], stopped: [] }
    for (const item of engineRows) {
      buckets[engineSection(item.status)].push({ kind: 'engine', item })
    }
    for (const group of ingestRows) {
      const s = group.latest.status
      // 入库侧阶段与引擎侧同构，判据见 `dlBuckets.ts::engineSection` / `ingestGroups.ts::rank`
      const section: DlSection = isCacheActive(s) ? 'downloading' : s === 'queued' ? 'waiting' : 'stopped'
      buckets[section].push({ kind: 'ingest', group })
    }
    const out: DLRow[] = []
    for (const section of DL_SECTION_ORDER) {
      /* 显式标注 `<TaskRow>`：桶里只有 engine/ingest 两种，但联合类型含 `section`
         分支，不标注的话 `r.group` 在 `kind !== 'engine'` 分支上不成立。 */
      const rows = sortSection<TaskRow>(
        buckets[section],
        (r) => (r.kind === 'engine' ? engineSortTime(r.item) : (r.group.latest.updatedAt ?? 0)),
        (r) => (r.kind === 'engine' ? r.item.id : r.group.key),
      )
      // 空阶段不渲染标题：一个「等待中 0」的标题只会占掉首屏一行高。
      if (rows.length === 0) continue
      out.push({ kind: 'section', section, count: rows.length })
      out.push(...rows)
    }
    return out
  }, [engineRows, ingestRows])

  // BUG-366：来源切片与概览两块常驻占位已撤（用户 2026-10-22：「上面死占2垃圾」）。
  // 实测两块合计占 61px 首屏纵向空间，且全 0 时仍原样占位。撤后列表直接置顶。
  const total = engineRows.length + ingestRows.length

  /** 双语内联判定（本仓 inline 模式：`language` 只在此处转一次布尔）。 */
  const zh = language === 'zh-CN'

  /**
   * 来源健康：orig-tg 不可达 ⇒ 拉取必然失败。
   *
   * BUG-318：两条通道并检 —— `error` = 聚合端点都没通（daemon 挂）；`unavailable` =
   * 端点通但 cache 来源 `available=false`（orig-tg 重启中/被关闭）。任一条为真都出
   * banner，且**不清空已拉到的行**（清空即用户观感的「数据丢失」，见 useIngestGroups）。
   *
   * banner 与两个原因**严格同真同假**（双向），避免出现「banner 恒隐」式假绿。
   */
  // BUG-355：横幅范围由 `sources` 两源联合推导，不再写死「普通下载不受影响」。
  // daemon 都没通 ⇒ 两侧都不可用；仅 cache 侧取不到 ⇒ 只报 TG；下载源也不可用 ⇒ 如实报「均不可用」。
  const daemonDown = error != null
  const dlDown = daemonDown || downloadUnavailable != null
  const tgUnavailable = daemonDown || unavailable != null || downloadUnavailable != null
  const tgReason = unavailable ?? downloadUnavailable ?? error
  const tgScopeText = daemonDown
    ? t('download.panel.scopeDaemonDown')
    : unavailable != null && dlDown
      ? t('download.panel.scopeBothDown')
      : unavailable != null
        ? t('download.panel.scopeTgUnavailable')
        : dlDown
          ? t('download.panel.scopeDlUnavailable')
          : ''

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e))

  /**
   * 批量下载**勾选的**条目（BT 式选择，2026-10-19 用户裁定「不需要按钮，
   * 只需要选择，只有选中的才下载」）。
   *
   * 幂等由后端保证（BUG-308）：整条已入库 ⇒ 返回 `alreadyIngested`（零字节重下）；
   * 有活跃任务覆盖 ⇒ 复用；只有「已登记但字节已失」才复位重跑。所以这里**不做
   * 前端去重** —— 前端猜去重必然与后端口径分裂（同一条消息一处拦下一处放行）。
   *
   * 逐条入队而非合并成一个任务：勾选只是用户面的「选中即下载」表达，后端没有
   * 「把任意消息集打成一个任务」的契约（`enqueueCacheTask` 的 messageIds 是
   * 同组/同条语义），硬造合并请求会改变任务的取消/重试粒度。
   *
   * 全部入队后 refresh 一次：新任务要马上出现在列表里，否则用户点了没反应。
   */
  const downloadSelected = async (chatId: number, messageIds: number[]) => {
    if (messageIds.length === 0) return
    try {
      let skipped = 0
      for (const messageId of messageIds) {
        const res = await enqueueCacheTask({ chatId, messageIds: [messageId] })
        if (res?.alreadyIngested) skipped += 1
      }
      if (skipped > 0) {
        setError(t('download.panel.skippedIngest', { n: skipped }))
      }
      refresh()
    } catch (e) {
      fail(e)
    }
  }

  /**
   * 行级选中切换（BUG-353）。键带 `e:`/`i:` 前缀区分引擎下载与 TG 入库。
   */
  const toggleSelect = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const clearSelection = () => setSelected(new Set())
  /** 全选当前可见行（BUG-393：与剧集「全选本页」同语义——只填看得见的行）。 */
  const selectAllVisible = () => {
    const next = new Set(selected)
    for (const r of dlRows) {
      // BUG-1214：阶段标题行不是任务，跳过它（否则会给选中集塞进 `section:xxx` 这种假键）。
      if (r.kind === 'section') continue
      next.add(r.kind === 'engine' ? `e:${r.item.id}` : `i:${r.group.key}`)
    }
    setSelected(next)
  }

  /**
   * 批量取消选中的下载（BUG-353）：把选中集合映射到各自来源的取消动作。
   *
   * 只有后端判据允许取消的才进队列（引擎 `actions` 含 `cancel` / 入库
   * `latest.actions` 含 `cancel`），不可取消的选中项计入 skipped ——
   * 不要让「点了没反应」冒充成功。
   *
   * BUG-500：**提示不再按来源归因**。跳过与否的唯一判据是**状态**（还能被 worker
   * 捡起的行可取消、已终态的行不可取消），与它走 TG 入库还是引擎下载无关。旧文案写死
   * 「选中的是入库任务 / 请在 Telegram 面板取消」是凭空断言：引擎行被跳过时也
   * 照样这么报，且把用户推出本视图 —— 而下载任务只有一种，区别仅是实现方式。
   *
   * BUG-976：可取消集由后端 `actions_for` 决定，含 `failed`/`interrupted`（它们不是
   * 终点，一次重试就复活）。真正的终态（已完成/已取消）在前端就不该可点 ——
   * 见 `cancellableSelected` 与选中条上的「可取消 N / 已选 M」读数，**不再用
   * 「点了才回一句不可取消」承载判据**。
   *
   * `e:`/`i:` 前缀保留作**内部行键**（两来源 id 命名空间不同，防撞名），不进
   * 任何用户可见字符串。
   */
  const cancelSelected = async () => {
    if (cancellableSelected.length === 0) return
    try {
      await Promise.all(cancellableSelected.map((k) => cancelOne(k)))
      setSelected(new Set())
      refresh()
      if (cancellableSelected.length < selected.size) {
        setError(t('download.panel.cancelSkipped', { n: selected.size - cancellableSelected.length }))
      }
    } catch (e) {
      fail(e)
    }
  }

  /**
   * 单个选中键 → 取消动作。
   *
   * 行查找用**全量** `items` 而不是当前档过滤后的 `engineRows`：切档后选中集可能
   * 残留上一档的行，用档内集合查会查不到 ⇒ 明明能取消的行被判成不可取消（这正是
   * 「选中内容无法取消」的一种成因）。
   */
  const cancelOne = (k: string) => {
    if (k.startsWith('e:')) return cancel(k.slice(2))
    const g = groups.find((x) => x.key === k.slice(2))
    return g ? run(g.latest, 'cancel') : Promise.resolve()
  }

  /** 选中集里**真实可取消**的子集（判据与后端 actions 同源，见 `cancelSelected`）。 */
  const cancellableSelected = useMemo(() => {
    const keys: string[] = []
    for (const k of selected) {
      if (k.startsWith('e:')) {
        const it = items.find((d) => d.id === k.slice(2))
        if (it && (it.actions ?? []).includes('cancel')) keys.push(k)
      } else if (k.startsWith('i:')) {
        const g = groups.find((x) => x.key === k.slice(2))
        if (g && (g.latest.actions ?? []).includes('cancel')) keys.push(k)
      }
    }
    return keys
  }, [selected, items, groups])

  /** 选中集里**真实可重试**的子集（BUG-249：判据与行内按钮同源，不另写一套）。 */
  const retryableSelected = useMemo(() => {
    const keys: string[] = []
    for (const k of selected) {
      if (k.startsWith('e:')) {
        // 同 `cancellableSelected`：查全量 `items`，不因当前档过滤而把已选行判成不可重试。
        const it = items.find((d) => d.id === k.slice(2))
        if (it && (it.actions ?? []).includes('retry')) keys.push(k)
      } else if (k.startsWith('i:')) {
        const g = groups.find((x) => x.key === k.slice(2))
        // BUG-744：TG 重试闸信任 daemon `actions`（与引擎行同口径），不再用 status 重算。
        if (g && (g.latest.actions ?? []).includes('retry')) {
          keys.push(k)
        }
      }
    }
    return keys
  }, [selected, engineRows, groups])

  /**
   * BUG-249：批量重试**选中的可重试子集**。
   *
   * 只发可操作的子集（不可重试的选中项不静默跳过 —— 选择条上的
   * 「可重试 M / 已选 N」就是这份差异的如实读数），按钮文案直出 M，
   * 满足「必须显示将影响多少条」。
   */
  const retrySelected = async () => {
    const ops: Array<() => Promise<unknown>> = []
    for (const k of retryableSelected) {
      if (k.startsWith('e:')) ops.push(() => retry(k.slice(2)))
      else if (k.startsWith('i:')) {
        const g = groups.find((x) => x.key === k.slice(2))
        if (g) ops.push(() => run(g.latest, 'retry'))
      }
    }
    if (ops.length === 0) return
    try {
      await Promise.all(ops.map((o) => o()))
      setSelected(new Set())
      refresh()
    } catch (e) {
      fail(e)
    }
  }

  /**
   * BUG-249 的「作用于当前筛选集合」批量重试入口随 BUG-500 撤销。
   *
   * 它的唯一载体是分区标题行上的「重试 N」按钮；标题行既已撤销（同一能力已在
   * 底部选中条：`dl-select-all` 全选后再点 `dl-batch-retry`，数字直出实际会
   * 被重试的条数），这里就不再留一条**不需要勾选、一次重跑全列表**的孤儿捷径 ——
   * 那正是「同一功能三个入口」里最容易误触的那个。
   */

  /** 选中集合按来源拆成两个 id/key 集合，下传给两个列表（避免跨来源键名冲突）。 */
  const engineSel = useMemo(() => {
    const s = new Set<string>()
    for (const k of selected) if (k.startsWith('e:')) s.add(k.slice(2))
    return s
  }, [selected])
  const ingestSel = useMemo(() => {
    const s = new Set<string>()
    for (const k of selected) if (k.startsWith('i:')) s.add(k.slice(2))
    return s
  }, [selected])

  if (loading && total === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-muted">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-surface-2 border-t-accent" />
        <p className="mt-4 text-sm">{t('download.list.loading')}</p>
      </div>
    )
  }
  // 分级（BUG-318 / BUG-355）：`error` = 聚合端点都没通（daemon 挂）⇒ 两侧都不可用；
  // `unavailable` = orig-tg 单侧取不到（重启中/被关闭）⇒ 走黄色 banner + 空态；
  // `downloadUnavailable` = 下载源（引擎）不可用 ⇒ 横幅如实报「均不可用」，不再写死
  // 「普通下载不受影响」。三者都**不清空**已拉到的行（清空即用户观感的「数据丢失」）。
  if (total === 0 && error != null) {
    // BUG-848：错误态走标准壳（PageError）—— 直出原因 + 重试，绝不渲染成空态。
    return (
      <PageError
        testId="dl-error"
        message={tgReason}
        retryLabel={t('download.list.retry')}
        onRetry={() => void refresh()}
      />
    )
  }

  return (
    /*
     * 布局：根弹性列 + 列表内滚动（BUG-316 段②）。入库组行实测 104 行全量同步
     * 渲染 ⇒ 单次 longtask ~240ms；改为窗口化后列表只渲染视口 ± overscan 行，
     * 概览/来源切片/banner 置顶（shrink-0），页面级滚动（main 的 overflow-y-auto）
     * 因面板 h-full 自然变 no-op。
     */
    <PageTemplate
      testId="dl-page"
      selection={
        <>
      {/* BUG-353：下载域选中控制面。选中任意行后出现，批量「取消选中」。 */}
      {/*
       * BUG-393：下载域选择条改用**全仓标准** `SelectionBar` —— 与剧集墙
       * 同一位置（底部居中浮层）、同一容器、同尺寸按钮。此前这里是顶部方块条
       * （`rounded-lg bg-accent/5 text-sm`）且**缺全选/全不选**（只有行勾 +
       * 「清空/取消选中」），与剧集墙两套形态。
       */}
      <SelectionBar
        count={selected.size}
        countLabel={t('download.selectedCount', { n: selected.size })}
        testId="dl-batch-bar"
        countTestId="dl-batch-count"
      >
        <SelectAllButtons
          onSelectAll={selectAllVisible}
          onSelectNone={clearSelection}
          allLabel={t('download.panel.selectAllPage')}
          noneLabel={t('download.panel.selectNone')}
          allTestId="dl-select-all"
          noneTestId="dl-select-none"
        />
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[11px]"
          onClick={clearSelection}
          data-testid="dl-batch-clear"
          title={t('download.panel.clearSelection')}
        >
          {t('download.panel.clear')}
        </Button>
        {/*
          BUG-249：批量重试选中项 —— 按钮上的数字 = **实际会被重试的条数**
          （可重试子集，不是 selected.size）。几十条同因失败逐条点重试正是本条缺陷。
        */}
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-[11px]"
          onClick={() => void retrySelected()}
          disabled={retryableSelected.length === 0}
          data-testid="dl-batch-retry"
          title={
            zh
              ? `重试选中的可重试任务（将影响 ${retryableSelected.length} 条）`
              : `Retry the selected retryable tasks (${retryableSelected.length} affected)`
          }
        >
          {t('download.item.retry')} {retryableSelected.length}
        </Button>
        <span className="text-[10px] text-muted" data-testid="dl-batch-retryable">
          {zh
            ? `可重试 ${retryableSelected.length} / 已选 ${selected.size}`
            : `${retryableSelected.length} retryable / ${selected.size} selected`}
        </span>
        {/*
          BUG-976：取消按钮必须**前置表达可作用集** —— 数字 = 实际会被取消的条数，
          0 条时 `disabled`。旧实现无条件可点、点了才回一句「未在传输队列中」，
          把能力边界做成一次失败反馈（用户 2026-11-13：「选中内容无法被取消」）。
        */}
        <Button
          size="sm"
          variant="default"
          className="h-7 px-2 text-[11px]"
          onClick={() => void cancelSelected()}
          disabled={cancellableSelected.length === 0}
          data-testid="dl-batch-cancel"
          title={
            zh
              ? `取消选中的可取消任务（将影响 ${cancellableSelected.length} 条）`
              : `Cancel the selected cancellable tasks (${cancellableSelected.length} affected)`
          }
        >
          {t('download.panel.cancelSelectedLabel')} {cancellableSelected.length}
        </Button>
        <span className="text-[10px] text-muted" data-testid="dl-batch-cancelable">
          {zh
            ? `可取消 ${cancellableSelected.length} / 已选 ${selected.size}`
            : `${cancellableSelected.length} cancellable / ${selected.size} selected`}
        </span>
      </SelectionBar>
        </>
      }
      toolbar={
        <>
      {tgUnavailable && (
        <div
          className="shrink-0 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
          data-testid="dl-tg-unavailable"
        >
          {tgScopeText}：{tgReason}
          {/* 仅当「只有 TG 取不到」且仍有快照行时，才提示「断开前的最后快照」；
              两侧都挂时不适用（BUG-355） */}
          {unavailable != null && !dlDown && ingestRows.length > 0 && t('download.panel.snapshotNote')}
        </div>
      )}
        </>
      }
    >

      {total === 0 ? (
        <PageEmpty
          testId="dl-empty"
          title={t('download.panel.emptyTitle')}
          hint={
            tgUnavailable
              ? (dlDown
                  ? t('download.panel.emptyRecover')
                  : t('download.panel.emptyTg'))
              : t('download.panel.emptyHint')
          }
          icon={
            <svg className="h-8 w-8 text-muted" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
            </svg>
          }
        />
      ) : (
        /*
         * BUG-372：engine 行与入库行合并进**同一个** VirtualList —— 一个滚动区
         * 全覆盖（旧结构把 engine 行钉在 `shrink-0` 块里置于滚动器外，入库源
         * 抖动取不到时整个面板无从滚动，用户观感「他为什么不滚」）。
         *
         * 窗口化沿用 BUG-316 段②：estimate 取 engine 行实测高 116px，入库折叠
         * 行 108px / 展开行 432px 由 VirtualList 内 measure-and-cache 逐帧收敛；
         * 行间距 10px 烘进 rowClassName（pb-2.5）。行键 `e:`/`i:` 前缀与选中
         * 集合同一套命名空间，防跨来源撞名。
         */
        <VirtualList<DLRow>
          className="min-h-0 flex-1 overflow-y-auto"
          testId="dl-group-list"
          items={dlRows}
          estimate={116}
          overscan={6}
          keyOf={(r) =>
            r.kind === 'section'
              ? `s:${r.section}`
              : r.kind === 'engine'
                ? `e:${r.item.id}`
                : `i:${r.group.key}`
          }
          rowClassName="pb-2.5"
          renderItem={(r) => {
            /*
             * BUG-1214：阶段标题行只出「阶段名 + 条数」，不带动作、不带跨组聚合读数
             * （见文件头 `DLRow` 注释：这是它与 BUG-500 被撤销那版的差别）。
             */
            if (r.kind === 'section') {
              return (
                <div
                  className="flex items-baseline gap-2 px-1 pb-1 pt-3 text-xs font-medium text-fg-mid"
                  data-testid={`dl-section-${r.section}`}
                >
                  <span>{t(`download.section.${r.section}`)}</span>
                  <span className="text-muted" data-testid={`dl-section-count-${r.section}`}>
                    {r.count}
                  </span>
                </div>
              )
            }
            return r.kind === 'engine' ? (
              <DownloadItem
                item={r.item}
                selected={engineSel.has(r.item.id)}
                onToggleSelect={(id) => toggleSelect('e:' + id)}
              />
            ) : (
              <IngestGroupRow
                group={r.group}
                selected={ingestSel.has(r.group.key)}
                onToggleSelect={(key) => toggleSelect('i:' + key)}
                onAction={(task, action) => {
                  void run(task, action).catch(fail)
                }}
                onRemove={(task) => {
                  void remove(task).catch(fail)
                }}
                onGoLibrary={(task) => {
                  void goLibrary(task)
                }}
                onViewInTg={viewInTg}
                onDownloadSelected={(chatId, messageIds) => {
                  void downloadSelected(chatId, messageIds)
                }}
              />
            )
          }}
        />
      )}
    </PageTemplate>
  )
}
