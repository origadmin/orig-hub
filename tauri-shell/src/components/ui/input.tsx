import * as React from 'react'
import { cn } from '../../lib/utils'

/**
 * 规范（用户 2026-11-06 裁定）：所有输入框必须共用同一模板，**先模板再套用，
 * 禁止调用方单独配置尺寸参数**。
 *
 * 实现：基础模板锁定唯一尺寸（`h-8` / `text-sm` / 统一边框圆角内边距），调用方
 * 传入的 `h-*` / `text-*` 尺寸类**一律剥离**，不允许覆盖——谁传都长一样。
 * 仅保留语义/布局类（`w-*` / `mt-*` / `pr-*` 等）由调用方决定。
 */
function stripSizing(cls?: string): string {
  if (!cls) return ''
  return cls
    .split(/\s+/)
    .filter(
      (t) =>
        !/^h-\d/.test(t) &&
        !/^text-(xs|sm|base|lg|xl|2xl|3xl)$/.test(t),
    )
    .join(' ')
}

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'flex h-8 w-full rounded-md border border-border-subtle bg-surface px-3 py-1 text-sm text-fg-strong placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 disabled:opacity-50 transition-colors',
      stripSizing(className),
    )}
    {...props}
  />
))
Input.displayName = 'Input'
