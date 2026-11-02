import { memo } from 'react'
import { ArrowUpRight, X } from 'lucide-react'
import { Button } from '../components/ui/button'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'
import {
  ingestDisplayName,
  isCacheActive,
  isCacheStalled,
  type IngestGroup,
  type IngestOverview,
} from '../domains/download/ingestGroups'

/**
 * 底栏「入库流水线」入口展开的**上部右侧面板**（BUG-701 / BUG-682 C2）。
 *
 * ## BUG-682 第二次复报（2026-11-02，用户原话）
 *
 * 「流水线显示仍然有问题, **显示了 TG 的内部详情**. 按钮显示状态(X), 弹窗不应该显示
 *  任何涉外数据. 状态应该是 **TG 传输 → 状态接口 → 显示**.
 *  详情虽然可以放出来, 但是这就涉及到一个问题, **职责侵占, 垃圾数据堆积**.」
 *
 * 判错的是**数据源**：上一版直接调 `listAllCacheTasks()`（orig-tg 的私有列表接口），
 * 于是浮层里出现 `#messageId · n 条`、逐条「在 TG 查看」——那是 TG 模块的内部记录，
 * 不是全局状态。数据链必须走**状态接口**：
 *
 * ```
 * TG 传输 → daemon GET /api/activity 聚合（scope=all）→ store.activityRows
 *         → useIngestGroups 投影 → 本浮层
 * ```
 *
 * 本组件因此**不持有任何请求**：它只吃 `MainLayout` 里那一份 `useIngestGroups` 的
 * 快照（事件驱动、零定时器，BUG-505/520）。自己再发一份请求＝第二条真相，
 * 也正是「垃圾数据堆积」的来源。
 *
 * ## 只给「看」，不给「改」
 *
 * 底栏是**全局**一行（C1），任何域都能看到；在全局层提供「取消/删除入库任务」
 * 等于任何域都能改别人的状态。管理归下载域自己（`DownloadPanel` 的入库分组行）。
 *
 * 跨域出口只有**一颗**（C3「跨域出口是导航」）：回**下载域**看明细 ——
 * 入库对象是下载域的数据（`domains/download/ingestGroups.ts`），不是 TG 的。
 * 上一版每行一颗「在 TG 查看」既是职责侵占，也是五个指向同一处的重复入口。
 */
export type IngestBucket = 'active' | 'stalled' | 'done'

/**
 * 三档分组（用户点名的「在传 / 待处理 / 已完成」）。
 *
 * **分组标题不是行状态词** —— `docs/standards/download-status.md` 的 6 词标准集
 * 管的是「行状态列」，这里是一屏内的三段分区名（与侧栏「下载中/已暂停/已完成」
 * 同类）。行内因此不另印状态词，只留 `data-status` 供探针断言。
 *
 * `cancelled` **不占档**：它是用户主动结束的，归在脚注里报数，不混进任何一档冒充待办。
 */
function bucketOf(status: string): IngestBucket | null {
  if (isCacheActive(status)) return 'active'
  if (isCacheStalled(status)) return 'stalled'
  if (status === 'done') return 'done'
  return null
}

const BUCKETS: Array<{
  key: IngestBucket
  labelKey: string
  fallback: string
  tone: string
  /** 计数口径 = `IngestOverview` 的同名字段（与下载域徽标同源）。 */
  count: (o: IngestOverview) => number
}> = [
  {
    key: 'active',
    labelKey: 'tg.ingestActive',
    fallback: '在传',
    tone: 'text-accent',
    count: (o) => o.active,
  },
  {
    key: 'stalled',
    labelKey: 'tg.ingestPending',
    fallback: '待处理',
    tone: 'text-amber-500',
    count: (o) => o.stalled,
  },
  {
    key: 'done',
    labelKey: 'tg.ingestDone',
    fallback: '已完成',
    tone: 'text-emerald-500',
    count: (o) => o.done,
  },
]

/** 每档最多列几条 —— 底栏要「一眼看完」，不是清单。 */
const PER_BUCKET = 4

export const IngestPopover = memo(function IngestPopover(props: {
  onClose: () => void
  /** 状态接口投影后的入库对象（`useIngestGroups().groups`）。 */
  groups: IngestGroup[]
  /** 同源概览口径（`useIngestGroups().overview`）。 */
  overview: IngestOverview
  loading: boolean
  /** 聚合端点本身失败（daemon 都没通）。 */
  error: string | null
  /** 端点通了但 cache 来源取不到（orig-tg 不可达 / 被关闭），BUG-318。 */
  unavailable: string | null
  /** 跨域出口 = 导航回**下载域**看明细（C3）。 */
  onOpenDownload: () => void
}) {
  const { t } = useTranslation()
  const { groups, overview } = props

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
            <p className="px-2 py-3 text-[12px] text-danger" data-testid="ingest-popover-error">
              {props.error}
            </p>
          ) : null}
          {props.unavailable ? (
            <p
              className="mx-1 mb-2 rounded border border-amber-500/40 bg-amber-500/[0.08] px-2 py-1.5 text-[12px] text-amber-600"
              data-testid="ingest-popover-unavailable"
            >
              {props.unavailable}
            </p>
          ) : null}

          {props.loading && groups.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-muted">{t('tg.loading', undefined, '加载中…')}</p>
          ) : (
            BUCKETS.map((b) => {
              const count = b.count(overview)
              const rows = groups
                .filter((g) => bucketOf(g.latest.status) === b.key)
                .slice(0, PER_BUCKET)
              return (
                <section
                  key={b.key}
                  className="mb-1.5 last:mb-0"
                  data-testid={`ingest-bucket-${b.key}`}
                  data-count={count}
                >
                  <div className="flex items-center gap-2 px-1 py-1">
                    <span className={cn('text-[12px] font-semibold', b.tone)}>
                      {t(b.labelKey, undefined, b.fallback)}
                    </span>
                    <span className="text-[12px] tabular-nums text-fg-mid">{count}</span>
                  </div>
                  {rows.length === 0 ? (
                    <p className="px-1 pb-1 text-[12px] text-muted">
                      {t('tg.ingestBucketEmpty', undefined, '暂无')}
                    </p>
                  ) : (
                    rows.map((g) => {
                      const task = g.latest
                      return (
                        <div
                          key={g.key}
                          className="flex items-center gap-2 rounded px-1 py-1 text-[12px] text-fg-mid hover:bg-surface-2/60"
                          data-testid="ingest-popover-row"
                          data-status={task.status}
                        >
                          {/* 标题 = **内容**名（daemon 聚合给的 name），缺失才回退到
                              定位键的人话翻译。上一版这里印的是 `#messageId` ——
                              那是 TG 的内部坐标，用户读不懂也用不上。 */}
                          <span className="min-w-0 flex-1 truncate" title={ingestDisplayName(task)}>
                            {ingestDisplayName(task)}
                          </span>
                          {g.runs > 1 ? (
                            <span
                              className="shrink-0 text-[11px] tabular-nums text-muted"
                              title={t('tg.ingestRunsHint', undefined, '同一内容入库过多次')}
                            >
                              ×{g.runs}
                            </span>
                          ) : null}
                          {/* 进度 = 内容对象自己的条目进度，不是 TG 队列档位。 */}
                          {task.total > 0 ? (
                            <span className="shrink-0 text-[11px] tabular-nums text-fg-mid">
                              {task.done}/{task.total}
                            </span>
                          ) : null}
                          {/*
                            行内**不再重复状态词**：它已经躺在自己那一档的标题下面，
                            再印一遍就是同一属性两处输出（BUG-533 同型）。机器可读的
                            状态留在 `data-status` 上，验收探针照样能断言。
                          */}
                        </div>
                      )
                    })
                  )}
                  {count > rows.length ? (
                    <p className="px-1 text-[11px] text-muted">
                      {t('tg.ingestMoreInDownload', { n: count - rows.length }, '还有 {n} 项在下载中')}
                    </p>
                  ) : null}
                </section>
              )
            })
          )}

          {overview.cancelled > 0 ? (
            <p className="px-1 pt-1 text-[11px] text-muted" data-testid="ingest-cancelled-note">
              {t('tg.ingestCancelledNote', { n: overview.cancelled }, '另有 {n} 项已取消')}
            </p>
          ) : null}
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
