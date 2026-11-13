import { useState } from 'react'
import { useTranslation } from '../../i18n'
import { Check, ChevronDown, Copy } from 'lucide-react'
import { describeUiError } from '../../lib/tgReason'
import { copyToClipboard } from '../../lib/env'

/**
 * 任务失败错误 → 符合「错误不直出」铁律的渲染原语（BUG-088/094/111 + 用户 2026-11-13 裁定）。
 *
 * 规则：
 * - 内联只显示**有界的人类摘要**（来自 `describeUiError`），绝不直出原始技术串。
 * - 原始技术串走「复制错误报告」按钮（专门的报告方案），不在布局流里铺开。
 * - `variant="block"` 时额外提供「错误详情」展开，把原始串放进可滚动 `<pre>`。
 *
 * 2026-11-13 二次裁定后的唯一渲染入口：下载列表行（引擎行 + TG 入库行）、明细 Sheet、
 * 缓存任务弹窗、转码页全部只允许用本组件显示错误；任何地方再手写 `text-danger` +
 * 原文都会被 `verify_error_no_raw_leak.cjs` 拦下。
 */
export function TaskError(props: {
  error: string | null | undefined
  /** inline：单行摘要 + 复制图标（读数行 / 历史行）；block：摘要 + 复制 + 可展开原始报告 */
  variant?: 'inline' | 'block'
  /** 透传到摘要节点的 testid（验收脚本定位用，如 `cache-task-reason`） */
  testId?: string
  /** 颜色语义：`danger`（失败/出错，红）｜ `warn`（可恢复，如中断，琥珀） */
  tone?: 'danger' | 'warn'
  /**
   * 调用方自带的**有界人类摘要**（如转码页的「3 项未能加入队列」）。
   *
   * 不给时走 `describeCacheTaskError`（缓存任务语义）；给了就完全用它 ——
   * 其它域的失败串（转码、采集）不是「N/M item(s) failed」形状，套缓存摘要会误读。
   */
  summary?: string
}) {
  const { error, variant = 'inline', testId, tone = 'danger', summary: summaryOverride } = props
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  if (!error) return null
  const toneCls = tone === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-danger'
  const summary = summaryOverride ?? describeUiError(error, t)
  const copy = async () => {
    const ok = await copyToClipboard(error)
    if (ok) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }
  if (variant === 'block') {
    return (
      <div className="space-y-1">
        <div className={`flex flex-wrap items-center gap-2 text-[12px] ${toneCls}`}>
          <span className="min-w-0 flex-1 truncate" data-testid={testId}>
            {summary}
          </span>
          <button
            type="button"
            className="shrink-0 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] hover:bg-surface-2"
            onClick={copy}
            data-testid={testId ? `${testId}-copy` : undefined}
          >
            {copied ? t('common.copied') : t('download.ingest.copyErrorReport')}
          </button>
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] hover:bg-surface-2"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {t('download.ingest.errorDetail')}
            <ChevronDown
              className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>
        {open && (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-border-subtle bg-surface-2/40 p-2 text-[11px] leading-relaxed text-muted">
            {error}
          </pre>
        )}
      </div>
    )
  }
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 align-middle ${toneCls}`}>
      <span className="min-w-0 truncate" data-testid={testId}>
        {summary}
      </span>
      {/* 内联态空间受限（列表行读数行）：复制走纯图标 + aria-label，不占文字宽度。 */}
      <button
        type="button"
        className="shrink-0 rounded p-0.5 text-muted hover:bg-surface-2 hover:text-fg-mid"
        onClick={copy}
        title={copied ? t('common.copied') : t('download.ingest.copyErrorReport')}
        aria-label={t('download.ingest.copyErrorReport')}
        data-testid={testId ? `${testId}-copy` : undefined}
      >
        {copied ? (
          <Check className="h-3 w-3" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
      </button>
    </span>
  )
}
