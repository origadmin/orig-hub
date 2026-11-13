import { memo } from 'react'
import { ArrowUpRight, X } from 'lucide-react'
import { Button } from '../components/ui/button'
import { TaskError } from '../components/ui/TaskError'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'
import type { PluginStatus } from '../domains/plugins/pluginStatus'

/**
 * 底栏「入库流水线」入口展开的**上部右侧面板**（BUG-701 / BUG-682 C2）。
 *
 * ## BUG-746：插件通用化（去硬编码三档）
 *
 * 上一版把 `cache`（orig-tg）硬写成「在传 / 待处理 / 已完成」三档，还逐条渲染任务名 ——
 * 那只对 TG 成立，且把 TG 的内部明细摊到了全局底栏。用户裁定：底栏是**纯状态**，
 * 数据只来自状态接口 `GET /api/activity` 的 `sources[]`。
 *
 * 现在渲染**插件列表**：每行 = 插件名 + 粗状态（可用 / 不可用）+ 补充数据（在传/总数、
 * 末次错误）。新增插件（BB / 其他）自动进入枚举，前端零改动。明细归**下载域**
 * （跨域出口 = 导航回下载域看明细）。
 *
 * ## 只给「看」，不给「改」
 *
 * 底栏是**全局**一行（C1），任何域都能看到；在全局层提供「取消/删除入库任务」
 * 等于任何域都能改别人的状态。管理归下载域自己（`DownloadPanel` 的入库分组行）。
 *
 * 本组件**不持有任何请求**：只吃 `MainLayout` 里那一份插件状态快照（事件驱动、
 * 零定时器，BUG-505/520）。自己再发一份请求 = 第二条真相。
 */
export const IngestPopover = memo(function IngestPopover(props: {
  onClose: () => void
  /** 共用插件状态模型（`usePluginStatuses()`），与关于页同源（BUG-746/748）。 */
  plugins: PluginStatus[]
  loading: boolean
  /** 聚合端点本身失败（daemon 都没通）。 */
  error: string | null
  /** 端点通了但 cache 来源取不到（orig-tg 不可达 / 被关闭），BUG-318。 */
  unavailable: string | null
  /** 跨域出口 = 导航回**下载域**看明细（C3）。 */
  onOpenDownload: () => void
}) {
  const { t } = useTranslation()
  const { plugins } = props

  return (
    <div
      className="fixed inset-0 z-40"
      data-testid="ingest-popover-overlay"
      onMouseDown={props.onClose}
    >
      <div
        className="absolute right-3 top-[52px] flex max-h-[min(70vh,520px)] w-[380px] flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        data-testid="ingest-popover"
      >
        <div className="flex items-center gap-2 border-b border-border-subtle/60 px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-fg-strong">
            {t('tg.cacheManager')}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('tg.cacheClose')}
            title={t('tg.cacheClose')}
            onClick={props.onClose}
            data-testid="ingest-popover-close"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {/* 「取不到」≠「没有」（BUG-318）：端点通了但来源不可用时如实报原因，
              行**不清空**（清空就是用户观感的「数据丢失」）。 */}
          {props.error ? (
            <div className="px-2 py-3">
              <TaskError error={props.error} variant="inline" testId="ingest-popover-error" />
            </div>
          ) : null}
          {props.unavailable ? (
            <p
              className="mx-1 mb-2 rounded border border-amber-500/40 bg-amber-500/[0.08] px-2 py-1.5 text-[12px] text-amber-600"
              data-testid="ingest-popover-unavailable"
            >
              {props.unavailable}
            </p>
          ) : null}

          {props.loading && plugins.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-muted">{t('tg.loading', undefined, '加载中…')}</p>
          ) : plugins.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-muted" data-testid="ingest-popover-empty">
              {t('tg.ingestPluginsUnknown', undefined, '暂无插件状态')}
            </p>
          ) : (
            <div className="flex flex-col" data-testid="ingest-plugin-list">
              {plugins.map((p) => (
                <div
                  key={p.id}
                  className="flex items-start gap-2 rounded px-2 py-2 text-[12px] hover:bg-surface-2/60"
                  data-testid={`ingest-plugin-${p.id}`}
                  data-state={p.state}
                >
                  <span
                    className={cn(
                      'mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full',
                      p.state === 'available'
                        ? 'bg-emerald-500'
                        : p.state === 'unavailable'
                          ? 'bg-danger'
                          : 'bg-muted',
                    )}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-fg-strong" title={p.name}>
                        {p.name}
                      </span>
                      <span
                        className={cn(
                          'shrink-0 text-[11px]',
                          p.state === 'available'
                            ? 'text-emerald-500'
                            : p.state === 'unavailable'
                              ? 'text-danger'
                              : 'text-muted',
                        )}
                      >
                        {p.state === 'available'
                          ? t('tg.pluginAvailable', undefined, '可用')
                          : p.state === 'unavailable'
                            ? t('tg.pluginUnavailable', undefined, '不可用')
                            : t('tg.pluginUnknown', undefined, '未知')}
                      </span>
                      {p.total > 0 ? (
                        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-fg-mid">
                          {p.active > 0
                            ? t('tg.pluginActiveOfTotal', { active: p.active, total: p.total }, '{active}/{total} 在传')
                            : t('tg.pluginTotal', { total: p.total }, '{total} 项')}
                        </span>
                      ) : null}
                    </div>
                    {p.error ? (
                      <div className="mt-0.5">
                        <TaskError error={p.error} variant="inline" testId={`ingest-plugin-error-${p.id}`} />
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle/60 px-3 py-2">
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[12px]"
            onClick={() => {
              props.onOpenDownload()
              props.onClose()
            }}
            data-testid="ingest-popover-open-download"
          >
            <ArrowUpRight className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            {t('tg.ingestOpenInDownload', undefined, '在下载中查看')}
          </Button>
        </div>
      </div>
    </div>
  )
})
