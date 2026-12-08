import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DialogShell } from '../../components/ui/dialog'
import { SecondaryToolbar } from '../../components/ui/secondary-toolbar'
import {
  Check,
  Film,
  Loader2,
  RefreshCw,
  Settings2,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'

import { useTranslation } from '../../i18n'
import { Button, TONE_VARIANT } from '../../components/ui/button'
import { TAB_ROW_ACTION_CLASS, TabRow } from '../../components/ui/TabRow'
import { NativeSelect } from '../../components/ui/select'
import { Slider } from '../../components/ui/slider'
import { Progress } from '../../components/ui/progress'
import { Badge } from '../../components/ui/badge'
import { PageEmpty, PageTemplate } from '../../shell/PageTemplate'
import { Input } from '../../components/ui/input'
import { TaskError } from '../../components/ui/TaskError'
import { addPollLane, runPollLaneNow } from '../../lib/poller'
import { copyToClipboard } from '../../lib/env'
import { cn } from '../../lib/utils'
import { refreshWithFeedback } from '../../lib/refreshFeedback'
import { fmtDuration, fmtSize } from '../../lib/tgmedia'
import {
  cancelPreviewJob,
  listMediaItems,
  listPreviewJobs,
  type MediaItem,
  type PreviewJob,
} from '../../api/media'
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
 * 格式转换插件（BUG-754；布局 BUG-972；刷新链 BUG-973）。
 *
 * ## 形态出处
 *
 * 用户 2026-11-03 指定参考 **FFmpegFreeUI（3FUI）**：参数面板 + 预设方案 + 批量队列 +
 * 命令透明。BUG-756 裁定后 IA 是「批处理能力」不是「转码实验台」。
 * **BUG-972（2026-11-13 用户裁定）**：改成**媒体详情的主次工具栏布局** ——
 * 内容全部是转码任务，配置收进**单个设置项**（弹窗），页面上不再常驻任何参数控件。
 *
 * 页面结构（顺序即 DOM 顺序）：
 *
 * 1. 主工具栏 `transcode-actions-row`：选择素材（唯一 primary）/ 清空已结束 / 设置
 *    —— 与 `series-actions-row` 同款 `h-7` icon+文字、竖线分组、`border-b`；
 * 2. 次工具栏 `transcode-subbar`：状态分段（全部 / 进行中 / 已结束，带计数，下划线选中）
 *    + 右端并发读数 / 手动刷新；
 * 3. 内容区 `transcode-queue`：只剩任务行，占满剩余高度并内滚动。
 *
 * ## 铁律
 *
 * 1. **ffmpeg 未就绪 = 不许入队**（`transcode.rs` 同一条判据）：未就绪走 TG 同款
 *    **处置框**（直出原因 + 打开设置 + 重新检测）；**就绪态不渲染任何状态卡** ——
 *    正常态不制造可见性噪音（BUG-760）。
 * 2. **参数只在这里编辑，任务里带的是快照**：入队那一刻参数被复制进任务，
 *    之后改面板不影响已入队任务（3FUI 的 snapshot 语义）。
 * 3. **不做「假预设」**：任何手动改动立刻回落「自定义」，不假装预设还生效。
 * 4. **硬解默认继承设置页**（BUG-757）：解码侧 `inherit` = 播放泵同一真源。
 * 5. **刷新只有一个源**（BUG-973）：本页不持有任何 `setInterval`，全部时效性由
 *    `lib/poller.ts` 的全局唯一更新循环承担 —— 一条 lane、一个端点、有活 5s /
 *    空闲 30s 兜底、等值短路、失败退避。`queue` 是配置（前端从不 PATCH），
 *    **不进轮询**：挂载读一次，打开设置时再读一次。
 */

/** 状态分段（次工具栏）。 */
type StatusFilter = 'all' | 'active' | 'finished'

const isLive = (j: TranscodeJob) => j.status === 'queued' || j.status === 'running'
const isFinished = (j: TranscodeJob) => !isLive(j)

function pctOf(job: TranscodeJob): number {
  if (job.status === 'done') return 100
  return Math.max(0, Math.min(100, job.progress * 100))
}

/**
 * 任务快照签名 —— 等值短路用（§D1 三律之一）。
 *
 * 只包含**界面真的会变**的字段：同一签名 ⇒ 这一拍没有任何可见变化 ⇒ 不 `setState`，
 * 整面板不重渲染。缺了它，5s 一拍的新数组引用会把每次轮询变成一次全树 diff。
 */
function jobsSignature(js: TranscodeJob[]): string {
  return js
    .map(
      (j) =>
        `${j.id}:${j.status}:${j.progress.toFixed(3)}:${j.outTimeSec}:${j.speed ?? ''}:${
          j.etaSec ?? ''
        }:${j.outBytes ?? ''}:${j.error ?? ''}:${j.newItemId ?? ''}`,
    )
    .join('|')
}

/** BUG-1302 M5：媒体图片任务签名，与转码任务共用同一条轮询 lane。 */
function previewJobsSignature(js: PreviewJob[]): string {
  return js
    .map(
      (j) =>
        `${j.id}:${j.status}:${j.completed}/${j.total}:${j.currentItem ?? ''}:${j.cancelRequested ? 1 : 0}:${j.reason ?? ''}`,
    )
    .join('|')
}

const previewLive = (j: PreviewJob) => j.status === 'queued' || j.status === 'running'

/** 转码错误的**有界人类摘要**（BUG-971：原始技术串不得直出，只进复制报告）。 */
function transcodeErrorSummary(raw: string, t: (k: string, o?: Record<string, string | number>) => string): string {
  const lines = raw.split('\n').filter((l) => l.trim() !== '')
  if (lines.length > 1) return t('transcode.enqueuePartial', { n: lines.length })
  if (/不可达|Failed to fetch|ECONN|ETIMEDOUT|timeout/i.test(raw)) return t('transcode.engineUnreachable')
  if (/\b4\d\d\b/.test(raw)) return t('transcode.requestRejected')
  return t('transcode.actionFailed')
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
  /** BUG-972：全部配置收进这一个入口 —— 页面上不再常驻参数控件。 */
  const [settingsOpen, setSettingsOpen] = useState(false)

  const [jobs, setJobs] = useState<TranscodeJob[]>([])
  const [jobsError, setJobsError] = useState<string | null>(null)
  /** BUG-1302 M5：媒体图片生成任务（与转码任务共用同一轮询 lane）。 */
  const [previewJobs, setPreviewJobs] = useState<PreviewJob[]>([])
  /** 次工具栏状态分段（默认全部 —— 一进来先看全局，再收窄）。 */
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  /** 并发徽标真源 = GET /queue（读端点只读；**不轮询**，见文件头铁律 5）。 */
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
  /** gate 判据的数据源：jobs state 的镜像（避免把 state 塞进 lane 闭包）。 */
  const jobsRef = useRef<TranscodeJob[]>([])
  /** 上一条已落地的快照签名（等值短路）。 */
  const jobsSigRef = useRef('')
  const previewJobsRef = useRef<PreviewJob[]>([])
  const previewSigRef = useRef('')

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

  /** 并发读数：配置面数据，只在挂载与打开设置时读（不进更新循环）。 */
  const refreshQueueCfg = useCallback(async () => {
    try {
      const q = await fetchTranscodeQueue()
      if (aliveRef.current) setQueueCfg(q)
    } catch {
      /* 徽标拿不到就不显示，不与任务错误混流 */
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    void refreshTools()
    void refreshQueueCfg()
    return () => {
      aliveRef.current = false
    }
  }, [refreshTools, refreshQueueCfg])

  /**
   * **本页唯一的刷新链**（BUG-973 + BUG-1302 M5）：注册一条 lane 到全局更新循环。
   *
   * - 一条 lane、一次 tick 同时拉转码任务与媒体图片任务 —— **不新建第二条轮询源**；
   * - 5s 一拍（`MIN_INTERVAL_MS` 硬下限），两类任务都终态后降到 30s 兜底；
   * - 签名等值短路 ⇒ 没有可见变化就不重渲染；
   * - 抛错交给 poller 退避（×2 → 60s）。
   */
  useEffect(() => {
    const apply = (d: TranscodeJob[]) => {
      const sig = jobsSignature(d)
      if (sig === jobsSigRef.current) return
      jobsSigRef.current = sig
      jobsRef.current = d
      setJobs(d)
    }
    const applyPreview = (d: PreviewJob[]) => {
      const sig = previewJobsSignature(d)
      if (sig === previewSigRef.current) return
      previewSigRef.current = sig
      previewJobsRef.current = d
      setPreviewJobs(d)
    }
    const un = addPollLane({
      key: 'transcode-jobs',
      /*
       * 分档而不是两条 lane：有任务在跑 5s（§D1 上限频率），全部终态 30s 兜底。
       * 兜底存在的唯一理由：**外部入队**（另一窗口 / 脚本 / 引擎重启后的恢复）
       * 没有 SSE 事件可发（`SseEvent` 只有下载与 activity 两类），不兜底就永远看不见。
       */
      intervalMs: () =>
        jobsRef.current.some(isLive) || previewJobsRef.current.some(previewLive) ? 5000 : 30000,
      tick: async () => {
        try {
          const [d, pd] = await Promise.all([fetchTranscodeJobs(), listPreviewJobs()])
          if (!aliveRef.current) return
          apply(d)
          applyPreview(pd)
          setJobsError(null)
        } catch (e) {
          if (!aliveRef.current) return
          setJobsError(e instanceof Error ? e.message : String(e))
          throw e // 让全局循环做退避
        }
      },
    })
    // 挂载即对齐一次（离散事件，不经过 gate）：没有它，空任务流的页面永远等不到第一拍。
    void runPollLaneNow('transcode-jobs')
    return un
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
    // 离散事件（入队完成）⇒ 立刻对账一次，不等下一拍。
    await runPollLaneNow('transcode-jobs')
  }

  const onCancel = async (id: number) => {
    try {
      await cancelTranscodeJob(id)
      await runPollLaneNow('transcode-jobs')
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  /** BUG-1302 M5：取消只停止后续条目，已落盘产物保留。 */
  const onCancelPreview = async (id: string) => {
    try {
      await cancelPreviewJob(id)
      await runPollLaneNow('transcode-jobs')
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }

  const onRemove = async (id: number) => {
    try {
      await deleteTranscodeJob(id)
      setJobs((js) => {
        const next = js.filter((j) => j.id !== id)
        jobsRef.current = next
        jobsSigRef.current = jobsSignature(next)
        return next
      })
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  /** BUG-759/P0：失败/取消任务重试（重新入队，调度器接手）。 */
  const onRetry = async (id: number) => {
    try {
      await retryTranscodeJob(id)
      await runPollLaneNow('transcode-jobs')
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }
  /** BUG-759/P0：清空全部已结束任务。 */
  const onClearFinished = async () => {
    try {
      await clearFinishedTranscodeJobs()
      setJobs((js) => {
        const next = js.filter(isLive)
        jobsRef.current = next
        jobsSigRef.current = jobsSignature(next)
        return next
      })
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    }
  }

  const counts = useMemo(
    () => ({
      all: jobs.length,
      active: jobs.filter(isLive).length,
      finished: jobs.filter(isFinished).length,
    }),
    [jobs],
  )

  const visibleJobs = useMemo(() => {
    if (statusFilter === 'active') return jobs.filter(isLive)
    if (statusFilter === 'finished') return jobs.filter(isFinished)
    return jobs
  }, [jobs, statusFilter])

  const hasFinished = counts.finished > 0

  /** 手动刷新（页面级唯一刷新入口）：拉任务 + 重读配置，不新建任何定时器。 */
  const onManualRefresh = useCallback(async () => {
    await Promise.allSettled([runPollLaneNow('transcode-jobs'), refreshQueueCfg()])
  }, [refreshQueueCfg])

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
  // inherit ⇒ 设置页生效配置，与引擎命令逐字一致。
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
      // 只在 ffmpeg 实际支持的编码器里出现 —— 避免列出本地 ffmpeg 没有的编码器。
      if (available.size > 0 && !available.has(v)) return false
      return true
    }).map((v) => ({
      value: v,
      label: TRANSCODE_ENCODER_LABELS[v] ?? v,
    }))
  }, [ffmpeg?.probe.hw_encoders, ffmpeg?.probe.encoders, params.videoEncoder])
  const hasHwEncoder = (ffmpeg?.probe.hw_encoders ?? []).some((e) => e.includes('nvenc'))

  const statusTabs: { id: StatusFilter; label: string; n: number }[] = [
    { id: 'all', label: t('transcode.filterAll'), n: counts.all },
    { id: 'active', label: t('transcode.filterActive'), n: counts.active },
    { id: 'finished', label: t('transcode.filterFinished'), n: counts.finished },
  ]

  return (
    <>
      <PageTemplate testId="transcode-panel" gutter={false}>
        {/*
          主工具栏 = 媒体详情同款动作行（`series-actions-row`）：
          `h-7` icon+文字、竖线分组、`border-b`。页面动作只在这里出现一次。
        */}
        {/* BUG-1010：垂直内边距必须是 `py-1`（4/4 对称，行高 37px），与参考
            `series-actions-row` 逐 px 一致。旧值 `pt-2 pb-1`（8/4）让 28px 按钮
            在行内偏上 2px，且行高 41px 与参考 37px 对不上 —— 用户「上下位置和
            参考不一样，px 级别错误」即此。 */}
        <SecondaryToolbar
          testId="transcode-actions-row"
          className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle/40 px-3 py-1"
        >
          <Button
            type="button"
            size="xs"
            variant={TONE_VARIANT.primary}
            data-testid="transcode-pick-source"
            disabled={!ready || starting}
            onClick={() => void openPicker()}
            className="h-7 shrink-0 gap-1 px-2"
          >
            <Film className="h-4 w-4" aria-hidden="true" />
            {t('transcode.pickSource')}
          </Button>
          <span className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle/50" aria-hidden="true" />
          <Button
            type="button"
            size="xs"
            variant={TONE_VARIANT.subtle}
            data-testid="transcode-clear-finished"
            disabled={!hasFinished}
            onClick={() => void onClearFinished()}
            className="h-7 shrink-0 gap-1 px-2"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {t('transcode.clearFinished')}
          </Button>
          {/* BUG-993：并发读数原在 Tab 行内（实心徽标 + 约 20px 高），违反 tabs.md
              T7（行内元素数 ≤ Tab 数 + 1）与 T8（动作不得有底色）。Tab 行只承载
              「视图切换 + 本视图主操作」，读数归主工具栏（按钮标准允许底色）。 */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {queueCfg ? (
              <span
                data-testid="transcode-concurrency"
                data-mode={queueCfg.concurrency}
                className="rounded-md bg-surface-2 px-2 py-0.5 text-xs text-muted"
                title={t('transcode.concurrentHint')}
              >
                {queueCfg.concurrency === 'auto'
                  ? t('transcode.concurrentAuto', { hw: queueCfg.hwLimit, sw: queueCfg.swLimit })
                  : t('transcode.concurrentFixed', {
                      n: queueCfg.concurrency,
                      hw: queueCfg.hwLimit,
                      sw: queueCfg.swLimit,
                    })}
              </span>
            ) : null}
            {/* 「其余收起到单个设置项」= 这一颗。页面上不再有预设/参数/命令预览常驻。 */}
            <Button
              type="button"
              size="xs"
              variant={TONE_VARIANT.subtle}
              data-testid="transcode-settings-open"
              onClick={() => {
                setSettingsOpen(true)
                void refreshQueueCfg()
              }}
              aria-haspopup="dialog"
              className="h-7 shrink-0 gap-1 px-2"
              title={t('transcode.settingsHint')}
            >
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              {t('transcode.settings')}
            </Button>
          </div>
        </SecondaryToolbar>

        {/* ── ffmpeg 处置框（BUG-760，仅未就绪时存在）──────────────
            TG 同款处置逻辑：直出原因 + 动作按钮（打开设置 / 重新检测），阻断入队。
            就绪态**不渲染任何节点** —— 正常态不制造可见性噪音；DOM 断言
            `transcode-ffmpeg-status` 不存在即本条的验牙锚点。 */}
        {!ready && !checking ? (
          <section
            data-testid="transcode-remediation"
            className="shrink-0 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5"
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
                  title={checking ? t('common.refreshing') : t('transcode.ffmpegRecheck')}
                  onClick={() => void refreshWithFeedback(t('transcode.ffmpegRecheck'), () => void refreshTools())}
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

        {/* ── 次工具栏：状态分段（BUG-1010 → 统一走 `ui/TabRow` 原语）──────────
            px 模型只在 `ui/TabRow.tsx` 定义一次：行 32px、Tab 盒 32px、2px 下划线
            **覆盖**1px 分隔线（单线，不再是「2px 绿 + 1px 灰」双层）、12px/18px。
            媒体详情 `series-view-tabs` 与本行共用同一原语 ⇒ 两页不可能再漂移。 */}
        <TabRow
          testId="transcode-subbar"
          ariaLabel={t('transcode.queue')}
          className="px-3"
          items={statusTabs.map((tab) => ({
            id: tab.id,
            testId: `transcode-filter-${tab.id}`,
            active: statusFilter === tab.id,
            onSelect: () => setStatusFilter(tab.id),
            label: (
              <>
                {tab.label}
                {tab.n > 0 ? <span className="ml-1 text-muted">{tab.n}</span> : null}
              </>
            ),
          }))}
          action={
            /* BUG-993 / tabs.md T6+T8：行内动作与 Tab 同款 —— 原生 <button>、
               无底色、12px、hover 只改文字色（不用 `Button` 组件）。 */
            <button
              type="button"
              data-testid="transcode-refresh"
              onClick={() => void refreshWithFeedback(t('transcode.refresh'), () => void onManualRefresh())}
              aria-label={t('transcode.refresh')}
              title={t('transcode.refresh')}
              className={TAB_ROW_ACTION_CLASS}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          }
        />

        {/* 错误：摘要 + 复制报告（BUG-971 —— 原始技术串不进布局流）。 */}
        {actionError ? (
          <div className="shrink-0 px-3" data-testid="transcode-error">
            <TaskError
              variant="inline"
              error={actionError}
              summary={transcodeErrorSummary(actionError, t)}
            />
          </div>
        ) : null}
        {jobsError ? (
          <div className="shrink-0 px-3">
            <TaskError variant="inline" tone="warn" error={jobsError} summary={t('transcode.refreshFailed')} />
          </div>
        ) : null}

        {/* ── 内容区：全部是转码任务（占满剩余高度 + 内滚动）────────────── */}
        <div
          data-testid="transcode-queue"
          className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-3"
        >
          {visibleJobs.length === 0 ? (
            <PageEmpty
              testId="transcode-queue-empty"
              title={jobs.length === 0 ? t('transcode.queueEmpty') : t('transcode.filterEmpty')}
              hint={jobs.length === 0 ? t('transcode.queueEmptyHint') : undefined}
              icon={<Film className="h-6 w-6 text-muted" aria-hidden="true" />}
            />
          ) : (
            visibleJobs.map((j) => (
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

        {/* BUG-1302 M5：媒体图片生成任务。逐条明细在这里，底栏不常驻 ffmpeg 进程字。 */}
        <div
          className="shrink-0 border-t border-border-subtle px-3 py-2"
          data-testid="preview-jobs-section"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-fg-strong">{t('transcode.mediaImageJobs')}</p>
            <span className="text-[10px] tabular-nums text-muted" data-testid="preview-jobs-count">
              {previewJobs.length}
            </span>
          </div>
          {previewJobs.length === 0 ? (
            <p className="mt-1 text-[10px] text-muted" data-testid="preview-jobs-empty">
              {t('transcode.mediaImageEmpty')}
            </p>
          ) : (
            <div className="mt-1 flex max-h-24 flex-col gap-1 overflow-y-auto">
              {[...previewJobs].reverse().map((j) => (
                <div
                  key={j.id}
                  className="flex items-center gap-2 rounded border border-border-subtle bg-surface-2/40 px-2 py-1"
                  data-testid={`preview-job-${j.id}`}
                  data-status={j.status}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[10px] text-fg-strong">
                      {j.status} ·{' '}
                      {t('transcode.mediaImageProgress', {
                        done: j.completed,
                        total: j.total,
                        current: j.currentItem ?? '—',
                      })}
                    </p>
                    {j.reason ? (
                      <p className="truncate text-[10px] text-warning" data-testid={`preview-job-reason-${j.id}`}>
                        {t('transcode.mediaImageReason', { reason: j.reason })}
                      </p>
                    ) : null}
                  </div>
                  {previewLive(j) ? (
                    <button
                      type="button"
                      className="shrink-0 text-[10px] text-muted hover:text-fg-strong"
                      onClick={() => void onCancelPreview(j.id)}
                      data-testid={`preview-job-cancel-${j.id}`}
                    >
                      {t('transcode.mediaImageCancel')}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </PageTemplate>

      {/* ── 单个设置项：全部配置（预设 / 参数 / 命令透明 / ffmpeg 信息）────── */}
      {settingsOpen ? (
        <DialogShell
          title={t('transcode.settingsTitle')}
          onClose={() => setSettingsOpen(false)}
          testId="transcode-settings-dialog"
          panelTestId="transcode-settings-panel"
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          shellClassName="w-[min(720px,94vw)]"
        >
          <div className="flex max-h-[min(640px,86vh)] w-[min(720px,94vw)] flex-col rounded-lg border border-border bg-surface shadow-xl">
            <div className="flex min-w-0 items-center justify-between border-b border-border-subtle px-3 py-2 pr-12">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-fg-strong">{t('transcode.settingsTitle')}</h3>
                <p className="text-xs text-muted">{t('transcode.settingsHint')}</p>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              {/* 预设一行（chips） */}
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

              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                <Field
                  label={t('transcode.videoEncoder')}
                  hint={hasHwEncoder ? undefined : t('transcode.hwUnavailable')}
                >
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

              <p className="mt-2 text-xs leading-relaxed text-muted/80">{t('transcode.outputHint')}</p>
            </div>

            <div className="flex items-center justify-end border-t border-border-subtle px-3 py-2">
              <Button
                type="button"
                size="sm"
                variant={TONE_VARIANT.subtle}
                data-testid="transcode-settings-close"
                onClick={() => setSettingsOpen(false)}
              >
                {t('common.close')}
              </Button>
            </div>
          </div>
        </DialogShell>
      ) : null}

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
  // BUG-975：错误报告按钮的「已复制」反馈（图标切换，不新增文字节点）。
  const [copied, setCopied] = useState(false)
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
      {/* 5s 轮询 ⇒ smoothMs 同周期：进度条看起来连续推进，不靠缩短间隔换流畅（§D1）。 */}
      <Progress
        className="mt-1"
        value={pct}
        animated={running}
        smoothMs={5000}
        tone={job.status === 'done' ? 'success' : 'accent'}
      />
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
      {/*
        BUG-975：行内不陈述错误内容 —— 摘要同样不行（用户裁定「5 行变成了常规，
        把部分问题改成全部出问题」）。失败/取消行只给一枚复制报告图标，
        错误原文只进剪贴板，不占布局。
      */}
      {job.error && (job.status === 'failed' || job.status === 'canceled') ? (
        <div className="mt-1 flex justify-end">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-7 w-7 p-0 text-muted hover:text-fg-mid"
            title={t('download.ingest.copyErrorReport')}
            aria-label={t('download.ingest.copyErrorReport')}
            data-testid={`transcode-job-error-report-${job.id}`}
            onClick={async () => {
              if (!(await copyToClipboard(job.error ?? ''))) return
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1600)
            }}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
