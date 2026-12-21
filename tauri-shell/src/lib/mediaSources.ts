import { Archive, FileText, Film, Image as ImageIcon, Music, type LucideIcon } from 'lucide-react'
/**
 * 媒体库「来源抽象层」。
 *
 * 设计意图（用户 2026-09-23 拍板）：媒体库是管理「下载后内容」的中心，TG 只是诸多
 * 来源之一（监控/下载源）。库本身**完全不感知任何具体来源**——它只认识：
 *   1. 一个可扩展的「来源类型」字符串（`media_item.source`：tg / oss / s3 / netdisk / local）；
 *   2. 一个统一的 `SourceAdapter` 抽象接口。
 * 新增来源 = 在下方注册一个 adapter，媒体库代码零改动。这是 BUG-098「TG 概念不进资产域」
 * 的前端落地：TG 的全部知识封死在本文件内，外部只看到接口。
 *
 * 注意：本文件是**唯一** import TG 模块（`api/tg`、`api/tauri`、`lib/tgmedia`）的地方。
 * `MediaLibraryPanel` / `MediaCard` / `SeriesDetail` 等媒体库组件只允许 import 本文件，
 * 不得再碰 `lib/tgmedia`（即使只是通用格式化工具，也已在本文件 re-export，统一从这里取）。
 */
import { clearCacheItem, enqueueCacheTask, tgDiag } from '../api/tg'
import { t } from '../i18n'
import type { TgCacheTask } from '../types'
import { ensureDaemon } from '../api/tauri'
import { TG_PLUGIN_ID, restartPlugin } from '../api/daemon'
import { getLibraryStats } from '../api/media'
import { cacheKey, cached, invalidateCache } from './fetchCache'
import { formatBytes } from './utils'
import {
  coverFit,
  fmtDate,
  fmtDuration,
  fmtSize,
  hasMediaBytes,
  isRawFileName,
  parseTgRef,
} from './tgmedia'

export type SourceType = 'tg' | 'oss' | 's3' | 'netdisk' | 'local'

export interface SourceAdapter {
  type: SourceType
  /** 展示名 i18n 键（见 locales 的 `source.*`） */
  labelKey: string
  /** 是否支持「原路重新缓存」（只有来源本身就是下载地址的才支持） */
  canRecache: boolean
  /** 重新缓存：把 ref 交回来源后端重新拉取字节 */
  recache(ref: string): Promise<void>
  /** 后端健康探活 */
  health(): Promise<boolean>
  /** 确保来源后端可用（如 TG 需先登录） */
  ensureAvailable(): Promise<void>
  /** 解析来源内定位符（TG 为 chat:msg）；不支持返回 null */
  parseRef?(ref: string): { chatId: number; messageId: number } | null
}

/**
 * TG 适配器：当前唯一实装。OSS / S3 / 网盘 后续按同形状接入——
 * 各自实现 `SourceAdapter` 并注册到 ADAPTERS 即可，媒体库零改动。
 */
const tgAdapter: SourceAdapter = {
  type: 'tg',
  labelKey: 'source.tg',
  canRecache: true,
  async recache(ref: string) {
    const tg = parseTgRef(ref)
    if (!tg) throw new Error(t('source.notChatMsg'))
    await enqueueCacheTask({ chatId: tg.chatId, messageIds: [tg.messageId] })
  },
  /**
   * 探的是**可用性**，不是进程存活。
   *
   * `GET /health` 只要进程在就 200 —— 于是「orig-tg 在跑但 TG 没连上（未登录/离线调试/
   * 连接失败）」会被判成健康，媒体库据此给出「重新缓存」活按钮，用户点了才吃一个 503。
   * 判「能不能原路取回字节」必须问 `/api/tg/diag` 的 `available`：它才是 TG 客户端
   * 真实可用与否的真值（未登录 / MTProto 断连时 false，并带 `unavailable_reason`）。
   */
  async health() {
    try {
      // 走读缓存（BUG-239 根因 4）：存活态在一次会话内复用一份，`alive` 翻转 /
      // 切走再回都不重发 `/api/tg/diag`。**为什么能缓存而不失真**：这是一次
      // 「能不能原路取回字节」的**粗粒度**判断，缓存里的 `available` 至多让入口
      // 短暂偏保守（点了重缓存才吃 503）；而它偏乐观的代价由用户点「重连」兜底
      // ——`probeRecacheBackends(true)` 会强制失效本 key 拿实时结果。
      const d = await cached(cacheKey.tgDiag(), () => tgDiag())
      return Boolean(d.available)
    } catch {
      return false
    }
  },
  /**
   * 「确保来源可用」= **请 daemon 重启它托管的 orig-tg**（BUG-178）。
   *
   * 以前这里调桌面壳的 `ensureTg()` 自己 spawn 进程，与 daemon 形成两个主人。
   * 现在前端只发请求、daemon 执行。
   */
  async ensureAvailable() {
    await restartPlugin(TG_PLUGIN_ID)
  },
  parseRef(ref) {
    return parseTgRef(ref)
  },
}

const ADAPTERS: Record<string, SourceAdapter> = { tg: tgAdapter }

/**
 * 来源可能为 null/undefined（分集、条目在旧数据里可能没有来源）——统一按「本地」处理：
 * 本地来源没有可重新拉取的地址，行为与「不支持重缓存」一致，不抛错、不崩渲染。
 */
export function getSourceAdapter(source?: string | null): SourceAdapter | null {
  return source ? (ADAPTERS[source] ?? null) : null
}

/** 该来源是否支持原路重新缓存（媒体库据此禁用「重新缓存」入口，而非静默失败） */
export function canRecacheFromSource(source?: string | null): boolean {
  return getSourceAdapter(source)?.canRecache ?? false
}

/**
 * 集级「可缓存」判据（BUG-261）：这一集是否仍有**任一**可用来源。
 *
 * 优先信引擎下发的 `hasRecacheableSource`（主源 tg 有 ref，或任一备用源 tg ⇒ true；
 * 判据与字节态无关 —— 无字节的 TG 来源正是「要缓存」的对象）。字段缺失
 * （老后端 / 本地构造的假数据）时回退本地推导，**不再**绑死「当前主源」：
 * 主源 local、备用源 tg 的集同样可缓存（那正是 BUG-261 现象 3 的潜伏缺陷形态）。
 */
export function canRecacheEpisode(
  ep:
    | {
        hasRecacheableSource?: boolean
        source?: string | null
        ref?: string | null
        sources?: Array<{ source?: string | null; ref?: string | null }> | null
      }
    | null
    | undefined,
): boolean {
  if (!ep) return false
  if (typeof ep.hasRecacheableSource === 'boolean') return ep.hasRecacheableSource
  return episodeRecacheCandidates(ep).length > 0
}

/**
 * 收集一集**可缓存来源**候选（主源优先、备用源次之；只收「适配器支持重取且
 * ref 非空」的来源）。缓存下发用第一个候选：「有字节可切换、无字节可缓存」
 * 用的是同一个 ref 集合，不再要求用户先「切换来源」再重缓存（BUG-261）。
 */
export function episodeRecacheCandidates(
  ep:
    | {
        source?: string | null
        ref?: string | null
        sources?: Array<{ source?: string | null; ref?: string | null }> | null
      }
    | null
    | undefined,
): Array<{ source: string; ref: string }> {
  if (!ep) return []
  const out: Array<{ source: string; ref: string }> = []
  const push = (source?: string | null, ref?: string | null) => {
    if (source && ref && ref.trim() && canRecacheFromSource(source)) {
      out.push({ source, ref })
    }
  }
  push(ep.source, ep.ref)
  for (const s of ep.sources ?? []) push(s.source, s.ref)
  return out
}

/**
 * 集级缓存任务态判别（BUG-279）——与字节态（hasMediaBytes，lib/tgmedia.ts）分别
 * 判定后再合并：**任务态只答「它在队列 / 正在下 / 上次失败（原因）/ 被取消 /
 * 已完成但无字节」，不答「有没有字节」**。
 *
 * - `task === null` ⇒ `no-task`：这条视频从未入队 / 记录已删（与「失败 / 取消」严格区分）。
 * - `done` ⇒ `no-task`：**任务已经结束，没有「任务态」可说了**。
 *   ★ BUG-977（用户 2026-11-13「逻辑完全不对. 缓存了没法播放.」）：旧实现在这里
 *   无条件返回 `done-no-bytes`（「缓存完成但无内容」），函数签名根本不接收字节事实 ——
 *   把「记录说完成」硬编码成「现在没有内容」，于是常驻选集行直出一句自相矛盾的
 *   红字，而字节真值另有出处。按 BUG-132 的裁定，**字节真值只有一个**
 *   （`hasMediaBytes` / 后端 `probe_cached_bytes`），任务记录只解释「为什么还没有字节」，
 *   不能反过来断言「没有字节」。`done` + 无字节 ⇒ 事实就是「未缓存」，由字节判据直说。
 *   `interrupted` 并入失败类提示并带原因。
 * 字节态真源始终是 `hasMediaBytes`；本函数只管「任务态」这一面。
 */
export type EpisodeCacheStatus =
  | { kind: 'no-task' }
  | { kind: 'queued'; task: TgCacheTask }
  | { kind: 'running'; task: TgCacheTask }
  | { kind: 'failed'; task: TgCacheTask }
  | { kind: 'cancelled'; task: TgCacheTask }
  | { kind: 'interrupted'; task: TgCacheTask }

export function episodeCacheStatus(task: TgCacheTask | null): EpisodeCacheStatus {
  if (!task) return { kind: 'no-task' }
  switch (task.status) {
    case 'queued':
      return { kind: 'queued', task }
    case 'running':
      return { kind: 'running', task }
    case 'failed':
      // BUG-220：状态判别**不再携带失败原因**。失败详情（条目级汇总是多 KB 原文）
      // 属于诊断信息，只进日志（引擎逐条 `item failed` 已记）与 cache_task.error，
      // 界面只呈现「缓存失败」——错误长文本不该污染正常列表。
      return { kind: 'failed', task }
    case 'interrupted':
      return { kind: 'interrupted', task }
    case 'cancelled':
      return { kind: 'cancelled', task }
    case 'done':
      // BUG-977：任务结束就没有任务态可说 —— 字节事实由 `hasMediaBytes` 回答。
      return { kind: 'no-task' }
    default:
      return { kind: 'no-task' }
  }
}

/** 原路重新缓存；来源不支持时抛错（由调用方转成非致命提示） */
export async function recacheFromSource(
  ref?: string | null,
  source?: string | null,
): Promise<void> {
  const adapter = getSourceAdapter(source)
  if (!adapter || !adapter.canRecache) {
    throw new Error(t('source.noOriginalPath'))
  }
  if (!ref) throw new Error(t('source.noRef'))
  await adapter.recache(ref)
}

/**
 * **资料库后端**探活 —— 媒体库「服务是否活着」的唯一判据。
 *
 * 这里刻意**不碰 TG**：媒体库管的是「入库之后的字节」，它的存活性只取决于
 * 资料库 API（`getLibraryStats`）。TG 挂掉 / 从未登录 / 未配置凭证，都不该让
 * 媒体库变成空面板——那是把「一个下载源不可用」误报成「整个库不可用」。
 */
export async function probeLibraryBackend(): Promise<boolean> {
  return (await probeLibraryBackendDetail()).ok
}

/**
 * 资料库后端探活的**带原因**版本（BUG-176）。
 *
 * 布尔探活只能回答「可不可用」，回答不了用户那句「是没有数据，还是根本没取到」——
 * 界面于是只能画一个看起来很空的页面。失败原因在这里如实带回，供 banner 直出；
 * 判据仍是同一次 stats 请求（不额外发探活包）。
 */
export async function probeLibraryBackendDetail(): Promise<{ ok: boolean; reason: string | null }> {
  try {
    // 与 `loadMeta` 共用同一份 stats 缓存（BUG-239 根因 2）：探活与首屏徽标读的是
    // **同一份数据**，不该各发一次。失败不入缓存（`cached` 的错误路径），
    // 故「后端挂了 → 重试」仍会真发请求。
    await cached(cacheKey.libraryStats(), () => getLibraryStats())
    return { ok: true, reason: null }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 确保资料库后端可用（Tauri 模式下拉起 daemon；非 Tauri 无托管手段，抛错由调用方降级）。
 *
 * BUG-176 次生缺陷：资料库 `/api/media/*` 今天仍托管在 `orig-tg` 进程里，
 * 只拉 daemon **永远拉不起资料库**（原实现在这台机器上「重试连接」点了没反应）。
 * 故 daemon 就绪后，`startHost` 为真时再请它重启资料库宿主进程；宿主未登记时由
 * 随后的复探如实回报，不在这里假装成功。
 *
 * `startHost` 默认 false：**重启宿主会打断它正在跑的缓存任务**，所以只在用户
 * 显式点「重试连接」时传 true —— 面板挂载 / 自动续轮只拉起 daemon，不动宿主。
 */
export async function ensureLibraryBackend(startHost = false): Promise<void> {
  await ensureDaemon()
  if (!startHost) return
  try {
    await restartPlugin(TG_PLUGIN_ID)
  } catch {
    // 宿主进程未安装/未配置：交给调用方的复探判据，不吞掉「仍不可用」的事实。
  }
}

/**
 * **来源后端**探活（如 TG 服务）。只用于决定「重新缓存」入口是否可用，
 * **绝不**用于媒体库的存活性判断——来源只是入库通道，不是库本身。
 */
export async function probeSourceBackend(source?: string | null): Promise<boolean> {
  const adapter = getSourceAdapter(source)
  if (!adapter) return false
  try {
    return await adapter.health()
  } catch {
    return false
  }
}

/** 确保来源后端可用（TG 即确保已登录/已拉起） */
export async function ensureSourceBackend(source?: string | null): Promise<void> {
  const adapter = getSourceAdapter(source)
  if (!adapter) throw new Error(t('source.unknown'))
  await adapter.ensureAvailable()
}

/** 所有支持「原路重新缓存」的来源：媒体库据此批量探活，决定重缓存入口的可用态 */
export function recacheCapableSources(): string[] {
  return Object.values(ADAPTERS)
    .filter((a) => a.canRecache)
    .map((a) => a.type)
}

/**
 * 批量探测可重缓存来源的存活态，形如 `{ tg: true }`。
 *
 * `force`（默认 false）：命中读缓存直接返回，不重发探活请求 —— 媒体库进入 /
 * `alive` 翻转复用同一份存活态，否则每次都要重发 `/api/tg/diag`（BUG-239 根因 4）。
 * 用户显式点「重连」时传 `true`：那次探活**必须**打到后端拿实时结果，
 * 否则缓存里的旧值会把「重连」顶回去，表现为点了没反应。
 */
export async function probeRecacheBackends(force = false): Promise<Record<string, boolean>> {
  if (force) invalidateCache(cacheKey.tgDiag())
  const out: Record<string, boolean> = {}
  await Promise.all(
    recacheCapableSources().map(async (s) => {
      out[s] = await probeSourceBackend(s)
    }),
  )
  return out
}

/**
 * 清除条目的磁盘字节（记录保留，可重新缓存）。
 * 走的是资料库 `/api/cache` 端点，与来源无关——「清缓存」是库的动作，不是 TG 的动作。
 */
export async function clearCachedBytes(itemId: number): Promise<{ ok: boolean; freed: number }> {
  return clearCacheItem(itemId)
}

/**
 * 来源展示名 i18n 键；未知来源回退到 `source.<source>`（由 i18n 兜底为原字符串本身）。
 * 同进程多来源可在此扩展：新增一行 `source.xxx` 文案即可，调用方只管 `t(sourceLabelKey(s))`。
 */
export function sourceLabelKey(source?: string | null): string {
  return getSourceAdapter(source)?.labelKey ?? `source.${source ?? 'local'}`
}

/**
 * 解析来源内定位符；来源无适配器或不支持时返回 null（调用方据 `canRecacheFromSource` 判）。
 *
 * 入参容忍 `null`/`undefined`（分集与条目的 `ref` / `source` 在旧数据里可能缺席）：
 * 缺席一律按「无坐标」处理并返回 null —— 调用方（BUG-305 的「在 TG 中查看」入口）
 * 据此**不渲染**入口，而不是抛错或渲染一个跳不动的按钮。
 */
export function parseSourceRef(
  ref: string | null | undefined,
  source: string | null | undefined,
): { chatId: number; messageId: number } | null {
  if (!ref || !source) return null
  return getSourceAdapter(source)?.parseRef?.(ref) ?? null
}

/**
 * 「跳回源消息」深链（BUG-285）——把来源定位符还原成一条人类可点的地址。
 *
 * 入库坐标（`MediaEpisode.ref` / `EpisodeSourceRef.ref`，TG 即 `<chat>:<msg>`）
 * 一直存在，但前端零入口把它交给用户：无标内容（标题是占位名）就此永久沉积，
 * 用户既看不出它是什么，也没有任何通道回源头辨认。本函数把坐标翻成 t.me 深链。
 *
 * 只有**来源自身能解释该定位符**时才产出地址（`parseSourceRef` 判据）：
 * 本地来源没有 TG 消息可跳 ⇒ null，调用方据此**不渲染**入口。
 *
 * 注意：本文件是唯一 import `lib/tgmedia` 的地方，深链形状（t.me/c/...）作为
 * TG 知识封死在此；组件只见「来源 → 可点地址」这一层接口。
 */
export function sourceMessageUrl(source?: string | null, ref?: string | null): string | null {
  if (!source || !ref) return null
  const at = parseSourceRef(ref, source)
  if (!at) return null
  return `https://t.me/c/${at.chatId}/${at.messageId}`
}

// 泛型展示工具：实现源自 `lib/tgmedia`，但媒体库只当通用工具用（不引入 TG 语义）。
// 集中在这里 re-export，媒体库组件统一从本文件取，避免再 import `lib/tgmedia`。
/**
 * 一条来源的画质摘要（BUG-113；BUG-573 起移入共享 lib 供 EpisodeExpanded 复用）。
 *
 * 只拼**有数据**的部分：分辨率 → 码率 → 字节。三者都没有 ⇒ 空串，界面不渲染占位。
 * 「没有质量数据」与「质量差」是两件事，前者不该被显示成 `0p · 0 kbps`。
 *
 * 分辨率取**短边**（`min(width, height)`）而不是 `height`：
 * 横屏 1920×1080 → `1080p`，竖屏 720×1920 → `720p`。若直接取 `height`，
 * 一条竖屏短视频会显示成「1920p」，看着比横屏 1080p 还高级 —— 档位就骗人了。
 * 短边是两种画幅下同义的「清晰度档」，也是片源命名（1080p/720p）的本义。
 */
/** 画质短边：横屏取 height、竖屏取 width，避免竖屏短视频被报成 1920p。 */
export function sourceShortEdge(s: {
  width?: number | null
  height?: number | null
}): number {
  if (s.width && s.height && s.width > 0 && s.height > 0) {
    return Math.min(s.width, s.height)
  }
  return s.height && s.height > 0 ? s.height : 0
}

export function sourceQualityText(s: {
  width?: number | null
  height?: number | null
  bitrateKbps?: number | null
  size?: number | null
  duration?: number | null
}): string {
  const parts: string[] = []
  const shortEdge = sourceShortEdge(s)
  if (shortEdge > 0) parts.push(`${shortEdge}p`)
  if (s.bitrateKbps && s.bitrateKbps > 0) {
    parts.push(
      s.bitrateKbps >= 1000
        ? `${(s.bitrateKbps / 1000).toFixed(1)} Mbps`
        : `${s.bitrateKbps} kbps`,
    )
  }
  if (s.size && s.size > 0) parts.push(formatBytes(s.size, 0))
  // BUG-533：时长并入这一条 —— 文件属性**只在这一处输出**（旧实现时长只在指纹里，
  // 而指纹又重复了分辨率/码率/大小，导致同一行同一属性出现两次）。
  if (s.duration && s.duration > 0) parts.push(fmtDuration(s.duration))
  return parts.join(' · ')
}

/**
 * BUG-1082 D1=B：**只推荐、不自动切主**。
 *
 * 排序严格按用户裁定：短边分辨率 > 码率(kbps) > 字节数；缺失按 0。
 * 三项全等 ⇒ 不推荐（避免无意义切换）；候选必须严格优于当前主版本才返回 itemId。
 * 这里不写任何 store / 后端调用，调用方必须显式响应用户点击才切换。
 */
export function recommendPrimaryItemId<T extends {
  itemId: number
  width?: number | null
  height?: number | null
  bitrateKbps?: number | null
  size?: number | null
}>(sources: readonly T[], currentItemId: number): number | null {
  const rank = (s: T): [number, number, number] => [
    sourceShortEdge(s),
    s.bitrateKbps && s.bitrateKbps > 0 ? s.bitrateKbps : 0,
    s.size && s.size > 0 ? s.size : 0,
  ]
  const better = (a: T, b: T): boolean => {
    const ar = rank(a)
    const br = rank(b)
    for (let i = 0; i < ar.length; i += 1) {
      if (ar[i] > br[i]) return true
      if (ar[i] < br[i]) return false
    }
    return false
  }
  const current = sources.find((s) => s.itemId === currentItemId)
  if (!current) return null
  let best: T | null = null
  for (const s of sources) {
    if (s.itemId === currentItemId) continue
    if (better(s, current) && (best === null || better(s, best))) best = s
  }
  return best ? best.itemId : null
}

export { coverFit, fmtDate, fmtDuration, fmtSize, hasMediaBytes, isRawFileName }

/**
 * 文件域六类 kind（video/photo/audio/doc/archive/other）的唯一图标映射
 * （BUG-1389）：行内与详情弹窗共用。返回 lucide 组件而不是 Unicode 字形 ——
 * `page-structure-standard.md` §4 禁止用 emoji 冒充图标（形状随字体变、基线不齐）。
 */
export function fileKindIcon(kind?: string | null): LucideIcon {
  switch (kind) {
    case 'video':
      return Film
    case 'photo':
      return ImageIcon
    case 'audio':
      return Music
    case 'archive':
      return Archive
    case 'doc':
    case 'other':
    case 'file':
    default:
      return FileText
  }
}

/**
 * 列表行内状态徽标唯一基类（`status-presentation.md` §1）。
 * 只允许覆盖颜色与文案，不得覆盖字号/padding/行高/圆角。
 */
export const STATUS_BADGE_BASE =
  'inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[11px] leading-4 tabular-nums'
