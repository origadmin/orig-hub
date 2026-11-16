import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Sidebar } from './Sidebar'
import { DownloadPanel } from '../domains/download/DownloadPanel'
import { AddDownloadDialog } from '../domains/download/AddDownloadDialog'
import { useIngestGroups } from '../domains/download/useIngestGroups'
import { usePluginStatuses } from '../domains/plugins/pluginStatus'
import { countEngineBucket } from '../domains/download/dlBuckets'
import { SettingsPanel } from '../components/SettingsPanel'
import { TgPanel } from '../components/TgPanel'
import { FilesPanel } from '../domains/files/FilesPanel'
import { SeriesPanel } from '../domains/series/SeriesPanel'
import { getLibraryStats, listSeries } from '../api/media'
import { MediaViewer } from '../components/MediaViewer'
import { ErrorBoundary } from '../components/ui/ErrorBoundary'
import { PluginPage } from './PluginPage'
import { usePluginNavItems } from './pluginNav'
import { Button, TONE_VARIANT } from '../components/ui/button'
import { TitleBar } from './TitleBar'
import { ContextBar } from './ContextBar'
import { LibraryReadout } from './LibraryReadout'
import { TgCacheEntry } from '../components/TgCacheEntry'
import { CacheManagerDialog } from '../components/CacheManagerDialog'
import { IngestPopover } from './IngestPopover'
import { EngineStatusPopover } from './EngineStatusPopover'
import { PluginStatusPill } from './PluginStatusPill'
import { StatusBarDebug } from './StatusBarDebug'
import { NotificationCenter } from './NotificationCenter'
import { useStore } from '../store/useStore'
import { selectActiveSpeedLabel, selectHasActiveSpeed } from '../store/selectors'
import { CONN_DOT, CONN_LABEL, useConnState } from '../store/connState'
import { useEvent } from '../hooks/useEvent'
import { useTranslation } from '../i18n'
import { copyToClipboard } from '../lib/env'
import {
  DEFAULT_NAV,
  navigate,
  isPluginView,
  isSeriesMode,
  pluginIdOf,
  type NavState,
  type PanelMode,
  type SidebarCounts,
  type ViewId,
} from '../nav'
import { SharePanel } from '../domains/share/SharePanel'
import { TranscodePanel } from '../domains/plugins/TranscodePanel'
import { useDaemonWatchdogEvents } from '../api/useDaemonWatchdog'
import { cn } from '../lib/utils'

export function MainLayout() {
  /**
   * 全局导航状态（M0-T01）：五项域 + 两棵树，单一真源。
   *
   * M0 前这里是 `useState<ViewId>('all')`（七值自由枚举，把「下载三档」与
   * 「文件/TG/设置」混在一层）。现在 `view` 只表示**域**，树选择在
   * `dlFilter` / `fmode` 里 —— 域间只经 `navigate()` 切换（见 nav/index.ts）。
   */
  const [nav, setNav] = useState<NavState>(DEFAULT_NAV)
  /** 当前域（`nav` 的五个值之一）：渲染分配额与 CSS 分支都只读它 */
  const { view } = nav
  // BUG-1037：壳侧保活看门狗恢复引擎后，给用户一条可见提示并刷新引擎身份。
  useDaemonWatchdogEvents()
  const [collapsed, setCollapsed] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  /**
   * 侧栏徽标的事实计数（各域面板上报，不在此处另算）。
   *
   * **按键合并**（2026-11-14 域界限裁定）：文件域只写 `files`/`byCategory`、
   * 剧集域只写 `series`/`favorites`/`tags`；旧写法 `onCounts={setFilesCounts}`
   * 是整对象替换 ⇒ 切域后另一棵树的数字被清零，那是不一致的另一种形态。
   * 初始只给 `files`：其余键「无真源」= 不渲染，由对应域（或下方壳层补位）填。
   */
  const [filesCounts, setFilesCounts] = useState<Partial<SidebarCounts>>({ files: 0 })
  /**
   * 计数上报**按键合并**。
   */
  const mergeCounts = useCallback((c: Partial<SidebarCounts>) => {
    setFilesCounts((prev) => ({ ...prev, ...c }))
  }, [])
  /**
   * 媒体库树计数补位（`series` / `favorites` / `tags`）。
   *
   * 为什么壳层要管：侧栏的**媒体库树**在文件域下同样可见（媒体库父行 + 收藏子项），
   * 但它的数只由剧集面板上报 —— 剧集域没挂载过就永远是「无真源」，用户看到的是
   * 「这棵树没数字」。壳层补位取**同一份端点的同一口径**（`listSeries` 过滤
   * `hasBytes` 的行数 / `LibraryStats.favorites`），不是另算一套。
   *
   * 只填**尚未被任何域写过**的键（`??`）：域内上报永远优先，壳层只是兜底，
   * 不会在切域时把面板的精确值冲掉。
   */
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [seriesRows, s] = await Promise.all([listSeries(), getLibraryStats()])
        if (!alive) return
        // 与剧集面板同一判据：`hasBytes !== false`（缺字段按可见处理）。
        const visible = seriesRows.filter((x) => x.hasBytes !== false).length
        setFilesCounts((prev) => ({
          ...prev,
          series: prev.series ?? visible,
          favorites: prev.favorites ?? s.favorites,
          tags: prev.tags ?? s.tags,
        }))
      } catch {
        // 媒体库不可用：不写任何键（「取不到」≠「没有」），侧栏保持无数字。
      }
    })()
    return () => {
      alive = false
    }
  }, [])
  const { t } = useTranslation()
  /** 连接状态点唯一渲染点（BUG-169 终裁=右下角）：真源 `store/connState.ts`。 */
  const connState = useConnState()
  // BUG-134: 状态栏下载速度改读全局选择器，与全局速度文案同源（不再用 active.reduce 自算一套）
  const activeSpeedLabel = useStore(selectActiveSpeedLabel)
  const hasActiveSpeed = useStore(selectHasActiveSpeed)
  const downloads = useStore((s) => s.downloads)
  const refresh = useStore((s) => s.refresh)
  const pauseAll = useStore((s) => s.pauseAll)
  const resumeAll = useStore((s) => s.resumeAll)
  const clearCompleted = useStore((s) => s.clearCompleted)
  const toast = useStore((s) => s.toast)
  const clearToast = useStore((s) => s.clearToast)
  const viewer = useStore((s) => s.viewer)
  const viewerHidden = useStore((s) => s.viewerHidden)
  const setViewerHidden = useStore((s) => s.setViewerHidden)
  const setViewerIndex = useStore((s) => s.setViewerIndex)
  const closeViewer = useStore((s) => s.closeViewer)
  const tgService = useStore((s) => s.tgService)
  const refreshTgState = useStore((s) => s.refreshTgState)
  const probeTg = useStore((s) => s.probeTg)

  useEffect(() => {
    /*
     * BUG-707：**`init()` 与 daemon 拉起已搬到 `BootGate`**（`App.tsx` 包住整个界面）。
     *
     * 原写法在这里先 `init()`、再 `ensureDaemonReady()`，两者**并发**：`init()` 的
     * `GET /api/downloads` 与 `GET /api/config` 会落在「daemon 还没监听」的空端口上
     * ⇒ 首屏必报 `daemon 不可达（Failed to fetch）`。用户判定「APP启动 = daemon 必定 OK」，
     * 所以顺序由闸门保证：**就绪之后**本组件才会被挂载。
     *
     * 这里只留「SSE 断线时的兜底刷新」——它本来就该在界面活着的时候跑。
     */
    /*
     * 兜底刷新：仅在 SSE 断线（connected=false）时真正拉取。
     *
     * BUG-282：原来是无条件 `setInterval(5s)` + `.catch(()=>{})` —— daemon 未启动时
     * `connected` 恒 false，于是每 5s 发一次必败请求、**永不休止**（实测 12 次/分钟），
     * `.catch` 还把「连不上」这件事吞掉了。现在改成一次性定时器 + 失败退避：
     * 成功回 5s，连续失败 5→10→20→40→60s 封顶，成功一次立刻复位。
     * 退避只降低重试频率，不放弃恢复能力（最长 60s 仍会再试）。
     */
    let failures = 0
    let timer: number | undefined
    const tick = () => {
      const st = useStore.getState()
      if (st.connected) {
        failures = 0
        schedule()
        return
      }
      // `refresh()` 自己吞掉异常并写进 `error`（它要维持「一次失败不炸界面」的语义），
      // 所以退避的判据不是 promise 是否 reject，而是 store 里是否留下了 error。
      void refresh().finally(() => {
        failures = useStore.getState().error ? failures + 1 : 0
        schedule()
      })
    }
    const schedule = () => {
      const delay = Math.min(5000 * 2 ** Math.min(failures, 4), 60000)
      timer = window.setTimeout(tick, delay)
    }
    schedule()
    return () => {
      if (timer) window.clearTimeout(timer)
    }
  }, [refresh])

  /*
   * M0-T01 / M0-T05：**删除「TG 不可用就把用户弹回」的 effect**。
   *
   * 这个 effect 与「入口常驻 + 面板内引导空态」直接冲突：入口放行了，用户进来
   * 又被踢走，等于没改。而 `unavailable`（连不上 Telegram）正是**必须让用户
   * 留下来修**的状态（BUG-094 的原话）。
   *
   * 门控没有消失，只是换了位置：`resolveTgFeatureReady(tgService)` 现在由
   * `TgPanel` 自己算（判据仍是同一处选择器，不写第二份 —— BUG-177），
   * 未启用/未登录时渲染 `TgOnboarding` 引导卡，其中「启用 Telegram 插件」
   * 跳到设置·Telegram。**入口在任何状态下都不消失。**
   */

  // TG 开关变化 / 启动期重探测（BUG-097）：退避探测已抽成 store 的 `probeTg` 复用 ——
  // 开启侧 daemon 拉起 orig-tg 需要时间，最多重试 5 次、就绪即停；关闭侧探一次即可
  // （必为不可达，TG 入口随之摘除）。这是**有界探测**，不是常驻轮询。
  useEffect(() => {
    if (!tgService.enabled) {
      void refreshTgState()
      return
    }
    return probeTg()
  }, [tgService.enabled, refreshTgState, probeTg])

  // 全局错误 toast：按钮/操作失败时的用户可见反馈（自动消失）
  // BUG-384：错误必须「可读、可复制、可跟踪」——旧形态 4 秒固定消失，
  // 用户第 5 次报「错误没有数据支撑，无法说明具体、无法排错」。
  // 现在：悬浮/聚焦暂停消失（读得完）、带时间戳（对得上发生时刻）、
  // 一键复制诊断串（贴进报告即有 时间+原文）。
  const [toastPaused, setToastPaused] = useState(false)
  const [toastCopied, setToastCopied] = useState(false)
  useEffect(() => {
    if (!toast || toastPaused) return
    const t = setTimeout(() => clearToast(), 4000)
    return () => clearTimeout(t)
  }, [toast, toastPaused, clearToast])
  useEffect(() => {
    if (!toastCopied) return
    const t = setTimeout(() => setToastCopied(false), 1500)
    return () => clearTimeout(t)
  }, [toastCopied])

  // BUG-134: 状态栏下载速度改读 `selectActiveSpeedLabel`（store/selectors.ts），与全局速度文案同源，
  // 不再在此处用 `active.reduce` 自算一套口径。
  /**
   * 「下载中」档 = 下载中 | 排队 | 空闲。与侧栏徽标、状态栏共用同一口径，
   * 保证「徽标数 == 点进去的条数」；注意与上面的 active 不是一回事 ——
   * active 只算真正在跑的，不含 idle（否则只有 idle 任务时「全部暂停」会亮起却空转，
   * 那就是新造一个死按钮）。
   */
  /**
   * 入库任务的**唯一轮询点**（M3 · BUG-300）。
   *
   * 既供侧栏/状态栏计数，也经 props 下传给 `DownloadPanel`。让面板自己再拉一份
   * 会得到「两次轮询 + 两个时刻的状态」——那正是「徽标数 ≠ 点进去的条数」的来源
   * （BUG-082 三处同源纪律：徽标 / 树档 / 列表三处必须同源）。
   *
   * 按视图在场门控（2026-10-16 用户裁定「不在其位不谋其政」）：不在场时
   * hook 不拉不起轮 —— 否则任何视图都在每 3s 读 SQLite 的 `/api/activity`。
   * 侧栏/状态栏的入库计数在场外显示最后已知快照，切回在场视图立即刷新。
   *
   * **TG 域也算「在位」**（2026-10-17 入口终裁）：上下文栏的「入库流水线」入口在
   * TG 域渲染「在传 / 待处理 / 已缓存」小计数，它就是本 hook 的消费者 —— 门控若不
   * 含 tg，用户停在 TG 域看到的会是切走前的冻结快照，计数不动。故门控 = 下载域 ∪ TG 域。
   * 仍然是**同一处轮询**（不新增数据源，BUG-082 三处同源纪律）。
   *
   * BUG-349：入库流水线面板打开时，**这条链让位**。
   * 面板自己就拉全量任务明细（`GET /api/tg/cache/tasks/all`），而本 hook 走
   * `/api/activity`，服务端每次命中还要回源同一份约 55KB 的任务全量 —— 两条链
   * 并存就是同一份数据每 3-5s 被拉两遍（实测 TG 域稳态 2.87 请求/秒）。
   * 面板在场时它是**专业面**：由它独家拉；入口只读最后已知快照（BUG-343 的
   * last-known 口径）。面板关掉后本链自动接管，轮次回到入口自己手上。
   */
  const cacheManagerOpen = useStore((s) => s.tgCacheManagerOpen)
  /** BUG-701：底栏两个非模态浮层的开关（局部状态 —— 与视图无关，不需要进 store）。 */
  const [ingestOpen, setIngestOpen] = useState(false)
  const [engineOpen, setEngineOpen] = useState(false)
  const setCacheManagerOpen = useStore((s) => s.setTgCacheManagerOpen)
  const cacheManagerView = useStore((s) => s.tgCacheManagerView)
  const ingest = useIngestGroups(
    /*
     * BUG-510：门控补上「面板开着」。
     *
     * 面板现在挂在根部（任何视图都能开），它的「去媒体库查看」与底栏计数读取的是
     * 本 hook 的快照；若门控还只看视图名，从文件域打开面板时计数就停在上次视图的
     * 冻结值。事件驱动之下（BUG-505，零定时器）多算一个在场条件不产生轮询成本。
     */
    view === 'download' || (view === 'tg' && !cacheManagerOpen) || cacheManagerOpen,
  )
  /** BUG-746/748：插件状态唯一模型（底栏浮层 + 关于页同源）。 */
  const plugins = usePluginStatuses()
  /**
   * 注册表驱动的插件页（BUG-848 §3.4）：侧栏项与渲染落点都由 `pluginNav` 数据决定，
   * 本组件**不为任何具体插件写分支** —— 这是「新增插件前端 git diff = 0」的前提。
   */
  const pluginNav = usePluginNavItems()
  /**
   * BUG-505：**页面级唯一的手动刷新入口**。
   *
   * 用户原话：「手动请求应该页面整体提供一个刷新按钮就行了」。此前每个域
   * 各自有刷新（节头「重新扫描订阅」、行内「拉取新内容」、下载页动作组），
   * 而它们各自只覆盖自己那一小块 —— 用户想看「现在整体什么状态」时无处可点。
   *
   * 这一颗覆盖当前窗口能取到的三件事：下载列表、TG 服务态、入库快照。
   * 不进领域细节（那三个按钮仍然在各自的上下文里），只做「全部重取一遍」。
   */
  const [refreshingAll, setRefreshingAll] = useState(false)
  const handleRefreshAll = useCallback(() => {
    if (refreshingAll) return
    setRefreshingAll(true)
    void Promise.allSettled([refresh(), refreshTgState()])
      .then(() => ingest.refresh())
      .finally(() => {
        // 转一小会儿即可：按钮不是进度条，转太久会被读成「还在跑」。
        window.setTimeout(() => setRefreshingAll(false), 600)
      })
  }, [refreshingAll, refresh, refreshTgState, ingest])
  /** BUG-384：toast 时间戳（本地 HH:MM:SS）—— 错误可跟踪的第一项数据。 */
function fmtClock(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 概览 = 「笼统的数据」：按**内容对象**计数，不是按原始任务记录数。 */
  const overview = ingest.overview

  /**
   * 引擎任务按树档计数 —— **与下载域列表同一个谓词**（`dlBuckets.ts`）。
   *
   * BUG-377：这三行原先各自手写 `d.status === '...'`，而列表在 `DownloadPanel`
   * 里另写一份 switch ⇒ 改一处就分裂成「徽标 3、列表 0」。现在共用
   * `countEngineBucket`，「数出来的 = 筛出来的」由构造保证。
   */
  const downloadingCount = countEngineBucket(downloads, 'running')
  const pausedCount = countEngineBucket(downloads, 'paused')
  // BUG-565：「失败」档徽章必须与该档列表**同一判据**（ENGINE_FAILED 子集）。
  // 不能用下面那个 `failed` 三态读数（含 cancelled）—— 那是状态栏语义，
  // 拿它当徽章会「徽章 N、列表 M」不同源（BUG-377 同型）。
  const failedBucketCount = countEngineBucket(downloads, 'failed')
  const completedCount = countEngineBucket(downloads, 'done')
  // error / cancelled / interrupted 同属「未成功终态」。**只服务状态栏读数**
  // （下方 `main.status` 的 `{failed}` 占位符）—— 侧栏树档已按 BUG-314 撤档
  // （曾误设「已取消」独立档，越权解读用户「记录不消失」诉求；记录可见性由
  // 「全部」+「已暂停」档承担），这条只读不导航。
  // 删掉这行 tsc 照样绿（占位符缺失只显示空字符串），状态栏的失败数会静默消失
  // —— 典型假绿，勿删。`interrupted`（BUG-319）必须在内：它是「进程消失留下的行」，
  // 漏了它状态栏就少报一类失败。
  const failed = downloads.filter(
    (d) => d.status === 'error' || d.status === 'cancelled' || d.status === 'interrupted',
  )
  // 全局聚合进度（BUG-004 / 2026-10-29 裁定）：**按任务数量**，不是字节。
  // done = 已完成数，total = 当前列表任务总数，进度 = round(done/total*100)。
  // 旧字节口径（1GB 与 1KB 文件等同加权）与「数量进度」语义相反，已废除。
  const totalTasks = downloads.length
  const doneTasks = downloads.filter((d) => d.status === 'completed').length
  const globalProgress = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0
  // 列表里有任何任务就显示进度条（含已完成 / 进行中）；无任务则隐藏。
  const hasProgressTasks = totalTasks > 0

  /**
   * 唯一的域间通道（M0-T01）：`navigate()` 是跨域跳转的唯一真源，
   * 禁止在组件里各自 `setView('tg')`（域间零直接 import，设计原则 4）。
   *
   * 切域时**保留**另一域的树选择（用户切走再回来不该丢上下文）；
   * 显式传入的树选择覆盖。规则见 `nav/index.ts::navigate`。
   */
  const handleNavigate = useEvent((view: ViewId, opts?: Parameters<typeof navigate>[2]) =>
    setNav((prev) => navigate(prev, view, opts)),
  )

  /**
   * 上下文栏的四个操作回调：必须 `useEvent` 恒定引用。
   * 原写法 `onClick={() => pauseAll()...}` 是内联箭头，每次渲染都是新引用，
   * 会让 `ContextBar` / `ContextBarActions` 的 memo 形同虚设（AGENTS.md §5）。
   */
  const handleNewDownload = useEvent(() => setAddOpen(true))
  // 这三个 store 方法内部已聚合失败并通过 toast 提示（见 useStore 的 pauseAll 等），
  // 此处的 catch 仅为防止 unhandled rejection —— 不要再叠一层 toast，否则同一失败弹两遍。
  const handlePauseAll = useEvent(() => void pauseAll().catch(() => {}))
  const handleResumeAll = useEvent(() => void resumeAll().catch(() => {}))
  const handleClearCompleted = useEvent(() => void clearCompleted().catch(() => {}))
  /**
   * TG 未绑定引导区的出口：跳到设置页（→ 账号 Tab）复用已有的绑定入口。
   * 不在此处另起一套登录流程 —— 登录表单归 `AccountsPanel`，只有一份实现。
   */
  const handleGoAccounts = useEvent(() => handleNavigate('settings', { section: 'plugins' }))
  /** 共享域关闭态的出口：服务开关归「设置 → 共享」，不在此页另起一套启用流程。 */
  const handleGoShareSettings = useEvent(() =>
    handleNavigate('settings', { section: 'share' }),
  )
  /**
   * 入库流水线 → 媒体库的跨视图出口。
   *
   * 缓存是「订阅内容 → 媒体库」的入库准备物，成品在媒体库里：流水线点了
   * 「去媒体库查看」，就地起播之后要落在媒体库（而不是回到 TG 面板），
   * 否则「查看」只是一次播放器弹出，用户从没到达过成品所在的地方。
   * 视图 state 在本组件（局部），接线只能是这一个回调 —— 组件间不另开通道。
   */
  const handleOpenMedia = useEvent(() => handleNavigate('series', { smode: 'lib-series' }))
  /**
   * 面板落点 → 域的分派（2026-10-30 剧集独立成域）。
   *
   * `MediaLibraryPanel` 两域共用、只报落点值。若是剧集坐标（`lib-series` /
   * `series:<id>`）就落剧集域，文件坐标（`cat-all` / `cat:<kind>`）落文件域。
   * 于是「在文件墙里点进一部剧」会自动切到剧集域，而不是把剧集下钻塞进文件域状态；
   * 反向（在剧集里点开某个文件）同理。判别走 nav 单一真源。
   */
  const handleModeChange = useEvent((m: PanelMode) =>
    isSeriesMode(m) ? handleNavigate('series', { smode: m }) : handleNavigate('files', { fmode: m }),
  )
  /**
   * BUG-305：媒体库 → TG 面板的跨域出口（`handleOpenMedia` 的反向对应）。
   *
   * 「在 TG 中查看」的应用内落点：入口先把来源坐标设进 store 正向焦点
   * （`setPendingTgFocus`），这里只负责经 nav 契约切到 tg 域 —— TgPanel 挂载/
   * 可见时消费焦点（选频道 + 定位消息）。视图 state 在本组件（局部），
   * 接线只能是这一个回调（组件间不另开通道，域间零直接 import）。
   */
  const handleOpenTg = useEvent(() => handleNavigate('tg'))

  /**
   * BUG-723（用户 2026-11-03 第 1 条）：「小窗的需求就是播放不被打断. 按你的逻辑小窗有什么?」
   *
   * 上一版把「关掉播放页」做成「结束画中画」—— 那等于把小窗唯一的用途取消了：
   * 用户开小窗就是为了**去干别的、回来接着看**，结果一去不回。
   *
   * 现在的语义按「此刻有没有小窗」分岔：
   *   · 在画中画里 ⇒ 关闭只**隐藏**播放页（`viewerHidden`），元素留在文档里，
   *     解码与 PiP 会话都不中断，用户在小窗里继续看；
   *   · 不在画中画 ⇒ 真关（`closeViewer`，卸载 + 停解码 + 释放音频设备）。
   * 不这么做的话，没有小窗时隐藏播放页 = 有声音没画面，那是更糟的缺陷。
   */
  const handleViewerClose = useEvent(() => {
    if (document.pictureInPictureElement) {
      setViewerHidden(true)
      return
    }
    closeViewer()
  })

  /**
   * BUG-723：小窗「返回标签页」= 把播放页翻回来。
   *
   * 隐藏态下唯一能把页面找回来的路径就是这条事件 —— 不接它，用户只能重启应用。
   * 用**捕获**阶段监听：`leavepictureinpicture` 派发在 `<video>` 上，捕获不受冒泡
   * 行为差异影响（WebView2 与 Chromium 在媒体事件上的冒泡口径并不一致）。
   */
  useEffect(() => {
    if (!viewer) return
    const onLeave = () => setViewerHidden(false)
    document.addEventListener('leavepictureinpicture', onLeave, true)
    return () => document.removeEventListener('leavepictureinpicture', onLeave, true)
  }, [viewer, setViewerHidden])

  // 下载档位过滤已随 M0-T02 移入 `domains/download/DownloadPanel`（读 nav.dlFilter）。
  // 本组件只保留**状态栏/徽标口径**用的三个桶（BUG-082 三处同源纪律）。

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      {/* 自定义标题栏（与系统样式一致） */}
      <TitleBar title="Orig Hub" />

      <div className="relative flex min-h-0 flex-1">
        {/* 全局播放器页：打开时独占整个内容区（连侧边导航在内无任何模块信息），返回后回到原视图。
            BUG-723：小窗播放中「返回」只隐藏（`viewerHidden`），**不卸载** —— 元素一移除，
            画中画就成了无法返回的孤儿窗口。`opacity-0` 而不是 `display:none`：后者会把元素
            从渲染树摘掉，WebView2 同样会结束 PiP。`inert` 断掉隐藏层的焦点与交互。 */}
        {viewer && (
          <div
            className={cn(
              'absolute inset-0 z-40 flex bg-background',
              viewerHidden && 'pointer-events-none opacity-0',
            )}
            aria-hidden={viewerHidden || undefined}
            inert={viewerHidden || undefined}
            data-testid="viewer-host"
            data-hidden={viewerHidden ? '1' : '0'}
          >
            <MediaViewer
              className="min-w-0 flex-1"
              items={viewer.items}
              index={viewer.index}
              onIndex={setViewerIndex}
              onClose={handleViewerClose}
              title={viewer.title}
              continuous={viewer.continuous}
              hidden={viewerHidden}
            />
          </div>
        )}
        {/*
          侧栏（M0-T01）：五项域 + 两棵树。
          - `nav` 是单一真源；`onNavigate` 是唯一入口；
          - counts 由各域面板上报（`filesCounts` / 下载三桶），不在此处另算一套；
          - **不再传 `tgReady`**：入口常驻，门控移入 TgPanel 内部空状态（M0-T05）。
            这是 BUG-094 口径的改变 —— 只影响面板内容，不影响导航位。
        */}
        <Sidebar
          nav={nav}
          onNavigate={handleNavigate}
          collapsed={collapsed}
          onToggle={() => setCollapsed((c) => !c)}
          pluginNav={pluginNav}
          counts={{
            // 「无真源」用 `undefined` 表达（不是 0）：侧栏按 `typeof === 'number'`
            // 判定渲染，0 与「不知道」必须可区分（BUG-999 口径）。
            files: filesCounts.files ?? 0,
            // 下载域各桶 = 引擎任务 + 入库对象（M3/BUG-300，口径见上方 overview 注释）
            // BUG-377：「已暂停」档 = 所有停止项 ⇒ 徽标必须把入库侧的停止项
            // （stalled + cancelled）也数进来，否则徽标 0 而列表 5 行。
            downloading: downloadingCount + overview.active,
            paused: pausedCount + overview.stalled + overview.cancelled,
            // BUG-565：引擎 failed 子集 + 入库 stalled（failed|interrupted），
            // 与该档 groupInBucket/engineInBucket 判据逐字同源。
            failed: failedBucketCount + overview.stalled,
            completed: completedCount + overview.done,
            series: filesCounts.series,
            tags: filesCounts.tags,
            // BUG-999：收藏计数由文件域面板按 `LibraryStats.favorites` 上报，
            // 本处只中转（不许拿分页剧集列表 filter 一遍当总数）。
            favorites: filesCounts.favorites,
            // BUG-456：分类子项计数由文件域面板上报，本处只中转（不许另算）。
            byCategory: filesCounts.byCategory ?? {},
          }}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          {/*
            顶部上下文栏（BUG-083）：高度恒为 h-12 shrink-0 且恒定渲染，
            内容随视图切换（下载视图给操作、其余给标题 + 全局态），因此不需要占位。
          */}
          <header
            className="flex h-12 shrink-0 items-center gap-3 border-b border-border-subtle bg-surface/60 px-4"
            data-testid="context-bar-header"
          >
            <ContextBar
              nav={nav}
              onNewDownload={handleNewDownload}
              onPauseAll={handlePauseAll}
              onResumeAll={handleResumeAll}
              onClearCompleted={handleClearCompleted}
            />
            {/*
             * BUG-505：全局刷新 —— 页面整体唯一的手动入口（见 handleRefreshAll）。
             * 放在上下文栏右侧而不是各域节头：它不属于任何一个域。
             * BUG-525：原为纯 RefreshCw 图标 + `rounded-md` 无边框无文字（仅 title/aria）
             * ⇒ 违反 `docs/standards/buttons.md` §3「必须有可见文字 + 边框」。
             * 图标降为**前缀**，文字恒可见（common.refreshAll = 刷新 / Refresh，中文 2 字）。
             *
             * BUG-541（2026-10-29 用户报「大小不一致 / 没有背景色 / 间隔无」）：
             * 三处都归到标准上，不再靠调用点自觉 ——
             *   ① 尺寸：与同排库级动作组同为 `sm`（h-8 px-3），不再用 `xs`（h-7）自成一刻度；
             *   ② 外观：`TONE_VARIANT.subtle`（有底 + 边框），不再是 `secondary`(outline) 的透明底；
             *   ③ 间隔：由 `<header>` 的 `gap-3` 提供 12px，**不再用 `ml-auto` 表达间距**
             *      （grid 是 `flex-1`，剩余空间被它吃满 ⇒ `ml-auto` 实际为 0，间距全靠运气）。
             */}
            <Button
              type="button"
              data-testid="global-refresh"
              onClick={handleRefreshAll}
              disabled={refreshingAll}
              title={t('common.refreshAll')}
              variant={TONE_VARIANT.subtle}
              size="sm"
              className="shrink-0 gap-1"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${refreshingAll ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{t('common.refreshAll')}</span>
            </Button>
          </header>

          {/* Content：设置页自带内滚动（标题置顶占满），其余视图用外层滚动 */}
          <main
            className={cn(
              'flex-1 overflow-hidden',
              // tg / files 两域自带内滚动与分栏，外层不再套滚动（M0 前 media 同理）
              (view === 'tg' || view === 'files') && 'flex',
              // BUG-848：页面留白与内滚动归 `PageTemplate`（唯一来源 PAGE_GUTTER）——
              // main 不再为单个视图挂 `overflow-y-auto p-4`，否则「各页各写留白」
              // 的第二实现会在这里复活（转码页自带 px-4 py-4 正是这么来的）。
            )}
          >
            {view === 'settings' ? (
              <SettingsPanel
                section={nav.section}
                onSectionChange={(s) => setNav((prev) => navigate(prev, 'settings', { section: s }))}
                onOpenShare={() => setNav((prev) => navigate(prev, 'share'))}
              />
            ) : view === 'tg' ? (
              <ErrorBoundary>
                <TgPanel
                  tgMode={nav.tgMode}
                  onTgModeChange={(m) => setNav((prev) => navigate(prev, 'tg', { tgMode: m }))}
                  onOpenAccounts={handleGoAccounts}
                />
              </ErrorBoundary>
            ) : view === 'share' ? (
              <ErrorBoundary>
                <SharePanel onOpenSettings={handleGoShareSettings} />
              </ErrorBoundary>
            ) : view === 'transcode' ? (
              /* 格式转换插件（BUG-754）：插件域的一员，不是新的一级分组。
                 BUG-760：未就绪处置框的「打开 ffmpeg 设置」出口 —— 域间只走 navigate，
                 定位到设置页 ffmpeg 卡所在的分区（plugins）。 */
              <ErrorBoundary>
                <TranscodePanel
                  onOpenFfmpegSettings={() => handleNavigate('settings', { section: 'plugins' })}
                />
              </ErrorBoundary>
            ) : view === 'download' ? (
              <ErrorBoundary>
                <DownloadPanel
                  dlFilter={nav.dlFilter}
                  items={downloads}
                  ingest={ingest}
                  // 「去媒体库查看」的出口（BUG-300 复报④）：入库行的 goLibrary 是
                  // 共享 hook，但 `onOpenMedia` 是可选的 —— 宿主不给就只起播不切
                  // 视图，按钮照样渲染（死按钮，用户原话「跳转查看」没实现）。
                  // 视图 state 在本组件，接线只能是这一个回调（与 handleOpenTg 同理）。
                  onOpenMedia={handleOpenMedia}
                  // BUG-550：「来源消息」跳转的出口 —— 与 onOpenMedia 对称的跨域通道。
                  onOpenTg={handleOpenTg}
                />
              </ErrorBoundary>
            ) : view === 'series' ? (
              /* 剧集域（2026-10-30 B 方案）：剧集墙 + 剧集下钻。
                 与文件域共用 MediaLibraryPanel，各自持有自己的域内选择。 */
              <ErrorBoundary>
                <SeriesPanel
                  nav={nav}
                  onModeChange={handleModeChange}
                  onCounts={mergeCounts}
                  onOpenTg={handleOpenTg}
                />
              </ErrorBoundary>
            ) : isPluginView(view) ? (
              /* 插件域兜底（BUG-848 §3.4）：`plugin:<id>` 一律由 PluginPage 按
                 声明式模板渲染。这里**故意不是** `view === '某个插件'` 的分支 ——
                 新增插件不需要动这个文件。 */
              <ErrorBoundary>
                <PluginPage
                  pluginId={pluginIdOf(view) ?? ''}
                  title={pluginNav.find((p) => p.id === pluginIdOf(view))?.label}
                />
              </ErrorBoundary>
            ) : (
              <ErrorBoundary>
                <FilesPanel
                  nav={nav}
                  onModeChange={handleModeChange}
                  onCounts={mergeCounts}
                  onOpenTg={handleOpenTg}
                />
              </ErrorBoundary>
            )}
          </main>

          {/* 全局聚合进度条（BUG-004）：按任务数量，文案「完成 N/M」 */}
          {hasProgressTasks && (
            <div className="h-0.5 w-full bg-border-subtle" title={t('main.globalProgressCount', { done: doneTasks, total: totalTasks })}>
              <div
                className="h-full bg-accent transition-all duration-300"
                style={{ width: `${globalProgress}%` }}
              />
            </div>
          )}

          {/* Status bar（fd 模式：常规状态全部收敛到底栏；监控/入库/调试为常驻按钮，不论数据量都显示） */}
          <footer
            className="flex h-8 shrink-0 items-center justify-between gap-3 overflow-hidden border-t border-border-subtle px-4 text-[11px] text-muted"
            data-testid="statusbar"
          >
            {/*
             * BUG-508：底栏是**定高单行**栏 —— 任何子元素都不许换行。
             *
             * 实测（1440x900，真实栈）：左侧状态串在数据齐了之后连同「占用 / 登记」
             * 一起把这一行撑到 33px（line-height 16.5 × 2 行），比 `h-8` 高出 1px，
             * 视觉上就是文字顶出边框、右侧读数被压到贴底 —— 用户报的「底部状态栏
             * 样式破坏」。
             *
             * 根因不是某段文案太长，而是**这一栏从来没有约束过换行**：三个读数
             * （状态串 / 库占用 / 入库流水线）都是可变长文本，宽度不足时浏览器
             * 默认行为就是折行。改为结构性约束：栏 `overflow-hidden`，左组
             * `min-w-0` + 文本 `whitespace-nowrap`，超出截断（窄窗才会发生；
             * 900px 最小窗宽下三组读数仍完整）。
             */}
            <div className="flex min-w-0 items-center gap-3 overflow-hidden">
              {/*
                注意：这里的键名 `active` 是 **i18n 模板占位符契约**（对应 zh/en
                双语模板 `main.status` 里的 `{active}`），**不得**与 <Sidebar counts>
                的 `downloading` 键统一命名 —— 两边同名纯属巧合，语义不同源：
                  · 本处 `active` 受 zh-CN.json / en-US.json 的模板占位符约束；
                  · Sidebar 的 `downloading` 是组件 props 字段名。
                改任一侧都需要**同步双语模板**：占位符缺失不会报错、只显示空字符串，
                状态栏这个数会静默消失而 tsc 照样绿（典型假绿）。
              */}
              <span className="truncate whitespace-nowrap">
                {t('main.status', {
                  // M3/BUG-300：状态栏与侧栏徽标、下载域树档三处同源（含入库任务）
                  active: downloadingCount + overview.active,
                  paused: pausedCount + overview.stalled + overview.cancelled,
                  completed: completedCount + overview.done,
                  failed: failed.length + overview.stalled,
                })}
              </span>
              {/*
                文件域页面级读数（BUG-400 用户裁定：占用/登记「应该在底栏显示状态」）。
                「底栏」= 本全局状态栏 —— 不是面板内再造一条（面板内叠一条就是双底栏，
                正是「多余的栏」）。数据由 MediaLibraryPanel 经 `libraryReadout` store
                写入，本叶子自订阅（低频），MainLayout 不订阅、不因读数重渲染。
              */}
              <LibraryReadout />
              {/* BUG-679：TG 插件常驻状态点 + 一键重启，落底栏（与 EngineStatusPopover 的总览分工） */}
              <PluginStatusPill />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {/* D1：入库流水线入口 + 简易状态，从顶栏 ContextBar 迁入底部状态栏 */}
              {/* BUG-701（用户 2026-11-02 第 8 条）：入口展开的是**非模态**的上部右侧面板，
                  不是模态弹窗 —— 「入库流水线的弹窗这个设计属于完全错误」。 */}
              {/* BUG-682 第二次复报：入口**不带任何状态数字** —— 那三档是模块内部
                  队列档位，印在每一页都看得见的底栏上等于把模块状态冒充全局状态。
                  状态在点开之后由浮层显示，且只走 daemon 状态接口。 */}
              <TgCacheEntry onOpen={() => setIngestOpen((v) => !v)} />
              {/* D4.1：调试面板入口（接口调用 / 错误追踪可见，app 态不再黑盒） */}
              <StatusBarDebug />
              {/*
                连接状态点**唯一渲染点**（BUG-169 终裁 = 右下角）：全应用只有这里一个
                连接指示。底栏在 MainLayout 根部单次渲染、不按视图分叉——顶栏灯在
                BUG-164 出过「下载分支整类视图漏接」事故，侧栏/顶栏重复指示已被
                三处收敛全部移除。真源唯一（`useConnState`）+ 渲染唯一（本处）+
                无旁路断言（BUG-167）。速度读数同处展示（BUG-134，来源不变）。
              */}
              {/* BUG-701 / BUG-682 C4：连接状态点**可点**，点开是「所有插件 + daemon」的分档状态。
                  用户原话「状态监控也一样, 连接状态点击应该显示所有插件, daemon(涉及到其他进程)
                  的状态(3 中, 完全不可用, 部分可用, 完全正常)」。 */}
              <button
                type="button"
                onClick={() => setEngineOpen((v) => !v)}
                aria-expanded={engineOpen}
                aria-controls="engine-status-popover"
                title={t('shell.engineStatusHint', undefined, '查看插件与引擎状态')}
                className="flex items-center gap-1.5 rounded px-1 hover:bg-surface-2"
                data-testid="statusbar-conn"
                data-conn-state={connState}
              >
                <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', CONN_DOT[connState])} />
                {t(CONN_LABEL[connState])}
                {hasActiveSpeed && (
                  <span className="font-mono text-accent">{activeSpeedLabel}</span>
                )}
              </button>
              {/* BUG-942：通知中心入口（铃铛 + 查看列表）。纯固定覆盖层，不进布局流。 */}
              <NotificationCenter />
            </div>
          </footer>

          {/*
            BUG-510：入库流水线面板的**唯一宿主**（与 `view` 无关）。
            入口在底栏、全场可见，宿主原先却在 `TgPanel` 内 —— `TgPanel` 只在 TG 视图
            挂载，于是非 TG 视图点入口只写 store、无人渲染，表现就是「点了没弹出」。
            `TgPanel`（tasks 门）与 `SettingsPanel`（bytes 门）里的两处副本已删除，
            页签由 `tgCacheManagerView` 随开关一起带过来。
          */}
          {ingestOpen ? (
            <IngestPopover
              onClose={() => setIngestOpen(false)}
              /* BUG-746：底栏浮层改吃共用插件状态模型（与关于页同源），不再渲染
                 硬编码三档与任务明细。 */
              plugins={plugins}
              loading={ingest.loading}
              error={ingest.error}
              unavailable={ingest.unavailable}
              /* 跨域出口 = 导航回**下载域**（入库对象归下载域），不是 TG。 */
              onOpenDownload={() => setNav((prev) => navigate(prev, 'download', { dlFilter: 'running' }))}
            />
          ) : null}

          {engineOpen ? (
            <EngineStatusPopover
              onClose={() => setEngineOpen(false)}
            />
          ) : null}

          {cacheManagerOpen ? (
            <CacheManagerDialog
              initialView={cacheManagerView}
              onClose={() => setCacheManagerOpen(false)}
              onOpenMedia={handleOpenMedia}
            />
          ) : null}
        </div>
      </div>

      <AddDownloadDialog open={addOpen} onClose={() => setAddOpen(false)} />

      {/* 全局错误 toast（按钮/操作失败可见反馈）
          BUG-384：可读（hover 暂停消失）+ 可跟踪（时间戳）+ 可复制（诊断串）。 */}
      {toast && (
        <div
          className="pointer-events-auto fixed left-1/2 top-4 z-[100] max-w-[min(92vw,680px)] -translate-x-1/2 rounded-lg border border-danger/40 bg-danger/15 px-4 py-2 text-sm text-danger shadow-lg backdrop-blur-sm"
          data-testid="global-toast"
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => setToastPaused(false)}
          onFocus={() => setToastPaused(true)}
          onBlur={() => setToastPaused(false)}
        >
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1 break-words">{toast}</span>
            <span className="shrink-0 font-mono text-[10px] leading-5 text-danger/70">
              {fmtClock(Date.now())}
            </span>
            <button
              type="button"
              className="shrink-0 rounded px-1 text-[11px] leading-5 text-danger/80 hover:bg-danger/20"
              title={t('global.copyDiag')}
              data-testid="global-toast-copy"
              onClick={() => {
                void copyToClipboard(`[${new Date().toISOString()}] ${toast}`)
                setToastCopied(true)
              }}
            >
              {toastCopied ? t('global.copied') : t('global.copyDiag')}
            </button>
            <button
              type="button"
              className="shrink-0 rounded px-1 text-[11px] leading-5 text-danger/80 hover:bg-danger/20"
              title={t('global.dismiss')}
              data-testid="global-toast-close"
              onClick={clearToast}
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
