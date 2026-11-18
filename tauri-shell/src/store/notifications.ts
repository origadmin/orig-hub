/**
 * 通知中心数据模型（BUG-942）。
 *
 * 所有「通知类」信息（缺口状态 + 补缓存操作、TG 离线 + 重连、转码/缓存回执等）统一收敛到
 * 右下角 toast 弹窗 + 状态栏查看列表。通知不进入任何布局流（固定定位覆盖层），因此
 * 不改任何全局/顶部/底部栏的样式（用户裁定「为了不影响样式」）。
 *
 * 通知分两类：
 * - 瞬时（带 `ttl`）：右下角 toast 自定 ms 后自动消失，但仍留在铃铛列表作为历史。
 * - 常驻（无 `ttl`，sticky）：右下角 toast 也常驻，直到被手动消除或条件解除
 *   （如缺口补完、来源恢复）——仅用于带 `actions` 的状态型通知（如 TG 离线重连）。
 *
 * BUG-1054（推翻 BUG-1050 E3）：用户裁定右下角弹窗**一律自动消失**；错误类若调用方未给 ttl
 * 由 store 补默认 `DEFAULT_TOAST_TTL_MS`，不再恒常驻。
 * BUG-1074（推翻 BUG-1054 的「不放清除按钮」）：每张 toast 必须有主动关闭按钮；关闭只把它
 * 从右下角 toast 视图移出，不删 store。「删除 / 清除全部」只存在于铃铛面板。
 * 常驻（无 ttl）仅保留给带 actions 的状态通知。
 *
 * 每条通知可携带任意数量的 `actions`（按钮），实现「操作也可以放进去」。
 */

/** BUG-1054：右下角错误 toast 的默认存活时长（ms）。仅对无 ttl 的错误补，状态型常驻通知不受影响。 */
export const DEFAULT_TOAST_TTL_MS = 5000

export type NotificationKind = 'info' | 'success' | 'warn' | 'error'

export interface NotificationAction {
  label: string
  testid?: string
  onClick: () => void
}

export interface AppNotification {
  /** 稳定 id：相同 id 再次 push 会原地替换（不重复堆叠）。 */
  id: string
  kind: NotificationKind
  message: string
  detail?: string
  actions?: NotificationAction[]
  /** 毫秒；存在则右下角 toast 到时自动消失（瞬时通知）。无 ttl = 常驻（仅用于带 actions 的状态通知）。 */
  ttl?: number
  createdAt: number
}

export interface NotificationInput {
  /** 可选稳定 id；不传则随机生成。 */
  id?: string
  kind: NotificationKind
  message: string
  detail?: string
  actions?: NotificationAction[]
  ttl?: number
}

/**
 * 各类型对应的外观（仅用主题 token，不引入新全局样式）。
 *
 * BUG-953（用户 2026-11-13「透明状态影响了观看」）：toast 是浮层，底下内容会透过
 * 10% 透明底混进文字 —— 一律改**实底** `bg-surface`，
 * 类型信号交给边框色 + 圆点，不再用 10% 透明底承担可读性。
 */
export const NOTIFICATION_KIND_STYLE: Record<NotificationKind, string> = {
  info: 'border-border bg-surface text-fg-strong',
  success: 'border-success/60 bg-surface text-fg-strong',
  warn: 'border-amber-500/60 bg-surface text-fg-strong',
  error: 'border-danger/60 bg-surface text-fg-strong',
}

/** 各类型对应的小圆点色（列表/角标用）。 */
export const NOTIFICATION_KIND_DOT: Record<NotificationKind, string> = {
  info: 'bg-fg-mid',
  success: 'bg-success',
  warn: 'bg-amber-500',
  error: 'bg-danger',
}
