/**
 * 按机器播放兼容性自检（BUG-1089 方案 A）。
 *
 * 判据只有一条：真实解码出帧（`readyState >= 2 && videoWidth > 0`）。
 * `canPlayType` 在 BUG-1078 的 12 个 HEVC 样本上全部返回空字符串，却与真实结果相反；
 * 本模块禁止把它当判据。产品运行在真实窗口环境；验收脚本必须 headless:false，
 * 否则 headless 下 videoWidth 恒 0，会复现 BUG-978 的假阴性。
 *
 * 结果是「本机内核能力」旁证，不改写后端 directPlayable，不触发 ffmpeg，不改播放选源。
 */
export const PLAYBACK_COMPAT_STORAGE_KEY = 'orighub_playback_compat_v1'
export const PLAYBACK_COMPAT_REMINDER_KEY = 'orighub_playback_compat_reminder_v1'
export const PLAYBACK_COMPAT_EVENT = 'orighub:playback-compat'
export const PLAYBACK_COMPAT_SAMPLE_TIMEOUT_MS = 1800

export interface PlaybackCompatSample {
  id: string
  url: string
  labelKey: string
}

export const PLAYBACK_COMPAT_SAMPLES: readonly PlaybackCompatSample[] = [
  {
    id: 'h264Mp4',
    url: '/samples/compat/h264.mp4',
    labelKey: 'settings.playbackCompat.sampleH264Mp4',
  },
  {
    id: 'hevcMp4',
    url: '/samples/compat/hevc.mp4',
    labelKey: 'settings.playbackCompat.sampleHevcMp4',
  },
  {
    id: 'av1Mp4',
    url: '/samples/compat/av1.mp4',
    labelKey: 'settings.playbackCompat.sampleAv1Mp4',
  },
  {
    id: 'h264Ts',
    url: '/samples/compat/h264.ts',
    labelKey: 'settings.playbackCompat.sampleH264Ts',
  },
  {
    id: 'hevcMov',
    url: '/samples/compat/hevc.mov',
    labelKey: 'settings.playbackCompat.sampleHevcMov',
  },
]

export type PlaybackCompatVerdict = 'direct' | 'transcode'

export interface PlaybackCompatReport {
  version: number
  checkedAt: number
  results: Record<string, PlaybackCompatVerdict>
}

function validReport(value: unknown): value is PlaybackCompatReport {
  if (!value || typeof value !== 'object') return false
  const r = value as Partial<PlaybackCompatReport>
  if (r.version !== 1 || typeof r.checkedAt !== 'number' || !Number.isFinite(r.checkedAt)) return false
  if (r.checkedAt <= 0 || !r.results || typeof r.results !== 'object') return false
  return PLAYBACK_COMPAT_SAMPLES.every((s) => {
    const v = (r.results as Record<string, unknown>)[s.id]
    return v === 'direct' || v === 'transcode'
  })
}

/** 读取本机结论；脏数据 / 老版本一律当作未检测，绝不猜测。 */
export function readPlaybackCompatReport(): PlaybackCompatReport | null {
  try {
    const raw = localStorage.getItem(PLAYBACK_COMPAT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return validReport(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 写入本机结论并广播；同页的设置页 / 媒体库都能立即读到同一份结果。 */
export function writePlaybackCompatReport(report: PlaybackCompatReport): void {
  try {
    localStorage.setItem(PLAYBACK_COMPAT_STORAGE_KEY, JSON.stringify(report))
  } catch {
    // 隐私模式等场景写不进去：本次会话仍用内存报告，不影响播放
  }
  try {
    window.dispatchEvent(new CustomEvent(PLAYBACK_COMPAT_EVENT))
  } catch {
    // 非浏览器环境不需要事件
  }
}

function probeOne(url: string, timeoutMs: number): Promise<PlaybackCompatVerdict> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    v.muted = true
    v.preload = 'auto'
    v.playsInline = true
    v.setAttribute('playsinline', '')
    let settled = false
    let timer: number | undefined

    const finish = (verdict: PlaybackCompatVerdict) => {
      if (settled) return
      settled = true
      if (timer !== undefined) window.clearTimeout(timer)
      v.removeEventListener('loadeddata', onReady)
      v.removeEventListener('canplay', onReady)
      v.removeEventListener('error', onError)
      v.removeAttribute('src')
      v.load()
      resolve(verdict)
    }
    const onReady = () => {
      if (v.readyState >= 2 && v.videoWidth > 0) finish('direct')
    }
    const onError = () => finish('transcode')

    v.addEventListener('loadeddata', onReady)
    v.addEventListener('canplay', onReady)
    v.addEventListener('error', onError)
    timer = window.setTimeout(() => finish('transcode'), timeoutMs)
    v.src = url
    v.load()
  })
}

/** 并发探测 5 个内置样本；整体预算 = 单样本超时，<2 秒。 */
export async function probePlaybackCompat(
  timeoutMs = PLAYBACK_COMPAT_SAMPLE_TIMEOUT_MS,
): Promise<PlaybackCompatReport> {
  const entries = await Promise.all(
    PLAYBACK_COMPAT_SAMPLES.map(async (s) => [s.id, await probeOne(s.url, timeoutMs)] as const),
  )
  return {
    version: 1,
    checkedAt: Date.now(),
    results: Object.fromEntries(entries),
  }
}

let compatProbeInFlight: Promise<PlaybackCompatReport> | null = null

/**
 * 首次自动检测并持久化（BUG-1372）。
 *
 * 已有报告直接复用，不重复探测；没有报告时并发调用共享同一次探测，成功后写入
 * localStorage 并广播。这样「检测」只需发生一次，后续启动/进入媒体库/设置页
 * 都读同一份本机结论，不再靠提醒让用户手动去设置页点。
 */
export function ensurePlaybackCompatReport(): Promise<PlaybackCompatReport> {
  const existing = readPlaybackCompatReport()
  if (existing) return Promise.resolve(existing)
  if (!compatProbeInFlight) {
    compatProbeInFlight = probePlaybackCompat()
      .then((report) => {
        writePlaybackCompatReport(report)
        return report
      })
      .finally(() => {
        compatProbeInFlight = null
      })
  }
  return compatProbeInFlight
}

export function playbackCompatCounts(report: PlaybackCompatReport | null): {
  direct: number
  transcode: number
  total: number
} {
  const total = PLAYBACK_COMPAT_SAMPLES.length
  if (!report) return { direct: 0, transcode: 0, total }
  const direct = PLAYBACK_COMPAT_SAMPLES.filter((s) => report.results[s.id] === 'direct').length
  return { direct, transcode: total - direct, total }
}
