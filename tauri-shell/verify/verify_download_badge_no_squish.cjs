'use strict'

/**
 * verify_download_badge_no_squish.cjs — 长标题不得把下载行状态徽标压变形（M15）。
 *
 * 用户 2026-12-02 原话：「下载完成因为标题过长,完成变形」+ 截图（绿色圆角徽标
 * 内「完成」二字被挤成竖排两行，`rounded-full` 被撑成椭圆）。
 *
 * 根因是两处各缺一个约束，叠加才出问题：
 *   · `Badge` 只有 `inline-flex ... px-2 py-0.5`，缺 `shrink-0` 与 `whitespace-nowrap`
 *     ⇒ flex 行里标题一长就优先压缩徽标，压窄后文字按字折行；
 *   · `TaskRow` 的标题 `<p>` 只有 `truncate`，缺 `min-w-0`
 *     ⇒ flex item 默认 `min-width:auto`，标题不肯缩到内容以下，`truncate` 形同虚设，
 *     被挤掉的是右边的徽标。
 *
 * 修法：标题 `min-w-0 flex-1 truncate` 吃掉剩余宽度并真截断；
 *      徽标 `shrink-0 whitespace-nowrap` 保住原子尺寸。
 *
 * 用法：node tauri-shell/verify/verify_download_badge_no_squish.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const BADGE = path.join(ROOT, 'tauri-shell', 'src', 'components', 'ui', 'badge.tsx')
const ROW = path.join(ROOT, 'tauri-shell', 'src', 'domains', 'download', 'TaskRow.tsx')
const badgeRaw = fs.readFileSync(BADGE, 'utf8')
const rowRaw = fs.readFileSync(ROW, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** Badge 的基础类名串（variantClasses 之前的那一串）。 */
function badgeClass(code) {
  const m = code.match(/'([^']*inline-flex[^']*)'/)
  return m ? m[1] : ''
}

/** TaskRow 标题 `<p>` 的 className（不能把父 div 的 min-w-0 算进来）。 */
function titleClass(code) {
  const m = code.match(/<p\s+className="([^"]*)"[^>]*data-testid=\{nameTestId\}/)
  return m ? m[1] : ''
}

function inspect(badgeCode, rowCode) {
  const b = badgeClass(badgeCode)
  const t = titleClass(rowCode)
  return {
    b,
    t,
    ok:
      /inline-flex/.test(b) &&
      /shrink-0/.test(b) &&
      /whitespace-nowrap/.test(b) &&
      /rounded-full/.test(b) &&
      /min-w-0/.test(t) &&
      /flex-1/.test(t) &&
      /truncate/.test(t),
  }
}

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const badge = stripComments(badgeRaw)
const row = stripComments(rowRaw)
const got = inspect(badge, row)

check('Badge 基础类存在', got.b.length > 0, got.b)
check('Badge 带 shrink-0（flex 行里不被压窄）', /shrink-0/.test(got.b))
check('Badge 带 whitespace-nowrap（压窄时也不折行）', /whitespace-nowrap/.test(got.b))
check('Badge 仍是 rounded-full 胶囊', /rounded-full/.test(got.b))
check('TaskRow 标题 <p> 的 className 存在', got.t.length > 0, got.t)
check('标题带 min-w-0 flex-1 truncate（真正吃掉剩余宽度并截断）', Boolean(got.t && /min-w-0/.test(got.t) && /flex-1/.test(got.t) && /truncate/.test(got.t)))

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  ['去掉 Badge 的 shrink-0', () => inspect(badge.replace('inline-flex shrink-0', 'inline-flex'), row)],
  ['去掉 Badge 的 whitespace-nowrap', () => inspect(badge.replace('whitespace-nowrap ', ''), row)],
  ['去掉标题的 min-w-0（truncate 失效）', () => inspect(badge, row.replace('min-w-0 flex-1 truncate', 'flex-1 truncate'))],
]

let teethOk = 0
for (const [name, mutate] of teeth) {
  if (mutate().ok) {
    console.log(`  FAIL tooth: ${name} → 变异后仍 PASS（判据无牙）`)
    process.exitCode = 1
  } else {
    teethOk += 1
    console.log(`  PASS tooth: ${name} → FAIL`)
  }
}
console.log(`PASS teeth ${teethOk}/${teeth.length}`)
if (teethOk !== teeth.length) process.exitCode = 1
