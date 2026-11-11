import * as React from 'react'
import { HelpCircle } from 'lucide-react'
import { cn } from '../../lib/utils'

/**
 * ★ BUG-928（用户 2026-11-11：「?圈点击没有提示. 这是完全的实现错误,
 *   如果有应该提示, 如果没有不应该有 ? 圈.」）
 *
 * 问题现场：带圈 `?` 只是把说明写在 `title` / `aria-label` 上 ——
 * 前者是**原生悬停提示**（要 hover 近 1 秒、点击不触发，WebView 里更不稳），
 * 后者只服务读屏。于是入口承诺「点了能看到说明」，实际点了什么都不发生。
 *
 * 唯一形态（模板内定义，不允许各处再写裸 `title` 冒充说明入口）：
 * - `<button>` + `aria-expanded`，点击开合；
 * - 浮层 `role="tooltip"` 用 `position: fixed` 定位到按钮下方（避让滚动容器
 *   `overflow-y-auto` 的裁剪——弹窗 body 就是滚动容器，`absolute` 浮层会被裁掉）；
 * - Esc / 点浮层外面关闭；浮层本身可聚焦，但不再嵌套交互控件。
 *
 * 尺寸：热区 20×20（≥ 最小点击区），图标 lucide 14px（`page-structure-standard.md` §4）。
 */
export interface HelpDotProps {
  /** 浮层正文（必填：没有说明就不该出现 `?` 圈） */
  text: string
  /** 按钮上的 testid；浮层固定为 `${testId}-tip` */
  testId: string
  /** 读屏名称（默认取 text 首句） */
  label?: string
  className?: string
  /** 浮层对齐方向：默认右对齐按钮右缘（表头/行尾都在右侧） */
  align?: 'left' | 'right'
}

export function HelpDot({ text, testId, label, className, align = 'right' }: HelpDotProps) {
  const btnRef = React.useRef<HTMLButtonElement>(null)
  const tipRef = React.useRef<HTMLSpanElement>(null)
  const [open, setOpen] = React.useState(false)
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null)

  const place = React.useCallback(() => {
    const el = btnRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const width = 288 // w-72：与浮层宽度保持一致，用于左右对齐
    const left = align === 'right' ? r.right - width : r.left
    /**
     * 纵向也要夹：按钮贴近视口底部时，`r.bottom + 6` 会把浮层顶出屏幕
     * （实测「顺序」区的 ? 在被滚动体推到上沿/下沿时浮层 top 为负）。
     * 有实测高度就按高度翻转，没有就先放下方、下一帧再校正。
     */
    const h = tipRef.current?.offsetHeight ?? 0
    let top = r.bottom + 6
    if (h > 0 && top + h > window.innerHeight - 8) {
      const above = r.top - 6 - h
      top = above >= 8 ? above : Math.max(8, window.innerHeight - 8 - h)
    }
    setPos({
      top,
      // 夹在视口内，避免长说明贴边被截
      left: Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8)),
    })
  }, [align])

  React.useEffect(() => {
    if (!open) return
    place()
    const onDown = (e: MouseEvent) => {
      const el = btnRef.current
      const tip = document.querySelector(`[data-testid="${testId}-tip"]`)
      const t = e.target as Node | null
      if (el && t && (el.contains(t) || (tip && tip.contains(t)))) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      /**
       * 浮层**拥有** Esc：先关浮层，不连带关掉承载它的弹窗。
       * `Dialog` 的 Esc 监听在 `window` 冒泡阶段（`ui/dialog.tsx`），而两个监听器
       * 谁是"后注册"并不由这里决定 —— 所以本监听必须挂在 **document 捕获阶段**，
       * 靠 `stopPropagation()` 抢在弹窗之前把它吃掉（实测不加就是"按 Esc 整个弹窗消失"）。
       */
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, place, testId])

  /**
   * 浮层挂载后有了真实高度 ⇒ 再定位一次（翻转/贴底校正）。
   * 依赖取 `pos` 的两个标量而不是对象，避免 setPos 新对象触发无限循环：
   * 第二遍算出的值与第一遍相同时不会再次进入。
   */
  React.useLayoutEffect(() => {
    if (open) place()
  }, [open, place, pos?.top, pos?.left])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={label ?? text}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex h-5 w-5 shrink-0 cursor-help items-center justify-center rounded-full text-muted transition-colors hover:bg-surface-2 hover:text-fg-mid',
          open && 'bg-surface-2 text-fg-mid',
          className,
        )}
        data-testid={testId}
        data-open={open ? 'true' : 'false'}
      >
        <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {open && pos ? (
        <span
          ref={tipRef}
          role="tooltip"
          className="fixed z-[60] w-72 rounded-md border border-border-subtle bg-surface px-2.5 py-2 text-[12px] leading-relaxed text-fg-mid shadow-lg"
          style={{ top: pos.top, left: pos.left }}
          data-testid={`${testId}-tip`}
        >
          {text}
        </span>
      ) : null}
    </>
  )
}
