/**
 * BUG-1377：水印候选人工补录/纠正的纯校验。
 *
 * 可信度是「人对这段文字有多确定」的证据，不是机器判定阈值：
 * 校验通过只代表可以写候选表，绝不自动写 `media_item.watermarkVerdict`。
 */
export interface WatermarkCorrectionInput {
  text: string
  confidence: number | string | null | undefined
}

export interface NormalizedWatermarkCorrection {
  text: string
  confidence: number
}

const VISIBLE_CHARACTER = /[\p{L}\p{N}]/u

/** 空文字、纯标点、越界/NaN/Infinity 一律拒绝；字符串数字按十进制解析。 */
export function normalizeWatermarkCorrection(
  input: WatermarkCorrectionInput,
): NormalizedWatermarkCorrection | null {
  const text = typeof input?.text === 'string' ? input.text.trim() : ''
  if (!text || !VISIBLE_CHARACTER.test(text)) return null

  const raw = typeof input.confidence === 'string' ? input.confidence.trim() : input.confidence
  const confidence = typeof raw === 'string' && raw !== '' ? Number(raw) : raw
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return null
  if (confidence < 0 || confidence > 100) return null

  return { text, confidence }
}
