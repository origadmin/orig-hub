import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, TONE_VARIANT } from './ui/button'
import { DialogShell } from './ui/dialog'
import { NativeSelect } from './ui/select'
import { SelectAllButtons, SelectionBar } from './ui/selection-bar'
import { useTranslation } from '../i18n'
import { useStore } from '../store/useStore'
import { useFilesSearch, type FilterChip } from '../store/filesSearch'
import { useLibraryReadout } from '../store/libraryReadout'
import {
  deleteMediaItem,
  deleteEpisode,
  createTag,
  deleteSeries,
  findMediaItemIdByRef,
  getLibraryStats,
  getMediaItem,
  listMediaItems,
  listTags,
  mediaItemStreamUrl,
  mediaItemUrl,
  mediaListParams,
  useContentTypes,
  contentTypeLabel,
  WATERMARK_VERDICTS,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_DIRTY,
  watermarkVerdictLabelKey,
  patchMediaItem,
  patchSeries,
  setItemTags,
  setSeriesTags,
} from '../api/media'
import { deleteFile, listFiles } from '../api/files'
import type { FileFact } from '../api/files'
import { subscribeEvents } from '../api/daemon'
import { loadSeriesDetail, isSeriesNotFound } from '../hooks/useSeriesDetail'
import { cleanTitle } from '../lib/titleClean'
import { cacheKey, cached, invalidateCache, peek } from '../lib/fetchCache'
import { filterSeriesCatalogByTag, loadSeriesCatalog } from '../lib/seriesCatalog'
import { seriesLabel } from '../lib/displayTitle'
import { playableEpisodes } from '../domains/media/playlist'
import { aggregateEpisodeSlots } from '../domains/media/episodeSlot'

/**
 * BUG-1296：「去媒体库查看」焦点的消费标记必须是**模块级**的。
 *
 * 面板会因域切换（下载 → 剧集）重新挂载，dev 下 StrictMode 还会双挂载；
 * 放在组件 `useRef` 里会随实例重建而丢失「已消费」的事实，出现同一 ref
 * 被两次消费、或旧实例的 cleanup 撤销新实例异步结果的错乱。
 * 这条跳转是**一次应用级意图**，生命周期就该跟应用走，不跟某个面板实例走。
 */
let consumedFocusToken: string | null = null

/**
 * BUG-456：「已入库但 seriesId 为空」的剧集内容，落点必须仍进剧集详情。
 *
 * TG 缓存落字节链路历史上没补归档（02d391e4 给启动自愈加字节闸后，那批
 * 「登记时无字节、落盘后无人归档」的 video 永久 seriesId=null）。它们带着
 * 剧集标题与剧集标签，`by-ref` 也命中，用户点「去媒体库查看」看到的却是
 * 单项详情框 —— 与「内容明显入库了」的预期冲突。
 *
 * 这里按**剧集标题唯一精确命中**兜底：只认剧集目录（loadSeriesCatalog 唯一
 * 真源）里 title 完全相等且命中数 === 1 的那一部。0 部或 >1 部一律不猜，
 * 交回原 setDetailItem 行为 —— 绝不把「一个常见标题」猜成某部剧。
 */
async function resolveUnfiledSeriesId(item: MediaItem): Promise<number | null> {
  if (item.kind !== 'video') return null
  const title = (item.sourceTitle || item.title || '').trim()
  if (!title) return null
  try {
    const catalog = await loadSeriesCatalog()
    const hits = catalog.filter((s) => (s.title || '').trim() === title)
    return hits.length === 1 ? hits[0].id : null
  } catch {
    return null
  }
}
import { resolveDisplayName } from '../lib/displayName'
import {
  ensurePlaybackCompatReport,
  PLAYBACK_COMPAT_REMINDER_KEY,
  readPlaybackCompatReport,
} from '../lib/playbackCompat'
import { revealItemPath, openPathInSystem } from '../lib/reveal'
import type {
  ContentType,
  LibraryStats,
  MediaItem,
  MediaKind,
  MediaListQuery,
  MediaListResult,
  MediaSeries,
  MediaSeriesDetail,
  MediaTag,
  MergeResult,
  WatermarkVerdict,
} from '../api/media'
import { MediaCard } from './media/MediaCard'
import { FileListView } from './media/FileListView'
import { SeriesDetail } from './media/SeriesDetail'
import { SeriesCard } from './media/SeriesCard'
import { ImportDialog } from './media/ImportDialog'
// BUG-458：主操作改为「目录管理」（受管根集合的登记/移除/设主/对账）
// BUG-461：常驻说明改为「带圈 ?」按钮 + 短时气泡
import { HintBubble } from './media/HintBubble'
import { BulkTagDialog, TagManagerDialog } from './media/TagManagerDialog'
import { AddToSeriesDialog, CreateSeriesDialog, MergeSeriesDialog, MergeSeriesMultiDialog } from './media/SeriesDialog'
import { ExportPreviewDialog } from './media/ExportPreviewDialog'
import { StudioUploadDialog } from './media/StudioUploadDialog'
import { SeriesLibraryOrganizeWizard } from './media/SeriesLibraryOrganizeWizard'
import { OrganizeWizard } from './media/OrganizeWizard'
import { DedupeDialog } from './media/DedupeDialog'
import { ItemEditDialog } from './media/ItemEditDialog'
import { ItemDetailDialog } from './media/ItemDetailDialog'
import {
  isRawFileName,
  canRecacheFromSource,
  recacheFromSource,
  hasMediaBytes,
  // BUG-176：探活带原因（布尔探活回答不了「没有内容 vs 取不到内容」）
  probeLibraryBackendDetail,
  ensureLibraryBackend,
  probeRecacheBackends,
  ensureSourceBackend,
  sourceLabelKey,
} from '../lib/mediaSources'
import type { ViewerItem } from '../types'
import {
  fileCategoryOf,
  seriesIdOf,
  seriesMode,
  isSeriesMode,
  isFileMode,
  type FileCategory,
  type PanelMode,
  type SidebarCounts,
} from '../nav'

type Tab = 'all' | MediaKind
type View = 'items' | 'series' | 'seriesDetail'

/**
 * 落点入参（M0-T03 的 `fmode`，2026-10-30 起扩为文件域 + 剧集域共用）。
 *
 * **受控/非受控两用**：`mode` 缺省（老调用方，如直接渲染本面板的路径）= 面板自管导航态；
 * 传入 = 侧栏树是导航单一真源，本面板只保留数据态。
 * 之所以不做成「纯受控」：M0 的边界是**搬运不改写**，把 1850 行里的导航 setter 全部
 * 改成 props 回调属于重写，风险不在本阶段承担（那属于 M2 的「拆成 Contents/Series/Tags
 * 三视图」）。受控同步只新增一条 effect，不动任何数据流。
 *
 * **上报的域归属由宿主判定**：本面板只报落点值（`lib-series` / `series:<id>` /
 * `cat:<kind>`），由 FilesPanel / SeriesPanel 按值分派到 `navigate()` 的目标域 ——
 * 面板不知道自己现在身处哪个域，也就不会把剧集坐标写进文件域状态。
 */
interface Props {
  mode?: PanelMode
  onModeChange?: (m: PanelMode) => void
  /**
   * 侧栏树的事实计数上报（M0-T01）。
   *
   * **按域上报**：文件域只报 `files` / `byCategory`，剧集域只报 `series` /
   * `favorites` / `tags`（2026-11-14 域界限裁定，见下方上报 effect）。
   * 故签名是 `Partial<SidebarCounts>` —— 宿主按键合并，不会把另一域的键清零。
   */
  onCounts?: (c: Partial<SidebarCounts>) => void
  /**
   * 「在 TG 中查看」（BUG-305）：切到 TG 域的应用内出口。
   * 由 MainLayout 经 FilesPanel 接线（域间只走 `navigate()`，组件不直改 view）。
   */
  onOpenTg?: () => void
}

const PAGE = 120

/* ── 左栏（Navi）规模上限（BUG-259）─────────────────────────────────────────
 * 左栏**不是**滚动容器：剧集与标签都必须截断到固定条数，否则矮窗口下会与 `nav`
 * 自身形成「两条同时生效且嵌套」的滚动条（小滚动条无条件禁止）。
 * 完整列表各有出口：剧集 → 上方「全部剧集 N」按钮；标签 → 下方展开控件。
 *
 * 取值依据（2026-10-13 CDP 注入式实测，两档视口共 12 组数据，见 BUG-259.md）：
 *   · 剧集行高 30px + gap 2px ⇒ 9 行 = 288px，正是原 `max-h-72` 容器的可见高度，
 *     即用户裁定的「剧集当前 9 合适」；
 *   · 标签行高 20px + gap 4px ⇒ 8 个 ≈ 115px（5 行），默认窗口 780 高下 nav 仍余
 *     ≈100px 不溢出；窗口高降到 ≈680 以下才出现唯一一条大滚动条（用户裁定允许）。
 */

/**
 * 合并结果的一句话摘要（BUG-407 / BUG-408）。
 *
 * 三个数都必须说出来，缺一个就会误导：
 *  - `added`：真的占了**新集号**的集数；
 *  - `mergedSameEpisode`：被判为**同一集**、降为该集备用源 / 挂图的条目数 ——
 *    它们**没有**新增集号，所以不在 `added` 里；只说 `added` 会让用户以为「少搬了」；
 *  - `skipped`：一条都没进目标的条目（同一条目已在目标同季）。
 *
 * 单源与多源两个对话框共用：两者的引擎语义逐字一致，文案也就不该各写一套。
 */
function mergeSummary(
  res: MergeResult,
  t: (key: string, vars?: Record<string, string | number>, fallback?: string) => string,
  base: string,
): string {
  const merged = res.mergedSameEpisode ?? 0
  const skipped = res.skippedCount ?? res.skipped?.length ?? 0
  let out = base
  if (merged > 0) out += t('media.seriesMergeMergedPart', { m: merged })
  if (skipped > 0) out += t('media.seriesMergeSkippedPart', { k: skipped })
  return out
}

/**
 * 单个内容条目 → 播放项。
 *
 * 模块级（而非组件内箭头函数）：「去媒体库查看」的跳转焦点消费发生在 effect 里，
 * 闭包里若捕获每次渲染都新建的函数，effect 依赖要么漂移、要么只能靠禁用依赖来压住。
 * 与下面组件内的 `toViewerItems` 是同一份映射的两形态（单条 / 列表），不各写一套。
 */
function toViewerItem(i: MediaItem): ViewerItem {
  /*
   * BUG-436：裸 `title` 为空时不再原样透传空串。
   *
   * `MediaViewer` 的返回行是 `title || caption || t('player.untitled')` —— 空串一路
   * 落到底，用户看到的就是「未命名」。而「这条内容叫什么」早就有一个唯一解析函数
   * （`lib/displayName.ts`，D24-A / BUG-310 的三层优先级：自定义集名 ＞ 剧名+集号 ＞
   * 来源原文），文件域卡片、剧集详情、分集列表都走它 —— 只有播放器这条路径自己
   * 透传裸 title，于是同一个视频在卡片上有名字、点开变「未命名」。
   *
   * 只在本条**没有**自己的标题时才问解析函数（有标题就照旧用标题），
   * 不做「统一改用解析名」的扩大改动。
   */
  const ownTitle = (i.title ?? '').trim()
  return {
    key: `media-${i.id}`,
    chatId: 0,
    messageId: i.id,
    kind: i.kind,
    caption: ownTitle || resolveDisplayName({ item: i }),
    // 介绍单独下发：返回行显示标题、底部行显示介绍，两处不重复。
    description: i.description ?? null,
    src: mediaItemUrl(i.id),
    /*
     * BUG-434：转码流地址由**库这一侧显式声明**，不再让 `MediaViewer` 自己用
     * `messageId` 去拼 —— TG 场景下 `messageId` 是 Telegram 消息号，拼出来的是
     * 一条必然 404 的跨域错位地址。只有库内条目有转码流。
     */
    streamSrc: i.kind === 'video' ? mediaItemStreamUrl(i.id) : undefined,
    // BUG-837：显式携带媒体条目 id，播放完成打点用它（不走 chatId===0 隐式约定）。
    mediaItemId: i.id,
    poster: i.poster ?? null,
    // 非 video 一律不挂剧集（与 `useGoLibrary` 同一口径）：图片/音频/文档永远不进
    // 剧集。`series_id` 是历史推导值，须按 kind 压成 null，防止旧照片分集数据把
    // 图片以「剧集 + 分集列表」形态打开。
    seriesId: i.kind === 'video' ? (i.seriesId ?? null) : null,
    // BUG-253：真源总时长随条目下发，播放器据此显示正确总数（不取 live 转码流的瞬时 duration）。
    duration: i.duration,
    // BUG-254：透传字节态与来源，使播放器能区分「无内容」与「解码失败」并给出重缓存入口。
    // 字节态用 `hasMediaBytes` 统一推导（TG 图片不落盘 / 后端 probe 真值 / 落盘路径兜底），
    // 不在各消费点重复判定。
    hasBytes: hasMediaBytes(i),
    // Q2（2026-11-03）：库内绝对路径，供「用系统播放器打开原文件」入口使用。
    localPath: i.absolutePath ?? i.filePath ?? null,
    ref: i.ref ?? null,
    source: i.source ?? null,
  }
}

/**
 * 媒体资料库（v0.6.0）：**用户可管理的**内容目录，替代原先只读的 TG 缓存列表。
 *
 * 结构（对齐主流媒体站）：
 *   左栏 分类/剧集/标签导航 → 主区 海报墙（内容）或 剧集墙/剧集详情
 * 能力：本地目录导入、剧集（季/集）编排、标签交叉归类、图片（图集）管理、多选批量操作。
 * 播放统一交给全局播放器页（openViewer），不在本面板内嵌。
 */
/** BUG-1372：localStorage 写不进去时，本次会话也只允许提醒一次。 */
let playbackCompatRemindedInSession = false

export function MediaLibraryPanel({ mode, onModeChange, onCounts, onOpenTg }: Props = {}) {
  // BUG-176 / BUG-299：`language` 只用于尚无 locale key 的双语内联文案。
  const { t, language } = useTranslation()
  const zh = language.startsWith('zh')
  // BUG-1283：内容类型下拉与筛选 chip 的名称来自运行时表，不再查 i18n 固定键。
  const contentTypes = useContentTypes()
  const setError = useStore((s) => s.setError)
  const openViewer = useStore((s) => s.openViewer)
  const pendingMediaFocus = useStore((s) => s.pendingMediaFocus)
  const setPendingMediaFocus = useStore((s) => s.setPendingMediaFocus)
  const setPendingTgFocus = useStore((s) => s.setPendingTgFocus)
  const setFilesActions = useStore((s) => s.setFilesActions)
  const setFilesCrumb = useStore((s) => s.setFilesCrumb)

  /**
   * 当前是否文件域（`mode` 缺省 = 非受控调用，默认落地就是文件管理 ⇒ 按文件域算）。
   *
   * 域界限（用户 2026-11-14 裁定）让这个布尔成为**取数口径的分水岭**：
   * 文件域的行集/计数只来自 `/api/files`（受管成品），剧集域只来自媒体库。
   * 定义必须早于所有依赖它的 effect —— 放后面会让 `useEffect` 的依赖数组
   * 在初始化前求值（TDZ 崩溃）。
   */
  const fileDomain = !mode || isFileMode(mode)

  // ---- 资料库后端探活（**不探 TG**：TG 只是来源之一，挂了不影响库）----
  /**
   * 资料库后端三态（BUG-176）：`unknown` 未探过 / `up` 可达 / `down` 取不到。
   *
   * 为什么不能再用一个 `alive: boolean`：布尔值只有两个出口 —— true 就渲染库、
   * false 就整页占位，**「取不到」于是被渲染成「没有内容」**（用户原话：
   * 「不清楚是没有数据，还是根本性错误没有获取正确数据」）。三态 + `reason`
   * 让「取不到」成为一条**显式来源事实**：banner 直出原因，内容保留 last-known。
   */
  const [backend, setBackend] = useState<{
    state: 'unknown' | 'up' | 'down'
    reason: string | null
  }>({ state: 'unknown', reason: null })
  /** 自动重试的轮次（仅用于退避；后端一恢复就归零）。 */
  const [retryRound, setRetryRound] = useState(0)
  const [libRetrying, setLibRetrying] = useState(false)
  const backendDown = backend.state === 'down'

  /**
   * 请求失败 → 判「取不到」的唯一入口。
   *
   * BUG-176：判据是「后端**明确拒绝**这一条查询」（`4xx`）与「这次读不到」的分界 ——
   * 网络失败 / 5xx 都是「库当前取不到」⇒ 显式降级（banner 直出原因），而业务 4xx
   * 只是这一条查询的数据问题，不得据此把整页标成「取不到」。
   * **例外（BUG-487）**：`404` 属基础设施（路由/端口不存在），一律按「取不到」处理。
   * 降级时**作废 stats 缓存**：续轮探活与列表共用它，不清掉会命中旧的成功而谎报 up。
   */
  const noteLibraryError = useCallback((e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e)
    /*
     * BUG-487（2026-10-28）：判据分岔修两处。
     *
     * ① **404 不再算「业务拒绝」**：列表/统计端点返回 404 = 路由或端口不存在
     *    （基础设施问题），不是「这一条查询没数据」。旧写法把 404 归为业务拒绝
     *    ⇒ 既不置 `down`（横幅不出现）也不进自动续轮（永不重试），用户只剩一条
     *    红色 toast「404 Not Found」，既不知是哪条端点、也没有任何自愈路径 ——
     *    这正是用户说的「针对错误如何调试一头雾水 / 这部分设计完全有问题」。
     *    其余 4xx（422 校验等）仍按业务拒绝处理，不把整页误标成「取不到」。
     * ② **后台加载失败不再弹全局红色 toast**：面板已有专用横幅
     *    （`media-backend-down-banner`，琥珀色、带原因、可重试）作为唯一呈现面。
     *    应用默认落地页就是文件管理（`DEFAULT_NAV.view='files'`），旧写法让首屏
     *    一进来就弹「Failed to fetch / 404」＝「打开应用先看到应用出错」。
     */
    const status = /^(\d{3})\b/.exec(msg)?.[1]
    const businessReject = status != null && status.startsWith('4') && status !== '404'
    if (!businessReject) {
      setBackend({ state: 'down', reason: msg })
      invalidateCache(cacheKey.libraryStats())
    }
    // 仍写 `error`（不置 toast）供右下角调试抽屉读取，诊断信息不丢。
    useStore.setState({ error: msg })
  }, [])
  const noteLibraryOk = useCallback(() => setBackend({ state: 'up', reason: null }), [])

  /**
   * 库探活（BUG-176）。`startHost` **只在用户显式点「重试连接」时**为 true：
   * 挂载与自动续轮只拉起 daemon —— 重启资料库宿主会打断它正在跑的缓存任务，
   * 不该由自动路径发起（也不能变成「后端起不来就每轮重启一次」）。
   * 两处探活不是重复调用：第二处只在「第一次失败且运行在 Tauri」时到达。
   */
  const probeLibrary = useCallback(async (startHost = false) => {
    const isTauri = '__TAURI_INTERNALS__' in window
    const first = await probeLibraryBackendDetail()
    if (first.ok) {
      noteLibraryOk()
      return
    }
    if (!isTauri) {
      setBackend({ state: 'down', reason: first.reason })
      return
    }
    setLibRetrying(true)
    try {
      await ensureLibraryBackend(startHost)
      const again = await probeLibraryBackendDetail()
      if (again.ok) noteLibraryOk()
      else setBackend({ state: 'down', reason: again.reason })
    } catch (e) {
      setBackend({ state: 'down', reason: e instanceof Error ? e.message : String(e) })
    } finally {
      setLibRetrying(false)
    }
  }, [noteLibraryOk])

  useEffect(() => {
    void probeLibrary()
  }, [probeLibrary])

  /**
   * 续轮重试（BUG-176）：后端不可达期间**自己会再试**，用户不必守着一个死按钮点。
   * 退避 3s → 6s → 12s → 24s → 30s 封顶；只在 down 期间存在一条定时器，
   * 恢复（state 变 up）即归零 —— 不是常驻轮询。
   */
  useEffect(() => {
    if (!backendDown) {
      setRetryRound(0)
      return
    }
    const delay = Math.min(30000, 3000 * 2 ** Math.min(retryRound, 3))
    const h = setTimeout(() => {
      setRetryRound((n) => n + 1)
      void probeLibrary(false)
    }, delay)
    return () => clearTimeout(h)
  }, [backendDown, retryRound, probeLibrary])

  /**
   * 库级动作上标题行（BUG-317 页面结构规范 / 任务 #9）。
   *
   * 「导入目录 / 新建剧集 / 导出 / 标签管理」是库级动作（不读选择集、任何视图
   * 都可用），按四件套规范应进**标题区右槽**（`page-primary-action` + 次级），
   * 而标题区是应用外壳的 `ContextBar`（跨子树）。对话框 state 与 `refreshAll`
   * 都在本面板，把 state 搬去 ContextBar 会打散数据局部性 —— 故走注册表：
   * 挂载时把四个 dialog-open handler 注册进 store，`ContextBar` 的 files
   * 分支读取调用；卸载注销（null ⇒ 按钮整簇不渲染，不呈现死按钮）。
   *
   * 依赖只有 `setFilesActions`（store setter，引用恒定）：四个 handler 闭包
   * 捕获的都是 `useState` setter（同样恒定），注册一次即终身有效。
   */
  /**
   * BUG-1405：上下文动作条「上传到 OAuth 服务」与剧集墙外层选择联动。
   *
   * 选择集与文案随数据/语言变化，不能像 setter 那样注册一次终身有效 ——
   * 经 ref 转发最新实现，注册本体只装一次；未勾选任何剧集时给出提示、不打开空弹窗。
   */
  const studioUploadTargetRef = useRef<MediaSeries[]>([])
  const openStudioUploadRef = useRef<() => void>(() => {})

  useEffect(() => {
    // BUG-576：`backFromSeries` 的闭包捕获 `loadSeries` / `onFmodeChange`（引用随
    // 数据变化），不能像四个 setter 那样「注册一次终身有效」——经 ref 转发最新实现，
    // 注册本体只装一次。
    const backFromSeries = () => backFromSeriesRef.current()
    setFilesActions({
      /* BUG-700（`docs/standards/context-actions.md` §3）：主操作回到**导入目录**
         ——「扫描 → 勾选 → 写库」的一次性动作。
         BUG-458 曾把它换成「目录管理」（受管根登记/对账），那是把「库根」当成
         用户要维护的对象；库根是**派生值**（设置里的库位置），不是动作。
         受管目录概念已按 BUG-690 取消，故这里接回 `ImportDialog`。 */
      import: () => setImportOpen(true),
      createSeries: () => setCreateOpen(true),
      export: () => setExportOpen(true),
      studioUpload: () => openStudioUploadRef.current(),
      manageTags: () => setTagMgrOpen(true),
      dedupe: () => setDedupeOpen(true),
      backFromSeries,
    })
    return () => setFilesActions(null)
  }, [setFilesActions])

  /**
   * BUG-576：退出剧集下钻（标题行「返回」的动作体）。
   *
   * 原是 `SeriesDetail` 的 `onBack` prop（卡内返回按钮用）；按钮迁到页面标题行
   * 最左侧后，动作体留在本面板（detail/view/fmode 状态都在这里），经
   * `backFromSeriesRef` 供注册表取最新闭包。逻辑与原 onBack 逐行等价。
   */
  const backFromSeriesRef = useRef<() => void>(() => {})
  backFromSeriesRef.current = () => {
    setView('series')
    setDetail(null)
    appliedMode.current = 'lib-series'
    onModeChange?.('lib-series')
    setActiveSeriesId(null)
    void loadSeries()
  }

  /**
   * 来源后端存活态（S3）：**只**影响「重新缓存」入口，不影响库的浏览/管理。
   * TG 未启动 → 重缓存按钮置灰并给原因，而不是点了报错、更不是面板整体不可用。
   */
  const [sourceAlive, setSourceAlive] = useState<Record<string, boolean>>({})
  useEffect(() => {
    // 只在**库可达之后**探来源：库都没起，探来源没有意义，且面板挂载时那次探测
    // 纯属白发（BUG-239 根因 4 —— 它使库状态每次翻转都重发 `/api/tg/diag`）。
    // `up` 才探；`unknown`（探活未回）与 `down`（取不到库）都不探。
    if (backend.state !== 'up') return
    let stop = false
    void probeRecacheBackends().then((m) => {
      if (!stop) setSourceAlive(m)
    })
    return () => {
      stop = true
    }
  }, [backend.state])

  // ---- 数据 ----
  /**
   * 库级统计。**两个口径必须分清**（BUG-125 / BUG-133）：
   *
   * | 字段 | 口径 | 界面角色 |
   * |---|---|---|
   * | `diskBytes` | 磁盘真值（本机实际落盘字节） | **主口径**，清缓存后会下降 |
   * | `totalSize` | 登记值（`SUM(size)`，源头大小） | 次口径，仅作对照展示 |
   *
   * 此前只展示 `totalSize` 且无标注，用户清缓存后发现数字不动 → 误判「没删成功」
   * （字节其实已经回收，是展示口径在骗人）。
   *
   * 后端先于本次修复时可能不下发磁盘口径字段，故三个字段都按可选处理：
   * 缺失时**不伪造** 0，而是回退到登记值并明确标注它是什么口径 ——
   * 宁可显示「登记值」，也不显示一个没有来源的「0 字节」。
   */
  type LibraryStatsView = LibraryStats & {
    diskBytes?: number
    onDiskItems?: number
    diskBytesTruncated?: boolean
  }

  const [stats, setStats] = useState<LibraryStatsView | null>(null)
  const [items, setItems] = useState<MediaItem[]>([])
  const [total, setTotal] = useState(0)
  const [series, setSeries] = useState<MediaSeries[]>([])
  /** 无条件剧集总数（「全部剧集」徽标）——与 `series` 分开：后者可能被标签筛过。 */
  const [seriesTotal, setSeriesTotal] = useState(0)
  const [tags, setTags] = useState<MediaTag[]>([])
  const [detail, setDetail] = useState<MediaSeriesDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const pushNotification = useStore((s) => s.pushNotification)

  /**
   * BUG-1372：媒体库不是检测入口，也不渲染任何兼容性卡片/按钮/结果。
   *
   * 首次进入先触发自动检测并持久化（`ensurePlaybackCompatReport`，与 MainLayout
   * 启动时那次共享同一 promise）；检测成功即直接复用结论，不再提醒。
   * 仅在自动检测失败且从未提醒过时，才通过通知中心推一条一次性提醒；
   * 检测入口始终只在「设置 → 通用」。
   */
  useEffect(() => {
    let alive = true
    void (async () => {
      if (readPlaybackCompatReport()) return
      try {
        await ensurePlaybackCompatReport()
      } catch {
        // 自动检测失败：落到下面的一次性提醒兜底
      }
      if (!alive || readPlaybackCompatReport()) return
      let reminded = false
      try {
        reminded = localStorage.getItem(PLAYBACK_COMPAT_REMINDER_KEY) === '1'
      } catch {
        reminded = playbackCompatRemindedInSession
      }
      if (reminded) return
      playbackCompatRemindedInSession = true
      try {
        localStorage.setItem(PLAYBACK_COMPAT_REMINDER_KEY, '1')
      } catch {
        // 隐私模式写不进去：本次会话仍只推一次，不把提醒塞进媒体库布局
      }
      pushNotification({
        id: 'playback-compat-first-entry',
        kind: 'info',
        message: t(
          'library.playbackCompatReminder.message',
          undefined,
          '尚未检测本机播放兼容性；可到 设置 → 通用 检测。',
        ),
        detail: t(
          'library.playbackCompatReminder.detail',
          undefined,
          '此提醒只出现一次，媒体库不会显示检测卡片或结果。',
        ),
        ttl: 6000,
      })
    })()
    return () => {
      alive = false
    }
  }, [pushNotification, t])

  /**
   * BUG-409：把「当前下钻到哪部剧集」报给标题行（面包屑尾节）。
   *
   * `fmode` 只有 `series:<id>`（数字），面包屑要的是剧名 —— 剧名只有本面板知道。
   * 退出下钻（`detail` 变 null / 面板卸载）必须**立刻置空**，否则离开剧集后标题行
   * 还挂着上一部剧的名字，那是一条假事实。
   */
  useEffect(() => {
    // 面包屑尾节必须是清洗后的剧名（BUG-517）：原始 `detail.title` 含 emoji / 括号 /
    // 推广语 / 绝对禁止内容（成人短剧 / ai短），直接写入会让这些脏词出现在标题栏。
    // `cleanTitle` 永不返回空串（剥空回退原值），故 `detail` 存在时必有非空 crumb。
    setFilesCrumb(detail ? cleanTitle(detail.title).text : null)
  }, [detail, setFilesCrumb])
  useEffect(() => () => setFilesCrumb(null), [setFilesCrumb])

  // ---- 视图状态 ----
  const [tab, setTab] = useState<Tab>('all')
  /** 落地视图 = 剧集墙：剧集是一级实体，内容挂在它下面（见左栏层级说明）；
   *  视频库（锁定类型）直接落在内容网格——它是「按类型管的库」，不是剧集墙。 */
  const [view, setView] = useState<View>('series')
  const [activeSeriesId, setActiveSeriesId] = useState<number | null>(null)
  /**
   * BUG-539：跨视图进来时要聚焦的**条目**（`media_item.id`，不是分集 id）。
   *
   * 来源只有一条：「去媒体库查看」命中一条属于剧集的视频 ⇒ 打开剧集详情并把右栏
   * 停在这一集。传条目 id 而不是分集 id，是因为流水线手里只有条目（`ref` → item）。
   * `null` = 无指定，`SeriesDetail` 用自己的默认（第一集）。
   */
  const [focusEpisodeItemId, setFocusEpisodeItemId] = useState<number | null>(null)
  const [activeTagId, setActiveTagId] = useState<number | null>(null)
  /**
   * 文件域当前分类（`cat:video` … `cat:other`）；`null` = 父行「全部文件」。
   *
   * **为什么不能只靠 `tab`**：`tab` 是媒体库的 `MediaKind`（video/photo/audio/file
   * 四值），三个文件分类 doc/archive/other 在它上面会被压成同一个 `file` ——
   * 这正是「三个分类同一个数」的结构成因。域界限裁定后，文件域改用成品侧
   * 六值 `FileFact.kind`，故需要独立保存原始分类，不再经 `tab` 中转。
   */
  const [fileCat, setFileCat] = useState<FileCategory | null>(null)
  /**
   * 搜索关键词（BUG-400）：输入框在标题栏（`FilesGlobalSearch`），本面板只订阅
   * 防抖后的 `committed`（store/filesSearch.ts，与 tgSearch 同一模式）。
   * 本地 `search` state 已删 —— 两棵子树各存一份必漂移。
   */
  const search = useFilesSearch((s) => s.committed)
  /**
   * BUG-728（用户 2026-11-03 第 6 条）：「媒体库过滤功能实现不对. 输入框应该在顶部标题栏,
   * 过滤应该分为普通文字过滤,#标签过滤.」
   *
   * 标题栏那**一个**输入框（`FilesGlobalSearch`）承担两种过滤，靠前缀区分：
   *   · `#关键词` ⇒ 按**标签名**过滤剧集（含该标签的那些）；
   *   · 其它文字 ⇒ 按**剧集标题**过滤。
   *
   * 为什么用前缀而不是两个输入框：标题栏中槽只有一个位置（BUG-400 的三列网格，
   * 左右各 `1fr` 才让中槽真居中），塞两个框会把标题挤掉；而 `#` 本来就是标签的
   * 书写方式（TagToken 也是这么显示的），用户不必学新语法。
   *
   * 过滤在**本地**做（`series` 已在手）：文字过滤不必往返后端；`#` 过滤也**不改**
   * `activeTagId` —— 那是「点 chip 选中」的独立维度，两者可以叠加（先点标签再搜文字）。
   */
  const wallQuery = view === 'series' ? search.trim() : ''
  const wallTagQuery = wallQuery.startsWith('#') ? wallQuery.slice(1).trim().toLowerCase() : ''
  const wallTextQuery = wallQuery.startsWith('#') ? '' : wallQuery.toLowerCase()
  /* BUG-613：媒体库「收藏」筛选 —— 只留五角星标过的剧。
     本地过滤（与 wallQuery 同策略：数据已在手，不必往返后端）；
     `favorite` 是用户标记，老后端不下发时为 undefined ⇒ 过滤开着的严格等于 `=== true`。 */
  const [favOnly, setFavOnly] = useState(false)
  const wallSeries = useMemo(() => {
    let v = favOnly ? series.filter((s) => s.favorite === true) : series
    if (!wallQuery) return v
    if (wallTagQuery) {
      v = v.filter((s) =>
        (s.tags ?? []).some((tag) => tag.name.toLowerCase().includes(wallTagQuery)),
      )
    } else {
      v = v.filter((s) => (s.title ?? '').toLowerCase().includes(wallTextQuery))
    }
    return v
  }, [series, wallQuery, wallTagQuery, wallTextQuery, favOnly])
  const [sort, setSort] = useState<'recent' | 'oldest' | 'title' | 'duration' | 'size'>('recent')
  /** ②c：内容类型筛选。空串 = 全部（不过滤）；过滤在服务端，与 total 同源。 */
  const [contentType, setContentType] = useState<ContentType | ''>('')
  /** BUG-1085：水印判定筛选。空串 = 全部；服务端过滤，与 total 同源。 */
  const [watermarkVerdict, setWatermarkVerdict] = useState<WatermarkVerdict | ''>('')
  /**
   * BUG-1085 / BUG-1198 复报：四个选项必须一次给全，文件域与网格视图共用同一份真源。
   * 用户 2026-11-27 原话：「截图是多少选项? 现在呢? 而且截图选项可能都有缺失」
   * ⇒ 不允许任何一处只渲染「全部 + 单态」或把选项拆成两套。
   */
  const watermarkVerdictOptions = [
    { value: '', label: t('media.watermark.all') },
    ...WATERMARK_VERDICTS.map((v) => ({
      value: String(v),
      label: t(watermarkVerdictLabelKey(v)),
    })),
  ]

  /**
   * 文件域分类（侧栏六个子项）→ **受管成品** `FileFact.kind` 的一一映射。
   *
   * ⚠ **域界限铁律**（用户 2026-11-14 裁定，本文件最高优先级）：
   * 「文件管理和媒体库没有任何关系，每一个模块的界限限制在自己，不要侵权了。」
   *
   * 文件管理树的六个分类只能过滤 `/api/files` 枚举的**受管成品**，
   * **禁止**借用媒体库 `media_item` 的 kind 统计 —— 两份数据本来就不是一个集合
   * （本机实测：受管成品 53 条 vs 媒体条目 1194 条）。拿一边的数去标另一边的
   * 入口，怎么调都对不上，这正是用户复报的「文档 压缩 其他 还是和整体不一样」。
   *
   * 旧映射 `CATEGORY_TO_KIND`（doc/archive/other 三落媒体库 `tab: 'file'`）就是
   * 越界根源 —— 它让三个分类共用媒体库一份 `kind='file'` 列表，数字只能靠
   * 「三条同数」自圆其说。删除，不再保留。
   */
  const FILE_CAT_KIND: Record<FileCategory, string> = {
    video: 'video',
    music: 'audio',
    image: 'photo',
    doc: 'doc',
    archive: 'archive',
    other: 'other',
  }
  /**
   * `FileFact.kind` → 六分类（`FILE_CAT_KIND` 的反查）。
   *
   * 用来把受管成品逐条分组出侧栏分类计数。**没有**在反查表里的 kind 一律计入
   * `other`：宁可承认「说不清的那类归其他」，也不许漏计 —— 六类之和必须严格
   * 等于父行「全部文件」，差一条就是用户说的「不一样」。
   */
  const KIND_TO_CAT: Record<string, FileCategory> = {
    video: 'video',
    audio: 'music',
    photo: 'image',
    doc: 'doc',
    archive: 'archive',
    other: 'other',
  }

  /**
   * 导航受控同步（M0-T03）：侧栏树 → 本面板的导航态。
   *
   * 只写 state、**不发请求**（加载由既有的 `view`/`tab`/`activeTagId` effect 触发）；
   * `appliedMode` 记录「已应用」，避免面板内部导航后回流的 mode 重复触发加载 effect。
   * 这是**单向**的：mode 变了才应用；面板内部导航不写 mode，由各回调经
   * `onModeChange` 上报（见 openSeries / series-back / 未归档勾选）。
   *
   * **落点解析按域分流**（2026-10-30）：`isSeriesMode(mode)` 命中才走剧集分支，
   * 否则按文件分类解析。判别来自 nav 单一真源，本处不写 `startsWith`。
   */
  const appliedMode = useRef<PanelMode | null>(null)
  useEffect(() => {
    if (!mode || appliedMode.current === mode) return
    appliedMode.current = mode
    if (isSeriesMode(mode)) {
      const sid = seriesIdOf(mode)
      if (sid !== null) {
        setActiveSeriesId(sid)
        setView('seriesDetail')
        return
      }
      setDetail(null)
      setActiveSeriesId(null)
      setView('series')
      // BUG-905：「收藏」TAB（侧栏 `lib-favorites`）驱动收藏过滤 —— 过滤态的唯一
      // 真源是导航落点，不再有内容区 chip 的本地开合（双真源必漂移）。点侧栏
      // 「媒体库」父项（`lib-series`）即复位全量墙。
      setFavOnly(mode === 'lib-favorites')
      return
    }
    setDetail(null)
    setActiveSeriesId(null)
    /*
     * 文件视角（cat-all / cat:<kind>）：剧集下钻与剧集墙已随剧集独立成域
     * 移出文件域，这里只剩分类解析。原「资料库组」分支（`lib-tags` / `lib-unfiled`）
     * 早在 BUG-304 / D18 删除，此处不留空壳。
     */
    const cat = isFileMode(mode) ? fileCategoryOf(mode) : null
    setView('items')
    /*
     * 域界限（用户 2026-11-14 裁定）：文件域的分类**不进** `tab`。
     * `tab` 是媒体库的 MediaKind 四值维度，六个文件分类压进去就有三落 `file`
     * 的塌缩；文件域的行集改由 `fileCat`（六值，与 `FileFact.kind` 一一对应）
     * 过滤 `/api/files`，与媒体库彻底解耦。
     */
    setFileCat(cat)
    setTab('all')
  }, [mode])

  /**
   * 侧栏树的事实计数上报（M0-T01）。
   *
   * 侧栏徽标要的是**同一个数**（BUG-125 / BUG-133 的同源纪律：不许两处各算一套）。
   * 只在取值变化时上报，避免每次渲染都往顶层推 state。
   *
   * 「未归档」计数随状态取消一并移除（BUG-304 / D18）—— 原来它是**留空**的
   * （`LibraryStats` 无该字段，拿分页列表长度当总数属于编造），现在连侧栏那一项都不存在了，
   * BUG-298 残余②「未归档计数缺位」由此关闭。
   */
  /*
   * 计数上报 effect **已移到 `catAllRows` 之后**（旧位置在 `downloadFiles` 声明
   * 之前，而文件域的数必须由那份受管成品派生）。见「侧栏树事实计数」段。
   */

  /**
   * 页面级读数上报（BUG-400）：渲染点在**全局状态栏**（MainLayout 的
   * `LibraryReadout` 叶子），面板是数据生产者 —— 原始数字进 store，
   * 格式化与 BUG-133 口径回退在叶子做（store 不持有展示串）。
   */
  useEffect(() => {
    useLibraryReadout.getState().setStats(
      stats
        ? {
            diskBytes: typeof stats.diskBytes === 'number' ? stats.diskBytes : null,
            totalSize: typeof stats.totalSize === 'number' ? stats.totalSize : null,
            truncated: !!stats.diskBytesTruncated,
          }
        : null,
    )
  }, [stats])

  const [selected, setSelected] = useState<Set<number>>(new Set())
  /**
   * 剧集墙的多选（BUG-186）：装的是**剧集 id**。
   *
   * **独立**于上面的 `selected`（它装 item id、属 items 视图 —— BUG-153/BUG-155 的既有裁定）。
   * 两者互不干扰：剧集墙的选择不会撑起 items 工具栏，items 的「全选本页」也不会碰它。
   */
  const [selectedSeries, setSelectedSeries] = useState<Set<number>>(new Set())
  /** 剧集收 video / photo（图片是浏览位内容）——全都不是 audio/未知类型才放行。 */
  const selectedJoinable =
    selected.size > 0 &&
    [...selected].every((id) => {
      const k = items.find((i) => i.id === id)?.kind
      return k === 'video' || k === 'photo'
    })

  // ---- 弹窗 ----
  const [importOpen, setImportOpen] = useState(false)
  // BUG-700 / BUG-690：受管目录弹窗（`rootsOpen`）已撤 —— 库根是派生值，
  // 没有任何「目录管理」动作属于用户；导入走 `ImportDialog`。
  const [tagMgrOpen, setTagMgrOpen] = useState(false)
  // 导出预览（P5）：只读完备性校验，不做导出本体（P6）
  const [exportOpen, setExportOpen] = useState(false)
  // BUG-1401 + BUG-1405：上传到 OAuth 服务独立入口；目标 = 剧集墙外层已选剧集
  // （null = 未打开；打开时存快照，弹窗只读展示、不在内部重选）。
  const [studioUploadSeries, setStudioUploadSeries] = useState<MediaSeries[] | null>(null)
  /**
   * 剧集批量导出的**预勾选**（BUG-214）。
   *
   * `null` = 不预勾选（对话框自选全库，既有行为）；数组 = 只勾这几条。
   * **不能**把传入的 `series` 换成选中子集来「实现」预勾选 —— 对话框里
   * `ids.length === series.length ? undefined : ids` 是「全选 ⇔ 全库」短路，
   * 换成子集会让「子集全选」被误判成全库导出（危险的语义错误）。
   */
  const [exportPreselect, setExportPreselect] = useState<number[] | null>(null)
  const [bulkTagOpen, setBulkTagOpen] = useState(false)
  /** 剧集墙批量打标对话框（BUG-214 P1）：与 items 的 `bulkTagOpen` 并列，互不干扰。 */
  const [bulkSeriesTagOpen, setBulkSeriesTagOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [addToOpen, setAddToOpen] = useState(false)
  /** 批量整理向导（D24-A / BUG-311）：mp3tag 式模板命名 / 归位，作用于 items 多选集 */
  const [organizeOpen, setOrganizeOpen] = useState(false)
  /**
   * 全库「重复内容」清理（BUG-703）：受体是库内同 hash 的冗余条目，
   * **不读选择集**（与上面的批量整理向导不同）—— 冗余是跨剧集的属性。
   */
  const [dedupeOpen, setDedupeOpen] = useState(false)
  /** 「合并到…」对话框（把另一个剧集并入当前打开的剧集） */
  const [mergeOpen, setMergeOpen] = useState(false)
  /** 剧集墙多选合并对话框（BUG-186）：把选中的多条剧集合并为一条 */
  const [mergeMultiOpen, setMergeMultiOpen] = useState(false)
  const [libraryOrganizeOpen, setLibraryOrganizeOpen] = useState(false)
  const [editing, setEditing] = useState<MediaItem | null>(null)
  /**
   * **内容详情**（BUG-403）：文件管理里单击一行打开的覆盖层。
   *
   * 2026-10-23 用户裁定「文件管理点击内容应显示详情与可操作功能，而非选中」——
   * 于是行点击不再改选中集，而是把该行（可能是媒体条目，也可能是带 `fileFact`
   * 的受管成品合成行）送进这里。`catAllRows` 的元素类型比 `MediaItem` 宽一格
   * （多一个可选 `fileFact`），详情必须拿得到它，否则受管成品会显示成「无字节」。
   */
  const [detailItem, setDetailItem] = useState<(MediaItem & { fileFact?: FileFact }) | null>(null)
  /**
   * 删除确认（唯一状态机，单条与批量共用）。
   *
   * `ids` 是**显式目标集**：卡片上的逐条删除与工具栏的批量删除走同一条确认路径，
   * 区别只在目标集从哪来 —— 避免两套删除流程各写一遍（BUG-057）。
   */
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'items'; ids?: number[] }
    // BUG-1394 R-A：`scope` 显式声明删除层级（整部剧集），确认框据此回显作用域，
    // 防止用户想删单集却误点成删整剧（全局编排被删）。
    | { kind: 'series'; id?: number; ids?: number[]; scope?: 'series' }
    // BUG-299 M2-T00a：受管下载成品（file facts）删除。ids 可能混入合成 id，
    // 执行路径按行上是否带 `fileFact` 标记分派（见 doDeleteItems）。
    | { kind: 'files'; paths: string[] }
    | null
  >(null)
  /**
   * BUG-1195：删剧集时是否「连源一起删除」（含本地字节）。**默认不勾** ——
   * 未勾选保持原行为（只删条目），勾选才向 wire 发 `{deleteSource:true}`。
   * 每次打开确认框都重置，避免上一次的选择残留到下一次。
   */
  const [deleteSourceChecked, setDeleteSourceChecked] = useState(false)
  useEffect(() => {
    // 每次新开确认框都回到默认不勾，杜绝上一次选择残留造成误删字节。
    if (confirmDelete) setDeleteSourceChecked(false)
  }, [confirmDelete])
  /**
   * 受管下载根成品（BUG-299 M2-T00a）——与 `items`（已登记媒体）**并列的另一个
   * 数据源**，不是它的替代：文件域父行（cat-all）= 两者的并集（按绝对路径去重）。
   *
   * 为什么不走「完成即入库」：那要跨进程写 orig-tg 的库（M2-T01b，需 BUG-172
   * 或等价决策）；读通路没有该依赖，且用户手动放入受管根的文件同样算成品
   * （出口判据 8）——读端点是严格更强的项。
   */
  const [downloadFiles, setDownloadFiles] = useState<FileFact[]>([])

  // ---------- 加载 ----------
  const loadMeta = useCallback(async () => {
    try {
      // 三份数据**都**走 `fetchCache`（BUG-239）：stats 同时是 `probeLibraryBackend`
      // 的探活判据、tags 同时被批量打标对话框读，只有全部走 cached() 才谈得上
      // 「同一份数据一次会话只拉一次」——否则未走缓存的那两份会绕过在途合并，
      // 严格模式双调用 / 探活 + 首屏各拉一遍，就是用户看到的成倍请求。
      // 剧集目录走**唯一真源** loadSeriesCatalog()：入库弹窗、本剧集墙、侧栏计数
      // 共用同一份缓存 / 同一个 Promise。这里只拿它算无条件总数，不覆盖列表 ——
      // 否则「按标签筛剧集」会被无条件结果冲掉。
      // 2026-11-21 用户裁定：徽标 = 全量 media_series，不再按 hasBytes 隐藏。
      const [s, tg, sr] = await Promise.all([
        cached(cacheKey.libraryStats(), () => getLibraryStats()),
        cached(cacheKey.tagList(), () => listTags()),
        loadSeriesCatalog(),
      ])
      setStats(s)
      setTags(tg)
      setSeriesTotal(sr.length)
      // BUG-176：拿到数据就是「取得到」的最强证据（探活缓存可能已过期）。
      noteLibraryOk()
    } catch (e) {
      // BUG-176：失败**不清 stats/tags**（last-known 保留），只把「取不到」显式化。
      noteLibraryError(e)
    }
  }, [noteLibraryOk, noteLibraryError])

  /**
   * 标签写操作（新建 / 重命名 / 删除）后的统一收尾。
   *
   * 标签列表与 `stats.tags` 都变了，必须**先作废再重取** —— `fetchCache` 不做
   * 时间过期，不失效就会把改动前那一份读回来（表现为「刚建的标签不见了」）。
   * 新建标签的四处入口（剧集内页 / 两种批量打标 / 内容编辑）与标签管理都走这里，
   * 避免各写一份、漏掉一处（BUG-239 的失效纪律）。
   *
   * **条目列表也必须一并作废**（BUG-138）：每个 `MediaItem` 自带 `tags[]`，
   * 卡片直接渲染它（`MediaCard` 的 TagToken）。故标签一改，**已缓存的列表就是旧的**
   * ——「重命名了标签，卡片上还挂着旧名」。这里按前缀一次清掉所有筛选组合的列表缓存：
   * 调用点记得住的是「我改了标签」，记不住此刻哪些筛选组合进了缓存。
   */
  const refreshTags = useCallback(async () => {
    invalidateCache(cacheKey.tagList())
    invalidateCache(cacheKey.libraryStats())
    invalidateCache(cacheKey.mediaListPrefix())
    await loadMeta()
  }, [loadMeta])

  /**
   * 条目列表读缓存（BUG-138）。
   *
   * 此前每次进出 items 视图都发真请求 —— 同一面板里 stats / tags / 剧集列表都有读缓存，
   * 唯独最高频消费的条目列表没有，用户看到的症状是「来回切视图网络一直在转」。
   * `cached()` 同时给出**在途合并**（同键并发只发一次，含 React 严格模式 effect 双调用）
   * 与**结果缓存**（切走再回命中）。
   *
   * 键由 `mediaListParams(query)`（`listMediaItems` 内部发请求用的同一个函数）产出，
   * 不在调用方手拼：手拼的键与真正的 URL 是两份真相，改一处忘另一处就会
   * 「命中了但显示另一批数据」，且不报错。
   *
   * **不做时间过期**（fetchCache 既有裁定）：随机过期会让「刚改完又看到旧值」间歇出现。
   * 代价由显式失效兜住 —— 见 `refreshTags` / `refreshAll` / `recacheItem` / `onRemoveEpisode`。
   */
  const loadItems = useCallback(async () => {
    const query: MediaListQuery = {
      kind: tab === 'all' ? '' : tab,
      contentType: contentType || undefined,
      watermarkVerdict: watermarkVerdict === '' ? undefined : watermarkVerdict,
      q: search.trim() || undefined,
      tagId: activeTagId ?? undefined,
      // BUG-304 / D18：文件域是「真的内容」—— 只列已落盘条目。
      // 过滤在服务端（见 `MediaListQuery.hasBytes` 的说明），与 `total` 同源。
      hasBytes: true,
      sort,
      limit: PAGE,
      offset: 0,
    }
    const listKey = cacheKey.mediaList(mediaListParams(query))
    /*
     * BUG-176：后端不可达时不发请求，但**同一查询键**的 last-known 仍可用 ——
     * 切分类 tab 时读到的是该 tab 自己那一份，而不是上一个 tab 的行（行集口径不能串）。
     * 没有该键的缓存就保留现有行：banner 已声明「以下为最近一次成功读取」，
     * 绝不用 `[]` 冒充「这个分类没有内容」。
     */
    if (backendDown) {
      const hit = peek<MediaListResult>(listKey)
      if (hit) {
        setItems(hit.items)
        setTotal(hit.total)
      }
      return
    }
    setLoading(true)
    try {
      const r = await cached(listKey, () => listMediaItems(query))
      setItems(r.items)
      setTotal(r.total)
      noteLibraryOk()
    } catch (e) {
      // BUG-176：失败**不清 items/total** —— last-known 仍在屏幕上，由 banner 说明「取不到」。
      noteLibraryError(e)
    } finally {
      setLoading(false)
    }
  }, [tab, contentType, watermarkVerdict, search, activeTagId, sort, backendDown, noteLibraryOk, noteLibraryError])

  const loadSeries = useCallback(async () => {
    try {
      /*
       * 2026-11-21 用户裁定（规格：docs/design/specs/feature-media-library-visibility.md）：
       * 「入库选的就是媒体库剧集」是绝对不变量。候选集只允许来自 loadSeriesCatalog()：
       * 入库弹窗、剧集墙、侧栏计数共用同一份全量 media_series；标签只是**取到目录之后**
       * 的视图过滤，绝不按 tagId 再拉一份、也绝不按 hasBytes 隐藏整部剧。
       * 缺字节表达下沉到剧集详情的逐集状态，不上抬成整卡不可见。
       */
      const catalog = await loadSeriesCatalog()
      const list = filterSeriesCatalogByTag(catalog, activeTagId)
      setSeries(list)
      // 徽标与目录**同源**（BUG-125 / BUG-133：不许两处各算一套）。
      if (activeTagId == null) setSeriesTotal(catalog.length)
      noteLibraryOk()
    } catch (e) {
      // BUG-176：不清 series —— 取不到时保留 last-known，空数组不得冒充「没有剧集」。
      noteLibraryError(e)
    }
  }, [activeTagId, noteLibraryOk, noteLibraryError])

  // BUG-176：`down` 期间停止整批拉取（重试由探活的退避轮次驱动）；恢复后依赖变化即重拉。
  useEffect(() => {
    // BUG-1389：文件域零媒体库请求 —— 文件管理只读 /api/files，不拉 stats/tags/剧集目录。
    if (backendDown || fileDomain) return
    void loadMeta()
  }, [backendDown, fileDomain, loadMeta])

  // BUG-176：`down` 时仍进 `loadItems`（它只读同键缓存，不发请求）——分类 tab 切换
  // 才拿得到该 tab 自己那份 last-known，而不是把别的分类的行留在屏上。
  useEffect(() => {
    // BUG-1389：文件域不走 /api/media/items（行集唯一来源是 /api/files）。
    if (view !== 'items' || fileDomain) return
    const h = setTimeout(() => void loadItems(), 250)
    return () => clearTimeout(h)
  }, [view, fileDomain, loadItems])

  /**
   * 受管成品读取（M2-T00a）：**只在文件域父行（cat-all）拉**。
   *
   * daemon 不可达（栈没起）时不清空媒体列表、也不抛到用户脸上——媒体条目照常
   * 展示，下载成品那一侧就是空的；错误只落到 error 通道（与 `loadItems` 同立场）。
   *
   * BUG-299：这里**不得**在失败时 `setDownloadFiles([])` —— 空数组会被渲染成
   * 「文件管理里没有成品」（「取不到」≠「没有」）。失败只记录原因，保留 last-known，
   * 由 `filesDown` 在列表上方直出。
   */
  const [filesDown, setFilesDown] = useState<string | null>(null)
  /** 文件清单失败后的续轮轮次（仅用于退避；取到一次即归零）。 */
  const [filesRound, setFilesRound] = useState(0)
  const loadDownloadFiles = useCallback(async () => {
    try {
      const r = await listFiles()
      setDownloadFiles(r.files)
      setFilesDown(null)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setFilesDown(msg)
      // BUG-487：后台枚举失败由 `media-files-down-banner` 呈现，不再额外弹全局
      // toast（首屏默认就在文件管理，一进来就红条＝「应用出错」）。
      useStore.setState({ error: msg })
    }
  }, [])

  /*
   * BUG-487 第二层（2026-10-28，用户报「原因：Failed to fetch 到底什么问题」）：
   * 两个独立缺陷，都不在 `backendDown` 这条闸门上。
   *
   * ① **不该被资料库降级拖下水**：`/api/files` 在 orig-daemon，`/api/media/*` 在
   *    orig-tg。旧写法 `if (backendDown || …) return` 把「资料库宿主不可用」当成
   *    「文件清单也不许取」——两个后端被耦合进一个判据。实测本机就是这种组合：
   *    orig-tg 从未起来（media 404）而 daemon 正常（files 200），文件清单却整块空着。
   * ② **首屏竞态 + 失败后永不重试**：面板挂载即发请求，此时 `setDaemonPort()` 还没
   *    被 `daemon_status()` 校准（仍是占位 19786），且 daemon 尚未监听 ⇒ fetch 直接抛
   *    `TypeError: Failed to fetch`（网络层失败，没有状态码）。旧实现在 catch 里只写
   *    一个字符串，依赖数组 `[backendDown, view, tab]` 之后再无变化 ⇒ 这条首屏快照
   *    **永久留在界面上**，哪怕 daemon 早已就绪、curl 打同一端点 200。
   *    修法：失败进**有界退避续轮**（3s→6s→12s→24s→30s 封顶），与 `probeLibrary`
   *    同一套策略；成功一次立即归零，不是常驻轮询。
   */
  useEffect(() => {
    if (view !== 'items' || tab !== 'all') return
    void loadDownloadFiles()
  }, [view, tab, loadDownloadFiles])

  useEffect(() => {
    if (!filesDown) {
      setFilesRound(0)
      return
    }
    const delay = Math.min(30000, 3000 * 2 ** Math.min(filesRound, 3))
    const h = setTimeout(() => {
      setFilesRound((n) => n + 1)
      void loadDownloadFiles()
    }, delay)
    return () => clearTimeout(h)
  }, [filesDown, filesRound, loadDownloadFiles])

  /**
   * **下载↔文件域联动**（用户 2026-10-15 报「入库流水线和下载仍然没有联动」）：
   * 订阅 daemon SSE，下载完成/删除即刷新受管成品枚举 —— 用户在文件管理里
   * **看着下载完成、行自己出现**，不必手动切视图/刷新。
   *
   * 复用现有 `/api/events` 通道（下载域已在用），不新建轮询、不新建 SSE。
   */
  useEffect(() => {
    // BUG-487：`/api/events` 与 `/api/files` 同属 daemon，判据不掺资料库状态。
    if (view !== 'items' || tab !== 'all') return
    return subscribeEvents(({ event }) => {
      if (event === 'completed' || event === 'deleted') void loadDownloadFiles()
    })
  }, [view, tab, loadDownloadFiles])

  /**
   * BUG-1171：详情视图写后自动刷新 —— `media-changed` 是唯一真源。
   *
   * 旧实现只有文件域「下载完成」订阅，详情视图从未订阅。重归在 TG 域成功后，
   * 即便 fetchCache 已作废，已渲染的 `detail` state 仍是写前那份：用户切回详情
   * 看到的还是「只有 EP5/6，没有 EP7」，必须手动切走再点回来（重新 openSeries）
   * 才更新 —— 这正是用户反复「7丢失」、被迫三次重归同一条的直接原因。
   *
   * 收到事件就对当前 activeSeriesId 重取并 setDetail，不依赖任何用户手势。
   * 回调里先按 id 精确失效一次再重取：本地 notifyMediaChanged 的广播方未必是当前
   * 查看的剧（后端 SSE 路径已在 busConnect 里按前缀失效，这里幂等无害）；
   * `cached()` 有在途合并，多个订阅者同时收到也不会重复打请求。
   */
  useEffect(() => {
    if (view !== 'seriesDetail' || activeSeriesId == null) return
    let cancelled = false
    const off = subscribeEvents(({ event }) => {
      if (event !== 'media-changed') return
      const id = activeSeriesId
      invalidateCache(cacheKey.seriesDetail(id))
      loadSeriesDetail(id)
        .then((d) => { if (!cancelled) setDetail(d) })
        .catch(() => { /* 重取失败保留 last-known，不把已展开的详情清空 */ })
    })
    return () => { cancelled = true; off() }
  }, [view, activeSeriesId])

  // 剧集列表跟随标签筛选：`loadSeries` 依赖 `activeTagId`，故切换标签即自动重取。
  // 这让 TG 自动归档到剧集的 `#标签` 真正可用（此前标签只能筛「内容」，筛不到剧集）。
  useEffect(() => {
    if (backendDown || view !== 'series') return
    void loadSeries()
  }, [backendDown, view, loadSeries])

  const openSeries = useCallback(
    async (id: number, focusItemId?: number) => {
      try {
        const d = await loadSeriesDetail(id)
        setDetail(d)
        setActiveSeriesId(id)
        // BUG-539：跨视图进来时（「去媒体库查看」）要**聚焦到那一集** —— 用户点的是一条内容，
        // 落在详情页却停在第一集，等于又跳错了一次。
        setFocusEpisodeItemId(focusItemId ?? null)
        setView('seriesDetail')
        // 上报侧栏树（M0-T03）：下钻是**导航**，单一真源在 nav state。
        appliedMode.current = seriesMode(id)
        onModeChange?.(seriesMode(id))
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        // 剧集已被删除/合并：清掉死缓存、退回剧集墙并给语义提示，而不是卡在 404。
      if (isSeriesNotFound(e)) {
        invalidateCache(cacheKey.seriesDetail(id))
        // 必须作废「剧集目录」缓存：所有视图共用 series:list:* 这一份目录，
        // 只清 detail 缓存的话会命中旧目录、墙与入库弹窗都残留死卡（BUG-159）。
        invalidateCache(cacheKey.seriesListPrefix())
        // 条目列表同样作废（BUG-138）：剧集被删/被合并后，挂在它下面的条目
        // 在列表里的 `seriesId` / `seriesTitle` 也随之变化。
        invalidateCache(cacheKey.mediaListPrefix())
        setDetail(null)
        setActiveSeriesId(null)
        setView('series')
        appliedMode.current = 'lib-series'
        onModeChange?.('lib-series')
        void loadSeries()
        setError(t('media.seriesGone'))
        return
      }
      setError(msg)
    }
  },
  [activeTagId, setError, t, loadSeries],
)

  /**
   * BUG-1296：详情内容由 `view + activeSeriesId` 单一真源驱动加载。
   *
   * 跨视图跳转落到剧集详情时，消费跳转信号的实例可能已被新实例替换（域切换 /
   * StrictMode 双挂载），旧实例里的 `setDetail` 落不到新实例；mode 回流只设置
   * 视图与 id。这里保证「视图处于详情且 id 已定」时详情内容一定补齐，不再依赖
   * 某一条特定调用栈的副作用。
   */
  useEffect(() => {
    if (view !== 'seriesDetail' || activeSeriesId == null) return
    if (detail?.id === activeSeriesId) return
    let cancelled = false
    void loadSeriesDetail(activeSeriesId)
      .then((d) => { if (!cancelled) setDetail(d) })
      .catch(() => { /* 取不到保留 last-known，不把已展开的详情清空 */ })
    return () => { cancelled = true }
  }, [view, activeSeriesId, detail?.id])

  // ---------- 播放（交给全局播放器页）----------
  /**
   * 开发期调试钩子（**仅 dev 构建**）：把面板内的 `openSeries` 挂到 `window.__origPanel`。
   *
   * 验收探针必须打开**自己刚播种的**那部剧集，而系列墙分页且非创建序（实测 126 部只渲染
   * 96 张卡片，新播种的系列不在首屏）⇒ 点卡片无法稳定命中。这里暴露的是卡片点击所执行的
   * **同一个函数**（含 detail 加载、聚焦集、落点上报），不是旁路状态。
   * 生产构建 `import.meta.env.DEV === false`，整段被 tree-shake（与 `__origStore` 同约定）。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__origPanel = { openSeries }
  }, [openSeries])

  /**
   * 跨域直达某剧集（`series:<id>`）必须**真的加载详情**。
   *
   * 文件域 → 剧集域切换时本面板会被重新挂载（FilesPanel / SeriesPanel 各持一个实例），
   * 新实例 `view` 默认 `'series'`、`detail` 为 `null`；上面那个 mode effect 只 `setView('seriesDetail')`
   * 不拉数据 ⇒ 渲染分支 `view === 'seriesDetail' && detail` 不成立，用户看到的是系列墙空态
   * 「没有匹配的内容」。本 effect 在「mode 指向某剧集但 detail 不是它」时补一次
   * `openSeries`（与卡片点击同一个函数），detail 到达后 effect 自然收敛，不会循环。
   */
  useEffect(() => {
    if (!mode || !isSeriesMode(mode)) return
    const sid = seriesIdOf(mode)
    if (sid === null || detail?.id === sid) return
    void openSeries(sid)
  }, [mode, detail?.id, openSeries])

  /** 内容条目 → 播放项；带 seriesId 的条目会让播放器挂出分集列表 */
  const toViewerItems = (list: MediaItem[]): ViewerItem[] => list.map(toViewerItem)

  /**
   * 分集 → 内容条目：剧集详情页入口与网格入口共用同一映射。
   *
   * 标题与介绍**直接取分集字段**：后端已把分集的 `title`/`description` 收敛为
   * 「它指向条目的那一份」（分集只表示位置）。这里不再做 `ep.title || ep.itemTitle`
   * 之类的兜底链 —— 那正是「同一个视频两个名字、介绍一边有一边空」的来源。
   */
  // BUG-1394 R-A：播放序列的条目映射与详情页选集器共用同一个「分集槽位」真源。
  // 先按 (season, episode_no) 聚合同号多 part 行，只取每集主条目（正片 main 优先），
  // 再透传 contentType —— 这样附带内容（pt/pv/...）不可能被 playableEpisodes 当 main 播放
  // （E3X2 根因），同号多 part 也不会在播放序列里出现两次。
  const episodesToItems = (d: MediaSeriesDetail): MediaItem[] =>
    aggregateEpisodeSlots(d.episodes).map((slot) => {
      const e = slot.primary
      return {
        id: e.itemId,
        // BUG-1394 R-A：透传主条目的内容类型，让 playableEpisodes 按真值过滤附带内容。
        contentType: e.contentType ?? 'main',
        // BUG-254：透传真实来源与定位符，使无字节分集的「重新缓存」能定位到正确来源
        // （此前一律填 'local' / itemId，导致重缓存走错适配器）。
        source: e.source ?? 'local',
        ref: e.ref ?? String(e.itemId),
        // 原始文件名（photo--123_456）不是标题：留空交给展示层给可读占位。
        title: isRawFileName(e.title) ? '' : (e.title ?? ''),
        description: e.description ?? null,
        // **不**兜底成 'video'：后端对每条内容必下发 kind，兜底成视频会把图片静默当视频播
        // （正是「加入剧集后图片全被当视频」的成因之一）。未知类型归入 'file'，
        // 由播放器显示「不支持预览」——让异常可见，而不是伪装成可播内容。
        kind: (e.kind ?? 'file') as MediaKind,
        poster: e.poster,
        duration: e.duration,
        // BUG-254：无落盘路径；字节态由后端 probe 真值驱动，转成 bytesPresence
        // 供 `hasMediaBytes` 统一判定（与条目视图同源）。
        filePath: null,
        bytesPresence: e.hasBytes ? 'present' : e.hasBytes === false ? 'absent' : null,
        addedAt: 0,
        tags: [],
        seriesId: d.id,
        seriesTitle: d.title,
      }
    })

  /**
   * 打开一组条目。
   *
   * 关键：若选中项属于某个剧集，传入的列表必须扩成**整部剧集**。
   * 播放器右侧分集列表的点击是在这份列表内按 itemId 定位的，
   * 若只含一条，那些点击会全部落空（表现为「点了没反应」）。
   *
   * 注意这里传的是**全量**（图片 + 视频都含）：
   * 「播放序列只含同类内容」由 `MediaViewer` 按 kind 派生分组实现 ——
   * 点视频 → 组内只有视频（连着播）；点图片 → 组内只有图片（连着翻）。
   * **不要在这一层过滤**，否则侧栏会缺项，用户也无法从图片切回视频。
   */
  // `useCallback`：卡片 `memo` 化的前提（BUG-026）。依赖项只有 `openViewer`
  // —— 其余（`toViewerItems` / `episodesToItems` / `loadSeriesDetail`）都是纯函数或模块级导入。
  const playItems = useCallback(
    async (list: MediaItem[], index: number, title?: string) => {
      if (list.length === 0) return
      const picked = list[index]
      const sid = picked?.seriesId
      if (sid) {
        try {
          // 与剧集详情共用同一份缓存：这里刚看过的那部剧集不该再拉一次
          const d = await loadSeriesDetail(sid)
          /*
           * BUG-540：**播放序列只装可播项**。
           *
           * 「剧集结构」与「可播序列」是两个概念：结构 = 全部分集（含无字节、含图片），
           * 详情页选集器要用它显示缺口；可播序列 = 有字节能播的那部分，播放器只该拿这个。
           * 旧实现把 `episodesToItems(d)`（全量）直接喂给播放器 ⇒ 入库 10 条、播放页出现 23 条
           * （= 该剧总分集数），多出来的每一条点下去都播不出来。
           *
           * 过滤**只发生在这一步**（进播放器），`episodesToItems` 本身仍返回全量，
           * 详情页的缺口显示不受影响。
           */
          // BUG-1356：附带内容桶没有选择功能，不能因为有字节就进播放列表。
          const playable = playableEpisodes(episodesToItems(d))
          const start = playable.findIndex((x) => x.id === picked.id)
          if (start < 0) {
            // 被点的那条本身没有字节：如实说，**不静默播别的集**。
            setError(t('media.playNoBytes'))
            return
          }
          openViewer({ items: toViewerItems(playable), index: start, title: d.title })
          return
        } catch {
          // 拉剧集失败不阻断播放：退回原列表
        }
      }
      openViewer({ items: toViewerItems(list), index, title })
    },
    [openViewer, setError, t],
  )

  /** 卡片入口：按 item 定位序号（稳定引用，卡片 `memo` 才不会白做）。 */
  const openItem = useCallback(
    (item: MediaItem) => {
      /*
       * 受管成品（file fact）不进应用内播放器：它没有 `media_item` 行，
       * 播放器的一切坐标（条目 id / 媒体 URL）都不存在。双击 = 交给系统默认
       * 程序打开（视频/图片/音频/zip 一视同仁，出口判据 7 的「可打开」）。
       * web 调试模式无该通道，如实报错（同「打开目录」的立场）。
       */
      const fact = (item as MediaItem & { fileFact?: FileFact }).fileFact
      if (fact) {
        // BUG-1389：0 字节成品不得打开 —— 直出原因，不静默失败（style.md §4.2）。
        if (fact.size <= 0) {
          setError(t('media.itemDetail.bytesMissing'))
          return
        }
        void (async () => {
          if (!('__TAURI_INTERNALS__' in window)) {
            setError(t('media.fileList.openWebUnsupported'))
            return
          }
          /* BUG-489：走唯一出口 `openPathInSystem`（壳侧 `open_path_trusted`）——
             原先裸调插件的 `openPath` 会被 ACL 空 scope 一律拒绝。 */
          await openPathInSystem(fact.path, {
            unsupported: t('media.fileList.openWebUnsupported'),
            failed: t('common.openPathFailed'),
            onError: setError,
          })
        })()
        return
      }
      const idx = items.findIndex((x) => x.id === item.id)
      void playItems(items, Math.max(0, idx), item.title)
    },
    [items, playItems, setError, t],
  )

  /**
   * BUG-305：「在 TG 中查看」—— 媒体库 → TG 面板的应用内跳转（`pendingMediaFocus`
   * 的正向对应）。
   *
   * 两步：①把来源坐标设进 store 正向焦点（TgPanel 消费它：选频道 + 定位消息 +
   * 高亮）；②经 nav 契约切到 tg 域（`onOpenTg` 是 MainLayout 的唯一跨域通道，
   * 域间零直接 import —— 组件自己 `setView('tg')` 是设计原则 4 明令禁止的）。
   *
   * 稳定引用（useCallback）：`MediaCard` / `SeriesDetail` 都 memo，每次渲染新函数
   * 会让它们的浅比较白做（AGENTS.md §5）。
   */
  const viewInTg = useCallback(
    (coords: { chatId: number; messageId: number }) => {
      setPendingTgFocus(coords)
      onOpenTg?.()
    },
    [setPendingTgFocus, onOpenTg],
  )
  /**
   * 详情/行内的「打开目录」（BUG-403）—— 与 `FileListView` 行内同一个通道
   * （`lib/reveal`），受管成品取 `fileFact.path`，媒体条目取 `absolutePath`。
   */
  const revealItem = useCallback(
    (item: MediaItem & { fileFact?: FileFact }) => {
      const p = item.fileFact?.path ?? item.absolutePath ?? item.filePath
      if (!p) {
        setError(t('media.fileList.noPath'))
        return
      }
      void revealItemPath(p, {
        onError: setError,
        unsupported: t('media.fileList.openDirWebUnsupported'),
        failed: `${t('media.fileList.openDir')}${t('media.fileList.failed')}`,
      })
    },
    [setError, t],
  )
  /** 逐条删除入口（稳定引用，同上）。 */
  const deleteItem = useCallback((item: MediaItem) => {
    // 受管成品（合成行）与媒体条目是两种删除语义：前者删**文件本体**
    // （daemon 受管根守卫内），后者删媒体行（字节联动见 doDeleteItems）。
    const fact = (item as MediaItem & { fileFact?: FileFact }).fileFact
    if (fact) {
      setConfirmDelete({ kind: 'files', paths: [fact.path] })
      return
    }
    setConfirmDelete({ kind: 'items', ids: [item.id] })
  }, [])

  /**
   * 消费「入库流水线 → 媒体库」的跳转焦点（`pendingMediaFocus` = tg ref）。
   *
   * BUG-539：落点由**媒体库**决定，而不是由流水线起播。
   * 用户点的是「**查看**」，动词决定了落点：
   *   - 条目属于剧集（video + seriesId）⇒ 打开**剧集详情**并聚焦该集（他要看「这批内容在库里的位置」）；
   *   - 不属于剧集 ⇒ **打开该条目自己的内容详情**（`ItemDetailDialog`，BUG-403 单击行的同一落地）。
   * 旧实现在 `useGoLibrary` 里先 `openViewer` 再切视图 —— 用户看到的是「点查看却进了播放页」。
   *
   * BUG-553 复报（2026-11-13 用户原话「应该跳转到媒体库->对应视频详情，而现在是跳转到媒体库」）：
   * 此前非剧集分支只 `setView('items')`，连条目都没定位 —— 用户面对的是一整个列表，
   * 找不到刚下载完的那一条。`ItemDetailDialog` 早已存在且接受裸 `MediaItem`
   * （`fileFact` 可选），所以焦点消费直接 `setDetailItem(item)` 即可落到「对应详情」，
   * 不起播、不改列表数据、不新增请求。剧集分支按 BUG-539 裁定保留不动。
   *
   * 播放仍然只能从「播放」入口发起（`openViewer`，BUG-490 唯一入口）。
   * 按 ref 现查而不是在当前页列表里找：列表受分页与筛选限制，**不在当前页不等于
   * 不在库里**；在列表里找不到的分支若一直挂着标记，会在用户翻页时突然弹一次。
   */
  /**
   * BUG-1296：跳转焦点的消费**不受面板实例生命周期约束**。
   *
   * 旧实现在 effect body 里同步 `setPendingMediaFocus(null)` —— 而它正是本 effect
   * 自己的依赖，state 一变就 cleanup，`alive` 被置 false，随后所有异步落点结果
   * 被丢弃：视图切到了媒体库（同步的 `onOpenMedia` 成功），剧集详情却永远不打开。
   * 十几个版本只改落点分支（`openSeries` / `setDetailItem`）因此全部无效。
   *
   * 更深的坑：面板因域切换重挂载、dev StrictMode 双挂载都会产生 cleanup。
   * 所以这里**不返回 cleanup、不做 alive 门控**——「去媒体库查看」是一次应用级
   * 意图，一旦发出就必须走完；实例换了由下面的详情真源 effect 兜底补齐。
   * 一次性由模块级 `consumedFocusToken` 保证，信号只在异步结束后清。
   */
  const openSeriesRef = useRef(openSeries)
  openSeriesRef.current = openSeries
  useEffect(() => {
    const ref = pendingMediaFocus
    if (!ref || consumedFocusToken === ref) return
    consumedFocusToken = ref
    void (async () => {
      try {
        const id = await findMediaItemIdByRef('tg', ref)
        if (id == null) return
        const item = await getMediaItem(id)
        // 非 video 一律不挂剧集：媒体库硬规则，图片/音频/文档永远不进剧集
        // （与 `toViewerItem` 同一口径，勿只改一处）。
        if (item.kind === 'video' && item.seriesId) {
          await openSeriesRef.current(item.seriesId, item.id)
          return
        }
        // BUG-456：已入库但 seriesId 空（TG 落字节未补归档）的剧集内容，
        // 按剧集标题唯一命中兜底到剧集详情并聚焦该集；不唯一则不猜。
        if (!item.seriesId) {
          const sid = await resolveUnfiledSeriesId(item)
          if (sid != null) {
            await openSeriesRef.current(sid, item.id)
            return
          }
        }
        // BUG-553 复报：非剧集条目不能只切到列表页，必须落到该 ref 对应的内容详情。
        // 先切回内容列表作为背景，再开覆盖层；关闭详情后用户正好站在库里。
        setView('items')
        setDetailItem(item)
      } catch {
        /* 媒体库已在此处，查不到就停在库里，不弹错 */
      } finally {
        // 只有本轮仍是当前消费者时才清信号：后来点的另一个 ref 不能被旧轮清掉。
        if (consumedFocusToken === ref) {
          consumedFocusToken = null
          setPendingMediaFocus(null)
        }
      }
    })()
  }, [pendingMediaFocus, setPendingMediaFocus])

  /**
   * 单集播放入口（点某一集的 ▶ / 选集行）。
   *
   * 用户 2026-11-02 第 1 条把「连播整部」从这颗入口上拆走（改成多选播放
   * `playSelectedEpisodes`），所以这里不再有 `continuous` 参数：点一集 = 打开这一集。
   */
  const playEpisode = (index: number) => {
    if (!detail) return
    void playItems(episodesToItems(detail), Math.max(0, index), detail.title)
  }

  /**
   * 多选播放（用户 2026-11-02 第 1 条：「播放时播放选中集，其余逻辑不变」）。
   *
   * 与 `playEpisode` 的唯一区别：这里传进来的 `itemIds` **就是播放序列**，
   * 不再经 `playItems` 扩容成整部剧集。其余全部走同一条通路：
   * `openViewer` + `continuous`（合并连播时间轴）+ `seriesId` 留在条目上
   * （播放器右侧分集列表照常出现，未选中的集按 `isSelectable` 置灰不可点）。
   *
   * 无字节的选中项在这里被剔除（BUG-540 同一条纪律：进播放器的序列只装可播项）。
   * 全被剔除 ⇒ 如实报「没有字节」，不静默播别的集。
   */
  const playSelectedEpisodes = (itemIds: number[]) => {
    if (!detail || itemIds.length === 0) return
    const wanted = new Set(itemIds)
    // 顺序 = 剧集顺序（`episodesToItems` 已按槽位排好），不是用户点击顺序
    const playable = playableEpisodes(episodesToItems(detail))
      .filter((x) => wanted.has(x.id))
    if (playable.length === 0) {
      setError(t('media.playNoBytes'))
      return
    }
    openViewer({
      items: toViewerItems(playable),
      index: 0,
      title: detail.title,
      continuous: true,
    })
  }

  /** BUG-415：拆分对话框逐源预览入口 —— 按来源 itemId 直接打开应用内查看器。 */
  const previewSourceItem = useCallback(
    (itemId: number) => {
      void (async () => {
        try {
          const item = await getMediaItem(itemId)
          openViewer({ items: [toViewerItem(item)], index: 0, title: item.title })
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e))
        }
      })()
    },
    [openViewer, setError, t],
  )

  /**
   * 重新缓存（BUG-080）：条目被清掉字节后**原路取回**。
   *
   * 只有 TG 来源有「原路」——`ref` 里的 `chat:msg` 就是下载地址。本地导入的文件
   * 丢了就是丢了，给一个必然失败的入口不如如实标「文件已丢失」。
   */
  const recacheItem = useCallback(
    async (item: MediaItem) => {
      // BUG-261：可缓存 = 适配器支持重取 **且 ref 非空**（引擎对 ref 缺失/为空的
      // tg 条目同样判不可缓存）。此前只看 source —— `tg` 但 ref 缺失的条目会给出
      // 一个点了必然失败的入口；且早退是静默的，必须解释原因。
      if (!canRecacheFromSource(item.source) || !item.ref) {
        setError(t('media.recacheNoRoute', { source: t(sourceLabelKey(item.source)) }))
        return
      }
      // 来源后端没起（如 TG 未启动）：先尝试拉起，拉不起就**如实告知并停手**，
      // 绝不静默失败——「点了没反应」比「点了告诉我为什么」糟得多。
      if (sourceAlive[item.source] === false) {
        try {
          await ensureSourceBackend(item.source)
          setSourceAlive((prev) => ({ ...prev, [item.source]: true }))
        } catch {
          setError(t('media.recacheUnavailable', { source: t(sourceLabelKey(item.source)) }))
          return
        }
      }
      try {
        await recacheFromSource(item.ref, item.source)
        // 重缓存会改变 `stats.totalSize`，但**完成是异步的**（这里只入队，前端没有
        // 完成回调）。作废 stats 是尽力而为：让下一次读重取，而不是把入队前那一份
        // 无限期留在缓存里（BUG-239 失效纪律）。
        invalidateCache(cacheKey.libraryStats())
        // 条目列表同样必须作废（BUG-138）：`MediaItem.bytesPresence` / `size` /
        // `filePath` 都随字节到位而变，卡片的判据是 `hasMediaBytes(item)` ——
        // 不失效则缓存里那份「无字节」会一直显示「重新缓存」按钮，字节已到位却仍像丢了。
        invalidateCache(cacheKey.mediaListPrefix())
        setError(t('media.recacheQueued'))
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    },
    [setError, sourceAlive, t],
  )

  /** 重新缓存入口被阻断的原因（无可取回地址 / 来源后端不可用）；未阻断返回 null */
  const recacheBlockedReason = useCallback(
    (source: string, ref?: string | null): string | null => {
      if (!canRecacheFromSource(source)) return null
      // BUG-261：来源支持重取但 ref 缺失/为空 —— 缓存引擎没有坐标，入口必须
      // 置灰并说明原因（禁用态解释原因，不得静默；判据 4）。
      if (!ref || !ref.trim()) {
        return t('media.recacheNoRoute', { source: t(sourceLabelKey(source)) })
      }
      return sourceAlive[source] === false
        ? t('media.recacheUnavailable', { source: t(sourceLabelKey(source)) })
        : null
    },
    [sourceAlive, t],
  )

  /** 用户主动重连来源后端（TG 未启动时给一条明路，而不是死按钮） */
  const reconnectSources = useCallback(async () => {
    // `true` = 强制失效存活态缓存再探：用户点「重连」就是要拿**实时**结果，
    // 命中旧缓存会把这次点击顶回去（表现为「点了没反应」）。
    const next = await probeRecacheBackends(true)
    setSourceAlive(next)
  }, [])

  /** 当前不可用的「可重缓存来源」——只影响重新缓存，不影响浏览/管理 */
  const downSources = useMemo(
    () => Object.keys(sourceAlive).filter((s) => sourceAlive[s] === false),
    [sourceAlive],
  )
  const hasDownSource = downSources.length > 0
  const downSourceLabels = downSources.map((s) => t(sourceLabelKey(s))).join('、')

  // BUG-942：来源服务（TG）离线提示从内联横幅迁到右下角通知中心（带重连操作）。
  // 不进入任何布局流，避免影响视图样式；唯一渲染点即通知中心铃铛 + 右下角 toast。
  useEffect(() => {
    const store = useStore.getState()
    if (!backendDown && hasDownSource) {
      store.pushNotification({
        id: 'tg-offline',
        kind: 'warn',
        message: t('media.sourceOfflineHint', { sources: downSourceLabels }),
        actions: [
          {
            label: t('media.reconnectSource'),
            testid: 'tg-reconnect',
            onClick: () => void reconnectSources(),
          },
        ],
        ttl: 8000,
      })
    } else {
      store.dismissNotification('tg-offline')
    }
  }, [backendDown, hasDownSource, downSourceLabels, t, reconnectSources])

  // ---------- 选择 ----------
  // `useCallback`：卡片已 `memo` 化（BUG-026），回调每次渲染换新引用会让 memo 全落空。
  const toggleSelect = useCallback((id: number, _shiftKey: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])
  const clearSelection = () => setSelected(new Set())

  // ---- 剧集墙多选（BUG-186，独立于 items 的 `selected`）----
  /** 切换某条剧集的选中态（选择框 / Ctrl+Cmd 点击卡片都走这里）。 */
  const toggleSeriesSelect = useCallback((id: number) => {
    setSelectedSeries((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])
  const clearSeriesSelection = useCallback(() => setSelectedSeries(new Set()), [])
  /**
   * 选中的剧集**对象**，按**点击顺序**（Set 插入序）排列，并**丢弃已不在列表里的 id**
   * （剧集被删/被标签筛掉时不残留幽灵项）。
   *
   * 顺序 = 点击顺序，仅用于展示；合并方向由对话框里用户**显式**选的「保留哪一条」决定，
   * **不**由这个顺序决定（BUG-186 的核心判据）。
   */
  const selectedSeriesList = useMemo(() => {
    const byId = new Map(series.map((s) => [s.id, s]))
    return [...selectedSeries]
      .map((id) => byId.get(id))
      .filter((s): s is MediaSeries => Boolean(s))
  }, [series, selectedSeries])
  /** 剧集墙「可合并」条件：选中 **≥2** 条（N 条 = 保留其一，其余并入）。 */
  const seriesMultiReady = selectedSeriesList.length >= 2
  /**
   * 剧集墙动作条可见条件（BUG-214）：选中 **≥1** 条即出现。
   *
   * 与 `seriesMultiReady` 分开是因为两者语义不同：合并需要 ≥2（一条没法合并），
   * 而删除 / 打标 / 导出对 1 条同样成立 —— 旧实现拿「可合并」当动作条开关，
   * 于是选中 1 条时连删除都点不到（用户复报原话：「批量不应该只有合并，删除，
   * 等等其他基础功能也必须支持」）。合并按钮在 <2 时 disabled 并给出原因。
   */
  const seriesBulkReady = selectedSeriesList.length > 0
  // BUG-1405：把最新外层选择转发给上下文动作条注册表；未选任何剧集时提示、不打开弹窗。
  studioUploadTargetRef.current = selectedSeriesList
  openStudioUploadRef.current = () => {
    if (studioUploadTargetRef.current.length === 0) {
      setError(t('media.studioUpload.selectSeriesFirst'))
      return
    }
    setStudioUploadSeries(studioUploadTargetRef.current)
  }
  /** 离开剧集墙视图时清空剧集选择（与 items 的 scope 重置同一意图）。 */
  useEffect(() => {
    if (view !== 'series') setSelectedSeries((prev) => (prev.size > 0 ? new Set() : prev))
  }, [view])

  /**
   * 选择集的**作用域身份**（BUG-155）。
   *
   * `selected` 装的是 item id，而列表随「视图 / 类型页 / 标签 / 搜索」整组换掉：
   * 在「全部内容」勾了 9 条 → 切到剧集墙，工具栏仍显示「已选 9 项 / 加入剧集 / 移除」，
   * 但这 9 条在新视图里**一个都看不见**（用户原话：「全选本页 … 依然是全局过滤」）。
   * 打开剧集详情同理 —— 详情页展示的是分集，不是条目选择集。
   *
   * 修法：作用域一变就清空。用「重算身份」而不是手写 `useEffect` 监听 `view`——
   * 后者要额外枚举 tabs/标签/搜索，漏一处就漏一处；这里任一维度变化都会重算。
   * 在渲染期 setState 是 React 官方的「按 prop 变化调整 state」写法，会在本次渲染
   * 落地前重渲染，不会有「先画一帧旧选择态」的闪烁。
   */
  const selectScope = `${view}|${tab}|${activeTagId ?? ''}|${search.trim()}|${fileCat ?? ''}`
  const [selectionScope, setSelectionScope] = useState(selectScope)
  if (selectionScope !== selectScope) {
    setSelectionScope(selectScope)
    if (selected.size > 0) setSelected(new Set())
  }

  // ---------- 操作 ----------
  const onPosterReady = useCallback(
    (patch: { id: number; poster: string; duration?: number }) => {
      // 静默回写：失败不影响展示（内存里已有封面）
      void patchMediaItem(patch.id, {
        poster: patch.poster,
        duration: patch.duration,
      }).catch(() => undefined)
      // 抽帧结果已落库，但**缓存里那份仍是 `poster: null`**（BUG-138）。不失效的话，
      // 下次进 items 视图命中缓存 → 卡片按 `poster` 为空重新抽帧（视频逐条解码）
      // 并再次 PATCH，每次进出都重做一遍。失效后最多多一次列表请求，
      // 而封面已入库 ⇒ 那一次请求回来的数据自带 poster，不再重复生成。
      // （收敛性：封面入库后不再产生写操作，缓存从此稳定命中。）
      invalidateCache(cacheKey.mediaListPrefix())
      setItems((prev) =>
        prev.map((i) =>
          i.id === patch.id
            ? { ...i, poster: patch.poster, duration: patch.duration ?? i.duration }
            : i,
        ),
      )
    },
    [],
  )

  const refreshAll = async () => {
    // **先失效、再重取**：写操作之后必须作废读缓存，否则会看着「刚改完的标题又变
    // 回去了」（缓存里存的是改动前那一份，且它不会自己过期）。顺序不能反 ——
    // 原来的 `await loadMeta()` 在 `invalidateCache()` **之前**，stats/tags 一旦
    // 也走缓存，就会读到改动前那一份（BUG-239 失效纪律）。
    //
    // 不传 prefix = **全清**，故新增的条目列表键（`cacheKey.mediaList`，BUG-138）
    // 自动被覆盖 —— 这里的删除 / 导入 / 编辑 / 批量打标 / 加入剧集 / 合并都走它。
    // 上面那些按前缀精细失效的点，是**不经过 `refreshAll`** 的旁路（改标签、
    // 重缓存、移出分集、封面回写），它们各自负责清自己的键。
    invalidateCache()
    if (!fileDomain) await loadMeta()
    if (view === 'items' && !fileDomain) await loadItems()
    else if (view === 'series') await loadSeries()
    else if (view === 'seriesDetail' && activeSeriesId) await openSeries(activeSeriesId)
  }

  /**
   * 删除指定条目 —— 单条与批量的**唯一执行路径**。
   *
   * 单条删除曾经不存在：只能「勾选一条 → 再去工具栏点移除」，选择态成了前置仪式。
   * 现在目标集由调用方给出（卡片传 `[id]`，工具栏传所选集合），执行链完全一致。
   *
   * **混合目标集分派**（M2-T00a）：cat-all 的选中集可能同时含媒体条目（正 id）
   * 与受管成品（负合成 id，行上带 `fileFact` 标记）——两者删除语义不同
   * （删媒体行 vs 删文件本体），执行前先拆集，再各自走自己的端点。
   */
  const doDeleteItems = async (ids: number[]) => {
    if (ids.length === 0) return
    const factPaths: string[] = []
    const mediaIds: number[] = []
    for (const id of ids) {
      const row = catAllRows.find((r) => r.id === id)
      const fact = (row as (MediaItem & { fileFact?: FileFact }) | undefined)?.fileFact
      if (fact) factPaths.push(fact.path)
      else mediaIds.push(id)
    }
    try {
      for (const p of factPaths) await deleteFile(p)
      for (const id of mediaIds) await deleteMediaItem(id)
      if (factPaths.length > 0) await loadDownloadFiles()
      clearSelection()
      await refreshAll()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 删除受管成品（文件本体）—— 单条入口（行内删除键）的执行路径。
   * daemon 侧守卫：路径必须落在受管根内（否则 403），必须是普通文件（否则 404）。
   */
  const doDeleteFiles = async (paths: string[]) => {
    if (paths.length === 0) return
    // BUG-1389：逐条删除，部分失败也要清选择并刷新列表（否则已删项仍挂在屏上）。
    let firstErr: string | null = null
    for (const p of paths) {
      try {
        await deleteFile(p)
      } catch (e) {
        if (firstErr === null) firstErr = e instanceof Error ? e.message : String(e)
      }
    }
    clearSelection()
    await loadDownloadFiles()
    if (firstErr !== null) setError(firstErr)
  }

  /**
   * 删除指定剧集 —— 单条与批量的**唯一执行路径**（BUG-214）。
   *
   * 与 `doDeleteItems` 同一模式：单条不再是「大小为 1 的另一种流程」，
   * 只是同一路径的一种目标集来源（这里是 `[id]`）。剧集域端点当前是**单数**的，
   * 故循环调用；批量端点若日后落地，只改这一处。
   */
  const doDeleteSeriesMany = async (ids: number[], deleteSource = false) => {
    if (ids.length === 0) return
    try {
      for (const id of ids) await deleteSeries(id, { deleteSource })
      // 选中的源已被删除，留着就是幽灵项（计数会多算）。
      clearSeriesSelection()
      setView('series')
      setDetail(null)
      setActiveSeriesId(null)
        appliedMode.current = 'lib-series'
        onModeChange?.('lib-series')
      await refreshAll()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  // ---------- 渲染 ----------
  const clearFilters = useCallback(() => {
    setActiveTagId(null)
    // BUG-400：搜索 state 在 store（标题栏叶子订阅 input、面板订阅 committed），
    // 清筛选必须走 store.clear() —— 两端一起空，不能只清一半。
    useFilesSearch.getState().clear()
    // 内容类型筛选（media-content-type-select）同样属「筛选态」真源，漏清会让
    // 「清除筛选」按了却仍按类型卡着（用户复报：筛选后无法清除筛选）。
    setContentType('')
    // BUG-1085：水印判定与内容类型同属筛选态，漏清会让「清除筛选」名不副实。
    setWatermarkVerdict('')
    // BUG-905：收藏过滤的真源在**导航落点**（`lib-favorites`）。在「收藏」TAB 上
    // 清筛选 = 回全量墙 ⇒ 必须上报 mode（本地 setFavOnly(false) 会让侧栏「收藏」
    // 仍点亮而墙已全量，两处各说各话）。
    if (favOnly) {
      appliedMode.current = 'lib-series'
      onModeChange?.('lib-series')
    }
    setFavOnly(false)
  }, [favOnly, onModeChange, setContentType, setWatermarkVerdict])

  /**
   * BUG-1028：把当前筛选推给标题栏输入框（`FilesGlobalSearch` 渲染成 chips），
   * 并把「移除某一枚」「清空全部」两个动作委托回去。
   *
   * 为什么要有这一段：筛选态真源在本面板（`activeTagId` / `contentType` / `favOnly`），
   * 输入框远在 `ContextBar` 子树里、只订阅 `committed` —— 于是「点了标签、列表被筛了、
   * 输入框毫无体现」，且没有 X 可点（X 的可见条件只看搜索词），最后长出一颗独立的
   * 「清除筛选」按钮代偿。这里让筛选**可见**，清除入口就能收回输入框自己的 X。
   */
  useEffect(() => {
    // BUG-1392：chips 投影的唯一写入出口在本 effect（FilesGlobalSearch 卸载只清 own
    // input/committed，不碰 chips）。依赖含 view：下钻详情时搜索框卸载、这里推空并撤回调，
    // 返回 series 时按真源 activeTagId 重推回 chips，杜绝「标签丢失但内容锁死」。
    if (view === 'seriesDetail') {
      useFilesSearch.getState().setChips([], null)
      return
    }
    const chips: FilterChip[] = []
    if (activeTagId != null) {
      const name = tags.find((x) => x.id === activeTagId)?.name
      // BUG-1334：标签即名称本身，用户裁定去掉 `#` 前缀（定位符不是内容）。
      chips.push({ key: 'tag', label: String(name ?? activeTagId) })
    }
    if (contentType) chips.push({ key: 'type', label: contentTypeLabel(contentType, contentTypes) })
    if (watermarkVerdict !== '') {
      chips.push({ key: 'watermark', label: t(watermarkVerdictLabelKey(watermarkVerdict)) })
    }
    if (favOnly) chips.push({ key: 'favorites', label: t('media.series.favoritesFilter') })
    useFilesSearch.getState().setChips(chips, {
      removeChip: (key) => {
        if (key === 'tag') {
          setActiveTagId(null)
        } else if (key === 'type') {
          setContentType('')
        } else if (key === 'watermark') {
          setWatermarkVerdict('')
        } else if (key === 'favorites') {
          // 与 clearFilters 同一口径：收藏的真源在导航落点（BUG-905），不能只本地翻布尔。
          appliedMode.current = 'lib-series'
          onModeChange?.('lib-series')
          setFavOnly(false)
        }
      },
      clearAllFilters: clearFilters,
    })
    // 卸载（切域/切视图）时把 chips 与回调一起撤掉，标题栏不会显示上一个视图的筛选。
    return () => useFilesSearch.getState().setChips([], null)
  }, [activeTagId, contentType, watermarkVerdict, favOnly, tags, t, clearFilters, onModeChange, contentTypes, view])

  // BUG-131：`activeTagId` 对 series 视图同样生效（`loadSeries` 消费它），故不加视图条件；
  // `search` 只在 items 视图真正参与过滤 ——
  // 否则 series 视图会呈现「已过滤」的假象（显示「清除筛选」却没有过滤发生）。
  /* BUG-728：搜索对**所有**列表视图生效（items 走后端 `?q=`，series 走本地过滤），
     故空态里的「清除过滤」判据不再限定 items。 */
  const filterActive =
    activeTagId !== null || search.trim() !== '' || favOnly || contentType !== '' || watermarkVerdict !== ''

  /**
   * 路径 → 稳定负 id（FNV-1a 取正后取负）。
   *
   * 受管成品没有 `media_item` 行，但选择态 / testid / 批量目标集全按数字 id 走；
   * 负值与媒体条目的正 id **不可能相撞**，且同路径恒定（重渲染不换 id，
   * 选中态不会莫名丢失）。
   */
  const factId = (path: string): number => {
    let h = 0x811c9dc5
    for (let i = 0; i < path.length; i++) {
      h ^= path.charCodeAt(i)
      h = Math.imul(h, 0x01000193)
    }
    return -(Math.abs(h) % 0x3fffffff) - 1
  }

  /**
   * cat-all 显示行 = **受管下载根成品**（BUG-334，2026-10-24 修复）。
   *
   * 2026-10-20 用户原话：「文件管理管理内容混乱，内部库流出，非管理文件被显示。」
   * 旧实现是「已登记媒体 ∪ 受管成品」并集（BUG-299 M2-T00a 的权宜），实测这份并集
   * **一个真实文件都没多带进来**，只把三类不该出现的东西带进了文件管理：
   *
   * | 分类 | 条数 | 该不该在文件管理 |
   * |---|---|---|
   * | `media_item.file_path` 落在引擎自用子目录（`.orighub/library`、`.blobs`、`library`） | 119 | 否 —— 内部库，用户原话「内部库流出」 |
   * | 路径在受管根**外**（如 `D:/test_videos/*`，本地导入） | 226 | 否 —— 非管理文件，用户原话「非管理文件被显示」 |
   * | 受管根内的普通路径 | 37 | 其中 26 个**已被 daemon `/api/files` 枚举**，11 个磁盘上已不存在 |
   *
   * 也就是说：媒体那一半与受管成品取交集后**净增 0 行**（26/26 已覆盖），
   * 剩下的全是噪声与幽灵行。文件管理因此只认 daemon 枚举的受管成品 ——
   * 内部库内容回它该在的地方（媒体库 / 剧集），非受管文件不占文件管理。
   *
   * 成品行带 `fileFact` 标记：打开走系统默认程序、删除删文件本体，
   * 见 `openItem` / `deleteItem` / `doDeleteItems`。
   */
  /**
   * 文件域分类行集：**只由受管成品（`/api/files`）派生**。
   */
  const catAllRows = useMemo<(MediaItem & { fileFact?: FileFact; kindLabel?: string })[]>(() => {
    // 剧集域不用成品行（它渲染剧集墙 / 剧集详情），原样返回媒体条目。
    if (!fileDomain) return items
    /*
     * BUG-386：同一列表的**过滤/排序口径必须一致** —— 搜索、标签、排序列都要作用于
     * 本列表的**全部行**，不能只有媒体侧（服务端 `q`/`tagId`/`sort`）生效，
     * 而前端合成的成品行各念各的经（旧实现：成品行不过标签、`sort=title|size`
     * 点了列头不生效 —— 列头箭头在撒谎，行集与筛选条件也对不上）。
     */
    const needle = search.trim().toLowerCase()
    /*
     * 标签筛选：成品行没有标签（`tags: []`），结构上不可能匹配任何标签 ⇒ 选中标签时
     * 整类让位（而不是无视筛选照常混入，那正是「筛选后行数 > total」的来源）。
     */
    /*
     * BUG-1389：文件域行集只由 `/api/files` 受管成品派生，不再把 `media_item`
     * 的水印判定/路径对齐带进来（M14/M16 域界限：文件管理零内容源标记）。
     * 每行的事实真源是 `fileFact`（含 origin），列表/详情的类型、来源、图标都从它读。
     */
    const facts = (activeTagId === null ? downloadFiles : [])
      .filter((f) => !needle || f.name.toLowerCase().includes(needle))
      /*
       * 域界限（用户裁定）：分类过滤走**成品自己的六值 kind**，与媒体库的
       * `MediaKind` 无关。`fileCat === null` = 父行「全部文件」。
       */
      .filter((f) => fileCat === null || f.kind === FILE_CAT_KIND[fileCat])
      /*
       * M14：**不再**按 `watermarkVerdict` 过滤文件域行。
       *
       * 旧实现按路径把 `/api/files` 行对齐 `media_item` 再筛三态，但归仓（BUG-1160）
       * 之后 `media_item.file_path` 是 `.blobs/<hash>`，而 `walk()` 跳过所有 `.`
       * 开头目录 ⇒ 对齐恒失败、`verdictOf()` 恒 0 ⇒ 筛选是空壳（详见本文件
       * `catAllRows` 上方与渲染处 M14 注释）。
       *
       * 更严重的是**跨视图污染**：`watermarkVerdict` 是全局 state，用户在网格视图
       * 选了「原厂·优质」再切到文件域，旧 filter 会让文件域整页 0 行 —— 用户看到
       * 「文件管理空了」，而磁盘文件一个没少。文件域的行集只由文件自己的事实决定。
       */
      .map((f): MediaItem & {
        fileFact: FileFact
        kindLabel: string
      } => ({
        id: factId(f.path),
        // `source` 保留下载成品类型值供既有 DOM 锚点（data-source）兼容；
        // 展示「来源」列一律读 `fileFact.origin`（managed/legacy），不再硬编码「下载」。
        source: 'download',
        ref: '',
        title: f.name,
        kind: f.kind === 'video' || f.kind === 'photo' || f.kind === 'audio' ? f.kind : 'file',
        filePath: f.path,
        absolutePath: f.path,
        // 0 字节也是事实：照常列出并带「缺字节」标记（BUG-132 同款诚实口径）。
        bytesPresence: f.size > 0 ? 'present' : 'missing',
        size: f.size,
        addedAt: f.modified_at,
        tags: [],
        kindLabel: `category.${f.category}`,
        fileFact: f,
      }))
    // 排序只动成品行（daemon 枚举本来就带 mtime）；媒体侧排序在别的 tab 上。
    // BUG-386：`title`/`size` 是列头可达的排序（FileListView 的 name/size 列），
    // 必须真的生效；`duration` 是媒体专有列（成品行没有时长）⇒ 落到名称序，
    // 不让「点了没反应」成为另一种口径分裂。
    switch (sort) {
      case 'oldest':
        return facts.sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0))
      case 'size':
        return facts.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
      case 'title':
      case 'duration':
        return facts.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''))
      case 'recent':
      default:
        return facts.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
    }
  }, [fileDomain, fileCat, items, downloadFiles, search, sort, activeTagId])

  /**
   * BUG-1085：批量标注写的是真正的 `media_item.id`，不是文件域行那个路径派生的负 id。
   * 没登记进媒体库的成品文件没有可写目标，按钮对它们禁用，绝不拿负 id 打 PATCH。
   */
  const selectedMediaItemIds = useMemo(() => {
    // 文件域批量条只保留文件本体动作（BUG-1389）；水印标注属媒体库域。
    if (fileDomain) return []
    return [...selected].filter((id) => id > 0)
  }, [selected, fileDomain])

  /* ── 侧栏树事实计数（M0-T01 / BUG-999 / 2026-11-14 域界限裁定）──────────
   *
   * 用户原话：「文件管理和媒体库没有任何关系，每一个模块的界限限制在自己，
   * 不要侵权了。」据此，两个域**各报各的键**，谁也不许拿另一域的统计冒充自己：
   *
   * | 上报方 | 键 | 真源 |
   * |---|---|---|
   * | 文件域 | `files` + `byCategory` 六类 | `/api/files` 受管成品（逐条 `kind` 分组） |
   * | 剧集域 | `series` + `favorites` + `tags` | 媒体库（剧集列表 + `LibraryStats`） |
   *
   * 旧实现两域都报全套：文件域的 `files` 填 `LibraryStats.items`（媒体条目 1194），
   * 而它自己的列表只渲染受管成品 53 条 —— 数字与列表天生对不上；三分类又共用
   * 一份 `kind='file'` 统计，只能靠「三条同数」自圆其说。这就是用户复报的
   * 「文档 压缩 其他 还是和整体不一样」的结构根因。
   *
   * 上报类型是 `Partial<SidebarCounts>`：宿主按键合并，另一个域已写入的键不清零。
   */
  const byCategory = useMemo<Record<string, number> | undefined>(() => {
    if (!fileDomain) return undefined
    // 六类全部预置 0：0 = 确认这一类在本域没有成品，是事实，不是「不知道」。
    const acc: Record<string, number> = { video: 0, music: 0, image: 0, doc: 0, archive: 0, other: 0 }
    for (const f of downloadFiles) {
      // 后端 `FileFact.kind` 与六分类同构；未知值归 `other`（宁可少一类，不许漏计
      // 导致「六类之和 ≠ 父行数字」—— 那正是本次要消灭的不一致）。
      const cat = KIND_TO_CAT[f.kind]
      if (cat) acc[cat] += 1
      else acc.other += 1
    }
    return acc
  }, [fileDomain, downloadFiles])

  const countsKey = fileDomain
    ? `file|${downloadFiles.length}|${byCategory ? Object.values(byCategory).join(',') : ''}`
    : `series|${seriesTotal}|${stats?.tags ?? ''}|${stats?.favorites ?? ''}`
  useEffect(() => {
    if (!onCounts) return
    if (fileDomain) {
      // 文件域只报文件自己的数：「全部文件」= 受管成品条数，六类 = 逐条 kind 分组。
      onCounts({ files: downloadFiles.length, byCategory })
      return
    }
    // 剧集域只报媒体库自己的数（收藏与 `?favorite=1` 同源，不另数一遍）。
    onCounts({
      series: seriesTotal,
      tags: stats?.tags ?? 0,
      favorites: stats?.favorites ?? 0,
    })
    // countsKey 是上面各真值的组合：变了的才推（eslint 需要显式依赖）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCounts, countsKey])

  /**
   * 页面提示串（BUG-403：单击看详情、勾选框选中 + 文件域范围说明）。
   * cat-all 的行数就是受管成品数 —— 不再拿服务端 `total`（媒体条目）冒充，
   * 那个数对「文件管理里有多少文件」这句话是**假的**（BUG-299 §F4 同源）。
   */
  useEffect(() => {
    const parts: string[] = []
    if (view === 'items' && tab === 'all' && catAllRows.length > 0) {
      parts.push(t('media.fileList.dblHint'))
      parts.push(t('media.fileList.managedScope', { n: catAllRows.length }))
    }
    if (view === 'items' && tab !== 'all') {
      const shown = items.length
      if (shown > 0 && total > shown) parts.push(t('media.showing', { n: shown, total }))
    }
    /*
     * BUG-299（M2 可确定部分）：无字节条目在文件域**不占行**（BUG-304 / D18 只列成品；
     * BUG-334 又裁定非受管/内部库条目不得流入文件管理）—— 但它们的存在必须**可见**，
     * 否则「库里还有多少在线未落盘的内容」在文件域没有任何读数，用户只能看到成品数。
     * 读数取 stats 的两个既有口径之差（登记条数 − 实际落盘条数），不新增请求、不新增端点；
     * 老后端不下发 `on_disk_items` 时不出这一项（缺字段 ≠ 0）。
     */
    if (!fileDomain && view === 'items' && tab === 'all' && typeof stats?.onDiskItems === 'number') {
      const online = Math.max(0, (stats.items ?? 0) - stats.onDiskItems)
      if (online > 0) {
        parts.push(
          zh ? `另有 ${online} 项在线（无本地字节）` : `${online} more online (no local bytes)`,
        )
      }
    }
    useLibraryReadout.getState().setNote(parts.length > 0 ? parts.join(' · ') : null)
  }, [view, tab, items, total, catAllRows, stats, zh, t, fileDomain])

  useEffect(
    () => () => {
      useLibraryReadout.getState().setStats(null)
      useLibraryReadout.getState().setNote(null)
    },
    [],
  )

  /**
   * 「全选本页」的目标集 = **当前真正可见的行**（BUG-155 语义的直接延伸：
   * 选中的必须是看得见、可被操作的行）。
   *
   * cat-all（Explorer 列表视图）显示的是 `catAllRows`（**受管成品行**，BUG-334 裁定
   * 不再并集媒体条目），**不是** `items` —— 若照旧取 `items.map(id)`，全选会漏掉全部
   * 成品行（合成负 id），用户在列表里看到「只选了一半」。分类子视图
   * （视频/图片/音频…）与 catAllRows 无关，仍取 `items`。
   *
   * 声明必须在 `catAllRows` **之后**（TDZ）：它读的是那个 memo。
   */
  const visibleIds = useMemo(
    () => (view === 'items' && tab === 'all' ? catAllRows : items).map((i) => i.id),
    [view, tab, catAllRows, items],
  )

  /** BUG-1389：文件域选中条的动作集合 = 选中 ∩ 当前可见行（计数不得大于实际将删集合）。 */
  const fileSelectedRows = useMemo(
    () => (fileDomain ? catAllRows.filter((r) => selected.has(r.id)) : []),
    [fileDomain, catAllRows, selected],
  )

  /**
   * 删除确认的目标集：卡片逐条 = `[id]`，工具栏批量 = 当前勾选。
   *
   * 用**显式集合**而不是「每次都读 selected」，同一套确认状态机才能服务两种入口
   * （单条删除不再是「大小为 1 的批量」，而是同一路径的另一种目标集来源）。
   */
  const confirmTargetIds =
    confirmDelete?.kind === 'items' ? (confirmDelete.ids ?? [...selected]) : []
  /**
   * 目标集里**已归入剧集**的条数。
   *
   * 删掉剧集的最后一集会让剧集变成空壳 —— 这是用户看不见的隐性状态，
   * 必须在按下确认**之前**报出来，而不是删完才发现少了个剧集。
   */
  const confirmGroupedCount = items.filter(
    (i) => confirmTargetIds.includes(i.id) && i.seriesTitle,
  ).length

  /**
   * 剧集删除确认的目标集（BUG-214）：`ids`（批量/工具栏）与 `id`（详情卡逐条）**同一路径**。
   */
  const confirmSeriesIds = useMemo(
    () =>
      confirmDelete?.kind === 'series'
        ? (confirmDelete.ids ?? (confirmDelete.id !== undefined ? [confirmDelete.id] : []))
        : [],
    [confirmDelete],
  )

  /**
   * 删除确认里要列出的剧集清单（BUG-214）：**必须列出将删剧名与集数**。
   *
   * 剧名从「墙上的列表 / 当前选中集 / 详情」三处按 id 查 —— 详情卡逐条删除时
   * 该剧集可能已被标签筛掉而不在 `series` 里，只认一个来源就会渲染出光秃秃的 `#id`。
   * 三处都没有（数据早被删掉的极端情况）时如实退成 `#id`，不编造标题。
   */
  const confirmSeriesRows = useMemo(() => {
    const byId = new Map<number, { id: number; title: string; episodeCount: number }>()
    const put = (s: MediaSeries) => {
      if (!byId.has(s.id)) byId.set(s.id, { id: s.id, title: s.title, episodeCount: s.episodeCount })
    }
    for (const s of series) put(s)
    for (const s of selectedSeriesList) put(s)
    if (detail) put(detail)
    return confirmSeriesIds.map((id) => byId.get(id) ?? { id, title: `#${id}`, episodeCount: 0 })
  }, [confirmSeriesIds, series, selectedSeriesList, detail])

  // 空态必须区分「库真的空」（引导导入/缓存）与「筛选无结果」（引导清筛选）——
  // 把后者渲染成"文件管理里还没有内容 + 导入目录"会误导用户以为数据丢了。
  // 判据用**库级统计** stats.items，不能用列表响应的 total：
  // total 是筛选后总数（标签筛空时为 0），会让"无匹配"伪装成"库空"。
  const libraryEmpty = (stats?.items ?? 0) === 0

  /**
   * 空态文案（M0-T03·tasks.md 第 2 条，BUG-298 实施记录⑩）：
   * 规划包原文 = 「下载/缓存完成的内容会自动出现在这里」（D16 语义前置）。
   * 落地时按「宁可没有、也不编造」收敛为当前事实：TG 缓存与导入今天确实自动出现，
   * **HTTP 下载完成自动入库尚未接线**（BUG-299 / M2-T01，ingest 只有 TG 一条路径）
   * ⇒ 文案明确写出这条正在完善 + 给出「打开目录」的现实出路，不替未落地的能力背书。
   * （缺陷号只进注释与缺陷档，用户可见文案不带内部编号。）
   */

  /**
   * 左栏标签区（BUG-259）：当前是否「剧集侧」—— 决定标签计数取 `itemCount` 还是
   * `seriesCount`。左栏 chip 与下方展开控件的计数必须同源，故提到组件体只算一次。
   */

  /**
   * 后端不可达时的文案与判据（BUG-176）。
   *
   * 两条**必须同时成立**的事实，界面缺一条就会退化成「看起来像空库」：
   *  1. 「库内容暂不可读取」—— 明确说出**取不到**；
   *  2. 「并非没有内容」—— 明确否认「库是空的」。
   *
   * `hasLastKnown` = 本会话内上一次成功读取留下的数据。有 ⇒ 照常渲染内容 + 顶部
   * banner（旧数据 + 原因 + 重试）；无 ⇒ 只给一句**带否认**的占位，绝不画空列表。
   *
   * 无现成 i18n 键（locales 归主控）⇒ 沿用双语内联，待补 key：
   * `media.backendDown` / `media.backendDownLastKnown`（见交付报告）。
   */
  const hasLastKnown =
    stats !== null || items.length > 0 || series.length > 0 || detail !== null
  const backendDownText = zh
    ? '库内容暂不可读取（并非没有内容）'
    : 'Library contents are temporarily unreadable — this is not an empty library'
  const backendDownReason = backend.reason
    ? `${zh ? '原因' : 'Reason'}：${backend.reason}`
    : null

  /**
   * 占用/登记读数（BUG-400）已迁全局状态栏：面板只把原始数字写进
   * `libraryReadout` store（见上方 effect），格式化与 BUG-133 口径回退在
   * `shell/LibraryReadout.tsx` 叶子里做。此处不再保留展示态。
   */
  const emptyState = (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-10">
      {libraryEmpty ? (
        <>
          <p className="text-sm text-muted">{loading ? t('media.loading') : t('media.empty')}</p>
          {!loading && (
            <>
              {/* BUG-700 / BUG-690：主操作回到「导入目录」（受管目录概念已取消） */}
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  className="h-8 px-3 text-xs"
                  onClick={() => setImportOpen(true)}
                  data-testid="media-empty-dir-manage"
                >
                  {t('media.importDir')}
                </Button>
                {/* BUG-461：空态长说明不再常驻整屏，收进带圈 ? 按钮的短时气泡 */}
                <HintBubble text={t('media.emptyHint')} />
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-muted">{t('media.noMatch')}</p>
          {filterActive && (
            <Button
              size="sm"
              variant={TONE_VARIANT.secondary}
              className="h-8 px-3 text-xs"
              onClick={clearFilters}
              data-testid="media-no-match-clear-filter"
            >
              {t('media.clearFilter')}
            </Button>
          )}
        </>
      )}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 bg-surface/20">
      {/* ───────── 左栏导航 ───────── */}

      {/* ───────── 主区 ───────── */}
      {/* `relative` 是动作条（BUG-214）的定位锚：动作条 `absolute bottom-4` 相对**内容区**
          （不是视口），故不会被 .fixed 的祖先 transform/backdrop 影响定位。 */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/*
          M14（2026-12-02 用户复报「红框部分错误筛选仍然存在」）：文件域次工具栏**整行撤销**。
          红框 = 文件管理页顶部唯一控件「全部水印判定」，它是恒空壳，不是筛选器：
            · 真栈实测 media_item 2210 条，watermark_verdict 非零仅 3 条（全 =2），
              且这 3 条 file_path 全是 `<download_dir>/.blobs/<hash>`；
            · `/api/files` 的 `walk()` 跳过一切 `.` 开头目录（含 `.blobs`）⇒ 文件域
              永远枚举不到它们 ⇒ `verdictOf()` 对每一行恒返回 0。
            结果：「未标注」≡「全部」、「原厂·优质」恒 0 行、「第三方脏水印」恒 0 行
            （全库 0 条 verdict=1）。三个非默认选项里两个恒空、一个等于不过滤。
          三条既有规则同向否决它：域界限裁定（文件管理 ≠ 媒体库）、存在≠可用（BUG-327）、
          「只剩一个控件的整行是多余的栏」（BUG-467）⇒ 整行不渲染，不留空 header。
          水印判定筛选唯一合法落点是媒体库网格分类视图（`tab !== 'all'`，行集就是
          `media_item`，走服务端 `?watermarkVerdict=`，四选项真收敛）。
        */}
        {/*
          BUG-463：详情态工具条整行只有一个「← 返回」，与上下文栏面包屑重复且白占 ≈44px；
          返回已并入 SeriesDetail 左栏动作行（`series-back` testid 随迁，行为不变）。
          BUG-467：剧集墙态这条 header 零控件仍渲染出 ~17px 空白条 —— 同一判据
          （「只剩一个控件的整行是多余的栏」，零控件更不该存在）⇒ 仅在真的有控件时渲染。

          ★ M15（2026-12-02 用户第 5 次纠正）：「这是媒体库,内容源标记的功能.」
          归属被说清了 —— 内容源标记（原厂·优质 / 第三方脏水印）是**媒体库**的字段，
          不是文件域的。此前工具条条件写的是 `tab !== 'all'`，而媒体库默认落地页
          正是「全部」分类 ⇒ 用户进媒体库**永远看不到**这个筛选，于是判定「仍然错误」。
          现在条件改为 `!fileDomain`：媒体库**所有**分类（含「全部」）都出这条工具条；
          文件域仍然零工具条（那一处是恒空壳，见上方 M14 注释）。
        */}
        {view === 'items' && !fileDomain ? (
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle/60 px-3 py-2">
          {/* BUG-400（用户裁定 2026-10-23）：搜索框上移标题栏（FilesGlobalSearch），
              占用/登记读数下沉页脚状态栏 —— 本工具条不再承载它们。
              排序下拉只对**网格分类视图**（tab!=='all'）保留：媒体库「全部」是
              Explorer 列表，排序溶入列头（FileListView 列头点击）⇒ 不在这里出第二个
              排序入口（同一语义两个入口必漂移）。内容类型与内容源标记在两种形态下都出。 */}
          {tab !== 'all' ? (
            <NativeSelect
              testId="media-sort-select"
              value={sort}
              onChange={(v) => setSort(v as typeof sort)}
              options={[
                { value: 'recent', label: t('media.sortRecent') },
                { value: 'oldest', label: t('media.sortOldest') },
                { value: 'title', label: t('media.sortTitle') },
                { value: 'duration', label: t('media.sortDuration') },
                { value: 'size', label: t('media.sortSize') },
              ]}
            />
          ) : null}
          {/* ②c：内容类型筛选。首个 '' = 全部（不过滤）；与排序共用同一 NativeSelect，
              不另配尺寸/配色（组件样式统一铁律）。testid 供 S2 验收脚本驱动。 */}
          <NativeSelect
            testId="media-content-type-select"
            value={contentType}
            onChange={(v) => setContentType(v as ContentType | '')}
            ariaLabel={t('media.contentType.label')}
            options={[
              { value: '', label: t('media.contentType.all') },
              ...contentTypes.map((x) => ({ value: x.code, label: contentTypeLabel(x.code, contentTypes) })),
            ]}
          />
          {/* BUG-1085 / M14：水印判定四选项，唯一落点是本网格分类视图。
              尺寸与排序、内容类型共用 `NativeSelect` 默认刻度（`h-8` + `text-xs`=12px），
              不再逐个覆写 `h-7 text-[11px]` —— 11px 不在 `style.md` §3 的
              13/12/10 三档里，且 h-7 与工具栏输入框 h-8 同屏不齐（M14 px 对齐）。 */}
          <NativeSelect
            testId="media-watermark-verdict-select"
            value={String(watermarkVerdict)}
            onChange={(v) => setWatermarkVerdict(v === '' ? '' : (Number(v) as WatermarkVerdict))}
            ariaLabel={t('media.watermark.filterLabel')}
            options={watermarkVerdictOptions}
          />
          {/* BUG-1028：这里的独立「清除筛选」按钮已删除 —— 清除入口是标题栏输入框自己的 X，
              有筛选时它就出现（含「只有标签、没有搜索词」的情形）。同一语义两个入口必漂移。 */}
          {/* BUG-304 / D18：原「只看散片（未归入剧集）」勾选框删除 —— 「未归档」状态本身
              取消（视频=剧集 ⇒ 单集即单集剧集），该筛选永远只会返回空集。
              后端 `?unassigned=` 参数保留（BUG-138 缓存键判据仍在用），只是前端不再有入口。 */}

        </header>
        ) : null}

        {/* BUG-1089 复报：媒体库只保留首入一次性通知提醒；检测卡只在设置页，媒体库不渲染任何兼容性块。 */}

        {/*
          资料库后端**不可达**（BUG-176）：这是「取不到」，**不是**「没有内容」。
          有 last-known ⇒ 内容照常渲染 + 本 banner 直出原因（用户能判断库里仍有多少东西）；
          无 last-known ⇒ 下方占位（同样带「并非没有内容」的否认）。
          重试走 `probeLibrary(true)`（会请 daemon 重启库宿主进程），另有退避续轮。
        */}
        {backendDown && hasLastKnown ? (
          <div
            className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-600 dark:text-amber-400"
            data-testid="media-backend-down-banner"
          >
            <span className="min-w-0 flex-1 truncate" title={backend.reason ?? undefined}>
              {backendDownText}
              {backendDownReason ? ` · ${backendDownReason}` : ''}
            </span>
            {/* BUG-691: 唯一 testid —— 两份实现改名加语义后缀：顶部 banner 重试 */}
            <Button
              size="sm"
              variant={TONE_VARIANT.secondary}
              className="h-6 px-2 text-[11px]"
              disabled={libRetrying}
              onClick={() => void probeLibrary(true)}
              data-testid="media-backend-retry-banner"
            >
              {libRetrying ? t('media.connecting') : t('media.retryConnect')}
            </Button>
          </div>
        ) : null}

        {/*
          文件事实（daemon）读取失败（BUG-299）：同理不得把失败渲染成「没有成品」。
          只在 cat-all 且有原因时出现；行集保留 last-known。
        */}
        {view === 'items' && tab === 'all' && filesDown ? (
          <div
            className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-600 dark:text-amber-400"
            data-testid="media-files-down-banner"
          >
            <span className="min-w-0 flex-1 truncate" title={filesDown}>
              {zh ? '文件清单暂不可读取（并非没有文件）' : 'File list is temporarily unreadable — not an empty folder'}
              {` · ${zh ? '原因' : 'Reason'}：${filesDown}`}
            </span>
          </div>
        ) : null}

        {/* BUG-942：来源离线提示已迁至右下角通知中心（由下方 useEffect 推送 `tg-offline` 通知，
            带重连操作），不再内联为顶部横幅，避免影响任何视图的全局样式。 */}

        {/* 内容区 */}
        {/*
          BUG-176：`down` **且无 last-known** 时才占位 —— 而且必须说清「取不到 ≠ 没有」。
          旧实现无论有没有数据都整页替换成「媒体服务未运行」，用户就此失去「库里到底
          有没有内容」的全部线索（缺陷档原话：数据完全丢失、不清楚是没数据还是取错）。
        */}
        {backendDown && !hasLastKnown ? (
          <div
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-10"
            data-testid="media-service-down"
          >
            <p className="text-sm text-fg-strong">{backendDownText}</p>
            {backendDownReason ? (
              <p className="max-w-md truncate text-[11px] text-muted" title={backend.reason ?? undefined}>
                {backendDownReason}
              </p>
            ) : null}
            {/* BUG-691: 唯一 testid —— 两份实现改名加语义后缀：整页占位重试 */}
            <Button
              size="sm"
              variant={TONE_VARIANT.secondary}
              className="h-7 px-3 text-xs"
              disabled={libRetrying}
              onClick={() => void probeLibrary(true)}
              data-testid="media-backend-retry-placeholder"
            >
              {libRetrying ? t('media.connecting') : t('media.retryConnect')}
            </Button>
          </div>
        ) : view === 'seriesDetail' && detail ? (
          <SeriesDetail
            detail={detail}
            tags={tags}
            /* BUG-539：跨视图焦点（「去媒体库查看」命中剧集内的一条）⇒ 右栏停在这一集。 */
            initialFocusItemId={focusEpisodeItemId}
            onPlay={playEpisode}
            onPlaySelected={playSelectedEpisodes}
            onRemoveEpisode={async (ep) => {
              try {
                await deleteEpisode(ep.id)
                // 移除分集改变了剧集详情与剧集列表的集数 —— 必须先失效再重取。
                // 否则 `openSeries` / `loadMeta` 会命中改动前那一份（缓存不过期），
                // 被移除的分集仍然显示 —— 正是「删了还在」（BUG-239 失效纪律）。
                if (activeSeriesId) invalidateCache(cacheKey.seriesDetail(activeSeriesId))
                invalidateCache(cacheKey.seriesListPrefix())
                // 条目列表同样要清（BUG-138）：移出分集改变了该条目在列表里的
                // `seriesId` / `seriesTitle`（后端 ITEM_SELECT 按 episode 关联取），
                // 以及「仅未归集」筛选下的命中集合 —— 不清则卡片上的剧集归属与
                // 「未归集」计数停在移除前那一份。
                invalidateCache(cacheKey.mediaListPrefix())
                if (activeSeriesId) await openSeries(activeSeriesId)
                await loadMeta()
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e))
              }
            }}
            onDeleteSeries={() => setConfirmDelete({ kind: 'series', id: detail.id, scope: 'series' })}
            onMerge={() => setMergeOpen(true)}
            /* BUG-576：onBack prop 已删 —— 返回按钮迁页面标题行（ContextBar），动作体
               经 filesActions 注册表接线（见 backFromSeriesRef）。 */
            onChanged={() => void refreshAll()}
            onError={(m) => setError(m)}
            onCreateTag={async (name) => {
              try {
                const r = await createTag(name)
                await refreshTags()
                return r.id
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e))
                return null
              }
            }}
            /*
             * BUG-476e：详情卡不再有 `onExport` —— 卡片级导出入口已拆除。
             * 它打开的是与右上角库级导出同一个 `ExportPreviewDialog`，唯一差别
             * 是预勾当前剧（BUG-410 的修法）—— 伪差异不构成第二颗按钮（一语义一入口）。
             * 导出本剧 = 打开右上角导出 → 勾选这部剧（对话框候选恒为全库）。
             */
            onViewInTg={viewInTg}
            onPreviewSource={previewSourceItem}
            onGotoItem={(itemId) => {
              // BUG-191：按钮文案是「在媒体库中查看该内容」（`media.episode.gotoItem`），
              // 行为就必须是**查看** —— 原实现 `setEditing(...)` 打开的是 `ItemEditDialog`
              // 编辑面板，文案与行为两条真源分叉，用户点「查看」得到的是编辑界面。
              //
              // 编辑能力不因此丢失：分集另有 `episode-edit` / `episode-slot` 编辑入口
              // （见 BUG-171 索引行），「查看」与「编辑」不再挤在同一个按钮上。
              //
              // 这里不做「切视图 + 滚动定位到卡片」：条目可能不在当前筛选页里，强行滚动
              // 会落在错误的位置；直接打开查看器才是「查看该内容」的准确实现。
              void (async () => {
                try {
                  const item = await getMediaItem(itemId)
                  openViewer({ items: [toViewerItem(item)], index: 0, title: item.title })
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e))
                }
              })()
            }}
          />
        ) : view === 'series' ? (
          <div
            data-testid="series-wall-scroll"
            className="min-h-0 flex-1 overflow-y-auto p-3"
          >
            {/*
             * 剧集墙动作条**已移出这里**（BUG-214）：它原先挂在滚动容器内的普通流顶部，
             * 勾选视口外/下方的卡片后向上浏览时就随内容滚出视野，动作不可达。
             * 现在浮在内容区底部（见下方 `series-selection-bar`）。
             */}
            {/* BUG-905：原「收藏」筛选 chip（`series-fav-filter`）已删除 —— 用户裁定
                「收藏是TAB」：入口归侧栏「媒体库」下的「收藏」子项
                （`nav-child-lib-favorites`，落点 `lib-favorites`），过滤态由 mode
                effect 驱动。内容区不再有第二颗收藏开关（双入口/双真源必漂移）。 */}
            {wallSeries.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-20">
                {filterActive ? (
                  <>
                    <p className="text-sm text-muted">{t('media.noMatch')}</p>
                    <Button
                      size="sm"
                      variant={TONE_VARIANT.secondary}
                      className="h-8 px-3 text-xs"
                      onClick={clearFilters}
                      data-testid="media-empty-clear-filter"
                    >
                      {t('media.clearFilter')}
                    </Button>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-muted">{t('media.noSeries')}</p>
                    <Button size="sm" className="h-8 px-3 text-xs" onClick={() => setCreateOpen(true)}>
                      ＋ {t('media.newSeries')}
                    </Button>
                  </>
                )}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
                {wallSeries.map((s) => (
                  <SeriesCard
                    key={s.id}
                    series={s}
                    tags={tags}
                    selected={selectedSeries.has(s.id)}
                    onSelectToggle={toggleSeriesSelect}
                    onOpen={() => void openSeries(s.id)}
                    onDelete={() => setConfirmDelete({ kind: 'series', id: s.id })}
                    onCoverReady={(id, poster) => {
                      void patchSeries(id, { poster }).catch(() => undefined)
                      setSeries((prev) =>
                        prev.map((x) => (x.id === id ? { ...x, poster } : x)),
                      )
                    }}
                    onFavoriteChange={(id, favorite) => {
                      // BUG-1061：收藏 TAB 的过滤真源就是本数组（wallSeries 过滤
                      // `series[].favorite`）。卡片本地 state 翻转只改变星标外观，
                      // 不同步这里就会出现「星亮了、收藏页里找不到」。写库成功后
                      // 由 SeriesCard 上报，回填真源 + 作废列表缓存（重载后不回退）。
                      setSeries((prev) =>
                        prev.map((x) => (x.id === id ? { ...x, favorite } : x)),
                      )
                      invalidateCache(cacheKey.seriesListPrefix())
                      invalidateCache(cacheKey.libraryStats())
                    }}
                    onTagClick={setActiveTagId}
                  />
                ))}
              </div>
              </>
            )}
          </div>
        ) : view === 'items' && tab === 'all' && catAllRows.length > 0 ? (
          /*
           * 「全部文件」= 文件域父行（cat-all）→ **Explorer 列表**（BUG-299 出口判据）。
           *
           * 2026-10-15 用户裁定：「文件管理是列表，是 Explorer 显示，但绝对不可
           * 能是视频」。据此，文件域的默认呈现从「媒体海报墙」改为「行列表」：
           * 名称/类型/大小/日期/来源 + 行内动作。
           *
           * ⚠ 2026-10-23 用户裁定推翻旧例的「单击选中、双击打开」（BUG-403）：
           * 「文件管理点击内容应显示详情与可操作功能，而非选中」—— 单击行现在
           * 打开 `ItemDetailDialog`（信息 + 播放/打开目录/在 TG 中查看/编辑/删除），
           * 选中只走复选框，双击打开撤销。别按上面「Explorer 常识」改回去。
           *
           * 判据取 `tab === 'all'` 而不是 `view === 'items'`：分类子行（视频/图片/
           * 音频）仍是各自类型的浏览墙（MediaCard），只有「全部」这个**域级**父行
           * 用列表。
           *
           * 行集 = `catAllRows`（**受管成品**，BUG-334 裁定只认 daemon 枚举）——判据 7
           * 的「共通性」就在这一行：zip/exe/pdf 与媒体同列表、同动作。
           */
          <FileListView
            items={catAllRows}
            selected={selected}
            onSelectToggle={toggleSelect}
            // BUG-403：单击行 = 打开内容详情（不是选中）。选中只由复选框改。
            onOpenDetail={setDetailItem}
            // BUG-400：排序溶入列头（Explorer 语义），状态从本面板提升下发。
            sort={sort}
            onSortChange={setSort}
          />
        ) : items.length === 0 && (loading || backend.state === 'unknown') ? (
          /*
           * BUG-176：探活未回 / 首屏加载中**不得**落到「文件管理里还没有内容」——
           * 那是把「还不知道」渲染成「确认没有」。等结果，不猜。
           */
          <div
            className="flex min-h-0 flex-1 items-center justify-center p-10 text-sm text-muted"
            data-testid="media-loading"
          >
            {t('media.loading')}
          </div>
        ) : items.length === 0 ? (
          emptyState
        ) : view === 'items' && tab === 'all' ? (
          /*
           * BUG-386：cat-all 的行集**只有**受管成品（BUG-334 裁定：内部库与非受管文件
           * 不得流入文件管理）。旧实现在「有媒体条目、无受管成品」时落回海报墙网格 ——
           * 同一父行一会儿是文件列表、一会儿是内部库海报墙，行集口径当场分裂。
           * 这里如实给「受管目录下还没有文件」，并给出登记受管根的入口。
           */
          <div
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-10"
            data-testid="file-list-empty"
          >
            {/* BUG-386：筛选态下为空 ≠ 「受管目录下没文件」—— 两个事实必须分开说。 */}
            {filterActive ? (
              <>
                <p className="text-sm text-muted">{t('media.noMatch')}</p>
                <Button
                  size="sm"
                  variant={TONE_VARIANT.secondary}
                  className="h-8 px-3 text-xs"
                  onClick={clearFilters}
                >
                  {t('media.clearFilter')}
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-muted">
                  {zh ? '还没有文件' : 'No files yet'}
                </p>
                <Button size="sm" className="h-8 px-3 text-xs" onClick={() => setImportOpen(true)}>
                  {t('media.importDir')}
                </Button>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <div
                data-testid="media-grid"
                className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4"
              >
                {items.map((item) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    selected={selected.has(item.id)}
                    onSelectToggle={toggleSelect}
                    onOpen={openItem}
                    // 选择模式（任务 #9）：已有 ≥1 条选中时封面点击改切换选中，
                    // 禁入播放详情（用户裁定「不应该能点击进入播放详情页面」）。
                    selectionMode={selected.size > 0}
                    onEdit={setEditing}
                    // 逐条删除：目标集显式给 `[id]`，与工具栏批量走同一条确认路径
                    onDelete={deleteItem}
                    onPosterReady={onPosterReady}
                    // 无字节且来源支持原路取回时给「重新缓存」（BUG-080）
                    onRecache={recacheItem}
                    recacheBlockedReason={recacheBlockedReason(item.source, item.ref)}
                    // 视频=通用类（BUG-307 设计锁 2026-10-14）：items 网格不烤入 TG 跳转，
                    // TG 跳转只保留在剧集链路（SeriesDetail / 剧集墙派生），通用视频类将来
                    // 还会有十几个同类型插件，不能把 TG 当成视频的固有能力。
                    onTagClick={setActiveTagId}
                  />
                ))}
              </div>
            </div>
          </>
        )}

        {/*
         * 页面级读数与提示（BUG-400 用户裁定：占用/登记「应该在底栏显示状态」）：
         * 渲染点在**全局状态栏**（MainLayout `<footer>` 的 LibraryReadout 叶子，
         * 经 `libraryReadout` store 供数）—— 面板内不再造第二条底栏（双底栏正是
         * 用户批评的「多余的栏」）。口径语义原样保留（BUG-133，叶子组件注释）。
         */}

        {/*
         * 剧集墙批量动作条（BUG-214 / BUG-393 统一化）：选中 **≥1** 条即出现，浮在内容区
         * **底部居中** —— 与下载域、items 视图共用同一套 `SelectionBar` 标准组件
         * （`docs/standards/style.md` §选择条）。`fixed` 视口相对 ⇒ 三处落点一致
         * （BUG-393 S1b 实测：absolute 会因包含块不同产生 96px 偏移，旧实现正是
         * `absolute`，所以此前与下载域/items 看着不一样）。
         * 剧集专属动作（合并/打标/导出/删除/清空）仍经 children 传入组件。
         */}
        {view === 'series' && seriesBulkReady ? (
          <SelectionBar
            count={selectedSeriesList.length}
            countLabel={t('media.seriesSelectionCount', { n: selectedSeriesList.length })}
            testId="series-selection-bar"
            countTestId="series-selection-count"
          >
            {/* BUG-393：全选/全不选并入标准组件（与下载域、items 同形）。 */}
            <SelectAllButtons
              onSelectAll={() => setSelectedSeries(new Set(wallSeries.map((s) => s.id)))}
              onSelectNone={clearSeriesSelection}
              allLabel={t('media.selectAll')}
              noneLabel={t('media.selectNone')}
              allTestId="series-select-all"
              noneTestId="series-select-none"
            />
            <Button
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="series-merge-wall"
              disabled={!seriesMultiReady}
              title={seriesMultiReady ? undefined : t('media.series.bulkMergeDisabled')}
              onClick={() => setMergeMultiOpen(true)}
            >
              {t('media.seriesMergeOpen')}
            </Button>
            <Button
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="series-library-organize"
              disabled={!seriesMultiReady}
              title={seriesMultiReady ? undefined : t('media.organize.disabled')}
              onClick={() => setLibraryOrganizeOpen(true)}
            >
              {t('media.organize.action')}
            </Button>
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="series-bulk-tag"
              onClick={() => setBulkSeriesTagOpen(true)}
            >
              {t('media.series.bulkTag')}
            </Button>
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="series-bulk-export"
              onClick={() => {
                // 只预勾选选中集，**不**把 `series` 换成子集（见 `exportPreselect` 注释）。
                setExportPreselect(selectedSeriesList.map((s) => s.id))
                setExportOpen(true)
              }}
            >
              {t('media.series.bulkExport')}
            </Button>
            {/* BUG-1405：上传到 OAuth 与剧集墙外层选择联动，弹窗只读展示当前已选剧集。 */}
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="series-bulk-upload"
              title={t('media.studioUpload.title')}
              onClick={() => setStudioUploadSeries(selectedSeriesList)}
            >
              {t('media.series.bulkUpload')}
            </Button>
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px] text-destructive"
              data-testid="series-bulk-remove"
              onClick={() =>
                setConfirmDelete({ kind: 'series', ids: selectedSeriesList.map((s) => s.id) })
              }
            >
              {t('media.series.bulkRemove')}
            </Button>
            {/* BUG-269：同一动作条内「取消选择」是次要动作，与左侧 outline 按钮同形，
                此前写成 ghost（无背景无边框）⇒ 同排两种形态。 */}
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="series-selection-clear"
              onClick={clearSeriesSelection}
            >
              {t('media.seriesSelectionClear')}
            </Button>
          </SelectionBar>
        ) : null}

        {/*
         * items 批量动作条（任务 #9 / BUG-317 统一化）：与剧集墙 `series-selection-bar`
         * 同构的**浮动底部条**，选中 ≥1 条即出现。
         *
         * 为什么从头部工具栏搬到这里（用户 2026-10-16 裁定「其余和剧集一样，
         * 使用弹出选择模式」）：
         *   - 选择态是**批量整理的心智**，动作发生在「选完之后」，视线焦点在网格里
         *     —— 顶部 sticky 常驻占一行、挤压内容高度，且选中前后头部整簇换血
         *     （原来两个分支互斥渲染），按钮位置每次跳变；
         *   - 全选/全不选放进选择条后，「进入选择模式」有了闭环入口：先勾任意一条
         *     → 条出现 → 全选本页 / 全不选 / 批量动作 / 清除一应俱全；
         *   - 形态与剧集墙完全一致（同一定位、同一样式、同一 testid 命名），
         *     用户在两处学到的是同一套交互。
         *
         * 库级动作（导入目录/新建剧集/导出/标签管理）**不在这里** —— 它们已上移到
         * 标题区右槽（BUG-317 四件套①②），任何视图恒定可用。
         */}
        {view === 'items' && selected.size > 0 ? (
          fileDomain ? (
            /* BUG-1389：文件域选中条只承载真实文件动作（删除所选文件本体）。
               媒体库动作（加入剧集/批量标签/水印标注/整理/移除）属于媒体库域，
               不得在文件管理出现（域界限 + BUG-1367「动作条是操作按钮，不是选择」）。 */
            <SelectionBar
              count={fileSelectedRows.length}
              countLabel={t('media.selected', { n: fileSelectedRows.length })}
              testId="items-selection-bar"
              countTestId="items-selection-count"
            >
              <SelectAllButtons
                onSelectAll={() => setSelected(new Set(visibleIds))}
                onSelectNone={clearSelection}
                allLabel={t('media.selectAll')}
                noneLabel={t('media.selectNone')}
                allTestId="media-select-all"
                noneTestId="media-select-none"
              />
              <Button
                variant={TONE_VARIANT.danger}
                size="sm"
                data-testid="items-files-delete"
                onClick={() => {
                  const paths = fileSelectedRows
                    .map((r) => r.fileFact?.path)
                    .filter((p): p is string => !!p)
                  if (paths.length > 0) setConfirmDelete({ kind: 'files', paths })
                }}
              >
                {t('media.fileList.deleteSelected')}
              </Button>
            </SelectionBar>
          ) : (
          /* BUG-393：容器与计数改用**全仓标准** `SelectionBar`（样式标准唯一真源）。 */
          <SelectionBar
            count={selected.size}
            countLabel={t('media.selected', { n: selected.size })}
            testId="items-selection-bar"
            countTestId="items-selection-count"
          >
            {/* 全选本页（BUG-155 语义保留）：填的是当前**可见** items 的 id。
                testid 沿用 `media-select-all`（验收脚本的既有契约）。 */}
            {/* BUG-393：全选/全不选同样并入标准组件（成对出现，形态全仓一致）。 */}
            <SelectAllButtons
              onSelectAll={() => setSelected(new Set(visibleIds))}
              onSelectNone={clearSelection}
              allLabel={t('media.selectAll')}
              noneLabel={t('media.selectNone')}
              allTestId="media-select-all"
              noneTestId="media-select-none"
            />
            {/* 剧集收 video / photo（图片入浏览位）。含 audio/未知类型时禁用（后端 422 兜底） */}
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="items-add-to-series"
              disabled={!selectedJoinable}
              title={selectedJoinable ? undefined : t('media.addToSeriesVideoOnly')}
              onClick={() => setAddToOpen(true)}
            >
              {t('media.addToSeries')}
            </Button>
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="items-bulk-tag"
              onClick={() => setBulkTagOpen(true)}
            >
              {t('media.bulkTag')}
            </Button>
            {/* BUG-1085：人工标出「仅原厂水印（优质）」与「第三方脏水印」。
                复用同一 selected 集合与 patch 端点；不自动检测、不改标题。 */}
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="items-mark-original"
              disabled={selectedMediaItemIds.length === 0}
              onClick={() => {
                void (async () => {
                  for (const id of selectedMediaItemIds) {
                    await patchMediaItem(id, { watermarkVerdict: WATERMARK_VERDICT_ORIGINAL })
                  }
                  clearSelection()
                  await refreshAll()
                })().catch((e) => setError(e instanceof Error ? e.message : String(e)))
              }}
            >
              {t('media.watermark.markOriginal')}
            </Button>
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px] text-destructive"
              data-testid="items-mark-dirty"
              disabled={selectedMediaItemIds.length === 0}
              onClick={() => {
                void (async () => {
                  for (const id of selectedMediaItemIds) {
                    await patchMediaItem(id, { watermarkVerdict: WATERMARK_VERDICT_DIRTY })
                  }
                  clearSelection()
                  await refreshAll()
                })().catch((e) => setError(e instanceof Error ? e.message : String(e)))
              }}
            >
              {t('media.watermark.markDirty')}
            </Button>
            {/* 批量整理（D24-A / BUG-311）：把选中条目按模板铺成可读名的硬链接/副本。 */}
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="media-organize"
              onClick={() => setOrganizeOpen(true)}
            >
              {t('media.organize.open')}
            </Button>
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px] text-destructive"
              data-testid="items-bulk-remove"
              onClick={() => setConfirmDelete({ kind: 'items' })}
            >
              {t('media.remove')}
            </Button>
            {/* BUG-269：同 `series-selection-clear` —— 次要动作统一 outline。 */}
            <Button
              variant={TONE_VARIANT.secondary}
              size="sm"
              className="h-7 px-2 text-[11px]"
              data-testid="items-selection-clear"
              onClick={clearSelection}
            >
              {t('media.clearSel')}
            </Button>
          </SelectionBar>
          )
        ) : null}
      </div>

      {/* ───────── 弹窗 ───────── */}
      {/* BUG-700 / BUG-690：受管目录弹窗已撤（库根是派生值，不是用户维护的对象）。
          导入 = 主操作 ⇒ 直接开 `ImportDialog`（扫描 → 勾选 → 写库）。 */}

      {importOpen ? (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onImported={async (n) => {
            clearSelection()
            await refreshAll()
            setError(t('media.library.imported', { n }))
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {tagMgrOpen ? (
        <TagManagerDialog
          tags={tags}
          onClose={() => setTagMgrOpen(false)}
          onChanged={() => void refreshTags()}
          onError={(m) => setError(m)}
        />
      ) : null}

      {bulkTagOpen ? (
        <BulkTagDialog
          count={selected.size}
          tags={tags}
          onClose={() => setBulkTagOpen(false)}
          onCreate={async (name) => {
            try {
              const r = await createTag(name)
              await refreshTags()
              return r.id
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
              return null
            }
          }}
          onApply={async (tagIds) => {
            for (const id of selected) await setItemTags(id, tagIds)
            clearSelection()
            await refreshAll()
          }}
        />
      ) : null}

      {bulkSeriesTagOpen ? (
        // 剧集批量打标（BUG-214 P1）：与 items 侧同一组件，仅 `scope="series"` 换文案口径。
        <BulkTagDialog
          count={selectedSeriesList.length}
          tags={tags}
          scope="series"
          onClose={() => setBulkSeriesTagOpen(false)}
          onCreate={async (name) => {
            try {
              const r = await createTag(name)
              await refreshTags()
              return r.id
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
              return null
            }
          }}
          onApply={async (tagIds) => {
            for (const s of selectedSeriesList) await setSeriesTags(s.id, tagIds)
            clearSeriesSelection()
            await refreshAll()
          }}
        />
      ) : null}

      {createOpen ? (
        <CreateSeriesDialog
          onClose={() => setCreateOpen(false)}
          onCreated={async (id) => {
            await refreshAll()
            void openSeries(id)
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {addToOpen ? (
        <AddToSeriesDialog
          itemIds={[...selected]}
          series={series}
          onClose={() => setAddToOpen(false)}
          onDone={async () => {
            clearSelection()
            await refreshAll()
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {organizeOpen ? (
        <OrganizeWizard
          itemIds={[...selected]}
          onClose={() => setOrganizeOpen(false)}
          onError={(m) => setError(m)}
        />
      ) : null}

      {/* BUG-703：全库重复内容清理（会删冗余条目行，故先预览再应用）。 */}
      {dedupeOpen ? (
        <DedupeDialog
          onClose={() => setDedupeOpen(false)}
          onDone={() => void refreshAll()}
          onError={(m) => setError(m)}
        />
      ) : null}

      {exportOpen ? (
        <ExportPreviewDialog
          // `series` 恒为**全库候选**：预勾选只影响 `checked` 初值，
          // 绝不把候选换成选中子集（否则「子集全选」会被误判成全库导出）。
          series={series}
          preselect={exportPreselect ?? undefined}
          onClose={() => {
            setExportOpen(false)
            setExportPreselect(null)
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {studioUploadSeries ? (
        <StudioUploadDialog
          series={studioUploadSeries}
          onClose={() => setStudioUploadSeries(null)}
          onError={(m) => setError(m)}
        />
      ) : null}

      {mergeOpen && detail ? (
        <MergeSeriesDialog
          target={{ id: detail.id, title: detail.title, episodeCount: detail.episodeCount }}
          series={series}
          onClose={() => setMergeOpen(false)}
          onDone={async (res, sourceTitle) => {
            await refreshAll()
            if (activeSeriesId) await openSeries(activeSeriesId)
            // 同集归并 / 跳过都必须说出来：合并里最容易让用户以为「少搬了东西」的两处。
            setError(
              mergeSummary(
                res,
                t,
                t('media.seriesMergeDoneBase', {
                  source: seriesLabel(sourceTitle),
                  n: res.added,
                }),
              ),
            )
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {mergeMultiOpen && seriesMultiReady ? (
        <MergeSeriesMultiDialog
          open={mergeMultiOpen}
          series={selectedSeriesList}
          onClose={() => setMergeMultiOpen(false)}
          onDone={async (res, targetTitle) => {
            // 合并成功：清空剧集选择（选中的源已被删除，留着就是幽灵项）。
            clearSeriesSelection()
            await refreshAll()
            setError(
              mergeSummary(
                res,
                t,
                t('media.seriesMergeMultiDone', {
                  target: seriesLabel(targetTitle),
                  n: res.added,
                }),
              ),
            )
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {libraryOrganizeOpen ? (
        <SeriesLibraryOrganizeWizard
          open={libraryOrganizeOpen}
          series={selectedSeriesList}
          onClose={() => setLibraryOrganizeOpen(false)}
          onDone={async (res) => {
            // 整理成功：剧集选择里的源已被删除，先清空选择，再全量失效缓存并重读
            // 列表 / 详情 / 计数（BUG-1120 可见性：不许留旧标题 / 旧集序）。
            clearSeriesSelection()
            await refreshAll()
            setError(
              t('media.organize.doneSummary', {
                title: res.target.titleAfter,
                added: res.mergedAdded ?? 0,
                skipped: res.mergedSkipped ?? 0,
              }),
            )
          }}
          onError={(m) => setError(m)}
        />
      ) : null}

      {/*
        内容详情（BUG-403）—— 文件管理单击行的落地覆盖层。
        每个动作都**先关详情再执行**：播放器 / 编辑框 / 删除确认 / TG 域都是
        覆盖层或整域切换，叠在详情上会出现两层遮罩，用户只能先点掉一层才知道
        自己在哪（BUG-320 同族的信息层级问题）。
      */}
      {detailItem ? (
        <ItemDetailDialog
          item={detailItem}
          onClose={() => setDetailItem(null)}
          onOpen={(it) => {
            setDetailItem(null)
            openItem(it)
          }}
          onReveal={revealItem}
          onDelete={(it) => {
            setDetailItem(null)
            deleteItem(it)
          }}
        />
      ) : null}

      {editing ? (
        <ItemEditDialog
          item={editing}
          tags={tags}
          onClose={() => setEditing(null)}
          onSaved={() => void refreshAll()}
          onError={(m) => setError(m)}
          onCreateTag={async (name) => {
            try {
              const r = await createTag(name)
              await refreshTags()
              return r.id
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
              return null
            }
          }}
        />
      ) : null}

      {confirmDelete ? (
        <DialogShell
          title={
            confirmDelete.kind === 'items'
              ? confirmTargetIds.length === 1
                ? t('media.confirmRemoveOne')
                : t('media.confirmRemoveItems')
              : confirmDelete.kind === 'files'
                ? confirmDelete.paths.length === 1
                  ? t('media.confirmDeleteFile')
                  : t('media.confirmDeleteFiles', { n: confirmDelete.paths.length })
                : confirmSeriesIds.length >= 2
                  ? t('media.seriesConfirmBulkTitle', { n: confirmSeriesIds.length })
                  : t('media.confirmDeleteSeries')
          }
          onClose={() => setConfirmDelete(null)}
          testId="media-confirm-overlay"
          panelTestId="media-confirm-shell"
          shellClassName="w-full max-w-md"
        >
          <div
            className="flex max-h-[85vh] w-full flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg"
            data-testid="media-confirm-dialog"
            role="dialog"
            aria-modal="true"
          >
            <div className="shrink-0 border-b border-border-subtle px-4 py-3 pr-12">
              <h4 className="text-[13px] font-semibold text-fg-strong">
              {confirmDelete.kind === 'items'
                ? confirmTargetIds.length === 1
                  ? t('media.confirmRemoveOne')
                  : t('media.confirmRemoveItems')
                : confirmDelete.kind === 'files'
                  ? confirmDelete.paths.length === 1
                    ? t('media.confirmDeleteFile')
                    : t('media.confirmDeleteFiles', { n: confirmDelete.paths.length })
                  : confirmSeriesIds.length >= 2
                    ? t('media.seriesConfirmBulkTitle', { n: confirmSeriesIds.length })
                    : t('media.confirmDeleteSeries')}
              </h4>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <p className="text-[12px] leading-relaxed text-muted">
              {confirmDelete.kind === 'items'
                ? t('media.confirmRemoveItemsHint', { n: confirmTargetIds.length })
                : confirmDelete.kind === 'files'
                  ? confirmDelete.paths.length === 1
                    ? t('media.confirmDeleteFileHint', { path: confirmDelete.paths[0] })
                    : t('media.confirmDeleteFilesHint', { n: confirmDelete.paths.length })
                  : confirmSeriesIds.length >= 2
                    ? t('media.seriesConfirmBulkHint')
                    : t('media.confirmDeleteSeriesHint')}
              </p>
              {/* BUG-1389：批量删文件必须列出将删文件名（不只报数量），
                  用户才能在确认前核对删的是哪几个（同 BUG-214 两步确认口径）。 */}
              {confirmDelete.kind === 'files' && confirmDelete.paths.length > 1 ? (
                <div
                  data-testid="confirm-delete-file-list"
                  className="mt-2 max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-border-subtle bg-surface-2/40 p-1.5"
                >
                  {confirmDelete.paths.map((fp) => {
                    const base = fp.split(/[\\/]/).pop() || fp
                    return (
                      <div
                        key={fp}
                        data-testid="confirm-delete-file-item"
                        className="truncate px-1.5 py-0.5 text-[12px] text-fg-strong"
                        title={fp}
                      >
                        {base}
                      </div>
                    )
                  })}
                </div>
              ) : null}
            {/* 批量删剧集必须**列出将删剧名与集数**：确认框只说「删 3 个剧集」时，
                用户无从核对删的是哪三个（BUG-214 修复方向：两步确认 + 明示影响面）。 */}
            {confirmDelete.kind === 'series' ? (
              <>
                {/* BUG-1394 R-A：显式回显删除作用域（整部剧集，不是单集）+ 目标剧名与集数，
                    用户误点删剧按钮时能在确认前看清影响面并取消。 */}
                <div
                  data-testid="confirmDeleteTarget"
                  data-scope="series"
                  className="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-[11.5px] font-medium leading-relaxed text-red-600 dark:text-red-400"
                >
                  {t('media.confirmDeleteScopeSeries')}
                </div>
                <div
                  data-testid="series-confirm-delete-list"
                  className="mt-2 max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-border-subtle bg-surface-2/40 p-1.5"
                >
                  {confirmSeriesRows.map((s) => (
                    <div
                      key={s.id}
                      data-testid="series-confirm-delete-item"
                      className="truncate px-1.5 py-0.5 text-[11px] text-fg-strong"
                    >
                      {seriesLabel(s.title)} · {t('media.episodeCount', { n: s.episodeCount })}
                    </div>
                  ))}
                </div>
                {/* BUG-1195：默认不勾 = 只删条目（原口径：条目与已下载文件都保留）；
                    勾选才连源与本地字节一起删，并即时切换到不可逆警示。 */}
                <label className="mt-2 flex items-start gap-2 rounded-md border border-border-subtle bg-surface-2/40 px-2 py-1.5 text-[11.5px] leading-relaxed">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={deleteSourceChecked}
                    onChange={(e) => setDeleteSourceChecked(e.target.checked)}
                    data-testid="series-confirm-delete-source"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium text-fg-strong">
                      {t('media.seriesConfirmDeleteSourceLabel')}
                    </span>
                    <span className="block text-muted">{t('media.seriesConfirmDeleteSourceHint')}</span>
                  </span>
                </label>
                {deleteSourceChecked ? (
                  <p
                    data-testid="series-confirm-delete-source-warn"
                    className="mt-1.5 text-[11.5px] leading-relaxed text-red-600 dark:text-red-400"
                  >
                    {t('media.seriesConfirmDeleteSourceWarn')}
                  </p>
                ) : (
                  <p
                    data-testid="series-confirm-keep-items"
                    className="mt-1.5 text-[11.5px] leading-relaxed text-emerald-600 dark:text-emerald-400"
                  >
                    {t('media.seriesConfirmKeepItemsHint')}
                  </p>
                )}
              </>
            ) : null}
            {/* 归属告知：删到最后一条会让剧集变空，这是用户看不见的隐性状态 */}
            {confirmDelete.kind === 'items' && confirmGroupedCount > 0 ? (
              <p
                className="mt-1.5 text-[11.5px] leading-relaxed text-amber-500"
                data-testid="confirm-grouped-warn"
              >
                {t('media.confirmGroupedWarn', { m: confirmGroupedCount })}
              </p>
            ) : null}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-border-subtle px-4 py-3">
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                onClick={() => setConfirmDelete(null)}
                data-testid="media-confirm-no"
              >
                {t('tg.cancel')}
              </Button>
              <Button
                variant={TONE_VARIANT.danger}
                size="sm"
                onClick={async () => {
                  const k = confirmDelete
                  setConfirmDelete(null)
                  // 单条与批量走**同一条**执行路径（BUG-214）：
                  // 目标集只是「从哪来的」不同，执行链不该有两份。
                  if (k.kind === 'items') await doDeleteItems(k.ids ?? [...selected])
                  else if (k.kind === 'files') await doDeleteFiles(k.paths)
                  else await doDeleteSeriesMany(
                    k.ids ?? (k.id !== undefined ? [k.id] : []),
                    // 复选框只属于剧集删除；其余分支不读取它，避免串味。
                    k.kind === 'series' && deleteSourceChecked,
                  )
                }}
                data-testid="media-confirm-yes"
              >
                {t('media.confirm')}
              </Button>
            </div>
          </div>
        </DialogShell>
      ) : null}
    </div>
  )
}
