'use strict'
/**
 * BUG-1238 验收：浏览图生成面板零英文技术串裸渲染，失败原因中文化，说明不重复。
 *
 * 判据：
 *  A1 reason 渲染走 describeSpriteReason(t)，不得直出 {result.reason} / title={result.reason}
 *  A2 spriteReason.ts 纯函数：映射全部后端英文 reason；未知分支回退 key，**不返回原文**
 *  A3 i18n 12 语种 key 齐全，中文 hint/openHint 为单句动作说明（不重复、不暴露实现规则）
 *  C 反向变异：装回原文直出 / 删除映射分支必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1238_sprite_reason.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const F_DETAIL = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const F_LIB = 'tauri-shell/src/lib/spriteReason.ts'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function inspect() {
  const d = read(F_DETAIL)
  const lib = read(F_LIB)
  const zh = JSON.parse(read('tauri-shell/src/i18n/locales/zh-CN.json'))
  const i = d.indexOf('data-testid="preview-frames-reason"')
  const reasonSeg = d.slice(Math.max(0, i - 300), i + 300)
  return {
    // A1 唯一渲染出口：describeSpriteReason，且无原文直出（文本 + hover title 两处）
    reasonLocalized:
      /title=\{describeSpriteReason\(result\.reason, t\)\}/.test(reasonSeg) &&
      /\{describeSpriteReason\(result\.reason, t\)\}/.test(reasonSeg) &&
      !/title=\{result\.reason\}/.test(reasonSeg) &&
      !/>\s*\{result\.reason\}\s*</.test(reasonSeg) &&
      /describeSpriteReason/.test(d),
    // A2 映射覆盖所有后端串 + 未知回退不回显原文
    mapping:
      /sprite .*not generated yet/i.test(lib) &&
      /browse poster not persisted yet/i.test(lib) &&
      /media item not found/i.test(lib) &&
      /frame index out of range/i.test(lib) &&
      /return 'media\.previewFrames\.reasonUnknown'/.test(lib) &&
      !/return s\b/.test(lib) && !/return raw\b/.test(lib),
    // A3 中文文案单句、无英文技术串、无实现规则长句
    copyClean:
      /^[^。；]{0,40}。$/.test(zh['media.previewFrames.hint'] || '') &&
      /^[^。；]{0,40}$/.test(zh['media.previewFrames.openHint'] || '') &&
      !/ffmpeg|sprite|雪碧图|落库|只读|取消后续/i.test(zh['media.previewFrames.hint'] || '') &&
      !/ffmpeg|sprite|雪碧图/i.test(zh['media.previewFrames.openHint'] || ''),
  }
}

function staticGate() {
  const g = inspect()
  ok('A1 失败原因走中文映射，零原文直出', g.reasonLocalized)
  ok('A2 reason 映射覆盖后端串且未知不回显', g.mapping)
  ok('A3 中文说明单句、零技术串/实现规则', g.copyClean)
  return g
}

function i18nGate() {
  if (STATIC_ONLY) return
  try {
    const out = execFileSync('python', ['scripts/check-i18n-keys.py'], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000,
    })
    ok('B1 i18n 12 语种 key 对齐', /OK - i18n keys aligned/.test(out), out.slice(-200))
  } catch (e) {
    ok('B1 i18n 12 语种 key 对齐', false, String(e.stdout || e.message).slice(-300))
  }
}

function teeth() {
  console.log('=== C 反向变异（装回旧实现必须判红）===')
  const mutants = [
    {
      name: 'C1 装回 reason 原文直出',
      file: F_DETAIL,
      from: 'title={describeSpriteReason(result.reason, t)}',
      to: 'title={result.reason}',
      mustRed: ['A1'],
    },
    {
      name: 'C2 删掉未知回退改回显原文',
      file: F_LIB,
      from: "  return 'media.previewFrames.reasonUnknown'",
      to: '  return s',
      mustRed: ['A2'],
    },
  ]
  for (const m of mutants) {
    const src = read(m.file)
    const crlf = src.includes('\r\n')
    const norm = crlf ? src.replace(/\r\n/g, '\n') : src
    if (!norm.includes(m.from)) { ok(m.name + ' 变异锚点存在', false, 'anchor missing'); continue }
    const mut0 = norm.replace(m.from, m.to)
    fs.writeFileSync(path.join(ROOT, m.file), crlf ? mut0.replace(/\n/g, '\r\n') : mut0)
    let red = []
    try {
      const g = inspect()
      if (!g.reasonLocalized) red.push('A1')
      if (!g.mapping) red.push('A2')
    } finally {
      fs.writeFileSync(path.join(ROOT, m.file), src)
    }
    ok(m.name + ' 判红', m.mustRed.every((x) => red.includes(x)), 'red=' + JSON.stringify(red))
  }
}

;(async () => {
  console.log('=== A 静态契约门 ===')
  staticGate()
  if (TEETH) teeth()
  i18nGate()
  console.log(`总计: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
