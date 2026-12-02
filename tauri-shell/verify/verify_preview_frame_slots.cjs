'use strict'

/**
 * verify_preview_frame_slots.cjs — 预览帧两类图共用固定显示槽（M14）。
 *
 * 用户 2026-12-02 第三次报同一现象：「图片浏览大小不一致（再发）」。
 *
 * 根因（不是生成遗漏，也不是取不到图）：同排两张图各写各的尺寸 ——
 *   雪碧图 `h-24 w-auto max-w-[320px]`（96px 高，宽随源比例）
 *   浏览图 `h-10 w-auto max-w-[160px]`（40px 高，宽随源比例）
 * ⇒ 一高一矮（96 vs 40），且 `w-auto` 让同高的两张图宽度也各不相同。
 *
 * 修法（P1 固定显示槽，纯 CSS，不动数据模型）：
 *   外框恒 `h-24 w-24`（96×96）+ `flex items-center justify-center` + `overflow-hidden`，
 *   内图 `h-full w-full object-contain`。槽恒定 ⇒ 横屏/竖屏、整张雪碧图/单张浏览图
 *   外框一样大，内图按比例缩放居中，不拉伸、不裁切。
 *
 * 为什么不做「补足 N 张浏览图」：`media_item.poster` 是单张标量，
 * `SpriteManifest.count` 是雪碧图帧格（换图/进度条用），不是浏览图库 ——
 * 没有承载多张浏览图的领域落点（详见 feature-preview-frames.md §9）。
 *
 * 用法：node tauri-shell/verify/verify_preview_frame_slots.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'SeriesDetail.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 取某个 testid 所在的 JSX 元素源码（向前后各取一段，够覆盖 className 与内层 img）。 */
function elementAround(code, testId, span = 900) {
  const at = code.indexOf(`data-testid="${testId}"`)
  if (at < 0) return null
  return code.slice(Math.max(0, at - span), Math.min(code.length, at + span))
}

function classOf(code, testId) {
  const seg = elementAround(code, testId, 600)
  if (!seg) return null
  const m = seg.match(/className="([^"]*)"/)
  return m ? m[1] : null
}

function inspect(code) {
  const spriteBtn = classOf(code, 'preview-frames-jpg')
  const posterBtn = classOf(code, 'preview-frames-poster-open')
  const posterImg = classOf(code, 'preview-frames-poster')
  const spriteSeg = elementAround(code, 'preview-frames-jpg', 1200) || ''
  const posterSeg = elementAround(code, 'preview-frames-poster-open', 1200) || ''

  const slot = (c) => Boolean(c && /h-24/.test(c) && /w-24/.test(c) && /items-center/.test(c) && /justify-center/.test(c))
  const contain = (c) => Boolean(c && /h-full/.test(c) && /w-full/.test(c) && /object-contain/.test(c))

  return {
    spriteBtn,
    posterBtn,
    posterImg,
    slotOk: slot(spriteBtn) && slot(posterBtn),
    containOk:
      /className="h-full w-full object-contain"/.test(spriteSeg) &&
      /className="h-full w-full object-contain"/.test(posterSeg),
    posterImgContain: contain(posterImg),
    legacy: /h-10 w-auto/.test(code) || /h-24 w-auto/.test(code),
    ok:
      slot(spriteBtn) &&
      slot(posterBtn) &&
      /className="h-full w-full object-contain"/.test(spriteSeg) &&
      /className="h-full w-full object-contain"/.test(posterSeg) &&
      !/h-10 w-auto/.test(code) &&
      !/h-24 w-auto/.test(code),
  }
}

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const code = stripComments(raw)
const got = inspect(code)

check('雪碧图外框是固定槽（h-24 w-24 + 居中）', Boolean(got.spriteBtn && /h-24/.test(got.spriteBtn) && /w-24/.test(got.spriteBtn)), got.spriteBtn ?? 'missing')
check('浏览图外框是同一固定槽（h-24 w-24 + 居中）', Boolean(got.posterBtn && /h-24/.test(got.posterBtn) && /w-24/.test(got.posterBtn)), got.posterBtn ?? 'missing')
check('两张外框尺寸完全一致（同为 96×96）', got.slotOk)
check('雪碧图内图 h-full w-full object-contain', /className="h-full w-full object-contain"/.test(elementAround(code, 'preview-frames-jpg', 1200) || ''))
check('浏览图内图 h-full w-full object-contain', /className="h-full w-full object-contain"/.test(elementAround(code, 'preview-frames-poster-open', 1200) || ''))
check('不再残留旧尺寸（h-10 w-auto / h-24 w-auto）', got.legacy === false)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  [
    '把浏览图改回 h-10 w-auto（96 vs 40 的老形态）',
    (s) => s.replace('flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle bg-surface-2/40 p-0.5 transition-colors hover:border-accent/60"\n                          title={t(\'media.previewFrames.poster\')}', 'shrink-0 rounded border border-border-subtle p-0.5"\n                          title={t(\'media.previewFrames.poster\')}'),
  ],
  [
    '把雪碧图槽改成 w-auto（宽度随源比例漂移）',
    (s) => s.replace('flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-border-subtle bg-surface-2/40 p-0.5 transition-colors hover:border-accent/60"\n                          data-testid="preview-frames-jpg"', 'h-24 w-auto shrink-0 rounded border border-border-subtle p-0.5"\n                          data-testid="preview-frames-jpg"'),
  ],
  [
    '把内图 object-contain 换成 object-cover（裁切）',
    (s) => s.replace(/className="h-full w-full object-contain"/g, 'className="h-full w-full object-cover"'),
  ],
]

let teethOk = 0
for (const [name, mutate] of teeth) {
  const mutated = mutate(code)
  if (mutated === code) {
    console.log(`  FAIL tooth: ${name} → 变异未生效（脚本自身失效）`)
    process.exitCode = 1
    continue
  }
  if (inspect(mutated).ok) {
    console.log(`  FAIL tooth: ${name} → 变异后仍 PASS（判据无牙）`)
    process.exitCode = 1
  } else {
    teethOk += 1
    console.log(`  PASS tooth: ${name} → FAIL`)
  }
}
console.log(`PASS teeth ${teethOk}/${teeth.length}`)
if (teethOk !== teeth.length) process.exitCode = 1
