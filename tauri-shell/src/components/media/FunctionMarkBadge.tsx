import type { ReactNode } from 'react'
import { useItemMarkLabels } from './useItemMarkLabels'

/**
 * BUG-1279 / WM14：来源行「一眼见真」徽标位的 1:1 替换。
 *
 * 同一位置、同一 testid、同一几何 token：
 * - 没有自定义标记 ⇒ 原样渲染 verdict 徽标（原厂·优质 / 第三方脏水印）；
 * - 有自定义标记 ⇒ 在该位置显示标记名（多个用 ` · ` 连接），verdict 徽标不再出现。
 *
 * 用户 2026-12-04 21:46「原厂·优质显示在哪? V 替换效果在哪? 1:1 替换!」——
 * 不再在别的按钮旁边加旁路摘要，替换就发生在这个固定徽标位。
 */
export function FunctionMarkBadge(props: {
  itemId?: number | null
  verdictBadge: ReactNode
  testId: string
}) {
  const labels = useItemMarkLabels(props.itemId)
  if (labels.length === 0) return <>{props.verdictBadge}</>
  const text = labels.map((l) => l.name).join(' · ')
  return (
    <span
      className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent"
      data-testid={props.testId}
      data-mark-ids={labels.map((l) => l.id).join(',')}
      title={text}
    >
      {text}
    </span>
  )
}
