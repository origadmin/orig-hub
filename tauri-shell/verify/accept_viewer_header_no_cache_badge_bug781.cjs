'use strict'
/**
 * BUG-781 验收（真实栈 + 真实浏览器）：播放页返回行右端不再常驻「已缓存」标签。
 *
 * 用户 2026-11-04：红框（返回行右端「● 已缓存」）「禁止存在项目,仍然存在!」
 *
 * 判据（2026-11-19 复报后同步：「已缓存」绝对废弃，列表稳态词改「可直放」）：
 *   C1  进剧集 958 详情 → 点某集播放 → `media-viewer` 出现
 *   C2  ★ 返回行（`viewer-title` 的父节点）内不存在 `viewer-play-state`
 *   C3  ★ 返回行 innerText 不含废弃词「已缓存」（稳态不该在角上说话）
 *   C4  ★ 牙齿：同一页右栏选集列表里仍有「可直放」字样 —— 证明 C3 不是
 *          「数据没来/词没渲染」造成的假阴性
 *   C5  返回行右端仍保留控件（`viewer-side-toggle` 存在）—— 没有把整行搞没
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug781')
fs.mkdirSync(SHOTS, { recursive: true })

const SERIES = process.env.BUG781_SERIES || '958'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

async function clickSel(page, sel, { timeout = 15000 } = {}) {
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
async function waitFor(page, sel, timeout = 20000) {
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
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await new Promise((r) => setTimeout(r, 900))
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`, { timeout: 20000 })
    await waitFor(page, '[data-testid="episode-preview-frame"]', 20000)

    const okPlay = await clickSel(page, '[data-testid="episode-row-play"]', { timeout: 20000 })
    check('C1 click episode play', okPlay)
    const viewer = await waitFor(page, '[data-testid="media-viewer"]', 20000)
    check('C1b media-viewer visible', viewer > 0)
    await new Promise((r) => setTimeout(r, 1500))
    await page.screenshot(path.join(SHOTS, '01-viewer.png'))

    const probe = await page.evaluate(() => {
      const title = document.querySelector('[data-testid="viewer-title"]')
      const header = title ? title.parentElement : null
      if (!header) return null
      return {
        chips: header.querySelectorAll('[data-testid="viewer-play-state"]').length,
        text: header.innerText.replace(/\s+/g, ' ').trim(),
        hasToggle: !!header.querySelector('[data-testid="viewer-side-toggle"]'),
        listCached: document.querySelectorAll('[data-testid^="episode-list-play-state-"]').length,
        listText: (document.querySelector('[data-testid="viewer-side"]')?.innerText || '').slice(0, 400),
      }
    })
    console.log('header=', JSON.stringify(probe && { chips: probe.chips, text: probe.text, hasToggle: probe.hasToggle }))

    check('C2 header has no viewer-play-state chip', !!probe && probe.chips === 0, `chips=${probe?.chips}`)
    check('C3 header text has no obsolete 已缓存', !!probe && !probe.text.includes('已缓存'), `text=${JSON.stringify(probe?.text)}`)
    check(
      'C4 teeth: 可直放 still rendered in the episode list (proves C3 is real)',
      !!probe && probe.listText.includes('可直放'),
      `listStates=${probe?.listCached}`,
    )
    check('C5 header still has the side-panel toggle', !!probe?.hasToggle)

    console.log(`checks=${checks} failed=${failed}`)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    check('no exception', false, String(e && e.message))
    process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
})()
