import { Fragment, type ReactNode } from 'react'
import { tgThumbUrl } from '../../api/tg'
import { cn } from '../../lib/utils'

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

/** 浏览面气泡兼容入口（primary tone + 高亮描边），语义等同 `tgCardShell({tone:'primary'})`。 */
export function tgCardClass(extra?: string, highlighted = false): string {
  return tgCardShell({ tone: 'primary', extra, highlighted })
}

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
  return (
    <img
      src={tgThumbUrl(channelId, messageId)}
      alt={alt ?? ''}
      loading="lazy"
      className={cn('object-contain', className)}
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
export const TG_META_LINE_CLASS = 'mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted'

export function TgMetaLine({ fields }: { fields: Partial<Record<TgMetaField, ReactNode>> }) {
  const order = tgMetaOrderOf(fields)
  if (order.length === 0) return null
  return (
    <p className={TG_META_LINE_CLASS}>
      {order.map((k) => (
        <Fragment key={k}>{fields[k]}</Fragment>
      ))}
    </p>
  )
}
