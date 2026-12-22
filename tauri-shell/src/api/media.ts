/**
 * 媒体资料库 API（orig-daemon `/api/media/*`，BUG-805 / D2-B）。
 *
 * 与 TG 流水（`/api/tg/*`）分离：这里是**用户可管理的资料库**——
 * 内容（item）、剧集（series/episode）、标签（tag）。
 * 端点注册权已从 orig-tg 迁到 daemon：TG 插件停机不再影响资料库。
 */

import { useEffect, useState } from 'react'
import { daemonBase, notifyMediaChanged } from './daemon'
import { invalidateCache } from '../lib/fetchCache'
import type { GroupManifest } from '../types'

/** 媒体库基址：与 daemon 同端口，每次现算 —— daemon 端口由真源下发，
 *  落在动态保留区时会顺延，可能在运行期变化（BUG-178）。 */
const mediaBase = () => daemonBase()

/** 媒体类型 */
export type MediaKind = 'video' | 'photo' | 'audio' | 'file'

/**
 * 剧集类型 —— 与后端 `media_series.kind` 的合法枚举**逐字对应**
 * （后端 `media::SERIES_KINDS`，枚举外的值 PATCH 一律 422）。
 *
 * 单独导出而不是各处内联字面量：BUG-258 的教训正是「写路径不校验、读路径把未知值
 * 原样透出」两头对不上，于是 `garbage` 能进库并在界面上显示成一个无意义的徽标。
 * 一份定义 + 后端强校验 = 非法状态不可表达。
 */
export type SeriesKind = 'series' | 'collection' | 'album'

/** 剧集类型可选项（下拉顺序即此顺序） */
export const SERIES_KINDS: readonly SeriesKind[] = ['series', 'collection', 'album'] as const

/**
 * 内容类型 —— 与后端 `media_item.content_type` 的合法枚举**逐字对应**
 * （2026-11-06 用户「2>c 完整版」裁定；设计见
 * `docs/design/architecture/content-type-and-cache-status.md` §2.1）。
 *
 * 正片（main）之外还有 PV / PT / 花絮 / 预告 / 特典：这些是**内容**的属性，
 * 不是剧集槽位的属性，所以列挂在 `media_item` 而不是 `media_episode`。
 * 后端对枚举外的值 PATCH 一律 422 —— 一份定义两端共用，非法状态不可表达。
 */
export type ContentType =
  | 'main'
  | 'pv'
  | 'pt'
  | 'omake'
  | 'trailer'
  | 'special'
  | 'other'

/** 内容类型可选项（下拉与分桶顺序即此顺序） */
export const CONTENT_TYPES: readonly ContentType[] = [
  'main', 'pv', 'pt', 'trailer', 'special', 'omake', 'other',
] as const

/**
 * BUG-1283（方案 D）：内容类型的**运行时真源**是 `GET /api/media/content-types`。
 * 内置七项只在后端不可达时作显示回退；新增类型（如番外 spinoff）= 设置页加一行，
 * 前端零代码改动。禁止再把 `CONTENT_TYPES` 当校验/下拉的唯一来源。
 */
export interface ContentTypeMeta {
  code: string
  label: string
  playable: boolean
  sort: number
  builtin: boolean
  enabled: boolean
}

export const BUILTIN_CONTENT_TYPES: readonly ContentTypeMeta[] = [
  { code: 'main', label: '正片', playable: true, sort: 0, builtin: true, enabled: true },
  { code: 'pv', label: 'PV', playable: true, sort: 1, builtin: true, enabled: true },
  { code: 'pt', label: 'PT', playable: true, sort: 2, builtin: true, enabled: true },
  { code: 'trailer', label: '预告', playable: true, sort: 3, builtin: true, enabled: true },
  { code: 'special', label: '特典', playable: false, sort: 4, builtin: true, enabled: true },
  { code: 'omake', label: '花絮', playable: true, sort: 5, builtin: true, enabled: true },
  { code: 'other', label: '其他', playable: true, sort: 6, builtin: true, enabled: true },
] as const

let contentTypeCache: ContentTypeMeta[] | null = null
const contentTypeListeners = new Set<() => void>()
let contentTypeInflight: Promise<ContentTypeMeta[]> | null = null

/** 拉取（默认走缓存）；设置页改完后传 force=true 重新拉。失败回退内置七项。 */
export function fetchContentTypes(force = false): Promise<ContentTypeMeta[]> {
  if (contentTypeCache && !force) return Promise.resolve(contentTypeCache)
  if (contentTypeInflight && !force) return contentTypeInflight
  contentTypeInflight = (async () => {
    let items: ContentTypeMeta[] = BUILTIN_CONTENT_TYPES.map((x) => ({ ...x }))
    try {
      const res = await fetch(`${mediaBase()}/api/media/content-types`)
      if (!res.ok) throw new Error(`content-types HTTP ${res.status}`)
      const data = await res.json()
      if (Array.isArray(data?.items) && data.items.length > 0) items = data.items
    } catch {
      // 后端不可达时保留显示能力；写路径仍由后端强校验，界面回退不制造半截状态。
    }
    contentTypeCache = items
    contentTypeListeners.forEach((fn) => fn())
    return items
  })().finally(() => {
    contentTypeInflight = null
  })
  return contentTypeInflight
}

/** 组件订阅：首次触发拉取，设置页写入后由 fetchContentTypes(true) 广播刷新。 */
export function useContentTypes(): ContentTypeMeta[] {
  const [types, setTypes] = useState<ContentTypeMeta[]>(
    () => contentTypeCache ?? BUILTIN_CONTENT_TYPES.map((x) => ({ ...x })),
  )
  useEffect(() => {
    let alive = true
    const sync = () => {
      if (alive && contentTypeCache) setTypes(contentTypeCache)
    }
    contentTypeListeners.add(sync)
    void fetchContentTypes().then(sync)
    return () => {
      alive = false
      contentTypeListeners.delete(sync)
    }
  }, [])
  return types
}

/** 动态 label；未知 code 落回「其他」，绝不把裸枚举透给用户（BUG-258 纪律）。 */
export function contentTypeLabel(
  ct: string | null | undefined,
  types: readonly ContentTypeMeta[],
): string {
  const found = types.find((x) => x.code === ct)
  if (found) return found.label
  return types.find((x) => x.code === 'other')?.label ?? '其他'
}

/** 可直放判据；未知 code 按不可直放处理（脏值不得变可播放）。 */
export function contentTypePlayable(
  ct: string | null | undefined,
  types: readonly ContentTypeMeta[],
): boolean {
  return types.find((x) => x.code === (ct || 'main'))?.playable === true
}

/** 写后统一失效 + 广播，所有订阅组件同源刷新（禁止各自 set 状态）。 */
async function commitContentTypeChange(res: Response): Promise<void> {
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`contentTypes HTTP ${res.status}: ${body.slice(0, 180)}`)
  }
  await fetchContentTypes(true)
}

export async function createContentType(body: {
  code: string
  label: string
  playable: boolean
  sort: number
}): Promise<void> {
  const res = await fetch(`${mediaBase()}/api/media/content-types`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  await commitContentTypeChange(res)
}

export async function updateContentType(
  code: string,
  body: {
    label?: string
    playable?: boolean
    sort?: number
    enabled?: boolean
  },
): Promise<void> {
  const res = await fetch(
    `${mediaBase()}/api/media/content-types/${encodeURIComponent(code)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
  await commitContentTypeChange(res)
}

export async function deleteContentType(code: string): Promise<void> {
  const res = await fetch(
    `${mediaBase()}/api/media/content-types/${encodeURIComponent(code)}`,
    { method: 'DELETE' },
  )
  await commitContentTypeChange(res)
}

/**
 * BUG-1085：水印判定三态 —— 与 Rust `WATERMARK_VERDICTS` 同一份值（0/1/2）。
 *
 * `ORIGINAL` = 人工确认「仅原厂水印」⇒ 优质视频；`DIRTY` = 人工标出的第三方脏水印；
 * `UNKNOWN` = 未标注。**自动检测尚未实现**，未标项一律不得被显示成「优质」。
 */
export type WatermarkVerdict = 0 | 1 | 2
export const WATERMARK_VERDICT_UNKNOWN: WatermarkVerdict = 0
export const WATERMARK_VERDICT_ORIGINAL: WatermarkVerdict = 1
export const WATERMARK_VERDICT_DIRTY: WatermarkVerdict = 2
export const WATERMARK_VERDICTS: readonly WatermarkVerdict[] = [
  WATERMARK_VERDICT_UNKNOWN,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_DIRTY,
] as const

export function watermarkVerdictLabelKey(v?: number | null): string {
  return v === WATERMARK_VERDICT_ORIGINAL
    ? 'media.watermark.original'
    : v === WATERMARK_VERDICT_DIRTY
      ? 'media.watermark.dirty'
      : 'media.watermark.unknown'
}

/**
 * BL11 / BUG-1351：水印颜色的三态语义（用户 2026-12-11 "颜色代表黑/白/未确认"）。
 * 这是 verdict 的**展示语义**，不写库、不改 verdict 唯一真源：
 *   - 疑似第三方脏水印（verdict=2）→ black
 *   - 确认原厂/干净（verdict=1）→ white
 *   - 未判定/未标注（verdict=0）→ unconfirmed（必须可见，不得当成"没有水印"）
 * 三态都返回值，调用方据此渲染 `data-color`，未确认态不再隐藏徽标。
 */
export function watermarkColorOf(v?: number | null): 'black' | 'white' | 'unconfirmed' {
  if (v === WATERMARK_VERDICT_DIRTY) return 'black'
  if (v === WATERMARK_VERDICT_ORIGINAL) return 'white'
  return 'unconfirmed'
}

/** 内容类型 → i18n 键；未知值绝不透出原串（同 `kindLabelKey` 的 BUG-258 纪律）。 */
export function contentTypeLabelKey(ct?: string | null): string {
  return CONTENT_TYPES.includes(ct as ContentType)
    ? `media.contentType.${ct}`
    : 'media.contentType.main'
}

/**
 * 缓存状态 —— 后端 `derive_cache_status()` **一处派生**的单一字段（BUG-845）。
 *
 * 这里只回答「字节在不在 / 任务走到哪」，**不回答能不能直放**（BUG-1043）：
 * `cached` = 字节已在盘；投递形态与转码进度读 `deliveryState` / `transcodeState`。
 * 前端不得再从 `cacheTasks` 现拼状态；任务记录只用于进度文案。
 */
export type CacheStatus = 'cached' | 'queued' | 'caching' | 'failed' | 'uncached'

/**
 * 投递态（BUG-1043）—— 后端 `derive_delivery_status()` 一处派生的只读事实。
 *
 * 播放会话只允许 `raw`（源直投）/ `proxy`（完整静态代理）/ `unavailable`（无字节）；
 * `part` / `live` 只出现在手动转码期与服务端诊断，不参与播放门控（BUG-979/980）。
 */
export type DeliveryState = 'raw' | 'proxy' | 'part' | 'live' | 'unavailable'
/** 转码态（BUG-1043）：与字节态正交，`running` 不表示不能播。 */
export type TranscodeState = 'none' | 'running' | 'done' | 'failed'

/** 投递态 → 界面次级文案（唯一映射；不参与任何门控）。 */
export function deliveryStateWord(st?: DeliveryState | null): string {
  switch (st) {
    case 'proxy': return '已转码'
    case 'part': return '边转边播'
    case 'live': return '实时转码'
    case 'unavailable': return '不可用'
    case 'raw': return '可直放'
    default: return ''
  }
}

/**
 * 内容类型 → i18n 键。**存的是键，不是文案** —— 双语应用里硬编码中文会让英文界面
 * 混排「视频 / 图片」（BUG-128），渲染时才用 `t()` 求值。
 *
 * 为什么不复用 `media.videos` / `media.photos`：那三个是**复数分类名**（左栏分类按钮
 * 的文案），这里是**单数类型名**，语义不同 —— 复用会让将来改分类名时意外改掉徽标。
 *
 * 单一来源：`MediaCard` 的角标与 `ItemEditDialog` 的只读类型行都从这里取，
 * 免得同一份映射在两个文件里各写一遍、其中一处漏了新类型（BUG-258：内容弹窗此前
 * 直接渲染后端原始枚举 `video/photo/file`，没走 i18n，英文界面里也是裸值）。
 *
 * @param kind 后端 `media_item.kind`
 * @returns i18n 键；**未知类型返回 `null`** —— 「没有对应文案」是一个与
 *   「文案是空的」不同的状态，调用方必须自己决定怎么办（`MediaCard` 选择不画徽标，
 *   `ItemEditDialog` 选择回落到「文档」）。这里**故意不返回原始枚举**：把未知值
 *   透出到界面上会被读成「这是一个合法类型」，正是 BUG-258 的病症之一。
 */
export function kindLabelKey(kind?: string | null): string | null {
  switch (kind) {
    case 'video':
      return 'media.kindVideo'
    case 'photo':
      return 'media.kindPhoto'
    case 'audio':
      return 'media.kindAudio'
    case 'file':
      return 'media.kindFile'
    default:
      return null
  }
}

/**
 * 剧集类型 → i18n 键。与 [`kindLabelKey`] 同构，但走 `media.series.*` 一组。
 *
 * 此前 `SeriesEditPanel` / `SeriesCard` / `SeriesDetail` 三处**各写一遍**同样的
 * 三分支，且都以 `return k` 收尾 —— 未知枚举被原样渲染（BUG-258）。后端现在对
 * 枚举外的值 422，脏值不再产生；但**存量库**里可能已经有（老版本收过任意字符串），
 * 所以读路径仍不得透出原值：回落到「剧集」这个默认值，好过一个界面无法解释的串。
 *
 * @returns i18n 键；未知类型回落到 `media.series.kindSeries`（**绝不**返回原值）
 */
export function seriesKindLabelKey(kind?: string | null): string {
  switch (kind) {
    case 'collection':
      return 'media.series.kindCollection'
    case 'album':
      return 'media.series.kindAlbum'
    case 'series':
    default:
      // `series` 与「未知」共用回落：类型下拉只有这三项，猜错时的最小误导是「剧集」。
      return 'media.series.kindSeries'
  }
}

/** 标签 */
export interface MediaTag {
  id: number
  name: string
  color?: string | null
  itemCount?: number
  seriesCount?: number
}

/**
 * 自定义标记（BUG-1274 / WM10）。
 *
 * 与 {@link MediaTag} **零共享**：独立表 `media_mark` / `media_item_mark`，
 * 独立端点 `/api/media/marks`。标记是来源/水印的人工判定项，不是内容分类标签。
 */
export interface MediaMark {
  id: number
  name: string
  color?: string | null
  itemCount?: number
}

/** 内容条目 */
export interface MediaItem {
  id: number
  source: 'local' | 'tg' | string
  ref: string
  title: string
  /**
   * **只读来源事实**（D24-A / BUG-310）：这条内容第一次被写下的名字（caption 首行 /
   * 来源原文）。用户改名只写 `title`，本字段永不随改名而变。
   *
   * 显名规则「用户自定义集名 ＞ 剧名+集号 ＞ 来源原文」里的「来源原文」即它 ——
   * 全部显名位置请走 `lib/displayName.ts#resolveDisplayName`，不要各自兜底。
   * 缺省（老后端 / 来源确实无题）时回落 `title`。
   */
  sourceTitle?: string | null
  /** 介绍：与剧集 `description` 同源同切法（caption 首行之外的部分） */
  description?: string | null
  kind: MediaKind
  filePath?: string | null
  /**
   * 字节所有权 P2：文件的真实绝对路径（后端按库根解析链统一解析）。
   * `filePath` 是库内规范形式（归仓成功 = 库根相对路径），展示/导出请用本字段；
   * 条目无字节时两字段同时缺席。
   */
  absolutePath?: string | null
  /**
   * 磁盘字节真值（`present` / `missing` / `unknown`），由后端 `probe_cached_bytes()` 探测。
   * BUG-132：条目视图与分集视图共用它 —— 不要再用 `Boolean(filePath)` 判「有没有字节」，
   * 那是数据库里的承诺，文件被外部删除 / 0 字节时它照样说有。
   */
  bytesPresence?: string | null
  /** 前端生成的封面 data-uri（视频抽帧 / 图片缩略） */
  poster?: string | null
  size?: number | null
  duration?: number | null
  width?: number | null
  height?: number | null
  /** 内容指纹（后端 `media_item.content_hash`，未算为 null）—— 来源/内容身份判据 */
  contentHash?: string | null
  /**
   * 是否带水印（2026-11-06 新需求：入库冲突对比维度之一；后端 `media_item.has_watermark`）。
   * 0 = 未标记；1 = 带水印。并排对比候选源时与主版本同一口径。
   */
  hasWatermark?: boolean | null
  /** BUG-1085：人工水印判定（0 未标 / 1 仅原厂=优质 / 2 第三方脏水印）。 */
  watermarkVerdict?: WatermarkVerdict | null
  /**
   * 内容类型（后端 `media_item.content_type`）—— 正片 / PV / PT / 花絮 …
   * 老后端不下发时按 `main` 兜底，界面不得显示裸枚举；见 `contentTypeLabelKey()`。
   */
  contentType?: ContentType | null
  /** 缓存状态单一真源（后端派生落列，BUG-845）；老后端缺省 = 字段不可用，走 last-known 兜底。 */
  cacheStatus?: CacheStatus | null
  /** BUG-1043：投递形态（只读），后端单一派生；主状态 `cacheStatus` 不随它改变。 */
  deliveryState?: DeliveryState | null
  /** BUG-1043：转码进度（只读），`running` 只说明后台在烤制，不是播放闸门。 */
  transcodeState?: TranscodeState | null
  /** BUG-1043：派生判据，仅供「生成可播放副本」出口提示，不影响 `<video>`。 */
  needsTranscode?: boolean
  addedAt: number
  tags: MediaTag[]
  seriesId?: number | null
  seriesTitle?: string | null
  /**
   * 该条目在所属剧集里的槽位（D24-A / BUG-310）。显名规则「剧名+集号」需要集号才能
   * 拼出「剧名 S1E3」；`seriesEpisodeCount === 1` 时显名只用剧名（单集用剧名）。
   * 条目未入剧时全部缺席。
   */
  seriesSeason?: number | null
  seriesEpisodeNo?: number | null
  seriesEpisodeNoEnd?: number | null
  seriesEpisodeCount?: number | null
  /**
   * BUG-1208：该源条目已被打包进的 OHC 合集 id 列表（后端 `media_ohc_membership` 事实）。
   * 空/缺席 = 未打包；详情标记只读本字段，禁止用 size/contentType 等替身推断。
   */
  packedOhcIds?: string[]
}

/** 剧集列表项 */
export interface MediaSeries {
  id: number
  title: string
  description?: string | null
  /** series（剧集）/ collection（合集）/ album（图集） */
  kind: SeriesKind
  /** 封面：显式设置优先，否则由后端取首集封面 */
  poster?: string | null
  /** 首集内容 id：封面仍缺失时可回退到该条目原图 */
  coverItemId?: number | null
  /** 首集内容类型：photo 可直接当封面，video 需先抽帧 */
  coverKind?: MediaKind | null
  /**
   * BUG-1300：video 封面取雪碧图的第几格（0-based，`null`/缺省 = 未指定）。
   * 与 `coverItemId` 同帧写入、同帧渲染；老后端不下发时保留既有回退。
   */
  coverFrameIndex?: number | null
  year?: number | null
  createdAt: number
  updatedAt: number
  episodeCount: number
  seasonCount: number
  /**
   * 剧集内容构成（BUG-250）：主页剧集卡要能体现「有没有视频 / 有没有图片」。
   * 后端 `SeriesView.video_count/photo_count`；0 是有效读数（真的没有），
   * 与「字段缺失（老后端）」语义不同 —— 缺失时前端不得编造 0。
   */
  videoCount?: number
  photoCount?: number
  /**
   * 封面条目是否已有字节（BUG-250）。false ⇒ 不要对 video 封面抽帧
   * （`/raw` 对无字节条目必然失败，实测 404）。老后端不下发该字段时按 true 处理，
   * 保持既有行为不变。
   */
  coverHasBytes?: boolean
  /**
   * 该剧集**是否至少有一个分集条目已落盘**（BUG-304 / D18）。
   *
   * 与 `coverHasBytes` 的**主体**不同：后者只看封面那一条 —— 「封面是张没缓存的图、
   * 正片全在」的剧集会被判 false，与真实可播性不等价。本字段回答「这部剧里有没有东西」，
   * 成品列表据此过滤（文件域只列有字节内容）。
   *
   * 老后端不下发该字段时为 `undefined`，前端按「可能有字节」处理（不过滤）——
   * 与 `coverHasBytes` 的兼容策略一致：宁可多显示，也不要因为字段缺失把库清空。
   */
  hasBytes?: boolean
  /**
   * BUG-595：剧集的**归档轴键**（`media_series.source_key`，TG 入库创建的剧集有）。
   *
   * BUG-1374 起这只是「身份来源」说明，**不再决定能否归入**：手动创建的剧集
   * （`filingKey` 为空）同样能被缓存入库归入（前端带 `seriesId`，引擎按 id 钉住目标）。
   */
  filingKey?: string
  /**
   * BUG-613：用户收藏标记（详情五角星 / 媒体库「收藏」筛选的数据源）。
   * 老后端不下发时为 `undefined`，按「未收藏」处理（不编造收藏态）。
   */
  favorite?: boolean
  tags: MediaTag[]
}

/** 分集 */
export interface MediaEpisode {
  id: number
  itemId: number
  season: number
  episodeNo: number
  /**
   * BUG-1051：一集被拆成多个分段时，本条在集内的分段序号（后端 `episode_part`）。
   * 缺省（老后端 / 单段集）按单段处理。
   */
  episodePart?: number
  /**
   * 内容标题 —— **取自所指向的条目**。
   *
   * 分集只表示「内容在剧集里的位置」，标题与介绍归内容（条目）。
   * 曾经还有一套 `itemTitle` / `itemDescription`：同一份文案两个字段、两个写入路径，
   * 于是同一个视频在剧集页叫旧名、在媒体库里叫新名。现在只有一个名字。
   */
  title?: string | null
  poster?: string | null
  duration?: number | null
  kind?: MediaKind | null
  /** 内容介绍 —— 同样取自所指向的条目。 */
  description?: string | null
  /**
   * 合并溯源：来源剧集标题快照。源剧集在合并时已被删除，故由后端存快照下发。
   * null = 这条不是合并搬过来的。
   */
  originSeriesTitle?: string | null
  /** 合并溯源：并入目标前的原始集号（重编后仍可分辨「这条原来是第几集」） */
  originEpisodeNo?: number | null
  /** 条目来源（'local' / 'tg'）——「同一内容多源导入」时用于分辨 */
  source?: string | null
  /** 条目来源标识（本地路径 / TG ref）—— 分辨重复项的唯一可靠依据，别用标题 */
  ref?: string | null
  /** 合集范围终点（BUG-039）：占用槽位 episodeNo..episodeNoEnd；缺省 = 单集 */
  episodeNoEnd?: number | null
  /** 同槽备用来源（BUG-039）：同一集的其他缓存来源；主条目不在其中 */
  sources?: EpisodeSourceRef[]
  /**
   * BUG-1208：本集主条目已被打包进的 OHC 合集 id（后端归属表事实）。
   * 空/缺席 = 未打包；详情标记只读本字段，禁止用 size/contentType 等替身推断。
   */
  packedOhcIds?: string[]
  /** 集级挂图（BUG-168）：一集可挂多张图，同一张图也可挂到多集；不进播放序列 */
  images?: EpisodeImageMeta[]
  /**
   * 用户为**这一集**指定的主图（BUG-709；后端 `media_episode.poster_item_id`）。
   *
   * 与 `poster` 的**主体**不同：`poster` 是抽帧/缩略图缓存（机器算的，会随重抽变），
   * 本字段是**人定的**（`null` = 没定过）。解析顺序见 `episodePosterItem()`：
   * 人定的 → 挂图首张 → 空（空 ⇒ 界面用 raw 原始帧）。
   */
  posterItemId?: number | null
  /**
   * BUG-960 A：人定主图指向条目的内容类型（后端派生列）。`video` ⇒ 右栏主图必须抽帧，
   * 不得把视频本体塞 `<img>`（黑块）。`null`/`photo` ⇒ 走 `/raw` 原图。
   */
  posterItemKind?: string | null
  /**
   * BUG-1215 L2：人定主图取该视频条目的**第几帧**（0-based，后端 `poster_frame_index`）。
   * `null`/缺省 = 未指定帧（沿用中间帧，与既有行为一致）。
   * 只在 `posterItemId` 指向 video 条目时有意义。
   */
  posterFrameIndex?: number | null
  /**
   * 这一集当前有没有字节（BUG-080；后端 `file_path IS NOT NULL`）。
   * 清缓存只删字节留条目，没有它前端无从分辨「点开能播」与「点了 404」。
   */
  hasBytes?: boolean | null
  /**
   * BUG-783 → BUG-1043 勘误：这一集的**完整静态代理（faststart 文件）**是否已落盘。
   *
   * 它**不是**「此刻能不能播」：BUG-979/980 实测 `part` / `live` 一样能出画、能拖动，
   * 有字节即可播。本字段只用于 `deliveryState=proxy` 的派生与次级文案，
   * 不得当播放闸门、不得再把「待优化」渲染成主状态。
   *
   * 老后端不下发（`undefined`）时按「就绪」处理，保持既有行为不变。
   */
  streamReady?: boolean
  /**
   * 主版本是否带水印（2026-11-06 新需求：入库冲突对比维度之一；后端 `media_item.has_watermark`）。
   * 与 `EpisodeSourceRef.hasWatermark` 同一口径，并排对比时主版本与备源都需带此字段。
   */
  hasWatermark?: boolean | null
  /** BUG-1085：主版本水印判定（同 `MediaItem.watermarkVerdict`）。 */
  watermarkVerdict?: WatermarkVerdict | null
  /** 内容类型（从主版本 `media_item.content_type` 投影，剧集详情按它分桶）。 */
  contentType?: ContentType | null
  /** 缓存状态单一真源（BUG-845）；`episodePlayState` 只消费本字段。 */
  cacheStatus?: CacheStatus | null
  /** BUG-1043：投递形态，与 `cacheStatus` 正交；后端单一派生，前端只读展示。 */
  deliveryState?: DeliveryState | null
  /** BUG-1043：转码进度；`running` 不降级主状态、不锁 `<video>`。 */
  transcodeState?: TranscodeState | null
  /** BUG-1043：派生判据，仅供可行动出口提示，不参与播放门控。 */
  needsTranscode?: boolean
  /**
   * BUG-1056：浏览器能否原生直解本集主条目的底层格式 —— 后端 `derive_direct_playable()`
   * 从 format_json 一处派生的单一真源，状态灯据此点亮「不可播放」档。
   * `false` = 浏览器解不了（MPEG-TS / HEVC / MPEG-4 Part2 等），点开必失败，须走兼容副本出口。
   * `null`/缺省 = 未探测（「没有信息」≠「解不动」），UI 不据此判死。
   */
  directPlayable?: boolean | null
  /**
   * 这一集是否仍有可重取/可切的 TG 来源（BUG-261 下发步）。
   * 主条目 `source === 'tg'` 且 ref 非空，或任一备用源如此 ⇒ true。
   * true ⇒ 该集无论何时都可缓存/切换来源（缓存引擎端点吃来源 ref）；
   * false ⇒ 纯本地来源，无 ref 坐标，缓存无从下发。
   * 判据不含 hasBytes —— 无字节的 TG 来源正是「要缓存」的对象。
   */
  hasRecacheableSource: boolean
  /**
   * BUG-753 多段跳过（不播区间）—— **按播放来源**分组。
   *
   * 同一集可有多个来源（不同文件、不同时长），区间必须各自持有：把 A 的区间套到 B 上，
   * 跳过的是 B 里正确的内容，且界面完全看不出。后端真源 =
   * `media_episode_skip_segment(episode_id, item_id)`。
   *
   * 只含**有区间**的来源 ⇒ 查不到某来源 = 该来源全集可播（用 `episodeSkipSegments()` 取）。
   * 旧集级单值 `skipSegments` 已随迁移删除（per-episode 会在其它来源上误跳）。
   */
  skipSegmentsBySource?: { itemId: number; skipSegments: { start: number; end: number }[] }[]
  /**
   * 主版本质量（BUG-113）：主条目自身的宽/高/字节/派生码率。
   * 「切不切源」要有可比对象 —— 只给备用源的质量、不给主版本的质量，
   * 用户仍然不知道当前播放的这一条是好是坏。
   */
  width?: number | null
  height?: number | null
  size?: number | null
  bitrateKbps?: number | null
  /**
   * 主版本的**库内相对路径**（`media_item.file_path`，出口已规范化成 `/`）—— BUG-549。
   *
   * 用户 2026-10-29：「文件信息缺失，无法确认文件位置」。此前来源行只有 hash 与画质，
   * 答不出「这个文件在哪」；`file_path` 一直在库里，只是没下发。
   * 与 `GET /api/media/item/:id` 的 `filePath` **同一列同一口径**（判据 BUG-549 ③）。
   */
  filePath?: string | null
  /**
   * 主版本内容的 **content hash**（BUG-528；后端 `media_item.content_hash`，未算为 null）。
   *
   * 来源行必须靠它辨识「这是哪份内容」：视频没有标题，标题属于剧集（槽位），
   * 拿标题标识来源既会与剧集标题混淆、也答不出「两个源是不是同一份内容」。
   * 语义真源见 BUG-420/421（hash 是**内容身份**，与字节存在哪解耦）。
   */
  contentHash?: string | null
  /**
   * 本集主条目自己的相册批次键（BUG-060 ③；后端 `media_item.album_group`，缺省 = 无批次信息）。
   *
   * 与「挂图归属」正交：挂图说「这张图挂在哪一集」，批次说「它与谁一起发布」。
   * 图册分组要判「这几张图属于哪个视频」，只能靠它 —— 挂载顺序不携带这个事实。
   */
  albumGroup?: number | null
}

/** 剧集分集的备用来源引用 */
export interface EpisodeSourceRef {
  itemId: number
  title?: string | null
  kind?: MediaKind | null
  /** 条目来源（'local' / 'tg'）。只有 'tg' 来源能被缓存引擎按 ref 重取（BUG-261） */
  source?: string | null
  /** 来源标识（TG `chat:msg` ref / 本地路径）—— 按来源下发缓存任务的坐标 */
  ref?: string | null
  /** 字节大小（未落盘为 null） */
  size?: number | null
  /** 时长秒（缺失为 null） */
  duration?: number | null
  /** 该备用源当前有没有字节（与主条目同一套 probe 真值） */
  hasBytes?: boolean | null
  /**
   * 画质三元组的前两项（BUG-113）：`media_item.width/height`。
   * 界面显示「哪个源更清晰」靠它们，而不是靠列表顺序 —— 顺序曾按 `created_at`
   * （先缓存的在前）排，与清晰度毫无关系。
   */
  width?: number | null
  height?: number | null
  /** 码率 kbps（`size`/`duration` 派生，后端算，不是新列） */
  bitrateKbps?: number | null
  /**
   * 该来源的 content hash（BUG-528；后端 `media_item.content_hash`，未算为 null）。
   * 来源行用它区分「哪个源是哪个 / 是否同一份内容」—— 标题在这里既无意义
   * 又与剧集标题混淆（视频无标题，标题是剧集的内容）。
   */
  contentHash?: string | null
  /**
   * 该来源是否带水印（2026-11-06 新需求：入库冲突对比维度之一；后端 `media_item.has_watermark`）。
   * 并排对比时主版本与备用源都需带此字段，用户才能据此判断「哪个更优」。
   */
  hasWatermark?: boolean | null
  /** BUG-1085：该来源水印判定（同 `MediaItem.watermarkVerdict`）。 */
  watermarkVerdict?: WatermarkVerdict | null
  /**
   * 该来源的**库内相对路径**（`media_item.file_path`，出口 `/`）—— BUG-549。
   * 「这个文件在哪」的唯一答案；未落盘为 null ⇒ 界面显示「路径未知」。
   */
  filePath?: string | null
  /**
   * 该来源所属会话标题（TG 源取 `dialog_cache.title`；本地源为 null）—— BUG-549。
   *
   * 用户原话：「同一 hash 的文件来源可能不一样，可能不同频道被入库了」——
   * 没有频道名时，两个来源在界面上只是两行 hash，无法判断它们来自哪里。
   */
  chatTitle?: string | null
  /** TG 会话 id（后端从 `ref` 解析好再下发；本地源为 null）—— BUG-549 */
  chatId?: number | null
  /** TG 消息号（后端从 `ref` 解析好再下发；本地源为 null）—— BUG-549 */
  messageId?: number | null
  /**
   * 在「主版本 + 全部备用源」里画质最高（BUG-113）。
   * 主版本自己最高时**所有**备用源都是 false —— 界面据此只给「更高画质」徽标，
   * 不给「更高的那个」的假暗示。
   */
  isBest?: boolean
}

/**
 * 条目的 ffprobe 格式摘要（BUG-573）。
 *
 * ffprobe 是**可选**依赖：`available: false` 不是错误（200 下发），界面按
 * 「无数据」静默隐藏——ffprobe 是可选项，缺 ffprobe 的机器必须同样可用。
 */
export interface ItemFormat {
  available: boolean
  reason?: string
  /**
   * BUG-1047：浏览器能否原生直解此格式 —— **后端唯一真源**（`derive_direct_playable`，
   * 从已落库的 format_json 派生），前端只读，不再各自跑黑名单、不再运行时试错切源。
   * `null`/缺席 = 没有探测结果（"没有信息" ≠ "解不动"）⇒ 播放端先试直投，
   * 解不动走显式「生成兼容副本」出口。
   */
  directPlayable?: boolean | null
  format?: {
    /** 摘要版本（BUG-982）：加字段递增，旧版本缓存由引擎重探。 */
    schema?: number | null
    container?: string | null
    codec?: string | null
    /** 视频 profile（`Main 10` / `High` …），与位深互为旁证。 */
    profile?: string | null
    pixFmt?: string | null
    /** 位深（8 / 10 / 12…）。`pix_fmt` 的尾数推导，见引擎 `bit_depth_from`。 */
    bitDepth?: number | null
    /** 首条音轨编码；`null` = 无音轨（不是「没采集到」）。 */
    audioCodec?: string | null
    audioChannels?: number | null
    width?: number | null
    height?: number | null
    durationSecs?: number | null
    sizeBytes?: number | null
    bitrate?: number | null
  } | null
}

/**
 * BUG-1048：格式结论的**进程内缓存**。详情页批量探测（BUG-981）已经把整部剧的
 * `format_json` 回填到引擎；这里缓存响应，播放页切段时可直接同步读到
 * `directPlayable`，不必把播放器卸下来等一次 HTTP。
 *
 * 只缓存 `available:true` 的结论：取不到 ≠ 解不动（BUG-866/886/1047），失败留空，
 * 下一次仍可重试。key 用 media item id，与引擎 `format_json` 的存储键一致。
 */
const itemFormatCache = new Map<number, ItemFormat>()

/**
 * FP6：`available:false` / 网络失败 / 超时取消只表示「这次没取到格式」，不是不可直投。
 * 单独记一份失败态，给播放页在探测结束后 fail-open 到 /raw；成功探测会清掉它。
 * 失败不进 `itemFormatCache`，下一次打开仍会重试，不把一次失败永久化。
 */
const itemFormatProbeFailed = new Set<number>()

export function hasItemFormatProbeFailed(itemId: number | null | undefined): boolean {
  return itemId != null && itemFormatProbeFailed.has(itemId)
}

/** BUG-1048：同步读取已知格式；`undefined` = 尚未探测，调用方按默认可直投处理。 */
export function peekItemFormat(itemId: number | null | undefined): ItemFormat | undefined {
  return itemId == null ? undefined : itemFormatCache.get(itemId)
}

/**
 * 拉取条目的视频格式摘要（引擎侧 ffprobe 采集 + 缓存；ffprobe 缺失降级 available:false）。
 *
 * BUG-795 复报：可选的 `signal` 让播放页在切集 / 卸载时**真取消**在途请求。
 * `request` 把 `init` 原样透给 `fetch`，`fetchWithNetRetry` 认得 AbortError 且不重试
 * （`isAbortError`）——取消不会被误当成「服务不可达」再退避 6.2s。
 * 批量探测调用方（`SeriesDetail`）不传 signal，行为不变。
 *
 * BUG-1048：命中缓存直接返回，不再发网络请求；写缓存后由调用方触发一次重渲染，
 * 使选源/预载读取到新结论，但绝不把播放器从 DOM 上摘掉。
 */
export async function fetchItemFormat(itemId: number, signal?: AbortSignal): Promise<ItemFormat> {
  const cached = itemFormatCache.get(itemId)
  if (cached) return cached
  try {
    const f = await request<ItemFormat>(
      `/api/media/items/${itemId}/format`,
      signal ? { signal } : undefined,
    )
    if (f.available) {
      itemFormatProbeFailed.delete(itemId)
      itemFormatCache.set(itemId, f)
    } else {
      itemFormatProbeFailed.add(itemId)
    }
    return f
  } catch (e) {
    // 超时 abort / 网络失败同样是「探测已结束但没结论」，不能留在永久 pending。
    itemFormatProbeFailed.add(itemId)
    throw e
  }
}

/**
 * 浏览器能否原生直解此格式 —— **只读后端唯一真源**（`ItemFormat.directPlayable`，
 * 引擎 `derive_direct_playable` 从已落库的 format_json 派生，见 BUG-1047 收敛）。
 *
 * ★ 2026-11-18 BUG-1047 A：前端不再自带黑名单、不再运行时试错自动切源。判据只存在于
 * 后端一处（换内核/解码器后只需重测那一处）。契约与降级：
 * - `directPlayable === false` ⇒ 判死，解不动走显式「生成兼容副本」出口（BUG-982），
 *   播放期零 ffmpeg、不自动切 /stream（BUG-1044 A）；
 * - `true` / `null` / 字段缺席（老后端、取不到探测结果）⇒ **先试直投**——
 *   "没有信息" ≠ "解不动"（BUG-866/886/1047 同一降级契约）。
 *
 * 旧的 `isBrowserNativePlayable`（本地容器/编码黑名单 + `error → compatSrc` 自动回落）
 * 已删除：它与后端判据并存、探测失败即默认放行、又偷偷切流，正是「同编码有的转有的不转」
 * 与「可直放却显示转码」的根因（BUG-1047 架构级诊断）。
 */
export function isBrowserNativePlayable(fmt: ItemFormat | null | undefined): boolean {
  return fmt?.directPlayable !== false
}

/** 集级挂图元数据（BUG-168）：`media_episode_image` join `media_item` 的读视图 */
export interface EpisodeImageMeta {
  itemId: number
  /** 原文件落盘路径（TG 图片按规则不落盘时为 null，前端用 raw 端点现取） */
  path?: string | null
  poster?: string | null
  bytes?: number | null
  /**
   * 这张图自己的相册批次键（BUG-060 ③；`media_item.album_group`，null = 无批次信息）。
   *
   * 图册分组键。同批发布的图（含同批视频）共享同一个 `group_id`，所以
   * 「与哪个视频同批」是库里已有的**事实**，不需要按挂载顺序猜。
   * null 不是「批次 0」—— 它表示这张图没有同批信息，必须单独落「未分组」，
   * 不能塞进任何一个视频名下（那是在编造归属）。
   */
  albumGroup?: number | null
}

/** 合并时被跳过的分集（同一条目已在目标同季） */
export interface MergeSkipped {
  itemId: number
  title?: string | null
  season: number
  episodeNo: number
}

/** 剧集合并结果 */
export interface MergeResult {
  /** 实际占用了**新集号**的分集数 */
  added: number
  /**
   * 被判为**同一集**、降为目标分集备用源 / 挂图的条目数（BUG-407 / BUG-408）。
   *
   * 这些条目**没有**新增集号，所以不计入 `added` —— 只报 `added` 会让用户以为
   * 「少搬了东西」。视频那部分同时计入 `sourcesAttached`。
   */
  mergedSameEpisode?: number
  /** 作为备用来源挂到目标分集上的**视频**条目数 */
  sourcesAttached?: number
  skippedCount: number
  skipped: MergeSkipped[]
}

/** 剧集级「补缺」时被跳过的缺失集（BUG-261：ref 非 tg / 缺失，缓存引擎没有坐标） */
export interface RecacheMissingSkipped {
  itemId: number
  /** 服务端给定的固定英文短串（界面原样透出，不翻译） */
  reason: string
}

/** 剧集级「补缺」结果（BUG-261）：`POST /api/media/series/:id/recache-missing` */
export interface RecacheMissingResult {
  /** 入队的消息数（有字节的集不重复入队） */
  enqueued: number
  /** 按 chat 聚的组数（同 chat 的多集合并为一个缓存任务） */
  groups: number
  /** 无法定位可缓存来源的缺失集（必须带原因，不静默） */
  skipped: RecacheMissingSkipped[]
}

export interface MediaSeriesDetail extends MediaSeries {
  episodes: MediaEpisode[]
  /**
   * BUG-1051：归到本剧、但**不挂任何分集**的图片（用户拍板的简化处置：
   * 选图时没选目标集的图片「入剧但不入集」）。
   *
   * 每条是 `media_item` 的投影（itemId / poster / bytes / albumGroup）。
   * 与 `episodes[].images` / `album` 正交 —— 不进播放序列，不出现在任何集级挂图里。
   * 老后端不下发时为 `undefined`，调用方按空数组处理。
   */
  unassignedImages: EpisodeImageMeta[]
  /**
   * 剧集图册（BUG-060 ③）：引擎按**归属**派生好的分组。
   *
   * 归属派生在引擎侧（设计 §4 ②），前端**不再自己算** —— 两处各算一遍就会在
   * 「纯图批次」「同批跨集」这些边界上悄悄分叉，而界面上看不出来谁对。
   */
  album?: AlbumGroupView[]
}

/** 图册分组（引擎派生）。`kind` 三态 = 归属三规则 */
export interface AlbumGroupView {
  /** `g:<albumGroup>` / `ungrouped` */
  key: string
  /** `episode`（同批有视频）/ `batch`（纯图批次）/ `ungrouped`（无批次） */
  kind: 'episode' | 'batch' | 'ungrouped'
  albumGroup?: number | null
  /** 归属集 id（`episode` 时非空） */
  ownerEpisodeId?: number
  /**
   * **挂载**集 id：这批图实际挂在哪一集（与 `ownerEpisodeId` 正交）。
   *
   * `ownerEpisodeId` 判「与谁一起发布」，`holderEpisodeId` 只是「现在挂在哪」。
   * 组头在无法判定归属时用 holder 做定位符区分同名批次 —— 绝不拿它当归属。
   */
  holderEpisodeId?: number
  /** 归属集标题（可能为空） */
  ownerTitle?: string
  images: EpisodeImageMeta[]
}

export interface LibraryStats {
  items: number
  videos: number
  photos: number
  audios: number
  /**
   * `kind='file'` 条目数（BUG-999）：侧栏 `doc`/`archive`/`other` 三个分类
   * 共用这同一份列表，故三者共用一个真值。**可选**：老后端不下发时按
   * 「无真源」处理 —— 不渲染、不伪造 0。
   */
  files?: number
  /** 收藏剧集数（`media_series.favorite=1`，BUG-999）；同样可选，老后端缺省。 */
  favorites?: number
  series: number
  tags: number
  totalSize: number
}

/** 扫描到的本地文件 */
export interface ScannedFile {
  path: string
  name: string
  kind: MediaKind
  size: number
  dir: string
}

export interface MediaListResult {
  items: MediaItem[]
  total: number
}

export interface MediaListQuery {
  kind?: MediaKind | ''
  /** 内容类型过滤（2026-11-06 ②c）：空串/undefined = 不过滤；服务端过滤，与 total 同源。 */
  contentType?: ContentType | ''
  /** BUG-1085：水印判定过滤；服务端过滤，与 total 同源。 */
  watermarkVerdict?: WatermarkVerdict
  q?: string
  tagId?: number
  seriesId?: number
  unassigned?: boolean
  /**
   * 只列**已落盘**条目（BUG-304 / D18：文件域只列成品）。
   *
   * 过滤在**服务端**做，而不是拿 `bytesPresence` 在客户端筛 ——
   * 客户端筛会让「本页 N 条」与 `total` 各说各话，分页随之错位。
   */
  hasBytes?: boolean
  sort?: 'recent' | 'oldest' | 'title' | 'duration' | 'size'
  limit?: number
  offset?: number
}

/**
 * 网络层失败的退避表（BUG-785）。
 *
 * 场景是**实证过的**：引擎（orig-daemon）冷启动到 `http serving` 约 3.2s，这段时间端口上
 * 没有监听者，`fetch` 直接抛 `Failed to fetch` —— 用户的「保存集号」正好落进这个窗口，
 * 一次编辑就白填了。旧实现对网络层失败零重试，等于让每一次引擎重启都能吃掉用户的输入。
 *
 * 长度按「覆盖一次冷启动」选：350+900+2000+3000 ≈ 6.2s（5 次尝试）。
 * **只覆盖瞬时不可用**，不覆盖「服务真的没起来」（那时重试耗尽仍如实报错）。
 */
const NET_RETRY_BACKOFF_MS = [350, 900, 2000, 3000]

/**
 * 允许在网络层失败后重试的方法。
 *
 * 判据是**幂等**：本域所有写请求都是绝对赋值（`episodeNo: n`、`skipSegments: [...]`、
 * `posterItemId: id`），重发一次结果相同；`POST` 不在此列（发消息 / 建任务 / 触发转码
 * 都不幂等，重发会造出两份）。
 */
const NET_RETRY_METHODS = new Set(['GET', 'HEAD', 'PATCH', 'PUT', 'DELETE'])

/** `fetch` 抛错是否为用户主动取消（取消不是「服务不可用」，重试没有意义） */
function isAbortError(e: unknown): boolean {
  return e instanceof DOMException ? e.name === 'AbortError' : (e as { name?: string })?.name === 'AbortError'
}

/**
 * 带重试的 `fetch`：**只重试网络层失败**（连接被拒/被重置 ⇒ 请求根本没送到服务端）。
 *
 * 关键边界：一旦拿到 `Response`（哪怕 4xx/409/500）就立刻返回 —— 那是服务端给出的业务
 * 结论，重试等于把「撞号 409」变成重复提交。
 */
async function fetchWithNetRetry(
  url: string,
  init: RequestInit | undefined,
  method: string,
): Promise<Response> {
  const attempts = NET_RETRY_METHODS.has(method) ? NET_RETRY_BACKOFF_MS.length + 1 : 1
  let lastErr: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fetch(url, init)
    } catch (e) {
      lastErr = e
      if (isAbortError(e) || i === attempts - 1) throw e
      await new Promise((r) => setTimeout(r, NET_RETRY_BACKOFF_MS[i]))
    }
  }
  throw lastErr
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Content-Type 只在**真有请求体**时设置（BUG-241）：它不是 CORS 安全头，GET/HEAD
  // 带上会触发跨源 OPTIONS 预检（by-ref 的 54 次 ≈ 27 张照片 × 2）。由 body 派生而非
  // method，未来调用方不可能写错；init.headers 仍按原顺序合并，覆盖同名键。
  const url = `${mediaBase()}${path}`
  const method = (init?.method ?? 'GET').toUpperCase()
  let res: Response
  try {
    res = await fetchWithNetRetry(
      url,
      {
        ...init,
        headers: {
          ...(init?.body != null ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers ?? {}),
        },
      },
      method,
    )
  } catch (e) {
    // BUG-487：网络层失败没有状态码。这里必须自带端点，否则界面只剩一句
    // `Failed to fetch`，分不清是 daemon 没起、还是端口漂了。
    // BUG-785：走到这里说明**退避重试已耗尽**（约 6.2s 内都没连上），才如实报不可达。
    const reason = e instanceof Error ? e.message : String(e)
    throw new Error(`资料库服务不可达（${reason}）[${method} ${url}]`)
  }
  if (!res.ok) {
    // BUG-487：状态码**打头**（调用方 `/^4\d\d\b/` 判据不变），补上服务端 `error`
    // 明细与**端点**（method + 完整 URL）。旧写法若 `body.error` 存在就把状态码整段
    // 覆盖掉，界面上只剩「原因：404 Not Found」——说不出是哪条路由、哪个端口，
    // 正是用户 2026-10-28 报的「针对错误如何调试仍然一头雾水」。
    let detail = ''
    let apiCode: string | undefined
    try {
      const body = (await res.json()) as { error?: string; code?: string }
      if (body?.error) detail = `: ${body.error}`
      // BUG-1128：后端 4xx 带稳定 code，附到 Error 上供 trace / toast 检索。
      if (body?.code) apiCode = body.code
    } catch {
      /* 非 JSON 体：只保留状态行 */
    }
    const err = new Error(`${res.status} ${res.statusText}${detail} [${method} ${url}]`) as Error & {
      code?: string
      status?: number
    }
    err.code = apiCode
    err.status = res.status
    throw err
  }
  return (await res.json()) as T
}

/** 内容原始文件流地址（支持 Range，可直接喂 <video>/<img>） */
export function mediaItemUrl(id: number): string {
  return `${mediaBase()}/api/media/items/${id}/raw`
}

/**
 * 网格/封面用的**服务端缩略图**地址（`?w=` 限宽，高度按比例）。
 *
 * 为什么不能拿 `mediaItemUrl()` 当缩略图：`/raw` 投递的是**原图**（BUG-117 的语义），
 * 一屏 50 格就是几百 MB，滚动态把同源连接全占满 ⇒ 整页发卡。缩略图端点由服务端缩放
 * 并落盘缓存，单格 20–40KB。
 *
 * 取不到时（未落盘的照片、HEIC 等解不动的格式）服务端返回 404，调用方应**回落
 * `/raw`**，不能让「没有缩略图」变成「图没了」。
 */
export function mediaThumbUrl(id: number, w = 480): string {
  return `${mediaBase()}/api/media/items/${id}/thumb?w=${Math.round(w)}`
}

/**
 * 内容兼容流地址（BUG-208）：浏览器解不动的编码（HEVC 等）走服务端按需实时转码
 * H.264。首次为直播（转码即播），完成后同地址自动命中代理缓存（秒开 + Range 可拖）。
 */
export function mediaItemStreamUrl(id: number): string {
  return `${mediaBase()}/api/media/items/${id}/stream`
}

/**
 * 位置帧雪碧图清单地址（BUG-657B）。**必须绝对地址**：前端所有 API 都直连
 * daemon 端口（`daemonBase()`），相对路径会打到 vite dev server 被 SPA fallback
 * 成 index.html —— 实证 B4 诊断：200 + HTML body，`r.json()` 解析即失败。
 */
export function mediaItemSpriteUrl(id: number): string {
  return `${mediaBase()}/api/media/items/${id}/sprite`
}

/**
 * BUG-1201 M5：换图候选专用**纯读**清单地址。
 * `/sprite` 首调会触发生成；换图器只读缓存，必须走 `/sprite/meta`（404 = 未生成）。
 */
export function mediaItemSpriteMetaUrl(id: number): string {
  return `${mediaBase()}/api/media/items/${id}/sprite/meta`
}

/**
 * 雪碧图图片本体（BUG-1201）：清单已生成时可直接浏览，不必再走一次 `/sprite`。
 * 未生成时服务端 404，调用方须显示「图未落盘」，不得伪装成状态成功。
 */
export function mediaItemSpriteJpgUrl(id: number): string {
  return `${mediaBase()}/api/media/items/${id}/sprite.jpg`
}

/** 雪碧图的第 N 格（BUG-1215 L2，纯读、不触发生成）。 */
export function mediaItemSpriteFrameUrl(id: number, index: number): string {
  return `${mediaBase()}/api/media/items/${id}/sprite/frame/${index}`
}

/** 单条生成结论 —— 与后端 `SpriteGenerateResult` 逐字对应，不做前端重写。 */
export type SpriteGenerateStatus =
  | 'ready'
  // BUG-1206：雪碧图已落盘、浏览图未落库；两种产物不再由一个 ready 吞掉。
  | 'sprite_only'
  | 'not_applicable'
  | 'not_found'
  | 'disabled'
  | 'no_ffmpeg'
  | 'throttled'
  | 'exhausted'
  | 'failed'

/** 面板视图态：`missing` 来自纯读状态端点，`pending` 是单条请求在途的本地态。 */
export type SpriteViewStatus = SpriteGenerateStatus | 'missing' | 'pending'

export interface SpriteGenerateResult {
  item_id: number
  status: SpriteGenerateStatus
  reason: string | null
  /** BUG-1201 M5：ready 时后端同批返回已落库的浏览图 data-uri。 */
  poster?: string | null
  /** BUG-1206：雪碧图（换图用）是否已在盘，与 poster 成败独立。 */
  has_sprite: boolean
  /** BUG-1206：浏览图（媒体库卡片用）是否已写入 media_item.poster。 */
  has_poster: boolean
}

/** 面板消费的统一行态（生成结果 / 只读状态共用）。 */
export interface SpriteViewResult {
  status: SpriteViewStatus
  reason: string | null
  poster?: string | null
  hasSprite?: boolean
  hasPoster?: boolean
}

export interface SpriteStatusItem {
  item_id: number
  status: Exclude<SpriteViewStatus, 'pending'>
  reason: string | null
  poster: string | null
  /** BUG-1206：只读状态端点必须暴露雪碧图磁盘事实。 */
  has_sprite: boolean
  has_poster: boolean
}

/**
 * BUG-1201 M5：面板打开的纯读回填。
 *
 * 端点只查 SQLite + 磁盘标记，绝不 spawn ffmpeg；再一次进入面板不会清零成「生成中」。
 */
export async function loadSpriteStatus(
  itemIds: number[],
): Promise<{ items: SpriteStatusItem[] }> {
  if (itemIds.length === 0) return { items: [] }
  const ids = itemIds.join(',')
  return request<{ items: SpriteStatusItem[] }>(
    `/api/media/items/sprite/status?ids=${encodeURIComponent(ids)}`,
  )
}

/**
 * BUG-1201：显式批量生成浏览图（媒体库详情入口）。
 *
 * 服务端逐条串行调用 `ensure_sprite_manifest()`，单条失败随 `results` 返回，
 * 不折叠成整体失败；同内容键已有产物时只读缓存、不重复 spawn ffmpeg。
 * `signal` 由面板逐条调用时传入，关闭面板即取消后续未提交条目。
 */
export async function generateSprites(
  itemIds: number[],
  signal?: AbortSignal,
): Promise<{ results: SpriteGenerateResult[] }> {
  return request<{ results: SpriteGenerateResult[] }>('/api/media/items/sprite/generate', {
    method: 'POST',
    body: JSON.stringify({ item_ids: itemIds }),
    ...(signal ? { signal } : {}),
  })
}

// ---- BUG-1302 M2 / M5：媒体预览质量配置 + 图片生成后台任务 ----

export interface MediaPreviewSettings {
  ffmpegEnabled: boolean
  ffmpegAvailable: boolean
  configurable: boolean
  tileLong: 256 | 384 | 512 | 768
  spriteQuality: number
  posterQuality: 75 | 88 | 92 | 95
  intervalMinSecs: number
}

export type MediaPreviewSettingsPatch = Partial<
  Pick<MediaPreviewSettings, 'tileLong' | 'spriteQuality' | 'posterQuality' | 'intervalMinSecs'>
>

export type PreviewJobStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'failed'

export interface PreviewJob {
  id: string
  kind: string
  total: number
  completed: number
  currentItem: number | null
  status: PreviewJobStatus
  reason: string | null
  startedAt: number
  endedAt: number | null
  cancelRequested: boolean
}

/** GET /api/media/preview/settings —— 配置 + ffmpeg gate 的单一真源。 */
export function loadMediaPreviewSettings(): Promise<MediaPreviewSettings> {
  return request<MediaPreviewSettings>('/api/media/preview/settings')
}

/** PUT /api/media/preview/settings —— ffmpeg 未就绪时后端 409，原因原文由调用方展示。 */
export function saveMediaPreviewSettings(
  patch: MediaPreviewSettingsPatch,
): Promise<MediaPreviewSettings> {
  return request<MediaPreviewSettings>('/api/media/preview/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

/** POST /api/media/preview/jobs —— 生成改走后台任务列表，不阻塞详情面板。 */
export function createPreviewJobs(itemIds: number[]): Promise<PreviewJob> {
  return request<PreviewJob>('/api/media/preview/jobs', {
    method: 'POST',
    body: JSON.stringify({ itemIds }),
  })
}

/** GET /api/media/preview/jobs —— 只读快照，不触发生成。 */
export function listPreviewJobs(): Promise<PreviewJob[]> {
  return request<PreviewJob[]>('/api/media/preview/jobs')
}

/** POST /api/media/preview/jobs/:id/cancel —— 只取消尚未开始的条目。 */
export function cancelPreviewJob(id: string): Promise<PreviewJob> {
  return request<PreviewJob>(`/api/media/preview/jobs/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  })
}

/**
 * ★ 2026-11-10 已下线（BUG-866 第二轮 A 案：直投是默认，ffmpeg 是兜底）。
 *
 * 这里原有 `bakeMediaItem`（`GET /stream?bake=1`）与 `declarePlaybackWindow`
 * （`POST /api/media/playback-window`）两个导出。预烤的唯一产物是「提前落盘的代理」，
 * 而播放改直投后没有任何消费者：留着它们等于给播放路径留一条把 ffmpeg 拉起来的后门。
 * 引擎侧对应两道闸：`BAKE_RETIRED`（`?bake=1` 直接 410）与端点不再注册（窗口声明 404）。
 * 需要恢复时按 BUG-866 记录的顺序还原前端调用 + 把 `BAKE_RETIRED` 改 false。
 */
/** 探测某条流地址的代理就绪状态与流模式（BUG-580 debug 叠层用）。 */
export interface StreamProbeResult {
  ready: boolean
  duration: number | null
  /** proxy=静态代理（平滑）/ part=正在生成 / none=将走实时冷转码（可能卡顿） */
  mode: 'proxy' | 'part' | 'none'
  /**
   * BUG-637：这条内容**上一次转码是否失败**（引擎侧 `<content_key>.failed.json` 标记）。
   * 失败是持久的：不重建缓存就会一直失败，所以必须能被界面读出来。
   *
   * BUG-653：失败**不再是终态** —— 引擎有一条自愈循环按退避阶梯自己重试，
   * 所以界面除了「失败了」还要说「第几次、下次什么时候」。
   */
  failed: boolean
  /** 失败原因（引擎截断后的最后一行 ffmpeg 输出），成功/无记录时为 null。 */
  error: string | null
  /** 连续失败次数（0 = 从未失败）。 */
  attempts: number
  /** 下一次自动重试的时间（epoch 秒，0 = 没有排期）。 */
  retryAt: number
  /**
   * BUG-710：自动重试**已用尽**（引擎侧终态）。
   *
   * 此时 `retryAt` 恒为 0 —— 界面必须说「已停止自动重试」并只留手动入口，
   * 不能再显示一个永远在滚的「N 分钟后自动重试」（那是在骗用户它还活着）。
   */
  exhausted: boolean
  /**
   * BUG-844：这条内容最近一次预烤的引擎状态（ready / baking / budget / no_ffmpeg…）。
   * `budget` = 代理预算闸拒绝，**没有**任何任务在跑；界面不得显示成「正在生成缓存」。
   */
  bakeStatus: string | null
  /** 0=焦点/正在播 1=相邻集 2=窗口内 3=窗口外（自愈）。 */
  bakePriority: number | null
  /**
   * BUG-838：播放器此刻真正读取的文件路径（引擎下发，前端不编造）：
   * mode=proxy → 成品代理文件；part → 在途 `.part`；none → null（如实显示无本地代理）。
   */
  proxyPath: string | null
  /** BUG-838：源字节绝对路径（引擎下发；与 ViewerItem.localPath 同源）。 */
  sourcePath: string | null
}

/**
 * BUG-834：同 URL 的 in-flight 去重表。轮询 / 门控并发打同一条 `?probe=1` 时
 * 只发一个真实请求，其余复用同一个 Promise，避免请求风暴。
 */
const probeInFlight = new Map<string, Promise<StreamProbeResult | null>>()

/** BUG-834：单次 probe 默认硬超时（ms），由 AbortController 真取消 fetch。 */
const PROBE_REQUEST_TIMEOUT_MS = 4000

/**
 * BUG-834：`probeMediaStream` 增加可选 `AbortSignal`，内部用 AbortController 做超时
 * 取消（外部 signal 一并转发），并对同 URL 的 in-flight 请求去重。原来是无 signal 的
 * 裸 fetch，轮询一旦挂住就永远占着连接。
 */
export function probeMediaStream(
  streamUrl: string,
  signal?: AbortSignal,
  timeoutMs: number = PROBE_REQUEST_TIMEOUT_MS,
): Promise<StreamProbeResult | null> {
  let url: string
  try {
    const u = new URL(streamUrl, window.location.href)
    u.searchParams.set('probe', '1')
    url = u.toString()
  } catch {
    return Promise.resolve(null)
  }
  const pending = probeInFlight.get(url)
  if (pending) return pending
  const run = doProbeMediaStream(url, signal, timeoutMs).finally(() => {
    probeInFlight.delete(url)
  })
  probeInFlight.set(url, run)
  return run
}

async function doProbeMediaStream(
  url: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<StreamProbeResult | null> {
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  // 真取消：超时直接 abort 掉 fetch 本身，而不是 Promise.race 假装在等（挂住的
  // 请求仍在后台继续跑）。切集 / 卸载时外部 signal 也会走到这里。
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return null
    const data = (await res.json()) as {
      ready?: unknown
      duration?: unknown
      mode?: unknown
    }
    if (typeof data.ready !== 'boolean') return null
    const failed = (data as { failed?: unknown }).failed === true
    const err = (data as { error?: unknown }).error
    const attempts = (data as { attempts?: unknown }).attempts
    const retryAt = (data as { retryAt?: unknown }).retryAt
    return {
      ready: data.ready,
      duration: typeof data.duration === 'number' && data.duration > 0 ? data.duration : null,
      mode: data.mode === 'proxy' || data.mode === 'part' || data.mode === 'none' ? data.mode : 'none',
      failed,
      error: failed && typeof err === 'string' && err.trim() ? err : null,
      attempts: typeof attempts === 'number' && attempts > 0 ? attempts : 0,
      retryAt: typeof retryAt === 'number' && retryAt > 0 ? retryAt : 0,
      exhausted: failed && (data as { exhausted?: unknown }).exhausted === true,
      bakeStatus:
        typeof (data as { bakeStatus?: unknown }).bakeStatus === 'string'
          ? ((data as { bakeStatus: string }).bakeStatus)
          : null,
      bakePriority:
        typeof (data as { bakePriority?: unknown }).bakePriority === 'number'
          ? ((data as { bakePriority: number }).bakePriority)
          : null,
      // BUG-838：只透传引擎下发的真实路径，缺省 null（不编造）。
      proxyPath:
        typeof (data as { proxyPath?: unknown }).proxyPath === 'string'
          ? ((data as { proxyPath: string }).proxyPath)
          : null,
      sourcePath:
        typeof (data as { sourcePath?: unknown }).sourcePath === 'string'
          ? ((data as { sourcePath: string }).sourcePath)
          : null,
    }
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
    signal?.removeEventListener('abort', onExternalAbort)
  }
}

/** BUG-637：重建缓存 —— 删掉该条内容的全部代理产物与失败标记，下次播放从零转。 */
export async function resetMediaStream(
  id: number,
): Promise<{ ok: boolean; cleared: number }> {
  try {
    const res = await request<{ cleared?: number }>(
      `/api/media/items/${id}/stream/reset`,
      { method: 'POST' },
    )
    return { ok: true, cleared: typeof res.cleared === 'number' ? res.cleared : 0 }
  } catch {
    return { ok: false, cleared: 0 }
  }
}

/**
 * BUG-837：播放完成的状态持久化落点 —— `POST /api/media/items/:id/cache-status`。
 *
 * 此前播放完成与任何写入零联动（媒体表压根没有持久状态列），「视频整段放完仍显示
 * 未缓存」。`onVideoEnded` 消防并忘（fire-and-forget）：打点失败不影响播放，
 * 引擎不可达时静默（状态由字节落盘路径兜底写 'cached'）。
 */
export async function markMediaCacheStatus(
  id: number,
  status: 'played' | 'cached' = 'played',
): Promise<boolean> {
  try {
    await request<{ cacheStatus?: string }>(`/api/media/items/${id}/cache-status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    })
    return true
  } catch {
    return false
  }
}

// ────────────────── 内容 ──────────────────

/**
 * 把列表查询**规范化**成查询串 —— `listMediaItems` 的 URL 与 `fetchCache` 的
 * `cacheKey.mediaList` 键**共用这一份**。
 *
 * 为什么必须是同一个函数（BUG-138）：读缓存的前提是「键能唯一标识那次请求」。
 * 若键在调用方手拼（`kind=${tab}|q=${search}`），它与 `listMediaItems` 内部发的
 * 查询串就是两份独立的真相 —— 改了一处忘了另一处，症状是「缓存命中了但显示的是
 * 另一批数据」，不报错、只在数据错位时看得极难查。由同一函数产出则结构上不可能分叉。
 *
 * 规范化内容：
 *   - **空值不参与**：`''` / `undefined` 一律不发（后端把空串当「不过滤」）。
 *   - **默认值显式化**：`limit` / `offset` 缺省值写进串，故「不传 limit」与
 *     「传 limit=60」命中同一个键 —— 它们本就是同一次请求。
 *   - **字段定序**：按固定顺序拼，不依赖对象键序。
 *
 * 键里出现用户输入（`q=`）不是问题：它是键的一部分，只影响命中率。
 */
export function mediaListParams(q: MediaListQuery = {}): string {
  const sp = new URLSearchParams()
  if (q.kind) sp.set('kind', q.kind)
  if (q.contentType) sp.set('contentType', q.contentType)
  if (q.watermarkVerdict !== undefined) sp.set('watermarkVerdict', String(q.watermarkVerdict))
  if (q.q) sp.set('q', q.q)
  if (q.tagId !== undefined) sp.set('tagId', String(q.tagId))
  if (q.seriesId !== undefined) sp.set('seriesId', String(q.seriesId))
  if (q.unassigned) sp.set('unassigned', 'true')
  // `hasBytes` 在后端是 `Option<bool>`（与 `unassigned` 同一契约）：serde_urlencoded
  // 只认 `true`/`false`，发 `'1'` 会被 400 拒掉（运行时验收实测：
  // "provided string was not `true` or `false`"）⇒ 整页列表加载失败。
  if (q.hasBytes) sp.set('hasBytes', 'true')
  if (q.sort) sp.set('sort', q.sort)
  sp.set('limit', String(q.limit ?? 60))
  sp.set('offset', String(q.offset ?? 0))
  return sp.toString()
}

export async function listMediaItems(q: MediaListQuery = {}): Promise<MediaListResult> {
  return request<MediaListResult>(`/api/media/items?${mediaListParams(q)}`)
}

export async function getMediaItem(id: number): Promise<MediaItem> {
  return request<MediaItem>(`/api/media/items/${id}`)
}

/** 按 (source, ref) 查条目 id；不存在返回 null（BUG-049：图片「已入库」判定用） */
export async function findMediaItemIdByRef(source: string, ref: string): Promise<number | null> {
  const sp = new URLSearchParams({ source, ref })
  const d = await request<{ id: number | null }>(`/api/media/items/by-ref?${sp}`)
  return d.id
}

/** BUG-1165：by-refs 一次返回 id + 落库 kind。
 *  重归分流必须按 `media_item.kind`（真源），不能拿 TG 消息 type 冒充。 */
/**
 * 2026-12-11 终局裁定 #39/#40：TG 入库行水印标记**只有一个真源** =
 * `media_item.watermark_verdict`（0 未标注 / 1 正常 / 2 脏水印）。
 * new/black/white/middle 分类徽标撤销；名单是配置，不是标记。
 */
export interface WatermarkRefBadge {
  verdict: WatermarkVerdict
}

export async function findMediaItemsByRefs(
  source: string,
  refs: string[],
  withWatermark = false,
): Promise<{
  ids: Record<string, number>
  kinds: Record<string, string>
  watermarks: Record<string, WatermarkRefBadge>
}> {
  if (refs.length === 0) return { ids: {}, kinds: {}, watermarks: {} }
  const sp = new URLSearchParams({ source, refs: refs.join(',') })
  if (withWatermark) sp.set('withWatermark', 'true')
  const d = await request<{
    ids?: Record<string, number>
    kinds?: Record<string, string>
    watermarks?: Record<string, WatermarkRefBadge>
  }>(`/api/media/items/by-refs?${sp}`)
  return { ids: d.ids ?? {}, kinds: d.kinds ?? {}, watermarks: d.watermarks ?? {} }
}

/** 批量按 (source, ref) 查条目 id（BUG-241 Priority 2）。返回一个 ref→id 映射
 *  （未入库的 ref 不出现）。TG 面板用它**一次请求**覆盖所有图片，消除逐条 N+1。 */
export async function findMediaItemIdsByRefs(
  source: string,
  refs: string[],
): Promise<Record<string, number>> {
  return (await findMediaItemsByRefs(source, refs)).ids
}

export async function getLibraryStats(): Promise<LibraryStats> {
  return request<LibraryStats>('/api/media/stats')
}

/** `POST /api/media/hashes/backfill` 的回执（BUG-549 / BUG-929：ids 入 body）。 */
export interface HashBackfillReport {
  scanned: number
  hashed: number
  missingFile: number
  failed: number
  elapsedMs: number
}

/**
 * 给**指定条目**补内容 hash（BUG-549）。
 *
 * 为什么需要按 id：全量回填（`POST /api/media/hashes/backfill` 不带 ids）要顺序读
 * 整个库，只能做一次；而「来源块要显示 hash」是打开面板那一刻的需求。
 * 传 `ids` ⇒ 只读这几个文件（一集 3~5 个），秒级完成，幂等（已算过的不再进扫描集）。
 *
 * 用户 2026-10-29：「来源 hash 仍然没有显示，文件唯一性证明无法判断」——
 * 后端早就有回填能力，但**全仓零前端调用点**，所以用户永远补不上。
 */
export async function backfillContentHashes(ids: number[]): Promise<HashBackfillReport | null> {
  if (ids.length === 0) return null
  // BUG-929：写操作参数入 body；后端同时兼容数组与逗号串两种形态。
  return request<HashBackfillReport>('/api/media/hashes/backfill', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
}

export interface ImportEntry {
  path?: string
  ref?: string
  source?: 'local' | 'tg'
  title?: string
  kind?: MediaKind
  /** 该批条目的内容类型默认值（2026-11-06 ②c）；缺省 = `main`。 */
  contentType?: ContentType
  size?: number
  duration?: number
}

/** 批量导入（按 source+ref 幂等） */
export async function importMediaItems(items: ImportEntry[]): Promise<{ ids: number[]; count: number }> {
  return request('/api/media/items', { method: 'POST', body: JSON.stringify({ items }) })
}

export async function patchMediaItem(
  id: number,
  patch: {
    title?: string
    /** 介绍：`null` = 显式清空（后端 Option<Option<String>> 契约，与剧集一致） */
    description?: string | null
    poster?: string
    duration?: number
    width?: number
    height?: number
    kind?: MediaKind
    /** 内容类型（枚举外的值后端 422）。 */
    contentType?: ContentType
    /** 是否带水印（入库冲突对比维度）。 */
    hasWatermark?: boolean
    /** BUG-1085：人工水印判定三态（0 未标 / 1 原厂优质 / 2 第三方脏）。 */
    watermarkVerdict?: WatermarkVerdict
  },
): Promise<{ ok: boolean }> {
  return request(`/api/media/items/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
}

/** BUG-1250 / WM8：水印候选（证据表，不参与筛选谓词）。 */
export interface WatermarkCandidate {
  id: number
  itemId: number
  text: string
  bboxX: number
  bboxY: number
  bboxW: number
  bboxH: number
  firstT: number
  lastT: number
  spanSec: number
  coverage: number
  frameIndices: number[]
  verdict: number
  decidedBy?: string | null
  decidedAt?: number | null
  createdAt: number
  /** BUG-1250：候选文字是否命中黑名单（后端实时派生，不落库）。 */
  blacklisted: boolean
  matchedText?: string | null
  /** 2026-12-11：new=未登记的新水印（需提示）；black/white/middle=名单态。 */
  listState: WatermarkListState
  /** BUG-1377：ocr=机器识别；manual=人工补录/纠正。 */
  source?: 'ocr' | 'manual'
  /** BUG-1377：人工可信度 0–100；OCR 候选默认 0（未知）。 */
  confidence?: number
  /** BUG-1377：纠正前的原识别文字。 */
  originalText?: string | null
}

/** 水印名单三态 + 未登记的新态。机器只标识，裁定权在人（BL2）。 */
export type WatermarkListState = 'new' | 'black' | 'white' | 'middle'
export type WatermarkListRuleState = Exclude<WatermarkListState, 'new'>

/** 纯读候选；未裁定与已裁定可见，忽略态需显式 includeIgnored。 */
export async function listWatermarkCandidates(
  id: number,
  includeIgnored = false,
): Promise<{ ok: boolean; itemId: number; candidates: WatermarkCandidate[] }> {
  const qs = includeIgnored ? '?includeIgnored=true' : ''
  return request(`/api/media/items/${id}/watermark/candidates${qs}`)
}

/** 用户显式触发检测；无插件时后端 503 + `watermark-ocr-engine-unavailable`。 */
export async function detectWatermarkCandidates(
  id: number,
): Promise<{ ok: boolean; itemId: number; candidates: number }> {
  return request(`/api/media/items/${id}/watermark/detect`, { method: 'POST' })
}

/** BUG-1377：人工补录漏检文字；只写候选表，不写 item 判定。 */
export async function addManualWatermarkCandidate(
  id: number,
  text: string,
  confidence: number,
): Promise<{
  ok: boolean
  itemId: number
  candidateId: number
  itemVerdictWritten: boolean
}> {
  const out = await request<{
    ok: boolean
    itemId: number
    candidateId: number
    itemVerdictWritten: boolean
  }>(`/api/media/items/${id}/watermark/candidates/manual`, {
    method: 'POST',
    body: JSON.stringify({ text, confidence }),
  })
  notifyMediaChanged()
  return out
}

/** BUG-1377：原位纠正候选文字/可信度；不携带 verdict 时不写 item 判定。 */
export async function correctWatermarkCandidate(
  id: number,
  cid: number,
  correction: { text?: string; confidence?: number },
): Promise<{
  ok: boolean
  itemId: number
  candidateId: number
  itemVerdictWritten: boolean
}> {
  const out = await request<{
    ok: boolean
    itemId: number
    candidateId: number
    itemVerdictWritten: boolean
  }>(`/api/media/items/${id}/watermark/candidates/${cid}`, {
    method: 'PATCH',
    body: JSON.stringify(correction),
  })
  notifyMediaChanged()
  return out
}

/** 唯一人工裁定入口：候选表与 item 判定同事务写。 */
export async function decideWatermarkCandidate(
  id: number,
  cid: number,
  verdict: WatermarkVerdict,
): Promise<{ ok: boolean; itemVerdictWritten: boolean }> {
  const out = await request<{ ok: boolean; itemVerdictWritten: boolean }>(
    `/api/media/items/${id}/watermark/candidates/${cid}`,
    { method: 'PATCH', body: JSON.stringify({ verdict }) },
  )
  notifyMediaChanged()
  return out
}

/** 忽略候选：只写候选表 verdict=3，不改 item、不进筛选。 */
export async function ignoreWatermarkCandidate(
  id: number,
  cid: number,
): Promise<{ ok: boolean; itemVerdictWritten: boolean }> {
  const out = await request<{ ok: boolean; itemVerdictWritten: boolean }>(
    `/api/media/items/${id}/watermark/candidates/${cid}`,
    { method: 'DELETE' },
  )
  notifyMediaChanged()
  return out
}

/** 从资料库移除（不删磁盘原文件） */
export async function deleteMediaItem(id: number): Promise<{ ok: boolean }> {
  return request(`/api/media/items/${id}`, { method: 'DELETE' })
}

/** BUG-1254（WM4）：来源行功能标记入口回读该 item 已挂 tag（纯读，零生成）。 */
export async function getItemTags(id: number): Promise<number[]> {
  const r = await request<{ tagIds?: number[] }>(`/api/media/items/${id}/tags`)
  return r.tagIds ?? []
}

export async function setItemTags(id: number, tagIds: number[]): Promise<{ ok: boolean }> {
  return request(`/api/media/items/${id}/tags`, {
    method: 'PUT',
    body: JSON.stringify({ tagIds }),
  })
}

/** BUG-1274（WM10）：回读该 item 已挂自定义标记（纯读，零生成）。 */
export async function getItemMarks(id: number): Promise<number[]> {
  const r = await request<{ markIds?: number[] }>(`/api/media/items/${id}/marks`)
  return r.markIds ?? []
}

/** BUG-1274（WM10）：全量重设该 item 的自定义标记（覆盖式）。 */
export async function setItemMarks(id: number, markIds: number[]): Promise<{ ok: boolean }> {
  return request(`/api/media/items/${id}/marks`, {
    method: 'PUT',
    body: JSON.stringify({ markIds }),
  })
}

// ────────────────── 剧集 ──────────────────

/** 导出完备性单类问题（byte-ownership P5） */
export interface ExportIssue {
  episodeId: number
  /** 展示形集号（"S1E2"） */
  episodeNo: string
  /** bytes（缺字节/文件不存在）| description（缺简介）| image（缺图）| empty（零字节文件） */
  kind: 'bytes' | 'description' | 'image' | 'empty' | string
  detail: string
}

/** 单部剧集的导出完备性报告：issues 为空 = 可导出 */
export interface SeriesExportReport {
  seriesId: number
  title: string
  issues: ExportIssue[]
}

export interface ExportPreviewResult {
  series: SeriesExportReport[]
  summary: {
    seriesTotal: number
    seriesReady: number
    issuesTotal: number
    byKind: Record<string, number>
  }
}

/**
 * GET /api/media/export/preview?seriesIds=1,2 — 导出完备性校验（只读）。
 * `seriesIds` 缺省 = 全库；真正导出动作属 P6 另端点，这里只列问题清单。
 */
export async function previewExport(seriesIds?: number[]): Promise<ExportPreviewResult> {
  const qs =
    seriesIds && seriesIds.length > 0 ? `?seriesIds=${seriesIds.map(encodeURIComponent).join(',')}` : ''
  return request<ExportPreviewResult>(`/api/media/export/preview${qs}`)
}

/** 导出包结果（byte-ownership P6）：`POST /api/media/export` 的响应体。 */
export interface ExportBundleResult {
  targetDir: string
  exportDir: string
  manifestPath: string
  seriesCount: number
  filesCopied: number
}

/** 导出失败（含完备性闸口未过）：`issues` 非空时表示被 ready 校验拦下，可复位到补全视图。 */
export class ExportError extends Error {
  issues?: SeriesExportReport[]
  constructor(message: string, issues?: SeriesExportReport[]) {
    super(message)
    this.name = 'ExportError'
    this.issues = issues
  }
}

/**
 * POST /api/media/export — 导出本体（byte-ownership P6）。
 * `seriesIds` 缺省 = 全库；`targetDir` 必须为空或不存在（后端校验，避免覆盖）。
 * 完备性闸口未过 → 422 + issue 清单（通过 ExportError.issues 暴露）。
 */
export async function exportMedia(
  seriesIds: number[] | undefined,
  targetDir: string,
): Promise<ExportBundleResult> {
  const body: { seriesIds?: number[]; targetDir: string } = { targetDir }
  if (seriesIds && seriesIds.length > 0) body.seriesIds = seriesIds
  const res = await fetch(`${mediaBase()}/api/media/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    let issues: SeriesExportReport[] | undefined
    try {
      const b = (await res.json()) as { error?: string; issues?: SeriesExportReport[] }
      if (b?.error) msg = b.error
      if (Array.isArray(b?.issues)) issues = b.issues
    } catch {
      /* 保留状态码文案 */
    }
    throw new ExportError(msg, issues)
  }
  return (await res.json()) as ExportBundleResult
}

/** BUG-1379 / G6：studio 逐文件上传的单条结果（字段与后端 UploadRunItem 同形）。 */
export interface StudioUploadItem {
  seriesId: number
  episodeId: number
  filename: string
  status: 'done' | 'failed'
  partsDone: number
  error?: string | null
}

export interface StudioUploadFailure {
  seriesId: number
  episodeId: number
  localPath: string
  reason: string
}

export interface StudioUploadResult {
  items: StudioUploadItem[]
  failures: StudioUploadFailure[]
}

/** BUG-1390：授权站点后台 OAuth 客户端管理页 SPA 路由。 */
export const OAUTH_ADMIN_CLIENTS_PATH = '/admin/settings/oauth'

/** BUG-1390：OAuth 授权状态。token 只在系统凭据库，前端只读状态与用户标识。 */
export interface OAuthConnectionState {
  connected: boolean
  user?: string
  baseUrl?: string
  /** 上次授权失败原因（如 access_denied / redirect_uri not allowed by the site）。 */
  error?: string
}

/** POST /api/oauth/connect 的返回：授权 URL 与本次回环回调地址。 */
export interface OAuthConnectStart {
  authorizeUrl: string
  connected: boolean
  baseUrl: string
  redirectUri?: string
}

/** GET /api/oauth/status — 读当前 OAuth 授权状态。 */
export async function oauthStatus(): Promise<OAuthConnectionState> {
  const res = await fetch(`${mediaBase()}/api/oauth/status`)
  if (!res.ok) return { connected: false }
  return (await res.json()) as OAuthConnectionState
}

/** POST /api/oauth/connect — 发起 PKCE 授权码流（引擎起回环监听、返回 authorizeUrl）。 */
export async function oauthConnect(baseUrl: string): Promise<OAuthConnectStart> {
  const res = await fetch(`${mediaBase()}/api/oauth/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl }),
  })
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const b = (await res.json()) as { error?: string }
      if (b?.error) msg = b.error
    } catch { /* 保留状态码文案 */ }
    throw new Error(msg)
  }
  return (await res.json()) as OAuthConnectStart
}

/** POST /api/oauth/disconnect — 撤销 token 并清凭据库。 */
export async function oauthDisconnect(): Promise<void> {
  const res = await fetch(`${mediaBase()}/api/oauth/disconnect`, { method: 'POST' })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
}

/**
 * POST /api/media/studio/upload — BUG-1390/1401：用已授权 token，不收账号密码；
 * 按 `seriesIds`/`episodeIds` 从媒体库直取原始字节，不再传导出目录（解耦）。
 * 两者均缺省 = 全库；`baseUrl` 缺省取已授权会话的站点地址（同源）。
 */
export async function studioUpload(body: {
  baseUrl?: string
  seriesIds?: number[]
  episodeIds?: number[]
}): Promise<StudioUploadResult> {
  const res = await fetch(`${mediaBase()}/api/media/studio/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const b = (await res.json()) as { error?: string }
      if (b?.error) msg = b.error
    } catch {
      /* 保留状态码文案 */
    }
    throw new Error(msg)
  }
  return (await res.json()) as StudioUploadResult
}

/**
 * 列出剧集。`tagId` 用于按标签筛剧集（TG 自动归档的 #标签 落在剧集上）；
 * `favorite=true` 只返回收藏的剧集（BUG-613「媒体库收藏」筛选入口）。
 */
export async function listSeries(
  tagId?: number | null,
  favorite?: boolean,
): Promise<MediaSeries[]> {
  const p = new URLSearchParams()
  if (tagId != null) p.set('tagId', String(tagId))
  if (favorite) p.set('favorite', '1')
  const qs = p.toString()
  const r = await request<{ items: MediaSeries[] }>(`/api/media/series${qs ? `?${qs}` : ''}`)
  return r.items ?? []
}

// ─────────────────── 批量整理（D24-A / BUG-311）───────────────────

/**
 * 模板预设项。mp3tag 风格模板变量：
 * `{剧名}` `{季}`/`{season}` `{集}`/`{episode}` `{集名}` `{来源}` `{日期}` `{ext}`，
 * 格式符如 `{season:02}`（零填充到总宽 2）。
 */
export interface OrganizePreset {
  id: string
  template: string
  label: string
}

/** 预览全表的一行（旧路径→新路径、冲突、动作）。 */
export interface OrganizeRow {
  itemId: number
  displayName: string
  sourcePath?: string | null
  targetPath: string
  /** link（同卷硬链接）/ copy（跨卷副本）/ skip（已就位）/ missing（无字节）/ blocked（失败）/ write（生成的文字产物） */
  action: string
  conflict: boolean
  note?: string | null
  /** 剧集级整理（BUG-469）的资产类型：video / image / text；条目级整理无此字段 */
  assetType?: string
}

export interface OrganizeSummary {
  total: number
  link: number
  copy: number
  skip: number
  missing: number
  blocked: number
  written: number
  failed: number
  /** 计划中的文字产物条数（剧集级 metadata 导出） */
  write?: number
}

export interface OrganizeReport {
  rows: OrganizeRow[]
  summary: OrganizeSummary
}

/**
 * 整理请求（预览与执行同一形状）。
 * `targetDir` 是用户指定的产物根目录；整理**绝不**修改 blob 或条目路径。
 */
export async function organizePreview(
  itemIds: number[],
  template: string,
  targetDir: string,
): Promise<OrganizeReport> {
  return request<OrganizeReport>('/api/media/organize/preview', {
    method: 'POST',
    body: JSON.stringify({ itemIds, template, targetDir }),
  })
}

/** 执行整理（幂等；产物登记为外部发布路径）。 */
export async function organizeApply(
  itemIds: number[],
  template: string,
  targetDir: string,
): Promise<OrganizeReport> {
  return request<OrganizeReport>('/api/media/organize/apply', {
    method: 'POST',
    body: JSON.stringify({ itemIds, template, targetDir }),
  })
}

export async function listOrganizePresets(): Promise<OrganizePreset[]> {
  const r = await request<{ presets: OrganizePreset[] }>('/api/media/organize/presets')
  return r.presets ?? []
}

/**
 * 剧集级整理请求（BUG-469）：以一部剧为单位、按资产类型（视频/图片/文字）分派目录。
 * 三组各自子模板，可整组关掉（只整视频）。安全边界同条目级整理：
 * 绝不改 blob / 条目路径；幂等；同名加序号；产物不是唯一字节源。
 */
export interface SeriesOrganizeReq {
  seriesId: number
  targetDir: string
  includeVideo: boolean
  includeImages: boolean
  includeText: boolean
  videoTemplate: string
  imageTemplate: string
  metadataFile?: string
}

/** 剧集级整理预览（只读，不碰磁盘）。 */
export async function organizeSeriesPreview(req: SeriesOrganizeReq): Promise<OrganizeReport> {
  return request<OrganizeReport>('/api/media/organize/series/preview', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/** 剧集级整理执行（幂等；产物登记为外部发布路径；metadata 为派生数据覆盖写）。 */
export async function organizeSeriesApply(req: SeriesOrganizeReq): Promise<OrganizeReport> {
  return request<OrganizeReport>('/api/media/organize/series/apply', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

// ── BUG-1120：媒体库整理（库内数据治理）──────────────────────────────────
// 与上面的发布层 organize**不是同一件事**：这里只改 media_series / media_episode
// 等索引行，绝不碰字节。preview 只读；apply 必须回传 planHash。

export type LibrarySortMode = 'episode' | 'source' | 'manual'

export interface LibraryOrganizeOrder {
  itemId: number
  season: number
  episodeNo: number
}

export interface LibraryOrganizeReq {
  seriesIds: number[]
  targetSeriesId: number
  targetTitle?: string
  confirmTitle: boolean
  sortMode: LibrarySortMode
  order?: LibraryOrganizeOrder[]
  /** 剧集主图（写 media_series.cover_item_id），非分集抽帧图 */
  coverItemId?: number | null
  /** 仅 apply 发送：preview 得到的 planHash */
  planHash?: string
}

export interface LibraryOrganizeEpisode {
  itemId: number
  title: string
  kind: string
  seriesId: number
  seriesTitle: string
  contentHash: string | null
  filePath: string | null
  source: string
  itemRef: string
  beforeSeason: number
  beforeEpisodeNo: number
  afterSeason: number | null
  afterEpisodeNo: number | null
  role: 'primary' | 'merged-source' | 'merged-image'
  conflict: boolean
}

export interface LibraryOrganizeImage {
  itemId: number
  ownerItemId: number
  beforeSeason: number
  beforeEpisodeNo: number
  afterSeason: number | null
  afterEpisodeNo: number | null
  kind: 'attached' | 'cover'
  moved: boolean
}

export interface LibraryOrganizeConflict {
  kind: 'same-hash' | 'same-episode-no' | 'no-bytes'
  contentHash: string | null
  filePath: string | null
  source: string | null
  itemRef: string | null
  itemIds: number[]
  detail: string
}

export interface LibraryOrganizeReport {
  planHash: string
  target: { seriesId: number; titleBefore: string; titleAfter: string }
  sources: { seriesId: number; title: string; episodeCount: number }[]
  episodes: LibraryOrganizeEpisode[]
  images: LibraryOrganizeImage[]
  conflicts: LibraryOrganizeConflict[]
  summary: {
    seriesBefore: number
    seriesAfter: number
    itemCount: number
    episodeCountBefore: number
    episodeCountAfter: number
    conflictCount: number
    titleBefore: string
    titleAfter: string
    coverItemIdBefore: number | null
    coverItemIdAfter: number | null
  }
  snapshotId?: string
  mergedAdded?: number
  mergedSkipped?: number
}

/** 只读预览：忽略 planHash，可反复调用。 */
export function libraryOrganizePreview(req: LibraryOrganizeReq): Promise<LibraryOrganizeReport> {
  return request<LibraryOrganizeReport>('/api/media/library/organize/preview', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/** 单事务执行：planHash 不一致 ⇒ 409；失败整体回滚。 */
export function libraryOrganizeApply(req: LibraryOrganizeReq): Promise<LibraryOrganizeReport> {
  return request<LibraryOrganizeReport>('/api/media/library/organize/apply', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/** 只读快照（人工恢复用，不做一键 undo）。 */
export function libraryOrganizeSnapshot(id: string): Promise<unknown> {
  return request<unknown>(`/api/media/library/organize/snapshot/${encodeURIComponent(id)}`)
}

export async function getSeries(id: number): Promise<MediaSeriesDetail> {
  return request<MediaSeriesDetail>(`/api/media/series/${id}`)
}

export async function createSeries(body: {
  title: string
  description?: string
  kind?: SeriesKind
  year?: number
}): Promise<{ id: number }> {
  const res = await request<{ id: number }>('/api/media/series', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  // 剧集目录是唯一真源：新建后必须让入库弹窗/剧集墙/侧栏计数同时失效，
  // 否则只有当前视图刷新，别处仍停在写前目录（2026-11-21 用户裁定）。
  invalidateCache()
  return res
}

export async function patchSeries(
  id: number,
  patch: {
    title?: string
    /** 介绍：`null` = 显式清空（后端 Option<Option<String>> 契约） */
    description?: string | null
    /**
     * 类型：必须是 `series` / `collection` / `album`。
     * BUG-258：后端对枚举外的值返回 422，脏值不再可能进列。
     */
    kind?: SeriesKind
    poster?: string | null
    /**
     * 年份：`null` = **显式清空**（后端 `Option<Option<i64>>` 契约）。
     * BUG-258：此前类型是 `year?: number`，「清空」与「缺省」不可区分 ——
     * 用户填错后永远改不掉，且前端在字段为空时干脆不发这个键。
     * 键**缺省**仍是「不改」，所以「没碰过这个字段」不会误清别人的值。
     */
    year?: number | null
    /**
     * 剧集主图：指定哪一条**内容条目**当封面（BUG-537）。
     *
     * `null` = **显式清除**（回退到自动推导：photo 优先 → 首集）；键缺省 = 不改。
     * 用条目 id 而不是 URL：封面要跟着内容走（换源/重抽帧后 URL 会变），
     * 且后端会校验它确实是本剧的分集条目 —— 脏引用进不了列。
     */
    coverItemId?: number | null
    /**
     * BUG-1300：video 封面取雪碧图的第几格（0-based）。
     * 必须与 `coverItemId` **同帧写入**；换条目不带本键时后端清掉旧帧，
     * `null` = 显式清空。键缺省 = 不改。
     */
    coverFrameIndex?: number | null
    /**
     * BUG-613：收藏标记（详情五角星 / 媒体库「收藏」筛选）。布尔没有「清空」态，
     * 键缺省 = 不改。
     */
    favorite?: boolean
  },
): Promise<{ ok: boolean }> {
  const res = await request<{ ok: boolean }>(`/api/media/series/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  // BUG-1123：写成功后统一失效 + 广播。放在 `patchSeries` 这个唯一出口，
  // 而不是各调用点各自回填：收藏（SeriesCard）与 TG 改名（TgPanel）此前
  // 只回填列表，详情缓存 `series:detail:<id>` 不失效、也不发 media-changed，
  // 先开详情再改就一直显示写前值。顺序：先失效、后广播（同 SSE 侧纪律）。
  invalidateCache()
  notifyMediaChanged()
  return res
}

/**
 * BUG-1195：删除剧集。默认只删条目（现状不变）；`deleteSource:true` 时连源与本地字节一起删。
 *
 * wire 形态：`DELETE /api/media/series/:id` body `{deleteSource:true}`（未勾选时**不发 body**，
 * 与旧后端保持完全兼容）。`request()` 由 body 派生 Content-Type，DELETE 带 body 合法。
 */
export async function deleteSeries(
  id: number,
  opts?: { deleteSource?: boolean },
): Promise<{ ok: boolean }> {
  const deleteSource = opts?.deleteSource === true
  const res = await request<{ ok: boolean }>(`/api/media/series/${id}`, {
    method: 'DELETE',
    ...(deleteSource ? { body: JSON.stringify({ deleteSource: true }) } : {}),
  })
  invalidateCache()
  return res
}

export async function setSeriesTags(id: number, tagIds: number[]): Promise<{ ok: boolean }> {
  const res = await request<{ ok: boolean }>(`/api/media/series/${id}/tags`, {
    method: 'PUT',
    body: JSON.stringify({ tagIds }),
  })
  invalidateCache()
  return res
}

/**
 * 按槽位加入单集（`episodeNo` 缺省 1 = S1E1）。
 *
 * BUG-129：槽位已被占用且未传 `overwrite: true` 时后端返回 **409**，不覆盖原条目。
 * 「加入剧集」请用 {@link appendEpisodes} —— 顺序追加，不挤占已有槽位。
 */
export async function addEpisode(
  seriesId: number,
  body: { itemId: number; season?: number; episodeNo?: number; overwrite?: boolean },
): Promise<{ id: number }> {
  return request(`/api/media/series/${seriesId}/episodes`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** 按顺序批量追加为连续集号 */
export async function appendEpisodes(
  seriesId: number,
  itemIds: number[],
  season = 1,
): Promise<{ added: number }> {
  return request(`/api/media/series/${seriesId}/episodes/append`, {
    method: 'POST',
    body: JSON.stringify({ itemIds, season }),
  })
}

/**
 * 合并剧集：把 `sourceId` 的全部分集并入 `seriesId` 并**删除源剧集**。
 *
 * 处置**全自动**（BUG-407 / BUG-408），没有手动「保留 / 删除」：
 *  - 同季同集号、或视频内容 hash 相同 ⇒ 判为**同一集**，归并为「一集多源」，
 *    **不占新集号**（结果里的 `mergedSameEpisode` 就是这批）；
 *  - 两侧 hash 都有且不同 ⇒ 差异视频 ⇒ 各自保留，续编新集号（`added`）；
 *  - 标题 / 介绍 / 封面 / 年份取「有值侧」，空值不覆盖已有值；
 *  - 只有「同一条目（item_id）已在目标同季」才进 `skipped`，且**必须**呈现给用户。
 */
export async function mergeSeries(seriesId: number, sourceId: number): Promise<MergeResult> {
  const res = await request<MergeResult>(`/api/media/series/${seriesId}/merge`, {
    method: 'POST',
    body: JSON.stringify({ sourceId }),
  })
  invalidateCache()
  return res
}

/**
 * 合并**多个**剧集（BUG-186）：把 `sourceIds` 里每个源剧集的**全部分集**并入 `targetId`
 * 并**删除**这些源剧集。
 *
 * 后端契约：`POST /api/media/series/:targetId/merge`，body `{ "sourceIds": [12, 13] }`。
 * 与单源的 `mergeSeries`（`{ sourceId }`）**并存**：后者仍被剧集内页对话框使用，不得破坏。
 *
 * 同集归并语义与单源版**逐字一致**（两版共用引擎的 `merge_one_source_in_tx`，
 * 见 `mergeSeries` 的说明）。
 *
 * 多源在**同一事务**里全成或全滚 —— 所以前端必须**只发这一个请求**：
 * 在前端循环调单源端点会丢掉原子性（中途失败会留下「合了一半」的中间态）。
 */
export async function mergeSeriesMulti(
  targetId: number,
  sourceIds: number[],
): Promise<MergeResult> {
  const res = await request<MergeResult>(`/api/media/series/${targetId}/merge`, {
    method: 'POST',
    body: JSON.stringify({ sourceIds }),
  })
  invalidateCache()
  return res
}

/**
 * 剧集级「补缺」（BUG-261）：一次请求把这部剧所有无字节分集的可缓存来源入队。
 *
 * 走引擎原子端点（本仓规约：批量操作禁止前端循环调单条 —— 10 集全缺的剧集
 * 必须是 1 次点击 + 1 个 HTTP 请求，而不是 10 次循环）。无任何可缓存来源的
 * 缺失集由后端回传 `skipped` 明细（带原因），前端照数透出，不静默。
 */
export function recacheSeriesMissing(seriesId: number): Promise<RecacheMissingResult> {
  return request(`/api/media/series/${seriesId}/recache-missing`, { method: 'POST' })
}

/**
 * 剧集级**按组清单真缺口**补缓存（D22-A② / BUG-296）：`POST /api/media/series/:id/recache-gap`。
 *
 * 与 `recacheSeriesMissing` 的分工：后者只收**已存在但无字节**的分集；本函数收组清单里
 * **未编入的序号**（含「连条目都没有」的 `missing` 与「已登记未编入」的
 * `registered_unslotted`），且**排除挂图**（图集是设计不是缺口）。
 */
export function recacheSeriesGap(
  seriesId: number,
): Promise<{ enqueued: number; groups: number }> {
  return request(`/api/media/series/${seriesId}/recache-gap`, { method: 'POST' })
}

/**
 * 剧集级**组清单**（D22-A② / BUG-296）：序号全集 + 每条状态 + 真缺口。
 *
 * 「缺集灰条」的数据源 —— 它比 `missingCount`（无字节分集数）更完整：
 * 后者只数**已存在**的分集，前者还能报出**连条目都没有**的缺失序号
 * （BUG-296 的核心态：`media_item` 有行但无槽位 / 完全没有行）。
 * 剧集不存在 ⇒ 404。
 */
export function getSeriesManifest(seriesId: number): Promise<GroupManifest> {
  return request(`/api/media/series/${seriesId}/manifest`)
}

/** 一条「整理」计划项（BUG-704） */
export interface SeriesNormalizePlan {
  applied: boolean
  /**
   * **恒为空数组**（BUG-729）：归并规则已整条删除。
   *
   * 字段留在契约里只为兼容，不代表能力存在 —— 任何界面都**不得**再渲染它，
   * 否则就是继续向用户承诺一个被判定为「事实错误」的操作。
   */
  merged: Array<{ fromEpisodeNo: number; intoEpisodeNo: number; itemId: number }>
  titles: Array<{ episodeNo: number; before: string; after: string }>
  /**
   * BUG-747：集号重排（槽位号与内容解析出的集号不一致时改回）。
   *
   * 只在「本季每集都能解析出集号、且恰为 1..N 的一个排列」时产生 ——
   * 判据严格是有意的：合并来源的标题常带**别的剧**的集号，宽松排序会把用户排好的内容整体推移。
   * 非破坏性：只改槽位号，不动字节、不删条目。
   */
  renumber: Array<{ episodeId: number; before: number; after: number }>
  paths: Array<{ episodeNo: number; status: 'missing' | 'absolute' | 'ok' }>
}

/**
 * 全库「重复内容清理」计划（BUG-703）。
 *
 * 三类（判据见 `orig-media/src/media.rs::dedupe_content`）：
 * - `same_episode`：同一集挂了 ≥2 份同 hash 的内容 ⇒ 留一份、其余解挂；
 * - `orphan`：同 hash 组里没有任何分集引用的条目 ⇒ 删行；
 * - `cross`：同 hash 各自是**不同集**的主源 ⇒ **只报告**（删了等于删集）。
 */
export interface MediaDedupePlan {
  applied: boolean
  actions: Array<{
    hash: string
    kind: 'same_episode' | 'orphan'
    itemId: number
    keepItemId: number
    title: string
    ref: string
    episodeId?: number
    seriesId?: number
    seriesTitle?: string
    episodeNo?: number
    deleteItem: boolean
  }>
  cross: Array<{
    hash: string
    items: Array<{ itemId: number; title: string; seriesTitle: string; episodeNo: number }>
  }>
  removedLinks: number
  removedItems: number
}

/**
 * 全库「重复内容清理」（BUG-703）：`apply = false` 预览 / `true` 真写。
 *
 * 用户 2026-11-02：「内容第二次依然重新下载……反复进行过度下载缓存」，
 * 补正后划清边界 —— 下载前算不出 hash 属正常，**下载后要能去重、要能清冗余**。
 * 与剧集级「整理」同一纪律：先预览给用户看「会删哪些」，确认后才 apply。
 */
export function dedupeMediaContent(apply: boolean): Promise<MediaDedupePlan> {
  return request('/api/media/dedupe', {
    method: 'POST',
    body: JSON.stringify({ apply }),
  })
}

/**
 * 剧集「整理」（BUG-704）：统一集标题、报告路径异常。
 *
 * BUG-729：**不再归并**。原先「`origin_episode_no` 与同季某集号相同 ⇒ 并回去」
 * 的规则被用户判定为事实错误（那是来源坐标，不是错编的证据），已整条删除。
 *
 * `apply = false` 只算计划（一行不写库），`true` 才真写。界面必须走「先预览、
 * 用户确认再 apply」两步 —— 这是会改用户数据的基础动作，不允许一键直接落库。
 */
export function normalizeMediaSeries(
  seriesId: number,
  apply: boolean,
): Promise<SeriesNormalizePlan> {
  return request(`/api/media/series/${seriesId}/normalize`, {
    method: 'POST',
    body: JSON.stringify({ apply }),
  })
}

/**
 * 换主图「其他图片」层的一条候选（BUG-730）—— **它是一张图，不是一集**。
 *
 * `owner*` 只是「这张图在别处被谁用过」，用来让用户认出它来自哪部剧；
 * 散图（没挂到任何分集）三个字段全为 `null`。
 */
export interface CoverPickCandidate {
  itemId: number
  /** 条目自己的标题 —— 只作悬浮提示，**不当卡片主文案**（常是消息正文/集名） */
  title: string
  /** 内容类型（BUG-960 A）：`photo` 走 `/thumb` 原图，`video` 走 sprite 中间帧。 */
  kind: 'photo' | 'video' | string
  ownerSeriesId: number | null
  ownerSeriesTitle: string | null
  ownerEpisodeNo: number | null
}

/**
 * 换主图「其他图片」层的候选（BUG-730）：只出**能显示**的图。
 *
 * 不能拿 `listMediaItems({kind:'photo'})` 顶替：那里 `seriesId` 只从 `media_episode`
 * 派生，图片的 `seriesId` 恒为 `null` ⇒ 「不是本剧」的过滤形同虚设（用户报的
 * 「显示的是所有图片」）。服务端已排除本剧自己用过的图与没有字节的图。
 */
export function listCoverCandidates(
  seriesId: number,
  limit = 300,
  offset = 0,
): Promise<{ items: CoverPickCandidate[] }> {
  return request(`/api/media/series/${seriesId}/cover-candidates?limit=${limit}&offset=${offset}`)
}

/** 人工**拆剧**结果（D22-A⑥ / BUG-292 误并出口） */export interface SplitSeriesResult {
  /** 拆出的新（手工）剧集 id */
  newSeriesId: number
  /** 实际搬移的分集数 */
  moved: number
}

/**
 * 人工**拆剧**（D22-A⑥）：把误并进同一部剧的若干条目移入**新建手工剧集**。
 *
 * 组键统一（D22-A①）后同一频道同名相册幂等同一部，误并的唯一出口就是这个动作
 * （合并的逆操作，不做自动冲突弹窗）。拆出的新剧集 `source_key = NULL`（手工剧集），
 * 否则自动路径会按 key 并回来；源剧集保留其余条目、被搬走的条目记墓碑（不复活）。
 */
export async function splitMediaSeries(
  seriesId: number,
  itemIds: number[],
  title: string,
  target?: { seriesId: number; episodeNo: number },
): Promise<SplitSeriesResult> {
  const body: Record<string, unknown> = { itemIds, title }
  if (target) {
    body.targetSeriesId = target.seriesId
    body.targetEpisodeNo = target.episodeNo
  }
  const rep = await request<SplitSeriesResult>(`/api/media/series/${seriesId}/split`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  // BUG-1174：拆剧新建了目标剧、搬走了分集，写后必须失效 + 广播，闭合 BUG-1171
  // 建立的「写 → invalidate → media-changed → 订阅者重取」链；此前只靠调用点
  // onChanged→refreshAll 的条件分支，非本面板消费者（播放器侧栏 useSeriesDetail）收不到。
  invalidateCache()
  notifyMediaChanged()
  return rep
}

/** BUG-771 切片 B：把某个条目（主条目或备用来源）移动到指定剧集的指定槽位。 */
export interface MoveItemToSlotResult {
  targetEpisodeId: number
  becameSecondary: boolean
  removedSourceEpisodes: number
}
/** BUG-1128：重归请求的可检索 id（同会话内单调），与后端日志的 item/target 一起构成一条可追链。 */
let moveSlotSeq = 0

export async function moveItemToSlot(
  itemId: number,
  targetSeriesId: number,
  targetEpisodeNo: number,
  targetSeason = 1,
): Promise<MoveItemToSlotResult> {
  const reqId = `mvslot-${Date.now().toString(36)}-${++moveSlotSeq}`
  // 延迟 import 避免 appTrace 与 api 层形成加载环；trace 失败绝不阻断主流程。
  const emit = async (ev: string, data: Record<string, unknown>) => {
    try {
      const { trace } = await import('../lib/appTrace')
      trace(ev, { reqId, itemId, targetSeriesId, targetEpisodeNo, targetSeason, ...data })
    } catch {
      /* 诊断设施不可反过来打断重归 */
    }
  }
  await emit('move-slot.request', {})
  try {
    const rep = await request<MoveItemToSlotResult>(`/api/media/item/${itemId}/move-to-slot`, {
      method: 'POST',
      body: JSON.stringify({
        targetSeriesId,
        targetSeason,
        targetEpisodeNo,
      }),
    })
    await emit('move-slot.ok', { targetEpisodeId: rep.targetEpisodeId })
    // BUG-1174：与 splitMediaSeries 同款写后收尾。移到指定集改变归属/槽位后，
    // 详情 state 与 fetchCache 必须失效并由 media-changed 驱动重取，不能只靠
    // 调用点 onChanged→refreshAll 的条件分支（view==='seriesDetail' 才刷）。
    invalidateCache()
    notifyMediaChanged()
    return rep
  } catch (e) {
    const err = e as Error & { code?: string; status?: number }
    await emit('move-slot.fail', { status: err.status ?? null, code: err.code ?? null, message: err.message })
    throw e
  }
}

/**
 * 改单集：标题 / 介绍 / **槽位**（季号与集号）。
 *
 * 集号允许任意值（2、3…不必从 1 连续）；若目标槽已被同剧另一条占用，后端会**对调**
 * 两条的槽位（不会 409）—— 所以「把第 3 集改成第 2 集」的结果是两条互换位置。
 */
export async function patchEpisode(
  id: number,
  patch: {
    /**
     * 标题：`null` = **显式清空**（集可以没有标题 —— 剧集已经有名称了，见 BUG-200）。
     * 省略字段 = 不改；空串会被引擎归一化成清空。
     */
    title?: string | null
    /** 介绍：`null` = 显式清空（与剧集介绍同一契约） */
    description?: string | null
    season?: number
    episodeNo?: number
    /** 合集范围终点：`null` = 改回单集 */
    episodeNoEnd?: number | null
    /**
     * BUG-753 多段跳过（不播区间列表，内容绝对秒）。
     * `null` = 显式清空**该来源**；省略字段 = 不改；数组 = 整组替换（后端归一化、合并重叠）。
     * 作用域由 `skipSourceItemId` 指定（缺省 = 本集主条目）。
     */
    skipSegments?: { start: number; end: number }[] | null
    /**
     * BUG-753 这组跳过区间作用于**哪个播放来源**（`EPISODE.sourceItemId`）。
     * 缺省 = 主条目（向后兼容）；显式给出时必须是本集的来源，否则后端 422。
     */
    skipSourceItemId?: number
    /**
     * BUG-709：本集主图（条目 id）。`null` = **显式清除**（回到默认解析：
     * 挂图首张 → raw 原始帧）；省略字段 = 不改。
     */
    posterItemId?: number | null
    /**
     * BUG-1215 L2：本集主图取该视频条目的第几帧（0-based）。
     * `null` = 回到中间帧；省略 = 不改。换条目时后端会自动清空旧帧号。
     */
    posterFrameIndex?: number | null
  },
): Promise<{ ok: boolean }> {
  // BUG-1236：与 patchSeries 同一出口纪律 —— 换本集主图后详情缓存必须失效 + 广播，
  // 否则重开详情仍显示写前画面（用户报「换了没反应」）。顺序同 patchSeries：先失效后广播。
  const res = await request<{ ok: boolean }>(`/api/media/episodes/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  invalidateCache()
  notifyMediaChanged()
  return res
}

/** 挂条目为某集的备用来源（BUG-039：同一集多缓存来源；幂等） */
export function attachEpisodeSource(episodeId: number, itemId: number): Promise<{ ok: boolean }> {
  return request(`/api/media/episodes/${episodeId}/sources`, {
    method: 'POST',
    body: JSON.stringify({ itemId }),
  })
}

/**
 * BUG-657A：由「不播区间」(`skipSegments`，内容绝对秒) + 真源时长 `duration`
 * 逆算出「可播区间」(`playedSegments` = 全集 − 跳过区间)。
 *
 * 与后端 `SkipSegment::normalize` 对齐：过滤 `end<=start`、钳制 `[0, duration]`
 * （`duration` 缺失/非正时用 `Infinity` 即不钳上界，播放器按真实时长再钳）、
 * 升序、合并重叠/相邻。随后取补集得到可播区间。
 *
 * 单一真源：播放器钳制、进度条暗带、合并连播时间轴长度、编辑器预览全部复用本函数，
 * 杜绝「跳过区间」与「可播区间」双份计算漂移。
 */
export function computePlayedSegments(
  skipSegments: { start: number; end: number }[] | null | undefined,
  duration: number | null | undefined,
): { start: number; end: number }[] {
  const dur = duration != null && duration > 0 ? duration : Infinity
  // 1) 归一化不播区间
  const gaps: { start: number; end: number }[] = []
  if (skipSegments && skipSegments.length) {
    const norm = skipSegments
      .filter((g) => g.end > g.start)
      .map((g) => ({
        start: Math.max(0, Math.min(g.start, dur)),
        end: Math.max(0, Math.min(g.end, dur)),
      }))
      .filter((g) => g.end > g.start)
      .sort((a, b) => a.start - b.start)
    for (const g of norm) {
      const last = gaps[gaps.length - 1]
      if (last && g.start <= last.end) last.end = Math.max(last.end, g.end)
      else gaps.push({ ...g })
    }
  }
  // 2) 取补集 = 可播区间
  const played: { start: number; end: number }[] = []
  let cursor = 0
  for (const g of gaps) {
    if (g.start > cursor) played.push({ start: cursor, end: g.start })
    cursor = Math.max(cursor, g.end)
  }
  if (cursor < dur) played.push({ start: cursor, end: dur })
  return played
}

/**
 * BUG-753：取某**播放来源**的跳过区间（不播区间）。
 *
 * 单一入口 —— 播放器、合并时间轴、编辑器全部走这里，杜绝「各处自己 find」的漂移。
 * 查不到该来源 ⇒ 该来源全集可播（返回空数组，不是 undefined）。
 */
export function episodeSkipSegments(
  ep: { skipSegmentsBySource?: { itemId: number; skipSegments: { start: number; end: number }[] }[] } | null | undefined,
  itemId: number | null | undefined,
): { start: number; end: number }[] {
  if (!ep || itemId == null) return []
  const hit = ep.skipSegmentsBySource?.find((s) => s.itemId === itemId)
  return hit ? hit.skipSegments : []
}

/**
 * BUG-657A：可播轴（跳过区间已被压缩掉）上的「已播秒数」→ 内容绝对秒。
 * 合并连播全局时间轴与单集可播区间共用：给定在本集可播轴上的偏移 `axisSec`
 * （0..本集可播总长），返回对应的内容绝对秒（落在可播区间内）。
 */
export function playedAxisToContent(
  played: { start: number; end: number }[],
  axisSec: number,
): number {
  let acc = 0
  for (const p of played) {
    const len = p.end - p.start
    if (axisSec <= acc + len) return p.start + Math.max(0, axisSec - acc)
    acc += len
  }
  const last = played[played.length - 1]
  return last ? last.end : axisSec
}

/** 主备切换：itemId 必须已是该集备用源；原主条目降级为备用 */
export function switchEpisodeSource(episodeId: number, itemId: number): Promise<{ ok: boolean }> {
  return request(`/api/media/episodes/${episodeId}/sources/primary`, {
    method: 'POST',
    body: JSON.stringify({ itemId }),
  })
}

/**
 * 摘除备用源。默认只摘关联、内容保留（`deleteLocal` 省略/false）。
 * BUG-1087：`deleteLocal=true` = 受控删除本地字节+条目 —— 后端先确认该 item
 * 不再被任何集引用才动手，否则 422（不会制造死链）。
 */
export function detachEpisodeSource(
  episodeId: number,
  itemId: number,
  deleteLocal = false,
): Promise<{ ok: boolean; localDeleted: boolean; bytesRemoved?: boolean; bytesError?: string }> {
  const q = deleteLocal ? '?deleteLocal=1' : ''
  return request(`/api/media/episodes/${episodeId}/sources/${itemId}${q}`, { method: 'DELETE' })
}

/**
 * 挂图（BUG-168）：**replace-all** —— 按 itemIds 顺序重写该集的图片位。
 * 只收 photo 条目（非 photo 后端 422，附明细）；集不存在 404。
 * 追加语义由调用方组合：把既有挂图与新选的一起下发。
 */
export function attachEpisodeImages(
  episodeId: number,
  itemIds: number[],
): Promise<{ ok: boolean; attached: number }> {
  return request(`/api/media/episodes/${episodeId}/images`, {
    method: 'POST',
    body: JSON.stringify({ itemIds }),
  })
}

/** 摘除一张挂图（幂等；removed:0 = 本来就没挂，调用方如实提示） */
export function detachEpisodeImage(
  episodeId: number,
  itemId: number,
): Promise<{ ok: boolean; removed: number }> {
  return request(`/api/media/episodes/${episodeId}/images/${itemId}`, { method: 'DELETE' })
}

// ────────────── 集的统一挂载读模型（D1=B 第一步）──────────────

/**
 * 挂载角色。
 *
 * `segment`（一集拆成多个视频片段）**当前无表承载、不会产出行** ——
 * 它在这里先占位，是为了第二步落地片段时**前端无需再改一次**。
 */
export type EpisodeBindingRole = 'main' | 'alternate' | 'image' | 'segment'

/**
 * 一项「集 ↔ 条目」挂载。
 *
 * 这是把「主条目 / 备用源 / 挂图」收敛后的**唯一**读结构：
 * 前端不再需要知道「角色 = 哪张表」，只按 `role` 分派即可。
 */
export interface EpisodeBinding {
  itemId: number
  role: EpisodeBindingRole
  /** 角色内排序位：`main`/`alternate` 恒 0；`image` = sort_no；`segment` = 播放序 */
  seq: number
  title?: string | null
  kind?: MediaKind | null
  /** 条目来源（'local' / 'tg'） */
  source?: string | null
  /**
   * 条目来源标识（本地路径 / TG `chat:msg`）。
   *
   * **内部标识**：只可用于诊断或「复制坐标」这类显式动作，
   * **不得常驻界面**（BUG-148：实现约束 ≠ 产品信息）。
   */
  ref?: string | null
  poster?: string | null
  duration?: number | null
}

/**
 * `GET /api/media/episodes/:id/bindings` — 集的统一挂载读模型（纯只读）。
 *
 * 后端 UNION 现有三张表后按「主 → 备用源 → 挂图」有序返回；不搬迁任何行。
 * 集不存在 → 404。
 */
export function listEpisodeBindings(
  episodeId: number,
): Promise<{ items: EpisodeBinding[] }> {
  return request(`/api/media/episodes/${episodeId}/bindings`)
}

/**
 * 剧集内换位：与同季相邻的一集交换槽位。
 *
 * `moved: false` = 已在边界（没有相邻分集）——**如实回报**，让界面提示而不是假装成功。
 */
export async function moveEpisode(
  id: number,
  dir: 'up' | 'down',
): Promise<{ ok: boolean; moved: boolean }> {
  return request(`/api/media/episodes/${id}/move`, {
    method: 'POST',
    body: JSON.stringify({ dir }),
  })
}

export async function deleteEpisode(id: number): Promise<{ ok: boolean }> {
  return request(`/api/media/episodes/${id}`, { method: 'DELETE' })
}

// ────────────────── 标签 ──────────────────

/**
 * 单标签名字符数上限（BUG-259）。与后端 `orig-media/src/media.rs::MAX_TAG_CHARS`
 * 同一取值，跨栈一致性由 `scripts/verify_zero_259_tag_limit.py` 对账。
 *
 * 计数口径必须对齐 Rust `chars().count()`：`String.length` 数的是 UTF-16 单元，
 * 一个 emoji 会算成 2；用 `Array.from` 按 Unicode 码点计数才与后端判据一致。
 */
export const MAX_TAG_CHARS = 64

export function tagNameTooLong(name: string): boolean {
  return Array.from(name.trim()).length > MAX_TAG_CHARS
}

/** 所有写入口共用的兜底：UI 已禁用时不会走到这里，防止程序化调用绕过。 */
function assertTagName(name: string): void {
  if (tagNameTooLong(name)) {
    throw new Error(`tag name exceeds ${MAX_TAG_CHARS} chars`)
  }
}

export async function listTags(): Promise<MediaTag[]> {
  const r = await request<{ items: MediaTag[] }>('/api/media/tags')
  return r.items ?? []
}

/** 重名幂等：已存在则返回既有 id */
export async function createTag(name: string, color?: string): Promise<{ id: number }> {
  assertTagName(name)
  return request('/api/media/tags', { method: 'POST', body: JSON.stringify({ name, color }) })
}

/** BUG-1274（WM10）：自定义标记项列表（含 0 计数项）。 */
export async function listMarks(): Promise<MediaMark[]> {
  const r = await request<{ items: MediaMark[] }>('/api/media/marks')
  return r.items ?? []
}

/** 重名幂等：已存在则返回既有 id（大小写不敏感，由后端保证）。 */
export async function createMark(name: string, color?: string): Promise<{ id: number }> {
  return request('/api/media/marks', { method: 'POST', body: JSON.stringify({ name, color }) })
}

export async function deleteMark(id: number): Promise<{ ok: boolean }> {
  return request(`/api/media/marks/${id}`, { method: 'DELETE' })
}

// ---- BUG-1250 水印黑名单标识（与标记/标签零共享）----

/** 水印名单项（全局文字规则，三态：black/white/middle）。 */
export interface WatermarkBlacklistItem {
  id: number
  text: string
  state: WatermarkListRuleState
  createdAt: number
}

export async function listBlacklist(): Promise<WatermarkBlacklistItem[]> {
  const r = await request<{ items: WatermarkBlacklistItem[] }>('/api/media/watermark-blacklist')
  return r.items ?? []
}

/** 重名幂等（后端 ASCII 大小写折叠查重并更新态）；空白/纯标点 422。 */
export async function addBlacklist(
  text: string,
  state: WatermarkListRuleState = 'black',
): Promise<{ id: number }> {
  return request('/api/media/watermark-blacklist', {
    method: 'POST',
    body: JSON.stringify({ text, state }),
  })
}

/** 只改名单条目的三态；不识别、不写 verdict（BL2）。 */
export async function patchWatermarkListState(
  id: number,
  state: WatermarkListRuleState,
): Promise<{ ok: boolean; state: WatermarkListRuleState }> {
  return request(`/api/media/watermark-blacklist/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ state }),
  })
}

export async function deleteBlacklist(id: number): Promise<{ ok: boolean }> {
  return request(`/api/media/watermark-blacklist/${id}`, { method: 'DELETE' })
}

export async function patchTag(
  id: number,
  patch: { name?: string; color?: string },
): Promise<{ ok: boolean }> {
  if (patch.name !== undefined) assertTagName(patch.name)
  return request(`/api/media/tags/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
}

export async function deleteTag(id: number): Promise<{ ok: boolean }> {
  return request(`/api/media/tags/${id}`, { method: 'DELETE' })
}

// ────────────────── 本地扫描 ──────────────────

export async function scanDirectory(path: string, max = 5000): Promise<ScannedFile[]> {
  const r = await request<{ items: ScannedFile[] }>('/api/media/scan', {
    method: 'POST',
    body: JSON.stringify({ path, max }),
  })
  return r.items ?? []
}
