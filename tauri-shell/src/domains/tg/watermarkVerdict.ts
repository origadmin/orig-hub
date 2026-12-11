/**
 * BUG-1352 / D1：水印 verdict 只由**人工标示**驱动。
 *
 * 探测 OCR 的文字（`watermark.texts`）是「是什么水印」的内容标识，
 * 不是判定：机器认出文字不得把条目标成「第三方脏水印」。
 * 这里只把已入库条目的 `media_item.watermark_verdict` 汇总到单元级；
 * 脏 > 正常 > 未标，不写库、不改名单、不看探测 verdict。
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
