import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, TONE_VARIANT } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { NativeSelect } from '../../components/ui/select'
import {
  createCollectionJob,
  DEFAULT_SLICE_PARAMS,
  previewSliceCommand,
  SLICE_PRESETS,
  type SliceParams,
  type TranscodeParams,
  TRANSCODE_PRESETS_PARAMS,
} from '../../api/transcode'

const PRESET_KEYS = ['keyframe', 'fine', 'coarse', 'custom'] as const
type PresetKey = (typeof PRESET_KEYS)[number]

export interface CollectionPackDialogProps {
  open: boolean
  onClose: () => void
  /** 默认合集标题（通常取剧集标题）。 */
  defaultTitle: string
  /** 要打包的源条目 id（整部 = 全季 itemIds；选中 = 勾选集 itemIds）。 */
  itemIds: number[]
  /** ffmpeg 可执行路径（仅用于预览展示；不传则显示字面的 `ffmpeg`）。 */
  ffmpegPath?: string | null
  onError?: (msg: string) => void
  onQueued?: (jobId: number, count: number) => void
}

/**
 * 合集打包对话框（BUG-851，模式 B 流畅度轴）。
 *
 * 把 N 个视频源按关键帧切片、零转码拼成单文件 `.ohc`；可选打包前先压缩（省空间）。
 * 不弹复杂参数面板：切片只有「段长」一个可调维度（其余沿用零转码安全默认），
 * 与模式 A `TranscodeParams` 同款「选场景、参数由预设给」约定。
 * 提交即入队（`createCollectionJob`），进度去格式转换页看；失败走 `onError`。
 */
export function CollectionPackDialog({
  open,
  onClose,
  defaultTitle,
  itemIds,
  ffmpegPath,
  onError,
  onQueued,
}: CollectionPackDialogProps) {
  const [title, setTitle] = useState(defaultTitle)
  const [preset, setPreset] = useState<PresetKey>('keyframe')
  const [segmentTime, setSegmentTime] = useState(DEFAULT_SLICE_PARAMS.segmentTime)
  const [compress, setCompress] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // 切剧集 / 重新打开时把标题同步回默认（合集标题默认 = 剧集标题）。
  useEffect(() => {
    if (open) setTitle(defaultTitle)
  }, [open, defaultTitle])

  const slice: SliceParams = useMemo(() => {
    if (preset === 'custom') return { ...DEFAULT_SLICE_PARAMS, segmentTime }
    return SLICE_PRESETS[preset].params
  }, [preset, segmentTime])

  const compressParams: TranscodeParams | null = compress
    ? TRANSCODE_PRESETS_PARAMS.compress
    : null

  const preview = previewSliceCommand(
    ffmpegPath,
    slice,
    itemIds.length > 1 ? `<源1>;…;<源${itemIds.length}>` : '<源文件>',
  )

  const submit = useCallback(() => {
    if (itemIds.length === 0 || submitting) return
    setSubmitting(true)
    createCollectionJob(itemIds, slice, compressParams)
      .then((job) => {
        onQueued?.(job.id, itemIds.length)
        onClose()
      })
      .catch((e: unknown) => {
        onError?.(e instanceof Error ? e.message : String(e))
      })
      .finally(() => setSubmitting(false))
  }, [itemIds, slice, compressParams, submitting, onQueued, onClose, onError])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      data-testid="collection-pack-dialog"
      onClick={() => !submitting && onClose()}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-md flex-col rounded-lg border border-border bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-1 text-sm font-medium text-fg-strong">打包为单文件合集（.ohc）</p>
        <p className="mb-3 text-[11px] text-muted">
          把 {itemIds.length} 个视频源按关键帧切片、零转码拼成单文件，逐段播放（模式 B 流畅度轴）。
        </p>

        <div className="mb-3 flex flex-col gap-2 text-[12px]">
          <label className="flex flex-col gap-1">
            <span className="text-muted">合集标题</span>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="collection-pack-title"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-muted">切片预设</span>
            <NativeSelect
              value={preset}
              onChange={(v) => setPreset(v as PresetKey)}
              testId="collection-pack-preset"
              options={[
                { value: 'keyframe', label: SLICE_PRESETS.keyframe.label },
                { value: 'fine', label: SLICE_PRESETS.fine.label },
                { value: 'coarse', label: SLICE_PRESETS.coarse.label },
                { value: 'custom', label: '自定义段长' },
              ]}
            />
          </label>

          {preset === 'custom' && (
            <label className="flex flex-col gap-1">
              <span className="text-muted">段长上限（秒，关键帧对齐）</span>
              <Input
                type="number"
                min={1}
                value={segmentTime}
                onChange={(e) =>
                  setSegmentTime(Number(e.target.value) || DEFAULT_SLICE_PARAMS.segmentTime)
                }
                data-testid="collection-pack-segment-time"
              />
            </label>
          )}

          <label className="flex items-center gap-2 text-fg-mid">
            <input
              type="checkbox"
              checked={compress}
              onChange={(e) => setCompress(e.target.checked)}
              data-testid="collection-pack-compress"
            />
            打包前先压缩（省空间；否则纯切片零转码）
          </label>

          <div className="rounded bg-surface-2 p-2">
            <p className="mb-1 text-[10px] uppercase tracking-wide text-muted">ffmpeg 预览</p>
            <code className="block break-all text-[11px] text-fg-mid">{preview}</code>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="xs"
            className="h-8 px-3"
            onClick={onClose}
            disabled={submitting}
            data-testid="collection-pack-cancel"
          >
            取消
          </Button>
          <Button
            variant={TONE_VARIANT.primary}
            size="xs"
            className="h-8 px-3"
            onClick={submit}
            disabled={submitting || itemIds.length === 0}
            data-testid="collection-pack-confirm"
          >
            {submitting ? '打包中…' : `打包 ${itemIds.length} 个源`}
          </Button>
        </div>
      </div>
    </div>
  )
}
