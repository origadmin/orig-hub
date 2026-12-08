import * as React from 'react'
import { X } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Input } from './input'
import { TOOLBAR_FIELD_HEIGHT } from './clearable-input'

/**
 * BUG-1194 / M21：筛选词 / 搜索词共用的 token 输入框。
 *
 * 用户裁定（2026-12-08 22:50）：不要「+ 添加文字」这类额外一步——点击框内任意处
 * 就是光标，输入即搜索。两处视图（TG 筛选命中、媒体库搜索）必须同一形态：
 * 同高 `TOOLBAR_FIELD_HEIGHT`、同圆角/边框/底色、标签在框内、清除只有框尾一个 X。
 *
 * 结构约束：容器是唯一可见框（同 BUG-860，内层 Input 用 `bare`），焦点环归容器；
 * 点击非按钮区域一律聚焦输入框；标签 × 只删本片，不触发聚焦抢焦点。
 */
export interface TokenChip {
  key: string
  label: string
  removeLabel?: string
  onRemove?: () => void
  testid?: string
  removeTestid?: string
}

export interface TokenSearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'children' | 'onClick'> {
  value: string
  onChange: (value: string) => void
  chips?: readonly TokenChip[]
  testid?: string
  containerTestid?: string
  /** 容器提示（如 caption-only 口径），与输入框 aria-label 分开。 */
  containerTitle?: string
  clearTestid?: string
  clearLabel?: string
  showClear?: boolean
  onClear?: () => void
  leftAdornment?: React.ReactNode
  containerClassName?: string
}

export const TokenSearchInput = React.forwardRef<HTMLInputElement, TokenSearchInputProps>(
  (
    {
      value,
      onChange,
      chips,
      testid,
      containerTestid = 'token-search-input',
      containerTitle,
      clearTestid,
      clearLabel,
      showClear,
      onClear,
      leftAdornment,
      containerClassName,
      className,
      ...rest
    },
    ref,
  ) => {
    const localRef = React.useRef<HTMLInputElement | null>(null)
    const setRefs = (el: HTMLInputElement | null) => {
      localRef.current = el
      if (typeof ref === 'function') ref(el)
      else if (ref) (ref as React.MutableRefObject<HTMLInputElement | null>).current = el
    }
    return (
      <div
        className={cn(
          'relative flex min-w-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap rounded-md border border-border-subtle bg-surface-2/40 px-2 transition-colors focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/40',
          TOOLBAR_FIELD_HEIGHT,
          containerClassName,
        )}
        data-testid={containerTestid}
        title={containerTitle}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) localRef.current?.focus()
        }}
      >
        {leftAdornment}
        {chips?.map((c) => (
          <span
            key={c.key}
            className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded bg-accent/15 px-1.5 text-[12px] text-fg-strong"
            data-testid={c.testid}
            data-token={c.key}
          >
            <span className="max-w-[10rem] min-w-0 truncate" title={c.label}>{c.label}</span>
            {c.onRemove ? (
              <button
                type="button"
                aria-label={c.removeLabel ?? c.label}
                title={c.removeLabel ?? c.label}
                data-testid={c.removeTestid}
                onClick={c.onRemove}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-mid hover:bg-accent/20 hover:text-accent"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </span>
        ))}
        <Input
          ref={setRefs}
          bare
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          data-testid={testid}
          className={cn('h-full min-w-[5rem] flex-1 text-[12px]', className)}
          {...rest}
        />
        {value || showClear ? (
          <button
            type="button"
            onClick={onClear}
            aria-label={clearLabel}
            title={clearLabel}
            data-testid={clearTestid}
            className="absolute right-1 top-1/2 flex h-6 w-6 shrink-0 -translate-y-1/2 items-center justify-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    )
  },
)
TokenSearchInput.displayName = 'TokenSearchInput'
