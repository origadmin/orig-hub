'use strict'

/**
 * verify_poster_pick_geometry.cjs — 换图底部贴片不越出图片框（M13）。
 *
 * 用户 2026-12-02 原话：「底部是脱离整体框的,所有导致移动上去底部框圆角被破坏.
 * 我感觉需要重新设计这个组件,让点击按钮不在超出规格.」
 *
 * 根因不是配色回退，而是全宽贴片只靠父级 `overflow-hidden` 裁圆角；按钮上的
 * `backdrop-filter` 会建立独立合成层，在部分 WebView 下绕过父级圆角，底部方角
 * 露到框外。修法：唯一 `PosterPickButton`，按钮自己 `rounded-b-lg`，去掉
 * `backdrop-blur`，聚焦环用 inset。
 *
 * 本脚本只做源码契约判据；真机几何仍由 dev 栈 / GUI 终验（用户双击）。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'SeriesDetail.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

/** 去掉注释，避免把解释文字里的 `backdrop-blur` 当成实现。 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function classSource(code) {
  const m = code.match(/const POSTER_PICK_BTN_CLASS\s*=\s*`([^`]+)`/)
  return m ? m[1] : ''
}

function componentCalls(code) {
  return [...code.matchAll(/<PosterPickButton[\s\S]*?\/>/g)].map((m) => m[0])
}

function inspect(code) {
  const cls = classSource(code)
  const calls = componentCalls(code)
  const rawButtons = [
    /<button[\s\S]{0,240}?data-testid="series-cover-pick"/.test(code),
    /<button[\s\S]{0,240}?data-testid="episode-poster-pick"/.test(code),
  ]
  return {
    cls,
    calls,
    rawButtons,
    ok:
      cls.includes('rounded-b-lg') &&
      cls.includes('bg-black/70') &&
      cls.includes('focus-visible:ring-inset') &&
      !cls.includes('backdrop-blur') &&
      calls.length === 2 &&
      calls.some((c) => c.includes('testId="series-cover-pick"')) &&
      calls.some((c) => c.includes('testId="episode-poster-pick"')) &&
      rawButtons.every((v) => v === false),
  }
}

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail === undefined ? null : detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const code = stripComments(raw)
const got = inspect(code)

check('换图贴片只有唯一 class 真源', got.cls.length > 0)
check('贴片自带 rounded-b-lg（与父框 rounded-lg 对齐）', got.cls.includes('rounded-b-lg'), got.cls)
check('贴片不再使用 backdrop-blur（避免合成层绕过圆角）', !got.cls.includes('backdrop-blur'), got.cls)
check('聚焦环使用 ring-inset（不越出按钮边界）', got.cls.includes('focus-visible:ring-inset'))
check('两个换图入口都走 PosterPickButton', got.calls.length === 2, `calls=${got.calls.length}`)
check('series-cover-pick 没有裸 <button> 分叉', got.rawButtons[0] === false)
check('episode-poster-pick 没有裸 <button> 分叉', got.rawButtons[1] === false)

// ---- 反向证伪：装回旧形态必须 FAIL ----
function tooth(name, mutate) {
  const mutated = mutate(code)
  const r = inspect(mutated)
  if (r.ok) {
    throw new Error(`TOOTHLESS: ${name} 变异后仍 PASS`)
  }
  console.log(`  PASS tooth: ${name} → FAIL`)
}

tooth('去掉 rounded-b-lg', (s) => s.replace(/rounded-b-lg/g, ''))
tooth('装回 backdrop-blur-sm', (s) => s.replace('bg-black/70', 'bg-black/70 backdrop-blur-sm'))
tooth('把一个入口改回裸 button', (s) =>
  s.replace(/<PosterPickButton\s+testId="series-cover-pick"[\s\S]*?\/>/, '<button data-testid="series-cover-pick" />'),
)

console.log(`PASS ${checks}/${checks}`)
console.log('PASS teeth 3/3')
