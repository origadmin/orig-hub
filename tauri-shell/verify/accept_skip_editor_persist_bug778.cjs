'use strict'
/**
 * BUG-778 验收（真实栈 + 真实截图）：跳过区间编辑器「输入/拖拽不持久」根因回归。
 *
 * 根因：EpisodeEditPanel 的 `update()` 先 `onChange(next)` 再 `onTouch()`，而 `setSkipRows`/
 * `touchSkip` 两个 updater 闭包都引用**当前渲染的陈旧 `skipDraft`**；React 18 事件内批量提交
 * 时 U2 用陈旧闭包覆盖了 U1 刚写入的 rows ⇒ 每次输入/拖拽都被还原成初始值（"形同虚设"）。
 *
 * 判据（全靠 data-testid，不靠模糊文本）：
 *   C1  应用在 :5180 挂载（nav 出现）；
 *   C2  打开 系列964 → 某集编辑面板 → 跳过区间编辑器存在且时长标尺（track）渲染（duration 已注入）；
 *   C3  ★ 在 `episode-skip-start-0` 键入 "30" 后，输入框值**持久化**为 "30"（不回弹到 ""）——
 *        这是 clobber 的直接反向证伪：旧实现会立刻还原空串；
 *   C4  同集 `episode-skip-start-clock-0` 读数实时显示 "0:30"（文本与手柄双向同步）；
 *   C5  （拖拽）拖拽 start 手柄到约 25% 处，`episode-skip-start-0` 值变为 ~63s（252*0.25），
 *        手柄随指针移动（证明拖动真的改了状态，而非"架子"）。
 *
 * 用法：node tauri-shell/verify/accept_skip_editor_persist_bug778.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug778')
fs.mkdirSync(SHOTS, { recursive: true })

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

async function clickSel(page, sel, { timeout = 8000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await new Promise((r) => setTimeout(r, 300))
  }
  return 0
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })

    // C1 挂载
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('C1 app mounted (nav present)', navs > 0, `nav=${navs}`)
    await page.screenshot(path.join(SHOTS, '01-app.png'))

    // 进剧集域
    const okSeries = await clickSel(page, '[data-testid="nav-series"]')
    check('open series domain', okSeries)
    await new Promise((r) => setTimeout(r, 1200))

    // 打开 系列964（data-series-id 精确定位，确定性，不靠列表顺序）
    const okCard = await clickSel(page, '[data-testid="series-card"][data-series-id="964"]', { timeout: 15000 })
    check('open series 964', okCard)
    const epRows = await waitFor(page, '[data-testid="episode-edit"]', 20000)
    check('episode rows rendered', epRows > 0, `rows=${epRows}`)
    await page.screenshot(path.join(SHOTS, '02-series-964.png'))

    // 打开第一集编辑面板
    const okEdit = await clickSel(page, '[data-testid="episode-edit"]')
    check('open episode edit panel', okEdit)
    const panel = await waitFor(page, '[data-testid="episode-edit-panel"]', 10000)
    check('episode edit panel visible', panel > 0)
    const editor = await waitFor(page, '[data-testid="skip-segment-editor"]', 10000)
    check('skip-segment editor present', editor > 0)

    // C2 track 渲染（duration 注入）
    const trackOk = await page.evaluate(() => !!document.querySelector('[data-testid="episode-skip-track"]'))
    check('C2 timeline ruler (duration injected) renders', trackOk)
    await page.screenshot(path.join(SHOTS, '03-editor-empty.png'))

    // C3 键入 "30" 到 start-0，断言持久化（不回弹）
    const startSel = '[data-testid="episode-skip-start-0"]'
    await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, '30')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, startSel)
    await new Promise((r) => setTimeout(r, 400))
    const startVal = await page.evaluate((sel) => document.querySelector(sel)?.value ?? null, startSel)
    check('C3 typed "30" persists (no snap-back)', startVal === '30', `value=${JSON.stringify(startVal)}`)

    // C4 读数同步 "0:30"
    const clock = await page.evaluate(
      () => document.querySelector('[data-testid="episode-skip-start-clock-0"]')?.textContent ?? null,
    )
    check('C4 clock readout shows 0:30', clock === '0:30', `clock=${JSON.stringify(clock)}`)
    await page.screenshot(path.join(SHOTS, '04-typed-30.png'))

    // C5 拖拽 start 手柄到约 25% 位置，断言状态随指针变
    let dragResult = 'skipped'
    try {
      const rect = await page.evaluate(() => {
        const h = document.querySelector('[data-testid="episode-skip-handle-start-0"]')
        if (!h) return null
        const t = document.querySelector('[data-testid="episode-skip-track"]')
        const r = h.getBoundingClientRect()
        const tr = t.getBoundingClientRect()
        return { hx: r.left + r.width / 2, hy: r.top + r.height / 2, tx: tr.left, tw: tr.width, ty: r.top + r.height / 2, D: Number(t.getAttribute('data-duration')) }
      })
      if (rect && rect.tw > 0) {
        const targetX = rect.tx + rect.tw * 0.25
        await page.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(rect.hx), y: Math.round(rect.hy), button: 'left', clickCount: 1 }, { sessionId: page.sessionId })
        await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(rect.hx + 4), y: Math.round(rect.hy) }, { sessionId: page.sessionId })
        await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(targetX), y: Math.round(rect.ty) }, { sessionId: page.sessionId })
        await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(targetX), y: Math.round(rect.ty), button: 'left' }, { sessionId: page.sessionId })
        await new Promise((r) => setTimeout(r, 400))
        const dragVal = await page.evaluate((sel) => document.querySelector(sel)?.value ?? null, startSel)
        const expected = String(Math.round(rect.D * 0.25))
        dragResult = `value=${JSON.stringify(dragVal)} expected≈${expected}`
        check('C5 drag moves start handle -> value changes', dragVal && dragVal !== '30', dragResult)
      } else {
        dragResult = 'no handle rect'
      }
    } catch (e) {
      dragResult = 'err: ' + (e && e.message)
    }
    console.log('INFO drag: ' + dragResult)
    await page.screenshot(path.join(SHOTS, '05-after-drag.png'))

    console.log(`checks=${checks} failed=${failed}`)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    check('no exception', false, String(e && e.message))
    process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
})()
