/**
 * 固定值槽（用户 2026-11-11 强制标准，见 `docs/standards/value-slot-standard.md`）。
 *
 * 「任何占位都是固定的，动态值必须和静态值搭配显示（标题+内容）。不存在当前这种
 * 速度可以隐藏显示的实现方式。」
 *
 * 旧实现把读数写成 `{isActive && <span>…</span>}` / `{speedText ? … : null}`：
 * 不下载时**整个字段消失**，用户分不清「没有这个字段」还是「这个字段暂时没有值」。
 * 本组件让这两种状态不可表达：
 *   1. 槽节点恒在（调用方无条件渲染 `<ValueSlot/>`）；
 *   2. 静态 label 恒在；
 *   3. `value: string`（不是 `string | null`），空值由组件兜底为 `—` —— 「不传值」
 *      在类型层就写不出来，传空串也渲得出可见内容。
 *
 * 「取不到 ≠ 没有」：调用方给 `—` / `未知（原因）` / 排队原因，绝不隐藏、绝不拿 `0` 冒充。
 */
export const SLOT_UNKNOWN = '—'

const TONE_CLASS: Record<'default' | 'accent' | 'muted' | 'danger', string> = {
  default: 'text-fg-mid',
  accent: 'text-accent',
  muted: 'text-muted',
  danger: 'text-danger',
}

export function ValueSlot({
  label,
  value,
  testId,
  tone = 'default',
  title,
}: {
  /** 静态标题（i18n 文案），**不许**由状态驱动。 */
  label: string
  /** 动态值；允许显式 `—` / 原因文案。传空串时组件强制显示 `—`。 */
  value: string
  /** 探针锚点：任意状态下都能定位到「标题 + 值」这一对。 */
  testId: string
  tone?: 'default' | 'accent' | 'muted' | 'danger'
  title?: string
}) {
  const shown = value.trim() ? value : SLOT_UNKNOWN
  return (
    <span
      className="inline-flex shrink-0 items-baseline gap-1 font-mono text-xs tabular-nums"
      data-testid={testId}
      data-value={shown}
      title={title}
    >
      <span className="text-muted">{label}</span>
      <span className={TONE_CLASS[tone]}>{shown}</span>
    </span>
  )
}
