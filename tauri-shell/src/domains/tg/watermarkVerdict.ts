/**
 * 水印 verdict 派生（BUG-1373，2026-12-15 用户裁定）。
 *
 * 名单语义：黑名单 = 污染水印、白名单 = 官方水印、未登记 = 未知。
 * 视频态按 OCR 识别文字的名单态组合推导：
 *   - OCR 不可用/无帧 → 0 未标注（绝不冒充官方）
 *   - 任一条命中黑名单 → 2 污染视频（黑+白 也判污染）
 *   - 非空且全部命中白名单 → 1 官方视频
 *   - 其余（白+未知 / 仅未知 / 中间态 / 无识别文字）→ 0 未定
 *
 * `manualWatermarkVerdict` 仍用于已入库条目的 `media_item.watermark_verdict` 汇总
 * （人工配置与入库写入的确定态），脏 > 正常 > 未标；不写库、不看名单。
 */
export type VerdictMap = Readonly<Record<string, number | null | undefined>>

export function manualWatermarkVerdict(
  refs: readonly string[],
  verdicts: VerdictMap,
): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 0
  for (const ref of refs) {
    const v = verdicts[ref]
    if (v === 2) return 2
    if (v === 1) best = 1
  }
  return best
}

/**
 * 纯函数：由识别文字的名单态组合推导视频级 verdict。
 * 与 Rust `probe_mark_verdict()` 逐条同口径（前端用于登记后即时刷新与行标记）。
 */
export function deriveWatermarkVerdictFromStates(
  states: readonly string[],
  ocrOk: boolean,
): 0 | 1 | 2 {
  if (!ocrOk) return 0
  if (states.includes('black')) return 2
  if (states.length > 0 && states.every((s) => s === 'white')) return 1
  return 0
}
