import { useTranslation } from '../../i18n'
import type { TgCacheTask, ViewerItem } from '../../types'

/**
 * 播放页状态底栏（BUG-836）—— **统一渲染模式的底部槽位**。
 *
 * 用户 2026-11-05 第 2 条：「播放页需要加状态底栏。显示播放文件位置。缓存进度，缓存文件。」
 * 依据 BUG-794「状态监控只在底栏」、BUG-400「应在底栏显示状态」、
 * `docs/standards/ui-regions.md:30,45-47`（底栏 = 状态栏）。
 *
 * 设计约束：
 * - **纯展示组件**：不自己发请求、不轮询。数据由 `MediaViewer` 一次性喂入，
 *   遵守 `AGENTS.md:180` 轮询三律（有活才轮／等值短路／失败退避）与「同一数据单一轮询源」。
 * - **不伪造路径**：落盘字节文件用调用方已下发的 `ViewerItem.localPath`；投递形态
 *   只陈述后端 `directPlayable` 真源（BUG-1047 A），不编造代理路径、不谎称「正在转码」
 *   ——播放期恒零 ffmpeg（BUG-1044 A）。
 * - 「取不到 ≠ 没有」：任务态缺失时按「无缓存任务」直出，若字节在盘则说「可直放」，
 *   不把「查不到任务」渲染成「未缓存」（BUG-343 口径）。「已缓存」为绝对废弃旧词。
 */
export function PlaybackStatusBar(props: {
  item: ViewerItem
  /** 当前条目的缓存任务态（`getCacheTasksForItems([item.ref])` 的单一快照） */
  cacheTask?: TgCacheTask | null
  /**
   * BUG-1047 A：当前投递形态，来自**后端可播性真源**（`directPlayable`），不再是
   * `Boolean(streamSrc)` —— 后者对所有库内视频恒真，导致每一行都谎称「转码代理流」。
   * `false` = 源字节编码本机解不动、走显式兼容副本出口；`true`/`null` = 直投。
   */
  nativePlayable?: boolean | null
}) {
  const { language } = useTranslation()
  const zh = language !== 'en-US'
  const { item, cacheTask, nativePlayable } = props
  const path = (item.localPath ?? '').trim()
  const fileName = path ? String(path).split(/[\\/]/).filter(Boolean).pop() : ''

  const fmtBytes = (n: number): string => {
    if (!Number.isFinite(n) || n < 0) return '0 B'
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
    return `${Math.floor(n)} B`
  }

  const progress = (() => {
    if (!cacheTask) {
      return item.hasBytes
        ? zh ? '可直放（字节在盘）' : 'Direct play (bytes on disk)'
        : zh ? '无缓存任务' : 'No cache task'
    }
    const s = cacheTask.status
    const counter = `${cacheTask.done}/${cacheTask.total}`
    if (s === 'running') {
      const b = cacheTask.progressBytes
      const total = typeof cacheTask.progressBytesTotal === 'number' ? cacheTask.progressBytesTotal : null
      if (typeof b === 'number' && b >= 0) {
        if (total && total > 0) {
          const pct = Math.min(100, Math.floor((b / total) * 100))
          return `${zh ? '缓存中' : 'Caching'} ${fmtBytes(b)} / ${fmtBytes(total)} · ${pct}%`
        }
        return `${zh ? '缓存中' : 'Caching'} ${fmtBytes(b)} · ${zh ? '总量未知' : 'size unknown'}`
      }
      return `${zh ? '缓存中' : 'Caching'} ${counter}`
    }
    if (s === 'queued') return `${zh ? '排队中' : 'Queued'} ${counter}`
    if (s === 'done') return `${zh ? '已完成' : 'Done'} ${counter}`
    if (s === 'failed' || s === 'interrupted') return `${zh ? '失败 / 中断' : 'Failed / interrupted'} ${counter}`
    if (s === 'cancelled') return zh ? '已取消' : 'Cancelled'
    return s
  })()

  // BUG-1047 A：只陈述浏览器能否直解源字节，不再说「正在转码」——播放期恒零 ffmpeg。
  const sourceWord = nativePlayable === false
    ? zh ? '需兼容副本' : 'Needs compatible copy'
    : zh ? '直连流' : 'Direct stream'

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-border-subtle/60 bg-surface/40 px-3 py-1.5 text-[10.5px] leading-4 text-muted"
      data-testid="viewer-status-bar"
      data-source={nativePlayable === false ? 'needs-copy' : 'direct'}
      data-has-bytes={item.hasBytes ? '1' : '0'}
      data-task-status={cacheTask?.status ?? 'none'}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5" data-testid="viewer-status-file" data-slot="slot.viewer.file" data-slot-order={1}>
        <span className="shrink-0 text-fg-mid">{zh ? '播放文件' : 'Source'}</span>
        <span className="shrink-0 rounded bg-surface-2 px-1 py-0.5 text-[10px]">{sourceWord}</span>
        <span className="min-w-0 truncate tabular-nums" title={path || undefined}>
          {/* BUG-978：没有路径 ≠ 没有字节。旧文案在这里恒说「无本地文件」，而右列同一行
              写着「字节在盘」—— 同一行两个答案，用户读到的是「缓存了却没有文件」。
              字节事实只由 `hasBytes` 回答，本格只说「当前投递的是哪条流」。 */}
          {path ||
            (item.hasBytes
              ? zh
                ? '在线流 · 字节在盘'
                : 'Online stream · bytes on disk'
              : zh
                ? '在线流 · 无本地文件'
                : 'Online stream · no local file')}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1.5" data-testid="viewer-status-progress" data-slot="slot.viewer.progress" data-slot-order={2}>
        <span className="shrink-0 text-fg-mid">{zh ? '缓存进度' : 'Cache'}</span>
        <span className="min-w-0 truncate tabular-nums">{progress}</span>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1.5" data-testid="viewer-status-cache" data-slot="slot.viewer.cache" data-slot-order={3}>
        <span className="shrink-0 text-fg-mid">{zh ? '缓存文件' : 'Cached file'}</span>
        <span className="min-w-0 truncate tabular-nums" title={path || undefined}>
          {fileName || '—'}
        </span>
        <span className="shrink-0 text-[10px] opacity-75">
          {item.hasBytes ? (zh ? '字节在盘' : 'bytes present') : (zh ? '未落盘' : 'no bytes')}
        </span>
      </div>
    </div>
  )
}
