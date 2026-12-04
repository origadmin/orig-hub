import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from '../../i18n'
import {
  WATERMARK_VERDICT_DIRTY,
  WATERMARK_VERDICT_ORIGINAL,
  WATERMARK_VERDICT_UNKNOWN,
  createMark,
  deleteMark,
  getItemMarks,
  listMarks,
  patchMediaItem,
  setItemMarks,
  type MediaMark,
  type WatermarkVerdict,
} from '../../api/media'

/**
 * BUG-1254 / 1272 / 1274（WM4 / WM9 / WM10 / WM11）：来源行「功能标记入口」。
 *
 * 浮层承载**两个互不相干的体系**：
 *   1. 判定（`watermarkVerdict` 三态，单选）——「一眼见真」徽标与全域筛选的唯一真源；
 *   2. 标记（`media_mark`，多选）——用户自定义标记项：输入 → 列表 → 显示。
 *
 * WM10 推翻 WM4 的「复用 media_tag」：标记与媒体库标签**零共享**（不同表、不同端点、
 * 不同入口）。本组件不得出现 `TagPicker` / `listTags` / `setItemTags` / `media_tag`。
 * WM9 继续有效：标记浮层不承载媒体库标签。
 *
 * WM11（BUG-1274 NG 复报，2026-12-04 用户第四轮）修四件事：
 *   ① **单一显示**：删掉「已挂 chips」区 —— 它和下方列表渲染同一批标记（用户截图
 *      「VVV 出现了双重渲染，下面的才是正常的」）。列表行尾的 ✓ 就是唯一显示，
 *      不再另开一块「上面的框」重复同一事实（status-presentation.md §4）。
 *   ② **输入区可读**：标题从「自定义标记」改成「标记」，并写明「新建」语义；
 *      输入框常驻说明，避免用户问「上面的框有什么作用」。
 *   ③ **可删除**：列表行尾给「删除该项」——与「从本条移除」是两个不同动作，
 *      删除标记项会影响所有挂了它的条目，故二次确认。
 *   ④ **误输入有反馈**：空 / 超长 / 重名 都内联提示，不再静默无反应。
 *
 * 主源/备用源都渲染同一个组件、只换 `alt` 后缀 ⇒ 主备同口径是物理保证，不是约定。
 */
/** 与后端 `MAX_MARK_CHARS` 同值（orig-media/src/media.rs）；超长由前端先拦。 */
const MAX_MARK_CHARS = 64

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
  /** WM11：误输入内联提示（空/超长/重名），空串 = 无提示。 */
  const [inputError, setInputError] = useState('')
  /** WM11：删除标记项的二次确认目标（id）；null = 无确认在途。 */
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const floatRef = useRef<HTMLDivElement>(null)
  /**
   * 父组件的 onError 每次渲染都可能换引用；放进 ref，避免打开浮层时因依赖变化
   * 反复重拉列表（BUG-1274：标记列表闪烁 / 重复请求）。
   */
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  /** NG 修复：onChanged 每次渲染都换引用，自愈 effect 不能把它当依赖（会反复重跑）。 */
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  /** 每个 item 只自愈一次；itemId 变化才允许再次尝试。 */
  const repairedRef = useRef<number | null>(null)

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

  /**
   * 挂载与每次打开时拉「全部标记项 + 本 item 已挂」；纯读，零生成。
   * WM12 / BUG-1279：挂载也要拉，因为来源行常驻摘要在浮层关闭时就要显示标记名；
   * 不能只在 open 时读，否则互斥清 verdict 后用户关掉浮层完全看不到自定义标记。
   */
  useEffect(() => {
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

  /**
   * BUG-1279 NG（WM13）：存量脏数据自愈。
   * 旧「正交可共存」时期留下 `markIds.length > 0 && watermarkVerdict != UNKNOWN` 的 item；
   * 只靠写入时清 verdict 救不了「用户一打开就看到原厂·优质」。读回后若仍在冲突态，
   * 主动 PATCH verdict=UNKNOWN 并走既有刷新链，徽标随即消失、来源行摘要成为唯一状态。
   * 每个 itemId 只做一次，且 onChanged 收进 ref，避免父组件每次渲染重触发。
   */
  useEffect(() => {
    if (loading || picked.length === 0 || current === WATERMARK_VERDICT_UNKNOWN) return
    if (repairedRef.current === itemId) return
    repairedRef.current = itemId
    void patchMediaItem(itemId, { watermarkVerdict: WATERMARK_VERDICT_UNKNOWN })
      .then(() => onChangedRef.current())
      .catch((e: unknown) => onErrorRef.current(e instanceof Error ? e.message : String(e)))
  }, [loading, picked, current, itemId])

  /**
   * WM12 / BUG-1279：verdict（内置三态）与自定义标记**互斥**。
   * 点 verdict ⇒ 先写 verdict（用户直接点的那一类），成功后清空本条自定义标记。
   * 两次写非单事务，故先写主动作、成功后写被排他的另一类；任一步失败回滚并报原因。
   */
  const markVerdict = useCallback(
    (next: WatermarkVerdict) => {
      setBusy(true)
      const prevPicked = picked
      void patchMediaItem(itemId, { watermarkVerdict: next })
        .then(async () => {
          // 有已挂自定义标记才需要清；本来就没有则不发多余写请求。
          if (prevPicked.length > 0) {
            await setItemMarks(itemId, [])
            setPicked([])
          }
          onChanged()
          setOpen(false)
        })
        .catch((e: unknown) => onErrorRef.current(e instanceof Error ? e.message : String(e)))
        .finally(() => setBusy(false))
    },
    [itemId, picked, onChanged],
  )

  /**
   * 勾选/取消一个标记：乐观更新，失败回滚并报原因。
   * WM12 / BUG-1279：互斥不变量是「只要最终还有自定义标记，verdict 必须为 UNKNOWN」，
   * 不再局限 0→≥1——存量共存态里点已挂标记属于「保留标记、清 verdict」，不是取消。
   * 只有真正取消到 0 时才不动 verdict（无法知道原判定，保持 UNKNOWN）。
   */
  const toggleMark = useCallback(
    (markId: number) => {
      const prev = picked
      // BUG-1279 NG：已挂标记 + 非 UNKNOWN verdict 是存量冲突态；用户点它要修冲突，
      // 不能按普通「已选中再点=取消」处理，否则 V 会消失而原厂徽标仍在。
      const legacyConflict = prev.includes(markId) && current !== WATERMARK_VERDICT_UNKNOWN
      const next = legacyConflict
        ? prev
        : prev.includes(markId)
          ? prev.filter((x) => x !== markId)
          : [...prev, markId]
      setPicked(next)
      setBusy(true)
      void setItemMarks(itemId, next)
        .then(async () => {
          if (next.length > 0 && current !== WATERMARK_VERDICT_UNKNOWN) {
            await patchMediaItem(itemId, { watermarkVerdict: WATERMARK_VERDICT_UNKNOWN })
          }
          onChanged()
        })
        .catch((e: unknown) => {
          setPicked(prev)
          onErrorRef.current(e instanceof Error ? e.message : String(e))
        })
        .finally(() => setBusy(false))
    },
    [itemId, picked, current, onChanged],
  )

  /**
   * 输入 → 校验 → 新建（重名幂等）→ 刷新列表 → 自动勾选 → 落库。
   *
   * WM11：三条误输入必须先拦下并**说明原因**，不能点了「添加」毫无反应：
   * 空、超长（>64，后端同样拒）、与已有标记重名（大小写/空白归一后比较，
   * 后端 `lower(name)` 去重，前端先提示避免「点了没变」的错觉）。
   */
  const addMark = useCallback(() => {
    const name = input.trim()
    if (busy) return
    if (!name) {
      setInputError(t('media.watermark.marksErrEmpty'))
      return
    }
    if (name.length > MAX_MARK_CHARS) {
      setInputError(t('media.watermark.marksErrTooLong', { max: MAX_MARK_CHARS }))
      return
    }
    const dup = marks.find((m) => m.name.trim().toLowerCase() === name.toLowerCase())
    if (dup) {
      // 已存在 ⇒ 不新建，直接勾到本条上（幂等：用户的意图是「给这条打这个标记」）
      setInputError('')
      // 已挂但 verdict 非 0（存量冲突）也必须走 toggleMark 的修复分支。
      if (!picked.includes(dup.id) || current !== WATERMARK_VERDICT_UNKNOWN) toggleMark(dup.id)
      setInput('')
      return
    }
    setInputError('')
    setBusy(true)
    void createMark(name)
      .then(async (r) => {
        const all = await listMarks()
        setMarks(all)
        const next = picked.includes(r.id) ? picked : [...picked, r.id]
        setPicked(next)
        await setItemMarks(itemId, next)
        // WM12 / BUG-1279 NG：新建即勾选，只要最终仍有标记就清 verdict（含存量冲突态）。
        if (next.length > 0 && current !== WATERMARK_VERDICT_UNKNOWN) {
          await patchMediaItem(itemId, { watermarkVerdict: WATERMARK_VERDICT_UNKNOWN })
        }
        setInput('')
        onChanged()
      })
      .catch((e: unknown) => onErrorRef.current(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }, [input, busy, itemId, picked, current, marks, toggleMark, onChanged, t])

  /**
   * WM11：删除标记项（全局，影响所有挂了它的条目）——二次确认后才真删。
   * 「从本条移除」是列表行的勾选切换，两者语义不同，不合并成一个按钮。
   */
  const removeMark = useCallback(
    (markId: number) => {
      setBusy(true)
      void deleteMark(markId)
        .then(async () => {
          const [all, mine] = await Promise.all([listMarks(), getItemMarks(itemId)])
          setMarks(all)
          setPicked(mine)
          setConfirmDelete(null)
          onChanged()
        })
        .catch((e: unknown) => onErrorRef.current(e instanceof Error ? e.message : String(e)))
        .finally(() => setBusy(false))
    },
    [itemId, onChanged],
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
      {/* WM12 / BUG-1279：来源行常驻摘要——浮层关闭时唯一显示面；展开时隐藏，避免与列表双显示。 */}
      {!open && pickedMarks.length > 0 ? (
        <span
          data-testid={tid('mark-picked-inline')}
          data-mark-ids={pickedMarks.map((m) => m.id).join(',')}
          title={pickedMarks.map((m) => m.name).join(' · ')}
          className="max-w-[160px] truncate text-[10px] leading-none text-accent"
        >
          {pickedMarks.map((m) => m.name).join(' · ')}
        </span>
      ) : null}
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

              {/* ② 标记：输入 → 列表 → 显示（WM11：显示只有列表一处，不再另开 chips 区） */}
              <div className="mb-1 flex items-baseline gap-1">
                <p className="text-[10px] uppercase tracking-wide text-muted">
                  {t('media.watermark.marksLabel')}
                </p>
                {/* WM11：已挂数量作为**计数**（不是重复渲染），让人不扫列表也知道状态 */}
                <span
                  data-testid={tid('mark-picked-count')}
                  data-count={pickedMarks.length}
                  className="text-[10px] tabular-nums text-accent"
                >
                  {pickedMarks.length > 0 ? t('media.watermark.marksPicked', { n: pickedMarks.length }) : ''}
                </span>
              </div>
              <div className="mb-1 flex gap-1">
                <input
                  data-testid={tid('mark-input')}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value)
                    if (inputError) setInputError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addMark()
                    }
                  }}
                  maxLength={MAX_MARK_CHARS}
                  placeholder={t('media.watermark.marksPlaceholder')}
                  aria-invalid={inputError ? 'true' : 'false'}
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
              {/* WM11：误输入必须当场说明，不允许「点了没反应」 */}
              {inputError ? (
                <p
                  data-testid={tid('mark-input-error')}
                  role="alert"
                  className="mb-1 rounded border border-rose-500/40 bg-rose-500/[0.08] px-1.5 py-1 text-[10px] leading-relaxed text-rose-500"
                >
                  {inputError}
                </p>
              ) : null}

              {/* ③ 显示 + 勾选 + 删除：列表是标记的唯一呈现面 */}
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
                    const confirming = confirmDelete === m.id
                    return (
                      <div
                        key={m.id}
                        className="flex h-7 w-full items-center hover:bg-surface-2"
                        data-testid={tid(`mark-row-${m.id}`)}
                      >
                        <button
                          type="button"
                          data-testid={tid(`mark-item-${m.id}`)}
                          data-mark-id={m.id}
                          aria-pressed={on}
                          disabled={busy}
                          onClick={() => toggleMark(m.id)}
                          title={on ? t('media.watermark.markDetach') : t('media.watermark.markAttach')}
                          className={`flex h-full min-w-0 flex-1 items-center justify-between px-2 text-[11px] disabled:opacity-50 ${
                            on ? 'text-accent' : 'text-fg-mid'
                          }`}
                        >
                          <span className="truncate">{m.name}</span>
                          <span className="ml-1 shrink-0 tabular-nums text-[10px] text-muted">
                            {on ? '✓' : (m.itemCount ?? 0)}
                          </span>
                        </button>
                        {/* WM11：删除标记项（全局）——二次确认，防误删 */}
                        {confirming ? (
                          <button
                            type="button"
                            data-testid={tid(`mark-del-confirm-${m.id}`)}
                            disabled={busy}
                            onClick={() => removeMark(m.id)}
                            className="mr-1 h-5 shrink-0 rounded border border-rose-500/50 px-1 text-[10px] text-rose-500 hover:bg-rose-500/10 disabled:opacity-50"
                          >
                            {t('media.watermark.markDeleteConfirm')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-testid={tid(`mark-del-${m.id}`)}
                            disabled={busy}
                            aria-label={t('media.watermark.markDelete')}
                            title={t('media.watermark.markDelete')}
                            onClick={() => setConfirmDelete(m.id)}
                            className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[11px] text-muted hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-50"
                          >
                            ×
                          </button>
                        )}
                      </div>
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
