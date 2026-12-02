/**
 * 浏览图生成失败原因 → 中文文案（BUG-1238）。
 *
 * 后端 `orig-media` 的 reason 是英文技术串（`sprite not generated yet` /
 * `browse poster not persisted yet` / `media item not found` …），并以 `ApiError.message`
 * 或状态端点 `reason` 字段返回。旧实现把原文直出用户可见位（`{result.reason}`），
 * 中文界面出现「未生成 sprite not generated yet」的中英混搭。
 *
 * 纪律（对齐 tgReason.ts / BUG-088/094/111）：
 *  1. 本模块是纯函数：只做「原文 → i18n key」映射，不渲染、不写日志。
 *  2. **绝不回显原文**：未知分支一律回退到 `media.previewFrames.reasonUnknown`。
 *  3. 原文只进 trace/复制报告，不进 UI 文本节点与 hover title。
 */
const REASON_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/sprite (?:image )?not generated yet/i, 'media.previewFrames.reasonNotGenerated'],
  [/browse poster not persisted yet/i, 'media.previewFrames.reasonPosterMissing'],
  [/sprite manifest invalid/i, 'media.previewFrames.reasonManifestInvalid'],
  [/media item not found/i, 'media.previewFrames.notFound'],
  [/frame index out of range/i, 'media.previewFrames.reasonFrameOutOfRange'],
  [/sprite tile has zero size/i, 'media.previewFrames.reasonImageMissing'],
  [/decode sprite/i, 'media.previewFrames.reasonImageMissing'],
  [/sprite not applicable/i, 'media.previewFrames.notApplicable'],
  [/ffmpeg disabled|ffmpeg plugin/i, 'media.previewFrames.disabled'],
  [/ffmpeg not available|no ffmpeg/i, 'media.previewFrames.noFfmpeg'],
  [/exhausted after/i, 'media.previewFrames.exhausted'],
  [/throttled until/i, 'media.previewFrames.throttled'],
]

/** 把后端英文 reason 归到中文 i18n key；空值/未知一律回退，绝不返回原文。 */
export function classifySpriteReason(raw: string | null | undefined): string {
  const s = (raw ?? '').trim()
  if (!s) return 'media.previewFrames.reasonUnknown'
  for (const [re, key] of REASON_RULES) if (re.test(s)) return key
  return 'media.previewFrames.reasonUnknown'
}

/** 直接给渲染层用的中文文案（含 fallback 链由 t() 内部处理）。 */
export function describeSpriteReason(
  raw: string | null | undefined,
  t: (key: string) => string,
): string {
  return t(classifySpriteReason(raw))
}
