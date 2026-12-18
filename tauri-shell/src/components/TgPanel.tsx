/* BUG-691 重复 testid 裁定表（互斥分支，保留同名；机器核验见 scripts/verify_bug691_dup_testid.py）
 * - bubble-open-system: 气泡展开态主按钮 / 折叠态 downloadedPath 内联链接两分支互斥，同时只渲染一处。
 * - tg-filter-cache-rule-keyword-display: ruleKeyword 有值 / 空（「空 = 不建规则」）三元互斥，同时只渲染一处。
 * - album-cover-count: 相册「多张组封面」/「单张封面」两分支互斥（组内 photo|video 与 audio|file 子分支各自也只出一处）。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  History,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import { Button, TONE_VARIANT } from './ui/button'
import { Lightbox, type LightboxItem } from './media/Lightbox'
import { TgAvatar } from './TgAvatar'
import { TgCredentialPanel, normalizeCredentialSource, type TgCredentialSource } from './tg/TgCredentialPanel'
import { Input, INLINE_CONTROL_GEOMETRY } from './ui/input'
import { HelpDot } from './ui/help-dot'
import { ClearableInput } from './ui/clearable-input'
import { Switch } from './ui/switch'
import { NativeSelect } from './ui/select'
import { useTranslation } from '../i18n'
import { deriveRuleOrder, type RuleOrderState } from '../domains/tg/ruleOrder'
import { selectIngestActions } from '../domains/tg/ingestActionSelection'
import { pickIngestTarget } from '../domains/tg/ingestTarget'
import { ALL_KEY, deriveSavedShortcut, deriveSubscriptionSections } from '../domains/tg/subscriptionGroups'
import { TG_PANEL_PAGE_SIZE, windowRows, nextPageCount } from '../domains/tg/panelCapacity'
import { cn } from '../lib/utils'
import { useEvent } from '../hooks/useEvent'
import { trace } from '../lib/appTrace'
import { getConfig, invalidateConfig, notifyMediaChanged } from '../api/daemon'
import {
  listTgDialogs,
  listTgFolders,
  listTgMonitoredChannels,
  listTgMonitorFilters,
  getCacheTask,
} from '../api/tgReadDedup'
import {
  tgHealth,
  getTgSession,
  addTgMonitoredChannel,
  removeTgMonitoredChannel,
  markTgChannelRead,
  startTgMonitorBackfill,
  cancelTgMonitorBackfill,
  addTgMonitorFilter,
  updateTgMonitorFilter,
  removeTgMonitorFilter,
  markTgFilterRead,
  setTgFilterDone,
  listTgMonitorMessages,
  searchTgMonitorMessages,
  listTgMessages,
  getTgMessage,
  listTgDownloaded,
  tgFileUrl,
  tgLocalFileUrl,
  tgThumbUrl,
  fetchTgLinkPreview,
  enqueueCacheTask,
  cancelCacheTask,
  setTgMonitorIngestTarget,
  setTgMonitorPaused,
  resetTgMonitorStat,
  probeTgHit,
} from '../api/tg'
import type { TgLinkPreview } from '../api/tg'
import type {
  TgMediaProbeResult,
  TgCacheTask,
  TgChannel,
  TgFolder,
  TgMediaItem,
  TgMonitoredChannel,
  TgMonitorFilter,
  TgQueuedTask,
  TgStoredMessage,
  CaptionSeg,
} from '../types'
import { tgSaveConfig } from '../api/tauri'
import {
  getSeries,
  patchSeries,
  useContentTypes,
  contentTypeLabel,
  createSeries,
  findMediaItemsByRefs,
  moveItemToSlot,
  attachEpisodeImages,
} from '../api/media'
import type { MediaSeries, ContentType } from '../api/media'
import { loadSeriesCatalog } from '../lib/seriesCatalog'
// BUG-1147 → BUG-1223：入库终态的缓存失效已上移到 store 常驻 activity 消费者。
import { isTauri, copyToClipboard } from '../lib/env'
import { openPathInSystem } from '../lib/reveal'
import { TgFilterPanel } from './TgFilterPanel'
import { TgWatermarkProbe } from './tg/TgWatermarkProbe'
import type { IngestGroupDesc } from './TgFilterPanel'
/* BUG-1258：链接卡纠错与收集规则面板共用同一份落位/分流纯函数，禁止第二套算法。 */
import {
  planReingestByKind,
  planReingestLandingFromChoice,
} from './TgFilterPanel'
import { cacheKey, invalidateCache } from '../lib/fetchCache'
// BUG-594：与顶部全局搜索框共用同一行工具栏高度 token（单一真源）
import { TOOLBAR_FIELD_HEIGHT } from './TgGlobalSearch'
import { TgOnboarding } from '../domains/tg/TgOnboarding'
// BUG-950：播放序列判定抽到纯函数模块，验收脚本可对同一份实现做反向证伪。
import { createPlaybackSequence, groupAlbums, isPlayable } from '../domains/tg/playbackSequence'
// BUG-1251 ①：唯一更新入口；进入监控频道与手动拉取共用，宿主不再直连 sync API。
import { updateTgDataOnce } from '../domains/tg/tgUpdate'
// BUG-952 / BUG-1051：逐行落位抽到纯函数，徽标与提交共用，验收脚本可做反向证伪。
import {
  parseEpisodeRange,
  collectHintSlots,
  buildLandingRows,
  rebaseLandingRows,
  setLandingRowEpisode,
  swapLandingRows,
  landingRowAnomalies,
  landingOverrides,
  orderBatchSeeds,
} from '../domains/tg/ingestLanding'
import type { LandingRow, LandingSeed, LandingOptions, EpisodeParseRules, AutoNumberingRule, IngestNumberingMode } from '../domains/tg/ingestLanding'
import { resolveAutoRule } from '../domains/tg/ingestLanding'
// BUG-1382：单条 / 整组 / 深链 / 链接卡入口与筛选批量共用单元级 EP 提示派生。
import { withUnitEpisodeHints } from '../domains/tg/ingestEpisodeHint'
import { useStore } from '../store/useStore'
import type { TgMode } from '../nav'
import { resolveTgFeatureReady } from '../store/selectors'
import { useTgSearch } from '../store/tgSearch'
import {
  classifyTgReason,
  describeTgFailure,
  describeUiError,
  logTgReason,
} from '../lib/tgReason'
import { deriveEntryState } from '../lib/entryState'
import type { EntryState } from '../lib/entryState'
// BUG-095：开关/入口的四态由单一 resolver 派生（不在本文件再拼一份 enabled/running）
import { resolveTgSwitch } from '../lib/tgState'
// BUG-457：回溯进度按天切片（复用既有 backfillUntil / oldestMessageDate，不新增端点）
import { backfillDays } from '../lib/tgBackfill'
import { TgThumb } from './tg/TgThumb'
/* §2：卡片外壳 / 缩略图 / meta 次序 / 标签·相册芯片的单一真源（三面共用）。
   §6 禁用结构废除后，气泡不再需要第二套外壳、手写芯片与宫格工具。 */
import {
  TgThumbImage,
  TG_CARD_RADIUS,
  type TgCardView,
} from './tg/TgCard'
import {
  TgCardRow,
  TgCardDetail,
  TgLinkOriginChip,
  TgLinkGroupChip,
} from './tg/TgMediaCard'
import { TgHitDetail, TgHitRow, hitTitleOf, type TgHitView } from './tg/TgHitUnit'
/* §2–§5：尺寸 / 按钮 / 行为的唯一规格，浏览面不得另写一套。 */
import { TG_CARD_SPEC, TgCardActionButton, TgCardOpenInAppButton } from './tg/TgCardSpec'
import { feedItemToCardView, feedAlbumToCardView } from './tg/TgCardViewAdapter'
import {
  fmtSize,
  fmtTime,
  resolveMediaType,
  type MediaType,
} from '../lib/tgmedia'

/**
 * BUG-363：本面板**不得有 <12px 的可读文字**（BUG-327 已进门禁的阈值：正文 ≥13px、
 * 次级 ≥12px）。此前 101 个节点落在 9/10/11px（消息气泡元信息行、相册角标、
 * 搜索命中行等），实机近乎不可读。这里统一抬到 **12px 次级档**，只改字号、
 * 不动布局结构（行高随字号自然增长，不再另调 padding）。
 */

/**
 * unix 秒 → `YYYY-MM-DD`（**UTC**，与 `monitor::parse_date_utc` 同一口径）。
 *
 * 不用 `toLocaleDateString()`：那会按浏览器时区算，回溯边界与服务端的 UTC
 * 解释差一天，用户会看到「我选 1 月 1 日，状态显示 12 月 31 日」。
 */
function fmtDateOnly(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return ''
  return new Date(unixSec * 1000).toISOString().slice(0, 10)
}

/** 右栏媒体历史每页条数 */
const PAGE_SIZE = 30

/**
 * M14：TG 面板的 **last-known** 快照（模块作用域）。
 *
 * `MainLayout` 是条件渲染（`view === 'tg' ? <TgPanel/> : …`）⇒ 每次切回 TG 都是
 * 全新挂载、组件 state 归零。而真栈实测 538 个频道、13 万条消息，冷启动首屏
 * 历史记录是 4–19s（见下方 LOCATE 注释）。用户 2026-12-02 原话：
 * 「加载应该是异步的,点击就应该显示所有之前的内容. 但是当前点击是卡死的。」
 *
 * 契约：这四个快照**只用于首帧展示**，不参与任何状态/字节判定；后台刷新成功
 * 后覆盖。任一写入口都必须同步更新快照，否则切回来会看到上一轮的旧值。
 * 2026-12-03 追记：filters 也必须进快照——它是打开面板最慢的一份只读数据，
 * 没有快照时冷启动要等它回执才看得到任何收集规则（用户「Telegram 加载慢」）。
 */
let lastKnownChannels: TgChannel[] = []
let lastKnownFolders: TgFolder[] = []
let lastKnownMonitored: TgMonitoredChannel[] = []
let lastKnownFilters: TgMonitorFilter[] = []

/**
 * BUG-1298：「在 TG 中查看」跳转焦点的一次性消费标记（模块级，跨实例/跨重挂载）。
 *
 * 与 `MediaLibraryPanel` 的 `consumedFocusToken`（BUG-1296）同源同构：
 * 旧实现在本 effect 的异步 body 里 `setPendingTgFocus(null)`，而 `pendingTgFocus`
 * 正是本 effect 自己的依赖 —— 依赖突变触发 cleanup 把 `cancelled` 置 true，
 * 随后「选中频道 + 定位消息」的落地语句 `if (cancelled) return` 被丢弃。
 * 更隐蔽的是 `channels` / `monitoredSet` 也在依赖里：首次点「在 TG 中查看」
 * 时频道未监控 ⇒ `await addTgMonitoredChannel` + `refreshMonitored()` 会改
 * `monitoredSet`，依赖变化再次触发 cleanup ⇒ 这次跳转**必然**被取消。
 * 表现就是「点了弹框/详情里的按钮，却没落到正确的消息位置」。
 *
 * 契约：跳转意图一旦发出必须走完，不受面板实例生命周期与异步依赖churn影响；
 * 一次性由 token 保证（同一坐标不重复消费），信号只在异步结束后由本轮清。
 */
let consumedTgFocusToken: string | null = null

/** cache/tasks 等值短路签名（单一真源；首屏快照与显式刷新共用）。 */
function cacheTasksSignature(task: TgCacheTask | null, queued: TgQueuedTask[]): string {
  const queuedSig = queued.map((q) => q.id).join(',')
  return task
    ? `${task.id}:${task.status}:${task.done}:${task.currentId ?? ''}:${task.itemBytes ?? ''}:${task.error ?? ''}:${queuedSig}`
    : ''
}

/**
 * BUG-305：定位循环参数 —— 轮询间隔（ms）与有界翻页上限（每页 30 条）。
 *
 * 为什么有上限：源消息可能已被删除或早于可加载范围，无界翻页会把「定位」
 * 变成一次拉全历史的请求风暴；有界放弃 + 如实反馈（`tg.locateFailed`）
 * 好过无限转圈（BUG-239 的预算纪律同源）。
 */
const LOCATE_TICK_MS = 300
const LOCATE_MAX_PAGES = 20
/**
 * BUG-646：翻到第几页开始「定点取回」。
 *
 * 为什么是 0（BUG-669 改判）：定点取是**与历史深度无关的 1 次 RPC**，而翻页是
 * 「每页 30 条、预算 20 页」的线性搜索。原值 2 的意思是「先白翻两页再问」——
 * 在冷面板（首屏 4–19s）下，用户先等两轮真实翻页才轮到本该第一个发出的请求。
 *
 * 前一轮 `findHit()` 已经保证了「在已加载 DOM 里能找到就不必定点」，所以第 0 页
 * 调定点取不会与「本地已有」重复；命中即渲染定位卡，未命中再翻页确认。
 */
const LOCATE_BY_ID_AFTER_PAGES = 0

/**
 * BUG-435：回溯补库「由进行中归零」的一次性判定谓词。
 *
 * 服务端到达目标/最旧/游标不动会 `clear_backfill`（`backfillUntil` → 0），但
 * 前端的筛选/已存列表是进入时拉的一次快照，不会随补库完成自动刷新 —— 用户
 * 看到的仍是旧内容（原档方案 A）。这里把「聚合 backfillUntil 的 `>0 → 0`
 * 跃迁」独立成可 grep 的谓词，供下方 `backfillUntilSettledTick` 逻辑复用：
 * 只在跃迁那一刻抬一次 `feedReloadTick`，稳定态不重复抬升，绝不每帧刷。
 */
const BACKFILL_SETTLED_RELOAD = (prevUntil: number, nextUntil: number): boolean =>
  prevUntil > 0 && nextUntil === 0

/**
 * 相册级缓存进度（BUG-181 扩展）：
 * - `queued`：该组在单飞队列中排队（本轮跑不到它，呈现「排队中」而非「缓存中」）；
 * - `itemBytes/itemBytesTotal`：当前条目内字节进度（一条 200MB 视频下载数分钟，
 *   仅靠 `done` 计数会全程冻结，对用户等价于「系统死了」）。
 */
interface AlbumProgress {
  done: number
  total: number
  queued?: boolean
  itemBytes?: number
  itemBytesTotal?: number
}

/**
 * 稳定事件回调（useEvent 模式）收敛到 `hooks/useEvent.ts` 的**唯一实现**，本文件改为导入。
 *
 * 语义不变：引用恒定、行为永远取最新闭包 —— 子组件 `memo` 生效要求 props 引用稳定；
 * 用内联箭头 `onDownload={() => do(item)}` 每次渲染都是新引用，memo 形同虚设，
 * 于是每秒一次的进度轮询会把整列消息气泡全部重渲染（卡顿根源）。
 * 子组件回传自己的数据（如 `onDownload(item)`），父级用本钩子提供恒定引用，
 * 点击时再取最新状态，杜绝陈旧闭包。
 */

/** 右栏统一消息视图模型（监控本地消息与在线消息共同映射） */
interface FeedItem {
  key: string
  chatId: number
  messageId: number
  caption?: string
  /**
   * BUG-1269 M9：深链入库的标题真源 = 被引用内容按 clean_title 口径清洗后的剧名。
   * 入库弹窗的 defaultName / titleHint / seriesHint 一律优先取它，不得用整段 caption
   * （那会把「剧情简介：」和 emoji 一路带进剧集名与收集规则）。
   */
  ingestTitle?: string
  /**
   * BUG-1219：集号推断的唯一原文来源。
   *
   * `caption` 在批量路径里可能是 `guessIngestTitle()` 清理后的展示标题
   * （`cleanTitle()` 已剥掉 EP16）；集号必须从这条原文读，否则组预览显示
   * 「组内序 EP16」而弹窗却说「标题无集号」。
   */
  episodeHintSource?: string
  /** BUG-099：caption 渲染分段（后端派生，前端只渲染） */
  captionSegments?: CaptionSeg[]
  mimeType?: string
  size?: number
  type: MediaType
  /** TG 原始发布时间（Unix 秒） */
  date?: number
  /** 媒体时长（秒；视频/音频才有，v0.4.1） */
  duration?: number
  /**
   * 已缓存文件的绝对路径（BUG-150）。
   *
   * 判型兜底需要它：历史行 `type` 与 `mime` 可能双缺（后端 `keep_serializing_if`
   * 会把 `Option::None` 的 `type` 整个省掉），此时落盘扩展名是最后一道判型依据 ——
   * 「已下载的 .jpg 被判成 file/视频」正是漏了它造成的。
   */
  filePath?: string
  /**
   * TG 相册分组 ID（grouped_id；同组相邻消息聚合为一个相册气泡，v0.4.2）。
   *
   * **string**（BUG-345）：group_id ~1.4e16 > JS 2^53，number 过 JSON 界即丢
   * 精度（活库 62/70 个组键任务被污染差 1）；后端串界序列化 + 宽容反序列化。
   */
  groupId?: string
  downloaded?: boolean
  /**
   * BUG-1280 NG / 2026-12-05：本条是否已登记入库（media_item 有
   * source=tg + ref=<chat>:<msg>）。feed 扫描同源带出；与 downloaded 正交。
   * 频道流据此在「入库动作 / 修正归属」间二选一，禁止用字节态推断。
   * live 回补的路径未登记（false）；搜索命中端点暂不带此字段，按未登记处理。
   */
  registered?: boolean
  /**
   * BUG-673：本条所属**内容单元**的成员消息号（仅搜索结果带；相册 = 全组成员）。
   *
   * 为什么放在 FeedItem 上而不是搜索行局部状态：`缓存入库` 的提交发生在气泡里
   * （`onBubbleCacheIngest`），它只拿到 item；没有这串 id 就只能按单条入队，
   * 用户点一个相册会只下一张。
   */
  unitMessageIds?: number[]
  /**
   * BUG-673：单元内的媒体类型构成（去重）。相册 80% 是「图片+视频」混排，
   * 行首类型列必须由它算 —— 拿代表消息的 `type` 冒充整组就是用户报的
   * 「组里明明有视频，左边写图片」。
   */
  unitTypes?: MediaType[]
  /**
   * BUG-595：来源频道标题（只有搜索命中带；feed 里的条目用当前选中频道兜底）。
   * 入库弹窗头部要显示它 —— 组号 + 频道是「这批是不是同一部剧」的唯一线索。
   */
  channelTitle?: string
  /**
   * ★ 2026-11-24 M2，2026-12-05 用户改判：无媒体的 bot 服务回执（如
   * 「✅ 消息已收录到 @X / 本消息30秒后自动删除」）= 删除类消息，完全不显示。
   * 旧「弱化不隐藏」口径作废；判据仍只按特征词，一刀切删所有纯文本会误伤正文。
   */
  serviceMessage?: boolean
}

/**
 * ★ 2026-11-24 M2 / 2026-12-05 改判：识别 bot 删除类回执。
 * 判据 = 无媒体 + caption 命中服务话术特征词；命中即整条不渲染（不再弱化显示）。
 * 一刀切删所有纯文本会误伤有价值的文字消息，故仍只按特征词判。
 */
const SERVICE_MSG_PATTERNS = [
  /自动删除/,
  /消息已收录/,
  /已收录到\s*@/,
  /本消息.*秒后/,
]
function isServiceMessage(m: { type: string; caption?: string }): boolean {
  if (m.type !== 'text') return false
  const cap = m.caption ?? ''
  return SERVICE_MSG_PATTERNS.some((re) => re.test(cap))
}

/** 中栏频道视图行（监控本地记录与订阅缓存共用） */
interface MiddleChannel {
  id: number
  title: string
  username?: string
  folder?: string
  /** 是否被用户在 Telegram 中置顶（BUG-192）：列表给可识别角标 */
  pinned?: boolean
  /** 仅监控行有值：自上次点开以来新增条数（未读徽标） */
  newCount?: number
  /**
   * 仅监控行有值：统计起点（unix 秒，0/缺省 = 不限）—— BUG-1292。
   * 徽标文案据此说清「自 X 起」，而不是含糊的「新增 N 条」。
   */
  statFromAt?: number
  /** 仅监控行有值：回溯目标日期（unix 秒，0/缺省 = 没有待回溯） */
  backfillUntil?: number
  /**
   * 仅监控行有值：回溯游标（向旧翻到的最新消息号，0 = 还没开始翻）。
   * BUG-382：「已回溯至哪」的真值 —— 只有目标日期时，界面说得出要到哪、
   * 说不出已到哪，用户无法确认上次回溯点。
   */
  backfillBeforeId?: number
  /** 仅监控行有值：增量同步游标（最新已同步消息号）——「最新」边界（BUG-382）。 */
  lastMessageId?: number
  /**
   * 仅监控行有值：库内最老已入库消息日期（unix 秒；0/缺省 = 还没有入库数据）。
   * BUG-394：回溯表单默认日期的真源 —— 展开表单时用它预填，用户不再凭记忆猜。
   */
  oldestMessageDate?: number
  /** 仅监控行有值：暂停后保留订阅关系但退出同步/回溯集（BUG-1251 ③）。 */
  paused?: boolean
}

/**
 * 状态角标（v0.4.4）：与 outline 操作按钮完全同构（rounded-md / h-6 / 边框），
 * 取代 rounded-full 药丸 Badge —— 消除「药丸角标 × 方角按钮」混排的割裂感。
 */
function Chip({
  tone = 'muted',
  children,
  className,
}: {
  tone?: 'muted' | 'accent' | 'success' | 'warn'
  children: ReactNode
  className?: string
}) {
  const toneCls =
    tone === 'accent'
      ? 'border-accent/30 text-accent'
      : tone === 'success'
        ? 'border-success/40 text-success'
        : tone === 'warn'
          ? 'border-red-500/40 text-red-600 dark:text-red-400'
          : 'border-border-subtle text-fg-mid'
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center rounded-md border px-2 text-[12px] leading-none',
        toneCls,
        className,
      )}
    >
      {children}
    </span>
  )
}

function fromStored(m: TgStoredMessage): FeedItem {
  return {
    key: `s-${m.channelId}-${m.messageId}`,
    chatId: m.channelId,
    messageId: m.messageId,
    caption: m.caption,
    captionSegments: m.captionSegments,
    mimeType: m.mimeType,
    size: m.size,
    type: resolveMediaType(m.type, m.mimeType, m.filePath, m.size),
    date: m.date ?? m.createdAt,
    duration: m.duration,
    filePath: m.filePath,
    groupId: m.groupId,
    downloaded: m.downloaded,
    registered: m.registered === true,
    serviceMessage: isServiceMessage({
      type: resolveMediaType(m.type, m.mimeType, m.filePath, m.size),
      caption: m.caption,
    }),
  }
}

function fromLive(chatId: number, m: TgMediaItem): FeedItem {
  // `TgMediaItem` 没有落盘路径列（该端点不返回 filePath），兜底只用 mime ——
  // 这是有意的：不能传一个不存在的字段来假装满足判型契约。
  const type = resolveMediaType(m.type, m.mimeType, null, m.size)
  return {
    key: `l-${chatId}-${m.id}`,
    chatId,
    messageId: m.id,
    caption: m.caption,
    captionSegments: m.captionSegments,
    mimeType: m.mimeType,
    size: m.size,
    type,
    date: m.date,
    duration: m.duration,
    groupId: m.groupId,
    /* live 回补 = 本地尚未登记的消息；登记态由 feed 端点统一给出。 */
    registered: false,
    serviceMessage: isServiceMessage({ type, caption: m.caption }),
  }
}

/** 全局命中 → feed 视图模型（与 `fromStored` 同构，键前缀 `g-` 区分来源） */
function fromHit(h: TgStoredMessage & { channelTitle?: string }): FeedItem {
  return {
    key: `g-${h.channelId}-${h.messageId}`,
    chatId: h.channelId,
    messageId: h.messageId,
    caption: h.caption,
    captionSegments: h.captionSegments,
    mimeType: h.mimeType,
    size: h.size,
    type: resolveMediaType(h.type, h.mimeType, h.filePath, h.size),
    date: h.date ?? h.createdAt,
    duration: h.duration,
    filePath: h.filePath,
    groupId: h.groupId,
    downloaded: h.downloaded,
    // BUG-673：单元成员与类型构成由后端折叠结果带出（一个相册一行）。
    unitMessageIds: h.unitMessageIds,
    unitTypes: h.unitTypes as MediaType[] | undefined,
    channelTitle: h.channelTitle,
  }
}

/*
 * BUG-950：`isPlayable` / `isSameKind` / `groupAlbums` / 序列构造已抽到
 * `domains/tg/playbackSequence.ts`（无 React / 无 DOM 依赖的纯函数）。
 *
 * 抽出的原因：验收脚本必须能用真实 feed 数据做**反向证伪**（装回整份 feed
 * 的同型序列要判红），而不是靠静态字符串断言。判据唯一真源见
 * `docs/design/specs/feature-tg.md §4.2 / §6 / §7`。
 */

/**
 * TG 频道内容（orig-tg 独立服务，v0.4.0 两栏）。
 * 第一栏上段：监控列表（本地真列表，点击 → 第二栏显示内容，✕ 移除）；
 * 第一栏下段：分组（全部订阅/未分组/自定义分组）→ 组内频道列表 → ＋添加监控；
 * 第二栏：聊天式媒体流（最新在底部，滚到顶按 beforeId 加载更早历史）。
 * 关系链：分组 → 组内列表 → 添加 → 监控列表 → 显示。
 */
export function TgPanel(
  {
    tgMode,
    onTgModeChange,
    onOpenAccounts,
  }: {
    /**
     * TG 域内选择（BUG-330 / TGM-01/03；二级菜单 → 主列的唯一分流判据）。
     * 与 FilesPanel 的 `nav.fmode` 同构：单一真源在 MainLayout 的 nav state，
     * 面板只读 + 经 `onTgModeChange` 写回（禁止组件里再存一份 view）。
     */
    tgMode: TgMode
    onTgModeChange: (mode: TgMode) => void
    onOpenAccounts?: () => void
    /*
     * BUG-510：`onOpenMedia` 已随面板宿主一起迁走。入库流水线的「去媒体库查看」
     * 现在由 `MainLayout`（唯一宿主）接 `handleOpenMedia`，本组件不再需要这个出口。
     */
  },
) {
  const { t, language } = useTranslation()
  const setError = useStore((s) => s.setError)
  const setToast = useStore((s) => s.setToast)
  const openViewer = useStore((s) => s.openViewer)
  const tgService = useStore((s) => s.tgService)
  const tgLink = useStore((s) => s.tgLink)
  const accounts = useStore((s) => s.accounts)
  const refreshTgState = useStore((s) => s.refreshTgState)
  const tgDialogsRefreshRev = useStore((s) => s.tgDialogsRefreshRev)
  const restartTg = useStore((s) => s.restartTg)
  /**
   * BUG-305：媒体库 → TG 面板的跳转焦点（`pendingMediaFocus` 的正向对应）。
   *
   * 入口（媒体库卡片 / 列表行 / 剧集详情来源块）解析出 `(chatId, messageId)` 后
   * 设本焦点并 `navigate('tg')`；本面板可见时消费它：选频道 → 定位消息 → 高亮。
   * 消费与清理都只此一处（单一真源，不允许第二支 effect 也去清它）。
   */
  const pendingTgFocus = useStore((s) => s.pendingTgFocus)
  const setPendingTgFocus = useStore((s) => s.setPendingTgFocus)
  /**
   * 链路真断了才叫故障（BUG-178）。
   *
   * 分层是这次的核心：以前「没配凭证 / 没登录 / 连不上」塌成一个 `available=false`，
   * 面板一律渲染「Telegram 不可用」，而设置页同时显示「插件：运行中」—— 两个真源各说各话。
   * 现在只有 `link_down` 走故障卡；`needs_config` / `needs_login` 是**待办**，给引导。
   */
  const tgBroken = tgLink.state === 'link_down'
  /** 服务层：进程是否在跑（daemon 说了算，前端不再自己探端口） */
  const tgServiceUp = tgService.running
  /**
   * 未绑定态（BUG-094）：服务在跑，但没有可用登录会话。
   * 此时渲染引导区而不是频道列表 —— 频道列表在没有会话时必然是空的，
   * 空列表会把「没登录 / 连不上」伪装成「没有内容」。
   */
  // BUG-474：daemon 不可达（!known）时绝不算「未绑定」——「未绑定」是「没登录」语义，
  // 与「服务挂了」是两回事。!known 一律落面板 daemonDown 空态，不抢 unbound 卡。
  const tgUnbound =
    tgService.known && tgServiceUp && !accounts.tg.bound && tgLink.state !== 'needs_config'
  /**
   * M0-T05：**入口常驻**（BUG-094 口径改变）后，门控判据移入本面板自己算。
   *
   * 判据仍是同一处选择器 `resolveTgFeatureReady`（BUG-177：不写第二份），
   * 但拆成两个读数 ——「开着」与「开着且起来了」必须分开呈现：
   * 「主动关着」要劝用户去启用，「正在拉起」只需要等（daemon 独占进程
   * 生命周期，无手动重试入口，BUG-178）。二者混为空面板就是假象。
   */
  /**
   * 「采集未启用」卡（带「启用 Telegram 采集」按钮）只应在**已确认用户主动关掉插件**
   * 时出现：`known && !enabled`。`!known`（配置尚未确认 / daemon 不可达 / 服务未启动）
   * 一律不算「用户禁用」，归 daemon 职责，落到下方 `!tgReady` 的「正在启动」提示，
   * 绝不给一个按核心设计本就启动不了服务的死按钮（BUG-354）。
   */
  const tgDisabled = tgService.known && !tgService.enabled
  const tgReady = resolveTgFeatureReady(tgService)
  /**
   * BUG-095：四态（不可用 / 关 / 开·正常 / 开·异常）由 `lib/tgState.ts` 单点派生，
   * 本文件不再自己拼 `known/enabled/running/link`。`data-tg-state` 把结果落成
   * DOM 事实，验收断属性不断译后中文（BUG-095 验收硬约束第 4 条）。
   */
  const tgSwitch = resolveTgSwitch({ tgService, tgLinkState: tgLink.state })
  /**
   * BUG-389：不可达**不是**启动中。三态分流只看可核原因：
   *   `!known`（daemon 都够不到）→ daemonDown；`enabled && !running` → pluginDown；
   *   其余（进程在跑、会话探针未通）才允许写「正在启动」。
   */
  const tgOnboardMode: 'daemonDown' | 'pluginDown' | 'starting' = !tgService.known
    ? 'daemonDown'
    : tgService.enabled && !tgService.running
      ? 'pluginDown'
      : 'starting'
  /** BUG-389：降级态的可复制诊断串（只陈述事实，不替用户下结论）。 */
  const tgDiag = [
    `time: ${new Date().toISOString()}`,
    `state: ${tgSwitch.state}`,
    `plugin: known=${tgService.known} enabled=${tgService.enabled} running=${tgService.running} port=${tgService.port ?? '-'}`,
    `link: ${tgLink.state}`,
    `lastError: ${tgService.lastError ?? '-'}`,
  ].join('\n')
  /**
   * BUG-095：「开·异常」态的**常驻重试出口**。
   *
   * 走 daemon 的 restart（`restartTg` → `POST /api/tg/restart`），**不是**壳侧
   * `ensure_tg`：进程所有权仍只有一个主人（BUG-178 反对的是「两个主人互相 kill」，
   * 不是「用户不能重试」）。代理改完不重启不生效，而此前用户唯一出路是重启整个应用。
   * 反馈三段式：进行中（按钮禁用 + 文案）→ 成功（状态回 on_ok）→ 仍失败（保留异常态，
   * 不反复弹窗）。
   */
  const [tgRetrying, setTgRetrying] = useState(false)
  const onRetryTg = async () => {
    if (tgRetrying) return
    setTgRetrying(true)
    try {
      await restartTg()
      await refreshTgState()
    } finally {
      setTgRetrying(false)
    }
  }
  /** 后端原文（仅用于日志与分类），绝不直接渲染 */
  const rawReason = tgBroken ? tgLink.reason : null
  const showReason = Boolean(rawReason && rawReason.trim())
  /** 分类降级后的 i18n 键（BUG-088） */
  const reasonKey = classifyTgReason(rawReason)

  // 原文只进日志：保留排查信息，又不把传输层报文抛给用户
  useEffect(() => {
    logTgReason(rawReason, 'tg-panel')
  }, [rawReason])

  // 进入 TG 面板时补一次状态刷新（BUG-097 的事件驱动信号源之一）：仅在挂载时触发一次，
  // 不新增轮询；失败由 refreshTgState 内部 `logTgReason` 分类留痕，不静默吞掉。
  useEffect(() => {
    void refreshTgState()
  }, [refreshTgState])

  /**
   * **没有「重试连接」按钮**（BUG-178）。
   *
   * orig-tg 只在启动时连一次 Telegram，所以「连不上」确实需要重启才能恢复 ——
   * 但那是 **daemon 的职责**：巡检发现链路断了会自己重启，凭证保存后也会自动重启。
   * 以前把这个动作做成按钮挂在界面上（壳 `ensure_tg` + 前端「重试连接」两条路径），
   * 结果是 TG 进程有两个主人、互相 kill，而用户还得替系统干活。现在一条都不留。
   */
  const [alive, setAlive] = useState(false)
  /**
   * BUG-1364：TG 收藏（Saved Messages）chatId 只来自会话真源 `user_id`。
   * 拿不到就不渲染收藏快捷入口，不写死账号 id、不用空值占位。
   */
  const [savedChatId, setSavedChatId] = useState<number | null>(null)
  /*
   * M14（2026-12-02 用户：「加载应该是异步的,点击就应该显示所有之前的内容.
   * 但是当前点击是卡死的」）：面板级 **last-known**，模块作用域、跨挂载存活。
   *
   * 为什么必须在组件外：`MainLayout` 用条件渲染
   * （`view === 'tg' ? <TgPanel/> : …`），切走即卸载、切回即**全新挂载**，
   * 组件内 state 全部归零。实测真栈 `dialog_cache` 538 个频道、`media_message`
   * 13 万条 ⇒ 旧首屏链路是：
   *   ① 挂载 → `alive=false` → 数据 effect 直接 return（什么都不拉）；
   *   ② `tgHealth()` 往返成功 → `alive=true` 才第一次开始拉；
   *   ③ `fetchDialogs` 每页 200、最多 10 页**串行** ⇒ 538 个频道 = 3 次往返。
   * 三段全串起来，界面在此期间是**纯空白**，用户读作「卡死」。
   *
   * 现在的契约：初值直接取 last-known ⇒ 第一帧就有内容；后台照常刷新并回写。
   * 缓存只做展示，不参与任何判定（字节/状态真值仍以 daemon 返回为准）。
   */
  const [channels, setChannels] = useState<TgChannel[]>(() => lastKnownChannels)
  /** 用户自定义分组（含 channelIds = Telegram pin 顺序，用于组内 pin 置顶排序） */
  const [folders, setFolders] = useState<TgFolder[]>(() => lastKnownFolders)
  const [scanning, setScanning] = useState(false)
  const [monitoredList, setMonitoredList] = useState<TgMonitoredChannel[]>(() => lastKnownMonitored)
  /** 监控列表折叠状态（默认展开） */
  const [monitorOpen, setMonitorOpen] = useState(true)
  /**
   * BUG-1387 / M42：两个弹出面板的可见行数（面板内部容量，与按钮位置无关）。
   * 首屏一页，点「显示更多」按页追加；数据换批时归零避免停在上批的偏移。
   */
  const [monitorVisible, setMonitorVisible] = useState(TG_PANEL_PAGE_SIZE)
  const [historyVisible, setHistoryVisible] = useState(TG_PANEL_PAGE_SIZE)
  /** 「重新统计」请求在途（BUG-1292）：防连点，也让按钮在无监控时禁用。 */
  const [statResetBusy, setStatResetBusy] = useState(false)
  /**
   * 详情栏监控下拉的写请求在飞（BUG-543）。
   *
   * 只锁这一个控件，不锁整个面板：监控写是**单字段**更新，锁全屏会让
   * 「改完顺手翻消息」变成等一次往返。失败由 `setError` 呈现（不静默）。
   */
  const [monitorSaving, setMonitorSaving] = useState(false)
  /**
   * 回溯表单：正在填日期的那一行（channel id）；null = 未展开。
   *
   * 2026-10-22 用户第 2 点：增量同步只向新 ⇒ 频道数据只有最新一窗。
   * 回溯是**条目级动作**，所以表单挂在**行下方**（不上提到节头）——
   * 层级纪律：条目级动作不得上提到入口级（BUG-324 裁定）。
   */
  const [backfillFor, setBackfillFor] = useState<number | null>(null)
  /** 回溯目标日期（`YYYY-MM-DD`）。空串 = 用户还没选。 */
  const [backfillDate, setBackfillDate] = useState('')
  /** 回溯请求在飞：只锁按钮，不锁整个面板。 */
  const [backfillBusy, setBackfillBusy] = useState(false)
  /**
   * BUG-382：本频道的「上次回溯」痕迹（目标日期 + 是否被取消）。
   *
   * 服务端回溯到达目标/最旧/游标不动就 `clear_backfill`（`backfillUntil` 归零），
   * 进度条消失后行上不留任何痕迹 ⇒ 用户「无法确认上次回溯点」。本地痕迹是
   * 纯展示记忆（不参与任何判定），刷新即丢，但服务端双边界（backfillBeforeId /
   * lastMessageId）在运行中随时可查。
   */
  const [lastBackfill, setLastBackfill] = useState<Map<number, { date: string; cancelled: boolean }>>(
    () => new Map(),
  )
  /**
   * 已展开的相册（键 = `album-{首条 key}`）。
   *
   * 2026-10-22 用户第 3 点：默认只给 1 张封面，点击才加载整组。
   * 展开态放在面板层（不是 AlbumBubble 内部）：气泡会随 feed 重渲染/重排，
   * 状态留在内部会被重置，用户展开完一滚动又收回去。
   */
  const [expandedAlbums, setExpandedAlbums] = useState<Set<string>>(() => new Set())
  const toggleAlbum = useCallback((key: string) => {
    setExpandedAlbums((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])
  /**
   * 频道节折叠状态。
   *
   * BUG-650（用户 2026-10-31 第 7 条）：「订阅分组 默认展开」。
   * BUG-330 曾按「消费序最底」把它判成默认折叠 —— 那是我方的优先级假设，
   * 用户的真实动线是从订阅分组进频道（这是他每天都在走的路），每次进来先点一次
   * 展开纯属额外动作。折叠能力保留（能收），默认值按用户动线改成展开。
   */
  const [channelOpen, setChannelOpen] = useState(true)
  /**
   * 文字筛选规则（BUG-329）：每条 = 一条虚拟监控（用户 2026-10-19 裁定
   * 「多次作为多条，不是单一过滤。一条相当于一条监控」）⇒ 与监控频道**并列**
   * 渲染成多个条目，不是单频道内的复合条件。
   */
  const [filters, setFilters] = useState<TgMonitorFilter[]>(() => lastKnownFilters)
  /*
   * 2026-12-03 用户 NG「收集规则点击后条目消失，很不人性化」：
   * 活动列表按 newHits>0 显示，但点击即 markRead 让 newHits 归零 ⇒ 行当场消失。
   * 显示口径改为「本次挂载内有更新 **或** 已被点击读过」；已读行保留并显示已读态，
   * 直到用户离开面板（重新挂载时读集清空，那时 newHits 已是 0，自然不再占位）。
   * 这不是恢复 doneAt 显示过滤：doneAt 仍是停止监听控制态，不参与显示。
   */
  const [readFilterIds, setReadFilterIds] = useState<Set<number>>(() => new Set())
  /*
   * BUG-1359（用户 2026-12-14「点击后顺序变更，严重回退」）：BUG-1353 的
   * 「未读绿标 → 已读 → 其余」三档会让点击当场把行降档重排，违背
   * 「进入 → 点击 → 顺序不变」。顺序改由 `deriveRuleOrder` 冻结在本次挂载内：
   * 只有规则增删与**新绿标到达**会改顺序，点击只写读集（影响绿点/已读态）。
   */
  // 唯一快照回写点：所有 setFilters 写入口（打开快照 / 更新后回拉 / 点击已读）都
  // 经这一条，避免六处各写一份快照而对不上（数据唯一性）。
  useEffect(() => {
    lastKnownFilters = filters
  }, [filters])
  /**
   * BUG-470/484：「缓存入库」的目标（null = 未打开）。
   *
   * 定稿语义：筛选名 = 入库后这批内容的标题 = 剧集名，三者同一字符串。
   * 单条与整组共用同一个面板，只是提交时 `messageIds` 不同 —— 不存在「给条目还是给剧」的分支。
   *
   * BUG-595：`channelTitle` / `groupId` 是弹窗头部的两条线索（来源频道 + 组号），
   * 打开那一刻定下来 —— 弹窗内不重新推导，否则搜索态（跨频道）会取到当前选中频道。
   */
  const [filterCache, setFilterCache] = useState<
    | { kind: 'item'; item: FeedItem; channelTitle?: string; groupId?: string }
    | { kind: 'album'; items: FeedItem[]; channelTitle?: string; groupId?: string }
    | null
  >(null)
  /**
   * BUG-595：批量入库的「先确认归到哪部剧」——用 Promise 把弹窗桥成一次 await。
   *
   * 为什么不让 `TgFilterPanel` 自己弹：用户看到的必须是**同一个框**。
   * 两套弹窗 = 同一动作两种长相（BUG-490 的老毛病），而且「选择已有剧集」的列表
   * 与重命名逻辑会分叉成两份。
   */
  const [ingestAsk, setIngestAsk] = useState<{
    defaultName: string
    count: number
    /** BUG-965：批量组描述（双层排序用） */
    groups?: IngestGroupDesc[]
    /** BUG-1168：重归复用同一弹窗，但这是重归动作，不是新缓存入库。 */
    intent?: 'ingest' | 'reingest'
    resolve: (choice: IngestChoice | null) => void
  } | null>(null)
  const chooseIngestTitle = useEvent(
    (
      defaultTitle: string,
      count: number,
      groups?: IngestGroupDesc[],
      intent?: 'ingest' | 'reingest',
    ) =>
      new Promise<IngestChoice | null>((resolve) => {
        setIngestAsk({ defaultName: defaultTitle, count, groups, intent, resolve })
      }),
  )
  /**
   * BUG-965：dev-only 验收钩子 —— 让真栈 CDP 能注入组数据打开批量弹窗并读回提交载荷，
   * 不必依赖真实 TG 筛选命中（离线环境拿不到 hits）。与 `__origStore`/`__origPanel`
   * 同约定：`import.meta.env.DEV` 为 false 时整段被 tree-shake，生产构建不暴露。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__debugIngest = {
      openBatch: (groups: IngestGroupDesc[]) => {
        let resolve!: (c: IngestChoice | null) => void
        const promise = new Promise<IngestChoice | null>((r) => { resolve = r })
        setIngestAsk({ defaultName: 'BUG965 验收', count: groups.length, groups, resolve })
        // 提交后把载荷落到 window，供 CDP 验收脚本读回（含 groupOrder / groupVideoOrder）。
        promise.then((c) => {
          ;(window as unknown as Record<string, unknown>).__debugIngestResult = c
        })
        return promise
      },
    }
    return () => { delete (window as unknown as Record<string, unknown>).__debugIngest }
  }, [])
  const [filterOpen, setFilterOpen] = useState(true)
  /** 新建筛选的输入（弹窗内；旧版是节内常驻一行 Input+按钮，用户「严重破坏整体设计」） */
  const [filterDraft, setFilterDraft] = useState('')
  /** 弹窗内的显示名（可选；不填则后端 label 缺省同 keyword ⇒ 前端按此去重渲染） */
  const [filterLabelDraft, setFilterLabelDraft] = useState('')
  /** 「+ 新建」弹窗开关 */
  const [filterDlgOpen, setFilterDlgOpen] = useState(false)
  /**
   * BUG-705：正在编辑的规则（null = 没有编辑弹层）。
   *
   * 用户 2026-11-02：「收集规则 标题错了,无法编辑修改,无法修复了」—— 此前只能删了
   * 重建，而删除会连命中历史、已读游标、完成态一起丢掉。编辑是**原地更新**。
   */
  const [filterEdit, setFilterEdit] = useState<{
    id: number
    label: string
    keyword: string
  } | null>(null)
  /** 节内规则检索（常驻；BUG-320：入口可见性不搞「多了才出现」） */
  const [filterQuery, setFilterQuery] = useState('')
  /**
   * BUG-439：节内检索框的折叠态。
   *
   * 同节里「新建」早已收进 `+` 图标钮（2026-10-20 裁定），检索却还永占一行版面——
   * 一件事两套形态。这里让它向 `+` 对齐：**收起 = 只剩一个图标钮**。
   *
   * 注意这不是 BUG-320 禁止的那种「条件渲染」：按钮恒定可见（不随规则数量
   * 显现/消失），折的是那行 Input 的版面开销，入口本身没有消失。
   */
  const [filterSearchOpen, setFilterSearchOpen] = useState(false)
  /** 收起即清词：过滤条件不能藏进看不见的输入框里继续生效（隐形过滤 = 用户读到
   *  「列表变少了」却找不到原因，与 BUG-390「让不可见状态自带解释」同源）。 */
  const closeFilterSearch = useCallback(() => {
    setFilterSearchOpen(false)
    setFilterQuery('')
  }, [])
  const [filterAdding, setFilterAdding] = useState(false)
  const [search, setSearch] = useState('')
  /**
   * BUG-099：当前生效的标签筛选（`?tag=`），null = 未筛选。
   *
   * 语义是**频道内精筛**：点消息流里某个 `#标签` 即只留含该标签的消息（`#A` 不误命中
   * `#AB` 或正文 `A`，由后端 `extract_hash_tags` 精筛保证）。与关键词搜索互斥 ——
   * 激活筛选时清空搜索词，反之亦然（见 onChange / onBubbleTagClick）。
   * 切换频道即清空：上一条频道的标签坐标不该跟到新频道来（判据同 BUG-305 高亮）。
   */
  const [activeTag, setActiveTag] = useState<string | null>(null)
  /**
   * TGM-03：主列分流判据从四个独立状态（`activeFilter` / `groupMode` / `detail` /
   * `selectedId`）+ `activeFilter ? … : …` 优先级链，收敛为**单一 `tgMode` 五值**
   * （与文件域 `fmode` 同构，nav/index.ts）。下面全部是从 tgMode 的**只读派生**：
   * 「筛选激活 + 分组已选」这类错误态在类型上不可表达。
   */
  const tgFilterId = tgMode.startsWith('filter:') ? Number(tgMode.slice(7)) : null
  const activeFilter = useMemo(
    () => (tgFilterId === null ? null : filters.find((f) => f.id === tgFilterId) ?? null),
    [filters, tgFilterId],
  )
  /** 分组 key ↔ tgMode：ALL_KEY 是面板内部键，收藏不是 group key，不进 nav 契约 */
  const groupMode = useMemo<string | null>(() => {
    if (tgMode === 'channels') return ALL_KEY
    // BUG-1364：未分组的专用 group 通路已整条删除，不留兼容别名。
    if (tgMode.startsWith('group:')) return `f:${tgMode.slice(6)}`
    return null
  }, [tgMode])
  const tgModeOfGroupKey = (key: string): TgMode =>
    key === ALL_KEY ? 'channels' : `group:${key.slice(2)}`
  /** 内容视图 ⇔ `channel:<id>`；selectedId 只读派生，不再有第二处写入方 */
  const selectedId = tgMode.startsWith('channel:') ? Number(tgMode.slice(8)) : null
  /*
   * 瞬态模式（全局搜索 'search' / 筛选 'filter:<id>'）的前模式：
   * 关闭/清除时回到进来之前的那一屏（频道内容或分组列表），不是永远回全部。
   */
  const preTransientModeRef = useRef<TgMode | null>(null)
  const enterTransient = (m: TgMode) => {
    if (preTransientModeRef.current === null) {
      preTransientModeRef.current =
        tgMode === 'search' || tgMode.startsWith('filter:') ? 'channels' : tgMode
    }
    onTgModeChange(m)
  }
  const exitTransient = () => {
    const back = preTransientModeRef.current ?? 'channels'
    preTransientModeRef.current = null
    onTgModeChange(back)
  }
  /** 从分组列表进内容页的来源 tgMode（「← 返回」回到那个分组；直接落频道时为 null，不显示返回） */
  const cameFromListRef = useRef<TgMode | null>(null)
  /**
   * BUG-305：待定位的源消息（频道已选，但目标消息可能还没随 feed 到达）。
   * 用 state 而非 ref：定位循环的启停由它驱动（见下方定位 effect）。
   */
  const [locateReq, setLocateReq] = useState<{ chatId: number; messageId: number } | null>(null)
  /** BUG-305：当前高亮的消息 key（定位成功后滚进可视区并高亮；null = 无高亮） */
  const [highlightKey, setHighlightKey] = useState<string | null>(null)
  /**
   * BUG-646：定点取回的那一条（源消息的本地存量已经滚出可加载范围时）。
   *
   * 为什么要有独立状态而不是「把它塞进 feed」：feed 是**本地消息库**的镜像，
   * 往里插一条库里不存在的行，翻页游标（`feed[0].messageId`）与相册分组都会失真。
   * 所以它单独渲染成一张「已从 Telegram 直接取回」的定位卡，键仍是
   * `l-<chat>-<msg>` ⇒ 定位循环的 `findHit` 照样命中、照样滚动高亮。
   */
  const [locatedMsg, setLocatedMsg] = useState<FeedItem | null>(null)

  const [feed, setFeed] = useState<FeedItem[]>([])
  const [feedLoading, setFeedLoading] = useState(false)
  /**
   * 内容流加载失败的**面板内联**提示（BUG-167）：只在内容区展示、不升级为全局 toast。
   * 全局可用性表述的唯一真相源是**链路层** `tgLink`（服务层由 daemon 托管，与三处连接灯同源诚实）；
   * 瞬时传输错误在这里降级为「可重试的局部失败」，绝不产生与之矛盾的「无法连接」断言。
   */
  const [feedError, setFeedError] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  /** 监控频道新内容：后台增量同步到的未展示条数（点击提示条才刷新，避免拽走滚动位置） */
  const [pendingNew, setPendingNew] = useState(0)
  /** 显式刷新信号：提示条点击时触发消息流重载 */
  const [feedReloadTick, setFeedReloadTick] = useState(0)
  /**
   * BUG-435：backfillUntilSettledTick —— 回溯补库「由 >0 归零」的一次性刷新信号。
   *
   * `monitoredList` 会随同步/增删/手工刷新重取；每次重取把聚合 backfillUntil 与
   * 上一轮（ref）比对，仅在本轮补库完成（`>0 → 0`）时 +1。用独立计数器而非每帧
   * 判定：一次跃迁只抬一次，稳定态不重复，绝不每帧重刷。
   */
  const [backfillUntilSettledTick, setBackfillUntilSettledTick] = useState(0)
  const prevBackfillUntilRef = useRef(0)
  /** 所有监控频道的聚合回溯目标（取最大值）：>0 = 仍有频道在补库，0 = 全部结束 */
  const backfillUntilAggregate = useMemo(
    () => monitoredList.reduce((mx, c) => Math.max(mx, c.backfillUntil ?? 0), 0),
    [monitoredList],
  )
  useEffect(() => {
    if (BACKFILL_SETTLED_RELOAD(prevBackfillUntilRef.current, backfillUntilAggregate)) {
      setBackfillUntilSettledTick((v) => v + 1)
    }
    prevBackfillUntilRef.current = backfillUntilAggregate
  }, [backfillUntilAggregate])
  /** 消费一次性信号：抬 feedReloadTick 触发筛选/已存列表重载，仅一次。 */
  useEffect(() => {
    if (backfillUntilSettledTick === 0) return
    setFeedReloadTick((v) => v + 1)
  }, [backfillUntilSettledTick])
  /**
   * 监控内容查找：跨全部监控频道筛内容，输入非空时第二列切换为结果视图（按频道分组）。
   *
   * 搜索框已上移到顶部上下文栏（`TgGlobalSearch`，BUG-100 方案 A），状态落在
   * `store/tgSearch`。这里**只订阅防抖后的 `committed`** —— 若订阅输入框原文，
   * 每次按键都会重渲染本面板（2000+ 行），AGENTS.md §5 明令禁止。
   */
  const globalSearch = useTgSearch((s) => s.committed)
  const globalHits = useTgSearch((s) => s.hits)
  const globalSearching = useTgSearch((s) => s.searching)
  const setGlobalHits = useTgSearch((s) => s.setHits)
  const setGlobalSearching = useTgSearch((s) => s.setSearching)
  const clearGlobalSearch = useTgSearch((s) => s.clear)
  /**
   * 搜索结果里**已展开**的那条命中（BUG-151）。
   *
   * 此前点命中行直接开播放器，用户没有「先看清这是不是我找的那条」的机会（正文、
   * 类型、时间、大小全看不到），对无可播媒体的命中更是只能看到「不支持预览」。
   * 现在点行 = 就地展开内容；播放退为展开态内的显式二次动作。
   *
   * 用 ref 键（`chatId:messageId`）而不是索引：结果列表会随关键词变化重排。
   *
   * ★ BUG-768（三报）：**多值展开**（Set）——收集规则命中就是多行独立展开，
   * 查询单值（同一时刻只能开一条）是「展开方式不一致」的另一半；统一成多值。
   */
  const [expandedHits, setExpandedHits] = useState<Set<string>>(new Set())
  const hitKeyOf = (h: TgStoredMessage) => `${h.channelId}:${h.messageId}`
  const toggleHit = (k: string) =>
    setExpandedHits((prev) => {
      const next = new Set(prev)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })

  const [syncing, setSyncing] = useState(false)
  const [downloadedPaths, setDownloadedPaths] = useState<Map<string, string>>(new Map())
  /**
   * BUG-170 过渡窗标记：任务从活跃转终态后、字节快照回来前为 true。
   * 此窗口内单源派生**持有旧态**（事实静默 ≠ 新事实），不再出现
   * 「既不在缓存中也不在已完成」的空洞。
   */
  const awaitingSnapshotRef = useRef(false)
  /** 单源派生的旧态持有表（key → 上一渲染的 EntryState），驱动前向渲染。 */
  const entryStateHoldRef = useRef(new Map<string, EntryState>())
  /**
   * 相册进度持有表（BUG-170）：进度行是「缓存中」呈现的载体之一——任务终态 →
   * 字节快照到达的过渡窗内 `activeTask` 已消失，若进度行跟着消失，相册会闪回
   * 「既无进度也无已缓存」的空洞（跨源 intermediate 态，禁止）。进度在此持有，
   * 由条目派生状态驱动清除（全部离开 caching 才释放）。
   */
  const albumProgressHoldRef = useRef(
    new Map<string, AlbumProgress>(),
  )
  /**
   * BUG-352：原「图片入库状态」集合（`photoLibRefs`）已删除 —— 图片与视频同样落盘
   * （BUG-049 的「图片不缓存、最多加入图片库」已废），图片的入库与否由
   * **字节真值 + 任务态**单一派生（`entryStateFor`），不再有第二套「编目」账本。
   */
  /**
   * 缓存任务（服务端任务态）：缓存由 orig-tg 的后台 worker 执行并落库，前端只读状态。
   *
   * 此前进度存在组件内存（`downloading` Set / `albumProgress` Map），且整组缓存由浏览器
   * 逐条循环驱动——两者都活在页面里，刷新/切页即整体消失（「缓存状态完全丢失」的根因）。
   * 现在任务的入队、进度、取消、失败原因全在服务端，刷新后重新拉取即可恢复。
   */
  /** 当前唯一缓存任务（后端单飞：任意时刻至多一个在呈现；设计裁定「task 只返回一个结果」） */
  const [cacheTask, setCacheTask] = useState<TgCacheTask | null>(null)
  /**
   * 排队任务覆盖摘要（BUG-181）：单飞端点此前对排队任务零呈现——用户入队第二组时
   * 下一拍就被 running 任务覆盖回「未缓存」，看起来「无法添加」。排队组据此点亮
   * 「排队中」。与 cacheTask 同一请求、同一事实源，不新增轮询。
   */
  const [queuedTasks, setQueuedTasks] = useState<TgQueuedTask[]>([])
  /** 缓存管理面板开关（BUG-029：缓存任务的可观测面——数量/进度/状态）。
   *  BUG-510：只在本组件做**轮询让位**判据；面板宿主已上移到 `MainLayout`。 */
  const cacheManagerOpen = useStore((s) => s.tgCacheManagerOpen)
  /** 已提示过的失败任务：避免轮询把同一个错误反复弹给用户 */
  const reportedFailuresRef = useRef<Set<number>>(new Set())
  /** APP 首启配置（api_id/api_hash 由壳持久化，未配置时显示配置卡） */
  const [needConfig, setNeedConfig] = useState(false)
  const [cfgId, setCfgId] = useState('')
  const [cfgHash, setCfgHash] = useState('')
  /** BUG-1095：来源只读 `/api/config.tgCredentialSource`（契约锁定），旧后端缺省按 none。 */
  const [credentialSource, setCredentialSource] = useState<TgCredentialSource>('none')
  const [apiIdMask, setApiIdMask] = useState<string | null>(null)
  const [apiHashMask, setApiHashMask] = useState<string | null>(null)
  const [credentialUpdatedAt, setCredentialUpdatedAt] = useState<number | null>(null)
  // BUG-935 全局排他：首启凭证页不再写 tg/config.json 的 proxy。
  // 那份 socks5 输入框是第三份代理真源，会被 daemon 的 Inherit 分支静默回落读到，
  // 使「全局代理」根本不排他。代理统一由「设置 → 网络与代理」给出。

  const [savingCfg, setSavingCfg] = useState(false)

  /**
   * BUG-1095：凭证来源单一真源 = `/api/config` 顶层 `tgCredentialSource`。契约锁定：
   * 只回 `{source, apiIdMasked?, apiHashMasked?, updatedAt?}` 与掩码，禁止完整 hash；
   * 不读 TG 子进程 diag，也不自造第二个端点。
   *
   * TODO(backend-impl)：后端字段暂未挂载时按 none 兼容降级，不把编译期/随包预置
   * 说成「用户输入」；字段上线后这里零改动即可生效。
   */
  const refreshCredentialView = useCallback((fallback?: TgCredentialSource) => {
    void getConfig()
      .then((c) => {
        const view = c.tgCredentialSource
        setCredentialSource(normalizeCredentialSource(view?.source))
        setApiIdMask(view?.apiIdMasked ?? null)
        setApiHashMask(view?.apiHashMasked ?? null)
        const at = view?.updatedAt ? Date.parse(view.updatedAt) : NaN
        setCredentialUpdatedAt(Number.isFinite(at) ? at : null)
      })
      .catch(() => {
        if (fallback) setCredentialSource(fallback)
      })
  }, [])

  const scrollRef = useRef<HTMLDivElement>(null)
  /** 首屏/切频道后需要滚到底部 */
  const stickBottomRef = useRef(false)
  /** prepend 历史前的 scrollHeight，用于锚定滚动位置防跳 */
  const prependAnchorRef = useRef<number | null>(null)
  /** 当前 feed 的数据源（loadOlder 闭包内读取，避免陈旧闭包） */
  const feedSourceRef = useRef<{ chatId: number; monitored: boolean } | null>(null)

  /*
   * 服务探活（BUG-178）：**只观察，不拉起**。
   *
   * 以前这里在探活失败时自己调 `ensureTg()` 去 spawn orig-tg —— 于是 TG 进程有了
   * 两个主人（daemon 一个、桌面壳一个），互相 kill，状态随之乱跳。现在进程生命周期
   * 归 daemon 独占：这里只回答「现在通不通」，不通就出配置/引导卡，拉起由 daemon 的
   * 启动拉起与巡检自愈负责。
   */
  useEffect(() => {
    tgHealth()
      .then(() => setAlive(true))
      .catch(() => {
        setAlive(false)
        // 未配置凭证 → 出 APP 内配置表单；服务没起来 → 交给 daemon 自愈，这里不代劳。
        if (tgLink.state === 'needs_config') setNeedConfig(true)
      })
    // BUG-1364：收藏快捷入口的 chatId 只取会话真源；失败时保持 null（该行不渲染）。
    void getTgSession()
      .then((session) => setSavedChatId(session.user_id ?? null))
      .catch(() => setSavedChatId(null))
    // BUG-1095：来源来自 /api/config；失败时保留 none，不把预置冒充用户输入。
    refreshCredentialView()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * 保存 Telegram 配置：壳写 `tg/config.json` 并请 daemon 重启 orig-tg。
   *
   * 前端不碰进程（BUG-178）—— 凭证只在 orig-tg 启动时读取，重启这一步由 daemon 执行。
   */
  const saveSetup = useCallback(async () => {
    // BUG-286：写壳配置 + 请 daemon 重启两步都只在桌面客户端存在。纯浏览器里
    // `invoke('tg_save_config')` 直接抛 raw undefined.invoke，这里先拦掉，换成一句人话。
    if (!isTauri()) {
      setError('保存 Telegram 配置需在桌面客户端中完成（网页调试模式无法写入壳配置并重启服务）')
      return
    }
    setSavingCfg(true)
    try {
      // 第三参传空串 = 清空 tg/config.json 里的历史代理，杜绝 Inherit 回落污染。
      await tgSaveConfig(cfgId.trim(), cfgHash.trim(), '')
      setNeedConfig(false)
      // 不回显完整 hash：保存成功后立刻清掉明文草稿，只留后端掩码。
      setCfgHash('')
      // 写壳配置会重启 daemon ⇒ 先失效 /api/config 缓存，再回读真实来源。
      invalidateConfig()
      refreshCredentialView('user')
      // 重启后状态由 daemon 重报：走唯一刷新入口，不在这里猜结果。
      await refreshTgState()
      setAlive(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingCfg(false)
    }
  }, [cfgId, cfgHash, setError, refreshTgState])

  // ---- 订阅频道：缓存优先；refresh=true 触发后台全量扫描（不清缓存） ----
  const fetchDialogs = useCallback(
    async (refresh: boolean) => {
      try {
        // 后端单页上限 200，必须循环翻页拉全（否则「全部订阅/分组」只剩前 200 频道）。
        const merged = new Map<number, TgChannel>()
        let offset = 0
        let scanning = false
        for (let page = 0; page < 10; page++) {
          const r = await listTgDialogs({ limit: 200, offset, refresh })
          for (const ch of r.items) merged.set(ch.id, ch)
          scanning = Boolean(r.scanning)
          if (!r.hasMore || r.items.length === 0) break
          offset += r.items.length
        }
        setChannels((prev) => {
          const map = new Map<number, TgChannel>()
          for (const ch of prev) map.set(ch.id, ch)
          for (const ch of merged.values()) map.set(ch.id, ch)
          const next = [...map.values()]
          // M14：回写 last-known（切走再切回时首帧直接可用，不等往返）
          lastKnownChannels = next
          return next
        })
        setScanning(scanning)
        return merged.size
      } catch (e) {
        // BUG-167：这里不再升级为全局 toast —— 调用方分岔：挂载/扫描轮询（后台）静默
        // （原文已由 `tgFailureMessage` 记日志）；用户主动「重新扫描订阅」才给可见反馈。
        throw e instanceof Error ? e : new Error(String(e))
      }
    },
    [],
  )

  /**
   * BUG-1364 / M37：页面级「刷新」的订阅列表重扫消费端。
   * 顶部 `handleRefreshAll` bump rev，这里调 `fetchDialogs(true)` 强制重扫。
   * `useRef(0)` 记录已处理的 rev：初始 rev=0 不触发（首读由 loadOpenSnapshot 的
   * fetchDialogs(false) 负责）；用户在别处点刷新期间面板未挂载 → rev 累加，
   * 下次挂载时 rev>0 补扫一次，信号不丢；同一 rev 不重复触发。
   */
  const lastDialogsRefreshRev = useRef(0)
  useEffect(() => {
    if (tgDialogsRefreshRev === lastDialogsRefreshRev.current) return
    lastDialogsRefreshRev.current = tgDialogsRefreshRev
    void fetchDialogs(true).catch(() => {})
  }, [tgDialogsRefreshRev, fetchDialogs])

  /**
   * BUG-1251 ①：打开面板**只读一份本地快照**，五个只读端点各一次。
   *
   * 真栈旧实现把这五份数据散在四条挂载 effect 里：dialogs 2 次、channels 2 次、
   * folders 2 次、cache/tasks 4 次，8 秒内还有 3 个悬挂请求。这里收口成唯一
   * `loadOpenSnapshot()`：首屏直接用 last-known 渲染（M14），后台一次性并行回读
   * 真实值；`openSnapshotLoadedRef` 只拦同一挂载内的重复 effect（StrictMode
   * 双调用），卸载再挂载仍会真实请求一次，不做永久缓存。
   *
   * 「更新」不在这里：新内容只能走 `updateTgDataOnce()`（进入监控频道 / 手动拉取），
   * 更新完成后才回拉 filters/channels 这两份**派生**读数。
   */
  const openSnapshotLoadedRef = useRef(false)
  const loadOpenSnapshot = useCallback(async () => {
    if (tgBroken || openSnapshotLoadedRef.current) return
    openSnapshotLoadedRef.current = true
    // 2026-12-03 用户 NG「Telegram 插件加载慢」：旧写法 await Promise.all 等五份
    // 全回执才 setState，最慢的 filters 把已返回的 channels/folders/tasks 一起拖住。
    // 改成每份请求自己 settle 就写自己的状态：请求仍各一次、仍并发，但不再有
    // 「最慢者决定首屏」的尾延迟。dialogs 由 fetchDialogs 自己回写状态。
    // dialogs 后端在缓存为空时会自己补一次扫描：这里不再发第二页 refresh
    // （BUG-1251 C1）。
    void fetchDialogs(false).catch(() => 0)
    void listTgMonitoredChannels()
      .then((rows) => {
        if (!rows) return
        lastKnownMonitored = rows
        setMonitoredList(rows)
      })
      .catch(() => {})
    // 自定义分组（含 pin 顺序）驱动组内频道置顶排序（BUG-196）。
    void listTgFolders()
      .then((rows) => {
        if (!rows) return
        lastKnownFolders = rows
        setFolders(rows)
      })
      .catch(() => {})
    void listTgMonitorFilters()
      .then((rows) => {
        if (rows) setFilters(rows)
      })
      .catch(() => {})
    void getCacheTask()
      .then((task) => {
        if (!task) return
        const sig = cacheTasksSignature(task.task, task.queued)
        if (sig === cacheTasksSigRef.current) return
        cacheTasksSigRef.current = sig
        setCacheTask(task.task)
        setQueuedTasks(task.queued)
      })
      .catch(() => {})
  }, [tgBroken, fetchDialogs])

  useEffect(() => {
    void loadOpenSnapshot()
  }, [loadOpenSnapshot])

  // 扫描中轮询（2.5s），直到后端扫描结束。
  useEffect(() => {
    if (!scanning) return
    const h = setTimeout(() => {
      // BUG-167：后台轮询失败静默（原文已记日志），不断轮询链、不弹全局 toast。
      void fetchDialogs(false).catch(() => {})
    }, 2500)
    return () => clearTimeout(h)
  }, [scanning, fetchDialogs, channels.length])

  const monitoredSet = useMemo(
    () => new Set(monitoredList.map((c) => c.channelId)),
    [monitoredList],
  )

  // ---- 第一栏上段：监控列表（本地真列表，不受网络影响） ----
  const monitoredRows = useMemo<MiddleChannel[]>(
    () =>
      monitoredList.map((m) => ({
        id: m.channelId,
        title: m.title,
        username: m.username,
        newCount: m.newCount,
        statFromAt: m.statFromAt,
        backfillUntil: m.backfillUntil,
        backfillBeforeId: m.backfillBeforeId,
        lastMessageId: m.lastMessageId,
        oldestMessageDate: m.oldestMessageDate,
        paused: m.paused ?? false,
      })),
    [monitoredList],
  )

  // ---- 第一栏下段：订阅分组（全部订阅 + 真实 folder；收藏由独立真源派生） ----
  const groupSections = useMemo(
    () => deriveSubscriptionSections(channels, { all: t('tg.navAll') }),
    [t, channels],
  )
  // M36：收藏是节头下方的常驻独立行，不是 folder 列表的一行（左栏仍恒 2 节）。
  const savedSection = useMemo(
    () => deriveSavedShortcut(savedChatId, t('tg.savedMessages')),
    [savedChatId, t],
  )

  const groupChannels = useMemo<MiddleChannel[]>(() => {
    if (groupMode === null) return []
    const base =
      groupMode === ALL_KEY
        ? channels
        : channels.filter((c) => c.folder === groupMode.slice(2))
    // 组内 pin 置顶：folder.channelIds 即 Telegram 的 pin 顺序（BUG-196 缺陷②）。
    // 仅自定义分组（f:<title>）内成立；「全部订阅」模式不按 pin 排序（语义本就只在分组内）。
    let ordered = base
    if (groupMode.startsWith('f:')) {
      const folderTitle = groupMode.slice(2)
      const folder = folders.find((f) => f.title === folderTitle)
      const order = folder ? new Map(folder.channelIds.map((id, idx) => [id, idx])) : null
      if (order && order.size > 0) {
        ordered = [...base].sort((a, b) => {
          const ai = order.has(a.id) ? (order.get(a.id) as number) : Number.MAX_SAFE_INTEGER
          const bi = order.has(b.id) ? (order.get(b.id) as number) : Number.MAX_SAFE_INTEGER
          return ai - bi // 同序（都未 pin）保持原相对顺序（稳定排序）
        })
      }
    }
    const q = search.trim().toLowerCase()
    if (q === '') return ordered
    return ordered.filter(
      (c) => c.title.toLowerCase().includes(q) || (c.username ?? '').toLowerCase().includes(q),
    )
  }, [groupMode, channels, search, folders])

  const activeGroup = useMemo(
    () => (groupMode === null ? undefined : groupSections.find((s) => s.key === groupMode)),
    [groupMode, groupSections],
  )

  /*
   * BUG-1190（2026-11-26 用户裁定）：默认落点就是 `channels`（「全部订阅」列表）。
   * TGM-03 曾在此按「数据驱动首落点」自动切到第一个监控频道，用户明确否定
   * （「现在打开怎么都是频道内容? 不是应该默认显示全部订阅 列表吗?」）。
   * 系统不代选频道：内容流只能由用户点频道行进入，见
   * `docs/design/decisions/tg-secondary-menu-2026-10-20.md` §9.1。
   */

  /*
   * TGM-03：上下文栏全局搜索（BUG-100）↔ `tgMode='search'` 的**单一闭环** effect。
   * 搜索框在顶部上下文栏（TgGlobalSearch 写 store 的 `committed`），主列按 tgMode
   * 分流 ⇒ 提交即进 'search' 瞬态模式，清词即退回进入前的那一屏。不用优先级链
   * （`activeFilter ? … : globalSearch ? …`）—— 那正是本轮删掉的东西。
   *
   * **为什么进场/撤场必须同一个 effect 且记 prevTgMode**（实测教训，曾在这里
   * 形成互撤环）：点左栏行离开搜索的那一拍，store 的 committed 还是旧值（清词
   * 的 setState 尚未落地），若只按「committed 非空 ⇒ 进 search」判，会立刻把
   * 用户拽回搜索模式，下一拍 exit 又弹回进搜索前的频道 ⇒ 用户点分组行永远
   * 出不去（M6 探针抓到的就是这个环）。按「上一拍确实是 search」区分
   * 「主动进搜索」与「被点行带出搜索」，环才断。
   */
  const prevTgModeRef = useRef<TgMode>(tgMode)
  useEffect(() => {
    const prev = prevTgModeRef.current
    prevTgModeRef.current = tgMode
    /*
     * BUG-1190：从瞬态被其它入口带离（筛选中点分组行、搜索中点频道行）时，
     * `exitTransient` 不会被调用，`preTransientModeRef` 会接着旧值；下一次搜索
     * 清词就回到旧屏而不是当前屏。非瞬态落地即清引用；正常退出本分支无副作用
     * （`exitTransient` 已清成 null）。
     */
    if (
      tgMode !== 'search' &&
      !tgMode.startsWith('filter:') &&
      (prev === 'search' || prev.startsWith('filter:'))
    ) {
      preTransientModeRef.current = null
    }
    if (prev === 'search' && tgMode !== 'search') {
      // 被其它入口带出搜索（点左栏行/规则）⇒ 清掉搜索词，断掉回拉
      if (globalSearch) clearGlobalSearch()
      return
    }
    if (globalSearch) {
      // BUG-670（选项 B）：过滤态下有词时搜索优先于过滤面板。旧 `tgFilterId === null`
      // 守卫把过滤态下的搜索词吞掉（输入框有字、列表无反应）。现改为有词即进 search；
      // 清词回退由本 effect 末支 exitTransient 触发，渲染层降回过滤面板（tgFilterId 仍在）。
      if (tgMode !== 'search') enterTransient('search')
    } else if (tgMode === 'search') {
      exitTransient()
    }
  }, [globalSearch, tgMode, tgFilterId, onTgModeChange, clearGlobalSearch])

  const selectedMonitored = selectedId !== null && monitoredSet.has(selectedId)
  const selectedChannel = useMemo(
    () =>
      selectedId === null
        ? undefined
        : (monitoredRows.find((c) => c.id === selectedId) ??
          channels.find((c) => c.id === selectedId)),
    [selectedId, monitoredRows, channels],
  )

  /**
   * 缓存状态统一（v0.4.3）：按频道拉 DB 已缓存快照合并进 downloadedPaths。
   * DB 为唯一真相源——feed/翻页后合并，刷新后状态准确；未监控频道（在线流）
   * 也能正确显示缓存状态。快照中不存在的条目会移除（另一视图清除后同步回退）。
   */
  const applyStoredSnapshot = useCallback(
    async (chatId: number, monitored: boolean, msgs: (TgStoredMessage | TgMediaItem)[]) => {
      try {
        const dl = await listTgDownloaded(chatId)
        setDownloadedPaths((prev) => {
          const m = new Map(prev)
          for (const it of msgs) {
            const msgId = monitored ? (it as TgStoredMessage).messageId : (it as TgMediaItem).id
            const key = monitored
              ? `s-${(it as TgStoredMessage).channelId}-${msgId}`
              : `l-${chatId}-${msgId}`
            const p = dl[String(msgId)]
            if (p) m.set(key, p)
            else m.delete(key)
          }
          return m
        })
        // 字节快照已回来：单源事实到位，解除「任务终态 → 快照」过渡窗的旧态持有
        //（BUG-170）。此前的任何持有都只到这一刻为止。
        awaitingSnapshotRef.current = false
      } catch {
        // 快照失败不阻塞浏览，保持现状
      }
    },
    [],
  )

  // ---- 缓存任务：读服务端状态（刷新/切页后由此恢复，不再依赖页面内存） ----

  /** 活跃任务（queued/running）；`interrupted` 属已结束（进程崩溃遗留），不参与轮询。 */
  const activeTask =
    cacheTask && (cacheTask.status === 'queued' || cacheTask.status === 'running')
      ? cacheTask
      : null

  /**
   * 「正在写盘」的消息号集合——已被 `entryStateFor`（单源派生，BUG-170）取代：
   * 状态只从 `deriveEntryState` 出，不再由本集合在渲染点拼接。保留注释说明
   * 演进史，集合本身删除以免出现第二套「缓存中」判据。
   */

  /** 整组缓存进度（键与渲染处一致：`a-{chatId}-{groupId}`；单飞下至多一项 running + 若干排队）
   *  BUG-181：排队组以 `queued:true` 进表（呈现「排队中」）；running 组带条目内字节。 */
  const albumProgress = useMemo(() => {
    const m = new Map<string, AlbumProgress>()
    if (activeTask && activeTask.groupId !== undefined && activeTask.groupId !== null) {
      m.set(`a-${activeTask.chatId}-${activeTask.groupId}`, {
        done: activeTask.done,
        total: activeTask.total,
        itemBytes: activeTask.itemBytes,
        itemBytesTotal: activeTask.itemBytesTotal,
      })
    }
    for (const q of queuedTasks) {
      if (q.groupId === undefined || q.groupId === null) continue
      const k = `a-${q.chatId}-${q.groupId}`
      if (!m.has(k)) m.set(k, { done: 0, total: q.total, queued: true })
    }
    return m
  }, [activeTask, queuedTasks])

  /** 单条任务的条目内字节（BUG-181）：单条 running 时把字节映射到它的消息号上 */
  const singleProgress = useMemo(() => {
    const m = new Map<number, { itemBytes?: number; itemBytesTotal?: number }>()
    if (
      activeTask &&
      activeTask.status === 'running' &&
      activeTask.messageIds.length === 1
    ) {
      m.set(activeTask.messageIds[0], {
        itemBytes: activeTask.itemBytes,
        itemBytesTotal: activeTask.itemBytesTotal,
      })
    }
    return m
  }, [activeTask])

  /**
   * 条目呈现状态**单源派生**（BUG-170）：气泡/相册的「未缓存/缓存中/已缓存/
   * 缺字节/失败」一律走 [`deriveEntryState`]，禁止在渲染点重写
   * `Boolean(downloaded || path)` 一类的三源拼接。
   *
   * 输入映射：字节真值 = `downloadedPaths`（后端 `downloaded_map` 已按磁盘探测
   * 过滤，Presence 即真值）；任务态 = 覆盖该消息的 `cacheTask`（含终态——失败
   * 信号全靠它）；过渡窗 = `awaitingSnapshotRef`（任务终态 → 快照到达之间持有旧态）。
   */
  const entryStateFor = useCallback(
    (item: FeedItem): EntryState => {
      const taskStatus = cacheTask &&
        cacheTask.chatId === item.chatId &&
        cacheTask.messageIds.includes(item.messageId)
          ? cacheTask.status
          : // BUG-181：不在当前任务里时看排队覆盖——入队第二组的下一拍即点亮
            // 「排队中」，不再被打回「未缓存」（呈现为「无法添加」的根因）。
            queuedTasks.some(
              (q) => q.chatId === item.chatId && q.messageIds.includes(item.messageId),
            )
            ? 'queued'
            : null
      const prev = entryStateHoldRef.current.get(item.key) ?? null
      const next = deriveEntryState({
        bytesPresence: downloadedPaths.has(item.key) ? 'present' : undefined,
        taskStatus,
        downloadedFlag: item.downloaded,
        kind: item.type,
        source: 'tg',
        prev,
        factPending: awaitingSnapshotRef.current,
      })
      entryStateHoldRef.current.set(item.key, next)
      return next
    },
    [cacheTask, queuedTasks, downloadedPaths],
  )

  /**
   * 轮询签名：id/status/done/currentId/itemBytes/queued/error 任一变化才算
   * 「状态真的变了」（BUG-181：itemBytes 进了签名，长条目下载期间每拍都触发
   * 重渲染，字节进度才可见）。快照返回新对象但内容没变（下载一条要几秒，
   * 5s 轮询绝大多数是空转）时**直接跳过 setState**——零重渲染。
   * 这是流畅度规则「等值短路」的落点。
   */
  const cacheTasksSigRef = useRef('')
  const refreshCacheTasks = useCallback(async () => {
    try {
      const { task, queued } = await getCacheTask()
      const sig = cacheTasksSignature(task, queued)
      if (sig === cacheTasksSigRef.current) return
      cacheTasksSigRef.current = sig
      setCacheTask(task)
      setQueuedTasks(queued)
    } catch {
      // 任务查询失败不影响浏览；下次轮询/操作会重试
    }
  }, [])

  /*
   * BUG-1251：原「挂载即拉一次」已并入 loadOpenSnapshot()（五个只读端点同批）。
   * refreshCacheTasks 只服务后续显式事件，不再是第二条打开链。
   */

  /**
   * BUG-505：任务进度**不再由本组件定时器驱动**。
   *
   * 旧实现是「有活跃任务就每 5s 拉一次 /api/tg/cache/tasks」，而 daemon 侧
   * 另有 activity 聚合探测、下载域还有自己的轮询 —— 同一批任务被几条链以
   * 不同节奏重复拉。BUG-520 / M-P0 起：`activity` 事件携带差分载荷，store
   * 单点合并，**只有 cache 侧行变化/健康翻转**才递增 `cacheRev` —— 引擎
   * 下一个普通文件不再牵动 TG 面板回拉（那是 activityRev 的语义，此处弃用）。
   *
   * 保留首拉：切进面板/刷新后要立刻恢复「缓存中 n/N」与已完成标记。
   */
  /**
   * BUG-777：任务视图由 activityRows 纯派生（见下方 effect）。cacheRev 的旧职责
   * 「变化 ⇒ 回拉 cache/tasks」已删除（活跃期 1 req/s 违规）；它只剩
   * useIngestGroups 等其它消费方，本组件不再订阅。
   */
  const activityRows = useStore((s) => s.activityRows)
  /**
   * BUG-777（2026-11-04 用户裁定「后端底层处理差分逻辑，前端无意图渲染操作」）：
   * 任务视图改由 **activityRows 纯派生** —— cache 行差分（SSE activity 载荷）
   * 已带全部字段（daemon 投影补齐 currentId/progressBytes/progressAt/…，BUG-777），
   * 行合并 → 派生 → 渲染，**零请求**。此前的
   * 「cacheRev 变化 ⇒ GET /api/tg/cache/tasks 全量回拉」在任务进行中是每秒一次
   * （itemBytes 每拍变），直接违反 data-refresh §0.2/§0.3 —— 那条 effect 整体删除。
   *
   * 派生规则与 `GET /api/tg/cache/tasks` 的单飞语义逐字一致：
   * running → 当前任务；无 running → 最老 queued；再无 → 最近一条已结束（终态呈现）。
   * `refreshCacheTasks` 仅保留显式刷新触发（挂载首拉 = 跨视图切回 §0.3③、
   * 缓存管理面板关闭、用户操作后）——进行中的速率必须为 0。
   */
  /**
   * BUG-777：任务视图由 activityRows 纯派生（见下方 effect）。cacheRev 的旧职责
   * 「变化 ⇒ 回拉 cache/tasks」已删除（活跃期 1 req/s 违规）；它只剩
   * useIngestGroups 等其它消费方，本组件不再订阅。
   */
  useEffect(() => {
    if (tgBroken) return
    const cacheRows = Object.values(activityRows).filter((r) => r.kind === 'cache')
    if (cacheRows.length === 0) return
    const byStatus = (s: string) => cacheRows.filter((r) => r.status === s)
    const running = byStatus('running')
    const queuedRows = byStatus('queued').sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    const doneRows = cacheRows
      .filter((r) => !['queued', 'running'].includes(r.status))
      .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))
    const picked = running[0] ?? queuedRows[0] ?? doneRows[0]
    if (!picked) return
    const numericId = Number(picked.id.replace(/^tg:/, ''))
    const groupIdFromKey = picked.itemKey?.startsWith('g:')
      ? picked.itemKey.split(':')[2]
      : undefined
    const task: TgCacheTask = {
      id: numericId,
      chatId: picked.chatId ?? 0,
      groupId: picked.groupId ?? groupIdFromKey,
      itemKey: picked.itemKey ?? picked.groupKey,
      messageIds: picked.messageIds ?? [],
      total: picked.total,
      done: picked.done,
      status: picked.status as TgCacheTask['status'],
      currentId: picked.currentId ?? undefined,
      error: picked.error ?? undefined,
      createdAt: picked.createdAt ?? 0,
      updatedAt: picked.updated_at,
      itemBytes: picked.itemBytes,
      itemBytesTotal: picked.itemBytesTotal,
      progressAt: picked.progressAt ?? undefined,
      progressBytes: picked.progressBytes ?? undefined,
      progressBytesTotal: picked.progressBytesTotal ?? undefined,
      priority: picked.priority,
    }
    const queued: TgQueuedTask[] = queuedRows
      .filter((r) => picked.id !== r.id)
      .map((r) => ({
        id: Number(r.id.replace(/^tg:/, '')),
        chatId: r.chatId ?? 0,
        groupId: r.groupId ?? (r.itemKey?.startsWith('g:') ? r.itemKey.split(':')[2] : undefined),
        messageIds: r.messageIds ?? [],
        total: r.total,
      }))
    const sig = cacheTasksSignature(task, queued)
    if (sig === cacheTasksSigRef.current) return
    cacheTasksSigRef.current = sig
    setCacheTask(task)
    setQueuedTasks(queued)
  }, [activityRows, tgBroken])
  /**
   * BUG-507 / BUG-708：监控面板的开关在 store（按钮在 `ContextBar` 的 root 标题右槽，
   * 内容在这里渲染）。关掉面板的唯一动作入口有两个：点遮罩、点某一行
   * （进频道后不需要再看面板）。
   */
  /**
   * BUG-777：cacheRev 不再驱动任何回拉（差分直达）。仅缓存管理面板**关闭**时
   * 拉一次（跨视图切回 = §0.3③ 合法触发；面板自身打开时它有自己的数据链）。
   */
  const monitorMenuOpen = useStore((s) => s.tgMonitorMenuOpen)
  const setMonitorMenuOpen = useStore((s) => s.setTgMonitorMenuOpen)
  const historyMenuOpen = useStore((s) => s.tgHistoryMenuOpen)
  const setHistoryMenuOpen = useStore((s) => s.setTgHistoryMenuOpen)
  const cacheManagerWasOpenRef = useRef(false)
  useEffect(() => {
    // 只有「开 → 关」这一次状态边沿才算显式刷新；首次挂载的那份读已由
    // loadOpenSnapshot() 发出，StrictMode 双挂载不再重复请求（BUG-1251 C1）。
    if (!tgBroken && cacheManagerWasOpenRef.current && !cacheManagerOpen) {
      void refreshCacheTasks()
    }
    cacheManagerWasOpenRef.current = cacheManagerOpen
  }, [tgBroken, cacheManagerOpen, refreshCacheTasks])

  /** feed 最新值（供不依赖 feed 身份的进度刷新读取） */
  const feedRef = useRef<FeedItem[]>([])
  useEffect(() => {
    feedRef.current = feed
  }, [feed])

  /** 任务终态触发一次「已缓存」快照刷新（▶ 及时出现）。
   *  设计裁定：进度变化**绝不**派发重请求——1s 恰好 1 个 cache/tasks 轮询，
   *  全量 downloaded 清单只在任务收尾时拉一次。多任务排队时逐个触发。 */
  const prevTaskRef = useRef<{ id: number; status: string } | null>(null)
  useEffect(() => {
    const prev = prevTaskRef.current
    prevTaskRef.current = cacheTask ? { id: cacheTask.id, status: cacheTask.status } : null
    const wasActive = prev && (prev.status === 'queued' || prev.status === 'running')
    const isTerminal =
      !!cacheTask &&
      (cacheTask.status === 'done' ||
        cacheTask.status === 'failed' ||
        cacheTask.status === 'cancelled' ||
        cacheTask.status === 'interrupted')
    // 同一任务从活跃 → 终态：收尾刷一次；新任务开始（id 变化）不刷。
    const terminalInPlace = !!(
      cacheTask &&
      wasActive &&
      isTerminal &&
      prev.id === cacheTask.id
    )
    /*
     * BUG-1147 → BUG-1223：这里原本自己作废剧集目录/详情缓存，但本组件只在 TG
     * 视图挂载；用户停在媒体库时任务照样完成，写事件的后果没人处理。缓存失效与
     * media-changed 广播已上移到 store 的常驻 activity 消费者（唯一真源），
     * 不受当前视图影响。本 effect 只保留「终态 ⇒ 拉一次已下载快照」的局部职责。
     */
    const src = feedSourceRef.current
    if (!src || !cacheTask || !terminalInPlace) return
    // BUG-170：终态事件本身不是字节事实——先进入过渡窗（持旧态），
    // 直到下方快照落库（awaitingSnapshotRef 复位）才允许状态前进。
    awaitingSnapshotRef.current = true
    let cancelled = false
    void (async () => {
      try {
        const dl = await listTgDownloaded(src.chatId)
        if (cancelled) return
        setDownloadedPaths((m) => {
          const next = new Map(m)
          for (const it of feedRef.current) {
            const p = dl[String(it.messageId)]
            if (p) next.set(it.key, p)
            else next.delete(it.key)
          }
          return next
        })
        // 快照落库：单源事实到位，解除过渡窗持有。
        awaitingSnapshotRef.current = false
      } catch {
        // 快照失败不阻塞浏览
      }
    })()
    return () => {
      cancelled = true
    }
  }, [cacheTask])

  /** 任务失败必须显式告知（此前失败只留在前端 catch 里，刷新后连痕迹都没有）。
   *  BUG-483：横幅是**事件**，任务快照是**状态**。挂载恢复的快照里会带着早已终态的
   *  历史 failed 任务，旧实现把它重放成新鲜事件 ⇒ 每次进 TG 插件都弹一次旧失败横幅
   *  （reportedFailuresRef 每次挂载都是新 Set，跨挂载零去重能力）。判据 = 事件新鲜度：
   *  只有失败发生在本面板实例挂载之后（updatedAt 晚于挂载时刻）才打断用户；历史失败
   *  由任务行/缓存管理面板持久呈现（状态呈现），信息不丢、不再重放。 */
  const panelMountedAtRef = useRef<number>(Math.floor(Date.now() / 1000))
  useEffect(() => {
    if (!cacheTask || cacheTask.status !== 'failed') return
    if (cacheTask.updatedAt <= panelMountedAtRef.current) return
    if (reportedFailuresRef.current.has(cacheTask.id)) return
    reportedFailuresRef.current.add(cacheTask.id)
    const raw = cacheTask.error ?? ''
    // 原文只进日志（`describeTgFailure` 是纯函数，不留痕 —— 避免同一条原因被记两遍）。
    logTgReason(raw, 'tg-task')
    setError(describeTgFailure(raw, t))
  }, [cacheTask, setError, t])


  // v0.4.3：分组内订阅频道可直接点进内容页（在线流浏览）；监控频道仍走本地真列表。
  // （搜索词为全局状态，切频道时保留——结果视图跨频道，无需串台清理。）

  // 全局监控查找：`committed` 由 `TgGlobalSearch` 防抖 300ms 写入，本面板只负责查询
  useEffect(() => {
    if (!globalSearch) {
      setGlobalHits([])
      setGlobalSearching(false)
      return
    }
    // 关键词变了 → 结果集换了，上一轮展开的那些可能已不在列表里（BUG-151）。
    // 收起而不按 ref 保留：留着会出现「没有一行是展开态，却记着展开键」的悬空状态。
    setExpandedHits(new Set())
    let cancelled = false
    setGlobalSearching(true)
    searchTgMonitorMessages(globalSearch)
      .then((hits) => {
        if (!cancelled) setGlobalHits(hits)
      })
      .catch((e) => {
        // BUG-167：搜索是后台查询流，失败静默（结果区为空即信号）；
        // 瞬时传输错误不升级为全局「无法连接」断言与连接灯矛盾。原文已记日志。
        if (!cancelled) console.error('[tg] global search failed', e)
      })
      .finally(() => {
        if (!cancelled) setGlobalSearching(false)
      })
    return () => {
      cancelled = true
    }
  }, [globalSearch, setError, setGlobalHits, setGlobalSearching])

  /*
   * 2026-11-02 二报（BUG-667 纠偏）：`playableHits` / `sameKindOfHits` /
   * `onGlobalHitPreview` 整组删除。
   *
   * 上一轮把它们留着、只给按钮加条件（未落盘才显示「在线播放」），方向是错的：
   * 用户要的是**搜索结果里没有播放入口**，不是「换一个更窄的条件」。这一组代码
   * 的唯一用途就是那颗按钮，所以它必须跟着按钮一起消失，否则「删了入口、留了通路」
   * 迟早会被人重新接上。
   *
   * 内容仍然可以播 —— 走气泡自己的动作（`bubbleMeta`：已落盘 = 「播放」）。
   * 搜索结果的职责是「告诉你有什么、在哪」，不是播放器。
   */

  /** 命中按频道分组（保持时间倒序的频道首次出现顺序） */
  const globalGroups = useMemo(() => {
    const map = new Map<string, typeof globalHits>()
    for (const h of globalHits) {
      const k = h.channelTitle || `#${h.channelId}`
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(h)
    }
    return [...map.entries()]
  }, [globalHits])

  useEffect(() => {
    if (selectedId === null) {
      setFeed([])
      setHasMore(false)
      feedSourceRef.current = null
      return
    }
    const chatId = selectedId
    const monitored = monitoredSet.has(chatId)
    feedSourceRef.current = { chatId, monitored }
    let cancelled = false
    setFeedLoading(true)
    setFeed([])
    setFeedError(null)
    setHasMore(true)
    setPendingNew(0)
    stickBottomRef.current = true
    // BUG-305：切频道即清高亮 —— 上一条频道的定位高亮不该跟到新频道来
    // （新频道的定位由 locateReq 重新驱动，见下方定位循环）。
    setHighlightKey(null)
    void (async () => {
      try {
        if (monitored) {
          const page = await listTgMonitorMessages(chatId, {
            limit: PAGE_SIZE,
            tag: activeTag ?? undefined,
          })
          if (cancelled) return
          setFeed(page.items.map(fromStored).reverse())
          setHasMore(page.hasMore)
          void applyStoredSnapshot(chatId, true, page.items)
        } else {
          const page = await listTgMessages(chatId, { limit: PAGE_SIZE })
          if (cancelled) return
          setFeed(page.items.map((m) => fromLive(chatId, m)).reverse())
          setHasMore(page.hasMore)
          void applyStoredSnapshot(chatId, false, page.items)
        }
      } catch (e) {
        // BUG-167：内容流加载失败 → 面板内联提示（可重试的局部失败），
        // 不再升级为全局 toast——可用性唯一真相源是引擎横幅与三处连接灯。
        if (!cancelled)
          setFeedError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setFeedLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // monitoredSet 身份随监控列表变化，增删监控后自动重载；
    // feedReloadTick 为提示条点击的显式刷新。
  }, [selectedId, monitoredSet, feedReloadTick, applyStoredSnapshot, activeTag])

  /**
   * BUG-099：标签筛选是**频道内坐标** —— 切频道即清空。
   *
   * 与 BUG-305「切频道清定位高亮」同一纪律：跨频道携带的筛选态必然错
   * （频道 A 的 `#剧名` 在频道 B 里没有意义，留着只会得到一张空流）。
   */
  useEffect(() => {
    setActiveTag(null)
  }, [selectedId])

  // 监控频道内容新鲜度：消息流本地满页即不回网，若没有任何主动同步动作，
  // 停留在面板里永远看不到新内容（BUG-038）。这里补上「内容即监控点」的主动轮：
  // 进入监控频道立即触发一轮全局增量同步，停留期间每 60s 一轮；
  // 同步到新条目不粗暴重载（会拽走滚动位置），累计进「有新内容」提示条。
  // 范围的更动（BUG-437）：`selectedId` 只在 `channel:<id>` 模式下有值，而看筛选规则时
  // `tgMode='filter:<id>'` ⇒ `selectedId` 恒为 null ⇒ 原守卫直接 return ⇒ **停在规则
  // 视图里一轮同步都不跑**，规则命中数与命中列表双双冻结（只能退出重进）。
  // 现在「选中了监控频道」**或**「正在看某条筛选规则」都跑这轮同步。
  useEffect(() => {
    if (selectedId === null && tgFilterId === null) return
    if (selectedId !== null && !monitoredSet.has(selectedId)) return
    let cancelled = false
    const run = async () => {
      try {
        const r = await updateTgDataOnce()
        if (!cancelled && r.added > 0) {
          setPendingNew((n) => n + r.added)
          // 新内容可能命中筛选规则、也会抬高未读徽标 ⇒ 两个数字都要跟着走，
          // 否则用户看到的是「同步完了但数字没动」。
          // 直接调 API 而不复用 refreshMonitored/refreshFilters：那两个 useCallback
          // 声明在本 effect **之后**，写进依赖数组会在渲染期踩 TDZ。
          void listTgMonitorFilters()
            .then((f) => {
              if (!cancelled) setFilters(f)
            })
            .catch(() => {})
          void listTgMonitoredChannels()
            .then((m) => {
              if (!cancelled) setMonitoredList(m)
            })
            .catch(() => {})
        }
      } catch {
        // 同步失败不打扰内容浏览（服务不可达时面板顶部已有整体提示）
      }
    }
    void run()
    /*
     * BUG-505：60s 的前端轮询已删 —— orig-tg 的 monitor 自己每 30s 跑一轮增量
     * 同步（`monitor.rs`），前端再排一条 60s 只是同一件事的第二个驱动者，
     * 且两条节奏互不知情（用户原话「为什么那么多轮询」）。
     * 前端只在**进入时**跑一轮（补足「刚切进来」的新鲜度），其余交给后台；
     * 新内容入库会经 daemon 的 activity 事件回来，未读数照样跟着走。
     */
    return () => {
      cancelled = true
    }
    // BUG-437：计入规则视图 —— 切进/切出规则都要重挂（节拍恒定，不留陈旧闭包）。
  }, [selectedId, monitoredSet, tgFilterId])

  // 滚到底 / prepend 锚定（在 DOM 更新后同步执行，避免闪烁）。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (stickBottomRef.current && !feedLoading) {
      el.scrollTop = el.scrollHeight
      stickBottomRef.current = false
    }
    if (prependAnchorRef.current !== null) {
      const prev = prependAnchorRef.current
      el.scrollTop = el.scrollHeight - prev
      prependAnchorRef.current = null
    }
  }, [feed, feedLoading])

  // BUG-352：原「feed 图片逐个 by-ref 查是否已入库」的 effect 已删除 —— 图片的入库
  // 状态由字节真值与任务态派生，不需要第二套查询账本（也顺带去掉首屏 N+1 → 批量
  // 请求那一整条链）。

  /** 滚到顶部：按当前最旧消息 id 加载更早一页并 prepend */
  const loadOlder = useCallback(async (): Promise<boolean> => {
    const src = feedSourceRef.current
    // BUG-364：返回值 = 「这一轮是否真的发起了一次翻页」。定位循环据此计预算：
    // 面板未就绪（feed 空）/ 上一页仍在途 / 已无更多历史时的早退是**空转**，
    // 旧实现里这些空转也消耗 `LOCATE_MAX_PAGES` 预算 —— 冷面板下 300ms×20≈6s
    // 就烧光 20 页，而首屏要 4–19s 才到，循环在「加载媒体中…」的同屏里误报
    // `tg.locateFailed`。现在空转不计数，预算只对真实翻页生效。
    if (!src || loadingOlder || !hasMore || feed.length === 0) return false
    setLoadingOlder(true)
    prependAnchorRef.current = scrollRef.current?.scrollHeight ?? 0
    const oldest = feed[0].messageId
    try {
      if (src.monitored) {
        const page = await listTgMonitorMessages(src.chatId, {
          limit: PAGE_SIZE,
          beforeId: oldest,
          tag: activeTag ?? undefined,
        })
        const older = page.items.map(fromStored).reverse()
        setFeed((prev) => mergeFeed(older, prev))
        setHasMore(page.hasMore)
        void applyStoredSnapshot(src.chatId, true, page.items)
      } else {
        const page = await listTgMessages(src.chatId, {
          limit: PAGE_SIZE,
          beforeId: oldest,
        })
        const older = page.items.map((m) => fromLive(src.chatId, m)).reverse()
        setFeed((prev) => mergeFeed(older, prev))
        setHasMore(page.hasMore)
        void applyStoredSnapshot(src.chatId, false, page.items)
      }
    } catch (e) {
      // BUG-167：滚动触发的翻页失败静默（原文已记日志）；失败后可再次滚动重试，
      // 不弹全局 toast 与连接灯矛盾。
      prependAnchorRef.current = null
      console.error('[tg] load older failed', e)
    } finally {
      setLoadingOlder(false)
    }
    // 翻页已发起（哪怕后端失败）—— 对定位循环记一次真实预算，防无限重试。
    return true
  }, [feed, loadingOlder, hasMore, setError, applyStoredSnapshot, activeTag])

  /*
   * BUG-305：定位循环要读「最新一版」的 hasMore 与 loadOlder —— 它按 interval
   * 轮询，闭包若捕获旧值会对着上一页的 hasMore 翻页（陈旧闭包）。用 ref 转发，
   * 每体渲染更新一次，值永远是最新的，而 loadOlder 的身份不必进 effect 依赖
   * （否则每翻一页 feed 变、loadOlder 变、定位循环重启，永远找不到东西）。
   */
  const hasMoreRef = useRef(hasMore)
  hasMoreRef.current = hasMore
  const loadOlderRef = useRef(loadOlder)
  loadOlderRef.current = loadOlder
  // BUG-364：定位循环的「面板就绪」判据 —— 首屏已落定**且**有内容（或确认无更多）。
  // 渲染期镜像（与 hasMoreRef 同款）：切频道后 feedLoading=true ⇒ 未就绪，循环
  // 只等待不翻页；首屏到达（或频道确实为空 / 加载失败已由 feedErrorRef 另行处理）
  // 后才进入翻页。冷面板首屏 4–19s 的窗口由此不再烧预算。
  const feedReadyRef = useRef(false)
  feedReadyRef.current = !feedLoading && (feed.length > 0 || !hasMore)
  // BUG-364：面板内联加载失败（BUG-167 的面板内提示）—— 定位循环见到即如实
  // 中止并 surfaced 该失败，绝不把「面板没加载出来」说成「消息找不到」。
  const feedErrorRef = useRef(feedError)
  feedErrorRef.current = feedError

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    if (el.scrollTop < 40) void loadOlder()
  }, [loadOlder])

  // ---- 内容流相册聚合：相邻同 groupId 的消息合并为一个相册气泡（v0.4.2） ----
  const albumUnits = useMemo(() => groupAlbums(feed), [feed])

  /**
   * BUG-950：播放序列 = **当前这组数据**（相册单元），不是整份频道 feed。
   *
   * 旧实现 `feed.filter(isSameKind)` 把「浏览面一次可滚范围」当成「播放面一次播放范围」：
   * 播放页右栏因此变成整份 TG 视频数据列表（用户截图 `22/31`），且 `loadOlder` 越滚
   * 条数越多 —— 同一条视频在不同滚动位置打开会得到不同长度的「选集」。用户口径
   * （2026-11-13）：「播放应该是干净的……进入后应该最多获取当前这组数据视频的播放内容」。
   *
   * `albumUnits`（`groupAlbums`，`domains/tg/playbackSequence.ts`）已按 `(chatId, groupId)`
   * 给出当前组边界，此前只接了气泡渲染与入库，未接播放序列。`createPlaybackSequence` 用
   * `key → unit` 反查把点击项定位回它所属的单元；无 `groupId` 的单条媒体天然自成一单元。
   *
   * 保留 BUG-150 的同型约束：单元内也只留与点击项同呈现态的条目（video/audio 一组、
   * photo 一组），并排除 `file` / `text`（`isPlayable`）。实现体不在本文件内联，
   * 验收脚本 `verify/accept_tg_playback_sequence_bug950.cjs` 直接加载同一模块做真数据断言。
   *
   * ★ 用户 2026-11-13 裁定撤销 BUG-137「跨相邻单元连播」：走到组内最后一张不再
   * 翻到下一个相册 / 单发。BUG-137 旧实体保持 CLOSED 不改档、不重开，能力变更只记在
   * BUG-950；`specs/feature-tg.md §4.2 / §6` 是本判据的唯一真源。
   */
  const playbackSequence = useMemo(
    () => createPlaybackSequence<FeedItem>(albumUnits),
    [albumUnits],
  )

  /**
   * 打开内置播放器并带上**当前组**的播放序列（BUG-950 承接原 BUG-137 的入口统一）。
   *
   * 三处入口（气泡预览 / 相册预览 / album-open）都汇到这里，统一按「点击项在当前组
   * 同型序列中的真实位置」给 `index`（BUG-150：序列必须同型，`MediaViewer` 内部按 kind
   * 再分流只保证不跨型连播，管不住序列本身混型）。播放页右栏只画这份 `items`
   * （`ui-entries.md:189` 单一真源），不会变成整份频道 feed。
   *
   * 点击项本身不可播（`file` / `text`）时它不在序列里 —— 此时退回调用方给的兜底列表
   * （单条或本相册），**不拿 0 顶上去**：那会打开另一条，等于谎报位置（BUG-231）。
   */
  const openPlayable = useEvent(
    (item: FeedItem | undefined, fallback: FeedItem[], fallbackIndex: number) => {
      const seq = playbackSequence(item)
      const idx = item ? seq.findIndex((u) => u.key === item.key) : -1
      // BUG-231：播放器标题必须是**内容标题**（条目 caption），绝不能是频道名 ——
      // 用户裁定「要求是记录标题，不是频道；现在是显示频道，完全不知道内容」。
      // 此前两处都传 `selectedChannel?.title`，频道消息流点播时播放器标题栏
      // 永远是频道名。频道名属于第一栏的频道列表，不进播放器标题。
      const contentTitle = item?.caption?.trim() || undefined
      if (!item || idx < 0) {
        openViewer({
          title: contentTitle,
          index: fallbackIndex,
          items: toViewerItems(fallback),
        })
        return
      }
      openViewer({ title: contentTitle, index: idx, items: toViewerItems(seq) })
    },
  )

  /**
   * 归一化 feed 条目 → 全局播放器条目（已缓存走本地流并带在线降级，未缓存直连在线流）。
   *
   * BUG-726：**只放可播项**。`ViewerItem.kind` 不含 `text`（纯文本没有可呈现的字节），
   * 而调用方给的 `fallback` 可能混进它 —— 过滤发生在这里，索引由调用方按过滤后的
   * 序列重新算（`openPlayable` 已经只用 `playbackSequence` 的结果，过滤是幂等的）。
   *
   * BUG-951：显式声明投递形态。未缓存条目走 `/api/tg/file/...`，是 MTProto 边拉边投
   * 并按 `delivery_bps` 限速的**远程在线流**；首字节 / moov 建轴都可能晚到，播放器
   * 不得把它当成「本地文件没出帧」。禁止让播放器靠 URL 或 `chatId` 猜来源。
   */
  const toViewerItems = (unit: FeedItem[]) =>
    unit
      .filter(isPlayable)
      .map((u) => {
        const local = downloadedPaths.get(u.key)
        return {
          key: u.key,
          chatId: u.chatId,
          messageId: u.messageId,
          kind: u.type as 'photo' | 'video' | 'audio' | 'file',
          caption: u.caption,
          src: local ? tgLocalFileUrl(u.chatId, u.messageId) : tgFileUrl(u.chatId, u.messageId),
          fallbackSrc: local ? tgFileUrl(u.chatId, u.messageId) : undefined,
          delivery: (local ? 'local' : 'online') as 'local' | 'online',
          // 本地文件失败时回退到 `/api/tg/file/...`，那条是在线流（BUG-951）。
          fallbackDelivery: (local ? 'online' : undefined) as 'online' | undefined,
          // BUG-253：真源总时长随条目下发，播放器据此显示正确总数。
          duration: u.duration,
          /* BUG-490：缩略图当海报 —— 统一播放器首帧解析期间显示它，而不是一块纯黑。
             内联旧播放器时代这是 `<video poster>`，现在播放器换了，海报得跟着传。 */
          poster: tgThumbUrl(u.chatId, u.messageId),
        }
      })

  // ---- 监控增删（本地乐观更新 + 后端持久化） ----
  const refreshMonitored = useCallback(async () => {
    try {
      setMonitoredList(await listTgMonitoredChannels())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [setError])

  const addMonitor = async (ch: MiddleChannel) => {
    try {
      await addTgMonitoredChannel({ channelId: ch.id, title: ch.title, username: ch.username })
      await refreshMonitored()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const removeMonitor = async (id: number) => {
    try {
      await removeTgMonitoredChannel(id)
      await refreshMonitored()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * BUG-1251 ③：暂停 ≠ 取消监控。后端只翻 paused 列，不删行、不删游标；
   * 本地写后回拉真值，避免界面自己猜一个「已暂停」却和库里不一致。
   */
  const toggleMonitorPaused = async (ch: MiddleChannel) => {
    try {
      await setTgMonitorPaused(ch.id, !ch.paused)
      await refreshMonitored()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 「从此重新统计」（BUG-1292，用户 2026-12-07 裁定 A）。
   *
   * 与点开归零的分工：点开是「我看过这个频道了」（每频道、随点随清）；这里是
   * 「把历史欠账一次性销掉，从现在起重新数」（全量、显式动作）。后端把各频道
   * 统计起点推到库内最新一条消息日期，写完回拉真值 —— 不在前端自己算一个起点，
   * 否则「界面显示已归零、库里还记着 4 万」的分叉会重现。
   */
  const resetStatOrigin = async () => {
    setStatResetBusy(true)
    try {
      await resetTgMonitorStat()
      await refreshMonitored()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setStatResetBusy(false)
    }
  }

  /**
   * 点开监控频道 = 已读（BUG-329）。
   *
   * 本地先把徽标归零（乐观），再让服务端推进该频道的已读游标。失败**不弹错**：
   * 这是一次后台尽力而为的记账，下一次拉监控列表会回到服务端的真值——
   * 不会出现「本地假归零、服务端永远记着」的分叉。
   */
  const openMonitored = useCallback(
    (id: number) => {
      // TGM-03：点监控行 = 互斥切入 `channel:<id>`（不再有第二份 selectedId/detail）
      cameFromListRef.current = null
      onTgModeChange(`channel:${id}`)
      // BUG-507：面板是「选一个频道」的入口，选完就该收起来 ——
      // 否则它会盖住刚打开的那条频道内容。
      setMonitorMenuOpen(false)
      setMonitoredList((prev) =>
        prev.map((c) => (c.channelId === id && c.newCount !== 0 ? { ...c, newCount: 0 } : c)),
      )
      void markTgChannelRead(id).catch(() => {
        // BUG-167 纪律：后台记账失败静默，不打脸连接灯。
      })
    },
    [onTgModeChange, setMonitoredList, setMonitorMenuOpen],
  )

  // ---- 文字筛选（BUG-329） ----
  const refreshFilters = useCallback(async () => {
    try {
      setFilters(await listTgMonitorFilters())
    } catch {
      // BUG-167：后台加载失败静默（顶部可用性横幅是唯一真相源）。
    }
  }, [])

  const addFilter = async () => {
    const keyword = filterDraft.trim()
    if (!keyword || filterAdding) return
    setFilterAdding(true)
    try {
      const label = filterLabelDraft.trim()
      await addTgMonitorFilter({ keyword, label: label || undefined })
      setFilterDraft('')
      setFilterLabelDraft('')
      setFilterDlgOpen(false)
      await refreshFilters()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setFilterAdding(false)
    }
  }

  /**
   * BUG-705：保存规则编辑（原地 PATCH，不是删了重建）。
   *
   * 只发改动过的字段 —— 标题没改就不传 `label`，免得把别处刚改的名字又写回去。
   * 关键词被别人占用时后端 409：这里译成人话，不把 HTTP 状态码丢给用户。
   */
  const saveFilterEdit = async () => {
    if (!filterEdit || filterAdding) return
    const label = filterEdit.label.trim()
    const keyword = filterEdit.keyword.trim()
    if (!label || !keyword) return
    const origin = filters.find((f) => f.id === filterEdit.id)
    const patch: { label?: string; keyword?: string } = {}
    if (!origin || origin.label !== label) patch.label = label
    if (!origin || origin.keyword !== keyword) patch.keyword = keyword
    if (Object.keys(patch).length === 0) {
      setFilterEdit(null)
      return
    }
    setFilterAdding(true)
    try {
      await updateTgMonitorFilter(filterEdit.id, patch)
      setFilterEdit(null)
      setToast(t('tg.filterSaved'))
      await refreshFilters()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg.includes('409') ? t('tg.filterKeywordTaken') : msg)
    } finally {
      setFilterAdding(false)
    }
  }

  /* BUG-1359：本次挂载内的规则顺序（首次进入为 null，由纯函数初始化）。 */
  const ruleSeqRef = useRef<RuleOrderState | null>(null)
  /*
   * 筛选节渲染派生（TGM-04）：
   * - `shownRules`：检索框过滤后的规则（纯客户端，量级 ≤ 几百）
   * - **K 折叠已删除（BUG-861，用户 2026-11-10 裁定）**：节内改成可滚动之后，
   *   滚动已经承担「看不到的和看得见的」，再叠一层折叠就是第二个冗余层级
   *   （要看第 9 条得先展开再滚）。原 K=8 的理由是「最矮窗口首屏预算」，
   *   该理由在可滚动之后不再成立。
   */
  const shownRules = useMemo(() => {
    /*
     * BUG-1275 / WM11（2026-12-04 用户第四轮 NG，推翻 BUG-1257 的「全量常驻」）：
     *
     * 用户原话：「收集规则 中的全部都是监听中的,这是常识」「已停止仍然存在,
     * 所有之前改的什么?」——`doneAt>0` 的规则不属于「收集规则」，它属于
     * 「收集规则历史」。两者是**同一份 filters 的互斥分区**，不是一个列表加一枚
     * 状态徽标：同一批规则在两个地方各渲染一遍，正是用户看到的重复与割裂。
     *
     * 保留 BUG-1257 真正要保的那条：`newHits===0` 是状态不是实体，**不得**据此隐藏
     * （否则活动列表 100% 空态）。这里只按 `doneAt` 分区，与 newHits 无关。
     */
    const q = filterQuery.trim().toLowerCase()
    const active = filters.filter((f) => !(f.doneAt && f.doneAt > 0))
    // 稳定顺序 + 新绿标前插（BUG-1359）：点击不参与排序，顺序只在规则增删与
    // 新绿标到达时变化。`deriveRuleOrder` 是纯函数，StrictMode 双调用幂等。
    const next = deriveRuleOrder(ruleSeqRef.current, active)
    ruleSeqRef.current = next
    const byId = new Map(active.map((f) => [f.id, f]))
    const ordered = next.order
      .map((id) => byId.get(id))
      .filter((f): f is TgMonitorFilter => Boolean(f))
    if (q === '') return ordered
    return ordered.filter(
      (f) =>
        f.label.toLowerCase().includes(q) || f.keyword.toLowerCase().includes(q),
    )
  }, [filters, filterQuery])
  // 检索过滤后的全集直接渲染（BUG-861：不再 K 折叠）
  const visibleRules = shownRules

  /**
   * 历史弹层 = **已停止（封口）的规则**（BUG-1275 / WM11 重新收窄）。
   *
   * 与活动列表构成 filters 的完整分区：任一规则只出现在其中一处。
   * `tg.historyRuleHint` 本来就写着「已完成（封口）的收集规则列表，可重新监听」——
   * 2026-12-03 把它扩成「全部规则」后，历史里出现了仍在监听的规则，
   * 与活动列表 100% 重叠，入口徽标也变成规则总数（名不副实）。
   */
  const historyFilters = useMemo(
    () => filters.filter((f) => f.doneAt && f.doneAt > 0),
    [filters],
  )

  /*
   * 历史入口徽标 = **已停止规则数**（与弹层内容同源同数，BUG-125/133 纪律）。
   * store 字段名沿用历史名 `tgDoneFilterCount`，语义回到字面值。
   */
  const setDoneFilterCount = useStore((s) => s.setTgDoneFilterCount)
  useEffect(() => {
    setDoneFilterCount(historyFilters.length)
  }, [historyFilters, setDoneFilterCount])

  const removeFilter = async (id: number) => {
    try {
      await removeTgMonitorFilter(id)
      // 删掉的正是当前打开的那条 ⇒ 第二列必须退回进入筛选之前的那一屏，
      // 否则会停在一个已经不存在的筛选结果上（点什么都对不上）。
      if (tgFilterId === id) exitTransient()
      await refreshFilters()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * BUG-649：把一条规则标记「这部片子更新完了」/「重新开始」。
   *
   * 完成后重新拉一次列表：命中数与 +N 都由服务端算（前端不自己抹零，
   * 否则「界面上是 0、换台机器又是 12」）。失败如实报错，不静默回滚。
   */
  const toggleFilterDone = async (f: TgMonitorFilter) => {
    try {
      await setTgFilterDone(f.id, !(f.doneAt && f.doneAt > 0))
      await refreshFilters()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /*
   * BUG-1251：挂载首拉已并入 loadOpenSnapshot()。这里只保留「服务从不可用
   * 变可用」这一次边沿：不是打开面板的第二条读取链，也不会在 StrictMode 下重复。
   * 同步到新内容后的回拉仍走增量同步 effect（写后刷新，语义不同）。
   */
  const aliveWasTrueRef = useRef(alive)
  useEffect(() => {
    if (alive && !aliveWasTrueRef.current) void refreshFilters()
    aliveWasTrueRef.current = alive
  }, [alive, refreshFilters])

  /**
   * BUG-305：消费「媒体库 → TG 面板」的跳转焦点。
   *
   * 与 `MediaLibraryPanel` 消费 `pendingMediaFocus`（流水线 → 媒体库）同构，
   * 方向相反：媒体库的「在 TG 中查看」入口把 `ref` 解析成 `(chatId, messageId)`
   * 设进 store，再 `navigate('tg')` 切来；本 effect 负责落地：
   *   ① 频道未监控 ⇒ 先从订阅（dialogs）列表找到它并加监控 —— 监控频道的
   *      消息流是本地真列表（键 `s-<chat>-<msg>`），可定位；
   *   ② 选中该频道并进内容态；
   *   ③ 把消息坐标交给定位循环（下一个 effect）滚动 + 高亮；
   *   ④ 焦点置回 null（一次性契约：迟到/重复焦点不二次消费）。
   *
   * 订阅列表尚未加载完（`channels` 为空）时**不判失败** —— `channels` 是本 effect
   * 的依赖，加载完成会自动重跑；列表已加载却没有该频道 ⇒ 坐标无效，清焦点并如实
   * 反馈（`tg.locateNoChannel`），不静默假装成功。
   */
  useEffect(() => {
    const focus = pendingTgFocus
    if (!focus) return
    const key = `${focus.chatId}:${focus.messageId}`
    if (consumedTgFocusToken === key) return
    const { chatId, messageId } = focus
    if (!monitoredSet.has(chatId)) {
      const ch = channels.find((c) => c.id === chatId)
      if (!ch) {
        // channels 还没加载完 ⇒ 不判失败、不占 token：等 channels 到位由 deps 重跑。
        // 只有列表已加载却仍无该频道，才是坐标无效的既成事实（清信号 + 报错）。
        if (channels.length > 0) {
          consumedTgFocusToken = null
          setPendingTgFocus(null)
          setError(t('tg.locateNoChannel'))
        }
        return
      }
    }
    // 到这里要么频道已监控、要么目标频道已在列表里（可加监控）——跳转意图成立，占 token。
    consumedTgFocusToken = key
    void (async () => {
      try {
        if (!monitoredSet.has(chatId)) {
          const ch = channels.find((c) => c.id === chatId)!
          await addTgMonitoredChannel({ channelId: ch.id, title: ch.title, username: ch.username })
          await refreshMonitored()
        }
        // TGM-03：定位焦点 = 互斥切入 `channel:<chatId>`（单一写面）
        cameFromListRef.current = null
        onTgModeChange(`channel:${chatId}`)
        setHighlightKey(null)
        setLocateReq({ chatId, messageId })
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        // 只有本轮仍是当前消费者时才清信号与 token：后来点的另一个坐标不能被旧轮清掉。
        if (consumedTgFocusToken === key) {
          consumedTgFocusToken = null
          setPendingTgFocus(null)
        }
      }
    })()
  }, [pendingTgFocus, monitoredSet, channels, refreshMonitored, setError, setPendingTgFocus, t])

  /**
   * BUG-305：定位循环 —— 在消息流里找 `s-/l-<chatId>-<messageId>`，
   * 命中即滚进可视区并高亮；不在当前页且仍有更早历史时有界翻页（每页 30 条，
   * 上限 `LOCATE_MAX_PAGES` 页）；翻完仍没有 ⇒ 停表、清状态并如实反馈
   * （`tg.locateFailed`）—— 不无限轮询、不静默。
   *
   * 为什么是轮询而不是「等 feed 变化」：切频道后 feed 异步到达，且目标消息
   * 可能不在第一页（要连续翻几页）；一个循环同时覆盖「等加载 / 翻页 / 命中」。
   *
   * BUG-364（误报根因修法）：旧循环把「没命中 + hasMore」一律当「该翻页」，
   * 而 `loadOlder` 在 feed 为空（面板未就绪）时早退 —— 早退不翻页却**照扣
   * 预算**，300ms×20≈6s 烧光 20 页，冷面板首屏（4–19s）还没到就判
   * `tg.locateFailed`（toast 与「加载媒体中…」同屏，且消息实证在库）。
   * 新契约四态分离，每态只做自己该做的事：
   *   ① 命中            ⇒ 高亮 + 滚动 + 清焦点（成功路径不变）；
   *   ② 面板加载失败    ⇒  surfaced 失败本身（`feedError`），不伪装成「找不到」；
   *   ③ 面板未就绪      ⇒ **只等待**（locateReq 仍在 ⇒ 界面显示「正在定位」），
   *                        不翻页、不扣预算；用户切走/回列表 ⇒ 焦点失效静默取消；
   *   ④ 就绪后翻页      ⇒ 只有 `loadOlder` 真发起了一次翻页才扣一页预算；
   *      预算尽/无更多   ⇒ 此时「不在可加载范围内」才是事实，才报 locateFailed。
   */
  useEffect(() => {
    if (!locateReq) return
    const { chatId, messageId } = locateReq
    const keys = [`s-${chatId}-${messageId}`, `l-${chatId}-${messageId}`]
    let cancelled = false
    let busy = false
    let pages = 0
    /** BUG-646：定点取回只试一次（失败就退回翻页，不每轮重复打 RPC）。 */
    let byIdTried = false
    /** BUG-669：定点接口明确回了「这条不存在」——只用来选最终文案，不提前停表。 */
    let byIdNotFound = false
    // 新一次定位：旧的定位卡只在与本次目标一致时保留（避免上一部剧的卡片留着）
    setLocatedMsg((cur) =>
      cur && cur.chatId === chatId && cur.messageId === messageId ? cur : null,
    )
    const findHit = () => {
      for (const k of keys) {
        const el = document.querySelector(`[data-message-key="${k}"]`)
        if (el) return { k, el }
      }
      // BUG-385：相册组内任一条命中 ⇒ 亮整组（组容器 `data-message-keys`
      // 挂全部成员键，空格分隔）。单条消息键查不到时再走这条——用户从
      // 文件域/剧集链路跳进来，目标常在组内非首条。
      for (const k of keys) {
        const el = document.querySelector(`[data-message-keys~="${k}"]`)
        if (el) return { k, el }
      }
      return null
    }
    const tick = async () => {
      if (cancelled || busy) return
      busy = true
      try {
        const hit = findHit()
        if (hit) {
          setHighlightKey(hit.k)
          setLocateReq(null)
          // 下一帧再滚：等高亮态渲染进 DOM，滚动目标才是最终形态
          requestAnimationFrame(() => hit.el.scrollIntoView({ block: 'center' }))
          return
        }
        // ② 面板内容流加载失败 ⇒ 定位无从谈起：如实 surfaced 失败原因，
        //    绝不把「面板没加载出来」写成「消息找不到」（误报的直接来源）。
        if (feedErrorRef.current) {
          setLocateReq(null)
          setError(feedErrorRef.current)
          return
        }
        // ③ 面板已离开目标频道（用户切到别的频道 / 回列表）⇒ 焦点失效，
        //    静默取消——不拿旧频道的结论报新频道的案，也不误报「找不到」。
        const src = feedSourceRef.current
        if (!src || src.chatId !== chatId) {
          setLocateReq(null)
          return
        }
        // ③b 目标频道首屏未就绪 ⇒ 只等待。冷面板首屏 4–19s，旧实现在这里
        //      空转烧光预算；现在预算一分不花，界面持续显示「正在定位」。
        if (!feedReadyRef.current) return
        // ④a BUG-646：翻了两页还不在本地存量里 ⇒ **直接按 id 向 Telegram 要这一条**。
        //
        //      旧契约只有「逐页翻本地库」这一条路：媒体库里三个月前入库的视频，
        //      本地存量根本没有那一段，翻 20 页（600 条）也追不到，最后报
        //      「可能已被删除或不在可加载范围内」—— 数据老不是错误，是我们只会翻页。
        //      定点取回是 O(1) 的：命中即渲染定位卡（键 `l-<chat>-<msg>`），
        //      下一轮 tick 的 `findHit` 会照常命中并滚动高亮。
        //      只有「已删除」时才继续翻页 —— 那才是真的要靠翻页确认的情形。
        //
        //      BUG-669：顺序反过来 —— 定点取从「翻满 2 页之后」提到**第 0 页**。
        //      它本来就是 O(1) 的那一条（1 次 RPC，与历史深度无关），排在两次真实
        //      翻页（每页 30 条）后面，等于让用户先白等两轮才轮到该第一个做的请求。
        if (!byIdTried && pages >= LOCATE_BY_ID_AFTER_PAGES) {
          byIdTried = true
          try {
            const got = await getTgMessage(chatId, messageId)
            if (cancelled) return
            if (got.item) {
              setLocatedMsg(fromLive(chatId, got.item))
              return
            }
            // BUG-669：`notFound` 以前**没人读**（API 层声明了三态，唯一的调用点只判
            // `got.item`）⇒「已删除/不可访问」（终态）与「链路抖动」（可重试）在用户
            // 眼里是同一句「未能在 TG 面板定位到」。这里记下来，④b 用它选文案；
            // 但仍继续翻页确认 —— 定点接口对「非媒体消息」也返回 notFound，
            // 提前停表会把「翻页能找到的那条」误判成永久失败。
            if (got.notFound) byIdNotFound = true
          } catch {
            /* 取不到（链路抖动）不是「没有这条」：继续走翻页，最终由 ④b 如实报 */
          }
        }
        // ④ 就绪后翻页：仅当 `loadOlder` 真发起了一次翻页才扣预算
        //      （空转/在途/无更多都不扣 —— 预算只对真实翻页生效）。
        if (hasMoreRef.current && pages < LOCATE_MAX_PAGES) {
          const started = await loadOlderRef.current()
          if (started) {
            pages += 1
          }
          return
        }
        // ④b 走到这里 = 面板就绪、真实翻页已尽（或本就可加载范围已穷）：
        //      「不在可加载范围内」此时才是事实。
        //      BUG-669：定点取已明确回 notFound ⇒ 用终态文案，并把「内容还在库里」说清楚；
        //      否则才用「可能已被删除或不在可加载范围内」。
        setLocateReq(null)
        setError(byIdNotFound ? t('tg.locateNotFound') : t('tg.locateFailed'))
      } finally {
        busy = false
      }
    }
    const h = setInterval(() => void tick(), LOCATE_TICK_MS)
    return () => {
      cancelled = true
      clearInterval(h)
    }
  }, [locateReq, setError, t])

  const doSync = async () => {
    if (syncing) return
    setSyncing(true)
    try {
      /*
       * BUG-505：手工通道**必须消费返回值**。旧实现 `await updateTgDataOnce()` 之后
       * 把 `{ started, added }` 整个丢掉 —— 用户点了「拉取新内容」，不管拉到几条
       * 界面都一模一样，只能靠猜（对照前端轮询分支：它用了 `added` 并联动未读与
       * 规则命中）。现在两者走同一套回报。
       */
      const r = await updateTgDataOnce()
      if (!r.started) {
        // 另一轮正在跑：不是失败，如实说清，别装作拉过了。
        setToast(t('tg.syncBusy'))
      } else if (r.added > 0) {
        setToast(t('tg.syncAdded', { n: r.added }))
      } else {
        // 关闭原则：零新增也必须开口。沉默 = 用户以为按钮坏了。
        setToast(t('tg.syncNoNew'))
      }
      if (r.added > 0) {
        // 未读徽标与规则命中数必须跟着走（旧写法只有轮询分支做，手工分支漏）。
        void listTgMonitorFilters()
          .then((f) => setFilters(f))
          .catch(() => {})
        void listTgMonitoredChannels()
          .then((m) => setMonitoredList(m))
          .catch(() => {})
      }
      if (selectedId !== null) {
        stickBottomRef.current = true
        if (selectedMonitored) {
          const page = await listTgMonitorMessages(selectedId, {
            limit: PAGE_SIZE,
            tag: activeTag ?? undefined,
          })
          setFeed(page.items.map(fromStored).reverse())
          setHasMore(page.hasMore)
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncing(false)
    }
  }

  /**
   * 开始回溯：只登记目标 + 服务端立刻翻一页，剩下的由后台 tick 慢慢翻。
   *
   * `kicked=false` **不是失败**（另一路同步正在跑，下一轮接着翻）⇒ 不报错。
   * 回执里的 `backfillUntil` 直接写回本地行，用户马上能看到「回溯中」状态。
   */
  const doBackfill = async (channelId: number) => {
    if (backfillBusy) return
    // BUG-740：文本输入占位符为项目约定 `YYYY-MM-DD`，提交前按契约格式校验
    // （原生 date 输入的本地化提示串不可控，已改为受控文本输入）。
    if (!/^\d{4}-\d{2}-\d{2}$/.test(backfillDate)) {
      setError(t('tg.backfillInvalidDate'))
      return
    }
    setBackfillBusy(true)
    try {
      const res = await startTgMonitorBackfill(channelId, backfillDate)
      setMonitoredList((prev) =>
        prev.map((c) =>
          c.channelId === channelId ? { ...c, backfillUntil: res.backfillUntil } : c,
        ),
      )
      // BUG-382：留下「本次回溯目标」痕迹（完成/取消后进度条消失，靠它回答
      // 「上次回溯到哪」）。
      setLastBackfill((prev) => {
        const next = new Map(prev)
        next.set(channelId, { date: backfillDate, cancelled: false })
        return next
      })
      setBackfillFor(null)
      setBackfillDate('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBackfillBusy(false)
    }
  }

  /** 取消回溯：只停翻页，已入库的历史消息保留（不回滚）。 */
  const doCancelBackfill = async (channelId: number) => {
    if (backfillBusy) return
    setBackfillBusy(true)
    try {
      await cancelTgMonitorBackfill(channelId)
      setMonitoredList((prev) =>
        prev.map((c) => (c.channelId === channelId ? { ...c, backfillUntil: 0 } : c)),
      )
      // BUG-382：取消也要留痕（标 cancelled），否则用户取消后同样不知道自己
      // 取消过一个到什么日期的回溯。
      const untilSec = monitoredList.find((c) => c.channelId === channelId)?.backfillUntil
      const prevDate = lastBackfill.get(channelId)?.date
      setLastBackfill((prev) => {
        const next = new Map(prev)
        next.set(channelId, {
          date: untilSec ? fmtDateOnly(untilSec) : (prevDate ?? '—'),
          cancelled: true,
        })
        return next
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBackfillBusy(false)
    }
  }

  /**
   * 单条缓存：入队服务端任务后立即返回。
   *
   * 不再 `await` 整个下载——那会把任务寿命绑在这次 fetch 上，刷新即断。
   * 进度由 `cacheTasks` 轮询呈现。
   */
  const doDownload = async (item: FeedItem) => {
    try {
      const res = await enqueueCacheTask({ chatId: item.chatId, messageIds: [item.messageId] })
      // BUG-308（D22-A②）：该条已入库（字节在盘）⇒ 后端拦下，不重下、不新建任务行。
      if (res.alreadyIngested) {
        setToast(t('tg.alreadyIngested'))
        return
      }
      await refreshCacheTasks()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 相册整组缓存：整批交给服务端 worker（顺序 / 进度 / 失败中止 / 取消都在后端）。
   *
   * 此前后端循环在浏览器内存里跑，切页即消失；现在刷新页面任务照跑，回来即可见进度。
   * 已缓存条目由 worker 幂等跳过 → 与「继续」按钮的语义一致（续跑剩余，不重下）。
   */
  const downloadAlbum = async (items: FeedItem[]) => {
    if (items.length === 0) return
    try {
      const res = await enqueueCacheTask({
        chatId: items[0].chatId,
        messageIds: items.map((it) => it.messageId),
        groupId: items[0].groupId,
      })
      // BUG-308（D22-A②）：整组已入库 ⇒ 后端拦下（零字节重下、零新任务行）。
      if (res.alreadyIngested) {
        setToast(t('tg.alreadyIngested'))
        return
      }
      await refreshCacheTasks()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * BUG-595 / BUG-674：**缓存入库**一次提交（单条 / 相册 / 收集规则批量共用）。
   *
   * 用户选定的是「归入哪部剧」或「新建什么标题」，两条路都在这里落地：
   * - 归入已有 ⇒ 传 `seriesId`（引擎换成归档键，见 `EnqueueCacheReq::series_id`）；
   * - 新建 ⇒ 只传 `seriesHint`/`titleHint`，键由引擎按「剧名 → 组 → 消息号」推导。
   *
   * BUG-673：单条入库按**内容单元**入队 —— 命中属于相册时用整组 `unitMessageIds`，
   * 否则「点一个相册只下一张」。这不是新能力，是把 feed 侧早就有的「整组缓存」
   * 语义补到搜索/单条路径上。
   *
   * BUG-484 的「标题即筛选」保留：标题对应的筛选规则不存在时补一条（keyword 与 label
   * 同值），否则筛选面板看不到刚入库的这批内容。
   */
  const submitFilterCache = async (choice: IngestChoice) => {
    if (!filterCache) return
    const label = choice.title.trim()
    if (!label) return
    try {
      // 缓存入库升级：仅当勾选「添加到收集规则」才写入 TG 监控筛选（BUG-484 标题即筛选的延续）。
      // 用户 2026-11-10 校准：「收集规则就一条」，关键词可能只是标题里**部分**文字 ——
      // 弹窗里可点选拆分词或直接改写（默认取单段标题；多段标题默认空）。**空 ⇒ 不建规则**
      // （整句噪音当关键词永远匹配不到下一集）。
      if (choice.addToRule !== false) {
        const kw = (choice.ruleKeyword ?? '').trim()
        if (kw) {
          const picked = filters.find((f) => f.label === kw || f.keyword === kw)
          if (!picked) {
            await addTgMonitorFilter({ keyword: kw, label: kw })
            setFilters(await listTgMonitorFilters())
          }
        }
      }
      const target =
        filterCache.kind === 'item'
          ? {
              chatId: filterCache.item.chatId,
              messageIds:
                /* BUG-766：顺序区排好的顺序优先（传入顺序 = 落位顺序）；
                   未排序时按内容单元入队（BUG-673）并**升序兜底** —— message_id
                   单调递增 = 发布序，防「最新一条被编成 EP1」的整组倒置。 */
                choice.orderedMessageIds ??
                (filterCache.item.unitMessageIds && filterCache.item.unitMessageIds.length > 0
                  ? [...filterCache.item.unitMessageIds].sort((a, b) => a - b)
                  : [filterCache.item.messageId]),
              groupId: filterCache.item.groupId,
            }
          : {
              chatId: filterCache.items[0].chatId,
              messageIds:
                choice.orderedMessageIds ??
                filterCache.items.map((it) => it.messageId).sort((a, b) => a - b),
              groupId: filterCache.items[0].groupId,
            }
      const res = await enqueueCacheTask({
        ...target,
        titleHint: label,
        // BUG-596：`seriesKey` 不传 —— 键是引擎的事（`tg:filter:{id}` 会把一条规则
        // 命中的多个相册并成一部剧，series 959 实证 23 集/三部作品）。
        seriesHint: label,
        ...(choice.seriesId ? { seriesId: choice.seriesId } : {}),
        /* BUG-766 / BUG-1066：四种 UI 模式互斥；后端仍只认三种旧值，
           `byTitle` 的绝对落位已写入 landingRows，这里映射为 from_start 兜底。 */
        numberingMode:
          choice.numbering?.mode === 'byTitle'
            ? 'fromStart'
            : choice.numbering?.mode ?? 'append',
        numberingStart: choice.numbering?.startNo,
        seasonNo: choice.numbering?.season ?? 1,
        /* BUG-902-B：每行单独指定的集号覆盖，随入队请求下发到落库（兼容旧后端）。 */
        episodeOverrides: choice.episodeOverrides,
        /* BUG-883：入库这一刻选定的内容类型，随入队请求一次下发到落库。 */
        contentType: choice.contentType,
        /* ★ BUG-1051/1064：显式落位真源按本任务消息号切片下发；图片归属不再单独下发。 */
        ...(choice.explicitNumbering
          ? {
              explicitNumbering: true,
              landingRows: (choice.landingRows ?? []).filter((r) =>
                target.messageIds.includes(r.messageId),
              ),
            }
          : {}),
      })
      // BUG-595：记住这次的选择，同 chat+组再入库时预选它（二次入库不必重打）。
      writeIngestMemory(target.chatId, target.groupId, label)
      setFilterCache(null)
      // 已入库 ⇒ 后端拦下（BUG-308）：归属已在更早的入库里钉死，这里如实说明而非假成功
      if (res.alreadyIngested) {
        setToast(t('tg.alreadyIngested'))
        return
      }
      await refreshCacheTasks()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 取消整组缓存：取消服务端任务（worker 在下一条目间隙退出；排队任务直接出队）。 */
  const cancelAlbum = async (key: string) => {
    // 单飞模型：当前任务或任一排队任务覆盖该组时都可取消（BUG-181：排队前也可撤）。
    const target =
      (activeTask && `a-${activeTask.chatId}-${activeTask.groupId}` === key ? activeTask : null) ??
      queuedTasks.find((q) => `a-${q.chatId}-${q.groupId}` === key)
    if (!target) return
    try {
      await cancelCacheTask(target.id)
      await refreshCacheTasks()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 用系统默认播放器打开已下载文件（Tauri 壳内；网页调试环境降级为复制路径，BUG-286） */
  const openDownloaded = async (item: FeedItem) => {
    const path = downloadedPaths.get(item.key)
    if (!path) {
      // BUG-473：无本地路径不得静默（BUG-324 死按钮观感）。给可见说明，让用户知道为何打不开。
      setToast(t('media.fileList.noPath'))
      return
    }
    if (!isTauri()) {
      // BUG-473：网页调试模式降级为复制路径，但必须**可见**地告知用户（原 `copyToClipboard`
      // 的 boolean 返回值被丢弃 ⇒ 用户只看到「点了没反应」）。成功/失败都上屏，不两头静默。
      const ok = await copyToClipboard(path)
      setToast(
        ok
          ? t('settings.openPathWebCopied', { path })
          : t('settings.openPathWebOnly', { path }),
      )
      return
    }
    /* BUG-489：走唯一出口 `openPathInSystem`（壳侧 `open_path_trusted`）。
       保留「不打断浏览」的立场（本面板没有错误条），但失败必须上屏（BUG-473：
       原 onError 只进 console.error ⇒ 用户点「打开」毫无反馈）。 */
    await openPathInSystem(path, {
      unsupported: '',
      failed: t('common.openPathFailed'),
      onError: (msg) => setToast(msg),
    })
  }

  /**
   * 稳定回调（useEvent）：子气泡全部 memo 化后，回调引用必须恒定。
   * 子组件回传自己的数据（item / items / index），这里点击时再取最新闭包，
   * 既保住 memo 的浅比较，又不产生陈旧闭包。
   */
  const onBubbleDownload = useEvent((item: FeedItem) => void doDownload(item))
  const onBubbleOpen = useEvent((item: FeedItem) => void openDownloaded(item))
  const onBubblePreview = useEvent((item: FeedItem) => openPlayable(item, [item], 0))
  /**
   * BUG-544-B：链接卡片「在应用内打开」。
   *
   * 复用既有定位循环（`setLocateReq` + `onTgModeChange(channel:<id>)`），
   * 不新造一套滚动/翻页逻辑 —— 那条循环已经处理了「不在当前页要连续翻页」
   * 与「翻完仍没有就如实报错」，第二套必然与它分叉。
   */
  const onBubbleOpenLink = useEvent((chatId: number, messageId: number) => {
    cameFromListRef.current = null
    onTgModeChange(`channel:${chatId}`)
    setHighlightKey(null)
    setLocateReq({ chatId, messageId })
  })
  /** BUG-099：点 caption 里的 `#标签` → 按该标签精确筛选当前频道消息流；
   * 同时清空搜索词（互斥：标签筛选与关键词搜索不并存）。 */
  const onBubbleTagClick = useEvent((tag: string) => {
    setActiveTag(tag)
    setSearch('')
  })
  /* BUG-1192 / BUG-1382：所有入库入口共用同一份用户配置集号规则。 */
  const ingestEpisodePatterns = useStore((s) => s.settings.episodePatterns)
  const ingestUseBuiltinPatterns = useStore((s) => s.settings.useBuiltinEpisodePatterns)
  const ingestEnabledPatterns = useStore((s) => s.settings.enabledEpisodePatterns)
  const ingestEpisodeRules = useMemo<EpisodeParseRules>(
    () => ({
      patterns: ingestEpisodePatterns,
      useBuiltin: ingestUseBuiltinPatterns,
      enabledBuiltin: ingestEnabledPatterns,
    }),
    [ingestEpisodePatterns, ingestUseBuiltinPatterns, ingestEnabledPatterns],
  )
  const onAlbumDownload = useEvent((items: FeedItem[]) => void downloadAlbum(items))
  /* BUG-470 → BUG-484：单条 / 整组「缓存入库」的入口回调（恒定引用，保住子气泡的 memo） */
  const onBubbleCacheIngest = useEvent((item: FeedItem) => {
    // BUG-1382：单条按钮只拿到代表行，但相册的 EP 号常在封面 photo caption。
    // 从 feedRef 取同 chat/group 成员作为提示供体，写进 FeedItem.episodeHintSource。
    const unit = item.groupId
      ? feedRef.current.filter((x) => x.chatId === item.chatId && x.groupId === item.groupId)
      : []
    const hintedItem = withUnitEpisodeHints(unit.length > 1 ? unit : [item], ingestEpisodeRules)
      .find((x) => x.messageId === item.messageId) ?? item
    setFilterCache({
      kind: 'item',
      item: hintedItem,
      // 搜索态是跨频道的：频道标题取命中自带的那一个，不用当前选中频道兜底。
      channelTitle: item.channelTitle ?? selectedChannel?.title,
      groupId: item.groupId,
    })
  })
  const onAlbumCacheIngest = useEvent((items: FeedItem[]) => {
    if (items.length > 0) {
      const hinted = withUnitEpisodeHints(items, ingestEpisodeRules)
      setFilterCache({
        kind: 'album',
        items: hinted,
        channelTitle: items[0].channelTitle ?? selectedChannel?.title,
        groupId: items[0].groupId,
      })
    }
  })
  /**
   * BUG-1258：链接卡「修正归属」。入口在 `LinkEmbeds` 由登记态派生，
   * 执行仍复用 A 面的唯一目标弹窗与同一批落位纯函数；这里只补宿主侧写路径，
   * 不再造第二套季/集 UI，也不写标题（BUG-1114）。
   */
  const onLinkReingest = useEvent(async (items: FeedItem[], channelTitle?: string) => {
    if (items.length === 0) return
    const first = items[0]
    const title = channelTitle?.trim() || hitTitleOf({
      caption: first.caption,
      messageId: first.messageId,
    })
    // BUG-1382：链接卡重归同样要吃同单元封面 caption，不能只看视频自身 caption。
    const hinted = withUnitEpisodeHints(items, ingestEpisodeRules)
    const ordered = hinted.slice().sort((a, b) => a.messageId - b.messageId)
    const videos = ordered.filter((m) => m.type !== 'photo')
    const photos = ordered.filter((m) => m.type === 'photo').map((m) => m.messageId)
    const groups: IngestGroupDesc[] = [{
      key: `link:${first.chatId}:${first.groupId ?? first.messageId}`,
      channelId: first.chatId,
      groupId: first.groupId,
      title,
      count: ordered.length,
      videos: videos.map((m) => {
        const hintSource = m.episodeHintSource
        const range = parseEpisodeRange(hintSource, ingestEpisodeRules)
        return {
          messageId: m.messageId,
          title: hitTitleOf({ caption: m.caption, messageId: m.messageId }),
          ep: range.hint,
          hintSource: hintSource.split(/\r?\n/)[0],
          kind: 'video' as const,
        }
      }),
      photos,
    }]
    const choice = await chooseIngestTitle(title, ordered.length, groups, 'reingest')
    if (!choice) return
    const found = await findMediaItemsByRefs(
      'tg',
      ordered.map((m) => `${m.chatId}:${m.messageId}`),
    )
    const plan = planReingestByKind(
      ordered.map((m) => ({
        ref: `${m.chatId}:${m.messageId}`,
        messageId: m.messageId,
        type: m.type,
      })),
      found.ids,
      found.kinds,
    )
    if (plan.rejected.length > 0) {
      setToast(t('tg.filterReingestUnsupportedType', {
        types: [...new Set(plan.rejected.map((x) => x.type))].join(', '),
      }))
      return
    }
    // BUG-1280 NG（2026-12-05 用户裁定）：状态唯一——未入库成员不参与修正，
    // 不新建剧集、不补登记；必须在 createSeries 之前拒绝。
    if (plan.unknown.length > 0) {
      setToast(t('tg.filterReingestPartialMissing', { n: plan.unknown.length }))
      return
    }
    const movedCount = plan.videos.length + plan.photos.length
    if (movedCount === 0) return
    let targetSeriesId = choice.seriesId
    if (!targetSeriesId) {
      const made = await createSeries({ title: choice.title })
      targetSeriesId = made.id
    }
    const target = await getSeries(targetSeriesId)
    /* BUG-1263/1280 NG：入口绑定 TG ref 恒定显示；未登记成员已在上方拒绝，
     * 不补登记、不改写已存在条目的标题/类型。 */
    const videoItems = ordered.filter((m) => m.type !== 'photo')
    const landing = planReingestLandingFromChoice(
      videoItems, target.episodeCount ?? 0, choice,
    )
    const episodeByMessage = new Map<number, number>()
    videoItems.forEach((m, i) => {
      const n = landing.episodes[i]
      if (Number.isFinite(n)) episodeByMessage.set(m.messageId, n)
    })
    let photoHostEpisode: number | null = null
    for (let i = 0; i < plan.videos.length; i += 1) {
      const episodeNo =
        episodeByMessage.get(plan.videos[i].messageId) ?? landing.episodes[i]
      const rep = await moveItemToSlot(
        plan.videos[i].id, targetSeriesId, episodeNo, landing.season,
      )
      if (photoHostEpisode === null) photoHostEpisode = rep.targetEpisodeId
    }
    if (plan.photos.length > 0) {
      if (photoHostEpisode === null) {
        setToast(t('tg.filterReingestPhotoNoHost'))
        return
      }
      const host = target.episodes.find((e) => e.id === photoHostEpisode)
      const existingImages = (host?.images ?? []).map((im) => im.itemId)
      await attachEpisodeImages(photoHostEpisode, [...existingImages, ...plan.photos])
    }
    /* BUG-1280 NG：未入库成员不在此补登记；入库走「入库选中」独立路径。 */
    invalidateCache(cacheKey.seriesDetail(targetSeriesId))
    invalidateCache(cacheKey.seriesListPrefix())
    invalidateCache(cacheKey.mediaListPrefix())
    notifyMediaChanged()
    setToast(t('tg.filterReingestDone', {
      n: movedCount,
      title: choice.title,
    }))
  })
  const onAlbumCancel = useEvent((items: FeedItem[]) =>
    void cancelAlbum(`a-${items[0].chatId}-${items[0].groupId}`),
  )
  /**
   * 相册预览：`items` 是**一个**相册单元，播放序列就是这一组（BUG-950）。
   *
   * 组内位置 `index` 是单元内下标，不能直接拿去当全流下标：换算交给
   * `openPlayable`（按 key 在 `playbackSequence` 的同型子序列里定位）。
   * 走到组内最后一张即到序列边界，**不再**翻到下一个相册 / 单发 —— BUG-137
   * 的「跨相邻单元连播」已由用户 2026-11-13 口径撤销，见 BUG-950 与
   * `specs/feature-tg.md §6`。
   */
  const onAlbumPreview = useEvent((index: number, items: FeedItem[]) =>
    openPlayable(items[index], items, index),
  )

  /**
   * BUG-507：监控面板的内容块（原左栏第三节的 JSX，功能零删减）。
   *
   * 挂在 `ContextBar` 右槽那颗按钮打开的下拉里，用 portal 渲染到 `body`：
   * 面板要浮在整页之上，而左栏/主列都有 `overflow-hidden`（放里面会被裁掉）。
   */
  const monitorPanel = (
          /*
           * ===== 监控频道 · root 标题右槽下拉的内容（BUG-507） =====
           *
           * 这块 JSX **原样保留**：拉取新内容 / 频道行 / 未读徽标 / 回溯入口 /
           * 回溯进度 / Switch 一个没删，只是容器从左栏第三节换成了 header 下拉。
           * 左栏因此只剩 2 个次 TAB（收集规则、订阅）—— 监控不是导航对象。
           */
          <section id="tg-section-monitor" className="flex min-h-0 flex-col">
            <div className="flex items-center gap-1.5 px-3 py-1.5">
              <button
                type="button"
                aria-label={monitorOpen ? t('tg.monitorCollapse') : t('tg.monitorExpand')}
                aria-expanded={monitorOpen}
                aria-controls="tg-monitor-list"
                data-testid="monitor-collapse-toggle"
                onClick={() => setMonitorOpen((v) => !v)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
              >
                {monitorOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              {/* 设计 §2.1 图标纪律：节头禁 emoji —— 原此处 `⭐`（全仓唯一节头 emoji）已清除 */}
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
                {t('tg.navMonitor')}
              </h3>
              {/*
               * BUG-1292（用户 2026-12-07 裁定 A「手动从此重新统计」）：
               * +N 原来只有「点开归零」一个复位动作，长期不点开就单调累计到 4 万余，
               * 只能靠显示封顶 `9999+` 掩盖。这颗按钮是**显式**的销账动作：
               * 把各频道统计起点推到库内最新一条消息，历史欠账一次性清掉。
               * 放在节头而不是行内：行内已有暂停/回溯/开关三个动作，第 4 个图标
               * 会挤压频道标题（BUG-765 前科）；单频道噪声由点开归零覆盖。
               */}
              <Button
                variant="ghost"
                size="xs"
                data-testid="tg-monitor-stat-reset"
                onClick={() => void resetStatOrigin()}
                disabled={statResetBusy || monitoredList.length === 0}
                title={t('tg.statResetHint')}
                aria-label={t('tg.statResetHint')}
                className="text-[12px]"
              >
                {t('tg.statReset')}
              </Button>
              <Button
                variant="secondary"
                size="xs"
                onClick={doSync}
                disabled={syncing || monitoredList.length === 0}
                /*
                 * BUG-505 第二条：明示「后台一直在自动同步」。
                 * 不说的话，用户只能靠「按钮在不在」去猜这件事到底自不自动；
                 * 说了以后这颗按钮才定位成「不想等下一轮时的手动补救」。
                 */
                title={t('tg.syncHint')}
                aria-label={t('tg.syncHint')}
                /* BUG-363：`xs` token 自带 11px，面板内一律抬到 12px 次级档 */
                className="text-[12px]"
              >
                {syncing ? t('tg.syncing') : t('tg.sync')}
              </Button>
            </div>
            {monitorOpen && (
              <div
                 id="tg-monitor-list"
                 data-testid="tg-monitor-list"
                 className="min-h-0 flex-1 overflow-y-auto p-1.5"
               >
                 {monitoredRows.length === 0 ? (
                   <p className="px-2 py-4 text-center text-xs text-muted">{t('tg.monitorEmpty')}</p>
                 ) : (
                   windowRows(monitoredRows, monitorVisible).map((ch) => {
                    const active = selectedId === ch.id && !activeFilter
                    const backfillOpen = backfillFor === ch.id
                    const backfillRunning = (ch.backfillUntil ?? 0) > 0
                    return (
                      <div key={ch.id}>
                      <div
                        className={cn(
                          'group flex items-center gap-1 rounded-md pr-1 transition-colors',
                          active ? 'bg-accent/10' : 'hover:bg-surface-2/70',
                          ch.paused && 'opacity-70',
                        )}
                        data-paused={ch.paused ? '1' : '0'}
                      >
                        <button
                          onClick={() => openMonitored(ch.id)}
                          data-testid="tg-monitor-row"
                          data-channel-id={ch.id}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left"
                        >
                          {/* BUG-454：头像只取可辨识字符，装饰符号（「【」等）不再当头像 */}
                          <TgAvatar id={ch.id} title={ch.title} />
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg-strong">
                              {ch.title}
                            </p>
                            {ch.paused ? (
                              <span
                                data-testid="tg-monitor-paused-badge"
                                className="shrink-0 rounded border border-border-subtle bg-surface-2 px-1 py-0.5 text-[10px] text-muted"
                              >
                                {t('tg.monitorPaused')}
                              </span>
                            ) : null}
                          </div>
                          {/* 未读徽标（BUG-329）：口径 =「自上次点开以来新增」。
                              0 条时不渲染 —— 一排「+0」既占位又暗示有新内容。 */}
                          {ch.newCount && ch.newCount > 0 ? (
                            <span
                              data-testid="tg-monitor-new-badge"
                              data-count={ch.newCount}
                              /* BUG-1292：把「统计起点」也挂出来 —— 只说「+N」
                                 用户无法判断这是「今天的」还是「半年的欠账」。
                                 `data-since` 同时是判据读槽位属性的落点。 */
                              data-since={ch.statFromAt ?? 0}
                              title={
                                (ch.statFromAt ?? 0) > 0
                                  ? t('tg.monitorNewHintSince', {
                                      n: ch.newCount,
                                      date: fmtDateOnly(ch.statFromAt ?? 0),
                                    })
                                  : t('tg.monitorNewHint', { n: ch.newCount })
                              }
                              className="shrink-0 rounded-md border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[12px] font-semibold tabular-nums text-accent"
                            >
                              {/* 2026-12-03：newCount 累计至 4 万余，徽标宽度随位数增长会
                                  压掉频道标题（BUG-765 前科）。显示封顶 9999+，
                                  data-count 仍是真值，判据与提示不受影响。 */}
                              +{ch.newCount > 9999 ? '9999+' : ch.newCount}
                            </span>
                          ) : null}
                        </button>
                        {/*
                         * BUG-1251 ③：暂停是**条目级动作**，只在这一行。
                         * 与行尾 Switch（取消监控）分开：暂停保留订阅与游标，
                         * 空闲频道不用被删掉就能退出同步/回溯集。
                         */}
                        <Button
                          variant="ghost"
                          size="xs"
                          data-testid="tg-monitor-pause"
                          data-channel-id={ch.id}
                          data-paused={ch.paused ? '1' : '0'}
                          title={ch.paused ? t('tg.monitorResume') : t('tg.monitorPause')}
                          aria-label={ch.paused ? t('tg.monitorResume') : t('tg.monitorPause')}
                          onClick={() => void toggleMonitorPaused(ch)}
                          className="h-8 w-8 shrink-0 px-0"
                        >
                          {ch.paused ? (
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </Button>
                        {/* 回溯入口：**条目级动作**，只在这一行，不上提到节头
                            （层级纪律 BUG-324）。未在回溯时也渲染，只是不再展开表单。 */}
                        <Button
                          variant="ghost"
                          size="xs"
                          data-testid="tg-monitor-backfill-open"
                          aria-expanded={backfillOpen}
                          title={t('tg.backfill')}
                          disabled={backfillBusy}
                          onClick={() => {
                            setBackfillFor(backfillOpen ? null : ch.id)
                            // BUG-394：默认 = 库内最老已入库消息日期（UTC 口径，
                            // 与服务端 parse_date_utc 同一把尺，避免差一天）。
                            // 用户在此基础上往更早调，而不是从空白猜起；
                            // 频道还没有数据（=0）时才保持空白。
                            setBackfillDate(
                              ch.oldestMessageDate ? fmtDateOnly(ch.oldestMessageDate) : '',
                            )
                          }}
                          aria-label={t('tg.backfill')}
                          className="h-8 w-8 shrink-0 px-0"
                        >
                          <History className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                        {/*
                         * BUG-503：监控布尔控件就在**这一行**——它与第二列分组内
                         * 频道行的 Switch 是同一个行模型、同一句话（开＝跟踪这个
                         * 频道，关＝不再跟踪），不是第二个写面。
                         *
                         * 此前这一行只有一颗只读徽标、行尾 ✕ 被撤，取消监控只剩
                         * 第二列分组列表一处 ⇒ 用户在左栏看着「我在跟这些频道」
                         * 却关不掉任何一个（BUG-502 收写面收过头的地方）。
                         */}
                        <div
                          className="flex shrink-0 items-center pr-1"
                          title={t('tg.monitorToggleHint')}
                          data-testid="tg-monitor-row-switch-slot"
                          data-channel-id={ch.id}
                        >
                          <Switch
                            checked
                            onChange={(v) => {
                              if (!v) void removeMonitor(ch.id)
                            }}
                          />
                        </div>
                      </div>
                      {/*
                       * 回溯进行中：进度**必须可见**。回溯是长跑（后台每轮一页），
                       * 不显示状态的话用户点了「回溯到 1 月」之后毫无反馈，
                       * 只会以为按钮没生效（BUG-327「存在≠可用」的同一个坑）。
                       */}
                      {backfillRunning ? (
                        (() => {
                          /*
                           * BUG-431（用户 2026-10-26 原话：「数据回溯展示问题：文字有严重
                           * 问题，进度也不可见。」）三处硬伤，都在这一块：
                           *
                           * 1. **原始键直出**：`tg.backfillCancel` 只在 `en-US.json` 里定义，
                           *    `zh-CN.json` 漏了 ⇒ 中文界面直接渲染出 `tg.backfillCancel`
                           *    这串键名。缺键不报错、只裸奔，所以一直没被发现。
                           * 2. **自相矛盾**：标题说「回溯中（至 2026-01-01…）」，副行说
                           *    「回溯尚未开始」。`backfillBeforeId === 0` 的真实含义是
                           *    「第一页还没翻完，游标未建立」，不是「没开始」。
                           * 3. **进度不可见**：原来只有「#9719 / #…」这种消息号 —— 用户既
                           *    不知道回溯到哪一天，也不知道还剩多少。
                           *
                           * 改法：标题只留「回溯中」（短，窄栏不截断）；日期与进度改由
                           * `flex-wrap` 的多段并排（宁可换行也不截断数字）；进度用
                           * **日期轴**表达 —— `oldestMessageDate` 是库内最老已入库日期，
                           * 回溯每翻一页它就往旧走，所以「已回溯至 X · 还差 N 天」是
                           * 单调、可核对的真进度。
                           *
                           * 刻意**不做百分比**：分母是「本次回溯起点」，后端没有存
                           * （`sync_cursor` 只有目标日期与游标），拿 now 或最新消息日
                           * 去凑分母会在点击瞬间就报出 50%，比不显示更误导。条状指示
                           * 只表示「还在跑」，不谎报比例。
                           */
                          const untilTs = ch.backfillUntil ?? 0
                          const oldestTs = ch.oldestMessageDate ?? 0
                          const started = (ch.backfillBeforeId ?? 0) > 0
                          const daysLeft =
                            started && oldestTs > 0 && untilTs > 0
                              ? Math.max(0, Math.ceil((oldestTs - untilTs) / 86400))
                              : null
                          /*
                           * BUG-457：按天分配进度 —— 「已读 X / 共 Y 天 + 读取中」。
                           * 分母不再是猜的：目标日 → 今天的总天数由服务端既有
                           * `backfillUntil` 直接给出；已读天数取库内最老已入库日期
                           * （回溯向旧翻，它单调往旧走）。引擎零改动、不新增端点。
                           */
                          const bf = backfillDays({
                            backfillUntil: untilTs,
                            oldestMessageDate: oldestTs,
                          })
                          return (
                            <div
                              data-testid="tg-monitor-backfill-progress"
                              data-until={untilTs}
                              data-oldest={oldestTs}
                              data-days-left={daysLeft ?? -1}
                              data-done-days={bf.doneDays}
                              data-total-days={bf.totalDays}
                              data-reading={bf.reading ? 'true' : 'false'}
                              className="mb-1 rounded-md bg-surface-2/60 px-2 py-1.5"
                            >
                              <div className="flex items-center gap-2">
                                <span className="min-w-0 flex-1 text-[12px] font-medium text-fg-mid">
                                  {t('tg.backfillRunningTitle')}
                                </span>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  data-testid="tg-monitor-backfill-cancel"
                                  title={t('tg.backfillCancelHint')}
                                  disabled={backfillBusy}
                                  onClick={() => void doCancelBackfill(ch.id)}
                                  className="h-7 shrink-0 px-2 text-[12px]"
                                >
                                  {t('tg.backfillCancel')}
                                </Button>
                              </div>
                              {/* 日期轴：目标 / 已到 / 剩余。`flex-wrap` 而非 `truncate`
                                  —— 窄栏里宁可折行，也不许把日期截成「2026-01-01…」。 */}
                              <div
                                className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] text-muted"
                                data-testid="tg-monitor-backfill-bounds"
                                data-before={ch.backfillBeforeId ?? 0}
                                data-latest={ch.lastMessageId ?? 0}
                              >
                                <span data-testid="tg-monitor-backfill-target">
                                  {t('tg.backfillTarget', { date: fmtDateOnly(untilTs) })}
                                </span>
                                <span data-testid="tg-monitor-backfill-reached">
                                  {started && oldestTs > 0
                                    ? t('tg.backfillReachedDate', { date: fmtDateOnly(oldestTs) })
                                    : t('tg.backfillLocating')}
                                </span>
                                {daysLeft != null ? (
                                  <span data-testid="tg-monitor-backfill-remaining">
                                    {t('tg.backfillRemaining', { n: daysLeft })}
                                  </span>
                                ) : null}
                                {/* BUG-457：天粒度进度（用户原话「应该按天分配；读取进度也没有」）。
                                    `totalDays` 由目标日与今天算出，`doneDays` 由库内最老已入库
                                    日期算出 —— 两个都是既有字段，不新增引擎端点。 */}
                                <span
                                  data-testid="tg-monitor-backfill-days"
                                  className="tabular-nums"
                                >
                                  {language === 'en-US'
                                    ? `${bf.doneDays}/${bf.totalDays} days read`
                                    : `已读 ${bf.doneDays}/${bf.totalDays} 天`}
                                </span>
                                {bf.reading ? (
                                  <span
                                    data-testid="tg-monitor-backfill-reading"
                                    className="text-accent"
                                  >
                                    {language === 'en-US' ? 'Reading…' : '读取中…'}
                                  </span>
                                ) : bf.done ? (
                                  <span
                                    data-testid="tg-monitor-backfill-done"
                                    className="text-success"
                                  >
                                    {language === 'en-US' ? 'Backfill complete' : '回溯完成'}
                                  </span>
                                ) : null}
                                {/* BUG-382 的「最新边界」保留（同步游标是回溯的终点边界），
                                    但降为最次一级：消息号对用户没有日历意义。 */}
                                <span className="text-muted/70" data-testid="tg-monitor-backfill-latest">
                                  {t('tg.backfillLatest', { id: ch.lastMessageId ?? 0 })}
                                </span>
                              </div>
                              {/* BUG-457：分母已由天粒度给出 ⇒ 进度条可以如实表达比例
                                  （旧版「满宽脉冲条」只表示还在跑，是因为当时没有分母）。 */}
                              <div
                                className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-3"
                                data-testid="tg-monitor-backfill-bar"
                              >
                                <div
                                  className={cn(
                                    'h-full rounded-full bg-emerald-500/70 transition-[width]',
                                    bf.reading && 'animate-pulse',
                                  )}
                                  style={{
                                    width: `${
                                      bf.totalDays > 0
                                        ? Math.round((bf.doneDays / bf.totalDays) * 100)
                                        : 0
                                    }%`,
                                  }}
                                />
                              </div>
                            </div>
                          )
                        })()
                      ) : lastBackfill.has(ch.id) ? (
                        /* BUG-382：回溯完成/取消后的痕迹 —— 服务端 clear_backfill 后
                           `backfillUntil` 归零、进度条消失，没有这行用户就不知道
                           「上次回溯到哪/是否取消过」。 */
                        <div
                          data-testid="tg-monitor-backfill-last"
                          data-cancelled={lastBackfill.get(ch.id)!.cancelled ? 'true' : 'false'}
                          className="mb-1 truncate rounded-md bg-surface-2/40 px-2 py-1 text-[12px] text-muted"
                        >
                          {lastBackfill.get(ch.id)!.cancelled
                            ? t('tg.backfillLastCancelled', { date: lastBackfill.get(ch.id)!.date })
                            : t('tg.backfillLastDone', { date: lastBackfill.get(ch.id)!.date })}
                        </div>
                      ) : null}
                      {/* 表单挂在行下方（不是弹窗）：弹窗要处理定位/遮挡/关闭，
                          而这只是「选个日期 + 一个按钮」，内联更稳也更好测。 */}
                      {backfillOpen ? (
                        <div
                          data-testid="tg-monitor-backfill-form"
                          className="mb-1 rounded-md border border-border-subtle bg-surface-2/40 p-2"
                        >
                          <p className="mb-1.5 text-[12px] leading-relaxed text-muted">
                            {t('tg.backfillHint')}
                          </p>
                          <div className="flex items-center gap-2">
                            <label
                              htmlFor={`tg-backfill-date-${ch.id}`}
                              className="shrink-0 text-[12px] text-fg-mid"
                            >
                              {t('tg.backfillDateLabel')}
                            </label>
                            <input
                              id={`tg-backfill-date-${ch.id}`}
                              type="text"
                              inputMode="numeric"
                              placeholder="YYYY-MM-DD"
                              data-testid="tg-monitor-backfill-date"
                              aria-label={t('tg.backfillDateLabel')}
                              value={backfillDate}
                              onChange={(e) => setBackfillDate(e.target.value)}
                              className="h-9 min-w-0 flex-1 rounded-md border border-border-subtle bg-surface px-2 text-[13px] text-fg-strong"
                            />
                          </div>
                          <div className="mt-2 flex items-center justify-between">
                            {/* BUG-398：表单之前只有「开始回溯」一个出口 —— 不想起回溯时
                                用户被卡在表单里、只能点开始。补显式「关闭」入口
                                （toggle 仍可关，但必须有一个看得见的关闭钮）。 */}
                            <Button
                              variant="ghost"
                              size="xs"
                              data-testid="tg-monitor-backfill-close"
                              disabled={backfillBusy}
                              onClick={() => {
                                setBackfillFor(null)
                                setBackfillDate('')
                              }}
                              className="h-9 px-3 text-[12px]"
                            >
                              {t('tg.backfillClose')}
                            </Button>
                            <Button
                              variant="secondary"
                              size="xs"
                              data-testid="tg-monitor-backfill-start"
                              disabled={backfillBusy}
                              onClick={() => void doBackfill(ch.id)}
                              className="h-9 px-3 text-[12px]"
                            >
                              {t('tg.backfillStart')}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      </div>
                    )
                  })
                )}
                {monitorVisible < monitoredRows.length ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    data-testid="tg-monitor-show-more"
                    data-shown={monitorVisible}
                    data-total={monitoredRows.length}
                    onClick={() => setMonitorVisible((v) => nextPageCount(v, monitoredRows.length))}
                    className="mt-1 h-7 w-full shrink-0 text-[12px]"
                  >
                    {language === 'en-US'
                      ? `Show more (${monitoredRows.length - monitorVisible} left)`
                      : `显示更多（还有 ${monitoredRows.length - monitorVisible} 条）`}
                  </Button>
                ) : null}
              </div>
            )}
          </section>
  )

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-testid="tg-panel-root"
      /* BUG-095：四态是面板的 DOM 事实（不靠翻译文案判态） */
      data-tg-state={tgSwitch.state}
    >
      {/*
        原先这里的顶部工具条只为「缓存管理」一个按钮而存在：1248x41 的容器里只有
        一个 89x28 的按钮 —— 一整行被单个按钮占着。入口已上移到上下文栏右槽
        （`TgCacheEntry`，与连接态/速度同处一行），本行整条删除，不留空 div 占位。
      */}
      <div className="flex min-h-0 flex-1">
      {/*
        M0-T05：五路分流（按优先级从上到下）。
        1. `tgUnbound`：服务在跑、没有登录会话 → 未绑定引导（判据见上）。
        2. `tgBroken`：链路真断 → 红色故障卡（这是「配好了但连不上」，
           与「没启用」不是一类事，故排在启用态之前）。
        3. `tgDisabled`（`known && !enabled`）：用户主动关着插件 → 引导去启用。
           （`!known` 的「服务未启动 / daemon 不可达」不算禁用，归下方「正在启动」。）
        4. `needConfig && !alive`：APP 首启缺凭证 → 原有配置表单。
        5. `!tgReady`：开着但 daemon 还没拉起 → 「正在启动」。
        6. 其余：正常两栏。
        历史：「TG 不可用就把用户弹回文件域」的 effect 已删（见 MainLayout），
        入口在任何状态下都不消失，改由这里的空态把原因说清。
      */}
      {tgUnbound ? (
        <TgOnboarding
          mode="unbound"
          onBind={onOpenAccounts}
          reasonKey={reasonKey}
          showReason={showReason}
        />
      ) : tgBroken ? (
        /* 链路故障：说明「为什么用不了」，而不是给一个空列表 */
        <div className="flex flex-1 items-center justify-center p-6" data-testid="tg-panel-broken">
          <div className="w-full max-w-md rounded-lg border border-danger/30 bg-danger/10 p-5">
            <h3 className="text-[14px] font-semibold text-danger" data-testid="tg-panel-broken-title">
              {t('tg.linkDown')}
            </h3>
            <p className="mt-1 text-[12px] leading-relaxed text-danger/90">
              {/* 面板内不自带「连接诊断」，故用面板专属文案（不指向账号页才有的区块） */}
              {t('tg.linkDownHint')}
            </p>
            {/* 原文不进 DOM（BUG-088）：只渲染分类降级后的中文文案 */}
            {showReason && (
              <p className="mt-3 rounded-md bg-surface/60 px-2 py-1.5 text-[12px] leading-relaxed text-danger">
                {t(reasonKey)}
              </p>
            )}
            {/* BUG-095：重试入口常驻（不是只在故障面板里出现一次就消失） */}
            {tgSwitch.showRetry && (
              <div className="mt-4 flex items-center gap-2">
                <Button
                  size="sm"
                  className="h-8 text-xs"
                  data-testid="tg-retry"
                  disabled={tgRetrying}
                  onClick={() => void onRetryTg()}
                >
                  {tgRetrying ? t('tg.retrying') : t('tg.retry')}
                </Button>
                <span className="text-[12px] text-danger/80" data-testid="tg-retry-hint">
                  {language === 'en-US'
                    ? 'Network/proxy changed? Restart the TG plugin to apply it.'
                    : '刚恢复网络或改过代理？重试会重启 TG 插件使配置生效。'}
                </span>
              </div>
            )}
          </div>
        </div>
      ) : tgDisabled ? (
        /*
         * 插件未启用（M0-T05）：入口常驻后这里必须给出行动出口。
         * 「启用 Telegram 采集」跳到设置·Telegram —— 复用唯一的开关实现，
         * 不在这里另起一套启停逻辑。
         */
        <TgOnboarding mode="disabled" onEnable={onOpenAccounts} />
      ) : needConfig && !alive ? (
        /* APP 首启：与设置页共用同一张凭证卡（BUG-1095），不再有第二套表单。 */
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-md rounded-lg border border-border-subtle bg-surface p-5">
            <TgCredentialPanel
              source={credentialSource}
              apiId={cfgId}
              apiHash={cfgHash}
              apiIdMask={apiIdMask}
              apiHashMask={apiHashMask}
              updatedAt={credentialUpdatedAt}
              saving={savingCfg}
              onApiIdChange={setCfgId}
              onApiHashChange={setCfgHash}
              onSave={() => void saveSetup()}
            />
          </div>
        </div>
      ) : !tgReady ? (
        /*
         * BUG-389：此前无论「daemon 不可达」「插件没起」「真在启动」都写
         * 「Telegram 正在启动」—— 服务全灭时用户被这句话骗着干等，进而读成
         * 「数据全没了」。现在按可核原因分流（见 `tgOnboardMode`），三态各自
         * 带可复制诊断串；「正在启动」只在进程确实在跑、会话未就绪时出现。
         * 仍**刻意无按钮** —— 手动重试曾让 TG 进程有两个主人互相 kill（BUG-178）。
         */
        <TgOnboarding
          mode={tgOnboardMode}
          diag={tgDiag}
          lastError={tgService.lastError}
        />
      ) : (
        <>
      <aside className="flex w-72 shrink-0 flex-col border-r border-border-subtle bg-surface/30">
        {/*
         * BUG-767（用户 2026-11-03，**推翻**原「单一滚动容器」设计）：左栏两段式——
         * ① 收集规则独占剩余高度、列表自己滚；② 订阅分组 `shrink-0` 底部强制占位。
         * 原设计（两节共用一个滚动容器）在规则变多时把订阅分组整体推出视口，
         * 正是用户报的「不能被收集规则推出显示范围，滚动应该针对收集规则」。
         *
         * **左栏只有 2 节**（BUG-507，用户 2026-10-29 裁定「次TAB可以留2个」）：
         *   ① 收集规则（默认展开 = 每日第一眼）
         *   ② 订阅分组 → 频道（默认折叠 = 优先级表达，不是功能隐藏）
         *
         * 监控**不在这里**：它不是导航对象，而是「订阅关系上的一个布尔」的汇总，
         * 已上移到 root 标题右槽（`ContextBar` 的 `tg-monitor-menu`），面板用
         * portal 渲染。此前把它做成第三节，导致同一批频道实体在左栏出现两次，
         * 192px 宽里挤到标题全截断。
         *
         * （BUG-330 第三次复报：监听链状态条与 ①②③ 漏斗编号为无授权元素，已撤——
         *  元素授权台账见 BUG-330 复报记录；常量计数仍与 API 真值同源。）
         */}
        <div className="flex min-h-0 flex-1 flex-col">
          {/* ===== ① 收集规则 · 我要监听的关键词（默认展开） ===== */}
          <section id="tg-section-filter" className="flex min-h-0 flex-1 flex-col border-b border-border-subtle/60 pb-1">
            <div className="flex items-center gap-1.5 px-3 py-1.5">
              {/*
               * BUG-101：折叠指示器此前是 10px 纯文本字符（读起来像装饰）且与标题共用
               * 同一个 <button>（点标题就折叠）。现为独立 lucide chevron 真控件
               *（热区 24×24），标题文字本身不可点（BUG-320）。
               */}
              <button
                type="button"
                aria-label={filterOpen ? t('tg.filterCollapse') : t('tg.filterExpand')}
                aria-expanded={filterOpen}
                aria-controls="tg-filter-list-body"
                data-testid="filter-collapse-toggle"
                onClick={() => setFilterOpen((v) => !v)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
              >
                {filterOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
                {t('tg.filterHeading')}
              </h3>
              {/*
               * BUG-439：检索入口与新建入口同形态（h-7 secondary 图标钮，BUG-344 token），
               * 贴在 `+` 左边。点它才展开那行 Input；再点 / Esc 收起并清空检索词。
               */}
              <Button
                variant="secondary"
                size="icon-sm"
                className="shrink-0"
                aria-label={t('tg.filterSearchToggle')}
                aria-expanded={filterSearchOpen}
                aria-controls="tg-filter-search-field"
                data-testid="tg-filter-search-toggle"
                onClick={() => (filterSearchOpen ? closeFilterSearch() : setFilterSearchOpen(true))}
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              {/*
               * 节头动作钮 token（BUG-344）：h-7 + 有边框有底色（secondary）。
               * BUG-327「存在≠可用」与 BUG-344「按钮过大/右边还有文字」的共同解 =
               * **可见性由边框+底色承担，不由尺寸+文字承担**：v3 的 h-9 图标+文字是
               * 对 BUG-327 的过度矫正（把「看得见」错当成「要大要有字」）；收敛为
               * 28px 图标钮 + secondary 边框底色后，既是真按钮又不占版面。
               * v3 新建入口（用户 2026-10-20 裁定）：节标题右上角图标钮 → 弹窗。
               * 撤掉规则列表下方常驻的「一行 Input + 添加按钮」——用户原话「当前下方
               * 一行的方式严重破坏了整体设计」。弹窗内控件沿用 BUG-329 既有 testid
               * （验收 selector 不变）。
               */}
              <Button
                variant="secondary"
                size="icon-sm"
                className="shrink-0"
                aria-label={t('tg.filterNewDlgTitle')}
                aria-expanded={filterDlgOpen}
                aria-haspopup="dialog"
                data-testid="tg-filter-new"
                onClick={() => setFilterDlgOpen((v) => !v)}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            {filterOpen && (
              <>
                {/*
                 * BUG-1211 M4：检索框必须在滚动体**之外**。
                 * 放在 `#tg-filter-list-body`（overflow-y-auto）里时，输入框 focus ring
                 * 的右/下两边被容器裁掉（实测 body 仅 25px）；`Input.stripSizing()` 还会
                 * 静默剥掉调用方的 h-9 / text-[12px]。这里用 bare 复合字段：外层画唯一
                 * 可见框并给足 36px，清空键常驻在同一外层内。
                 */}
                {filterSearchOpen && (
                  <div id="tg-filter-search-field" className="shrink-0 px-1.5 pb-1.5">
                    <div className="relative flex h-9 items-center rounded border border-border-subtle bg-surface px-2 focus-within:ring-2 focus-within:ring-accent/50">
                      <Input
                        bare
                        autoFocus
                        value={filterQuery}
                        onChange={(e) => setFilterQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') closeFilterSearch()
                        }}
                        placeholder={t('tg.filterSearchPlaceholder')}
                        aria-label={t('tg.filterSearchPlaceholder')}
                        data-testid="tg-filter-search"
                        className="min-w-0 flex-1 pr-7"
                      />
                      {/* BUG-1211 M4：清空键常驻（空态淡化但可见），且收进外层可见框内。 */}
                      <button
                        type="button"
                        onClick={(e) => {
                          const input = e.currentTarget.parentElement?.querySelector('input')
                          setFilterQuery('')
                          input?.focus()
                        }}
                        className={cn(
                          'absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong',
                          !filterQuery.trim() && 'opacity-40',
                        )}
                        title={t('common.clear')}
                        aria-label={t('common.clear')}
                        data-testid="tg-filter-search-clear"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
                <div id="tg-filter-list-body" className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
                {/*
                 * BUG-329/439 收敛：新建筛选输入框收成「点 + 展开 / 再点 + 或 Esc 收起」
                 * 的行内形态，紧贴 + 所在节头下方，不再浮层遮挡内容。
                 * 关键：仍包在 `tg-filter-dialog` 容器内 ⇒ 满足验收「输入不得是节内常驻
                 * 行」（只有 filterDlgOpen 时才存在），且 `tg-filter-input` 仍在弹层内。
                 */}
                {/*
                  BUG-705：编辑弹层。与「+ 新建」同一形态、同一位置（节头下方），
                  不复用同一个弹层是因为两者的**必填语义不同**：新建可以不填显示名
                  （缺省同关键词），编辑时显示名与关键词都是既有值，清空即非法。
                */}
                {filterEdit && (
                  <div
                    role="dialog"
                    aria-label={t('tg.filterEditTitle')}
                    data-testid="tg-filter-edit-dialog"
                    className="mb-1.5 rounded-md border border-border-subtle bg-surface p-2 shadow-sm"
                  >
                    <p className="px-1 pb-1.5 text-[12px] font-semibold text-fg-strong">
                      {t('tg.filterEditTitle')}
                    </p>
                    <Input
                      autoFocus
                      value={filterEdit.label}
                      onChange={(e) =>
                        setFilterEdit((v) => (v ? { ...v, label: e.target.value } : v))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void saveFilterEdit()
                        if (e.key === 'Escape') setFilterEdit(null)
                      }}
                      placeholder={t('tg.filterLabelDlgPlaceholder')}
                      aria-label={t('tg.filterLabelPlaceholder')}
                      data-testid="tg-filter-edit-label"
                      className="h-8 text-[13px]"
                    />
                    <Input
                      value={filterEdit.keyword}
                      onChange={(e) =>
                        setFilterEdit((v) => (v ? { ...v, keyword: e.target.value } : v))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void saveFilterEdit()
                        if (e.key === 'Escape') setFilterEdit(null)
                      }}
                      placeholder={t('tg.filterKeywordPlaceholder')}
                      aria-label={t('tg.filterKeyword')}
                      data-testid="tg-filter-edit-keyword"
                      className="mt-1 h-8 text-[13px]"
                    />
                    <p
                      data-testid="tg-filter-edit-hint"
                      className="mt-1 px-1 text-[12px] leading-relaxed text-muted"
                    >
                      {t('tg.filterEditHint')}
                    </p>
                    <div className="mt-1.5 flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-[12px]"
                        onClick={() => setFilterEdit(null)}
                      >
                        {t('tg.cancel')}
                      </Button>
                      <Button
                        size="sm"
                        className="h-8 px-2 text-[12px]"
                        onClick={() => void saveFilterEdit()}
                        disabled={!filterEdit.label.trim() || !filterEdit.keyword.trim() || filterAdding}
                        data-testid="tg-filter-edit-save"
                      >
                        {filterAdding ? t('tg.filterSaving') : t('tg.filterEditSave')}
                      </Button>
                    </div>
                  </div>
                )}
                {filterDlgOpen && (
                  <div
                    role="dialog"
                    aria-label={t('tg.filterNewDlgTitle')}
                    data-testid="tg-filter-dialog"
                    className="mb-1.5 rounded-md border border-border-subtle bg-surface p-2 shadow-sm"
                  >
                    <p className="px-1 pb-1.5 text-[12px] font-semibold text-fg-strong">
                      {t('tg.filterNewDlgTitle')}
                    </p>
                    <Input
                      autoFocus
                      value={filterDraft}
                      onChange={(e) => setFilterDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void addFilter()
                        if (e.key === 'Escape') setFilterDlgOpen(false)
                      }}
                      placeholder={t('tg.filterKeywordPlaceholder')}
                      aria-label={t('tg.filterKeyword')}
                      data-testid="tg-filter-input"
                      className="h-8 text-[13px]"
                    />
                    <Input
                      value={filterLabelDraft}
                      onChange={(e) => setFilterLabelDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void addFilter()
                        if (e.key === 'Escape') setFilterDlgOpen(false)
                      }}
                      placeholder={t('tg.filterLabelDlgPlaceholder')}
                      aria-label={t('tg.filterLabelPlaceholder')}
                      data-testid="tg-filter-label-input"
                      className="mt-1 h-8 text-[13px]"
                    />
                    <div className="mt-1.5 flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-[12px]"
                        onClick={() => setFilterDlgOpen(false)}
                      >
                        {t('tg.cancel')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-8 px-2 text-[12px]"
                        onClick={() => void addFilter()}
                        disabled={!filterDraft.trim() || filterAdding}
                        data-testid="tg-filter-add"
                      >
                        {filterAdding ? t('tg.filterAdding') : t('tg.filterAdd')}
                      </Button>
                    </div>
                  </div>
                )}
                {/* BUG-1211 M4：节内检索框已移至本滚动体之外（见上方
                    `#tg-filter-search-field`）——留在 overflow-y-auto 内会被裁边框。 */}
                {/* BUG-390：命中数作用域可见性 —— count_filter_hits 只统计「监控中」
                    频道的消息（filter_ignores_unmonitored_channels 钉死该语义），
                    监控列表为空时全部关键词恒 0，被读成「数据全没了」。让 0 自带
                    解释：无监控频道且有规则时渲染作用域提示，不改计数语义。 */}
                {monitoredList.length === 0 && filters.length > 0 && (
                  <p
                    data-testid="tg-filter-scope-hint"
                    className="mx-1 mb-1 rounded-md border border-border-subtle bg-surface-2/50 px-2 py-1.5 text-[12px] leading-relaxed text-muted"
                  >
                    {t('tg.filterScopeHint')}
                  </p>
                )}
                {/* 文字筛选（BUG-329）：每条规则是**并列的一个条目**（用户裁定
                    「一条相当于一条监控」），不是单频道内叠加条件的复合过滤器。 */}
                <div className="space-y-1" data-testid="tg-filter-list">
                  {/* BUG-1084：全部规则都已完成时活动列表为空 —— 这是「没有活动规则」，
                      不是「没有规则」。文案须引导去历史查看，不能说成从未建过规则。 */}
                  {filters.length === 0 ? (
                    <p className="px-2 py-2 text-[12px] leading-relaxed text-muted">
                      {t('tg.filterEmpty')}
                    </p>
                  ) : shownRules.length === 0 ? (
                    // 有活动规则但检索落空 => 「没有匹配」；活动集本身为空
                    // （全都已停止、已移入历史）=> 「去历史看」。两者文案不同，不能混为一谈。
                    historyFilters.length > 0 ? (
                      <p
                        className="px-2 py-2 text-[12px] leading-relaxed text-muted"
                        data-testid="tg-filter-all-done"
                      >
                        {t('tg.filterAllDoneHint')}
                      </p>
                    ) : (
                      <p className="px-2 py-2 text-[12px] leading-relaxed text-muted">
                        {t('tg.filterNoRulesMatch')}
                      </p>
                    )
                  ) : (
                    visibleRules.map((f) => {
                      const active = activeFilter?.id === f.id
                      /* label≡keyword 去重（v3）：routes.rs label 缺省 = keyword、前端旧版
                         不传 label ⇒ UI 所建规则 100% 同词，标题行 + 副行渲染出"同一文字
                         2 串"（用户投诉）。判据：两者相同 ⇒ 只留标题行；用户自起显示名
                         （两者不同）时才两行都显。 */
                      const sameAsKeyword = f.label === f.keyword
                      return (
                        <div
                          key={f.id}
                          data-testid="tg-filter-row"
                          /* BUG-1275：本列表只承载「监听中」规则，状态对机器可读；
                             人眼不需要一枚「监听中」徽标（M11 继续有效）。 */
                          data-status="listening"
                          /*
                           * BUG-668：两颗 36×36 动作钮（✓/↺ 与 ✕）原先常驻在行内，
                           * 占 80px / 276px = **29%**（用户「2个按钮占用了差不多1/3位置」），
                           * 规则名被挤到约 3 个汉字。
                           *
                           * 现在动作层绝对定位、常态不占位（`page-structure-standard.md` P6）：
                           * 行宽 100% 归标题，动作在 `group-hover` / `group-focus-within` /
                           * **当前项** 三种情况显示。命中区仍 36×36（不牺牲 BUG-360 的可点性）。
                           */
                          className={cn(
                            'group relative flex items-center rounded-md transition-colors',
                            active ? 'bg-accent/10' : 'hover:bg-surface-2/70',
                          )}
                        >
                          <button
                            onClick={() => {
                              enterTransient(`filter:${f.id}`)
                              /* 点开这条规则 = 已读（TGM-04，同频道 mark read 范式）：
                                 本地先乐观归零，再让服务端推进游标；失败静默回真值。 */
                              setFilters((prev) =>
                                prev.map((x) =>
                                  x.id === f.id && (x.newHits ?? 0) > 0
                                    ? { ...x, newHits: 0 }
                                    : x,
                                ),
                              )
                              // 钉住这一行，避免点击后 newHits 归零被活动过滤踢走。
                              setReadFilterIds((prev) => new Set(prev).add(f.id))
                              void markTgFilterRead(f.id).catch(() => {})
                            }}
                            aria-label={t('tg.filterRowA11y', {
                              label: f.label,
                              n: f.hits,
                            })}
                            data-testid="tg-filter-chip"
                            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                          >
                            {/* M6-2：动作层绝对定位，常态不占位；可见时内容区让出 100px，
                                标题继续 truncate，不再被 ✓/✕ 压住（BUG-668/765 不回退）。 */}
                            <div
                              className={cn(
                                'min-w-0 flex-1',
                                active
                                  ? 'pr-[100px]'
                                  : 'group-hover:pr-[100px] group-focus-within:pr-[100px]',
                              )}
                            >
                              <p
                                className="truncate text-[13px] font-medium text-fg-strong"
                                title={f.label}
                                data-testid="tg-filter-row-label"
                              >
                                {f.label}
                                {/* BUG-1256 复报（用户重启新 bin 仍重叠）：此前「已读」
                                    放在行右端徽标区，与绝对定位动作层（编辑/✓/✗）
                                    靠 opacity 让位互斥；WebView2 的 CSS :hover 与
                                    React active 状态不同步时仍会压字。改到标题文本区
                                    前缀，与右端动作层物理隔离 —— 几何上不可能重叠，
                                    不依赖任何 hover / transition 时序。 */}
                                {readFilterIds.has(f.id) && !(f.newHits && f.newHits > 0) ? (
                                  <span
                                    data-testid="tg-filter-read-badge"
                                    data-filter-id={f.id}
                                    className="ml-1.5 inline-flex shrink-0 items-center rounded border border-border-subtle px-1 py-0 text-[10px] align-middle text-muted"
                                  >
                                    {t('tg.filterReadMark')}
                                  </span>
                                ) : null}
                              </p>
                              {!sameAsKeyword && (
                                <p className="truncate text-[12px] text-muted">“{f.keyword}”</p>
                              )}
                            </div>
                            {/* +N 新命中徽标（TGM-04 新增；0 不渲染——同 BUG-329 徽标纪律）。
                                BUG-765：hover/聚焦/当前项时动作层从右端盖进来，右端三枚
                                徽标与按钮重叠（用户「+N 在光标进入时没有隐藏导致样式重叠」）
                                ⇒ 徽标让位：动作层可见的三种情况下 opacity-0（占位不变）。 */}
                            {(f.newHits ?? 0) > 0 && !readFilterIds.has(f.id) ? (
                              <span
                                data-testid="tg-filter-new-badge"
                                data-count={f.newHits}
                                title={t('tg.filterNewBadge', { n: f.newHits })}
                                className={cn(
                                  /* BUG-1275：与「已停止」共用同一几何基类（11px / py-0.5 / leading-4 / rounded-md），
                                     只留配色差异；禁止单枚写 12px 造成同列割裂。 */
                                  'shrink-0 rounded-md border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[11px] leading-4 tabular-nums text-accent transition-opacity',
                                  'group-hover:opacity-0 group-focus-within:opacity-0',
                                  active && 'opacity-0',
                                )}
                              >
                                +{f.newHits}
                              </span>
                            ) : null}
                            {/* 命中计数（BUG-360）：`aria-hidden` —— 它已由行的 aria-label
                                说明（「命中 N 条」）。不藏的话辅助技术会把标签与计数读成
                                一串无分隔的文字（"琼明神女录14 条"），正是用户报的
                                「展示的内容也是混乱的」在可访问性上的同一件事。 */}
                            <span
                              data-testid="tg-filter-hits-count"
                              aria-hidden="true"
                              className={cn(
                                'shrink-0 rounded-md border border-border-subtle px-1.5 py-0.5 text-[12px] tabular-nums text-fg-mid transition-opacity',
                                'group-hover:opacity-0 group-focus-within:opacity-0',
                                active && 'opacity-0',
                              )}
                            >
                              {t('tg.filterHits', { n: f.hits })}
                            </span>
                            {/*
                              BUG-649：完成态徽标。
                              BUG-1275 / WM11（2026-12-04 用户第四轮 NG）**删除**：
                              已停止的规则不再留在本列表（分区到「收集规则历史」），
                              所以本列表里不存在「已停止」这个态，徽标成为死代码；
                              留着它就是用户反复报的「已停止仍然存在」。
                              停止监听由行内动作层「✓ 停止监听」表达，状态只表达一次。
                            */}
                          </button>
                          {/*
                           * BUG-668：动作层 —— 绝对定位在行右端，常态不占位。
                           * 渐变色从右往左铺（`from-surface`）是为了让覆盖时标题尾部自然淡出，
                           * 而不是被硬切一半；`pointer-events-none` 保证不可见时点不到。
                           */}
                          <div
                            className={cn(
                              'absolute right-0 top-0 flex h-full items-center gap-0.5 pl-2 pr-0.5',
                              'bg-gradient-to-l from-surface via-surface to-transparent',
                              'transition-opacity',
                              active
                                ? 'pointer-events-auto opacity-100'
                                : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100',
                            )}
                            data-testid="tg-filter-row-actions"
                          >
                            {/* 完成 / 重新开始（BUG-649）：单一状态位，一颗按钮两种动作。
                                BUG-699（用户 2026-11-02 第 7 条）「√ 和 × 我的要求是紧凑化」：
                                ① 尺寸从 `icon`(36×36) 收到 `icon-sm`(28×28)，间距 4→2px、
                                   左侧渐隐留白 16→8px —— 动作层总宽从 ~80px 收到 ~62px；
                                ② 字形 `✓ / ↺ / ✕` 换成 lucide 图标（`page-structure-standard.md`
                                   §4：禁止 Unicode 字形冒充图标；这三颗此前是纯文本，
                                   与相邻的 lucide 图标不同源，字号/基线都对不齐）。 */}
                            {/* BUG-705：编辑（原地改名 / 改关键词）。动作层第三颗，
                                仍是 `icon-sm` 28px、仍只在 hover / 当前项显示 ——
                                不新增常驻占位（BUG-668 的口径）。 */}
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="shrink-0 text-muted hover:text-accent"
                              onClick={() => {
                                setFilterEdit({ id: f.id, label: f.label, keyword: f.keyword })
                                setFilterDlgOpen(false)
                              }}
                              title={t('tg.filterEdit')}
                              aria-label={t('tg.filterEdit')}
                              data-testid="tg-filter-edit"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="shrink-0 text-muted hover:text-accent"
                              onClick={() => void toggleFilterDone(f)}
                              title={
                                f.doneAt && f.doneAt > 0 ? t('tg.filterReopen') : t('tg.filterDone')
                              }
                              aria-label={
                                f.doneAt && f.doneAt > 0 ? t('tg.filterReopen') : t('tg.filterDone')
                              }
                              data-testid="tg-filter-done"
                              data-done={f.doneAt && f.doneAt > 0 ? '1' : '0'}
                            >
                              {f.doneAt && f.doneAt > 0 ? (
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </Button>
                            {/* 删除钮（BUG-360）：命中区随「紧凑化」收到 28×28（仍 > 24px 最小
                                可点阈值）；常驻性由 BUG-668 收回。 */}
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="shrink-0 text-muted hover:text-danger"
                              onClick={() => void removeFilter(f.id)}
                              title={t('tg.filterRemove')}
                              aria-label={t('tg.filterRemove')}
                              data-testid="tg-filter-remove"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
                </div>
              </>
            )}
          </section>
        </div>
        {/* ===== ② 订阅分组 → 频道（默认折叠 = 优先级表达）=====
            BUG-767：本节 shrink-0 恒在底部可见（不被 ① 推出视口）；
            组列表通常很少，超长时自己限高滚动。 */}
        <section id="tg-section-channels" className="shrink-0 pt-1">
            <div className="flex h-8 items-center gap-1.5 px-3">
              <button
                type="button"
                aria-label={channelOpen ? t('tg.channelCollapse') : t('tg.channelExpand')}
                aria-expanded={channelOpen}
                aria-controls="tg-channel-list"
                data-testid="channel-collapse-toggle"
                onClick={() => setChannelOpen((v) => !v)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
              >
                {channelOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
                {t('tg.navChannels')}
              </h3>
              {/*
               * BUG-340（2026-10-20 夜用户报障）：节头原有三样全撤——① `(524)` dialogs
               * 全量扫描原始计数；②「N 个监控中」二手数；③「正在后台扫描订阅列表…」
               * 脉冲点。BUG-1364 / M37：原节头动作钮「重新扫描订阅」也撤除，重扫能力
               * 并入页面级「刷新」（bump tgDialogsRefreshRev）；该位置让给收藏快捷入口。
               * 节头只留标题 + 收藏（ Saved Messages 导航，无计数、无 group 语义）。
               */}
              {savedSection ? (
                <Button
                  key={savedSection.key}
                  type="button"
                  data-testid="tg-saved-shortcut"
                  onClick={() => {
                    if (savedChatId) onTgModeChange(`channel:${savedChatId}`)
                  }}
                  variant={TONE_VARIANT.subtle}
                  size="xs"
                  className={cn('shrink-0', selectedId === savedChatId && 'font-medium')}
                >
                  <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="truncate">{savedSection.title}</span>
                </Button>
              ) : null}
            </div>
            {channelOpen && (
              <>
                <div id="tg-channel-list" className="max-h-64 overflow-y-auto p-1.5">
                  {groupSections.map((sec) => {
                    const active = groupMode === sec.key
                    const cls = cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors',
                      active
                        ? 'bg-accent/10 font-medium text-fg-strong'
                        : 'text-fg-mid hover:bg-surface-2/70',
                    )
                    return (
                      <button
                        key={sec.key}
                        data-testid="tg-group-row"
                        data-group-key={sec.key}
                        onClick={() => onTgModeChange(tgModeOfGroupKey(sec.key))}
                        className={cls}
                      >
                        <span className="min-w-0 flex-1 truncate">{sec.title}</span>
                        {sec.count !== undefined ? (
                          <span className="shrink-0 text-[12px] text-muted">{sec.count}</span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </section>
          {/* BUG-708：这里**故意没有**第三节。
              `fd531fb`（BUG-700）曾把监控面板塞成左栏第三节，撤掉了 BUG-507 的定案
              （用户 2026-11-02 复报「监控频道 又出现回退. 右上角(✅), 现在又回退到次栏列表了」）。
              左栏恒 2 节：① 收集规则 ② 订阅分组 → 频道。监控面板由 root 标题右槽
              （`ContextBar` 的 `tg-monitor-menu`）打开，portal 到 body —— 见本文件下方。 */}
      </aside>

      {/*
       * BUG-507 / BUG-708：监控面板 —— 由 root 标题右槽的 `tg-monitor-menu` 打开。
       *
       * 为什么 portal 到 body：面板要浮在整页之上，而左栏（`overflow`）与主列
       * 都带裁剪，放在任何一节里都会被切掉；同时它不能是左栏的子节 ——
       * 否则「次 TAB 只有 2 个」这条又破了。
       *
       * 关闭：点面板外的遮罩层。面板内部点击不冒泡（否则选日期就关了）。
       */}
      {monitorMenuOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-40"
            data-testid="tg-monitor-overlay"
            onMouseDown={() => setMonitorMenuOpen(false)}
          >
            <div
              className="absolute right-3 top-[52px] flex max-h-[min(70vh,560px)] w-[360px] flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-2xl"
              onMouseDown={(e) => e.stopPropagation()}
            >
              {monitorPanel}
            </div>
          </div>,
          document.body,
        )}

      {historyMenuOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-40"
            data-testid="tg-history-overlay"
            onMouseDown={() => setHistoryMenuOpen(false)}
          >
            <div
              className="absolute right-3 top-[52px] flex max-h-[min(70vh,560px)] w-[360px] flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-2xl"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2 border-b border-border-subtle/60 px-3 py-2">
                <History className="h-4 w-4 text-muted" aria-hidden="true" />
                <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
                  {t('tg.historyRule')}
                </h3>
                <button
                  type="button"
                  onClick={() => setHistoryMenuOpen(false)}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[12px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                  data-testid="tg-history-close"
                >
                  {t('media.done')}
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {historyFilters.length === 0 ? (
                  <p
                    className="px-3 py-6 text-center text-[12px] text-muted"
                    data-testid="tg-history-empty"
                  >
                    {language !== 'en-US' ? '还没有已停止的规则' : 'No stopped rules yet'}
                  </p>
                ) : (
                  windowRows(historyFilters, historyVisible).map((f) => (
                    <div
                      key={f.id}
                      role="button"
                      tabIndex={0}
                      /* BUG-1257 / M9：历史 = 「收起」状态，不是清除。收起的规则
                         必须能点开查看命中工作台；只给「重新监听」一颗按钮等于
                         状态可取、内容不可读，功能链断在这里。 */
                      onClick={() => {
                        enterTransient(`filter:${f.id}`)
                        setHistoryMenuOpen(false)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          enterTransient(`filter:${f.id}`)
                          setHistoryMenuOpen(false)
                        }
                      }}
                      className="flex cursor-pointer items-center gap-2 border-b border-border-subtle/40 px-3 py-2 last:border-b-0 hover:bg-surface-2/70"
                      data-testid="tg-history-row"
                      data-filter-id={f.id}
                      data-status={
                        f.doneAt && f.doneAt > 0
                          ? 'stopped'
                          : (f.newHits ?? 0) > 0
                            ? 'updated'
                            : 'listening'
                      }
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12px] text-fg-mid" title={f.label}>
                          {f.label}
                          {/* BUG-1273/M10：状态只在活动规则行表达一次。历史行同屏展示
                              同一批规则时不再重复活动行的文字状态胶囊，避免与
                              「停止监听」动作并列造成状态二次说明；机器可读状态
                              由本行 data-status 保留。 */}
                        </p>
                        <p className="truncate text-[11px] text-muted">
                          {language !== 'en-US' ? '关键词' : 'keyword'}: {f.keyword}
                          {f.doneAt ? ` · ${language !== 'en-US' ? '停止于' : 'stopped'} ${fmtTime(f.doneAt * 1000)}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void toggleFilterDone(f)
                        }}
                        className="shrink-0 rounded border border-border-subtle bg-surface-2 px-2 py-1 text-[12px] text-fg-mid hover:bg-surface-2/70"
                        data-testid="tg-history-relisten"
                      >
                        {f.doneAt && f.doneAt > 0
                          ? language !== 'en-US' ? '重新监听' : 'Re-listen'
                          : t('tg.filterDone')}
                      </button>
                    </div>
                  ))
                )}
                {historyVisible < historyFilters.length ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    data-testid="tg-history-show-more"
                    data-shown={historyVisible}
                    data-total={historyFilters.length}
                    onClick={() => setHistoryVisible((v) => nextPageCount(v, historyFilters.length))}
                    className="m-1 h-7 w-[calc(100%-0.5rem)] shrink-0 text-[12px]"
                  >
                    {language === 'en-US'
                      ? `Show more (${historyFilters.length - historyVisible} left)`
                      : `显示更多（还有 ${historyFilters.length - historyVisible} 条）`}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* ===== 第二列：单一 tgMode 五分支（TGM-03：删四态与优先级链） ===== */}
      <section className="relative flex min-w-0 flex-1 flex-col bg-surface/20">
        {(tgFilterId !== null && activeFilter && tgMode !== 'search') ? (
          /* `filter:<id>`：这条规则的命中工作台。互斥切换 —— 它在场时其它模式
             不可表达（老优先级链 `activeFilter ? … : …` 删掉的原因）；
             BUG-670 例外：命中 search 瞬态时让位给搜索结果（选项 B：有词搜索优先）。 */
          <TgFilterPanel
            filter={activeFilter}
            onClose={() => exitTransient()}
            onIngested={() => {
              void refreshFilters()
            }}
            onChooseIngestTitle={chooseIngestTitle}
            /* BUG-994-b：收集规则命中的「在 TG 中查看」此前是死按钮 —— 面板已声明
               onOpenContent 并下传给 TgHitDetail，但宿主没接，prop 恒 undefined ⇒
               `{onOpenContent ? … : null}` 把按钮整块摘掉。复用与链接卡/查询命中
               同一个 onBubbleOpenLink（setLocateReq + channel:<id>），不新造跳转链。 */
            onOpenContent={onBubbleOpenLink}
          />
        ) : tgMode === 'search' ? (
          <>
            {/*
              * BUG-665：这里原先是「空占位 + 裸计数 + 清除」—— 709px 宽的头部里只有右端 55px
              * 有内容（占 7.9%），用户看到的就是一条 32px 高的空条（报障原话「顶部出现错误样式」）。
              *
              * 现在按 `page-structure-standard.md` P1/P2 给主体：左 = **这一屏是什么**
              * （找到 N 条），右 = **在找什么**（关键词回显）。
              * 头部的「清除」已删：清空搜索只有一个入口 = 搜索框里的 ✕；退出搜索视图由
              * 下方 effect（`committed` 变空 ⇒ `exitTransient`）承担，不需要第二颗同义按钮。
              */}
            <header className="flex shrink-0 items-baseline gap-2 border-b border-border-subtle/60 px-4 py-2.5">
              <h3
                className="shrink-0 text-[13px] font-semibold text-fg-strong"
                data-testid="tg-search-result-title"
              >
                {t('tg.searchResultTitle', { n: globalHits.length })}
              </h3>
              {globalSearch ? (
                <span
                  className="min-w-0 flex-1 truncate text-[12px] text-muted"
                  data-testid="tg-search-result-keyword"
                  title={globalSearch}
                >
                  “{globalSearch}”
                </span>
              ) : (
                <span className="min-w-0 flex-1" />
              )}
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {globalSearching ? (
                <p className="px-2 py-6 text-center text-xs text-muted">{t('tg.searching')}</p>
              ) : globalGroups.length === 0 ? (
                <div className="px-4 py-6 text-center">
                  <p className="text-xs text-muted">{t('tg.searchNoMatch')}</p>
                  <p className="mt-1 text-[12px] text-muted/80">{t('tg.globalSearchScope')}</p>
                </div>
              ) : (
                globalGroups.map(([title, hits]) => (
                  <div key={title} className="mb-2">
                    <p className="sticky top-0 z-10 truncate bg-surface/95 px-2 py-1 text-[12px] font-semibold text-muted backdrop-blur-sm">
                      {title} · {hits.length}
                    </p>
                    {hits.map((hit) => {
                      const rk = hitKeyOf(hit)
                      const open = expandedHits.has(rk)
                      const item = fromHit(hit)
                      const state = entryStateFor(item)
                      const zh = language !== 'en-US'
                      /* 状态词单源派生（BUG-170）——行与详情同用一个徽标（一套模板） */
                      const stateChip =
                        state === 'cached' ? (
                          <Chip tone="success">{t('tg.downloaded')}</Chip>
                        ) : state === 'bytesMissing' ? (
                          <Chip tone="warn">{t('tg.bytesMissing')}</Chip>
                        ) : state === 'failed' ? (
                          <Chip tone="warn">{t('tg.statusFailed')}</Chip>
                        ) : null
                      return (
                        <HitRowWithDeep
                          key={rk}
                          hit={hit}
                          item={item}
                          open={open}
                          stateChip={stateChip}
                          progress={singleProgress.get(hit.messageId)}
                          canIngest={state !== 'caching' && state !== 'queued' && state !== 'cached'}
                          zh={zh}
                          onToggle={() => toggleHit(rk)}
                          onOpenContent={onBubbleOpenLink}
                          onCacheIngest={onBubbleCacheIngest}
                          onAlbumIngest={onAlbumCacheIngest}
                          onReingest={onLinkReingest}
                        />
                      )
                    })}
                  </div>
                ))
              )}
            </div>
          </>
        ) : groupMode !== null && activeGroup ? (
          /* `channels` | `group:<x>`：分组管理列表（仅添加/取消监控，不浏览内容） */
          <>
            {/* 分组模式：组内频道列表（仅添加/取消监控，不浏览内容） */}
            <header className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 px-3 py-2.5">
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
                {activeGroup.title} ({activeGroup.count})
              </h3>
            </header>
            {/* BUG-1312：范围标签与搜索框同一行，不再让「频道」独占一行浪费空间。 */}
            <div className="flex items-center gap-2 border-b border-border-subtle/60 px-3 py-1.5">
              <span
                className="shrink-0 text-[12px] text-muted"
                data-testid="tg-group-search-scope"
              >
                {t('tg.channelSearchScope')}
              </span>
              <ClearableInput
                value={search}
                onChange={setSearch}
                onClear={() => setSearch('')}
                placeholder={t('tg.searchPlaceholder')}
                ariaLabel={t('tg.globalSearchClear')}
                clearTestid="tg-group-search-clear"
                /* BUG-1333：订阅/频道搜索框套用统一高度 token（h-8=32px）——
                   此前未设高，内层 h-full 塌成 text-xs 行高（约 20px），视觉过矮。
                   与 TgGlobalSearch / TokenSearchInput 同一高度，不破坏同一行布局。 */
                containerClassName={cn('relative min-w-0 flex-1', TOOLBAR_FIELD_HEIGHT)}
                inputClassName="h-full text-xs"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {groupChannels.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-muted">
                  {scanning ? t('tg.scanning') : t('tg.emptyGroup')}
                </p>
              ) : (
                groupChannels.map((ch) => {
                  const isMon = monitoredSet.has(ch.id)
                  return (
                    <div
                      key={ch.id}
                      className="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-surface-2/70"
                    >
                      {/* 点击频道名直接进内容页（有返回按钮兜底，不怕迷路）；开关仍只管监控 */}
                      <button
                        type="button"
                        onClick={() => {
                          // 从分组列表进内容页：记住来源，「← 返回」回到这个分组
                          cameFromListRef.current = tgMode
                          onTgModeChange(`channel:${ch.id}`)
                        }}
                        /* 可测性：验收要能按 id 定位「这一行的频道入口」，而不是只靠
                           文本猜（BUG-394 教训：文本匹配会点到同名/近似的别的东西）。 */
                        data-testid="tg-group-channel-open"
                        data-channel-id={ch.id}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <TgAvatar id={ch.id} title={ch.title} />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <p className="truncate text-[13px] font-medium text-fg-strong">{ch.title}</p>
                            {ch.pinned ? (
                              <span
                                className="shrink-0 rounded bg-amber-500/15 px-1 text-[10px] font-normal leading-4 text-amber-600"
                                data-testid="tg-channel-pinned-badge"
                              >
                                置顶
                              </span>
                            ) : null}
                          </div>
                          {ch.username && (
                            <p className="truncate text-[12px] text-muted">@{ch.username}</p>
                          )}
                        </div>
                      </button>
                      {/* BUG-301：监控开关与「打开会话」点击区**视觉分离** ——
                          分隔线 + 独立留白，误触点不再落在相邻整行热区上
                          （此前 Switch 紧贴频道名按钮，点开关变成进会话）。 */}
                      <div
                        className="ml-1 flex shrink-0 items-center border-l border-border-subtle/70 pl-3"
                        /* BUG-504：title 是**动作提示**（打开/关闭分别意味着什么），
                           不是状态词。「监控中」是状态，挂在开关上当提示只会让
                           「状态」与「能不能改」继续混在一起。 */
                        title={t('tg.monitorToggleHint')}
                        data-testid="tg-channel-monitor-switch-slot"
                      >
                        <Switch
                          checked={isMon}
                          onChange={(v) => (v ? void addMonitor(ch) : void removeMonitor(ch.id))}
                        />
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </>
        ) : selectedChannel ? (
          <>
            {/* 频道标题栏 */}
            <header
              className="flex shrink-0 items-center gap-3 border-b border-border-subtle/60 px-4 py-2.5"
              /* BUG-305：当前频道的 DOM 事实（供跨视图跳转验收断言
                 `selectedChannel.channelId === chatId`，不读 className 推断）。 */
              data-testid="tg-channel-header"
              data-channel-id={selectedChannel.id}
            >
              {cameFromListRef.current !== null && (
                <Button
                  variant="ghost"
                  /* BUG-594：与同排工具统一 32px（sm = h-8），不再用 xs = h-7 */
                  size="sm"
                  className="shrink-0 text-[12px]"
                  onClick={() => {
                    // 回到进来之前的分组列表（TGM-03：瞬态前模式同款语义）
                    const back = cameFromListRef.current ?? 'channels'
                    cameFromListRef.current = null
                    onTgModeChange(back)
                  }}
                >
                  ← {t('tg.backToFeed')}
                </Button>
              )}
              {/* BUG-594：头像降到 32px（size=8 即 h-8，TgAvatar 现行合法档中
                  最接近 h-8 的一档；原 size=9 = 36px 会把 32px 标题行撑破） */}
              <TgAvatar id={selectedChannel.id} title={selectedChannel.title} size={8} />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-baseline gap-1.5 text-sm font-semibold text-fg-strong">
                  <span className="truncate">{selectedChannel.title}</span>
                </p>
                {selectedChannel.username && (
                  <p className="truncate text-[12px] text-muted">
                    @{selectedChannel.username}
                  </p>
                )}
              </div>
              {/*
               * BUG-543（2026-10-29 用户裁定）：「监控状态应该在右边，样式应该是下拉选中」。
               *
               * 覆盖 BUG-502/503 的旧形态（状态曾是标题行内的纯文本「监控中」）：
               * 那条裁定要防的是「Chip + 取消监控」两件套被读成「状态按钮 + 命令按钮」，
               * 但它把写面整个推回了左栏 ⇒ 用户「正看着这个频道」时反而改不了。
               * 现在**状态即控件**：下拉的当前值就是状态，写同一个端点
               * （addTgMonitoredChannel / removeTgMonitoredChannel），不再有第二颗按钮。
               *
               * 位置按标题行规范（buttons.md §1）贴右端；第三态「自动入库」见 BUG-545，
               * 落地时在本 select 里加一项即可 —— 不新开第二个控件。
               */}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {/*
                  BUG-651（用户 2026-10-31 第 8 条）：「监控状态 文字删掉说了好多次了」。
                  下拉的当前值本身就是状态（不监控 / 监控中 / 自动归档），前面再挂一枚
                  「监控状态」标签只是把控件读成了表单字段，还白占标题行的宽度。
                  标签**整块删除**，可访问名改由 `aria-label` 承担（不丢无障碍语义）。
                */}
                <NativeSelect
                  id="tg-channel-monitor-select"
                  testId="tg-channel-monitor-select"
                  ariaLabel={t('tg.monitorState')}
                  /* BUG-594：与搜索框/返回按钮/头像共用同一行高度 token（32px） */
                  className={TOOLBAR_FIELD_HEIGHT}
                  disabled={monitorSaving}
                  value={
                    !monitoredSet.has(selectedChannel.id)
                      ? 'off'
                      : ((monitoredList.find((c) => c.channelId === selectedChannel.id)?.ingestTarget ?? 0) !== 0
                          ? 'archive'
                          : 'monitoring')
                  }
                  onChange={(v) => {
                    void (async () => {
                      setMonitorSaving(true)
                      try {
                        // BUG-545：三态——不监控 / 仅监控 / 自动归档。
                        // 自动归档（ingestTarget≠0）复用既有入库路径，落媒体库，不新开控件。
                        if (v === 'off') {
                          await removeMonitor(selectedChannel.id)
                        } else {
                          if (!monitoredSet.has(selectedChannel.id)) {
                            await addMonitor(selectedChannel)
                          }
                          await setTgMonitorIngestTarget(selectedChannel.id, v === 'archive' ? 1 : 0)
                          await refreshMonitored()
                        }
                      } catch (e) {
                        setError(e instanceof Error ? e.message : String(e))
                      } finally {
                        setMonitorSaving(false)
                      }
                    })()
                  }}
                  options={[
                    { value: 'off', label: t('tg.monitorOff') },
                    { value: 'monitoring', label: t('tg.monitoring') },
                    { value: 'archive', label: t('tg.monitorArchive') },
                  ]}
                />
              </div>
              {/*
               * BUG-502：头部**不承载监控写面**（写面 = 频道实体行的 Switch）。
               * 状态以纯文本并入标题行（见上），因此「状态」与「能不能点」不再
               * 混在同一个位置；BUG-503 又把写面补回左栏监控频道行——那里也是
               * 频道实体行，用户看着「我在跟这些」就能直接关掉。
               *
               * ↑ 上述两行是旧口径，已被 BUG-543 覆盖（2026-10-29）：详情栏右端的
               * 下拉是写面，左栏 Switch 仍在，两者写同一个字段。
               */}
            </header>

            {/* BUG-099：标签筛选生效条 —— 当前按哪个标签筛必须**可见、可一键清除**。
                只做「点标签进入筛选」而不给出口，等于把消息流锁死在一个标签上；
                这是「错误态不可表达」的反面（BUG-099 用户裁定：仅 `#` 标识标签）。 */}
            {activeTag ? (
              <div
                className="flex shrink-0 items-center gap-2 border-b border-border-subtle/60 px-3 py-2"
                data-testid="tg-tag-filter-bar"
                data-active-tag={activeTag}
              >
                <span className="min-w-0 flex-1 truncate text-[12px] text-muted">
                  {t('tg.tagFilterActive', { tag: activeTag })}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0"
                  data-testid="tg-tag-filter-clear"
                  onClick={() => setActiveTag(null)}
                >
                  {t('tg.tagFilterClear')}
                </Button>
              </div>
            ) : null}

            {/* 监控内容搜索已上移到顶部上下文栏（跨全部监控频道，BUG-100 方案 A）；
                单频道过滤是它的子集，此处不再单设一框，也不再与结果视图头部各留一份。 */}

            {/* 消息流（滚动容器） */}
            <div
              ref={scrollRef}
              onScroll={handleScroll}
              className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
            >
              <div className="mx-auto flex max-w-2xl flex-col gap-3">
                {/* 顶部：历史加载状态 / 定位中（BUG-364） */}
                <div className="flex h-6 items-center justify-center">
                  {locateReq ? (
                    <span className="text-[12px] text-accent" data-testid="tg-locating">
                      {t('tg.locating')}
                    </span>
                  ) : loadingOlder ? (
                    <span className="text-[12px] text-muted">{t('tg.historyOlder')}</span>
                  ) : feed.length > 0 && !hasMore ? (
                    <span className="text-[12px] text-muted">{t('tg.historyNoMore')}</span>
                  ) : null}
                </div>

                {/*
                  BUG-646：定点取回的定位卡。
                  它不在 feed 里（feed 是本地消息库的镜像，插行会让翻页游标与相册分组失真），
                  单独渲染在列表顶部，且**带消息 key** ⇒ 定位循环照样能命中、滚动、高亮。
                */}
                {locatedMsg && locatedMsg.chatId === selectedChannel.id ? (
                  <div
                    className={cn(
                      TG_CARD_RADIUS,
                      'mx-1.5 mt-1.5 border p-2 transition-colors',
                      highlightKey === locatedMsg.key
                        ? 'border-accent bg-accent/10'
                        : 'border-accent/40 bg-accent/5',
                    )}
                    data-testid="tg-located-pin"
                    data-message-key={locatedMsg.key}
                    data-message-keys={locatedMsg.key}
                  >
                    <p className="text-[11px] text-accent">{t('tg.locatedFromTg')}</p>
                    <div className="mt-1 flex gap-2">
                      <span className="flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-2">
                        <TgThumbImage
                          channelId={locatedMsg.chatId}
                          messageId={locatedMsg.messageId}
                          className="h-full w-full"
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate text-[12.5px] text-fg-strong"
                          title={locatedMsg.caption || ''}
                        >
                          {locatedMsg.caption || t('tg.locatedUntitled')}
                        </p>
                        <p className="text-[11px] text-muted">
                          #{locatedMsg.messageId} · {fmtDateOnly(locatedMsg.date ?? 0)}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : null}

                {feedLoading ? (
                  <p className="py-10 text-center text-sm text-muted">{t('tg.historyLoading')}</p>
                ) : feedError ? (
                  /* BUG-167：内联失败提示（局部、可随重选频道消失），不升全局 toast */
                  <p className="py-10 text-center text-sm text-muted">{t('tg.feedLoadFailed')}</p>
                ) : feed.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted">{t('tg.historyEmpty')}</p>
                ) : (
                  albumUnits.map((unit) =>
                    unit.length === 1 && unit[0].serviceMessage ? null : unit.length === 1 ? (
                      <MessageBubble
                        key={unit[0].key}
                        item={unit[0]}
                        state={entryStateFor(unit[0])}
                        downloadedPath={downloadedPaths.get(unit[0].key)}
                        progress={singleProgress.get(unit[0].messageId)}
                        highlighted={highlightKey === unit[0].key}
                        onDownload={onBubbleDownload}
                        onCacheIngest={onBubbleCacheIngest}
                        onOpenDownloaded={onBubbleOpen}
                        onOpenLink={onBubbleOpenLink}
                        onLinkIngest={onBubbleCacheIngest}
                        onLinkIngestGroup={onAlbumCacheIngest}
                        onLinkReingest={onLinkReingest}
                        onTagClick={onBubbleTagClick}
                        /* 浏览面（频道内容流）：播放是**正常动作** —— 用户在这里
                           看内容，播放符合逻辑和设计（BUG-768 复评）。 */
                        onPreview={onBubblePreview}
                      />
                    ) : (
                      <AlbumBubble
                        key={`album-${unit[0].key}`}
                        items={unit}
                        highlighted={unit.some((u) => u.key === highlightKey)}
                        expanded={expandedAlbums.has(`album-${unit[0].key}`)}
                        onToggleExpand={() => toggleAlbum(`album-${unit[0].key}`)}
                        cacheTargets={
                          /* BUG-352：分母 = 组内**全部**条目（图片与视频都要落盘）。
                             此前把 photo 排除在外（BUG-049「图片不缓存」），代价是
                             纯图组的分母恒为 0 ⇒ 完成/进度两条判据同时失真。 */
                          unit.length
                        }
                        cachedTargets={
                          /* BUG-352：分子与分母同源 —— 同一把字节真值尺子
                             （`entryStateFor`，BUG-170 单源派生），图片不特殊。 */
                          unit.filter((x) => entryStateFor(x) === 'cached').length
                        }
                        progress={(() => {
                          // BUG-170：进度行持有——终态后快照到达前继续显示最后的
                          // 「缓存中 n/N」，条目全部离开 caching 才释放（不闪空洞）。
                          const k = `a-${unit[0].chatId}-${unit[0].groupId}`
                          const live = albumProgress.get(k)
                          if (live) albumProgressHoldRef.current.set(k, live)
                          const held = albumProgressHoldRef.current.get(k)
                          const stillCaching = unit.some((x) => entryStateFor(x) === 'caching')
                          if (!live && !stillCaching) albumProgressHoldRef.current.delete(k)
                          return live ?? (stillCaching ? held : undefined)
                        })()}
                        onDownload={onAlbumDownload}
                        onCacheIngest={onAlbumCacheIngest}
                        onCancel={onAlbumCancel}
                        onPreview={onAlbumPreview}
                        /* §5：跳转唯一出口（必填），与入库面/链接卡同一条定位链。 */
                        onOpenLink={onBubbleOpenLink}
                        onLinkReingest={onLinkReingest}
                        onTagClick={onBubbleTagClick}
                      />
                    ),
                  )
                )}
                <div className="h-2 shrink-0" />
              </div>
            </div>
            {/* 有新内容提示条：点击才刷新（重载会重置滚动位置，不自动执行） */}
            {pendingNew > 0 && selectedMonitored ? (
              <div className="pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    setPendingNew(0)
                    setFeedReloadTick((v) => v + 1)
                  }}
                  className="pointer-events-auto rounded-full bg-accent px-3 py-1 text-[12px] font-medium text-white shadow-md transition-transform hover:scale-[1.03]"
                >
                  {t('tg.newContent').replace('{n}', String(pendingNew))}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <p className="max-w-xs text-center text-sm leading-relaxed text-muted">
              {!alive ? t('tg.offline') : t('tg.selectChannel')}
            </p>
          </div>
        )}
      </section>




        </>
      )}
      </div>
      {/*
        BUG-510：面板宿主已上移到 `MainLayout` 根部（唯一宿主）。
        原先挂在这里 ⇒ 只有 TG 视图挂载 `TgPanel` 时面板才存在，底栏入口在别的视图
        点下去只写 store、无人渲染（「第 N 次报告点了没弹出」的真因）。
        `cacheManagerOpen` 在本组件的用途**只剩**轮询让位判据（见 1150 行附近）。
      */}
      {/* BUG-470：单条 / 整组共用同一个「缓存入库」面板（预填 caption 兜底名）；
          BUG-484：无模式选择，按标题自动归属 */}
      {filterCache ? (
        <FilterCacheDialog
          defaultName={
            filterCache.kind === 'item'
              ? (filterCache.item.ingestTitle ?? filterCache.item.caption ?? '')
              : (() => {
                  const first = filterCache.items.find((x) => x.caption?.trim()) ?? filterCache.items[0]
                  return (first?.ingestTitle ?? first?.caption ?? '')
                })()
          }
          /* BUG-673：条数 = **内容单元**的条数（相册 = 组内成员数），不是行数 */
          count={
            filterCache.kind === 'item'
              ? (filterCache.item.unitMessageIds?.length ?? 1)
              : filterCache.items.length
          }
          channelTitle={filterCache.channelTitle}
          groupId={filterCache.groupId}
          probeChatId={
            filterCache.kind === 'item'
              ? filterCache.item.chatId
              : filterCache.items[0]?.chatId
          }
          probeMessageId={
            filterCache.kind === 'item'
              ? filterCache.item.messageId
              : filterCache.items[0]?.messageId
          }
          memoryTitle={readIngestMemory(
            filterCache.kind === 'item' ? filterCache.item.chatId : filterCache.items[0].chatId,
            filterCache.groupId,
          )}
          /* BUG-766：成员明细（顺序区排序用）。相册 = 组内全部；单条 = 单元成员的 feed 视图
             （单条任务时 items 可能只有 1 条 ⇒ 不显示顺序区）。 */
          items={
            filterCache.kind === 'item'
              ? filterCache.item.unitMessageIds && filterCache.item.unitMessageIds.length > 1
                ? undefined /* 单元成员只有消息号，明细缺成员数据 ⇒ 不显示顺序区（BUG-768 待办#2） */
                : [filterCache.item]
              : filterCache.items
          }
          onCancel={() => setFilterCache(null)}
          onSubmit={(choice) => void submitFilterCache(choice)}
        />
      ) : null}
      {/* BUG-595：批量入库的同一个弹窗（Promise 桥，见 `chooseIngestTitle`） */}
      {ingestAsk ? (
        <FilterCacheDialog
          defaultName={ingestAsk.defaultName}
          count={ingestAsk.count}
          ingestGroups={ingestAsk.groups}
          probeChatId={ingestAsk.groups?.[0]?.channelId}
          probeMessageId={ingestAsk.groups?.[0]?.videos[0]?.messageId}
          intent={ingestAsk.intent}
          /* ★ BUG-1051：批量弹窗传逐行编辑所需的成员明细（视频 FeedItem 形状），
             并传组内图片消息号供归属 UI 使用；组级排序仍走 ingestGroups。 */
          items={
            ingestAsk.groups && ingestAsk.groups.length > 0
              ? ingestAsk.groups.flatMap((g) =>
                  g.videos.map(
                    (v) =>
                      ({
                        key: `${g.channelId}:${v.messageId}`,
                        chatId: g.channelId,
                        messageId: v.messageId,
                        type: 'video' as FeedItem['type'],
                        // BUG-1219：展示标题与集号原文分流，禁止用清理后的 title 推断。
                        caption: v.title,
                        episodeHintSource: v.hintSource,
                      }) as FeedItem,
                  ),
                )
              : undefined
          }
          ingestPhotos={ingestAsk.groups?.flatMap((g) => g.photos)}
          onCancel={() => {
            ingestAsk.resolve(null)
            setIngestAsk(null)
          }}
          onSubmit={(choice) => {
            ingestAsk.resolve(choice)
            setIngestAsk(null)
          }}
        />
      ) : null}
    </div>
  )
}

/** prepend 时按 key 去重合并（older 在前，当前在后，均为旧→新顺序） */
function mergeFeed(older: FeedItem[], current: FeedItem[]): FeedItem[] {
  const seen = new Set<string>()
  const out: FeedItem[] = []
  for (const it of [...older, ...current]) {
    if (seen.has(it.key)) continue
    seen.add(it.key)
    out.push(it)
  }
  return out
}

/**
 * 消息正文里的 `t.me` 帖子链接 → 应用内引用卡片（BUG-544-B）。
 *
 * 为什么不是「把链接渲染成蓝色可点文字」：用户 2026-10-29 的原话是
 * 「这种链接内容能不能实现详情嵌入？和普通内容一样显示？补充链接跳转和差别标记」
 * —— 他要看见**被引用的那条内容本身**，而不只是一个跳转入口。
 *
 * 三条纪律：
 *   1. **差别标记**：卡片带 `data-origin="link"` + `Link2` 图标 + 「链接」字样，
 *      与原生消息（`data-origin` 缺省）在 DOM 与视觉上都可区分，不伪装成本频道消息；
 *   2. **解不出就降级**：`fetchTgLinkPreview` 返回 `null` 时不渲染卡片，
 *      链接仍以纯文本留在正文里（不显示「加载失败」，不把失败伪装成内容）；
 *   3. **不阻塞正文**：请求在 effect 里发，卡片回填前正文已经可读。
 */
const TME_LINK_RE = /https?:\/\/(?:www\.)?(?:t|telegram)\.me\/[A-Za-z0-9_]{2,}\/\d+/g

/** 从正文里取出 t.me 帖子链接（去重，最多 2 条 —— 一条消息挂 5 张卡片不是阅读形态）。 */
function extractTmeLinks(text: string): string[] {
  const found = text.match(TME_LINK_RE)
  if (!found) return []
  return Array.from(new Set(found)).slice(0, 2)
}

/**
 * BUG-1269 M9：与后端 `routes.rs::clean_title` 同口径的卡片标题清洗。
 * 后端 clean_title 是入库标题唯一真源（删 URL / t.me 词 / emoji / 书名号，
 * 保留字母数字、允许的中英标点）；链接卡此前裸取 caption 首行，于是深链标题
 * 会显示收藏 URL 或「剧情简介：」这类引导语。此处只做同一口径的展示清洗，
 * 不另造剧名提取算法。
 */
function cleanCardTitle(raw: string): string {
  const out: string[] = []
  for (const tok of raw.split(/\s+/)) {
    const cuts = [tok.indexOf('https://'), tok.indexOf('http://')].filter((i) => i >= 0)
    const t = cuts.length ? tok.slice(0, Math.min(...cuts)) : tok
    if (!t || t.includes('t.me/')) continue
    const kept = Array.from(t)
      .filter(
        (ch) =>
          /[\p{L}\p{N}]/u.test(ch) ||
          /[-.,!?'"&+()]/.test(ch) ||
          /[，。！？、；：·]/.test(ch),
      )
      .join('')
    if (kept) out.push(kept)
  }
  return out.join(' ')
}

/** 「剧情简介：」「标签：」等固定引导行不是剧名，跳过。 */
const TITLE_LEAD_RE = /^(剧情简介|简介|标签|备注|说明|关键词)[:：]?$/

/**
 * 从任意 caption 取标题：逐行按 clean_title 口径清洗，跳过引导行，取第一条有效行。
 * 收藏正文与被引用正文共用这一份口径，杜绝「来源不同就两套标题算法」。
 */
function titleFromCaption(caption?: string): string | undefined {
  for (const line of (caption ?? '').split('\n')) {
    const cleaned = cleanCardTitle(line)
    if (!cleaned || TITLE_LEAD_RE.test(cleaned)) continue
    return cleaned
  }
  return undefined
}

/** 深内容剧名：先取被引用正文，再兜底文件名 / #消息号。 */
function deepCardTitle(p: TgLinkPreview): string {
  return titleFromCaption(p.item.caption) ||
    cleanCardTitle(p.item.fileName ?? '') || `#${p.messageId}`
}

/**
 * BUG-1269 M10：正文里出现**唯一一条**可解析 t.me 帖子链接就是深链收藏，
 * 前面有没有剧名/说明都不影响（用户 04:50「t.me 帖子链接有，前面的不一定有」）。
 * 旧版要求「正文恰好就是一条链接」是我自己加的窄限制，把大量带说明的真实收藏
 * 消息漏在深链路径外 —— 它们仍按普通消息入库浅层链接，后续剧名/集号/规则全错。
 * 多条链接仍退回原嵌套链接卡，避免一条消息挂多张卡。
 */
function singleTmeLinkOf(text?: string): string | undefined {
  if (!text) return undefined
  const found = Array.from(new Set(text.match(TME_LINK_RE) ?? []))
  return found.length === 1 ? found[0] : undefined
}

/** BUG-1269：深链入库目标（被引用媒体），`group` 决定是否复用整组入库弹窗。 */
interface DeepIngestTarget {
  items: FeedItem[]
  group: boolean
}

/** BUG-1192 / BUG-1382：入口级集号规则真源，深链与频道流共用。 */
function useIngestEpisodeRules(): EpisodeParseRules {
  const patterns = useStore((s) => s.settings.episodePatterns)
  const useBuiltin = useStore((s) => s.settings.useBuiltinEpisodePatterns)
  const enabledBuiltin = useStore((s) => s.settings.enabledEpisodePatterns)
  return useMemo(
    () => ({ patterns, useBuiltin, enabledBuiltin }),
    [patterns, useBuiltin, enabledBuiltin],
  )
}

/** preview → FeedItem[]：只有带媒体附件的成员才允许入队（BUG-726 的门禁不放宽到纯文本）。 */
function previewCacheItems(
  p: TgLinkPreview,
  ingestTitle?: string,
  rules: EpisodeParseRules = {},
): FeedItem[] {
  const members: TgMediaItem[] = p.album && p.album.length > 1
    ? p.album
    : [{ ...p.item, id: p.messageId }]
  const channelTitle = p.title || (p.username ? `@${p.username}` : p.url)
  /* BUG-1269 用户裁定 M9：深链入库的 FeedItem 与普通入库**逐字同构**。
     不得把收藏链接 URL 塞进 sourceLinkUrl —— 那是把一条带消息号的死链送进
     收集规则筛选（用户原话「破坏性的链接错误进入筛选」）。 */
  const base = members
    .filter((m) => m.hasMedia === true || Boolean(m.type))
    .map((m) => Object.assign(fromLive(p.chatId, m), { channelTitle, ingestTitle: ingestTitle ?? deepCardTitle(p) }))
  // BUG-1382：深链整组同样吃同单元封面 caption；不再只看被引用视频自身。
  return withUnitEpisodeHints(base, rules)
}

/** 单条入库保持「被引用帖子本身」优先；它无媒体时退回同组第一条有字节的成员。 */
function previewCacheSingle(
  p: TgLinkPreview,
  ingestTitle?: string,
  rules: EpisodeParseRules = {},
): FeedItem | undefined {
  const items = previewCacheItems(p, ingestTitle, rules)
  if (items.length === 0) return undefined
  return items.find((x) => x.messageId === p.messageId) ?? items[0]
}

/**
 * BUG-1269：链接预览的唯一取数处。频道流气泡与链接卡共用同一份结果，
 * 避免出现「外层入库看一个目标、展开卡看另一个目标」的第二套真相源。
 */
function useTmeLinkPreviews(text: string | undefined, enabled = true) {
  const links = useMemo(
    () => (enabled && text ? extractTmeLinks(text) : []),
    [text, enabled],
  )
  const [previews, setPreviews] = useState<Record<string, TgLinkPreview | null>>({})
  /* BUG-1003：StrictMode 双挂载下不能再「发一次就被 cleanup 永久拦掉」。
     响应无条件落盘，inFlight 只负责同轮去重；硬失败按「解不出」降级。 */
  const inFlight = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!enabled) return
    for (const url of links) {
      if (url in previews || inFlight.current.has(url)) continue
      inFlight.current.add(url)
      const settle = (p: TgLinkPreview | null) => {
        inFlight.current.delete(url)
        setPreviews((prev) => (url in prev ? prev : { ...prev, [url]: p }))
      }
      void fetchTgLinkPreview(url).then(settle, () => settle(null))
    }
  }, [links, previews, enabled])
  return { links, previews }
}

/**
 * BUG-1269：频道流气泡 / 收集规则命中 / 查询命中共用的深链入库目标解析。
 * 三面只准有一个「什么算深链、什么算有字节、怎么防自指」的口径；各面只负责
 * 把结果接到自己的既有入库弹窗，不再各写一套解析。
 */
function useDeepLinkIngestTarget(
  text: string | undefined,
  selfChatId: number,
  selfMessageId: number,
) {
  const sourceUrl = useMemo(() => singleTmeLinkOf(text), [text])
  const deep = useTmeLinkPreviews(sourceUrl)
  const episodeRules = useIngestEpisodeRules()
  const [hint, setHint] = useState<string | null>(null)
  /* BUG-1269 M9/M10：折叠行、展开详情、入库标题三者共用同一个标题真源。
     M10：收藏正文自带说明时它就是标题（用户写在前、链接在后）；只有纯链接消息
     才退回被引用帖子的 caption。两处共用 titleFromCaption，不另造算法。 */
  const deepTitle = useMemo(() => {
    const lead = titleFromCaption(text)
    if (lead) return lead
    for (const url of deep.links) {
      const p = deep.previews[url]
      if (p && !(p.chatId === selfChatId && p.messageId === selfMessageId)) {
        return deepCardTitle(p)
      }
    }
    return undefined
  }, [text, deep.links, deep.previews, selfChatId, selfMessageId])
  const deepTarget = useMemo<DeepIngestTarget | undefined>(() => {
    if (!sourceUrl) return undefined
    for (const url of deep.links) {
      const p = deep.previews[url]
      if (!p || (p.chatId === selfChatId && p.messageId === selfMessageId)) continue
      const items = previewCacheItems(p, deepTitle, episodeRules)
      if (items.length > 1) return { items, group: true }
      const single = previewCacheSingle(p, deepTitle, episodeRules)
      if (single) return { items: [single], group: false }
    }
    return undefined
  }, [sourceUrl, deep.links, deep.previews, selfChatId, selfMessageId, deepTitle, episodeRules])
  /* preview 尚未回来时点击再解析一次：不把「还没回来」误判成「无媒体」，
     也不静默入队浅层消息。 */
  const resolve = useCallback(async (): Promise<DeepIngestTarget | undefined> => {
    if (deepTarget) return deepTarget
    if (!sourceUrl) return undefined
    try {
      const p = await fetchTgLinkPreview(sourceUrl)
      if (!p || (p.chatId === selfChatId && p.messageId === selfMessageId)) return undefined
      const items = previewCacheItems(p, deepTitle, episodeRules)
      if (items.length > 1) return { items, group: true }
      const single = previewCacheSingle(p, deepTitle, episodeRules)
      return single ? { items: [single], group: false } : undefined
    } catch {
      return undefined
    }
  }, [deepTarget, sourceUrl, selfChatId, selfMessageId, deepTitle, episodeRules])

  return {
    sourceUrl,
    links: deep.links,
    previews: deep.previews,
    deepTarget,
    deepTitle,
    resolve,
    hint,
    setHint,
  }
}

const LinkEmbeds = memo(function LinkEmbeds({
  text,
  onOpen,
  onIngest,
  onIngestGroup,
  onReingest,
  variant = 'nested',
  fallback,
  links: linksProp,
  previews: previewsProp,
}: {
  text?: string
  /** §5 应用内跳转：切到该频道并定位这条消息。必填，杜绝「APP 内跳整块消失」。 */
  onOpen: (chatId: number, messageId: number) => void
  /**
   * BUG-769 处置 2：链接卡直接入库。把被引用消息（preview 已带 chatId/messageId/
   * caption/type/size）转成 FeedItem 后交给**既有的** onBubbleCacheIngest ⇒ 复用同一个
   * FilterCacheDialog + enqueue 链路，不新造第二套入库（入库面动作集，BUG-768）。
   */
  onIngest?: (item: FeedItem) => void
  /**
   * BUG-1003 P1-①：整组入库。当 preview 带 `album`（≥2 条同组）时，把整组成员
   * 转成 FeedItem[] 交给**既有的** onAlbumCacheIngest ⇒ 复用 album 入库链路
   * （FilterCacheDialog kind:'album' + enqueue），不新造第二套（BUG-768 动作集仍有效）。
   */
  onIngestGroup?: (items: FeedItem[]) => void
  /** BUG-1267：修正归属是模板恒定动作，调用方必须提供同一条写路径；入口存在与否
   *  不读登记/字节/异步结果。返回 Promise 的宿主回调可直接传入（void 契约兼容）。 */
  onReingest: (items: FeedItem[], channelTitle?: string) => void
  /**
   * BUG-1269：`nested` = 旧行为（塞进外层详情的 belowCaption）；`replacement`
   * = 单链接消息展开时直接用深内容卡替换外层浅层详情，浅 URL 不再出现两遍。
   */
  variant?: 'nested' | 'replacement'
  /** replacement 模式下 preview 未回 / 解不出时的兜底详情（普通浅层内容），避免展开空白。 */
  fallback?: ReactNode
  /** BUG-1269：调用方（频道流气泡）已取过 preview 时直接复用，禁止二次请求与双目标。 */
  links?: string[]
  previews?: Record<string, TgLinkPreview | null>
}) {
  const { t } = useTranslation()
  const owned = useTmeLinkPreviews(text, previewsProp === undefined)
  const links = previewsProp === undefined ? owned.links : (linksProp ?? [])
  const previews = previewsProp ?? owned.previews
  /* BUG-1003：链接卡与入库面共用「可展开」能力 —— 展开态由模板 TgCardDetail 渲染，
     不再是「只有截断正文、点不进去」的第二套形态。 */
  const [openKeys, setOpenKeys] = useState<Record<string, boolean>>({})
  const episodeRules = useIngestEpisodeRules()
  /* BUG-1263：修正归属属于 TG 消息自身，绑定 TG ref/组，是 TG 卡片模板的恒定动作。
   * 显示不依赖 by-refs 登记态、downloaded、缓存任务或任何异步响应：同一模板只有一种
   * 显示结果。登记态只在点击后的写路径里读取，绝不反向决定入口是否存在。 */

  /* BUG-1269：replacement 只允许一条深链；preview 未回或解不出时把调用方给的浅层
     详情原样还回去，不产生空白展开区，也不把浅 URL 渲染成两张卡。 */
  const replacement = variant === 'replacement'
  const renderedLinks = replacement ? links.slice(0, 1) : links
  const replacementFallback =
    variant === 'replacement' &&
    renderedLinks.every((url) => {
      const p = previews[url]
      return !p || previewCacheItems(p, undefined, episodeRules).length === 0
    })
  if (renderedLinks.length === 0) {
    return variant === 'replacement' ? <>{fallback}</> : null
  }
  if (replacementFallback) return <>{fallback}</>

  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {renderedLinks.map((url) => {
        const p = previews[url]
        if (!p) return null // 未回 / 解不出 ⇒ 正文里的链接就是唯一呈现
        /* BUG-1003 P1-①：preview 后端顺带解出的相册整组成员（含本帖）。仅当 ≥2 条时才算
           「组」，否则退化为单条入库（与后端 album 字段的口径一致，不假装有组）。 */
        const album = p.album && p.album.length > 1 ? p.album : undefined
        /* M10：收藏正文有说明 ⇒ 它就是标题/入库名；纯链接 ⇒ 退回被引用内容。 */
        const linkTitle = titleFromCaption(text) ?? deepCardTitle(p)
        const cacheItems = previewCacheItems(p, linkTitle, episodeRules)
        const cacheSingle = previewCacheSingle(p, linkTitle, episodeRules)
        const cacheGroup = album ? cacheItems : undefined
        /* BUG-1376：单条与整组是同一内容单元的两种粒度，不是两颗并列按钮。 */
        const embedActions = selectIngestActions({
          hasSingle: !!onIngest && !!cacheSingle,
          groupSize: onIngestGroup && cacheGroup ? cacheGroup.length : 0,
        })
        const channelTitle = p.title || (p.username ? `@${p.username}` : p.url)
        /* ★ BUG-1003 终局：链接卡与入库面**同一个视图模型 + 同一套模板**。
           此前这里把「@会话名」当标题、正文 line-clamp-3 截断、meta 全无，
           与入库面的「标题 + 标签 + 结构化 meta」是两套展示标准；现在统一。 */
        const view: TgCardView = {
          channelId: p.chatId,
          messageId: p.messageId,
          type: p.item.type,
          /* BUG-1269 M9/M10：标题 = 后端 clean_title 同口径结果；收藏正文有说明时
             优先用它，纯链接才退回被引用正文。绝不再裸取首行露出 URL。 */
          title: linkTitle,
          fileName: p.item.fileName,
          caption: p.item.caption,
          captionSegments: p.item.captionSegments,
          mimeType: p.item.mimeType,
          channelTitle,
          size: p.item.size,
          duration: p.item.duration,
          date: p.item.date,
          albumCount: album?.length,
          groupId: p.item.groupId,
        }
        // replacement = 一步深内容：进来就是展开态，浅层 URL 不再需要第二次点击。
        const open = variant === 'replacement' ? openKeys[url] !== false : !!openKeys[url]
        return (
          <div
            key={url}
            data-testid="tg-link-embed"
            data-origin="link"
            data-variant={variant === 'replacement' ? 'replacement' : undefined}
            /* BUG-994-a：被引用帖子属于相册时带上组主键（后端 link_preview 已填 group_id）。 */
            data-group-id={p.item.groupId ?? undefined}
          >
            <TgCardRow
              view={view}
              open={open}
              onToggle={() => setOpenKeys((prev) => ({ ...prev, [url]: !prev[url] }))}
              onOpenContent={onOpen}
              tone="nested"
              /* BUG-1313：replacement 深卡是外层卡的内容段，内联呈现不画第二张边框卡。 */
              variant={replacement ? 'inline' : 'card'}
              withThumb={p.hasThumb}
              active={open}
              hideTitle={replacement}
              testId="tg-link-row"
              /* §0：来源芯片不进折叠行（否则标题行又多出一种形态）；
                 lead/tail 与三面同槽同集。
                 BUG-1314：replacement 的动作已固定在宿主卡折叠行，这里不再重复。 */
              lead={<span className={TG_CARD_SPEC.leadPlaceholderClass} aria-hidden="true" />}
              tail={replacement ? (
                <span className="w-0 shrink-0" aria-hidden="true" />
              ) : (
                <TgCardOpenInAppButton
                  label={t('tg.linkOpenInApp')}
                  testId="tg-link-open-app"
                  onClick={() => onOpen(p.chatId, p.messageId)}
                />
              )}
              /* BUG-1267 / BUG-1280 NG：链接卡 preview 端点不带登记态，无法确证
                 已入库 ⇒ 按「未入库不得修正」不显示修正归属，只有入库动作。
                 写路径与其余各面共用同一弹窗；登记态就绪后由 feed 面承担纠错。 */
              onReingest={() => {
                const members: TgMediaItem[] = album ?? [{ ...p.item, id: p.messageId }]
                const items = members.map((m) =>
                  Object.assign(fromLive(p.chatId, m), { channelTitle }),
                )
                onReingest(items, channelTitle)
              }}
              showReingest={false}
              reingestTestId="tg-link-reingest"
            >
              {/* BUG-1211 M4：展开详情收进本卡外壳，不再作为兄弟节点落到卡片边界之外。 */}
              {open ? (
                <TgCardDetail
                  view={view}
                  tone="nested"
                  caption={p.item.caption}
                  testId="tg-link-detail"
                  hideActionRow={replacement}
                  /* 跳转唯一出口 = APP 内定位。此前链接卡另有一个
                     `<a target="_blank">` 网页外跳（tg.linkOpenOriginal），
                     是用户明确点名的「禁止的网页外跳」，已删除。 */
                  onOpenContent={onOpen}
                  openLabel={t('tg.linkOpenInApp')}
                  openTestId="tg-link-open-app"
                  /* 来源标识只进详情，不进折叠行：三面折叠行逐字同构。 */
                  belowCaption={
                    <div className="mb-1 flex items-center gap-1">
                      <TgLinkOriginChip />
                      <TgLinkGroupChip
                        groupId={p.item.groupId}
                        label={album ? t('tg.linkAlbumGroupCount', { n: album.length }) : t('tg.linkAlbumGroup')}
                      />
                    </div>
                  }
                  actions={
                    <>
                      {/* BUG-769 处置 2：不跳转就能入库。fromLive 是与频道消息流同一个视图模型
                          转换函数；id 用 preview.messageId 钉死（不信任 item.id 是否回填）。 */}
                      {embedActions.single && onIngest && cacheSingle ? (
                        <TgCardActionButton
                          action="ingest"
                          label={t('tg.linkIngest')}
                          testId="tg-link-ingest"
                          title={t('tg.linkIngestHint')}
                          onClick={() => onIngest(cacheSingle)}
                        />
                      ) : null}
                      {/* BUG-1003 P1-①：整组入库（仅当后端解出了 album）。BUG-1376：相册只保留这一颗。 */}
                      {embedActions.group && onIngestGroup && cacheGroup && cacheGroup.length > 1 ? (
                        <TgCardActionButton
                          action="ingestGroup"
                          label={t('tg.linkIngestGroup', { n: cacheGroup.length })}
                          testId="tg-link-ingest-group"
                          onClick={() => onIngestGroup(cacheGroup)}
                        />
                      ) : null}
                      {/* BUG-1267：此处的 reingest 已上移到共享模板 TgCardRow 固定尾槽；
                          详情动作区只保留入库类动作，杜绝同卡两颗纠错入口。 */}
                    </>
                  }
                />
              ) : null}
            </TgCardRow>
          </div>
        )
      })}
    </div>
  )
})

/**
 * BUG-1269：收集规则命中 / 查询命中面的展开详情。
 * 单链接消息与频道流共用 `useDeepLinkIngestTarget`：外层「缓存入库」入队深内容，
 * 展开一步到深内容；其余命中逐字保留原 TgHitDetail + 嵌套链接卡。
 */
const HitDetailPane = memo(function HitDetailPane(props: {
  item: FeedItem
  view: TgHitView
  caption?: string
  status?: ReactNode
  progress?: { itemBytes?: number; itemBytesTotal?: number }
  testId?: string
  canIngest: boolean
  zh: boolean
  onOpenContent: (chatId: number, messageId: number) => void
  onIngest: (item: FeedItem) => void
  onIngestGroup: (items: FeedItem[]) => void
  onReingest: (items: FeedItem[], channelTitle?: string) => void
  /** 由命中行统一解析后下传：折叠行与展开详情共用同一份 preview，绝不各取一次。 */
  deep: ReturnType<typeof useDeepLinkIngestTarget>
  onIngestClick: () => void
}) {
  const {
    view, caption, status, progress, testId, canIngest, zh,
    onOpenContent, onIngest, onIngestGroup, onReingest, deep, onIngestClick,
  } = props
  const { sourceUrl } = deep
  /* BUG-1269 M9：规则命中面的折叠行标题与深卡同源。 */
  const hitView = deep.deepTitle ? { ...view, title: deep.deepTitle } : view
  const ingestButton = canIngest ? (
    <TgCardActionButton
      action="ingest"
      label={zh ? '缓存入库' : 'Cache & ingest'}
      testId="tg-hit-cache-ingest"
      onClick={onIngestClick}
    />
  ) : null
  const fallback = (
    <TgHitDetail
      item={hitView}
      caption={caption}
      status={status}
      progress={progress}
      hideOpenAction
      onOpenContent={onOpenContent}
      testId={testId}
    />
  )
  return (
    <>
      {sourceUrl ? (
        <div data-testid={testId} data-card-shell="detail" data-card-variant="replacement">
          {/* replacement 同样收进命中卡的动作行壳内，不让按钮掉到卡片外。 */}
          <LinkEmbeds
            text={caption}
            variant="replacement"
            links={deep.links}
            previews={deep.previews}
            fallback={fallback}
            onOpen={onOpenContent}
            onIngest={onIngest}
            onIngestGroup={onIngestGroup}
            onReingest={onReingest}
          />
          <div className={cn(TG_CARD_SPEC.actionRowClass, 'justify-end border-t border-border-subtle/40 pt-2')}>
            {ingestButton}
          </div>
        </div>
      ) : (
        <TgHitDetail
          item={hitView}
          caption={caption}
          status={status}
          progress={progress}
          onOpenContent={onOpenContent}
          testId={testId}
          belowCaption={
            <LinkEmbeds
              text={caption}
              onOpen={onOpenContent}
              onIngest={onIngest}
              onIngestGroup={onIngestGroup}
              onReingest={onReingest}
            />
          }
          actions={ingestButton}
          hideOpenAction
        />
      )}
      {deep.hint ? (
        <p className="mt-1 text-[12px] text-warn" data-testid="tg-link-no-media">
          {deep.hint}
        </p>
      ) : null}
    </>
  )
})

/**
 * BUG-1269 M9：规则 / 查询命中行的折叠标题与展开详情共用同一份 deep 解析。
 * 单链接命中两态都显示深内容剧名，杜绝「折叠行裸 URL / 展开才出剧名」的双真相源。
 */
const HitRowWithDeep = memo(function HitRowWithDeep(props: {
  hit: TgStoredMessage & { channelTitle?: string }
  item: FeedItem
  open: boolean
  stateChip: ReactNode
  progress?: { itemBytes?: number; itemBytesTotal?: number }
  canIngest: boolean
  zh: boolean
  onToggle: () => void
  onOpenContent: (chatId: number, messageId: number) => void
  onCacheIngest: (item: FeedItem) => void
  onAlbumIngest: (items: FeedItem[]) => void
  onReingest: (items: FeedItem[], channelTitle?: string) => void
}) {
  const {
    hit, item, open, stateChip, progress, canIngest, zh,
    onToggle, onOpenContent, onCacheIngest, onAlbumIngest, onReingest,
  } = props
  const { t } = useTranslation()
  const deep = useDeepLinkIngestTarget(hit.caption, hit.channelId, hit.messageId)
  /* BUG-1300：折叠行与展开详情共用同一入库动作（同一目标解析，不各写一套）。 */
  const handleIngest = () => {
    if (!deep.sourceUrl) {
      onCacheIngest(item)
      return
    }
    deep.setHint(null)
    void deep.resolve().then((target) => {
      if (!target) {
        deep.setHint(t('tg.linkNoMedia'))
        return
      }
      if (target.group && onAlbumIngest) onAlbumIngest(target.items)
      else onCacheIngest(target.items[0])
    })
  }
  const hitView = {
    channelId: hit.channelId,
    messageId: hit.messageId,
    type: item.type,
    title: deep.deepTitle ?? hitTitleOf(hit),
    channelTitle: hit.channelTitle,
    size: hit.size,
    duration: hit.duration,
    date: hit.date ?? hit.createdAt,
    downloaded: hit.downloaded,
  }
  return (
    <div className="mb-0.5">
      <TgHitRow
        item={hitView}
        open={open}
        onToggle={onToggle}
        onOpenContent={onOpenContent}
        active={open}
        status={stateChip}
        testId="tg-hit-row"
        lead={<span className={TG_CARD_SPEC.leadPlaceholderClass} aria-hidden="true" />}
        tail={
          <TgCardOpenInAppButton
            label={t('media.viewInTg')}
            onClick={() => onOpenContent(hitView.channelId, hitView.messageId)}
          />
        }
        primaryAction={
          canIngest ? (
            <TgCardActionButton
              action="ingest"
              label={zh ? '缓存入库' : 'Cache & ingest'}
              testId="tg-hit-row-cache-ingest"
              onClick={handleIngest}
            />
          ) : null
        }
        /* BUG-1280：入库与修正互斥。未入库只有入库动作；已入库才显示修正归属。 */
        showReingest={item.registered === true}
        onReingest={() => onReingest([item], hit.channelTitle)}
        reingestTestId="tg-hit-reingest"
      >
        {open ? (
          <div className="px-2 pb-1 pt-0.5">
            <HitDetailPane
              testId="tg-hit-detail"
              item={item}
              view={hitView}
              caption={hit.caption}
              status={stateChip}
              progress={progress}
              canIngest={canIngest}
              zh={zh}
              deep={deep}
              onIngestClick={handleIngest}
              onOpenContent={onOpenContent}
              onIngest={onCacheIngest}
              onIngestGroup={onAlbumIngest}
              onReingest={onReingest}
            />
          </div>
        ) : null}
      </TgHitRow>
    </div>
  )
})

/** 单条媒体消息气泡（频道风格，全部靠左） */
/**
 * 单条消息气泡。**memo 化 + 数据回传式回调**（流畅度规则）：
 * 回调携带自己的数据（`onDownload(item)`），父级用 useEvent 提供恒定引用，
 * 这样轮询引发的父级重渲染在浅比较时被整体跳过，不再拖累整列气泡。
 */
/**
 * §0/§2 第五次裁定：频道流单条卡片**不再有自己的渲染**。
 * 历史上这里是大横封面 + caption 全文直出 + 纯 # 文本 + 底部自定义 meta 行，
 * 与入库面 72×72 折叠行毫无共同点。现在只做 FeedItem → TgCardView 映射，
 * 折叠行/展开详情/动作/标签/meta 全部委托唯一模板。
 */
const MessageBubble = memo(function MessageBubble(props: {
  item: FeedItem
  state: EntryState
  downloadedPath?: string
  progress?: { itemBytes?: number; itemBytesTotal?: number }
  highlighted?: boolean
  /* 下列回调保留宿主契约，但按 §4 卡片内不再渲染下载/播放/系统打开按钮。 */
  onDownload?: (item: FeedItem) => void
  onCacheIngest?: (item: FeedItem) => void
  onOpenDownloaded?: (item: FeedItem) => void
  onPreview?: (item: FeedItem) => void
  /** §5 跳转唯一出口：切频道 + 定位该消息。必填。 */
  onOpenLink: (chatId: number, messageId: number) => void
  onLinkIngest?: (item: FeedItem) => void
  onLinkIngestGroup?: (items: FeedItem[]) => void
  /** BUG-1267：频道流气泡的修正归属必填，走宿主同一写路径。 */
  onLinkReingest: (items: FeedItem[], channelTitle?: string) => void
  onTagClick?: (tag: string) => void
  full?: boolean
  sourceLabel?: string
}) {
  const {
    item: m, state, progress, highlighted = false,
    onCacheIngest, onOpenLink, onLinkIngest, onLinkIngestGroup, onLinkReingest, onTagClick, onPreview,
  } = props
  const { t, language } = useTranslation()
  const zh = language !== 'en-US'
  /** 展开能力由唯一模板提供，与入库面、链接卡完全同构。 */
  const [open, setOpen] = useState(false)
  const view = feedItemToCardView(m)
  /* BUG-1269：收藏消息正文恰好是一条 t.me 帖子链接时，外层「缓存入库」必须改为
     入队被引用媒体的消息号；普通消息（含 caption 夹带链接）继续走原路径。 */
  const deep = useDeepLinkIngestTarget(m.caption, m.chatId, m.messageId)
  const { sourceUrl } = deep
  /* BUG-1313/1314：深链已解析出可入库内容时，动作全部固定在本卡折叠行；
     展开只补内容段，不再画第二张卡、不再重画同一功能按钮。 */
  const replacement = useMemo(() => {
    const url = deep.links?.[0]
    const p = url ? deep.previews?.[url] : undefined
    if (!p) return undefined
    const items = previewCacheItems(p)
    const single = previewCacheSingle(p)
    if (items.length === 0 || !single) return undefined
    return {
      chatId: p.chatId,
      messageId: p.messageId,
      single,
      group: p.album && p.album.length > 1 && onLinkIngestGroup ? items : undefined,
      title: titleFromCaption(m.caption) ?? deepCardTitle(p),
    }
  }, [deep.links, deep.previews, m.caption, onLinkIngestGroup])
  /* BUG-1269 M9：折叠行标题与展开深卡同源，都不能是浅层 URL / 正文引导行。 */
  if (deep.deepTitle) view.title = deep.deepTitle
  const handleCacheIngest = () => {
    if (!sourceUrl) {
      onCacheIngest?.(m)
      return
    }
    deep.setHint(null)
    void deep.resolve().then((target) => {
      if (!target) {
        deep.setHint(t('tg.linkNoMedia'))
        return
      }
      if (target.group && onLinkIngestGroup) onLinkIngestGroup(target.items)
      else onCacheIngest?.(target.items[0])
    })
  }
  /* 链接消息自身登记的只是浅层 URL，不等于被引用媒体已入库 ⇒ 入口仍给深链入库；
     与修正归属保持互斥，不出现「已入库标记 + 入库按钮」并存。 */
  const registeredForCard = sourceUrl ? false : m.registered === true
  const statusNode =
    state === 'cached' ? <Chip tone="success">{t('tg.downloaded')}</Chip>
      : state === 'bytesMissing' ? <Chip tone="warn">{t('tg.bytesMissing')}</Chip>
        : state === 'failed' ? <Chip tone="warn">{t('tg.statusFailed')}</Chip>
          : null
  const progressNode = state === 'caching' && progress?.itemBytesTotal ? (
    <span className="text-accent" data-testid="bubble-item-bytes">
      {fmtSize(progress.itemBytes ?? 0)}/{fmtSize(progress.itemBytesTotal)}
    </span>
  ) : undefined
  /* ★ 2026-11-24 裁定 M3 / 2026-12-05 BUG-1280 NG 排他化：入库与修正归属按登记态二选一。
     已登记留状态痕迹 + 尾槽修正归属；未登记只有入库动作，无修正归属。 */
  const ingestPrimary =
    registeredForCard ? (
      <span className="shrink-0 text-[12px] text-success" data-testid="bubble-ingested-mark">
        {t('tg.downloaded')}
      </span>
    ) : state === 'caching' || state === 'queued' ? (
      <span className="shrink-0 text-[12px] text-accent" data-testid="bubble-ingesting-mark">
        {state === 'queued' ? t('tg.queued') : t('tg.filterIngesting')}
      </span>
    ) : onCacheIngest ? (
      <TgCardActionButton
        action="ingest"
        label={zh ? '缓存入库' : 'Cache & ingest'}
        testId="bubble-cache-ingest"
        onClick={handleCacheIngest}
      />
    ) : null
  /* BUG-1314：按钮唯一出口 = 折叠行。BUG-1376：深链相册只保留整组入库，单条才显示
     缓存入库；两颗并列会让同一组消息号出现两个入口。 */
  const fixedActions = replacement
    ? selectIngestActions({
        hasSingle: !!onLinkIngest && !!replacement.single,
        groupSize: onLinkIngestGroup && replacement.group ? replacement.group.length : 0,
      })
    : null
  const fixedIngest = replacement ? (
    <span className="flex shrink-0 items-center gap-2">
      {fixedActions?.single && onLinkIngest && replacement.single ? (
        <TgCardActionButton
          action="ingest"
          label={t('tg.linkIngest')}
          testId="tg-link-ingest"
          title={t('tg.linkIngestHint')}
          onClick={() => onLinkIngest(replacement.single)}
        />
      ) : null}
      {fixedActions?.group && onLinkIngestGroup && replacement.group ? (
        <TgCardActionButton
          action="ingestGroup"
          label={t('tg.linkIngestGroup', { n: replacement.group.length })}
          testId="tg-link-ingest-group"
          onClick={() => onLinkIngestGroup?.(replacement.group!)}
        />
      ) : null}
    </span>
  ) : ingestPrimary
  const fixedTail = replacement ? (
    <TgCardOpenInAppButton
      label={t('tg.linkOpenInApp')}
      testId="tg-link-open-app"
      onClick={() => onOpenLink(replacement.chatId, replacement.messageId)}
    />
  ) : undefined
  /* 视频点开进播放器，图片走 TgThumb 默认 Lightbox；"在 TG 中查看"降级到展开详情兜底。 */
  const mediaActivate = onPreview && m.type === 'video' ? () => onPreview(m) : undefined
  return (
    <div
      className="flex flex-col"
      data-message-key={m.key}
      data-tg-highlight={highlighted ? 'true' : undefined}
    >
      <TgCardRow
        view={view}
        open={open}
        onToggle={() => setOpen((v) => !v)}
        tone="primary"
        status={statusNode}
        lead={<span className={TG_CARD_SPEC.leadPlaceholderClass} aria-hidden="true" />}
        primaryAction={fixedIngest}
        tail={fixedTail}
        onMediaActivate={mediaActivate}
        onTag={onTagClick}
        tagTestId="caption-tag"
        dataAttrs={{ 'data-testid': 'tg-bubble-shell' }}
        onOpenContent={onOpenLink}
        /* BUG-1267 / BUG-1280 NG：走共享模板固定尾槽，与入库动作按登记态互斥。 */
        onReingest={() => onLinkReingest([m])}
        showReingest={registeredForCard}
        reingestTestId="tg-bubble-reingest"
      >
        {/* BUG-1211 M4：频道流展开详情同样收进唯一模板外壳，
            与查询命中 / 收集命中 / 链接卡四处同构，不再有按钮掉到卡片外。 */}
        {open ? (
          sourceUrl ? (
            /* BUG-1269：单链接消息一步展开到被引用内容；浅层 URL 只在深卡里出现一次。 */
            <LinkEmbeds
              text={m.caption}
              variant="replacement"
              links={deep.links}
              previews={deep.previews}
              fallback={
                <TgCardDetail
                  view={view}
                  caption={m.caption}
                  status={statusNode}
                  progress={progressNode}
                  onMediaActivate={mediaActivate}
                  onOpenContent={onOpenLink}
                  openTestId="tg-link-open-app"
                />
              }
              onOpen={onOpenLink}
              onIngest={onLinkIngest}
              onIngestGroup={onLinkIngestGroup}
              onReingest={onLinkReingest}
            />
          ) : (
            <TgCardDetail
              view={view}
              caption={m.caption}
              status={statusNode}
              progress={progressNode}
              onMediaActivate={mediaActivate}
              onOpenContent={onOpenLink}
              openTestId="tg-link-open-app"
              /* BUG-1376 复报：探测入口由 TgCardDetail 按 view 自动派生，深链/普通视频同源。 */
              belowCaption={
                <LinkEmbeds
                  text={m.caption}
                  onOpen={onOpenLink}
                  onIngest={onLinkIngest}
                  onIngestGroup={onLinkIngestGroup}
                  onReingest={onLinkReingest}
                />
              }
            />
          )
        ) : null}
      </TgCardRow>
      {deep.hint ? (
        <p className="px-2 pb-1 text-[12px] text-warn" data-testid="tg-link-no-media">
          {deep.hint}
        </p>
      ) : null}
    </div>
  )
})

/** 入库弹窗的提交结果：归入已有剧集 / 新建剧集（二选一，不存在第三种）。 */
interface IngestChoice {
  /** 归入已有剧集时给 id；新建时缺省 */
  seriesId?: number
  title: string
  /**
   * 缓存入库升级：是否同时写入「收集规则」（TG 监控筛选）。
   * 缺省 = true（延续 BUG-484「标题即筛选」：入库即补一条 keyword=label 的规则，
   * 否则筛选面板看不到刚入库的这批内容）。取消勾选 ⇒ 只入库、不建规则。
   */
  addToRule?: boolean
  /**
   * 收集规则关键词（用户 2026-11-10 校准）：**收集规则就一条**；关键词可能只是
   * 标题里**部分**文字（部分符合）—— 弹窗里可点选拆分词或直接改写。
   * 空 ⇒ 不建规则（拿整句噪音当关键词永远匹配不到下一集）。
   */
  ruleKeyword?: string
  /**
   * BUG-766 / BUG-1066：入库**编号方案**（弹窗编号区四选一，互斥）。
   * - `append`（缺省）：接在目标季已有最大集号之后，标题集号只决定相对顺序 / 区间；
   * - `byTitle`：标题集号 = 绝对落位，撞已有集 ⇒ 并入备用源；
   * - `fromStart`：从 1 起按**传入顺序**落位；
   * - `custom`：从 `startNo` 起同上。`season` = 目标季（「第二季」= 填 2 或新建季）。
   */
  numbering?: {
    mode: 'append' | 'byTitle' | 'fromStart' | 'custom'
    startNo?: number
    season: number
  }
  /**
   * BUG-766：**排序后**的成员消息号（乱序/倒置由弹窗顺序区解决）。
   * undefined = 保持原序（后端按传入顺序落位，二者等价）。
   */
  orderedMessageIds?: number[]
  /**
   * BUG-902-B：每行单独指定的集号覆盖（key=messageId，value=集号）。
   * 仅当某行被用户手动改过时才非空；后端在顺序递推基础上，对命中的消息号改落该集。
   */
  episodeOverrides?: Record<number, number>
  /**
   * BUG-883（用户「PT PV 花絮等等是作为入库的选择项」）：**入库这一刻**选定的
   * 内容类型。它是批级选择项，随入队请求一次下发到该批 `media_item.content_type`；
   * 导入目录与条目事后编辑都不是这个字段的产生点（后者只是修正）。
   */
  contentType: ContentType
  /**
   * BUG-965：批量组级提交顺序（元素 = IngestGroupDesc.key）。
   * 决定 TgFilterPanel 的提交循环遍历次序；缺省 = 原 picked 顺序。
   */
  groupOrder?: string[]
  /**
   * BUG-965：每组组内消息号顺序（key = IngestGroupDesc.key，value = 排序后的 messageId 数组）。
   * 决定每个 enqueueCacheTask 的 messageIds 传入顺序；缺省 = 原升序。
   */
  groupVideoOrder?: Record<string, number[]>
  /**
   * ★ BUG-1051/1064：逐行落位单一真源。后端 explicitNumbering=true 时按
   * landingRows[].episodeNo 落位，图片随宿主视频落位；旧调用方缺省 ⇒ 维持原路径。
   */
  landingRows?: LandingRow[]
  explicitNumbering?: boolean
}

/**
 * BUG-766：从 caption/文件名推断**集号**（顺序区的自动排序依据）。
 * 认四种形态：`第 N 集/话/期/回`、`EP N` / `E N`（词边界）、`S..E..`、裸「N 集」。
 * 解析不到返回 null（该条退回时间序，顺序区里显示「-」）。
 */
export function parseEpisodeHint(text?: string, rules?: EpisodeParseRules): number | null {
  // BUG-1063：旧实现用四正则首个匹配，遇到「第13-14集」会落到裸「N集」取尾段 14。
  // 区间起点语义必须与 buildLandingRows 的 parseEpisodeRange 同源。
  // BUG-1192：设置页自定义规则与内置开关从这里同源下传。
  return parseEpisodeRange(text, rules).hint
}

/**
 * BUG-1219：集号提示只从原文读，绝不再从清理后的展示标题读。
 * 批量弹窗的 `caption` 已由 `guessIngestTitle()` 剥掉 EP 号，原文由
 * `episodeHintSource` 一路带到弹窗；两者混用就是「EP16 / 标题无集号」双真源。
 */
export function episodeHintSourceOf(it: FeedItem): string | null {
  return it.episodeHintSource ?? it.caption ?? it.filePath ?? null
}

/**
 * 顺序区行是否为视频（用户 2026-11-10：「图片不应该在顺序切换里面，应该完全剥离出来。
 * 图片是用来展示的,我们做的是媒体库是播放视频的,主次和核心需要弄明白」）——
 * 顺序区**只列视频**；图片不占行、不占集号，按初始序列锚定自动跟随对应视频挂图。
 */
export function isIngestVideoRow(x: FeedItem): boolean {
  return (x.type ?? '') !== 'photo'
}

/**
 * 初始入库序列：按推断集号自动排（推断不出退时间序；都没提示保持原序）。
 * 图片不进顺序区，但**锚定**必须从含图片的完整初始序列算（每张图片前面最近的视频）。
 */
export function sortIngestOrder(list: FeedItem[], rules?: EpisodeParseRules): FeedItem[] {
  if (list.some((it) => parseEpisodeHint(it.caption || it.filePath, rules) != null)) {
    return [...list].sort((a, b) => {
      const na = parseEpisodeHint(a.caption || a.filePath, rules)
      const nb = parseEpisodeHint(b.caption || b.filePath, rules)
      if (na != null && nb != null) return na - nb
      if (na != null) return -1
      if (nb != null) return 1
      return (a.date ?? 0) - (b.date ?? 0)
    })
  }
  return list
}

/** 名称归一化（BUG-595 同名近似冲突判据）：去空白、全半角、大小写。 */
function normTitle(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

/**
 * 缓存入库升级：标题**自动分割**。
 *
 * 空格与 `#` 都作为分隔符，把一句标题拆成若干关键词 —— 例：
 * 「我的剧集 #EP3 第二季」→ `["我的剧集", "EP3", "第二季"]`。
 * 拆出的关键词用于「查询已有剧集」匹配（见 `FilterCacheDialog` 的 `visible`）。
 *
 * - `splitTitleSegments` 保留原样（展示用）；
 * - `splitTitleTokens` 归一化（NFKC + 小写 + 去空白）后去重（匹配用）。
 */
export function splitTitleSegments(raw: string): string[] {
  return raw
    .split(/[\s#]+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
}
function splitTitleTokens(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const seg of splitTitleSegments(raw)) {
    const t = normTitle(seg)
    if (t && !seen.has(t)) {
      seen.add(t)
      out.push(t)
    }
  }
  return out
}

/**
 * 入库记忆（BUG-595 方案 B）：`(chatId, groupId|single) → 上次归入的剧集标题`。
 *
 * 为什么存 localStorage 而不是新表：它只影响**下一次**弹窗的预选，丢了最多多点一下；
 * 为它加一张表 + 迁移 + 清理规则，成本远大于收益。键里带 chatId+groupId，
 * 不同相册的记忆互不污染（同一部剧的不同集不会互相覆盖成别的名字）。
 */
function ingestMemoryKey(chatId: number, groupId?: string): string {
  return `orighub.tg.ingest.last.${chatId}.${groupId ?? 'single'}`
}
function readIngestMemory(chatId: number, groupId?: string): string | undefined {
  try {
    return localStorage.getItem(ingestMemoryKey(chatId, groupId)) ?? undefined
  } catch {
    return undefined
  }
}
function writeIngestMemory(chatId: number, groupId: string | undefined, title: string): void {
  try {
    localStorage.setItem(ingestMemoryKey(chatId, groupId), title)
  } catch {
    /* 隐私模式/配额满：记忆只是便利，失败不影响入库本身 */
  }
}

/**
 * BUG-595 / BUG-674：单条 / 相册 / 收集规则批量**共用的「缓存入库」弹窗**。
 *
 * 用户 2026-10-30 的规格（`docs/bugs/BUG-595.md`）与 2026-11-02 的复报
 * （「没有根据之前讨论实现,完全脱离实际」）共同定死了这四区：
 *
 * | 区 | 内容 | 为什么必须有 |
 * | --- | --- | --- |
 * | 头部 | 条数 + 来源频道 + 组号 | 组号是「这批是不是同一部剧」的唯一线索 |
 * | 记忆行 | 上次归入『X』 | 二次入库不必重打（原实现每次都从 caption 重来） |
 * | 筛选 + 选择 | 一个输入框过滤已有剧集，点行选中 | 列表名不能当标题；同名作品必须人判 |
 * | 新建 / 重命名 | 主按钮动态；选中行内改名 | 改名改的是**剧集标题**，不是这批内容 |
 *
 * **主按钮只有一个**：有选中 ⇒「归入『X』」；输入不匹配任何已有 ⇒「新建『X』」。
 * 两颗同等按钮会让用户在两个入口之间猜（P8：同一动作只留一个入口）。
 *
 * BUG-484 的「没有模式选择」与本节不冲突：模式不是用户选的，是**输入决定的**
 * —— 匹配到已有就是归入，匹配不到就是新建。用户不需要先声明自己在做什么。
 */
function FilterCacheDialog(props: {
  /** 预填名（caption 首行，可为空 ⇒ 用户必须自己起名） */
  defaultName: string
  /** 本次涉及的条目数（相册 = 组内条数） */
  count: number
  /** 来源频道标题（头部第二行） */
  channelTitle?: string
  /** 来源相册组号（有则显示；它是「同一部剧」的唯一线索） */
  groupId?: string
  /** 上次归入的剧集标题（同 chat+group 的记忆；空 = 没有记录） */
  memoryTitle?: string
  /**
   * BUG-766：本批成员明细（顺序区用）。多条时显示可调序的成员列表
   * （推断集号 + 上移/下移）；单条不显示顺序区（用户「单个视频就算了」）。
   */
  items?: FeedItem[]
  /**
   * BUG-965：批量入库的组描述（双层排序）。有值时渲染独立的「批量编排」区块，
   * 单条 / 相册路径不传 ⇒ 保持 §1–§3 现状。
   */
  ingestGroups?: IngestGroupDesc[]
  /**
   * BUG-1064：本批图片消息号，只用于展示图片条数与宿主视频绑定；
   * 不再渲染独立「图片归属」区，也不写 photoTargets。
   */
  ingestPhotos?: number[]
  /** BUG-1168：重归复用本弹窗；隐藏「添加到收集规则」，按钮/标题改重归。 */
  intent?: 'ingest' | 'reingest'
  /** BUG-1310：副入口受体。不传时只显示 T0 摘要，不显示探测按钮。 */
  probeChatId?: number
  probeMessageId?: number
  onCancel: () => void
  onSubmit: (choice: IngestChoice) => void
}) {
  const { t, language } = useTranslation()
  const zh = language !== 'en-US'
  // BUG-1283：入库内容类型来自运行时列表（番外等新类型在设置页加，零代码）。
  const contentTypes = useContentTypes()
  /* BUG-1192：设置页规则与入库弹窗同源，避免解析口径分裂。 */
  const customEpisodePatterns = useStore((s) => s.settings.episodePatterns)
  const useBuiltinEpisodePatterns = useStore((s) => s.settings.useBuiltinEpisodePatterns)
  const enabledEpisodePatterns = useStore((s) => s.settings.enabledEpisodePatterns)
  const episodeRules = useMemo<EpisodeParseRules>(
    () => ({
      patterns: customEpisodePatterns,
      useBuiltin: useBuiltinEpisodePatterns,
      enabledBuiltin: enabledEpisodePatterns,
    }),
    [customEpisodePatterns, useBuiltinEpisodePatterns, enabledEpisodePatterns],
  )
  const { defaultName, count, channelTitle, groupId, memoryTitle, items, ingestGroups } = props
  const ingestPhotos = props.ingestPhotos
  const reingest = props.intent === 'reingest'
  const [series, setSeries] = useState<MediaSeries[] | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  /** 输入框 = 过滤已有 + 新建候选（同一个框，见规格「筛选」区） */
  const [query, setQuery] = useState(defaultName)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameText, setRenameText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  /** BUG-1310：副入口与主入口共用 `probeTgHit()`；这里只保存这一批的展示态。 */
  const [probe, setProbe] = useState<{
    pending: boolean
    result: TgMediaProbeResult | null
    error: string | null
  }>({ pending: false, result: null, error: null })
  /** BL10：副入口同样默认折叠成一行，展开后才占卡片高度。 */
  const [cacheProbeExpanded, setCacheProbeExpanded] = useState(false)
  /**
   * BUG-1341：副入口五帧同样必须可放大看水印。64×48 缩略图看不清画面小字，
   * 与主入口共用统一灯箱；unknown 帧不占灯箱位，避免翻到空白页被读成「无水印」。
   */
  const [frameViewer, setFrameViewer] = useState<{ items: LightboxItem[]; index: number } | null>(
    null,
  )
  const probeSeq = useRef(0)
  const canProbe =
    typeof props.probeChatId === 'number' && typeof props.probeMessageId === 'number'
  const runProbe = useCallback(async () => {
    if (!canProbe) return
    const chatId = props.probeChatId as number
    const messageId = props.probeMessageId as number
    const seq = ++probeSeq.current
    setProbe({ pending: true, result: null, error: null })
    try {
      const result = await probeTgHit(chatId, messageId)
      if (probeSeq.current === seq) setProbe({ pending: false, result, error: null })
    } catch (e) {
      if (probeSeq.current === seq) {
        setProbe({
          pending: false,
          result: null,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }, [canProbe, props.probeChatId, props.probeMessageId])
  /** 收集规则：默认勾选（延续 BUG-484 标题即筛选）。取消 ⇒ 只入库不建规则。 */
  const [addToRule, setAddToRule] = useState(true)
  /**
   * 收集规则关键词草稿（用户 2026-11-10 校准）：收集规则就一条，关键词可能只是
   * 标题里**部分**文字（部分符合）—— 默认 = 单段标题本身 / 多段标题为空；
   * 可点选拆分词、也可直接改写；清空 = 不建规则。null = 跟随默认。
   */
  const [ruleKeywordDraft, setRuleKeywordDraft] = useState<string | null>(null)
  /** 底部「收集规则关键词」是否处于内联编辑态（用户 2026-11-10 第 3·4 条：常驻输入框
   *  过高破坏样式 ⇒ 平时只显示最终关键词 + 「编辑」按钮，点了才展开输入框）。 */
  const [editingRule, setEditingRule] = useState(false)
  /**
   * ★ BUG-926（用户 2026-11-11 再校准）：「拆分内容是多选」= 选中若干片段，**标题就是这些片段**
   * （空格连接，`A B`）。不是筛选词、不是第二个筛选口径。
   *
   * 历史教训：BUG-912 把它改成了「只做筛选、不写标题」，等于把最初规则（按标题筛选）
   * 换掉，用户判为回退错误。因果链只有一条：勾选 → 标题（`query`）→ 拆词 → 命中集。
   */
  const [pickedSegments, setPickedSegments] = useState<string[]>([])
  /**
   * ★ BUG-926（用户第二轮反馈「选中了 2 个，标题应该是这 2 个 A+B」暴露的真问题）：
   * **拆分源必须与标题分离**。
   *
   * 若 chip 列表从 `query` 拆词：勾第 1 个 ⇒ 标题变成单片段 ⇒ 列表塌成 1 个 chip ⇒
   * 第二个片段消失，多选在物理上不可能（用户截图里"选中 2 个"永远做不到）。
   *
   * 所以拆分的**候选来源**是「用户最后一次手写的标题」`splitBase`：
   *   - 打开弹窗 = `defaultName`；手写标题 = 手写值；
   *   - 点 chip 只改标题结果 `query`，**不动** `splitBase` ⇒ 全量片段始终可点；
   *   - 手写与勾选结果不再一致 ⇒ 勾选集合清空（勾选只为描述标题，不另立口径）。
   */
  const [splitBase, setSplitBase] = useState(defaultName)
  /**
   * BUG-883（用户「PT PV 花絮等等是作为入库的选择项」）：内容类型是**入库这一步**
   * 的批级选择项。默认 `main` 与后端列缺省一致；选定值随 `IngestChoice.contentType`
   * 一次下发到该批条目。导入目录不产生这个字段，条目事后编辑只是修正、不是产生点。
   */
  const [contentType, setContentType] = useState<ContentType>('main')
  /*
   * ★ BUG-766（用户 2026-11-04：「入库3条件…这些都应该是入库的时候可选的,
   *    单个视频就算了,多个视频必然存在顺序问题」）：**编号区 + 顺序区**。
   *
   * - 编号方式四选：追加 / 按标题集号 / 从 1 起 / 自定义起始号（BUG-1066 拆开互斥语义）；
   * - 目标季：第二季场景（同一剧集 S2 从 1 编）——季号输入，缺省 1；
   * - 顺序区：多条时显示成员、自动按推断集号排（第N集/EP N/S..E..），
   *   推断不出退回时间序，用户可 ↑↓ 手动调 —— 传入顺序 = 后端落位顺序。
   * 落位撞上已有集号：按当前逻辑**并入主源/次源**（不存在「覆盖」——用户裁定）。
   */
  /** BUG-1288（用户 2026-12-07 选 A，落实 11-25 裁定）：默认「自动计算」而非硬编码追加。
   *  BUG-958 的「默认追加」是第五模式裁定前的旧口径；11-25 档 §3/§4.3 要求自动优先、
   *  显式规则次之。自动模式按优先级链解析成一条严格规则并显示规则名；歧义时强制展开手动三选。 */
  const [numberingMode, setNumberingMode] = useState<IngestNumberingMode>('auto')
  /**
   * BUG-1219：`numberingMode` 是唯一生效值；自动推断只在用户未手动改过时
   * 负责把它初始化/重算成推荐值。旧实现的 `effNumbering = expanded ? mode : inferred`
   * 是隐形第二真源——用户选了 byTitle，歧义一消失又被静默换回 append。
   */
  const [modeTouched, setModeTouched] = useState(false)
  const [startNo, setStartNo] = useState('1')
  const [seasonNo, setSeasonNo] = useState('1')
  /** BUG-900 简化：编号方式默认自动推断并折叠，仅在推断不明确（标题集号与已有分集相撞 /
   *  跨包不连续 / 选了已有剧集但标题无集号提示）时才展开手动三选。 */
  const [showNumberingOverride, setShowNumberingOverride] = useState(false)
  /** BUG-902-B：当前正在内联编辑集号的行（messageId）；null=未编辑。 */
  const [editingRow, setEditingRow] = useState<number | null>(null)
  /** 季模式：默认「当前最末季」（用户 2026-11-10 第 2 条：追加默认当前季，不是下一季）；
   *  显式「新建下一季」/「自定义」保留。effSeason：latest=max(1,seasonCount)、
   *  append=(seasonCount)+1、custom=手填。 */
  const [seasonMode, setSeasonMode] = useState<'append' | 'latest' | 'custom'>('latest')
  /**
   * 顺序区条目（用户 2026-11-10：**只含视频**——「图片不应该在顺序切换里面，应该
   * 完全剥离出来。图片是用来展示的,我们做的是媒体库是播放视频的,主次和核心需要
   * 弄明白」）。初始化 = 按推断集号自动排；推断不出保持原序。
   */
  const [order, setOrder] = useState<FeedItem[]>(() =>
    sortIngestOrder((items ?? []).filter(isIngestVideoRow), episodeRules),
  )

  /* ── BUG-965 批量编排（仅 ingestGroups 存在时使用；与上面的单条 order 完全隔离） ── */
  /** 排序对象：组 / 组内视频（互斥，任何时刻只显示一套箭头） */
  const [batchScope, setBatchScope] = useState<'group' | 'video'>('group')
  /** 组级提交顺序（元素 = group key） */
  const [groupOrder, setGroupOrder] = useState<string[]>(() => (ingestGroups ?? []).map((g) => g.key))
  /** 每组组内消息号顺序（key = group key） */
  const [groupVideoOrder, setGroupVideoOrder] = useState<Record<string, number[]>>(() =>
    Object.fromEntries((ingestGroups ?? []).map((g) => [g.key, g.videos.map((v) => v.messageId)])),
  )
  /** video 视图当前目标组 key */
  const [batchVideoGroup, setBatchVideoGroup] = useState<string>(() => ingestGroups?.[0]?.key ?? '')
  /** 组级上移/下移（独立函数，避开 verify_bug914 对 moveItem(i,±1) 的计数钉死） */
  const moveGroup = (idx: number, dir: -1 | 1) => {
    setGroupOrder((prev) => {
      const next = [...prev]
      const j = idx + dir
      if (j < 0 || j >= next.length) return prev
      ;[next[idx], next[j]] = [next[j], next[idx]]
      return next
    })
  }
  /** 组内视频上移/下移（独立函数 + 独立几何，不碰既有箭头门禁） */
  const moveGroupVideo = (groupKey: string, idx: number, dir: -1 | 1) => {
    setGroupVideoOrder((prev) => {
      const seq = [...(prev[groupKey] ?? [])]
      const j = idx + dir
      if (j < 0 || j >= seq.length) return prev
      ;[seq[idx], seq[j]] = [seq[j], seq[idx]]
      return { ...prev, [groupKey]: seq }
    })
  }
  /** 按 groupOrder 排好的视图组列表 */
  const batchGroups = groupOrder
    .map((k) => (ingestGroups ?? []).find((g) => g.key === k))
    .filter((g): g is IngestGroupDesc => !!g)
  /** 当前 video 视图的组与视频序列 */
  const activeBatchGroup = (ingestGroups ?? []).find((g) => g.key === batchVideoGroup)
  const activeVideoSeq = groupVideoOrder[batchVideoGroup] ?? activeBatchGroup?.videos.map((v) => v.messageId) ?? []

  /**
   * 图片锚定（从**完整**初始序列算，含图片）：每张图片归它前面最近的一条视频；
   * 视频换位图片跟随（挂对应集不变）。组首无锚图片由后端自动归首个视频的集。
   */
  const photoAnchors = (() => {
    const map = new Map<number, number | null>()
    let lastVideo: number | null = null
    for (const it of sortIngestOrder(items ?? [], episodeRules)) {
      if (isIngestVideoRow(it)) lastVideo = it.messageId
      else map.set(it.messageId, lastVideo)
    }
    return map
  })()
  const photos = (items ?? []).filter((it) => !isIngestVideoRow(it))
  /**
   * 提交序列（用户 2026-11-10：图片剥离出顺序区但**归属随视频走**）：视频按顺序区
   * 新序，每条视频身后跟初始序列里锚定它的图片；组首无锚图片保持最前
   * （后端「图片归前面最近的视频」语义下，位置不变 = 挂图不变）。
   */
  const orderedSeq: FeedItem[] = (() => {
    const seq: FeedItem[] = []
    const used = new Set<number>()
    for (const p of photos) {
      if (photoAnchors.get(p.messageId) == null) {
        seq.push(p)
        used.add(p.messageId)
      }
    }
    for (const v of order) {
      seq.push(v)
      for (const p of photos) {
        if (!used.has(p.messageId) && photoAnchors.get(p.messageId) === v.messageId) {
          seq.push(p)
          used.add(p.messageId)
        }
      }
    }
    for (const p of photos) if (!used.has(p.messageId)) seq.push(p)
    return seq
  })()
  /** 顺序是否被用户改过（未改就不传 orderedMessageIds，与原行为等价） */
  const orderChanged =
    items != null &&
    (orderedSeq.length !== items.length ||
      orderedSeq.some((it, i) => it.messageId !== items[i].messageId))

  /*
   * BUG-666：Esc 关闭（`docs/standards/dialog.md` D2）。
   * 遮罩**不**承担关闭（D1）——这里有一个必填输入框，点外面等于静默丢弃用户正在改的标题。
   */
  /*
   * BUG-1177：用户报「点上下箭头后弹窗消失 / 再打开过一会又自动消失」。
   * 当前日志零覆盖，先补最小面包屑：打开 / 卸载 / Esc 关闭 / 移动 / 提交。
   * 只在事件与 effect 内调用，不在渲染期产生副作用。
   */
  useEffect(() => {
    trace('ingest.dialog.open', { intent: props.intent ?? 'ingest', count: props.count })
    return () => trace('ingest.dialog.unmount', { intent: props.intent ?? 'ingest' })
    // 打开那一刻的上下文才有效，后续输入变化不应重复记 open。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        trace('ingest.dialog.close', { reason: 'escape' })
        props.onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.onCancel])

  /*
   * 已有剧集：取**全库唯一剧集目录**（2026-11-21 用户裁定）。
   * 绝不在这里另调 `listSeries(tagId)` / 按 hasBytes 过滤 —— 入库选中的对象
   * 必须就是媒体库剧集墙里的同一行。目录缓存由写操作统一失效，故命中缓存
   * 不代表旧值（规格 docs/design/specs/feature-media-library-visibility.md）。
   */
  useEffect(() => {
    let alive = true
    void loadSeriesCatalog()
      .then((rows) => {
        if (!alive) return
        setSeries(rows)
        /* 预选顺序：记忆 > 与预填名同名的剧集 > 不选（= 新建候选）。
           ★ BUG-1374：手动创建的剧集（filingKey 空）同样是合法归档目标，预选不再跳过它
           （引擎按 seriesId 钉住目标，见 EnqueueCacheReq::series_id）。 */
        // BUG-1378：筛选名/默认标题的同名剧集优先于上次记忆；记忆只在无同名候选时回落。
        const pick = pickIngestTarget(rows, defaultName, memoryTitle)
        if (pick) setSelectedId(pick.id)
      })
      .catch((e) => {
        if (!alive) return
        setSeries([])
        setLoadErr(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
    // `defaultName`/`memoryTitle` 只在打开那一刻有意义；后续输入不改预选。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const all = series ?? []
  const trimmed = query.trim()
  /**
   * 缓存的「原样」关键词片段 = 拆分**候选**。
   *
   * ★ BUG-926：候选来源是 `splitBase`（最后一次手写标题），不是当前标题 ——
   * 否则勾选会把自己要点的其它片段删掉，多选无法成立。
   */
  const segments = splitTitleSegments(splitBase.trim())
  const exact = all.find((s) => s.title === trimmed)
  // R2（用户 2026-11-25）：选中上面原点=归入、不选=新建，是基础规则，
  // 不需要近似同名冲突提示（原 `near` 只服务那套提示，已删除）。
  const chosen = selectedId != null ? all.find((s) => s.id === selectedId) ?? null : exact ?? null
  /** 收集规则关键词候选 = 最终标题（选中剧集名或输入标题）的拆分词。 */
  const finalTitle = chosen?.title ?? trimmed
  const finalSegments = splitTitleSegments(finalTitle)
  /**
   * 收集规则关键词有效值（就一条）：草稿跟随默认 —— 单段标题 = 标题本身；
   * 多段标题 = 空（需点选拆分词或手填部分文字）。空 = 不建规则。
   */
  /* BUG-1269 M9：收集规则关键词与普通内容同口径 —— 只有标题可作默认词。
     深链收藏的 URL 不得进入这里：它带消息号、只能命中一条消息，作为规则是死的。 */
  const ruleKeywordDefault = finalSegments.length <= 1 ? finalTitle : ''
  const ruleKeyword = ruleKeywordDraft ?? ruleKeywordDefault
  /**
   * ★ BUG-915（`ingest-dialog-standard.md` D4）：**季号真源 = 已有季号集合的最大值**。
   *
   * `seasonCount` 是「有几种季」的计数（引擎 `COUNT(DISTINCT e.season)`），不是「最大季号」：
   * 季号 {1,3} ⇒ count=2、max=3，用计数推 `+1` 会算出季 3（撞已有季），
   * 正是用户报的「新建季没法正确计算正确季，显示错误」。
   *
   * 季号只在**选中剧集**时才有意义，故按 `chosen.id` 拉一次详情（`getSeries` 带 episodes，
   * 每条有 `season`），派生 `季号 → 该季最大集号` 表；集号的「追加起点 / 撞位判定」
   * 也必须按季取（引擎 `append_episodes_ranged` 的槽位分配就是
   * `WHERE series_id=?1 AND season=?2`，季外集号与本次落位无关）。
   */
  const [seasonRows, setSeasonRows] = useState<{ season: number; maxEp: number }[] | null>(null)
  const [seasonRowsErr, setSeasonRowsErr] = useState<string | null>(null)
  const chosenId = chosen?.id ?? null
  useEffect(() => {
    if (chosenId == null) {
      setSeasonRows([])
      setSeasonRowsErr(null)
      return
    }
    let alive = true
    setSeasonRows(null)
    setSeasonRowsErr(null)
    void getSeries(chosenId)
      .then((d) => {
        if (!alive) return
        const bySeason = new Map<number, number>()
        for (const e of d.episodes ?? []) {
          const s = typeof e.season === 'number' && e.season > 0 ? e.season : 1
          const no = Math.max(e.episodeNo ?? 0, e.episodeNoEnd ?? 0)
          bySeason.set(s, Math.max(bySeason.get(s) ?? 0, no))
        }
        setSeasonRows(
          Array.from(bySeason.entries())
            .map(([season, maxEp]) => ({ season, maxEp }))
            .sort((a, b) => a.season - b.season),
        )
      })
      .catch((e) => {
        if (!alive) return
        setSeasonRows([])
        setSeasonRowsErr(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [chosenId])
  const seasonNos = seasonRows?.map((r) => r.season) ?? []
  const maxSeasonNo = seasonNos.length > 0 ? Math.max(...seasonNos) : null
  /**
   * 季：自动推导（与集同级）。最新 = 已有最大季号；新建下一季 = 最大季号 + 1；自定义 = 手填。
   * 未选剧集（全新建）时没有季号集合 ⇒ 季 1。
   */
  const effSeason =
    seasonMode === 'custom'
      ? Math.max(1, parseInt(seasonNo, 10) || 1)
      : seasonMode === 'latest'
        ? maxSeasonNo ?? 1
        : (maxSeasonNo ?? 0) + 1
  /** 目标季内已有的最大集号（0 = 本季还是空的）。集号推断与追加起点都按季取。 */
  const epMaxInSeason = seasonRows?.find((r) => r.season === effSeason)?.maxEp ?? 0
  /**
   * BUG-900 / BUG-1066：编号方式自动推断 + 折叠，四种语义互斥。
   * - 目标季已有集 ⇒ append：从该季 MAX+1 续排，标题集号只给相对顺序 / 区间；
   * - 新剧集 / 新季且标题带集号 ⇒ byTitle：标题集号就是绝对落位；
   * - 已选剧集但标题无集号 ⇒ append（但仍强制展开确认）；
   * - 全新建且无集号 ⇒ fromStart。
   * 撞已有集 / 跨包不连续 / 选了已有剧集但无提示仍强制展开，用户可改选 byTitle。
   */
  /** BUG-1063 / BUG-1219：标题提示统一由 parseEpisodeRange 从唯一原文派生一次；区间展开成 13/14 两个槽位。 */
  const parsedHintSeeds = (items ?? []).map((it) => {
    const { hint, hintEnd } = parseEpisodeRange(episodeHintSourceOf(it), episodeRules)
    return {
      messageId: it.messageId,
      kind: isIngestVideoRow(it) ? ('video' as const) : ('photo' as const),
      hint,
      hintEnd,
    }
  })
  const hintSlots = collectHintSlots(parsedHintSeeds)
  const epHints = hintSlots
  const hasHints = epHints.length > 0
  const minHint = hasHints ? Math.min(...epHints) : 1
  const maxHint = hasHints ? Math.max(...epHints) : 0
  const contiguous = !hasHints || maxHint - minHint + 1 === epHints.length
  /**
   * BUG-915：撞位判定按**目标季**取（不再用全剧 `episodeCount`）。选了「新建下一季」时
   * 目标季通常是空的 ⇒ EP1 起不再被误判成「撞已有集」而强行展开手动三选。
   */
  const collidesExisting = hasHints && chosen != null && minHint <= epMaxInSeason
  /** BUG-902-C：选了已有剧集但标题无任何集号提示 ⇒ 视为歧义，强制展开三选；
   *  不再静默 append（这正是 EP23 根因：用户以为选了从 1 起，实际被静默续尾）。 */
  const chosenNoHint = chosen != null && !hasHints
  /* BUG-1288：自动计算的判据输入全部复用同一份已解析原文，不再二次解析，也不由隐藏 inferredNumbering 反推。 */
  const videoHintSeeds = parsedHintSeeds.filter((s) => s.kind === 'video')
  const hintedVideoCount = videoHintSeeds.filter((s) => s.hint != null).length
  const hasRange = videoHintSeeds.some(
    (s) => s.hint != null && s.hintEnd != null && s.hintEnd > s.hint,
  )
  const autoRule: AutoNumberingRule = resolveAutoRule({
    hints: epHints,
    videoCount: videoHintSeeds.length,
    hintedVideoCount,
    epMaxInSeason,
    hasChosenSeries: chosen != null,
    hasRange,
  })
  const inferredNumbering: IngestNumberingMode = 'auto'
  const numberingAmbiguous =
    collidesExisting || !contiguous || chosenNoHint || autoRule === 'ambiguous'
  const numberingExpanded = showNumberingOverride || numberingAmbiguous
  // BUG-1219/1288：未手改时始终保持自动模式；自动规则随上下文重算，显式选择绝不覆盖。
  useEffect(() => {
    if (!modeTouched) setNumberingMode(inferredNumbering)
  }, [inferredNumbering, modeTouched])
  const effNumbering = numberingMode
  /** auto 解析成一条严格规则后才参与落位与提交通道；ambiguous 的 fromStart 仅供预览。 */
  const effectiveNumbering: Exclude<IngestNumberingMode, 'auto'> =
    effNumbering === 'auto'
      ? autoRule === 'ambiguous'
        ? 'fromStart'
        : autoRule
      : effNumbering
  const effStartNoNum =
    effNumbering === 'custom'
      ? Math.max(1, parseInt(numberingExpanded && numberingMode === 'custom' ? startNo : String(minHint), 10) || 1)
      : 1
  /** 本批视频条数（图片不占集号）—— 集行读数与落位预测共用同一个数。 */
  /* ────────── ★ BUG-1051：landingRows 单一真源 ────────── */
  /** 行种子：单条/相册从 items，批量从弹窗传入的 items（视频）+ ingestPhotos。 */
  const rowSeeds: LandingSeed[] = useMemo(() => {
    const fromItems: LandingSeed[] = (items ?? []).map((it) => {
      const { hint, hintEnd } = parseEpisodeRange(episodeHintSourceOf(it), episodeRules)
      return {
        messageId: it.messageId,
        kind: isIngestVideoRow(it) ? ('video' as const) : ('photo' as const),
        hint,
        hintEnd,
      }
    })
    const seen = new Set(fromItems.map((s) => s.messageId))
    const photoSeeds: LandingSeed[] = (ingestPhotos ?? [])
      .filter((m) => !seen.has(m))
      .map((m) => ({ messageId: m, kind: 'photo' as const, hint: null, hintEnd: null }))
    const base = [...fromItems, ...photoSeeds]
    /**
     * BUG-1332：批量模式下必须按 groupOrder / groupVideoOrder 展开 seeds，
     * 使「组/组内排序」直接驱动落位集号（显示=入队=落位同一真源）。
     * 单条 / 相册路径不传 ingestGroups ⇒ 原样返回，零行为变化。
     */
    if (ingestGroups && ingestGroups.length > 0) {
      const groupOf: Record<number, string> = {}
      for (const g of ingestGroups) for (const v of g.videos) groupOf[v.messageId] = g.key
      return orderBatchSeeds(base, groupOrder, groupVideoOrder, groupOf)
    }
    return base
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, ingestPhotos, ingestGroups, groupOrder, groupVideoOrder, episodeRules])
  const seedsKey = JSON.stringify(rowSeeds)
  const landingOpts: LandingOptions = useMemo(
    () => ({
      numbering: effectiveNumbering,
      startNo: effStartNoNum,
      epMaxInSeason,
      hasChosenSeries: chosenId != null,
    }),
    [effectiveNumbering, effStartNoNum, epMaxInSeason, chosenId],
  )

  /**
   * ★ BUG-1052：落位读数 / 卡片徽标 / 最终入库必须同一真源。
   * BUG-1066 起四种编号模式都在 `buildLandingRows` 内算最终 `episodeNo`：
   * `append` 从目标季尾部续排，`byTitle` 才用标题绝对集号。读数、逐行徽标、
   * 写库 override 全部读同一份结果，不再出现「显示 EP1/EP2、实际落 EP4–EP8」。
   */
  const previewEps = useMemo(
    () => buildLandingRows(rowSeeds, landingOpts).filter((r) => r.kind === 'video').map((r) => r.episodeNo),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seedsKey, effectiveNumbering, effStartNoNum, epMaxInSeason, chosenId],
  )
  const epStart = previewEps.length > 0 ? Math.min(...previewEps) : 1
  const epEnd = previewEps.length > 0 ? Math.max(...previewEps) : 1
  const epText = epStart === epEnd ? `EP${epStart}` : `EP${epStart}–EP${epEnd}`

  const [landingRows, setLandingRows] = useState<LandingRow[]>([])
  /** 种子/编号上下文变化时重算；手改行保留并重新级联。首次渲染直接构建。 */
  useEffect(() => {
    setLandingRows((prev) =>
      prev.length === 0
        ? buildLandingRows(rowSeeds, landingOpts)
        : rebaseLandingRows(prev, rowSeeds, landingOpts),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedsKey, effectiveNumbering, effStartNoNum, epMaxInSeason, chosenId])

  const videoRows = landingRows.filter((r) => r.kind === 'video')
  /**
   * BUG-1332：批量视图的 EP 读数必须来自 landingRows 唯一真源，
   * 不再读 IngestGroupDesc.videos[].ep（TgFilterPanel 一次性算的静态号，
   * 不随组/组内排序或编号模式变化 ⇒「显示一套、入库另一套」）。
   */
  const epOf = useMemo(() => {
    const m = new Map<number, number>()
    for (const r of videoRows) if (r.episodeNo > 0) m.set(r.messageId, r.episodeNo)
    return m
  }, [landingRows])
  const feedById = useMemo(
    () => new Map((items ?? []).map((it) => [it.messageId, it])),
    [items],
  )
  const anomalies = useMemo(() => landingRowAnomalies(landingRows), [landingRows])
  /** 逐行 EP 编辑：写 landingRows（manual=true + 后续未手改行 +1 续）。 */
  const editRowEpisode = (messageId: number, value: number) =>
    setLandingRows((prev) => setLandingRowEpisode(prev, messageId, value))
  /** 上/下移：交换两行落位号（landingRows）与 FeedItem 顺序（orderedMessageIds）。 */
  const moveVideo = (messageId: number, dir: -1 | 1) => {
    const vids = videoRows
    const i = vids.findIndex((r) => r.messageId === messageId)
    const j = i + dir
    if (i < 0 || j < 0 || j >= vids.length) return
    trace('ingest.dialog.move', { messageId, dir, from: i, to: j, rows: vids.length })
    setLandingRows((prev) => swapLandingRows(prev, vids[i].messageId, vids[j].messageId))
    setOrder((prev) => {
      const next = [...prev]
      const a = next.findIndex((x) => x.messageId === vids[i].messageId)
      const b = next.findIndex((x) => x.messageId === vids[j].messageId)
      if (a < 0 || b < 0) return prev
      ;[next[a], next[b]] = [next[b], next[a]]
      return next
    })
  }

  /* BUG-1064：图片归属由宿主视频的 landingRows 派生，不再持有独立目标 state。 */

  /**
   * ★ BUG-926（用户 2026-11-11 裁定）：**筛选永远按标题**自动全量拆词 —— 这是最初规则，从未变更。
   *
   * BUG-912 修复时把筛选真源换成了「勾选的 chip 集合」，属于错误修改（回退错误）：
   * 勾选只负责**拼标题**，不该另立一个筛选口径 —— 同屏两个真源会让列表结果与标题不一致。
   * 现在 `query` 是唯一标题真源，`tokens` 由它派生：勾选改标题 → 标题决定命中集，一条链。
   */
  const tokens = splitTitleTokens(trimmed)
  const visible =
    tokens.length === 0
      ? all
      : all
          .map((s) => {
            const t = normTitle(s.title)
            const hit = tokens.reduce((n, tok) => n + (t.includes(tok) ? 1 : 0), 0)
            return { s, hit }
          })
          .filter((x) => x.hit > 0)
          .sort((a, b) => b.hit - a.hit)
          .map((x) => x.s)
  /** 后端 enum 保持四值兼容；auto / byTitle 的绝对落位已进 landingRows，映射为 fromStart 兜底。 */
  const backendNumberingMode =
    effectiveNumbering === 'byTitle' ? 'fromStart' : effectiveNumbering

  const submit = async () => {
    // BUG-1219：目标季已有集号在异步读取中时，epMaxInSeason=0 只是占位，
    // 不能拿它静默推断并落库——那正是「显示 EP18、实际应接 EP17」的源头。
    if (chosen != null && seasonRows == null && !seasonRowsErr) {
      setErr(zh ? '正在读取目标季的集号，请稍候再提交。' : 'Reading target season episodes; submit shortly.')
      return
    }
    /* BUG-1288 规则 7：自动计算判为歧义时不静默落号，必须用户改选具体模式。 */
    if (effNumbering === 'auto' && autoRule === 'ambiguous') {
      setErr(
        zh
          ? '自动计算无法判定这批集号（提示不连续或上下文不足）：请改选一种具体的编号方式后再提交。'
          : 'Auto numbering cannot decide this batch (hints are discontinuous or context is insufficient): pick an explicit numbering mode before submitting.',
      )
      return
    }
    trace('ingest.dialog.submit', { chosen: chosen != null, numbered: landingRows.length, mode: effectiveNumbering })
    /**
     * ★ BUG-1051：落位真源 = landingRows（逐行 EP 编辑 / 上下移 / 编号设置都写它）。
     * 提交时直接派生逐行覆盖下发；不再用 rowOverrides 在提交时做二次合并。
     * episodeOverrides 仅作兼容旧后端的派生值（新后端读 landingRows）。
     */
    const episodeOverrides = landingOverrides(landingRows)
    if (chosen) {
      /* BUG-1374：手动创建剧集（filingKey 空）同样是合法归档目标 —— 提交带 seriesId，
         引擎按 id 钉住目标并按季/集号落位，不再以「没有归档键」拒绝。 */
      props.onSubmit({
        seriesId: chosen.id,
        title: chosen.title,
        addToRule,
        contentType,
        ruleKeyword: ruleKeyword.trim(),
        numbering: {
          mode: backendNumberingMode,
          startNo: effNumbering === 'custom' ? effStartNoNum : undefined,
          season: effSeason,
        },
        episodeOverrides,
        orderedMessageIds:
          orderChanged && items && items.length > 1
            ? orderedSeq.map((it) => it.messageId)
            : undefined,
        landingRows,
        explicitNumbering: true,
      })
      return
    }
    if (!trimmed) {
      setErr(
        zh
          ? '标题必填：没有名字的内容在库里认不出来'
          : 'Title required — unnamed content cannot be recognized in the library',
      )
      return
    }
    props.onSubmit({
      title: trimmed,
      addToRule,
      contentType,
      ruleKeyword: ruleKeyword.trim(),
      numbering: {
        mode: backendNumberingMode,
        startNo: effNumbering === 'custom' ? effStartNoNum : undefined,
        season: effSeason,
      },
      episodeOverrides,
      orderedMessageIds:
        orderChanged && items && items.length > 1
          ? orderedSeq.map((it) => it.messageId)
          : undefined,
      // BUG-965：批量双层排序（仅批量路径下发；单条/相册保持 orderedMessageIds 现状）。
      ...(ingestGroups && ingestGroups.length > 0
        ? { groupOrder, groupVideoOrder }
        : {}),
      // ★ BUG-1051/1064：逐行落位随提交一次下发；图片归属由宿主视频派生。
      landingRows,
      explicitNumbering: true,
    })
  }

  const doRename = async (id: number) => {
    const next = renameText.trim()
    if (!next) {
      setErr(zh ? '剧集标题不能为空' : 'Series title cannot be empty')
      return
    }
    setBusy(true)
    setErr(null)
    try {
      await patchSeries(id, { title: next })
      setSeries((prev) => (prev ?? []).map((s) => (s.id === id ? { ...s, title: next } : s)))
      setRenamingId(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      /* BUG-666 / dialog.md D1：遮罩只阻挡，不关闭。关闭入口 = 底部「取消」+ Esc。 */
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
        data-testid="tg-filter-cache-dialog"
      >
        {/* BUG-900：三段式结构 —— header 固定、body 唯一滚动、footer 恒定可达。
            旧结构里只有剧集列表可收缩，其余区块固定高度，内容一多就把底部按钮裁掉。 */}
        <div className="shrink-0" data-testid="tg-filter-cache-header">
        {/* 头部：标题 + 本批条数 + 来源频道 + 组号（BUG-595 四区之一） */}
        <h2 className="text-sm font-semibold text-fg-strong" data-testid="tg-filter-cache-title">
          {reingest ? t('tg.filterReingestTitle') : zh ? '缓存入库' : 'Cache & ingest'}
        </h2>
        {/* BUG-698：频道名 / 组号可能很长 ⇒ 单行截断 + title，不许撑破弹窗宽度。 */}
        <p
          className="mt-1 truncate text-[12px] leading-relaxed text-muted"
          data-testid="tg-filter-cache-meta"
          data-count={count}
          title={`${zh ? `本批 ${count} 条` : `${count} item(s)`}${
            channelTitle ? ` · ${channelTitle}` : ''
          }${groupId ? ` · 组 ${groupId}` : ''}`}
        >
          {zh ? `本批 ${count} 条` : `${count} item(s)`}
          {channelTitle ? ` · ${channelTitle}` : ''}
          {groupId ? ` · 组 ${groupId}` : ''}
        </p>

        {/* BUG-1310 副入口：紧挨数量/频道/组号摘要，受体就是这一批待入库内容。 */}
        {canProbe ? (
          <div className="mt-2 rounded-md border border-border-subtle/60 bg-surface/30 p-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="h-9 text-[12px]"
                disabled={probe.pending}
                onClick={() => void runProbe()}
                data-testid="tg-filter-cache-probe-button"
              >
                {probe.pending ? '…' : t('tg.probeAction')}
              </Button>
            </div>
            {probe.result || probe.error ? (
              <div className="mt-2 space-y-1" data-testid="tg-filter-cache-probe-result">
                <button
                  type="button"
                  data-testid="tg-filter-cache-probe-toggle"
                  data-expanded={cacheProbeExpanded ? '1' : '0'}
                  onClick={() => setCacheProbeExpanded((v) => !v)}
                  className="flex w-full items-center gap-2 rounded border border-border-subtle/50 bg-surface/30 px-2 py-1 text-left text-[12px] text-muted hover:ring-1 hover:ring-accent/50"
                >
                  <span>{t('tg.probeSummaryTexts', { n: probe.result?.watermark?.texts?.length ?? 0 })}</span>
                  {/* BUG-1362（用户 2026-12-14）：副入口同样只展示黑水印；
                      未入库条目不展示 OCR 解析出的水印原文。 */}
                  {probe.result?.watermark?.verdict === 2 ? (
                    <span
                      className="inline-flex items-center gap-1 text-danger"
                      data-testid="tg-filter-cache-watermark-mark"
                      data-color="black"
                    >
                      {t('tg.watermarkColor.black')}
                    </span>
                  ) : null}
                  <span className="ml-auto">
                    {cacheProbeExpanded ? t('tg.probeCollapse') : t('tg.probeExpand')}
                  </span>
                </button>
                {cacheProbeExpanded ? (
                  <>
                <p className="text-[12px] text-muted">
                  {probe.error
                    ? t('tg.probeUnknown', { reason: probe.error })
                    : probe.result?.format
                      ? [
                          probe.result.format.container,
                          probe.result.format.codec,
                          probe.result.format.audioCodec
                            ? `audio ${probe.result.format.audioCodec}`
                            : null,
                          probe.result.format.bitrate
                            ? `${Math.round(probe.result.format.bitrate / 1000)} kbps`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : t('tg.probeUnknown', {
                          reason: probe.result?.reason ?? 'unknown',
                        })}
                </p>
                <div className="flex gap-1">
                  {(() => {
                    const PCTS = [10, 30, 50, 70, 90]
                    const viewable = PCTS.map((pct, index) => ({ pct, f: probe.result?.frames?.[index] }))
                      .filter((v) => v.f?.status === 'ok' && !!v.f.dataUrl)
                    const viewItems: LightboxItem[] = viewable.map((v) => ({
                      src: String(v.f?.dataUrl),
                      alt: `${v.pct}%`,
                      itemId: v.pct,
                    }))
                    return PCTS.map((pct, index) => {
                      const f = probe.result?.frames?.[index]
                      const canSee = f?.status === 'ok' && !!f.dataUrl
                      const why = f?.reason?.trim() || t('tg.probeFrameMissing')
                      const at = viewable.findIndex((v) => v.pct === pct)
                      return (
                        <button
                          key={pct}
                          type="button"
                          data-testid="tg-filter-cache-probe-frame"
                          data-pct={pct}
                          data-status={f?.status ?? 'unknown'}
                          title={canSee ? t('tg.probeFrameZoom', { pct }) : why}
                          disabled={!canSee}
                          onClick={() => {
                            if (at >= 0) setFrameViewer({ items: viewItems, index: at })
                          }}
                          className={cn(
                            'flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle/60 bg-surface/40 text-[11px] text-muted',
                            canSee && 'cursor-zoom-in hover:ring-1 hover:ring-accent/60',
                          )}
                        >
                          {canSee ? (
                            <img src={String(f?.dataUrl)} alt={`${pct}%`} className="h-full w-full object-cover" />
                          ) : (
                            <span className="px-1 text-center leading-tight">
                              {t('tg.probeFrameMissing')}
                            </span>
                          )}
                        </button>
                      )
                    })
                  })()}
                </div>
                <p className="text-[12px] text-muted">{t('tg.probeFrames', { n: 5 })}</p>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 记忆行：上次归入『X』——二次入库不必重打（BUG-595 §方案 B） */}
        {memoryTitle ? (
          <p
            className="mt-1 truncate text-[12px] text-muted"
            data-testid="tg-filter-cache-memory"
            title={zh ? `上次归入『${memoryTitle}』` : `Last filed into “${memoryTitle}”`}
          >
            {zh ? `上次归入『${memoryTitle}』` : `Last filed into “${memoryTitle}”`}
          </p>
        ) : null}

        {/* 筛选 + 新建候选：同一个输入框（输入即过滤；不匹配任何已有 ⇒ 变新建） */}
        <Input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            /* ★ BUG-926：手写标题 = 新的拆分候选来源；旧勾选不再描述这个标题，一并清空。 */
            setSplitBase(e.target.value)
            setPickedSegments([])
            setSelectedId(null)
            setErr(null)
            setRuleKeywordDraft(null)
          }}
          placeholder={zh ? '筛选已有剧集，或输入新标题' : 'Filter series, or type a new title'}
          className="mt-3 h-8 text-xs"
          spellCheck={false}
          autoFocus
          data-testid="tg-filter-cache-name"
        />
        </div>

        {/* BUG-900：唯一滚动体，承载**全部可变内容**（关键词 chips / 列表 / 顺序 /
            内容类型 / 编号 / 目标 / 收集规则）。只有底部按钮组在它之外，
            内容再长也不会被裁切 —— header 里不留任何可变高度元素。 */}
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto" data-testid="tg-filter-cache-body">

        {/* ★ BUG-926：拆分 chips = **标题片段多选**（多选结果 = 标题，空格连接）。
            候选片段来自 `splitBase`（最后一次手写标题），点选只改结果标题，不缩小候选集。
            字号 12px（`ingest-dialog-standard.md` §3 第 7 行：11px 不合格）。 */}
        {segments.length > 1 || splitBase.includes('#') ? (
          <div
            className="mt-1 flex min-h-7 flex-wrap items-center gap-1.5"
            data-testid="tg-filter-cache-tokens"
            data-picked-count={pickedSegments.length}
            data-segment-count={segments.length}
          >
            <span className="shrink-0 text-xs text-muted">{zh ? '拆分' : 'Split'}</span>
            {segments.map((seg, i) => {
              const picked = pickedSegments.includes(seg)
              return (
                <button
                  key={`${i}-${seg}`}
                  type="button"
                  onClick={() => {
                    /* ★ BUG-926（用户原话「选中了2个，这时候标题应该是这2个A+B，带空格」）：
                       拆分是多选，选中集合**就是标题**（空格连接）；全取消回到打开时的标题。
                       `splitBase` 保持不变 —— 否则勾一个就把其它片段从候选里抹掉，多选不可能。 */
                    const next = picked
                      ? pickedSegments.filter((s) => s !== seg)
                      : [...pickedSegments, seg]
                    setPickedSegments(next)
                    if (next.length > 0) {
                      setQuery(next.join(' '))
                    } else {
                      setQuery(defaultName)
                      setSplitBase(defaultName)
                    }
                    setSelectedId(null)
                    setErr(null)
                    setRuleKeywordDraft(null)
                  }}
                  className={cn(
                    'h-6 rounded-full border px-2 text-xs transition-colors',
                    picked
                      ? 'border-accent bg-accent/10 text-accent'
                      : 'border-border-subtle bg-surface-2 text-fg-mid hover:bg-surface-2/70',
                  )}
                  data-testid="tg-filter-cache-token"
                  data-picked={picked ? 'true' : 'false'}
                  aria-pressed={picked}
                >
                  {seg}
                </button>
              )
            })}
            {pickedSegments.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setPickedSegments([])
                  setQuery(defaultName)
                  setSplitBase(defaultName)
                  setSelectedId(null)
                  setErr(null)
                  setRuleKeywordDraft(null)
                }}
                className="h-6 shrink-0 rounded-full px-2 text-xs text-muted transition-colors hover:bg-surface-2"
                data-testid="tg-filter-cache-token-clear"
              >
                {zh ? '清除' : 'Clear'}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* 选择：已有剧集单选列表（标题 + 集数 + 最近更新） */}
        <div className="mt-2 rounded-md border border-border-subtle/70">
          {series === null ? (
            <p className="px-3 py-4 text-center text-[12px] text-muted">
              {zh ? '加载已有剧集…' : 'Loading series…'}
            </p>
          ) : loadErr ? (
            <p className="px-3 py-4 text-center text-[12px] text-danger">{describeUiError(loadErr, t)}</p>
          ) : visible.length === 0 ? (
            /* BUG-926：列表为空只有两种解释 —— 标题没命中（改标题即可）或库里还没有内容。 */
            <p className="px-3 py-4 text-center text-[12px] text-muted" data-testid="tg-filter-cache-empty">
              {all.length === 0
                ? zh
                  ? '还没有剧集；输入标题即可新建'
                  : 'No series yet; type a title to create one'
                : zh
                  ? '没有匹配的剧集；改标题或点拆分片段即可新建'
                  : 'No matching series; edit the title or pick a segment to create one'}
            </p>
          ) : (
            visible.map((s) => {
              const active = chosen?.id === s.id
              return (
                <div
                  key={s.id}
                  className={cn(
                    'flex items-center gap-2 border-b border-border-subtle/40 px-2 py-1.5 last:border-b-0',
                    active && 'bg-surface-2/70',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(active ? null : s.id)
                      setErr(null)
                    }}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left"
                    data-testid="tg-filter-cache-series"
                    data-series-id={s.id}
                    data-selected={active ? 'true' : 'false'}
                  >
                    <span
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                        active ? 'border-accent bg-accent text-white' : 'border-border-subtle',
                      )}
                    >
                      {active ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] text-fg-mid">{s.title}</span>
                      <span className="block text-[11px] text-muted">
                        {zh ? `${s.episodeCount ?? 0} 集` : `${s.episodeCount ?? 0} ep`}
                        {' · '}
                        {fmtTime(s.updatedAt)}
                      </span>
                    </span>
                  </button>
                  {/* 重命名：只在选中行出现（改的是**剧集标题**，不是本批内容） */}
                  {active ? (
                    renamingId === s.id ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <Input
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          className="h-7 w-32 text-[12px]"
                          data-testid="tg-filter-cache-rename-input"
                          autoFocus
                        />
                        <Button
                          size="sm"
                          className="h-7 px-2 text-[12px]"
                          disabled={busy}
                          onClick={() => void doRename(s.id)}
                          data-testid="tg-filter-cache-rename-save"
                        >
                          {zh ? '保存' : 'Save'}
                        </Button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="shrink-0 rounded px-2 py-1 text-[12px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                        onClick={() => {
                          setRenamingId(s.id)
                          setRenameText(s.title)
                          setErr(null)
                        }}
                        data-testid="tg-filter-cache-rename"
                      >
                        {zh ? '重命名' : 'Rename'}
                      </button>
                    )
                  ) : null}
                </div>
              )
            })
          )}
        </div>

        {/* 内容类型（入库这一步的批级选择项，BUG-883）：独立于「编排」块，置于其前。 */}
        <div
          className="mt-2 rounded-md border border-border-subtle/70 px-2 py-1.5"
          data-testid="tg-filter-cache-content-type"
        >
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[11px] text-muted">{t('media.contentType.label')}</span>
            <NativeSelect
              value={contentType}
              onChange={(v) => setContentType(v as ContentType)}
              options={contentTypes
                .filter((x) => x.enabled || x.code === contentType)
                .map((x) => ({ value: x.code, label: contentTypeLabel(x.code, contentTypes) }))}
              ariaLabel={t('media.contentType.label')}
              testId="tg-filter-cache-content-type-select"
              className="min-w-0 flex-1"
              triggerClassName="h-7 border-border bg-surface-2"
            />
          </div>
        </div>

        {/* ★ BUG-965 批量编排块：仅批量入库（ingestGroups）渲染。两套箭头物理互斥 ——
            排序对象=组 时只有组级箭头，=组内视频 时只有组内箭头，杜绝 X2 视觉噪音。
            规格见 docs/standards/ingest-dialog-standard.md §5。 */}
        {ingestGroups && ingestGroups.length > 0 ? (
          <div className="mt-2 rounded-md border border-border-subtle/70" data-testid="tg-batch-order">
            <div className="flex items-center gap-2 px-2 pt-1.5">
              <span className="text-[11px] font-medium text-fg-mid">{zh ? '批量编排' : 'Batch order'}</span>
              <span className="ml-auto flex items-center gap-2 text-[11px]" data-scope={batchScope}>
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="radio"
                    name="batch-sort-scope"
                    checked={batchScope === 'group'}
                    onChange={() => setBatchScope('group')}
                    className="h-3.5 w-3.5"
                    data-testid="tg-batch-sort-scope-group"
                  />
                  {zh ? '组' : 'Group'}
                </label>
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="radio"
                    name="batch-sort-scope"
                    checked={batchScope === 'video'}
                    onChange={() => setBatchScope('video')}
                    className="h-3.5 w-3.5"
                    data-testid="tg-batch-sort-scope-video"
                  />
                  {zh ? '组内视频' : 'Videos in group'}
                </label>
              </span>
            </div>

            {batchScope === 'group' ? (
              /* ── 组级视图：组行 + 组内序只读预览 + 独立组级箭头 ── */
              <div className="mt-1 max-h-40 overflow-y-auto">
                {batchGroups.map((g, i) => {
                  const seq = groupVideoOrder[g.key] ?? g.videos.map((v) => v.messageId)
                  const preview = seq
                    .map((k) => {
                      // BUG-1332：读数取 landingRows 唯一真源（随组/组内排序重排），
                      // 不再用静态 v.ep（不随排序变的旧号）。
                      const ep = epOf.get(k)
                      return ep != null ? `EP${ep}` : 'EP?'
                    })
                    .join(' ')
                  return (
                    <div
                      key={g.key}
                      className="flex items-center gap-2 border-b border-border-subtle/30 px-2 py-1 last:border-b-0"
                      data-testid="tg-batch-group-row"
                      data-group-key={g.key}
                    >
                      <span className="w-5 shrink-0 text-center font-mono text-[11px] text-muted">{i + 1}</span>
                      <span className="min-w-0 max-w-[36%] truncate text-[12px] text-fg-mid" title={g.title}>{g.title}</span>
                      <span className="shrink-0 text-[11px] text-muted">{g.count}{zh ? '条' : ''}</span>
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg-mid"
                        data-testid="tg-batch-group-preview"
                        title={preview}
                      >
                        {zh ? '组内序' : 'Order'}: {preview}
                      </span>
                      <span className="flex shrink-0 gap-0.5">
                        <button
                          type="button"
                          onClick={() => moveGroup(i, -1)}
                          disabled={i === 0}
                          aria-label={zh ? '组上移' : 'Move group up'}
                          className="flex h-6 w-6 items-center justify-center rounded p-0.5 text-muted hover:bg-surface-2 hover:text-fg-strong disabled:opacity-30"
                          data-testid={`tg-batch-group-move-up-${g.key}`}
                        >
                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveGroup(i, 1)}
                          disabled={i === batchGroups.length - 1}
                          aria-label={zh ? '组下移' : 'Move group down'}
                          className="flex h-6 w-6 items-center justify-center rounded p-0.5 text-muted hover:bg-surface-2 hover:text-fg-strong disabled:opacity-30"
                          data-testid={`tg-batch-group-move-down-${g.key}`}
                        >
                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </span>
                    </div>
                  )
                })}
              </div>
            ) : (
              /* ── 组内视频视图：目标组选择 + 组内视频行 + 独立组内箭头 ── */
              <div className="mt-1">
                <div className="flex items-center gap-2 px-2 py-1">
                  <span className="shrink-0 text-[11px] text-muted">{zh ? '目标组' : 'Group'}</span>
                  <select
                    value={batchVideoGroup}
                    onChange={(e) => setBatchVideoGroup(e.target.value)}
                    className="h-8 min-w-0 flex-1 rounded border border-border-subtle bg-surface px-2 text-[12px]"
                    data-testid="tg-batch-video-group-select"
                  >
                    {batchGroups.map((g) => (
                      <option key={g.key} value={g.key}>{g.title}（{g.count}{zh ? '条' : ''}）</option>
                    ))}
                  </select>
                </div>
                <div className="max-h-40 overflow-y-auto">
                  {activeVideoSeq.map((mid, i) => {
                    const v = activeBatchGroup?.videos.find((x) => x.messageId === mid)
                    return (
                      <div
                        key={mid}
                        className="flex items-center gap-2 border-b border-border-subtle/30 px-2 py-1 last:border-b-0"
                        data-testid="tg-batch-video-row"
                        data-message-id={mid}
                      >
                        <span className="w-5 shrink-0 text-center font-mono text-[11px] text-muted">{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-[12px] text-fg-mid" title={v?.title}>
                          {/* BUG-1332：同上，组内 EP 也读 landingRows 唯一真源 */}
                          {epOf.get(mid) != null ? `EP${epOf.get(mid)} ` : ''}{v?.title ?? `#${mid}`}
                        </span>
                        <span className="flex shrink-0 gap-0.5">
                          <button
                            type="button"
                            onClick={() => moveGroupVideo(batchVideoGroup, i, -1)}
                            disabled={i === 0}
                            aria-label={zh ? '组内上移' : 'Move video up'}
                            className="flex h-6 w-6 items-center justify-center rounded p-0.5 text-muted hover:bg-surface-2 hover:text-fg-strong disabled:opacity-30"
                            data-testid="tg-batch-video-move-up"
                            data-message-id={mid}
                          >
                            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveGroupVideo(batchVideoGroup, i, 1)}
                            disabled={i === activeVideoSeq.length - 1}
                            aria-label={zh ? '组内下移' : 'Move video down'}
                            className="flex h-6 w-6 items-center justify-center rounded p-0.5 text-muted hover:bg-surface-2 hover:text-fg-strong disabled:opacity-30"
                            data-testid="tg-batch-video-move-down"
                            data-message-id={mid}
                          >
                            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        ) : null}

        {/* BUG-1064：图片归属 = 宿主视频落位，弹窗不再提供独立图片目标选择器。 */}

        {/* ★ BUG-766 顺序区 + BUG-766 编号区 合并为「入库编排」单功能块（用户 2026-11-10
            末轮：顺序区与编号区本就是同一件事——这批怎么落进剧集；合并去掉两块之间的
            「内容类型」夹心，图片说明只在顺序表头出现一次。功能核心不变：季三选 / 编号方式
            三选 / 顺序可调 / 落位预测 全部保留。图片不进顺序列表（用户同轮裁定）。 */}
        <div
          className="mt-2 rounded-md border border-border-subtle/70"
          data-testid="tg-filter-cache-order"
        >
          {order.length > 0 ? (
            <>
            {/*
              BUG-913（用户 2026-11-11）：「内容只有标题 + 内容 + 带圈 ? 说明。不存在
              第三种形式。」原先这里有两段常驻说明句（`将编号 6 条视频（季 1 · EP1–EP6）`
              / `顺序（6 条 · 传入顺序 = 集号顺序，可调）`）—— 既不是标题、也不是内容、
              也不是 ? 说明，属绝对性违规。
              现在收成合规三件套：区块标题「顺序」+ 带圈 ?（点击展开浮层，见 BUG-928）+ 一行
              「落位」标题与值（动态值必与静态标题成对，`value-slot-standard.md`）。
            */}
            <div className="flex items-center gap-1 px-2 pt-1.5">
              <span className="text-[11px] font-medium text-fg-mid">
                {zh ? '顺序' : 'Order'}
              </span>
              <HelpDot
                text={
                  photos.length > 0
                    ? zh
                      ? `共 ${order.length} 条视频可调，传入顺序即集号顺序；${photos.length} 张图片自动跟随对应视频挂图，不占集号、不参与排序。`
                      : `${order.length} video(s) adjustable; order = episode numbers. ${photos.length} photo(s) follow their video and never take an episode number.`
                    : zh
                      ? `共 ${order.length} 条，传入顺序即集号顺序，可用右侧箭头调整。`
                      : `${order.length} item(s); order = episode numbers, adjustable with the arrows.`
                }
                testId="tg-filter-cache-order-help"
              />
              <span
                className="ml-auto flex items-baseline gap-1 text-[11px]"
                data-testid="tg-filter-cache-forecast"
              >
                <span className="text-muted">{zh ? '落位' : 'Landing'}</span>
                <span className="font-mono text-fg-mid">
                  {/* BUG-1052：与卡片徽标 / 最终入库同一真源（previewEps），不再另算 epMaxInSeason+1。 */}
                  {zh ? `季 ${effSeason} · ${epText}` : `S${effSeason} · ${epText}`}
                </span>
              </span>
            </div>
            <div className="border-b border-border-subtle/40" />
            <div className="max-h-40 overflow-y-auto">
              {videoRows.map((r, i) => {
                const it = feedById.get(r.messageId)
                const title =
                  (it?.caption ?? '').split('\n')[0].trim() ||
                  it?.filePath?.split(/[\\/]/).pop() ||
                  `#${r.messageId}`
                // ★ BUG-1051：落位号读 landingRows 单一真源（含同号切分 episodePart）。
                const landNo = r.episodeNo
                const part = r.episodePart > 0 ? `-${r.episodePart}` : ''
                const isBad = anomalies.has(r.messageId)
                const isEditing = editingRow === r.messageId
                return (
                  <div
                    key={r.messageId}
                    className="flex items-center gap-2 border-b border-border-subtle/30 px-2 py-1 last:border-b-0"
                    data-testid="tg-filter-cache-order-row"
                    data-message-id={r.messageId}
                    data-anomaly={isBad ? '1' : undefined}
                  >
                    <span className="w-5 shrink-0 text-center font-mono text-[11px] text-muted">
                      {i + 1}
                    </span>
                    {it ? (
                      <TgThumb
                        channelId={it.chatId}
                        messageId={it.messageId}
                        type={it.type}
                        size="row"
                        alt={title}
                      />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-[12px] text-fg-mid" title={title}>
                      {title}
                    </span>
                    {isBad ? (
                      <span
                        className="shrink-0 text-[11px] font-semibold text-danger"
                        data-testid={`tg-filter-cache-order-anomaly-${r.messageId}`}
                      >
                        {zh ? '需修正' : 'Fix'}
                      </span>
                    ) : null}
                    {isEditing ? (
                      /* BUG-927：集号行内编辑与旁边的 `EP n` 徽标同尺寸 ⇒ 走 Input 的 inline 变体。 */
                      <Input
                        type="text"
                        inputMode="numeric"
                        value={String(landNo)}
                        onChange={(e) => {
                          const v = parseInt(e.target.value.replace(/[^\d]/g, ''), 10)
                          editRowEpisode(r.messageId, Number.isFinite(v) && v >= 1 ? v : landNo)
                        }}
                        onBlur={() => setEditingRow(null)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === 'Escape') setEditingRow(null)
                        }}
                        autoFocus
                        variant="inline"
                        className="w-12 border-accent/60 text-center"
                        data-testid={`tg-filter-cache-order-ep-input-${r.messageId}`}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setEditingRow(r.messageId)}
                        className={cn(
                          'inline-flex items-center',
                          INLINE_CONTROL_GEOMETRY,
                          isBad
                            ? 'shrink-0 border-danger/60 bg-danger/10 font-semibold text-danger'
                            : 'shrink-0 border-accent/40 bg-accent/10 font-semibold text-accent',
                        )}
                        title={zh ? '点击编辑集号' : 'Click to edit episode number'}
                        data-testid={`tg-filter-cache-order-ep-${r.messageId}`}
                      >
                        EP{landNo}{part}
                      </button>
                    )}
                    <span className="flex shrink-0 flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => moveVideo(r.messageId, -1)}
                        disabled={i === 0}
                        aria-label={zh ? '上移' : 'Move up'}
                        className="flex h-7 w-7 items-center justify-center rounded p-1 text-xs leading-none text-muted hover:bg-surface-2 hover:text-fg-strong disabled:opacity-30"
                      >
                        <ArrowUp className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveVideo(r.messageId, 1)}
                        disabled={i === videoRows.length - 1}
                        aria-label={zh ? '下移' : 'Move down'}
                        className="flex h-7 w-7 items-center justify-center rounded p-1 text-xs leading-none text-muted hover:bg-surface-2 hover:text-fg-strong disabled:opacity-30"
                      >
                        <ArrowDown className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
          </>
        ) : null}

        {/* ★ BUG-766 编号区：季（与集同级的 追加/最新/自定义）+ 集编号方式三选。
            季排在集之前（用户 2026-11-10：「顺序应该在集之前」）；季号自动推导 effSeason，
            不再靠手填孤立输入框（用户同条：「季最好能自动化一些」「自定义弹出方式看上去很奇怪」）。
            落位撞上已有集号 ⇒ 并入主源/次源（不存在覆盖）。编号控件常驻（不随顺序区
            有无视频而消失），现已并入上方「入库编排」单块内。 */}
        <div
          data-testid="tg-filter-cache-numbering"
          className="px-2 pb-1.5"
        >
          {/* BUG-775 落位预测已并入「顺序」区（见下方 tg-filter-cache-order 内的
              tg-filter-cache-forecast），不再在编号区单独成段，避免与顺序表头重复描述
              图片挂图。图片说明统一由顺序表头给出。 */}

          {/* ★ BUG-915 / 标准 D2：**季一行、集一行**，两行各自独立、互不嵌套；
              下方展开的手动覆盖区是第三块，不计入这两行。
              季号真源 = 已有季号集合最大值（D4），不是 `seasonCount` 计数。 */}
          <div
            className="mt-1 flex h-7 items-center gap-x-3 text-[12px]"
            data-testid="tg-filter-cache-season-row"
            data-season={effSeason}
            data-season-source={seasonMode}
          >
            <span className="w-12 shrink-0 text-[11px] font-medium text-fg-mid">
              {zh ? '季' : 'Season'}
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {/* BUG-915：模式 radio 用 `-season-mode-*`，与手填框 `-season-custom` 分开 ——
                  两者同名会让探针/用户脚本把 radio 当成季号输入框。 */}
              {(
                [
                  ['latest', zh ? '当前最末季' : 'Latest', zh ? '归入已存在的最末一季（追加到当前季）' : 'File into the latest existing season (append to current)'],
                  ['append', zh ? '新建下一季' : 'Next', zh ? '在该剧已有最大季号之后新建一季' : 'Create a season after the highest existing season'],
                  ['custom', zh ? '自定义' : 'Custom', zh ? '手动指定季号' : 'Specify the season number'],
                ] as const
              ).map(([mode, label, hint]) => (
                <label key={mode} className="flex cursor-pointer items-center gap-1" title={hint}>
                  <input
                    type="radio"
                    name="tg-ingest-season"
                    className="h-3.5 w-3.5"
                    checked={seasonMode === mode}
                    onChange={() => setSeasonMode(mode)}
                    data-testid={`tg-filter-cache-season-mode-${mode}`}
                  />
                  <span className={seasonMode === mode ? 'text-fg-strong' : 'text-muted'}>
                    {label}
                  </span>
                </label>
              ))}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {seasonMode === 'custom' ? (
                <Input
                  value={seasonNo}
                  onChange={(e) => setSeasonNo(e.target.value.replace(/[^\d]/g, ''))}
                  inputMode="numeric"
                  /* ★ BUG-927：小尺寸走模板 `inline` 变体（22px/11px 等宽，与 EP 徽标同盒模型）。
                     禁止再传 h-* / text-*（模板会静默剥离，写了也不生效 —— 这就是本缺陷反复的原因）。 */
                  variant="inline"
                  className="w-10 text-center"
                  data-testid="tg-filter-cache-season-custom"
                />
              ) : null}
              <span
                className="flex items-baseline gap-1 text-[11px]"
                data-testid="tg-filter-cache-season-target"
              >
                <span className="text-muted">{zh ? '季号' : 'Season'}</span>
                <span className="font-mono text-fg-mid">{effSeason}</span>
              </span>
              <HelpDot
                text={
                  chosenId == null
                    ? zh
                      ? '未选剧集：这是全新剧集，落在季 1。'
                      : 'No series selected: this is a new series, filed into season 1.'
                    : seasonRowsErr
                      ? zh
                        ? `取不到该剧集的季号集合（${seasonRowsErr}），季号按 1 兜底。`
                        : `Could not read the season set (${seasonRowsErr}); falling back to season 1.`
                      : seasonRows == null
                        ? zh
                          ? '正在读取该剧集的季号集合…'
                          : 'Reading the season set…'
                        : zh
                          ? `已有季号 ${seasonNos.join(' / ') || '无'}；「当前最末季」= 最大季号 ${maxSeasonNo ?? 1}，「新建下一季」= 最大季号 + 1。季号是集合的最大值，不是季的个数。`
                          : `Existing seasons ${seasonNos.join(' / ') || 'none'}; Latest = highest season ${maxSeasonNo ?? 1}, Next = highest + 1. The season number is the maximum of the set, not the count.`
                }
                testId="tg-filter-cache-season-help"
              />
            </span>
          </div>

          {/* ★ BUG-915 / 标准 D3：集行 = 标签 + **自动推断结果** + 手动覆盖入口。
              推断信号：标题/文件名集号 → 传入顺序 → 目标季已有集号；手动三选是覆盖层。 */}
          <div
            className="mt-1 flex h-7 items-center gap-x-3 text-[12px]"
            data-testid="tg-filter-cache-episode-row"
            data-ep-start={epStart}
            data-ep-end={epEnd}
            data-inferred={inferredNumbering}
            data-expanded={numberingExpanded ? 'true' : 'false'}
          >
            <span className="w-12 shrink-0 text-[11px] font-medium text-fg-mid">
              {zh ? '集' : 'Ep'}
            </span>
            <span
              className="flex items-baseline gap-1 text-[11px]"
              data-testid="tg-filter-cache-episode-target"
            >
              <span className="text-muted">{zh ? '落位' : 'Range'}</span>
              <span className="font-mono text-fg-mid">{epText}</span>
            </span>
            <HelpDot
              text={
                zh
                  ? `最终入库集号 = 上方「顺序」区每条的 EP 徽标（与本读数 ${epText} 同源）：${effNumbering === 'auto' ? `自动计算选中「${autoRule === 'byTitle' ? '按标题集号' : autoRule === 'append' ? '追加' : autoRule === 'fromStart' ? '从 1 起' : '需确认'}」，整批只用这一条规则` : effNumbering === 'byTitle' && hasHints ? `按标题绝对集号入库（EP${minHint}–EP${maxHint}），撞已有集则并入备用源` : effNumbering === 'append' ? epMaxInSeason > 0 ? `从该季第 ${epMaxInSeason} 集之后续排，标题集号只决定相对顺序` : '目标季为空，按标题提示起点排' : '按顺序从起始号递推，标题集号只决定相对顺序'}；图片不占集号。`
                  : `Final stored episode = the EP badge on each row above (same source as this readout ${epText}): ${effNumbering === 'auto' ? `Auto resolved to "${autoRule}"; the whole batch uses only that rule` : effNumbering === 'byTitle' && hasHints ? `titles are absolute episode numbers (EP${minHint}–EP${maxHint}); collisions merge as alternate sources` : effNumbering === 'append' ? epMaxInSeason > 0 ? `continue after episode ${epMaxInSeason} of this season; title numbers only set relative order` : 'target season is empty, start from the title hint' : 'sequential from the start number; title numbers only set relative order'}; photos take no number.`
              }
              testId="tg-filter-cache-episode-help"
            />
            <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px]">
              <span className="text-muted" data-testid="tg-filter-cache-episode-mode">
                {/* BUG-1066：标签必须读实际编号模式，不能因「有标题集号」就谎称按标题。 */}
                {effNumbering === 'auto'
                  ? zh
                    ? `自动计算·${autoRule === 'byTitle' ? '按标题集号' : autoRule === 'append' ? '追加' : autoRule === 'fromStart' ? '从 1 起' : '需确认'}`
                    : `Auto · ${autoRule === 'byTitle' ? 'By title number' : autoRule === 'append' ? 'Append' : autoRule === 'fromStart' ? 'From 1' : 'Confirm'}`
                  : effNumbering === 'append'
                    ? zh
                      ? '追加'
                      : 'Append'
                    : effNumbering === 'byTitle'
                      ? zh
                        ? '按标题集号'
                        : 'By title number'
                      : effNumbering === 'custom'
                        ? zh
                          ? '自定义起始号'
                          : 'Custom start'
                        : zh
                          ? '从 1 起'
                          : 'From 1'}
                {/* BUG-1219：标签必须写真源——用户已改选后不再谎称「自动推断」。
                    未改选时显示「推荐」，与上方四选一的生效值保持同一措辞。 */}
                <span className="text-muted">
                  {' '}
                  {modeTouched
                    ? zh ? '（已选）' : '(selected)'
                    : zh ? '（推荐）' : '(recommended)'}
                </span>
              </span>
              {/* BUG-1219：状态必须给下一步。旧「需确认」只有四个字，
                  用户不知道是点按钮还是改选项；现在明确：推荐值已预填，
                  直接提交采用，或改选上方任一方式。 */}
              {numberingExpanded ? (
                !numberingAmbiguous ? (
                  <button
                    type="button"
                    onClick={() => setShowNumberingOverride(false)}
                    className="text-accent hover:underline"
                    data-testid="tg-filter-cache-num-collapse"
                  >
                    {zh ? '收起 ▴' : 'Collapse ▴'}
                  </button>
                ) : (
                  <span
                    className="text-amber-600 dark:text-amber-400"
                    title={zh ? '推荐值已预填：直接点「归入/入库」采用，或改选上方编号方式' : 'Recommended value is preselected: submit to accept, or pick another mode above'}
                  >
                    {zh ? '需确认：可直接提交或改选' : 'Confirm: submit to accept or change'}
                  </span>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setNumberingMode(inferredNumbering)
                    setModeTouched(false)
                    setShowNumberingOverride(true)
                  }}
                  className="text-accent hover:underline"
                  data-testid="tg-filter-cache-num-advanced"
                >
                  {zh ? '自定义 ▾' : 'Customize ▾'}
                </button>
              )}
            </span>
          </div>

          {numberingExpanded ? (
            <div data-testid="tg-filter-cache-num-advanced-block">
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                {(
                  [
                    ['auto', zh ? '自动计算' : 'Auto', zh ? `按内容优先级推断，当前：${autoRule === 'byTitle' ? '按标题集号' : autoRule === 'append' ? '追加' : autoRule === 'fromStart' ? '从 1 起' : '需手动确认'}` : `Priority rule from content; current: ${autoRule}`],
                    ['append', zh ? '追加' : 'Append', zh ? '接在该季最新一集之后；标题集号只用于排序' : 'Continue after the latest episode; title numbers set order only'],
                    ['byTitle', zh ? '按标题集号' : 'By title number', zh ? '标题集号即绝对落位；撞已有集则并入备用源' : 'Title numbers are absolute; collisions merge as alternate sources'],
                    ['fromStart', zh ? '从 1 起' : 'From 1', zh ? '新一季 / 重发补源，从第 1 集开始' : 'New season / re-release, starting at EP1'],
                    ['custom', zh ? '自定义起始号' : 'Custom start', zh ? '补缺号、跨包拼接' : 'Fill gaps / join packages'],
                  ] as const
                ).map(([mode, label, hint]) => (
                  <label key={mode} className="flex cursor-pointer items-center gap-1" title={hint}>
                    <input
                      type="radio"
                      name="tg-ingest-numbering"
                      className="h-3.5 w-3.5"
                      checked={numberingMode === mode}
                      onChange={() => {
                        setNumberingMode(mode)
                        setModeTouched(true)
                      }}
                      data-testid={`tg-filter-cache-num-${mode}`}
                    />
                    <span className={numberingMode === mode ? 'text-fg-strong' : 'text-muted'}>
                      {label}
                    </span>
                  </label>
                ))}
              </div>
              {numberingMode === 'custom' ? (
                <label className="mt-1.5 flex items-center gap-2 text-[12px]">
                  <span className="text-muted">{zh ? '起始集号' : 'Start at episode'}</span>
                  <Input
                    value={startNo}
                    onChange={(e) => setStartNo(e.target.value.replace(/[^\d]/g, ''))}
                    inputMode="numeric"
                    /* ★ 与「季号」自定义框同源（BUG-927/955 模板出口）：小尺寸走 `inline`
                       变体（h-[19px]/11px 等宽）。漏写则回落默认 `sm`（32px/14px），在 11–12px
                       紧凑行里明显过高 —— 用户 2026-11-14 指出的「起始集号输入框脱离」。 */
                    variant="inline"
                    className="w-12 text-center"
                    data-testid="tg-filter-cache-num-start"
                  />
                </label>
              ) : null}
              {effectiveNumbering === 'append' && chosen != null ? (
                <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                  {hasHints
                    ? zh
                      ? `本批标题带集号（EP${minHint}–EP${maxHint}）${effNumbering === 'auto' ? '；自动计算按优先级判定为「追加」' : '只用于识别相对顺序'}，将落 ${epText}${epMaxInSeason > 0 ? `，接在季 ${effSeason} 第 ${epMaxInSeason} 集之后` : '（目标季为空，按标题起点排）'}。要按标题原集号入库请改选「按标题集号」（撞已有集则并入备用源）。`
                      : `Titles carry episode numbers (EP${minHint}–EP${maxHint}); ${effNumbering === 'auto' ? 'Auto resolved to "Append"' : 'they set relative order only'} and the batch stores ${epText}${epMaxInSeason > 0 ? ` after episode ${epMaxInSeason} of season ${effSeason}` : ' from the first title hint (target season is empty)'}. Choose "By title number" to store the absolute hints (collisions merge as alternate sources).`
                    : zh
                      ? `⚠ 标题无集号，将接在季 ${effSeason} 第 ${epMaxInSeason} 集之后（EP${epMaxInSeason +1} 起）；跨批次会持续累加。`
                      : `⚠ No episode numbers in titles; will append after episode ${epMaxInSeason} of season ${effSeason} (from EP${epMaxInSeason + 1}, accumulates across batches).`}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        </div>

        {err ? (
          <p className="mt-2 text-[12px] text-danger" data-testid="tg-filter-cache-error">
            {describeUiError(err, t)}
          </p>
        ) : null}

        {/* BUG-698（用户 2026-11-02 第 6 条）：**主按钮文案不得来自标题**。
            用户原话「一个按钮内容来自标题超长了(违反不超过 6 字规则)」。
            旧实现把目标名拼进按钮（「归入『某某某某某某…』」）：名字多长按钮就多长，
            长标题直接把对话框撑破（同一条报障里的「样式破坏 / 内容完全溢出」）。
            现在按钮只写**动作**（2 字），目标是**数据** —— 放在按钮上方一行，
            `truncate` + `title` 看全文，长度不再参与布局。 */}
        {chosen || trimmed ? (
          // BUG-913：`将归入/新建『X』` 是第三种形式；改为「目标 + 动作/值」成对结构。
          <p
            className="mt-3 flex items-baseline gap-1 truncate text-[12px]"
            data-testid="tg-filter-cache-target"
            title={chosen?.title ?? trimmed}
          >
            <span className="shrink-0 text-muted">{zh ? '剧集' : 'Series'}</span>
            <span className="shrink-0 text-muted">
              {chosen ? (zh ? '归入' : 'into') : zh ? '新建' : 'create'}
            </span>
            <span className="truncate text-fg-mid">{chosen?.title ?? trimmed}</span>
          </p>
        ) : null}

        {/* 缓存入库升级：可选项「添加到收集规则」（默认勾选，延续标题即筛选）。
            取消 ⇒ 只入库、不写入 TG 监控筛选规则。重归不改监控关系，整块隐藏。 */}
        {!reingest ? (
        <>
        <label className="mt-2 flex items-center gap-2 text-[12px]" data-testid="tg-filter-cache-add-rule-row">
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={addToRule}
            onChange={(e) => setAddToRule(e.target.checked)}
            data-testid="tg-filter-cache-add-rule"
          />
          <span className="text-fg-mid">{t('tg.addToCollectionRule')}</span>
        </label>

        {/* 用户 2026-11-10 校准（二轮）：收集规则就一条；关键词可能只是标题里**部分**
            文字（部分符合）—— 默认取标题（单段）/ 空（多段），可点选拆分词、
            也可直接改写；清空 = 不建规则（整句噪音当关键词永远匹配不到下一集）。 */}
        {addToRule ? (
          <div className="mt-1" data-testid="tg-filter-cache-rule-keywords">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate text-[12px] text-muted" title={zh ? '收集规则关键词' : 'Collection rule keyword'}>
                {zh ? '收集规则关键词' : 'Rule keyword'}
                {ruleKeyword ? (
                  <span className="ml-1 text-fg-mid" data-testid="tg-filter-cache-rule-keyword-display">
                    ：{ruleKeyword}
                  </span>
                ) : (
                  <span className="ml-1" data-testid="tg-filter-cache-rule-keyword-display">
                    {zh ? '（空 = 不建规则）' : '(empty = no rule)'}
                  </span>
                )}
              </span>
              {!editingRule ? (
                <button
                  type="button"
                  onClick={() => {
                    setRuleKeywordDraft(ruleKeyword)
                    setEditingRule(true)
                  }}
                  className="shrink-0 rounded px-2 py-0.5 text-[12px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                  data-testid="tg-filter-cache-rule-edit"
                >
                  {zh ? '编辑' : 'Edit'}
                </button>
              ) : null}
            </div>
            {editingRule ? (
              <div className="mt-1.5">
                <Input
                  value={ruleKeywordDraft ?? ruleKeyword}
                  onChange={(e) => setRuleKeywordDraft(e.target.value)}
                  className="h-7 w-full text-[12px]"
                  spellCheck={false}
                  autoFocus
                  data-testid="tg-filter-cache-rule-keyword-input"
                />
                {finalSegments.length > 1 ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {finalSegments.map((seg, i) => (
                      <button
                        key={`${i}-${seg}`}
                        type="button"
                        onClick={() => setRuleKeywordDraft(seg)}
                        className="rounded-full border border-border-subtle bg-surface-2 px-2 py-0.5 text-xs text-fg-mid hover:bg-surface-2/70"
                        data-testid="tg-filter-cache-rule-keyword"
                      >
                        {seg}
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="mt-1.5 flex items-center gap-2">
                  <Button
                    size="sm"
                    className="h-7 px-2 text-[12px]"
                    onClick={() => setEditingRule(false)}
                    data-testid="tg-filter-cache-rule-done"
                  >
                    {zh ? '完成' : 'Done'}
                  </Button>
                  <button
                    type="button"
                    onClick={() => {
                      setRuleKeywordDraft('')
                      setEditingRule(false)
                    }}
                    className="rounded px-2 py-0.5 text-[12px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                    data-testid="tg-filter-cache-rule-clear"
                  >
                    {zh ? '清空（不建规则）' : 'Clear (no rule)'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        </>
        ) : null}
        </div>

        {/* BUG-900：操作区独立于滚动体，shrink-0 保证内容再长也恒定可达。 */}
        <div
          className="mt-3 flex shrink-0 items-center justify-end gap-2"
          data-testid="tg-filter-cache-footer"
        >
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-3 text-[12px]"
            onClick={props.onCancel}
            data-testid="tg-filter-cache-cancel"
          >
            {t('tg.cancel')}
          </Button>
          <Button
            size="sm"
            className="h-7 px-3 text-[12px]"
            disabled={busy || (chosen != null && seasonRows == null && !seasonRowsErr)}
            title={chosen != null && seasonRows == null && !seasonRowsErr
              ? (zh ? '正在读取目标季的集号' : 'Reading target season episodes')
              : undefined}
            onClick={submit}
            data-testid="tg-filter-cache-submit"
          >
            {reingest
              ? t('tg.filterReingest')
              : chosen ? (zh ? '归入' : 'File in') : zh ? '入库' : 'Ingest'}
          </Button>
        </div>
      </div>

      {/* BUG-1341 副入口：预检帧按原尺寸查看；与主入口同一灯箱，零第二套实现。 */}
      {frameViewer ? (
        <Lightbox
          items={frameViewer.items}
          index={frameViewer.index}
          isPhotoOnly
          onIndexChange={(i) => setFrameViewer((v) => (v ? { ...v, index: i } : v))}
          onClose={() => setFrameViewer(null)}
        />
      ) : null}
    </div>
  )
}

/*
 * ★ BUG-490：`PLAYBACK_SPEEDS` + `PlaybackSpeed`（悬浮在视频容器右上角的倍速菜单）
 * **已删除**。
 *
 * 它是内联旧播放器的一部分：一套自绘倍速控件只为 TG 内联 `<video>` 服务，而
 * `media/VideoPlayer` 有自己的一套（8 档 0.5–4x，走服务端 FRC 转码，带位置保持）。
 * 同一个「调倍速」在两处各有一份实现，档位还不一样（旧 6 档 / 新 8 档）——
 * 这正是用户说的「新旧两种实现都出现」。
 * 内联播放器拆除后，倍速只有 `VideoPlayer` 一处实现，本组件不再需要任何播放控件。
 */


/**
 * 相册气泡（v0.4.2）：相邻同 grouped_id 的消息聚合为单个气泡。
 * 组内 2 列缩略图网格 + 「相册 · N 项」角标；点击任一格从该格进入组内浏览
 * （lightbox 左右切换）。整组一键缓存，进行中显示「缓存中 n/N」。
 *
 * memo + 自定义比较：`progress` 对象每次进度重建都是新引用，但多数相册的
 * done/total 并没变——按**值**比较，只有真正在推进的那一组才重渲染。
 * 回调为 useEvent 恒定引用，不参与比较。
 */
/**
 * §0/§2 第五次裁定：频道流相册卡片**不再有自己的渲染**。
 * 废除 w-40 大封面 / 数字角标 / 「点击展开」底条 / 宫格方片 / ▶⬇ 覆盖层 /
 * caption 全文直出 / 底部自定义操作行；折叠行与展开详情全部走唯一模板，
 * 相册成员逐条渲染同款 TgCardRow（保留 album-grid / tg-album-tile-N 锚点）。
 */
const AlbumBubble = memo(function AlbumBubble(props: {
  items: FeedItem[]
  cacheTargets: number
  cachedTargets: number
  progress?: AlbumProgress
  highlighted?: boolean
  expanded?: boolean
  onToggleExpand?: () => void
  /* 下列回调保留宿主契约，但按 §4 卡片内不再渲染下载/取消/播放按钮。 */
  onDownload?: (items: FeedItem[]) => void
  onCacheIngest?: (items: FeedItem[]) => void
  onCancel?: (items: FeedItem[]) => void
  onPreview?: (index: number, items: FeedItem[]) => void
  onTagClick?: (tag: string) => void
  /** §5 跳转唯一出口：切频道 + 定位该消息。必填。 */
  onOpenLink: (chatId: number, messageId: number) => void
  /** BUG-1267：相册单元的修正归属必填，整组绑定同一个 TG ref/组。 */
  onLinkReingest: (items: FeedItem[], channelTitle?: string) => void
}) {
  const {
    items, cacheTargets, cachedTargets, progress, highlighted = false,
    expanded = false, onToggleExpand, onCacheIngest, onOpenLink, onLinkReingest, onTagClick, onPreview,
  } = props
  const { t, language } = useTranslation()
  const zh = language !== 'en-US'
  /* ★ 2026-11-24 裁定 M1：删除成员二级展开（memberOpen）。图片没有"二级"——
     展开到成员网格即止，点成员缩略图直接看图。 */
  const collapsible = items.length > 1 && !!onToggleExpand
  /** BUG-305：定位高亮强制展开，否则「回到这条内容」会把目标藏在折叠态里。 */
  const open = expanded || highlighted || !collapsible
  const view = feedAlbumToCardView(items)
  const allDone = cacheTargets > 0 && cachedTargets >= cacheTargets
  const statusNode = allDone ? (
    <span className="text-success" data-testid="album-done">{t('tg.downloaded')}</span>
  ) : progress ? (
    progress.queued ? (
      <span data-testid="album-queued" className="text-muted">{t('tg.queued')}</span>
    ) : (
      <span data-testid="album-progress" className="text-muted">
        {t('tg.cachingProgress', { n: progress.done, total: progress.total })}
        {progress.itemBytesTotal
          ? ` · ${fmtSize(progress.itemBytes ?? 0)}/${fmtSize(progress.itemBytesTotal)}`
          : ''}
      </span>
    )
  ) : cachedTargets > 0 ? (
    <span className="text-muted">
      {t('tg.albumPartial', { n: cachedTargets, total: cacheTargets })}
    </span>
  ) : null
  /* ★ 2026-11-24 裁定 M3，2026-12-05 BUG-1280 NG 排他化：入库/修正归属按登记态二选一。
     全部成员已登记 ⇒ 只留状态痕迹（修正归属走尾槽）；未登记 ⇒ 只有整组入库。
     判据用 registered（后端 feed 同源带出），禁止用 downloaded 冒充。 */
  const albumRegistered = items.length > 0 && items.every((it) => it.registered === true)
  const albumIngestPrimary = albumRegistered ? (
    <span className="shrink-0 text-[12px] text-success" data-testid="album-ingested-mark">
      {t('tg.downloaded')}
    </span>
  ) : !albumRegistered && onCacheIngest ? (
    <TgCardActionButton
      action="ingest"
      label={zh ? '整组入库' : 'Ingest group'}
      testId="album-cache-ingest"
      onClick={() => onCacheIngest(items)}
    />
  ) : null
  const albumMediaActivate = onPreview
    ? (index: number) => () => onPreview(index, items)
    : undefined
  return (
    <div
      className="flex flex-col"
      data-tg-highlight={highlighted ? 'true' : undefined}
      data-message-keys={items.map((it) => it.key).join(' ')}
    >
      <TgCardRow
        view={view}
        open={open}
        onToggle={onToggleExpand ?? (() => {})}
        tone="primary"
        albumN={items.length}
        status={statusNode}
        lead={<span className={TG_CARD_SPEC.leadPlaceholderClass} aria-hidden="true" />}
        primaryAction={albumIngestPrimary}
        expandTestId="album-cover"
        onTag={onTagClick}
        tagTestId="caption-tag"
        dataAttrs={{
          'data-testid': 'tg-bubble-shell',
          'data-album-count': String(items.length),
        }}
        onOpenContent={onOpenLink}
        /* BUG-1267 / BUG-1280 NG：相册气泡整组一个修正归属，与入库动作按登记态互斥。 */
        onReingest={() => onLinkReingest(items)}
        showReingest={albumRegistered}
        reingestTestId="tg-album-reingest"
        /* BUG-1211 M6（2026-12-05 用户复报）：相册展开此前是 TgCardRow 的兄弟节点，
           网格整块落在卡片外壳之外。与链接卡 / 单条 / 两处命中面一样收进 children，
           用 border-t 分隔线表达层级，不再画第二张卡片。 */
        children={open ? (
          <div className="mx-2 mb-1 mt-2 border-t border-border-subtle/50 pt-2">
            {view.caption?.trim() ? (
              <p className={TG_CARD_SPEC.bodyClass}>{view.caption}</p>
            ) : null}
            {/* ★ 2026-11-24 M1：单层网格（多列），一屏核对整组。
                每个成员只有缩略图 + 已入库痕迹；点缩略图直接看图/播放，不再有二级展开。 */}
            <div data-testid="album-grid" className="grid grid-cols-4 gap-1.5 sm:grid-cols-5">
              {items.map((it, i) => (
                <div
                  key={it.key}
                  data-testid={`tg-album-tile-${i}`}
                  data-message-key={it.key}
                  data-message-id={it.messageId}
                  data-card-action="expand"
                  className="relative"
                >
                  <TgThumb
                    channelId={it.chatId}
                    messageId={it.messageId}
                    type={it.type ?? ''}
                    size="detail"
                    alt={it.caption ?? `#${it.messageId}`}
                    className="!h-auto !w-full"
                    {...(albumMediaActivate && it.type === 'video'
                      ? { onActivate: albumMediaActivate(i) }
                      : {})}
                  />
                  {it.downloaded ? (
                    <span className="absolute right-0.5 top-0.5 rounded bg-black/60 px-1 text-[10px] text-success">
                      ✓
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
            {/* BUG-1376 复报：相册内每个视频成员都要能在详情里自检水印，不因「不是单条」而消失。 */}
            {items.some((it) => it.type === 'video') ? (
              <div className="mt-2 border-t border-border-subtle/40 pt-2" data-testid="tg-album-watermark-probes">
                {items.filter((it) => it.type === 'video').map((it) => (
                  <TgWatermarkProbe
                    key={`${it.chatId}:${it.messageId}`}
                    channelId={it.chatId}
                    messageId={it.messageId}
                    label={`#${it.messageId}`}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      />
    </div>
  )
}, (a, b) =>
  a.items === b.items &&
  a.cacheTargets === b.cacheTargets &&
  a.cachedTargets === b.cachedTargets &&
  /* BUG-364 / BUG-376：highlighted 与 expanded 必须参与比较，否则 React 跳过重渲染，
     定位高亮不生效、折叠态永远展不开。 */
  a.highlighted === b.highlighted &&
  a.expanded === b.expanded &&
  a.progress?.done === b.progress?.done &&
  a.progress?.total === b.progress?.total &&
  a.progress?.queued === b.progress?.queued &&
  a.progress?.itemBytes === b.progress?.itemBytes &&
  a.progress?.itemBytesTotal === b.progress?.itemBytesTotal,
)
