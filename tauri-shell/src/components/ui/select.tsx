import * as React from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { cn } from '../../lib/utils'

/**
 * 统一下拉组件（BUG-551，2026-10-29）。
 *
 * 取代全仓散落的 8 处原生 `<select>`。原生 select 有三个平台级缺陷无法在 CSS 层修：
 *   ① 箭头是 UA 自绘，`px-*` 只控文字侧内边距 ⇒ 箭头左右余白永远不对称；
 *   ② 弹出列表宽度由浏览器按内容自定 ⇒ 长 option（标题+URL）横向撑破布局、无上限；
 *   ③ 无内置过滤 ⇒ 候选一多只能滚动盲找。
 *
 * 本组件一次性钉死三件事：
 *   - 触发器 `gap-2 + px-2.5` + 右侧固定 ChevronDown ⇒ 图标/文字/箭头余白**对称**；
 *   - 弹出层 `w-full`（= 触发器宽）+ option `min-w-0 flex-1 truncate` ⇒ 文字**限宽截断**，不破坏布局；
 *   - `filterable` 时顶部过滤输入框 ⇒ 候选可检索（合并剧集等几十部的场景必需）。
 *
 * 高度默认 `h-8`（统一刻度）；个别密集工具条用 `triggerClassName` 覆写为 `h-7` 等，
 * 但对称余白/限宽/可过滤三契约不变量**不因覆写而失效**。
 */
export interface SelectOption {
  value: string
  label: string
  /** 右对齐附加标签，如合并剧集的「(N集)」—— 恒 `shrink-0`，与左标签纵向对齐 */
  rightLabel?: string
  /** 左侧点缀（emoji 或图标），`shrink-0` 不挤压文字 */
  icon?: React.ReactNode
  disabled?: boolean
}

export function NativeSelect(props: {
  value: string | null
  onChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  filterable?: boolean
  disabled?: boolean
  className?: string
  /** 覆写触发器外观（高度/底纹等），三契约不变量由组件保证 */
  triggerClassName?: string
  ariaLabel?: string
  id?: string
  testId?: string
}) {
  const {
    value,
    onChange,
    options,
    placeholder,
    filterable,
    disabled,
    className,
    triggerClassName,
    ariaLabel,
    id,
    testId,
  } = props

  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [active, setActive] = React.useState(0)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)

  const selected = options.find((o) => o.value === value) ?? null
  const q = query.trim().toLowerCase()
  const filtered = q
    ? options.filter((o) => `${o.label} ${o.rightLabel ?? ''}`.toLowerCase().includes(q))
    : options

  React.useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  React.useEffect(() => {
    if (!open) return
    setQuery('')
    const idx = filtered.findIndex((o) => o.value === value)
    setActive(idx >= 0 ? idx : 0)
    if (filterable) requestAnimationFrame(() => inputRef.current?.focus())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const choose = (o: SelectOption) => {
    if (o.disabled) return
    onChange(o.value)
    setOpen(false)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(filtered.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (filtered[active]) choose(filtered[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        id={id}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex h-8 w-full items-center gap-2 rounded-md border border-border-subtle bg-surface px-2.5 text-xs text-fg-strong transition-colors',
          'hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
          'disabled:cursor-not-allowed disabled:opacity-50',
          triggerClassName,
        )}
      >
        {selected?.icon ? (
          <span className="shrink-0 text-[13px] leading-none">{selected.icon}</span>
        ) : null}
        <span className={cn('min-w-0 flex-1 truncate text-left', !selected && 'text-muted')}>
          {selected ? selected.label : placeholder ?? ''}
        </span>
        {selected?.rightLabel ? (
          <span className="shrink-0 text-[11px] text-muted">{selected.rightLabel}</span>
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full overflow-hidden rounded-md border border-border-subtle bg-surface shadow-lg">
          {filterable && (
            <div className="flex items-center gap-1.5 border-b border-border-subtle px-2 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setActive(0)
                }}
                onKeyDown={onKey}
                placeholder="过滤…"
                className="w-full bg-transparent text-xs text-fg-strong outline-none placeholder:text-muted"
              />
            </div>
          )}
          <div className="max-h-60 overflow-y-auto py-1" role="listbox" aria-label={ariaLabel}>
            {filtered.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-muted">无匹配项</div>
            ) : (
              filtered.map((o, i) => (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={o.value === value}
                  disabled={o.disabled}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(o)}
                  className={cn(
                    'flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs',
                    i === active ? 'bg-surface-2' : '',
                    o.disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-surface-2',
                  )}
                >
                  {o.icon ? (
                    <span className="shrink-0 text-[13px] leading-none">{o.icon}</span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.rightLabel ? (
                    <span className="shrink-0 text-[11px] text-muted">{o.rightLabel}</span>
                  ) : null}
                  {o.value === value ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-accent" />
                  ) : null}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
