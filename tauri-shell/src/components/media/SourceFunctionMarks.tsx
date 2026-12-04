import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from '../../i18n'
import {
  WATERMARK_VERDICT_DIRTY,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_UNKNOWN,
  createMark,
  getItemMarks,
  listMarks,
  patchMediaItem,
  setItemMarks,
  type MediaMark,
  type WatermarkVerdict,
} from '../../api/media'

/**
 * BUG-1254 / 1272 / 1274（WM4 / WM9 / WM10）：来源行「功能标记入口」。
 *
 * 浮层承载**两个互不相干的体系**：
 *   1. 判定（`watermarkVerdict` 三态，单选）——「一眼见真」徽标与全域筛选的唯一真源；
 *   2. 标记（`media_mark`，多选）——用户自定义标记项：输入 → 列表 → 显示。
 *
 * WM10 推翻 WM4 的「复用 media_tag」：标记与媒体库标签**零共享**（不同表、不同端点、
 * 不同入口）。本组件不得出现 `TagPicker` / `listTags` / `setItemTags` / `media_tag`。
 * WM9 继续有效：标记浮层不承载媒体库标签。
 *
 * 主源/备用源都渲染同一个组件、只换 `alt` 后缀 ⇒ 主备同口径是物理保证，不是约定。
 */
export function SourceFunctionMarks(props: {
  itemId: number
  verdict?: WatermarkVerdict | null
  /** true = 备用源行；testid 后缀区分，写入路径完全相同 */
  alt?: boolean
  onChanged: () => void
  onError: (msg: string) => void
}) {
  const { itemId, verdict, alt = false, onChanged, onError } = props
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 全部标记项（含 0 计数）+ 本 item 已挂 id（WM10 输入→列表→显示） */
  const [marks, setMarks] = useState<MediaMark[]>([])
  const [picked, setPicked] = useState<number[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const floatRef = useRef<HTMLDivElement>(null)
  /**
   * 父组件的 onError 每次渲染都可能换引用；放进 ref，避免打开浮层时因依赖变化
   * 反复重拉列表（BUG-1274：标记列表闪烁 / 重复请求）。
   */
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  /**
   * BUG-1266：浮层 portal 到 body 后按视口定位。
   * 内联 absolute top-full 在来源行靠下时 bottom 会落到视口外（实测 1200x800 下
   * bottom=909 > 800、1024x768 下 bottom=1950 > 768），用户只看得到上半截。
   * 先算「下方可用空间够不够」，不够就翻到锚点上方；左右按视口钳制。
   */
  const [floatPos, setFloatPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const base = alt ? 'episode-source-alt-function-marks' : 'episode-source-function-marks'
  const tid = (name: string) => (alt ? `episode-source-alt-${name}` : `episode-source-${name}`)

  const current: WatermarkVerdict =
    verdict === WATERMARK_VERDICT_ORIGINAL || verdict === WATERMARK_VERDICT_DIRTY
      ? verdict
      : WATERMARK_VERDICT_UNKNOWN

  useLayoutEffect(() => {
    if (!open) {
      setFloatPos(null)
      return
    }
    const anchor = rootRef.current?.getBoundingClientRect()
    const float = floatRef.current?.getBoundingClientRect()
    if (!anchor || !float) return
    const gap = 4
    const pad = 8
    const below = window.innerHeight - anchor.bottom - gap - pad
    const above = anchor.top - gap - pad
    const placeBelow = below >= float.height || below >= above
    const maxHeight = Math.max(160, placeBelow ? below : above)
    const top = placeBelow
      ? anchor.bottom + gap
      : Math.max(pad, anchor.top - Math.min(float.height, maxHeight) - gap)
    const left = Math.min(
      Math.max(pad, anchor.left),
      Math.max(pad, window.innerWidth - float.width - pad),
    )
    setFloatPos({ left, top, maxHeight })
  }, [open])

  /** 点外面关闭（非模态，BUG-701）；Esc 同语义。浮层 portal 后两者都要判。 */
  useEffect(() => {
    if (!open) return
    const inside = (t: EventTarget | null): boolean =>
      t instanceof Node &&
      (rootRef.current?.contains(t) === true || floatRef.current?.contains(t) === true)
    const onDown = (e: MouseEvent) => {
      if (inside(e.target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    // 锚点随详情滚动时 fixed 浮层会脱离，滚动即关；浮层自身滚动不算。
    const onScroll = (e: Event) => {
      if (inside(e.target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  /** 打开时一次性拉「全部标记项 + 本 item 已挂」；纯读，零生成。 */
  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true)
    void Promise.all([listMarks(), getItemMarks(itemId)])
      .then(([all, mine]) => {
        if (!alive) return
        setMarks(all)
        setPicked(mine)
      })
      .catch((e: unknown) => {
        if (alive) onErrorRef.current(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, itemId])

  const markVerdict = useCallback(
    (next: WatermarkVerdict) => {
      setBusy(true)
      void patchMediaItem(itemId, { watermarkVerdict: next })
        .then(() => {
          onChanged()
          setOpen(false)
        })
        .catch((e: unknown) => onErrorRef.current(e instanceof Error ? e.message : String(e)))
        .finally(() => setBusy(false))
    },
    [itemId, onChanged],
  )

  /** 勾选/取消一个标记：乐观更新，失败回滚并报原因。 */
  const toggleMark = useCallback(
    (markId: number) => {
      const prev = picked
      const next = prev.includes(markId) ? prev.filter((x) => x !== markId) : [...prev, markId]
      setPicked(next)
      setBusy(true)
      void setItemMarks(itemId, next)
        .then(() => onChanged())
        .catch((e: unknown) => {
          setPicked(prev)
          onErrorRef.current(e instanceof Error ? e.message : String(e))
        })
        .finally(() => setBusy(false))
    },
    [itemId, picked, onChanged],
  )

  /** 输入 → 新建（重名幂等）→ 刷新列表 → 自动勾选 → 落库。 */
  const addMark = useCallback(() => {
    const name = input.trim()
    if (!name || busy) return
    setBusy(true)
    void createMark(name)
      .then(async (r) => {
        const all = await listMarks()
        setMarks(all)
        const next = picked.includes(r.id) ? picked : [...picked, r.id]
        setPicked(next)
        await setItemMarks(itemId, next)
        setInput('')
        onChanged()
      })
      .catch((e: unknown) => onErrorRef.current(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }, [input, busy, itemId, picked, onChanged])

  const verdictButton = (
    next: WatermarkVerdict,
    key: 'original' | 'dirty' | 'clear',
    labelKey: string,
    tone: string,
  ) => (
    <button
      type="button"
      data-testid={tid(`verdict-${key}`)}
      data-verdict={next}
      aria-pressed={current === next}
      disabled={busy}
      onClick={() => markVerdict(next)}
      /* BUG-1274：浮层内按钮 ≤28px 高（h-7）、11px 字，禁止 36px 大按钮换行。 */
      className={`h-7 rounded border px-2 text-[11px] disabled:opacity-50 ${tone} ${
        current === next ? 'ring-1 ring-accent/50' : ''
      }`}
    >
      {t(labelKey)}
    </button>
  )

  const pickedMarks = marks.filter((m) => picked.includes(m.id))

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        data-testid={base}
        data-verdict={current}
        aria-expanded={open}
        aria-controls={`${base}-float`}
        onClick={() => setOpen((v) => !v)}
        /* BUG-1271/WM8：与同排「在 TG 中查看 / 在浏览器打开 / 切为主版本」
           使用同一尺寸 token，禁止单独 min-h-9（实测 36px vs 21px 同排错位）。
           三态只改配色，不改几何。 */
        className={`inline-flex items-center gap-1 rounded border border-border-subtle/70 px-1.5 py-0.5 text-[10px] hover:bg-surface-2 hover:text-fg-mid ${
          current === WATERMARK_VERDICT_DIRTY
            ? 'border-rose-500/60 text-rose-500'
            : current === WATERMARK_VERDICT_ORIGINAL
              ? 'border-emerald-500/60 text-emerald-500'
              : 'text-muted'
        }`}
      >
        {t('media.watermark.functionMarks')}
      </button>
      {open
        ? createPortal(
            <div
              ref={floatRef}
              id={`${base}-float`}
              data-testid={tid('mark-float')}
              style={{
                position: 'fixed',
                left: floatPos?.left ?? 0,
                top: floatPos?.top ?? 0,
                maxHeight: floatPos?.maxHeight ?? 420,
                overflowY: 'auto',
                visibility: floatPos ? 'visible' : 'hidden',
              }}
              /* BUG-1274：宽 280px、内距 8px；三段结构（判定 / 输入 / 列表）。 */
              className="z-50 w-[280px] rounded-md border border-border-subtle bg-surface p-2 shadow-lg"
              onClick={(e) => e.stopPropagation()}
            >
              {/* ① 判定：单选三态（watermarkVerdict） */}
              <p className="mb-1 text-[10px] uppercase tracking-wide text-muted">
                {t('media.watermark.verdictLabel')}
              </p>
              <div className="mb-2 flex flex-wrap gap-1">
                {verdictButton(
                  WATERMARK_VERDICT_ORIGINAL,
                  'original',
                  'media.watermark.markOriginal',
                  'border-emerald-500/50 text-emerald-500',
                )}
                {verdictButton(
                  WATERMARK_VERDICT_DIRTY,
                  'dirty',
                  'media.watermark.markDirty',
                  'border-rose-500/50 text-rose-500',
                )}
                {verdictButton(
                  WATERMARK_VERDICT_UNKNOWN,
                  'clear',
                  'media.watermark.clearMark',
                  'border-border-subtle text-muted',
                )}
              </div>

              {/* ② 标记：输入即建（WM10 输入 → 列表 → 显示） */}
              <p className="mb-1 text-[10px] uppercase tracking-wide text-muted">
                {t('media.watermark.customTags')}
              </p>
              <div className="mb-1 flex gap-1">
                <input
                  data-testid={tid('mark-input')}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addMark()
                    }
                  }}
                  placeholder={t('media.watermark.marksPlaceholder')}
                  className="h-7 min-w-0 flex-1 rounded border border-border-subtle bg-surface px-1.5 text-[11px] text-fg outline-none placeholder:text-muted focus:border-accent/60"
                />
                <button
                  type="button"
                  data-testid={tid('mark-submit')}
                  onClick={addMark}
                  disabled={busy || !input.trim()}
                  className="h-7 shrink-0 rounded border border-border-subtle px-2 text-[11px] text-fg-mid hover:bg-surface-2 disabled:opacity-50"
                >
                  {t('media.watermark.marksAdd')}
                </button>
              </div>

              {/* ③ 显示：已挂标记 chips（有才渲染，不占空白） */}
              {pickedMarks.length > 0 ? (
                <div data-testid={tid('mark-picked')} className="mb-1 flex flex-wrap gap-1">
                  {pickedMarks.map((m) => (
                    <span
                      key={m.id}
                      data-testid={tid(`mark-chip-${m.id}`)}
                      className="rounded border border-accent/40 bg-accent/10 px-1 py-0.5 text-[10px] text-accent"
                    >
                      {m.name}
                    </span>
                  ))}
                </div>
              ) : null}

              {/* 列表：预设之外的标记项全集，多选 */}
              <div
                data-testid={tid('mark-list')}
                data-loading={loading ? '1' : '0'}
                className="max-h-40 overflow-y-auto rounded border border-border-subtle/60"
              >
                {marks.length === 0 ? (
                  <p className="px-2 py-1.5 text-[11px] text-muted">
                    {loading ? t('media.watermark.marksLoading') : t('media.watermark.marksEmpty')}
                  </p>
                ) : (
                  marks.map((m) => {
                    const on = picked.includes(m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={tid(`mark-item-${m.id}`)}
                        data-mark-id={m.id}
                        aria-pressed={on}
                        disabled={busy}
                        onClick={() => toggleMark(m.id)}
                        className={`flex h-7 w-full items-center justify-between px-2 text-[11px] hover:bg-surface-2 disabled:opacity-50 ${
                          on ? 'text-accent' : 'text-fg-mid'
                        }`}
                      >
                        <span className="truncate">{m.name}</span>
                        <span className="ml-1 shrink-0 tabular-nums text-[10px] text-muted">
                          {on ? '✓' : (m.itemCount ?? 0)}
                        </span>
                      </button>
                    )
                  })
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
