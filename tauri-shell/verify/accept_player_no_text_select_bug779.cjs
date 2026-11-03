'use strict'
/**
 * BUG-779 验收（真实栈 + 真实浏览器）：视频播放窗口文本不再可选中。
 *
 * 根因：MediaViewer 根容器此前无 `user-select` 约束（仅 .titlebar 有），
 * 播放窗口内的标题/控件/叠层文字可被鼠标选中，影响观看。
 * 修复：根容器加 Tailwind `select-none`（级联到 video 与所有子节点）。
 *
 * 判据（全靠 data-testid，不靠模糊文本）：
 *   C1  应用挂载；
 *   C2  打开 系列964 → 某集 → 点播放（`episode-play`）→ `media-viewer` 出现；
 *   C3  ★ `getComputedStyle(media-viewer).userSelect` === 'none'（根已禁选中）；
 *   C4  ★ 子节点 `viewer-title` 计算 userSelect 也 === 'none'（级联生效）；
 *   C5  ★ 行为级：对 viewer-title 执行 `getSelection().selectAllChildren` 后
 *        `getSelection().toString()` 为空 —— 真实证明"选不中"，非恒绿。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug779')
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
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('C1 app mounted (nav present)', navs > 0, `nav=${navs}`)
    await page.screenshot(path.join(SHOTS, '01-app.png'))

    await clickSel(page, '[data-testid="nav-series"]')
    await new Promise((r) => setTimeout(r, 1200))
    const okCard = await clickSel(page, '[data-testid="series-card"][data-series-id="964"]', { timeout: 15000 })
    check('open series 964', okCard)
    await new Promise((r) => setTimeout(r, 800))

    const okPlay = await clickSel(page, '[data-testid="episode-row-play"]', { timeout: 15000 })
    check('click episode play', okPlay)
    const viewer = await waitFor(page, '[data-testid="media-viewer"]', 15000)
    check('C2 media-viewer visible', viewer > 0)
    await page.screenshot(path.join(SHOTS, '02-viewer.png'))

    const rootUS = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="media-viewer"]')
      return el ? getComputedStyle(el).userSelect : null
    })
    check('C3 media-viewer userSelect === none', rootUS === 'none', `userSelect=${JSON.stringify(rootUS)}`)

    const childUS = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="viewer-title"]')
      return el ? getComputedStyle(el).userSelect : null
    })
    check('C4 viewer-title userSelect cascades none', childUS === 'none', `userSelect=${JSON.stringify(childUS)}`)

    const selLen = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="viewer-title"]')
      if (!el) return -1
      const sel = window.getSelection()
      sel.removeAllRanges()
      try {
        sel.selectAllChildren(el)
      } catch (e) {
        return -2
      }
      return sel.toString().length
    })
    check('C5 programmatic select yields empty (not selectable)', selLen === 0, `selectedLen=${selLen}`)

    console.log(`checks=${checks} failed=${failed}`)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    check('no exception', false, String(e && e.message))
    process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
})()
