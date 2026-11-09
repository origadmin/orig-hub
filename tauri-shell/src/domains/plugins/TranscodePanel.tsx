import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DialogShell } from '../../components/ui/dialog'
import { Check, ChevronDown, Film, Loader2, RefreshCw, TriangleAlert, X } from 'lucide-react'

import { useTranslation } from '../../i18n'
import { Button, TONE_VARIANT } from '../../components/ui/button'
import { NativeSelect } from '../../components/ui/select'
import { Slider } from '../../components/ui/slider'
import { Progress } from '../../components/ui/progress'
import { Badge } from '../../components/ui/badge'
import { PageTemplate } from '../../shell/PageTemplate'
import { Input } from '../../components/ui/input'
import { cn } from '../../lib/utils'
import { fmtDuration, fmtSize } from '../../lib/tgmedia'
import { listMediaItems, type MediaItem } from '../../api/media'
import { fetchTgTools, type TgTools } from '../../api/tg'
import {
  cancelTranscodeJob,
  clearFinishedTranscodeJobs,
  createOhc,
  createTranscodeJob,
  DEFAULT_TRANSCODE_PARAMS,
  deleteTranscodeJob,
  fetchTranscodeJobs,
  fetchTranscodeQueue,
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
  type TranscodeQueueConfig,
} from '../../api/transcode'
import { CollectionPlayer } from '../../components/media/CollectionPlayer'
import { VirtualOhcPlayer } from '../../components/media/VirtualOhcPlayer'

/**
 * 格式转换插件（BUG-754；IA 重排 BUG-756 / 处置框 BUG-760 / 硬解继承 BUG-757）。
 *
 * ## 形态出处
 *
 * 用户 2026-11-03 指定参考 **FFmpegFreeUI（3FUI）**：参数面板 + 预设方案 + 批量队列 +
 * 命令透明。BUG-756 裁定后 IA 是「批处理能力」不是「转码实验台」：
 * **首屏主体 = 转换任务流（全宽），参数降级为「预设一行 + 高级折叠」**。
 *
 * ## 铁律
 *
 * 1. **ffmpeg 未就绪 = 不许入队**（`transcode.rs` 同一条判据）：未就绪走 TG 同款
 *    **处置框**（直出原因 + 打开设置 + 重新检测）；**就绪态不渲染任何状态卡** ——
 *    正常态不制造可见性噪音（BUG-760），版本号只在「高级」折叠区一行灰字。
 * 2. **参数只在这里编辑，任务里带的是快照**：入队那一刻参数被复制进任务，
 *    之后改面板不影响已入队任务（3FUI 的 snapshot 语义）。
 * 3. **不做「假预设」**：任何手动改动立刻回落「自定义」，不假装预设还生效。
 * 4. **硬解默认继承设置页**（BUG-757）：解码侧 `inherit` = 播放泵同一真源
 *    （`ffmpeg.hwaccel` 生效配置），高级区可覆写为纯软解；命令预览与
 *    后端 `build_args(input_pre)` 同位放置（`-i` 之前），透明可核。
 * 5. 队列轮询（1.5s）在面板挂载期内进行；组件卸载即停 —— 不留后台定时器。
 */

const POLL_MS = 1500

function pctOf(job: TranscodeJob): number {
  if (job.status === 'done') return 100
  return Math.max(0, Math.min(100, job.progress * 100))
}

export function TranscodePanel(props: {
  /** BUG-760：处置框「打开 ffmpeg 设置」—— 跳设置页定位 ffmpeg 卡（宿主接线，域间只走 navigate）。 */
  onOpenFfmpegSettings?: () => void
}) {
  const { t } = useTranslation()

  const [tools, setTools] = useState<TgTools | null>(null)
  const [toolsError, setToolsError] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)

  const [preset, setPreset] = useState<TranscodePresetId>('compatible')
  const [params, setParams] = useState<TranscodeParams>({ ...DEFAULT_TRANSCODE_PARAMS })
  /** BUG-756：「高级」折叠区默认收起 —— 参数是手段，不该首屏占版面。 */
  const [advOpen, setAdvOpen] = useState(false)

  const [jobs, setJobs] = useState<TranscodeJob[]>([])
  const [jobsError, setJobsError] = useState<string | null>(null)
  /** BUG-756：并发徽标真源 = GET /queue（读端点只读）。 */
  const [queueCfg, setQueueCfg] = useState<TranscodeQueueConfig | null>(null)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [sources, setSources] = useState<MediaItem[]>([])
  const [sourcesLoading, setSourcesLoading] = useState(false)
  const [selected, setSelected] = useState<number[]>([])
  const [sourceQuery, setSourceQuery] = useState('')
  /** BUG-759：选择器筛选（编码维待 ffprobe 字段落库 —— 随 BUG-758，先做分辨率/体积）。 */
  const [resFilter, setResFilter] = useState<'all' | '1080' | '720'>('all')
  const [sizeFilter, setSizeFilter] = useState<'all' | '500' | '1024'>('all')
  const [starting, setStarting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  /** BUG-851：合集播放（逐段 byte-range，禁 MSE/HLS）。 */
  const [playJobId, setPlayJobId] = useState<number | null>(null)
  // BUG-866/ohc：虚拟索引 `.ohc` 合集播放（零转码直投）。由已选条目即时生成 manifest。
  const [ohcPlayId, setOhcPlayId] = useState<string | null>(null)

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

  /** 队列轮询：面板活着才轮询（卸载即停）；并发徽标同拍刷新（读端点）。 */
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
      try {
        const q = await fetchTranscodeQueue()
        if (!alive) return
        setQueueCfg(q)
      } catch {
        /* 徽标拿不到就不显示，不与队列错误混流 */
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
  // 就绪 = 组件启用 **且** 可执行文件已解析（C1c 实证：disabled 时 resolved 仍非空，
  // 只查 resolved 会让「已停用」漏过门禁 —— 处置框必须出）。
  const ready = Boolean(ffmpeg?.resolved) && ffmpeg?.enabled === true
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

  /** BUG-759：默认体积降序（最该转的大文件排前面）+ 分辨率/体积筛选。 */
  const visibleSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase()
    let out = sources
    if (q) out = out.filter((s) => (s.title || '').toLowerCase().includes(q))
    if (resFilter !== 'all') {
      const min = resFilter === '1080' ? 1080 : 720
      out = out.filter((s) => (s.height ?? 0) >= min)
    }
    if (sizeFilter !== 'all') {
      const minBytes = (sizeFilter === '500' ? 500 : 1024) * 1024 * 1024
      out = out.filter((s) => (s.size ?? 0) >= minBytes)
    }
    return [...out].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
  }, [sources, sourceQuery, resFilter, sizeFilter])

  // BUG-757：预览的输入侧参数与后端 launch 同一规则 —— 覆写 off ⇒ 空；
  // inherit ⇒ 设置页生效配置（`active_hwaccel/active_device` 是 /api/tools 直出的真源，
  // off/停用时本就为 null ⇒ 预览自动无硬解参数，与引擎命令逐字一致）。
  const hwInputPre = useMemo(() => {
    if (params.hwDecode === 'off') return []
    const backend = tools?.ffmpeg.probe.active_hwaccel
    if (!backend) return []
    const device = tools?.ffmpeg.probe.active_device
    return device ? ['-hwaccel', backend, '-hwaccel_device', device] : ['-hwaccel', backend]
  }, [params.hwDecode, tools?.ffmpeg.probe.active_hwaccel, tools?.ffmpeg.probe.active_device])
  const command = previewCommand(ffmpeg?.resolved?.path, params, undefined, undefined, hwInputPre)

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
    <>
      {/*
        BUG-848：页面壳归 `PageTemplate`（唯一留白来源 = PAGE_GUTTER）。
        此前这里是自写的 `h-full overflow-y-auto px-4 py-4` —— 与下载页
        `MainLayout` 统一给的 `p-4` 是两份实现，间距只能靠眼看对齐。
        内滚动仍在（任务流可能很长），但只作用于内容区，不含弹窗。
      */}
      <PageTemplate testId="transcode-panel">
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      {/* ── 标题 ─────────────────────────────────────────────────
          唯一标题在 ContextBar（`TITLE_KEY.transcode`）；这里只留一句说明，
          避免同一视图出现两个「格式转换」大标题（重复标题 = 层级噪音）。 */}
      <p className="text-xs leading-relaxed text-muted" data-testid="transcode-subtitle">
        {t('transcode.subtitle')}
      </p>

      {/* ── ffmpeg 处置框（BUG-760，仅未就绪时存在）────────────────
          TG 同款处置逻辑：直出原因 + 动作按钮（打开设置 / 重新检测），阻断入队。
          就绪态**不渲染任何节点** —— 正常态不制造可见性噪音；DOM 断言
          `transcode-ffmpeg-status` 不存在即本条的验牙锚点。 */}
      {!ready && !checking ? (
        <section
          data-testid="transcode-remediation"
          className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning">
              <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
              {t('transcode.ffmpegMissing')}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {props.onOpenFfmpegSettings ? (
                <Button
                  type="button"
                  size="sm"
                  variant={TONE_VARIANT.subtle}
                  data-testid="transcode-open-settings"
                  onClick={props.onOpenFfmpegSettings}
                  className="gap-1"
                >
                  {t('transcode.openFfmpegSettings')}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant={TONE_VARIANT.subtle}
                className="gap-1"
                data-testid="transcode-recheck"
                disabled={checking}
                onClick={() => void refreshTools()}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', checking && 'animate-spin')} aria-hidden="true" />
                {t('transcode.ffmpegRecheck')}
              </Button>
            </div>
          </div>
          <p
            className="mt-1.5 text-xs leading-relaxed text-warning"
            data-testid="transcode-remediation-reason"
          >
            {toolsError ?? readyReason ?? t('transcode.ffmpegHint')}
          </p>
        </section>
      ) : null}

      {/* ── 主栏（全宽）＝ 转换任务流（BUG-756：核心是转换，不是设置）──── */}
      <section className="mt-3 flex min-w-0 flex-col rounded-lg border border-border-subtle bg-surface p-3" data-testid="transcode-main">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-fg-strong">
            {t('transcode.queue')}
            {jobs.length > 0 ? <span className="ml-1 text-muted">({jobs.length})</span> : null}
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {/* 并发徽标：auto = 探测推测（硬件×hw / 软件×sw），覆写 = 全局限量。 */}
            {queueCfg ? (
              <span
                data-testid="transcode-concurrency"
                data-mode={queueCfg.concurrency}
                className="rounded-md border border-border-subtle bg-surface-2 px-2 py-1 text-xs text-muted"
                title={t('transcode.concurrentHint')}
              >
                {queueCfg.concurrency === 'auto'
                  ? t('transcode.concurrentAuto', { hw: queueCfg.hwLimit, sw: queueCfg.swLimit })
                  : t('transcode.concurrentFixed', { n: queueCfg.concurrency, hw: queueCfg.hwLimit, sw: queueCfg.swLimit })}
              </span>
            ) : null}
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
          <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-danger" data-testid="transcode-error">
            {actionError}
          </p>
        ) : null}
        {jobsError ? (
          <p className="mt-2 text-xs leading-relaxed text-warning">{jobsError}</p>
        ) : null}

        <div className="mt-2 min-h-0 flex-1 space-y-1.5 overflow-y-auto" data-testid="transcode-queue">
          {jobs.length === 0 ? (
            <p className="mt-6 text-center text-xs text-muted" data-testid="transcode-queue-empty">
              {t('transcode.queueEmpty')}
            </p>
          ) : (
            jobs.map((j) => (
              <JobRow
                key={j.id}
                job={j}
                onCancel={onCancel}
                onRemove={onRemove}
                onRetry={onRetry}
                onPlayCollection={setPlayJobId}
              />
            ))
          )}
        </div>
      </section>

      {/* ── 折叠区「参数与预设」（BUG-756：默认只见预设一行）──────────── */}
      <section className="mt-3 rounded-lg border border-border-subtle bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" data-testid="transcode-presets">
            {(['compress', 'compatible', 'quality', 'custom'] as TranscodePresetId[]).map((id) => (
              <Button
                key={id}
                type="button"
                data-testid={`transcode-preset-${id}`}
                data-active={preset === id ? '1' : '0'}
                onClick={() => applyPreset(id)}
                size="xs"
                variant={preset === id ? TONE_VARIANT.primary : TONE_VARIANT.secondary}
              >
                {t(`transcode.preset.${id}`)}
              </Button>
            ))}
          </div>
          <Button
            type="button"
            data-testid="transcode-advanced"
            aria-expanded={advOpen ? 'true' : 'false'}
            onClick={() => setAdvOpen((o) => !o)}
            size="xs"
            variant={TONE_VARIANT.toolbar}
            className="shrink-0 gap-1"
          >
            {t('transcode.advanced')}
            <ChevronDown
              className={cn('h-3.5 w-3.5 transition-transform', advOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </Button>
        </div>

        {advOpen ? (
          <div className="mt-3 border-t border-border-subtle pt-3">
            <div className="grid gap-2.5 sm:grid-cols-2">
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

              {/* BUG-757：解码侧硬解覆写 —— inherit = 设置页 hwaccel 生效配置（播放泵同真源）。 */}
              <Field label={t('transcode.hwDecode')} hint={t('transcode.hwDecodeHint')}>
                <NativeSelect
                  testId="transcode-hw-decode"
                  ariaLabel={t('transcode.hwDecode')}
                  value={params.hwDecode}
                  disabled={!ready}
                  onChange={(v) => editParams({ hwDecode: v as TranscodeParams['hwDecode'] })}
                  options={[
                    { value: 'inherit', label: t('transcode.hwDecodeInherit') },
                    { value: 'off', label: t('transcode.hwDecodeOff') },
                  ]}
                />
              </Field>
            </div>

            {/* 命令透明（3FUI 的招牌）：这不是另一份参数，是同一组值的展开。 */}
            <div className="mt-3">
              <div className="text-xs font-medium text-muted">{t('transcode.command')}</div>
              <pre
                data-testid="transcode-command"
                className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-2 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted"
              >
                {command}
              </pre>
            </div>

            {/* 版本/路径只在这里出现一行灰字（BUG-760：就绪态不占独立状态卡；
                监控与配置真源在设置页 ffmpeg 卡）。 */}
            <p className="mt-2 text-xs leading-relaxed text-muted/70">
              {ready && ffmpeg?.version ? (
                <span data-testid="transcode-ffmpeg-version">ffmpeg v{ffmpeg.version}</span>
              ) : null}
              {ready && ffmpeg?.resolved?.path ? (
                <span
                  className="ml-2 font-mono"
                  title={ffmpeg.resolved.path}
                  data-testid="transcode-ffmpeg-path"
                >
                  {ffmpeg.resolved.path}
                </span>
              ) : null}
            </p>

            {/* 底部说明：输出落点与「源文件不动」是同一条不变量。 */}
            <p className="mt-2 text-xs leading-relaxed text-muted/80">
              {t('transcode.outputHint')}
            </p>
          </div>
        ) : null}
      </section>
        </div>
      </PageTemplate>

      {/* ── 素材选择（只列已落盘视频）──────────────────────────── */}
      {pickerOpen ? (
        <DialogShell
          title={t('transcode.sourceTitle')}
          onClose={() => setPickerOpen(false)}
          testId="transcode-source-dialog"
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          shellClassName="w-[min(640px,92vw)]"
        >
          <div className="flex h-[min(560px,80vh)] w-[min(640px,92vw)] flex-col rounded-lg border border-border bg-surface shadow-xl">
            <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2 pr-12">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-fg-strong">{t('transcode.sourceTitle')}</h3>
                <p className="text-xs text-muted">{t('transcode.sourceHint')}</p>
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
            <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
              <Input
                value={sourceQuery}
                onChange={(e) => setSourceQuery(e.target.value)}
                placeholder={t('transcode.sourceSearch')}
                data-testid="transcode-source-search"
                className="min-w-0 flex-1"
              />
              {/* BUG-759：筛选条（分辨率/体积；编码维待 ffprobe 字段）+ 全选过滤结果 */}
              <NativeSelect
                testId="transcode-source-res-filter"
                ariaLabel={t('transcode.filterResolution')}
                value={resFilter}
                onChange={(v) => setResFilter(v as typeof resFilter)}
                options={[
                  { value: 'all', label: t('transcode.resAll') },
                  { value: '1080', label: '≥ 1080p' },
                  { value: '720', label: '≥ 720p' },
                ]}
                className="w-[124px] shrink-0"
              />
              <NativeSelect
                testId="transcode-source-size-filter"
                ariaLabel={t('transcode.filterSize')}
                value={sizeFilter}
                onChange={(v) => setSizeFilter(v as typeof sizeFilter)}
                options={[
                  { value: 'all', label: t('transcode.sizeAll') },
                  { value: '500', label: '≥ 500 MB' },
                  { value: '1024', label: '≥ 1 GB' },
                ]}
                className="w-[124px] shrink-0"
              />
              <Button
                type="button"
                size="sm"
                variant={TONE_VARIANT.subtle}
                data-testid="transcode-source-select-all"
                disabled={visibleSources.length === 0}
                onClick={() => setSelected(visibleSources.map((s) => s.id))}
                className="shrink-0"
              >
                {t('transcode.selectAll')}
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-1.5">
              {sourcesLoading ? (
                <p className="mt-4 text-center text-xs text-muted">
                  <Loader2 className="mx-auto h-4 w-4 animate-spin" aria-hidden="true" />
                </p>
              ) : visibleSources.length === 0 ? (
                <p className="mt-4 text-center text-xs text-muted">{t('transcode.sourceEmpty')}</p>
              ) : (
                visibleSources.map((s) => {
                  const on = selected.includes(s.id)
                  return (
                    /*
                      这里是「可选中的列表行」，不是动作按钮 —— `Button` 是动作语义
                      （点一下触发一次行为），把它套在多选行上会让「选中」长得像「提交」。
                      BUG-848 的判据是「动作必须走 Button」，行形态归 `TaskRow` / 选择条体系，
                      本行属后者（弹窗内的源选择），故保留裸 button 并在此说明理由。
                    */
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
                      <span className="shrink-0 text-xs text-muted">
                        {[
                          fmtDuration(s.duration ?? undefined),
                          fmtSize(s.size),
                          // BUG-759：源码率 ≈ size/duration（粗估，选择时足以分档）。
                          s.size && s.duration
                            ? `${((s.size * 8) / s.duration / 1e6).toFixed(1)} Mbps`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
            <div className="flex items-center justify-between border-t border-border-subtle px-3 py-2">
              <span className="text-xs text-muted">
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
                <Button
                  type="button"
                  size="sm"
                  variant={TONE_VARIANT.subtle}
                  data-testid="transcode-source-virtual-play"
                  disabled={selected.length === 0 || starting}
                  onClick={() =>
                    void (async () => {
                      try {
                        const { id } = await createOhc('虚拟合集', selected.map((id) => ({ itemId: id })))
                        setOhcPlayId(id)
                      } catch (e) {
                        console.error('[transcode] createOhc failed', e)
                      }
                    })()
                  }
                >
                  虚拟合集播放
                </Button>
              </div>
            </div>
          </div>
        </DialogShell>
      ) : null}

      {/* BUG-851：合集播放（逐段 byte-range，禁 MSE/HLS）。 */}
      <CollectionPlayer
        jobId={playJobId ?? 0}
        open={playJobId !== null}
        onClose={() => setPlayJobId(null)}
      />
      {/* ohc 虚拟索引合集播放（零转码直投，A′ 链路）。与 CollectionPlayer 共存。 */}
      <VirtualOhcPlayer
        ohcId={ohcPlayId ?? ''}
        open={ohcPlayId !== null}
        onClose={() => setOhcPlayId(null)}
      />
    </>
  )
}

function Field(props: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-muted">{props.label}</span>
      {props.children}
      {props.hint ? <span className="mt-0.5 block text-xs text-muted/70">{props.hint}</span> : null}
    </label>
  )
}

function JobRow(props: {
  job: TranscodeJob
  onCancel: (id: number) => void
  onRemove: (id: number) => void
  onRetry: (id: number) => void
  onPlayCollection?: (id: number) => void
}) {
  const { t } = useTranslation()
  const { job, onCancel, onRemove, onRetry, onPlayCollection } = props
  const isCollection = job.kind === 'collection'
  const running = job.status === 'running' || job.status === 'queued'
  const pct = pctOf(job)
  return (
    <div
      data-testid={`transcode-job-${job.id}`}
      data-status={job.status}
      className="rounded-lg border border-border-subtle bg-surface p-2.5"
    >
      <div className="flex items-center gap-1.5">
        {isCollection ? (
          <span className="shrink-0 rounded bg-accent/15 px-1 text-xs text-accent">合集</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-xs text-fg" title={job.sourceTitle}>
          {job.sourceTitle || `#${job.itemId}`}
        </span>
        <Badge
          className="shrink-0"
          data-testid={`transcode-job-status-${job.id}`}
          variant={
            job.status === 'done'
              ? 'success'
              : job.status === 'failed'
                ? 'danger'
                : job.status === 'running'
                  ? 'default'
                  : 'secondary'
          }
        >
          {t(`transcode.status.${job.status}`)}
        </Badge>
        {job.status === 'running' ? (
          <Button
            type="button"
            data-testid={`transcode-job-cancel-${job.id}`}
            size="xs"
            variant={TONE_VARIANT.toolbar}
            onClick={() => onCancel(job.id)}
          >
            {t('common.cancel')}
          </Button>
        ) : null}
        {job.status === 'failed' || job.status === 'canceled' ? (
          <Button
            type="button"
            data-testid={`transcode-job-retry-${job.id}`}
            size="xs"
            variant={TONE_VARIANT.toolbar}
            onClick={() => onRetry(job.id)}
          >
            {t('transcode.retry')}
          </Button>
        ) : null}
        {!running ? (
          <Button
            type="button"
            data-testid={`transcode-job-remove-${job.id}`}
            size="xs"
            variant={TONE_VARIANT.toolbar}
            onClick={() => onRemove(job.id)}
          >
            {t('transcode.remove')}
          </Button>
        ) : null}
        {isCollection && job.status === 'done' ? (
          <Button
            type="button"
            data-testid={`transcode-job-play-collection-${job.id}`}
            size="xs"
            variant={TONE_VARIANT.toolbar}
            onClick={() => onPlayCollection?.(job.id)}
          >
            播放 .ohc
          </Button>
        ) : null}
      </div>
      <Progress className="mt-1" value={pct} animated={running} tone={job.status === 'done' ? 'success' : 'accent'} />
      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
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
      {isCollection ? (
        <div className="mt-0.5 text-xs text-muted">
          {job.itemIds?.length ?? 0} 源合集 · 逐段播放（.ohc）
        </div>
      ) : null}
      {job.status === 'done' && job.newItemId ? (
        <div className="mt-0.5 text-xs text-success">
          {t('transcode.newItem', { id: job.newItemId })}
        </div>
      ) : null}
      {job.error ? (
        <div className="mt-0.5 max-h-16 overflow-y-auto whitespace-pre-wrap break-all text-xs text-danger">
          {job.error}
        </div>
      ) : null}
    </div>
  )
}
