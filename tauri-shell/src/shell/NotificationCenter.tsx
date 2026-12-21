import { useEffect, useRef, useState } from 'react'
import { Bell, X } from 'lucide-react'
import { useStore } from '../store/useStore'
import { useTranslation } from '../i18n'
import { copyToClipboard } from '../lib/env'
import {
  NOTIFICATION_KIND_DOT,
  NOTIFICATION_KIND_STYLE,
  type AppNotification,
} from '../store/notifications'

/**
 * 通知中心（BUG-942）：状态栏右下角的铃铛 + 查看列表，加上右下角 toast 弹窗栈。
 *
 * 设计约束（用户裁定「为了不影响样式」）：本组件**不进入任何布局流** —— 铃铛是状态栏里
 * 一颗 `shrink-0` 按钮，列表与 toast 栈都是 `fixed` 覆盖层，绝不撑高/改形任何现有栏。
 *
 * 数据模型：`store.notifications` 是「历史 + 持久状态」的唯一真源 —— 缺口状态 / TG 离线这类
 * 持久通知会一直留在里面，直到条件解除被 `dismissNotification`。右下角 toast 只是其中的
 * 「近期弹出」视图（由本地 `toastIds` 管理）；点卡片上的「清除」（或列表行）才真正从 store 消除。
 *
 * BUG-1050：本组件是**所有浮层反馈的唯一宿主**（E1）。卡片一律上下布局（E2）；
 * 错误卡片不吃 ttl、点击本体不清理、只有「清除」按钮删除（E3）。顶部 toast 已整块删除。
 */
export function NotificationCenter() {
  const notifications = useStore((s) => s.notifications)
  const dismiss = useStore((s) => s.dismissNotification)
  const clearAll = useStore((s) => s.clearNotifications)
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [toastIds, setToastIds] = useState<string[]>([])
  /** BUG-1054：已计时过的通知 id。effect 依赖 toastIds，若不用 ref 去重，
   *  ttl 到时移出后又会把仍在 store 的同一条判定为「新通知」重新加入 ⇒ 永不消失。
   *  BUG-1372：首次挂载时把 store 中已存在的通知记为已见 —— store 的通知长期保留，
   *  组件重新挂载时不得把旧通知当成新通知再次弹出 toast。 */
  const seenIds = useRef<Set<string> | null>(null)
  if (seenIds.current === null) {
    seenIds.current = new Set(notifications.map((n) => n.id))
  }

  // 维护「近期弹出」的 toast 视图：新通知进入；带 ttl 的到时移出视图（不删 store，铃铛里仍可查）；
  // 被显式删除（铃铛列表行 / 条件解除）的通知同步移出。
  // BUG-1054：不再有错误豁免 —— 右下角弹窗一律按 ttl 自动消失（错误无 ttl 时 store 已补默认值）。
  // 无 ttl 的常驻通知（带 actions 的状态型，如 TG 离线）不计时，留在 toast 直到条件解除。
  useEffect(() => {
    const seen = seenIds.current ?? (seenIds.current = new Set())
    const storeIds = notifications.map((n) => n.id)
    const added = notifications.filter((n) => !seen.has(n.id))
    if (added.length > 0) {
      for (const n of added) seen.add(n.id)
      setToastIds((prev) => [...prev, ...added.map((n) => n.id)])
      for (const n of added) {
        if (n.ttl && n.ttl > 0) {
          window.setTimeout(() => {
            setToastIds((prev) => prev.filter((id) => id !== n.id))
          }, n.ttl)
        }
      }
    }
    if (toastIds.some((id) => !storeIds.includes(id))) {
      setToastIds((prev) => prev.filter((id) => storeIds.includes(id)))
      for (const id of toastIds) if (!storeIds.includes(id)) seen.delete(id)
    }
  }, [notifications, toastIds])

  const unread = notifications.length
  const toastList = notifications.filter((n) => toastIds.includes(n.id))

  return (
    <>
      {/* 铃铛：状态栏右下角入口，带未读角标 */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={t('notifications.title')}
        className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-fg-mid"
        data-testid="notification-bell"
        data-slot="slot.notification"
        data-slot-order={7}
      >
        <Bell className="h-4 w-4" />
        {unread > 0 ? (
          <span
            className="absolute -right-1 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-medium leading-none text-white"
            data-testid="notification-badge"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>

      {/* 查看列表：点击铃铛展开的右下角浮层（固定定位，不进布局流） */}
      {open ? (
        <div
          className="fixed bottom-9 right-3 z-[120] w-80 max-w-[92vw] rounded-lg border border-border bg-surface shadow-xl"
          data-testid="notification-list"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span className="text-[12px] font-medium text-fg-strong">{t('notifications.title')}</span>
            <span className="flex shrink-0 items-center gap-1">
              {/*
               * BUG-1086：清除全部是「结束查看」语义 —— 清空后必须同时关闭面板，
               * 否则只剩一个空态文案的空弹窗（用户原话）。独立关闭按钮仍只关不删。
               */}
              <button
                type="button"
                onClick={() => { clearAll(); setOpen(false) }}
                className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                data-testid="notification-clear"
              >
                {t('notifications.clearAll')}
              </button>
              {/*
               * BUG-1055：面板必须有独立关闭出口 —— 此前只有铃铛 toggle 与「清除全部」，
               * 用户点开后除了再点铃铛（ toggle，易被当成「没反应」）没有明确的关闭按钮。
               * 本按钮只关面板（setOpen(false)），**不清任何通知**，与「清除全部」严格分工。
               */}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t('common.close')}
                title={t('common.close')}
                className="flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-fg-mid"
                data-testid="notification-panel-close"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          </div>
          <div className="max-h-80 overflow-y-auto py-1">
            {notifications.length === 0 ? (
              <p
                className="px-3 py-4 text-center text-[11px] text-muted"
                data-testid="notification-empty"
              >
                {t('notifications.empty')}
              </p>
            ) : (
              notifications.map((n) => (
                <ListRow key={n.id} n={n} onDismiss={() => dismiss(n.id)} />
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* toast 弹窗栈：右下角（固定定位，不进布局流）。瞬时就绪、常驻留列表。 */}
      {/*
        BUG-953：锚点必须与上方查看列表同为 `bottom-9` —— 底栏是 `h-8`（32px）状态栏，
        之前 toast 用 `bottom-3`（12px）整摞压在状态栏上，盖住下载读数与连接状态。
        BUG-1074：每张卡片提供主动关闭出口 —— 只从 toast 视图移出，不删 store
        （铃铛列表仍可查），与面板里的「删除 / 清除全部」严格分工。
      */}
      <div className="pointer-events-none fixed bottom-9 right-3 z-[110] flex w-80 max-w-[92vw] flex-col gap-2">
        {toastList.map((n) => (
          <ToastCard key={n.id} n={n} onClose={() => setToastIds((prev) => prev.filter((id) => id !== n.id))} />
        ))}
      </div>
    </>
  )
}

function ToastCard({ n, onClose }: { n: AppNotification; onClose: () => void }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  const d = new Date(n.createdAt)
  const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
  return (
    /*
     * BUG-1074（推翻 BUG-1054 的「不放清除按钮」）：右下角弹窗必须提供用户主动关闭出口。
     * 关闭只从 toast 视图移出（onClose），**不删 store** —— 铃铛列表仍可查这条通知；
     * 铃铛面板里的「删除 / 清除全部」才是真正清 store，两者严格分工。
     * BUG-1050 E2 保留：上下布局 —— 第一行类型圆点 + message；时间/detail 第二行；操作第三行。
     */
    <div
      className={`pointer-events-auto rounded-lg border px-3 py-2 shadow-lg ${NOTIFICATION_KIND_STYLE[n.kind]}`}
      data-testid="notification-toast"
      data-kind={n.kind}
      data-created-at={n.createdAt}
    >
      <div className="flex items-start gap-2">
        {/* BUG-953：实底后类型信号由圆点承担（此前靠 10% 透明底着色，浮层上不可读）。 */}
        <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${NOTIFICATION_KIND_DOT[n.kind]}`} />
        <span className="min-w-0 flex-1 break-words text-[12px] leading-snug">{n.message}</span>
        {/* BUG-1074：主动关闭按钮（testid 已登记在 ui-entry-baseline）。 */}
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          title={t('common.close')}
          className="-mr-1 -mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-fg-mid"
          data-testid="notification-toast-close"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-3.5 text-[11px] text-muted">
        <span className="font-mono" data-testid="notification-toast-time">{clock}</span>
        {n.detail ? <span className="min-w-0 break-words">{n.detail}</span> : null}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-3.5">
        {n.actions?.map((a) => (
          <button
            key={a.label}
            type="button"
            onClick={a.onClick}
            data-testid={a.testid}
            className="shrink-0 rounded bg-accent/15 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/25"
          >
            {a.label}
          </button>
        ))}
        {/*
          * BUG-384：诊断串在清除前始终可取（时间已在上行，原文即 message）。
          */}
        <button
          type="button"
          onClick={() => {
            void copyToClipboard(`[${new Date(n.createdAt).toISOString()}] ${n.message}`)
            setCopied(true)
          }}
          title={t('global.copyDiag')}
          className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2"
          data-testid="notification-toast-copy"
        >
          {copied ? t('global.copied') : t('global.copyDiag')}
        </button>
      </div>
    </div>
  )
}

function ListRow({ n, onDismiss }: { n: AppNotification; onDismiss: () => void }) {
  const { t } = useTranslation()
  return (
    <div
      className="flex items-start gap-2 px-3 py-2 hover:bg-surface-2/50"
      data-testid="notification-row"
    >
      <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${NOTIFICATION_KIND_DOT[n.kind]}`} />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] leading-snug text-fg-strong">{n.message}</p>
        {n.detail ? <p className="mt-0.5 text-[11px] text-muted">{n.detail}</p> : null}
        {n.actions && n.actions.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {n.actions.map((a) => (
              <button
                key={a.label}
                type="button"
                onClick={a.onClick}
                data-testid={a.testid}
                className="shrink-0 rounded bg-accent/15 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/25"
              >
                {a.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('notifications.delete')}
        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg-mid"
        data-testid="notification-row-dismiss"
      >
        {t('notifications.delete')}
      </button>
    </div>
  )
}
