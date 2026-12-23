import { create } from 'zustand'
import type {
  AccountsState,
  AppSettings,
  DaemonStatus,
  DownloadStatus,
  LanguageValue,
  TgAccount,
  TgLinkInfo,
  TgServiceState,
  TgSession,
} from '../types'
import {
  DAEMON_PORT,
  TG_PLUGIN_ID,
  addDownload as apiAddDownload,
  bulkDownloadAction,
  downloadAction as apiDownloadAction,
  findPlugin,
  getConfig,
  fetchDownloads,
  toEngineStatus,
  listInterfaces,
  notifyMediaChanged,
  removeDownload as apiRemoveDownload,
  restartPlugin,
  redownloadDownload as apiRedownloadDownload,
  retryDownload as apiRetryDownload,
  setDaemonPort,
  setPluginEnabled,
  subscribeEvents,
} from '../api/daemon'
import { getTgSession, setTgPort } from '../api/tg'
import type { DaemonPlugin } from '../api/daemon'
import type { ActivityDelta, ActivitySnapshot, ActivitySourceHealth, ActivityTask } from '../api/daemon'
import { logTgReason } from '../lib/tgReason'
import { invalidateCache } from '../lib/fetchCache'
// BUG-1223：缓存任务终态是「必须重读字节真值」的事件，判据单一真源在 lib/cacheStatus.ts。
import { cacheTaskJustFinished } from '../lib/cacheStatus'
// BUG-312：清空历史的来源判据（单一真源在域内，见 domains/download/clearSources.ts）。
import { splitClearHistoryRows } from '../domains/download/clearSources'
// BUG-1192：新用户默认勾选全部内置格式；老值仍由 useBuiltinEpisodePatterns 兼容。
import { BUILTIN_EPISODE_PATTERNS } from '../domains/tg/ingestLanding'
import { t } from '../i18n'
import type { AddDownloadRequest, ViewerItem } from '../types'
import { DEFAULT_TOAST_TTL_MS, type AppNotification, type NotificationInput } from './notifications'

const SETTINGS_KEY = 'orig-hub:settings'
const ACCOUNTS_KEY = 'orig-hub:accounts'

/**
 * `/api/config` 的 `plugins[]` → TG 服务态（**唯一**适配点，BUG-358）。
 *
 * 契约里不再有 `tg_enabled` / `tg_running` / `tg_port` / `tg_last_error` / `tg_link`
 * 这些把插件名写死的键（用户原话：「"tg_enabled"这些都是什么？毫无共通性…我把TG
 * 改成BB，这个还能用吗？」）。daemon 只下发 `plugins: [{id, label, enabled,
 * running, port, lastError, health}]`，前端按 `id` 取。
 *
 * 为什么把映射收在这一处：`TgServiceState` / `TgLinkHealth` 是既有界面与选择器的
 * 通用形状（snake_case），改它们要动几十处 UI。**只换适配层**，上层零改动 ——
 * 这也正是「插件化」要的可替换性：换插件只改这里的一行 id。
 */
function tgServiceFromPlugins(
  cfg: { plugins?: DaemonPlugin[] } | null | undefined,
): TgServiceState | null {
  const p = findPlugin(cfg, TG_PLUGIN_ID)
  if (!p) return null
  const h = p.health
  return {
    known: true,
    enabled: p.enabled,
    running: p.running ?? false,
    port: p.port ?? null,
    lastError: p.lastError ?? null,
    link: h
      ? {
          link_down: h.linkDown,
          down_streak: h.downStreak,
          confirms_required: h.confirmsRequired,
          restarts: h.restarts,
          last_restart_at: h.lastRestartAt,
          reason: h.reason,
        }
      : null,
  }
}

/**
 * 文件域库级动作注册表（BUG-317 / 任务 #9）。
 *
 * 四个动作都是**打开面板内既有对话框**（import / createSeries / export /
 * manageTags），不携带参数也不回传结果 —— 对话框内部的失败提示由面板自己
 * 经 `setError` 处理，与它们原先挂在面板头部时完全同一路径。
 */
export interface FilesActions {
  import: () => void
  createSeries: () => void
  export: () => void
  /** BUG-1401 + BUG-1405：上传到 OAuth 服务（独立入口，复用媒体库外层已选剧集） */
  studioUpload: () => void
  manageTags: () => void
  /**
   * BUG-576：剧集下钻态的「返回」——由 `MediaLibraryPanel` 注册、`ContextBar`
   * 标题行左端调用（返回按钮已从详情卡迁到页面标题行最左侧，提案 1 落位）。
   * 经 ref 转发（注册侧保闭包常青），面板卸载即注销 ⇒ 按钮整簇不渲染。
   */
  backFromSeries: () => void
  /**
   * BUG-703：全库「重复内容清理」——受体是**库内同 hash 的冗余条目**（不是选中集、
   * 也不是某部剧），按 `docs/standards/context-actions.md` §2 归 `files` 域。
   */
  dedupe: () => void
}

/** TG 有界退避探测：最多 5 次、每次间隔 1.5s（启动期，非轮询；BUG-097） */
const TG_PROBE_MAX_ATTEMPTS = 5
const TG_PROBE_DELAY_MS = 1500

/**
 * 进行中的 TG 探测链取消函数（同一时刻至多一条）。
 *
 * `init()` 的启动探测与 `MainLayout` 开关翻转的探测可能并存，若各起一条链会叠加请求；
 * 这里做单例：重复触发只取消旧的、重启一条（BUG-097）。
 */
let tgProbeCancel: (() => void) | null = null

/** TG 服务层 / 链路层的等值短路签名（BUG-097 + BUG-178） */
function tgServiceKey(a: TgServiceState): string {
  // BUG-351：链路健康与自愈历史一并参与等值判定 —— 重启次数变化必须能刷新界面，
  // 否则「刚重启过」这条事实会被短路掉（界面继续恒绿）。
  // BUG-354：纳入 `known` —— 初始 `known:false` 与后来 `known:true` 必须能区分，
  // 否则「配置未确认」会被短路成「已确认禁用」。
  const l = a.link
  return `${a.known ? 'K' : '-'}|${a.enabled}|${a.running}|${a.port ?? ''}|${a.lastError ?? ''}|${
    l ? `${l.link_down}|${l.down_streak}|${l.restarts}|${l.last_restart_at ?? ''}|${l.reason ?? ''}` : ''
  }`
}

function tgLinkKey(a: TgLinkInfo): string {
  return `${a.state}|${a.reason ?? ''}`
}

/**
 * 由 orig-tg 会话推导**链路层**状态（BUG-178）。
 *
 * 分层是这次的核心：以前「没配凭证」与「Telegram 连不上」都塌成一个
 * `available=false`，前端只能一律喊「Telegram 不可用」—— 于是**待用户完成的动作**
 * （去设置页填凭证、登录）被渲染成了故障，而设置页同时显示「插件：运行中」，
 * 两处互相打架。现在：
 *   - 没配凭证 → `needs_config`（引导去配置，不是故障）
 *   - 已配未登录 → `needs_login`（引导去登录）
 *   - 已配但连不上 → `link_down`（**这才是**故障，重启由 daemon 负责）
 */
export function resolveTgLink(session: TgSession | null | undefined): TgLinkInfo {
  if (!session) return { state: 'unknown', reason: null }
  if (session.api_configured !== true) {
    return { state: 'needs_config', reason: session.reason ?? null }
  }
  if (session.available !== true) {
    return { state: 'link_down', reason: session.reason ?? null }
  }
  return session.phase === 'Authorized'
    ? { state: 'ready', reason: null }
    : { state: 'needs_login', reason: null }
}

/**
 * 由「通信结果」反推的 daemon 状态（BUG-090）。
 *
 * 只改 `alive` 一个字段：Tauri 路径给的 `managed` / `port` 是宿主的真实信息，
 * 不能被一次 HTTP 成功改写掉（`managed` 决定停止按钮等托管语义）。
 * `daemon` 为 null（从未拿到过宿主信息，如浏览器开发模式）时按「非托管」播种。
 */
function daemonWithAlive(cur: DaemonStatus | null, alive: boolean): DaemonStatus {
  if (cur) return cur.alive === alive ? cur : { ...cur, alive }
  return { alive, port: DAEMON_PORT, managed: false }
}

/** 按浏览器环境推断默认语言（i18n 缺省值） */
function defaultLanguage(): LanguageValue {
  if (typeof navigator === 'undefined') return 'zh-CN'
  return navigator.language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

/** 读取持久化设置（localStorage）；不存在时返回默认值 */
function loadAccounts(): AccountsState {
  const defaults: AccountsState = { tg: { phone: null, bound: false } }
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY)
    if (!raw) return defaults
    return { ...defaults, ...(JSON.parse(raw) as Partial<AccountsState>) }
  } catch {
    return defaults
  }
}

/** 读取持久化设置（localStorage）；不存在时返回默认值 */
function loadSettings(): AppSettings {
  const defaults: AppSettings = {
    maxConnections: 8,
    downloadDirectory: '',
    autoStart: true,
    notifications: true,
    theme: 'dark',
    language: defaultLanguage(),
    primaryInterface: undefined,
    enabledInterfaces: {},
    autoClassify: false,
    classifyRules: {},
    episodePatterns: [],
    useBuiltinEpisodePatterns: true,
    enabledEpisodePatterns: BUILTIN_EPISODE_PATTERNS.map((p) => p.id),
    // BL10：默认关闭，老配置缺字段时也为关；名单/探测只做提示，不自动拦截。
    tgSkipWatermarkHit: false,
  }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return defaults
    return { ...defaults, ...(JSON.parse(raw) as Partial<AppSettings>) }
  } catch {
    return defaults
  }
}

/** 解析最终主题：dark | light（system → 跟随 prefers-color-scheme） */
export function resolveTheme(theme: AppSettings['theme']): 'dark' | 'light' {
  if (theme === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  }
  return theme
}

/** 将主题应用到 <html data-theme>（并同步 body 类名） */
export function applyTheme(theme: AppSettings['theme']) {
  const resolved = resolveTheme(theme)
  document.documentElement.setAttribute('data-theme', resolved)
  document.documentElement.classList.toggle('dark', resolved === 'dark')
  document.documentElement.classList.toggle('light', resolved === 'light')
}

/** 监听系统配色变化：system 模式下实时跟随 */
export function watchSystemTheme(theme: () => AppSettings['theme']) {
  const mq = window.matchMedia?.('(prefers-color-scheme: light)')
  if (!mq || typeof mq.addEventListener !== 'function') return
  const handler = () => applyTheme(theme())
  mq.addEventListener('change', handler)
}

interface DownloadState {
  /** 当前任务列表 */
  downloads: DownloadStatus[]
  /** daemon 健康状态 */
  daemon: DaemonStatus | null
  settings: AppSettings
  /** SSE 已连接 */
  connected: boolean
  /**
   * BUG-505 建立的信号版本号，**BUG-520 / M-P0 改义**：现在表示
   * 「已合并的 activity 差分条数」—— 数据**已经在 `activityRows` 里**，
   * 这里只用于触发依赖它的组件重渲染。
   *
   * 旧语义是「变过了，去拉」：每个订阅者收到一次就发一轮 HTTP，活动期每 2s
   * 一轮全量（58KB）。数据随事件到达后，**任何「收到信号就回拉」的写法都是回归**
   * （`docs/standards/data-refresh.md` §0.2）。
   */
  activityRev: number
  /**
   * BUG-520 / M-P0：**全来源活动行的本地镜像**（`id -> ActivityTask`）。
   *
   * 唯一写入点是 SSE 的 `activity` 差分合并（见 `init` 里的注释）。各域 hook
   * 从这里**读**，不再各自发列表请求 —— 「数据到货」与「渲染」解耦，
   * 场外（域未挂载）时数据照常积累，进域直接读，零请求。
   *
   * 与 `downloads` 的关系：`downloads` 是引擎原生面（`DownloadStatus`，另一种
   * 形状，含本地设置/暂停等 UI 态）；本字段是聚合面（`ActivityTask`，全来源）。
   * 两者不合并 —— 硬合成一个就会长出「字段一方有一方无」的假类型。
   */
  activityRows: Record<string, ActivityTask>
  /** BUG-520：来源健康（随差分 `sources` 字段到达；`null` = 还没收到过任何快照）。 */
  activitySources: ActivitySourceHealth[] | null
  /**
   * **cache 侧专用的**版本号：只在 cache 行变化或 cache 健康翻转时自增。
   *
   * 为什么不能复用 `activityRev`：TG 域（`TgPanel` / 缓存管理弹窗）的刷新成本
   * 比下载域高（直连 orig-tg 的任务表），而引擎侧每 2s 的进度变化与它们**毫无关系**。
   * 订阅 `activityRev` 就等于「引擎下个文件，TG 面板跟着拉一次」——
   * 那正是 BUG-520 报的请求风暴在另一个域的表现。
   */
  cacheRev: number
  /**
   * BUG-564：**引擎是旧二进制**（`activity` 事件载荷为空对象 `{}`）。
   *
   * 只有在这种兼容模式下，`useIngestGroups` 才允许「收到一次信号 → 拉一次快照」，
   * 否则数据会冻结（事件里没有数据可合并）。新引擎下恒 false ⇒ 事件路径零 HTTP。
   * 判定只认真实载荷，不靠版本号（版本协商比数据本身更容易漂移）。
   */
  activityLegacy: boolean
  /**
   * BUG-564：**一次快照 → 两侧行**的唯一入口。
   *
   * `GET /api/downloads`（或 SSE hello 全量差分）回的是同一份
   * `{tasks, sources}`：引擎行与 TG 入库行都是这一份响应的产物，不是
   * 「先显示引擎行、再另发一个请求拿 TG 行」。本动作同时写 `downloads`
   * （引擎面投影）与 `activityRows`（聚合面），并保留 BUG-318 的
   * last-known 语义（cache 来源不可用时不清空旧 cache 行）。
   */
  applyActivitySnapshot: (snap: ActivitySnapshot) => void
  loading: boolean
  /** 错误诊断字段。`setError` 同时把浮层错误转右下角通知（播放期按 E4 抑制）。 */
  error: string | null
  /** BUG-1050：仅调试读取的镜像，**不渲染成浮层**；可见反馈真源是 `notifications`。 */
  toast: string | null
  /** 通知中心（BUG-942）：右下角 toast 弹窗 + 状态栏查看列表的统一数据源。 */
  notifications: AppNotification[]
  /**
   * 全局媒体播放器（模块无关）：打开时整个内容区切换为播放器页（不带任何模块信息），TG/媒体库共用。
   *
   * **播放页是只读的**：它只负责看，不提供任何编辑入口。曾经这里有个 `editable`
   * 标志让播放页弹出条目的编辑框，结果是一排「看着能改」的控件落在「正在看片」的
   * 上下文里 —— 改标题/介绍是**整理资料库**的动作，归媒体库（卡片、剧集分集面板），
   * 那里才看得到归属、排序与影响面。
   */
  /**
   * BUG-506：播放页的**连播意图**。
   *
   * `true` = 用户明确要「多视频作为一个视频」（剧集页的「播放全部」），
   * 时间轴才合并成一根贯通全局轴 `|---A---|---B---|`（BUG-491 的需求面）。
   *
   * `false` / 缺省 = 用户点的是**这一个视频**。此时 `items` 仍然是他可以左右切换
   * 的浏览范围，但进度条**不再把整个范围画进同一个轴** —— 否则「点单集却出现
   * 23 段」就是必然结果，「一个视频被画成无数段」是同一件事的两面。
   */
  viewer: {
    items: ViewerItem[]
    index: number
    title?: string
    continuous?: boolean
  } | null
  openViewer: (v: {
    items: ViewerItem[]
    index: number
    title?: string
    continuous?: boolean
  }) => void
  setViewerIndex: (i: number) => void
  /**
   * BUG-723（用户 2026-11-03 第 1 条）：「小窗的需求就是播放不被打断.」
   *
   * `true` = 播放页**隐藏但没卸载**。画中画会话的生命周期绑在 `<video>` 元素上
   * （元素移除 ⇒ 会话成为孤儿窗口），所以「关掉播放页继续用小窗看」的唯一实现
   * 方式是**保留元素**：整页 `opacity-0 + pointer-events-none + inert`，DOM 活着、
   * 解码继续、PiP 不中断；用户在小窗点「返回标签页」时再翻回来。
   *
   * 语义上它是「最小化」，与 `closeViewer`（真关，停止播放）是两件事 —— 合用一个
   * 字段就没法表达「页面没了但还在播」。
   */
  viewerHidden: boolean
  setViewerHidden: (v: boolean) => void
  closeViewer: () => void
  /** 自动分类清单（daemon classify_rules 的去重分类名，如 Videos/Music/...）；供侧边栏「全部文件」下钻 */
  categories: string[]
  /** 当前选中的分类筛选（null = 不过滤）；与 view 配合用于「全部文件」下钻 */
  categoryFilter: string | null
  setCategoryFilter: (c: string | null) => void
  /**
   * 入库流水线 → 媒体库的跳转焦点（`source="tg"` 的 ref，形如 `<chatId>:<msgId>`）。
   *
   * 缓存是「订阅内容 → 媒体库」的入库准备物，成品在媒体库。流水线的「去媒体库查看」
   * 因此是一次**跨视图跳转**：先在流水线里就地起播（播放器是全屏覆盖层），再把视图
   * 切到媒体库并把这个 ref 记在这里 —— 媒体库挂载时消费它（定位条目 / 起播），
   * 于是关掉播放器后用户落在媒体库而不是回到 TG 面板。null = 无待消费的焦点。
   */
  pendingMediaFocus: string | null
  setPendingMediaFocus: (ref: string | null) => void

  /**
   * 媒体库 → TG 面板的跳转焦点（BUG-305：`pendingMediaFocus` 的**正向对应**）。
   *
   * 上面那个焦点解决「流水线 → 媒体库」（内容成品在库里）；本焦点解决反方向：
   * 用户在媒体库看到一条 TG 来源的内容，想回到「它来自哪个频道、哪条消息」时，
   * 入口把 `ref`（`<chat>:<msg>`）解析成坐标记在这里，再经 `navigate('tg')`
   * 切到 TG 面板 —— 面板挂载/可见时消费它（选频道 + 定位消息 + 高亮），
   * 消费完即置回 null。null = 无待消费的焦点。
   *
   * 与 `pendingMediaFocus` 是同构的两半，**不得**互相改名/删除（BUG-285 判据⑤）。
   */
  pendingTgFocus: { chatId: number; messageId: number } | null
  setPendingTgFocus: (focus: { chatId: number; messageId: number } | null) => void

  /**
   * 文件域**库级动作注册表**（BUG-317 页面结构规范 / 任务 #9 按钮统一化）。
   *
   * 「导入目录 / 新建剧集 / 导出 / 标签管理」是库级动作（不读任何选择集），
   * 按 BUG-317 四件套应上标题行右槽作为 `page-primary-action` 与次级按钮 ——
   * 而标题行是应用外壳的 `ContextBar`（跨子树），对话框 state 与 `refreshAll`
   * 却都在 `MediaLibraryPanel` 里。搬 state 会把面板的数据局部性打散，
   * 故走**注册表**：面板挂载时把四个 dialog-open handler 注册进 store，
   * `ContextBar` 的 files 分支读取并调用；卸载时注销（null）。
   *
   * 与 `pendingMediaFocus` / `pendingTgFocus` 同一模式（store 作跨组件信号通道），
   * 区别只在形态：那两个传「坐标」，这个传「可执行回调」。
   * null = 文件面板未挂载（按钮整簇不渲染 —— 不可用就不展示，不呈现死按钮）。
   */
  filesActions: FilesActions | null
  setFilesActions: (a: FilesActions | null) => void

  /**
   * 文件域**面包屑尾节**（BUG-409）：当前下钻到的剧集名，`null` = 没在下钻。
   *
   * 为什么要有它：`fmode` 只到 `series:<id>`（id 是数字，不是名字），而面包屑要的是
   * 「剧集 › **剧名**」。剧名只有 `MediaLibraryPanel` 知道（`detail.title`），
   * `ContextBar` 在外壳的另一棵子树里 —— 与 `filesActions` 完全同一个跨子树问题，
   * 故用同一个通道形态（面板写、标题行读），不新开第三条路。
   *
   * 纪律：**面板卸载/退出下钻必须置 null**，否则离开剧集后标题行会继续挂着上一部
   * 剧的名字（比不显示更糟：它是一条假事实）。
   */
  filesCrumb: string | null
  setFilesCrumb: (t: string | null) => void

  /**
   * TG **服务层**状态（orig-tg 进程）：真源是 daemon `/api/config`（BUG-178）。
   *
   * 「服务在不在」只由 daemon 回答 —— 前端不再自己探测 orig-tg 端口：那是把
   * 「daemon 的托管职责」偷换成「前端的猜测」，猜错就出现「设置页说运行中、
   * 面板说不可用」这种自相矛盾。
   */
  tgService: TgServiceState
  /** TG **链路层**状态（Telegram 侧）：真源是 orig-tg `/api/tg/session` */
  tgLink: TgLinkInfo
  /** 启停 TG 插件：写 daemon（运行时生效+持久化），同步服务层状态 */
  setTgEnabled: (enabled: boolean) => Promise<boolean>
  /**
   * 请 daemon 重启它托管的 orig-tg（**不是**前端拉进程）。
   *
   * 凭证保存 / 网络修好后必须重启才生效（orig-tg 只在启动时连一次 Telegram）。
   * 以前这个动作是桌面壳 `ensure_tg` 与前端「重试连接」两个手动入口，TG 进程因此
   * 有两个主人、互相 kill；现在只留这一个：前端发请求，daemon 执行。
   */
  restartTg: () => Promise<boolean>
  /**
   * 缓存管理（「入库流水线」）面板开关。
   *
   * 入口原先独占 `TgPanel` 顶部一整行（1248x41 的容器里只放一个 89x28 的按钮），
   * 现上移到上下文栏右槽 —— 跨子树（`MainLayout` 触发 / `TgPanel` 渲染），开关只能提到 store。
   *
   * BUG-510：入口早在底栏（全场可见），**面板宿主却留在 `TgPanel` 里** —— 于是
   * 非 TG 视图点入口只改 store、没人渲染，用户看到的就是「点了没反应」。宿主已上移到
   * `MainLayout` 根部（唯一宿主），本开关与视图无关。
   */
  tgCacheManagerOpen: boolean
  setTgCacheManagerOpen: (v: boolean) => void
  /**
   * 那次打开落在哪个页签（BUG-510）。
   *
   * 同一个面板有两个门：底栏入口 = 任务清单（`tasks`）、设置页「清理中心」= 缓存字节
   * （`bytes`）。页签属于**这一次打开**的意图，随开关一起进 store，宿主照读，
   * 否则两个门要各留一个宿主（正是 BUG-510 的成因）。
   */
  tgCacheManagerView: 'tasks' | 'bytes'
  openTgCacheManager: (view?: 'tasks' | 'bytes') => void
  /**
   * 缓存写操作的**失效广播**（BUG-510）。
   *
   * 面板从「TgPanel 里的私有宿主 + 宿主回调」变成「根部唯一宿主」之后，原先
   * 设置页靠 `onTasksChanged` 转发刷新「占用/可清数」的路子断了。改成面板自己
   * 广播、读数字的一方自订阅：宿主换了位置也不会有人漏接。
   */
  cacheUsageRev: number
  bumpCacheUsageRev: () => void
  /**
   * 订阅频道列表强制重扫的请求信号（BUG-1364 / M37）。
   * 顶部「刷新」`handleRefreshAll` bump，TgPanel 订阅后调 `fetchDialogs(true)`。
   用 rev 而非回调，是因为刷新按钮在 shell 层、`fetchDialogs` 在 TgPanel 子树，跨树只能走 store。
   TgPanel 未挂载时 rev 累加不丢：下次挂载的 effect 读到最新 rev 即补扫一次。
   */
  tgDialogsRefreshRev: number
  bumpTgDialogsRefreshRev: () => void
  /**
   * 监控频道面板开关（BUG-507）。
   *
   * 监控不再是左栏的一节：它是「订阅关系上的一个布尔」的**汇总视图**，属于
   * root 标题层（用户裁定「监控可以放右上角最root标题」「次TAB可以留2个」）。
   * 按钮在 `ContextBar`（header 右槽）、面板内容由 `TgPanel` 渲染 —— 跨子树，
   * 与 `tgCacheManagerOpen` 同型，开关只能提到 store。
   */
  tgMonitorMenuOpen: boolean
  setTgMonitorMenuOpen: (v: boolean) => void
  /** 收集规则历史入口（右上角 `tg-history-menu` 打开的弹层，portal 到 body）。 */
  tgHistoryMenuOpen: boolean
  setTgHistoryMenuOpen: (v: boolean) => void
  /** 已完成（doneAt>0）的收集规则数量，用于右上角历史入口的计数徽标。由 TgPanel 同步。 */
  tgDoneFilterCount: number
  setTgDoneFilterCount: (n: number) => void

  /** 账号绑定中心状态（当前仅 Telegram，后续可扩展其他账号） */
  accounts: AccountsState
  loadAccounts: () => void
  /** 更新某个账户的绑定态（持久化到 localStorage） */
  setTgAccount: (patch: Partial<TgAccount>) => void
  /**
   * 刷新 TG 状态（**唯一刷新入口**，BUG-097 / BUG-178）：
   * 服务层来自 daemon `/api/config`，链路层来自 orig-tg `/api/tg/session`。
   * 先问服务层，**服务不在就不问链路层**（问了也只是连不上，反而把「服务不在」
   * 误报成「链路故障」）。两层都等值短路，失败分类留痕。
   */
  refreshTgState: () => Promise<void>
  /**
   * 启动期 / 开关翻转后的**有界退避探测**（BUG-097 P0-2）：orig-tg 冷启动首次握手
   * 约 4s，一次探测定终身会永久冻结状态。有界（≤5 次）、就绪即停、**不是轮询**。
   * @returns cancel —— 组件卸载 / 依赖变化时清除未决定时器
   */
  probeTg: () => () => void

  init: () => Promise<void>
  refresh: () => Promise<void>
  setDaemon: (d: DaemonStatus) => void
  /**
   * 用**已有请求的结果**推导 daemon 存活（BUG-090）：不新发任何探活请求。
   *
   * Tauri 命令（`daemon_status`）只在桌面宿主里存在；浏览器开发模式下它 reject，
   * 于是 `daemon` 恒为 null → 连接态恒 offline，而此时 daemon 明明活着
   * （`/api/downloads` 等请求一直在成功）。故存活改由真实通信结果反推：
   * SSE 连上 / 列表拉取成功 → alive；拉取失败 → 不 alive。
   */
  setDaemonAlive: (alive: boolean) => void
  addDownload: (req: AddDownloadRequest) => Promise<void>
  pause: (id: string) => Promise<void>
  resume: (id: string) => Promise<void>
  cancel: (id: string) => Promise<void>
  /** 重试一条停住的行。端点独立于 pause/resume/cancel（它作用于记录，不是活体）。 */
  retry: (id: string) => Promise<void>
  /** BUG-1325：重新下载 —— 作废旧字节从头重下，与 retry 正交。 */
  redownload: (id: string) => Promise<void>
  remove: (id: string) => Promise<void>
  pauseAll: () => Promise<void>
  resumeAll: () => Promise<void>
  clearCompleted: () => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => void
  applyInterfaces: () => Promise<void>
  setError: (e: string | null) => void
  /** 清空调试镜像（不再关闭任何浮层；通知请用 `dismissNotification`）。 */
  clearToast: () => void
  /** 信息/提示类反馈：转发右下角 `kind:'info'` 通知，不染成错误样式。 */
  setToast: (msg: string) => void
  /** 推一条通知；返回其 id（相同 id 再次 push 会原地替换，不重复堆叠）。 */
  pushNotification: (n: NotificationInput) => string
  /** 消除一条通知。 */
  dismissNotification: (id: string) => void
  /** 清空所有通知。 */
  clearNotifications: () => void
}

/**
 * `/api/events` 订阅句柄（**单例**）。
 *
 * `init()` 由 `MainLayout` 的 effect 调用，而 dev 下 `main.tsx` 开着 `React.StrictMode`
 * （effect 双挂），HMR 也会重跑 —— 旧写法把 `subscribeEvents()` 的返回值**丢弃**，
 * 于是每多一次 init 就多一条 SSE 长连接，且**永不关闭**。每条都占着 daemon 源的一个
 * 连接名额（浏览器同源 6 条），断线还各自退避重连 ⇒ 表现为「/api/events 一直在请求」。
 *
 * 句柄存在即视为已订阅：重复调用 `init()` 不再新建连接。
 */
let sseUnsub: (() => void) | null = null

export const useStore = create<DownloadState>((set, get) => ({
  downloads: [],
  daemon: null,
  settings: loadSettings(),
  connected: false,
  activityRev: 0,
  activityRows: {},
  activitySources: null,
  cacheRev: 0,
  activityLegacy: false,
  applyActivitySnapshot: (snap) =>
    set((s) => {
      const snapTasks = Array.isArray(snap?.tasks) ? snap.tasks : []
      const snapSources = Array.isArray(snap.sources) ? snap.sources : []
      const cSrc = snapSources.find((x) => x.kind === 'cache')
      const cacheOk = cSrc == null || cSrc.available !== false
      const nextRows: Record<string, ActivityTask> = {}
      // BUG-318：cache 侧「取不到」不是「没有」⇒ 旧 cache 行留着（last-known）。
      if (!cacheOk) {
        for (const t of Object.values(s.activityRows)) {
          if (t.kind === 'cache') nextRows[t.id] = t
        }
      }
      for (const t of snapTasks) nextRows[t.id] = t
      const prevCache = JSON.stringify(
        Object.values(s.activityRows).filter((t) => t.kind === 'cache'),
      )
      const nextCache = JSON.stringify(
        Object.values(nextRows).filter((t) => t.kind === 'cache'),
      )
      return {
        activityRows: nextRows,
        activitySources: snapSources.length > 0 ? snapSources : s.activitySources,
        // BUG-564：引擎行与 TG 行同出这一份响应 —— 不再需要第二次请求。
        downloads: Object.values(nextRows)
          .filter((t) => t.kind === 'download')
          .map(toEngineStatus),
        // BUG-568：这里**绝不 bump activityRev** —— activityRev 的语义是
        // 「SSE 事件到达」（事件路径零 HTTP 的节拍器），而本函数是「我们
        // 自己拉的快照的写回」。写回再 bump 就是自激环：兜底拉取 effect
        // 依赖 activityRev → 拉一次 → rev++ → effect 重跑 → 再拉 → 永动
        // （BUG-568 实测短时间 1w+ 请求）。cacheRev 有内容 diff 门控，安全。
        cacheRev: s.cacheRev + (prevCache !== nextCache ? 1 : 0),
      }
    }),
  loading: false,
  error: null,
  toast: null,
  notifications: [],
  categories: [],
  categoryFilter: null,
  pendingMediaFocus: null,
  // BUG-305：媒体库 → TG 面板的正向跳转焦点（与上一行反向对应；null = 无待消费焦点）。
  pendingTgFocus: null,
  // 文件域库级动作注册表（BUG-317 / 任务 #9）：null = 文件面板未挂载，
  // 标题行右槽的库级按钮整簇不渲染（不可用就不展示）。
  filesActions: null,
  setFilesActions: (a) => set({ filesActions: a }),
  // 文件域面包屑尾节（BUG-409）：null = 没在下钻剧集详情。
  filesCrumb: null,
  setFilesCrumb: (t) => set({ filesCrumb: t }),
  // 入口级门控（`resolveTgFeatureReady`）只由服务层决定：开关开着 **且** daemon 说
  // 进程在服务才显示。daemon 不可达 / 插件关闭 / 拉起失败时入口保持隐藏 ——
  // 不可用就不展示（不呈现死按钮，违反设计）。
  tgService: { known: false, enabled: false, running: false, port: null, lastError: null },
  tgLink: { state: 'unknown', reason: null },
  accounts: loadAccounts(),

  init: async () => {
    // 0. system 主题实时跟随系统配色
    watchSystemTheme(() => get().settings.theme)
    // 1. 订阅 SSE 实时进度（**只订阅一次**：句柄已存在就复用，见 `sseUnsub` 注释）
    if (!sseUnsub) {
      sseUnsub = subscribeEvents(
      (evt) => {
        /*
         * BUG-520 / M-P0：`activity` 是**差分载荷**，不是信号。
         *
         * 必须在下面那套「按 id 合并引擎任务」之前分流 —— 否则 `{rev,rows,…}`
         * 会被当成一条 id 为 undefined 的任务塞进 downloads（BUG-372 的同型事故）。
         *
         * 合并纪律（`docs/standards/data-refresh.md` §4.2）：
         *   - `rows` ⇒ 按 id **覆盖**（载荷是完整行，不是补丁）；
         *   - `removed` ⇒ 按 id 删除（**只有它**能表达「行没了」，缺了它已结束的行
         *     会永远留在列表里）；
         *   - `sources` ⇒ 缺失即「健康没变」，**什么都不做**（连等值比较都省）；
         *   - 本函数**不发任何请求**。任何「收到就回拉」的写法都是回归（§0.2）。
         */
        /*
         * BUG-985：`config` 是「配置已变更」的信号，与任务行**无关** —— 必须在这里
         * 直接返回。否则它会掉进下面的「引擎任务事件」分支，`{reason,rev}` 被当成一条
         * 只有 id=undefined 的任务塞进 `downloads`（BUG-372 的同型事故：事件载荷形状
         * 不匹配时，收窄断言不会在运行期保护你）。
         *
         * 缓存作废与订阅者通知已由总线在分发前完成（`api/daemon.ts` 的 busConnect），
         * store 不需要为它做任何事。
         */
        if (evt.event === 'config') return
        if (evt.event === 'activity') {
          const delta = evt.data as ActivityDelta
          // 兼容：daemon 若是旧版（空载荷 `{}`）就退化成旧行为 —— 让「前端已升级、
          // 引擎未升级」时不至于把行清空（宁可多一轮请求，不可丢数据）。
          if (!delta || typeof delta !== 'object' || !Array.isArray(delta.rows)) {
            // BUG-564：旧二进制（空载荷）—— 置兼容标志，让 useIngestGroups 走
            // 「收到信号 → 拉一次」的退化路径，数据不会冻结。
            set((s) => ({ activityRev: s.activityRev + 1, activityLegacy: true }))
            return
          }
          /**
           * BUG-1223：缓存任务活跃→终态 = 字节可能刚落盘的唯一事件。
           * 旧实现把「作废详情缓存」写在 TgPanel 的组件 effect 里：用户停在媒体库时
           * TgPanel 根本没挂载，任务照样在后台完成 ⇒ 详情缓存与已渲染 state 都停在
           * 写前快照，磁盘有字节却仍显示「未缓存」。写事件的后果属于全局，必须在这里
           * （唯一常驻的 SSE 消费者）处理，与组件是否挂载无关。
           */
          const prevRows = get().activityRows
          const cacheTaskFinished = delta.rows.some((row) =>
            cacheTaskJustFinished(prevRows[row.id], row),
          )
          set((s) => {
            const map = new Map(Object.entries(s.activityRows))
            let cacheTouched = false
            // BUG-318 语义在差分下的落点：cache 来源不可用 ⇒ daemon 快照里 cache
            // 行**缺席是「取不到」不是「没有」** ⇒ `removed` 里指向 cache 行的一律
            // 跳过（保留 last-known），否则 orig-tg 每次监督重启（实测 10-15 分钟
            // 一次）都会把入库行整批闪没再闪回。
            const effSources = delta.sources ?? s.activitySources ?? []
            const cacheDown =
              (effSources.find((x) => x.kind === 'cache') ?? null)?.available === false
            for (const row of delta.rows) {
              map.set(row.id, row)
              if (row.kind === 'cache') cacheTouched = true
            }
            for (const id of delta.removed ?? []) {
              const cur = map.get(id)
              if (cur?.kind === 'cache' && cacheDown) continue
              if (cur?.kind === 'cache') cacheTouched = true
              map.delete(id)
            }
            let sources = s.activitySources
            if (delta.sources) {
              const prevCache = (s.activitySources ?? []).find((x) => x.kind === 'cache')
              const nextCache = delta.sources.find((x) => x.kind === 'cache')
              // 健康翻转也算 cache 侧变化：`unavailable` 横幅要跟着翻，否则
              // 「orig-tg 恢复」这件事在 TG 面板上要等到下一次任务变化才可见。
              if (
                prevCache?.available !== nextCache?.available ||
                (prevCache?.error ?? null) !== (nextCache?.error ?? null)
              ) {
                cacheTouched = true
              }
              sources = delta.sources
            }
            const rowsRecord = Object.fromEntries(map)
            return {
              activityRows: rowsRecord,
              activitySources: sources,
              // BUG-564：差分载荷里的 download 行与 cache 行**同一次到达** ⇒
              // 引擎面也从这里投影，不再靠另一条独立请求/进度事件补货。
              downloads: Object.values(rowsRecord)
                .filter((t) => t.kind === 'download')
                .map(toEngineStatus),
              activityRev: s.activityRev + 1,
              cacheRev: s.cacheRev + (cacheTouched ? 1 : 0),
              activityLegacy: false,
            }
          })
          if (cacheTaskFinished) {
            // 先失效再广播：订阅者回调里立刻重取详情时，必须拿到 stat 过的新字节态。
            // 全量清而非只清 detail：同一批次会同时改变条目列表/剧集目录/统计。
            invalidateCache()
            notifyMediaChanged()
          }
          return
        }
        // `activity` 已在上方分流返回 ⇒ 这里只可能是引擎任务事件。收窄成联合类型
        // 的那一支（类型上仍需断言：`DownloadEventPayload` 含 `ActivityDelta`）。
        const payload = evt.data as DownloadStatus | DownloadStatus[]
        const list = Array.isArray(payload) ? payload : [payload]
        if (list.length === 0) return
        // BUG-372：事件引用了 store 里没有的行（任务在别处创建 / 本端启动晚于
        // 任务 / 删后重建）时，旧代码用 `{...(cur ?? {}), ...item}` 拿事件里的
        // 残缺字段造记录 —— completed 事件只有 {id,status,hash}，没有 filename
        // ⇒ 列表与详情 Sheet 标题显示「未知文件」（用户 2026-10-22 截图实录）。
        // 这里只打标记，set 之后补一次全量刷新把完整记录拿回来。
        let needBackfill = false
        set((s) => {
          const map = new Map(s.downloads.map((d) => [d.id, d]))
          for (const item of list) {
            if (!map.has(item.id) && evt.event !== 'deleted') needBackfill = true
            if (evt.event === 'completed') {
              // Completed 事件：{id, hash_sha256, path} → 标记 completed
              const cur = map.get(item.id)
              map.set(item.id, {
                ...(cur ?? {}),
                id: item.id,
                status: 'completed',
                speed: 0,
                hash_sha256: item.hash_sha256 ?? cur?.hash_sha256,
              } as DownloadStatus)
            } else if (evt.event === 'error') {
              const cur = map.get(item.id)
              const errItem = item as unknown as { id: string; message?: string }
              map.set(item.id, {
                ...(cur ?? {}),
                id: item.id,
                status: 'error',
                speed: 0,
                error: errItem.message ?? cur?.error,
              } as DownloadStatus)
            } else if (evt.event === 'paused') {
              const cur = map.get(item.id)
              map.set(item.id, { ...(cur ?? {}), id: item.id, status: 'paused', speed: 0 } as DownloadStatus)
            } else if (evt.event === 'resumed') {
              const cur = map.get(item.id)
              map.set(item.id, { ...(cur ?? {}), id: item.id, status: 'downloading' } as DownloadStatus)
            } else if (evt.event === 'deleted') {
              map.delete(item.id)
            } else {
              // progress：Progress 结构字段合并
              map.set(item.id, { ...(map.get(item.id) ?? {}), ...item })
            }
          }
          return { downloads: [...map.values()] }
        })
        if (needBackfill) void get().refresh()
      },
      // SSE 连上 = 与 daemon 的通信真的通了 → alive 反推为 true（BUG-090，零新增请求）
      () => {
        set({ connected: true })
        get().setDaemonAlive(true)
        // 顺带补一次 TG 状态刷新（BUG-097 的事件驱动信号源）：冷启动时 orig-tg
        // 常晚于 SSE 就绪，这条信号让 TG 状态在服务起来后自动转正（等值短路，无重渲染）。
        void get().refreshTgState()
      },
      () => set({ connected: false }),
      )
    }
    // 2. 拉取当前列表
    await get().refresh()
    // 3. 拉取分类清单 + TG 插件开关状态（供侧边栏「全部文件」下钻与 TG 模块显隐）
    try {
      const cfg = await getConfig()
      const cats = Array.from(new Set(Object.values(cfg.classify_rules))).sort()
      // 端口以 daemon 为准（可能顺延）：拿到即刻校准两个 base，之后的请求才不会
      // 打到一个不存在（或属于别人）的端口上（BUG-178）。
      if (typeof cfg.port === 'number') setDaemonPort(cfg.port)
      // BUG-358：插件态只认 `plugins[]`（按 id 取），契约里已经没有 `tg_*` 了。
      const svc = tgServiceFromPlugins(cfg)
      if (svc?.port != null) setTgPort(svc.port)
      set({
        categories: cats,
        ...(svc ? { tgService: svc } : {}),
      })
    } catch (e) {
      // 配置不可达：分类暂不列出（菜单退化）。失败**分类留痕**，不静默吞掉（BUG-097）；
      // TG 状态由下方 refreshTgState + 有界退避探测补正。
      logTgReason(e instanceof Error ? e.message : String(e), 'init-config')
    }
    // 4. 校准账号绑定态（orig-tg 会话）
    get().loadAccounts()
    // BUG-1096：TG 会话态**不是启动放行的前置条件**。此前这里 `await refreshTgState()`，
    // 而那条链在 `enabled && running` 时会打 `/api/tg/session`；服务进程在、会话接口
    // 不回时，BootGate 会永久停在「加载资料库与配置…」。改为交给有界退避探测：
    // 立即探一次（同样走 refreshTgState），失败/未就绪按 1.5s 退避最多 5 次，就绪即停；
    // 它不返回 promise 给闸门，主界面不再被来源链路的情绪绑架。
    get().probeTg()
  },

  refresh: async () => {
    set({ loading: true })
    try {
      // BUG-564：只发**一次** `/api/downloads`（缺省 scope=all，URL 不带参数），
      // 同一份快照经 applyActivitySnapshot 同时产出引擎行与 TG 行 —— 不再有
      // 「引擎行先到、TG 行等第二个请求」的两段式呈现。
      const snap = await fetchDownloads()
      get().applyActivitySnapshot(snap)
      // 列表拉取成功 = daemon 可达（BUG-090：复用既有请求的成功信号，不新发探活）
      get().setDaemonAlive(true)
      set({ loading: false, error: null })
    } catch (e) {
      // 拉取失败 = 这会儿真连不上（5s 兜底轮询会再试，恢复后自动翻回 alive）
      get().setDaemonAlive(false)
      set({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  },

  setDaemon: (d) => set({ daemon: d }),

  setDaemonAlive: (alive) =>
    set({ daemon: daemonWithAlive(get().daemon, alive) }),

  addDownload: async (req) => {
    await apiAddDownload(req)
    await get().refresh()
  },

  pause: async (id) => {
    await apiDownloadAction(id, 'pause')
    await get().refresh()
  },
  resume: async (id) => {
    await apiDownloadAction(id, 'resume')
    await get().refresh()
  },
  cancel: async (id) => {
    await apiDownloadAction(id, 'cancel')
    await get().refresh()
  },
  retry: async (id) => {
    // BUG-1221：调用方必须看见失败。旧实现裸 await，502/409 变成未捕获
    // rejection —— 用户点了「重试」界面纹丝不动，错误徽标还在，
    // 观感就是「重试无效」。失败原因原样上报，不猜、不吞。
    try {
      await apiRetryDownload(id)
      await get().refresh()
    } catch (e) {
      get().setError(t('download.retryFailed', { reason: e instanceof Error ? e.message : String(e) }))
    }
  },
  redownload: async (id) => {
    // 与 retry 同样把失败上报到可见层；从头重下失败不能静默。
    try {
      await apiRedownloadDownload(id)
      await get().refresh()
    } catch (e) {
      get().setError(t('download.retryFailed', { reason: e instanceof Error ? e.message : String(e) }))
    }
  },
  remove: async (id) => {
    await apiRemoveDownload(id)
    await get().refresh()
  },

  /**
   * BUG-773（用户裁定「统一接口调用→后端底层处理差分逻辑，前端无意图渲染操作」）：
   * 批量动作 = **一次意图调用**。targets 挑选、来源判别、能力判别、逐条循环
   * 全部在 daemon `/api/downloads/bulk`；前端只发意图 + 如实渲染聚合结果。
   * 此前的本地过滤 + 逐条 `apiDownloadAction` 循环整段删除（TG 入库行根本不在
   * `downloads` 里 ⇒ 旧实现形同虚设，BUG-773 根因）。
   */
  pauseAll: async () => {
    try {
      const res = await bulkDownloadAction('pause')
      await get().refresh()
      if (res.skipped.length > 0) {
        get().setToast(t('download.bulkPausedSkipped', {
          n: res.acted.length,
          m: res.skipped.length,
        }))
      }
    } catch (e) {
      get().setError(t('download.bulkActionFailed', {
        reason: e instanceof Error ? e.message : String(e),
      }))
    }
  },

  /** 全部开始（仅作用于已暂停任务）—— 同为一次意图调用（BUG-773）。 */
  resumeAll: async () => {
    try {
      const res = await bulkDownloadAction('resume')
      await get().refresh()
      if (res.skipped.length > 0) {
        get().setToast(t('download.bulkResumedSkipped', {
          n: res.acted.length,
          m: res.skipped.length,
        }))
      }
    } catch (e) {
      get().setError(t('download.bulkActionFailed', {
        reason: e instanceof Error ? e.message : String(e),
      }))
    }
  },

  clearCompleted: async () => {
    const completed = get().downloads.filter(
      (d) => d.status === 'completed' || d.status === 'error' || d.status === 'cancelled',
    )
    // BUG-312（D21=A④）：「清空历史」只删**引擎来源**的行。TG 入库任务（cache_task）
    // 同时承担「TG 全部下载索引」，它唯一的删除入口是 设置→Telegram→缓存管理；
    // 此前这里对终态行逐条 DELETE、不看来源，M3 合并列表后会把那份索引一起抹掉。
    const { clearable, kept } = splitClearHistoryRows(completed)
    let failed = 0
    let firstErr: unknown = null
    for (const d of clearable) {
      try {
        await apiRemoveDownload(d.id)
      } catch (e) {
        failed += 1
        firstErr ??= e
      }
    }
    await get().refresh()
    if (failed > 0) {
      const reason = firstErr instanceof Error ? firstErr.message : String(firstErr)
      get().setError(`${failed}/${clearable.length} 条记录清除失败：${reason}`)
    } else if (kept.length > 0) {
      // 只在真的保留了行时提示（kept=0 时一句「已保留 0 条」纯属噪音）；
      // 静默保留也不行 —— 用户会以为「清空」这个按钮坏了。
      get().setToast(t('download.panel.clearKeptIngest', { n: kept.length }))
    }
  },

  updateSettings: (patch) =>
    set((s) => {
      const settings = { ...s.settings, ...patch }
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
      } catch {
        // 忽略持久化失败（隐私模式等）
      }
      // 主题切换即时生效（含 system → 跟随系统）
      if (patch.theme) applyTheme(settings.theme)
      return { settings }
    }),

  /** 设置页保存后应用到 daemon（默认多网卡池）。 */
  applyInterfaces: async () => {
    // 已连接的非虚拟网卡，且在主网卡之外被勾选 → 提交为默认池
    const { settings } = get()
    try {
      const { primary, secondaries } = await listInterfaces()
      const enabled: Record<string, number> = {}
      for (const nic of [primary, ...(secondaries ?? [])]) {
        if (!nic || nic.is_default) continue
        if (nic.connected && !nic.is_virtual && settings.enabledInterfaces[nic.name]) {
          enabled[nic.name] =
            Math.max(1, Number(settings.enabledInterfaces[nic.name]) || 1)
        }
      }
      // TODO(phase): daemon 暂无「设置默认池」端点；此处预留：
      //   await apiSetDefaultInterfaces(enabled)
      // 当前实现：全局选择仅持久化 + 下载弹窗自动带入。
      void enabled
    } catch {
      // daemon 不可达时静默失败
    }
  },

  setError: (e) => {
    /* BUG-1050 A/E4：`toast` 只留调试读取，不再是可见浮层；错误浮层唯一真源 = notifications。
     * 播放会话存在时（viewer）不推全局错误通知：解码/投递/计时结论只留播放器就地诊断。 */
    set({ error: e, toast: e })
    if (!e || get().viewer) return
    get().pushNotification({
      id: `error:${e}`,
      kind: 'error',
      message: e,
      detail: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    })
  },
  clearToast: () => set({ toast: null }),
  setToast: (msg) => {
    set({ toast: msg })
    if (msg) {
      get().pushNotification({ id: `toast:${msg}`, kind: 'info', message: msg, ttl: 4000 })
    }
  },

  pushNotification: (n) => {
    const id = n.id ?? `n-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    /* BUG-1054：右下角弹窗一律自动消失。错误类无 ttl 时补默认值；
     * 带 actions 的状态型通知（TG 离线等）由调用方刻意不传 ttl，保持常驻。 */
    const withTtl = n.kind === 'error' && n.ttl == null ? { ...n, ttl: DEFAULT_TOAST_TTL_MS } : n
    const normalized: AppNotification = { ...withTtl, id, createdAt: Date.now() }
    /* BUG-1261：同一 id 且语义未变（文案/详情/ttl/动作标签）时保持原对象，
     * 不重置 createdAt、不重推动画。状态型通知由真源变化驱动，不由 effect 重跑驱动。 */
    const signature = (x: AppNotification) =>
      `${x.kind}|${x.message}|${x.detail ?? ''}|${x.ttl ?? ''}|` +
      (x.actions ?? []).map((a) => `${a.testid ?? ''}:${a.label}`).join(',')
    set((s) => {
      const old = s.notifications.find((x) => x.id === id)
      if (old && signature(old) === signature(normalized)) return s
      const next = s.notifications.filter((x) => x.id !== id)
      next.unshift(normalized)
      return { notifications: next }
    })
    return id
  },
  dismissNotification: (id) =>
    set((s) => ({ notifications: s.notifications.filter((x) => x.id !== id) })),
  clearNotifications: () => set({ notifications: [] }),

  viewer: null,
  /* BUG-723：开新会话必须复位「隐藏」—— 否则隐藏态下点另一个视频，
     新视频会在看不见的播放页里起播（用户以为「点了没反应」）。 */
  openViewer: (v) => set({ viewer: v, viewerHidden: false }),
  setViewerIndex: (i) =>
    set((s) => (s.viewer ? { viewer: { ...s.viewer, index: i } } : s)),
  viewerHidden: false,
  setViewerHidden: (v) => set({ viewerHidden: v }),
  closeViewer: () => set({ viewer: null, viewerHidden: false }),
  setCategoryFilter: (c) => set({ categoryFilter: c }),
  setPendingMediaFocus: (ref) => set({ pendingMediaFocus: ref }),
  setPendingTgFocus: (focus) => set({ pendingTgFocus: focus }),
  tgCacheManagerOpen: false,
  setTgCacheManagerOpen: (v) => set({ tgCacheManagerOpen: v }),
  tgCacheManagerView: 'tasks',
  openTgCacheManager: (view = 'tasks') => set({ tgCacheManagerOpen: true, tgCacheManagerView: view }),
  cacheUsageRev: 0,
  bumpCacheUsageRev: () => set((s) => ({ cacheUsageRev: s.cacheUsageRev + 1 })),
  tgDialogsRefreshRev: 0,
  bumpTgDialogsRefreshRev: () => set((s) => ({ tgDialogsRefreshRev: s.tgDialogsRefreshRev + 1 })),
  tgMonitorMenuOpen: false,
  setTgMonitorMenuOpen: (v) => set({ tgMonitorMenuOpen: v }),
  tgHistoryMenuOpen: false,
  setTgHistoryMenuOpen: (v) => set({ tgHistoryMenuOpen: v }),
  tgDoneFilterCount: 0,
  setTgDoneFilterCount: (n) => set({ tgDoneFilterCount: n }),

  /** 启停插件：写 daemon（拉起/终止它托管的子服务），成功同步服务层状态（BUG-358 走 id） */
  setTgEnabled: async (enabled) => {
    try {
      const res = await setPluginEnabled(TG_PLUGIN_ID, { enabled })
      const svc = tgServiceFromPlugins({ plugins: res.plugins })
      if (svc?.port != null) setTgPort(svc.port)
      if (svc) set({ tgService: svc })
      return true
    } catch (e) {
      get().setError(e instanceof Error ? e.message : String(e))
      return false
    }
  },

  /** 请 daemon 重启它托管的子服务（前端不碰进程；BUG-178 / BUG-358 走 id） */
  restartTg: async () => {
    try {
      const res = await restartPlugin(TG_PLUGIN_ID)
      const svc = tgServiceFromPlugins({ plugins: res.plugins })
      if (svc?.port != null) setTgPort(svc.port)
      if (svc) set({ tgService: svc })
      return svc?.running ?? false
    } catch (e) {
      // 原文只进日志：Rust/HTTP 报文不进界面
      logTgReason(e instanceof Error ? e.message : String(e), 'tg-restart')
      get().setError(e instanceof Error ? e.message : String(e))
      return false
    }
  },

  loadAccounts: () => set({ accounts: loadAccounts() }),

  setTgAccount: (patch) =>
    set((s) => {
      const accounts = { ...s.accounts, tg: { ...s.accounts.tg, ...patch } }
      try {
        localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts))
      } catch {
        // 忽略持久化失败（隐私模式等）
      }
      return { accounts }
    }),

  /**
   * 刷新 TG 状态（**唯一刷新入口**，BUG-097 / BUG-178）。
   *
   * 顺序是设计的一部分：**先问服务层（daemon），它说进程不在就直接停**。
   * 反过来的代价正是 BUG-178 的现象 —— 链路层在自己探测 orig-tg、探不到就喊
   * 「Telegram 不可用」，而服务层（daemon）同时说「运行中」，两处互相打架。
   *
   * 失败一律**分类留痕**（logTgReason），绝不 `.catch(() => {})` 静默吞掉（BUG-090 / BUG-097）。
   */
  refreshTgState: async () => {
    const applyLink = (next: TgLinkInfo) => {
      if (tgLinkKey(get().tgLink) !== tgLinkKey(next)) set({ tgLink: next })
    }
    let cfg
    try {
      cfg = await getConfig()
    } catch (e) {
      // BUG-474：daemon 不可达 = 配置未确认。必须置 known:false，否则 stale 的
      // known:true / running:true 会让 resolveTgSwitch 走不到 unavailable（navVisible:false），
      // 并让 TgPanel 误渲染「未绑定」引导卡。对齐 BUG-094「不可达才隐藏」：
      // known:false ⇒ 面板落 daemonDown、侧栏隐藏 TG 入口，绝不显示「未绑定」。
      logTgReason(e instanceof Error ? e.message : String(e), 'tg-config')
      const prev = get().tgService
      if (prev.known) {
        set({
          tgService: {
            ...prev,
            known: false,
            running: false,
            port: null,
            link: null,
            lastError: e instanceof Error ? e.message : String(e),
          },
        })
      }
      return
    }
    // 端口真源：daemon 可能顺延，两个 base 都必须跟着它走。
    if (typeof cfg.port === 'number') setDaemonPort(cfg.port)
    // BUG-358：插件态从 `plugins[]` 按 id 取（契约里没有 `tg_*`）；
    // 取不到 = daemon 还没登记这个插件 ⇒ 保持上次值，不臆断成「被用户关了」。
    const mapped = tgServiceFromPlugins(cfg)
    if (!mapped) return
    if (mapped.port != null) setTgPort(mapped.port)
    const svc: TgServiceState = mapped
    if (tgServiceKey(get().tgService) !== tgServiceKey(svc)) set({ tgService: svc })

    // 服务不在 → 链路无从谈起。这里**不**再去连 orig-tg：连也只是失败，
    // 还会把「服务没起来」渲染成「Telegram 连不上」，方向就错了。
    if (!svc.enabled || !svc.running) {
      applyLink({ state: 'unknown', reason: null })
      return
    }

    let session: TgSession | null = null
    try {
      session = await getTgSession()
    } catch (e) {
      // 失败**分类留痕**（原文只进日志），不静默吞掉。
      logTgReason(e instanceof Error ? e.message : String(e), 'tg-session')
      applyLink({ state: 'unknown', reason: null })
      return
    }
    applyLink(resolveTgLink(session))
    const tg = get().accounts.tg
    if (!session?.phase) return
    const bound = session.phase === 'Authorized'
    if (tg.bound !== bound || (bound && tg.phone !== (session.phone ?? tg.phone))) {
      get().setTgAccount(
        bound
          ? { bound: true, phone: session.phone ?? tg.phone }
          : { bound: false, phone: null },
      )
    }
  },

  /**
   * 启动期 / 开关翻转后的**有界退避探测**（BUG-097 P0-2）。
   *
   * 从 MainLayout 原「开关翻转 → 最多 5×1.5s」逻辑抽出，让启动阶段也复用：
   * orig-tg 冷启动首次 MTProto 握手实测约 4s，一次探测定终身会让服务层永久冻结在
   * `running=false`（BUG-178 里就表现为「开关开着但 TG 永远不显示」）。
   *
   * **不是轮询**（AGENTS.md §5 轮询三律）：次数有界（≤5）、退避触发、就绪即停；
   * 每次刷新都等值短路，故不会造成高频重渲染。
   * 同一时刻至多一条链（模块级单例）：重复触发只重启，不叠加请求。
   *
   * @returns cancel —— 组件卸载 / 依赖变化时清除未决定时器
   */
  probeTg: () => {
    tgProbeCancel?.()
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    const probe = () => {
      void get().refreshTgState().then(() => {
        if (cancelled) return
        // 就绪判据是**服务层**（进程在不在），不是链路层：链路还要等 MTProto 握手，
        // 拿它当判据会让「服务已就绪、正在连 Telegram」被误判成没起来。
        const svc = get().tgService
        if (!(svc.enabled && svc.running) && ++attempts < TG_PROBE_MAX_ATTEMPTS) {
          timer = setTimeout(probe, TG_PROBE_DELAY_MS)
        }
      })
    }
    const cancel = () => {
      cancelled = true
      if (timer) clearTimeout(timer)
      if (tgProbeCancel === cancel) tgProbeCancel = null
    }
    tgProbeCancel = cancel
    probe()
    return cancel
  },
}))

/**
 * 开发期调试钩子（**仅 dev 构建**）：把 store 挂到 `window.__origStore`。
 *
 * 验收探针需要人为制造「陈旧快照」（把 `tgRunning`/`tgAvailability` 改回启动期
 * 那次探测的值）以证明事件驱动刷新路径真的生效（BUG-097 的冻结现象无法用正常
 * UI 操作复现）。生产构建里 `import.meta.env.DEV` 为 false，整段被 tree-shake，
 * 不向页面脚本暴露内部状态。
 */
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __origStore?: typeof useStore }).__origStore = useStore
}
