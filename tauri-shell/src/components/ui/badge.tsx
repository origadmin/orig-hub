import * as React from 'react'
import { cn } from '../../lib/utils'

type BadgeVariant = 'default' | 'secondary' | 'success' | 'warning' | 'danger' | 'outline'

const variantClasses: Record<BadgeVariant, string> = {
  default: 'bg-accent/15 text-accent border-accent/30',
  secondary: 'bg-surface-2 text-fg-mid border-border-subtle',
  success: 'bg-success/15 text-success border-success/30',
  warning: 'bg-warning/15 text-warning border-warning/30',
  danger: 'bg-danger/15 text-danger border-danger/30',
  outline: 'border-border-subtle text-fg-soft',
}

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant
}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = 'default', ...props }, ref) => (
    <span
      ref={ref}
      className={cn(
        /*
         * M15（2026-12-02 用户：「下载完成因为标题过长,完成变形」）：
         * 徽章是**定尺寸原子**，任何父容器都不许把它压窄。
         *
         * 旧类只有 `inline-flex items-center rounded-full px-2 py-0.5`，缺两个约束：
         *   · 没有 `whitespace-nowrap` ⇒ 被压窄时文字按字折行；
         *   · 没有 `shrink-0` ⇒ flex 行里标题一长就优先压缩它。
         * 两者叠加的实测形态：下载行的「完成」被挤成竖排两行（完/成），
         * `rounded-full` 跟着撑成椭圆 —— 徽章看起来"变形"。
         */
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4',
        variantClasses[variant],
        className,
      )}
      {...props}
    />
  ),
)
Badge.displayName = 'Badge'
