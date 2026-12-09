import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../ui/button'
import { useTranslation } from '../../i18n'
import { fmtDuration } from '../../lib/tgmedia'
import { cn } from '../../lib/utils'
import {
  mediaItemSpriteJpgUrl,
  mediaItemSpriteMetaUrl,
} from '../../api/media'
import { spriteTileBackground } from '../../lib/spriteFrame'

/**
 * 区间编辑器（BUG-753 的标尺 + BUG-791 的**播放区间语义**）。
 *
 * ## 语义（2026-11-07 用户拍板，不得再反转）
 *
 * 本组件编辑的是**播放区间**：标记的段落 = 会播放，没标记的段落 = 播放时跳过。
 * 「全选」= 全部播放（默认一行 `0 → 片尾`）；零行 = 整集跳过（显式危险态）。
 * 旧版把「没有任何区间」渲染成一行 `0 → 片尾`、而那是「整集都跳过」，于是
 * 「不跳过」与「跳过整集」在界面不可区分 —— 这是用户反复报的逻辑矛盾。
 *
 * ## 为什么不是「雪碧图铺底」
 *
 * 雪碧图依赖转码管线（BUG-637/710/714 多处失败），多数视频根本没有图。
 * 把时间锚点绑在图上 ⇒ 「没图就设不了时间点」。因此本组件把锚点放在**时长本身**：
 * 有 `duration` 就能画出 0..N 标尺并拖拽；无图也能精确落点。雪碧图只作后续可选增强。
 *
 * ## 三件事实，一处生成
 *
 * - 输入框接受 `秒` 或 `mm:ss`（如 `120` ≡ `2:00`）；等价性由 `parseTimecode` 保证；
 * - 框旁恒显 `mm:ss` 读数（`fmtTimecode`），消除「输入 120 到底是几分几秒」；
 * - 标尺手柄拖拽实时回写**同一段字符串**，文本与手柄双向同步，不另存一份坐标。
 */
export function parseTimecode(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (s.includes(':')) {
    const parts = s.split(':')
    let acc = 0
    for (const p of parts) {
      const n = Number(p)
      if (!Number.isFinite(n) || n < 0) return null
      acc = acc * 60 + n
    }
    return acc
  }
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** 秒 → `mm:ss` / `h:mm:ss`；0 显示 `0:00`（`fmtDuration` 对 0 返回空串，这里补上）。 */
export function fmtTimecode(sec: number | null): string {
  if (sec == null) return ''
  return fmtDuration(Math.max(0, sec)) || '0:00'
}

type Seg = { start: string; end: string }

/** BUG-1302 M3：只读雪碧图清单。字段与后端 `SpriteManifest` 一致，不需要全量。 */
type SkipSpriteMeta = {
  image?: string
  cols: number
  count: number
  interval: number
  tile_w: number
  tile_h: number
}

/**
 * BUG-1202：新增播放区间的落点真源 = **现有区间的尾部之后**，不是补前面的空缺。
 *
 * 旧实现取 `gaps[0]`（最靠前的跳过段）来补，于是「新增区间」被插到时间轴前部 ——
 * 用户截图里已有区间在中后段，新增却跑到最左，顺序与「追加」语义相反。
 *
 * 规则（用户 2026-11-28 拍板）：
 * - 零段 ⇒ 一段「整集全播」（空 start/end，保持既有默认态）；
 * - 有段 ⇒ 新段起点 = 所有段按**时间**排序后的最大 end（`end` 空则取片尾 D）；
 *   终点留空（= 片尾），由用户再拖手柄调整。
 * 与数组顺序无关：段可能被用户拖乱序，取 max 而非最后一项。
 */
export function nextAppendSegment(
  segments: readonly Seg[],
  endOf: (g: Seg) => number,
  duration: number | null,
): Seg {
  if (!segments.length) return { start: '', end: '' }
  const lastEnd = segments.reduce((mx, g) => Math.max(mx, endOf(g)), 0)
  const D = duration && duration > 0 ? duration : null
  const start = lastEnd > 0 ? lastEnd : (D ?? 0)
  // 尾部已到片尾 ⇒ 无可追加空间，给空段让用户显式设置（不静默生成 0 宽段）。
  if (D != null && start >= D) return { start: '', end: '' }
  return { start: String(Math.round(start)), end: '' }
}

export function SkipSegmentEditor(props: {
  /** 真源时长（秒）；未知则只保留文本输入 + 读数，不画标尺。 */
  duration: number | null
  segments: Seg[]
  onChange: (next: Seg[]) => void
  /** 任一改动都算「碰过」，保存时才会下发（三态之一）。 */
  onTouch: () => void
  /** BUG-1302 M3：有视频条目时叠加只读时间轴帧条；不传则维持纯标尺。 */
  itemId?: number
}) {
  const { t } = useTranslation()
  const { duration, segments, onChange, onTouch, itemId } = props
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [drag, setDrag] = useState<{ i: number; edge: 'start' | 'end' } | null>(null)
  const [sprite, setSprite] = useState<SkipSpriteMeta | null>(null)
  const [spriteMissing, setSpriteMissing] = useState(false)
  /** BUG-1318：悬停定位到轨道上的某一帧（索引），用于放大预览与点帧填端点。 */
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [hoverX, setHoverX] = useState(0)
  const [hoverY, setHoverY] = useState(0)
  const hoverTimer = useRef<number | null>(null)
  const D = duration && duration > 0 ? duration : null

  useEffect(() => () => {
    if (hoverTimer.current != null) window.clearTimeout(hoverTimer.current)
  }, [])

  /** 离开轨道/悬停卡时延迟清除，避免两者之间的空隙把放大卡闪掉。 */
  const scheduleHoverClear = () => {
    if (hoverTimer.current != null) window.clearTimeout(hoverTimer.current)
    hoverTimer.current = window.setTimeout(() => setHoverIdx(null), 120)
  }
  const cancelHoverClear = () => {
    if (hoverTimer.current != null) window.clearTimeout(hoverTimer.current)
    hoverTimer.current = null
  }

  // 只读：/sprite/meta 404 就显示未生成；本组件绝不调用 /sprite（生成端点）。
  useEffect(() => {
    if (!itemId) {
      setSprite(null)
      setSpriteMissing(false)
      return
    }
    const ctrl = new AbortController()
    void fetch(mediaItemSpriteMetaUrl(itemId), { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error('sprite meta unavailable')
        return r.json()
      })
      .then((m: SkipSpriteMeta) => {
        if (ctrl.signal.aborted) return
        if (!m || !m.cols || !m.count || m.interval <= 0 || !m.tile_w || !m.tile_h) {
          setSprite(null)
          setSpriteMissing(true)
          return
        }
        setSprite(m)
        setSpriteMissing(false)
      })
      .catch(() => {
        if (ctrl.signal.aborted) return
        setSprite(null)
        setSpriteMissing(true)
      })
    return () => ctrl.abort()
  }, [itemId])

  /** 点帧只把对应秒数写进当前（最后一段）区间端点，不另存帧号状态。 */
  const fillFromFrame = (edge: 'start' | 'end', index: number) => {
    if (!sprite) return
    const sec = Math.round(index * sprite.interval)
    if (!segments.length) {
      onChange([{ start: edge === 'start' ? String(sec) : '', end: edge === 'end' ? String(sec) : '' }])
      onTouch()
      return
    }
    const i = segments.length - 1
    onChange(
      segments.map((g, idx) => (idx === i ? { ...g, [edge]: String(sec) } : g)),
    )
    onTouch()
  }

  const update = (i: number, edge: 'start' | 'end', raw: string) => {
    const next = segments.map((g, idx) => (idx === i ? { ...g, [edge]: raw } : g))
    onChange(next)
    onTouch()
  }

  const secOf = (s: string) => parseTimecode(s)
  const endOf = (g: Seg) => {
    const e = secOf(g.end)
    return e ?? D ?? 0
  }

  /** 已标记的**播放**区间（合法项，按起点排序）——条带上画绿带的就是它。 */
  const plays = segments
    .map((g) => ({ start: secOf(g.start) ?? 0, end: endOf(g) }))
    .filter((p) => p.end > p.start)
    .sort((a, b) => a.start - b.start)

  const secFromClientX = (clientX: number): number => {
    const el = trackRef.current
    if (!el || !D) return 0
    const r = el.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    return Math.round(ratio * D)
  }

  const onMove = (clientX: number) => {
    if (!drag) return
    const sec = secFromClientX(clientX)
    const g = segments[drag.i]
    if (!g) return
    const s = secOf(g.start) ?? 0
    const e = endOf(g)
    if (drag.edge === 'start') {
      update(drag.i, 'start', String(Math.min(sec, Math.max(0, e - 1))))
    } else {
      update(drag.i, 'end', String(Math.max(sec, s + 1)))
    }
  }

  const add = () => {
    // BUG-1202：新增一律追加到现有区间尾部，不补前面的空缺（gaps[0]）。
    onChange([...segments, nextAppendSegment(segments, endOf, D)])
    onTouch()
  }

  return (
    <div className="flex flex-col gap-2" data-testid="skip-segment-editor">
      {segments.map((g, i) => {
        const s = secOf(g.start)
        const e = secOf(g.end)
        return (
          <div key={i} className="flex flex-col gap-1">
            <div className="flex items-end gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-muted">
                <span>{t('player.skipStart')}</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={g.start}
                    placeholder="0"
                    onChange={(ev) => update(i, 'start', ev.target.value)}
                    className="h-7 w-20 rounded-md border border-border-subtle bg-surface px-1.5 text-[11.5px] text-fg-strong"
                    aria-label={t('player.skipStart')}
                    data-testid={`episode-skip-start-${i}`}
                  />
                  <span
                    className="text-[11px] tabular-nums text-fg-mid"
                    data-testid={`episode-skip-start-clock-${i}`}
                  >
                    {fmtTimecode(s) || '0:00'}
                  </span>
                </div>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-muted">
                <span>{t('player.skipEnd')}</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={g.end}
                    placeholder="∞"
                    onChange={(ev) => update(i, 'end', ev.target.value)}
                    className="h-7 w-20 rounded-md border border-border-subtle bg-surface px-1.5 text-[11.5px] text-fg-strong"
                    aria-label={t('player.skipEnd')}
                    data-testid={`episode-skip-end-${i}`}
                  />
                  <span
                    className="text-[11px] tabular-nums text-fg-mid"
                    data-testid={`episode-skip-end-clock-${i}`}
                  >
                    {e == null ? (D ? fmtTimecode(D) : '∞') : fmtTimecode(e)}
                  </span>
                </div>
              </label>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() => {
                  onChange(segments.filter((_, idx) => idx !== i))
                  onTouch()
                }}
                aria-label={t('media.skipSegmentRemove')}
                data-testid={`episode-skip-remove-${i}`}
              >
                {t('media.skipSegmentRemove')}
              </Button>
            </div>
          </div>
        )
      })}

      {/* BUG-1318 方案 A：格子网格整块移除。雪碧图按 sec/D 铺到下方的
          episode-skip-track 上，与绿带/手柄共用同一时间轴；悬停放大当前帧。 */}
      {itemId && !sprite && spriteMissing ? (
        <p className="text-[10px] text-muted" data-testid="episode-skip-sprite-missing">
          {t('media.skipSpriteMissing')}
        </p>
      ) : null}

      {D ? (
        <div className="flex flex-col gap-1">
          <div
            ref={trackRef}
            className="relative h-11 select-none rounded-md border border-border-subtle bg-surface-2/60"
            data-testid="episode-skip-track"
            data-duration={D}
            onPointerMove={(ev) => {
              if (drag) onMove(ev.clientX)
              if (sprite) {
                const sec = secFromClientX(ev.clientX)
                const idx = Math.min(sprite.count - 1, Math.floor(sec / sprite.interval))
                // fixed 卡必须用视口坐标，不能用相对轨道坐标（否则浮层跑到页面顶部）。
                setHoverX(ev.clientX)
                setHoverY(ev.clientY)
                setHoverIdx(idx)
              }
            }}
            onPointerLeave={() => {
              if (sprite) scheduleHoverClear()
            }}
            onPointerDown={(ev) => {
              // 点空白处：把最近的手柄拖到该点（就地定位，无需先精确抓到手柄）。
              const sec = secFromClientX(ev.clientX)
              let best: { i: number; edge: 'start' | 'end'; d: number } | null = null
              segments.forEach((g, i) => {
                const s = secOf(g.start) ?? 0
                const e = endOf(g)
                if (Math.abs(sec - s) < (best?.d ?? Infinity)) best = { i, edge: 'start', d: Math.abs(sec - s) }
                if (Math.abs(sec - e) < (best?.d ?? Infinity)) best = { i, edge: 'end', d: Math.abs(sec - e) }
              })
              if (best) {
                const b = best as { i: number; edge: 'start' | 'end' }
                setDrag(b)
                ;(ev.currentTarget as HTMLDivElement).setPointerCapture(ev.pointerId)
                onMove(ev.clientX)
              }
            }}
            onPointerUp={() => setDrag(null)}
            onPointerCancel={() => setDrag(null)}
          >
            {/* BUG-1318：雪碧帧按 sec/D 铺在轨道上，与绿带/手柄共用同一时间轴。
                每帧宽度 = 采样间隔/D，位置 = 帧秒数/D；只读背景，不在此触发生成。 */}
            {sprite && itemId ? (
              <div
                className="pointer-events-none absolute inset-x-0 top-0 bottom-0 overflow-hidden rounded"
                data-testid="episode-skip-track-sprite"
                aria-hidden="true"
              >
                {Array.from({ length: sprite.count }, (_, i) => {
                  const sec = Math.round(i * sprite.interval)
                  if (sec > D) return null
                  return (
                    <div
                      key={`frame-${i}`}
                      className="absolute inset-y-0 border-r border-black/20"
                      style={{
                        ...spriteTileBackground(mediaItemSpriteJpgUrl(itemId), sprite.cols, i),
                        left: `${(sec / D) * 100}%`,
                        width: `${(sprite.interval / D) * 100}%`,
                      }}
                      data-testid={`episode-skip-track-frame-${i}`}
                      data-seconds={sec}
                    />
                  )
                })}
              </div>
            ) : null}
            {/* 暗红底贯穿全轨 = 未标记（播放时跳过）；绿带盖在上面 = 会播放的段落。
                配色方向与语义一致：绿 = 播，暗红 = 跳。 */}
            <div
              className="absolute inset-y-2 left-0 right-0 rounded bg-danger/15"
              aria-hidden="true"
            />
            {plays.map((p, i) => (
              <div
                key={`play-${i}`}
                className="absolute top-2 bottom-2 rounded bg-accent/35"
                style={{
                  left: `${(p.start / D) * 100}%`,
                  width: `${Math.max(0, ((Math.min(p.end, D) - p.start) / D) * 100)}%`,
                }}
                aria-hidden="true"
                data-testid={`episode-play-band-${i}`}
              />
            ))}
            {segments.map((g, i) => {
              const s = secOf(g.start) ?? 0
              const e = endOf(g)
              const sp = (s / D) * 100
              const ep = (e / D) * 100
              return (
                <div key={`seg-${i}`}>
                  {(['start', 'end'] as const).map((edge) => {
                    const p = edge === 'start' ? sp : ep
                    return (
                      <div
                        key={edge}
                        role="slider"
                        aria-label={`${edge === 'start' ? t('player.skipStart') : t('player.skipEnd')} ${i}`}
                        aria-valuemin={0}
                        aria-valuemax={D}
                        aria-valuenow={edge === 'start' ? s : e}
                        tabIndex={0}
                        className={cn(
                          'absolute top-0 bottom-0 w-1.5 -translate-x-1/2 cursor-ew-resize rounded-sm bg-accent',
                          drag && drag.i === i && drag.edge === edge ? 'ring-2 ring-accent/60' : '',
                        )}
                        style={{ left: `${p}%` }}
                        data-testid={`episode-skip-handle-${edge}-${i}`}
                        onPointerEnter={() => cancelHoverClear()}
                        onPointerDown={(ev) => {
                          ev.stopPropagation()
                          setDrag({ i, edge })
                          ;(ev.currentTarget as HTMLDivElement).setPointerCapture(ev.pointerId)
                        }}
                        onPointerMove={(ev) => {
                          if (drag && drag.i === i && drag.edge === edge) onMove(ev.clientX)
                        }}
                        onPointerUp={() => setDrag(null)}
                        onKeyDown={(ev) => {
                          const step = ev.shiftKey ? 10 : 1
                          if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
                            ev.preventDefault()
                            const cur = edge === 'start' ? s : e
                            const next = Math.max(0, Math.min(D, cur + (ev.key === 'ArrowRight' ? step : -step)))
                            update(i, edge, String(next))
                          }
                        }}
                      />
                    )
                  })}
                  {/* BUG-1318：端点读数是手柄的可见标签，点帧后肉眼可确认起/终。 */}
                  {(['start', 'end'] as const).map((edge) => {
                    const p = edge === 'start' ? sp : ep
                    return (
                      <span
                        key={`label-${edge}`}
                        className={cn(
                          'pointer-events-none absolute bottom-0 -translate-x-1/2 rounded bg-black/65 px-0.5 text-[9px] tabular-nums text-white',
                          edge === 'start' ? 'left-0' : 'right-0',
                        )}
                        style={{ left: `${p}%` }}
                        data-testid={`episode-skip-endpoint-${edge}-${i}`}
                      >
                        {edge === 'start' ? '起' : '终'} {fmtTimecode(edge === 'start' ? s : e)}
                      </span>
                    )
                  })}
                </div>
              )
            })}
          </div>
          <div className="flex justify-between text-[10px] tabular-nums text-muted">
            <span>0:00</span>
            <span data-testid="episode-skip-track-duration">{fmtTimecode(D)}</span>
          </div>
        </div>
      ) : (
        <p className="text-[10px] text-muted" data-testid="episode-skip-no-duration">
          {t('media.skipSegmentNoDuration', undefined, '时长未知，无法显示时间轴（可直接输入 秒 或 mm:ss）')}
        </p>
      )}

      {/* 零行是**显式**状态（整集不播），不是默认态；默认态恒为一行「0 → 片尾」= 全播。 */}
      {segments.length === 0 ? (
        <p className="text-[10px] text-danger" data-testid="episode-play-empty-warning">
          {t(
            'media.playIntervalEmpty',
            undefined,
            '没有任何播放区间 —— 整集都会被跳过（要全播请点下方按钮）',
          )}
        </p>
      ) : null}

      <Button
        variant="outline"
        size="sm"
        className="h-6 w-28 px-2 text-[11px]"
        onClick={add}
        data-testid="episode-skip-add"
      >
        {t('media.skipSegmentAdd')}
      </Button>

      {/* BUG-1318：悬停放大当前帧，portal 到 body 并按视口双向钳制，
          避免小窗口（1024×768）下浮层被裁出屏幕。卡上按钮写同一份 segments。 */}
      {hoverIdx != null && sprite && itemId
        ? createPortal(
            <div
              className="fixed z-[80] w-[200px] rounded-md border border-border-subtle bg-surface p-1.5 shadow-xl"
              style={{
                left: `${Math.min(Math.max(hoverX + 12, 8), window.innerWidth - 208)}px`,
                top: `${Math.min(Math.max(hoverY + 12, 8), window.innerHeight - 168)}px`,
              }}
              data-testid="episode-skip-hover-card"
              onPointerEnter={() => cancelHoverClear()}
              onPointerLeave={() => scheduleHoverClear()}
            >
              <div
                className="w-full overflow-hidden rounded border border-border-subtle"
                style={{
                  ...spriteTileBackground(mediaItemSpriteJpgUrl(itemId), sprite.cols, hoverIdx),
                  aspectRatio: `${sprite.tile_w} / ${sprite.tile_h}`,
                }}
                data-testid="episode-skip-hover-frame"
              />
              <div className="mt-1 flex items-center justify-between gap-1">
                <span className="text-[10px] tabular-nums text-fg-mid">
                  {fmtTimecode(Math.round(hoverIdx * sprite.interval))}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-1.5 text-[10px]"
                  onClick={() => fillFromFrame('start', hoverIdx)}
                  data-testid="episode-skip-hover-start"
                >
                  {t('media.skipSpriteFillStart')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-1.5 text-[10px]"
                  onClick={() => fillFromFrame('end', hoverIdx)}
                  data-testid="episode-skip-hover-end"
                >
                  {t('media.skipSpriteFillEnd')}
                </Button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
