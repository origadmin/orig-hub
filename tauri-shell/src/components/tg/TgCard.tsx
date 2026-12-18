import { Fragment, useState, type ReactNode } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { tgThumbUrl } from '../../api/tg'
import { cn } from '../../lib/utils'
import type { CaptionSeg } from '../../types'

/**
 * ★ BUG-1003 P0（2026-11-14 用户裁定「重新评估 TG 插件整体逻辑，重新设计」）：
 * **卡片外壳 / 缩略图 / meta 次序的单一真源**。
 *
 * 此前「样式奇奇怪怪、完全不一」的根因不是某张卡写坏了，而是同一份事实有
 * 三套独立写法：
 *   · 浏览面 `MessageBubble` / `AlbumBubble`：`rounded-2xl rounded-tl-md border
 *     bg-surface p-2.5 shadow-sm`；
 *   · 浏览面内的链接卡 `LinkEmbeds`：`rounded-lg ... p-2`；
 *   · 入库面 `TgHitRow` / `TgHitDetail`：`rounded-md`（且一个有边框一个没有）；
 *   · 缩略图：4 处裸 `<img>`（横框 h-14 w-24 / 通栏 max-h-72 / 瓦片 aspect-square）
 *     与 `TgThumb` 的固定方框并存，各自拼 `tgThumbUrl(...)`。
 *
 * 本文件只收**呈现契约**，不合并行为：BUG-768 已裁定「浏览面（带播放）/ 入库面
 * （零播放）= 两套显式模板，不是运行时开关」，P0 不推翻它。两套模板继续各自
 * 渲染动作与内容，但圆角/边框/背景/内距、缩略图字节、meta 字段次序都从这里取，
 * 于是「同一条内容在两面长得不一样」这个状态在结构上不可表达。
 */

/**
 * ★ BUG-1003（2026-11-15 用户裁定「px 级别对齐，重新规范」）：卡片外壳的
 * **单一真源 = 四个命名 token**，任何表面（浏览面气泡 / 入库面行 / 链接卡 / 详情卡）
 * 都只能从这四件取，禁止再手写 `p-2` / `bg-surface-2/60` / `border-border-subtle/60`
 * 之类的「差不多」值 —— 上一轮 P0 只定了圆角 + 一个半截 `TG_CARD_SHELL`，padding /
 * 底色 / 边框仍各自手抄，于是 `p-2`(8px) 与 `p-2.5`(10px)、`bg-surface` 与
 * `bg-surface-2/60` 漂移，「筛选 / 频道 / 卡片 / 链接卡片」四种外观各不相同。
 *
 * 唯一允许的**两种调性**（语义差异，不是漂移）：
 *   - `primary`：顶层卡片（频道气泡、筛选行）—— `bg-surface` 实心；
 *   - `nested`：嵌套卡片（链接卡、入库详情）—— `bg-surface-2/60` 次级底，提示
 *     「我是嵌在别处的」。
 * 圆角 / 边框 / 内距两件值在两种调性下**完全相同**（px 级一致）。
 */
export const TG_CARD_RADIUS = 'rounded-md'
export const TG_CARD_BORDER = 'border border-border-subtle'
export const TG_CARD_BG = 'bg-surface'
export const TG_CARD_BG_NESTED = 'bg-surface-2/60'
export const TG_CARD_PADDING = 'p-2.5'

export type TgCardTone = 'primary' | 'nested'

/**
 * 卡片外壳：圆角 / 边框 / 背景 / 内距**唯一出口**。
 * `tone` 决定底色（`primary` 实心 / `nested` 次级）；`extra` 只承接**聊天流形状语言**
 * （`max-w-[88%]` / `w-fit`）这类与「卡片本身」无关的调用方附加，不承接任何
 * padding / bg / border 变体。
 */
export function tgCardShell(opts?: {
  tone?: TgCardTone
  extra?: string
  highlighted?: boolean
}): string {
  const { tone = 'primary', extra, highlighted = false } = opts ?? {}
  return cn(
    TG_CARD_RADIUS,
    TG_CARD_BORDER,
    tone === 'nested' ? TG_CARD_BG_NESTED : TG_CARD_BG,
    TG_CARD_PADDING,
    highlighted ? 'ring-2 ring-accent/70' : '',
    extra,
  )
}

/**
 * §6：第二套气泡外壳入口已删除 —— 它曾让频道流拥有独立的圆角、宽度上限与阴影，
 * 是「绝对一致」的结构性障碍。现在三面只能走 tgCardShell()。
 */

/**
 * 缩略图 `<img>` **唯一真源**（P0：4 处裸 img 与 `TgThumb` 内部共用）。
 *
 * 只负责「同一端点 + 同一贴合方式 + 懒加载」，**不渲染按钮**：相册封面/瓦片外层
 * 本身就是 `<button>`（点击 = 展开/预览），若套 `TgThumb`（自带按钮）会造成按钮
 * 嵌套与尺寸突变。尺寸与框形由外层 className 决定，故此处不写死宽高。
 */
export function TgThumbImage(props: {
  channelId: number | string
  messageId: number | string
  alt?: string
  /** 尺寸/贴合由外层布局给；默认 object-contain（BUG-768 固定框内容居中）。 */
  className?: string
}) {
  const { channelId, messageId, alt, className } = props
  const { t } = useTranslation()
  // BUG-1199：内容区部分图片/视频的 TG 缩略图已取不到（消息删除 / 无历史权限 /
  // 无 thumb）。旧实现给一张必然失败的空白 <img> ⇒ 被读成「图坏了」或静默留白。
  // 这里做一次性熔断（与 TgAvatar 的 broken 同型，避免每条消息 × 每次渲染重试 404
  // 打爆 RPC）：onError 后换成**专门的加载失败占位图**，并标注「不可取」而非「没有」。
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <span
        data-testid="tg-thumb-load-failed"
        data-reason="tg-unavailable"
        title={t('tg.thumbUnavailable')}
        aria-label={t('tg.thumbUnavailable')}
        className={cn(
          'relative flex items-center justify-center bg-surface-2 text-muted',
          className,
        )}
      >
        <ImageOff className="h-1/2 w-1/2 max-h-8 max-w-8" aria-hidden="true" />
        {/* 可见状态徽标（BUG-1199）：必须肉眼可见，不能只靠 title 悬停。
            措辞用「已删除或不可取」而非断言「已删除」——thumb 404 只证明
            实时 TG 已无可用字节，不能从 404 反推出唯一原因（不臆断）。 */}
        <span
          data-testid="tg-thumb-gone-badge"
          className="absolute bottom-0 left-0 right-0 truncate bg-black/70 px-0.5 text-center text-[9px] leading-tight text-white"
        >
          {t('tg.thumbGone')}
        </span>
      </span>
    )
  }
  return (
    <img
      src={tgThumbUrl(channelId, messageId)}
      alt={alt ?? ''}
      loading="lazy"
      className={cn('object-contain', className)}
      onError={() => setFailed(true)}
    />
  )
}

/**
 * meta 字段**相对次序**的单一真源。
 *
 * 两面的字段集合本就不同（浏览面有 `#id`/字节进度/动作，入库面有频道/类型/时长），
 * 不强求字段完全一致 —— 要求的是**共同字段的相对次序一致**：先「是什么」，
 * 再「多大/多长」，再「何时」，状态永远收尾。BUG-727 的「来源 + 时间贴右端」
 * 是布局分组裁定，P0 不推翻；分组内的次序仍由本常量约束。
 */
export const TG_META_ORDER = [
  'messageId',
  'channel',
  'type',
  'size',
  'duration',
  'progress',
  'date',
  'status',
] as const

export type TgMetaField = (typeof TG_META_ORDER)[number]

/** 供验收脚本/单测断言的契约占位（防止契约常量被删后仍恒绿）。 */
export function tgMetaOrderOf(fields: Partial<Record<TgMetaField, ReactNode>>): TgMetaField[] {
  return TG_META_ORDER.filter((k) => fields[k] !== undefined && fields[k] !== null)
}

/**
 * meta 行**唯一外观**：字号 / 颜色 / 间距三件从一处取，字段相对次序由 `TG_META_ORDER`
 * 驱动（缺失段不渲染，不给 `—` 占位）。浏览面把「来源 + 时间」贴右端的布局分组裁定
 * 不在此处 —— 那是 `messageId/channel/type/size/duration/progress/date/status` 之外的
 * 附加簇，调用方在 `<TgMetaLine>` 之后另行追加，不破坏簇内次序。
 */
/**
 * BUG-1388 二次 NG 根治：meta 块**自包含**，块内**原子排布**，只有一个收缩点。
 *
 * 旧修复只给 status 加 `shrink-0 whitespace-nowrap`，但 `flex-nowrap` 只禁止 item
 * 跨行，不禁止 item 内部断行；size/date/duration 仍是 `flex-shrink:1`，窄容器下
 * `239 MB` / `12/17 08:56` 在空格处被拆成两行，整块高度随之膨胀。
 *
 * 新口径：
 *   - `TG_META_LINE_CLASS` = `w-fit flex-nowrap`：块宽由内容决定，窄时整块参与
 *     外层排布；不写 `max-w-full`，否则块被钳到容器宽而 status 跑到块外；
 *   - `TG_META_ATOM_CLASS`：所有事实字段统一 `shrink-0 whitespace-nowrap`；
 *   - `TG_META_CHANNEL_CLASS`：channel 是唯一可收缩 + 截断槽；上限用固定 px，
 *     不用百分比——百分比会按未截断宽度参与 w-fit 计算，留下尾部空隙；
 *   - status 仍在 `TG_META_ORDER` 末位，由同一原子槽收尾，不再单独特判。
 *
 * 标签行整体下移（用户允许的「整体显示排他」）由外层块承担，与本行内部排布无关。
 */
export const TG_META_LINE_CLASS = 'mt-1.5 flex w-fit flex-nowrap items-center gap-x-2 text-[12px] text-muted'
export const TG_META_ATOM_CLASS = 'shrink-0 whitespace-nowrap'
export const TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px] truncate'

export function TgMetaLine({ fields }: { fields: Partial<Record<TgMetaField, ReactNode>> }) {
  const order = tgMetaOrderOf(fields)
  if (order.length === 0) return null
  return (
    <p data-testid="tg-meta-line" className={TG_META_LINE_CLASS}>
      {order.map((k) => (
        <Fragment key={k}>
          {k === 'channel' ? (
            <span className={TG_META_CHANNEL_CLASS}>{fields[k]}</span>
          ) : (
            <span className={TG_META_ATOM_CLASS}>{fields[k]}</span>
          )}
        </Fragment>
      ))}
    </p>
  )
}

/**
 * ★ BUG-1003（用户 2026-11-15 裁定「重新设计规范、统一逻辑」）：TG 卡片**内容原语**
 * 的单一真源。
 *
 * 此前标签 / 相册引用在两面各写一套：
 *   · 浏览面 `CaptionText` 标签段 = `bg-accent/15 px-0.5 font-medium text-accent`；
 *   · 浏览面相册计数 / 链接卡组标签 = `font-medium text-accent` / `bg-accent/10`；
 *   · 入库面相册 = `font-medium text-accent`，标签**完全不渲染**（数据有但没画）。
 *
 * 现收口到两个芯片组件 + 两个 class 常量：凡标签 / 相册引用，三面（浏览 caption /
 * 入库 / 链接卡）只能从这儿取，禁止再手写 `bg-accent/15` 之类「差不多」值。
 */

/** 标签 / hashtag 芯片**唯一外观**（尺寸 / 配色 / 圆角从一处取）。 */
export const TG_TAG_CHIP_CLASS = 'rounded bg-accent/15 px-1 py-0.5 text-[11px] font-medium text-accent'

/** 标签 / hashtag 芯片**唯一组件**：三面 caption 段 / 派生标签 / 组标签全走它。 */
export function TgTagChips(props: {
  tags?: string[]
  onTag?: (tag: string) => void
  /** 兼容锚点：频道流沿用历史 `caption-tag`（BUG-099 精筛入口），其余面用默认值。 */
  testId?: string
}) {
  const { tags, onTag, testId = 'tg-tag-chip' } = props
  if (!tags || tags.length === 0) return null
  return (
    <span className="flex flex-wrap items-center gap-1">
      {tags.map((tag, i) =>
        onTag ? (
          <button
            key={i}
            type="button"
            className={TG_TAG_CHIP_CLASS}
            onClick={() => onTag(tag)}
            data-testid={testId}
            data-tag={tag}
          >
            {tag}
          </button>
        ) : (
          <span key={i} className={TG_TAG_CHIP_CLASS} data-testid={testId} data-tag={tag}>
            {tag}
          </span>
        ),
      )}
    </span>
  )
}

/** 相册引用芯片**唯一外观**。 */
export const TG_ALBUM_CHIP_CLASS = 'shrink-0 rounded bg-accent/10 px-1 text-[11px] font-medium text-accent'

/** 相册引用芯片**唯一组件**：入库面 `相册 · N`、浏览面相册计数、链接卡组标签同源。 */
export function TgAlbumChip(props: { n?: number; label?: string; testId?: string }) {
  const { t } = useTranslation()
  const { n, label, testId = 'tg-album-chip' } = props
  if (n == null || n <= 0) return null
  return (
    <span className={TG_ALBUM_CHIP_CLASS} data-testid={testId}>
      {label ?? t('tg.albumN', { n })}
    </span>
  )
}

/**
 * ★ BUG-1003：`TgCardView` —— TG 卡片的**统一内容视图模型**。
 *
 * 入库面（`TgHitView`）与频道流（`FeedItem`）是两条数据链；同一份 TG 内容在三面
 * 渲染，字段口径却漂移（标签、相册、类型、时间各取各的）。本类型把各面都映射进同一
 * 个内容形状，**渲染原语（TgTagChips / TgAlbumChip / TgMetaLine / TgThumb）只吃它**，
 * 于是「同一内容在两面长得不一样」在结构上不可表达。
 * 第五次裁定（零差异）：连布局也由 `TgCardRow` / `TgCardDetail` 唯一产出，
 * 不再保留任何面的形状语言（推翻 BUG-768 的两套模板裁定）。
 */
export interface TgCardView {
  channelId: number
  messageId: number
  type?: string
  title: string
  fileName?: string
  caption?: string
  /** 后端派生的标签段（浏览面 / 已入库消息带；收集命中只有原始 caption）。 */
  captionSegments?: CaptionSeg[]
  mimeType?: string
  channelTitle?: string
  size?: number
  duration?: number
  date?: number
  downloaded?: boolean
  /** 相册成员数（≥2 = 相册；1 或 0 = 单条）。 */
  albumCount?: number
  groupId?: string
}

/** 从任意一面数据派生标签数组（去 `#`、去重、保序），两面共用。 */
export function tagsOf(view: Pick<TgCardView, 'captionSegments' | 'caption'>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  if (view.captionSegments && view.captionSegments.length > 0) {
    for (const s of view.captionSegments) {
      if (s.isTag && s.tag && !seen.has(s.tag)) {
        seen.add(s.tag)
        out.push(s.tag)
      }
    }
    if (out.length > 0) return out
  }
  // 兜底：从原始 caption 抽 `#tag`（收集命中无 segments 时）。
  const cap = view.caption ?? ''
  const re = /#([^\s#@]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(cap)) != null) {
    const tag = m[1]
    if (!seen.has(tag)) {
      seen.add(tag)
      out.push(tag)
    }
  }
  return out
}
