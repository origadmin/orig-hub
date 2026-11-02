/**
 * 格式转换插件 API（orig-tg 9877 `/api/media/transcode/jobs`，BUG-754）。
 *
 * 与播放转码（`/api/media/transcode/failures|repair`，那是代理流的自愈）**不是同一件事**：
 * 这里是把整片转成另一个文件，产物注册为**新条目**，源条目与源字节不动。
 */

import { tgBase } from './tg'

const base = () => tgBase()

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${base()}${path}`
  const method = (init?.method ?? 'GET').toUpperCase()
  let res: Response
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body != null ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    })
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    throw new Error(`转码服务不可达（${reason}）[${method} ${url}]`)
  }
  if (!res.ok) {
    // 状态码打头 + 服务端 error 明细 + 端点（BUG-487：否则界面只剩「Failed to fetch」）。
    let detail = ''
    try {
      const body = (await res.json()) as { error?: string }
      if (body?.error) detail = `: ${body.error}`
    } catch {
      /* 非 JSON 体：只保留状态行 */
    }
    throw new Error(`${res.status} ${res.statusText}${detail} [${method} ${url}]`)
  }
  return (await res.json()) as T
}

/** 视频编码器（与后端白名单逐字对应：`transcode.rs::SOFTWARE_ENCODERS|NVENC_ENCODERS`）。 */
export type TranscodeVideoEncoder = 'libx264' | 'libx265' | 'h264_nvenc' | 'hevc_nvenc'

export const TRANSCODE_VIDEO_ENCODERS: readonly TranscodeVideoEncoder[] = [
  'libx264',
  'libx265',
  'h264_nvenc',
  'hevc_nvenc',
] as const

/** 音频处理：`copy` = 不重编码（最快、无损），`none` = 去掉音轨。 */
export type TranscodeAudioEncoder = 'aac' | 'copy' | 'none'

export type TranscodeContainer = 'mp4' | 'mkv'

/** 允许的缩放高度（后端 `SCALE_HEIGHTS`）；`null` = 保持原分辨率。 */
export const TRANSCODE_SCALE_HEIGHTS: readonly number[] = [1080, 720, 480, 360] as const

/** 软件编码速度档（与后端 `PRESETS` 逐字对应；硬件编码器不使用该字段）。 */
export const TRANSCODE_PRESETS: readonly string[] = [
  'ultrafast',
  'veryfast',
  'fast',
  'medium',
  'slow',
  'veryslow',
] as const

export interface TranscodeParams {
  videoEncoder: TranscodeVideoEncoder
  /** CRF / CQ：0–51，越小越清晰、体积越大。 */
  quality: number
  speedPreset: string
  scaleHeight: number | null
  container: TranscodeContainer
  audioEncoder: TranscodeAudioEncoder
  audioBitrateKbps: number
}

/**
 * 预设（3FUI 式「方案」的用户面收窄版）：用户只选场景，参数由预设给出；
 * 任何手动修改都回落到「自定义」—— **不假装预设还在生效**。
 */
export type TranscodePresetId = 'compress' | 'compatible' | 'quality' | 'custom'

export const DEFAULT_TRANSCODE_PARAMS: TranscodeParams = {
  videoEncoder: 'libx264',
  quality: 23,
  speedPreset: 'medium',
  scaleHeight: null,
  container: 'mp4',
  audioEncoder: 'aac',
  audioBitrateKbps: 128,
}

export const TRANSCODE_PRESETS_PARAMS: Record<
  Exclude<TranscodePresetId, 'custom'>,
  TranscodeParams
> = {
  /** 压缩：CRF 28 + 720p，目标体积最小，适合长期归档。 */
  compress: {
    videoEncoder: 'libx264',
    quality: 28,
    speedPreset: 'slow',
    scaleHeight: 720,
    container: 'mp4',
    audioEncoder: 'aac',
    audioBitrateKbps: 96,
  },
  /** 兼容：CRF 23 + 原分辨率 + faststart，什么都能播。 */
  compatible: { ...DEFAULT_TRANSCODE_PARAMS },
  /** 高画质：CRF 18 + 慢速 + 音轨直通，几乎无损、体积大。 */
  quality: {
    videoEncoder: 'libx264',
    quality: 18,
    speedPreset: 'slow',
    scaleHeight: null,
    container: 'mkv',
    audioEncoder: 'copy',
    audioBitrateKbps: 128,
  },
}

/** 任务状态（后端 `TranscodeJob.status` 的合法枚举）。 */
export type TranscodeJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled'

export interface TranscodeJob {
  id: number
  itemId: number
  sourceTitle: string
  sourcePath: string
  outputPath: string
  params: TranscodeParams
  status: TranscodeJobStatus
  /** 0–1；源时长未知时恒为 0（此时看 `outTimeSec`）。 */
  progress: number
  outTimeSec: number
  durationSec: number | null
  speed: string | null
  outBytes: number | null
  newItemId: number | null
  error: string | null
  createdAt: number
  finishedAt: number | null
  /** 真执行的 argv（空格连接）—— 界面透明展示，不另拼一份。 */
  command: string
}

/** GET /api/media/transcode/jobs */
export async function fetchTranscodeJobs(): Promise<TranscodeJob[]> {
  const d = await request<{ jobs: TranscodeJob[] }>('/api/media/transcode/jobs')
  return d.jobs ?? []
}

/** POST /api/media/transcode/jobs —— 参数非法 / ffmpeg 未就绪时后端 422 + 原因。 */
export async function createTranscodeJob(
  itemId: number,
  params: TranscodeParams,
): Promise<TranscodeJob> {
  const d = await request<{ job: TranscodeJob }>('/api/media/transcode/jobs', {
    method: 'POST',
    body: JSON.stringify({ itemId, params }),
  })
  return d.job
}

/** POST /api/media/transcode/jobs/:id/cancel */
export async function cancelTranscodeJob(id: number): Promise<TranscodeJob> {
  const d = await request<{ job: TranscodeJob }>(`/api/media/transcode/jobs/${id}/cancel`, {
    method: 'POST',
  })
  return d.job
}

/** DELETE /api/media/transcode/jobs/:id —— 运行中拒绝（先取消）。 */
export async function deleteTranscodeJob(id: number): Promise<void> {
  await request<{ deleted: number }>(`/api/media/transcode/jobs/${id}`, { method: 'DELETE' })
}

/** 命令行预览（与后端 `build_args` 同序，仅用于界面展示）。 */
export function previewCommand(
  ffmpegPath: string | null | undefined,
  params: TranscodeParams,
  sourceName = '<源文件>',
  outputName = '<输出>',
): string {
  const a: string[] = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-i', sourceName, '-c:v', params.videoEncoder]
  const hw = params.videoEncoder.endsWith('_nvenc')
  if (hw) {
    a.push('-rc', 'vbr', '-cq', String(params.quality), '-b:v', '0')
  } else {
    a.push('-crf', String(params.quality), '-preset', params.speedPreset)
  }
  a.push('-pix_fmt', 'yuv420p')
  if (params.scaleHeight) a.push('-vf', `scale=-2:${params.scaleHeight}`)
  if (params.audioEncoder === 'none') a.push('-an')
  else if (params.audioEncoder === 'copy') a.push('-c:a', 'copy')
  else a.push('-c:a', 'aac', '-b:a', `${params.audioBitrateKbps}k`)
  if (params.container === 'mp4') a.push('-movflags', '+faststart')
  a.push(outputName)
  return `${ffmpegPath || 'ffmpeg'} ${a.join(' ')}`
}
