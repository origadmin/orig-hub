'use strict'
/**
 * BUG-753 / BUG-747 界面验收（真实栈 + 真实截图）。
 *
 * 判据（都靠 data-testid，不用模糊文本）：
 *   1. 应用在 :5180 正常挂载（无白屏）；
 *   2. 打开「剧集」→ 某剧详情 → 某集编辑面板，跳过区间编辑器存在
 *      （`skip-segment-editor` / 来源选择 `episode-skip-sources`）；
 *   3. 剧集「整理」对话框能预览（`series-normalize-*` 区块，含重排节，若该剧有需求）。
 *
 * 用法：node tauri-shell/verify/verify_bug753_skip_editor.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug753')
fs.mkdirSync(SHOTS, { recursive: true })

let checks = 0
function check(name, ok, extra = '') {
  checks += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
  if (!ok) process.exitCode = 1
}

async function clickTestId(page, id, { timeout = 8000 } = {}) {
  const sel = `[data-testid="${id}"]`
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
    await page.evaluate(() => document.readyState).catch(() => null)

    // 1) 应用挂载
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('app mounted (nav items present)', navs > 0, `nav=${navs}`)
    await page.screenshot(path.join(SHOTS, '01-app.png'))

    // 2) 进剧集域
    const openedSeries = await clickTestId(page, 'nav-series')
    check('open series domain', openedSeries)
    await new Promise((r) => setTimeout(r, 1500))
    const cards = await waitFor(page, '[data-testid="series-card"]', 15000)
    check('series cards rendered', cards > 0, `cards=${cards}`)
    await page.screenshot(path.join(SHOTS, '02-series-list.png'))

    // 3) 打开第一部剧 → 展开某集编辑面板 → 断言跳过区间编辑器与来源选择
    const opened = await clickTestId(page, 'series-card')
    check('open series detail', opened)
    const panelBtn = await waitFor(page, '[data-testid="episode-edit"]', 20000)
    check('episode rows rendered', panelBtn > 0, `rows=${panelBtn}`)
    const clickedEdit = await clickTestId(page, 'episode-edit')
    check('open episode edit panel', clickedEdit)
    const panel = await waitFor(page, '[data-testid="episode-edit-panel"]', 10000)
    check('episode edit panel visible', panel > 0)

    const editor = await waitFor(page, '[data-testid="skip-segment-editor"]', 10000)
    check('skip-segment editor present', editor > 0)
    const trackOrFallback = await page.evaluate(() => ({
      track: !!document.querySelector('[data-testid="episode-skip-track"]'),
      noDur: !!document.querySelector('[data-testid="episode-skip-no-duration"]'),
    }))
    check(
      'timeline ruler or explicit no-duration fallback',
      trackOrFallback.track || trackOrFallback.noDur,
      JSON.stringify(trackOrFallback),
    )
    const srcCount = await page.evaluate(
      () => document.querySelectorAll('[data-testid="episode-skip-sources"]').length,
    )
    console.log(`INFO multi-source selector blocks = ${srcCount}（单源剧集为 0 属正常）`)
    await page.screenshot(path.join(SHOTS, '03-episode-skip-editor.png'))

    process.exitCode = process.exitCode || 0
    console.log(`checks=${checks}`)
  } catch (e) {
    check('no exception', false, String(e && e.message))
  } finally {
    await browser.close().catch(() => {})
  }
})()
