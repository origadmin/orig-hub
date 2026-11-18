/**
 * 通知中心数据模型（BUG-942）。
 *
 * 所有「通知类」信息（缺口状态 + 补缓存操作、TG 离线 + 重连、转码/缓存回执等）统一收敛到
 * 右下角 toast 弹窗 + 状态栏查看列表。通知不进入任何布局流（固定定位覆盖层），因此
 * 不改任何全局/顶部/底部栏的样式（用户裁定「为了不影响样式」）。
 *
 * 通知分两类：
 * - 瞬时（带 `ttl`）：弹出自定 ms 后自动消失，但仍留在查看列表作为历史。
 * - 常驻（无 `ttl`，sticky）：一直挂到被手动消除或条件解除（如缺口补完、来源恢复）。
 *
 * BUG-1050 E3：**错误类（`kind:'error'`）恒为常驻**——即便调用方传了 `ttl`，
 * store 与视图都忽略它；点击卡片本体也不清理，只有「清除」/列表消除按钮才删。
 *
 * 每条通知可携带任意数量的 `actions`（按钮），实现「操作也可以放进去」。
 */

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
  /** 毫秒；存在则到时自动消失（瞬时通知）。`kind==='error'` 时恒忽略（BUG-1050 E3）。 */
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
