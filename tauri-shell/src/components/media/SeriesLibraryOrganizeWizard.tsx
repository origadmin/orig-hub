/**
 * BUG-1120 媒体库整理向导：choose → preview → confirm → done 四态。
 *
 * 硬约束（来自规格与 BUG-1114 铁律）：
 * - 目标是用户**显式**选的，不用选择顺序代替；
 * - 标题默认不写，只有 confirmTitle 且标题非空才改，且在 confirm 步用
 *   「我确认把标题改为 X」逐字复述；
 * - 排序三态写回后端槽位，不是只改展示数组；
 * - 主图写 `media_series.cover_item_id`（不是分集抽帧图）；
 * - 提交必须带 preview 返回的 planHash；失败停在 confirm 态显示错误，不关闭弹窗。
 */
import { useEffect, useMemo, useState } from 'react'
import { GitMerge } from 'lucide-react'
import { DialogShell } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { NativeSelect } from '../ui/select'
import { useTranslation } from '../../i18n'
import {
  getSeries,
  libraryOrganizeApply,
  libraryOrganizePreview,
  type LibraryOrganizeOrder,
  type LibraryOrganizeReport,
  type LibrarySortMode,
  type MediaSeries,
} from '../../api/media'

type Step = 'choose' | 'preview' | 'confirm' | 'done'

interface Participant {
  itemId: number
  title: string
  seriesId: number
  seriesTitle: string
  season: number
  episodeNo: number
}

export function SeriesLibraryOrganizeWizard(props: {
  open: boolean
  series: MediaSeries[]
  onClose: () => void
  /** apply 成功后回调：父组件负责失效缓存并重读列表 / 详情 / 计数。 */
  onDone: (report: LibraryOrganizeReport) => void
  onError: (msg: string) => void
}) {
  const { t } = useTranslation()
  const { open, series, onClose, onDone, onError } = props

  const [step, setStep] = useState<Step>('choose')
  const [targetId, setTargetId] = useState<number>(series[0]?.id ?? -1)
  const [targetTitle, setTargetTitle] = useState<string>(series[0]?.title ?? '')
  const [confirmTitle, setConfirmTitle] = useState(false)
  const [sortMode, setSortMode] = useState<LibrarySortMode>('episode')
  const [coverItemId, setCoverItemId] = useState<number | null>(null)
  const [participants, setParticipants] = useState<Participant[]>([])
  const [order, setOrder] = useState<LibraryOrganizeOrder[]>([])
  const [report, setReport] = useState<LibraryOrganizeReport | null>(null)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // 打开时读取各剧详情，拿到真正的参与条目（主图下拉 + manual 排序表都靠它）。
  useEffect(() => {
    if (!open) return
    let cancelled = false
    const first = series[0]
    setStep('choose')
    setTargetId(first?.id ?? -1)
    setTargetTitle(first?.title ?? '')
    setConfirmTitle(false)
    setSortMode('episode')
    setCoverItemId(null)
    setReport(null)
    setChecked(false)
    setErr('')
    void (async () => {
      try {
        const details = await Promise.all(series.map((s) => getSeries(s.id)))
        if (cancelled) return
        const rows: Participant[] = []
        details.forEach((d) => {
          for (const ep of d.episodes ?? []) {
            rows.push({
              itemId: ep.itemId,
              title: ep.title || `#${ep.itemId}`,
              seriesId: d.id,
              seriesTitle: d.title,
              season: ep.season,
              episodeNo: ep.episodeNo,
            })
          }
        })
        setParticipants(rows)
        setOrder(rows.map((r, i) => ({ itemId: r.itemId, season: 1, episodeNo: i + 1 })))
      } catch (e) {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      cancelled = true
    }
    // 只在打开瞬间取一次快照：apply 成功后父组件会清空多选，
    // 若把 `series` 放进依赖，effect 会把已完成的 done 态重置回 choose。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 换目标时标题默认跟着目标原名走（用户仍可改；是否写由 confirmTitle 决定）。
  const chooseTarget = (id: number) => {
    setTargetId(id)
    const s = series.find((x) => x.id === id)
    if (s) setTargetTitle(s.title)
  }

  const effectiveTitle = targetTitle.trim()
  const titleWillChange = confirmTitle && effectiveTitle.length > 0

  const buildReq = (planHash?: string) => ({
    seriesIds: series.map((s) => s.id),
    targetSeriesId: targetId,
    targetTitle: targetTitle,
    confirmTitle: confirmTitle,
    sortMode: sortMode,
    order: sortMode === 'manual' ? order : [],
    coverItemId: coverItemId,
    ...(planHash ? { planHash } : {}),
  })

  const doPreview = async () => {
    setErr('')
    if (titleWillChange === false && confirmTitle) {
      setErr(t('media.organize.titleRequired'))
      return
    }
    setBusy(true)
    try {
      const r = await libraryOrganizePreview(buildReq())
      setReport(r)
      setStep('preview')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setErr(msg)
      onError(msg)
    } finally {
      setBusy(false)
    }
  }

  const doApply = async () => {
    if (!report || !checked) return
    setErr('')
    setBusy(true)
    try {
      const r = await libraryOrganizeApply(buildReq(report.planHash))
      setReport(r)
      setStep('done')
      onDone(r)
    } catch (e) {
      // 失败**不关弹窗、不回 choose**：停在 confirm，让用户重新核对 / 重新预览。
      const msg = e instanceof Error ? e.message : String(e)
      setErr(msg)
      onError(msg)
    } finally {
      setBusy(false)
    }
  }

  const target = useMemo(() => series.find((s) => s.id === targetId) ?? null, [series, targetId])
  if (!open) return null

  return (
    <DialogShell
      onClose={onClose}
      testId="series-library-organize-dialog"
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-2xl"
    >
      <div className="w-full max-w-2xl rounded-lg border border-border-subtle bg-surface p-4 shadow-lg">
        <div className="flex items-center justify-between">
          <h4 className="flex items-center gap-1.5 text-[13px] font-semibold text-fg-strong">
            <GitMerge className="h-3.5 w-3.5 shrink-0" />
            {t('media.organize.title')}
          </h4>
          <span className="text-[10px] text-muted" data-testid="series-library-organize-step">
            {step}
          </span>
        </div>

        {err ? (
          <div
            className="mt-2 rounded border border-destructive/50 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
            data-testid="series-library-organize-error"
          >
            {err}
          </div>
        ) : null}

        {step === 'choose' ? (
          <div className="mt-3 max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {/* ① 显式选目标：不用选择顺序顶替 */}
            <section>
              <p className="text-[11px] font-semibold text-fg-strong">
                {t('media.organize.chooseTarget')}
              </p>
              <div className="mt-1 max-h-36 space-y-1 overflow-y-auto">
                {series.map((s) => (
                  <label
                    key={s.id}
                    data-testid="series-library-organize-target-option"
                    data-series-id={s.id}
                    className={[
                      'flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5',
                      s.id === targetId
                        ? 'border-accent bg-accent/5'
                        : 'border-border-subtle/60 hover:bg-surface-2/60',
                    ].join(' ')}
                  >
                    <input
                      type="radio"
                      name="series-library-organize-target"
                      checked={s.id === targetId}
                      onChange={() => chooseTarget(s.id)}
                      className="h-3 w-3"
                    />
                    <span className="min-w-0 flex-1 truncate text-[12px]" title={s.title}>
                      {s.title}
                    </span>
                  </label>
                ))}
              </div>
            </section>

            {/* ② 标题：默认不写；改动即显式意图，还要勾选确认 */}
            <section className="space-y-1">
              <p className="text-[11px] font-semibold text-fg-strong">
                {t('media.organize.titleLabel')}
              </p>
              <Input
                value={targetTitle}
                onChange={(e) => setTargetTitle(e.target.value)}
                data-testid="series-library-organize-title-input"
                className="h-8 text-xs"
              />
              <label className="flex items-center gap-1.5 text-[11px] text-fg-mid">
                <input
                  type="checkbox"
                  checked={confirmTitle}
                  onChange={(e) => setConfirmTitle(e.target.checked)}
                  data-testid="series-library-organize-confirm-title"
                  className="h-3 w-3"
                />
                {t('media.organize.confirmTitle', { title: targetTitle || '—' })}
              </label>
              <p className="text-[10px] text-muted">{t('media.organize.titleHint')}</p>
            </section>

            {/* ③ 排序三态 */}
            <section className="space-y-1">
              <p className="text-[11px] font-semibold text-fg-strong">
                {t('media.organize.sortLabel')}
              </p>
              <NativeSelect
                testId="series-library-organize-sort-mode"
                value={sortMode}
                onChange={(v) => setSortMode(v as LibrarySortMode)}
                options={[
                  { value: 'episode', label: t('media.organize.sortEpisode') },
                  { value: 'source', label: t('media.organize.sortSource') },
                  { value: 'manual', label: t('media.organize.sortManual') },
                ]}
              />
              <p className="text-[10px] text-muted">
                {t(`media.organize.sortHint.${sortMode}`)}
              </p>
              {sortMode === 'manual' ? (
                <div
                  className="max-h-40 space-y-1 overflow-y-auto rounded border border-border-subtle/60 p-1.5"
                  data-testid="series-library-organize-manual-order"
                >
                  {order.map((o, i) => {
                    const p = participants.find((x) => x.itemId === o.itemId)
                    return (
                      <div
                        key={o.itemId}
                        className="flex items-center gap-1.5 text-[11px]"
                        data-testid="series-library-organize-order-row"
                      >
                        <span className="min-w-0 flex-1 truncate" title={p?.title}>
                          {i + 1}. {p?.title ?? `#${o.itemId}`}
                        </span>
                        <span className="text-[10px] text-muted">S</span>
                        <Input
                          type="number"
                          min={1}
                          value={String(o.season)}
                          onChange={(e) =>
                            setOrder((prev) =>
                              prev.map((x, j) =>
                                j === i ? { ...x, season: Number(e.target.value) || 1 } : x,
                              ),
                            )
                          }
                          data-testid="series-library-organize-order-season"
                          className="h-7 w-14 text-[11px]"
                        />
                        <span className="text-[10px] text-muted">E</span>
                        <Input
                          type="number"
                          min={1}
                          value={String(o.episodeNo)}
                          onChange={(e) =>
                            setOrder((prev) =>
                              prev.map((x, j) =>
                                j === i ? { ...x, episodeNo: Number(e.target.value) || 1 } : x,
                              ),
                            )
                          }
                          data-testid="series-library-organize-order-episode-no"
                          className="h-7 w-14 text-[11px]"
                        />
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </section>

            {/* ④ 剧集主图（cover_item_id，不是分集抽帧图） */}
            <section className="space-y-1">
              <p className="text-[11px] font-semibold text-fg-strong">
                {t('media.organize.coverLabel')}
              </p>
              <NativeSelect
                testId="series-library-organize-cover-item"
                value={coverItemId === null ? '' : String(coverItemId)}
                onChange={(v) => setCoverItemId(v ? Number(v) : null)}
                options={[
                  { value: '', label: t('media.organize.coverKeep') },
                  ...participants.map((p) => ({
                    value: String(p.itemId),
                    label: p.title,
                    rightLabel: p.seriesTitle,
                  })),
                ]}
              />
              <p className="text-[10px] text-muted">{t('media.organize.coverHint')}</p>
            </section>
          </div>
        ) : null}

        {step === 'preview' && report ? (
          <div className="mt-3 max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            <div
              className="rounded-md border border-border-subtle/60 bg-surface-2/40 px-2 py-1.5 text-[11px]"
              data-testid="series-library-organize-summary"
            >
              {t('media.organize.summary', {
                before: report.summary.episodeCountBefore,
                after: report.summary.episodeCountAfter,
                series: report.summary.seriesBefore,
                conflicts: report.summary.conflictCount,
              })}
            </div>
            <p className="text-[11px]" data-testid="series-library-organize-title-preview">
              {t('media.organize.titleBeforeAfter', {
                before: report.target.titleBefore,
                after: report.target.titleAfter,
              })}
            </p>
            {titleWillChange ? (
              <p
                className="rounded border border-accent/40 bg-accent/5 px-2 py-1.5 text-[11px] text-fg-strong"
                data-testid="series-library-organize-title-restatement"
              >
                {t('media.organize.titleRestatement', { title: report.target.titleAfter })}
              </p>
            ) : null}

            <section>
              <p className="text-[11px] font-semibold">{t('media.organize.episodesLabel')}</p>
              <div
                className="max-h-40 overflow-y-auto rounded border border-border-subtle/60"
                data-testid="series-library-organize-episodes"
              >
                <table className="w-full text-[10px]">
                  <thead className="text-muted">
                    <tr>
                      <th className="px-1.5 py-1 text-left">#</th>
                      <th className="px-1.5 py-1 text-left">{t('media.organize.colTitle')}</th>
                      <th className="px-1.5 py-1 text-left">{t('media.organize.colSlotBefore')}</th>
                      <th className="px-1.5 py-1 text-left">{t('media.organize.colSlotAfter')}</th>
                      <th className="px-1.5 py-1 text-left">{t('media.organize.colRole')}</th>
                      <th className="px-1.5 py-1 text-left">{t('media.organize.colHash')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.episodes.map((ep) => (
                      <tr
                        key={ep.itemId}
                        data-testid="series-library-organize-episode-row"
                        data-item-id={ep.itemId}
                        className={ep.conflict ? 'bg-destructive/10' : ''}
                      >
                        <td className="px-1.5 py-1">{ep.itemId}</td>
                        <td className="max-w-[170px] truncate px-1.5 py-1" title={ep.title}>
                          {ep.title}
                        </td>
                        <td className="px-1.5 py-1">
                          S{ep.beforeSeason}E{ep.beforeEpisodeNo}
                        </td>
                        <td className="px-1.5 py-1">
                          {ep.afterSeason === null
                            ? '—'
                            : `S${ep.afterSeason}E${ep.afterEpisodeNo}`}
                        </td>
                        <td className="px-1.5 py-1">{ep.role}</td>
                        <td className="max-w-[120px] truncate px-1.5 py-1" title={ep.contentHash ?? ''}>
                          {ep.contentHash?.slice(0, 10) ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section>
              <p className="text-[11px] font-semibold">{t('media.organize.imagesLabel')}</p>
              <div className="max-h-28 overflow-y-auto rounded border border-border-subtle/60">
                <div data-testid="series-library-organize-images">
                  {report.images.length === 0 ? (
                    <p className="px-2 py-1 text-[10px] text-muted">
                      {t('media.organize.imagesEmpty')}
                    </p>
                  ) : (
                    report.images.map((im) => (
                      <p
                        key={`${im.kind}-${im.itemId}`}
                        className="px-2 py-0.5 text-[10px]"
                        data-testid="series-library-organize-image-row"
                      >
                        #{im.itemId} ← #{im.ownerItemId} · S{im.beforeSeason}E
                        {im.beforeEpisodeNo} →{' '}
                        {im.afterSeason === null ? '—' : `S${im.afterSeason}E${im.afterEpisodeNo}`}
                        {im.moved ? ` · ${t('media.organize.moved')}` : ''}
                      </p>
                    ))
                  )}
                </div>
              </div>
            </section>

            <section>
              <p className="text-[11px] font-semibold">
                {t('media.organize.conflictsLabel')}（{report.conflicts.length}）
              </p>
              <div className="max-h-28 overflow-y-auto rounded border border-border-subtle/60">
                <div data-testid="series-library-organize-conflicts">
                  {report.conflicts.length === 0 ? (
                    <p className="px-2 py-1 text-[10px] text-muted">
                      {t('media.organize.conflictsEmpty')}
                    </p>
                  ) : (
                    report.conflicts.map((c, i) => (
                      <p
                        key={`${c.kind}-${i}`}
                        className="px-2 py-0.5 text-[10px]"
                        data-testid="series-library-organize-conflict-row"
                      >
                        [{c.kind}] {c.detail}
                      </p>
                    ))
                  )}
                </div>
              </div>
            </section>
          </div>
        ) : null}

        {step === 'confirm' && report ? (
          <div className="mt-3 space-y-2">
            <p className="text-[11px] text-fg-strong">{t('media.organize.confirmHint')}</p>
            {titleWillChange ? (
              <p
                className="rounded border border-accent/40 bg-accent/5 px-2 py-1.5 text-[11px] text-fg-strong"
                data-testid="series-library-organize-title-restatement"
              >
                {t('media.organize.titleRestatement', { title: report.target.titleAfter })}
              </p>
            ) : null}
            <label className="flex items-center gap-1.5 text-[11px] text-fg-mid">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                data-testid="series-library-organize-checked"
                className="h-3 w-3"
              />
              {t('media.organize.checkedLabel')}
            </label>
            <p className="text-[10px] text-muted">
              {t('media.organize.planHash', { hash: report.planHash.slice(0, 12) })}
            </p>
          </div>
        ) : null}

        {step === 'done' && report ? (
          <div
            className="mt-3 rounded-md border border-border-subtle/60 bg-surface-2/40 px-3 py-2 text-[11px]"
            data-testid="series-library-organize-result"
          >
            <p className="font-semibold text-fg-strong">{t('media.organize.doneTitle')}</p>
            <p className="mt-1 text-fg-mid">
              {t('media.organize.doneBody', {
                title: report.target.titleAfter,
                added: report.mergedAdded ?? 0,
                skipped: report.mergedSkipped ?? 0,
                snapshot: report.snapshotId ?? '',
              })}
            </p>
          </div>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-3 text-xs"
            onClick={onClose}
            data-testid="series-library-organize-cancel"
          >
            {t('media.organize.close')}
          </Button>
          {step === 'choose' ? (
            <Button
              size="sm"
              className="h-8 px-3 text-xs"
              disabled={busy || !target}
              onClick={() => void doPreview()}
              data-testid="series-library-organize-preview"
            >
              {busy ? t('media.organize.busy') : t('media.organize.next')}
            </Button>
          ) : null}
          {step === 'preview' ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={() => setStep('choose')}
                data-testid="series-library-organize-back"
              >
                {t('media.seriesMergeBack')}
              </Button>
              <Button
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={() => setStep('confirm')}
                data-testid="series-library-organize-to-confirm"
              >
                {t('media.organize.next')}
              </Button>
            </>
          ) : null}
          {step === 'confirm' ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs"
                disabled={busy}
                onClick={() => setStep('preview')}
                data-testid="series-library-organize-back"
              >
                {t('media.seriesMergeBack')}
              </Button>
              <Button
                size="sm"
                className="h-8 px-3 text-xs"
                disabled={busy || !checked}
                onClick={() => void doApply()}
                data-testid="series-library-organize-submit"
              >
                {busy ? t('media.organize.busy') : t('media.organize.submit')}
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </DialogShell>
  )
}
