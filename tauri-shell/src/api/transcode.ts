/**
 * 格式转换插件 API（orig-daemon `/api/media/transcode/jobs`，BUG-754 / BUG-805）。
 *
 * 与播放转码（`/api/media/transcode/failures|repair`，那是代理流的自愈）**不是同一件事**：
 * 这里是把整片转成另一个文件，产物注册为**新条目**，源条目与源字节不动。
 */

import { daemonBase } from './daemon'

const base = () => daemonBase()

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
export type TranscodeVideoEncoder =
  | 'libx264'
  | 'libx265'
  | 'libaom-av1'
  | 'svt-av1'
  | 'h264_nvenc'
  | 'hevc_nvenc'
  | 'av1_nvenc'

export const TRANSCODE_VIDEO_ENCODERS: readonly TranscodeVideoEncoder[] = [
  'libx264',
  'libx265',
  'libaom-av1',
  'svt-av1',
  'h264_nvenc',
  'hevc_nvenc',
  'av1_nvenc',
] as const

/** 界面展示名（编码器是技术名，给用户一句能懂的标注）。 */
export const TRANSCODE_ENCODER_LABELS: Record<TranscodeVideoEncoder, string> = {
  'libx264': 'H.264 (libx264)',
  'libx265': 'H.265 / HEVC (libx265)',
  'libaom-av1': 'AV1 (libaom)',
  'svt-av1': 'AV1 (SVT)',
  'h264_nvenc': 'H.264 (NVENC 硬件)',
  'hevc_nvenc': 'H.265 (NVENC 硬件)',
  'av1_nvenc': 'AV1 (NVENC 硬件)',
}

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
  /**
   * BUG-757：解码侧硬解覆写。`inherit`（默认）= 继承设置页 `ffmpeg.hwaccel`
   * 生效配置（与播放泵同一真源）；`off` = 本批强制纯软解。
   * 编码侧不受它影响 —— NVENC 编码器是面板显式选择，不是设置页 hwencode 开关。
   */
  hwDecode: 'inherit' | 'off'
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
  hwDecode: 'inherit',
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
    hwDecode: 'inherit',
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
    hwDecode: 'inherit',
  },
}

/** 任务状态（后端 `TranscodeJob.status` 的合法枚举）。 */
export type TranscodeJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled'

/**
 * BUG-820：播放侧活动 ffmpeg（`GET /api/media/transcode/active`，实时进程注册表）。
 * 与上面的 TranscodeJob（格式转换插件队列，落库持久）不同源。
 */
export interface ActiveTranscodeJob {
  pid: number
  item_id: number
  /** true = persist 烤制（落盘代理，断连续写）；false = live-only（锚点/实时流，断连即杀） */
  persist: boolean
  anchor_secs: number | null
  speed_hundredths: number | null
  threads: number
  started_at: number
}

/** BUG-820：读播放侧活动 ffmpeg 快照（只读）。 */
export async function fetchActiveTranscodes(): Promise<{ jobs: ActiveTranscodeJob[]; count: number }> {
  return request<{ jobs: ActiveTranscodeJob[]; count: number }>('/api/media/transcode/active')
}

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
  /** BUG-759/P0：预计剩余秒数（后端按 speed 推导；queued/终态不给）。 */
  etaSec?: number | null
  /** 作业种类：`transcode`（默认单条转码）/`collection`（多源打包 `.ohc`，BUG-851）。 */
  kind?: string
  /** 合集源条目 id 列表（模式 B）；单条转码为空。 */
  itemIds?: number[]
  /** 切片参数（模式 B）；单条转码取默认。 */
  slice?: SliceParams
  /** 可选模式 A 压缩参数（打包前先压缩）；None = 直接切片零转码。 */
  compress?: TranscodeParams | null
}

/** 合集作业（模式 B 多源打包 `.ohc`，BUG-851）：`TranscodeJob` 的 `kind === 'collection'` 形态。 */
export interface CollectionJob extends TranscodeJob {
  kind: 'collection'
  itemIds: number[]
  slice: SliceParams
  compress: TranscodeParams | null
}

/** 合集单段元信息（`GET /api/media/collection/:id/meta` 的 `segments[]` 元素）。 */
export interface CollectionSegment {
  /** 段在 `.ohc` 容器内的字节偏移（作为 `serve_local_subrange` 的 base）。 */
  offset: number
  /** 段字节长度（自包含 mp4 的精确大小）。 */
  length: number
  /** 段时长（毫秒）。 */
  durationMs: number
  videoCodec: string
  audioCodec: string
  width: number
  height: number
  title: string
}

/** 合集元信息（`GET /api/media/collection/:id/meta`）。 */
export interface CollectionMeta {
  jobId: number
  newItemId: number | null
  path: string
  version: number
  flags: number
  segments: CollectionSegment[]
}

/** POST /api/media/transcode/collection —— 多源打包为单文件 `.ohc`（BUG-851）。 */
export async function createCollectionJob(
  itemIds: number[],
  slice?: SliceParams,
  compress?: TranscodeParams | null,
): Promise<CollectionJob> {
  const body: Record<string, unknown> = { itemIds }
  if (slice) body.slice = slice
  if (compress !== undefined) body.compress = compress
  const d = await request<{ job: CollectionJob }>('/api/media/transcode/collection', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return d.job
}

/** GET /api/media/collection/:id/meta —— 读取 `.ohc` 段索引（播放前必取）。 */
export async function fetchCollectionMeta(id: number): Promise<CollectionMeta> {
  return request<CollectionMeta>(`/api/media/collection/${id}/meta`)
}

// ===== `.ohc` 虚拟索引（schema=2，零字节复制）：A′ 直出播放链路 =====
// 与 OHC1 二进制容器端点（`/api/media/collection/:id/...`）共存、互不替换。
// 详见 docs/standards/ohc-format.md。

/** 虚拟索引 `.ohc` 单集条目（`GET /ohc/meta`）。 */
export interface OhcItem {
  id: string
  /** schema=3 不返回标题；仅有 schema=2 兼容读才有此字段。 */
  title?: string
  season?: number | null
  episode?: number | null
  episodePart?: number
  /** schema=3 不返回外部路径；仅有 schema=2 兼容读才有此字段。 */
  file?: string
  /** 该集在容器内的起始字节（serve_local_subrange 的 base）。 */
  base: number
  /** 该集可播字节长度（serve_local_subrange 的 total）。 */
  total: number
  seekable: boolean
  codec?: unknown | null
  playable?: boolean | null
  audioRisk?: number
  durationMs?: number
  segments?: unknown[]
  note?: string | null
}

/** `.ohc` 元信息（`GET /ohc/meta`）：schema=3 无 title/createdAt，UI 用季/集回查资料库。 */
export interface OhcManifest {
  id: string
  schema: number
  title?: string
  createdAt?: string
  items: OhcItem[]
}

/** 创建虚拟索引的输入项。 */
export interface OhcItemInput {
  itemId: number
  season?: number
  episode?: number
  /** 可选：该集在 file 内的起始字节（默认 0）。 */
  base?: number
  /** 可选：该集可播字节长度（默认 = 文件剩余字节）。 */
  total?: number
}

/** POST /api/media/ohc —— 由已有 media_item 生成虚拟索引 `.ohc`（零字节复制）。 */
export async function createOhc(
  title: string,
  items: OhcItemInput[],
): Promise<{ id: string; path: string }> {
  const d = await request<{ id: string; path: string }>('/api/media/ohc', {
    method: 'POST',
    body: JSON.stringify({ title, items }),
  })
  return d
}

/** GET /ohc/meta?id=<id> —— 读取虚拟索引 `.ohc`。 */
export async function fetchOhcMeta(id: string): Promise<OhcManifest> {
  return request<OhcManifest>(`/ohc/meta?id=${encodeURIComponent(id)}`)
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

/** POST /api/media/transcode/jobs/:id/retry —— 失败/取消任务重新入队（BUG-759/P0）。 */
export async function retryTranscodeJob(id: number): Promise<TranscodeJob> {
  const d = await request<{ job: TranscodeJob }>(`/api/media/transcode/jobs/${id}/retry`, {
    method: 'POST',
  })
  return d.job
}

/** POST /api/media/transcode/jobs/clear-finished —— 清空全部已结束任务（BUG-759/P0）。 */
export async function clearFinishedTranscodeJobs(): Promise<number> {
  const d = await request<{ deleted: number }>('/api/media/transcode/jobs/clear-finished', {
    method: 'POST',
  })
  return d.deleted ?? 0
}

/** 队列并发配置（GET /api/media/transcode/queue，BUG-756 徽标真源）。 */
export interface TranscodeQueueConfig {
  /** `auto` 或 `1..=4`（设置原值）。 */
  concurrency: string
  /** 硬件（NVENC 系）并发上限（auto 时由探测推测）。 */
  hwLimit: number
  /** 软件并发上限。 */
  swLimit: number
}

/** GET /api/media/transcode/queue —— 读端点只读。 */
export async function fetchTranscodeQueue(): Promise<TranscodeQueueConfig> {
  return request<TranscodeQueueConfig>('/api/media/transcode/queue')
}

/** AV1 软件编码器的「速度档」参数（与后端 `software_speed_args` 同源）。 */
function av1CpuUsed(speed: string): number {
  switch (speed) {
    case 'ultrafast': return 8
    case 'superfast': return 7
    case 'veryfast': return 6
    case 'faster': return 5
    case 'fast': return 4
    case 'medium': return 3
    case 'slow': return 2
    case 'slower': return 1
    case 'veryslow': return 0
    default: return 3
  }
}
function svtPreset(speed: string): number {
  switch (speed) {
    case 'ultrafast': return 13
    case 'superfast': return 12
    case 'veryfast': return 11
    case 'faster': return 10
    case 'fast': return 9
    case 'medium': return 8
    case 'slow': return 6
    case 'slower': return 4
    case 'veryslow': return 2
    default: return 8
  }
}

/** 命令行预览（与后端 `build_args` 同序，仅用于界面展示）。
 *
 * `hwInputPre` = 解码侧输入参数（`-hwaccel …`，BUG-757），调用方按
 * 「覆写 off ⇒ 空；inherit ⇒ 设置页 active_hwaccel」解析后传入，
 * 与后端 `build_args(input_pre)` 同一放置位置（`-i` 之前）。
 */
export function previewCommand(
  ffmpegPath: string | null | undefined,
  params: TranscodeParams,
  sourceName = '<源文件>',
  outputName = '<输出>',
  hwInputPre: string[] = [],
): string {
  const head: string[] = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats']
  head.push(...hwInputPre)
  const a: string[] = [...head, '-i', sourceName, '-c:v', params.videoEncoder]
  const hw = params.videoEncoder.endsWith('_nvenc')
  if (hw) {
    a.push('-rc', 'vbr', '-cq', String(params.quality), '-b:v', '0')
  } else {
    a.push('-crf', String(params.quality))
    if (params.videoEncoder === 'libaom-av1') {
      a.push('-cpu-used', String(av1CpuUsed(params.speedPreset)), '-row-mt', '1')
    } else if (params.videoEncoder === 'svt-av1') {
      a.push('-preset', String(svtPreset(params.speedPreset)))
    } else {
      a.push('-preset', params.speedPreset)
    }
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

// ─────────────────────────────────────────────────────────────────────────────
// 切片参数（模式 B 流畅度轴，零转码）—— 用户 2026-11-08 裁定：切片参数 = ffmpeg
// 可配置对象/格式参数，与模式 A `TranscodeParams` 同款约定（中文说明 → 映射 FFmpeg）。
// 切片走 `ffmpeg -c copy -f segment`：不重新编码，仅按关键帧切分为多段自包含 mp4；
// 每段独立可解、开销 ≈0（BUG-850 基线 E）。多段可进一步打包为单文件合集（`.ohc`，BUG-851）。
// ─────────────────────────────────────────────────────────────────────────────

export interface SliceParams {
  /** 目标段长上限（秒）。实际切点在源关键帧处，段长 ≤ 此值且关键帧对齐。映射 `-segment_time`。 */
  segmentTime: number
  /** 每段是否重置时间戳（默认 true）。映射 `-reset_timestamps 1|0`。 */
  resetTimestamps: boolean
  /** 段容器格式（默认 mp4）。映射 `-segment_format`。 */
  format: 'mp4' | 'mkv' | 'mov'
  /** 每段 moov 前置（默认 true），段内可边下边播/随机 seek。映射 `-movflags +faststart`。 */
  faststart: boolean
}

export const DEFAULT_SLICE_PARAMS: SliceParams = {
  segmentTime: 10,
  resetTimestamps: true,
  format: 'mp4',
  faststart: true,
}

/** 切片预设（与 `TRANSCODE_PRESETS_PARAMS` 同款约定）：用户选场景，参数由预设给出。 */
export interface SlicePreset {
  id: 'keyframe' | 'fine' | 'coarse' | 'custom'
  /** 中文说明。 */
  label: string
  params: SliceParams
}

export const SLICE_PRESETS: Record<Exclude<SlicePreset['id'], 'custom'>, SlicePreset> = {
  keyframe: { id: 'keyframe', label: '关键帧对齐（默认）：零转码，段长 ≤10s', params: { ...DEFAULT_SLICE_PARAMS } },
  fine: { id: 'fine', label: '细切：≤5s 段，seek 更细', params: { ...DEFAULT_SLICE_PARAMS, segmentTime: 5 } },
  coarse: { id: 'coarse', label: '粗切：≤30s 段，段数更少', params: { ...DEFAULT_SLICE_PARAMS, segmentTime: 30 } },
}

/** 切片命令行预览（与后端 `build_slice_args` 同序，仅界面展示）。 */
export function previewSliceCommand(
  ffmpegPath: string | null | undefined,
  params: SliceParams,
  sourceName = '<源文件>',
  outPattern = '<段_%03d.mp4>',
): string {
  const head = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats']
  const a: string[] = [...head, '-i', sourceName, '-map', '0', '-c', 'copy', '-f', 'segment']
  a.push('-segment_time', String(params.segmentTime))
  a.push('-reset_timestamps', params.resetTimestamps ? '1' : '0')
  a.push('-segment_format', params.format)
  if (params.faststart) a.push('-movflags', '+faststart')
  a.push(outPattern)
  return `${ffmpegPath || 'ffmpeg'} ${a.join(' ')}`
}
