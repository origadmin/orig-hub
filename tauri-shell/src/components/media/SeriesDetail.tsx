import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../../store/useStore'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CloudOff,
  ExternalLink,
  Film,
  GitMerge,
  Image as ImageIcon,
  Pencil,
  Play,
  Scissors,
  Trash2,
} from 'lucide-react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react'
import type { MediaEpisode, MediaItem, MediaSeriesDetail, MediaTag, ItemFormat } from '../../api/media'
import { backfillContentHashes, getSeriesManifest, patchSeries, recacheSeriesGap, recacheSeriesMissing, splitMediaSeries } from '../../api/media'
import { getCacheTasksForItems, setCacheTaskPriority } from '../../api/tg'
import type { GroupManifest, TgCacheTask } from '../../types'
import { cleanTitle } from '../../lib/titleClean'

/**
 * 方向判定 hook：preload 首帧源图，按实际尺寸判竖/横（v3 `isPortrait` 等价实现；
 * 判据 `h > w`，与 DeckImage/parseDims 同一口径）。加载中默认横形（v3 默认 300×169）。
 */
function useImagePortrait(src: string | undefined) {
  const [portrait, setPortrait] = useState(false)
  useEffect(() => {
    setPortrait(false)
    if (!src) return
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (alive) setPortrait(img.naturalHeight > img.naturalWidth)
    }
    img.src = src
    return () => {
      alive = false
    }
  }, [src])
  return portrait
}

/**
 * 单条组数据（键 + 值），**不可拆分的最小单元**（BUG-630）。
 *
 * 必须整体参与父容器的 `flex-wrap`：拆开会让「视频」落在上一行、「10」落在下一行，
 * 值失去键就变成孤立的数字。`whitespace-nowrap` 保证键值不被折断。
 */
function SeriesFact(props: { label: string; value: string | number; mono?: boolean }) {
  return (
    <div className="flex shrink-0 items-baseline gap-1 whitespace-nowrap">
      <dt className="text-muted">{props.label}</dt>
      <dd className={props.mono ? 'font-mono tabular-nums text-fg-mid' : 'text-fg-mid'}>
        {props.value}
      </dd>
    </div>
  )
}

import {
  attachEpisodeSource,
  fetchItemFormat,
  listMediaItems,
  mediaItemUrl,
  mediaThumbUrl,
  switchEpisodeSource,
  detachEpisodeImage,
  detachEpisodeSource,
  moveEpisode,
  seriesKindLabelKey,
} from '../../api/media'
import {
  coverFit,
  episodeCacheStatus,
  episodeRecacheCandidates,
  fmtDuration,
  hasMediaBytes,
  parseSourceRef,
  recacheFromSource,
  sourceLabelKey,
  sourceMessageUrl,
  sourceQualityText,
} from '../../lib/mediaSources'
import { fmtDate } from '../../lib/tgmedia'
import {
  episodeDescriptionIsSeriesLevel,
  episodeRowTitle,
  episodeSlotLabel,
  isPhotoEpisode,
  partitionEpisodes,
  resolveSeriesCover,
  shouldRenderEpisodeDescription,
  showSeasonHeaders,
} from '../../lib/episodePresentation'
import { cancelCoverJob, requestVideoPoster } from '../../lib/poster'
import { Deck, type DeckFrame } from './Deck'
import { EpisodeEditPanel } from './EpisodeEditPanel'
import { SeriesEditPanel } from './SeriesEditPanel'
import { EpisodeImagePickerDialog } from './EpisodeImagePickerDialog'
import { Lightbox, type LightboxItem } from './Lightbox'
import { TagToken } from './TagToken'
import { CoverImage } from './CoverImage'
import { Button, TONE_VARIANT } from '../ui/button'
import { RowCheckbox } from '../ui/selection-bar'
import { useTranslation } from '../../i18n'
import { seriesLabel } from '../../lib/displayTitle'

/**
 * 剧集介绍折叠阈值（像素）：超过该高度才给「展开 / 收起」（照抄 `SeriesHero.tsx` 的
 * `DESC_CLAMP_PX`，R4 口径一致 —— 短介绍挂一个折叠按钮是噪音）。
 */
const DESC_CLAMP_PX = 64

/**
 * BUG-528 / BUG-533：来源的**内容指纹** = 短 hash，**只此一项**。
 *
 * 为什么不再拼文件属性（BUG-533 修正）：文件属性已由 `sourceQualityText` 负责输出
 * （大小 / 分辨率 / 码率 / 时长），两个函数都拼 ⇒ 同一行里同一属性出现两次，
 * 用户判「展示内容重复」。
 *
 * 职责边界：
 * - 指纹 = **身份**（「两个源是不是同一份内容」）⇒ 只给 hash 前 12 位；
 * - 画质串 = **属性**（「这份内容多大、多清晰、多长」）⇒ 全部文件属性。
 *
 * `contentHash` 由后端下发（`EpisodeSourceRef.contentHash`）；未算 hash 时返回空串，
 * 调用方退 `#itemId`（仍然唯一，不会与别的源撞）。
 */
function sourceFingerprint(s: { contentHash?: string | null }): string {
  return s.contentHash ? s.contentHash.slice(0, 12) : ''
}

/** `t` 的最小形状（只用到 key + 插值，不引 i18n 内部类型）。 */
type TFn = (key: string, vars?: Record<string, string | number>) => string

/**
 * BUG-549 判据①②：来源行的**身份段**文案。
 *
 * 有 hash ⇒ `内容 <12 位>`；无 hash ⇒ `hash 未计算`。
 * **绝不退 `#itemId`**：itemId 是行号，不是内容身份 —— 拿它冒充指纹会让
 * 「两个源是不是同一份内容」变成永远答不出来的问题（用户原话：「文件唯一性证明
 * 无法判断」「屡教不改」）。
 */
function fingerprintText(s: { contentHash?: string | null }, t: TFn): string {
  const h = sourceFingerprint(s)
  return h ? t('media.source.fingerprint', { hash: h }) : t('media.source.fingerprintUnknown')
}

/**
 * BUG-549 判据⑤：来源行的**来源段**文案（来自哪个频道、哪条消息）。
 *
 * TG 源：`<频道名> #<消息号>`；频道名缺失（旧库没记 / `dialog_cache` 没这行）时
 * 只给 `#<消息号>` —— 消息号是 `ref` 里就有的事实，不必猜。
 * 本地源：`本地`（`source.local`），没有频道与消息号可言。
 */
function sourceOriginText(
  s: { source?: string | null; chatTitle?: string | null; messageId?: number | null; ref?: string | null },
  t: TFn,
): string {
  if (s.source !== 'tg') return t('source.local')
  const parts: string[] = []
  const title = s.chatTitle?.trim()
  if (title) parts.push(title)
  // 后端已解析好 `messageId`；老后端没有该字段时退回自己拆 `ref`（只读兜底，不改口径）。
  const msgId = s.messageId ?? (s.ref ? Number(s.ref.split(':')[1]) : NaN)
  if (Number.isFinite(msgId)) parts.push(`#${msgId}`)
  return parts.length > 0 ? parts.join(' ') : t('source.tg')
}

/**
 * BUG-549 判据⑥：多源**关系**判定 —— 「这些来源是不是同一份内容」。
 *
 * 判据只能是 `contentHash`：标题属于剧集、文件名可被改，都不携带内容身份。
 * - 全部来源都有 hash 且唯一 ⇒ `same`（同一内容 N 个来源，N = 来源数）；
 * - 全部有 hash 且有 ≥2 个不同值 ⇒ `diff`（不同内容，「切源」才有意义）；
 * - 有任何一条没算 hash ⇒ `null`（**不判**）—— 把「不知道」说成「不同内容」
 *   会让用户以为库里存了两份，那是在编造结论。
 */
function sourceRelation(items: { contentHash?: string | null }[]): 'same' | 'diff' | null {
  if (items.length < 2) return null
  const hashes = items.map((s) => s.contentHash).filter((h): h is string => !!h)
  if (hashes.length !== items.length) return null
  return new Set(hashes).size === 1 ? 'same' : 'diff'
}

/** 统一的灯箱状态（设计 §2.3）：items 的范围**收敛到传入数组**（R6） */
interface LightboxState {
  items: LightboxItem[]
  index: number
  isPhotoOnly: boolean
  /** 集级挂图灯箱的归属集（null = 图册，摘除语义不同） */
  episodeId: number | null
}

/**
 * 剧集详情**容器** —— 形态 = **左右主从（左选集 / 右单集显示与编辑）**。
 *
 * 规范真源：`docs/design/media-episode-image-handover-2026-09-28.md`
 * （用户 2026-09-29 拍板进产品：「最基础的，左右布局，跑马灯」）：
 *   - **左栏** = 剧集总览（海报/标题/标签/剧集级操作）+ **选集器**（§2.5 原话：
 *     「集选择应该在所有(剧集)的左栏」）。
 *   - **右栏** = 当前单集**显示与编辑**（§2.5 原话：「右边作为单集显示编辑」）；
 *     本集图组 = **stacked deck 折叠跑马灯**（§6.1：折叠效果只留右栏）。
 *   - **标题单行省略**（§6.2：标题控制宽度一行显示，超出处理）。
 *
 * 原手风琴形态（PRD 方案 A「两区一态」）由本形态取代；`EpisodeBoard` /
 * `EpisodeExpanded` / `SeriesHero` 上的能力（编辑 / 挂图 / 多源 / 上移下移 /
 * 移除 / 播放 / 前往条目 / 重缓存 / 灯箱 / 标签 / 合并 / 删除 / 导出）逐一迁入。
 *
 * **注意（BUG-183）**：迁移清单曾**漏列「剧集介绍」**，导致该能力（`SeriesHero` 的
 * 剧集介绍展示 + 展开/收起 + 编辑入口）在重构后一度缺失，BUG-183 已补回。
 * ⇒ **按清单逐项核对会漏项** —— 核对须以组件实际能力为准，不能只看清单是否勾完。
 * 所有对话框的状态仍归本容器。
 */
export function SeriesDetail(props: {
  detail: MediaSeriesDetail
  tags: MediaTag[]
  /** 从第 index 集开始播放（整季作为一个播放组，支持 ←/→ 切换） */
  /**
   * 播放入口。`continuous` 区分用户的连播意图（BUG-506）：
   * `true` = 「播放全部」（要一串视频当一个视频，进度条合并成贯通全局轴）；
   * 缺省 = 打开**这一集**（单段进度条，`items` 仍提供左右切换的浏览范围）。
   */
  onPlay: (index: number, continuous?: boolean) => void
  onRemoveEpisode: (ep: MediaEpisode) => void
  onDeleteSeries: () => void
  /** 打开「合并到…」对话框 */
  onMerge: () => void
  /* BUG-576：onBack 已删 —— 返回按钮迁页面标题行（ContextBar）最左侧并套标题按钮
     标准（buttons.md §1.1），动作体经 filesActions 注册表接线（MediaLibraryPanel）。 */
  onChanged: () => void
  onError: (msg: string) => void
  /** 跳到「内容视图」并聚焦该条目（能力 #11 新增，PRD §2.4） */
  onGotoItem?: (itemId: number) => void
  /**
   * 「在 TG 中查看」（BUG-305）：应用内跳到 TG 插件面板并定位来源消息。
   *
   * 入口出现在三处：选集器行、来源块主版本行、每个备用源行 —— 只有来源自身
   * 能解释定位符（tg + 可解析 ref）时渲染。由 `MediaLibraryPanel` 接线：
   * 设 store 正向焦点 `pendingTgFocus` + `navigate('tg')`（不离开应用）。
   */
  onViewInTg?: (coords: { chatId: number; messageId: number }) => void
  /** 就地新建标签（与 `TagPicker.onCreate` 同契约） */
  onCreateTag: (name: string) => Promise<number | null>
  /**
   * BUG-415 拆分对话框逐源预览：点「预览」打开该来源条目（应用内播放器）。
   * 多源错误合并拆回前，必须先看清「哪个源是真正的第 2 集」才能正确勾选。
   */
  onPreviewSource?: (itemId: number) => void
  /**
   * BUG-539：跨视图焦点（条目 id）。「去媒体库查看」命中剧集内的一条视频时，
   * 打开剧集详情并把右栏停在这一集 —— 用户点的是一条内容，停在第一集等于又跳错一次。
   */
  initialFocusItemId?: number | null
}) {
  const { t } = useTranslation()
  const { detail, tags, onError, onChanged } = props

  const [focusedEpisodeId, setFocusedEpisodeId] = useState<number | null>(() =>
    props.initialFocusItemId != null
      ? (props.detail.episodes.find((e) => e.itemId === props.initialFocusItemId)?.id ?? null)
      : null,
  )
  /**
   * BUG-539：跨视图焦点变化时（同一面板再次收到「去媒体库查看」）重新定位。
   * prop 给的是**条目 id**（流水线手里只有 ref → item），这里翻成**分集 id** ——
   * 两者不是一个 id 空间，直接塞进去会聚焦到别的集（或聚焦不到）。
   */
  useEffect(() => {
    if (props.initialFocusItemId == null) return
    const epId = props.detail.episodes.find((e) => e.itemId === props.initialFocusItemId)?.id
    if (epId != null) setFocusedEpisodeId(epId)
  }, [props.initialFocusItemId, props.detail.episodes])
  const [editingSeries, setEditingSeries] = useState(false)
  /** BUG-537：主图选择对话框开关 + 保存中（保存中禁用候选，防重复提交）。 */
  const [coverPickOpen, setCoverPickOpen] = useState(false)
  const [coverSaving, setCoverSaving] = useState(false)
  /**
   * 单集内联编辑面板的开关（BUG-197）。**默认 false**：剧集内页是浏览/播放主战场，
   * 编辑是显式二次动作。打开方式见 `openEdit`；关闭走面板内自带的「保存/取消」按钮
   * （面板内 onSaved/onClose 已包好 toggle）。与 `editingSeries` 同款门控。
   */
  const [editingEpisode, setEditingEpisode] = useState(false)
  const [editNonce, setEditNonce] = useState(0)
  /** 编辑本集区块引用（「编辑介绍」按钮滚动定位用） */
  const editBlockRef = useRef<HTMLDivElement>(null)
  const [attachingEpisodeId, setAttachingEpisodeId] = useState<number | null>(null)
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  /**
   * 剧集介绍展示位（BUG-183）：`SeriesHero` 的「介绍展示 + 展开/收起 + 编辑入口」
   * 在重构迁入本组件时漏搬，此处补回。`descOverflowing` 只在介绍真的超过折叠阈值时
   * 才给「展开 / 收起」（与 `SeriesHero` 同款：短介绍挂按钮是噪音）。
   */
  const descRef = useRef<HTMLParagraphElement>(null)
  const [descOverflowing, setDescOverflowing] = useState(false)
  const [descExpanded, setDescExpanded] = useState(false)
  /**
   * BUG-593（2026-10-30 第五次裁定）：左栏「选集 / 简介」Tab 切换。
   *
   * 默认**选集** —— 这一页的任务是选集播放（用户原话「选集器才是核心，设计播放」）。
   * 两者此前上下堆叠、抢同一份高度：632 竖向预算里各分到约 160 ⇒ 选集器只剩 4–5 行。
   * Tab 之后同一时刻只占一份高度，选集器拿满。
   */
  const [leftTab, setLeftTab] = useState<'episodes' | 'intro'>('episodes')
  /**
   * BUG-593：来源框折叠态，默认**折叠**（1 行）。
   *
   * 用户 2026-10-30 原话：「预览不论展开与否，都应该要显示。还有设置成播放主的那个
   * 按钮（这个放展开好像没问题，虽然是核心功能，但使用频次不会高）」。
   * ⇒ 折叠态 = `主 · 指纹 · 画质 · 源 · [预览][展开]`；
   *    展开态 = 3 行（身份+动作 / 画质串 / 路径+坐标）+ 备用源列表（含 `设为主源`）。
   */
  const [sourceOpen, setSourceOpen] = useState(false)

  const { playEps, photoEps } = partitionEpisodes(detail)

  /**
   * BUG-279：每集的缓存任务态（按 ref 索引）。未缓存分集据此展示「排队中 / 下载中 /
   * 上次失败（原因）/ 已取消 / 已完成但无字节」。与字节态（`hasMediaBytes`）分别判定后
   * 再合并渲染。**一次批量请求覆盖全部分集**——逐集 N+1 会触发 BUG-241 的请求爆炸
   * （请求数随分集数线性增长），故此处只发一个 `by-item?refs=…` 请求。
   */
  const [cacheTasks, setCacheTasks] = useState<Record<string, TgCacheTask | null>>({})
  /** BUG-574：快照里是否有活跃任务（queued/running）——驱动本页任务态轮询。 */
  const [hasActiveCacheTask, setHasActiveCacheTask] = useState(false)
  /** 一次批量刷新全部分集的任务态（优先下载等操作后重新同步，避免手改本地 state）。 */
  const refreshCacheTasks = useCallback(() => {
    const refs: string[] = []
    for (const ep of detail.episodes) {
      const r = episodeRecacheCandidates(ep)[0]?.ref
      if (r && !refs.includes(r)) refs.push(r)
    }
    if (refs.length === 0) {
      setCacheTasks({})
      setHasActiveCacheTask(false)
      return
    }
    getCacheTasksForItems(refs)
      .then((tasks) => {
        setCacheTasks(tasks)
        // BUG-574：活跃任务在场 ⇒ 轮询续命；全终态 ⇒ 停表（零空转）。
        setHasActiveCacheTask(
          Object.values(tasks).some(
            (t) => !!t && (t.status === 'queued' || t.status === 'running'),
          ),
        )
      })
      // BUG-574：取不到 ≠ 没有 —— 失败保留 last-known 快照（BUG-343 口径），
      // 不把全部任务态清空成「未缓存」；下次轮询/操作会重试。
      .catch(() => {})
  }, [detail])
  useEffect(() => {
    refreshCacheTasks()
  }, [refreshCacheTasks])
  /**
   * BUG-574：剧集详情的任务态必须与在传下载同拍。下载面板/状态弹窗走事件链是活的，
   * 本页原先是一次性快照 ⇒「详情说失败/未缓存、下载面板进度在走」的矛盾源。
   * 有活跃任务在场时 5s 轮询（与 TgPanel 同节拍），批次到终态自动停；
   * `hasActiveCacheTask` 同值 setState 被 React 短路，effect 不会每拍重建。
   */
  useEffect(() => {
    if (!hasActiveCacheTask) return
    const timer = window.setInterval(() => refreshCacheTasks(), 5000)
    return () => window.clearInterval(timer)
  }, [hasActiveCacheTask, refreshCacheTasks])

  /**
   * 组清单（D22-A② / BUG-296）：剧集详情的「缺集灰条」数据源。
   *
   * 与 `missingCount`（无字节分集数）**互补而非重复**：后者只数**已存在**的分集，
   * 前者还能报出「连条目都没有 / 已登记未编入」的缺失序号 —— 那正是 BUG-296 的核心态。
   * 低频动作（随详情变化拉一次），不进轮询路径。
   */
  const [manifest, setManifest] = useState<GroupManifest | null>(null)
  useEffect(() => {
    let alive = true
    setManifest(null)
    getSeriesManifest(detail.id)
      .then((m) => {
        if (alive) setManifest(m)
      })
      .catch(() => {
        if (alive) setManifest(null)
      })
    return () => {
      alive = false
    }
  }, [detail.id, detail.episodeCount])

  /**
   * 「优先下载」= 把该集的缓存任务提到队首（当前任务跑完后下一个跑它），**不抢占**、
   * 不弃单（缓存下载无断点续传，抢占会丢弃当前条目已下字节 —— 故不做立即打断）。
   * 再次点击 = 取消优先，回到 FIFO。priority 单一真源（引擎 cache_task.priority）。
   */
  const togglePreferEpisode = (task: TgCacheTask | null) => {
    if (!task) return
    const top = (task.priority ?? 0) <= 0
    setCacheTaskPriority(task.id, top ? { top: true } : { priority: 0 })
      .then(() => refreshCacheTasks())
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
  }

  /**
   * 单层剧集（R7）：唯一集**默认聚焦**；否则聚焦第一集 —— 左选右看形态下
   * 右栏必须有内容，空右栏是设计空白而非信息。
   */
  const singleEpisode = detail.episodeCount === 1 && playEps.length === 1 ? playEps[0].id : null
  const effectiveFocusedId =
    focusedEpisodeId ?? singleEpisode ?? detail.episodes[0]?.id ?? null
  const cur =
    effectiveFocusedId != null
      ? detail.episodes.find((e) => e.id === effectiveFocusedId) ?? null
      : null

  /**
   * BUG-514：**备用源** = `cur.sources` 去掉当前这一条本身。
   *
   * `cur.sources` 是「该集的全部来源」，包含正在播的那一条；而下面那个 `<ul>` 的
   * 语义是「可切换 / 可摘除的**别**的来源」。不过滤时单来源剧集会把主版本再列一遍
   * —— 同一个来源同一句话出现两次，一条给「切为主版本」（本来就已是主版本），
   * 一条给「摘除」（把正在播的来源摘掉）。用户报的「来源浏览」问题就是这个重复。
   */
  const altSources = (cur?.sources ?? []).filter((s) => s.itemId !== cur?.itemId)

  // BUG-573：来源行的**容器/编码**（HEVC/H.264、MP4/Matroska…）。分辨率/码率/大小/
  // 时长已由 BUG-113 的 `EpisodeSourceRef` 下发（`sourceQualityText` 渲染），但这两项
  // 只有 ffprobe 能采集 —— 引擎 `/format` 端点缓存式下发；ffprobe 缺失降级
  // `available:false` ⇒ 这里静默无数据（插件形态的可选依赖，绝不报错打扰）。
  const [itemFormats, setItemFormats] = useState<
    Record<number, NonNullable<ItemFormat['format']>>
  >({})
  const formatIdsKey = cur
    ? [cur.itemId, ...altSources.map((s) => s.itemId)].join(',')
    : ''
  useEffect(() => {
    if (!formatIdsKey) return
    let alive = true
    Promise.all(
      formatIdsKey
        .split(',')
        .map(Number)
        .map(async (id) => [id, await fetchItemFormat(id)] as const),
    )
      .then((entries) => {
        if (!alive) return
        const next: Record<number, NonNullable<ItemFormat['format']>> = {}
        for (const [id, f] of entries) if (f.available && f.format) next[id] = f.format
        setItemFormats(next)
      })
      .catch(() => {
        /* 降级契约：拉不到就没有徽标 */
      })
    return () => {
      alive = false
    }
  }, [formatIdsKey])
  /** 来源行的格式前缀（`HEVC · mp4 · `）；无数据空串，与画质串无缝衔接 */
  const formatPrefix = (id: number): string => {
    const f = itemFormats[id]
    const parts: string[] = []
    if (f?.codec) parts.push(String(f.codec).toUpperCase())
    if (f?.container) parts.push(f.container)
    return parts.length > 0 ? `${parts.join(' · ')} · ` : ''
  }

  /**
   * BUG-549 判据⑥：本集「这些来源是不是同一份内容」。
   *
   * 只看 `contentHash`（标题属于剧集、文件名可改，都不携带内容身份）。
   * `null` = 判不了（不足 2 条 / 有条目没算 hash）—— 不渲染任何结论，
   * 绝不把「不知道」写成「不同内容」。
   */
  const relation = cur ? sourceRelation([cur, ...altSources]) : null

  /**
   * BUG-549：本集来源里**缺 hash 的条目就地补算**（fire-once-per-item）。
   *
   * 为什么要有这一步：后端 `POST /api/media/hashes/backfill` 的能力早就在，
   * 但全仓**零前端调用点**（BUG-420 只在引擎启动时跑过一次，其后新入库的条目
   * 永远没有 hash）—— 用户 2026-10-29：「来源 hash 仍然没有显示……屡教不改」。
   * 打开剧集详情就补这一集的 3~5 个文件，秒级；**已尝试过的条目不再试**
   * （`hashTriedRef` 防环：补完 `onChanged` 刷新 → 还没算完 → 不再发第二次）。
   * 失败静默（hash 缺失只影响展示，不该弹错误打断浏览）。
   */
  const hashTriedRef = useRef<Set<number>>(new Set())
  const missingHashIds = cur
    ? [cur, ...altSources]
        .filter((s) => !s.contentHash && !hashTriedRef.current.has(s.itemId))
        .map((s) => s.itemId)
    : []
  useEffect(() => {
    if (missingHashIds.length === 0) return
    for (const id of missingHashIds) hashTriedRef.current.add(id)
    let alive = true
    backfillContentHashes(missingHashIds)
      .then((rep) => {
        // 只有真补上了才刷新；`missingFile` 的条目文件不在盘上，补不了，
        // 反复刷新只会白转一圈。
        if (alive && rep && rep.hashed > 0) props.onChanged()
      })
      .catch(() => {})
    return () => {
      alive = false
    }
    // missingHashIds 由 cur/altSources 派生（本 effect 的输入），不单列依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingHashIds.join(',')])

  /* BUG-611：主版本行的 t.me 外链按钮移除（右上角不再并列两颗按钮），
     `curTgUrl` 随之删除 —— 坐标段已给出 ref，跳转走 `curTgAt` 应用内入口。 */
  /**
   * BUG-305：当前集的 TG 源坐标（应用内跳转用）。
   * 解析不出 ⇒ null ⇒ 不渲染入口（坐标段退化为纯文本）。
   */
  const curTgAt = cur ? parseSourceRef(cur.ref, cur.source) : null

  // 换剧集时清空所有编辑态 —— 否则上一部剧的面板会「挂着」新剧的数据。
  useEffect(() => {
    setFocusedEpisodeId(null)
    setEditingSeries(false)
    setEditingEpisode(false)
    setEditNonce(0)
    setAttachingEpisodeId(null)
    // BUG-404 / BUG-517：离开/切换剧集时，面包屑回落到「剧名」（集级信息由聚焦时写入）。
    // 写入的是清洗后的剧名，禁止原始标题（含绝对禁止内容）进入面包屑。
    useStore.getState().setFilesCrumb(cleanTitle(detail.title).text)
    setLightbox(null)
    setDescExpanded(false)
  }, [detail.id])

  /**
   * 介绍是否超折叠阈值 —— 只在 `detail.description` / 当前 Tab 变化时重测
   * （与 `SeriesHero` 同款）。
   *
   * BUG-593：简介迁进 Tab 后，默认 Tab 是「选集」⇒ 段落**未挂载**，
   * 首次 effect 读到 `descRef.current === null`，`descOverflowing` 永远是 false，
   * 切到「简介」时展开按钮就不出现了。把 `leftTab` 加进依赖，切过去挂载后再量一次。
   */
  useEffect(() => {
    const el = descRef.current
    setDescOverflowing(el != null && el.scrollHeight > DESC_CLAMP_PX + 4)
  }, [detail.description, leftTab])

  /** 播放下标必须相对 `detail.episodes`（父层 `episodesToItems` 用的是全量序列） */
  const playEpisode = (ep: MediaEpisode) => {
    props.onPlay(detail.episodes.indexOf(ep))
  }

  /**
   * 多来源时的**来源选择**（此前是暗箱）：一集有多个可缓存来源时，按钮直接取
   * `episodeRecacheCandidates(ep)[0]` 入队 —— 界面既不显示会走哪个源，也没有别的
   * 选择。现在改为：单来源直接缓存；**多来源先让用户选**，选完再入队。
   */
  const [sourcePick, setSourcePick] = useState<{
    ep: MediaEpisode
    candidates: Array<{ source: string; ref: string }>
  } | null>(null)

  /**
   * 重新缓存某一集（BUG-080；判据 BUG-261 重写；来源选择 BUG-220）。
   *
   * 旧判据绑「当前主源」——主源 local、备用源 tg 时按钮永久禁用且不解释原因。
   * 新判据 = 这一集是否有**任一**可用来源（引擎下发的 `hasRecacheableSource` /
   * 本地按主源+备用源推导）：命中后优先用主源 ref，主源不可用（local / ref 缺失）
   * 则直接用备用源 ref 下发，不再要求用户先「切换来源」再重缓存。
   *
   * **多个来源时不再暗箱取 [0]**：弹出来源选择，让「走哪个源」显式可控。
   */
  const recacheEpisode = (ep: MediaEpisode) => {
    const cands = episodeRecacheCandidates(ep)
    const cand = cands[0]
    if (!cand) {
      // 无任何可缓存坐标：入口必须解释原因，不得静默（BUG-261 判据 4）
      onError(t('media.episode.recacheNoRoute', { source: t(sourceLabelKey(ep.source)) }))
      return
    }
    // 多个来源 ⇒ 先让用户选（此前静默取 [0]，用户无法知道会走哪个源）。
    if (cands.length > 1) {
      setSourcePick({ ep, candidates: cands })
      return
    }
    recacheFromSource(cand.ref, cand.source)
      .then(() => onError(t('media.episode.recacheQueued')))
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
  }

  /** 选定来源后入队（来源选择弹窗的确认动作）。 */
  const recacheFrom = (cand: { source: string; ref: string }) => {
    setSourcePick(null)
    recacheFromSource(cand.ref, cand.source)
      .then(() => onError(t('media.episode.recacheQueued')))
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
  }

  /** 剧集级「补缺」（BUG-261）：缺失 = 无字节的分集数；随详情数据派生，N 随夹具实时变化 */
  const missingCount = detail.episodes.filter((ep) => !hasMediaBytes(ep)).length
  /** 补缺请求在途标记（防重复点击；单请求原子入队，无需前端循环） */
  const [cachingMissing, setCachingMissing] = useState(false)
  /**
   * 「缓存缺失 N 集」（BUG-261）：一次点击 → 引擎原子端点把全部缺失集入队。
   * 成功后复用任务入队提示模式（全局 toast）透出 enqueued / skipped 计数；
   * skipped 明细来自后端（无来源的缺失集），照数透出不静默。
   */
  const cacheMissingEpisodes = () => {
    if (cachingMissing || missingCount === 0) return
    setCachingMissing(true)
    recacheSeriesMissing(detail.id)
      .then((r) => {
        onError(
          t('media.series.cacheMissingQueued', {
            enqueued: r.enqueued,
            skipped: r.skipped.length,
          }),
        )
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setCachingMissing(false))
  }

  /**
   * 组清单**真缺口**（D22-A② / BUG-296）：`gap` = 未编入数 − 挂图数（先减图片）。
   *
   * 与 `missingCount` 的区别见 `manifest` 注释 —— 这里补的是**连条目都没有 /
   * 已登记未编入**的序号（`missing` + `registered_unslotted`），挂图不算。
   */
  const gapCount = manifest?.gap ?? 0
  const [cachingGap, setCachingGap] = useState(false)
  /** 一键补缓存真缺口：一次请求（引擎原子端点），挂图已由后端排除。 */
  const cacheGap = () => {
    if (cachingGap || gapCount === 0) return
    setCachingGap(true)
    recacheSeriesGap(detail.id)
      .then((r) => {
        onError(t('media.series.cacheGapQueued', { enqueued: r.enqueued }))
        // 入队后组清单可能变化（新条目登记），刷新一次。
        return getSeriesManifest(detail.id).then(setManifest)
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setCachingGap(false))
  }

  /**
   * 人工**拆剧**（D22-A⑥ / BUG-292 误并出口）：把选中条目移入新建手工剧集。
   *
   * 组键统一（D22-A①）后「同频道同名幂等同一部」，误并的唯一出口就是这个动作。
   * 不做自动冲突弹窗 —— 只在用户显式点「拆分剧集」时进入。
   */
  const [splitOpen, setSplitOpen] = useState(false)
  const [splitSelected, setSplitSelected] = useState<number[]>([])
  const [splitTitle, setSplitTitle] = useState('')
  const [splitting, setSplitting] = useState(false)
  const toggleSplitSelect = (itemId: number) => {
    setSplitSelected((prev) =>
      prev.includes(itemId) ? prev.filter((x) => x !== itemId) : [...prev, itemId],
    )
  }
  const submitSplit = () => {
    if (splitting || splitSelected.length === 0) return
    const title = splitTitle.trim()
    if (title.length === 0) {
      onError(t('media.series.splitTitleRequired'))
      return
    }
    setSplitting(true)
    splitMediaSeries(detail.id, splitSelected, title)
      .then((r) => {
        onError(t('media.series.splitDone', { moved: r.moved }))
        setSplitOpen(false)
        setSplitSelected([])
        setSplitTitle('')
        onChanged()
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSplitting(false))
  }

  /** 打开集级挂图灯箱（范围 = **本集** `images`，R6） */
  const openEpisodeLightbox = (ep: MediaEpisode, index: number) => {
    const imgs = ep.images ?? []
    if (imgs.length === 0) return
    setLightbox({
      items: imgs.map((img) => ({
        src: img.poster ?? mediaItemUrl(img.itemId),
        alt: ep.title ?? '',
        itemId: img.itemId,
      })),
      index,
      isPhotoOnly: false,
      episodeId: ep.id,
    })
  }

  /** 打开图册灯箱（范围 = **本组** photo 分集，R6） */
  const openPhotoLightbox = (index: number) => {
    if (photoEps.length === 0) return
    setLightbox({
      items: photoEps.map((ep) => ({
        src: ep.poster ?? mediaItemUrl(ep.itemId),
        alt: ep.title ?? '',
        itemId: ep.itemId,
      })),
      index,
      isPhotoOnly: true,
      episodeId: null,
    })
  }

  /** deck 上的放大入口：photo 集进图册灯箱，视频集进集级挂图灯箱 */
  const openFocusLightbox = (ep: MediaEpisode, index: number) => {
    if (isPhotoEpisode(ep)) openPhotoLightbox(Math.max(0, photoEps.indexOf(ep)))
    else openEpisodeLightbox(ep, index)
  }

  /** 改数据后的统一收尾：成功则通知父层刷新，失败则走 `onError`（不静默） */
  const applyChange = (run: () => Promise<unknown>) => {
    void run()
      .then(() => onChanged())
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
  }

  /**
   * BUG-537：主图候选 = 本剧里**有 poster** 的分集（按 `itemId` 去重）。
   *
   * 只列有图的：没有 poster 的条目选上去会得到一个空封面 —— 候选列表本身就是
   * 「哪些能用」的答案，不给选不到的东西。
   */
  const coverCandidates = (() => {
    const seen = new Set<number>()
    const out: MediaEpisode[] = []
    for (const ep of detail.episodes) {
      if (!ep.poster || seen.has(ep.itemId)) continue
      seen.add(ep.itemId)
      out.push(ep)
    }
    return out
  })()

  /**
   * BUG-537：写主图。`itemId = null` ⇒ 显式清除（回退自动推导：photo 优先 → 首集）。
   *
   * 落库后必须 `onChanged()` 重取详情 —— 只改本地 state 的话，刷新一次就回退，
   * 用户会再次报「改了没用」（这正是本档之前的形态：根本没有写入口）。
   */
  const saveCover = (itemId: number | null) => {
    if (coverSaving) return
    setCoverSaving(true)
    void patchSeries(detail.id, { coverItemId: itemId })
      .then(() => {
        setCoverPickOpen(false)
        onChanged()
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setCoverSaving(false))
  }

  /*
   * BUG-113 缺口 5：「挂载备用源」在界面上原本**根本不存在** ——
   * `attachEpisodeSource` 早已在 `api/media.ts` 定义，全前端零调用。
   * 于是用户只能「切主」，既不能把库里同内容的另一版挂上来，也不能摘（摘后来补了）。
   *
   * 候选 = 库里**尚未归属任何剧集/来源/挂图**的视频（`unassigned` 的判据是
   * `ZERO_CLAIM_SQL`，与归集范围同一真源）。不新造端点：一个动词一个端点，
   * 这里只消费既有的 `GET /api/media/items?kind=video&unassigned=1`。
   */
  const [attachOpen, setAttachOpen] = useState(false)
  const [attachCandidates, setAttachCandidates] = useState<MediaItem[]>([])
  const [attachBusy, setAttachBusy] = useState(false)
  const toggleAttach = () => {
    if (attachOpen) {
      setAttachOpen(false)
      return
    }
    setAttachOpen(true)
    setAttachBusy(true)
    listMediaItems({ kind: 'video', unassigned: true, limit: 50 })
      .then((r) => setAttachCandidates(r.items))
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setAttachBusy(false))
  }
  const attachSource = (epId: number, itemId: number) => {
    setAttachOpen(false)
    applyChange(() => attachEpisodeSource(epId, itemId))
  }

  /** 切换主版本（显式按钮，不再隐式改数据 —— 设计 §9） */
  const switchSource = (ep: MediaEpisode, itemId: number) =>
    applyChange(() => switchEpisodeSource(ep.id, itemId))

  /** 摘除一张集级挂图：只摘关联，图片条目留在资料库 */
  const detachImage = (epId: number, itemId: number) =>
    applyChange(() => detachEpisodeImage(epId, itemId))

  /**
   * 摘除一个**备用源**：只摘关联行，条目本身留在资料库（可再挂别集或当散片）。
   *
   * 与 `detachImage` 是**两个不同的动作**（BUG-182）：备用源走
   * `DELETE /episodes/:id/sources/:item_id`，挂图走 `.../images/:item_id`。
   * 两者混用会表现为「点了摘除，备用源还在、挂图却被删」。
   */
  const detachSource = (epId: number, itemId: number) =>
    applyChange(() => detachEpisodeSource(epId, itemId))

  const gotoItem = (ep: MediaEpisode) => {
    if (props.onGotoItem) props.onGotoItem(ep.itemId)
    else onError(t('media.episode.recacheQueued'))
  }

  /**
   * 打开本集编辑面板（BUG-197）。已打开时幂等；新打开会把视口滚到表单位置。
   * 不动 `editNonce`：表单内部草稿在挂载时一次性初始化，幂等打开复用同一实例即可。
   */
  const openEdit = () => {
    // BUG-628：编辑入口回到动作条后**常驻可见**（不再随介绍区一起消失）。
    // 常驻就必须可关：编辑态下再点是「收起」，否则是一颗看得见、按了没反应的死按钮。
    if (editingEpisode) {
      closeEdit()
      return
    }
    setEditingEpisode(true)
    // 等 React 把面板挂上去再滚——否则 `editBlockRef.current` 还指着空节点
    setTimeout(() => editBlockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }
  /** 关闭本集编辑面板（不改数据）：把 nonce +1 让下次打开时草稿从头来 */
  const closeEdit = () => {
    setEditNonce((v) => v + 1)
    setEditingEpisode(false)
  }
  /** 保存成功 → 容器重取详情 + 退出编辑态回到浏览态 */
  const handleEditSaved = () => {
    onChanged()
    setEditingEpisode(false)
  }

  const attachingEp = attachingEpisodeId == null
    ? null
    : detail.episodes.find((e) => e.id === attachingEpisodeId) ?? null

  const kindLabel = (k: string): string => t(seriesKindLabelKey(k))

  const cover = resolveSeriesCover(detail)
  /**
   * BUG-593：封面方向决定**概览块**的排法（竖 ⇒ 左右，横 ⇒ 上下），
   * 但**动作行**（合并/拆分/选封面/编辑/删除）的位置不随它变 —— 见 `series-actions`。
   * 判据 `h > w`，与 `focusPortrait` / `DeckImage` 同一口径。
   */
  const coverPortrait = useImagePortrait(cover ?? undefined)
  const showSeasons = showSeasonHeaders(detail)

  /* BUG-612：选集行不再渲染时长格（时长是 media_item 的来源数据，集只输出集序），
     故 BUG-427 的 `durCellCh` 等宽预留随之移除 —— 它服务于已被删除的那一列。 */
  /** 总时长（非照片集、有时长的各集之和）—— 剧集级聚合值（BUG-605 概览数据表）。 */
  const totalDurationSec = detail.episodes.reduce((s, ep) => {
    if (isPhotoEpisode(ep) || ep.duration == null) return s
    return s + ep.duration
  }, 0)
  /** 已缓存集数（有字节的分集）—— 剧集级聚合值（BUG-605 概览数据表）。 */
  const cachedEpCount = detail.episodes.filter((ep) => hasMediaBytes(ep)).length
  /** 来源分布（各集主来源的聚合计数）—— 剧集级聚合值（BUG-605 概览数据表）。 */
  const srcLocalCount = detail.episodes.filter((ep) => !ep.source || ep.source === 'local').length
  const srcTgCount = detail.episodes.filter((ep) => ep.source === 'tg').length

  /** 当前聚焦集的本集图组帧：集图（poster）为底 + 挂图（images）依次入列 */
  const focusFrames: DeckFrame[] = cur
    ? [
        ...(cur.poster ? [{ src: cur.poster }] : []),
        ...(cur.images ?? []).map((img) => ({
          src: img.poster ?? mediaItemUrl(img.itemId),
        })),
        ...(!cur.poster && !(cur.images ?? []).length && isPhotoEpisode(cur)
          ? [{ src: mediaItemUrl(cur.itemId) }]
          : []),
      ]
    : []

  /** deck 框形方向判定（v3 rightPane：`isPortrait(cur.item?.poster)` 的等价实现 ——
      竖图剧 170×302 竖版大卡，横图 300×169；以首帧实际尺寸为准） */
  const focusPortrait = useImagePortrait(focusFrames[0]?.src)

  /* BUG-608（用户 2026-10-31 第 4 条）：右栏预览框必须是**视频内抽帧**，
     不是入库海报 / 挂图。
     用户原话：「之前视频有抽帧功能,显示视频内的图片,只是没有图片保存而已」——
     抽帧能力就在 `lib/poster`（`requestVideoPoster`：seek + canvas 抓帧 + 落
     dataUrl，运行时出图、不落盘），卡片墙（MediaCard / SeriesCard）一直在用，
     唯独右栏预览框吃的是 `focusFrames[0]`（海报 / 挂图）⇒ 它随主源切换而变化
     的只有「哪张挂图」，画面内容本身不是这一集的画面。
     现在：视频 + 有字节 ⇒ 抽帧（seek 1s）；照片集走原图；无字节不抽（BUG-250：
     `/raw` 对无字节条目 404，发请求只会拿到失败）。
     主源切换 = `cur.itemId` 变化 ⇒ effect 重跑 ⇒ 旧任务 `cancelCoverJob` 取消。 */
  const [focusProbe, setFocusProbe] = useState<{ src: string; w: number; h: number } | null>(null)
  const focusCanProbe = !!cur && !isPhotoEpisode(cur) && hasMediaBytes(cur)
  useEffect(() => {
    setFocusProbe(null)
    if (!cur || !focusCanProbe) return
    const key = `ep-focus-${cur.itemId}`
    let alive = true
    void requestVideoPoster(key, mediaItemUrl(cur.itemId), 1, 640).then(
      (p) => {
        if (alive) setFocusProbe({ src: p.dataUrl, w: p.width, h: p.height })
      },
      () => {
        /* 抽帧失败（超预算 / 解码失败）⇒ 保持 `null`，回退到海报 / 占位，
           不把「抽不到」显示成「没有画面」。 */
      },
    )
    return () => {
      alive = false
      cancelCoverJob(key)
    }
  }, [cur?.itemId, focusCanProbe])

  /** 预览框宽高比：以**抽帧的实际像素**为准；抽帧未就绪时按海报方向估
      （竖版海报 ⇒ 9:16，其余 16:9）。框高恒定 300 ⇒ 宽 = 300 × 比例。 */
  const focusAspect = focusProbe
    ? focusProbe.w / focusProbe.h
    : focusPortrait
      ? 9 / 16
      : 16 / 9

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* BUG-476e：原「标签编辑条」整块拆除 —— 标签编辑唯一入口 = `SeriesEditPanel`
          （title/description/year/tags 一次提交，R10）。此块是第二入口，且其「保存」
          按钮只做 `setEditingTags(false)` 从未提交过（坏行为 + 重复语义）。 */}

      {/* 返回与剧集级操作（合并/导出/删除）已并入媒体库主区**唯一**的
          `<header>` 工具条（MediaLibraryPanel 详情态分支）——
          页面只允许一条工具条（用户 2026-09-29 裁定：两条 = 设计缺陷）。 */}

      {/*
        左右主从：左 340px（总览 + 选集器）/ 右自适应（单集显示与编辑）。
        `< 1100px` 退化为上下堆叠（壳 minWidth=900 —— 交接文档 §4：900 窗口下
        两左列 + 340 后右栏仅余 ~160px，必须单列退化，v3 已实测）。
      */}
      <div className="grid min-h-0 flex-1 grid-cols-1 items-start gap-4 overflow-y-auto p-4 pt-3 min-[1100px]:grid-cols-[340px_1fr] min-[1100px]:overflow-hidden">
        {/* ============ 左栏：总览 + 选集器 ============ */}
        <aside className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-surface p-3 min-[1100px]:h-full min-[1100px]:min-h-0">
          {/* BUG-476d：返回是**导航**不是动作，但外观必须归队 —— 上一版做成裸文字
              链接（muted + ‹），悬在卡片顶部与整体按钮语言脱节，用户判「怪怪的、
              和整体样式不一致」。BUG-269 映射表已裁定「返回 → secondary（outline）」，
              此处回归该裁定：标准 Button + ArrowLeft 图标，仍置卡片顶部、封面之上
              （位置语义 = 导航，不与下方动作争权重）。testid `series-back` 保留。 */}
          {/*
            BUG-511：返回与播放全部**同一行**。

            用户 2026-10-29 截图标注：返回在左上、旁边那一行右端是空的，而播放全部
            漂在封面右上角（视觉上掉到第二行、贴着海报）——「两个框正确，错误都标出来了」。
            BUG-495 把播放全部放到「封面右上角」，在窄栏里必然与返回**换行**，于是
            「导航在左、主操作在右」这种最普通的一条工具带被拆成两行。现在合成一行：
            导航靠左、主操作靠右，封面回到纯展示（既不是按钮也不承载动作）。

            BUG-529（2026-10-29 用户当场裁定，**推翻本档此前的「封面覆盖钮」方案**）：
            原话「原本是想在『缓存缺失 0 集』左边，但是放在返回右边目前也没问题。
            **放在图上是完全错误的回退**」。⇒ 播放入口留在这一行；封面**永远**不叠播放覆盖钮
            （BUG-486 已撤过一次，这是第二次否决）。

            BUG-532（同日再报）：我按「放在返回右边」把容器改成 `gap-2`、把按钮降成
            `secondary` —— **那本身就是破坏**（用户：「之前的正确样式和位置被破坏」）。
            正确形态就是 BUG-511 落地版：`justify-between`（返回左端 / 播放全部右端）
            + `primary` 实心（一屏唯一主操作，`buttons.md` §4）。位置可接受 ≠ 可以顺手改样式。

            2026-10-29 同日第二次裁定（原话「播放全部 → N 集位置、N 集放右边：取代」）：
            播放全部**离开顶栏**，落到选集器头部「N 集」所在行左端（原「N 集」的展位）、
            「N 集」计数右移到行尾；顶栏那颗由新位**取代** —— 本行只留返回。
            样式不变（`primary` 实心），testid `series-play-all` 不变。
          */}
          {/* BUG-557（2026-10-29 提案 1，supersede BUG-476d/511/532 的「独立一行」）：
              「返回」迁入**标题行左端**（见下方 `series-title` 行），不再单占一行。
              导航贴标题（位置的起点）语义更顺，与 `buttons.md` §1「标题与功能按钮同行」
              同构；样式沿用 BUG-269「返回 → secondary(outline)」，尺寸对齐标题行 `sm`。 */}
          {/* 总览海报：宽高比 ≥ 16:9 + self-start（§3.1.1 / BUG-171 根因 2 沿用）。
              封面 = **纯展示**：不叠播放覆盖钮（BUG-486 撤过一次、BUG-529 用户 2026-10-29
              再判「放在图上是完全错误的回退」—— 两次否决，别再试第三次）。 */}
          {/*
            BUG-593（第五次修正）：**概览块随封面方向换形，动作行不换位**。

            - 竖素材（h > w）⇒ 封面 110×196 在左、信息在右（左右布局）。
              用户 2026-10-30 原话：「短剧 · 2026 · 视频 12 · 图片 3 · 1 季，
              **标签都放右边，改成左右布局**」。
            - 横素材 ⇒ 封面整宽 16:9 + 信息在下（上下布局）。用户「横屏素材（16:9）没问题」。

            封面恒为**纯展示** —— 不叠播放覆盖钮（BUG-486 撤过一次、BUG-529 用户再判
            「放在图上是完全错误的回退」，两次否决）。
            底部动作行（合并/拆分/选封面/编辑/删除）在两个形态下位置逐像素不变，
            见下方 `series-actions`（用户：「位置需要不变，不应该随排版变」）。
          */}
          {/*
            BUG-605（框 1）：**标题独立成行并放大**。
            旧形态把剧名塞在封面右侧 194px 窄列里（`text-[15px]`，与封面同行），
            标题的可用宽度被图片吃掉。现在标题单独占一行、放大到 18px；
            右端承载 BUG-606 迁来的「播放全部」—— 用户给的「改位置」分支，
            原话即「放独立出来标题右边」。
          */}
          {/* 用户 2026-10-31 第 1、2 条：标题行**恒定 h-8**，让「播放全部」与标题
              同行同高 —— 此前按钮 `sm`(32px) 直接撑在 24.75px 的标题文本行旁边，
              行被撑高 ⇒ 按钮下沿压到下方区块边线（第 2 条的「边框和横条重叠」）。
              现在容器高度 = 按钮高度（都是 32），标题在行内垂直居中，
              下方间距由父容器 `gap` 提供，按钮不再溢出。
              边框样式**不动**：`buttons.md` §3 要求按钮必须有边框/显式变体底色，
              `primary` 实心本身就满足，用户问「所有边框样式是否需要调整」的答案是
              —— 不需要，本次只修几何，不改边框语言。 */}
          <div className="flex h-8 items-center gap-2" data-testid="series-title-row">
            <h3
              className="min-w-0 flex-1 truncate text-[18px] font-semibold leading-snug text-fg-strong"
              title={detail.title}
              data-testid="series-title"
            >
              {detail.title}
            </h3>
            {/* BUG-606（框 3）：播放全部 **离开 Tab 行** → 独立标题行右端。
                移动的是位置，不是样式：仍是 `primary` 实心（一屏唯一主操作），
                testid `series-play-all` 不变。
                高度与容器严格一致（`h-full`），不靠 size token 猜 32/28。 */}
            {playEps.length > 0 ? (
              <Button
                variant={TONE_VARIANT.primary}
                size="sm"
                className="h-full shrink-0 gap-1"
                onClick={() => {
                  const first = playEps[0]
                  if (first) props.onPlay(detail.episodes.indexOf(first), true)
                }}
                title={t('media.series.playAllHint')}
                data-testid="series-play-all"
              >
                <Play className="h-3.5 w-3.5" />
                {t('media.series.playAll')}
              </Button>
            ) : null}
          </div>
          {/*
            BUG-605（框 2）：**竖版剧集图放大 + 右侧数据填充**。
            用户 2026-10-30 原话：「放大剧集图(纵向格式),修补右边数据太空填充」。
            竖素材封面 110×196 → **150×267**（仍 9:16，去掉 `maxHeight` 夹紧，
            让它按 9:16 自然长高）；右侧列原先只有一行元信息、下方 195×145 全空，
            现在改为**组数据键值表**（类型 / 年份 / 视频 / 图片 / 季 / 总时长 /
            已缓存），空白由数据吃满。横素材形态不变（整宽 16:9 + 信息在下）。
            封面恒为**纯展示** —— 不叠播放覆盖钮（BUG-486 撤过一次、BUG-529 用户
            再判「放在图上是完全错误的回退」，两次否决）。
          */}
          <div
            className={coverPortrait ? 'flex items-start gap-3' : 'flex flex-col gap-2'}
            data-testid="series-overview"
            data-cover-orientation={coverPortrait ? 'portrait' : 'landscape'}
          >
            <div
              className={
                coverPortrait
                  ? 'relative w-[150px] shrink-0 overflow-hidden rounded-lg bg-surface-2'
                  : 'relative aspect-video w-full overflow-hidden rounded-lg bg-surface-2 self-start'
              }
              style={coverPortrait ? { aspectRatio: '9 / 16' } : undefined}
              data-testid="series-cover"
            >
              {cover ? (
                <CoverImage
                  src={cover}
                  alt={detail.title}
                  fit={coverFit(detail.coverKind)}
                  className="h-full w-full"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center text-muted">
                  {detail.kind === 'album' ? (
                    <ImageIcon className="h-8 w-8" />
                  ) : (
                    <Film className="h-8 w-8" />
                  )}
                </span>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {/* 标签（BUG-632，用户 2026-10-31 第 6 条）：
                  「TAG 标记也应该属于上面,放图片下面,左右布局放右边类型说明上面」。
                  横版封面时它在图片下方、竖版封面时它在图片右侧 —— 两种形态都是
                  **类型说明之上**，且恒定横向排列（不再跟在本表末尾当尾巴）。 */}
              {detail.tags.length > 0 ? (
                <div className="flex flex-wrap gap-x-1.5 gap-y-1" data-testid="series-hero-tags">
                  {detail.tags.map((tag) => (
                    <TagToken key={tag.id} name={tag.name} />
                  ))}
                </div>
              ) : null}
              {/*
                组数据说明（BUG-605 → BUG-630 重排）。
                BUG-630（用户 2026-10-31 第 4 条）：「横屏下的类型 视频 图片这些说明
                不需要一行一个,不然占用太多行了」。旧实现是 `flex-col` 的键值表，
                8 个事实各占一行（实测 8×17.8px = 143px 全被文字吃掉）。
                现在改为**横向流式 chip**：容器 `flex-wrap`，每对「键 值」是一个
                不可拆的 inline 单元 —— 宽则一行摆多个，窄则自然换行，事实不丢、
                行数由可用宽度决定而不是由字段数决定。
                `series-meta` testid 保留在本容器上（既有验收以它作信息列锚点）。
              */}
              <dl
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11px] leading-none"
                data-testid="series-meta"
              >
                <SeriesFact label={t('media.series.factKind')} value={kindLabel(detail.kind)} />
                {detail.year ? (
                  <SeriesFact label={t('media.series.factYear')} value={detail.year} />
                ) : null}
                <SeriesFact label={t('media.series.factVideo')} value={detail.videoCount ?? 0} />
                <SeriesFact label={t('media.series.factPhoto')} value={detail.photoCount ?? 0} />
                <SeriesFact label={t('media.series.factSeason')} value={detail.seasonCount} />
                {totalDurationSec > 0 ? (
                  <SeriesFact
                    label={t('media.series.factDuration')}
                    value={fmtDuration(totalDurationSec)}
                    mono
                  />
                ) : null}
                <SeriesFact
                  label={t('media.series.factCached')}
                  value={`${cachedEpCount}/${detail.episodes.length}`}
                />
                {/* 来源分布：各集主来源的聚合，与「已缓存」是两件事（来源 ≠ 有无字节）。 */}
                <SeriesFact
                  label={t('media.series.factSource')}
                  value={`${t('source.local')} ${srcLocalCount} · ${t('source.tg')} ${srcTgCount}`}
                />
                {/* 入库日期：0 / 缺省时 `fmtDate` 返回空串（不显示 1970），故整项不渲染。 */}
                {fmtDate(detail.createdAt) ? (
                  <SeriesFact
                    label={t('media.series.factCreated')}
                    value={fmtDate(detail.createdAt)}
                    mono
                  />
                ) : null}
              </dl>
            </div>
          </div>

          {/*
            BUG-631（用户 2026-10-31 第 5 条）：**剧集级功能键独立成行、放在 TAB 之上**。
            原话「当前图标太小了。不行就把这些功能按钮放TAB上面,单独一行吧」。

            上一版（BUG-617）为消除「按钮压住 TAB 横线」把 5 颗按钮从 28px 压到 24px
            （`h-6 w-6` + 14px 图标）——压线的病根是**共用一行**，降尺寸只是把症状压小，
            代价是图标小到认不出（用户当场判定不可接受）。现在两件事一起解决：
              ① 按钮**离开** TAB 行 —— 不再与 Tab 的下划线争同一行的垂直空间；
              ② 尺寸**回升并加大**（32px 键、16px 图标），因为这一行只放它们。
            位置：TAB 之上（`series-actions` 仍是同一 testid，能力一个不丢）。
            删除仍是末位 + `danger`（破坏性动作靠右隔离）。
          */}
          <div className="flex h-9 items-center justify-end gap-1" data-testid="series-actions-row">
            <div
              className="flex shrink-0 flex-nowrap items-center gap-1"
              data-testid="series-actions"
            >
              <Button
                variant={TONE_VARIANT.secondary}
                size="xs"
                className="h-8 w-8 shrink-0 px-0"
                onClick={props.onMerge}
                title={t('media.series.mergeHint')}
                aria-label={t('media.series.merge')}
                data-testid="series-merge"
              >
                <GitMerge className="h-4 w-4" />
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="xs"
                className="h-8 w-8 shrink-0 px-0"
                onClick={() => {
                  setSplitSelected([])
                  setSplitTitle('')
                  setSplitOpen(true)
                }}
                title={t('media.series.splitHint')}
                aria-label={t('media.series.split')}
                data-testid="series-split"
              >
                <Scissors className="h-4 w-4" />
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="xs"
                className="h-8 w-8 shrink-0 px-0"
                onClick={() => setCoverPickOpen(true)}
                title={t('media.series.coverPickHint')}
                aria-label={t('media.series.coverPick')}
                data-testid="series-cover-pick"
              >
                <ImageIcon className="h-4 w-4" />
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="xs"
                className="h-8 w-8 shrink-0 px-0"
                onClick={() => setEditingSeries(true)}
                title={t('media.series.editMeta')}
                aria-label={t('media.series.editMeta')}
                data-testid="series-edit"
              >
                <Pencil className="h-4 w-4" />
              </Button>

              <Button
                variant={TONE_VARIANT.danger}
                size="xs"
                className="h-8 w-8 shrink-0 px-0"
                onClick={props.onDeleteSeries}
                title={t('media.series.deleteHint')}
                aria-label={t('media.series.delete')}
                data-testid="series-delete"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/*
            左视图切换（选集 / 简介）。
            BUG-631：动作组已迁到上一行 ⇒ 本行只剩 Tab，`flex-1` 占位也不需要了。
            Tab 仍 `h-full + border-b-2`（下划线贴行底），行高 32 保持视觉节奏不变。
          */}
          <div
            className="flex h-8 items-center gap-3 border-b border-border-subtle/60"
            data-testid="series-view-tabs"
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'episodes'}
              onClick={() => setLeftTab('episodes')}
              data-testid="series-tab-episodes"
              className={`flex h-full items-center border-b-2 text-[12px] ${
                leftTab === 'episodes'
                  ? 'border-accent font-semibold text-fg-strong'
                  : 'border-transparent text-muted hover:text-fg-mid'
              }`}
            >
              {t('media.series.tabEpisodes', { n: detail.episodes.length })}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'intro'}
              onClick={() => setLeftTab('intro')}
              data-testid="series-tab-intro"
              className={`flex h-full items-center border-b-2 text-[12px] ${
                leftTab === 'intro'
                  ? 'border-accent font-semibold text-fg-strong'
                  : 'border-transparent text-muted hover:text-fg-mid'
              }`}
            >
              {t('media.series.tabIntro')}
            </button>
          </div>

          {leftTab === 'intro' ? (
          <>
          {/*
            剧集介绍展示位（BUG-183 补回）：`SeriesHero` 曾承载「剧集介绍展示 + 展开/收起
            + 编辑入口」，重构迁入 `SeriesDetail` 时**漏搬**（迁移清单本身漏列了「剧集介绍」，
            故按清单核对永远核不出来）。设计文档 V7 定档：位置「在标签之后、动作之前」。
            非空恒渲染（**绝不用首集介绍 `cur.description` 兜底**）；空态给可编辑空位。

            BUG-593（第五次修正）：本块只在「简介」Tab 下渲染（默认 Tab = 选集）。
            `编辑` 入口迁到卡片**底部动作行**（`series-actions`）—— 用户 2026-10-30：
            「选封面 · 编辑 … 都放在右下角，位置需要不变，不应该随排版变」。
            本块标题行只留「展开 / 收起」。
          */}
          <div className="flex flex-col gap-1.5">
            {/*
              BUG-535：**介绍内容单列，禁止任何同行占位**。
              旧实现把「正文 + 编辑 + 展开」塞进一个 `flex` 行：正文被两颗按钮挤压宽度，
              而介绍是**要整行读的内容**，动作是**对内容的操作** —— 两者不能同行。
              现在的分层：标题行（区块标题 + 动作，符合 buttons.md §1「标题与动作同行」）
              / 正文行（独占整行 `w-full`，无任何按钮）。
              标签文案改用「剧集介绍」（与右栏「本集介绍」同族）—— 「编辑介绍」是动作名，
              当区块标题读起来像命令。
            */}
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[12px] font-medium text-fg-strong"
                data-testid="series-desc-label"
              >
                {t('media.episode.sectionDescSeries')}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                {/* BUG-593：`编辑` 已迁到卡片底部动作行（`series-edit`）——
                    同一动作只留一个入口。空态的可点占位区（`series-desc-edit`）保留，
                    它是**空态的填充物**而不是第二颗编辑按钮（文案也不同）。 */}
                {descOverflowing ? (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((v) => !v)}
                    /* BUG-269（2026-10-13 复报）：同一页面里两个「展开/收起」控件
                       （本按钮 vs 选集器头部 `episode-picker-collapse`）此前一绿一灰、
                       一 accent 一 muted，用户「展开按钮点击下部展开和视频右边显示稍微
                       不一样」。统一为同一套 disclosure 外观（下方那个为准）。 */
                    className="rounded px-1.5 py-0.5 text-[12px] font-normal text-muted hover:bg-surface-2 hover:text-fg-mid"
                    data-testid="series-desc-toggle"
                  >
                    {descExpanded ? t('media.series.descShowLess') : t('media.series.descShowMore')}
                  </button>
                ) : null}
              </div>
            </div>
            {detail.description ? (
              /* BUG-535：正文独占整行（`w-full`），同行没有任何按钮。 */
              <p
                ref={descRef}
                style={!descExpanded ? { maxHeight: DESC_CLAMP_PX, overflow: 'hidden' } : undefined}
                className="w-full whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[12.5px] leading-relaxed text-muted"
                data-testid="series-description"
              >
                {detail.description}
              </p>
            ) : (
              /* BUG-526：介绍是内容，编辑入口贴着内容本身 —— 空态给可点占位区，
                 不再渲染「＋ 添加剧集介绍」独立按钮（把编辑表达成「新建按钮」是语义错位）。
                 BUG-535：占位区同样独占整行，同行无其它按钮。 */
              <button
                type="button"
                onClick={() => setEditingSeries(true)}
                title={t('media.series.editMeta')}
                className="w-full self-start rounded border border-dashed border-border-subtle/70 px-2 py-1.5 text-left text-[12px] text-muted hover:border-accent/50 hover:text-fg-mid"
                data-testid="series-desc-edit"
              >
                {t('media.descEmptySeries')}
              </button>
            )}

          </div>
          </>
          ) : (
          <>

          {/* BUG-536：详情页**不再渲染图册**（用户多次判定为错误实现，要求「显示必删」）。
              这里不是折叠/隐藏，是删除 —— 详情页已有封面（视觉主体）、选集器（结构主体）、
              每集挂图（分集内），图册是第三份「这部剧里有什么」，且分组键对用户不可见不可操作。
              组件与后端 `album` 字段保留（其它入口可用），只裁掉本页的显示。 */}

          {/* 总览操作（规范 v3 leftPane：编辑剧集 + 标签，置于总览块内）。
              合并/导出/删除是**本剧集实体**的操作 ⇒ 必须落在实体表面（此卡），
              禁止上提到页面工具栏（工具栏 = 库级语义；用户 2026-09-29 裁定）。 */}
          {/*
            BUG-262 拍板 A（2026-10-10）+ BUG-369 复报（2026-10-22）：
            「▶ 播放全部」**从未落地** —— 全仓原本搜不到 `series-play-all`
            / `播放全部`，左栏一个播放入口都没有，而唯一播放在右栏。
            用户 2026-10-22 原话：「现在右边播放是错误,左边缺少播放也是错误」——
            两个状态同时为错，目标态就是**播放归左栏**。

            语义与 BUG-262 裁定逐字一致：
            - 起点 = **首个可播集**（不是第一个 episode —— 图片集不进播放序列 P6，
              也未必有字节；`playEps[0]` 才是用户心里那个「第 1 集」）；
            - 连播能力早已存在（`MediaLibraryPanel.playItems` 会把选中项扩成整部
              剧集），所以这里是**入口**不是新能力；
            - 与右栏 `episode-play` 的区分：右栏文案改「从本集开始播放」（BUG-262
              追加解读 ①：两者文案必须可区分，否则同一命令两个同文案主按钮）。
          */}
          {/*
            BUG-476e（2026-10-28，用户「右上角不是有导出吗？有什么区别？」+「布局逻辑乱七八糟」）：
            动作区按**归属**重裁 —— 前几轮败在把重排当设计，这轮先裁决每颗按钮去哪：
            - 播放全部 → 封面右下角（媒体通识：海报即播放入口）；编辑 → 标题行
              （编辑对象 = 这张总览卡的内容）；两者见上方对应块。
            - 导出：**删卡片级入口**。它打开的就是右上角库级导出（同一个
              `ExportPreviewDialog`），唯一差别是预勾当前剧 —— 伪差异不构成第二颗按钮
              （一语义一入口；用户 2026-10-28）。
            - 标签编辑：**删卡片级入口**。`SeriesEditPanel` 本就含 tags（R10 一次提交），
              原顶部独立标签条是第二入口且其「保存」从未提交过（坏行为）。
            - 余下的合并 / 拆分（结构调整功能集，相邻）与删除（破坏）是**低频实体操作**，
              收进卡片底部一条安静行（ghost 小字 + 危险色末位），与日常动作分离。
            testid：series-actions / series-merge / series-split / series-delete 保留；
            series-export / series-tag-edit 随入口拆除（verify 脚本已同步更新）。
          */}
          {/* 动作行迁到本卡**底部**（BUG-593 第五次修正）—— 见下方 `series-actions`。 */}

          {/* 选集器：全部分集（含 photo 集，标注「图」；图片集不进播放序列 P6）。
              「缓存缺失 N 集」（BUG-261）：剧集级补缺入口 —— 一次点击把全部无字节
              分集的可缓存来源入队（引擎原子端点，1 个请求）。刻意放在选集器头部
              （N 随列表实时派生），**不进右栏来源块**（BUG-265 刚收口的信息/控件
              两层门控，补缺是剧集级动作，不属于单集来源展示）。N=0 时禁用。 */}
          {/* 选集器头部（2026-10-29 用户裁定「播放全部 → N 集位置、N 集放右边：取代」）：
              「播放全部」落到本行**左端**（原「N 集」的展位），「N 集」计数右移到**行尾**；
              顶栏那颗由本颗**取代**（见上方顶栏注释）。样式沿用 BUG-532 形态
              （`primary` 实心 + Play 前缀），起点 = 首个可播集（BUG-262 判据不变）。
              「缓存缺失 N 集」（BUG-261）保持剧集级补缺入口，仍在本行。
              「收起」控件按同一裁定删除 —— 播放选集区不应有折叠（列表恒展开；
              BUG-269 的双 disclosure 矛盾随之消失，介绍区 `series-desc-toggle` 不受影响）。 */}
          {/* 头部行已并入上方 Tab 行（BUG-593）：「播放全部」在 Tab 行右端，
              「缓存缺失 N 集」并入下方缺口条 —— 这一行不再单独存在。 */}
          {/*
            BUG-593（第五次修正）：**缺口条**把两个「缺」指标合并成一条。

            ① `series-recache-missing`（无字节分集数，BUG-261）
            ② `series-recache-gap` / `series-gap-bar`（组清单真缺口，BUG-296）

            合并理由：它们在说同一件事（这部剧缺了什么），分两行就是两处琥珀色噪音。
            用户 2026-10-30 否掉「缺字节 N」占着 Tab 行 —— 它原来**恒渲染**（N=0 时禁用态），
            Tab 行里就永远挂着一条琥珀色。现在：两者都为 0 ⇒ **整条不渲染**。
            能力一个都没丢 —— 两颗按钮都在这条里（`N` 随数据实时派生）。
          */}
          {missingCount > 0 || (manifest != null && manifest.total > 0 && gapCount > 0) ? (
            <div
              className="flex items-center gap-2 rounded-md border border-border-subtle bg-surface-2/60 px-2 py-1.5 text-[11px] text-muted"
              data-testid="series-gap-bar"
              data-gap={gapCount}
              data-total={manifest?.total ?? 0}
              data-missing={missingCount}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              <span className="min-w-0 flex-1 truncate">
                {manifest != null && manifest.total > 0 && gapCount > 0
                  ? t('media.series.gapBar', {
                      gap: gapCount,
                      total: manifest.total,
                      slotted: manifest.slotted,
                    })
                  : t('media.series.cacheMissing', { n: missingCount })}
              </span>
              {missingCount > 0 ? (
                <button
                  type="button"
                  onClick={cacheMissingEpisodes}
                  disabled={cachingMissing}
                  className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-amber-500 hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:text-muted disabled:hover:bg-transparent"
                  title={t('media.series.cacheMissing', { n: missingCount })}
                  data-testid="series-recache-missing"
                >
                  <CloudOff className="h-3 w-3" />
                  {t('media.series.fillMissing', { n: missingCount })}
                </button>
              ) : null}
              {manifest != null && manifest.total > 0 && gapCount > 0 ? (
                <button
                  type="button"
                  onClick={cacheGap}
                  disabled={cachingGap}
                  className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-amber-500 hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:text-muted disabled:hover:bg-transparent"
                  title={t('media.series.cacheGapHint')}
                  data-testid="series-recache-gap"
                >
                  <CloudOff className="h-3 w-3" />
                  {t('media.series.cacheGap')}
                </button>
              ) : null}
            </div>
          ) : null}
          {/*
            BUG-427（用户第六次报「播放按钮位置拍板错乱」）：行尾是
            `[▶][时长]`，而该列是 `auto` 宽 + 整行右对齐 ⇒
            `▶.x = 列右缘 − 时长文本宽 − gap − 24`。
            时长一变宽（"11:34" 5 字符 vs "5:12" 4 字符）图标就整体左移，
            实测极差 **5.78px**（选中集 468.13 / 其余 473.91）——
            整列 ▶ 对不齐，这就是「错乱」的物理来源。
            修法：时长格宽度按**本剧最长时长**统一（`font-mono` ⇒ `1ch` 恒等于
            一个字符宽），所有行同宽 ⇒ ▶ 落在同一条竖线上。
            不采用「把 ▶ 挪到行末」：那会再动一次用户已经在看的位置，
            属 BUG-369 教训里的「判据与诉求方向相反」。最小 diff 优先。
          */}
          <div
            className="flex min-h-0 flex-col gap-px overflow-y-auto min-[1100px]:flex-1"
            data-testid="episode-picker"
          >
            {detail.episodes.map((ep, i) => {
              const on = ep.id === cur?.id
              const photo = isPhotoEpisode(ep)
              // BUG-254：字节态决定这一行尾列是「时长」还是「未缓存」。无字节分集不显示时长
              // （那是假信息，会误导用户以为可播），改用 `episode-nobytes` 标记。
              const withBytes = hasMediaBytes(ep)
              const showGroup = showSeasons && (i === 0 || detail.episodes[i - 1].season !== ep.season)
              return (
                <div key={ep.id}>
                  {showGroup ? (
                    <div className="px-2 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-muted">
                      {t('media.series.seasonCount', { n: ep.season })}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setFocusedEpisodeId(ep.id)
                      setEditNonce(0)
                    // BUG-527：分集无标题，标题栏（面包屑）只显示固定槽位号 S1E1 / S1E1-3。
                    useStore.getState().setFilesCrumb(episodeSlotLabel(ep))
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 text-left ${
                      on ? 'bg-accent/10' : 'hover:bg-surface-2'
                    }`}
                    /* 用户 2026-10-31 第 5 条：「空隙太大,观感不如之前的」。
                       行高 40 → 30 的直接原因是 BUG-612：行内现在**只有**
                       「第 N 集」＋ 一个播放入口，40px 的高度是旧行（剧名 + 时长 +
                       来源三列）的尺寸，内容抽走之后留下的全是空。行高跟着内容走，
                       不跟着历史走。行距 `gap-px` 不动（它本身就是最紧的一档）。 */
                    style={{ height: 30 }}
                    data-testid="episode-pick"
                    data-row-height={30}
                    /* BUG-612：tooltip 给槽位标签（`S1E1` / 合集 `S1E1-3`）——
                       它标识位置，不是来源数据；行内显示的是集序。 */
                    title={episodeSlotLabel(ep)}
                    data-episode-id={ep.id}
                  >
                    {/* BUG-612（框 4）：**行内只输出集序**。
                        用户 2026-10-30 原话：「集不存在从任何来源获取任何数据,
                        他只负责排序输出内容. 显示集」。
                        旧行把剧名（`episodeRowTitle` → 组数据）与时长（`ep.duration`
                        → media_item 来源数据）都摊在行里；那些是来源的东西，不是集的。
                        集只持有顺序 ⇒ 第一列只给「第 N 集」，其后留白。
                        字节态标记（无字节 ⇒ 未缓存）保留：它不是来源数据，
                        是这一集能否播放的状态（BUG-254 / BUG-261）。
                        右列仍 `flex-row-reverse` ⇒ 视觉序 = [状态][▶]，▶ 贴行右缘。 */}
                    <span
                      className={`shrink-0 text-[12.5px] ${
                        on ? 'font-semibold text-accent' : 'text-fg-mid'
                      }`}
                    >
                      {t('media.series.episodeIndex', { n: ep.episodeNo })}
                    </span>
                    <span className="min-w-0 flex-1" />
                    <span className="flex flex-row-reverse items-center gap-1.5">
                    {/*
                      播放入口归**左栏**（BUG-369 用户裁定：「现在右边播放是错误,
                      左边缺少播放也是错误」；BUG-369 第五次复报：右栏那颗满宽绿条
                      仍在，用户圈的就是本行的这个位置）。

                      行本身是 `<button episode-pick>`，HTML 不允许嵌套 button ⇒
                      span + role=button（与 `episode-nobytes-cache` 同一模式），
                      stopPropagation 保证不触发行聚焦切换。

                      语义 = 「从本集开始播放」：连播由父层 `playItems` 把选中项扩成
                      整部剧集，所以这是**入口**不是新能力（BUG-262 裁定）。
                      无字节 / 无来源 ⇒ 不渲染（不做假按钮，BUG-324 复报）。
                    */}
                    {(() => {
                      const photoEp = photo
                      const canView = photoEp && withBytes
                      const canPlay = !photoEp && withBytes
                      if (!canPlay && !canView) return null
                      const act = () => {
                        if (canView) openPhotoLightbox(Math.max(0, photoEps.indexOf(ep)))
                        else playEpisode(ep)
                      }
                      return (
                        <span
                          role="button"
                          tabIndex={0}
                          title={canView ? t('media.episode.viewImage') : t('media.episode.playFromHere')}
                          data-testid="episode-row-play"
                          data-episode-id={ep.id}
                          data-kind={photoEp ? 'photo' : 'video'}
                          onClick={(e: ReactMouseEvent) => {
                            e.stopPropagation()
                            act()
                          }}
                          onKeyDown={(e: ReactKeyboardEvent) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.stopPropagation()
                              e.preventDefault()
                              act()
                            }
                          }}
                          className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded transition-colors ${
                            on
                              ? 'bg-accent/15 text-accent'
                              : 'bg-surface-2 text-accent hover:bg-accent/15'
                          }`}
                        >
                          {canView ? (
                            <ImageIcon className="h-3 w-3" />
                          ) : (
                            <Play className="h-3 w-3" />
                          )}
                        </span>
                      )
                    })()}
                    {withBytes ? null : (
                      (() => {
                        const candidates = episodeRecacheCandidates(ep)
                        const cacheable = candidates.length > 0
                        const ref = candidates[0]?.ref ?? null
                        const task = ref ? (cacheTasks[ref] ?? null) : null
                        const st = episodeCacheStatus(task)
                        const tone =
                          st.kind === 'failed' ||
                          st.kind === 'interrupted' ||
                          st.kind === 'done-no-bytes'
                            ? 'text-red-500'
                            : st.kind === 'queued' || st.kind === 'running'
                              ? 'text-blue-400'
                              : 'text-amber-500'
                        const label = (() => {
                          switch (st.kind) {
                            case 'no-task':
                              return t('media.notCached')
                            case 'queued':
                              return t('media.episode.cacheQueued')
                            case 'running':
                              return `${t('media.episode.cacheRunning')}${
                                st.task.done != null && st.task.total
                                  ? ` ${st.task.done}/${st.task.total}`
                                  : ''
                              }`
                            case 'failed':
                              return t('media.episode.cacheFailed')
                            case 'interrupted':
                              return t('media.episode.cacheInterrupted')
                            case 'cancelled':
                              return t('media.episode.cacheCancelled')
                            case 'done-no-bytes':
                              return t('media.episode.cacheDoneNoBytes')
                          }
                        })()
                        // 可重试态（失败 / 中断 / 取消 / 完成无字节）且仍可缓存 ⇒ 点击重缓存
                        const retryable =
                          cacheable &&
                          (st.kind === 'failed' ||
                            st.kind === 'interrupted' ||
                            st.kind === 'cancelled' ||
                            st.kind === 'done-no-bytes')
                        const clickable = cacheable || retryable
                        const prioritized = (task?.priority ?? 0) > 0
                        return (
                          <span className="flex items-center gap-1">
                          <span
                            className={`flex items-center gap-0.5 rounded px-0.5 font-mono text-[10.5px] ${tone} ${
                              clickable ? 'cursor-pointer hover:bg-amber-500/10' : 'cursor-not-allowed'
                            }`}
                            data-testid="episode-nobytes"
                            data-status={st.kind}
                            title={
                              st.kind === 'no-task'
                                ? cacheable
                                  ? t('media.episode.cacheThis')
                                  : t('media.episode.recacheNoRoute', {
                                      source: t(sourceLabelKey(ep.source)),
                                    })
                                : retryable
                                  ? t('media.episode.cacheRetry')
                                  : label
                            }
                            {...(clickable
                              ? {
                                  role: 'button' as const,
                                  tabIndex: 0,
                                  onClick: (e: ReactMouseEvent) => {
                                    e.stopPropagation()
                                    recacheEpisode(ep)
                                  },
                                  onKeyDown: (e: ReactKeyboardEvent) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.stopPropagation()
                                      e.preventDefault()
                                      recacheEpisode(ep)
                                    }
                                  },
                                }
                              : {})}
                          >
                            {st.kind === 'failed' || st.kind === 'interrupted' ? (
                              <AlertTriangle className="h-3 w-3" />
                            ) : (
                              <CloudOff className="h-3 w-3" />
                            )}
                            {/* 只显示状态短标签。失败详情（多 KB 原文）只进日志与
                                cache_task.error，不在正常列表里呈现（BUG-220）。 */}
                            <span className="truncate" data-testid="episode-nobytes-cache">
                              {label}
                            </span>
                          </span>
                          {st.kind === 'queued' && task ? (
                            <button
                              type="button"
                              className="rounded px-1 font-mono text-[10.5px] text-accent hover:bg-accent/10"
                              title={t('tg.cachePreferDownloadHint')}
                              data-testid="episode-prefer-download"
                              onClick={(e: ReactMouseEvent) => {
                                e.stopPropagation()
                                togglePreferEpisode(task)
                              }}
                            >
                              {prioritized ? t('tg.cacheCancelPrefer') : t('tg.cachePreferDownload')}
                            </button>
                          ) : null}
                          </span>
                        )
                      })()
                    )}
                    {/* BUG-364：行级「在 TG 中查看」（episode-row-view-tg）撤销。
                        它与右栏来源块 `episode-source-jump-tg` 指向**同一坐标**，
                        是同一动作的两个入口（用户报「按钮的问题」时看到的三个
                        同文案入口之一），且 10px 字号违反 BUG-327 可读性门槛。
                        应用内跳转收敛为「每颗来源一颗」——来源块主版本行 + 各备用
                        源行（入口贴着它解释的那条来源，BUG-285 原则不变）；
                        BUG-305 判据3 的行级入口由本登记 supersede。 */}
                    </span>
                  </button>
                </div>
              )
            })}
          </div>
          </>
          )}

        </aside>

        {/* ============ 右栏：当前单集显示与编辑 ============ */}
        <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-surface p-3.5 min-[1100px]:h-full min-[1100px]:min-h-0 min-[1100px]:overflow-y-auto">
          {!cur ? (
            <p className="p-6 text-center text-[12px] text-muted">
              {t('media.descEmptyEp')}
            </p>
          ) : (
            <>
              {/* 头：本集标题（**单行省略** §6.2）。
                  显名统一走 `resolveDisplayName`（D24-A / BUG-310）。
                  BUG-350：头部只留「是什么」（标题 + 槽位标签 + 元信息），
                  编辑入口下移到主区动作条 —— 头部不再混入操作控件。 */}
              {/*
                BUG-593（第五次修正）：**右栏布局恒定** —— 左视频框 + 右（标题 / 元信息 / 动作条）。

                用户 2026-10-30 原话：「右栏不管横竖，布局不变。因为空间足够。
                左边视频框，右边按钮+其他（之前有过设计）」。

                上一版按素材方向给了两套（竖 180×320 左右 / 横 16:9 上下）—— 同一形态两套
                实现，只会变成「有的地方上、有的地方下」。现在框**恒定 16:9**，竖素材在框内
                `object-contain` 居中（左右留白），框的尺寸与位置都不随素材方向变。

                框是**纯展示**：不叠播放覆盖钮。BUG-369 已裁定「右栏不该有播放入口」
                （播放在左栏 `series-play-all` + 每行 `episode-row-play`），BUG-486 / BUG-529
                两次否决「海报即播放入口」。框只是「这一集长什么样」。
              */}
              <div className="flex items-stretch gap-3" data-testid="episode-focus-top">
                {/* BUG-608 / 用户 2026-10-31 第 4、7 条（图 2.2）：
                    框的高度按**固定预算**给（300px），宽度由**这一集实际画面的
                    宽高比**推出来 —— 不再写死 `w-[420px] aspect 16/9`。
                    为什么必须变：该剧视频是 1080×1922 **竖版**，16:9 的框里
                    `object-contain` 只能把画面压成 133×236（两侧全是黑边），
                    用户原话「当前完全看不清内容」。框形跟着画面走 ⇒ 同样 300px
                    高度下画面占满 169×300，无黑边、无裁切（裁切会切掉人物）。
                    框的**高度**恒定，所以右栏节奏不随素材方向跳（BUG-593 的
                    「布局恒定」仍然成立：恒定的是一屏一栏、不是框的宽高比）。 */}
                <div
                  className="relative shrink-0 self-start overflow-hidden rounded-lg border border-border-subtle bg-surface-2"
                  /* BUG-629（用户 2026-10-31 第 3 条）：「视频图太大了,应该占右栏1/3大小
                     就够了」。上一版（BUG-622 修「看不清」）用固定 300px 高度推宽度，
                     在窄窗口下右栏整宽都给了这张图，标题被挤成「为…」——
                     一次过度纠偏（先太小、后太大）。
                     现在**宽度**是几何约束：`min(右栏 1/3, 300px 高对应的宽)`。
                     · 33.333% ⇒ 恒占右栏三分之一（用户给的量化上限）；
                     · 300px 对应的宽是**高度上限**：竖向素材不会因为右栏变宽而长成
                       一屏高（`aspect-ratio` 由抽帧真实比例决定，`object-contain`
                       保证不裁切画面）。 */
                  style={{
                    width: `min(33.333%, ${Math.round(300 * focusAspect)}px)`,
                    aspectRatio: String(focusAspect),
                  }}
                  data-testid="episode-preview-frame"
                >
                  {/* BUG-608：优先**视频内抽帧**（`focusProbe`），抽不到才回退海报 / 挂图。
                      照片集没有可抽的帧 ⇒ 直接走原图（与图组同一路）。 */}
                  {focusProbe ? (
                    <img
                      src={focusProbe.src}
                      alt={`${detail.title} ${episodeSlotLabel(cur)}`}
                      className="h-full w-full object-contain"
                      data-testid="episode-preview-probe"
                    />
                  ) : focusFrames[0]?.src ? (
                    <CoverImage
                      src={focusFrames[0].src}
                      alt={`${detail.title} ${episodeSlotLabel(cur)}`}
                      fit="object-contain"
                      className="h-full w-full"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-muted">
                      {isPhotoEpisode(cur) ? (
                        <ImageIcon className="h-6 w-6" />
                      ) : (
                        <Film className="h-6 w-6" />
                      )}
                    </span>
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div data-zone="header" className="flex min-w-0 flex-wrap items-center gap-2">
                {/*
                  BUG-610（框 7）：**详情标题 = 入库标题**。
                  用户 2026-10-30 原话：「标题显示不对,详情标题不应该显示上面内容,
                  显示的应该是入库的标题,右边所有数据来源都是组数据,没存在任何其他
                  来源. 除非手动编辑过」。
                  旧实现按 BUG-534 拼「剧名 + 派生集号」（`妈妈我爱你 S1E1`）——
                  剧名是组数据、集号是从槽位算出来的，两边都不是这一集入库时的标题。
                  现在直接用 `cur.title`（取自所指向条目的入库标题；手动编辑过即编辑值）。
                  无标题时给「未命名」，不拿槽位号冒充已知（BUG-409 同一口径）。
                */}
                <h3
                  className="min-w-0 flex-1 truncate text-[16px] font-semibold text-fg-strong"
                  title={cur.title || ''}
                  data-testid="episode-focus-title"
                >
                  {cur.title || t('media.episode.untitled', undefined, '未命名')}
                </h3>
                <span className="shrink-0 text-[11px] text-muted">
                  {/* BUG-254：无字节的本集不显示时长（假信息）。 */}
                  {!isPhotoEpisode(cur) && cur.duration != null && hasMediaBytes(cur) ? `${fmtDuration(cur.duration)} · ` : ''}
                  {cur.source ? `${t(sourceLabelKey(cur.source))} · ` : ''}#{cur.itemId}
                </span>
              </div>
                  {/* BUG-609（框 8、9）→ 用户 2026-10-31 第 3 / 8 条改判：
                      本集介绍**从视频框右侧列下移到动作条下方**（见下方
                      `episode-desc-zone`）。上一版把介绍塞在标题与动作条之间
                      纯为「填空」；用户复看后判「介绍放到 3 位置」（3 = 动作条
                      下方那条空白带）⇒ 顺序改为**动作在上、介绍在下**。 */}
              {/*
                BUG-350 主区（data-zone="primary"）：单集的**动作面**。
                播放 = 右栏唯一实心主按钮（设计 `episode-internal-ia-v2` §4.2），
                现在是右栏**第一个内容**（紧跟头部）—— 此前它被夹在「本集图组」与
                「本集介绍」两个展示区之间，视觉上像展示流的一部分（用户 2026-10-21：
                「核心播放位置放到了次(展示)」）。其下一条动作条收拢全部管理动作
                （编辑 / 挂图 / 前往条目 / 重缓存 / 上移 / 下移 / 移除）——
                此前这些动作散布右栏三处（标题行 / 移除组 / 操作组）。
                编辑入口仍是同一开关（BUG-197/202 语义不变，testid 不变）。
              */}
              <div data-zone="primary" data-testid="episode-primary-zone" className="flex flex-col gap-2">
                {/* BUG-364：主按钮按 kind 分支 —— 照片集没有可播的流，「播放」
                    文案 + Play 图标是错承诺（media.episode.viewImage 键此前定义了
                    没用上）。照片 ⇒ 「查看大图」+ 图标 + 进图册灯箱（与 deck 放大
                    入口 openFocusLightbox 同一条路）；视频 ⇒ 原行为不变。 */}
                {/*
                  BUG-369（用户第五次报「播放按钮位置不对」）：**右栏不再有满宽
                  播放主按钮**。

                  这里原来是一颗 `w-full h-9` 的实心主按钮 —— 它横贯整个右栏、
                  独占一行，是面板里最显眼的东西。用户 2026-10-22 已裁定「现在
                  右边播放是错误,左边缺少播放也是错误」，BUG-369 只补了左栏、
                  把右栏这颗留着，于是用户看到的仍是「两个播放入口，且错的那个
                  最显眼」。五次复报的根因不是位置没挪够，是**这颗不该在右栏**：
                  右栏的职责是「这一集是什么」（展示 + 管理动作），播放归左栏
                  （剧集级 `series-play-all` + 每条分集行 `episode-row-play`）。

                  照片集的「查看大图」保留 —— 那是真能力（照片没有可播的流），
                  但同样不再占满一行，降为动作条里的普通尺寸按钮。
                */}
                {/*
                  BUG-476b：右栏本集操作此前是**扁平 flex-wrap**（与旧左栏同一病根：
                  窄栏退化成乱网格、危险操作未隔离）。此处无主播放按钮（播放归左栏，
                  BUG-369 裁定），故全为次级管理动作 —— 统一收进 2 列网格（与左栏
                  `series-action-secondary` 同一语言，统一 `size="xs"` + 图标 + 左对齐），
                  危险操作「从剧集删除」独立末位、顶部 `border-t` 分隔，与左栏删除对称。
                  既有 testid 一律保留。
                */}
                <div className="flex flex-wrap items-center gap-1.5" data-testid="episode-action-secondary">
                  {/* 工具带一条（用户 2026-10-28：「编辑本集一个按钮占了一行，
                      能不能有点逻辑性」）：查看大图(照片集) / 编辑本集 / 查看内容 /
                      上移 / 下移（/ 条件 重新缓存）全部同一形态（xs + icon）一条带，
                      不再让编辑独占全宽。 */}
                  {isPhotoEpisode(cur) ? (
                    <Button
                      variant={TONE_VARIANT.secondary}
                      size="xs"
                      className="h-7 gap-1 px-2 text-[12px]"
                      disabled={!hasMediaBytes(cur)}
                      onClick={() => openPhotoLightbox(Math.max(0, photoEps.indexOf(cur)))}
                      title={
                        hasMediaBytes(cur)
                          ? t('media.episode.viewImage')
                          : t('media.fileMissingHint')
                      }
                      data-testid="episode-view-image"
                    >
                      <ImageIcon className="h-3.5 w-3.5" />
                      {t('media.episode.viewImage')}
                    </Button>
                  ) : null}
                  {/* 编辑入口已上提至「本集介绍」区同行右上（BUG-495）；此处不再重复。 */}
                  {/* 「给这一集挂图」撤销独立按钮：挂图属「编辑本集」语义，编辑面板
                      图片区已有同一入口（BUG-204 统一编辑）—— 一个语义只留一个入口。 */}
                  {/* 编辑入口（BUG-628，用户 2026-10-31 第 2 条「有的视频右边的编辑显示不出来」）：
                      此前 `episode-edit` 唯一实例长在 `episode-desc-zone` 里，而那个区块
                      **只在「本集介绍 ≠ 剧集介绍」时渲染** —— TG 相册组的组级 caption 被
                      全组共用，逐集比较全部相等 ⇒ 区块整块不渲染 ⇒ 编辑按钮随之消失。
                      一个**动作**被一条**展示**判定门控，是本条的病根。
                      现在动作回到动作条（恒渲染），介绍区只留「标签 + 正文」。
                      testid 不变（`episode-edit`），全仓仍只有这一个实例。 */}
                  <Button
                    variant={TONE_VARIANT.secondary}
                    size="xs"
                    className="h-7 gap-1 px-2 text-[12px]"
                    onClick={openEdit}
                    data-testid="episode-edit"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {t('media.episode.editMeta')}
                  </Button>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant={TONE_VARIANT.secondary}
                      size="xs"
                      className="h-7 gap-1 px-2 text-[12px]"
                      onClick={() => gotoItem(cur)}
                      data-testid="episode-goto-item"
                    >
                      <ExternalLink className="h-3 w-3" />
                      {t('media.episode.gotoItem')}
                    </Button>
                    <Button
                      variant={TONE_VARIANT.secondary}
                      size="xs"
                      className="h-7 gap-1 px-2 text-[12px]"
                      onClick={() => {
                        void (async () => {
                          try {
                            const r = await moveEpisode(cur.id, 'up')
                            if (!r.moved) onError(t('media.episode.firstInSeason'))
                            else onChanged()
                          } catch (e) {
                            onError(e instanceof Error ? e.message : String(e))
                          }
                        })()
                      }}
                      aria-label={t('media.episode.moveUp')}
                      title={t('media.episode.moveUp')}
                      data-testid="episode-move-up"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                      {t('media.episode.moveUpShort', undefined, '上移')}
                    </Button>
                    <Button
                      variant={TONE_VARIANT.secondary}
                      size="xs"
                      className="h-7 gap-1 px-2 text-[12px]"
                      onClick={() => {
                        void (async () => {
                          try {
                            const r = await moveEpisode(cur.id, 'down')
                            if (!r.moved) onError(t('media.episode.lastInSeason'))
                            else onChanged()
                          } catch (e) {
                            onError(e instanceof Error ? e.message : String(e))
                          }
                        })()
                      }}
                      aria-label={t('media.episode.moveDown')}
                      title={t('media.episode.moveDown')}
                      data-testid="episode-move-down"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                      {t('media.episode.moveDownShort', undefined, '下移')}
                    </Button>
                    {!hasMediaBytes(cur)
                      ? (() => {
                          // BUG-261：判据 = 这一集是否有任一可用来源（候选含备用源 ref），
                          // 不再绑「当前主源」——主源 local、备用源 tg 时同样可用。
                          const cand = episodeRecacheCandidates(cur)[0]
                          return (
                            <Button
                              variant={TONE_VARIANT.secondary}
                              size="xs"
                              className="h-7 gap-1 px-2 text-[12px]"
                              disabled={!cand}
                              onClick={() => recacheEpisode(cur)}
                              title={
                                cand
                                  ? t('media.recache')
                                  : t('media.episode.recacheNoRoute', {
                                      source: t(sourceLabelKey(cur.source)),
                                    })
                              }
                              data-testid="episode-recache"
                            >
                              <CloudOff className="h-3.5 w-3.5" />
                              {t('media.recache')}
                            </Button>
                          )
                        })()
                      : null}
                    {/* BUG-486：危险动作并入工具带行（danger 文字钮、`ml-auto` 靠右），
                        不再 `w-full` 独占一行 —— 用户第二次否决「一个按钮占一整行」。
                        危险语义由破坏性色承担，体量与相邻钮一致。testid `episode-remove`
                        保留（探针/verify 依赖）。 */}
                    <Button
                      variant={TONE_VARIANT.danger}
                      size="xs"
                      className="ml-auto h-7 gap-1 px-2 text-[12px]"
                      onClick={() => props.onRemoveEpisode(cur)}
                      title={t('media.episode.removeFromSeriesHint')}
                      data-testid="episode-remove"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('media.episode.removeFromSeries')}
                    </Button>
                  </div>
                </div>
              </div>
                {/* 本集介绍（用户 2026-10-31 第 3 条 + 第 8 条后半）：
                    位置 = **动作条下方**（此前在视频框右侧列、且标签与正文分居两处）。
                    标签 / 正文 / 编辑入口合到同一块（`episode-desc-zone`），
                    不允许再出现「标签空壳 + 正文在别处」。
                    仅分集独有介绍才渲染正文（系列级介绍已在左栏总览常驻，
                    右栏不重复，BUG-171/281）；系列级时整块不渲染 ——
                    空态也不渲染（BUG-340：没有获取就应该不显示）。 */}
                {!editingEpisode && !episodeDescriptionIsSeriesLevel(cur, detail) ? (
                  <div
                    className="flex min-h-0 flex-1 flex-col gap-1.5 rounded-lg border border-border-subtle/40 bg-surface-2/30 p-2.5"
                    data-testid="episode-desc-zone"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[12px] font-medium text-fg-strong"
                        data-testid="episode-focus-desc-label"
                      >
                        {t('media.episode.sectionDesc')}
                      </span>
                      {/* BUG-628：编辑入口已回到动作条（恒渲染）——介绍区不再承载动作，
                          否则「有没有介绍」会决定「能不能编辑」，正是本条的病根。 */}
                    </div>
                    {shouldRenderEpisodeDescription(cur, detail) ? (
                      <p
                        className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-muted [overflow-wrap:anywhere]"
                        data-testid="episode-focus-desc"
                      >
                        {cur.description}
                      </p>
                    ) : (
                      <p className="text-[11px] text-muted/70">{t('media.descEmptyEp')}</p>
                    )}
                  </div>
                ) : null}
                </div>
              </div>

              {/* 统一编辑面板：主区之后渲染，编辑态下直接覆盖本集全部可改内容 */}
              {editingEpisode ? (
                <div ref={editBlockRef} className="rounded-lg border border-border-subtle/60 bg-surface-2/30 p-2.5">
                  <EpisodeEditPanel
                    key={`${cur.id}-${editNonce}`}
                    ep={cur}
                    series={detail}
                    onClose={closeEdit}
                    onSaved={handleEditSaved}
                    onPickImages={() => setAttachingEpisodeId(cur.id)}
                    onChanged={onChanged}
                    onError={onError}
                  />
                </div>
              ) : null}

              {/*
                BUG-350 次区（data-zone="secondary"）：单集的**展示面**（纯浏览流）。
                本集图组 / 本集介绍 / 来源 / 合并溯源全部收进这里，容器只有一条
                分隔线 —— 此前四个展示块各自带 border-t 与动作块交错平铺 8 段
                （用户 2026-10-21：「排版逻辑非常混乱」）。
              */}
              <div data-zone="secondary" data-testid="episode-secondary-zone" className="flex flex-col gap-3 border-t border-border-subtle/60 pt-2.5">
              {/* 本集图组 = **stacked deck 折叠跑马灯**（规范核心；只留右栏 §6.1）。
                  点左半=上一张 / 右半=下一张；⤢ 打开灯箱（能力 R6 保留）。
                  BUG-203/204：编辑态隐藏 —— 图片的增删替在编辑面板内进行。
                  BUG-350：无帧（无集图无挂图）时整块不渲染 —— 空区块标题是噪音
                  （BUG-340 同口径：没有获取就应该不显示）。 */}
              {!editingEpisode && focusFrames.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <h4 className="text-[12px] font-semibold text-fg-strong">
                    {t('media.episode.sectionImages')}
                  </h4>
                  <div className="py-1">
                    <Deck
                      frames={focusFrames}
                      w={focusPortrait ? 170 : 300}
                      h={focusPortrait ? 302 : 169}
                      /* BUG-555（2026-10-29）：移除写死的 maxW/peek 上限 —— 图组恒占满
                         父容器可用宽（Deck 内部 avail 兜底），装得下平铺、装不下均匀铺满
                         整行；旧的 580/56 正是「右侧大量空白」的根因。maxSlots 保留上限。 */
                      maxSlots={10}
                      onOpenFrame={(i) => openFocusLightbox(cur, i)}
                    />
                  </div>
                </div>
              ) : null}

              {/* 本集介绍（整块）已按用户 2026-10-31 第 3 条下移到动作条下方
                  （`episode-desc-zone`）—— 标签 / 正文 / 编辑入口只允许存在一处，
                  此处整块删除，不留空壳（空壳是用户框 3 的直接来源）。 */}

              {/* 来源（BUG-265）= 「信息段 + 控件段」两层门控：
                  信息段（区块标题 + 当前播放来源行）**恒渲染** ——「正在从哪播」是信息，
                  不因「没有可切换的备选项」而失去意义（BUG-148：实现约束 ≠ 产品信息）。
                  BUG-210 曾把两段放进同一个门控，而生产库备用源表 0 行 ⇒ 45/45 部剧
                  该块 0 渲染，用户两次报告「来源没有了」。
                  控件段（备用源列表 + 切换 / 摘除）保留 BUG-210 原门控不变：
                  设计 episode-internal-ia-v2 §5 S4「无备用源 ⇒ 不渲染」收窄到只约束
                  **控件** —— 无备用源时 `<ul>` 不进 DOM（非 hidden/opacity-0），
                  既有 2 个 testid（episode-source-switch / episode-source-detach）原样保留。 */}
              <div
                className="flex flex-col gap-1.5"
                data-testid="episode-source-info"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-fg-strong">{t('media.episode.sourcesTitle')}</span>
                  {/* BUG-113 缺口 5：挂载入口。放在区块标题右端（导航左、动作右）。 */}
                  <button
                    type="button"
                    onClick={toggleAttach}
                    className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                    aria-expanded={attachOpen}
                    aria-controls="episode-source-attach-list"
                    data-testid="episode-source-attach"
                  >
                    {t('media.episode.attachSource')}
                  </button>
                </div>
                {/* 主版本 = 当前播放来源。BUG-549：一行装不下「身份/位置/数据/来源」四段，
                    故拆两行 —— 上排 = 身份 + 数据 + 动作，下排 = 位置 + 来源坐标。
                    四段**都常显**：hover 才看得见的信息等于没有。 */}
                <div
                  className="flex flex-col gap-0.5 rounded border border-accent/40 bg-accent/5 px-2 py-1"
                  data-item-id={cur.itemId}
                >
                  <div className="flex items-center gap-2 text-[11px]">
                  <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">
                    {t('media.episode.sourcePrimary')}
                  </span>
                  {/* BUG-533：指纹 = **纯 hash**，且**次要色 + 等宽**（它只是身份，不是主角；
                      旧实现用 `text-fg-strong` 加粗强调，用户判「hash 被强调、实现错误」）。
                      BUG-549：无 hash 时显式写「hash 未计算」，不再用 `#itemId` 冒充。 */}
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted"
                    title={fingerprintText(cur, t)}
                    data-testid="episode-source-fingerprint"
                  >
                    {fingerprintText(cur, t)}
                  </span>
                  {/* BUG-113 / BUG-533：**文件属性只在这里输出一次**（大小 · 分辨率 · 码率 · 时长）。
                      「切不切源」要有可比对象 —— 否则主版本行没有自己的画质可看。
                      BUG-573：ffprobe 的容器/编码前缀（HEVC · mp4 · …）拼在同一处 ——
                      没有 ffprobe 时前缀为空串，画质串照旧。 */}
                  {/* BUG-593：折叠态把画质与来源塞进这一行（横向空间够）；展开态它们下移到
                      L2 —— 同一属性不许输出两次（BUG-533）。 */}
                  {!sourceOpen && formatPrefix(cur.itemId) + sourceQualityText(cur) ? (
                    <span className="shrink-0 text-[10px] text-muted" data-testid="episode-source-quality">
                      {formatPrefix(cur.itemId) + sourceQualityText(cur)}
                    </span>
                  ) : null}
                  {/* BUG-611（框 10）：**坐标段 = 「来源 · ref」**（§5.2 三段式的第三段）。

                      设计 `episode-multi-source-design-2026-09-22.md` §5.2 的规格行：
                      `[主] 剧名 EP01 1080P / 1080p · 1.0 GB · 24:13 / TG · 1234:5678`
                      ⇒ 坐标是**信息**，不是控件。旧实现在行右上角并排挂「应用内打开」
                      +「在浏览器打开」两颗按钮，把信息行撑成控件带（用户 2026-10-30
                      框 10 指出「来源设计不符合之前讨论」）。

                      BUG-265：无来源回退走 i18n（source.local = 本地 / Local），不用裸字符串。
                      可跳时由文本本身承载应用内跳转（能力不丢，形态仍是第三段）。 */}
                  {!sourceOpen ? (
                    (() => {
                      const label = `${cur.source ? t(sourceLabelKey(cur.source)) : t('source.local')}${
                        cur.ref ? ` · ${cur.ref}` : ''
                      }`
                      if (!curTgAt || !props.onViewInTg) {
                        return (
                          <span
                            className="shrink-0 truncate text-[10px] text-muted"
                            data-testid="episode-source-origin"
                          >
                            {label}
                          </span>
                        )
                      }
                      return (
                        <button
                          type="button"
                          onClick={() => props.onViewInTg?.(curTgAt)}
                          className="shrink-0 truncate text-[10px] text-muted underline decoration-dotted underline-offset-2 hover:text-fg-mid"
                          title={t('media.viewInTg')}
                          data-testid="episode-source-jump-tg"
                        >
                          {label}
                        </button>
                      )
                    })()
                  ) : null}
                  {/* BUG-285：「跳回 TG 源消息」入口 —— 贴着它所解释的那条来源（同一行）。
                      坐标是入库时记下的 `ref`（TG 即 `<chat>:<msg>`），数据一直在、
                      只是没有出口；无标内容（占位标题）靠它才能被人工辨认。
                      本地来源解析不出 TG 消息 ⇒ 无入口（点了也没有可跳的坐标）。
                      BUG-305：应用内跳转（不离开 OrigHub，切到 TG 插件面板并定位到
                      该频道该消息）+ t.me 外链（`episode-source-view-tg` 原样不改名 ——
                      BUG-285 判据①a 依赖该 testid 与 href 形状）。
                      BUG-350：应用内跳转按钮**视觉降级为次要样式**（与外链同款灰边）
                      —— 「去 TG 看」是次内容：左栏选集器每行已有该入口，右栏来源行
                      再放高亮主位按钮就是主次颠倒（用户 2026-10-21）。
                      BUG-364：两个入口文案曾**完全相同**（「在 TG 中查看」×2 相邻），
                      用户分不出哪个会离开应用 —— 外链改「在浏览器打开」
                      （新键 media.episode.openInBrowser；testid/href 形状不变，
                      BUG-285 判据①a 不回归，①d 的文案值由本登记 supersede）。 */}
                  {/* BUG-523：主版本行也要能「先看一眼」。逐源预览能力早已存在
                      （onPreviewSource → previewSourceItem → openViewer），此前只接到
                      拆分对话框一个消费点 ⇒ 用户面对多源只能「盲选」主版本。
                      必须走 openViewer（BUG-490 播放唯一入口），本块不自绘 <video>。 */}
                  {props.onPreviewSource ? (
                    <button
                      type="button"
                      onClick={() => props.onPreviewSource?.(cur.itemId)}
                      className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                      data-testid="episode-source-preview"
                    >
                      {t('media.episode.previewSource')}
                    </button>
                  ) : null}
                  {/* BUG-611：右上角两颗跳转按钮移除 —— 坐标段（上）已是信息 + 跳转入口。
                      外链（t.me）不再并列：坐标给了 ref，TG 域内可达同一条消息。 */}
                  {/* BUG-593：折叠 / 展开开关。折叠态 **1 行**（`预览` 恒显），
                      展开态 **3 行** + 备用源列表。用户 2026-10-30：「折叠成一行，
                      展开才三行」；「预览不论展开与否都应该要显示」。 */}
                  <button
                    type="button"
                    onClick={() => setSourceOpen((v) => !v)}
                    aria-expanded={sourceOpen}
                    className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                    data-testid="episode-source-toggle"
                  >
                    {sourceOpen ? t('media.series.descShowLess') : t('media.series.descShowMore')}
                  </button>
                  </div>
                  {sourceOpen ? (
                  <>
                  {/* L2 = 画质串（编码 · 容器 · 分辨率 · 码率 · 时长 · 体积） */}
                  {formatPrefix(cur.itemId) + sourceQualityText(cur) ? (
                    <div
                      className="min-w-0 truncate text-[10px] text-muted"
                      title={formatPrefix(cur.itemId) + sourceQualityText(cur)}
                      data-testid="episode-source-quality"
                    >
                      {formatPrefix(cur.itemId) + sourceQualityText(cur)}
                    </div>
                  ) : null}
                  {/* 下排 = 位置段 + 来源段（BUG-549 判据③⑤）。路径给 `title` 全文
                      （右栏窄，长路径截断但可悬停看全）；与 `/api/media/item/:id` 的
                      `filePath` 同列同口径，前端不再自己拼。 */}
                  <div className="flex items-center gap-2 text-[10px] text-muted">
                    <span
                      className="min-w-0 flex-1 truncate font-mono"
                      title={cur.filePath || t('media.source.pathUnknown')}
                      data-testid="episode-source-path"
                    >
                      {cur.filePath || t('media.source.pathUnknown')}
                    </span>
                    <span className="max-w-[40%] shrink-0 truncate" data-testid="episode-source-origin">
                      {sourceOriginText(cur, t)}
                    </span>
                  </div>
                  </>
                  ) : null}
                </div>
                {relation ? (
                  <p className="text-[10px] text-muted" data-testid="episode-source-relation">
                    {relation === 'same'
                      ? t('media.source.relationSame', { n: altSources.length + 1 })
                      : t('media.source.relationDiff')}
                  </p>
                ) : null}
                {sourceOpen && altSources.length > 0 ? (
                  <ul className="flex flex-col gap-1">
                    {altSources.map((s) => {
                      const sTgUrl = sourceMessageUrl(s.source, s.ref)
                      // BUG-305：备用源行同样给应用内跳转（主入口）+ t.me 外链（次要出口）；
                      // 判据同主版本行 —— 解析不出坐标 ⇒ 两个都不渲染。
                      const sTgAt = parseSourceRef(s.ref, s.source)
                      return (
                        <li
                          key={s.itemId}
                          className="flex flex-col gap-0.5 rounded border border-border-subtle/70 px-2 py-1"
                          data-item-id={s.itemId}
                        >
                          <div className="flex items-center gap-2 text-[11px]">
                          {/* BUG-533：同主版本行 —— 指纹只有 hash（次要色等宽），文件属性只在画质串里出现一次。
                              BUG-549：无 hash ⇒「hash 未计算」，不再用 `#itemId` 冒充身份。 */}
                          <span
                            className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted"
                            title={fingerprintText(s, t)}
                            data-testid="episode-source-fingerprint"
                          >
                            {fingerprintText(s, t)}
                          </span>
                          {/* BUG-611：「最高质量」徽标移除 —— 设计
                              `episode-multi-source-design-2026-09-22.md` §5.2 明令
                              「**不显示最高质量徽标**：系统不知道」（§1.3：标题清晰度
                              命中率实测 0%，`size` 与 `bitrate_est` 都不能判质量）。
                              客观量（分辨率 · 体积 · 时长 · 码率）照旧显示，可比的它都在。 */}
                          {/* BUG-573：备用源行同样拼 ffprobe 前缀（主/备两行同一口径）。 */}
                          {formatPrefix(s.itemId) + sourceQualityText(s) ? (
                            <span className="shrink-0 text-[10px] text-muted" data-testid="episode-source-quality">
                              {formatPrefix(s.itemId) + sourceQualityText(s)}
                            </span>
                          ) : null}
                          {/* BUG-523：备用源行同样逐源预览 —— 「这条到底是不是我要的那版」
                              必须先能看，再谈切主版本。本地源（source==='local'）同样有字节可播。 */}
                          {props.onPreviewSource ? (
                            <button
                              type="button"
                              onClick={() => props.onPreviewSource?.(s.itemId)}
                              className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                              data-testid="episode-source-preview-alt"
                            >
                              {t('media.episode.previewSource')}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => switchSource(cur, s.itemId)}
                            className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                            data-testid="episode-source-switch"
                          >
                            {t('media.episode.switchPrimary')}
                          </button>
                          <button
                            type="button"
                            onClick={() => detachSource(cur.id, s.itemId)}
                            className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-destructive hover:bg-destructive/10"
                            data-testid="episode-source-detach"
                          >
                            {t('media.episode.detachSource')}
                          </button>
                          {/* BUG-285：备用源行同样贴一个「跳回 TG 源消息」——入口跟着
                              它解释的那条来源走；本地备用源无坐标 ⇒ 不渲染。
                              BUG-305：应用内跳转为主入口，t.me 外链为次要出口。 */}
                          {sTgAt && props.onViewInTg ? (
                            <button
                              type="button"
                              onClick={() => props.onViewInTg?.(sTgAt)}
                              className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                              title={t('media.viewInTg')}
                              data-testid="episode-source-jump-tg"
                            >
                              {t('media.viewInTg')}
                            </button>
                          ) : null}
                          {sTgUrl ? (
                            <a
                              href={sTgUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2"
                              title={sTgUrl}
                              data-testid="episode-source-view-tg"
                            >
                              {t('media.episode.openInBrowser')}
                            </a>
                          ) : null}
                          </div>
                          {/* 下排 = 位置段 + 来源段（BUG-549 判据③⑤，与主版本行同款同序）。 */}
                          <div className="flex items-center gap-2 text-[10px] text-muted">
                            <span
                              className="min-w-0 flex-1 truncate font-mono"
                              title={s.filePath || t('media.source.pathUnknown')}
                              data-testid="episode-source-path"
                            >
                              {s.filePath || t('media.source.pathUnknown')}
                            </span>
                            <span className="shrink-0 truncate" data-testid="episode-source-origin">
                              {sourceOriginText(s, t)}
                            </span>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                ) : null}
                {/* BUG-113 缺口 5：挂载候选面板。inline 展开（不叠浮层）——
                    它属于「来源」区块，与来源行同层阅读；浮层会盖住它解释的对象。 */}
                {attachOpen ? (
                  <div
                    id="episode-source-attach-list"
                    className="flex flex-col gap-1 rounded border border-border-subtle/70 bg-surface-2/40 p-1.5"
                    data-testid="episode-source-attach-list"
                  >
                    <p className="text-[10.5px] text-muted">{t('media.episode.attachSourceHint')}</p>
                    {attachBusy ? (
                      <p className="text-[10.5px] text-muted">…</p>
                    ) : attachCandidates.length === 0 ? (
                      <p className="text-[10.5px] text-muted" data-testid="episode-source-attach-empty">
                        {t('media.episode.attachSourceEmpty')}
                      </p>
                    ) : (
                      <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                        {attachCandidates.map((it) => (
                          <li key={it.id} className="flex items-center gap-2 text-[11px]">
                            <span className="min-w-0 flex-1 truncate text-fg-mid">{it.title || `#${it.id}`}</span>
                            {sourceQualityText(it) ? (
                              <span className="shrink-0 text-[10px] text-muted">{sourceQualityText(it)}</span>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => attachSource(cur.id, it.id)}
                              className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                              data-testid="episode-source-attach-pick"
                            >
                              {t('media.episode.attachSourcePick')}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>

              {/* BUG-350：上移/下移/移除与「操作」组（挂图/前往条目/重缓存）已并入
                  主区动作条（episode-primary-zone）—— 此前管理动作散布右栏三处，
                  与展示块交错平铺 8 段。 */}

              {/* 合并溯源 */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
                {cur.originSeriesTitle || cur.originEpisodeNo != null ? (
                  <span className="text-muted">
                    {cur.originSeriesTitle
                      ? t('media.episode.originFrom', { title: seriesLabel(cur.originSeriesTitle) })
                      : t('media.episode.originFromUntitled')}
                    {cur.originEpisodeNo != null
                      ? ` ${t('media.episode.originEpisode', { n: cur.originEpisodeNo })}`
                      : ''}
                  </span>
                ) : null}
              </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 剧集编辑面板（R10：title/description/kind/year/tags 一次提交） */}
      {editingSeries ? (
        <SeriesEditPanel
          series={detail}
          tags={tags}
          onClose={() => setEditingSeries(false)}
          onSaved={() => {
            setEditingSeries(false)
            onChanged()
          }}
          onError={onError}
          onCreateTag={props.onCreateTag}
        />
      ) : null}

      {/* 集级挂图选择对话框（BUG-168） */}
      {attachingEp ? (
        <EpisodeImagePickerDialog
          episode={attachingEp}
          onClose={() => setAttachingEpisodeId(null)}
          onError={onError}
          onChanged={onChanged}
        />
      ) : null}

      {/* 统一灯箱：图片放大浏览（含 deck ⤢ 入口与挂图摘除） */}
      {lightbox ? (
        <Lightbox
          items={lightbox.items}
          index={lightbox.index}
          isPhotoOnly={lightbox.isPhotoOnly}
          onIndexChange={(i) => setLightbox((s) => (s ? { ...s, index: i } : s))}
          onClose={() => setLightbox(null)}
          onDetach={
            lightbox.episodeId != null
              ? (itemId) => {
                  detachImage(lightbox.episodeId!, itemId)
                  setLightbox(null)
                }
              : undefined
          }
        />
      ) : null}

      {/* 缓存来源选择（BUG-220）：多个可缓存来源时按下按钮先选来源，不再暗箱取 [0]。
          单来源路径不经过这里（recacheEpisode 直接入队），保持一键缓存。 */}
      {/*
        BUG-537：主图选择对话框。
        此前「剧集主图无法切换」不是 UI 缺按钮，而是**整条写链路都不存在**：
        后端没有 `cover_item_id` 列、`PATCH /series/:id` 没有该字段、前端也没有入口。
        本档补列 + 补端点 + 补入口三件一起落地，才谈得上「能切换」。
      */}
      {coverPickOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          onClick={() => !coverSaving && setCoverPickOpen(false)}
          data-testid="series-cover-picker"
        >
          <div
            className="w-full max-w-lg rounded-lg border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-1 text-sm font-medium text-fg-strong">
              {t('media.series.coverPick')}
            </p>
            <p className="mb-3 text-[12px] text-muted">{t('media.series.coverPickHint')}</p>
            {coverCandidates.length === 0 ? (
              <p className="py-6 text-center text-[12px] text-muted">
                {t('media.series.coverPickEmpty')}
              </p>
            ) : (
              <div className="grid max-h-[50vh] grid-cols-4 gap-2 overflow-auto">
                {coverCandidates.map((c) => {
                  const active = detail.coverItemId === c.itemId
                  return (
                    <button
                      key={c.itemId}
                      type="button"
                      disabled={coverSaving}
                      onClick={() => saveCover(c.itemId)}
                      title={`${detail.title} ${episodeSlotLabel(c)}`}
                      className={`overflow-hidden rounded border text-left transition-colors disabled:opacity-50 ${
                        active
                          ? 'border-accent ring-1 ring-accent/60'
                          : 'border-border-subtle hover:border-accent/60'
                      }`}
                      data-testid="series-cover-option"
                      data-item-id={c.itemId}
                      data-active={active ? '1' : '0'}
                    >
                      <img
                        src={mediaThumbUrl(c.itemId, 160)}
                        alt=""
                        className="h-16 w-full object-cover"
                        onError={(e) => {
                          ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
                        }}
                      />
                      <span className="block truncate px-1 py-0.5 text-[11px] text-muted">
                        {episodeSlotLabel(c)}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
            <div className="mt-3 flex items-center justify-between">
              {/* 「恢复默认」= 显式清除 `cover_item_id`，回退到自动推导（photo 优先 → 首集）。 */}
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                disabled={coverSaving}
                onClick={() => saveCover(null)}
                data-testid="series-cover-reset"
              >
                {t('media.series.coverReset')}
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                disabled={coverSaving}
                onClick={() => setCoverPickOpen(false)}
              >
                {t('media.cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {sourcePick ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          data-testid="episode-source-picker"
          onClick={() => setSourcePick(null)}
        >
          <div
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-1 text-sm font-medium text-fg-strong">
              {t('media.episode.pickSourceTitle')}
            </p>
            {/* BUG-527：这一集的**身份**是槽位号（S1E1），不是标题；BUG-528/533：内容靠
                hash 辨识（视频没有标题，标题属于剧集），文件属性由画质串单独给一次。 */}
            <p className="mb-3 text-[12px] text-muted" data-testid="episode-source-picker-subject">
              {episodeSlotLabel(sourcePick.ep)}
              {' · '}
              {fingerprintText(sourcePick.ep, t)}
              {sourceQualityText(sourcePick.ep) ? ` · ${sourceQualityText(sourcePick.ep)}` : ''}
            </p>
            <div className="flex flex-col gap-1">
              {sourcePick.candidates.map((c) => (
                <button
                  key={`${c.source}:${c.ref}`}
                  type="button"
                  data-testid="episode-source-option"
                  className="flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[12px] hover:bg-surface-2"
                  onClick={() => recacheFrom(c)}
                >
                  <span className="min-w-0 truncate text-fg-mid">
                    {t(sourceLabelKey(c.source))}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-muted">{c.ref}</span>
                </button>
              ))}
            </div>
            <div className="mt-3 flex justify-end">
              {/* BUG-269：取消 = 次要动作 → secondary（与对话框底部同一形态） */}
              <Button variant={TONE_VARIANT.secondary} size="sm" onClick={() => setSourcePick(null)}>
                {t('media.cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* D22-A⑥（BUG-292）：人工**拆剧**对话框 —— 勾选要拆出的条目 + 输入新剧名。
          合并的逆操作；拆出的新剧集是**手工剧集**（后端保证 source_key = NULL），
          源剧集保留其余、被搬走的条目记墓碑（自动路径不再编回）。 */}
      {splitOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          data-testid="series-split-dialog"
          onClick={() => !splitting && setSplitOpen(false)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-md flex-col rounded-lg border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-1 text-sm font-medium text-fg-strong">
              {t('media.series.split')}
            </p>
            <p className="mb-3 text-[11px] text-muted">{t('media.series.splitHint')}</p>
            <div className="mb-3 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
              {detail.episodes.map((ep) => {
                const checked = splitSelected.includes(ep.itemId)
                const epSources = ep.sources ?? []
                return (
                  <div
                    key={ep.id}
                    className="flex items-start gap-2 rounded px-2 py-1.5 text-left text-[12px] hover:bg-surface-2"
                    data-testid="series-split-option"
                  >
                    {/* BUG-415：封面缩略图，帮助在拆回前辨认内容 */}
                    <img
                      src={mediaThumbUrl(ep.itemId, 64)}
                      alt=""
                      className="mt-0.5 h-10 w-10 shrink-0 rounded border border-border-subtle/70 object-cover"
                      onError={(e) => {
                        ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
                      }}
                    />
                    <RowCheckbox
                      checked={checked}
                      disabled={splitting}
                      onChange={() => toggleSplitSelect(ep.itemId)}
                      testId="series-split-select"
                      ariaLabel={t('media.seriesDetail.selectThisEpisode')}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 font-mono text-[10.5px] text-muted">
                          {episodeSlotLabel(ep)}
                        </span>
                        <span className="min-w-0 truncate text-fg-mid">{episodeRowTitle(ep, detail)}</span>
                      </div>
                      {/* BUG-415：多源剧集展开逐源预览，先看清「哪个源是真正的第 2 集」再拆 */}
                      {epSources.length > 1 && (
                        <div className="mt-1.5 flex flex-col gap-1 border-l border-border-subtle/60 pl-2">
                          <span className="text-[10px] text-muted">
                            {t('media.series.splitMultiSource', { n: epSources.length })}
                          </span>
                          {epSources.map((s) => (
                            <div
                              key={s.itemId}
                              className="flex items-center gap-1.5 rounded border border-border-subtle/70 px-1.5 py-1"
                              data-testid="series-split-source"
                            >
                              <img
                                src={mediaThumbUrl(s.itemId, 48)}
                                alt=""
                                className="h-7 w-7 shrink-0 rounded object-cover"
                                onError={(e) => {
                                  ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
                                }}
                              />
                              {/* BUG-533：拆分对话框的源列表同样「hash 认身份、画质串认属性」，
                                  不把两组属性各拼一遍。 */}
                              <span className="min-w-0 flex-1 truncate text-[11px] text-fg-mid">
                                <span className="font-mono text-muted">
                                  {fingerprintText(s, t)}
                                </span>
                                {sourceQualityText(s) ? ` · ${sourceQualityText(s)}` : ''}
                              </span>
                              <button
                                type="button"
                                disabled={splitting}
                                onClick={() => props.onPreviewSource?.(s.itemId)}
                                className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-accent hover:bg-surface-2"
                                data-testid="series-split-source-preview"
                              >
                                {t('media.series.splitPreview')}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            <input
              type="text"
              value={splitTitle}
              onChange={(e) => setSplitTitle(e.target.value)}
              disabled={splitting}
              placeholder={t('media.series.splitTitlePlaceholder')}
              className="mb-3 w-full rounded border border-border bg-surface-2 px-2 py-1.5 text-[12px] text-fg-strong"
              data-testid="series-split-title"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted">
                {t('media.series.splitSelected', { n: splitSelected.length })}
              </span>
              <div className="flex gap-2">
                {/* BUG-269：取消 = 次要动作 → secondary（与右侧确认同一形态，不再一 ghost 一 outline） */}
                <Button
                  variant={TONE_VARIANT.secondary}
                  size="sm"
                  disabled={splitting}
                  onClick={() => setSplitOpen(false)}
                >
                  {t('media.cancel')}
                </Button>
                <Button
                  variant={TONE_VARIANT.secondary}
                  size="sm"
                  disabled={splitting || splitSelected.length === 0}
                  onClick={submitSplit}
                  data-testid="series-split-confirm"
                >
                  {t('media.series.splitConfirm')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
