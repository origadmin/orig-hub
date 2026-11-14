import type { CaptionSeg } from '../../types'
import type { TgCardView } from './TgCard'

/**
 * ★ BUG-1003 第五次裁定（「要绝对一致,不能有任何区别」）：**C 面频道流的唯一模型入口**。
 *
 * 频道流的 `FeedItem` 与入库面的 `TgHitView` 是两份数据源，但卡片模板只认
 * `TgCardView`。此前 `MessageBubble` / `AlbumBubble` 直接读 `FeedItem` 自行拼 JSX，
 * 于是「同一个消息在筛选面是 72×72 折叠行、在频道面是 w-40 大封面 + caption 全文
 * + 宫格」——两套渲染永远不可能一致。
 *
 * 本文件把 C 面数据规约成同一个模型；模板、尺寸、标签、meta、动作全部由
 * `TgMediaCard.tsx` 决定，任何面都不再拥有自己的呈现逻辑。
 * 用结构化类型而非 import `FeedItem`，避免与 `TgPanel.tsx` 形成循环依赖。
 */

export interface FeedCardSource {
  chatId: number
  messageId: number
  caption?: string
  captionSegments?: CaptionSeg[]
  mimeType?: string
  type?: string
  size?: number
  duration?: number
  date?: number
  filePath?: string
  downloaded?: boolean
  channelTitle?: string
  groupId?: string
}

/** 标题兜底与入库面 `hitTitleOf` 同口径：caption 首行 → 文件名 → 消息号。 */
export function feedTitleOf(m: FeedCardSource): string {
  const cap = (m.caption ?? '').split('\n')[0].trim()
  if (cap) return cap
  const name = (m.filePath ?? '').split(/[\\/]/).pop()?.trim()
  if (name) return name
  return `#${m.messageId}`
}

/** 单条消息 → 唯一视图模型。 */
export function feedItemToCardView(m: FeedCardSource): TgCardView {
  return {
    channelId: m.chatId,
    messageId: m.messageId,
    type: m.type,
    title: feedTitleOf(m),
    fileName: m.filePath?.split(/[\\/]/).pop(),
    caption: m.caption,
    captionSegments: m.captionSegments,
    mimeType: m.mimeType,
    channelTitle: m.channelTitle,
    size: m.size,
    duration: m.duration,
    date: m.date,
    downloaded: m.downloaded,
    groupId: m.groupId,
  }
}

/**
 * 相册单元 → 一条封面行模型（成员行各自走 `feedItemToCardView`）。
 * 与入库面 `TgFilterPanel` 的组行口径完全一致：标题取第一条有 caption 的成员，
 * 体积/时长为组内求和，时间取最新，数量由 `albumN` 交给 `TgAlbumChip`。
 */
export function feedAlbumToCardView(items: FeedCardSource[]): TgCardView {
  const first = items[0]
  const withCaption = items.find((it) => it.caption?.trim()) ?? first
  return {
    channelId: first.chatId,
    messageId: first.messageId,
    type: first.type,
    title: feedTitleOf(withCaption),
    caption: withCaption.caption,
    captionSegments: withCaption.captionSegments,
    mimeType: first.mimeType,
    channelTitle: first.channelTitle,
    size: items.reduce((s, it) => s + (it.size ?? 0), 0),
    duration: items.reduce((s, it) => s + (it.duration ?? 0), 0),
    date: items.reduce((n, it) => Math.max(n, it.date ?? 0), 0) || first.date,
    downloaded: items.every((it) => !!it.downloaded),
    albumCount: items.length,
    groupId: first.groupId,
  }
}
