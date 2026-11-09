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
  React.InputHTMLAttributes<HTMLInputElement> & {
    /**
     * 裸输入（BUG-860）：不画边框/底色/内边距，只保留文字样式。
     *
     * 用于**复合字段**（搜索框 = 容器画一个框 + 左图标 + 内层输入 + 清除按钮）：
     * 容器的可见框与模板 Input 自带的框会叠成「框里套框」（CDP 实测内层比外层
     * 上下各内缩 1px、两层底色不通透）。复合字段的唯一可见框归容器所有，
     * 内层必须裸 —— 这是模板的合法变体，不是调用方临时改样式。
     */
    bare?: boolean
  }
>(({ className, bare, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      // 圆角也必须跟着分支走（不能留在基类里）：Tailwind 的 `rounded-md` 与
      // `rounded-none` 属于同一属性、CSS 里的先后由主题顺序决定而不是 class 书写
      // 顺序，两个都写的时候 `rounded-md` 恒胜 ⇒ 裸变体会静默留下 12px 圆角
      // （BUG-860 验收 A 段实测 radius=12 才发现的）。
      'flex h-8 w-full px-3 py-1 text-sm text-fg-strong placeholder:text-muted disabled:opacity-50 transition-colors',
      bare
        ? 'rounded-none border-0 bg-transparent px-0 py-0 focus-visible:outline-none'
        : 'rounded-md border border-border-subtle bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
      stripSizing(className),
    )}
    {...props}
  />
))
Input.displayName = 'Input'
