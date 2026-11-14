import type { ReactNode } from 'react'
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
 * 卡片外壳：圆角 / 边框 / 背景 / 内距**唯一真源**。
 *
 * 基准取入库面（`rounded-md`）—— BUG-735 用户定稿「整体样式采用查询方案」。
 * 浏览面气泡的 `rounded-tl-md`（聊天气泡尾巴）与 `max-w-[88%]`（对侧呼吸位）
 * 属**聊天流形状语言**，由调用方以 extra 追加，不进本契约。
 */
export const TG_CARD_RADIUS = 'rounded-md'
export const TG_CARD_SHELL = `${TG_CARD_RADIUS} border bg-surface p-2.5`

/** 组合外壳类：契约 + 高亮描边（BUG-305：高亮只加描边，不改布局）+ 调用方附加形状。 */
export function tgCardClass(extra?: string, highlighted = false): string {
  return cn(
    TG_CARD_SHELL,
    highlighted ? 'border-accent ring-2 ring-accent/70' : 'border-border-subtle',
    extra,
  )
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
