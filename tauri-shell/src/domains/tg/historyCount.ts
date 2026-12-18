/**
 * BUG-1387：收集规则历史计数的唯一显示口径。
 *
 * 按钮徽标是固定宽度的动作槽，不是数字展示板。1000+ 条历史若原样输出会把
 * 「监控频道 / 收集规则历史 / 刷新」整排推开，挤掉工具栏标题与输入框。
 * 这里只封顶**显示值**：精确数仍由 `data-exact` 与 `title` 保留，可查、可验收。
 */
export const TG_HISTORY_COUNT_CAP = 999

export function formatTgHistoryCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const whole = Math.floor(value)
  return whole > TG_HISTORY_COUNT_CAP ? `${TG_HISTORY_COUNT_CAP}+` : String(whole)
}
