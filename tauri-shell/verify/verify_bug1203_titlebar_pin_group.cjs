#!/usr/bin/env node
'use strict'
/**
 * BUG-1203 验收（用户拍板选项①）：置顶图钉移入右侧窗口控制组，不再压标题。
 *
 * A 静态：pin 按钮位于 `ml-auto` 窗口控制容器内，且在 minimize 之前；标题 span 后不再直接跟 pin。
 * G 几何（真机 CDP）：viewport-相对矩形（BUG-321 教训，禁父容器相对）：
 *   - pin 与标题水平不重叠（pin.left >= title.right）
 *   - pin 与 minimize 同属窗口控制组（两者 left 都靠近 viewport 右缘）
 *   - pin 与标题垂直同处 titlebar，但水平让开
 * T 反向突变：把 pin 移回标题同组，静态门必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1203_titlebar_pin_group.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1203_UI || 'http://127.0.0.1:5180/'
const FILE = path.join(ROOT, 'src/shell/TitleBar.tsx')
const SHOTS = path.join(__dirname, '..', '..', 'verify_shots', 'bug1203-titlebar-pin')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const src = () => fs.readFileSync(FILE, 'utf8')

function staticGate() {
  console.log('\n[A 静态门]')
  const s = src()
  const ctrl = s.slice(s.indexOf('<div className="ml-auto flex h-full">'))
  const titleToCtrl = s.slice(s.indexOf('{title}'), s.indexOf('<div className="ml-auto flex h-full">'))
  ok('A1 pin 位于 ml-auto 窗口控制组内', /data-testid="titlebar-pin"/.test(ctrl))
  ok('A2 pin 在最小化按钮之前（控制组最左）',
    ctrl.indexOf('titlebar-pin') < ctrl.indexOf('ui.titleBar.minimize'))
  ok('A3 标题与 pin 之间无直接相邻 pin 按钮', !/data-testid="titlebar-pin"/.test(titleToCtrl))
}

async function geometryGate() {
  console.log('\n[G 几何门 · viewport 相对]')
  let b
  try {
    fs.mkdirSync(SHOTS, { recursive: true })
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })
    const g = await p.evaluate(() => {
      const bar = document.querySelector('.titlebar')
      const pin = document.querySelector('[data-testid="titlebar-pin"]')
      const title = bar?.querySelector('span.truncate')
      const ctrl = bar?.querySelector('.ml-auto')
      const minBtn = ctrl?.querySelector('[title*="minimize"], [aria-label*="minimize"]')
        || ctrl?.querySelectorAll('button')[1]
      if (!bar || !pin || !title || !ctrl) return { err: 'missing titlebar/pin/title/ctrl' }
      const r = (el) => {
        const x = el.getBoundingClientRect()
        return { left: x.left, right: x.right, top: x.top, bottom: x.bottom, w: x.width, h: x.height }
      }
      return {
        bar: r(bar), pin: r(pin), title: r(title), ctrl: r(ctrl),
        min: minBtn ? r(minBtn) : null,
        vw: window.innerWidth,
      }
    })
    if (g.err) { ok('G0 元素齐备', false, g.err); return }
    const { pin, title, ctrl, min, vw, bar } = g
    ok('G0 元素齐备且可见', pin.w > 0 && title.w > 0 && ctrl.w > 0)
    ok('G1 pin 与标题水平不重叠（pin.left >= title.right）',
      pin.left >= title.right - 0.5,
      `title.right=${title.right.toFixed(1)} pin.left=${pin.left.toFixed(1)}`)
    ok('G2 pin 在窗口控制组矩形内',
      pin.left >= ctrl.left - 0.5 && pin.right <= ctrl.right + 0.5,
      `ctrl=[${ctrl.left.toFixed(1)},${ctrl.right.toFixed(1)}] pin=[${pin.left.toFixed(1)},${pin.right.toFixed(1)}]`)
    ok('G3 pin 靠近 viewport 右缘（非贴标题左侧）',
      vw - pin.right < vw * 0.2,
      `vw=${vw} pin.right=${pin.right.toFixed(1)} gap=${(vw - pin.right).toFixed(1)}`)
    ok('G4 pin 与 minimize 同组同高',
      min != null && Math.abs(pin.top - min.top) < 1 && Math.abs(pin.h - min.h) < 1,
      min ? `pin.h=${pin.h} min.h=${min.h}` : 'min not found')
    ok('G5 标题完整落在 titlebar 内',
      title.left >= bar.left - 0.5 && title.right <= bar.right + 0.5)
    await p.screenshot(path.join(SHOTS, 'titlebar-pin-group.png'))
    console.log('  截图:', path.join(SHOTS, 'titlebar-pin-group.png'))
  } catch (e) {
    ok('G 真机可达', false, String(e))
  } finally { if (b) await b.close() }
}

function teeth() {
  console.log('\n[T 反向突变门]')
  const s = src()
  // 先删掉控制组内的 pin 按钮（从含 data-testid 的 <button> 到对应 </button>）
  const btnStart = s.indexOf('        <button\n          type="button"\n          className={`titlebar-btn')
  const btnEnd = s.indexOf('        </button>', btnStart)
  if (btnStart < 0 || btnEnd < 0) { ok('T0 可定位 pin 按钮块', false); return }
  const broken = (s.slice(0, btnStart) + s.slice(btnEnd + '        </button>'.length)).replace(
    /(<span className="truncate text-xs font-medium tracking-wide text-fg-soft">\s*\{title\}\s*<\/span>)/,
    '$1\n        <button type="button" data-testid="titlebar-pin" className="titlebar-btn"><svg /></button>')
  const ctrl = broken.slice(broken.indexOf('<div className="ml-auto flex h-full">'))
  const titleToCtrl = broken.slice(broken.indexOf('{title}'), broken.indexOf('<div className="ml-auto flex h-full">'))
  ok('T1 把 pin 移回标题同组会被 A1/A3 判红',
    broken !== s
    && !/data-testid="titlebar-pin"/.test(ctrl)
    && /data-testid="titlebar-pin"/.test(titleToCtrl))
}

staticGate()
geometryGate().then(() => teeth()).then(() => {
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} ===`)
  if (fail) process.exitCode = 1
})
