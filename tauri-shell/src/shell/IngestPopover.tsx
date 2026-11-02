import { memo, useEffect, useState } from 'react'
import { ArrowUpRight, X } from 'lucide-react'
import { Button } from '../components/ui/button'
import { listAllCacheTasks } from '../api/tg'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'
import type { TgCacheTask } from '../types'

/**
 * 底栏「入库流水线」入口展开的**上部右侧面板**（BUG-701 / BUG-682 C2）。
 *
 * 用户 2026-11-02 原话：「入库流水线的弹窗这个设计属于完全错误. 这部分应该点击,
 * **直接在上部显示右边在传 待处理 … 3 个状态的数据信息**. 这才是底栏功能该负责该做的.」
 *
 * 与旧形态（`CacheManagerDialog` 模态，4 页签、整张 TG 任务表）的区别：
 *
 * | | 旧 | 现在 |
 * | --- | --- | --- |
 * | 形态 | 模态弹窗，必须先关掉才能继续操作 | 非模态浮层，点外面即收 |
 * | 内容 | TG 的任务明细（增删改全量） | **只有三档计数与各档最近几条** |
 * | 跨域出口 | 在全局层直接编辑 TG 数据 | 每行「在 TG 查看」= **导航**，不是把面板搬过来（C3） |
 *
 * 为什么只给「看」不给「改」：底栏是**全局**的一行（BUG-682 C1），任何域都能看到它；
 * 在全局层提供「取消/删除 TG 任务」等于任何域都能改 TG 的状态。管理归 TG 自己。
 */
export type IngestBucket = 'pending' | 'active' | 'done'

/** 三档（用户点名的「在传 / 待处理 / 已完成」）；`failed` 归「待处理」——
 *  它同样在等下一次尝试，且底栏不是诊断面板（失败详情进 TG 看）。 */
function bucketOf(task: TgCacheTask): IngestBucket {
  if (task.status === 'running') return 'active'
  if (task.status === 'done') return 'done'
  return 'pending'
}

const BUCKETS: Array<{ key: IngestBucket; labelKey: string; fallback: string; tone: string }> = [
  { key: 'active', labelKey: 'tg.ingestActive', fallback: '在传', tone: 'text-accent' },
  { key: 'pending', labelKey: 'tg.ingestPending', fallback: '待处理', tone: 'text-amber-500' },
  { key: 'done', labelKey: 'tg.ingestDone', fallback: '已完成', tone: 'text-emerald-500' },
]

/** 每档最多列几条 —— 底栏要「一眼看完」，不是清单。 */
const PER_BUCKET = 4

export const IngestPopover = memo(function IngestPopover(props: {
  onClose: () => void
  /** 跨域出口 = 导航回 TG（C3） */
  onGoTg: () => void
}) {
  const { t } = useTranslation()
  const [tasks, setTasks] = useState<TgCacheTask[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void listAllCacheTasks()
      .then((r) => {
        if (!alive) return
        setTasks(r.tasks ?? [])
      })
      .catch((e) => {
        if (!alive) return
        setTasks([])
        setErr(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [])

  const grouped: Record<IngestBucket, TgCacheTask[]> = { pending: [], active: [], done: [] }
  for (const task of tasks ?? []) grouped[bucketOf(task)].push(task)

  return (
    <div className="fixed inset-0 z-40" data-testid="ingest-popover-overlay" onMouseDown={props.onClose}>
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
          {err ? (
            <p className="px-2 py-3 text-[12px] text-danger" data-testid="ingest-popover-error">
              {err}
            </p>
          ) : tasks === null ? (
            <p className="px-2 py-3 text-[12px] text-muted">{t('tg.loading', undefined, '加载中…')}</p>
          ) : (
            BUCKETS.map((b) => {
              const rows = grouped[b.key]
              return (
                <section
                  key={b.key}
                  className="mb-1.5 last:mb-0"
                  data-testid={`ingest-bucket-${b.key}`}
                  data-count={rows.length}
                >
                  <div className="flex items-center gap-2 px-1 py-1">
                    <span className={cn('text-[12px] font-semibold', b.tone)}>
                      {t(b.labelKey, undefined, b.fallback)}
                    </span>
                    <span className="text-[12px] tabular-nums text-fg-mid">{rows.length}</span>
                  </div>
                  {rows.length === 0 ? (
                    <p className="px-1 pb-1 text-[12px] text-muted">
                      {t('tg.ingestBucketEmpty', undefined, '暂无')}
                    </p>
                  ) : (
                    rows.slice(0, PER_BUCKET).map((task) => (
                      <div
                        key={task.id}
                        className="flex items-center gap-2 rounded px-1 py-1 text-[12px] text-fg-mid hover:bg-surface-2/60"
                        data-testid="ingest-popover-row"
                        data-status={task.status}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {/* 标题 = 这批内容的第一条消息号 + 条数。底栏不解析剧名：
                              那是 TG 侧的事，这里只要「哪一批」能对上号。 */}
                          #{task.messageIds[0] ?? '—'}
                          {' · '}
                          {t('tg.cacheCountUnit', { n: task.messageIds.length })}
                        </span>
                        <button
                          type="button"
                          className="shrink-0 rounded px-1 text-[12px] text-accent hover:bg-accent/10"
                          onClick={() => {
                            props.onGoTg()
                            props.onClose()
                          }}
                          data-testid="ingest-popover-goto-tg"
                        >
                          {t('tg.ingestGotoTg', undefined, '在 TG 查看')}
                        </button>
                      </div>
                    ))
                  )}
                  {rows.length > PER_BUCKET ? (
                    <p className="px-1 text-[11px] text-muted">
                      {t('tg.ingestMoreRows', { n: rows.length - PER_BUCKET }, '还有 {n} 条在 TG')}
                    </p>
                  ) : null}
                </section>
              )
            })
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle/60 px-3 py-2">
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[12px]"
            onClick={() => {
              props.onGoTg()
              props.onClose()
            }}
            data-testid="ingest-popover-open-tg"
          >
            <ArrowUpRight className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            {t('tg.ingestOpenInTg', undefined, '在 TG 打开')}
          </Button>
        </div>
      </div>
    </div>
  )
})
