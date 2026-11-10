/* BUG-691 重复 testid 裁定表（互斥分支，保留同名；机器核验见 scripts/verify_bug691_dup_testid.py）
 * - series-merge-merge-in-list: 合并确认态「并入清单」/「目标剧集摘要」两分支互斥，同时只渲染一处。
 */
import { useState } from 'react'
import { GitMerge } from 'lucide-react'
import { DialogShell } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { NativeSelect } from '../ui/select'
import { appendEpisodes, createSeries, mergeSeries, mergeSeriesMulti } from '../../api/media'
import type { MediaSeries, MergeResult } from '../../api/media'
import { useTranslation } from '../../i18n'
import { seriesLabel } from '../../lib/displayTitle'

/**
 * 新建剧集（BUG-258 产品裁定：kind 收敛为唯一值 `series`）。
 *
 * 此前这里提供「剧集 / 合集 / 图集」三选一的 radio（`KIND_OPTIONS`）——
 * 产品裁定后类型不再可选，创建请求恒定 `kind: 'series'`。
 * 引擎侧保留 `SERIES_KINDS` 枚举 422 校验与一次性迁移作为数据层防线。
 */
export function CreateSeriesDialog(props: {
  onClose: () => void
  onCreated: (id: number, title: string) => void
  onError: (msg: string) => void
}) {
  const { onClose, onCreated, onError } = props
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [year, setYear] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!title.trim()) return
    setBusy(true)
    try {
      const y = Number.parseInt(year.trim(), 10)
      const res = await createSeries({
        title: title.trim(),
        description: description.trim() || undefined,
        // BUG-258 产品裁定：kind 不可选，恒定唯一值
        kind: 'series',
        year: Number.isFinite(y) ? y : undefined,
      })
      onCreated(res.id, title.trim())
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-md"
    >
      <div
        className="w-full max-w-md rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
        data-testid="series-create-dialog"
      >
        <h2 className="text-base font-semibold text-fg-strong">{t('media.series.createTitle')}</h2>
        <div className="mt-3 space-y-2">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('media.series.createNamePlaceholder')}
            className="h-8 text-xs"
            autoFocus
          />
          {/* 介绍天然是多行内容：单行 Input 会把长介绍截成一行（用户实测反馈） */}
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('media.series.createDescPlaceholder')}
            rows={2}
            className="w-full resize-none rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-xs text-fg-strong placeholder:text-muted"
          />
          <Input
            value={year}
            onChange={(e) => setYear(e.target.value)}
            placeholder={t('media.series.createYearPlaceholder')}
            className="h-8 text-xs"
            inputMode="numeric"
          />
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" size="sm" className="h-8 px-3 text-xs" onClick={onClose}>
            {t('media.cancel')}
          </Button>
          <Button
            size="sm"
            className="h-8 px-3 text-xs"
            disabled={busy || !title.trim()}
            onClick={() => void submit()}
          >
            {busy ? t('media.series.creating') : t('media.series.create')}
          </Button>
        </div>
      </div>
    </DialogShell>
  )
}

/** 把选中的内容批量加入某个剧集（按选择顺序编为连续集号） */
export function AddToSeriesDialog(props: {
  itemIds: number[]
  series: MediaSeries[]
  onClose: () => void
  onDone: (seriesTitle: string, added: number) => void
  onError: (msg: string) => void
}) {
  const { itemIds, series, onClose, onDone, onError } = props
  const { t } = useTranslation()
  const [target, setTarget] = useState<number | null>(series[0]?.id ?? null)
  const [season, setSeason] = useState('1')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (target === null) return
    setBusy(true)
    try {
      const s = Number.parseInt(season, 10)
      const res = await appendEpisodes(target, itemIds, Number.isFinite(s) ? s : 1)
      const title = series.find((x) => x.id === target)?.title ?? ''
      onDone(title, res.added)
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-md"
    >
      <div
        className="w-full max-w-md rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
      >
        <h4 className="text-[13px] font-semibold text-fg-strong">
          {t('media.series.addNToSeries', { n: itemIds.length })}
        </h4>
        {series.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">
            {t('media.series.noSeriesCreateHint')}
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            <NativeSelect
              value={target != null ? String(target) : null}
              onChange={(v) => setTarget(Number(v))}
              filterable
              placeholder={t('media.series.selectPlaceholder')}
              options={series.map((s) => ({
                value: String(s.id),
                label: s.title,
                rightLabel: t('media.series.episodeCountParen', { n: s.episodeCount }),
              }))}
            />
            <Input
              value={season}
              onChange={(e) => setSeason(e.target.value)}
              placeholder={t('media.series.seasonPlaceholder')}
              className="h-8 text-xs"
              inputMode="numeric"
            />
            <p className="text-[10px] text-muted">
              {t('media.series.appendHint')}
            </p>
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" size="sm" className="h-8 px-3 text-xs" onClick={onClose}>
            {t('media.cancel')}
          </Button>
          <Button
            size="sm"
            className="h-8 px-3 text-xs"
            disabled={busy || target === null || itemIds.length === 0}
            onClick={() => void submit()}
          >
            {busy ? t('media.series.adding') : t('media.series.add')}
          </Button>
        </div>
      </div>
    </DialogShell>
  )
}

/**
 * 把某个剧集**整体并入**另一个剧集（BUG-037）。
 *
 * 源剧集会被删除、集号会被重编 —— **不可撤销**，所以提交前必须过一次显式确认：
 * 第一次点「下一步」只切到确认态，写明「《X》将被删除」后才允许真正执行。
 *
 * 文案必须讲清**自动处置规则**（BUG-407 / BUG-408）：同季同集号或视频内容完全相同
 * ⇒ 归并为「一集多源」、不新增集号；内容不同 ⇒ 各自续编。标题 / 介绍 / 封面 / 年份
 * 取有值的一侧。**没有**「保留 / 删除」这一步 —— 把本应自动判定的事丢给用户，
 * 正是 BUG-408 报的缺陷。
 */
export function MergeSeriesDialog(props: {
  /** 合并目标（内容并入这里，它保留） */
  target: { id: number; title: string; episodeCount: number }
  series: MediaSeries[]
  onClose: () => void
  onDone: (res: MergeResult, sourceTitle: string) => void
  onError: (msg: string) => void
}) {
  const { target, series, onClose, onDone, onError } = props
  // 订阅 UI 语言（BUG-251）：seriesLabel 在函数内部读 `getLanguage()` 决定标记形态，
  // 本组件渲染的两处剧名依赖它 —— 不订阅 `settings.language` 则语言切换后标记不更新。
  // 文案全部走 i18n（BUG-252）：与 MergeSeriesMultiDialog 共用同一套 `media.seriesMerge*` 键。
  const { t } = useTranslation()
  // 目标自己不能当源
  const candidates = series.filter((s) => s.id !== target.id)
  const [sourceId, setSourceId] = useState<number | null>(candidates[0]?.id ?? null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const source = candidates.find((s) => s.id === sourceId) ?? null

  const submit = async () => {
    if (sourceId === null || !source) return
    setBusy(true)
    try {
      const res = await mergeSeries(target.id, sourceId)
      onDone(res, source.title)
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-md"
    >
      <div
        className="w-full max-w-md rounded-lg border border-border-subtle bg-surface p-4 shadow-lg"
      >
        <h4 className="flex items-center gap-1.5 text-[13px] font-semibold text-fg-strong">
          <GitMerge className="h-3.5 w-3.5 shrink-0" />
          {t('media.seriesMergeOpen')}
        </h4>
        <p className="mt-1 text-[11px] text-muted">
          {t('media.seriesMergeTargetPrefix')}
          <span className="font-medium text-fg-strong">{seriesLabel(target.title)}</span>
          {t('media.seriesMergeTargetSuffix', { n: target.episodeCount })}
        </p>

        {candidates.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">{t('media.seriesMergeEmpty')}</p>
        ) : (
          <div className="mt-3 space-y-2">
            <NativeSelect
              value={sourceId != null ? String(sourceId) : null}
              onChange={(v) => {
                setSourceId(Number(v))
                setConfirming(false)
              }}
              filterable
              placeholder={t('media.seriesMergeSelectPlaceholder')}
              options={candidates.map((s) => ({
                value: String(s.id),
                label: s.title,
                rightLabel: t('media.series.episodeCountParen', { n: s.episodeCount }),
              }))}
            />
            {/*
             * BUG-552（2026-10-29）：两段「合并规则」长说明原为常驻正文（各 text-[10px]），
             * 与 BUG-531 裁定同型（使用说明不再占正文，收进带圈 ?）。这里用 <details>
             * 的圆形 ? 触发器收起，不打断选择流。
             */}
            <details className="group mt-1">
              <summary className="flex w-fit cursor-help list-none items-center gap-1 text-[10px] text-muted">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border-subtle text-[10px] leading-none text-muted">
                  ?
                </span>
                合并规则
              </summary>
              <div className="mt-1.5 space-y-1 rounded-md border border-border-subtle bg-surface-2 p-2 text-[10px] leading-relaxed text-muted">
                <p>{t('media.seriesMergeOrderHint')}</p>
                <p>
                  {t('media.seriesMergeNumberPrefix')}
                  <span className="font-medium text-fg-mid">{t('media.seriesMergeNumberEmph')}</span>
                  {t('media.seriesMergeNumberSuffix')}
                </p>
              </div>
            </details>
            {confirming && source && (
              <p className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] leading-relaxed text-destructive">
                {t('media.seriesMergeConfirmBodySingle', {
                  source: seriesLabel(source.title),
                  n: source.episodeCount,
                  target: seriesLabel(target.title),
                })}
              </p>
            )}
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" size="sm" className="h-8 px-3 text-xs" onClick={onClose}>
            {t('media.cancel')}
          </Button>
          {confirming ? (
            <Button
              variant="outline"
              size="sm"
              className="h-8 border-destructive/50 px-3 text-xs text-destructive"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy ? t('media.seriesMergeBusy') : t('media.seriesMergeDone')}
            </Button>
          ) : (
            <Button
              size="sm"
              className="h-8 px-3 text-xs"
              disabled={sourceId === null}
              onClick={() => setConfirming(true)}
            >
              {t('media.seriesMergeNext')}
            </Button>
          )}
        </div>
      </div>
    </DialogShell>
  )
}

/**
 * 剧集墙多选合并（BUG-186）：把选中的 **N（≥2）条剧集** 合并为一条。
 *
 * 与内页的 `MergeSeriesDialog`（单源、目标固定为当前打开的剧集）不同，这里：
 *   1. **方向显式**：用户自己选「保留哪一条」，**不**由「先点了谁」隐含决定；
 *   2. **后果可见**：第二步确认列出**将被删除**的源剧集**名字**（删源不可逆）；
 *   3. **一次请求**：提交只发一个 `POST /api/media/series/:targetId/merge`，带全部 `sourceIds`
 *      —— 后端在同一事务里全成或全滚，前端**禁止**循环调单源端点。
 *
 * 两步确认形态与既有对话框一致：第一步选目标，第二步确认（带删除警示）。
 */
export function MergeSeriesMultiDialog(props: {
  open: boolean
  /** 被选中的剧集（≥2），顺序 = 用户点击顺序（仅用于展示，不作为方向判据） */
  series: MediaSeries[]
  onClose: () => void
  onDone: (res: MergeResult, targetTitle: string) => void
  onError: (msg: string) => void
}) {
  const { t } = useTranslation()
  const { open, series, onClose, onDone, onError } = props
  // 默认第一条只是「一个中性的起点」，**不是**方向判据：用户可以改，且必须走完两步确认。
  const [targetId, setTargetId] = useState<number>(series[0]?.id ?? -1)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!open) return null

  // 目标 = 用户**显式**选中的那一条（不是选择顺序里的第一条）。
  const target = series.find((s) => s.id === targetId) ?? null
  // 将被删除的源 = 除目标外的全部选中项。
  const sources = series.filter((s) => s.id !== (target?.id ?? -1))
  const sourceIds = sources.map((s) => s.id)

  const submit = async () => {
    if (!target || sourceIds.length === 0) return
    setBusy(true)
    try {
      const res = await mergeSeriesMulti(target.id, sourceIds)
      onDone(res, target.title)
      onClose()
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell
      onClose={onClose}
      testId="series-merge-multi-dialog"
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      shellClassName="w-full max-w-md"
    >
      <div className="w-full max-w-md rounded-lg border border-border-subtle bg-surface p-4 shadow-lg">
        <h4 className="flex items-center gap-1.5 text-[13px] font-semibold text-fg-strong">
          <GitMerge className="h-3.5 w-3.5 shrink-0" />
          {t('media.seriesMergeOpen')}
        </h4>

        {!confirming ? (
          /* ── 第一步：显式选「保留哪一条」 ── */
          <div className="mt-3 space-y-2">
            <p className="text-[11px] font-medium text-fg-strong">
              {t('media.seriesMergeKeepTitle')}
            </p>
            <p className="text-[10px] leading-relaxed text-muted">
              {t('media.seriesMergeKeepHint')}
            </p>
            {/* 目标列表：N≥3 时也全部列出（可滚动，不截断到看不见） */}
            <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
              {series.map((s) => {
                const on = s.id === targetId
                return (
                  <label
                    key={s.id}
                    data-testid="series-merge-keep-option"
                    data-series-id={s.id}
                    className={[
                      'flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5',
                      on ? 'border-accent bg-accent/5' : 'border-border-subtle/60 hover:bg-surface-2/60',
                    ].join(' ')}
                  >
                    <input
                      type="radio"
                      name="series-merge-keep"
                      checked={on}
                      onChange={() => setTargetId(s.id)}
                      className="h-3 w-3"
                    />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-fg-strong" title={s.title}>
                      {s.title}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted">
                      {t('media.episodeCount', { n: s.episodeCount })}
                    </span>
                    {on ? (
                      <span
                        data-testid="series-merge-target-badge"
                        className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-white"
                      >
                        {t('media.seriesMergeTargetBadge')}
                      </span>
                    ) : null}
                  </label>
                )
              })}
            </div>
            {/* ★ BUG-737（用户 2026-11-03 第 2 批第 4 条）：「合并剧集 提示有严重问题,
                全是删除删除删除,实际上合并逻辑不允许任何删除,只是 merge 的动作,
                但是动作详情,最重要的没有提示」。
                这里原来写的是「将删除：」+ 红色清单 —— 与后端事实相反：
                `merge_one_source_in_tx` 只搬分集/备用源，最后 `DELETE FROM media_series
                WHERE id = 源` 删的是**那一行剧集记录**，`media_item` 与字节从不参与删除。
                改成「并入」：说清去哪、留什么。 */}
            <div className="rounded-md border border-border-subtle/60 bg-surface-2/40 px-2 py-1.5">
              <p className="text-[10px] font-medium text-fg-mid">
                {t('media.seriesMergeMergeInTitle', { n: sources.length })}
              </p>
              <ul
                className="mt-0.5 space-y-0.5 text-[10px] leading-relaxed text-muted"
                data-testid="series-merge-merge-in-list"
              >
                {sources.map((s) => (
                  <li key={s.id} className="truncate" title={s.title}>
                    · {s.title}
                    <span className="ml-1 text-muted/70">
                      {t('media.episodeCount', { n: s.episodeCount })}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          /* ── 第二步：确认 —— **保留 / 并入 / 结果** 三段（BUG-737） ── */
          <div className="mt-3 space-y-2">
            <p className="text-[11px] font-medium text-fg-strong">
              {t('media.seriesMergeConfirmTitle')}
            </p>
            <div
              className="space-y-1.5 rounded-md border border-border-subtle/60 bg-surface-2/40 px-2 py-1.5"
              data-testid="series-merge-confirm-warn"
            >
              <p className="text-[11px] leading-relaxed text-fg-strong">
                <span className="mr-1 rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {t('media.seriesMergeTargetBadge')}
                </span>
                {seriesLabel(target?.title ?? '')}
                <span className="ml-1 text-muted">
                  {t('media.episodeCount', { n: target?.episodeCount ?? 0 })}
                </span>
              </p>
              <ul
                className="max-h-32 space-y-0.5 overflow-y-auto pl-0.5 text-[11px] leading-relaxed text-muted"
                data-testid="series-merge-merge-in-list"
              >
                {sources.map((s) => (
                  <li key={s.id} className="truncate" title={s.title}>
                    ＋ {s.title}
                  </li>
                ))}
              </ul>
              {/* 结果：说清「合并后是什么样」，以及**不删内容**这条硬事实 */}
              <p
                className="border-t border-border-subtle/50 pt-1 text-[11px] leading-relaxed text-fg-mid"
                data-testid="series-merge-result"
              >
                {t('media.seriesMergeResultBody', {
                  max: (target?.episodeCount ?? 0) +
                    sources.reduce((a, s) => a + s.episodeCount, 0),
                })}
              </p>
            </div>
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-3 text-xs"
            onClick={onClose}
            data-testid="series-merge-multi-cancel"
          >
            {t('media.seriesMergeCancel')}
          </Button>
          {confirming ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs"
                disabled={busy}
                onClick={() => setConfirming(false)}
                data-testid="series-merge-multi-back"
              >
                {t('media.seriesMergeBack')}
              </Button>
              <Button
                size="sm"
                className="h-8 bg-destructive px-3 text-xs text-white hover:bg-destructive/90"
                disabled={busy}
                onClick={() => void submit()}
                data-testid="series-merge-multi-confirm"
              >
                {busy
                  ? t('media.seriesMergeBusy')
                  : t('media.seriesMergeConfirmAction', {
                      /* BUG-737：按钮自己写数量 —— 「确认合并」不说合几条，等于让用户凭记忆确认 */
                      n: (target?.episodeCount ?? 0) + sources.reduce((a, s) => a + s.episodeCount, 0),
                    })}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              className="h-8 px-3 text-xs"
              disabled={!target || sourceIds.length === 0}
              onClick={() => setConfirming(true)}
              data-testid="series-merge-multi-next"
            >
              {t('media.seriesMergeNext')}
            </Button>
          )}
        </div>
      </div>
    </DialogShell>
  )
}
