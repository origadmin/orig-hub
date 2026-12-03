import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from '../../i18n'
import {
  WATERMARK_VERDICT_DIRTY,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_UNKNOWN,
  createTag,
  getItemTags,
  listTags,
  patchMediaItem,
  setItemTags,
  type MediaTag,
  type WatermarkVerdict,
} from '../../api/media'
import { TagPicker } from './TagManagerDialog'

/**
 * BUG-1254（WM4/WM7）：来源行「功能标记入口」。
 *
 * 替换原 `episode-source-mark-dirty` 写死标脏按钮。两件正交的事共用一个入口：
 *   1. `watermarkVerdict` 三态（0 未标 / 1 原厂 / 2 脏）——「一眼见真」徽标与全域
 *      筛选的唯一真源，写 `PATCH /api/media/items/:id`；
 *   2. 自定义 `media_tag`（名称 + 颜色，可挂多个）——复用现成 `media_tag` /
 *      `media_item_tag`，不另建表，写 `PUT /api/media/items/:id/tags`。
 *
 * 主源/备用源都渲染同一个组件、只换 `alt` 后缀 ⇒ 主备同口径是物理保证，不是约定。
 * 写 verdict 不碰 tag、写 tag 不碰 verdict（规格 §6.2 正交判据）。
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
  const [tags, setTags] = useState<MediaTag[]>([])
  const [picked, setPicked] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const base = alt ? 'episode-source-alt-function-marks' : 'episode-source-function-marks'
  const tid = (name: string) => (alt ? `episode-source-alt-${name}` : `episode-source-${name}`)

  const current: WatermarkVerdict =
    verdict === WATERMARK_VERDICT_ORIGINAL || verdict === WATERMARK_VERDICT_DIRTY
      ? verdict
      : WATERMARK_VERDICT_UNKNOWN

  /** 打开浮层才读标签：纯读路径零生成、零轮询（M5 / BUG-1251 只读纪律）。 */
  useEffect(() => {
    if (!open) return
    let alive = true
    void Promise.all([listTags(), getItemTags(itemId)])
      .then(([all, ids]) => {
        if (!alive) return
        setTags(all)
        setPicked(ids)
      })
      .catch((e: unknown) => {
        if (alive) onError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [open, itemId, onError])

  /** 点外面关闭（非模态，BUG-701）；Esc 同语义。 */
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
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

  const applyTags = useCallback(() => {
    setBusy(true)
    void setItemTags(itemId, picked)
      .then(() => {
        onChanged()
        setOpen(false)
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }, [itemId, picked, onChanged, onError])

  const createLocal = useCallback(
    async (name: string): Promise<number | null> => {
      try {
        const r = await createTag(name)
        setTags(await listTags())
        return r.id
      } catch (e) {
        onError(e instanceof Error ? e.message : String(e))
        return null
      }
    },
    [onError],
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
        className={`inline-flex min-h-9 items-center gap-1 rounded border px-2 py-1 text-[12px] ${
          current === WATERMARK_VERDICT_DIRTY
            ? 'border-rose-500/60 text-rose-500'
            : current === WATERMARK_VERDICT_ORIGINAL
              ? 'border-emerald-500/60 text-emerald-500'
              : 'border-border-subtle/70 text-muted hover:bg-surface-2 hover:text-fg-mid'
        }`}
      >
        {t('media.watermark.functionMarks')}
      </button>
      {open ? (
        <div
          id={`${base}-float`}
          data-testid={tid('mark-float')}
          className="absolute right-0 top-full z-40 mt-1 w-64 rounded-md border border-border-subtle bg-surface p-2 shadow-lg"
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
          <div className="mt-2 border-t border-border-subtle pt-2">
            <p className="mb-1.5 text-[12px] text-muted">{t('media.watermark.customTags')}</p>
            <TagPicker tags={tags} selected={picked} onChange={setPicked} onCreate={createLocal} />
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                data-testid={tid('tags-apply')}
                disabled={busy}
                onClick={applyTags}
                className="min-h-9 rounded border border-accent/50 px-2 py-1 text-[12px] text-accent disabled:opacity-50"
              >
                {t('media.tag.apply')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
