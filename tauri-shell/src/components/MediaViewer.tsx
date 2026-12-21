import { useCallback, useEffect, useMemo, useState } from 'react'
import { Menu } from 'lucide-react'
import { Image as ImageIcon } from 'lucide-react'
import { Button } from './ui/button'
import { useTranslation } from '../i18n'
import { setPosterExtractionPaused } from '../lib/poster'
import { episodeRecacheCandidates, recacheFromSource } from '../lib/mediaSources'
import { openPathInSystem } from '../lib/reveal'
import { cn } from '../lib/utils'
import { VideoPlayer } from './media/VideoPlayer'
import { useStreamReadiness } from './media/useStreamReadiness'
import type { PlayerTimeline } from './media/VideoPlayer'
import { EpisodeList } from './media/EpisodeList'
import { aggregateEpisodeSlots } from '../domains/media/episodeSlot'
import { PlaybackStatusBar } from './media/PlaybackStatusBar'
import type { CacheTaskMap, TranscodeFailMap } from './media/episodePlayState'
import { EpisodePlayStateChip, playStateHint } from './media/episodePlayState'
import { repairEpisode } from '../lib/episodeRepair'
import { createTranscodeJob, DEFAULT_TRANSCODE_PARAMS } from '../api/transcode'
import { useStore } from '../store/useStore'
import { computePlayedSegments, episodeSkipSegments, fetchItemFormat, hasItemFormatProbeFailed, isBrowserNativePlayable, mediaItemSpriteUrl, mediaItemStreamUrl, peekItemFormat, probeMediaStream } from '../api/media'
import type { MediaEpisode } from '../api/media'
import { getCacheTasksForItems } from '../api/tg'
import { useSeriesDetail } from '../hooks/useSeriesDetail'
import type { ViewerItem } from '../types'

/**
 * 内容的**使用方式**（不是类型别名 —— 它决定播放组如何分流）。
 *
 *   play    → 连续播放（视频 / 音频），有播放控件、自动连播
 *   browse  → 逐张浏览（图片），只有翻页，没有播放语义
 *   none    → 不支持预览（如文档/压缩包）
 *
 * 为什么必须分流：剧集可能是混合内容（实测某剧集 = 5 视频 + 3 图片）。
 * 若把图片也编进播放序列，播完第 2 集会「自动连播到第 3 集（图片）」——
 * 即用户报的「视频和图片全部作为视频播放了，从没见过播放图片的电影」。
 * 分流后：点视频 → 组内只有视频（连着播）；点图片 → 组内只有图片（连着翻）。
 */
type Mode = 'play' | 'browse' | 'none'
const modeOf = (k: ViewerItem['kind'] | undefined): Mode =>
  k === 'photo' ? 'browse' : k === 'video' || k === 'audio' ? 'play' : 'none'

/**
 * BUG-459 会话内记忆（不持久化、不写 store）。
 *
 * 2026-11-03 裁定**反转** BUG-490（2026-10-28「介绍在前」）：
 * 现在默认「选集」，且 TAB 顺序选集在前 —— 播放页首屏即见分集状态灯
 * （播放页列表缺状态灯曾被反复报，见 BUG-721/724/732），直接回答「这一集到底
 * 能不能播」；介绍退为第二档、按需展开。用户手切后本次会话内仍记住。
 */
let sessionSideTab: 'list' | 'info' = 'list'

/**
 * BUG-795 复报：单次 ffprobe 摘要请求的等待上限，与 `useStreamReadiness` 的
 * `STREAM_PROBE_TIMEOUT_MS` 同量级。`/format` 挂住时按「取不到」放行（默认可试直投），
 * 绝不把 `<VideoPlayer>` 永久压在 `fmt === undefined` 的 preparing 上。
 */
const FORMAT_PROBE_TIMEOUT_MS = 4000

/**
 * 全局媒体播放器页（模块无关，不带任何模块信息）：打开时独占内容区整页。
 * 返回行（← 返回 + 标题 + 位置/总数）+ 媒体区（‹ › 收在面板内侧，不会出框）+ caption 底部行。
 *
 * 视频交给 `media/VideoPlayer`（自绘控件，含快捷键/倍速/画中画/自动连播）；
 * 图片走 `<img>` 浏览（无播放控件）；当播放项带 `seriesId` 时右侧挂分集列表 ——
 * 侧栏列出**整部剧集**（含另一种类型），点哪一项就切到哪种模式。
 *
 * 键盘（**与播放器内部快捷键刻意分工，互不重叠**）：
 *   ←/→ 组内上一个/下一个，Esc 返回
 *   播放器内部：Space/K 播放暂停、J/L 快退快进 10s、↑/↓ 音量、M 静音、F 全屏、P 画中画
 */
export function MediaViewer(props: {
  items: ViewerItem[]
  index: number
  onIndex: (i: number) => void
  onClose: () => void
  /** 返回行标题；缺省用当前项 caption / #messageId */
  title?: string
  /**
   * BUG-506：**连播意图**。仅当用户明确要「多视频作为一个视频」（剧集页「播放全部」）
   * 时为 true —— 只有这时才把 `items` 合并成一根贯通时间轴。点某一个视频打开时为
   * 假，进度条按单段显示（`items` 仍提供左右切换的浏览范围）。
   */
  continuous?: boolean
  /**
   * BUG-723：本页当前被**隐藏但仍在播放**（小窗接管画面）。
   *
   * 隐藏态下必须停掉页面级快捷键：`Esc` 会走 `onClose`、`←/→` 会切集，而用户此刻
   * 在别的模块里打字/翻列表，一次误按就把片子换掉了。`<video>` 自己的快捷键靠
   * 焦点判断（容器已 `inert`），这条只管 `window` 上那一个监听。
   */
  hidden?: boolean
  className?: string
}) {
  const { t, language } = useTranslation()
  const { items, index, onIndex, onClose, title, className, continuous = false, hidden = false } = props
  const cur = items[index]

  /** 图片降级失败（视频的失败由 VideoPlayer 内部处理） */
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => setImgFailed(false), [cur?.key])

  /**
   * 播放让路（BUG-239 预算门 3）：播放器打开期间**暂停封面抽帧**。
   *
   * 播放器是盖在网格之上的覆盖层，网格与其卡片**仍然挂载**——若不暂停，被覆盖的
   * 卡片会继续排进解码队列，与正在播放的视频争解码/IO（实测播放中 `currentTime`
   * 只推进 0.72×，即用户体感的卡顿）。挂载置位、卸载复位：用户正在看的内容优先。
   */
  useEffect(() => {
    setPosterExtractionPaused(true)
    return () => setPosterExtractionPaused(false)
  }, [])

  /**
   * BUG-722（用户 2026-11-03）：打开播放器时先结束任何**残留**的 PiP 会话。
   *
   * 正常路径下上一台播放器卸载时已经退出画中画（见 `VideoPlayer` 的卸载清理）。
   * 这里是第二道闸：崩溃 / 热更新等异常路径可能留下孤儿小窗，而它的后果正是
   * 用户报的「同时有 2 个视频播放，一个前台一个后台」—— 两个音轨一起响。
   * 只在新播放器挂载时清一次，不影响「用户主动开小窗继续看」的正常用法。
   */
  useEffect(() => {
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {})
    }
  }, [])

  const seriesId = cur?.seriesId ?? null
  /**
   * ★ BUG-835（用户 2026-11-05 裁定）：「介绍，选集在右边这是强制固定样式要求，
   * 是统一要求」—— 播放页版式必须是**常量**，不许由数据推导。
   *
   * 旧实现用 `showEpisodes = Boolean(seriesId)` 同时决定「右栏在不在」和「正文放哪」：
   * 从媒体库**单条视频**点击进入时 `toViewerItem` 不带 `seriesId` ⇒ 右栏整体消失，
   * 介绍被压到底部 `viewer-text` 96px 居中窄条。BUG-459 只裁定了「有剧集归属」的
   * 场景，留下 `!showEpisodes` 豁免分支 ⇒ 同一诉求反复被报「统一化没做完」。
   *
   * 现在：`hasSeries` **只**决定右栏「选集」TAB 的数据来源（整部剧集 vs 本次播放序列），
   * 不再决定右栏是否存在；介绍恒定在右栏「介绍」TAB；底部恒定是状态底栏。
   * **刻意不按媒体类型过滤**：剧集可能是混合内容（实测 3 视频 + 7 图片），
   * 若只对视频显示，点到图片那一集时列表会突然消失（「点了没反应」的成因）。
   */
  const hasSeries = Boolean(seriesId)
  /**
   * ★ BUG-490：右栏收起/展开。
   *
   * 用户 2026-10-28 裁定：「收起/展开的误解。播放功能应该移入出现，移除消失，
   * 收起/展开针对的是右边右栏。可以把功能放在右上角 3/5 位置。」
   *
   * 原实现的 ⌄ 在**播放器画面**右上角、收的是播放控件（`player-controls-toggle`），
   * 于是同一个图标被读成「收右栏」却收掉了控件 —— 一个位置两种语义。
   * 现在：⌄ 只在顶部行右侧（原「3/5」位置）、只收右栏；播放控件由指针进出驱动。
   *
   * 默认展开（`false` = 不收起）：剧集页的主要用途之一就是选集，开局收起等于
   * 把主路径藏起来。只在有右栏时渲染该开关（无剧集归属时它无事可做）。
   */
  const [sideCollapsed, setSideCollapsed] = useState(false)
  /** 分集数据（单一来源）：侧栏列表与「即将播放 第 N 集」标注共用同一份 */
  const { detail, loading, error, notFound } = useSeriesDetail(seriesId)

  /**
   * 当前聚焦分集（BUG-496：跳帧窗口定义权从剧集下放到单集，播放器/时间轴都从这里读）。
   * 靠 `cur.messageId` 在剧集分集里定位 —— 当前条目不属于任何剧集（TG 流直接打开）时为 null。
   */
  const focusedEpisode = useMemo(
    () => (cur ? detail?.episodes.find((e) => e.itemId === cur.messageId) ?? null : null),
    [cur, detail],
  )

  /**
   * BUG-1394 复报：右栏选集列表只显示正片主条目。
   * 与 `SeriesDetail.tsx::mainEps` 同源——先按 (season,episodeNo) 聚合同号多 part，
   * 再取每集主条目（正片 main 优先），附带内容（pt/pv/...）不再作为独立集行出现。
   * 旧实现直接吃 `detail.episodes`（全量含 pt），于是 E3 的 pt 源 item4476
   * （608s=10:08）平铺成「不在播放列表」的集行，用户报「错误视频仍在播放列表」。
   * 注意：附件内容仍留在剧集详情页「其他影像」桶，不丢失，只是不进选集列表。
   */
  const mainEpisodes = useMemo(
    () => aggregateEpisodeSlots(detail?.episodes ?? [])
      .filter((slot) => (slot.primary.contentType ?? 'main') === 'main')
      .map((slot) => slot.primary),
    [detail],
  )

  const mode = modeOf(cur?.kind)

  /**
   * BUG-721（用户 2026-11-02 第 4 条）：「播放页面列表缺少之前提出的可播放状态.
   * 严重疏漏问题.」
   *
   * 剧集详情每行有状态灯（`episode-play-state`，四档），播放页右栏列表没有 ——
   * 同一份事实两个出口两个答案。这里补上，判据与渲染都走
   * `./media/episodePlayState` 的**唯一实现**，本文件只负责喂两份数据：
   *
   * - `cacheTasks`：一次 `by-item?refs=…` 批量取全部分集的任务态（逐集请求会
   *   触发 BUG-241 的请求爆炸），与剧集详情同款；
   * - `transcodeFail`：只探**当前这一集**（切集探一次，一次一个请求）。
   *   失败是内容级事实，切走不撤销 —— 与 `SeriesDetail` 同一口径。
   */
  const [cacheTasks, setCacheTasks] = useState<CacheTaskMap>({})
  const [transcodeFail, setTranscodeFail] = useState<TranscodeFailMap>({})
  /**
   * BUG-836：状态底栏只读这一份「当前条目的任务态」，与右栏逐集状态灯**同一份快照**，
   * 不另起请求、不另开轮询（AGENTS.md:180「同一数据单一轮询源」）。
   */
  const curTask = cur?.ref ? (cacheTasks[cur.ref] ?? null) : null
  /**
   * ★ BUG-732：「出问题处理没有提醒和处理方式.」
   *
   * 处置动作的唯一入口（列表行内 + 顶栏提醒条都调它）。动作本身在
   * `lib/episodeRepair` —— 那里面写清了两种成因各走哪条路，这里只管
   * 「调完把界面上的红点摘掉 / 失败时说实话」。
   */
  const [fixMsg, setFixMsg] = useState<string | null>(null)
  const fixEpisode = (ep: MediaEpisode | null | undefined) => {
    if (!ep) return
    const failedTranscode = transcodeFail[ep.itemId] !== undefined
    setFixMsg(null)
    void repairEpisode(ep, failedTranscode).then((out) => {
      if (out === 'rebuilt' || out === 'requeued') {
        // 事实已改写：把内容级失败标记摘掉，灯立刻重算（不假装成功 —— 字节要等任务跑完）
        if (failedTranscode) {
          setTranscodeFail((m) => {
            const next = { ...m }
            delete next[ep.itemId]
            return next
          })
        }
        setFixMsg(
          out === 'rebuilt'
            ? t('media.episode.transcodeRebuildQueued', undefined, '已重建缓存，正在重新转码')
            : t('media.episode.recacheQueued', undefined, '已重新入队缓存，完成后这一集会恢复播放'),
        )
        return
      }
      setFixMsg(
        out === 'no-source'
          ? t('media.episode.recacheNoRoute', { source: ep.source ?? '' }, '这一集的来源没有可重新拉取的地址')
          : t('media.episode.transcodeRebuildFailed', undefined, '重建缓存失败'),
      )
    })
  }
  useEffect(() => {
    const eps = detail?.episodes ?? []
    const refs: string[] = []
    for (const ep of eps) {
      const r = episodeRecacheCandidates(ep)[0]?.ref
      if (r && !refs.includes(r)) refs.push(r)
    }
    /* BUG-836：当前条目并入**同一次**批量查询。无剧集归属时 eps 为空，
       这里保证状态底栏仍有任务态可读，且不会新开一个轮询源。 */
    if (cur?.ref && !refs.includes(cur.ref)) refs.push(cur.ref)
    if (refs.length === 0) {
      setCacheTasks({})
      return
    }
    let alive = true
    getCacheTasksForItems(refs)
      .then((tasks) => {
        if (alive) setCacheTasks(tasks)
      })
      // 取不到 ≠ 没有 —— 保留 last-known 快照（BUG-343 口径），不清成「未缓存」。
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [detail, cur?.ref])

  useEffect(() => {
    const id = cur?.messageId
    if (!id) return
    let alive = true
    void probeMediaStream(mediaItemStreamUrl(id)).then((r) => {
      if (!alive || !r) return
      setTranscodeFail((m) => {
        const next = { ...m }
        if (r.failed)
          next[id] = {
            reason: r.error,
            attempts: r.attempts,
            retryAt: r.retryAt,
            exhausted: r.exhausted,
          }
        else delete next[id]
        return next
      })
    })
    return () => {
      alive = false
    }
  }, [cur?.messageId])
  /**
   * BUG-459：侧栏两档 —— 「列表」（现状分集列表，含逐集状态灯）/「介绍」（本集/本剧正文）。
   * 旧根因（BUG-459）：侧栏可见性只由 `showEpisodes && seriesId`（数据结构）决定，
   * 与「此刻要不要看列表」无关 ⇒ 播放全程 300px 恒被不看的东西占着，而正文在底部 96px 窄条。
   * BUG-835 已把「侧栏是否存在」从数据判据里摘出来：现在是固定版式，
   * 两档 TAB 恒定可用，`hasSeries` 只换「选集」TAB 的数据源。
   * 默认值按模式分：播放 → 「选集」（2026-11-03 反转 BUG-490：首屏即见分集状态灯，
   * 直接回答「这一集能不能播」）；浏览 → 「列表」（图片模式本就看图，列表即导航）。
   * `sessionSideTab` 2026-11-03 起默认 `'list'`，故播放态首屏即停在「选集」。
   */
  const [sideTab, setSideTab] = useState<'list' | 'info'>(
    mode === 'browse' ? 'list' : sessionSideTab,
  )
  const chooseSideTab = (k: 'list' | 'info') => {
    setSideTab(k)
    if (mode !== 'browse') sessionSideTab = k
  }
  /**
   * ★ Q2（2026-11-03）：转码流不可用、原文件在本机也放不了时，界面提示「用系统播放器
   * 打开原文件」却**没有任何入口**。这里补原生打开：直接用库内绝对路径调系统默认播放器。
   * 仅媒体库条目有 `localPath`（TG 直流条目无本地落盘路径，入口自动隐藏）。
   */
  const openOriginal = () => {
    const p = cur?.localPath
    if (!p) return
    void openPathInSystem(p, {
      unsupported: t('player.openOriginalWeb'),
      failed: t('player.openOriginalFailed'),
      onError: (msg) => setFixMsg(msg),
    })
  }
  /** 本集正文（与剧集详情同一段文本的两个来源：条目介绍优先，退回 caption） */
  const episodeText = (cur?.description ?? '').trim() || (cur?.caption ?? '').trim()
  /**
   * ★ BUG-835：介绍的**唯一呈现点**是右栏「介绍」TAB。
   * 有剧集归属时取分集正文（`episodeText`）；无剧集归属时只取条目 `description`，
   * **不拿 caption 当正文** —— caption 是标题，返回行已显示一遍；旧底部窄条正是
   * 把标题/正文混在一条 96px 居中窄条里，看起来像「剧情介绍还留了个位」。
   */
  const infoText = hasSeries
    ? episodeText || t('media.descEmptyEp')
    : (cur?.description ?? '').trim() || t('media.descEmptyEp')
  /**
   * 重缓存坐标（BUG-261）：判据从「当前主源」换成「这一集的任一可用来源」。
   *
   * 主源不可缓存（local / ref 缺失）时，直接用该剧集里同一分集的 tg 备用源 ref
   * 下发 —— 「有字节可切换、无字节可缓存」用的是同一个 ref 集合，不再要求用户
   * 先「切换来源」。当前项不属于任何剧集（TG 流打开）时退回主源坐标，行为不变。
   */
  const recacheCandidates = useMemo(() => {
    if (!cur) return []
    return episodeRecacheCandidates({
      source: cur.source,
      ref: cur.ref,
      sources: focusedEpisode?.sources ?? [],
    })
  }, [cur, focusedEpisode])
  /**
   * 当前组 = 同一使用方式的内容。
   *
   * `items` 仍是**全量**（`viewer.index` 指向它，契约不变），组是派生的：
   * 侧栏点另一种类型 → 全量 index 变化 → 组的 kind 跟着变 → 自动换模式。
   * 不需要任何跨层回调，也不会出现「播放组里混进图片」。
   */
  const group = useMemo(
    () => (cur ? items.filter((i) => modeOf(i.kind) === mode) : []),
    [items, cur, mode],
  )
  /**
   * BUG-996：本次**真正会播放**的序列（同类可播链）。
   *
   * `items` 是调用方给的浏览范围，各入口含义不同（媒体库「查看」是单条、剧集页
   * `playItems` 是整部可播项、TG `openPlayable` 是相册单元），且可能混入图片
   * （`modeOf` 分流）与无字节项（BUG-540 / BUG-444）。拿 `items.length` 当循环粒度
   * 会把「单独进入」误判成多选，把 `items[0]` 当回绕目标会指向一个根本不会播放的条目。
   * 这里与 `autoNext` 用同一条过滤 ⇒ 段间推进和序列末尾回绕读的是同一份序列。
   * 见 `specs/feature-playback-loop.md §1`。
   */
  const playChain = useMemo(
    () => group.filter((i) => i.hasBytes !== false),
    [group],
  )
  /**
   * 播放区间应用开关（feature-play-interval-toggle.md）：本次播放整体一个值、默认应用。
   * `true` = 应用区间（只看高潮，现状）；`false` = 整集全播（无视 skipSegments）。
   * 与循环开关同构：播放页自持、无持久化、切集不逐集变化。
   */
  const [playIntervalApplied, setPlayIntervalApplied] = useState(true)
  /**
   * 区间同源派生（规格 §3）：播放器与连播时间轴必须都读这一个函数，否则关了全播时
   * 进度条仍按高潮拼接 ⇒ 时间轴与画面对不上。关时返回 null ⇒ computePlayedSegments
   * 得到 [{0,dur}] ⇒ 全集可播。纯渲染期计算，无请求/轮询/异步重算。
   */
  const skipFor = useCallback(
    (ep: Parameters<typeof episodeSkipSegments>[0], itemId: number | null | undefined) =>
      playIntervalApplied ? episodeSkipSegments(ep, itemId) : null,
    [playIntervalApplied],
  )
  /** 当前条目是否配了播放区间（无分集 / 空区间 ⇒ 无，按钮禁用）。 */
  const hasPlayInterval = episodeSkipSegments(focusedEpisode, cur?.messageId).length > 0

  /** BUG-996：循环模式（播放页自持、默认关；关时 `ended` 链与改动前逐字一致）。 */
  const [loopMode, setLoopMode] = useState(false)
  /**
   * BUG-996 复报：循环回绕的**重挂载令牌**。
   * 只调 `onIndex(0)` 会写 store，但不保证 `<video>` 换源 / 起播 —— CDP 真栈实测
   * `viewer.index` 1→0 成功而播放器仍是旧源且 `paused=true`（用户「播完停止」）。
   * 改 key 才一定挂出全新 `<video>` + `autoPlay`，也不怕 `goTo` 空操作。
   */
  const [replayNonce, setReplayNonce] = useState(0)
  const replaySelf = useCallback(() => setReplayNonce((n) => n + 1), [])
  /**
   * 播放区间切换 = 本次整体状态翻转 + 递增 replayNonce 立即重挂载当前集：
   * 关 ⇒ 新 `<video>` 从 0 全播；开 ⇒ 落到区间起点。若只翻状态不重挂载，用户点了
   * 会「没反应」（当前已跳过片头、仍停在原位），正是要避免的复报（feature-play-interval-toggle.md §6）。
   */
  const togglePlayInterval = useCallback(() => {
    setPlayIntervalApplied((v) => !v)
    replaySelf()
  }, [replaySelf])
  const toggleLoop = useCallback(() => setLoopMode((v) => !v), [])
  const curKey = cur ? String(cur.key) : ''
  const posInGroup = group.findIndex((i) => String(i.key) === curKey)
  const prevItem = posInGroup > 0 ? group[posInGroup - 1] : null
  const nextItem =
    posInGroup >= 0 && posInGroup < group.length - 1 ? group[posInGroup + 1] : null
  /**
   * BUG-444：**自动连播**只推进「可播子集」。
   *
   * 原缺陷：`group` 只按 `kind` 分流，**不看有没有字节** —— 「播放全部」从可播子集起播，
   * 但播完一集后的自动推进仍按全量组走，于是下一集可能是一条 `hasBytes === false`
   * 的无字节视频：播放器落到「未缓存」态，连播就此停住（用户体感「连播坏在不该停的地方」）。
   *
   * 修法边界（刻意不做的事）：只收窄**自动推进**这一条路。分集侧栏的 `isSelectable`、
   * ‹ › 上一条/下一条、←/→ 键位仍是**全量组** —— 用户想手动点一条无字节集查看原因，
   * 这条通路必须留着（「可点范围」与「自动推进范围」是两回事，不能合并）。
   */
  const autoNext = useMemo(() => {
    if (posInGroup < 0) return null
    return group.slice(posInGroup + 1).find((i) => i.hasBytes !== false) ?? null
  }, [group, posInGroup])

  /** 组内跳转：把目标项换算回全量 index（store 契约不变） */
  const goTo = (it: ViewerItem) => {
    const idx = items.findIndex((x) => String(x.key) === String(it.key))
    if (idx >= 0 && idx !== index) onIndex(idx)
  }

  /**
   * BUG-996：**多选序列**末尾的边界行为 —— 循环整段。
   *
   * 非多选（`continuous` 缺省）的循环由 `VideoPlayer` 内部完成（`sequenceLength === 1`
   * 分支直接 return，根本不会调用 `onEnded`），`play()` 被拒时才经 `onReplaySelf` 走重挂载。
   * BUG-1036：这里能被执行的前提就是「多选进入」—— 队列长度由 `continuous` 决定，
   * 所以 `playChain.length` 只在这个分支里当回绕目标用，不再冒充「是否多选」的判据。
   *
   * 复报修复（BUG-996）：旧实现先递增 `replayNonce` 强制重挂载，再按需把 index 指回链首。
   * BUG-1042 更正：重挂载会把 A/B 两槽的缓冲一起丢掉，回绕必然冷启动（实测 readyState=0）。
   * 现在播放器跨集存活，回绕只做 `goTo(first)`，由"末集预载目标 = 链首"命中已缓冲槽；
   * `play()` 被拒时仍由 VideoPlayer 内部 `onReplaySelf` 兜底重挂载。
   */
  const onSequenceEnd = () => {
    if (!loopMode) return
    if (playChain.length <= 1) return
    const first = playChain[0]
    if (first && String(first.key) !== curKey) goTo(first)
  }

  const many = group.length > 1

  // 键盘导航：←/→ 组内切换，Esc 返回（组件自持，任何挂载处行为一致）
  // BUG-723：隐藏态（小窗接管）一律不响应 —— 见 `hidden` 的说明。
  useEffect(() => {
    if (hidden) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        if (prevItem) goTo(prevItem)
      } else if (e.key === 'ArrowRight') {
        if (nextItem) goTo(nextItem)
      } else if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prevItem, nextItem, index, items, onIndex, onClose, hidden])

  /**
   * BUG-723：隐藏瞬间把焦点交还给文档。
   *
   * 隐藏层已 `inert`，但焦点可能**留在里面**（用户刚点过播放器的按钮再关页面）——
   * 于是接下来的 Tab 会掉进一个看不见的区域，读作「界面卡住了」。主动 blur 一次即可。
   */
  useEffect(() => {
    if (!hidden) return
    const el = document.activeElement as HTMLElement | null
    el?.blur?.()
  }, [hidden])

  /**
   * BUG-1048：格式探测是**非阻塞修正**，不是播放器挂载闸门。
   *
   * BUG-795 修的是「切集时拿上一集结论选源」：结论必须按 item id 键控，
   * 新集未探到时按「取不到 = 默认可试直投」处理（BUG-866/886/1047）。
   * 但旧实现把这个结论同时当成了挂载条件 `(!needsFormat || fmt !== undefined)`，
   * 于是每次切段都先卸载 <VideoPlayer>、销毁 A/B 双槽缓冲，等 `/format` 回来
   * 再冷启动 —— 用户看到的就是「跳下一段出现读取进度圈」。
   *
   * 现在：`fmt` 从进程内缓存同步读，切段不改变挂载；在途请求仍真取消且有界，
   * 只是结果回来后重渲染一次，让选源/预载读新结论。详情页批量探测（BUG-981）
   * 已把整部剧写进同一缓存，所以正常切段时这里是同步命中，零等待。
   */
  const needsFormat = Boolean(cur?.kind === 'video' && cur?.streamSrc && mode === 'play')
  const fmtId = needsFormat && cur ? Number(cur.messageId) : null
  const [formatProbeEpoch, setFormatProbeEpoch] = useState(0)
  const fmt = fmtId != null ? peekItemFormat(fmtId) : undefined
  useEffect(() => {
    if (fmtId == null) return
    if (peekItemFormat(fmtId)) return
    let alive = true
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), FORMAT_PROBE_TIMEOUT_MS)
    void fetchItemFormat(fmtId, controller.signal)
      .then(() => {
        if (alive) setFormatProbeEpoch((n) => n + 1)
      })
      .catch(() => {
        // 取不到（含超时 abort / 切集取消）＝ 默认可试直投；切集取消时 alive 已 false，不写。
        if (alive) setFormatProbeEpoch((n) => n + 1)
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      alive = false
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [fmtId])
  /**
   * BUG-1075：探测**在途**必须保持 unknown，不让 `isBrowserNativePlayable(undefined)`
   * 的默认值先把 `/raw` 抢跑出去。FP4 补另一侧：探测已结束但失败/超时 = 取不到信息，
   * 不是不可直投，此时按未知可直投放行 `/raw`，避免 `formatPending` 永久空源等待。
   */
  const nativePlayable = useMemo(
    () => (fmt !== undefined
      ? isBrowserNativePlayable(fmt)
      : hasItemFormatProbeFailed(fmtId)
        ? true
        : undefined),
    [fmt, fmtId, formatProbeEpoch],
  )

  /**
   * BUG-1047 A / BUG-1044 A：解不动时的**唯一合法出口** —— 显式「生成可播放副本」。
   * 走 BUG-982 既定语义：`createTranscodeJob` 另存一个兼容副本条目（原件不动、播放不依赖它），
   * 用户去「格式转换」页看进度。播放期零 ffmpeg：这里只入队，不在此起转码、不自动切源。
   * 老 id（TG 直流条目无 mediaItemId）不填 ⇒ 播放器按钮自动隐藏。
   * BUG-1049：`nativePlayable !== false` 一律拒绝入队；可直投项播放/切段/拖动
   * 不得产生转换任务。播放器侧只在 halt 遮罩上显式点击时才调用本函数。
   */
  const needPlayableCopy = useCallback(() => {
    const id = cur?.mediaItemId
    if (id == null || nativePlayable !== false) return
    createTranscodeJob(id, { ...DEFAULT_TRANSCODE_PARAMS })
      .then((job) => {
        useStore.getState().pushNotification({
          id: `transcopy-${id}`,
          kind: 'success',
          message: t('media.episode.transcodeQueued', { id: job.id }),
          ttl: 5000,
        })
      })
      .catch((e: unknown) => setFixMsg(e instanceof Error ? e.message : String(e)))
  }, [cur?.mediaItemId, nativePlayable, t])

  /* ★ 2026-11-10：播放窗口声明（`declarePlaybackWindow`）已下线（BUG-866 第二轮 A 案：
     直投是默认，ffmpeg 是兜底）。它唯一的产物是「让引擎提前烤相邻 8 集」，而直投不读代理
     ⇒ 声明只会让「打开一集」顺手起一堆 ffmpeg、多占几百 MB。引擎侧同一道闸在
     `BAKE_RETIRED`，端点也已不再注册（404）。 */

  /**
   * BUG-657B：进度条位置帧雪碧图。与预烤同一条判据 —— 只有媒体库条目
   * （streamSrc 指向 /api/media/items/<id>/stream）才有服务端生成帧图的能力；
   * TG 直流条目没有本地字节，无从抽帧，不传 = 无预览（悬停回落纯时间提示）。
   */
  const spriteUrl = useMemo(() => {
    if (mode !== 'play') return null
    const m = cur?.streamSrc?.match(/\/api\/media\/items\/(\d+)\/stream/)
    // BUG-657B：绝对地址（`mediaItemSpriteUrl` 内走 `daemonBase()`）。相对路径会被
    // vite SPA fallback 成 index.html（200 + HTML），`r.json()` 直接失败。
    return m ? mediaItemSpriteUrl(Number(m[1])) : null
  }, [cur?.streamSrc, mode])

  /**
   * BUG-783：播放前的就绪门控（实现见 `useStreamReadiness`）。
   *
   * 只在「播放态 + 视频 + 媒体库条目（streamSrc 指 /stream）」生效；
   * 图片、TG 直流条目没有代理概念，`unknown` 直接照常渲染。
   */
  const curStreamItemId = useMemo(() => {
    if (mode !== 'play' || cur?.kind !== 'video') return null
    const m = cur?.streamSrc?.match(/\/api\/media\/items\/(\d+)\/stream/)
    return m ? Number(m[1]) : null
  }, [cur?.streamSrc, cur?.kind, mode])
  /*
   * BUG-789：门控与状态灯读**同一份** `streamReady`（剧集详情下发，引擎同一判定）。
   * 老后端不下发字段时按「就绪」放行（与 MediaEpisode 契约一致）；详情未到
   * （TG 直流 / 异步加载中）给 null，沿用 probe 判定，不伪造状态。
   */
  // BUG-813：streamReady 必须三态区分。`false` = 待优化（门控预烤）；`true` = 已就绪；
  // `undefined`/缺失（详情未到 / 老后端 / TG 直流）⇒ null ⇒ 走 probe 判定，绝不默认「就绪」。
  // 旧逻辑把 undefined 当 true，导致「字段缺失即冒称已缓存 / 直接放那条未必能放流的实时流」。
  const knownReady = focusedEpisode
    ? focusedEpisode.streamReady === false
      ? false
      : focusedEpisode.streamReady === true
        ? true
        : null
    : null
  /* BUG-866：门控结论里带**投递形态**（`staticReady`）。放行 ≠ 盘上有静态文件，
     播放器必须分开知道这两件事：静态代理的 `/stream` 能原生 4x，live 冷流必须钳 1。 */
  /*
   * ★ 2026-11-10 判据翻转（用户裁定「我需要一种能放 → 流畅播放的模式，而不是打开要么卡顿、
   * 要么在线转码很久无法播放」）：**门控只对「原生解不动」的条目生效**。
   *
   * 原先门控对所有视频条目生效：原生可解的集也要先问 `?probe=1`、没代理就显示「正在优化」
   * 并等一路转码落盘 —— 于是「首播」被压在转码上，那正是用户报的卡顿/无法播放。
   * 门控原本要解决的是 `moov` 在尾部的**转码流**冷启动转圈；直投原文件不成立这条
   * （实测本机 `/raw` 首帧 0.63–0.92s，见 `decodeHealth.ts:64-68`）。
   * 真解不动仍有兜底：`zeroFrameVerdict`（12s 零帧预算 / media error 4）→ 播放器切
   * `compatSrc`（`/stream`）。兜底不是门控，不挡首播。
   */
  const streamReadiness = useStreamReadiness(
    curStreamItemId,
    curStreamItemId != null && !nativePlayable,
    knownReady,
  )

  // 分集列表点击：在**全量** items 内按 itemId 定位（媒体库里 messageId 即 MediaItem.id）。
  // 定位到另一种类型也没关系 —— 上面的 group 会随之切换模式。
  const selectEpisode = (itemId: number) => {
    const idx = items.findIndex((it) => it.messageId === itemId)
    if (idx >= 0 && idx !== index) onIndex(idx)
  }
  const isSelectable = (itemId: number) => items.some((it) => it.messageId === itemId)

  // BUG-444：连播的「即将播放」与预载都按 `autoNext`（可播子集），不是 `nextItem`（全量组）。
  const       nextUp = autoNext
    ? {
        title: autoNext.caption?.trim() || t('player.untitled'),
        poster: autoNext.poster,
        episodeNo:
          autoNext.episodeNo ??
          detail?.episodes.find((e) => e.itemId === autoNext.messageId)?.episodeNo ??
          null,
      }
    : null

  /**
   * BUG-1048：预载地址必须与 `VideoPlayer` 的实际选源逐条对齐。
   *
   * BUG-1047 A 后默认直投 `/raw`，只有后端 `directPlayable === false` 的条目
   * 才从兼容流 `/stream` 起步；旧公式「有 streamSrc 就预热 /stream」会让
   * A/B 槽预热了错误 URL，切段时槽位不命中、readyState 掉回 0，正是用户
   * 看到的读取进度圈。倍速已由 `<video>` 原生承担，不再派生 `?speed=N`。
   */
  /**
   * BUG-1042 回绕预载：末集没有 `autoNext`，但循环开启时下一站就是**链首**。
   * 预载目标按"实际下一步"取，不写死 autoNext，否则回绕永远冷启动。
   */
  const preloadTarget = useMemo(() => {
    if (autoNext) return autoNext
    if (!loopMode || playChain.length <= 1 || posInGroup < 0) return null
    return posInGroup === playChain.length - 1 ? playChain[0] : null
  }, [autoNext, loopMode, playChain, posInGroup])

  /** BUG-1048：下一站的格式先于切段探明；命中缓存时零请求、零等待。 */
  useEffect(() => {
    if (preloadTarget?.kind !== 'video' || preloadTarget.messageId == null) return
    if (!preloadTarget.streamSrc) return
    const id = Number(preloadTarget.messageId)
    if (id === fmtId || peekItemFormat(id)) return
    const controller = new AbortController()
    void fetchItemFormat(id, controller.signal)
      .then(() => setFormatProbeEpoch((n) => n + 1))
      .catch(() => {})
    return () => controller.abort()
  }, [preloadTarget?.key, preloadTarget?.kind, preloadTarget?.messageId, preloadTarget?.streamSrc, fmtId])

  const preloadSrc = useMemo(() => {
    if (!preloadTarget?.src) return null
    const targetFmt = preloadTarget.messageId != null
      ? peekItemFormat(Number(preloadTarget.messageId))
      : undefined
    const targetNative = isBrowserNativePlayable(targetFmt)
    return targetNative ? preloadTarget.src : (preloadTarget.streamSrc ?? preloadTarget.src)
  }, [preloadTarget, formatProbeEpoch])

  /**
   * BUG-491：合并连播的**全局虚拟时间轴**（`|---A---|---B---|`）。
   *
   * 「一个视频」只发生在时间轴层，解码不变。链 = 组内**可播子集**（与 BUG-444 的
   * 自动推进同一口径，无字节的集不可能出现在「一个视频」里）；段长 = 真源时长
   * （BUG-253 唯一真值）裁掉剧集跳过窗口（BUG-417 同源：片头/片尾）后的长度。
   *
   * C-5：缺 `duration` 的段不参与总长、不画边界；**其后各段的全局位置也不可知**
   * ⇒ 已知前缀到此为止（那条段播放时 `curSeg` 找不到 ⇒ 回退单段显示，C-4）。
   * 实测 55 个多集剧集 55/55 时长齐全，主场景零缺口。
   */
  const timelineBase = useMemo(() => {
    if (mode !== 'play') return null
    /*
     * BUG-506：合并轴需要两个前提 —— **用户要连播**，且**链有作品边界**。
     *
     * ① 用户意图。点进来的是「这一个视频」还是「这一整部」，以前没有输入：
     * 剧集页点某一集与点「播放全部」走同一条扩容路径（都把整部剧集塞进 `items`），
     * 于是点单集也得到 23 段 —— 用户报的「单个视频出现无数段」就是它。
     * ② 作品边界。`items` 是调用方传进来的浏览范围，媒体库非剧集页直接把整个
     * 列表传进来 ⇒ 列表相邻（排序的结果）被当成了内容连续。
     *
     * ⇒ 非连播意图不合并（仍可左右切换浏览范围，只是不画进同一根轴）；
     *    无剧集归属不合并。两者各自退化为单段（判据 C-4 同一条退路）。
     */
    if (!continuous) return null
    const workId = cur?.seriesId ?? null
    if (workId == null) return null
    const chain = group.filter((i) => i.seriesId === workId && i.hasBytes !== false)
    if (chain.length <= 1) return null
    const segments: {
      key: string
      start: number
      skipStart: number
      len: number
      label: string
    }[] = []
    let total = 0
    let unknown = false
    for (const it of chain) {
      const dur = it.duration
      if (unknown || dur == null || !(dur > 0)) {
        unknown = true // C-5：其后位置不可知，已知前缀到此为止
        continue
      }
      /*
       * BUG-506：跳过窗口**逐段取自己那一集**的值。
       *
       * 原缺陷：`skipStart` / `skipEnd` 在循环外取一次（＝当前聚焦那一集），
       * 循环内再套给每一段 —— 第 3 集的片头秒数被拿去裁第 7 集，每段长度算错，
       * 全局坐标于是逐段偏移（这就是「时间完全错乱」）。
       *
       * BUG-496 把定义权从剧集下放到单集之后，逐段取值才可能正确；在此之前
       * 「全链共用一个窗口」只是显得自洽。
       */
      const ep = detail?.episodes.find((e) => e.itemId === it.messageId) ?? null
      /*
       * BUG-657A：每集的「可播区间」由该集的不播区间（skipSegments）逆算。
       * 单窗口旧语义（裁头去尾）是此处的退化情形：旧 [s,e] 播放窗口 → 新 gaps [{0,s},{e,dur}]
       * → 可播区间 [{s,e}]，segStart=s、len=e-s，与 BUG-496 逐字一致（零回归）。
       * 多段跳过时 len = Σ(可播段长)，合并连播全局轴自动按「可播总长」拼接（跳过区间被压缩掉）。
       */
      // BUG-753：区间按**播放来源**取 —— 这一段播的是 `it.messageId` 那个文件。
      // 播放区间开关关闭时 skipFor 返回 null ⇒ 本段按整集长度拼接（与播放器全播对齐）。
      const played = computePlayedSegments(skipFor(ep, it.messageId), dur)
      const segStart = played.length ? played[0].start : 0
      if (segStart >= dur || played.length === 0) continue // 可播被吞光：该集在时间轴上无长度
      const len = played.reduce((a, p) => a + (Math.min(p.end, dur) - p.start), 0)
      if (!(len > 0)) continue
      const epNo = it.episodeNo ?? ep?.episodeNo ?? null
      const title = it.caption?.trim() || t('player.untitled')
      segments.push({
        key: String(it.key),
        start: total,
        skipStart: segStart,
        len,
        label: epNo ? t('player.timelineSeg', { n: epNo, title }) : title,
      })
      total += len
    }
    if (segments.length <= 1) return null
    return { total, marks: segments.slice(1).map((s) => s.start), segments }
  }, [group, mode, detail, cur, continuous, t, skipFor])

  /** 当前条目在时间轴上的段（不在 ⇒ 该条回退单段显示，C-4） */
  const curSeg = timelineBase?.segments.find((s) => s.key === curKey) ?? null
  /**
   * 传给播放器的时间轴（BUG-817）：`offset` = 本段在**可播轴**上的基准 `curSeg.start`
   * （跳过已压缩）。播放器据此把 `<video>.currentTime`（源内容轴）换算成可播轴已播秒，
   * 与 `total`（= Σ 各集可播长度）同分母 ⇒ 末尾不再出现 `当前 > 总时长`。
   */
  const timeline: PlayerTimeline | null =
    timelineBase && curSeg
      ? {
          total: timelineBase.total,
          marks: timelineBase.marks,
          offset: curSeg.start,
          segmentLen: curSeg.len,
          segments: timelineBase.segments.map(({ start, label }) => ({ start, label })),
        }
      : null

  /**
   * BUG-491：跨段拖动的落点。同段 = 只改落点（`startAtSec` 变化即 seek，不重建）；
   * 跨段 = 记落点 + `goTo`（`key` 重挂保留，属阶段 2 才去掉），新挂载读到
   * `pendingSeek` 后落到段内秒。
   */
  const [pendingSeek, setPendingSeek] = useState<{ key: string; sec: number } | null>(null)
  const handleTimelineSeek = (g: number) => {
    if (!timelineBase || timelineBase.total <= 0) return
    let target = timelineBase.segments[0]
    for (const s of timelineBase.segments) {
      if (g >= s.start) target = s
      else break
    }
    const local = Math.max(
      target.skipStart,
      Math.min(target.start + target.len, g - target.start + target.skipStart),
    )
    setPendingSeek({ key: target.key, sec: local })
    if (target.key !== curKey) {
      const it = group.find((i) => String(i.key) === target.key)
      if (it) goTo(it)
    }
  }
  const startAtSec = pendingSeek && pendingSeek.key === curKey ? pendingSeek.sec : null

  if (!cur) return null

  const browse = mode === 'browse'
  /** 位置文案：浏览说「第 n 张」，播放在剧集里说「第 n 集」，否则只说位次 */
  const positionText = (() => {
    if (posInGroup < 0 || group.length <= 1) return null
    const n = posInGroup + 1
    if (browse) return t('player.photoPos', { n, total: group.length })
    if (cur.episodeNo) return t('player.episodePos', { n: cur.episodeNo, total: group.length })
    return `${n}/${group.length}`
  })()

  /**
   * ★ BUG-732：「出问题处理没有提醒和处理方式.」
   *
   * 提醒条只在**当前这一集**真的出问题时出现（`error` / `cancelled`），
   * 词与判据都走 `episodePlayState` 的唯一实现 —— 不在这里另写一套 if。
   */
  const curHint = focusedEpisode
    ? playStateHint(focusedEpisode, transcodeFail, cacheTasks, t)
    : null
  const curAlert = curHint && (curHint.state === 'error' || curHint.state === 'cancelled')
  const curReason = focusedEpisode ? (transcodeFail[focusedEpisode.itemId]?.reason ?? null) : null
  const curFixWord = focusedEpisode && transcodeFail[focusedEpisode.itemId]
    ? t('media.episode.transcodeRebuild', undefined, '重建缓存')
    : t('media.recache', undefined, '重新缓存')

  return (
    <div
      className={cn('flex min-h-0 flex-col select-none bg-surface/20', className)}
      data-testid="media-viewer"
      data-message-id={cur.messageId}
    >      {/* 返回行：← 返回 + 标题 + 位置/总数 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 px-3 py-2.5">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-[11px]"
          onClick={onClose}
        >
          ← {t('tg.backToFeed')}
        </Button>
        {/* 图片模式下显式标出「浏览」，避免用户以为在播放 */}
        {browse && (
          <span className="flex shrink-0 items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-fg-mid">
            <ImageIcon className="h-3 w-3" />
            {t('player.browse')}
          </span>
        )}
        <span
          className="min-w-0 flex-1 truncate text-[12px] text-muted"
          data-testid="viewer-title"
        >
          {title || cur.caption?.trim() || t('player.untitled')}
        </span>
        {/* BUG-724：此刻这一集的转码/播放态（处理中/转码失败/出问题）。
            与 Tab 列表是**不同视图**：列表是逐集总览，这里是「正在看这一集」的即时态，
            不构成冗余。判据与词都走 ./media/episodePlayState 的唯一实现（列表灯同份）。 */}
        {focusedEpisode ? (
          <EpisodePlayStateChip
            ep={focusedEpisode}
            transcodeFail={transcodeFail}
            cacheTasks={cacheTasks}
          />
        ) : null}
        {positionText && !hasSeries && (
          <span
            className="shrink-0 text-[11px] tabular-nums text-muted"
            data-testid="viewer-position"
          >
            {positionText}
          </span>
        )}
        {/*
          ★ BUG-490：右栏收起/展开（原「3/5」位置）。

          用户裁定「3/5 位置集的显示带有迷惑性，功能不明，和右栏冲突」——
          这个位置被「第几集/共几集」占着，既不是按钮也不指向任何操作，
          而用户想在这里按的是「把右栏收起来」。现在该位置只放这一个开关，
          位置徽标退到「没有右栏时」才显示（那时它是唯一的位置线索，不冲突）。
        */}
        {/*
          BUG-835：右栏现在恒定存在（统一版式）⇒ 收起开关也恒定存在，不再
          `showEpisodes &&` 门控。位置徽标仍只在「本次播放序列」（无剧集归属）时显示，
          那时它是唯一的顺序线索。
        */}
        <button
          type="button"
          aria-label={t('player.episodes')}
          aria-expanded={!sideCollapsed}
          aria-controls="viewer-side"
          title={t('player.episodes')}
          data-testid="viewer-side-toggle"
          onClick={() => setSideCollapsed((v) => !v)}
          className={cn(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg-mid',
            !sideCollapsed && 'bg-surface-2 text-fg-mid',
          )}
        >
          {/* BUG-636（用户 2026-10-31 第 3 条）：「> ICON 改成菜单 ICON」。
              这颗按钮的功能是「开合右侧面板」，箭头只表达方向、不表达「有一栏
              可以拉开」；换成菜单图标后与侧栏/列表语义一致（同一颗图标在左栏也用于
              展开收起）。折叠与展开**同一个图标**，状态由 `aria-expanded` + 底色表达
              —— 图标本身就代表「这里有一个面板」。 */}
          <Menu className="h-4 w-4" />
        </button>
      </div>

      {/* ★ BUG-732：提醒 + 处置。灯只说「出问题」，既不说是哪种问题，也没有出口。
          这里给一条紧凑条：词 + 副信息（第 N 次 / 重试时间 / 已停止）+ 原因原文
          （有就直出，长 stderr 省略在 title）+ 一个处置按钮。 */}
      {curAlert && focusedEpisode && curHint ? (
        <div
          className="flex shrink-0 items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive"
          data-testid="viewer-play-alert"
          data-state={curHint.state}
        >
          <span className="shrink-0 font-medium" data-testid="viewer-play-alert-word">
            {curHint.word}
          </span>
          {curHint.detail ? (
            <span className="shrink-0 text-destructive/80" data-testid="viewer-play-alert-detail">
              {curHint.detail}
            </span>
          ) : null}
          {curReason ? (
            <span
              className="min-w-0 flex-1 truncate text-destructive/80"
              title={curReason}
              data-testid="viewer-play-alert-reason"
            >
              {curReason}
            </span>
          ) : (
            <span className="min-w-0 flex-1" />
          )}
          <button
            type="button"
            data-testid="viewer-play-alert-fix"
            onClick={() => fixEpisode(focusedEpisode)}
            className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[10.5px] hover:bg-destructive/25"
          >
            {curFixWord}
          </button>
        </div>
      ) : null}
      {fixMsg ? (
        <p
          className="shrink-0 border-b border-border-subtle/60 bg-surface-2/60 px-3 py-1 text-[11px] text-fg-mid"
          data-testid="viewer-play-fix-msg"
        >
          {fixMsg}
        </p>
      ) : null}

      {/* 主体：媒体区 + 分集侧栏 */}
      <div className="flex min-h-0 flex-1">
        {/*
          BUG-416 / BUG-444 / BUG-488：预载目标 = 连播目标 = 播放器真正会请求的 URL，
          由下方 `preloadSrc` 传给 `<VideoPlayer preloadSrc>`。
          ★ BUG-1042：预载不再由本层渲染成"没人接管的隐藏 video"。
          MediaViewer 不卸载但播放器旧实现按 cur.key 重挂载，预载元素与主播放器是两个
          元素，换集时主元素仍 readyState=0/buffered=0（实测冷启动约 2.9s）。
          现在地址传给跨集存活的播放器，由它内部 A/B 槽位直接接管已缓冲元素。
        */}

        {/* 媒体区：黑底居中；‹ › 组内切换收在面板两侧，不再出框 */}
        <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-black">
          {/*
            ★ BUG-490：两侧 ‹ › 浮钮**只留给图片浏览**（browse）。

            用户 2026-10-28 裁定：「下一级上一级应该和播放、暂停一样的功能按钮，
            不是像图片一样在播放中两边的按钮，设计核心疏漏问题。」
            即：视频的跨集切换属于**播放控制**，必须与控制条同级；画面两侧的浮钮
            是「翻图」的形态（图没有控制条，翻页只能贴着画面）。两者不该混用。
          */}
          {browse && many && prevItem && (
            <button
              type="button"
              aria-label={t('player.prevPhoto')}
              onClick={() => goTo(prevItem)}
              data-testid="viewer-prev"
              className="absolute left-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20"
            >
              ‹
            </button>
          )}

          {browse ? (
            <img
              key={String(cur.key)}
              src={cur.src}
              alt={cur.caption || ''}
              className="max-h-full max-w-full rounded-lg object-contain"
              onError={(e) => {
                const img = e.currentTarget
                if (cur.fallbackSrc && !img.dataset.fallback) {
                  img.dataset.fallback = '1'
                  img.src = cur.fallbackSrc
                } else {
                  setImgFailed(true)
                }
              }}
            />
          ) : mode === 'play' ? (
            /*
             * BUG-1048：播放器**恒挂载**，格式探测降级为后台修正。
             * 旧实现在 `fmt === undefined` 时卸载播放器（BUG-795 为避免拿上一集
             * 结论选源而加的闸门），每次切段都会销毁 A/B 双槽缓冲、等 /format
             * 回来再冷启动 —— 正是「跳下一段出现读取进度圈」的根因。
             * 现在结论按 item id 缓存、切段同步可读；取不到按默认直投处理，
             * 不再有 preparing 遮罩/角标，切段窗口保持原生视频的连续感。
             */
            <VideoPlayer
              /* BUG-1042：播放器跨集存活，A/B 槽位才能接管下一集已缓冲元素。
                 key 只跟重播 nonce（onReplaySelf 兜底）走，不再按 cur.key 重挂载。 */
              key={`viewer-player:${replayNonce}`}
              src={cur.src}
              /* BUG-488 选源规则不变；BUG-1042 交给播放器空闲槽预热。 */
              preloadSrc={preloadSrc}
              fallbackSrc={cur.fallbackSrc}
              poster={cur.poster}
              autoPlay
              /* BUG-837：播放完成把事实写进 cache_status（TG 直流条目无 mediaItemId，不打点） */
              itemId={cur.mediaItemId}
              nextUp={nextUp}
              /* BUG-444：连播推进走 `autoNext`（可播子集）；`›` 按钮与 ←/→ 仍是全量组。 */
              onPlayNext={() => autoNext && goTo(autoNext)}
              /* BUG-996：循环模式。默认关 ⇒ 现行 `ended` 链一字不改。
                 BUG-1036（用户 2026-11-15 报「非多选播放点循环，播完跳到下一个视频」）：
                 粒度必须是**本次是否多选进入**（`continuous`），不是浏览链长度。
                 媒体库点**单个**剧集卡片时 `playItems` 会把播放序列扩容成整部可播链
                 （`MediaLibraryPanel.tsx` 的 `openViewer({items: playable})`），若拿
                 `playChain.length` 当「多选」，单条播放就被判成序列播放 ⇒ 开循环后
                 播完走 `onPlayNext` 跳下一集 —— 「循环」被实现成了「连播」。
                 非多选 ⇒ 1（回本条）；多选 ⇒ 链长（段间推进 + 末尾回链首）。
                 见 specs/feature-playback-loop.md §6。 */
              loopMode={loopMode}
              sequenceLength={continuous ? playChain.length : 1}
              onToggleLoop={toggleLoop}
              onReplaySelf={replaySelf}
              onEnded={onSequenceEnd}
              /* BUG-490：跨集切换进控制条（与播放/暂停同级）。判据仍是**全量组**
                 （与 ←/→ 键位、侧栏 `isSelectable` 同一口径）—— 用户手动点一条
                 无字节集去看原因，这条通路必须留着。 */
              onPrev={() => prevItem && goTo(prevItem)}
              onNext={() => nextItem && goTo(nextItem)}
              canPrev={Boolean(prevItem)}
              canNext={Boolean(nextItem)}
              /* BUG-657A：多段不播区间由**单集**定义（单集编辑里设），播放器只执行。
                 feature-play-interval-toggle.md：开关关时 skipFor 返回 null ⇒ 全播。 */
              skipSegments={skipFor(focusedEpisode, cur.messageId)}
              /* 播放区间应用开关：本次整体一个值；无区间的条目按钮禁用。 */
              playIntervalApplied={playIntervalApplied}
              hasPlayInterval={hasPlayInterval}
              onTogglePlayInterval={togglePlayInterval}
              /* BUG-491：合并连播的全局虚拟时间轴 + 跨段落点。
                 当前条目不在已知前缀内（缺 duration / 无字节）时 timeline 为 null，
                 播放器回退单段行为（C-4/C-5）。 */
              timeline={timeline}
              onTimelineSeek={handleTimelineSeek}
              startAtSec={startAtSec}
              spriteUrl={spriteUrl}
              hasVideoTrack={cur.kind === 'video'}
              /*
               * 兼容流（BUG-208）：视频条目解码不支持时自动切服务端实时转码。
               *
               * BUG-434：**不再在这里拼地址**。原写法是
               * `mediaItemStreamUrl(cur.messageId)` —— 但 `messageId` 在 TG 场景下是
               * Telegram 消息号，拼出来的是 `/api/media/items/<tgMsgId>/stream`
               * 这条跨域错位的死链（实测 404）；播放器还因 stream-first 先起在它上面，
               * 白等一轮错误才回退到真正能用的 `/api/tg/file/...`，用户看到的就是
               * 「后台一直在加载、画面还是展示界面」。
               * 现在由调用方用 `streamSrc` 显式声明「我这条有转码流」，TG 不填。
               */
              compatSrc={cur.kind === 'video' ? cur.streamSrc : undefined}
              /* BUG-951：投递形态由调用方显式声明（TG 未缓存 = `online`），播放器不得
                 靠 URL 猜。在线流零帧按远程首字节计时，不按本地 12s 预算停载，
                 也不弹点名 HEVC 的文案。见 specs/feature-playback.md §6。 */
              delivery={cur.delivery ?? 'local'}
              fallbackDelivery={cur.fallbackDelivery}
              /* BUG-866 / BUG-951：**直投是默认、ffmpeg 是兜底**。原生可解（含本机
                 Media Foundation 能解的 HEVC）直出 `/raw`，平滑且保留「跳过区间」；
                 只有命中 `isBrowserNativePlayable` 反向黑名单的容器/编码才从 `/stream`
                 起步。两者均经 compatSrc 互相回落。 */
              nativePlayable={nativePlayable}
              /* BUG-866：这一集的 `/stream` 此刻是**静态代理文件**（Range 直投）还是 live 冷流。
                 静态 ⇒ 播放器放开原生倍速、不再派生 `?speed=N` FRC 变体。 */
              nativeTimeline={streamReadiness.staticReady}
              // BUG-253：真源总时长（来自 `GET /api/media/items/<id>` 的 duration 字段），
              // 播放器据此显示正确总数，不取 live 转码流的瞬时 `video.duration`。
              duration={cur.duration ?? undefined}
              // BUG-254：透传字节态；无字节时播放器渲染专属「无内容 / 未缓存」态，
              // 并给出「重新缓存」入口（按来源定位符重抓）。
              // BUG-261：坐标 = 这一集任一可用来源（主源优先，备用源兜底），
              // 无候选（无 ref 坐标）时隐藏入口而不是给一个必然失败的按钮。
              hasBytes={cur.hasBytes}
              onRecache={
                recacheCandidates.length > 0
                  ? () => {
                      const c = recacheCandidates[0]
                      void recacheFromSource(c.ref, c.source).catch(() => {
                        /* 入队失败静默与既有行为一致：播放器内无错误展示面 */
                      })
                    }
                  : undefined
              }
              /* Q2：转码流与原文件都放不了时，给「用系统播放器打开原文件」入口 */
              onOpenOriginal={cur.localPath ? openOriginal : undefined}
              /* BUG-1047 A / BUG-1044 A：解不动时唯一的合法出口 = 显式生成兼容副本 */
              onNeedPlayableCopy={
                cur.mediaItemId != null && nativePlayable === false ? needPlayableCopy : undefined
              }
              /* BUG-1075：媒体库非原生条目用 probe 结果门控 /stream；无副本时一次
                 必 410 的媒体请求都不发，直接给「生成可播放副本」出口。TG 直流不传。 */
              playableCopyAvailable={
                cur.mediaItemId != null && cur.streamSrc
                  ? streamReadiness.copyAvailable
                  : undefined
              }
            />
          ) : (
            <p className="max-w-[80%] rounded-md border border-white/20 bg-white/5 px-3 py-2 text-center text-xs text-white/85">
              {t('player.unsupported')}
            </p>
          )}

          {browse && many && nextItem && (
            <button
              type="button"
              aria-label={t('player.nextPhoto')}
              onClick={() => goTo(nextItem)}
              data-testid="viewer-next"
              className="absolute right-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20"
            >
              ›
            </button>
          )}

          {imgFailed && (
            <p className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-md border border-white/20 bg-white/10 px-3 py-1.5 text-center text-xs text-white/85">
              {t('tg.decodeFail')}
            </p>
          )}
        </div>

        {!sideCollapsed && (
          /* BUG-835：右栏是播放页**固定版式**，恒定 300px，不许由 `seriesId` 有无决定。
             `hasSeries` 只换「选集」TAB 的数据源：整部剧集（EpisodeList）或本次播放序列。
             BUG-459：右侧由「恒为 300px 列表」改为「300px 两档 TAB」（宽度不变）；
             BUG-490：TAB 顺序「选集 → 介绍」。 */
          <aside
            id="viewer-side"
            className="flex w-[300px] shrink-0 flex-col border-l border-border-subtle/60 bg-surface/30"
            data-testid="viewer-side"
            aria-label={t('player.episodes')}
          >
            <div
              className="flex shrink-0 items-center gap-1 border-b border-border-subtle/60 px-2 py-1.5"
              data-testid="viewer-side-tabs"
            >
            {/*
              ★ BUG-490 反转（2026-11-03 用户裁定）：顺序改为「选集」在前、「介绍」在后，
                且默认选中选集。原因：播放页右栏列表（EpisodeList）的逐集状态灯是
                用户反复报缺失的「视频状态」出口（BUG-721/724/732），首屏即见分集灯，
                才能回答「这一集到底能不能播」。介绍退为第二档、按需展开。
              */}
              <button
                type="button"
                onClick={() => chooseSideTab('list')}
                aria-pressed={sideTab === 'list'}
                data-testid="viewer-tab-list"
                className={cn(
                  'rounded px-2 py-0.5 text-[11px] transition-colors',
                  sideTab === 'list'
                    ? 'bg-accent/15 font-medium text-accent'
                    : 'text-muted hover:bg-surface-2 hover:text-fg-mid',
                )}
              >
                {t('player.episodes')}
              </button>
              <button
                type="button"
                onClick={() => chooseSideTab('info')}
                aria-pressed={sideTab === 'info'}
                data-testid="viewer-tab-info"
                className={cn(
                  'rounded px-2 py-0.5 text-[11px] transition-colors',
                  sideTab === 'info'
                    ? 'bg-accent/15 font-medium text-accent'
                    : 'text-muted hover:bg-surface-2 hover:text-fg-mid',
                )}
              >
                {/* 无现成 key（不新增 i18n 键，见报告「需主控补 key」） */}
                {language !== 'en-US' ? '介绍' : 'Info'}
              </button>
            </div>

            {sideTab === 'list' ? (
              hasSeries ? (
                <EpisodeList
                  title={detail?.title ?? ''}
                  episodes={mainEpisodes}
                  loading={loading}
                  error={error}
                  notFound={notFound}
                  currentItemId={cur.messageId}
                  onSelect={selectEpisode}
                  isSelectable={isSelectable}
                  /* BUG-721：可播放状态灯的两份事实（与剧集详情同源同实现） */
                  transcodeFail={transcodeFail}
                  cacheTasks={cacheTasks}
                  /* BUG-732：出问题/已取消的行给处置（同一动作入口 `fixEpisode`） */
                  onFix={fixEpisode}
                  /* 宽度交给外层 300px 容器；边框由容器承担，避免双线 */
                  embedded
                />
              ) : (
                /* BUG-835：无剧集归属时「选集」= 本次打开的播放序列（`items` 单一真源）。
                   槽位、TAB、宽度与有剧集时完全一致 —— 不另起一套版式。 */
                <div
                  className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5"
                  data-testid="viewer-sequence"
                >
                  {items.map((it, i) => {
                    const on = i === index
                    const label = it.caption?.trim() || t('player.untitled')
                    return (
                      <button
                        key={String(it.key)}
                        type="button"
                        onClick={() => onIndex(i)}
                        aria-current={on ? 'true' : undefined}
                        data-testid="viewer-sequence-item"
                        title={label}
                        className={cn(
                          'mb-1 flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors',
                          on
                            ? 'bg-accent/15 text-accent'
                            : 'text-muted hover:bg-surface-2 hover:text-fg-mid',
                        )}
                      >
                        <span className="shrink-0 tabular-nums opacity-70">{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                      </button>
                    )
                  })}
                </div>
              )
            ) : (
              <div
                className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5"
                data-testid="viewer-info"
              >
                {/* 标题：剧名 / 返回行标题（同一事实，不另造一份） */}
                <p
                  className="truncate text-[12px] font-medium text-fg-strong"
                  title={detail?.title || title || cur.caption?.trim() || t('player.untitled')}
                >
                  {detail?.title || title || cur.caption?.trim() || t('player.untitled')}
                </p>
                {hasSeries ? (
                  <p className="mt-0.5 text-[10px] tabular-nums text-muted">
                    {cur.episodeNo ? t('player.episodeN', { n: cur.episodeNo }) : t('player.browse')}
                  </p>
                ) : null}
                {/* 正文 = 唯一呈现点，左对齐、可滚动、字号一致（不是居中窄条） */}
                <p className="mt-2 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-muted [overflow-wrap:anywhere]">
                  {infoText}
                </p>
                {hasSeries && detail?.description && detail.description.trim() !== episodeText ? (
                  <>
                    <p className="mt-3 text-[11px] font-medium text-fg-strong">
                      {t('media.series.editDesc')}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-muted [overflow-wrap:anywhere]">
                      {detail.description}
                    </p>
                  </>
                ) : null}
              </div>
            )}
          </aside>
        )}
      </div>

      {/*
       * ★ BUG-835 / BUG-836：底部**恒定**是状态底栏，不再渲染剧情正文。
       *
       * 旧 `viewer-text`（96px 居中窄条）在这里按 `!showEpisodes` 保留了一个
       * 「豁免」分支：从媒体库单条视频点击进入时右栏消失，正文只能挤在底部 ——
       * 正是用户反复报的「底部剧情介绍仍然留位 / 统一化没做完」。
       * BUG-459:102/107-109 裁定「撤销底部条」；现在右栏「介绍」TAB 对所有入口
       * 恒定可用，删掉它不丢能力（BUG-149 的顾虑已由右栏承接）。
       * 底部改挂统一状态底栏：播放文件位置 / 缓存进度 / 缓存文件。
       */}
      <PlaybackStatusBar item={cur} cacheTask={curTask} nativePlayable={nativePlayable} />

      {/*
       * 图片轮播带（browse 模式且组内多图）。
       *
       * 为什么必须有：多图剧集（或一次加入的多张图）此前只能靠 ‹ › 一张张翻，
       * 用户无法知道「这组一共几张、还剩哪些」——即「多张图加入后没有完整展示」。
       * 缩略图带把**整组图片一次摆出来**：当前张高亮、点任意一张直接切过去，
       * 位置与顺序一眼可见。
       *
       * 只对图片（browse）出现：视频/音频的顺序导航由分集侧栏承担，
       * 再挂一条缩略带是重复的第二套控件。
       *
       * 缩略图用 `object-cover` 是**刻意**的：48px 的方格里它是「索引」而非内容，
       * 内容由上方大图完整呈现（`object-contain`，绝不裁切）。
       */}
      {browse && group.length > 1 && (
        <div className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-border-subtle/60 bg-black px-3 py-2">
          {group.map((it, i) => {
            const on = String(it.key) === curKey
            return (
              <button
                key={String(it.key)}
                type="button"
                onClick={() => goTo(it)}
                aria-current={on ? 'true' : undefined}
                aria-label={t('player.photoPos', { n: i + 1, total: group.length })}
                title={it.caption?.trim() || t('player.untitled')}
                data-testid="photo-strip-item"
                className={cn(
                  'relative h-12 w-12 shrink-0 overflow-hidden rounded border transition-all',
                  on
                    ? 'border-accent ring-1 ring-accent'
                    : 'border-white/15 opacity-65 hover:opacity-100',
                )}
              >
                <img
                  src={it.poster ?? it.src}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
                <span className="absolute bottom-0 right-0 rounded-tl bg-black/70 px-1 text-[9px] tabular-nums text-white">
                  {i + 1}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
