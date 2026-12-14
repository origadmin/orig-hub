import type { ReactNode } from 'react'
import { cn } from '../lib/utils'
import { TaskError } from '../components/ui/TaskError'
import { useTranslation } from '../i18n'

/**
 * **插件共通页面模板 · 页面壳**（BUG-848 / 2026-10-30 裁定 §「模板 = 两半合并」）。
 *
 * ## 它解决什么
 *
 * 到 2026-11-08 为止每个插件页各写各的外壳：转码页自带 `overflow-y-auto px-4 py-4`、
 * 自写行骨架、自造 `bg-surface-1`/`bg-surface-0`（`styles.css` 的 `@theme inline` 只定义
 * 了 `surface / surface-2 / surface-3` ⇒ 这两个类名**不产出任何规则**，背景静默失效，
 * BUG-790 同型事故）。下一个插件页还会重做一遍 —— 于是每次新增插件都是「再来一次
 * 样式分叉」，这正是用户两次复述的「完全脱离初衷」。
 *
 * ## 唯一真源 = 下载页
 *
 * 本壳的根容器/间距/空态/错误态**逐字**取自下载页（`domains/download/DownloadPanel.tsx`），
 * 下载页随后改用本壳 —— 于是「下载页是标准样板」从口头约定变成**代码真源**
 * （改壳 = 改所有页，不再有第二份可漂移的实现）。
 *
 * ## 槽位（顺序即 DOM 顺序，不可换）
 *
 * 1. `selection`：右栏底部浮层动作条（`SelectionBar`，相对本壳根容器 absolute
 *    定位，BUG-1367；放首位是为了与下载页既有 DOM 顺序一致，验收脚本的行序断言
 *    不受影响）；
 * 2. `title`：页面标题 —— **只有插件域传**。内置域的 `page-title` 由
 *    `shell/ContextBar.tsx` 提供；同屏 `page-title` 必须恰好 1 个（判据③）。
 * 3. `toolbar`：置顶区（banner / 概览 / 分段控制），`shrink-0`；
 * 4. `children`：主内容（列表/表格/表单），`flex-1 min-h-0`；
 * 5. `footer`：页脚操作区（很少用）。
 *
 * 页面内滚动归本壳：`main` 不再为单个视图挂 `overflow-y-auto p-4`（那是「各页各写
 * 留白」的温床）。留白只有一个来源 = `PAGE_GUTTER`。
 */
export const PAGE_GUTTER = 'p-4'

export function PageTemplate(props: {
  /** 页面标题（插件域用；内置域由 ContextBar 提供，勿传，避免双 `page-title`）。 */
  title?: string
  /** 标题右槽动作（`page-primary-action` 语义位）。 */
  primaryAction?: ReactNode
  /** 标题次级信息（`page-secondary-info` 语义位）。 */
  secondaryInfo?: ReactNode
  /** 过滤/分段控制（`page-filter` 语义位）。 */
  filter?: ReactNode
  /** 底部浮层选择条槽位（DOM 首位，与下载页既有顺序一致）。 */
  selection?: ReactNode
  /** 置顶区：banner / 概览 / 工具栏（shrink-0）。 */
  toolbar?: ReactNode
  /** 主内容区（flex-1 min-h-0）。 */
  children: ReactNode
  /** 页脚操作区。 */
  footer?: ReactNode
  /** 是否再加一层页面留白（默认 true = 标准 `p-4`；内嵌场景可关）。 */
  gutter?: boolean
  /** 根容器 testid（默认 `page-template`；各域可传自己的稳定 id）。 */
  testId?: string
}) {
  const {
    title,
    primaryAction,
    secondaryInfo,
    filter,
    selection,
    toolbar,
    children,
    footer,
    gutter = true,
    testId = 'page-template',
  } = props

  return (
    <div
      /* BUG-1367：`relative` 是本壳内批量动作条（`selection` 槽的 SelectionBar）
         的定位锚点 —— `absolute bottom-4` 相对本内容区居中，而不是穿过左导航 /
         状态栏的整个视口。剧集墙一侧的对应锚点是 MediaLibraryPanel 主区。 */
      className={cn('relative flex h-full min-h-0 flex-col gap-3', gutter && PAGE_GUTTER)}
      data-testid={testId}
    >
      {selection}

      {title ? (
        <div className="flex shrink-0 items-center gap-2" data-testid="page-template-header">
          <h2 className="min-w-0 truncate text-[13px] font-semibold text-fg-strong" data-testid="page-title">
            {title}
          </h2>
          {secondaryInfo ? (
            <span className="shrink-0 text-[11px] text-muted" data-testid="page-secondary-info">
              {secondaryInfo}
            </span>
          ) : null}
          {filter ? (
            <div className="ml-auto shrink-0" data-testid="page-filter">
              {filter}
            </div>
          ) : null}
          {primaryAction ? (
            <div className="ml-auto shrink-0" data-testid="page-primary-action">
              {primaryAction}
            </div>
          ) : null}
        </div>
      ) : null}

      {toolbar ? <div className="flex shrink-0 flex-col gap-2">{toolbar}</div> : null}

      <div className="flex min-h-0 flex-1 flex-col gap-2">{children}</div>

      {footer ? <div className="shrink-0">{footer}</div> : null}
    </div>
  )
}

/**
 * **标准空态**（与下载页 `dl-empty` 逐字一致：图标方块 + 标题 + 提示）。
 *
 * 为什么要抽：空态是「没有数据」的唯一合法呈现，每个页各画一个就会出现
 * 「下载页 16×16 圆角方块 + text-sm 标题、转码页纯灰字」这类不一致 —— 用户看到的是
 * 同一个产品里的两种性格。`testId` 由调用方给（保持各域既有 testid 不变）。
 */
export function PageEmpty(props: {
  title: string
  hint?: string
  /** 图标（默认下载页同款「下载箭头」由调用方传；不传则不画方块）。 */
  icon?: ReactNode
  testId?: string
}) {
  const { title, hint, icon, testId } = props
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center py-24 text-center"
      data-testid={testId ?? 'page-empty'}
    >
      {icon ? (
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-2">
          {icon}
        </div>
      ) : null}
      <h3 className="mt-4 text-sm font-medium text-fg-mid">{title}</h3>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  )
}

/**
 * **标准错误态**（与下载页 `dl-error` 一致：有界原因摘要 + 重试入口）。
 *
 * 「取不到」≠「没有」：错误态必须说出原因，不得渲染成空态（否则用户看到
 * 「什么都没有」而不是「服务没连上」，这正是 BUG-176 的教训）。
 *
 * 但「说出原因」**不等于**「原文直出」（2026-11-13 裁定）：`message` 常是接口原文
 * （`HTTP 500 …` / 传输层英文 / 栈片段），界面只给 `describeUiError` 折出的摘要，
 * 原文进「复制错误报告」。渲染统一走 `TaskError`，与下载列表行同一原语。
 */
export function PageError(props: {
  /** 失败原因（可为空：来源确实没给原因时给兜底文案，不渲染空态）。 */
  message: string | null | undefined
  retryLabel?: string
  onRetry?: () => void
  /** 可选的第二动作（如「去配置」）；无此能力时调用方不得传。 */
  actionLabel?: string
  onAction?: () => void
  actionTestId?: string
  testId?: string
}) {
  const { message, retryLabel, onRetry, actionLabel, onAction, actionTestId, testId } = props
  const { t } = useTranslation()
  const text = (message ?? '').trim() || t('common.actionFailed')
  return (
    <div
      className="flex flex-col items-center justify-center py-24"
      data-testid={testId ?? 'page-error'}
    >
      <TaskError error={text} variant="inline" tone="danger" />
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 text-xs text-accent hover:underline"
        >
          {retryLabel ?? t('download.list.retry')}
        </button>
      ) : null}
      {actionLabel && onAction ? (
        <button
          type="button"
          data-testid={actionTestId ?? 'page-error-action'}
          onClick={onAction}
          className="mt-3 rounded border border-accent px-3 py-1.5 text-xs text-accent hover:bg-accent/10"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  )
}
