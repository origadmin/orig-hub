/**
 * 标签溢出的纯计算（BUG-1368 / V11）。
 *
 * 标签宽度由名称长短决定，「N 个标签占几行」无法从数量推断，必须在 DOM 里量
 * 每个 chip 的 `offsetTop` 才能知道哪些落在前两行。本模块把「行 top 序列 →
 * 折起态可见数 → 被隐藏数（+N）」这段**计算**抽成唯一真源，让判据能真跑，
 * 而不是靠匹配新代码串自证。
 *
 * 视觉与交互由 `components/media/SeriesDetail.tsx` 的 `series-hero-tags` 负责；
 * 本模块只算数、不碰 DOM、不碰 React 状态。
 */

/**
 * 把每个 chip 的 `offsetTop` 序列按「前 `rows` 行」归组，返回折起态可见的 chip 数。
 *
 * @param tops 每个标签 chip 相对标签容器的 `offsetTop`，**按渲染顺序**排列。
 * @param rows 允许保留的行数（用户裁定 2 行）。
 * @param tolerance 同一行的 top 值容差（px）。flex-wrap 下同一行 chip 的
 *                  offsetTop 理论相等，但缩放/字体舍入可能差 1px，故按容差归组。
 */
export function visibleCountInRows(tops: readonly number[], rows: number, tolerance = 2): number {
  if (tops.length === 0 || rows <= 0) return 0
  // 归纳前 rows 行的 top 基准：flex-wrap 下同一行 chip 的 offsetTop 相同
  // （容差内），换行后 top 单调增大，所以基准按出现顺序就是行序。
  const rowBounds: number[] = [tops[0]]
  let visible = 1
  for (let i = 1; i < tops.length; i += 1) {
    const top = tops[i]
    const rowIndex = rowBounds.findIndex((b) => Math.abs(top - b) <= tolerance)
    if (rowIndex >= 0) {
      // 落在一个已识别的行里：只有该行在前 rows 行内才可见。
      if (rowIndex < rows) visible += 1
    } else if (rowBounds.length < rows) {
      // 出现新行且还没到上限：登记它并计入可见。
      rowBounds.push(top)
      visible += 1
    } else {
      // 第 rows+1 行开始：后续 chip 全部不可见，可提前结束。
      break
    }
  }
  return visible
}

/** 被隐藏的标签数 = 总数 − 折起态可见数；下限 0（不出现负数「+-1」）。 */
export function hiddenCount(total: number, visible: number): number {
  return Math.max(0, total - visible)
}

/** 是否需要在末尾挂「+N」展开入口：只有真的隐藏了标签才挂（短内容不挂噪音按钮）。 */
export function needsExpand(total: number, visible: number): boolean {
  return hiddenCount(total, visible) > 0
}
