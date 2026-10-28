import * as React from 'react'
import { cn } from '../../lib/utils'

export interface ProgressProps
  extends React.HTMLAttributes<HTMLDivElement> {
  value?: number
  /** 下载中脉冲动画 */
  animated?: boolean
  /** 宽度过渡时长 ms：轮询间隔大的场景（如 5s）设为接近轮询周期，进度观感近似匀速 */
  smoothMs?: number
  /**
   * 进度条填充色（下载行视觉标准 §2）：
   *   - `accent` 通用进度（默认）；
   *   - `success` 下载/入库传输进度（绿条，用户 2026-10-29 裁定「下载进度应该显示绿色进度条」）。
   */
  tone?: 'accent' | 'success'
}

export const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
  ({ className, value = 0, animated = false, smoothMs = 300, tone = 'accent', ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'relative h-1.5 w-full overflow-hidden rounded-full bg-surface-2',
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          'h-full rounded-full transition-all ease-out',
          tone === 'success' ? 'bg-success' : 'bg-accent',
          animated && 'animate-pulse-slow',
        )}
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, transitionDuration: `${smoothMs}ms` }}
      />
    </div>
  ),
)
Progress.displayName = 'Progress'
