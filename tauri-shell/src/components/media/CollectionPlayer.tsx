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
  /** BUG-996：循环模式（本视图自持、默认关）。单段走原生 loop，多段只在末尾回绕。 */
  const [loopMode, setLoopMode] = useState(false)
  /**
   * BUG-996 复报兜底：与 `VideoPlayer.tsx` 的 `tryAutoplay` 同源 —— WebView2 上原生
   * `autoPlay` 在 `key={seg}` 重挂载（段间推进 / 末尾回绕）后不总自愈，会卡在
   * 「数据到了但不起播」（用户「播完停止」的真因之一）。`canplay` 时若仍 paused
   * 主动补播一次（消费后关掉，避免缓冲恢复时抢占用户意图）。
   */
  const replayPendingRef = useRef(true)
  useEffect(() => { replayPendingRef.current = true }, [seg])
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
          {/* BUG-996：循环开关。`aria-pressed` / `data-active` 恒等于真实模式，
              不靠「点过按钮」推断；关循环时 ended 段间推进一字不改。 */}
          <Button
            variant="ghost"
            size="xs"
            className={'h-8 px-3 ' + (loopMode ? 'bg-accent/15 text-accent' : '')}
            aria-pressed={loopMode}
            aria-label={t('player.loop')}
            title={t('player.loop')}
            onClick={() => setLoopMode((v) => !v)}
            data-testid="collection-player-loop"
            data-active={loopMode ? '1' : '0'}
          >
            {t('player.loop')}
          </Button>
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
              /* BUG-996：单段交给原生 `<video loop>`（ended 不触发）；多段只在末尾回绕。 */
              loop={count === 1 && loopMode}
              className="w-full rounded bg-black"
              data-testid="collection-player-video"
              onEnded={() => {
                if (seg < count - 1) setSeg(seg + 1)
                // BUG-996：序列末尾 ⇒ 回到第 1 段。key={seg} 变化重挂载 + autoPlay 从头播。
                else if (loopMode) setSeg(0)
              }}
              onCanPlay={(e) => {
                // BUG-996 复报：见 `replayPendingRef` 注释。原生 autoPlay 在 WebView2 换源后
                // 不自愈时，此处补一次起播，确保「段间连播 / 末尾回绕」真的在播而不是停在 0:00。
                if (!replayPendingRef.current) return
                const v = e.currentTarget
                if (v.paused) void v.play().catch(() => {})
                replayPendingRef.current = false
              }}
              onPause={() => { replayPendingRef.current = false }}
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
