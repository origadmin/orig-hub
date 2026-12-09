import { type ReactNode } from 'react'
import { useTranslation } from '../../i18n'
import { fmtSize } from '../../lib/tgmedia'
import type { CaptionSeg } from '../../types'
import { cardTypeWord, TgCardDetail, TgCardRow } from './TgMediaCard'

/*
 * ★ BUG-1003 终局：**入库面不再有自己的模板**。
 *
 * 历史上 `TgHitRow` / `TgHitDetail` 在这里手写了一整套卡片（外壳、缩略图、标题、
 * meta、展开），而浏览面内嵌的 `LinkEmbeds` 另写一套（链接头 + line-clamp-3 截断
 * 正文 + 网页外跳），于是用户实测「一个有展开、一个没有」「一个 APP 内跳、
 * 一个有禁止的网页外跳」「布局/展示/内容标准完全不一样」。
 *
 * 现在两面都委托 `tg/TgMediaCard.tsx` 的唯一 `TgCardRow` / `TgCardDetail`，
 * 吃同一个 `TgCardView` 模型。本文件只保留**入库面的调用契约**（props 形状、
 * `TgHitView` 类型、`hitTitleOf` / `hitTypeWord` 工具与既有 testid），不含任何
 * 第二套 JSX —— 结构上不可能再长出「完全不一样」的样式。
 */

/** 两侧行数据的统一视图模型（查询命中 / 收集命中均映射到它，再喂给 TgCardView） */
export interface TgHitView {
  channelId: number
  messageId: number
  /** `photo` / `video` / `audio` / `file`；缺失由调用方按 mimeType 兜底 */
  type?: string
  title: string
  fileName?: string
  caption?: string
  /** 后端派生的标签段（已入库消息带；收集命中只有原始 caption）。`tagsOf` 统一取标签。 */
  captionSegments?: CaptionSeg[]
  /** MIME（展开预览的数据基础，文件名行尾随显示） */
  mimeType?: string
  channelTitle?: string
  size?: number
  duration?: number
  /** Unix 秒 */
  date?: number
  downloaded: boolean
}

/** 标题兜底：caption 首行 → 文件名 → 消息号（BUG-220：大量视频只有文件名） */
export function hitTitleOf(m: {
  caption?: string
  fileName?: string
  messageId: number
}): string {
  const cap = (m.caption ?? '').split('\n')[0].trim()
  if (cap) return cap
  const name = (m.fileName ?? '').trim()
  if (name) return name
  return `#${m.messageId}`
}

/** 类型词（单一真源在 TgMediaCard.cardTypeWord，两面共用同一份词表） */
export function hitTypeWord(type?: string): string {
  const { t } = useTranslation()
  return cardTypeWord(type, t)
}

/**
 * 折叠行（入库面调用契约）→ 唯一模板 `TgCardRow`。
 * lead/tail 只承接面的差异（勾选框 / 源链接），布局由模板决定。
 */
export function TgHitRow(props: {
  item: TgHitView
  open: boolean
  onToggle: () => void
  /** BUG-1148 复报：false = 成员行展开到成员即止，不渲染 chevron/展开热区 */
  expandable?: boolean
  /** BUG-1148 M5：inline = 展开区内的预览行，不画第二张卡片外壳 */
  variant?: 'card' | 'inline'
  /** 相册单元：显示「相册 · N」替代类型词 */
  albumN?: number
  status?: ReactNode
  lead?: ReactNode
  tail?: ReactNode
  /** BUG-1300：入库面的折叠行必须有入库动作（与频道流 primaryAction 同槽）。 */
  primaryAction?: ReactNode
  active?: boolean
  testId?: string
  /** §5：入库面必填，宿主不得省略（否则「APP 内跳不存在」又会长回来）。 */
  onOpenContent: (channelId: number, messageId: number) => void
  /** BUG-1267：修正归属必填，统一由 TgCardRow 固定尾槽渲染。 */
  onReingest: () => void
  /** BUG-1280 NG：未入库单元传 false，与入库勾选互斥。 */
  showReingest?: boolean
  reingestTestId?: string
  reingestDisabled?: boolean
  /** BUG-1211 M3：展开区作为本卡 children 收进外壳。 */
  children?: ReactNode
}) {
  const {
    item, open, onToggle, expandable = true, variant = 'card', albumN, status, lead, tail, primaryAction,
    active = false, testId, onOpenContent, onReingest, showReingest, reingestTestId, reingestDisabled, children,
  } = props
  return (
    <TgCardRow
      view={item}
      open={open}
      onToggle={onToggle}
      expandable={expandable}
      variant={variant}
      tone="primary"
      albumN={albumN}
      status={status}
      lead={lead}
      primaryAction={primaryAction}
      tail={tail}
      active={active}
      testId={testId}
      onOpenContent={onOpenContent}
      onReingest={onReingest}
      showReingest={showReingest}
      reingestTestId={reingestTestId}
      reingestDisabled={reingestDisabled}
    >
      {children}
    </TgCardRow>
  )
}

/**
 * 展开详情（入库面调用契约）→ 唯一模板 `TgCardDetail`。
 * caption 全文、文件名 + meta、动作行（入库面动作 + APP 内定位）结构由模板决定，
 * 模板内不存在网页外跳。
 */
export function TgHitDetail(props: {
  item: TgHitView
  caption?: string
  status?: ReactNode
  progress?: { itemBytes?: number; itemBytesTotal?: number }
  actions?: ReactNode
  belowCaption?: ReactNode
  /** 折叠行 tail 已有同文案 open 按钮时传 true，消除展开详情双按钮。 */
  hideOpenAction?: boolean
  /** §5：入库面必填。 */
  onOpenContent: (channelId: number, messageId: number) => void
  testId?: string
  children?: ReactNode
}) {
  const { item, caption, status, progress, actions, belowCaption, hideOpenAction, onOpenContent, testId, children } = props
  const progressNode = progress?.itemBytesTotal ? (
    <span className="text-accent" data-testid="tg-hit-item-bytes">
      {fmtSize(progress.itemBytes ?? 0)}/{fmtSize(progress.itemBytesTotal)}
    </span>
  ) : undefined
  return (
    <TgCardDetail
      view={item}
      tone="nested"
      caption={caption}
      status={status}
      progress={progressNode}
      actions={actions}
      belowCaption={belowCaption}
      hideOpenAction={hideOpenAction}
      onOpenContent={onOpenContent}
      testId={testId}
    >
      {children}
    </TgCardDetail>
  )
}
