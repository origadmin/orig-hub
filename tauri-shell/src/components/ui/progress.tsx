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
   * 进度条填充色（下载行视觉标准 §3 / BUG-1213）：
   *   - `accent` 通用进度（默认）；
   *   - `success` 在途传输进度（绿条）；
   *   - `warning` 中断 / 已取消（琥珀，停住的传输）；
   *   - `danger` 失败 / 出错（红条）。
   *
   * BUG-1213 用户裁定废掉「绿不随状态变」旧条款：进度条即使只表达传输量，
   * 停住/失败的行也不能维持满格绿条——那会被读成「绿色错误」。颜色跟随结果状态，
   * 但**数值**仍只表达传输量，二者不混在一处。
   */
  tone?: 'accent' | 'success' | 'warning' | 'danger'
}

/** 进度条 tone → 填充色类（唯一派生点，禁止散落三元表达式）。 */
export function progressToneClass(tone: ProgressProps['tone']): string {
  if (tone === 'success') return 'bg-success'
  if (tone === 'warning') return 'bg-warning'
  if (tone === 'danger') return 'bg-danger'
  return 'bg-accent'
}

/**
 * 任务状态词 → 进度条 tone（BUG-1213 唯一真源）。
 * 引擎行 `error|cancelled|interrupted` 与 TG 入库行 `failed|interrupted|cancelled`
 * 两套词表在此收敛；新增状态必须在此显式归类，禁止调用方各自写三元。
 */
export function taskProgressTone(status: string): NonNullable<ProgressProps['tone']> {
  if (status === 'error' || status === 'failed') return 'danger'
  if (status === 'interrupted' || status === 'cancelled') return 'warning'
  return 'success'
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
          progressToneClass(tone),
          animated && 'animate-pulse-slow',
        )}
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, transitionDuration: `${smoothMs}ms` }}
      />
    </div>
  ),
)
Progress.displayName = 'Progress'
