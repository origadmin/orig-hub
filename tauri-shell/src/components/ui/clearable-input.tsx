import * as React from 'react'
import { X } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Input } from './input'

/**
 * BUG-1189：工具栏输入框的唯一高度 token = 32px（`h-8`），与 `style.md` §3 的
 * `sm` 按钮同源。所有标题栏搜索框的**容器**必须引用本常量，不再各写 `h-7` / `h-8`。
 */
export const TOOLBAR_FIELD_HEIGHT = 'h-8'

export interface ClearableInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  value: string
  onChange: (value: string) => void
  onClear: () => void
  /** 输入框占位符 */
  placeholder?: string
  /** 无障碍标签（同时作为清除按钮 aria-label 前缀） */
  ariaLabel?: string
  /** 清除钮自己的 aria/title（默认 = `清除${ariaLabel}`）。 */
  clearLabel?: string
  /** 输入框 testid；清除按钮为 `${testid}-clear`，可用 clearTestid 覆盖（保验收脚本契约） */
  testid?: string
  clearTestid?: string
  /** 左侧装饰（如搜索图标）：同一需求（搜索框）的结构件，非样式微调 */
  leftAdornment?: React.ReactNode
  /** 右侧装饰（如「搜索中…」）：渲染在清除按钮之前 */
  rightAdornment?: React.ReactNode
  /**
   * 强制显示清除钮（BUG-1028）。
   *
   * 清除钮的默认可见条件是「值非空」，但「有筛选」并不必然等于「有搜索词」：
   * 只点了标签、没输文字时，清除钮本该出现（它是唯一的清除入口）。
   * 调用方据真实条件传 `true`，样式与热区仍由本组件锁死。
   */
  showClear?: boolean
  /** 容器 class（同一需求内的布局差异，如 h-7 w-80 / relative） */
  containerClassName?: string
  /** 输入框 class（同一需求内的布局差异，如 h-8 text-xs） */
  inputClassName?: string
}

/**
 * 统一「可清除输入框」模板（清除按钮样式锁死，BUG-665 口径）。
 *
 * 依据规范：所有同型组件必须用统一模板，先模板再套用，禁止单独配置参数。
 * 此前顶部文件搜索（FilesGlobalSearch）、频道筛选（TgPanel）、TG 全局搜索
 * （TgGlobalSearch）三处各自手搓清除按钮：小写字母 `x` + text-[11px]/text-[12px]，
 * 热区约 12×16、字形随字体漂移；而 TG 全局搜索已按 BUG-665 改为 lucide X + 24×24
 * 热区，三者互不一致 ⇒ 违反「统一组件」铁律。
 *
 * 本组件把**清除按钮的样式锁死在组件内部**，调用方只能传结构性 slot（left/right
 * adornment）与布局 class，不得微调清除按钮本身：
 *   absolute right-1 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center
 *   justify-center rounded text-muted transition-colors hover:bg-surface-2
 *   hover:text-fg-strong ；内部图标 <X className="h-4 w-4" />。
 */
export const ClearableInput = React.forwardRef<HTMLInputElement, ClearableInputProps>(
  (
    {
      value,
      onChange,
      onClear,
      placeholder,
      ariaLabel,
      clearLabel,
      testid,
      clearTestid,
      leftAdornment,
      rightAdornment,
      showClear,
      containerClassName,
      inputClassName,
      className,
      ...rest
    },
    ref,
  ) => (
    <div
      className={cn(
        // BUG-860：容器是**唯一可见框**（边框 / 底色 / 圆角 / 内边距都在这层），
        // 内层 Input 走 `bare` 不画第二层，否则「框里套框」= 用户说的「叠影」。
        // 焦点环也归容器（focus-within），不然环会贴在内层文字框上。
        'relative flex min-w-0 items-center rounded-md border border-border-subtle bg-surface-2/40 px-2 transition-colors focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/40',
        containerClassName,
        className,
      )}
    >
      {leftAdornment}
      <Input
        ref={ref}
        bare
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        data-testid={testid}
        className={cn('pr-7', inputClassName)}
        {...rest}
      />
      {rightAdornment}
      {value || showClear ? (
        <button
          type="button"
          onClick={onClear}
          aria-label={clearLabel ?? (ariaLabel ? `清除${ariaLabel}` : '清除')}
          title={clearLabel ?? (ariaLabel ? `清除${ariaLabel}` : '清除')}
          data-testid={clearTestid ?? (testid ? `${testid}-clear` : 'clearable-input-clear')}
          className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg-strong"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  ),
)
ClearableInput.displayName = 'ClearableInput'
