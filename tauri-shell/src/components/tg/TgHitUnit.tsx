import { type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { cn } from '../../lib/utils'
import { fmtDuration, fmtSize, fmtTime } from '../../lib/tgmedia'
import { TgThumb } from './TgThumb'
import type { CaptionSeg } from '../../types'
/* BUG-1003：外壳 / meta 行 / 标签芯片 / 相册芯片改吃单一真源（tgCardShell / TgMetaLine /
   TgTagChips / TgAlbumChip），与浏览面同源 —— 同一内容在两面视觉一致。 */
import {
  tgCardShell,
  TgMetaLine,
  TG_META_LINE_CLASS,
  TgTagChips,
  tagsOf,
  type TgMetaField,
} from './TgCard'

/*
 * ★ BUG-768（用户 2026-11-03 三报：「我说的是一套模板的样式,现在完全不一样.
 *    基础的列表数据就不一致」）：
 *
 * **入库面的唯一一套模板** —— 查询命中（`TgPanel` 全局搜索）与收集规则命中
 * （`TgFilterPanel`）的折叠行与展开详情都渲染这里的组件，两处不再各写一套。
 *
 * 「一套模板」的边界（用户定稿）：**抽出「入库动作」，其余绝对一致** ——
 * 所以差异全部收进插槽（lead=勾选 / tail=源链接 / status=状态词 / actions=入库），
 * 行与详情的结构、字段、字号、meta 顺序在这里**只有一份**。
 *
 * 「面」的分层就此落成两个显式模板（不是运行时开关）：
 * - 浏览面模板 = `TgPanel` 的 `MessageBubble` / `AlbumBubble`（feed 专用，带播放）；
 * - 入库面模板 = 本文件的 `TgHitRow` / `TgHitDetail`（查询 + 收集共用，**零播放**，
 *   缩略图点开只开灯箱看内容 —— 入库面不存在播放入口）。
 */

/** 两侧行数据的统一视图模型（查询命中 `TgStoredMessage` / 收集命中 `TgMonitorFilterHit` 都映射到它） */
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
  /** MIME（BUG-330：展开预览的数据基础，文件名行尾随显示） */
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

/** 类型词（一套词表，查询/收集同词） */
export function hitTypeWord(type?: string): string {
  const { t } = useTranslation()
  return type === 'photo'
    ? t('media.kindPhoto')
    : type === 'video'
      ? t('media.kindVideo')
      : type === 'audio'
        ? t('media.kindAudio')
        : t('tg.kindFile')
}

/**
 * 折叠行（一套模板）：
 * `[lead 插槽] [chevron] [TgThumb row] [标题 + meta 两行] [tail 插槽]`
 *
 * meta 行 = `频道 · 类型（或 相册 · N） · 大小 · 时长 · 时间 · 状态`，
 * 两侧同一顺序同一字号 —— 查询行此前缺大小/类型/频道（「基础的列表数据就不一致」），
 * 统一后查询行同样给全。
 */
export function TgHitRow(props: {
  item: TgHitView
  open: boolean
  onToggle: () => void
  /** 相册单元：显示「相册 · N」替代类型词 */
  albumN?: number
  /** 状态徽标覆盖（缺省 = downloaded ? 「已下载」: 无） */
  status?: ReactNode
  /** 行首插槽（收集 = 勾选框；查询 = 无） */
  lead?: ReactNode
  /** 行尾插槽（收集 = 源链接；查询 = 无） */
  tail?: ReactNode
  /** 展开态高亮 */
  active?: boolean
  testId?: string
}) {
  const { t } = useTranslation()
  const { item, open, onToggle, albumN, status, lead, tail, active = false, testId } = props
  /* BUG-1003 P0：meta 字段次序由 TG_META_ORDER 单一真源驱动 —— 改契约即改两面，
     不再靠两处 JSX 手写顺序「碰巧一致」。BUG-340 的「缺失段不渲染」口径不变。 */
  const metaNodes: Partial<Record<TgMetaField, ReactNode>> = {
    channel: item.channelTitle ? (
      <span className="max-w-[45%] truncate">{item.channelTitle}</span>
    ) : undefined,
    type:
      albumN != null ? (
        <span className="font-medium text-accent">{t('tg.albumN', { n: albumN })}</span>
      ) : (
        <span>{hitTypeWord(item.type)}</span>
      ),
    size:
      item.size && item.size > 0 ? (
        <span className="tabular-nums">{fmtSize(item.size)}</span>
      ) : undefined,
    duration:
      item.duration && item.duration > 0 ? (
        <span className="tabular-nums">{fmtDuration(item.duration)}</span>
      ) : undefined,
    date: item.date != null ? <span className="tabular-nums">{fmtTime(item.date)}</span> : undefined,
    status:
      status ??
      (item.downloaded ? <span className="text-success">{t('tg.downloaded')}</span> : undefined),
  }
  return (
    <div
      className={cn(
        tgCardShell({ tone: 'primary' }),
        'transition-colors',
        active ? 'bg-surface-2/70' : 'hover:bg-surface-2/60',
      )}
    >
      <div className="flex items-start gap-2">
        {lead}
        {/* 行主体 = 展开开关（BUG-151 范式：先看清这是不是我要的，动作是显式按钮） */}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          data-testid={testId}
          data-message-id={item.messageId}
          className="flex min-w-0 flex-1 items-start gap-2 text-left"
        >
          {open ? (
            <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          )}
          {/* 缩略图先行（BUG-735）：点缩略图只放大不展开（stopPropagation 在 TgThumb 内置） */}
          <TgThumb
            channelId={item.channelId}
            messageId={item.messageId}
            type={item.type ?? ''}
            size="row"
            alt={item.title}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium text-fg-strong">{item.title}</p>
            {/* BUG-1003：标签芯片改吃单一真源 TgTagChips（与浏览面 caption 标签同源）；
               captionSegments 优先，缺则 regex 兜底抽 caption 的 #tag。 */}
            <TgTagChips tags={tagsOf(item)} />
            {/* BUG-1003：meta 行改吃单一真源 TgMetaLine（字号/间距/次序同源）； */}
            {/* BUG-340：缺失段不渲染，不给 `—` 占位。 */}
            <TgMetaLine fields={metaNodes} />
          </div>
        </button>
        {tail}
      </div>
    </div>
  )
}

/**
 * 展开详情（一套模板）：caption 全文在上、图左（TgThumb detail）文右；
 * 右列 = 文件名 + meta 行（`#id · 类型 · 大小 · 时长 · 状态 · 字节进度`，
 * 右端 `来源 · 时间`，BUG-727 分组：左=是什么，右=何时/从哪来）+ 动作行。
 */
export function TgHitDetail(props: {
  item: TgHitView
  /** 整段说明（相册 caption 只落在一条成员上，展开必须给全文） */
  caption?: string
  /** 状态徽标（已缓存/缺字节/失败/已提交 —— 词取标准集，由调用方派生） */
  status?: ReactNode
  /** 缓存中的字节进度（`已传/总量` 是下载期间唯一活着的证据，BUG-181） */
  progress?: { itemBytes?: number; itemBytesTotal?: number }
  /** 动作行（入库面 = 「缓存入库」；本模板**零播放**，不收播放类动作） */
  actions?: ReactNode
  /** caption 下方附加块（查询 = 链接卡 LinkEmbeds） */
  belowCaption?: ReactNode
  /** 详情尾部附加块（收集相册 = 成员核对区） */
  children?: ReactNode
  /** 应用内定位：切到该频道并定位这条消息（命中 → 回到源内容，BUG-994-b）。 */
  onOpenContent?: (channelId: number, messageId: number) => void
  testId?: string
}) {
  const { item, caption, status, progress, actions, belowCaption, children, onOpenContent, testId } = props
  /* BUG-994-b：`tg-hit-view-in-tg` 按钮要用 t('media.viewInTg')；此前本组件没取
     `t`（只有 TgHitRow 取了）⇒ tsc TS2304，收集/查询命中的跳源按钮整体编译失败。 */
  const { t } = useTranslation()
  return (
    <div
      className={cn('mx-2 mb-2', tgCardShell({ tone: 'nested' }))}
      data-testid={testId}
    >
      {caption?.trim() ? (
        <p className="mb-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg-mid">
          {caption}
        </p>
      ) : null}
      <div className="flex gap-2.5">
        {/* 图左文右（两侧同款）；TgThumb 自守卫：非图/视频不渲染，audio/file 落右列文字 */}
        <TgThumb
          channelId={item.channelId}
          messageId={item.messageId}
          type={item.type ?? ''}
          size="detail"
          alt={item.title}
        />
        <div className="min-w-0 flex-1">
          {item.fileName?.trim() ? (
            <p className="break-all text-[12px] text-muted" title={item.fileName}>
              {item.fileName}
              {item.mimeType ? ` · ${item.mimeType}` : ''}
            </p>
          ) : null}
          <p className={cn('mt-0.5', TG_META_LINE_CLASS)}>
            <span className="font-mono">#{item.messageId}</span>
            <span>{hitTypeWord(item.type)}</span>
            {item.size && item.size > 0 ? (
              <span className="tabular-nums">{fmtSize(item.size)}</span>
            ) : null}
            {item.duration && item.duration > 0 ? (
              <span className="tabular-nums">{fmtDuration(item.duration)}</span>
            ) : null}
            {progress?.itemBytesTotal ? (
              <span className="text-accent" data-testid="tg-hit-item-bytes">
                {fmtSize(progress.itemBytes ?? 0)}/{fmtSize(progress.itemBytesTotal)}
              </span>
            ) : null}
            {status}
            {item.channelTitle ? (
              <span className="ml-auto min-w-0 max-w-[45%] truncate" title={item.channelTitle}>
                {item.channelTitle}
              </span>
            ) : null}
            {item.date != null ? (
              <span className={cn('tabular-nums', item.channelTitle ? 'shrink-0' : 'ml-auto')}>
                {fmtTime(item.date)}
              </span>
            ) : null}
          </p>
          {belowCaption}
          {(actions || onOpenContent) ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {onOpenContent ? (
                <button
                  type="button"
                  data-testid="tg-hit-view-in-tg"
                  className="text-[12px] text-accent hover:underline"
                  onClick={() => onOpenContent(item.channelId, item.messageId)}
                >
                  {t('media.viewInTg')}
                </button>
              ) : null}
              {actions}
            </div>
          ) : null}
        </div>
      </div>
      {children}
    </div>
  )
}
