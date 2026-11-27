import { useEffect, useState } from 'react'
import { useTranslation } from '../i18n'
import { setWindowAlwaysOnTop, windowAlwaysOnTop } from '../api/tauri'

interface Props {
  /** 左侧标题文本 */
  title: string
}

/** 浏览器预览/单元测试场景：未注入 Tauri 时返回 false */
function detectTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function TitleBar({ title }: Props) {
  const { t } = useTranslation()
  const [maximized, setMaximized] = useState(false)
  const [tauri, setTauri] = useState(false)
  // BUG-1121 / 第6点：窗口置顶钉子上移到标题栏（PotPlayer 式），全局常驻。
  // 状态只认壳命令回读；浏览器调试态仅保留本地可观测值，不误报桌面能力。
  const [pinned, setPinned] = useState(false)
  const [pinHint, setPinHint] = useState<string | null>(null)

  useEffect(() => {
    if (!detectTauri()) return
    setTauri(true)
    let unlisten: (() => void) | undefined
    let cancelled = false
    void windowAlwaysOnTop().then(setPinned).catch(() => {})
    ;(async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        const win = getCurrentWindow()
        win.isMaximized().then(setMaximized).catch(() => {})
        win
          .onResized(() => {
            if (cancelled) return
            win.isMaximized().then(setMaximized).catch(() => {})
          })
          .then((fn) => (unlisten = fn))
          .catch(() => {})
      } catch {
        // Tauri 不可用（浏览器预览等），保持按钮可见但无操作
      }
    })()
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  const handleMinimize = () => {
    if (!tauri) return
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
      getCurrentWindow().minimize().catch(() => {})
    })
  }

  const handleToggleMax = () => {
    if (!tauri) return
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
      const win = getCurrentWindow()
      win
        .isMaximized()
        .then((m) => (m ? win.unmaximize() : win.maximize()))
        .catch(() => {})
    })
  }

  const handleClose = () => {
    if (!tauri) return
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
      getCurrentWindow().close().catch(() => {})
    })
  }

  const handleTogglePin = () => {
    if (!tauri) {
      if (import.meta.env.DEV) {
        const next = !pinned
        setPinned(next)
        ;(window as unknown as Record<string, unknown>).__debugWindowPin = next
      } else {
        setPinHint('仅桌面版支持置顶')
      }
      return
    }
    const next = !pinned
    void setWindowAlwaysOnTop(next)
      .then((actual) => {
        setPinned(actual)
        setPinHint(null)
      })
      .catch(() => setPinHint('置顶切换失败'))
  }

  return (
    <div
      className="titlebar"
      onDoubleClick={handleToggleMax}
      data-tauri={tauri ? 'true' : 'false'}
    >
      <span className="truncate text-xs font-medium tracking-wide text-fg-soft">
        {title}
      </span>
      <div className="ml-auto flex h-full">
        {/*
         * BUG-1203 / 用户拍板选项①：置顶钉子移入**窗口控制组**，在最左（PotPlayer 式），
         * 不再与标题同组。旧实现把 46×40 的按钮紧挨标题，整块 accent 激活底色压住
         * `Orig Hub` 标题；移入右侧控制组后与最小化/最大化/关闭同一视觉行，互不遮挡。
         */}
        <button
          type="button"
          className={`titlebar-btn ${pinned ? 'titlebar-btn-active' : ''}`}
          title={pinHint ?? (pinned ? t('player.unpin') : t('player.pin'))}
          aria-label={pinned ? t('player.unpin') : t('player.pin')}
          aria-pressed={pinned}
          data-testid="titlebar-pin"
          data-active={pinned ? '1' : '0'}
          onClick={handleTogglePin}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="17" x2="12" y2="22" />
            <path d="M5 17h14l-1.5-2.5V7l1-3H5.5l1 3v7.5L5 17z" />
          </svg>
        </button>
        <button className="titlebar-btn" title={t('ui.titleBar.minimize')} onClick={handleMinimize}>
          <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor">
            <rect x="0" y="5.2" width="12" height="1.6" rx="0.8" />
          </svg>
        </button>
        <button
          className="titlebar-btn"
          title={maximized ? t('ui.titleBar.restore') : t('ui.titleBar.maximize')}
          onClick={handleToggleMax}
        >
          {maximized ? (
            <svg
              width="11"
              height="11"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
            >
              <rect x="3.4" y="3.4" width="7" height="7" rx="1" />
              <path d="M8.4 3.4V2.6a1.2 1.2 0 0 0-1.2-1.2H2.6A1.2 1.2 0 0 0 1.4 2.6v4.6a1.2 1.2 0 0 0 1.2 1.2h.8" />
            </svg>
          ) : (
            <svg
              width="11"
              height="11"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
            >
              <rect x="1.4" y="1.4" width="9.2" height="9.2" rx="1" />
            </svg>
          )}
        </button>
        <button
          className="titlebar-btn titlebar-btn-close"
          title={t('ui.titleBar.close')}
          onClick={handleClose}
        >
          <svg
            width="11"
            height="11"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          >
            <path d="M2 2l8 8M10 2l-8 8" />
          </svg>
        </button>
      </div>
    </div>
  )
}
