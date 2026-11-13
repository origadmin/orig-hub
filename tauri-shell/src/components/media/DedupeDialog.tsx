import { useEffect, useState } from 'react'
import { Button, TONE_VARIANT } from '../ui/button'
import { dedupeMediaContent, type MediaDedupePlan } from '../../api/media'
import { useTranslation } from '../../i18n'
import { describeUiError } from '../../lib/tgReason'

/**
 * 全库「重复内容」清理（BUG-703）。
 *
 * 用户 2026-11-02 第 2 条：「TG 数据组 → 收藏 → 入库，2 条相同数据重复入库，
 * 内容第二次依然重新下载……反复进行过度下载缓存」；补正后又划清边界：
 * 下载前算不出 hash 属正常，**下载后要能去重、要能清冗余**。
 *
 * 与剧集级「整理」（`SeriesDetail` 的 `normalize`）的分工：
 * - 整理动的是**一部剧**的集号与集标题；
 * - 这里动的是**同一份内容被挂多次**产生的冗余（活库实测：一集挂 9 张一样的图）。
 *
 * 两段式是硬要求：打开只算计划，点「应用清理」才真写 —— 会删条目行，不许一键落库。
 * 跨集同内容**只列出不处理**：`media_episode.item_id` 全表 UNIQUE，同一份内容进两部剧
 * 必须两条，删其中一条等于删掉那部剧的一集。
 */
export function DedupeDialog({
  onClose,
  onDone,
  onError,
}: {
  onClose: () => void
  onDone?: (report: MediaDedupePlan) => void
  onError?: (message: string) => void
}) {
  const { t } = useTranslation()
  const [plan, setPlan] = useState<MediaDedupePlan | null>(null)
  const [loading, setLoading] = useState(true)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [applied, setApplied] = useState<MediaDedupePlan | null>(null)

  useEffect(() => {
    let alive = true
    dedupeMediaContent(false)
      .then((p) => {
        if (!alive) return
        setPlan(p)
        setLoading(false)
      })
      .catch((e: unknown) => {
        if (!alive) return
        const msg = e instanceof Error ? e.message : String(e)
        setError(msg)
        setLoading(false)
        onError?.(msg)
      })
    return () => {
      alive = false
    }
    // 打开即扫一次；`onError` 由父层传入，引用变化不该触发重扫。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const apply = async () => {
    setApplying(true)
    setError(null)
    try {
      const r = await dedupeMediaContent(true)
      setApplied(r)
      setPlan(r)
      onDone?.(r)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      onError?.(msg)
    } finally {
      setApplying(false)
    }
  }

  const actions = plan?.actions ?? []
  const cross = plan?.cross ?? []
  const canApply = !loading && !applying && actions.length > 0

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      data-testid="media-dedupe-dialog"
    >
      <div
        className="flex max-h-[80vh] w-full max-w-md flex-col rounded-lg border border-border bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-1 text-sm font-medium text-fg-strong">{t('media.dedupe.title')}</p>
        <p className="mb-3 text-[11px] text-muted">{t('media.dedupe.hint')}</p>

        <div className="mb-3 min-h-0 flex-1 overflow-y-auto text-[12px]">
          {loading ? (
            <p className="text-muted" data-testid="media-dedupe-loading">
              {t('media.dedupe.preview')}
            </p>
          ) : error ? (
            <p className="text-danger" data-testid="media-dedupe-error">
              {describeUiError(error, t)}
            </p>
          ) : actions.length === 0 && cross.length === 0 ? (
            <p className="text-muted" data-testid="media-dedupe-empty">
              {t('media.dedupe.empty')}
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {actions.length > 0 && (
                <section data-testid="media-dedupe-actions" data-count={actions.length}>
                  <p className="mb-1 font-medium text-fg-strong">
                    {t('media.dedupe.actions', { n: actions.length })}
                  </p>
                  {actions.map((a) => {
                    const label =
                      a.episodeNo != null
                        ? t('media.dedupe.actionRow', {
                            series: a.seriesTitle ?? '',
                            no: a.episodeNo,
                            title: a.title,
                            ref: a.ref,
                          })
                        : t('media.dedupe.actionRowOrphan', { title: a.title, ref: a.ref })
                    return (
                      <p
                        key={`a-${a.kind}-${a.itemId}-${a.episodeId ?? 0}`}
                        className="truncate text-muted"
                        data-testid="media-dedupe-action-row"
                        title={label}
                      >
                        {label}
                      </p>
                    )
                  })}
                </section>
              )}
              {cross.length > 0 && (
                <section data-testid="media-dedupe-cross" data-count={cross.length}>
                  <p className="mb-1 font-medium text-fg-strong">
                    {t('media.dedupe.cross', { n: cross.length })}
                  </p>
                  {cross.flatMap((g) =>
                    g.items.map((it) => (
                      <p
                        key={`c-${g.hash}-${it.itemId}`}
                        className="truncate text-muted"
                        data-testid="media-dedupe-cross-row"
                        title={t('media.dedupe.crossRow', {
                          series: it.seriesTitle,
                          no: it.episodeNo,
                          title: it.title,
                        })}
                      >
                        {t('media.dedupe.crossRow', {
                          series: it.seriesTitle,
                          no: it.episodeNo,
                          title: it.title,
                        })}
                      </p>
                    )),
                  )}
                </section>
              )}
            </div>
          )}
        </div>

        {applied ? (
          <p className="mb-2 text-[11px] text-fg-strong" data-testid="media-dedupe-applied">
            {t('media.dedupe.applied', {
              items: applied.removedItems,
              links: applied.removedLinks,
            })}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button
            variant={TONE_VARIANT.secondary}
            size="sm"
            onClick={onClose}
            disabled={applying}
            data-testid="media-dedupe-close"
          >
            {t('media.dedupe.close')}
          </Button>
          <Button
            variant={TONE_VARIANT.primary}
            size="sm"
            onClick={() => void apply()}
            disabled={!canApply}
            data-testid="media-dedupe-apply"
          >
            {t('media.dedupe.apply')}
          </Button>
        </div>
      </div>
    </div>
  )
}
