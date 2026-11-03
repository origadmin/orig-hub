import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Film, Loader2, RefreshCw, X } from 'lucide-react'

import { useTranslation } from '../../i18n'
import { Button, TONE_VARIANT } from '../../components/ui/button'
import { NativeSelect } from '../../components/ui/select'
import { Slider } from '../../components/ui/slider'
import { Progress } from '../../components/ui/progress'
import { Input } from '../../components/ui/input'
import { cn } from '../../lib/utils'
import { fmtDuration, fmtSize } from '../../lib/tgmedia'
import { listMediaItems, type MediaItem } from '../../api/media'
import { fetchTgTools, type TgTools } from '../../api/tg'
import {
  cancelTranscodeJob,
  clearFinishedTranscodeJobs,
  createTranscodeJob,
  DEFAULT_TRANSCODE_PARAMS,
  deleteTranscodeJob,
  fetchTranscodeJobs,
  previewCommand,
  retryTranscodeJob,
  TRANSCODE_PRESETS_PARAMS,
  TRANSCODE_SCALE_HEIGHTS,
  TRANSCODE_PRESETS,
  TRANSCODE_ENCODER_LABELS,
  TRANSCODE_VIDEO_ENCODERS,
  type TranscodeJob,
  type TranscodeParams,
  type TranscodePresetId,
} from '../../api/transcode'

/**
 * 格式转换插件（BUG-754）。
 *
 * ## 形态出处
 *
 * 用户 2026-11-03 指定参考 **FFmpegFreeUI（3FUI）**：参数面板 + 预设方案 + 批量队列 +
 * 命令透明。首版只取它「参数透明 + 队列」两条骨架，参数面按用户选定收窄为
 * **预设 + 关键参数**（不是把 40 个编码器全铺开）。
 *
 * ## 铁律
 *
 * 1. **ffmpeg 未就绪 = 不许入队**（`transcode.rs` 同一条判据）：界面先挡，
 *    而不是让用户点完再收到一个 422。状态卡直出路径与版本，缺就直说缺。
 * 2. **参数只在这里编辑，任务里带的是快照**：入队那一刻参数被复制进任务，
 *    之后改面板不影响已入队任务（3FUI 的 snapshot 语义）。
 * 3. **不做「假预设」**：任何手动改动立刻回落「自定义」，不假装预设还生效。
 * 4. 队列轮询（1.5s）在面板挂载期内进行；组件卸载即停 —— 不留后台定时器。
 */

const POLL_MS = 1500

function pctOf(job: TranscodeJob): number {
  if (job.status === 'done') return 100
  return Math.max(0, Math.min(100, job.progress * 100))
}

export function TranscodePanel() {
  const { t } = useTranslation()

  const [tools, setTools] = useState<TgTools | null>(null)
  const [toolsError, setToolsError] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)

  const [preset, setPreset] = useState<TranscodePresetId>('compatible')
  const [params, setParams] = useState<TranscodeParams>({ ...DEFAULT_TRANSCODE_PARAMS })

  const [jobs, setJobs] = useState<TranscodeJob[]>([])
  const [jobsError, setJobsError] = useState<string | null>(null)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [sources, setSources] = useState<MediaItem[]>([])
  const [sourcesLoading, setSourcesLoading] = useState(false)
  const [selected, setSelected] = useState<number[]>([])
  const [sourceQuery, setSourceQuery] = useState('')
  const [starting, setStarting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const aliveRef = useRef(true)

  /** ffmpeg 检查：与播放/设置同一真源（`/api/tools`），不另起一套探测。 */
  const refreshTools = useCallback(async () => {
    setChecking(true)
    try {
      const d = await fetchTgTools()
      if (!aliveRef.current) return
      setTools(d)
      setToolsError(null)
    } catch (e) {
      if (!aliveRef.current) return
      setTools(null)
      setToolsError(e instanceof Error ? e.message : String(e))
    } finally {
      if (aliveRef.current) setChecking(false)
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    void refreshTools()
    return () => {
      aliveRef.current = false
    }
  }, [refreshTools])

  /** 队列轮询：面板活着才轮询（卸载即停）。 */
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const d = await fetchTranscodeJobs()
        if (!alive) return
        setJobs(d)
        setJobsError(null)
      } catch (e) {
        if (!alive) return
        setJobsError(e instanceof Error ? e.message : String(e))
      }
    }
    void tick()
    const id = window.setInterval(() => void tick(), POLL_MS)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const ffmpeg = tools?.ffmpeg
  const ready = Boolean(ffmpeg?.resolved)
  const readyReason = !tools
    ? null
    : !ffmpeg?.enabled
      ? t('transcode.ffmpegDisabled')
      : !ffmpeg?.resolved
        ? t('transcode.ffmpegHint')
        : null

  /** 面板参数 → 预设：手改即「自定义」。 */
  const editParams = (patch: Partial<TranscodeParams>) => {
    setParams((p) => ({ ...p, ...patch }))
    setPreset('custom')
  }

  const applyPreset = (id: TranscodePresetId) => {
    setPreset(id)
    if (id !== 'custom') setParams({ ...TRANSCODE_PRESETS_PARAMS[id] })
  }

  const openPicker = async () => {
    setPickerOpen(true)
    setSelected([])
    setSourcesLoading(true)
    try {
      const d = await listMediaItems({ kind: 'video', hasBytes: true, limit: 200, sort: 'recent' })
      setSources(d.items)
    } catch (e) {
      setSources([])
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setSourcesLoading(false)
    }
  }

  const queueSelected = async () => {
    if (selected.length === 0 || !ready) return
    setStarting(true)
    setActionError(null)
    const failures: string[] = []
    for (const id of selected) {
      try {
        await createTranscodeJob(id, params)
      } catch (e) {
        failures.push(`#${id}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    setStarting(false)
    setPickerOpen(false)
    setSelected([])
    if (failures.length > 0) setActionError(failures.join('\n'))
    try {
      setJobs(await fetchTranscodeJobs())
    } catch {
      /* 轮询会补上 */
    }
  }

  const onCancel = async (id: number) => {
    try {
      await cancelTranscodeJob(id)
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  const onRemove = async (id: number) => {
    try {
      await deleteTranscodeJob(id)
      setJobs((js) => js.filter((j) => j.id !== id))
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  /** BUG-759/P0：失败/取消任务重试（重新入队，调度器接手）。 */
  const onRetry = async (id: number) => {
    try {
      await retryTranscodeJob(id)
      setJobs(await fetchTranscodeJobs())
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  /** BUG-759/P0：清空全部已结束任务。 */
  const onClearFinished = async () => {
    try {
      await clearFinishedTranscodeJobs()
      setJobs((js) => js.filter((j) => j.status === 'queued' || j.status === 'running'))
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  const hasFinished = jobs.some((j) => j.status === 'done' || j.status === 'failed' || j.status === 'canceled')

  const visibleSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase()
    if (!q) return sources
    return sources.filter((s) => (s.title || '').toLowerCase().includes(q))
  }, [sources, sourceQuery])

  const command = previewCommand(ffmpeg?.resolved?.path, params)

  const encoderOptions = useMemo(() => {
    const hw = (ffmpeg?.probe.hw_encoders ?? []).some((e) => e.includes('nvenc'))
    const available = new Set(ffmpeg?.probe.encoders ?? [])
    return TRANSCODE_VIDEO_ENCODERS.filter((v) => {
      // 当前选中的编码器永远保留（否则下拉框丢失当前值，用户看不到自己选了什么）
      if (v === params.videoEncoder) return true
      // 硬件编码器还要看本机 GPU 是否支持 NVENC（av1_nvenc 需 RTX 40 / Ada 驱动 610+）
      if (v.endsWith('_nvenc') && !hw) return false
      // 只在 ffmpeg 实际支持的编码器里出现 —— 避免列出本地 ffmpeg 没有的编码器
      // （如本机 gyan.dev 构建未编入 svt-av1），否则选了也是运行时才报错。
      if (available.size > 0 && !available.has(v)) return false
      return true
    }).map((v) => ({
      value: v,
      label: TRANSCODE_ENCODER_LABELS[v] ?? v,
    }))
  }, [ffmpeg?.probe.hw_encoders, ffmpeg?.probe.encoders, params.videoEncoder])
  const hasHwEncoder = (ffmpeg?.probe.hw_encoders ?? []).some((e) => e.includes('nvenc'))

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-4 py-4" data-testid="transcode-panel">
      {/* ── 标题 ─────────────────────────────────────────────────
          唯一标题在 ContextBar（`TITLE_KEY.transcode`）；这里只留一句说明，
          避免同一视图出现两个「格式转换」大标题（重复标题 = 层级噪音）。 */}
      <p className="text-xs leading-relaxed text-muted" data-testid="transcode-subtitle">
        {t('transcode.subtitle')}
      </p>

      {/* ── ffmpeg 门禁卡（未就绪时阻断整页动作）──────────────── */}
      <section
        data-testid="transcode-ffmpeg-status"
        data-ready={ready ? '1' : '0'}
        className={cn(
          'mt-3 rounded-lg border px-3 py-2.5',
          ready
            ? 'border-border-subtle bg-surface-1'
            : 'border-warning/40 bg-warning/10',
        )}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 text-xs font-medium',
              ready ? 'text-success' : 'text-warning',
            )}
          >
            {checking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : ready ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {checking
              ? t('transcode.ffmpegChecking')
              : ready
                ? t('transcode.ffmpegOk')
                : t('transcode.ffmpegMissing')}
          </span>
          {ready && ffmpeg?.version ? (
            <span className="text-[11px] text-muted" data-testid="transcode-ffmpeg-version">
              v{ffmpeg.version}
            </span>
          ) : null}
          {ready && ffmpeg?.resolved?.path ? (
            <span
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted/80"
              title={ffmpeg.resolved.path}
              data-testid="transcode-ffmpeg-path"
            >
              {ffmpeg.resolved.path}
            </span>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant={TONE_VARIANT.subtle}
            className="ml-auto shrink-0 gap-1"
            data-testid="transcode-recheck"
            disabled={checking}
            onClick={() => void refreshTools()}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', checking && 'animate-spin')} aria-hidden="true" />
            {t('transcode.ffmpegRecheck')}
          </Button>
        </div>
        {!ready && !checking ? (
          <p
            className="mt-1.5 text-[11px] leading-relaxed text-warning"
            data-testid="transcode-ffmpeg-missing"
          >
            {toolsError ?? readyReason ?? t('transcode.ffmpegHint')}
          </p>
        ) : null}
      </section>

      <div className="mt-3 grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]">
        {/* ── 左：参数面板 ─────────────────────────────────────── */}
        <section className="flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-1 p-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-fg-strong">{t('transcode.params')}</h3>
            <span className="text-[11px] text-muted">{t('transcode.preset')}</span>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5" data-testid="transcode-presets">
            {(['compress', 'compatible', 'quality', 'custom'] as TranscodePresetId[]).map((id) => (
              <button
                key={id}
                type="button"
                data-testid={`transcode-preset-${id}`}
                data-active={preset === id ? '1' : '0'}
                onClick={() => applyPreset(id)}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-[11px] transition-colors',
                  preset === id
                    ? 'border-accent/50 bg-accent/15 text-accent'
                    : 'border-border-subtle text-muted hover:text-fg',
                )}
              >
                {t(`transcode.preset.${id}`)}
              </button>
            ))}
          </div>

          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <Field label={t('transcode.videoEncoder')} hint={hasHwEncoder ? undefined : t('transcode.hwUnavailable')}>
              <NativeSelect
                testId="transcode-encoder"
                ariaLabel={t('transcode.videoEncoder')}
                value={params.videoEncoder}
                disabled={!ready}
                onChange={(v) => editParams({ videoEncoder: v as TranscodeParams['videoEncoder'] })}
                options={encoderOptions}
              />
            </Field>

            <Field label={t('transcode.scale')}>
              <NativeSelect
                testId="transcode-scale"
                ariaLabel={t('transcode.scale')}
                value={params.scaleHeight === null ? 'orig' : String(params.scaleHeight)}
                disabled={!ready}
                onChange={(v) => editParams({ scaleHeight: v === 'orig' ? null : Number(v) })}
                options={[
                  { value: 'orig', label: t('transcode.scaleOriginal') },
                  ...TRANSCODE_SCALE_HEIGHTS.map((h) => ({ value: String(h), label: `${h}p` })),
                ]}
              />
            </Field>

            <Field label={`${t('transcode.quality')} · ${params.quality}`} hint={t('transcode.qualityHint')}>
              <Slider
                value={params.quality}
                min={14}
                max={34}
                step={1}
                disabled={!ready}
                onChange={(v) => editParams({ quality: v })}
                className="mt-1.5"
              />
            </Field>

            <Field label={t('transcode.speedPreset')}>
              <NativeSelect
                testId="transcode-speed"
                ariaLabel={t('transcode.speedPreset')}
                value={params.speedPreset}
                disabled={!ready || params.videoEncoder.endsWith('_nvenc')}
                onChange={(v) => editParams({ speedPreset: v })}
                options={TRANSCODE_PRESETS.map((p) => ({ value: p, label: p }))}
              />
            </Field>

            <Field label={t('transcode.container')}>
              <NativeSelect
                testId="transcode-container"
                ariaLabel={t('transcode.container')}
                value={params.container}
                disabled={!ready}
                onChange={(v) => editParams({ container: v as TranscodeParams['container'] })}
                options={[
                  { value: 'mp4', label: 'MP4' },
                  { value: 'mkv', label: 'MKV' },
                ]}
              />
            </Field>

            <Field label={t('transcode.audioEncoder')}>
              <NativeSelect
                testId="transcode-audio"
                ariaLabel={t('transcode.audioEncoder')}
                value={params.audioEncoder}
                disabled={!ready}
                onChange={(v) =>
                  editParams({ audioEncoder: v as TranscodeParams['audioEncoder'] })
                }
                options={[
                  { value: 'aac', label: t('transcode.audio.aac') },
                  { value: 'copy', label: t('transcode.audio.copy') },
                  { value: 'none', label: t('transcode.audio.none') },
                ]}
              />
            </Field>

            {params.audioEncoder === 'aac' ? (
              <Field label={t('transcode.audioBitrate')}>
                <NativeSelect
                  testId="transcode-audio-bitrate"
                  ariaLabel={t('transcode.audioBitrate')}
                  value={String(params.audioBitrateKbps)}
                  disabled={!ready}
                  onChange={(v) => editParams({ audioBitrateKbps: Number(v) })}
                  options={[64, 96, 128, 192, 256].map((k) => ({
                    value: String(k),
                    label: `${k} kbps`,
                  }))}
                />
              </Field>
            ) : null}
          </div>

          {/* 命令透明（3FUI 的招牌）：这不是另一份参数，是同一组值的展开。 */}
          <div className="mt-3">
            <div className="text-[11px] font-medium text-muted">{t('transcode.command')}</div>
            <pre
              data-testid="transcode-command"
              className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[10.5px] leading-relaxed text-muted"
            >
              {command}
            </pre>
          </div>

          {/* 底部说明：输出落点与「源文件不动」是同一条不变量，写在参数页尾最容易被读到。 */}
          <p className="mt-auto pt-3 text-[11px] leading-relaxed text-muted/80">
            {t('transcode.outputHint')}
          </p>
        </section>

        {/* ── 右：队列 ─────────────────────────────────────────── */}
        <section className="flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface-1 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-fg-strong">
              {t('transcode.queue')}
              {jobs.length > 0 ? <span className="ml-1 text-muted">({jobs.length})</span> : null}
            </h3>
            <div className="flex shrink-0 items-center gap-1.5">
              {hasFinished ? (
                <Button
                  type="button"
                  size="sm"
                  variant={TONE_VARIANT.subtle}
                  data-testid="transcode-clear-finished"
                  onClick={() => void onClearFinished()}
                  className="gap-1"
                >
                  {t('transcode.clearFinished')}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant={TONE_VARIANT.primary}
                data-testid="transcode-pick-source"
                disabled={!ready || starting}
                onClick={() => void openPicker()}
                className="shrink-0 gap-1"
              >
                <Film className="h-3.5 w-3.5" aria-hidden="true" />
                {t('transcode.pickSource')}
              </Button>
            </div>
          </div>

          {actionError ? (
            <p className="mt-2 whitespace-pre-wrap text-[11px] leading-relaxed text-danger" data-testid="transcode-error">
              {actionError}
            </p>
          ) : null}
          {jobsError ? (
            <p className="mt-2 text-[11px] leading-relaxed text-warning">{jobsError}</p>
          ) : null}

          <div className="mt-2 min-h-0 flex-1 space-y-1.5 overflow-y-auto" data-testid="transcode-queue">
            {jobs.length === 0 ? (
              <p className="mt-6 text-center text-[11px] text-muted" data-testid="transcode-queue-empty">
                {t('transcode.queueEmpty')}
              </p>
            ) : (
              jobs.map((j) => (
                <JobRow key={j.id} job={j} onCancel={onCancel} onRemove={onRemove} onRetry={onRetry} />
              ))
            )}
          </div>
        </section>
      </div>

      {/* ── 素材选择（只列已落盘视频）──────────────────────────── */}
      {pickerOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          data-testid="transcode-source-dialog"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPickerOpen(false)
          }}
        >
          <div className="flex h-[min(560px,80vh)] w-[min(640px,92vw)] flex-col rounded-lg border border-border bg-surface shadow-xl">
            <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-fg-strong">{t('transcode.sourceTitle')}</h3>
                <p className="text-[11px] text-muted">{t('transcode.sourceHint')}</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant={TONE_VARIANT.subtle}
                onClick={() => setPickerOpen(false)}
                aria-label={t('common.close')}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            <div className="px-3 py-2">
              <Input
                value={sourceQuery}
                onChange={(e) => setSourceQuery(e.target.value)}
                placeholder={t('transcode.sourceSearch')}
                data-testid="transcode-source-search"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-1.5">
              {sourcesLoading ? (
                <p className="mt-4 text-center text-[11px] text-muted">
                  <Loader2 className="mx-auto h-4 w-4 animate-spin" aria-hidden="true" />
                </p>
              ) : visibleSources.length === 0 ? (
                <p className="mt-4 text-center text-[11px] text-muted">{t('transcode.sourceEmpty')}</p>
              ) : (
                visibleSources.map((s) => {
                  const on = selected.includes(s.id)
                  return (
                    <button
                      key={s.id}
                      type="button"
                      data-testid={`transcode-source-item-${s.id}`}
                      data-selected={on ? '1' : '0'}
                      onClick={() =>
                        setSelected((cur) =>
                          cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id],
                        )
                      }
                      className={cn(
                        'mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                        on ? 'bg-accent/15 text-accent' : 'text-fg hover:bg-surface-2',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                          on ? 'border-accent bg-accent text-white' : 'border-border-subtle',
                        )}
                      >
                        {on ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs">{s.title || `#${s.id}`}</span>
                      <span className="shrink-0 text-[10px] text-muted">
                        {[fmtDuration(s.duration ?? undefined), fmtSize(s.size)].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
            <div className="flex items-center justify-between border-t border-border-subtle px-3 py-2">
              <span className="text-[11px] text-muted">
                {t('transcode.sourceSelected', { n: selected.length })}
              </span>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={TONE_VARIANT.subtle}
                  onClick={() => setPickerOpen(false)}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={TONE_VARIANT.primary}
                  data-testid="transcode-source-confirm"
                  disabled={selected.length === 0 || starting}
                  onClick={() => void queueSelected()}
                >
                  {starting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : null}
                  {t('transcode.addToQueue')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Field(props: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11px] text-muted">{props.label}</span>
      {props.children}
      {props.hint ? <span className="mt-0.5 block text-[10px] text-muted/70">{props.hint}</span> : null}
    </label>
  )
}

function JobRow(props: {
  job: TranscodeJob
  onCancel: (id: number) => void
  onRemove: (id: number) => void
  onRetry: (id: number) => void
}) {
  const { t } = useTranslation()
  const { job, onCancel, onRemove, onRetry } = props
  const running = job.status === 'running' || job.status === 'queued'
  const pct = pctOf(job)
  const tone =
    job.status === 'done' ? 'text-success' : job.status === 'failed' ? 'text-danger' : 'text-muted'
  return (
    <div
      data-testid={`transcode-job-${job.id}`}
      data-status={job.status}
      className="rounded-md border border-border-subtle bg-surface-0 px-2 py-1.5"
    >
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[11px] text-fg" title={job.sourceTitle}>
          {job.sourceTitle || `#${job.itemId}`}
        </span>
        <span className={cn('shrink-0 text-[10px]', tone)}>{t(`transcode.status.${job.status}`)}</span>
        {job.status === 'running' ? (
          <button
            type="button"
            data-testid={`transcode-job-cancel-${job.id}`}
            onClick={() => onCancel(job.id)}
            className="shrink-0 rounded px-1 text-[10px] text-muted hover:text-danger"
          >
            {t('common.cancel')}
          </button>
        ) : null}
        {job.status === 'failed' || job.status === 'canceled' ? (
          <button
            type="button"
            data-testid={`transcode-job-retry-${job.id}`}
            onClick={() => onRetry(job.id)}
            className="shrink-0 rounded px-1 text-[10px] text-muted hover:text-accent"
          >
            {t('transcode.retry')}
          </button>
        ) : null}
        {!running ? (
          <button
            type="button"
            data-testid={`transcode-job-remove-${job.id}`}
            onClick={() => onRemove(job.id)}
            className="shrink-0 rounded px-1 text-[10px] text-muted hover:text-fg"
          >
            {t('transcode.remove')}
          </button>
        ) : null}
      </div>
      <Progress className="mt-1" value={pct} animated={running} tone={job.status === 'done' ? 'success' : 'accent'} />
      <div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted">
        <span>{pct.toFixed(0)}%</span>
        {job.durationSec ? (
          <span>
            {fmtDuration(job.outTimeSec)} / {fmtDuration(job.durationSec)}
          </span>
        ) : (
          <span>{fmtDuration(job.outTimeSec)}</span>
        )}
        {job.speed ? <span>{t('transcode.speed', { v: job.speed })}</span> : null}
        {/* BUG-759/P0：ETA（后端按 speed 推导；缺时长/速度时不编数字）。 */}
        {job.etaSec ? <span>{t('transcode.eta', { v: fmtDuration(job.etaSec) })}</span> : null}
        {job.outBytes ? <span className="ml-auto">{fmtSize(job.outBytes)}</span> : null}
      </div>
      {job.status === 'done' && job.newItemId ? (
        <div className="mt-0.5 text-[10px] text-success">
          {t('transcode.newItem', { id: job.newItemId })}
        </div>
      ) : null}
      {job.error ? (
        <div className="mt-0.5 max-h-16 overflow-y-auto whitespace-pre-wrap break-all text-[10px] text-danger">
          {job.error}
        </div>
      ) : null}
    </div>
  )
}
