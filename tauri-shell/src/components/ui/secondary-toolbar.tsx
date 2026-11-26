import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '../../lib/utils'

/**
 * BUG-1152 R0：次级工具栏的**唯一原语**（`toolbar-content-standard.md` G3）。
 *
 * 本组件只承担语义与唯一 testid，**不定义第三套视觉样式**：行内布局、间距、
 * 边框一律由调用方用既有 class 传入（媒体详情 `series-actions-row` 与格式转换
 * `transcode-actions-row` 逐 px 同款）。新增页面动作行必须用它，禁止再造
 * `*-actions-row` 裸 div。
 *
 * 层级约束（标准 §3）：这里只放功能按钮 / 可变按钮 / 读数；标题（`page-title`）
 * 与搜索输入框归工具栏，不放这里。
 */
export interface SecondaryToolbarProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode
  /**
   * 既有业务 testid 原样透传（`series-actions-row` / `transcode-actions-row`），
   * 历史验收零改动；conformance 统一靠 `data-secondary-toolbar` 识别本原语。
   */
  testId?: string
}

export function SecondaryToolbar({ children, testId, className, ...rest }: SecondaryToolbarProps) {
  return (
    <div
      {...rest}
      className={cn(className)}
      data-testid={testId ?? 'secondary-toolbar'}
      data-secondary-toolbar="1"
    >
      {children}
    </div>
  )
}
