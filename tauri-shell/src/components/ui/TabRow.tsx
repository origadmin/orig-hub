import * as React from 'react'
import { cn } from '../../lib/utils'

/**
 * Tab 行原语 —— 「我在看哪一屏」的唯一实现。
 *
 * 为什么必须收成一个组件（BUG-1010，2026-11-14 用户裁定）：
 * 用户原话「**标准订制有问题！导致违反！重新规范。px 级别对齐。**」
 * 旧 `docs/standards/tabs.md` T4 写「Tab 自身 `h-full`，下划线与所在行的下边框
 * 同线（判据：Tab 的 bottom 与容器 border-bottom 距离 = 0）」—— 这条按字面
 * 实现**永远做不到同线**：`h-8` 行带 `border-b` ⇒ 内容盒只有 31px，`h-full` 的
 * Tab 也只能长 31px，2px 下划线停在分隔线的**上沿**，于是露出「2px 绿 + 1px 灰」
 * 的双层线。更糟的是标准只是文档，媒体详情与格式转换各抄一遍 class 串，
 * 抄出了两种行高（16px / 18px）和两种主工具栏内边距（4-4 / 8-4）的漂移。
 *
 * 现在 px 模型只在**这里**定义一次：
 *
 * | 量 | 值 | 怎么来的 |
 * | --- | --- | --- |
 * | 行盒高 | 32px | `h-8`（含 1px 分隔线，内容盒 31px） |
 * | Tab 盒高 | 32px | 行 `items-stretch` + Tab `-mb-px` ⇒ 31 − (−1) = 32 |
 * | 下划线 | 2px，**覆盖**分隔线 | Tab 盒越过内容盒 1px，下划线压住那条灰线（单线） |
 * | 文字 | 12px / 18px 行高 | `text-[12px] leading-[18px]` |
 * | Tab 间距 | 12px | 行 `gap-3` |
 * | 文字左右 padding | 0 | 下划线与文字同宽（T5） |
 * | 行内首元素左缘 | = 行内容左缘 | 行容器不额外加横向 padding；页面级 inset 由外层给 |
 *
 * 门禁：`tauri-shell/verify/verify_transcode_toolbars.cjs` T11（零公差：`tab.bottom
 * === row.bottom`、`tab.h === 32`、`lineHeight === '18px'`）+ T12（格式转换页与
 * 媒体详情页逐项相等，0 公差）。
 */
export const TAB_ROW_HEIGHT = 32
export const TAB_ROW_FONT = 'text-[12px] leading-[18px]'

export type TabRowItem = {
  /** 稳定键（列表 key + aria 关联）。 */
  id: string
  /** Tab 文案（可含计数等内联片段）。 */
  label: React.ReactNode
  active: boolean
  onSelect: () => void
  testId: string
  title?: string
}

export function TabRow(props: {
  testId: string
  /** `aria-label`：这一行切的是哪一屏。 */
  ariaLabel: string
  items: TabRowItem[]
  /** 行内主操作（T6/T7：贴右端、与 Tab 同款、无底色、`h-full`）。 */
  action?: React.ReactNode
  /** 行容器附加类（页面级横向内缩用它，别加到 Tab 上）。 */
  className?: string
}) {
  const { testId, ariaLabel, items, action, className } = props
  return (
    <div
      data-testid={testId}
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'flex h-8 min-w-0 shrink-0 items-stretch gap-3 border-b border-border-subtle/60',
        className,
      )}
    >
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="tab"
          aria-selected={it.active}
          onClick={it.onSelect}
          data-testid={it.testId}
          title={it.title}
          /* 不给 `h-full`：`h-full`（100% 内容盒 = 31px）会压过 stretch，
             `-mb-px` 就失效；只靠 `items-stretch` + `-mb-px` 才能拿到 32px。 */
          className={cn(
            '-mb-px flex items-center border-b-2 transition-colors',
            TAB_ROW_FONT,
            it.active
              ? 'border-accent font-semibold text-fg-strong'
              : 'border-transparent text-muted hover:text-fg-mid',
          )}
        >
          {it.label}
        </button>
      ))}
      {action ? (
        /* 行内动作盒同样 `-mb-px + items-stretch`：高度与 Tab 严格相等（T6）。 */
        <span className="-mb-px ml-auto flex items-stretch">{action}</span>
      ) : null}
    </div>
  )
}

/**
 * Tab 行内动作的外观（T6/T8）：原生 `<button>`、无底色、12px、hover 只改文字色。
 * 供调用方 `<TabRow action={<button className={TAB_ROW_ACTION_CLASS}>…} />`。
 */
export const TAB_ROW_ACTION_CLASS =
  'flex items-center gap-1 border-b-2 border-transparent text-[12px] leading-[18px] text-muted hover:text-fg-mid'
