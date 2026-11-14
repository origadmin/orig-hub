import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { daemonBase } from '../../api/daemon'
import { fetchOhcMeta, type OhcItem, type OhcManifest } from '../../api/transcode'
import { describeUiError } from '../../lib/tgReason'
import { t } from '../../i18n'

/**
 * 虚拟索引 `.ohc` 播放器（OHC schema=2，A′ 直出链路）。
 *
 * `.ohc` 是零字节复制的 manifest：每段指向一个已有媒体文件的 `file/base/total`。
 * 本播放器逐集向 `GET /ohc/segment/:id/:n` 取真实字节区间（后端复用 raw Range 契约，
 * ffmpeg=0）直接喂给原生 `<video>`；段间由 `ended` 自动续播，单集解码失败由 `error`
 * 标记并跳过（spec §4.5 / §4.6），不卡死连播。
 */
export function VirtualOhcPlayer({
  ohcId,
  open,
  onClose,
}: {
  ohcId: string
  open: boolean
  onClose: () => void
}) {
  const [meta, setMeta] = useState<OhcManifest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [seg, setSeg] = useState(0)
  /** BUG-996：循环模式（本视图自持、默认关）。单集走原生 loop，多集只在末尾回绕。 */
  const [loopMode, setLoopMode] = useState(false)
  /**
   * BUG-996 复报兜底：与 `CollectionPlayer` / `VideoPlayer.tryAutoplay` 同源。
   * WebView2 上原生 `autoPlay` 在 `key={seg}` 重挂载后不总自愈，`canplay` 时若仍
   * paused 主动补播一次（消费后关掉，用户主动暂停则不抢占）。
   */
  const replayPendingRef = useRef(true)
  useEffect(() => { replayPendingRef.current = true }, [seg])
  const [failed, setFailed] = useState<Set<number>>(new Set())

  useEffect(() => {
    if (!open) return
    setError(null)
    setMeta(null)
    setSeg(0)
    setFailed(new Set())
    fetchOhcMeta(ohcId)
      .then(setMeta)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [open, ohcId])

  if (!open) return null

  const count = meta?.items.length ?? 0
  const cur: OhcItem | undefined = meta?.items[seg]
  const src = meta ? `${daemonBase()}/ohc/segment/${encodeURIComponent(meta.id)}/${seg}` : ''

  const advance = () => {
    setSeg((s) => Math.min(s + 1, (meta?.items.length ?? 1) - 1))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
      data-testid="virtual-ohc-player"
    >
      <div
        className="flex w-full max-w-2xl flex-col rounded-lg border border-border bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2">
          <span className="text-sm font-medium text-fg-strong">合集播放（虚拟索引 .ohc）</span>
          {count > 0 ? (
            <span className="text-[11px] text-muted">
              第 {seg + 1} / {count} 集
            </span>
          ) : null}
          <span className="ml-auto" />
          {/* BUG-996：循环开关。`aria-pressed` / `data-active` 恒等于真实模式；
              末尾解码失败不回绕（否则失败集被无限重播）。 */}
          <Button
            variant="ghost"
            size="xs"
            className={'h-8 px-3 ' + (loopMode ? 'bg-accent/15 text-accent' : '')}
            aria-pressed={loopMode}
            aria-label={t('player.loop')}
            title={t('player.loop')}
            onClick={() => setLoopMode((v) => !v)}
            data-testid="virtual-ohc-player-loop"
            data-active={loopMode ? '1' : '0'}
          >
            {t('player.loop')}
          </Button>
          <Button variant="ghost" size="xs" className="h-8 px-3" onClick={onClose} data-testid="virtual-ohc-player-close">
            关闭
          </Button>
        </div>

        {error ? (
          <div className="rounded bg-danger/10 p-3 text-[12px] text-danger" data-testid="virtual-ohc-player-error">
            {describeUiError(error, t)}
          </div>
        ) : !meta ? (
          <div className="py-10 text-center text-[12px] text-muted" data-testid="virtual-ohc-player-loading">
            读取合集索引中…
          </div>
        ) : count === 0 ? (
          <div className="py-10 text-center text-[12px] text-muted" data-testid="virtual-ohc-player-empty">
            合集没有可播放的集
          </div>
        ) : (
          <>
            <video
              key={seg}
              src={src}
              controls
              autoPlay
              /* BUG-996：单集交给原生 `<video loop>`；多集只在序列末尾回绕。 */
              loop={count === 1 && loopMode}
              className="w-full rounded bg-black"
              data-testid="virtual-ohc-player-video"
              onEnded={() => {
                if (seg < count - 1) advance()
                // BUG-996：序列末尾 ⇒ 回到第 1 集。key={seg} 变化重挂载 + autoPlay 从头播。
                else if (loopMode) setSeg(0)
              }}
              onCanPlay={(e) => {
                // BUG-996 复报：见 `replayPendingRef` 注释。补一次起播确保末尾回绕真的在播。
                if (!replayPendingRef.current) return
                const v = e.currentTarget
                if (v.paused) void v.play().catch(() => {})
                replayPendingRef.current = false
              }}
              onPause={() => { replayPendingRef.current = false }}
              onError={() => {
                // spec §4.6：单集解码失败 → 标记并跳过下一集，避免纯 ended 链卡死。
                // BUG-996：末尾失败**不回绕** —— 否则失败集会被无限重播。
                setFailed((f) => new Set(f).add(seg))
                if (seg < count - 1) advance()
              }}
            />
            <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
              <span className="truncate" title={cur?.title}>
                {failed.has(seg) ? '（解码失败，已跳过）' : cur?.title || `第 ${seg + 1} 集`}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1" data-testid="virtual-ohc-player-segments">
              {meta.items.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSeg(i)}
                  className={
                    'rounded px-2 py-0.5 text-[10px] ' +
                    (i === seg
                      ? 'bg-accent text-white'
                      : failed.has(i)
                        ? 'bg-danger/20 text-danger hover:text-fg'
                        : 'bg-surface-2 text-muted hover:text-fg')
                  }
                  data-testid={`virtual-ohc-player-seg-${i}`}
                  title={[s.title, s.season != null ? `S${s.season}` : null, s.episode != null ? `E${s.episode}` : null]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            {failed.size > 0 ? (
              <div className="mt-2 text-[11px] text-danger" data-testid="virtual-ohc-player-failed-note">
                {failed.size} 集解码失败（已跳过），可在列表中标红项查看。
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
