import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../store/useStore'
import type { NotificationAction } from '../../store/notifications'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Download,
  ExternalLink,
  Film,
  FolderTree,
  GitMerge,
  HardDrive,
  Image as ImageIcon,
  Link2,
  ListChecks,
  Grid3x3,
  Package,
  Pencil,
  Play,
  Scissors,
  Search,
  Send,
  Star,
  Trash2,
  Wand2,
  X,
} from 'lucide-react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react'
import type {
  CoverPickCandidate,
  SpriteViewResult,
  SpriteViewStatus,
  MediaEpisode,
  MediaItem,
  MediaSeriesDetail,
  MediaTag,
  ItemFormat,
  SeriesNormalizePlan,
} from '../../api/media'
// BUG-1368 / V11：标签溢出的「前 2 行可见数 / +N」纯计算唯一真源。
import { hiddenCount, visibleCountInRows } from '../../domains/media/tagOverflow'
// BUG-1394 R-A：分集槽位聚合真源（同号多 part 收敛为一个集行）。
import { aggregateEpisodeSlots } from '../../domains/media/episodeSlot'
import {
  backfillContentHashes,
  contentTypeLabel,
  contentTypePlayable,
  useContentTypes,
  createPreviewJobs,
  generateSprites,
  loadSpriteStatus,
  mediaItemSpriteJpgUrl,
  mediaItemSpriteFrameUrl,
  mediaItemSpriteMetaUrl,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_DIRTY,
  watermarkVerdictLabelKey,
  getSeries,
  normalizeMediaSeries,
  mediaItemStreamUrl,
  mediaItemUrl,
  moveItemToSlot,
  getMediaItem,
  patchSeries,
  probeMediaStream,
  recacheSeriesMissing,
  resetMediaStream,
  splitMediaSeries,
} from '../../api/media'
import { loadSeriesCatalog } from '../../lib/seriesCatalog'
import { getCacheTasksForItems, setCacheTaskPriority } from '../../api/tg'
import { createTranscodeJob, DEFAULT_TRANSCODE_PARAMS } from '../../api/transcode'
import type { TgCacheTask } from '../../types'
import { cleanTitle } from '../../lib/titleClean'
import { cn, formatBytes } from '../../lib/utils'
import { EpisodePlayStateDot } from './episodePlayState'
import { SourceCompareDialog } from './SourceCompareDialog'
import { CollectionPackDialog } from './CollectionPackDialog'
/* BUG-1264：功能标记属于媒体来源域，恢复主源/备用源同一入口；
 * 与 TG 域「修正归属」严格隔离，不导入 TgPanel / TgFilterPanel。 */
import { SourceFunctionMarks } from './SourceFunctionMarks'
import { FunctionMarkBadge } from './FunctionMarkBadge'
import { NativeSelect } from '../ui/select'
import { Input } from '../ui/input'
import { ClearableInput } from '../ui/clearable-input'
import { TAB_ROW_ACTION_CLASS, TabRow } from '../ui/TabRow'
import type { TranscodeFailMap } from './episodePlayState'


/**
 * BUG-687：主版本行与备用源行**共用 7 个 `episode-source-*` testid**，展开备用源后
 * 同一身份在 DOM 里出现 2 个元素，验收脚本无法区分主 / 备。备用源块统一加
 * `SOURCE_TESTID_SUFFIX_ALT` 后缀；主源保留原名（既有 `querySelector` 取到的仍是
 * 主版本）。基础名集中在 `SRC_TID` 定义一次，主 / 备两处不再硬编码同名字符串，
 * 备用源统一用 `altSourceTestId()` 模板拼接。
 * 「改导航 / 主备源 testid 必扫 verify 验收脚本」——改名后已同步迁移引用脚本。
 */
const SOURCE_TESTID_SUFFIX_ALT = '-alt'
const SRC_TID = {
  fingerprint: 'episode-source-fingerprint',
  verdict: 'episode-source-verdict',
  // BUG-1254：markDirty 写死按钮已退役（功能标记入口替代），testid 不再使用。
  quality: 'episode-source-quality',
  origin: 'episode-source-origin',
  path: 'episode-source-path',
  originDetail: 'episode-source-origin-detail',
  jumpTg: 'episode-source-jump-tg',
  viewTg: 'episode-source-view-tg',
} as const
const altSourceTestId = (base: string): string => `${base}${SOURCE_TESTID_SUFFIX_ALT}`

/**
 * BUG-1201：单条生成状态 → 文案键。**只在这里映射一次**，面板与换图入口共用；
 * `pending` 是前端本地态（单条请求在途），`missing` 来自纯读状态端点 / 缺省态。
 */
const PREVIEW_STATUS_KEYS: Record<SpriteViewStatus, string> = {
  ready: 'media.previewFrames.ready',
  // BUG-1206：雪碧图已存即可换图；浏览图未落库单独暴露，不再整行隐藏。
  sprite_only: 'media.previewFrames.spriteOnly',
  not_applicable: 'media.previewFrames.notApplicable',
  not_found: 'media.previewFrames.notFound',
  disabled: 'media.previewFrames.disabled',
  no_ffmpeg: 'media.previewFrames.noFfmpeg',
  throttled: 'media.previewFrames.throttled',
  exhausted: 'media.previewFrames.exhausted',
  failed: 'media.previewFrames.failed',
  missing: 'media.previewFrames.notGenerated',
  pending: 'media.previewFrames.generating',
}

/**
 * BUG-1242（用户 2026-12-03「未生成 未生成浏览图」二次说明，项目大量存在）：
 * 这些 reason 与状态词**同义**，状态徽标已经说过一遍，再渲染 reason 就是复述。
 * 只有「状态之外还能多给信息」的 reason（清单损坏 / 帧号越界 / 图片缺失 / 未知）
 * 才值得再占一个文本节点。新增状态词时必须同步检查是否让某条 reason 变冗余。
 */
const REDUNDANT_REASON_KEYS: ReadonlySet<string> = new Set([
  'media.previewFrames.reasonNotGenerated',
  'media.previewFrames.reasonPosterMissing',
  'media.previewFrames.notApplicable',
  'media.previewFrames.notFound',
  'media.previewFrames.disabled',
  'media.previewFrames.noFfmpeg',
  'media.previewFrames.exhausted',
  'media.previewFrames.throttled',
])

/**
 * BUG-1085：来源行的「一眼见真」徽标。未标（0/undefined）不渲染 ——
 * 只有用户主动确认过的三态事实才配出现在来源选择界面上；自动检测尚未实现，
 * 绝不把缺省值显示成「原厂优质」。
 */
function watermarkVerdictBadge(
  verdict: number | null | undefined,
  testId: string,
  tr: (key: string) => string,
) {
  if (verdict !== WATERMARK_VERDICT_ORIGINAL && verdict !== WATERMARK_VERDICT_DIRTY) return null
  const label = tr(watermarkVerdictLabelKey(verdict))
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
        verdict === WATERMARK_VERDICT_ORIGINAL
          ? 'bg-emerald-500/15 text-emerald-500'
          : 'bg-rose-500/15 text-rose-500'
      }`}
      data-testid={testId}
      data-verdict={verdict}
      title={label}
    >
      {label}
    </span>
  )
}

/**
 * BUG-695：封面槽的**成形依据** —— 主图自身比例，不只是「竖 / 横」二分。
 *
 * 用户 2026-11-02 第 3 条报的是「横图被塞进竖槽，上下两条空条」。只判竖横还不够：
 * 4:3 的横图放进 16:9 的槽仍会留边。这里把 `naturalWidth / naturalHeight` 一并取回，
 * 槽的 `aspect-ratio` 直接用图的比例 ⇒ 横图铺满、不留边（用户「默认应该也是横向」）。
 *
 * 默认值（未加载 / 无源 / 尺寸非法）= 16:9 横形：`useImagePortrait` 原本就默认
 * `portrait = false`，本条把「默认横」写实。
 */
function useImageShape(src: string | undefined): { portrait: boolean; ratio: number } {
  const [shape, setShape] = useState<{ portrait: boolean; ratio: number }>({
    portrait: false,
    ratio: 16 / 9,
  })
  useEffect(() => {
    setShape({ portrait: false, ratio: 16 / 9 })
    if (!src) return
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (!alive) return
      const w = img.naturalWidth
      const h = img.naturalHeight
      if (w > 0 && h > 0) setShape({ portrait: h > w, ratio: w / h })
    }
    img.src = src
    return () => {
      alive = false
    }
  }, [src])
  return shape
}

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
 * 来源徽标图标（用户 2026-11-02 第 3 条：「来源属于特种表示，需要优化」）。
 *
 * 来源是**离散的少数几种**（tg / local / download / netdisk / oss / s3），
 * 用图标 + 名称的 chip 表达，扫读时不必逐字读「TG」「本地」。
 * 图标只用 lucide（`page-structure-standard.md` §4：禁止 Unicode 字形冒充图标）。
 */
function SourceGlyph({ source }: { source: string }) {
  const cls = 'h-3 w-3'
  switch (source) {
    case 'tg':
      return <Send className={cls} />
    case 'local':
      return <HardDrive className={cls} />
    case 'download':
      return <Download className={cls} />
    case 'netdisk':
    case 'oss':
    case 's3':
      return <Cloud className={cls} />
    default:
      return <Link2 className={cls} />
  }
}

/**
 * BUG-960 方案 A：换图器里**视频候选**的帧缩略图。
 *
 * 视频本体塞 `<img>` 只会得到黑块且 `onError` 后不可点（首评根因）；正确做法是从
 * 服务端位置帧雪碧图裁一帧：`GET /sprite/meta` **纯读** manifest（未生成直接 404），
 * 再用 `background-position` 指向中间帧格（`idx = floor(count/2)`）。全程 CSS 裁切，
 * 不占前端解码预算（换图器一次可列上百视频，逐个 `requestVideoPoster` 会被预算丢弃）。
 * BUG-1201 M5：换图器**绝不**走会生成 ffmpeg 的 `/sprite`，只读已落盘缓存。
 *
 * 三态回调：就绪 → `onReady`（可点）；生成失败/不适用 → `onFail`（禁用，文案说明原因）。
 * manifest 的 `image` 是相对路径，必须按 `daemonBase()` 绝对化，否则被 vite SPA fallback
 * 成 index.html 渲染成黑块（VideoPlayer.tsx 同源实证）。
 */
function SpriteThumb(props: {
  itemId: number
  onReady: () => void
  /** BUG-1240：把预览所用的中间帧号交回父层，选图时同号落库（预览帧=落库帧=渲染帧）。 */
  onFrameIndex?: (index: number) => void
  onFail: () => void
  className?: string
}) {
  const { itemId, onReady, onFrameIndex, onFail, className = '' } = props
  /**
   * BUG-1057：回调用 ref 持有，effect 只依赖 `itemId`。
   *
   * 父层 `renderPickGrid` 每次 render 都新建 `onFrameReady/onFrameFail`（箭头函数），
   * 旧实现把它们列进 effect 依赖 ⇒ 「请求 /sprite → onReady → setPickLoaded →
   * 父重渲染 → 新回调 → effect 重跑 → 再请求」无限循环。38 个 video 候选叠加就是
   * 数千请求拖死 daemon，photo 的 /thumb 也跟着超时 ⇒ 候选全禁用（一张都换不了）。
   * ref 每次 render 同步到最新回调，但引用恒定，不触发 effect 重跑。
   */
  const cbRef = useRef({ onReady, onFrameIndex, onFail })
  cbRef.current = { onReady, onFrameIndex, onFail }
  const [frame, setFrame] = useState<{
    image: string
    cols: number
    index: number
    ratio: string
  } | null>(null)
  useEffect(() => {
    // BUG-1057：用本次挂载专属的 AbortController 判活，不用共享的 alive 布尔。
    // 旧实现 `let alive` + cleanup 置 false，在 StrictMode 双挂载下：
    // 第一次 mount 的请求返回时 alive 已被第一次 cleanup 置 false ⇒ 结果被丢弃，
    // 第二次 mount 又共享了被污染的闭包状态 ⇒ 所有 video 候选永远 ready=0。
    // signal 是每次 effect 执行独立的，只有「本次挂载没被取消」才提交结果。
    const ctrl = new AbortController()
    void fetch(mediaItemSpriteMetaUrl(itemId), { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error('sprite unavailable')
        return r.json()
      })
      .then((m: {
        image?: string
        cols?: number
        count?: number
        interval?: number
        tile_w?: number
        tile_h?: number
      }) => {
        if (ctrl.signal.aborted) return
        if (!m.image || !m.cols || !m.count || !m.tile_w || !m.tile_h) {
          cbRef.current.onFail()
          return
        }
        const idx = Math.max(0, Math.floor(m.count / 2))
        // BUG-1301：背景映射交给唯一 helper（百分比 + cols 分母），不再按原生像素
        // 定位 —— 弹性槽里那种写法会把单格切掉一截。
        const image = m.image.startsWith('/') ? `${daemonBase()}${m.image}` : m.image
        setFrame({
          image,
          cols: m.cols,
          index: idx,
          // BUG-1301：槽必须跟随单格宽高比，竖版不能被 16:9 容器拉伸。
          ratio: `${m.tile_w} / ${m.tile_h}`,
        })
        // BUG-1240：预览就是第 idx 帧；把它交回父层，选中时同号写入 posterFrameIndex，
        // 否则渲染层退到异步抽帧 + 旧图 fallback（用户「换了没反应」）。
        cbRef.current.onFrameIndex?.(idx)
        cbRef.current.onReady()
      })
      .catch(() => {
        // 被本次卸载取消的请求不算失败（StrictMode cleanup 会 abort）。
        if (!ctrl.signal.aborted) cbRef.current.onFail()
      })
    return () => {
      ctrl.abort()
    }
    // BUG-1057：只依赖 itemId —— 回调经 cbRef 持有，不得重跑 effect。
  }, [itemId])
  return (
    <span
      className={`relative flex min-h-24 w-full items-center justify-center bg-surface-2 ${className}`}
      data-testid="series-cover-option-sprite"
      data-item-id={itemId}
      data-ready={frame ? '1' : '0'}
    >
      {frame ? (
        <span
          className="block w-full"
          style={{
            ...spriteTileBackground(frame.image, frame.cols, frame.index),
            aspectRatio: frame.ratio,
          }}
          data-frame-index={frame.index}
        />
      ) : (
        <Film className="h-5 w-5 text-muted" aria-hidden="true" />
      )}
    </span>
  )
}

/**
 * 单条组数据（键 + 值），**不可拆分的最小单元**（BUG-630）。
 *
 * 必须整体参与父容器的 `flex-wrap`：拆开会让「视频」落在上一行、「10」落在下一行，
 * 值失去键就变成孤立的数字。`whitespace-nowrap` 保证键值不被折断。
 */
function SeriesFact(props: { label: string; value: string | number; mono?: boolean; title?: string }) {
  return (
    <div className="flex shrink-0 items-baseline gap-1 whitespace-nowrap" title={props.title}>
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
  isBrowserNativePlayable,
  listCoverCandidates,
  listMediaItems,
  mediaThumbUrl,
  patchEpisode,
  switchEpisodeSource,
  detachEpisodeImage,
  detachEpisodeSource,
  moveEpisode,
  seriesKindLabelKey,
  type EpisodeSourceRef,
} from '../../api/media'
import { daemonBase } from '../../api/daemon'
import {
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
  episodePosterIsUserSet,
  episodePosterItem,
  episodeRowTitle,
  episodeSlotLabel,
  isPhotoEpisode,
  partitionEpisodes,
  resolveSeriesCover,
  shouldRenderEpisodeDescription,
  showSeasonHeaders,
} from '../../lib/episodePresentation'
import {
  cancelCoverJob,
  isPosterBudgetDropped,
  markPosterFailed,
  posterFailed,
  requestVideoPoster,
} from '../../lib/poster'
import { seriesFramePlan, seriesFrameTarget } from '../../lib/seriesFrame'
import { spriteTileBackground } from '../../lib/spriteFrame'
import { Deck, type DeckFrame } from './Deck'
import { EpisodeEditPanel } from './EpisodeEditPanel'
import { SeriesEditPanel } from './SeriesEditPanel'
import { SeriesOrganizeWizard } from './SeriesOrganizeWizard'
import { EpisodeImagePickerDialog } from './EpisodeImagePickerDialog'
import { ImagePickerDialogShell } from './ImagePickerDialogShell'
import { Lightbox, type LightboxItem } from './Lightbox'
import { TagToken } from './TagToken'
import { CoverImage } from './CoverImage'
import { Button, TONE_VARIANT } from '../ui/button'
import { SecondaryToolbar } from '../ui/secondary-toolbar'
import { DialogShell } from '../ui/dialog'
import { RowCheckbox } from '../ui/selection-bar'
import { addPollLane } from '../../lib/poller'
import { describeUiError } from '../../lib/tgReason'
import { describeSpriteReason, classifySpriteReason } from '../../lib/spriteReason'
import { useTranslation } from '../../i18n'

/**
 * BUG-1164 复报（二次）：**来源行的准入判据**。
 *
 * 用户截图里的每一行都是「未下载 · 无字节」+ 一个 TG ref + 两颗按钮，没有 HASH、
 * 没有文件名/规格/字节 —— 这类条目对「切源/核对」零信息量，却作为可见来源卡常驻。
 * 判据只认**可核对身份**：`contentHash` 或库内 `filePath`。
 *
 * `size` / `hasBytes` 不得当证据：后端 `hasBytes` 由 `file_path` 存在并 stat 得到，
 * 没有 `file_path` 时它必为 false；`size` 只是 TG 消息元信息（真库里 25 条挂到分集
 * 的来源就是 size>0 但 file_path/content_hash 全空），拿它放行会让界面写出
 * 「未下载 · 无字节」的来源卡，正是用户反复报的现象。
 *
 * 纯函数导出，验收脚本直接在页面里调用，不复制实现。
 */
export function hasSourceEvidence(s: Partial<EpisodeSourceRef> | null | undefined): boolean {
  if (!s) return false
  if (String(s.contentHash ?? '').trim()) return true
  return Boolean(String(s.filePath ?? '').trim())
}

/**
 * 剧集介绍折叠阈值（像素）：超过该高度才给「展开 / 收起」（照抄 `SeriesHero.tsx` 的
 * `DESC_CLAMP_PX`，R4 口径一致 —— 短介绍挂一个折叠按钮是噪音）。
 */
const DESC_CLAMP_PX = 64

/**
 * BUG-1368 / V11：标签区折起态限高（2 行）。TagToken 是 `text-[11px]` 单行 chip，
 * 行高约 16px + `gap-y-1`（4px）⇒ 2 行约 36px，取 40px 留字体舍入余量。
 * 与 DESC_CLAMP_PX 同源：用像素阈值 + 真测 scrollHeight，不硬编码标签数量
 * （名称长短差异大，同样个数占的行数不同）。
 */
const TAG_ROW_CLAMP_PX = 40

/**
 * BUG-798（2026-11-04 用户裁定）：「这两个更换按钮能不能做成光标进入图再显示?
 * 一般情况下是不需要显示这个的」—— **supersede BUG-328 的「常驻」旧裁定**。
 *
 * 单一可见性原语：默认 `opacity-0 + pointer-events-none`，光标进入图片容器
 * （`group` 挂在图上）或容器内键盘聚焦时显形。不用 `display:none`，
 * 隐藏态仍可 Tab 聚焦，`group-focus-within` 保证键盘用户也能看见按钮。
 */
const POSTER_OVERLAY_VIS =
  'opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto'

/**
 * BUG-797（用户 2026-11-04 拍板）：两颗「换图」贴片共用同一形态原语，
 * 基准 = **`series-cover-pick`（文案「更换主图」）的全宽黑条**。
 * 用户原话「797 是更换主图的样式,不是更换本集主图的样式」⇒ 以封面那颗为准，
 * **不以** `episode-poster-pick`（内缩 4px + 圆角 + h-7）为准。
 *
 * M13（用户 2026-12-02 裁定）：全宽条贴到父框底边时，必须由**自己**带与父框
 * 一致的底部圆角，不能只依赖父容器裁切。用户原话「底部是脱离整体框的,所有导致
 * 移动上去底部框圆角被破坏」——`backdrop-filter` 会建立自己的合成层，在部分
 * Chromium/WebView 组合下会绕过父级 `overflow-hidden` 的圆角裁切，底部方角
 * 会露到框外。因此这里去掉 `backdrop-blur-sm`，显式 `rounded-b-lg` 与父框
 * `rounded-lg` 对齐；按钮仍是全宽贴片，但不再“脱离整体框”。
 */
const POSTER_PICK_BTN_CLASS =
  `absolute inset-x-0 bottom-0 flex h-8 items-center justify-center gap-1 rounded-b-lg bg-black/70 text-[11px] font-medium text-white transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 ${POSTER_OVERLAY_VIS}`

/**
 * 换图贴片的**唯一渲染实现**：两颗按钮只传语义（testid / 文案 / 回调），
 * 不再各自拼 `<ImageIcon>` + className。这样底部圆角、显隐、聚焦环只有一处，
 * 新增换图入口也不会再漂移出第二套形态。
 */
function PosterPickButton(props: {
  testId: string
  label: string
  hint: string
  onClick: () => void
  iconClassName?: string
}) {
  const { testId, label, hint, onClick, iconClassName = 'h-3.5 w-3.5' } = props
  return (
    <button
      type="button"
      onClick={onClick}
      className={POSTER_PICK_BTN_CLASS}
      title={hint}
      aria-label={label}
      data-testid={testId}
      data-overlay="poster-pick"
    >
      <ImageIcon className={iconClassName} aria-hidden="true" />
      {label}
    </button>
  )
}

/**
 * 本集介绍（右栏）折叠阈值：比剧集介绍宽一档 —— 右栏是阅读位，一屏能读 3 行左右
 * 后再折起（96px ≈ 4 行 12.5px/1.6）。超过即给「…展开」（BUG-641）。
 */
const EP_DESC_CLAMP_PX = 96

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
 * 有 hash ⇒ `内容 <12 位>`；有字节但没算 ⇒ `hash 未计算`；
 * 连本地字节都没有 ⇒ `未下载 · 无字节`（BUG-1071）。
 * **绝不退 `#itemId`**：itemId 是行号，不是内容身份 —— 拿它冒充指纹会让
 * 「两个源是不是同一份内容」变成永远答不出来的问题（用户原话：「文件唯一性证明
 * 无法判断」「屡教不改」）。
 */
function fingerprintText(
  s: {
    contentHash?: string | null
    filePath?: string | null
    absolutePath?: string | null
  },
  t: TFn,
): string {
  const h = sourceFingerprint(s)
  if (h) return t('media.source.fingerprint', { hash: h })
  // BUG-1071：来源来自 TG 消息引用（`ref`），hash 只能由本地字节算出。
  // 「有来源」和「有字节」是两件事 —— 没下载过的条目只有消息坐标，没有文件，
  // 后端回填扫描也按 `file_path IS NOT NULL` 跳过。此时说「hash 未计算」是
  //  misleading：它暗示随时能算，实际得先把字节取回来。
  const hasBytes = Boolean(s.absolutePath || s.filePath)
  return hasBytes
    ? t('media.source.fingerprintUnknown')
    : t('media.source.fingerprintNoBytes')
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
 * 规范真源：`docs/design/decisions/media-episode-image-handover-2026-09-28.md`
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
   * 播放入口（单集）：打开**这一集**，`items` 仍是整部剧集（左右切换的浏览范围）。
   *
   * 用户 2026-11-02 第 1 条之后，`continuous` 不再由这里传入 ——「要一串视频当一个
   * 视频、进度条合并成贯通全局轴」这件事改由 `onPlaySelected`（多选播放）表达：
   * 多选是**显式的序列选择**，单集播放是**打开这一集**。两个意图各有各的入口，
   * 不再靠一个布尔参数在同一个入口上切换（P10：删掉一个入口就连它的专用参数一起删）。
   */
  onPlay: (index: number) => void
  /**
   * BUG-676 → 本轮需求（用户 2026-11-02 第 1 条）：「加入多选播放，而不是全部播放，
   * 播放时播放选中集，其余逻辑不变」。
   *
   * 与 `onPlay` 的区别只有一条：`onPlay` 的序列由父层**扩容成整部剧集**，
   * 这里传入的 `itemIds` 就是**播放序列本身**（按剧集顺序排好、已剔除无字节项）。
   * 其余（连播时间轴、侧栏分集列表、预载）走同一条通路，不另写一套。
   */
  onPlaySelected?: (itemIds: number[]) => void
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
  // BUG-1283：可播性由类型项 playable 控制（特典默认 false → 只保留源浏览），
  // 不再是「是否 photo + 有无字节」的隐式副作用。未知类型按不可直放处理。
  const contentTypes = useContentTypes()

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
  // BUG-469：剧集级整理向导（按资产类型分派：视频 / 图片 / 文字）。
  const [organizeOpen, setOrganizeOpen] = useState(false)
  /**
   * BUG-613：收藏标记（标题行五角星）。乐观更新——先翻本地再打 PATCH，
   * 失败回滚并把原因交给 `onError`；`detail.favorite` 变化（外层刷新/换剧）时跟随。
   */
  const [fav, setFav] = useState<boolean>(props.detail.favorite === true)
  useEffect(() => {
    setFav(props.detail.favorite === true)
  }, [props.detail.id, props.detail.favorite])
  const toggleFav = useCallback(() => {
    const next = !fav
    setFav(next)
    void patchSeries(props.detail.id, { favorite: next }).catch((e) => {
      setFav(!next)
      props.onError?.(e instanceof Error ? e.message : String(e))
    })
  }, [fav, props.detail.id, props.onError])

  /**
   * BUG-759：媒体库直转 —— 分集行「转码」用默认预设（compatible）直接入队，
   * 不弹面板、不离开本页；进度去格式转换页看。失败走 `onError`
   * （ffmpeg 未就绪时后端 422 带原因，界面如实转述）。
   */
  const directEnqueue = useCallback(
    (itemId: number) => {
      createTranscodeJob(itemId, { ...DEFAULT_TRANSCODE_PARAMS })
        .then((job) => {
          // BUG-942：回执迁至右下角通知中心（不再内联 fixed toast）。
          useStore.getState().pushNotification({
            id: `transcode-${itemId}`,
            kind: 'success',
            message: t('media.episode.transcodeQueued', { id: job.id }),
            ttl: 5000,
          })
        })
        .catch((e: unknown) => props.onError?.(e instanceof Error ? e.message : String(e)))
    },
    [props.onError, t],
  )
  /**
   * BUG-851：合集打包（模式 B 流畅度轴）。整部 = 全季视频集 itemId；选中 = 多选勾选集
   * itemId。弹出参数对话框入队，进度去格式转换页看；失败走 `onError`。
   */
  const [packOpen, setPackOpen] = useState(false)
  const [packIds, setPackIds] = useState<number[]>([])
  const openPack = useCallback((ids: number[]) => {
    if (ids.length === 0) return
    setPackIds(ids)
    setPackOpen(true)
  }, [])
  /**
   * BUG-940：分集行「转码」按钮不再直接入队 —— 改为弹出针对该集的单独处理窗，
   * 展示视频信息并提供「转码（默认预设）/ 重建缓存」两个入口。按钮外观、位置、
   * testid 完全不变，仅把点击行为从「直接入队」切换为「开弹窗」。
   */
  const [transcodeTarget, setTranscodeTarget] = useState<MediaEpisode | null>(null)
  /**
   * BUG-709：主图选择对话框。
   *
   * 一个对话框、**两个受体**（C3：剧集封面与每一集的主图是两次独立的选择）：
   * `pickTarget = 'cover'` 写 `media_series.cover_item_id`；
   * `pickTarget = 'episode'` 写 `media_episode.poster_item_id`（用户 2026-11-02
   * 「核心是每一集中选整个的主图」）。
   * 动词只有一个：**选一张**（C1「仅允许选择」）。
   */
  const [coverPickOpen, setCoverPickOpen] = useState(false)
  const [coverSaving, setCoverSaving] = useState(false)
  const [pickTarget, setPickTarget] = useState<'cover' | 'episode'>('cover')
  /** 对话框里当前选中的集（`episode` 受体与「本剧 → 每一集图」这一层都用它） */
  const [pickEpisodeId, setPickEpisodeId] = useState<number | null>(null)
  /**
   * 候选层（C2 固定层序：本剧每集图 → 其他图片）。
   *
   * BUG-717（用户 2026-11-02 第 3 条）：「换图的其他剧集（不分类）和管理路径是一类,
   * 当前分类错误」——原实现把同一批图片按**路径属性**拆成「其他剧集（不分类）」与
   * 「管理路径」两层，用户裁定这两层是**同一类**（都只是「不在本剧的图」），
   * 路径不是分类维度。现在只剩一层。
   *
   * BUG-730（用户 2026-11-03 第 2 条）：「其他图片显示的应该是其他图片,不是其他集!
   * 显示的是所有图片」——旧实现拿 `listMediaItems` 的 `seriesId` 过滤「不是本剧」，
   * 而图片的 `seriesId` 恒为 `null`（该字段只从 `media_episode` 派生，图片挂在
   * `media_episode_image` 上）⇒ 过滤形同虚设，那一层其实是**全库 319 张图**，
   * 标签还只能退回条目标题（读起来像集名）。现在改由服务端
   * `cover-candidates` 给候选：只出图、只出能显示的图、并带上「这张图属于哪部剧」。
   */
  const [pickLayer, setPickLayer] = useState<'series' | 'others'>('series')
  /** BUG-498：系列级图片过滤输入的值。真值驱动 `filteredPickCandidates`，
   *  不是只摆着看的死输入框（见 ImagePickerDialogShell 内的输入与网格）。 */
  const [imageSeriesFilter, setImageSeriesFilter] = useState('')
  /**
   * 「其他图片」层的候选（BUG-1059 滚动自动加载）：
   * 元数据源一次取回（1 个轻量 HTTP，服务端已过滤掉无字节项），但**渲染分批**——
   * 首屏只渲染 `PICK_RENDER_BATCH` 个，滚到底才渲染下一批。真正的痛点是 140 个候选
   * 一次性挂载 ⇒ 同时发 140 个 /sprite、/thumb 把 daemon 拖死（BUG-1057 根因），
   * 所以分批的是**渲染与随之而来的图片请求**，不是元数据 JSON。
   */
  const [pickPool, setPickPool] = useState<CoverPickCandidate[] | null>(null)
  const [pickPoolBusy, setPickPoolBusy] = useState(false)
  /** 当前已渲染的候选数（滚动触底按批增加） */
  const [pickVisibleCount, setPickVisibleCount] = useState(0)
  /**
   * C5：缩略图没就绪的条目**不可选**。旧实现是「黑框但可点」——
   * 点了等于给这一集设了一张看不见的主图（正是用户截图里 8 个黑格的结果）。
   *
   * BUG-730：`/thumb` 对**解码失败**的图会 404（HEIC 等），此时按后端文档回落
   * `/raw` 再试一次；两次都失败才是「真的显示不出来」，此时才禁用。
   * 旧实现没有回落 ⇒ 卡片永远停在「无缩略图 + 点不动」，用户读作「点击无效」。
   */
  const [pickLoaded, setPickLoaded] = useState<Record<number, boolean>>({})
  /** BUG-1240：候选预览所用帧号（video）；选中作本集主图时同号落库，杜绝「预览≠画面」。 */
  const [pickFrameIndex, setPickFrameIndex] = useState<Record<number, number>>({})
  /** 该格已回落到 `/raw`（原图） */
  const [pickRaw, setPickRaw] = useState<Record<number, boolean>>({})
  /**
   * BUG-1215 L2：逐帧选择面板。
   *
   * `framePickItemId` = 被选帧的**视频条目**（不是 episode id）；面板只读
   * `/sprite/meta` + `/sprite/frame/:index`，不触发生成、不 spawn ffmpeg。
   * 关闭时清空 itemId，避免下次打开沿用上一集清单。
   */
  const [framePickItemId, setFramePickItemId] = useState<number | null>(null)
  const [frameMeta, setFrameMeta] = useState<{
    image: string
    cols: number
    count: number
    tile_w: number
    tile_h: number
  } | null>(null)
  useEffect(() => {
    setFrameMeta(null)
    if (framePickItemId == null) return
    const ctrl = new AbortController()
    void fetch(mediaItemSpriteMetaUrl(framePickItemId), { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('sprite meta unavailable'))))
      .then((m: { image?: string; cols?: number; count?: number; tile_w?: number; tile_h?: number }) => {
        if (ctrl.signal.aborted) return
        if (!m.image || !m.cols || !m.count || !m.tile_w || !m.tile_h) return
        setFrameMeta({ image: m.image, cols: m.cols, count: m.count, tile_w: m.tile_w, tile_h: m.tile_h })
      })
      .catch(() => { /* 未生成 ⇒ meta 为空，面板显示引导，不伪装成成功 */ })
    return () => ctrl.abort()
  }, [framePickItemId])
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
  // BUG-1368 / V11：标签区限 2 行 +「+N」展开。真测每个 chip 的 offsetTop
  // 求折起态可见数（名称长短不同，不能按数量硬算），hiddenTags 即「+N」。
  const tagsRef = useRef<HTMLDivElement>(null)
  const [tagsExpanded, setTagsExpanded] = useState(false)
  const [hiddenTags, setHiddenTags] = useState(0)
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
  /**
   * BUG-640：来源的展开状态**按源各自独立**（旧实现是一颗 `sourceOpen` 统管
   * 主版本详情 + 整张备用源列表 ⇒「展开主版本」把别人的路径也一起摊开）。
   * 主版本一个布尔，备用源按 `itemId` 记。
   */
  const [primarySourceOpen, setPrimarySourceOpen] = useState(false)
  /** BUG-1241：本集动作条默认收进「更多」，把详情常驻工具行压到 ≤2 行。 */
  const [episodeActionsOpen, setEpisodeActionsOpen] = useState(false)
  /**
   * BUG-637（用户 2026-10-31 第 3 条后半）：「有一集视频…点击一直无法缓存,可能是转码
   * 中间出错了,后续一直出问题,我感觉这个状态需要标出来」。
   *
   * 引擎在转码失败时留下 `<content_key>.failed.json`，`?probe=1` 会把它读回来。
   * 这里按 `itemId → 失败信息` 记账：
   *   · 聚焦到哪一集就探哪一集（一次一个请求，不做 N+1 全量扫描）；
   *   · 探到失败 ⇒ 右栏出红色徽标 + 「重建缓存」按钮，选集行出红点；
   *   · 一旦重建成功 ⇒ 立刻删掉这条记录（红点与徽标同时消失）。
   *
   * BUG-653（用户 2026-10-31）：「转码失败的视频一直就失败了,永远不会修复」。
   * 引擎补了自愈循环（退避重试），界面必须把这个事实说出来 —— 只写「转码失败」
   * 等于告诉用户「这条死了」，而它其实排在重试队列里。所以记录里带上
   * `attempts` / `retryAt`，显示成「第 N 次失败 · 下次 14:32 自动重试」。
   *
   * BUG-721：类型与状态灯实现移到 `./episodePlayState`（播放页列表共用同一套）。
   */
  const [transcodeFail, setTranscodeFail] = useState<TranscodeFailMap>({})

  /**
   * BUG-641（用户 2026-10-31 第 6 条）：「集介绍要设置上限, 下面加上...展开缩起,
   * 不然破坏样式了」。
   *
   * 本集介绍此前是 `flex-1 + overflow-y-auto`，而它所在的区块本身没有高度约束 ——
   * 一段长文案就能把动作条与来源区块推出可视区，右栏里还套出一根内嵌滚动条。
   * 现在与剧集介绍同口径：超过 `EP_DESC_CLAMP_PX` 才折起并给「…展开」，
   * 换集自动回到折起态（否则上一集的展开状态会泄漏到下一集）。
   */
  const epDescRef = useRef<HTMLParagraphElement>(null)
  const [epDescOverflowing, setEpDescOverflowing] = useState(false)
  const [epDescExpanded, setEpDescExpanded] = useState(false)

  const { playEps, photoEps } = partitionEpisodes(detail)

  /*
   * 多选播放（用户 2026-11-02 第 1 条）：「加入多选播放，而不是全部播放，
   * 播放时播放选中集，其余逻辑不变」。
   *
   * 两个状态：
   * - `selectMode` = 选集器进入多选态（标题行那颗主按钮是唯一开关）；
   * - `pickedEp` = 已选分集 **id 集合**（用 `ep.id`，不是 itemId —— 分集身份是槽位，
   *   同一 itemId 可能被两条分集指向，用 itemId 会一选两行）。
   *
   * 可选项 = 「有字节的视频集」（`playEps` ∩ `hasMediaBytes`）：
   * 图片集走灯箱、无字节集放不出来 —— 让它们可选等于给一个必然落空的承诺（P9）。
   * 不可选的行走「只禁用不隐藏」：仍渲染，`title` 说明原因，勾选框置灰。
   */
  const [selectMode, setSelectMode] = useState(false)
  const [pickedEp, setPickedEp] = useState<Set<number>>(() => new Set())
  const isSelectableEp = useCallback(
    (ep: MediaEpisode) => !isPhotoEpisode(ep) && hasMediaBytes(ep),
    [],
  )
  const selectableEps = detail.episodes.filter(isSelectableEp)
  const allPicked = selectableEps.length > 0 && selectableEps.every((e) => pickedEp.has(e.id))
  const togglePicked = useCallback((epId: number) => {
    setPickedEp((prev) => {
      const next = new Set(prev)
      if (next.has(epId)) next.delete(epId)
      else next.add(epId)
      return next
    })
  }, [])
  const exitSelectMode = useCallback(() => {
    setSelectMode(false)
    setPickedEp(new Set())
  }, [])
  /** 播放选中集：按**剧集顺序**（不是点击顺序）拼序列 —— 选集器读的是「第 N 集」。 */
  const playPicked = useCallback(() => {
    if (!props.onPlaySelected) return
    const ids = detail.episodes.filter((e) => pickedEp.has(e.id)).map((e) => e.itemId)
    if (ids.length === 0) return
    props.onPlaySelected(ids)
    exitSelectMode()
  }, [detail.episodes, pickedEp, props, exitSelectMode])
  /* 切剧集时退出多选：上一部的选择对下一部毫无意义，
     留着只会让「播放选中」播出一部剧里不存在的组合。
     注意只依赖 `detail.id` —— 同一部剧刷新（改名 / 补字节）不清选择，
     用户勾到一半被后台刷新清空是另一种缺陷。 */
  useEffect(() => {
    setSelectMode(false)
    setPickedEp(new Set())
  }, [detail.id])

  /* ★ 2026-11-10：打开剧集不再声明「预烤窗口」（BUG-866 第二轮 A 案：直投是默认，
     ffmpeg 是兜底）。那一声声明唯一的作用是让引擎提前烤相邻集，而播放不读代理 ⇒
     纯浪费 CPU 与磁盘。引擎侧同一道闸在 `BAKE_RETIRED`，端点已不再注册（404）。
     随之删掉 `bakeNotice` 横幅：没有声明就不会有「被预算拒绝」这回事。 */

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
   *
   * BUG-973（2026-11-13）：这条轮询**不再自带定时器**，注册到全局唯一更新循环
   * （`lib/poller.ts`）—— 全应用只有一个 `setInterval` 心跳，lane key 唯一。
   * `refreshCacheTasks` 会随详情变化重建，用 ref 转发避免 lane 重注册（同 key 重注册
   * 会被判成「两个轮询源」）；gate 读 ref，终态即停由全局循环统一执行。
   */
  const cacheTasksTickRef = useRef(refreshCacheTasks)
  useEffect(() => {
    cacheTasksTickRef.current = refreshCacheTasks
  }, [refreshCacheTasks])
  const activeCacheRef = useRef(hasActiveCacheTask)
  useEffect(() => {
    activeCacheRef.current = hasActiveCacheTask
  }, [hasActiveCacheTask])
  useEffect(
    () =>
      addPollLane({
        key: 'series-cache-tasks',
        intervalMs: 5000,
        gate: () => activeCacheRef.current,
        tick: () => cacheTasksTickRef.current(),
      }),
    [],
  )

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
   * BUG-693（用户 2026-11-02 第 5 条）：「考虑 5 是否要支持下移,如果不需要,这时候应该灰度」。
   *
   * 上移 / 下移的受体是**这一集在季内的位置**，边界集没有可换的位置 ⇒ 按钮**置灰**
   * （`disabled`），而不是点了弹一句「已是第一集」。旧实现两颗钮恒可点、失败才报错，
   * 用户读作「点了没反应 / 逻辑错」。
   *
   * 判据：`curIsFirst` = 聚焦集是列表第一行；`curIsLast` = 最后一行。
   * 顺序真源是 `detail.episodes`（后端按 season, episode_no 排好）。
   */
  const curIdx = cur ? detail.episodes.findIndex((e) => e.id === cur.id) : -1
  const curIsFirst = curIdx <= 0
  const curIsLast = curIdx < 0 || curIdx >= detail.episodes.length - 1

  /**
   * ②c：按内容类型分桶（设计 `docs/design/architecture/content-type-and-cache-status.md` §2.2）。
   * 正片仍占分集序列（集号/季分组/上下移全部沿用原逻辑）；PV/PT/花絮/预告/特典
   * 不能挤进正片集号，否则「S1E3」会指向一段预告 —— 它们单独进「附带内容」桶。
   * 老后端不下发 `contentType` 时一律按 `main` 兜底 ⇒ 存量剧集外观不变。
   */
  // BUG-1394 R-A：同号多 part 先聚合为一个「集」，再取主条目（正片 main 优先）
  // 进入正片选集器 —— 否则 E3 part1/part2 会平铺成两个集行，
  // 且删掉 part1 后 part2 仍占 E3，表现为「错误集无法删除」。
  const mainEps = aggregateEpisodeSlots(detail.episodes)
    .filter((slot) => (slot.primary.contentType ?? 'main') === 'main')
    .map((slot) => slot.primary)
  const extraEps = detail.episodes.filter(
    (e) => (e.contentType ?? 'main') !== 'main',
  )

  /**
   * BUG-697（用户 2026-11-02 第 4 条）：**分集播放状态灯**。
   *
   * 原话：「视频针对播放应该有状态灯(后端好像有转码?), 可直接播放, 处理中, 完成, 出问题了.
   * 这些状态都需要评估. 如果出问题了播放是否会正常重建, 这点是之前 BUG 提出的, 是否修复?」
   *
   * BUG-721：判据与灯的渲染移到 `./episodePlayState`（唯一实现）——
   * 播放页右栏列表是同一份事实的另一个出口，两处必须同源（与 BUG-490 同一条纪律）。
   * 本文件只负责把 `transcodeFail` / `cacheTasks` 两份数据喂进去。
   */

  /**
   * BUG-514：**备用源** = `cur.sources` 去掉当前这一条本身。
   *
   * `cur.sources` 是「该集的全部来源」，包含正在播的那一条；而下面那个 `<ul>` 的
   * 语义是「可切换 / 可摘除的**别**的来源」。不过滤时单来源剧集会把主版本再列一遍
   * —— 同一个来源同一句话出现两次，一条给「切为主版本」（本来就已是主版本），
   * 一条给「摘除」（把正在播的来源摘掉）。用户报的「来源浏览」问题就是这个重复。
   */
  const altSources = useMemo(
    // BUG-1164 复报：没有 hash / 没有字节 / 没有本地文件路径的来源**不是证据**，
    // 只是一张写着「未下载 · 无字节」的占位卡。用户截图里 11 行全是这种卡，
    // 既无可核对事实又反复出现 ⇒ 直接不进来源列表（不在 DOM 生成卡片）。
    () => (cur?.sources ?? []).filter(
      (s) => s.itemId !== cur?.itemId && hasSourceEvidence(s),
    ),
    [cur],
  )
  /** 当前主版本本身是否带可核对事实；无事实则改用状态徽标 + 索取容器，不画来源卡。 */
  const curHasEvidence = hasSourceEvidence(cur)

  /**
   * BUG-1083 D2=A + BUG-1125（2026-11-21 用户裁定）：**同一文件的一组 TG 来源**收进一组。
   *
   * 用户原话：「指向同一文件的不同 TG 来源的是一组」。判据是**内容身份**，不是 itemId：
   * 1. `contentHash` 有值 → 按它分组（同一份字节，来自哪个频道都同组）；
   * 2. 没算 hash（实测 421/1408 条无 hash）→ 回退到**规范化文件路径**
   *    （去前后空白 / 统一 `\\` 为 `/` / 忽略大小写）—— 同一文件不会被拆成多组；
   * 3. 两者都无 → 才按 itemId 独立成组（「不知道是不是同一份」不硬并，BUG-549 纪律）。
   *
   * 绝不再用裸 itemId 直接分组：那正是用户说的「同文件不同来源散成一组组」的根因。
   */
  const sourceGroups = useMemo<
    { key: string; hash: string | null; items: EpisodeSourceRef[] }[]
  >(() => {
    const m = new Map<string, { key: string; hash: string | null; items: EpisodeSourceRef[] }>()
    for (const s of altSources) {
      const hash = s.contentHash?.trim() || null
      const pathKey = (s.filePath ?? '').trim().replace(/\\/g, '/').toLowerCase()
      const key = hash
        ? `hash:${hash}`
        : pathKey
          ? `path:${pathKey}`
          : `item:${s.itemId}`
      const g = m.get(key) ?? { key, hash, items: [] }
      g.items.push(s)
      m.set(key, g)
    }
    return [...m.values()]
  }, [altSources])
  /**
   * BUG-1110 复报：来源只有**一个展开层**，而且展开单位必须是「组」。
   * 旧实现把同一 `sourcesOpen` 套到所有组，组头没有自己的开关；用户既要逐组看证据，
   * 又不能被要求逐条点「视频内容」二次展开。现在：每组一枚组级开关，组开则组内
   * 全部来源条目与操作一次展开；顶部「展开全部」是组集合的批量操作，不是第二层。
   */
  const [expandedSourceGroups, setExpandedSourceGroups] = useState<Set<string>>(new Set())
  useEffect(() => {
    setExpandedSourceGroups(new Set())
  }, [cur?.itemId])
  const allSourceGroupsOpen =
    sourceGroups.length > 0 && sourceGroups.every((g) => expandedSourceGroups.has(g.key))
  const toggleAllSourceGroups = () => {
    setExpandedSourceGroups(allSourceGroupsOpen
      ? new Set()
      : new Set(sourceGroups.map((g) => g.key)))
  }
  const toggleSourceGroup = (key: string) => {
    setExpandedSourceGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const expandAllSourceGroups = () => {
    setExpandedSourceGroups(new Set(sourceGroups.map((g) => g.key)))
  }

  // BUG-573：来源行的**容器/编码**（HEVC/H.264、MP4/Matroska…）。分辨率/码率/大小/
  // 时长已由 BUG-113 的 `EpisodeSourceRef` 下发（`sourceQualityText` 渲染），但这两项
  // 只有 ffprobe 能采集 —— 引擎 `/format` 端点缓存式下发；ffprobe 缺失降级
  // `available:false` ⇒ 这里静默无数据（插件形态的可选依赖，绝不报错打扰）。
  const [itemFormats, setItemFormats] = useState<
    Record<number, NonNullable<ItemFormat['format']>>
  >({})
  /**
   * BUG-981：进详情页就把**本剧所有有字节的集**探一遍，结论由引擎写进 `format_json`，
   * 之后弹窗/徽标/播放选路都读缓存，不再「谁点谁现探」。
   *
   * 为什么放在详情页而不是入库：探的是文件头，文件得先在盘（入库时可能还没下完）；
   * 为什么不是全库回填：那是 459 次 ffprobe，成本与收益都不对等。
   * 只探有字节的集；无字节的没有文件可探，硬探只会得到 `available:false`。
   */
  const probeIds = (() => {
    const ids = new Set<number>()
    for (const e of props.detail.episodes) if (hasMediaBytes(e)) ids.add(e.itemId)
    if (cur) {
      ids.add(cur.itemId)
      for (const s of cur.sources ?? []) ids.add(s.itemId)
    }
    return [...ids]
  })()
  const formatIdsKey = probeIds.join(',')
  useEffect(() => {
    if (!formatIdsKey) return
    let alive = true
    const ids = formatIdsKey.split(',').map(Number)
    /**
     * 并发 3：每个 ffprobe 是一个子进程，一屏 40 集同时探会把 CPU 顶满
     * （用户此刻正在看这一页）。串完即止，不重试 —— 引擎侧命中缓存时是毫秒级。
     */
    const CONCURRENCY = 3
    let next = 0
    const worker = async () => {
      while (alive) {
        const id = ids[next++]
        if (id == null) return
        try {
          const f = await fetchItemFormat(id)
          if (!alive) return
          if (f.available && f.format) {
            setItemFormats((m) => (m[id] ? m : { ...m, [id]: f.format! }))
          }
        } catch {
          /* 降级契约：拉不到就没有徽标/信息，绝不报错打扰 */
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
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
   * BUG-982：弹窗的「视频信息」是主内容 —— 它不能只在点开时才有数据。
   * 上面那轮只覆盖当前主版本与备选来源，弹窗指向的若是没有数据的条目就补探一次
   * （引擎侧命中 `format_json` 缓存则秒回，不重复跑 ffprobe）。
   */
  const targetFormat = transcodeTarget ? itemFormats[transcodeTarget.itemId] : undefined
  useEffect(() => {
    if (!transcodeTarget) return
    const id = transcodeTarget.itemId
    if (itemFormats[id]) return
    let alive = true
    fetchItemFormat(id)
      .then((f) => {
        if (!alive || !f.available || !f.format) return
        setItemFormats((m) => (m[id] ? m : { ...m, [id]: f.format! }))
      })
      .catch(() => {
        /* 降级契约：探不到就是「无数据」，不打扰用户 */
      })
    return () => {
      alive = false
    }
  }, [transcodeTarget, itemFormats])

  /**
   * BUG-982：弹窗的信息行。
   *
   * 这里回答的是「这一集是什么」，不是「要不要转码」：容器、视频编码、音频编码、
   * 位深四项凑齐才能说清「本机能不能直解」—— 只报视频编码会漏掉「mp4 里装 AC3」
   * 「10bit HEVC」这类视频编码正常但解不动的组合。数据缺失一律 `—`，不编造。
   */
  const videoInfoRows: ({ group: string } | { key: string; label: string; value: string })[] =
    (() => {
      const tgt = transcodeTarget
      if (!tgt) return []
      const f = targetFormat ?? null
      const dash = '—'
      const codecText =
        [f?.codec ? String(f.codec).toUpperCase() : '', f?.profile ?? '']
          .filter(Boolean)
          .join(' · ') || dash
      const audioText = !f
        ? dash
        : f.audioCodec
          ? [
              String(f.audioCodec).toUpperCase(),
              f.audioChannels ? t('media.episode.channelCount', { n: f.audioChannels }) : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : t('media.episode.noAudioTrack')
      const playable = targetFormat
        ? isBrowserNativePlayable({ available: true, format: targetFormat })
        : null
      /**
       * BUG-986 实测裁定：音频编码不参与可播性判据。本机 Chromium/Edge 157
       * + Windows Media Foundation 能解 mp4 里的 AC-3（webkitAudioDecodedByteCount
       * 持续增长证明音轨真在解码）。「能播就播」—— 这里只按容器 + 视频编码
       * 判选路，音频一律不作为降级理由，也不再输出音频专属告警措辞。
       */
      const playbackText =
        playable === null
          ? dash
          : !playable
            ? t('media.episode.playbackViaStream', {
                codec: (f?.codec ?? '').toUpperCase() || dash,
              })
            : t('media.episode.playbackDirect')
      return [
        { group: t('media.episode.videoInfoGroupMedia') },
        { key: 'container', label: t('media.episode.videoInfoContainer'), value: f?.container ?? dash },
        { key: 'codec', label: t('media.episode.videoInfoVideoCodec'), value: codecText },
        { key: 'audio', label: t('media.episode.videoInfoAudio'), value: audioText },
        {
          key: 'bitdepth',
          label: t('media.episode.videoInfoBitDepth'),
          value: f?.bitDepth ? `${f.bitDepth}-bit` : dash,
        },
        {
          key: 'resolution',
          label: t('media.episode.videoInfoResolution'),
          value: tgt.width && tgt.height ? `${tgt.width}×${tgt.height}` : dash,
        },
        {
          key: 'duration',
          label: t('media.episode.videoInfoDuration'),
          value: tgt.duration ? fmtDuration(tgt.duration) : dash,
        },
        {
          key: 'bitrate',
          label: t('media.episode.videoInfoBitrate'),
          value: tgt.bitrateKbps ? `${tgt.bitrateKbps} kbps` : dash,
        },
        {
          key: 'size',
          label: t('media.episode.videoInfoSize'),
          value: tgt.size ? formatBytes(tgt.size) : dash,
        },
        { group: t('media.episode.videoInfoGroupFile') },
        { key: 'title', label: t('media.episode.videoInfoTitle'), value: tgt.title ?? dash },
        {
          key: 'source',
          label: t('media.episode.videoInfoSource'),
          value:
            tgt.source === 'tg'
              ? t('media.episode.sourceTg')
              : t('media.episode.sourceLocal'),
        },
        { key: 'path', label: t('media.episode.videoInfoPath'), value: tgt.filePath ?? dash },
        { group: t('media.episode.videoInfoGroupPlay') },
        { key: 'playback', label: t('media.episode.videoInfoPlayback'), value: playbackText },
      ]
    })()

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
  /** 主版本的外链出口（BUG-640：6 个动作齐备，主版本也要有「在浏览器打开」）。 */
  const curTgUrl = cur ? sourceMessageUrl(cur.source, cur.ref) : null
  /**
   * BUG-640 补：主版本行的**坐标信息**（`TG · 1234:5678` / `本地`）。
   *
   * 为什么必须常显在信息行（BUG-265 / BUG-611）：坐标是**信息**，不是控件。
   * 重写来源块时一度只剩展开态里的 `sourceOriginText`，于是「这一集从哪个源来的」
   * 默认看不见 —— 正是 BUG-265 判据③查的「只剩 #itemId」。跳转按钮在第三行，
   * 与这条信息互不替代。
   */
  const primaryOriginLabel = cur
    ? `${cur.source ? t(sourceLabelKey(cur.source)) : t('source.local')}${
        cur.ref ? ` · ${cur.ref}` : ''
      }`
    : ''
  /** 备用源行的同一段坐标（同口径：信息，不是控件）。 */
  const originLabelOf = (s: { source?: string | null; ref?: string | null }) =>
    `${s.source ? t(sourceLabelKey(s.source)) : t('source.local')}${s.ref ? ` · ${s.ref}` : ''}`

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
    // BUG-1368：标签展开态随剧集归零，避免上一作品的展开态泄漏到下一作品。
    setTagsExpanded(false)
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

  /**
   * BUG-1368 / V11：标签折起态隐藏了几个（「+N」的真源）。
   *
   * 折起态容器带 `overflow-hidden`，但被裁掉的 chip **仍在 DOM 里**，
   * `offsetTop` 可正常读到 —— 据此按真实行分布算前 2 行可见数，
   * hidden = 总数 − 可见数。名称长短不同导致「同数量占不同行数」，故不按数量硬算。
   * 展开态不重算（此时全部可见，保留上次折起时的 hidden 供按钮显示「收起」）。
   */
  /**
   * 真实测量：从容器子节点读每个 TagToken 的 offsetTop，按行归组求前 2 行可见数。
   * 抽成函数供「回调 ref 挂载时」与「数据/展开态变化时」两条路径共用 ——
   * 只在 useEffect 里测会踩 BUG-593 同款挂载时序坑：首次 detail.tags 到达时
   * DOM 尚未挂载 ⇒ tagsRef.current=null ⇒ hiddenTags 永远 0，按钮不出现。
   */
  const measureTags = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    // 展开态不重算也不清零：保留折起时算出的 hiddenTags，按钮据此显示「收起」。
    if (tagsExpanded) return
    if (detail.tags.length === 0) {
      setHiddenTags(0)
      return
    }
    const tops = Array.from(el.children)
      .filter((c): c is HTMLElement => c instanceof HTMLElement && c.getAttribute('data-tag-token') === '1')
      .map((c) => c.offsetTop)
    setHiddenTags(hiddenCount(detail.tags.length, visibleCountInRows(tops, 2)))
  }, [detail.tags, tagsExpanded])

  useEffect(() => {
    measureTags(tagsRef.current)
  }, [measureTags, detail.id])

  /* 回调 ref：容器挂载/换剧集重建的那一刻立刻测，不依赖 effect 的挂载时序。 */
  const tagsRefCallback = useCallback((el: HTMLDivElement | null) => {
    tagsRef.current = el
    if (el) measureTags(el)
  }, [measureTags])

  /**
   * BUG-641：本集介绍超阈值判定 + 换集复位。
   *
   * 依赖里带 `cur?.id`：换集必须重新量（上一集长、这一集短 ⇒ 按钮要消失），
   * 同时把展开态归零 —— 否则「第 3 集展开过」的状态会带到第 4 集，
   * 表现为「短介绍一进来就是全展开、且没有收起按钮」。
   */
  useEffect(() => {
    setEpDescExpanded(false)
  }, [cur?.id])

  useEffect(() => {
    const el = epDescRef.current
    setEpDescOverflowing(el != null && el.scrollHeight > EP_DESC_CLAMP_PX + 4)
  }, [cur?.id, cur?.description, epDescExpanded])

  /**
   * BUG-637：聚焦到哪一集就探一次这条内容的转码状态。
   * 一次一个请求（`probe=1` 只 stat 代理目录，不 spawn 转码）；
   * 切集时旧的探针结果不撤销 —— 失败是**内容级**事实，用户切走再回来不该丢。
   */
  useEffect(() => {
    const id = cur?.itemId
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
  }, [cur?.itemId])

  /**
   * BUG-637：重建缓存（删代理产物 + 失败标记），成功后清掉本地红点/徽标。
   *
   * BUG-653：删完必须**立刻重烤**。旧实现只删不烤，用户点完「重建缓存」界面看起来好了，
   * 实际要等他再点一次播放才动 —— 而自愈循环那时也没标记可消费。清标记 + 触发烤制
   * 是同一个动作的两半，拆开就是「点了没反应」。
   */
  const rebuildTranscode = async () => {
    const id = cur?.itemId
    if (!id) return
    const r = await resetMediaStream(id)
    if (!r.ok) {
      onError(t('media.episode.transcodeRebuildFailed', undefined, '重建缓存失败'))
      return
    }
    setTranscodeFail((m) => {
      const next = { ...m }
      delete next[id]
      return next
    })
  }

  /** 播放下标必须相对 `detail.episodes`（父层 `episodesToItems` 用的是全量序列） */
  const playEpisode = (ep: MediaEpisode) => {
    props.onPlay(detail.episodes.indexOf(ep))
  }

  /**
   * BUG-497：来源行「浏览 / 播放」的复用动作。只**查看**、不改写主版本 ——
   * 复用既有 `onPreviewSource`（查看来源内容），父层未下发时退回 `playEpisode`
   * （播放本集）。刻意不调用 switchSource / detachSource / attachSource：
   * 浏览不是「设为主版本」。
   */
  const browseSourceItem = (itemId: number) => {
    if (props.onPreviewSource) props.onPreviewSource(itemId)
    else if (cur) playEpisode(cur)
  }

  /** BUG-497：多来源浏览时的「单条确认选择」开关；选中项只用于浏览，不改主版本。 */
  const [browsePickOpen, setBrowsePickOpen] = useState(false)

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

  // BUG-942/1261/1306：真·不可播（分集无字节）只走这一条通知；
  // 组缺口提示已撤档，不再有第二条通知与其互相替换。
  useEffect(() => {
    const store = useStore.getState()
    if (missingCount <= 0) {
      store.dismissNotification('series-cache-missing')
      return
    }
    const actions: NotificationAction[] = [{
      label: t('media.series.fillMissing', { n: missingCount }),
      testid: 'series-recache-missing',
      onClick: () => cacheMissingEpisodes(),
    }]
    store.pushNotification({
      id: 'series-cache-missing',
      kind: 'warn',
      message: t('media.series.cacheMissing', { n: missingCount }),
      actions,
      ttl: 8000,
    })
  }, [missingCount, t])

  /* BUG-1306：组缺口提示已按用户裁定移除并撤档；真·不可播（分集无字节）仍走上方通知。 */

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
  /*
   * BUG-771 替换（用户 2026-11-07 裁定：「拆到指定集」那个功能是错的，新功能可以包含）。
   *
   * 旧实现把「把内容放进某个槽位」挂在**拆分**上（`split_series` + 目标集号），于是同一个
   * 意图要先经过会重编号的拆剧路径。用户要的是**移动**：内容是身份、集是槽位；指定第 X 集
   * 就落第 X 集，**不累加、不后移**，该集已有内容则并入其备用来源。
   *
   * 所以只保留一个动作「移到指定集」，两个入口共用同一后台引擎（`move_item_to_slot`）：
   *   ① 备用来源行 → 单源；② 多选态 → 批量（旧「勾选一批 → 全部落到某一集」由此承接）。
   */
  const [moveOpen, setMoveOpen] = useState(false)
  const [moveItemIds, setMoveItemIds] = useState<number[]>([])
  /* BUG-1358：弹窗必须区分「只移这一条」与「批量移多条主源」。
   * 作用域由入口传来的 itemId 数量派生，不新增第二个写入出口。 */
  const [moveScope, setMoveScope] = useState<'single' | 'batch'>('single')
  const [moveTargetSeriesId, setMoveTargetSeriesId] = useState<number | ''>('')
  const [moveTargetSeason, setMoveTargetSeason] = useState(1)
  const [moveTargetEpisodeNo, setMoveTargetEpisodeNo] = useState(1)
  const [moving, setMoving] = useState(false)
  const [moveSeriesOptions, setMoveSeriesOptions] = useState<{ id: number; title: string }[]>([])
  /*
   * BUG-1087：摘除是破坏性动作（可能连本地字节一起删），必须先确认再执行。
   * 之前按钮直接调用且无 busy 态 —— API 挂起时界面零反馈，用户看到的是「点击卡住」。
   * 这里给一个受控弹窗：确认/取消 + 「同时删除本地文件」勾选（默认不勾 = 只摘关联）。
   */
  const [detachAsk, setDetachAsk] = useState<{ epId: number; itemId: number } | null>(null)
  const [detachDeleteLocal, setDetachDeleteLocal] = useState(false)
  const [detaching, setDetaching] = useState(false)
  useEffect(() => {
    if (moveOpen && moveSeriesOptions.length === 0) {
      // 目标可以是**本剧**（把源挪到本剧另一集），所以这里不过滤 `detail.id`。
      // 目标剧列表同样只用唯一目录真源：详情里的「移到」不得凭空造出
      // 入库弹窗/剧集墙看不到的剧集。
      loadSeriesCatalog()
        .then((items) =>
          setMoveSeriesOptions(items.map((s) => ({ id: s.id, title: s.title ?? String(s.id) }))),
        )
        .catch(() => setMoveSeriesOptions([]))
    }
  }, [moveOpen, moveSeriesOptions.length])
  // BUG-872：原生 <select> 的 OS 弹层宽度按内容自定、长标题会横向撑破并溢出视口右缘
  // （白矩形异常）。改用 NativeSelect：弹层 w-full（= 触发器宽，被弹窗 max-w-sm 约束）+
  // option truncate，弹层永远不超出弹窗宽度 ⇒ 不再溢出右缘。
  const moveSelectOptions = (() => {
    const opts = moveSeriesOptions.map((s) => ({
      value: String(s.id),
      label: s.id === detail.id ? `${s.title}${t('media.series.moveSlotThisSeries')}` : s.title,
    }))
    if (!moveSeriesOptions.some((s) => s.id === detail.id)) {
      opts.unshift({ value: String(detail.id), label: detail.title || String(detail.id) })
    }
    return opts
  })()
  /**
   * BUG-771 切片 D：落位预览的真值来源是**目标剧的分集表**，不是把 hint 复述一遍。
   * `null` = 尚未读到/读取失败，是独立可分辨的未知态 —— 绝不把「不知道」画成「槽位为空」。
   *
   * BUG-956（用户 2026-11-13「拆分后视频不见了」实证链 B）：目标=本剧时旧实现直接复用
   * 父层 `detail.episodes`——后台入库/移动改库后面板不刷新，预览把**已占用**的槽位画成
   * 「该集当前为空」（活库 EP2 已有内容、截图预览却说为空，实锤）。占用结论驱动的是
   * 「并入备用来源」这种不可逆落位，必须读**实时分集表**：每次打开/切换目标都重新
   * `getSeries`，同剧也走同一条取数路径，不留第二真源。
   */
  const [moveTargetEpisodes, setMoveTargetEpisodes] = useState<MediaEpisode[] | null>(null)
  const [moveTargetLoading, setMoveTargetLoading] = useState(false)
  useEffect(() => {
    if (!moveOpen) return
    if (moveTargetSeriesId === '') {
      setMoveTargetEpisodes(null)
      setMoveTargetLoading(false)
      return
    }
    let cancelled = false
    setMoveTargetEpisodes(null)
    setMoveTargetLoading(true)
    void getSeries(moveTargetSeriesId)
      .then((d) => {
        if (!cancelled) setMoveTargetEpisodes(d.episodes)
      })
      .catch(() => {
        if (!cancelled) setMoveTargetEpisodes(null)
      })
      .finally(() => {
        if (!cancelled) setMoveTargetLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [moveOpen, moveTargetSeriesId])

  /**
   * 目标槽是否被占：按「一集恒一行」的槽位定义，合集（BUG-039）占用
   * `episodeNo..episodeNoEnd` 整段，点落在区间内就算已占 —— 只比等号会漏判合集。
   */
  const moveOccupant: MediaEpisode | null =
    moveTargetEpisodes?.find(
      (ep) =>
        ep.season === moveTargetSeason &&
        ep.episodeNo <= moveTargetEpisodeNo &&
        (ep.episodeNoEnd ?? ep.episodeNo) >= moveTargetEpisodeNo,
    ) ?? null
  const moveTargetTitle =
    moveSelectOptions.find((o) => o.value === String(moveTargetSeriesId))?.label ??
    String(moveTargetSeriesId)

  /**
   * BUG-1358：把「共 N 个来源」换成逐条可核对的清单。
   * 标签只从详情现查（主条目 + 同集备用源），不另立来源真源；
   * 查不到的 id 只显示裸 id，绝不猜标题。
   */
  const moveSourceLabels = useMemo(() => {
    const labels = new Map<number, string>()
    for (const ep of detail.episodes) {
      labels.set(ep.itemId, `${episodeSlotLabel(ep)} · ${ep.title || `#${ep.itemId}`}`)
      for (const s of ep.sources ?? []) {
        labels.set(s.itemId, `${episodeSlotLabel(ep)} · ${s.title || `#${s.itemId}`}`)
      }
    }
    return moveItemIds.map((id) => ({ id, label: labels.get(id) ?? `#${id}` }))
  }, [detail.episodes, moveItemIds])

  const openMove = async (itemIds: number[]) => {
    if (itemIds.length === 0) return
    /*
     * BUG-1164：分集槽位只收 video（DB 触发器 video-only，后端 move-to-slot 现在
     * 对非 video 返回 422）。备份来源行里可能混入 photo（迁移/历史数据），
     * 旧实现把整组 itemId 送进弹窗，提交时第一个 photo 就把整批打断成 500。
     * 入口按 kind 过滤：可移动的 video 照常进弹窗；被挡的非 video 明确报出
     * itemId，用户知道「为什么这组没动」，而不是收到一条裸 SQLite 串。
     *
     * BUG-1165：两表查不到 kind 的 id **不得默认放行**（3147 正因为不在表里
     * 被当 video 送进槽位 → 422）。先同步缓存：缺失 id 回查落库 getMediaItem，
     * 以 media_item.kind 为最终判据；回查失败（网络/不存在）按拒绝处理，不猜 video。
     */
    const kinds = new Map<number, string | null | undefined>()
    for (const s of altSources) kinds.set(s.itemId, s.kind)
    for (const e of detail.episodes) kinds.set(e.itemId, e.kind ?? 'video')
    const unknownIds = itemIds.filter((id) => kinds.get(id) == null)
    if (unknownIds.length > 0) {
      for (const id of unknownIds) {
        try {
          const item = await getMediaItem(id)
          kinds.set(id, item.kind)
        } catch {
          kinds.set(id, 'unknown')
        }
      }
    }
    const rejected = itemIds.filter((id) => {
      const k = kinds.get(id)
      return k == null || k !== 'video'
    })
    const movable = itemIds.filter((id) => !rejected.includes(id))
    if (rejected.length > 0) {
      onError(t('media.series.moveSlotNonVideo', { ids: rejected.join(', ') }))
    }
    if (movable.length === 0) return
    setMoveItemIds(movable)
    setMoveScope(movable.length === 1 ? 'single' : 'batch')
    setMoveTargetSeriesId(detail.id)
    setMoveTargetSeason(cur?.season ?? 1)
    setMoveTargetEpisodeNo(1)
    setMoveOpen(true)
  }
  /**
   * 提交移动。**串行**执行：多个来源落同一集时，第一个成为主条目、其余并入备用来源是
   * 后端按顺序的判据；并发会让「谁是主源」不确定。
   */
  const submitMove = () => {
    if (moving || moveItemIds.length === 0) return
    if (moveTargetSeriesId === '') {
      onError(t('media.series.moveSlotTargetRequired'))
      return
    }
    const targetSeriesId = moveTargetSeriesId
    setMoving(true)
    void (async () => {
      let moved = 0
      let secondary = 0
      try {
        for (const id of moveItemIds) {
          const r = await moveItemToSlot(id, targetSeriesId, moveTargetEpisodeNo, moveTargetSeason)
          moved += 1
          if (r.becameSecondary) secondary += 1
        }
        onError(t('media.series.moveSlotDone', { moved, secondary }))
        setMoveOpen(false)
        setMoveItemIds([])
        exitSelectMode()
        onChanged()
      } catch (e: unknown) {
        onError(e instanceof Error ? e.message : String(e))
      } finally {
        setMoving(false)
      }
    })()
  }
  /**
   * BUG-704：整理（预览 → 应用两步）。
   *
   * 用户 2026-11-02：「管理的基础需求就是文件归类、管理」—— 整理是基础动作。
   * `plan` 为 null 表示还没预览；打开弹层时**先预览**，用户看到「会改什么」再点应用，
   * 绝不一键直接改库。
   */
  const [normalizeOpen, setNormalizeOpen] = useState(false)
  const [normalizePlan, setNormalizePlan] = useState<SeriesNormalizePlan | null>(null)
  const [normalizing, setNormalizing] = useState(false)
  const [normalizeError, setNormalizeError] = useState('')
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
    // 「放进已有剧集的指定集」不再是拆分的目的地分支 —— 那是移动（见 submitMove）。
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

  /**
   * BUG-704：打开整理 → **先预览**（dry-run，一行不写库）。
   *
   * 用户 2026-11-02：「管理的基础需求就是文件归类、管理」。整理会改用户数据，
   * 所以必须「看到会改什么 → 再点应用」，不允许一键直接落库。
   */
  const openNormalize = () => {
    setNormalizeOpen(true)
    setNormalizePlan(null)
    setNormalizeError('')
    setNormalizing(true)
    normalizeMediaSeries(detail.id, false)
      .then((plan) => setNormalizePlan(plan))
      .catch((e: unknown) => setNormalizeError(e instanceof Error ? e.message : String(e)))
      .finally(() => setNormalizing(false))
  }

  /**
   * 应用整理（真写）：只统一标题。路径只报告，不在这里动文件。
   *
   * BUG-729：不再报「归并 N 集」—— 这个能力已被用户裁定为**事实错误**并整条删除
   * （`origin_episode_no` 是来源坐标，不是「错编」的证据）。`plan.merged` 恒空。
   */
  const applyNormalize = () => {
    if (normalizing) return
    setNormalizing(true)
    setNormalizeError('')
    normalizeMediaSeries(detail.id, true)
      .then((plan) => {
        setNormalizePlan(plan)
        onError(t('media.series.normalizeApplied', { titles: plan.titles.length }))
        onChanged()
      })
      .catch((e: unknown) => setNormalizeError(e instanceof Error ? e.message : String(e)))
      .finally(() => setNormalizing(false))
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

  /**
   * BUG-1051：打开「未归属图片」灯箱 —— 范围只有 `detail.unassignedImages`。
   *
   * 这些图入剧不入集，故**不进播放序列、不进任何 episode.images、没有摘除入口**
   * （episodeId = null）。bytes 缺省（老后端）按「未知」透传 undefined，让 Lightbox
   * 仍尝试加载；明确为 0 才判无字节走占位。
   */
  const openUnassignedLightbox = (index: number) => {
    const imgs = detail.unassignedImages ?? []
    if (imgs.length === 0) return
    setLightbox({
      items: imgs.map((img) => ({
        src: img.poster ?? mediaItemUrl(img.itemId),
        alt: t('media.series.unassignedImages'),
        itemId: img.itemId,
        hasBytes: typeof img.bytes === 'number' ? img.bytes > 0 : undefined,
      })),
      index,
      isPhotoOnly: false,
      episodeId: null,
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
   * BUG-709（用户 2026-11-02 第 1 条）：「主栏换图, **仅允许选择**, 所以图全部都是从
   * **当前剧集 → 每一集图 / 其他剧集(不分类) | 管理路径**下选择. **核心是每一集中选整个的主图**.」
   *
   * BUG-645 的方向（「从所有集中选择」）是对的，但实现把**集**直接当成了候选图
   * （`push(ep.itemId, episodeSlotLabel(ep))`）：视频集的 `itemId` 是一段视频，
   * 它的「缩略图」要靠服务端抽帧，抽不到就是一片黑框 —— 用户截图里 `S1E1…S1E8`
   * 八格全黑正是这个。本档起 **「集」不再是候选，只有「图」才是候选**。
   *
   * 候选分层固定（C2，层序不可换、同层不得混入另一层的条目）：
   *   ① 本剧 → 每一集的图（先选集，再选这一集的图）；
   *   ② 其他剧集（不分类）；
   *   ③ 管理路径（受管根下的文件）。
   *
   * 受体（写哪儿）与候选（从哪选）正交：`pickTarget = 'cover'` 写剧集封面，
   * `'episode'` 写这一集的主图 —— 用户说的「核心是每一集中选整个的主图」就是后者。
   */
  const pickEp =
    detail.episodes.find((e) => e.id === pickEpisodeId) ?? cur ?? detail.episodes[0] ?? null

  /** 本剧已用的图片条目（「其他剧集」层不重复列出本剧的图） */
  /**
   * BUG-1236（用户 2026-12-03「其他图片层混进本剧视频」）：本剧**视频本体**也属「本剧」，
   * 必须一起排除。旧实现只收集 `ep.images`，于是本剧视频条目落在「其他图片」层 ——
   * 那一层是「别的剧的图」，出现本剧视频既违背层语义，又让用户在本该「换一张别的图」
   * 的地方看到「点我生成本集帧图」，是换图器最典型的认知混乱。
   */
  const ownImageIds = (() => {
    const s = new Set<number>()
    for (const ep of detail.episodes) {
      if (ep.itemId > 0) s.add(ep.itemId)
      for (const img of ep.images ?? []) s.add(img.itemId)
    }
    for (const g of detail.album ?? []) for (const img of g.images) s.add(img.itemId)
    return s
  })()

  /**
   * ① 本剧 → 这一集的图。
   *
   * BUG-1157（用户反复报「视频的抽帧图呢？没有图片就黑了？」）：视频集**自身的抽帧帧**
   * 必须是这一层的候选 —— 它和挂图并列，取中间帧作主图。BUG-709 曾以「video itemId
   * 塞进 <img> 会黑框」为由把视频候选一刀切禁掉，但 `SpriteThumb` 走 `/sprite/meta`
   * 纯读清单 + `/sprite.jpg` 拿真实抽帧字节（BUG-960/1057），黑框的根因是**渲染方式**不是「视频不能当候选」。
   * 正确修法是把视频按 `kind:'video'` 接进候选，让渲染层抽帧，而不是隐藏整个来源。
   *
   * 去重按 itemId：挂图若恰好指向视频本体 id（异常存量）只保留一份。
   *
   * BUG-1158：集号主文案与主界面 `episode-pick` 同口径 =「第 N 集」，绝不直译
   * `episodeSlotLabel` 的区间串（`S1E1-6` / `S1E7-12`）—— 那把结构槽位误读成
   * 来源数据，且与「区间内另有独立单集行」的存量数据冲突（来源一致性）。
   * 区间槽位仍留在 tooltip / `data-slot-label` 供排查，不占行内主文案。
   */
  const layerSeries = (() => {
    const out: { itemId: number; kind: 'video' | 'photo'; label: string; hint: string | null }[] = []
    const seen = new Set<number>()
    if (pickEp && pickEp.kind === 'video' && pickEp.itemId > 0 && !seen.has(pickEp.itemId)) {
      seen.add(pickEp.itemId)
      out.push({
        itemId: pickEp.itemId,
        kind: 'video',
        label: `${t('media.series.episodeIndex', { n: pickEp.episodeNo })} · ${t('media.series.coverOtherVideo')}`,
        hint: null,
      })
    }
    for (const [i, img] of (pickEp?.images ?? []).entries()) {
      if (seen.has(img.itemId)) continue
      seen.add(img.itemId)
      out.push({
        itemId: img.itemId,
        kind: 'photo',
        label: `${t('media.series.episodeIndex', { n: pickEp!.episodeNo })} · ${t('media.series.coverImageNo', { n: i + 1 })}`,
        hint: null,
      })
    }
    return out
  })()

  /**
   * ② 其他图片 —— 平铺，不按剧集分组（用户原话「不分类」），也不按路径分组
   * （BUG-717：路径不是分类维度）。
   *
   * BUG-730：**这一层只有图，没有集**。文案由「归属」生成，绝不拿条目标题当主文案
   * —— 图片的 title 常是消息正文或集名，显示出来就会被读成「其他集」（用户报的
   * 「其他图片显示的应该是其他图片,不是其他集」）。归属由服务端按
   * `media_episode_image → media_episode → media_series` 解析，散图为 `null`。
   */
  const layerOthers = (pickPool ?? [])
    .filter((it) => !ownImageIds.has(it.itemId))
    .map((it) => ({
      itemId: it.itemId,
      /** BUG-960 A：透传类型，video 候选走 sprite 中间帧而非 `/thumb`（对视频恒 404）。 */
      kind: it.kind,
      label: it.ownerSeriesTitle
        ? t('media.series.coverOtherFrom', {
            series: it.ownerSeriesTitle,
            ep: it.ownerEpisodeNo == null ? '' : ` E${it.ownerEpisodeNo}`,
          })
        : (it.kind === 'video'
            ? t('media.series.coverOtherVideo')
            : t('media.series.coverOtherLoose')),
      hint: it.title || null,
    }))

  const pickCandidates = pickLayer === 'series' ? layerSeries : layerOthers
  /** BUG-498：过滤后的图片候选 —— 网格与空态都只认这一份，输入变化即时生效。 */
  const filteredPickCandidates = pickCandidates.filter((c) => {
    const q = imageSeriesFilter.trim().toLowerCase()
    return q === '' || (c.label + ' ' + (c.hint ?? '')).toLowerCase().includes(q)
  })

  /** 当前受体上「已经生效」的那一张（`episode` 受体在没人定过时是自动解析结果） */
  const pickActiveId =
    pickTarget === 'cover'
      ? (detail.coverItemId ?? null)
      : pickEp
        ? episodePosterItem(pickEp)
        : null
  const pickActiveIsAuto = pickTarget === 'episode' && pickEp != null && !episodePosterIsUserSet(pickEp)

  /**
   * BUG-537：写剧集封面。`itemId = null` ⇒ 显式清除（回退自动推导：photo 优先 → 首集）。
   *
   * 落库后必须 `onChanged()` 重取详情 —— 只改本地 state 的话，刷新一次就回退，
   * 用户会再次报「改了没用」（这正是本档之前的形态：根本没有写入口）。
   */
  const saveCover = (itemId: number | null, frameIndex?: number | null) => {
    if (coverSaving) return
    setCoverSaving(true)
    /*
     * BUG-1300：帧号必须与条目同帧落库。清除封面（itemId=null）时帧号一并清空，
     * 否则库里会留下「没有封面条目却有帧号」的孤儿值。
     */
    const patch: Parameters<typeof patchSeries>[1] = { coverItemId: itemId }
    patch.coverFrameIndex = itemId == null ? null : (frameIndex ?? null)
    void patchSeries(detail.id, patch)
      .then(() => {
        setCoverPickOpen(false)
        onChanged()
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setCoverSaving(false))
  }

  /**
   * BUG-709 C3：写**这一集**的主图（`media_episode.poster_item_id`）。
   * `null` ⇒ 显式清除 = 回到默认解析（挂图首张 → raw 原始帧）。
   */
  const saveEpisodePoster = (episodeId: number, itemId: number | null) => {
    if (coverSaving) return
    setCoverSaving(true)
    /**
     * BUG-1240：选 video 候选必须把**预览那一帧**的号一起写库。
     * 只写 posterItemId（旧实现）⇒ 后端换条目时自动清帧号 ⇒ posterFrameIndex=null
     * ⇒ 渲染层走异步 ffmpeg 抽帧、等待期 fallback 到旧图 ⇒ 用户「换了没反应」。
     * frame 号来自 SpriteThumb 的中间帧（与候选预览同帧），纯读 `/sprite/frame/N`。
     * photo 候选不写帧号（帧号只对 video 有意义）。
     */
    const patch: Parameters<typeof patchEpisode>[1] = { posterItemId: itemId }
    if (itemId != null) {
      const frame = pickFrameIndex[itemId]
      if (frame != null) patch.posterFrameIndex = frame
    }
    void patchEpisode(episodeId, patch)
      .then(() => {
        setCoverPickOpen(false)
        onChanged()
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setCoverSaving(false))
  }

  /** 换图器里**唯一**的动作：选一张（C1）。写哪儿由 `pickTarget` 决定。 */
  const pickImage = (itemId: number) => {
    if (pickTarget === 'cover') saveCover(itemId, pickFrameIndex[itemId] ?? null)
    else if (pickEp) saveEpisodePoster(pickEp.id, itemId)
  }

  /** 「恢复默认」：清掉显式选择，回到自动解析（不是另一种动词，是同一个槽位置空） */
  const resetPick = () => {
    if (pickTarget === 'cover') saveCover(null)
    else if (pickEp) saveEpisodePoster(pickEp.id, null)
  }

  const openPicker = (target: 'cover' | 'episode', episodeId?: number | null) => {
    setPickTarget(target)
    /**
     * BUG-1161：剧集封面 target 打开时必须定位到**当前封面所属的那一集**，而不是
     * 默认 `cur`/第一集。原实现默认 E1，但 `coverItemId` 可能是 E6 的挂图/抽帧
     * （实测剧 1459 cover=3135 属 E6）⇒ 本剧层只列 E1 的候选，当前海报与可选海报
     * （3135-3138）全不出现；「其他图片」层又按 `ownImageIds` 排除本剧图 ⇒
     * 两层都看不到 ⇒ 用户报「帧图无法选择、海报无法更换」。
     * 契约仍是 C2「先选集，再选这一集的图」——不拍平成全剧列表，只纠正初始落点；
     * 其余集照旧由左列切换访问。`episodeId` 显式传入时优先（调用方指定优先于推导）。
     */
    const coverOwner =
      target === 'cover' && detail.coverItemId != null
        ? detail.episodes.find(
            (e) =>
              e.itemId === detail.coverItemId ||
              (e.images ?? []).some((img) => img.itemId === detail.coverItemId),
          )
        : null
    setPickEpisodeId(episodeId ?? coverOwner?.id ?? cur?.id ?? detail.episodes[0]?.id ?? null)
    setPickLayer('series')
    setPickLoaded({})
    setPickFrameIndex({})
    setPickRaw({})
    // BUG-1059：每次打开换图器重置渲染批次，避免沿用上次未滚完的位置。
    setPickPool(null)
    setPickVisibleCount(0)
    setCoverPickOpen(true)
  }

  /* ─── BUG-1201：显式「生成浏览图」────────────────────────────────────────────
   * 用户裁定功能落在媒体库详情，动作是从视频生成全部雪碧图 / 抽帧浏览图，
   * 并与换图器候选打通。生成真源只有服务端 `ensure_sprite_manifest()`，
   * 这里只提交 item id、展示逐条结论，不自带第二套 ffmpeg 逻辑。 */
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewResults, setPreviewResults] = useState<Record<number, SpriteViewResult>>({})
  const [previewBrokenImages, setPreviewBrokenImages] = useState<Record<number, boolean>>({})
  /** 生成成功后强制 SpriteThumb 重挂载取新帧；不改其 effect 依赖（BUG-1057 判据）。 */
  const [previewNonce, setPreviewNonce] = useState(0)
  /** BUG-1302 M5：后台任务已入队提示；逐条明细在转码插件页「媒体图片」区。 */
  const [previewJobNotice, setPreviewJobNotice] = useState<string | null>(null)
  /** BUG-1201 M5：关闭 / 卸载即取消后续未提交条目，不在 busy 期把用户关在面板里。 */
  const previewAbortRef = useRef<AbortController | null>(null)
  /** 面板每次打开独立序号：迟到的只读状态不得覆盖本次生成结果。 */
  const previewStatusSeqRef = useRef(0)

  /** 本剧可生成视频集：按 itemId 去重，保留剧集顺序 */
  const previewVideos = useMemo(() => {
    const seen = new Set<number>()
    return detail.episodes.filter((ep) => {
      if (ep.kind !== 'video' || !(ep.itemId > 0) || seen.has(ep.itemId)) return false
      seen.add(ep.itemId)
      return true
    })
  }, [detail.episodes])

  useEffect(() => () => previewAbortRef.current?.abort(), [])

  /** 面板打开第一件事：纯读服务端已生成状态，不再从空 state 开始。 */
  const openSpritePreview = useCallback(() => {
    const ids = previewVideos.map((ep) => ep.itemId)
    const seq = ++previewStatusSeqRef.current
    setPreviewOpen(true)
    setPreviewResults({})
    setPreviewBrokenImages({})
    setPreviewJobNotice(null)
    if (ids.length === 0) {
      setPreviewLoading(false)
      return
    }
    setPreviewLoading(true)
    void loadSpriteStatus(ids)
      .then((r) => {
        if (seq !== previewStatusSeqRef.current) return
        const next: Record<number, SpriteViewResult> = {}
        for (const row of r.items) {
          next[row.item_id] = {
            status: row.status,
            reason: row.reason,
            poster: row.poster,
            // BUG-1206：再次打开只读回填必须带产物事实，不能只看 status。
            hasSprite: row.has_sprite,
            hasPoster: row.has_poster,
          }
        }
        setPreviewResults(next)
      })
      .catch((e: unknown) => {
        if (seq !== previewStatusSeqRef.current) return
        onError(e instanceof Error ? e.message : String(e))
        setPreviewResults({})
      })
      .finally(() => {
        if (seq === previewStatusSeqRef.current) setPreviewLoading(false)
      })
  }, [previewVideos, onError])

  const cancelSpriteGenerate = useCallback(() => {
    previewAbortRef.current?.abort()
  }, [])

  /**
   * BUG-1201 M5：逐条 POST、逐条回填。
   * 整批一个 POST + busy 期禁关闭在大 N 下就是假死；这里每条返回立刻更新进度，
   * abort 只拦后续条目，已落盘产物不回滚。
   */
  const runSpriteGenerate = useCallback(
    async (ids: number[]) => {
      if (previewBusy || previewLoading || previewAbortRef.current || ids.length === 0) return
      const ctrl = new AbortController()
      previewAbortRef.current = ctrl
      setPreviewBusy(true)
      setPreviewBrokenImages({})
      let anyReady = false
      try {
        for (const id of ids) {
          if (ctrl.signal.aborted) break
          setPreviewResults((prev) => ({
            ...prev,
            [id]: {
              status: 'pending',
              reason: null,
              poster: null,
              hasSprite: false,
              hasPoster: false,
            },
          }))
          try {
            const r = await generateSprites([id], ctrl.signal)
            if (ctrl.signal.aborted) break
            const row = r.results[0]
            if (row) {
              setPreviewResults((prev) => ({
                ...prev,
                [id]: {
                  status: row.status,
                  reason: row.reason,
                  poster: row.poster ?? null,
                  // BUG-1206：显示判据取产物事实，status 只解释这次生成发生了什么。
                  hasSprite: row.has_sprite,
                  hasPoster: Boolean(row.has_poster || row.poster),
                },
              }))
              // BUG-1206：雪碧图落盘也值得刷新列表（换图器候选）；浏览图落盘则刷新卡片。
              if (row.has_sprite || row.poster) anyReady = true
            }
          } catch (e: unknown) {
            if (ctrl.signal.aborted) break
            const reason = e instanceof Error ? e.message : String(e)
            onError(reason)
            setPreviewResults((prev) => ({
              ...prev,
              [id]: {
                status: 'failed',
                reason,
                poster: null,
                hasSprite: false,
                hasPoster: false,
              },
            }))
          }
        }
      } finally {
        if (ctrl.signal.aborted) {
          setPreviewResults((prev) => {
            const next = { ...prev }
            for (const id of ids) {
              if (next[id]?.status === 'pending') {
                next[id] = {
                  status: 'missing',
                  reason: null,
                  poster: null,
                  hasSprite: false,
                  hasPoster: false,
                }
              }
            }
            return next
          })
        } else if (anyReady) {
          setPreviewNonce((n) => n + 1)
        }
        if (previewAbortRef.current === ctrl) previewAbortRef.current = null
        setPreviewBusy(false)
      }
    },
    [previewBusy, previewLoading, onError],
  )

  /**
   * BUG-1302 M4/M5：后台生成入口。只提交条目，不在此面板内串行等 ffmpeg；
   * 浏览图先落库、雪碧图随后由 `ensure_preview_artifacts()` 编排，
   * 逐条进度在转码插件页「媒体图片」区看（底栏不常驻 ffmpeg 明细）。
   */
  const runPreviewBackground = useCallback(
    async (ids: number[]) => {
      if (ids.length === 0) return
      try {
        await createPreviewJobs(ids)
        setPreviewJobNotice(t('media.previewFrames.backgroundQueued', { n: ids.length }))
        setPreviewResults((prev) => {
          const next = { ...prev }
          for (const id of ids) {
            next[id] = {
              status: 'pending',
              reason: null,
              poster: next[id]?.poster ?? null,
              hasSprite: next[id]?.hasSprite ?? false,
              hasPoster: next[id]?.hasPoster ?? false,
            }
          }
          return next
        })
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e)
        setPreviewJobNotice(reason)
        onError(reason)
      }
    },
    [onError, t],
  )

  // BUG-1206：换图器只认雪碧图事实；sprite_only 虽然浏览图失败也仍可选帧。
  const previewUsableItems = previewVideos.filter((ep) => {
    const r = previewResults[ep.itemId]
    return r?.hasSprite === true || r?.status === 'ready'
  })
  const previewDoneCount = previewVideos.filter((ep) => {
    const s = previewResults[ep.itemId]?.status
    return s != null && s !== 'missing' && s !== 'pending'
  }).length
  const previewFailedIds = previewVideos
    .filter((ep) => {
      const s = previewResults[ep.itemId]?.status
      return s === 'failed' || s === 'throttled' || s === 'exhausted' || s === 'sprite_only'
    })
    .map((ep) => ep.itemId)

  const openPreviewLightbox = (index: number) => {
    if (index < 0) return
    setLightbox({
      items: previewUsableItems.map((ep) => ({
        src: mediaItemSpriteJpgUrl(ep.itemId),
        alt: t('media.series.episodeIndex', { n: ep.episodeNo }),
        itemId: ep.itemId,
      })),
      index,
      isPhotoOnly: true,
      episodeId: null,
    })
  }

  /**
   * BUG-1212 / M9：浏览图 poster 与雪碧图是**两种产物**，不能拼进同一组翻页 items。
   * 这里只放本条 poster（data-uri 直作 src，零二次请求）；与雪碧图同样能点开 / Esc / ✕ 关闭。
   */
  const openPosterLightbox = (itemId: number, poster: string, episodeNo: number) => {
    setLightbox({
      items: [{ src: poster, alt: t('media.series.episodeIndex', { n: episodeNo }), itemId }],
      index: 0,
      isPhotoOnly: true,
      episodeId: null,
    })
  }

  /**
   * 「其他图片」层的候选（BUG-730 元数据来源 + BUG-1059 分批渲染）。
   * 走服务端 `cover-candidates`，不用 `listMediaItems`（后者给不出归属、也过滤不掉无字节项）。
   * 元数据一次取回（1 个轻量 HTTP），但渲染分批：首屏 PICK_RENDER_BATCH 个，滚到底再加。
   */
  const PICK_RENDER_BATCH = 40
  const loadPickPool = useCallback(() => {
    setPickPoolBusy(true)
    void listCoverCandidates(detail.id, 300, 0)
      .then((r) => {
        setPickPool(r.items)
        setPickVisibleCount(Math.min(PICK_RENDER_BATCH, r.items.length))
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setPickPoolBusy(false))
  }, [detail.id, onError])
  // 首屏取元数据；关闭弹窗重置。切层不重取（pool 已在内存）。
  useEffect(() => {
    if (!coverPickOpen) {
      setPickPool(null)
      setPickVisibleCount(0)
      return
    }
    if (pickLayer === 'series' || pickPool !== null) return
    loadPickPool()
  }, [coverPickOpen, pickLayer, pickPool, loadPickPool])

  /**
   * 候选网格（C5）：缩略图**真正载入成功**才可点。
   *
   * 旧实现把 `ep.itemId`（视频）塞进 `<img>`，服务端抽帧没就绪时 `onError` 只是把图
   * `visibility:hidden` —— 按钮照样可点，于是「选了一张看不见的主图」。现在三态：
   * 载入中（不可点）/ 无缩略图（不可点，写明原因）/ 就绪（可点）。
   *
   * BUG-730：`/thumb` 404 时先回落 `/raw`（后端文档的既定契约：「解不动 ⇒ 404 回落，
   * 不让『没有缩略图』变成『图没了』」），两次都失败才禁用。没有这条回落，一张解码
   * 失败的图就是一张**永远点不动的卡** —— 用户报的「点击无效」。
   */
  const renderPickGrid = (
    list: { itemId: number; kind: string; label: string; hint: string | null }[],
    infinite?: { hasMore: boolean; loading: boolean; onReachEnd: () => void },
  ) => (
    <div
      className="grid max-h-[46vh] grid-cols-4 gap-2 overflow-auto"
      data-testid="series-cover-options"
      data-infinite={infinite ? '1' : '0'}
      onScroll={
        infinite
          ? (e) => {
              const el = e.currentTarget
              // BUG-1059：滚到距底 96px 内触发下一批；hasMore/loading 由回调内守卫。
              if (el.scrollTop + el.clientHeight >= el.scrollHeight - 96) infinite.onReachEnd()
            }
          : undefined
      }
    >
      {list.map((c) => {
        const active = pickActiveId === c.itemId
        const useRaw = pickRaw[c.itemId] === true
        const ready = pickLoaded[c.itemId] === true
        const failed = pickLoaded[c.itemId] === false
        const isVideo = c.kind === 'video'
        /**
         * BUG-1215 L1：视频候选未就绪时，**它自己就是「生成本集帧图」的入口**。
         *
         * 旧实现 `disabled={coverSaving || !ready}` ⇒ 未生成的集只剩一个灰块 +
         * 「无缩略图」，用户既不知道为什么要先点旁边的按钮，也不知道该点哪个 ——
         * 真栈实测「艳母降临」7 集全部停在这个形态，用户原话「帧图无法选择」。
         *
         * 现在未就绪的视频候选可点，点下去直接对该集调 `runSpriteGenerate([itemId])`
         * （与 `series-cover-generate` 同一出口，不新增第二条生成路径）；
         * 生成中由 `previewBusy` 统一禁用，避免重复触发。
         */
        const canGenerate = isVideo && !ready
        /**
         * BUG-1236 NG 复报（2026-12-03）：「完全没法点，不是点了没反应」。
         *
         * 旧 `disabled = coverSaving || (previewBusy && canGenerate) || (!ready && !canGenerate)`
         * 对 photo 候选（canGenerate=false）退化为 `disabled = !ready`，而 ready 靠
         * `<img onLoad>` 异步回填：缩略图未加载 / 首跳失败回落原图 / 两跳都失败 ⇒
         * pickLoaded 停在 undefined|false ⇒ 整张候选永久 disabled，用户一张都点不了。
         * 根因是把「预览图能否显示」当成了「这张图能否被选为封面」——选中写的是
         * itemId，与那张预览字节无关，不该被图片加载状态卡死。
         *
         * 新判据：选图能力只由三个真实阻断决定 ——
         *   ① coverSaving：正在写库；
         *   ② video 未就绪时的生成中（previewBusy && canGenerate）：防重复触发；
         *   ③ video 加载失败且不可生成（failed && !canGenerate）：确实没有可选帧。
         * photo 候选无论图片是否加载成功都可点，点击直接 pickImage。
         */
        /*
         * BUG-1300：video 候选在 `onFrameIndex` 回传前不得落库。
         * 旧实现只判 loading/failed，用户点得快时写出「无帧号」记录，
         * 渲染层退回另一路抽帧 ⇒ 换的图不是选中的那张。
         * 未就绪（canGenerate）时点击是「生成」，不是「选中」，不受本条约束。
         */
        const frameUnknown = isVideo && !canGenerate && pickFrameIndex[c.itemId] == null
        const blocked =
          coverSaving ||
          (previewBusy && canGenerate) ||
          (isVideo && failed && !canGenerate) ||
          frameUnknown
        // BUG-960 A：video 的就绪回调必须稳定引用，否则 SpriteThumb effect 每次 render 重跑。
        const onFrameReady = () =>
          setPickLoaded((s) => (s[c.itemId] === true ? s : { ...s, [c.itemId]: true }))
        const onFrameFail = () => setPickLoaded((s) => ({ ...s, [c.itemId]: false }))
        return (
          <button
            key={c.itemId}
            type="button"
            disabled={blocked}
            onClick={() => {
              // video 未就绪 ⇒ 点「生成本集帧图」；其余（含所有 photo）一律选中。
              if (canGenerate) {
                void runSpriteGenerate([c.itemId])
                return
              }
              pickImage(c.itemId)
            }}
            title={c.hint ?? c.label}
            className={`relative overflow-hidden rounded border text-left transition-colors disabled:cursor-not-allowed ${
              active
                ? 'border-accent ring-1 ring-accent/60'
                : 'border-border-subtle enabled:hover:border-accent/60'
            }`}
            data-testid="series-cover-option"
            data-item-id={c.itemId}
            data-kind={isVideo ? 'video' : 'photo'}
            data-active={active ? '1' : '0'}
            data-ready={ready ? '1' : '0'}
            data-generatable={canGenerate ? '1' : '0'}
            data-frame-index={isVideo ? (pickFrameIndex[c.itemId] ?? '') : ''}
          >
            {isVideo ? (
              // BUG-1201：显式生成完成后靠 key 重挂载取新帧；effect 依赖仍只有 itemId（BUG-1057）。
              <SpriteThumb
                key={`${c.itemId}-${previewNonce}`}
                itemId={c.itemId}
                onReady={onFrameReady}
                onFrameIndex={(idx) =>
                  setPickFrameIndex((s) => (s[c.itemId] === idx ? s : { ...s, [c.itemId]: idx }))
                }
                onFail={onFrameFail}
              />
            ) : (
              <span className="relative flex h-24 w-full items-center justify-center bg-surface-2">
                <img
                  src={useRaw ? mediaItemUrl(c.itemId) : mediaThumbUrl(c.itemId, 160)}
                  alt=""
                  className="h-24 w-full object-contain"
                  onLoad={() =>
                    setPickLoaded((s) => (s[c.itemId] === true ? s : { ...s, [c.itemId]: true }))
                  }
                  onError={() => {
                    // 第一跳：缩略图生成失败（HEIC / 未落盘缓存）⇒ 回落原图。
                    if (!useRaw) {
                      setPickRaw((s) => ({ ...s, [c.itemId]: true }))
                      return
                    }
                    // 第二跳也失败 ⇒ 这张图真的显示不出来，才禁用。
                    setPickLoaded((s) => ({ ...s, [c.itemId]: false }))
                  }}
                />
              </span>
            )}
            {!ready ? (
              <span
                className="absolute inset-x-0 top-0 flex h-24 items-center justify-center bg-black/55 px-1 text-center text-[10px] leading-tight text-white"
                data-testid="series-cover-option-pending"
              >
                {/* BUG-1215 L1：未生成的视频候选必须说清「点我就生成」，而不是只报「无缩略图」。 */}
                {canGenerate
                  ? previewBusy
                    ? t('media.previewFrames.generating')
                    : t('media.series.coverPickGenerate')
                  : failed
                    ? t('media.series.coverPickNoThumb')
                    : t('media.series.coverPickThumbPending')}
              </span>
            ) : null}
            <span className="block truncate px-1 py-0.5 text-[11px] text-muted">{c.label}</span>
          </button>
        )
      })}
      {infinite ? (
        <div
          className="col-span-4 py-2 text-center text-[11px] text-muted"
          data-testid="series-cover-pick-more"
          data-has-more={infinite.hasMore ? '1' : '0'}
          data-loading={infinite.loading ? '1' : '0'}
        >
          {infinite.loading
            ? t('media.series.coverPickLoadingMore', undefined, '加载更多…')
            : infinite.hasMore
              ? t('media.series.coverPickScrollMore', undefined, '向下滚动加载更多')
              : list.length > 0
                ? t('media.series.coverPickAllLoaded', undefined, '已全部加载')
                : null}
        </div>
      ) : null}
    </div>
  )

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
  /**
   * 挂载候选源到分集（BUG-113 缺口 5 的入口）。
   *
   * 冲突检测（2026-11-06 新需求）：若本集**已有主版本视频**，候选与之争同一槽位
   * （同一集只能有一个主版本），不直接挂，而是弹出并排对比对话框让用户挑「哪个更优」作主源。
   */
  const [compare, setCompare] = useState<{ ep: MediaEpisode; candidate: MediaItem } | null>(null)

  const attachSource = (ep: MediaEpisode, candidate: MediaItem) => {
    const hasMain = ep.kind === 'video' && ep.itemId > 0
    if (hasMain && ep.itemId !== candidate.id) {
      setCompare({ ep, candidate })
      return
    }
    setAttachOpen(false)
    applyChange(() => attachEpisodeSource(ep.id, candidate.id))
  }

  /** 用候选替换当前主源：先挂为备源，再切换为主（复用既有端点，不新造）。 */
  const confirmUseCandidateAsMain = () => {
    if (!compare) return
    const { ep, candidate } = compare
    setCompare(null)
    setAttachOpen(false)
    applyChange(async () => {
      await attachEpisodeSource(ep.id, candidate.id)
      await switchEpisodeSource(ep.id, candidate.id)
    })
  }

  /** 两者都保留：候选仅作为备源挂上，当前主源不变。 */
  const confirmKeepBoth = () => {
    if (!compare) return
    const { ep, candidate } = compare
    setCompare(null)
    setAttachOpen(false)
    applyChange(() => attachEpisodeSource(ep.id, candidate.id))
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
  const detachSource = (epId: number, itemId: number) => {
    setDetachAsk({ epId, itemId })
    setDetachDeleteLocal(false)
  }

  /** BUG-1087：带 busy 态与结果提示的受控摘除；失败保留弹窗让用户能改选项重试。 */
  const confirmDetach = async () => {
    if (!detachAsk || detaching) return
    setDetaching(true)
    try {
      const r = await detachEpisodeSource(detachAsk.epId, detachAsk.itemId, detachDeleteLocal)
      setDetachAsk(null)
      if (detachDeleteLocal && r.bytesError) {
        onError(t('media.episode.detachLocalBytesFailed', { error: r.bytesError }))
      } else if (r.localDeleted) {
        useStore.getState().pushNotification({
          kind: 'info',
          message: t('media.episode.detachLocalDone'),
          ttl: 4000,
        })
      }
      onChanged()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setDetaching(false)
    }
  }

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
   * 用户 2026-11-06 第 3 条：剧集封面没图时**抽视频帧**，不许停在无图 ICON。
   *
   * CDP 实测 `series-cover` 渲染的是 `<Film>` ICON，而同一剧集右栏预览已有画面：
   * `resolveSeriesCover()` 只回「已有图片」，返回 null 时左栏直接落 ICON，没有一处
   * 为它发起抽帧。抽帧能力一直在 `lib/poster`（卡片墙 / 右栏 focusProbe 都在用）。
   * 目标条目由 `lib/seriesFrame.ts` 单点选定，避免各消费点再写一遍条件。
   *
   * 预算丢弃不是失败（有限重试）；真解码失败才记住并保留 ICON。抽出的帧只作
   * 本次会话展示、不写库（`docs/design/decisions/episode-frame-poster.md` §2.5）。
   */
  const [seriesFrame, setSeriesFrame] = useState<string | null>(null)
  const [seriesFrameFailed, setSeriesFrameFailed] = useState(false)
  const frameItemId = seriesFrameTarget(detail, cover, (id) => {
    const ep = detail.episodes.find((e) => e.itemId === id)
    if (ep) return hasMediaBytes(ep)
    // 封面条目可能不在分集列表里（独立登记）⇒ 按后端字节标志判定。
    return detail.coverHasBytes !== false
  })
  // BUG-1122：seek / 端点 / key 与卡片墙共用 seriesFramePlan，杜绝同一部剧两处两帧。
  const framePlan = frameItemId == null
    ? null
    : seriesFramePlan(frameItemId, detail.episodes.find((e) => e.itemId === frameItemId)?.duration, 640)
  const seekTo = framePlan?.seekTo
  useEffect(() => {
    setSeriesFrame(null)
    setSeriesFrameFailed(false)
    if (!framePlan) return
    const key = framePlan.key
    if (posterFailed(key)) {
      setSeriesFrameFailed(true)
      return
    }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let drops = 0
    const attempt = () => {
      if (!alive) return
      void requestVideoPoster(framePlan.key, framePlan.src, framePlan.seekTo, framePlan.maxW).then(
        (p) => {
          if (alive) setSeriesFrame(p.dataUrl)
        },
        (err: unknown) => {
          if (!alive) return
          if (isPosterBudgetDropped(err)) {
            if (drops++ < 3) timer = setTimeout(attempt, 1500)
            return
          }
          markPosterFailed(key)
          setSeriesFrameFailed(true)
        },
      )
    }
    attempt()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      cancelCoverJob(key)
    }
  }, [detail.id, frameItemId, cover, seekTo])

  /**
   * BUG-593：封面方向决定**概览块**的排法（竖 ⇒ 左右，横 ⇒ 上下），
   * 但**动作行**（合并/拆分/选封面/编辑/删除）的位置不随它变 —— 见 `series-actions`。
   * 判据 `h > w`，与 `focusPortrait` / `DeckImage` 同一口径。
   */
  const coverPortrait = useImagePortrait(cover ?? undefined)
  /**
   * BUG-695：封面槽的比例真源（`w / h`）。竖图仍钉 9:16（与信息列同高、换图不跳），
   * 横图用**图片自身比例**（4:3 就 4:3，16:9 就 16:9）⇒ 铺满不留边。
   * 夹在 [1, 2.4]：低于 1 会变成竖槽（与本分支矛盾），高于 2.4 的超宽图会把信息列挤到屏幕外。
   */
  const coverShape = useImageShape(cover ?? undefined)
  const coverRatio = coverShape.portrait ? 9 / 16 : Math.min(2.4, Math.max(1, coverShape.ratio))
  const showSeasons = showSeasonHeaders(detail)

  /* BUG-612：选集行不再渲染时长格（时长是 media_item 的来源数据，集只输出集序），
     故 BUG-427 的 `durCellCh` 等宽预留随之移除 —— 它服务于已被删除的那一列。 */
  /** 总时长（非照片集、有时长的各集之和）—— 剧集级聚合值（BUG-605 概览数据表）。 */
  const totalDurationSec = detail.episodes.reduce((s, ep) => {
    if (isPhotoEpisode(ep) || ep.duration == null) return s
    return s + ep.duration
  }, 0)
  /**
   * 已缓存集数 —— 剧集级聚合值（BUG-605 概览数据表）。
   *
   * ★ BUG-783：口径与分集状态灯**必须同一份**（用户裁定「只有可以直接流畅播放的
   * 这才叫已缓存」）。此处原按 `hasMediaBytes`（源字节在盘）计数，会出现「概览说
   * 11/11 已缓存、每一集却都点开转圈」的自相矛盾。现在同样认 `streamReady`：
   * 有字节但代理未落盘 ⇒ 计为「待优化」，不计入已缓存。
   */
  const cachedEpCount = detail.episodes.filter(
    (ep) => hasMediaBytes(ep) && ep.streamReady !== false,
  ).length
  /** 来源分布（各集主来源的聚合计数）—— 剧集级聚合值（BUG-605 概览数据表）。 */
  const srcLocalCount = detail.episodes.filter((ep) => !ep.source || ep.source === 'local').length
  const srcTgCount = detail.episodes.filter((ep) => ep.source === 'tg').length

  /**
   * 当前聚焦集的本集图组帧：**只收真实图片**（挂图），不含视频原始抽帧。
   *
   * BUG-739：原先把 `cur.poster`（机器生成的抽帧/缩略图缓存，对视频即原始帧）当图组首帧，
   * 而灯箱 `openEpisodeLightbox` 只索引 `ep.images` —— 两处下标错位一帧（点 raw 帧开灯箱
   * 却显示挂图首张）。且视频原始帧本就不该出现在「图片集」：它只在视频框（`focusProbe`
   * 抽帧区，BUG-608/709）且「无显示图时才显示」。故图组帧仅取 `cur.images`，照片集无挂图时
   * 走 `mediaItemUrl(cur.itemId)` 兜底（照片本身是图片，正确）；视频集无挂图时为空 → 区块按
   * BUG-350 不渲染，视频框仍显示抽帧。
   */
  const focusFrames: DeckFrame[] = cur
    ? [
        ...(cur.images ?? []).map((img) => ({
          src: img.poster ?? mediaItemUrl(img.itemId),
          // BUG-1357：坏图在浏览态就能摘除，沿用集级挂图摘除链（只摘关联、不删字节）。
          onRemove: () => detachImage(cur.id, img.itemId),
          removeLabel: t('media.episode.deckRemoveBroken'),
        })),
        ...(!(cur.images ?? []).length && isPhotoEpisode(cur)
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
    // BUG-1122：与左栏剧集封面、卡片墙同一条链（/stream + 避黑场 seek + 同 key）。
    const plan = seriesFramePlan(cur.itemId, cur.duration, 640)
    const key = plan.key
    let alive = true
    void requestVideoPoster(plan.key, plan.src, plan.seekTo, plan.maxW).then(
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

  /**
   * BUG-709 C4（用户 2026-11-02 第 2 条）：「视频主图应该尝试 **raw 图（如果没有图片）**，
   * **其中一张作主图（如果有图）**」。
   *
   * 解析顺序 = `episodePosterItem()`：人定的主图 → 挂图首张 → 都没有才用 raw 抽帧。
   * 这条**推翻 BUG-608 的「抽帧优先」**：抽帧是兜底画面，不是主图 —— 用户给这一集
   * 挂了图，主图就该是他挂的那张；只有一集连图都没有时，才拿视频原始画面顶。
   */
  const focusPosterItem = cur ? episodePosterItem(cur) : null
  /** BUG-960 A：人定主图指向 video 时，`/raw` 投递视频本体给 `<img>` 只会黑块 ⇒ 抽帧。 */
  const focusPosterIsVideo = cur?.posterItemKind === 'video'
  /**
   * BUG-1215 L2：用户指定了第 N 帧 ⇒ 主图**直接读纯读端点**，不再 spawn ffmpeg
   * 重新抽中间帧（那会显示一个用户没选过的画面，且播放会话期 ffmpeg 必须恒 0）。
   */
  const focusPosterFrame = cur?.posterFrameIndex ?? null
  const focusPosterSrc =
    focusPosterItem != null && !focusPosterIsVideo ? mediaItemUrl(focusPosterItem) : null
  const [posterVideoProbe, setPosterVideoProbe] = useState<string | null>(null)
  useEffect(() => {
    setPosterVideoProbe(null)
    if (!focusPosterIsVideo || focusPosterItem == null) return
    if (focusPosterFrame != null) {
      // 指定帧：纯读 `/sprite/frame/:index`，零 ffmpeg（与生成/播放闸门互不干扰）。
      setPosterVideoProbe(mediaItemSpriteFrameUrl(focusPosterItem, focusPosterFrame))
      return
    }
    const plan = seriesFramePlan(focusPosterItem, cur?.duration, 640)
    const key = plan.key
    let alive = true
    void requestVideoPoster(plan.key, plan.src, plan.seekTo, plan.maxW).then(
      (p) => {
        if (alive) setPosterVideoProbe(p.dataUrl)
      },
      () => {
        /* 抽不到（预算/解码失败）⇒ 保持 null，回退到 focusProbe / 海报占位。 */
      },
    )
    return () => {
      alive = false
      cancelCoverJob(key)
    }
  }, [focusPosterIsVideo, focusPosterItem, focusPosterFrame, cur?.duration])

  /* ★ BUG-782：预览框尺寸不再由素材方向推导 —— 框按竖版（9:16）定尺，横版在框内
     居中留边（判据见 JSX 处）。原先的 `focusAspect`（海报/抽帧/方向三路推导）随之
     下线：它让框随素材忽宽忽窄，与「按纵向视频固定大小」直接冲突。 */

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

        BUG-639（2026-10-31）曾裁定「主栏要有上限」并落地为整块
        `max-w-[1240px] + mx-auto`（1240 = 340 导航列 + 900 主栏），把多余宽度变成
        两侧居中留白。**BUG-800（2026-11-04 用户新裁定 supersede）**：其他所有功能
        模块页面都是 100% 宽度适配，本页不该固定宽度居中；故撤除 `max-w` 与 `mx-auto`，
        根容器 `w-full` 随窗口铺满。BUG-639 仍然有效的约束是「正文别被拉成火车轨」，
        已下沉到内容层的文本限宽（见 `episode-desc-zone` 等文本区块），
        不再靠给整块布局套固定宽度来实现。
        `minmax(0,1fr)` 必须保留：否则宽屏下右栏会撑破容器。
      */}
      <div data-testid="series-detail-layout" className="grid min-h-0 w-full flex-1 grid-cols-1 items-start gap-4 overflow-y-auto p-4 pt-0 min-[1100px]:grid-cols-[340px_minmax(0,1fr)] min-[1100px]:grid-rows-[auto_minmax(0,1fr)] min-[1100px]:overflow-hidden">
        {/* BUG-930（2026-11-12）：剧集级功能键从「左栏主栏」迁出，改置本视图顶部
            （全局标题栏 ContextBar 正下方、两栏网格之上），全宽一行（`col-span-full`）。
            用户裁定「主栏里面的功能按钮那一行的功能，移到全局标题下面位置」——
            不再埋在左栏主栏，作为详情级工具条。testid 保留（`series-actions-row` /
            `series-actions` / 各按钮），既有验收脚本仍可定位。删除仍是末位 + `danger`。 */}
        {/*
          BUG-930 垂直居中结构性修复（2026-11-12，用户截图逐像素对账后定案）：
          真因**不在动作条内部**，而在父级 `series-detail-layout` 的 `p-4 pt-3`：
          12px 顶部内边距全压在动作条上方，而动作条自身只有 4px 下留白，
          于是「布局顶边 → 图标按钮」16px、「图标按钮 → 动作条底边」5px，
          上/下 3.2:1，用户红框（509×52 截图实测 17/28/5）即此。
          修法：父级改 `pt-0`，把顶部留白的责任完全交给动作条自身的对称
          `py-1` —— 整块由 49px 缩到 37px（上 4 / 按钮 28 / 下 5），
          上下留空一致且省出 12px 垂直空间，不再依赖任何 align-items 解析。
          内层去 `flex-nowrap shrink-0` 改 `flex-wrap min-w-0`：窄窗口按钮折行，
          消除本轮新增 2 颗按钮把 311px 撑进 246px 容器造成的横向溢出/滚动条；
          ≥700px 仍是一排，不改变设计。
        */}
        <SecondaryToolbar
          testId="series-actions-row"
          className="col-span-full flex min-w-0 shrink-0 flex-col gap-1 border-b border-border-subtle/40 px-1 py-1"
        >
          <div
            className="flex min-w-0 flex-wrap items-center gap-1"
            data-testid="series-actions"
          >
            {/* BUG-1201：详情级「生成浏览图」—— 从本剧视频显式抽帧，生成后换图器可直接选用。
                位置在「整理」之前，属于「内容准备」组；无视频集时不渲染死按钮。 */}
            {previewVideos.length > 0 ? (
              <Button
                variant={TONE_VARIANT.subtle}
                size="xs"
                className="h-7 shrink-0 px-2"
                onClick={openSpritePreview}
                title={t('media.previewFrames.openHint')}
                aria-label={t('media.previewFrames.open')}
                data-testid="series-preview-frames"
              >
                <ImageIcon className="h-4 w-4" />
                {t('media.previewFrames.open')}
              </Button>
            ) : null}
            {/* BUG-704：整理 —— 归并错编的集 + 统一集标题（预览后才应用）。
                放在合并/拆分之后、编辑之前：它属于「结构调整」组。 */}
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              onClick={openNormalize}
              title={t('media.series.normalizeHint')}
              aria-label={t('media.series.normalize')}
              data-testid="series-normalize"
            >
              <Wand2 className="h-4 w-4" />
              {t('media.series.normalize')}
            </Button>
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              onClick={props.onMerge}
              title={t('media.series.mergeHint')}
              aria-label={t('media.series.merge')}
              data-testid="series-merge"
            >
              <GitMerge className="h-4 w-4" />
              {t('media.series.merge')}
            </Button>
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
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
              {t('media.series.split')}
            </Button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle/50" />
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              onClick={() => setEditingSeries(true)}
              title={t('media.series.editMeta')}
              aria-label={t('media.series.editMeta')}
              data-testid="series-edit"
            >
              <Pencil className="h-4 w-4" />
              {t('media.series.editMeta')}
            </Button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle/50" />
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              onClick={() => openPack(detail.episodes.filter(isSelectableEp).map((e) => e.itemId))}
              title={t('media.series.packCollection')}
              aria-label={t('media.series.packCollection')}
              data-testid="series-pack-collection"
            >
              <Package className="h-4 w-4" />
              {t('media.series.packCollection')}
            </Button>

            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              onClick={() => setOrganizeOpen(true)}
              title={t('media.seriesOrganize.openHint')}
              aria-label={t('media.seriesOrganize.open')}
              data-testid="series-organize-open"
            >
              <FolderTree className="h-4 w-4" />
              {t('media.seriesOrganize.open')}
            </Button>
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              disabled={pickedEp.size === 0}
              onClick={() =>
                openMove(detail.episodes.filter((e) => pickedEp.has(e.id)).map((e) => e.itemId))
              }
              title={t('media.series.moveSlotBatchHint')}
              aria-label={t('media.series.moveSelected', { n: pickedEp.size })}
              data-testid="series-move-selected"
            >
              <Link2 className="h-4 w-4" />
              {t('media.series.moveToEpisode')}
            </Button>
            <Button
              variant={TONE_VARIANT.subtle}
              size="xs"
              className="h-7 shrink-0 px-2"
              disabled={pickedEp.size === 0}
              onClick={() =>
                openPack(detail.episodes.filter((e) => pickedEp.has(e.id)).map((e) => e.itemId))
              }
              title={t('media.series.packChosen')}
              aria-label={t('media.series.packChosen')}
              data-testid="series-pack-selected"
            >
              <Package className="h-4 w-4" />
              {t('media.series.packChosen')}
            </Button>

            <span className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle/50" />
            <Button
              variant={TONE_VARIANT.danger}
              size="xs"
              className="h-7 shrink-0 px-2"
              onClick={props.onDeleteSeries}
              title={t('media.series.deleteHint')}
              aria-label={t('media.series.delete')}
              data-testid="series-delete"
              data-scope="series"
            >
              <Trash2 className="h-4 w-4" />
              {t('media.series.delete')}
            </Button>
          </div>
          {/* BUG-942：TG 离线提示与「组内缺口」已迁至右下角通知中心（铃铛 + toast），
              此处不再内联任何状态文本，避免改动全局样式。 */}
        </SecondaryToolbar>
        {/* ============ 左栏：总览 + 选集器 ============ */}
        {/* 左栏硬契约（BUG-936 修复回归）：APP 标准窗口 1200×780；dev WEB 可缩放不作标准。
            上方信息区（`series-info-region`）**固定、绝不滚动**（`shrink-0 + overflow-hidden`）：
            吃多少高度占多少，超界裁剪，但**不出现滚动条**；
            下方 `episode-picker` 是**唯一可滚**区（`flex-1 + overflow-y-auto + min-h-0`），
            按需求滚动。本契约消除 BUG-930 引入的 `overflow-y-auto`（上半区错误滚动）与
            picker `min-h-[240px]` 地板（顶栏较高时反挤 picker）。
            可用高度 ≈ 780 − 顶栏(~40) − 布局 p-4(32) − 卡片 p-3(24) ≈ 684px，picker 恒定拿到剩余高度。 */}
        <aside className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-surface p-3 min-[1100px]:h-full min-[1100px]:min-h-0 min-[1100px]:overflow-hidden">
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

            ★ 2026-11-02 supersede（BUG-676）：这颗入口已改成「多选播放」
            （testid `series-multi-play`）—— 位置、尺寸、`primary` 实心都不变，
            变的只有语义。全文凡写 `series-play-all` 的地方都是历史记录，不要再照着接线。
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
          {/* 上方信息区容器（BUG-936 硬契约）：**固定、绝不滚动**（`shrink-0 + overflow-hidden`）。
              标题 + 总览 + Tab 绑成一块，自然高度即可；超界裁剪，不出现滚动条。
              多选态出现的选择条 / 缺口条是独立 `shrink-0` 行，与本块并列，不进入本块；
              下方 `episode-picker` 是唯一可滚区。 */}
          <div
            data-testid="series-info-region"
            className="flex min-h-0 flex-col gap-3 min-[1100px]:shrink-0 min-[1100px]:overflow-hidden"
          >
          <div className="flex h-8 items-center gap-2" data-testid="series-title-row">
            <h3
              className="min-w-0 flex-1 truncate text-[18px] font-semibold leading-snug text-fg-strong"
              title={detail.title}
              data-testid="series-title"
            >
              {detail.title}
            </h3>
            {/* BUG-1208：OHC 归属标记 —— 判据取后端 episode.packedOhcIds（落库事实），
                无归属绝不渲染（零视觉回归）；同类徽标样式，不新增红框/黄框。
                BUG-1289：这是固定状态位，槽位可见文本恒为产品标「OHC」；说明句只留 tooltip，
                归属数量只留 data-ohc-count 属性，禁止长文案/计数进入槽位文本。 */}
            {(() => {
              const ohcIds = new Set<string>()
              for (const ep of detail.episodes) {
                for (const oid of ep.packedOhcIds ?? []) ohcIds.add(oid)
              }
              if (ohcIds.size === 0) return null
              return (
                <span
                  className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent"
                  data-testid="series-ohc-packed-badge"
                  data-ohc-count={ohcIds.size}
                  title={`${t('media.series.packedInOhc')} (${ohcIds.size})`}
                >
                  OHC
                </span>
              )
            })()}
            {/* BUG-694：多选播放离开标题行后本行不再承载任何按钮 —— 例外是
                BUG-613 的收藏五角星（用户原话「剧集详情中添加五角星ICON标记收藏」，
                位置 = 标题行右端）。收藏是标记不是动作入口，与导航/播放不争权重。 */}
            <button
              type="button"
              data-testid="series-fav-toggle"
              data-fav={fav ? '1' : '0'}
              onClick={toggleFav}
              aria-pressed={fav}
              aria-label={fav ? t('media.series.unfavorite') : t('media.series.favorite')}
              title={fav ? t('media.series.unfavorite') : t('media.series.favorite')}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors',
                fav
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-500'
                  : 'border-border-subtle text-muted hover:text-fg',
              )}
            >
              <Star className={cn('h-3.5 w-3.5', fav && 'fill-current')} aria-hidden="true" />
            </button>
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
            className={`flex gap-3 ${coverPortrait ? 'items-start' : 'flex-col items-stretch'}`}
            data-testid="series-overview"
            data-cover-orientation={coverPortrait ? 'portrait' : 'landscape'}
          >
            {/*
              BUG-695（用户 2026-11-02 第 3 条）：**封面槽随主图方向换形**。

              用户原话：「主栏横向图片 … 这不符合需求. 是没有识别到还是什么? 默认应该也是横向.」
              方向**是识别到的**（`useImagePortrait` 读 `naturalWidth/Height`，
              `data-cover-orientation` 早已在报），错的是几何：BUG-647 为了「换图不跳」
              把槽**恒钉**成 150 宽的 9:16，横图只能 `object-contain` 塞进去 ⇒
              上下两条 `bg-surface-2` 空条，看起来像「一张横图被塞进竖相框」。
              稳定性买不到正确性，本条推翻 BUG-647 的「槽恒 9:16」。

              现在的形态（与 BUG-593 的「横素材上下布局」一致）：
              - 竖素材（h > w）⇒ 封面 150×267（9:16）在左、信息在右（左右布局）；
              - 横素材 ⇒ 封面**整宽 16:9** 在上、信息在下（上下布局），图片铺满无黑边；
              - 方向未定时 `useImagePortrait` 默认 `false` ⇒ **横形**（用户「默认应该也是横向」）。
            */}
            <div
              className={`group relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-2 ${
                coverPortrait ? 'w-[150px] self-start' : 'w-full'
              }`}
              style={{ aspectRatio: String(coverRatio) }}
              data-testid="series-cover"
              data-cover-ratio={coverRatio.toFixed(3)}
            >
              {cover ? (
                /*
                  `object-contain` 在这里是**唯一正确**的 fit：槽是固定的 9:16，
                  画面可能是 16:9（横图，上下留白）/ 9:16（竖图，正好填满）/
                  其他比例。任何 `cover` 都会裁掉剧情画面（用户两次否决过裁切）。
                  CoverImage 的竖版兜底与本处同向（都往 contain 走），不会互相打架。
                */
                <CoverImage
                  src={cover}
                  alt={detail.title}
                  fit="object-contain"
                  className="h-full w-full"
                />
              ) : seriesFrame ? (
                /* 运行时抽帧兜底：dataUrl 不落库，见 docs/design/decisions/episode-frame-poster.md §2.5 */
                <img
                  src={seriesFrame}
                  alt={detail.title}
                  className="h-full w-full object-contain"
                  data-testid="series-cover-frame"
                />
              ) : (
                <span
                  data-testid="series-cover-fallback"
                  data-reason={
                    seriesFrameFailed
                      ? 'decode-failed'
                      : frameItemId == null
                        ? 'no-playable-item'
                        : 'extracting'
                  }
                  className="flex h-full w-full items-center justify-center text-muted"
                >
                  {detail.kind === 'album' ? (
                    <ImageIcon className="h-8 w-8" />
                  ) : (
                    <Film className="h-8 w-8" />
                  )}
                </span>
              )}
              {/*
                用户 2026-11-02 第 2 条：「主栏改图按钮嵌入图片，而不是独立外部按钮」。

                为什么这次可以叠在封面上（与 BUG-486 / BUG-529 的两次否决不冲突）：
                那两次否决的对象是**播放入口**——播放的受体是「这条内容的字节」，
                不是这张图（P8）；而「改图」的受体**就是这张图本身**，
                动作与受体同一物，贴在图上才是它的位置。此前它和合并/拆分/编辑/删除
                挤在 `series-actions` 一行里，读者无法从位置上判断它改的是哪张图。

                形态（BUG-797/798 + M13）：与「更换本集主图」共用 `PosterPickButton`
                —— 全宽贴片，底部圆角由按钮自己带（`rounded-b-lg`）与父框对齐，
                不再依赖 `backdrop-filter` 的父级裁切。默认隐藏、光标进入图 /
                键盘聚焦才显形。BUG-328 的「常驻」旧裁定由 2026-11-04 裁定 supersede。
              */}
              <PosterPickButton
                testId="series-cover-pick"
                label={t('media.series.coverPick')}
                hint={t('media.series.coverPickHint')}
                onClick={() => openPicker('cover')}
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {/*
                组数据说明（BUG-605 → BUG-630 重排 → BUG-635 回到上方）。
                BUG-630（用户 2026-10-31 第 4 条）：「横屏下的类型 视频 图片这些说明
                不需要一行一个,不然占用太多行了」。旧实现是 `flex-col` 的键值表，
                8 个事实各占一行（实测 8×17.8px = 143px 全被文字吃掉）。
                现在改为**横向流式 chip**：容器 `flex-wrap`，每对「键 值」是一个
                不可拆的 inline 单元 —— 宽则一行摆多个，窄则自然换行，事实不丢、
                行数由可用宽度决定而不是由字段数决定。
                空格子仍然保留：横向对齐（BUG-605「修补右边数据太空填充」）。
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
                  title={t('media.series.factCachedHint')}
                />
                {/* 来源分布：各集主来源的聚合，与「已缓存」是两件事（来源 ≠ 有无字节）。 */}
                <SeriesFact
                  label={t('media.series.factSource')}
                  value={`${t('source.local')} ${srcLocalCount} · ${t('source.tg')} ${srcTgCount}`}
                  title={t('media.series.factSourceHint')}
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
              {/* 标签（BUG-632 → BUG-635 再判）。
                  BUG-632 曾把标签提到说明之前；用户 2026-10-31 复核第 2 条要求
                  「标签和说明上下互换」⇒ 说明回到上方、标签回到下方，
                  **两者都保持横向流式**（不再是竖向一行一个）。
                  位置仍在封面右侧（竖版）/ 封面下方（横版），不离开总览块。 */}
              {/*
                BUG-1368 / V11：标签区恒最多 2 行，超出的折起为「+N」按钮（就地展开）。
                折起用像素阈值 + overflow-hidden，与介绍折叠（DESC_CLAMP_PX）同源；
                「+N」按钮放容器**外**——放里面会被 overflow-hidden 裁掉且参与换行。
                标签仍走唯一原语 TagToken（BUG-963 纯文字口径），只控制可见行数。
              */}
              {detail.tags.length > 0 ? (
                <div className="flex flex-wrap items-start gap-x-1.5 gap-y-1">
                  <div
                    ref={tagsRefCallback}
                    style={tagsExpanded ? undefined : { maxHeight: TAG_ROW_CLAMP_PX, overflow: 'hidden' }}
                    className="min-w-0 flex flex-wrap gap-x-1.5 gap-y-1"
                    data-testid="series-hero-tags"
                    data-hidden-tags={hiddenTags}
                  >
                    {detail.tags.map((tag) => (
                      <TagToken key={tag.id} name={tag.name} />
                    ))}
                  </div>
                  {hiddenTags > 0 ? (
                    <button
                      type="button"
                      /* 复用介绍展开的 disclosure 外观（BUG-269：同页折叠控件同形）。 */
                      className="shrink-0 rounded px-1.5 py-0.5 text-[12px] font-normal text-muted hover:bg-surface-2 hover:text-fg-mid"
                      onClick={() => setTagsExpanded((v) => !v)}
                      data-testid="series-tags-expand"
                      title={tagsExpanded ? t('media.series.descShowLess') : t('media.series.descShowMore')}
                    >
                      {tagsExpanded ? t('media.series.descShowLess') : `+${hiddenTags}`}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* BUG-930（2026-11-12）：本功能键行已迁至本视图顶部（`series-actions-row`），
              见 `series-detail-layout` 首个全宽子节点。用户裁定「主栏里面的功能按钮那一行的
              功能，移到全局标题下面位置」—— 不再埋在左栏主栏。此处不再渲染。 */}

          {/*
            左视图切换（选集 / 简介）。
            BUG-631：动作组已迁到上一行 ⇒ 本行只剩 Tab + 行内主操作。

            BUG-1010（用户 2026-11-14「标准订制有问题！导致违反！重新规范。px 级别
            对齐。」）：本行改用 `ui/TabRow` 原语。旧实现把 px 模型抄在文档里、class
            串抄在本行，抄出 1px 悬空的双层线（2px 绿 + 1px 灰）与 18px 行高；
            格式转换页另抄一遍又是 16px 行高与 8/4 内边距。现在原语里只定义一次，
            两页共用 ⇒ 不可能再漂移。
          */}
          <TabRow
            testId="series-view-tabs"
            ariaLabel={t('media.series.viewTabs')}
            items={[
              {
                id: 'episodes',
                testId: 'series-tab-episodes',
                active: leftTab === 'episodes',
                onSelect: () => setLeftTab('episodes'),
                label: t('media.series.tabEpisodes', { n: detail.episodes.length }),
              },
              {
                id: 'intro',
                testId: 'series-tab-intro',
                active: leftTab === 'intro',
                onSelect: () => setLeftTab('intro'),
                label: t('media.series.tabIntro'),
              },
            ]}
            action={
              playEps.length > 0 ? (
                selectMode ? (
                  <button
                    type="button"
                    className={TAB_ROW_ACTION_CLASS}
                    onClick={exitSelectMode}
                    title={t('media.series.selectExitHint')}
                    data-testid="series-multi-exit"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t('media.series.selectExit')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={TAB_ROW_ACTION_CLASS}
                    onClick={() => {
                      /*
                       * BUG-725（用户 2026-11-03 第 3 条）：「多选播放 点击默认应该是全选」。
                       *
                       * 旧实现进多选态是**空集** —— 用户得逐个勾。而「多选播放」这个入口
                       * 的本意就是「先全都播，再取消掉不想要的那几个」，空集等于把最常见
                       * 的用法（整季连播）变成 N 次点击。默认全选 = 一次点击即达默认意图，
                       * 取消是减法（用户明确说了要哪个不要哪个）。
                       *
                       * 全选范围 = `selectableEps`（有字节的视频集）—— 与勾选框的可选性
                       * 同一真源，不会把图片集/无字节集选进来（选了也放不出来，P9）。
                       */
                      setPickedEp(new Set(selectableEps.map((e) => e.id)))
                      setSelectMode(true)
                    }}
                    title={t('media.series.multiPlayHint')}
                    data-testid="series-multi-play"
                  >
                    <ListChecks className="h-3.5 w-3.5" />
                    {t('media.series.multiPlay')}
                  </button>
                )
              ) : undefined
            }
          />
          </div>{/* /series-info-region */}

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
                className="w-full max-w-[80ch] whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[12.5px] leading-relaxed text-muted"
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

          {/* BUG-1051：未归属图片 —— 选图时未指定目标集、按简化处置「入剧不入集」的图。
              位置：左栏总览之后、选集器之前；只显示 `detail.unassignedImages`，
              与 episode.images / 播放序列完全隔离。无字节显示占位而非空白。 */}
          {detail.unassignedImages && detail.unassignedImages.length > 0 ? (
            <div className="flex flex-col gap-1.5" data-testid="series-unassigned-images">
              <div className="flex items-center gap-1.5">
                <ImageIcon className="h-3.5 w-3.5 text-muted" />
                <span className="text-[12px] font-medium text-fg-strong">
                  {t('media.series.unassignedImages', { n: detail.unassignedImages.length })}
                </span>
              </div>
              <p className="text-[10px] text-muted" data-testid="series-unassigned-hint">
                {t('media.series.unassignedImagesHint')}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {detail.unassignedImages.map((img, i) => {
                  const hasBytes = typeof img.bytes === 'number' ? img.bytes > 0 : undefined
                  return (
                    <button
                      key={img.itemId}
                      type="button"
                      onClick={() => openUnassignedLightbox(i)}
                      title={t('media.series.unassignedImages')}
                      className="h-16 w-16 overflow-hidden rounded border border-border-subtle/70 bg-surface-2"
                      data-testid="series-unassigned-image"
                    >
                      {hasBytes !== false && img.poster ? (
                        <img src={img.poster} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 text-muted">
                          <CloudOff className="h-4 w-4" />
                          <span className="text-[9px]">{t('media.lightbox.noBytes')}</span>
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          {/* 总览操作（规范 v3 leftPane：编辑剧集 + 标签，置于总览块内）。
              合并/导出/删除是**本剧集实体**的操作 ⇒ 必须落在实体表面（此卡），
              禁止上提到页面工具栏（工具栏 = 库级语义；用户 2026-09-29 裁定）。 */}
          {/*
            BUG-262 拍板 A（2026-10-10）+ BUG-369 复报（2026-10-22）：
            「▶ 播放全部」**从未落地** —— 全仓原本搜不到 `series-play-all`
            （★ 2026-11-02：这颗入口已由「多选播放」取代，见 BUG-676）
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
          {/* BUG-942 / BUG-1306：补缺操作只留在右下角通知中心的分集缺口 action；
              组缺口提示已撤档，此处不再内联补缺口按钮。 */}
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
          {/*
            多选态动作条（BUG-930，2026-11-12 末次反馈修正）。
            本轮把上一版的「合并单行」方案**撤销**：用户指出把「整理」强塞进仅播放的多选条
            破坏了样式（红框 2）。现多选条回归**纯播放**语义——只承载选择态（计数 + 全选/取消）
            与「播放选中」（primary）。整条 `shrink-0` 单行（h-8≈32px），picker 仍有
            `min-h-[240px]` px 地板兜底，恒定 ≥7–8 行不被挤塌。
            批量「整理」类操作（移到指定集 `Link2` / 打包选中 `Package`）已迁回顶部
            `series-actions-row`，按 `pickedEp.size === 0` 禁用，与既有 9 类动作视觉一致、
            不破坏样式，且不再依赖多选态才可触达。testid 保留 series-select-bar /
            series-select-count / series-select-all / series-play-selected；
            series-move-selected / series-pack-selected 现在归属顶部动作条。
          */}
          {selectMode ? (
            <div
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-subtle/60 bg-surface-2 px-2"
              data-testid="series-select-bar"
            >
              <span
                className="shrink-0 text-[11px] tabular-nums text-fg-mid"
                data-testid="series-select-count"
              >
                {t('media.series.selectCount', { n: pickedEp.size })}
              </span>
              <button
                type="button"
                onClick={() =>
                  setPickedEp(allPicked ? new Set() : new Set(selectableEps.map((e) => e.id)))
                }
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent/10"
                data-testid="series-select-all"
              >
                {allPicked ? t('media.series.selectNone') : t('media.series.selectAll')}
              </button>
              <span className="min-w-0 flex-1" />
              <Button
                variant={TONE_VARIANT.primary}
                size="xs"
                className="h-7 shrink-0 px-2 text-[11px]"
                disabled={pickedEp.size === 0}
                onClick={playPicked}
                title={t('media.series.playSelectedHint')}
                data-testid="series-play-selected"
              >
                {t('media.series.playSelected', { n: pickedEp.size })}
              </Button>
            </div>
          ) : null}
          {/* BUG-942：直转 / 打包回执已迁至右下角通知中心（不再内联 fixed toast）。 */}
          <CollectionPackDialog
            open={packOpen}
            onClose={() => setPackOpen(false)}
            defaultTitle={detail.title}
            itemIds={packIds}
            onError={(msg) => props.onError?.(msg)}
            onQueued={(jobId, count) => {
              // BUG-942：回执迁至右下角通知中心。
              useStore.getState().pushNotification({
                id: `pack-${jobId}`,
                kind: 'success',
                message: `已打包 ${count} 个源（合集任务 #${jobId}），进度去格式转换页看`,
                ttl: 5000,
              })
            }}
          />
          <div
            className="flex min-h-0 flex-col gap-px overflow-y-auto min-[1100px]:flex-1"
            data-testid="episode-picker"
          >
            {mainEps.map((ep, i) => {
              const on = ep.id === cur?.id
              const photo = isPhotoEpisode(ep)
              // BUG-254：字节态决定这一行尾列是「时长」还是「未缓存」。无字节分集不显示时长
              // （那是假信息，会误导用户以为可播），改用 `episode-nobytes` 标记。
              const withBytes = hasMediaBytes(ep)
              // 多选态（用户 2026-11-02 第 1 条）：图片集 / 无字节集不可选，
              // 只禁用不隐藏（P9 + BUG-327）—— 藏起来等于「这集不存在」。
              const pickable = selectMode && isSelectableEp(ep)
              const picked = pickedEp.has(ep.id)
              const showGroup = showSeasons && (i === 0 || mainEps[i - 1].season !== ep.season)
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
                      /* 用户 2026-11-02 当场纠正：「点行切预览、只有勾选框才选中」
                         ——「正常逻辑不应该这样吗？按你说的，那浏览怎么处理？」
                         所以多选态**不改行的语义**：点行永远是「把右栏切到这一集」，
                         勾选只走左边那颗勾选框。行与勾选框各管一件事，
                         否则多选态里就没法浏览别的集了。 */
                      setFocusedEpisodeId(ep.id)
                      setEditNonce(0)
                    // BUG-527：分集无标题，标题栏（面包屑）只显示固定槽位号 S1E1 / S1E1-3。
                    useStore.getState().setFilesCrumb(episodeSlotLabel(ep))
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 text-left ${
                      picked ? 'bg-accent/15' : on ? 'bg-accent/10' : 'hover:bg-surface-2'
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
                    data-picked={picked ? '1' : '0'}
                  >
                    {/* 多选态的勾选框：16×16 视觉（P4「复选框 ≥16px」）+ 24×24 热区
                        （P4「图标钮热区 ≥24」）。未选中也渲染（只禁用不隐藏）。
                        它是**唯一**的勾选入口 —— 点行是切预览（用户 2026-11-02 裁定），
                        所以这里必须 stopPropagation，否则一点勾选框就把右栏也切走了。
                        行本身是 `<button>`，HTML 不允许嵌套 button ⇒ span + role=button
                        （与 `episode-row-play` 同一模式）。 */}
                    {selectMode ? (
                      <span
                        role={pickable ? 'button' : undefined}
                        tabIndex={pickable ? 0 : -1}
                        title={
                          pickable
                            ? picked
                              ? t('media.series.unpickHint')
                              : t('media.series.pickHint')
                            : photo
                              ? t('media.series.pickPhotoNotPlayable')
                              : t('media.series.pickNoBytes')
                        }
                        aria-label={
                          pickable
                            ? picked
                              ? t('media.series.unpickHint')
                              : t('media.series.pickHint')
                            : t('media.series.pickNoBytes')
                        }
                        aria-pressed={pickable ? picked : undefined}
                        aria-disabled={pickable ? undefined : true}
                        onClick={
                          pickable
                            ? (e: ReactMouseEvent) => {
                                e.stopPropagation()
                                togglePicked(ep.id)
                              }
                            : (e: ReactMouseEvent) => e.stopPropagation()
                        }
                        onKeyDown={
                          pickable
                            ? (e: ReactKeyboardEvent) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.stopPropagation()
                                  e.preventDefault()
                                  togglePicked(ep.id)
                                }
                              }
                            : undefined
                        }
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded ${
                          pickable ? 'cursor-pointer hover:bg-surface-2' : 'cursor-not-allowed'
                        }`}
                        data-testid="episode-select-check"
                        data-checked={picked ? '1' : '0'}
                        data-pickable={pickable ? '1' : '0'}
                      >
                        <span
                          className={`flex h-4 w-4 items-center justify-center rounded border ${
                            picked
                              ? 'border-accent bg-accent text-white'
                              : pickable
                                ? 'border-border bg-surface'
                                : 'border-border/60 bg-surface-2 opacity-55'
                          }`}
                        >
                          {picked ? <Check className="h-3 w-3" /> : null}
                        </span>
                      </span>
                    ) : null}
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
                    {/* BUG-697（用户 2026-11-02 第 4 条）：**播放状态灯**（替代 BUG-637 的单颗红点）。
                        BUG-721：判据与渲染是 `./episodePlayState` 的唯一实现 ——
                        播放页右栏列表用同一个组件（同一份事实不能有两份答案）。
                        `data-state` / `data-cached` 是验收锚点，别改语义。 */}
                    <EpisodePlayStateDot
                      ep={ep}
                      transcodeFail={transcodeFail}
                      cacheTasks={cacheTasks}
                      anchor="detail"
                    />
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
                    {/*
                      多选态里**不渲染**行内 ▶：这一行此刻的语义是「选中」，
                      同一行同时给「播这一集」与「把这一集加入待播」= 两种播放含义并列
                      （P9：受体必须唯一）。退出多选即恢复，能力不丢。
                    */}
                    {selectMode ? null : (() => {
                      const photoEp = photo
                      const canView = photoEp && withBytes
                      // BUG-1283：直放能力归内容类型项；playable=false（特典）只留源浏览。
                      const canPlay =
                        !photoEp && withBytes && contentTypePlayable(ep.contentType, contentTypes)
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
                    {/*
                      BUG-759：媒体库直转 —— 本行「转码」把这一集用默认预设直接入队
                      （不弹面板，进度去格式转换页看）。与 `episode-row-play` 同一
                      span+role=button 模式（行本身是 button，HTML 不许嵌套 button），
                      stopPropagation 不触发行聚焦切换；无字节不渲染（BUG-324），
                      多选态不渲染（本行语义 = 选中，受体唯一）。
                    */}
                    {selectMode || photo || !withBytes ? null : (
                      <span
                        role="button"
                        tabIndex={0}
                        title={t('media.episode.transcodeDirect')}
                        data-testid="episode-row-transcode"
                        data-episode-id={ep.id}
                        onClick={(e: ReactMouseEvent) => {
                          e.stopPropagation()
                          setTranscodeTarget(ep)
                        }}
                        onKeyDown={(e: ReactKeyboardEvent) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.stopPropagation()
                            e.preventDefault()
                            setTranscodeTarget(ep)
                          }
                        }}
                        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded transition-colors ${
                          on
                            ? 'bg-accent/15 text-accent'
                            : 'bg-surface-2 text-accent hover:bg-accent/15'
                        }`}
                      >
                        <Film className="h-3 w-3" />
                      </span>
                    )}
                    {withBytes ? null : (
                      (() => {
                        const candidates = episodeRecacheCandidates(ep)
                        const cacheable = candidates.length > 0
                        const ref = candidates[0]?.ref ?? null
                        const task = ref ? (cacheTasks[ref] ?? null) : null
                        const st = episodeCacheStatus(task)
                        // BUG-977：不再有 done-no-bytes 档 —— 任务记录说完成不是
                        // 「现在没有内容」的证据；无字节就是「未缓存」，红字与
                        // 「缓存完成但无内容」这句自相矛盾的话一并删除。
                        const tone =
                          st.kind === 'failed' || st.kind === 'interrupted'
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
                          }
                        })()
                        // 可重试态（失败 / 中断 / 取消）且仍可缓存 ⇒ 点击重缓存
                        const retryable =
                          cacheable &&
                          (st.kind === 'failed' ||
                            st.kind === 'interrupted' ||
                            st.kind === 'cancelled')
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
                    {/* BUG-696（用户 2026-11-02 第 1 条）：**分集行要有时间**。
                        原话「时间呢? 2改1删处理时的要求的时间显示呢?」——上一轮
                        （BUG-678）把时长从「右栏标题行」挪到播放器控制条，用户翻选集列表
                        仍看不到任何时间，于是又报一次。
                        位置：行内**播放键左侧**（`flex-row-reverse` 的最后一个 DOM 子节点
                        ⇒ 视觉最左），与集序分居两端，扫读时先看「第几集」再看「多长」。
                        真源 `ep.duration`（秒，media_item 下发）；缺失就不渲染，不写 `--:--`。
                        BUG-612「行内只输出集序」的**时长部分**由本条 supersede
                        （它撤的是「来源数据污染行」，时长是这一集自身的可播长度）。 */}
                    {ep.duration != null && ep.duration > 0 ? (
                      <span
                        className="shrink-0 pl-1 font-mono text-[11px] tabular-nums text-muted"
                        data-testid="episode-row-duration"
                        data-duration-sec={Math.floor(ep.duration)}
                      >
                        {fmtDuration(ep.duration)}
                      </span>
                    ) : null}
                    </span>
                  </button>
                 </div>
               )
             })}
            {/* ②c：附带内容桶 —— PV / PT / 花絮 / 预告 / 特典不占正片集号。
                每一行都带 `data-content-type`，S2 验收脚本按桶断言。 */}
            {extraEps.length > 0 ? (
              <div
                data-testid="episode-extra-bucket"
                className="mt-2 border-t border-border-subtle/60 pt-2"
              >
                <div className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-muted">
                  {t('media.contentType.bucketExtra')} · {extraEps.length}
                </div>
                {extraEps.map((ep) => (
                  <button
                    key={ep.id}
                    type="button"
                    data-testid="episode-extra-row"
                    data-content-type={ep.contentType ?? 'other'}
                    data-episode-id={ep.id}
                    onClick={() => {
                      setFocusedEpisodeId(ep.id)
                      setEditNonce(0)
                      useStore.getState().setFilesCrumb(episodeSlotLabel(ep))
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 text-left hover:bg-surface-2"
                    style={{ height: 30 }}
                  >
                    <span className="shrink-0 rounded bg-surface-2 px-1 text-[10px] text-muted">
                      {contentTypeLabel(ep.contentType, contentTypes)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-strong">
                      {ep.title || episodeSlotLabel(ep)}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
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
              {/* BUG-664 红框 1（用户 2026-11-02）：标题行**横跨整卡**。
                  原实现把 header 放在视频框右侧的窄列里，标题左边界 = 视频框右边界
                  （实测 x≈234），而用户标注的红框从卡片左边缘（x≈3）起 —— 判据是
                  「标题行左边界 = 卡片左边界」，不是「标题看起来靠左」。
                  BUG-664 红框 3：编辑本集移到本行右端（红框 3 标在标题行右端的空位），
                  动作条因此回归**一行**。 */}
              {/* BUG-719：标题行**恒单行** —— 无 `flex-wrap`。
                  标题 `flex-1 truncate`（`min-w-0` 保证能在 flex 里真收缩），
                  其余成员一律 `shrink-0`。任何「可长可短」的内容都不许进这一行。 */}
              <div data-zone="header" className="flex min-w-0 items-center gap-2">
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
                {/* BUG-719（用户 2026-11-02 第 1 条）：转码失败徽标**不在标题行**。
                    原实现把含 ffmpeg 原文的徽标挂在这条标题行里，原文一长就把整行
                    `flex-wrap` 折成两行、标题换行、右栏节奏全乱。信息层级错了：
                    标题行只回答「这一集是什么」，失败详情是「为什么播不了」，
                    必须独占一行（见下方 `episode-transcode-banner`）。 */}
                {/*
                  用户 2026-11-02 第 3 条：「标题时间 来源 编号优化，时间属于播放栏，
                  左下角播放缺少时间显示。编号不需要。来源属于特种表示，需要优化。
                  `7:06 · TG · #1587` 这种 2删1改。」

                  - 删 `#1587`（编号）：条目 id 是实现细节，不是这一集的身份 ——
                    分集的身份是槽位（S1E1），来源的身份是坐标（在来源块里）。
                  - 删 `7:06`（时长）：时长是**播放属性**，归播放栏；留在标题行会让
                    「这一集是什么」和「这一集多长」抢同一行，而播放页本来就显示
                    `已播 / 总长`（`player-time-text`，冷启动即用条目 duration）。
                  - 改 `TG`（来源）：改成**徽标**（图标 + 来源名，带底色边框），
                    与「未命名 / 转码失败」同一套 chip 语言；纯文字 `TG ·` 挂在
                    标题后面读起来像标题的一部分。
                */}
                {cur.source ? (
                  <span
                    className="flex shrink-0 items-center gap-1 rounded border border-border-subtle/70 bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-mid"
                    title={t('media.episode.sourceBadgeHint', {
                      source: t(sourceLabelKey(cur.source)),
                    })}
                    data-testid="episode-focus-source"
                    data-source={cur.source}
                  >
                    <SourceGlyph source={cur.source} />
                    {t(sourceLabelKey(cur.source))}
                  </span>
                ) : null}
                {/* BUG-664 红框 3（用户 2026-11-02）：「编辑本集」搬到**标题行右端**
                    —— 红框 3 就标在标题行右端、元信息（5:05 · TG · #3066）之后的空位上。
                    此前它独占动作条第一行，把一条动作带撑成两行（用户 2026-10-28 已判
                    「一个按钮占了一行」），而动作条本可以一行放下全部管理动作。
                    动作语义不变：仍是同一个编辑开关（BUG-197/202），testid 不变。 */}
                <Button
                  variant={TONE_VARIANT.secondary}
                  size="xs"
                  className="h-7 shrink-0 gap-1 px-2 text-[12px]"
                  onClick={openEdit}
                  data-testid="episode-edit"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {t('media.episode.editMeta')}
                </Button>
              </div>

              {/* BUG-637 / BUG-653 / BUG-710 C1-C2 的内容，位置由 BUG-719 修正：
                  转码失败**独占一行**（标题行下方），不再挤进标题行。
                  行内是「状态 + 原因 + 处置」三段：原因 `min-w-0 flex-1 truncate`
                  吃掉剩余宽度并省略（全文在 `title`），处置按钮 `shrink-0` 恒可见 ——
                  长 stderr 只会让原因被截断，不会把这一行撑破，更不会波及标题。 */}
              {transcodeFail[cur.itemId] !== undefined ? (
                <div
                  className="flex min-w-0 items-center gap-1.5 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive"
                  data-testid="episode-transcode-banner"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="shrink-0 font-medium" data-testid="episode-transcode-failed"
                    data-attempts={transcodeFail[cur.itemId]?.attempts || 0}
                    data-retry-at={transcodeFail[cur.itemId]?.retryAt || 0}
                  >
                    {t('media.episode.transcodeFailed', undefined, '转码失败')}
                  </span>
                  {(transcodeFail[cur.itemId]?.attempts || 0) > 0 ? (
                    <span className="shrink-0" data-testid="episode-transcode-attempts">
                      {t('media.episode.transcodeAttempts', {
                        n: transcodeFail[cur.itemId]?.attempts || 0,
                      })}
                    </span>
                  ) : null}
                  {/* BUG-710 C2：原因必须**直出**，不能只藏在 title 里。
                      只写「转码失败」等于告诉用户「这条死了」，而他真正需要的是
                      ffmpeg 那句有效错误（编码不支持 / 源文件缺失 / 磁盘满）。 */}
                  {transcodeFail[cur.itemId]?.reason ? (
                    <span
                      className="min-w-0 flex-1 truncate text-destructive/80"
                      title={transcodeFail[cur.itemId]?.reason || undefined}
                      data-testid="episode-transcode-reason"
                    >
                      {transcodeFail[cur.itemId]?.reason}
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1" />
                  )}
                  {/* BUG-710 C1：用尽自动重试 ⇒ 明说「停了」，不再显示一个永远在滚的时间。 */}
                  {transcodeFail[cur.itemId]?.exhausted ? (
                    <span className="shrink-0 font-medium" data-testid="episode-transcode-exhausted">
                      {t('media.episode.transcodeExhausted', undefined, '已停止自动重试')}
                    </span>
                  ) : (transcodeFail[cur.itemId]?.retryAt || 0) > 0 ? (
                    <span className="shrink-0 text-destructive/80" data-testid="episode-transcode-retry-at">
                      {t('media.episode.transcodeRetryAt', {
                        time: new Date((transcodeFail[cur.itemId]?.retryAt || 0) * 1000)
                          .toLocaleTimeString(undefined, {
                            hour: '2-digit',
                            minute: '2-digit',
                          }),
                      })}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      void rebuildTranscode()
                    }}
                    className="ml-0.5 shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] hover:bg-destructive/25"
                    data-testid="episode-transcode-reset"
                  >
                    {t('media.episode.transcodeRebuild', undefined, '重建缓存')}
                  </button>
                </div>
              ) : null}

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
                  /* BUG-664 红框 2（用户 2026-11-02）：视频图在左列**垂直居中**。
                     原实现 `self-start` 把框钉在列顶，列高由右侧（动作条 + 本集介绍）
                     撑起来 ⇒ 框下方留一大片空卡片底色（实测 1220 宽截图里框占
                     y=55..130、列到 y=290）。判据：框的中心与左列中心相差 ≤ 2px。 */
                  className="group relative shrink-0 self-center overflow-hidden rounded-lg border border-border-subtle bg-black"
                  /* BUG-629（用户 2026-10-31 第 3 条）：「视频图太大了,应该占右栏1/3大小
                     就够了」。上一版（BUG-622 修「看不清」）用固定 300px 高度推宽度，
                     在窄窗口下右栏整宽都给了这张图，标题被挤成「为…」——
                     一次过度纠偏（先太小、后太大）。
                     现在**宽度**是几何约束：`min(右栏 1/3, 300px 高对应的宽)`。
                     · 33.333% ⇒ 恒占右栏三分之一（用户给的量化上限）；
                     · 300px 对应的宽是**高度上限**：竖向素材不会因为右栏变宽而长成
                       一屏高（`aspect-ratio` 由抽帧真实比例决定，`object-contain`
                       保证不裁切画面）。 */
                  /* ★ BUG-782（用户 2026-11-04 第 1 条）：「框的大小按照纵向视频固定大小,
                     横向视频居中位置放置」。上一版宽度与宽高比都跟着素材走
                     （`min(33.333%, 300 × 画面宽高比)` + `aspectRatio: 画面宽高比`）⇒
                     切竖版/横版分集时框忽窄忽宽，右栏节奏跟着跳。
                     现在**框是定尺**：按竖版（9:16）定宽 = 300px 高预算对应的宽 ≈169px，
                     再由右栏 33.3% 上限钳制；横版素材由 `object-contain` 在框内**居中**
                     留黑边（`bg-black`，画布留边是黑边，不是卡片底色）。 */
                  style={{
                    width: `min(33.333%, ${Math.round(300 * (9 / 16))}px)`,
                    aspectRatio: '9 / 16',
                  }}
                  data-testid="episode-preview-frame"
                >
                  {/* BUG-709 C4：**有图先用图**（人定 → 挂图首张），都没有才用 raw 抽帧。
                      这条推翻 BUG-608 的「抽帧优先」—— 抽帧是兜底画面，不是主图。
                      照片集没有可抽的帧 ⇒ 落到海报 / 原图（与图组同一路）。 */}
                  {posterVideoProbe ? (
                    <img
                      src={posterVideoProbe}
                      alt={`${detail.title} ${episodeSlotLabel(cur)}`}
                      className="h-full w-full object-contain"
                      data-testid="episode-preview-poster"
                      data-poster-kind="video-frame"
                      data-user-set={cur && episodePosterIsUserSet(cur) ? '1' : '0'}
                    />
                  ) : focusPosterSrc ? (
                    <img
                      src={focusPosterSrc}
                      alt={`${detail.title} ${episodeSlotLabel(cur)}`}
                      className="h-full w-full object-contain"
                      data-testid="episode-preview-poster"
                      data-poster-kind={focusPosterIsVideo ? 'video-pending' : 'photo'}
                      data-user-set={cur && episodePosterIsUserSet(cur) ? '1' : '0'}
                    />
                  ) : focusProbe ? (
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
                  {/* 用户 2026-11-02 第 2 条：「右边的视屏主图」也要能换。
                      形态与封面那颗一致 —— 动作的受体**就是这张图**，所以贴在图上，
                      不进动作条（那里是「这一集是什么」的管理动作，不是「这张图是哪张」）。 */}
                  <PosterPickButton
                    testId="episode-poster-pick"
                    label={t('media.episode.pickPoster')}
                    hint={t('media.episode.pickPosterHint')}
                    onClick={() => openPicker('episode', cur.id)}
                    iconClassName="h-3 w-3"
                  />
                  {/* BUG-741：人定主图（poster_item_id 非空）时，视频框右上角给一颗
                      「清除主图」—— 直接把 poster_item_id 置空回默认解析
                      （挂图首张 → raw 抽帧），免得用户找不到取消入口（换图器内的
                      「恢复默认」藏在二级操作里）。无主图设置时这颗不渲染。 */}
                  {cur && episodePosterIsUserSet(cur) ? (
                    <button
                      type="button"
                      onClick={() =>
                        patchEpisode(cur.id, { posterItemId: null })
                          .then(() => onChanged())
                          .catch((e: unknown) =>
                            onError(e instanceof Error ? e.message : String(e)),
                          )
                      }
                      className={`absolute right-1 top-1 flex h-6 items-center gap-1 rounded bg-black/55 px-1.5 text-[10px] font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/70 ${POSTER_OVERLAY_VIS}`}
                      title={t('media.episode.clearPosterHint')}
                      aria-label={t('media.episode.clearPoster')}
                      data-testid="episode-poster-clear"
                    >
                      <X className="h-3 w-3" />
                      {t('media.episode.clearPoster')}
                    </button>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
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
                {/* BUG-1241：本集动作默认收起，详情常驻工具行 ≤2（顶部 context-bar + series-actions）。
                    原动作条 DOM/testid 全部保留，只加 display 折叠门（判据按 getComputedStyle().display），
                    点「更多操作」展开；既有的文案/存在性验收零回归。 */}
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Button
                    variant={TONE_VARIANT.subtle}
                    size="xs"
                    className="h-7 shrink-0 gap-1 px-2 text-[12px]"
                    aria-expanded={episodeActionsOpen}
                    onClick={() => setEpisodeActionsOpen((v) => !v)}
                    title={episodeActionsOpen ? t('media.episode.lessActions') : t('media.episode.moreActions')}
                    data-testid="episode-actions-toggle"
                  >
                    <ListChecks className="h-3.5 w-3.5" />
                    {episodeActionsOpen ? t('media.episode.lessActions') : t('media.episode.moreActions')}
                  </Button>
                  <div
                    className="flex min-w-0 flex-wrap items-center gap-1.5"
                    style={{ display: episodeActionsOpen ? 'flex' : 'none' }}
                    data-testid="episode-action-secondary"
                    data-collapsed={episodeActionsOpen ? '0' : '1'}
                  >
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
                  {/* 编辑入口（`episode-edit`）已按 BUG-664 红框 3 搬到**标题行右端**，
                      动作条不再承载它 —— 同一动作全仓仍只有一个实例（BUG-628 的
                      「恒渲染、不被展示条件门控」这条判据不变，只是位置换了）。 */}
                  {/* 「给这一集挂图」撤销独立按钮：挂图属「编辑本集」语义，编辑面板
                      图片区已有同一入口（BUG-204 统一编辑）—— 一个语义只留一个入口。 */}
                  <div className="flex flex-1 flex-wrap items-center gap-1.5">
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
                      /* BUG-693：边界集置灰（第一行没有可换的位置） */
                      disabled={curIsFirst}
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
                      title={
                        curIsFirst ? t('media.episode.firstInSeason') : t('media.episode.moveUp')
                      }
                      data-testid="episode-move-up"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                      {t('media.episode.moveUpShort', undefined, '上移')}
                    </Button>
                    <Button
                      variant={TONE_VARIANT.secondary}
                      size="xs"
                      className="h-7 gap-1 px-2 text-[12px]"
                      /* BUG-693：最后一行不支持「下移」⇒ 置灰（用户「这时候应该灰度」） */
                      disabled={curIsLast}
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
                      title={
                        curIsLast ? t('media.episode.lastInSeason') : t('media.episode.moveDown')
                      }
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
                      data-scope="episode"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('media.episode.removeFromSeries')}
                    </Button>
                  </div>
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
                      {/* BUG-641（用户第 6 条）：「下面加上...展开缩起」。
                          只在正文真的超阈值时出现（短介绍挂按钮是噪音）。
                          与剧集介绍用同一套 disclosure 文案（BUG-269 口径：同一页面
                          同类控件不允许两套外观）。
                          BUG-648（用户 2026-10-31 第 5 条）：「展开既然加在介绍标题
                          右边就不需要...了,纯文字就可以了」—— 按钮已在本行右端，
                          前导省略号是把「还有更多」的隐喻叠在已有位置上，纯文字即可。 */}
                      {epDescOverflowing ? (
                        <button
                          type="button"
                          onClick={() => setEpDescExpanded((v) => !v)}
                          className="shrink-0 rounded px-1.5 py-0.5 text-[12px] font-normal text-muted hover:bg-surface-2 hover:text-fg-mid"
                          data-testid="episode-desc-toggle"
                        >
                          {epDescExpanded
                            ? t('media.series.descShowLess')
                            : t('media.series.descShowMore')}
                        </button>
                      ) : null}
                      {/* BUG-628：编辑入口已回到动作条（恒渲染）——介绍区不再承载动作，
                          否则「有没有介绍」会决定「能不能编辑」，正是本条的病根。 */}
                    </div>
                    {shouldRenderEpisodeDescription(cur, detail) ? (
                      <p
                        ref={epDescRef}
                        /* BUG-641：折起 = 限高 + 裁切；展开 = 不限高（右栏整体滚动，
                           不再在段落里再套一根内嵌滚动条）。 */
                        style={
                          !epDescExpanded
                            ? { maxHeight: EP_DESC_CLAMP_PX, overflow: 'hidden' }
                            : undefined
                        }
                        className="max-w-[80ch] whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-muted [overflow-wrap:anywhere]"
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
                  {/* BUG-1051：来源数量常驻（不随折叠 / 备用源有无而消失）。 */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className="text-[10px] tabular-nums text-muted"
                      data-testid="episode-source-count"
                    >
                      {t('media.series.sourceCount', { n: altSources.length + (curHasEvidence ? 1 : 0) })}
                    </span>
                    {/* BUG-1188/R9 按钮排序：集合增补（挂载，写入本集合）紧贴来源数读数，
                        集合查看（展开，视图态）退到最右主操作位。
                        BUG-1187：两者都在标题行，不插在卡片之间；BUG-113 挂载入口语义不变。 */}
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
                    {sourceGroups.length > 0 ? (
                      <button
                        type="button"
                        onClick={toggleAllSourceGroups}
                        aria-expanded={allSourceGroupsOpen}
                        className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                        data-testid="episode-sources-expand-all"
                      >
                        {allSourceGroupsOpen
                          ? t('media.source.groupsCollapse')
                          : t('media.source.groupsExpand', { n: sourceGroups.length })}
                      </button>
                    ) : null}
                  </div>
                </div>
                {/* BUG-640（用户 2026-10-31 第 4 条「来源实现错误」）整块重排：
                    · **展开只管自己那一条** —— 主版本一个开关、每个备用源各一个开关，
                      不再用一颗 `sourceOpen` 同时控制「主版本详情 + 整张备用源列表」；
                    · 每行三段：L1 身份 + 画质 + [预览][展开]；L2（展开）路径 + 坐标；
                      动作行 = 管理与跳转 —— 按功能分区，「部分第一行、部分第三行」，
                      一行放不下自动换行（`flex-wrap`）；
                    · 动作齐备 6 个：预览 / 展开·收起 / 切为主版本 / 移除 / 在 TG 中查看 /
                      在浏览器打开（缺坐标或缺能力的按钮不渲染，不摆空壳）；
                    · 块尾「合并自《…》原 E3」**删除**（用户：「底部那条屎说明禁止出现」）。
                */}
                {/*
                 * BUG-1164 复报：主版本自己若不带任何可核对事实（无 hash / 无字节 /
                 * 无本地文件），**不画来源卡** —— 旧实现把它画成「未下载 · 无字节」
                 * + TG ref + 两颗按钮，11 集连着出现就是用户截图里的重复占位行。
                 * 改画「零错误内容的状态徽标 + 主动索取容器入口」（点开既有挂载面板）。
                 */}
                {curHasEvidence ? (
                <div
                  className="flex flex-col gap-1 rounded border border-accent/40 bg-accent/5 px-2 py-1"
                  data-item-id={cur.itemId}
                  data-testid="episode-source-primary-row"
                >
                  {/* L1 = 信息行（身份 + 画质 + 坐标 + 预览/展开）。
                      单独挂 testid：验收要能区分「信息行」与「第三行动作行」——
                      否则「按钮是否被塞回信息行」无法断言（BUG-605 C9）。 */}
                  <div
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]"
                    data-testid="episode-source-primary-info"
                  >
                    <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">
                      {t('media.episode.sourcePrimary')}
                    </span>
                    {/* WM14 / BUG-1279：同一徽标位 1:1 替换——有自定义标记就显示标记名，
                        不再另开旁路摘要；没有才回落到内置三态徽标。 */}
                    <FunctionMarkBadge
                      itemId={cur.itemId}
                      verdictBadge={watermarkVerdictBadge(cur.watermarkVerdict, SRC_TID.verdict, t)}
                      testId={SRC_TID.verdict}
                    />
                    {/* BUG-533：指纹 = **纯 hash**，次要色等宽；无 hash ⇒「hash 未计算」 */}
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted"
                      title={fingerprintText(cur, t)}
                      data-testid={SRC_TID.fingerprint}
                    >
                      {fingerprintText(cur, t)}
                    </span>
                    {/* 画质串**恒显**（折叠态也在）——「切不切源」要有可比对象 */}
                    {formatPrefix(cur.itemId) + sourceQualityText(cur) ? (
                      <span
                        className="shrink-0 text-[10px] text-muted"
                        title={formatPrefix(cur.itemId) + sourceQualityText(cur)}
                        data-testid={SRC_TID.quality}
                      >
                        {formatPrefix(cur.itemId) + sourceQualityText(cur)}
                      </span>
                    ) : null}
                    {/* D1=C：系统不判优、不推荐；切主唯一入口 = 备用源行「切为主版本」手动点击。 */}
                    {/* 坐标段（BUG-265 / BUG-611）：来源词 + ref 常显在信息行；
                        跳转**动作**在第三行，两者互不替代。 */}
                    <span
                      className="max-w-[45%] shrink-0 truncate text-[10px] text-muted"
                      title={primaryOriginLabel}
                      data-testid={SRC_TID.origin}
                    >
                      {primaryOriginLabel}
                    </span>
                    {/* 第一行只放「查看类」动作：预览 + 本行自己的展开开关。
                        BUG-1069：原 `episode-source-browse`（浏览/播放）与「预览」同走
                        `onPreviewSource`，是同一个动作的两次呈现；它无条件渲染还让折叠态
                        L1 变成三颗按钮，违反 BUG-593/675「单条只留 预览 + 收起」的强制
                        规则。删除重复入口，把多来源选择能力**并入预览**：多源点预览弹
                        选择层，单源直接查看；始终只浏览，不改写主版本。 */}
                    {/* BUG-1259 覆盖 BUG-1241：查看类动作不进「更多操作」。
                        主版本卡的「预览 / 展开」是内容本身，不是本集二级管理工具；
                        全局动作条收起不该让主版本变成「无内容展示」。 */}
                    <span
                      className="ml-auto flex shrink-0 items-center gap-1"
                      data-testid="episode-source-inline-actions"
                      data-collapsed="0"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          altSources.length > 0
                            ? setBrowsePickOpen(true)
                            : browseSourceItem(cur.itemId)
                        }
                        className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                        data-testid="episode-source-preview"
                      >
                        {t('media.episode.previewSource')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !primarySourceOpen
                          setPrimarySourceOpen(next)
                          // BUG-1083：用户主动展开主版本详情 = 想看细节，顺带展开所有同源组；
                          // 组默认仍是收起，兼容既有「点 toggle 后应看到切主/摘除」的验收路径。
                          if (next) expandAllSourceGroups()
                        }}
                        aria-expanded={primarySourceOpen}
                        className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                        data-testid="episode-source-toggle"
                      >
                        {primarySourceOpen
                          ? t('media.series.descShowLess')
                          : t('media.series.descShowMore')}
                      </button>
                    </span>
                  </div>
                  {primarySourceOpen ? (
                    <div className="flex items-center gap-2 text-[10px] text-muted">
                      <span
                        className="min-w-0 flex-1 truncate font-mono"
                        title={cur.filePath || t('media.source.pathUnknown')}
                        data-testid={SRC_TID.path}
                      >
                        {cur.filePath || t('media.source.pathUnknown')}
                      </span>
                      <span
                        className="max-w-[40%] shrink-0 truncate"
                        data-testid={SRC_TID.originDetail}
                      >
                        {sourceOriginText(cur, t)}
                      </span>
                    </div>
                  ) : null}
                  {/* 第三行 = 「跳转类」动作（管理动作对主版本不适用：它已经是主版本）。
                      BUG-664 红框 4（用户 2026-11-02）：「4 内容仅在展开中可以查看」
                      —— 跳转动作属于**细节**，折叠态只留 L1 的「预览 / 展开」，
                      展开后才出现。原实现无条件下渲染，折叠态底部常驻两颗跳转钮。 */}
                  {primarySourceOpen ? (
                    <div
                      className="flex flex-wrap items-center gap-1"
                      data-testid="episode-source-primary-actions"
                    >
                      {/* BUG-1264：功能标记是媒体来源域能力，主源/备用源同口径恢复；
                          BUG-1262：TG 域「修正归属」不进详情来源区。 */}
                      <SourceFunctionMarks
                        itemId={cur.itemId}
                        verdict={cur.watermarkVerdict}
                        onChanged={onChanged}
                        onError={onError}
                      />
                      {/* PR1–PR3：主版本与备用源同口径的跨剧集改归入口。复用 openMove
                          同一写路径与同一目标弹窗，只改归属/槽位；放在展开层不增常驻按钮。 */}
                      <button
                        type="button"
                        onClick={() => openMove([cur.itemId])}
                        className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                        title={t('media.series.moveSlotHint')}
                        data-testid="episode-source-primary-move"
                      >
                        {t('media.episode.moveToSlot')}
                      </button>
                      {curTgAt && props.onViewInTg ? (
                        <button
                          type="button"
                          onClick={() => props.onViewInTg?.(curTgAt)}
                          className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                          title={t('media.viewInTg')}
                          data-testid={SRC_TID.jumpTg}
                        >
                          {t('media.viewInTg')}
                        </button>
                      ) : null}
                      {curTgUrl ? (
                        <a
                          href={curTgUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2"
                          title={curTgUrl}
                          data-testid={SRC_TID.viewTg}
                        >
                          {t('media.episode.openInBrowser')}
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                ) : (
                  <div
                    className="flex flex-wrap items-center gap-2 rounded border border-border-subtle/60 bg-surface-2/40 px-2 py-1"
                    data-testid="episode-source-evidence-empty"
                  >
                    {/* 零错误内容：只陈述事实状态，不写「未下载 · 无字节」这类判错文案。 */}
                    <span
                      className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted"
                      data-testid="episode-source-evidence-badge"
                    >
                      {t('media.episode.sourceNoEvidence')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAttachOpen(true)}
                      className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                      data-testid="episode-source-evidence-request"
                    >
                      {t('media.episode.attachSource')}
                    </button>
                  </div>
                )}
                {/*
                 * BUG-1187：主源卡片与副源组卡片之间**零插入**。
                 * 旧的 relation 文字行（「不同内容」/「同一内容 N 个来源」）与
                 * expand-all 独立按钮行都插在两卡片之间，把一组来源从中间劈开 ——
                 * 用户明确「标题根本不需要、卡片之间不要突兀地插入内容」。
                 * 关系判定不再渲染为标题；批量操作已上移至区块标题行（见上）。
                 * 副源组卡片直接跟随主源卡片，视觉连续。
                 */}
                {sourceGroups.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    {sourceGroups.map((g) => {
                      const open = expandedSourceGroups.has(g.key)
                      /* BUG-1164：组头指纹与组内来源行必须读**同一个** `fingerprintText` 真源。
                       * 旧实现 `g.hash ? 指纹 : 'hash 未计算'` 对「无字节」的组也写
                       * 「hash 未计算」，而组内行按 `fingerprintText` 正确写
                       * 「未下载 · 无字节」—— 同一来源两句话打架，正是用户截图所报。
                       * 组的字节态取第一条成员（同 hash/path 聚组，字节态一致）。 */
                      const groupLabel = fingerprintText(
                        g.hash
                          ? { contentHash: g.hash, ...g.items[0] }
                          : g.items[0] ?? {},
                        t,
                      )
                      return (
                        <div
                          key={g.key}
                          className="flex flex-col rounded border border-border-subtle/60"
                          data-testid="episode-source-group"
                          data-hash={g.hash ?? ''}
                          data-group-by={g.hash ? 'hash' : g.key.startsWith('path:') ? 'path' : 'item'}
                          data-open={open ? '1' : '0'}
                        >
                          <div
                            className="flex min-w-0 cursor-pointer items-center gap-x-2 px-2 py-1 text-[10px] text-muted"
                            data-testid="episode-source-group-head"
                            onClick={(e) => {
                              // BUG-1183：用户点的是「卡片」，不是那 15px 指纹文字。
                              // 组头整行（含来源数）都切换本组；文字按钮自带 onClick，
                              // 这里跳过 button/a 保证只切一次、动作控件不误触发。
                              if ((e.target as HTMLElement).closest('button,a')) return
                              toggleSourceGroup(g.key)
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => toggleSourceGroup(g.key)}
                              aria-expanded={open}
                              className="min-w-0 flex-1 truncate text-left font-mono hover:text-fg-mid"
                              title={groupLabel}
                              data-testid="episode-source-group-toggle"
                            >
                              {groupLabel}
                            </button>
                            <span className="shrink-0">
                              {t('media.source.groupCount', { n: g.items.length })}
                            </span>
                          </div>
                          {/* BUG-1082/1083 复报修正（用户选 C）：收起态也必须「明确两个来源」。
                              组头常驻每条来源的标识 + 跳转 TG / 浏览器查看，组内只折路径与管理动作。
                              data-item-id 逐条保留，操作不会因同源折叠而丢失。
                              ★ 2026-11-25 用户裁定（规格 D2=B）：该块**只在收起态渲染**。
                              展开后若仍常驻，同一来源的跳转/查看按钮会出现两次（quick 行 +
                              展开项动作行），且收起态内容没有真正隐藏 —— 违反「按钮唯一性」。 */}
                          {!open ? (
                          <div
                            className="flex flex-wrap cursor-pointer items-center gap-1 border-t border-border-subtle/50 px-2 py-1"
                            data-testid="episode-source-group-quick"
                            data-count={g.items.length}
                            data-open="0"
                            onClick={(e) => {
                              // BUG-1183：收起态卡片的可见本体就是这条 quick 行，
                              // 空白处点击必须展开；内部动作按钮/链接保持各自语义。
                              if ((e.target as HTMLElement).closest('button,a')) return
                              toggleSourceGroup(g.key)
                            }}
                          >
                            {g.items.map((s) => {
                              const qTgUrl = sourceMessageUrl(s.source, s.ref)
                              const qTgAt = parseSourceRef(s.ref, s.source)
                              return (
                                <span
                                  key={s.itemId}
                                  className="inline-flex items-center gap-1 rounded border border-border-subtle/60 px-1.5 py-0.5"
                                  data-testid="episode-source-group-quick-source"
                                  data-item-id={s.itemId}
                                >
                                  <span
                                    className="max-w-[110px] shrink-0 truncate text-[10px] text-muted"
                                    title={originLabelOf(s)}
                                  >
                                    {originLabelOf(s)}
                                  </span>
                                  {qTgAt && props.onViewInTg ? (
                                    <button
                                      type="button"
                                      onClick={() => props.onViewInTg?.(qTgAt)}
                                      className="rounded border border-border-subtle/70 px-1 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                                      title={t('media.viewInTg')}
                                      data-testid="episode-source-group-quick-jump-tg"
                                    >
                                      {t('media.viewInTg')}
                                    </button>
                                  ) : null}
                                  {qTgUrl ? (
                                    <a
                                      href={qTgUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="rounded border border-border-subtle/70 px-1 py-0.5 text-[10px] text-muted hover:bg-surface-2"
                                      title={qTgUrl}
                                      data-testid="episode-source-group-quick-view"
                                    >
                                      {t('media.episode.openInBrowser')}
                                    </a>
                                  ) : null}
                                </span>
                              )
                            })}
                          </div>
                          ) : null}
                          <ul
                            className={open ? 'flex flex-col gap-1 p-1' : 'hidden'}
                            data-testid="episode-source-group-items"
                          >
                            {g.items.map((s) => {
                              const sTgUrl = sourceMessageUrl(s.source, s.ref)
                              const sTgAt = parseSourceRef(s.ref, s.source)
                              // BUG-1110：组内随组展开，不再有逐条第二层（open 来自本组的组级开关）。
                              const q = formatPrefix(s.itemId) + sourceQualityText(s)
                              return (
                                <li
                                  key={s.itemId}
                                  className="flex flex-col gap-1 rounded border border-border-subtle/70 px-2 py-1"
                                  data-item-id={s.itemId}
                                  data-open={open ? '1' : '0'}
                                >
                                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                                    {/* WM14 / BUG-1279：备用源同一徽标位 1:1 替换，主备同口径。 */}
                                    <FunctionMarkBadge
                                      itemId={s.itemId}
                                      verdictBadge={watermarkVerdictBadge(
                                        s.watermarkVerdict,
                                        altSourceTestId(SRC_TID.verdict),
                                        t,
                                      )}
                                      testId={altSourceTestId(SRC_TID.verdict)}
                                    />
                                    {/* R1（用户 2026-11-25「内容重复显示」）：组头已渲染该组指纹，
                                        组内行再渲染同一 hash 就是同一内容一屏两行。组内不再重复指纹，
                                        来源坐标承担 flex-1 占位（信息不丢、布局不散）。 */}
                                    {q ? (
                                      <span
                                        className="shrink-0 text-[10px] text-muted"
                                        title={q}
                                        data-testid={altSourceTestId(SRC_TID.quality)}
                                      >
                                        {q}
                                      </span>
                                    ) : null}
                                    {/* D1=C：不再渲染「推荐」标记，系统不替用户判优。 */}
                                    {/* 坐标常显（与主版本同口径，BUG-265）：备用源尤其需要 ——
                                        「这条是从哪来的」正是决定切不切主的依据。 */}
                                    <span
                                      className="min-w-0 flex-1 truncate text-[10px] text-muted"
                                      title={originLabelOf(s)}
                                      data-testid={altSourceTestId(SRC_TID.origin)}
                                    >
                                      {originLabelOf(s)}
                                    </span>
                                    <span className="ml-auto flex shrink-0 items-center gap-1">
                                      {props.onPreviewSource ? (
                                        <button
                                          type="button"
                                          onClick={() => props.onPreviewSource?.(s.itemId)}
                                          className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                                          data-testid="episode-source-preview-alt"
                                        >
                                          {t('media.episode.previewSource')}
                                        </button>
                                      ) : null}
                                    </span>
                                  </div>
                                  {open ? (
                                    <div className="flex items-center gap-2 text-[10px] text-muted">
                                      <span
                                        className="min-w-0 flex-1 truncate font-mono"
                                        title={s.filePath || t('media.source.pathUnknown')}
                                        data-testid={altSourceTestId(SRC_TID.path)}
                                      >
                                        {s.filePath || t('media.source.pathUnknown')}
                                      </span>
                                      <span className="shrink-0 truncate" data-testid={altSourceTestId(SRC_TID.originDetail)}>
                                        {sourceOriginText(s, t)}
                                      </span>
                                    </div>
                                  ) : null}
                                  {/* 第三行 = 管理动作 + 跳转动作（同一行，按功能从「变更」到「查看」排列）。
                                      BUG-675（用户 2026-11-02：「第三栏所有功能都在展开中，这是强制要求的」）：
                                      整行**必须在展开态才渲染**。原实现只给两颗跳转钮加了 `open &&`，
                                      「切为主版本 / 移除」无条件常驻 ⇒ 折叠态下备用源仍挂着 4 颗按钮，
                                      与主版本行的「折叠只留 L1 信息 + 预览/展开」变成同一个界面里的两套规矩。
                                      BUG-664 C4 的原话就是「备用源行同一规则」，别再按按钮逐个加条件。 */}
                                  {open ? (
                                    <div
                                      className="flex flex-wrap items-center gap-1"
                                      data-testid="episode-source-alt-actions"
                                    >
                                      {/* BUG-1264：备用源同主版本——功能标记恢复；TG 修正归属仍只在 TG 域。 */}
                                      <SourceFunctionMarks
                                        itemId={s.itemId}
                                        verdict={s.watermarkVerdict}
                                        alt
                                        onChanged={onChanged}
                                        onError={onError}
                                      />
                                      <button
                                        type="button"
                                        onClick={() => switchSource(cur, s.itemId)}
                                        className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                                        data-testid="episode-source-switch"
                                      >
                                        {t('media.episode.switchPrimary')}
                                      </button>
                                      {/* BUG-771 替换：源级「移到指定集」。多源剧集里挂错集的备用源
                                          （如 EP7 的次源其实是 EP3 的内容）一步归位，不再绕「拆出→合并→改号」。 */}
                                      <button
                                        type="button"
                                        onClick={() => openMove([s.itemId])}
                                        className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                                        title={t('media.series.moveSlotHint')}
                                        data-testid="episode-source-move"
                                      >
                                        {t('media.episode.moveToSlot')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => detachSource(cur.id, s.itemId)}
                                        className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-destructive hover:bg-destructive/10"
                                        data-testid="episode-source-detach"
                                      >
                                        {t('media.episode.detachSource')}
                                      </button>
                                      {sTgAt && props.onViewInTg ? (
                                        <button
                                          type="button"
                                          onClick={() => props.onViewInTg?.(sTgAt)}
                                          className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                                          title={t('media.viewInTg')}
                                          data-testid={altSourceTestId(SRC_TID.jumpTg)}
                                        >
                                          {t('media.viewInTg')}
                                        </button>
                                      ) : null}
                                      {sTgUrl ? (
                                        <a
                                          href={sTgUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2"
                                          title={sTgUrl}
                                          data-testid={altSourceTestId(SRC_TID.viewTg)}
                                        >
                                          {t('media.episode.openInBrowser')}
                                        </a>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      )
                    })}
                  </div>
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
                              onClick={() => attachSource(cur, it)}
                              className="shrink-0 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                              data-testid="episode-source-attach-pick"
                              data-item-id={it.id}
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

              {compare ? (
                <SourceCompareDialog
                  main={{
                    title: compare.ep.title || `#${compare.ep.itemId}`,
                    width: compare.ep.width,
                    height: compare.ep.height,
                    size: compare.ep.size,
                    duration: compare.ep.duration,
                    bitrateKbps: compare.ep.bitrateKbps,
                    hasWatermark: compare.ep.hasWatermark,
                    watermarkVerdict: compare.ep.watermarkVerdict,
                    contentHash: compare.ep.contentHash,
                  }}
                  candidate={{
                    title: compare.candidate.title || `#${compare.candidate.id}`,
                    width: compare.candidate.width,
                    height: compare.candidate.height,
                    size: compare.candidate.size,
                    duration: compare.candidate.duration,
                    hasWatermark: compare.candidate.hasWatermark,
                    watermarkVerdict: compare.candidate.watermarkVerdict,
                    contentHash: compare.candidate.contentHash,
                  }}
                  onUseCandidateAsMain={confirmUseCandidateAsMain}
                  onKeepBoth={confirmKeepBoth}
                  onCancel={() => setCompare(null)}
                />
              ) : null}

              {/* BUG-350：上移/下移/移除与「操作」组（挂图/前往条目/重缓存）已并入
                  主区动作条（episode-primary-zone）—— 此前管理动作散布右栏三处，
                  与展示块交错平铺 8 段。 */}

              {/* BUG-640（用户 2026-10-31：「底部那条屎说明禁止出现」）：
                  「合并自《…》· 原 E3」这条溯源行**整块删除**。
                  它挂在来源区块尾部，解释的是「这一集从哪部剧并过来」——
                  与来源（字节从哪来）是两件事，混在一起让来源块的最后一行变成
                  一段与上方无关的散句。溯源信息在选集行（`mergedFrom`）已有出口，
                  同一事实不需要两个位置（BUG-533 同口径）。
                  注意：`originSeriesTitle/originEpisodeNo` 数据不动，只是这里不再渲染。 */}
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

      {/* 剧集级整理向导（BUG-469：视频/图片/文字按资产类型分派目录） */}
      {organizeOpen ? (
        <SeriesOrganizeWizard
          seriesId={detail.id}
          seriesTitle={detail.title}
          onClose={() => setOrganizeOpen(false)}
          onError={onError}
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
        BUG-537：主图选择对话框（补列 + 补端点 + 补入口三件一起落地）。
        BUG-709：候选与受体双双重做 —— 「集」不再是候选（只有图是），
        受体分「剧集封面」与「本集主图」两个独立槽位。
      */}
      {coverPickOpen ? (
        <ImagePickerDialogShell
          /* BUG-1236（用户 2026-12-03）：受体由入口决定，弹窗内不再切换。
             三个入口（剧集封面 / 本集主图 / 生成图面板）都显式传 target，
             再摆一行「剧集封面 / 本集主图」让用户重选 = 冗余，且切了受体
             候选层不重算 ⇒「这个好了那个坏」的死循环。标题直接写明受体。 */
          title={
            pickTarget === 'cover'
              ? `${t('media.series.coverPick')} · ${t('media.series.coverTargetCover')}`
              : `${t('media.series.coverPick')} · ${
                  pickEp
                    ? t('media.series.episodeIndex', { n: pickEp.episodeNo })
                    : t('media.series.coverTargetEpisode')
                }`
          }
          onClose={() => setCoverPickOpen(false)}
          overlayClosable={!coverSaving}
          testId="series-cover-picker"
          footer={
            <>
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                disabled={coverSaving}
                onClick={resetPick}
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
            </>
          }
        >

            {/* BUG-1236（用户 2026-12-03「4 栏冗余 / 3 栏一个按钮占一行」）：
                原来四行各自成段 —— 受体行 / 层行 / 生成按钮独占行 / 搜索框行。
                现在合并为**一行工具条**：层切换 · 生成 · 选帧 · 自动态。
                受体行已删（入口即受体，见上方 title 注释）；搜索框只留在「其他图片」层
                （本剧层最多几集×几张，过滤框没有信息可筛）。 */}
            <div className="mb-2 flex flex-wrap items-center gap-1.5" data-testid="series-cover-toolbar">
              <div className="flex flex-wrap items-center gap-1" data-testid="series-cover-layers">
                {(
                  [
                    ['series', 'media.series.coverLayerSeries'],
                    ['others', 'media.series.coverLayerOthers'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPickLayer(key)}
                    data-testid={`series-cover-layer-${key}`}
                    data-active={pickLayer === key ? '1' : '0'}
                    className={`rounded border px-2 py-1 text-[12px] ${
                      pickLayer === key
                        ? 'border-accent/60 bg-accent/10 text-accent'
                        : 'border-border-subtle text-muted hover:text-fg-mid'
                    }`}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
              <span className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle" aria-hidden />
              {/* BUG-1201：换图器内单集入口 —— 换图加载卡死时用户不必关掉弹窗再去详情找入口。 */}
              {pickLayer === 'series' && pickEp?.kind === 'video' && pickEp.itemId > 0 ? (
                <Button
                  variant={TONE_VARIANT.subtle}
                  size="xs"
                  className="h-7 shrink-0 px-2"
                  disabled={previewBusy}
                  onClick={() => runSpriteGenerate([pickEp.itemId])}
                  title={t('media.previewFrames.openHint')}
                  aria-label={t('media.previewFrames.generateOne')}
                  data-testid="series-cover-generate"
                >
                  <Wand2 className="h-4 w-4" />
                  {previewBusy ? t('media.previewFrames.generating') : t('media.previewFrames.generateOne')}
                </Button>
              ) : null}
              {/* BUG-1215 L2：逐帧选择入口。只有该集视频候选已就绪（雪碧图在盘）才出现。
                  BUG-1300：封面也有 `cover_frame_index` 了，两个受体共用同一入口；
                  点击按 `pickTarget` 分流写 cover / episode，不再摆假按钮。 */}
              {pickLayer === 'series' &&
               pickEp?.kind === 'video' && pickEp.itemId > 0 &&
               pickLoaded[pickEp.itemId] === true ? (
                <Button
                  variant={TONE_VARIANT.subtle}
                  size="xs"
                  className="h-7 shrink-0 px-2"
                  onClick={() => setFramePickItemId(pickEp.itemId)}
                  aria-label={t('media.series.coverPickFrames')}
                  data-testid="series-cover-pick-frame"
                >
                  <Grid3x3 className="h-4 w-4" />
                  {t('media.series.coverPickFrames')}
                </Button>
              ) : null}
              {pickTarget === 'episode' && pickActiveIsAuto ? (
                <span className="text-[11px] text-muted" data-testid="series-cover-target-auto">
                  {t('media.series.coverTargetAuto')}
                </span>
              ) : null}
            </div>

            {/* BUG-959（用户 2026-11-13 裁定）：过滤输入必须用统一模板 `ClearableInput`。
                BUG-1236：只在「其他图片」层出现 —— 该层是跨剧平铺（数百条），过滤才有意义；
                本剧层候选按集归组且数量个位数，摆过滤框属于无信息可筛的冗余。 */}
            {pickLayer === 'others' ? (
              <ClearableInput
                value={imageSeriesFilter}
                onChange={(v) => setImageSeriesFilter(v)}
                onClear={() => setImageSeriesFilter('')}
                placeholder={t('media.series.coverPickFilter', undefined, '按系列 / 归属过滤图片')}
                ariaLabel={t('media.series.coverPickFilter', undefined, '按系列 / 归属过滤图片')}
                testid="episode-image-series-filter"
                containerClassName="mb-2 w-full"
                leftAdornment={<Search className="h-3.5 w-3.5 shrink-0 text-muted" />}
              />
            ) : null}
            {/* BUG-1236：本层只剩当前生效的那一张时，直接说清「换不了是因为没别的图」，
                并指向唯一有别的图的层 —— 用户报「无法更换」的体感多来自这里，
                而不是写库失败（真栈已验证两条路径都真写库）。 */}
            {pickLayer === 'series' && filteredPickCandidates.length <= 1 ? (
              <p className="mb-2 text-[11px] text-muted" data-testid="series-cover-only-active">
                {t('media.series.coverPickOnlyActive')}
              </p>
            ) : null}
            {pickLayer === 'series' ? (
              <div className="flex min-h-[220px] gap-2">
                {/* 左列选集：用户原话「核心是每一集中选整个的主图」⇒ 先选集，再选这一集的图。 */}
                <div
                  className="w-[86px] shrink-0 overflow-auto rounded border border-border-subtle"
                  data-testid="series-cover-episodes"
                >
                  {detail.episodes.map((ep) => {
                    const on = pickEp?.id === ep.id
                    return (
                      <button
                        key={ep.id}
                        type="button"
                        onClick={() => setPickEpisodeId(ep.id)}
                        title={episodeSlotLabel(ep)}
                        data-testid="series-cover-episode"
                        data-episode-id={ep.id}
                        data-slot-label={episodeSlotLabel(ep)}
                        data-active={on ? '1' : '0'}
                        data-custom={episodePosterIsUserSet(ep) ? '1' : '0'}
                        className={`flex w-full items-center justify-between gap-1 px-2 py-1 text-left text-[11px] ${
                          on ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-surface-2'
                        }`}
                      >
                        <span className="truncate" data-testid="series-cover-episode-label">
                          {t('media.series.episodeIndex', { n: ep.episodeNo })}
                        </span>
                        {episodePosterIsUserSet(ep) ? (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                        ) : null}
                      </button>
                    )
                  })}
                </div>
                <div className="min-w-0 flex-1">
                  {filteredPickCandidates.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center gap-1 rounded border border-dashed border-border-subtle p-3 text-center">
                      <p className="text-[12px] text-muted">
                        {t('media.series.coverPickNoEpisodeImage')}
                      </p>
                      <p className="text-[11px] text-muted">
                        {t('media.series.coverPickNoEpisodeImageHint')}
                      </p>
                    </div>
                  ) : (
                    renderPickGrid(filteredPickCandidates)
                  )}
                </div>
              </div>
            ) : pickPoolBusy && !pickPool ? (
              <p className="py-10 text-center text-[12px] text-muted" data-testid="series-cover-loading">
                {t('media.series.coverPickLoading')}
              </p>
            ) : filteredPickCandidates.length === 0 ? (
              <p className="py-10 text-center text-[12px] text-muted" data-testid="series-cover-empty">
                {t('media.series.coverPickEmptyLayer')}
              </p>
            ) : (
              renderPickGrid(filteredPickCandidates.slice(0, pickVisibleCount), {
                hasMore: pickVisibleCount < filteredPickCandidates.length,
                loading: pickPoolBusy,
                onReachEnd: () => setPickVisibleCount((c) => Math.min(c + PICK_RENDER_BATCH, filteredPickCandidates.length)),
              })
            )}

        </ImagePickerDialogShell>
      ) : null}

      {/* BUG-1215 L2：逐帧选择面板。只读雪碧图清单，点某格即把该帧写成本集主图。 */}
      {framePickItemId != null ? (
        <DialogShell
          title={t('media.series.coverPickFrames')}
          onClose={() => setFramePickItemId(null)}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          shellClassName="w-full max-w-2xl"
          closeTestId="frame-pick-dialog-close"
        >
          <div
            className="flex max-h-[80vh] w-full flex-col overflow-hidden rounded-lg border border-border bg-surface p-4"
            data-testid="frame-pick-dialog"
          >
            <p className="mb-3 shrink-0 text-[12px] text-fg-mid" data-testid="frame-pick-hint">
              {t('media.series.coverPickFramesHint')}
            </p>
            {frameMeta ? (
              <div
                className="grid min-h-0 flex-1 grid-cols-8 gap-1 overflow-y-auto"
                data-testid="frame-pick-grid"
                data-count={frameMeta.count}
              >
                {Array.from({ length: frameMeta.count }, (_, i) => {
                  const imgUrl = frameMeta.image.startsWith('/')
                    ? `${daemonBase()}${frameMeta.image}`
                    : frameMeta.image
                  return (
                    <button
                      key={i}
                      type="button"
                      className="w-full overflow-hidden rounded border border-border-subtle hover:border-accent"
                      style={{ aspectRatio: `${frameMeta.tile_w} / ${frameMeta.tile_h}` }}
                      data-testid="frame-pick-cell"
                      data-index={i}
                      title={`${i + 1}/${frameMeta.count}`}
                      onClick={() => {
                        /*
                         * BUG-1300：帧号受体按 `pickTarget` 分流。
                         * 旧守卫 `pickTarget !== 'episode' → return` 把封面目标的
                         * 点击整个吞掉，封面永远写不进帧号（「换了没反应」）。
                         * 两路都带同号帧索引，写完后统一重取详情。
                         */
                        if (framePickItemId == null) return
                        setCoverSaving(true)
                        const write =
                          pickTarget === 'cover'
                            ? patchSeries(detail.id, {
                                coverItemId: framePickItemId,
                                coverFrameIndex: i,
                              })
                            : pickEp
                              ? patchEpisode(pickEp.id, {
                                  posterItemId: framePickItemId,
                                  posterFrameIndex: i,
                                })
                              : Promise.reject(new Error('no episode target'))
                        void write
                          .then(() => {
                            setFramePickItemId(null)
                            setCoverPickOpen(false)
                            onChanged()
                          })
                          .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
                          .finally(() => setCoverSaving(false))
                      }}
                    >
                      <span
                        className="block h-full w-full"
                        style={spriteTileBackground(imgUrl, frameMeta.cols, i)}
                      />
                    </button>
                  )
                })}
              </div>
            ) : (
              <p className="text-[12px] text-muted" data-testid="frame-pick-empty">
                {t('media.series.coverPickFramesEmpty')}
              </p>
            )}
          </div>
        </DialogShell>
      ) : null}

      {/* BUG-1201：显式生成 / 浏览面板。非播放会话；DialogShell 点框外不关（BUG-560）。 */}
      {previewOpen ? (
        <DialogShell
          title={t('media.previewFrames.title')}
          onClose={() => { cancelSpriteGenerate(); setPreviewOpen(false) }}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          shellClassName="w-full max-w-2xl"
          closeTestId="preview-frames-dialog-close"
        >
          <div
            className="w-full max-h-[80vh] overflow-hidden rounded-lg border border-border bg-surface p-4"
            data-testid="preview-frames-dialog"
          >
            <p className="mb-3 text-[12px] text-fg-mid" data-testid="preview-frames-hint">
              {t('media.previewFrames.hint')}
            </p>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {/* BUG-1302 M5：后台生成是默认入口；旧前台按钮保留给小批量即时回填。 */}
              <Button
                variant={TONE_VARIANT.primary}
                size="sm"
                disabled={previewBusy || previewLoading || previewVideos.length === 0}
                onClick={() => void runPreviewBackground(previewVideos.map((ep) => ep.itemId))}
                data-testid="preview-frames-generate-background"
              >
                {t('media.previewFrames.generateBackground', { n: previewVideos.length })}
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                disabled={previewBusy || previewLoading || previewVideos.length === 0}
                onClick={() => void runSpriteGenerate(previewVideos.map((ep) => ep.itemId))}
                data-testid="preview-frames-generate"
              >
                {previewBusy
                  ? t('media.previewFrames.generating')
                  : t('media.previewFrames.generateAll', { n: previewVideos.length })}
              </Button>
              {previewFailedIds.length > 0 ? (
                <Button
                  variant={TONE_VARIANT.secondary}
                  size="sm"
                  disabled={previewBusy || previewLoading}
                  onClick={() => void runSpriteGenerate(previewFailedIds)}
                  data-testid="preview-frames-retry"
                >
                  {t('media.previewFrames.retryFailed')}
                </Button>
              ) : null}
              <span
                className="text-[11px] text-muted"
                data-testid="preview-frames-progress"
                data-done={previewDoneCount}
                data-total={previewVideos.length}
                data-loading={previewLoading ? '1' : '0'}
              >
                {t('media.previewFrames.progress', {
                  done: previewDoneCount,
                  total: previewVideos.length,
                })}
              </span>
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                disabled={previewBusy || previewUsableItems.length === 0}
                onClick={() => {
                  setPreviewOpen(false)
                  openPicker('cover', previewUsableItems[0]?.id ?? cur?.id)
                }}
                data-testid="preview-frames-open-picker"
              >
                {t('media.previewFrames.openPicker')}
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                onClick={() => { cancelSpriteGenerate(); setPreviewOpen(false) }}
                data-testid="preview-frames-close"
              >
                {previewBusy
                  ? t('media.previewFrames.cancel')
                  : t('media.previewFrames.close')}
              </Button>
            </div>
            {previewJobNotice ? (
              <p
                className="mb-2 rounded bg-surface-2/50 px-2 py-1 text-[11px] text-muted"
                data-testid="preview-frames-job-notice"
              >
                {previewJobNotice}
              </p>
            ) : null}
            {previewVideos.length === 0 ? (
              <p className="py-6 text-center text-[12px] text-muted" data-testid="preview-frames-empty">
                {t('media.previewFrames.empty')}
              </p>
            ) : (
              <div className="max-h-[52vh] overflow-y-auto rounded border border-border-subtle">
                {previewVideos.map((ep) => {
                  const result = previewResults[ep.itemId]
                  const status = result?.status ?? 'missing'
                  const readyIndex = previewUsableItems.findIndex((e) => e.itemId === ep.itemId)
                  return (
                    <div
                      key={ep.id}
                      className="flex items-center gap-3 border-b border-border-subtle/40 px-2 py-2 last:border-b-0"
                      data-testid="preview-frames-row"
                      data-item-id={ep.itemId}
                      data-status={status}
                      data-sprite-ready={result?.hasSprite || status === 'ready' ? '1' : '0'}
                      data-poster-ready={result?.poster ? '1' : '0'}
                    >
                      <span className="w-20 shrink-0 text-[12px] text-fg-mid">
                        {t('media.series.episodeIndex', { n: ep.episodeNo })}
                      </span>
                      {/* BUG-1206：图存在就显示。status 只说明生成过程，不决定已存图可见性。 */}
                      {result?.hasSprite || status === 'ready' ? (
                        <button
                          type="button"
                          onClick={() => openPreviewLightbox(readyIndex)}
                          /* M14（用户 2026-12-02 再报「图片浏览大小不一致」）：
                             固定显示槽 —— 外框恒 `h-24 w-24`（96×96），内图 `object-contain`。
                             旧实现两类图各写各的尺寸（雪碧图 `h-24`、浏览图 `h-10`），
                             同排一高一矮 96 vs 40，用户读作「大小不一致」。
                             槽恒定 ⇒ 无论源是横屏/竖屏、整张雪碧图/单张浏览图，
                             外框一样大，内图按比例缩放居中，不拉伸不裁切。 */
                          className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle bg-surface-2/40 p-0.5 transition-colors hover:border-accent/60"
                          data-testid="preview-frames-jpg"
                          aria-label={t('media.series.episodeIndex', { n: ep.episodeNo })}
                        >
                          <img
                            src={mediaItemSpriteJpgUrl(ep.itemId)}
                            alt=""
                            /* BUG-1215 L1：雪碧图缩略图原先 `h-10`（实测 77×46 px 装 1600×900
                               原图）⇒ 用户「雪碧图无法显示」= 看不清，不是取不到。放到 96px 槽，
                               点开仍走 Lightbox 看整张原图。 */
                            className="h-full w-full object-contain"
                            onError={() =>
                              setPreviewBrokenImages((s) => ({ ...s, [ep.itemId]: true }))
                            }
                            onLoad={() =>
                              setPreviewBrokenImages((s) => {
                                if (!s[ep.itemId]) return s
                                const next = { ...s }
                                delete next[ep.itemId]
                                return next
                              })
                            }
                          />
                        </button>
                      ) : null}
                      {result?.poster ? (
                        /* BUG-1212 / M9：与同排雪碧图对称 —— 浏览图也必须能点开放大。
                           data-uri 直作 Lightbox src，不混进雪碧图翻页组。
                           M14：外框与雪碧图同一固定槽（`h-24 w-24`），不再用 `h-10`。 */
                        <button
                          type="button"
                          onClick={() => openPosterLightbox(ep.itemId, result.poster!, ep.episodeNo)}
                          className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle bg-surface-2/40 p-0.5 transition-colors hover:border-accent/60"
                          title={t('media.previewFrames.poster')}
                          aria-label={t('media.previewFrames.poster')}
                          data-testid="preview-frames-poster-open"
                        >
                          <img
                            src={result.poster}
                            alt={t('media.previewFrames.poster')}
                            className="h-full w-full object-contain"
                            data-testid="preview-frames-poster"
                          />
                        </button>
                      ) : null}
                      {status === 'ready' && previewBrokenImages[ep.itemId] ? (
                        <span className="text-[11px] text-destructive" data-testid="preview-frames-no-image">
                          {t('media.previewFrames.noImage')}
                        </span>
                      ) : null}
                      <span className="shrink-0 text-[11px] text-muted" data-testid="preview-frames-status">
                        {t(PREVIEW_STATUS_KEYS[status])}
                      </span>
                      {/* BUG-1242：状态词已表达的原因不再复述（「未生成 未生成浏览图」）。 */}
                      {result?.reason && !REDUNDANT_REASON_KEYS.has(classifySpriteReason(result.reason)) ? (
                        <span
                          className="min-w-0 flex-1 truncate text-[11px] text-muted"
                          title={describeSpriteReason(result.reason, t)}
                          data-testid="preview-frames-reason"
                        >
                          {describeSpriteReason(result.reason, t)}
                        </span>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </DialogShell>
      ) : null}

      {sourcePick ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          data-testid="episode-source-picker"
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

      {/* BUG-497：多来源时的**单条确认选择**。列出主版本 + 各备用源，
          点选后只用于浏览（browseSourceItem），不调用任何写主版本的动作，
          也不改写 detail / cur.sources。 */}
      {browsePickOpen && cur ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          data-testid="episode-source-browse-picker"
        >
          <div
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-3 text-sm font-medium text-fg-strong">
              {t('media.episode.pickSourceTitle', undefined, '选择要浏览的来源')}
            </p>
            <div className="flex flex-col gap-1">
              {[
                { itemId: cur.itemId, label: t('media.episode.sourcePrimary'), hash: fingerprintText(cur, t) },
                ...altSources.map((s) => ({
                  itemId: s.itemId,
                  label: originLabelOf(s),
                  hash: fingerprintText(s, t),
                })),
              ].map((c) => (
                <button
                  key={c.itemId}
                  type="button"
                  data-testid="episode-source-browse-option"
                  data-item-id={c.itemId}
                  className="flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[12px] hover:bg-surface-2"
                  onClick={() => {
                    setBrowsePickOpen(false)
                    browseSourceItem(c.itemId)
                  }}
                >
                  <span className="min-w-0 truncate font-mono text-fg-mid">{c.hash}</span>
                  <span className="shrink-0 text-[10px] text-muted">{c.label}</span>
                </button>
              ))}
            </div>
            <div className="mt-3 flex justify-end">
              <Button variant={TONE_VARIANT.secondary} size="sm" onClick={() => setBrowsePickOpen(false)}>
                {t('media.cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* BUG-704：**整理**对话框 —— 先预览（dry-run），看到「会改什么」再应用。
          用户 2026-11-02：「管理的基础需求就是文件归类、管理」。整理会改用户数据，
          所以刻意分成两次请求：打开时只算计划，点「应用整理」才真写。
          路径异常**只列出**、不在这里搬文件（搬字节是独立一步，BUG-421 教训）。 */}
      {normalizeOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          data-testid="series-normalize-dialog"
        >
          <div
            className="flex max-h-[80vh] w-full max-w-md flex-col rounded-lg border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-1 text-sm font-medium text-fg-strong">
              {t('media.series.normalizeTitle')}
            </p>
            <p className="mb-3 text-[11px] text-muted">{t('media.series.normalizeHint')}</p>
            <div className="mb-3 min-h-0 flex-1 overflow-y-auto text-[12px]">
              {normalizing && !normalizePlan ? (
                <p className="text-muted" data-testid="series-normalize-loading">
                  {t('media.series.normalizePreview')}
                </p>
              ) : normalizeError ? (
                <p className="text-danger" data-testid="series-normalize-error">
                  {describeUiError(normalizeError, t)}
                </p>
              ) : normalizePlan &&
                normalizePlan.titles.length === 0 &&
                normalizePlan.renumber.length === 0 &&
                normalizePlan.paths.length === 0 ? (
                <p className="text-muted" data-testid="series-normalize-empty">
                  {t('media.series.normalizeEmpty')}
                </p>
              ) : normalizePlan ? (
                <div className="flex flex-col gap-2.5" data-testid="series-normalize-plan">
                  {/* BUG-729：这里原先有「归并 N 集」一节。整节删除 —— 归并能力已不存在，
                      留着任何一句「并回第 N 集」都是在 UI 上继续承诺一个被判定为错误的操作。 */}
                  {/* BUG-747：集号重排（顺序被弄乱时按内容集号改回槽位）。放在标题之前：
                      标题是按重排后的集号生成的，顺序换了标题也会跟着换。 */}
                  {normalizePlan.renumber.length > 0 && (
                    <section
                      data-testid="series-normalize-renumber"
                      data-count={normalizePlan.renumber.length}
                    >
                      <p className="mb-1 font-medium text-fg-strong">
                        {t('media.series.normalizeRenumber', { n: normalizePlan.renumber.length })}
                      </p>
                      {normalizePlan.renumber.map((x) => (
                        <p
                          key={`r-${x.episodeId}`}
                          className="text-muted"
                          data-testid="series-normalize-renumber-row"
                        >
                          {t('media.series.normalizeRenumberRow', {
                            before: x.before,
                            after: x.after,
                          })}
                        </p>
                      ))}
                    </section>
                  )}
                  {normalizePlan.titles.length > 0 && (
                    <section
                      data-testid="series-normalize-titles"
                      data-count={normalizePlan.titles.length}
                    >
                      <p className="mb-1 font-medium text-fg-strong">
                        {t('media.series.normalizeTitles', { n: normalizePlan.titles.length })}
                      </p>
                      {normalizePlan.titles.map((x) => (
                        <p
                          key={`t-${x.episodeNo}-${x.after}`}
                          className="truncate text-muted"
                          data-testid="series-normalize-title-row"
                          title={t('media.series.normalizeTitleRow', {
                            no: x.episodeNo,
                            before: x.before,
                            after: x.after,
                          })}
                        >
                          {t('media.series.normalizeTitleRow', {
                            no: x.episodeNo,
                            before: x.before,
                            after: x.after,
                          })}
                        </p>
                      ))}
                    </section>
                  )}
                  {normalizePlan.paths.length > 0 && (
                    <section
                      data-testid="series-normalize-paths"
                      data-count={normalizePlan.paths.length}
                    >
                      <p className="mb-1 font-medium text-fg-strong">
                        {t('media.series.normalizePaths', { n: normalizePlan.paths.length })}
                      </p>
                      {normalizePlan.paths.map((x) => (
                        <p
                          key={`p-${x.episodeNo}-${x.status}`}
                          className="text-muted"
                          data-testid="series-normalize-path-row"
                          data-status={x.status}
                        >
                          {x.status === 'missing'
                            ? t('media.series.normalizePathMissing', { no: x.episodeNo })
                            : t('media.series.normalizePathAbsolute', { no: x.episodeNo })}
                        </p>
                      ))}
                    </section>
                  )}
                </div>
              ) : null}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="ghost"
                size="xs"
                className="h-8 px-3"
                onClick={() => setNormalizeOpen(false)}
                disabled={normalizing}
                data-testid="series-normalize-close"
              >
                {t('media.series.normalizeClose')}
              </Button>
              <Button
                size="xs"
                className="h-8 px-3"
                onClick={applyNormalize}
                disabled={
                  normalizing ||
                  !normalizePlan ||
                  (normalizePlan.merged.length === 0 && normalizePlan.titles.length === 0)
                }
                data-testid="series-normalize-apply"
              >
                {t('media.series.normalizeApply')}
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
            {/* 拆分只有一种目的地：**新建剧集**。要放进已有剧集的某一集 ⇒ 用「移到指定集」
                （移动动作，不重编号、不后移；见 moveOpen 对话框）。 */}
            <div className="mb-3 flex flex-col gap-2 rounded border border-border-subtle/70 p-2">
              <input
                type="text"
                value={splitTitle}
                onChange={(e) => setSplitTitle(e.target.value)}
                disabled={splitting}
                placeholder={t('media.series.splitTitlePlaceholder')}
                className="w-full rounded border border-border bg-surface-2 px-2 py-1.5 text-[12px] text-fg-strong"
                data-testid="series-split-title"
              />
            </div>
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

      {/* BUG-771 替换：「移到指定集」—— 单源（备用来源行）与批量（多选态）共用。
          落位规则只有一条（用户 2026-11-04 裁定，写死）：指定第 X 集就落第 X 集，
          **不做 +1 / +i 累加、不做原有集后移**；该集已有内容 ⇒ 并入其备用来源。
          跨剧移动对源剧记摘除墓碑（后端 BUG-126），自动路径不再编回。 */}
      {moveOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          data-testid="series-move-dialog"
        >
          <div
            className="flex w-full max-w-sm flex-col rounded-lg border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-1 text-sm font-medium text-fg-strong">
              {t('media.series.moveSlotTitle')}
            </p>
            <p className="mb-3 text-[11px] text-muted" data-testid="series-move-hint">
              {t('media.series.moveSlotHint')}
            </p>
            <div className="mb-2 flex items-center gap-2">
              <span className="shrink-0 text-[11px] text-muted">
                {t('media.series.moveSlotTargetSeries')}
              </span>
              <NativeSelect
                value={moveTargetSeriesId === '' ? null : String(moveTargetSeriesId)}
                onChange={(v) => setMoveTargetSeriesId(v === '' ? '' : Number(v))}
                options={moveSelectOptions}
                disabled={moving}
                filterable
                testId="series-move-target-series"
                className="min-w-0 flex-1"
                triggerClassName="border-border bg-surface-2"
              />
            </div>
            <div className="mb-3 flex items-center gap-2">
              <span className="shrink-0 text-[11px] text-muted">
                {t('media.series.moveSlotSeason')}
              </span>
              {/* BUG-955：季号/集号必须走统一 Input 模板（BUG-634 同判例——裸
                  type=number 的原生 spinner 会挤进框内，手写边框与模板割裂）。
                  宽度 `w-16` 是布局类，模板允许；spinner 抑制由模板统一负责。 */}
              <Input
                type="number"
                min={1}
                value={moveTargetSeason}
                disabled={moving}
                onChange={(e) => setMoveTargetSeason(Math.max(1, Number(e.target.value) || 1))}
                className="w-16"
                data-testid="series-move-target-season"
              />
              <span className="shrink-0 text-[11px] text-muted">
                {t('media.series.moveSlotEpisode')}
              </span>
              <Input
                type="number"
                min={1}
                value={moveTargetEpisodeNo}
                disabled={moving}
                onChange={(e) => setMoveTargetEpisodeNo(Math.max(1, Number(e.target.value) || 1))}
                className="w-16"
                data-testid="series-move-target-episode"
              />
            </div>
            {/* BUG-771 切片 D：确认态落位预览。占用结论只从目标剧**真实分集表**得出；
                读不到就明说「以引擎判定为准」，不把未读到画成「槽位为空」。
                集号原样取 moveTargetEpisodeNo，绝不 +1 / +i —— 指定第 X 集就落第 X 集。 */}
            <div
              className="mb-3 rounded border border-border bg-surface-2 px-2 py-2"
              data-testid="series-move-preview"
            >
              <p
                className="mb-1 text-[13px] font-medium text-fg-strong"
                data-testid="series-move-preview-title"
              >
                {t('media.series.moveSlotPreviewTitle')}
              </p>
              <p className="text-[12px] text-fg" data-testid="series-move-preview-slot">
                {t('media.series.moveSlotPreviewSlot', {
                  series: moveTargetTitle,
                  season: moveTargetSeason,
                  episode: moveTargetEpisodeNo,
                })}
              </p>
              {moveTargetEpisodes === null ? (
                <p
                  className="mt-1 text-[12px] text-muted"
                  data-testid="series-move-preview-unknown"
                >
                  {moveTargetLoading
                    ? t('media.series.moveSlotPreviewLoading')
                    : t('media.series.moveSlotPreviewUnknown')}
                </p>
              ) : (
                <p
                  className="mt-1 text-[12px] text-fg"
                  data-testid="series-move-preview-landing"
                >
                  {moveOccupant
                    ? t('media.series.moveSlotPreviewTaken', {
                        n: moveItemIds.length,
                        title: moveOccupant.title || String(moveOccupant.episodeNo),
                      })
                    : moveItemIds.length > 1
                      ? t('media.series.moveSlotPreviewFree', { n: moveItemIds.length - 1 })
                      : t('media.series.moveSlotPreviewFreeOne')}
                </p>
              )}
              <p className="mt-1 text-[12px] text-muted" data-testid="series-move-preview-rule">
                {t('media.series.moveSlotPreviewNoShift')}
              </p>
              {/* BUG-1358：旧的「共 N 个来源」只给计数，用户点一个视频却看到整集变化，
                  无法核对移动的到底是哪条、备用继任与挂图随迁是不是「整集迁移」。
                  这里逐条列出可核对来源，并把主源移动的两项连带后果写在确认之前。 */}
              <div
                className="mt-2 rounded border border-border-subtle/70 bg-surface-1 p-2"
                data-testid="series-move-source-list"
              >
                <p className="text-[12px] text-fg" data-testid="series-move-scope">
                  {moveScope === 'single'
                    ? t('media.series.moveSlotScopeSingle')
                    : t('media.series.moveSlotScopeBatch', { n: moveItemIds.length })}
                </p>
                <ul className="mt-1 space-y-0.5">
                  {moveSourceLabels.map((s) => (
                    <li
                      key={s.id}
                      className="text-[12px] text-fg"
                      data-testid="series-move-source-item"
                    >
                      {t('media.series.moveSlotSourceLine', { source: s.label })}
                    </li>
                  ))}
                </ul>
                {moveScope === 'single' && cur && moveItemIds.includes(cur.itemId) ? (
                  <>
                    {altSources.length > 0 ? (
                      <p
                        className="mt-1 text-[12px] text-muted"
                        data-testid="series-move-succession-hint"
                      >
                        {t('media.series.moveSlotSuccessionHint')}
                      </p>
                    ) : null}
                    {(cur.images ?? []).length > 0 ? (
                      <p
                        className="mt-1 text-[12px] text-muted"
                        data-testid="series-move-image-hint"
                      >
                        {t('media.series.moveSlotImageHint')}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted" data-testid="series-move-count">
                {t('media.series.moveSlotCount', { n: moveItemIds.length })}
              </span>
              <div className="flex gap-2">
                <Button
                  variant={TONE_VARIANT.secondary}
                  size="sm"
                  disabled={moving}
                  onClick={() => setMoveOpen(false)}
                >
                  {t('media.cancel')}
                </Button>
                <Button
                  variant={TONE_VARIANT.primary}
                  size="sm"
                  disabled={moving || moveItemIds.length === 0}
                  onClick={submitMove}
                  data-testid="series-move-confirm"
                >
                  {moving ? t('media.series.moveSlotMoving') : t('media.series.moveSlotConfirm')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* BUG-1087：摘除确认 —— 明确「只摘关联」与「删本地字节」两种后果，默认安全档。
          取消与确认都显式存在；确认期间按钮 disabled，API 挂起不再表现为「卡住无反应」。 */}
      {detachAsk ? (
        <DialogShell
          title={t('media.episode.detachConfirmTitle')}
          onClose={() => { if (!detaching) setDetachAsk(null) }}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          shellClassName="w-full max-w-sm"
          closeTestId="episode-detach-dialog-close"
        >
          <div
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4"
            data-testid="episode-detach-dialog"
          >
            <p className="mb-3 text-[12px] leading-relaxed text-fg-mid" data-testid="episode-detach-hint">
              {t('media.episode.detachConfirmHint')}
            </p>
            <label
              className="mb-4 flex cursor-pointer items-start gap-2 rounded border border-border-subtle bg-surface-2 px-2.5 py-2 text-[11px] text-fg-mid"
              data-testid="episode-detach-local-row"
            >
              <input
                type="checkbox"
                checked={detachDeleteLocal}
                disabled={detaching}
                onChange={(e) => setDetachDeleteLocal(e.target.checked)}
                data-testid="episode-detach-delete-local"
                className="mt-0.5"
              />
              <span>{t('media.episode.detachDeleteLocal')}</span>
            </label>
            {detachDeleteLocal ? (
              <p className="mb-3 text-[11px] text-destructive" data-testid="episode-detach-local-warning">
                {t('media.episode.detachDeleteLocalWarning')}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                disabled={detaching}
                onClick={() => setDetachAsk(null)}
                data-testid="episode-detach-cancel"
              >
                {t('media.cancel')}
              </Button>
              <Button
                variant={TONE_VARIANT.danger}
                size="sm"
                disabled={detaching}
                onClick={() => void confirmDetach()}
                data-testid="episode-detach-confirm"
              >
                {detaching ? t('media.series.moveSlotMoving') : t('media.episode.detachSource')}
              </Button>
            </div>
          </div>
        </DialogShell>
      ) : null}

      {transcodeTarget ? (
        <DialogShell
          title={t('media.episode.transcodeDialogTitle')}
          onClose={() => setTranscodeTarget(null)}
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
          shellClassName="w-full max-w-sm"
          closeTestId="episode-transcode-dialog-close"
        >
          <div
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4"
            data-testid="episode-transcode-dialog"
          >
            <h2 className="text-base font-semibold text-fg-strong">
              {t('media.episode.transcodeDialogTitle')}
            </h2>

            {/* BUG-982：先说完「这一集是什么」，再谈处理；处理动作在底部，不占这块语义 */}
            <div className="mt-3 space-y-1.5 text-[12px]" data-testid="episode-video-info">
              {videoInfoRows.map((row) =>
                'group' in row ? (
                  <p key={row.group} className="pt-1 text-[11px] font-medium text-muted">
                    {row.group}
                  </p>
                ) : (
                  <div
                    key={row.key}
                    className="flex items-center justify-between gap-3"
                    data-testid={`episode-video-info-${row.key}`}
                  >
                    <span className="shrink-0 text-muted">{row.label}</span>
                    <span className="truncate text-right text-fg-mid" title={row.value}>
                      {row.value}
                    </span>
                  </div>
                ),
              )}
            </div>

            {/*
              BUG-982：「转码」这个词一直是错的 —— 它产出的是**另存的新条目**，原条目
              播放路径不变；真正让这一集能播的是播放时的流层转码（自动）。所以这里
              只说清动作的后果，不承诺「点它就修好」。
            */}
            <p
              className="mt-3 border-t border-border pt-3 text-[11px] leading-relaxed text-muted"
              data-testid="episode-video-info-handling"
            >
              {t('media.episode.transcodeCopyHint')}
            </p>

            <div className="mt-2 flex items-center justify-end gap-2">
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                onClick={() => {
                  directEnqueue(transcodeTarget.itemId)
                  setTranscodeTarget(null)
                }}
                data-testid="episode-transcode-run"
              >
                {t('media.episode.transcodePreset')}
              </Button>
              <Button
                variant={TONE_VARIANT.secondary}
                size="sm"
                onClick={() => {
                  const id = transcodeTarget.itemId
                  void (async () => {
                    const r = await resetMediaStream(id)
                    if (!r.ok) {
                      props.onError?.(
                        t('media.episode.transcodeRebuildFailed', undefined, '重建缓存失败'),
                      )
                    } else {
                      setTranscodeFail((m) => {
                        const next = { ...m }
                        delete next[id]
                        return next
                      })
                    }
                    setTranscodeTarget(null)
                  })()
                }}
                data-testid="episode-transcode-rebuild"
              >
                {t('media.episode.transcodeRebuild')}
              </Button>
            </div>
          </div>
        </DialogShell>
      ) : null}
    </div>
  )
}
