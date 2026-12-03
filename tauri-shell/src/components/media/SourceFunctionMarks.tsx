import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from '../../i18n'
import {
  WATERMARK_VERDICT_DIRTY,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_UNKNOWN,
  patchMediaItem,
  type WatermarkVerdict,
} from '../../api/media'

/**
 * BUG-1254/1272（WM4/WM9）：来源行「功能标记入口」。
 *
 * 替换原 `episode-source-mark-dirty` 写死标脏按钮，只承载一件事：
 * `watermarkVerdict` 三态（0 未标 / 1 原厂 / 2 脏）——「一眼见真」徽标与全域
 * 筛选的唯一真源，写 `PATCH /api/media/items/:id`。
 *
 * WM9（用户 NG「标记 和标签 没有任何关系!!!」）撤回 WM7 的同入口范围：
 * 自定义 `media_tag` 不进本组件、不进本浮层，标签编辑只在 `ItemEditDialog` /
 * `SeriesEditPanel` 独立入口完成。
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
  const rootRef = useRef<HTMLDivElement>(null)
  const floatRef = useRef<HTMLDivElement>(null)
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
    const maxHeight = Math.max(120, placeBelow ? below : above)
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

  const markVerdict = useCallback(
    (next: WatermarkVerdict) => {
      setBusy(true)
      void patchMediaItem(itemId, { watermarkVerdict: next })
        .then(() => {
          onChanged()
          setOpen(false)
        })
        .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
        .finally(() => setBusy(false))
    },
    [itemId, onChanged, onError],
  )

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
      className={`min-h-9 rounded border px-2 py-1 text-[12px] disabled:opacity-50 ${tone} ${
        current === next ? 'ring-1 ring-accent/50' : ''
      }`}
    >
      {t(labelKey)}
    </button>
  )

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
                maxHeight: floatPos?.maxHeight ?? 360,
                overflowY: 'auto',
                visibility: floatPos ? 'visible' : 'hidden',
              }}
              className="z-50 w-64 rounded-md border border-border-subtle bg-surface p-2 shadow-lg"
              onClick={(e) => e.stopPropagation()}
            >
          <p className="mb-1.5 text-[12px] text-muted">{t('media.watermark.verdictLabel')}</p>
          <div className="flex flex-wrap gap-1">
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
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
