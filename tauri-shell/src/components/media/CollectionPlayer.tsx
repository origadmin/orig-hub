import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { daemonBase } from '../../api/daemon'
import { fetchCollectionMeta, type CollectionMeta } from '../../api/transcode'
import { fmtDuration } from '../../lib/tgmedia'
import { describeUiError } from '../../lib/tgReason'
import { t } from '../../i18n'

/**
 * 合集播放器（BUG-851 §4，模式 B 流畅度轴）。
 *
 * `.ohc` 是自定义容器，`<video>` 不能直接解；本播放器逐段向
 * `GET /api/media/collection/:id/segment/:n` 取「自包含 mp4」直接喂给 `<video>`
 * （复用 raw Range 契约，禁 MSE/HLS）。单段内原生 controls + Range 即可 seek；
 * 段间由 `ended` 自动续播 + 手动选段，没有全局时间轴的假概念。
 */
export function CollectionPlayer({
  jobId,
  open,
  onClose,
}: {
  jobId: number
  open: boolean
  onClose: () => void
}) {
  const [meta, setMeta] = useState<CollectionMeta | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [seg, setSeg] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    setMeta(null)
    setSeg(0)
    fetchCollectionMeta(jobId)
      .then(setMeta)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [open, jobId])

  if (!open) return null

  const count = meta?.segments.length ?? 0
  const src = meta ? `${daemonBase()}/api/media/collection/${jobId}/segment/${seg}` : ''
  const cur = meta?.segments[seg]

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
      data-testid="collection-player"
    >
      <div
        className="flex w-full max-w-2xl flex-col rounded-lg border border-border bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2">
          <span className="text-sm font-medium text-fg-strong">合集播放（.ohc）</span>
          {count > 0 ? (
            <span className="text-[11px] text-muted">
              第 {seg + 1} / {count} 段
            </span>
          ) : null}
          <span className="ml-auto" />
          <Button variant="ghost" size="xs" className="h-8 px-3" onClick={onClose} data-testid="collection-player-close">
            关闭
          </Button>
        </div>

        {error ? (
          <div className="rounded bg-danger/10 p-3 text-[12px] text-danger" data-testid="collection-player-error">
            {describeUiError(error, t)}
          </div>
        ) : !meta ? (
          <div className="py-10 text-center text-[12px] text-muted" data-testid="collection-player-loading">
            读取合集索引中…
          </div>
        ) : count === 0 ? (
          <div className="py-10 text-center text-[12px] text-muted" data-testid="collection-player-empty">
            合集没有可播放的段
          </div>
        ) : (
          <>
            <video
              key={seg}
              ref={videoRef}
              src={src}
              controls
              autoPlay
              className="w-full rounded bg-black"
              data-testid="collection-player-video"
              onEnded={() => {
                if (seg < count - 1) setSeg(seg + 1)
              }}
            />
            <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
              <span className="truncate" title={cur?.title}>
                {cur?.title || `第 ${seg + 1} 段`}
              </span>
              {cur ? <span className="shrink-0">{fmtDuration(cur.durationMs / 1000)}</span> : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-1" data-testid="collection-player-segments">
              {meta.segments.map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setSeg(i)}
                  className={
                    'rounded px-2 py-0.5 text-[10px] ' +
                    (i === seg
                      ? 'bg-accent text-white'
                      : 'bg-surface-2 text-muted hover:text-fg')
                  }
                  data-testid={`collection-player-seg-${i}`}
                  title={s.title}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
