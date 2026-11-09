import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export interface DialogShellProps {
  /** 对话框标题：用于关闭按钮的 aria-label（与「关闭」拼装），不重复渲染可见标题。 */
  title?: string
  onClose: () => void
  /**
   * 遮罩是否可点关闭；默认 false。
   * 本原语的遮罩**从不绑定 onClick**（BUG-560：点面板外一律不得关闭），
   * 该值仅以 data-dialog-overlay-closable 标记契约，供验收/调试读取。
   */
  overlayClosable?: boolean
  /** 遮罩根节点 data-testid。 */
  testId?: string
  /** 面板（定位壳）根节点 data-testid。 */
  panelTestId?: string
  /** 底部动作区（可选）。 */
  footer?: ReactNode
  children: ReactNode
  /** 自定义 Esc 行为；默认调用 onClose（如「有确认条先撤确认」）。 */
  onEscape?: () => void
  /** 视觉定制：各弹窗沿用原有外观，关闭契约由本原语统一。 */
  overlayClassName?: string
  shellClassName?: string
  footerClassName?: string
  closeButtonClassName?: string
  closeAriaLabel?: string
  /** 关闭按钮主 testid，默认 dialog-close。 */
  closeTestId?: string
  /** 兼容旧 testid：以别名 span 挂在关闭按钮内，DOM click 冒泡即关闭。 */
  closeAliases?: string[]
}

const OVERLAY = 'fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6'
const SHELL = 'w-full max-w-md'
const FOOTER = 'mt-3 flex items-center justify-between gap-2'
const CLOSE_BTN =
  'absolute right-3 top-3 z-30 flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg-mid focus:outline-none focus:ring-2 focus:ring-accent'

/**
 * 所有模态弹窗的**唯一外壳原语**（BUG-560）。
 *
 * 关闭只走三条路：① 标题行右上角必现的可见 ✕（data-testid="dialog-close"）；
 * ② Esc 键；③ 业务方自己的显式文字按钮（footer / children 内）。
 *
 * 遮罩层 `fixed inset-0` **不绑定任何 onClick**：过去每个弹窗各写一套
 * `onClick={onClose}` / `e.target === e.currentTarget` 守卫，点遮罩就误关，
 * 且两套守卫语义并存。这里统一收口为「点面板外一律不关」，杜绝误触，
 * 同时保证 Esc、✕、显式按钮三条关闭路径始终可用（不出现关不掉的回归）。
 */
export function DialogShell(props: DialogShellProps) {
  const {
    title,
    onClose,
    overlayClosable = false,
    testId,
    panelTestId,
    footer,
    children,
    onEscape,
    overlayClassName = OVERLAY,
    shellClassName = SHELL,
    footerClassName = FOOTER,
    closeButtonClassName = CLOSE_BTN,
    closeAriaLabel,
    closeTestId = 'dialog-close',
    closeAliases = [],
  } = props

  useEffect(() => {
    const handler = onEscape ?? onClose
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handler()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, onEscape])

  return (
    <div
      className={overlayClassName}
      data-testid={testId}
      data-dialog-overlay-closable={overlayClosable ? 'true' : 'false'}
    >
      <div className={`relative ${shellClassName}`} data-testid={panelTestId}>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeAriaLabel ?? (title ? `关闭 ${title}` : '关闭')}
          className={closeButtonClassName}
          data-testid={closeTestId}
        >
          <X className="h-4 w-4" aria-hidden />
          {closeAliases.map((alias) => (
            <span key={alias} data-testid={alias} className="absolute inset-0" aria-hidden />
          ))}
        </button>
        {children}
        {footer ? <div className={footerClassName}>{footer}</div> : null}
      </div>
    </div>
  )
}
