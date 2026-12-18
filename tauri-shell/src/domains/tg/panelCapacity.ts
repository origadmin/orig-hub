/**
 * BUG-1387 / M42：TG 两个弹出面板的容量口径。
 *
 * 监控面板与收集规则历史面板在 1000+ 条下有两个独立故障：
 *   ① 一次把全部行渲染成 DOM —— 卡顿；
 *   ② 监控列表容器没有滚动 —— 超出浮层高度的行被直接裁掉，看不到也点不到。
 * 这里给出唯一的分页/截断/徽标封顶纯函数；DOM 只渲染第一页，
 * 用户点「显示更多」按页追加。精确数永远由 data-count / data-exact 保留。
 */

/** 首屏与每次追加的行数。100 行足够覆盖常规使用，1000+ 时 DOM 仍是有界的。 */
export const TG_PANEL_PAGE_SIZE = 100

/** 只取前 visibleCount 行；不合法/负数按空处理，不抛错。 */
export function windowRows<T>(rows: readonly T[], visibleCount: number): T[] {
  if (!Array.isArray(rows)) return []
  const n = Math.floor(visibleCount)
  if (!Number.isFinite(n) || n <= 0) return []
  return rows.slice(0, n)
}

/** 追加一页：封顶到 total；total<=0 归零。 */
export function nextPageCount(current: number, total: number, step = TG_PANEL_PAGE_SIZE): number {
  const s = Math.floor(step)
  if (!Number.isFinite(s) || s <= 0) return 0
  if (!Number.isFinite(total) || total <= 0) return 0
  const cur = Number.isFinite(current) && current > 0 ? Math.floor(current) : 0
  return Math.min(cur + s, total)
}

/** 历史徽标封顶 999+：按钮是固定动作槽，不是数字展示板；精确值留在 data-exact/title。 */
export const TG_HISTORY_COUNT_CAP = 999

export function formatTgHistoryCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const whole = Math.floor(value)
  return whole > TG_HISTORY_COUNT_CAP ? `${TG_HISTORY_COUNT_CAP}+` : String(whole)
}
