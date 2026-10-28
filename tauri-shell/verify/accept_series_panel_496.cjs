'use strict'
// 真实渲染验收：BUG-496（跳帧/剪辑设置从剧集级迁到单集级）
// 零依赖 CDP（自动探测 Edge），不依赖 playwright。
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const API = process.env.API_BASE || 'http://127.0.0.1:19787'
const OUT = process.env.ORIG_SHOT_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'accept_496')
require('fs').mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

// 在页面里给受控 input 写入值并触发 React onChange（原生 setter + input 事件）
const SET_VAL = (sel, val) => {
  const el = document.querySelector(sel)
  if (!el) return false
  const proto = Object.getPrototypeOf(el)
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, val)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

;(async () => {
  // 选一部带有非图片分集（视频项）的剧集
  const list = await (await fetch(`${API}/api/media/series`)).json()
  let target = null
  let targetEpId = null
  for (const s of (list.items || [])) {
    const d = await (await fetch(`${API}/api/media/series/${s.id}`)).json()
    const ep = (d.episodes || []).find((e) => e.kind !== 'photo')
    if (ep) { target = { series: s, detail: d }; targetEpId = ep.id; break }
  }
  if (!target) throw new Error('没有带视频分集的剧集')
  const seriesId = target.series.id
  console.log(`目标剧集 #${seriesId}「${String(target.series.title).slice(0, 24)}」 目标集 epId=${targetEpId}`)

  const browser = await cdp.launch()
  const page = await browser.newPage()
  const errors = []
  const origConsoleErr = page._consoleErrors
  try {
    const navToSeries = async () => {
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-child-lib-series"]')
        if (el) el.click()
      })
      await sleep(2500)
      await page.evaluate((sid) => {
        const card = document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)
        if (card) card.click()
      }, seriesId)
      await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), { timeout: 20000 })
      await sleep(1400)
    }

    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)

    // ── ① SeriesEditPanel 不再含 series-skip-start ──
    await navToSeries()
    check('⓪ 已进入剧集详情', true, `series#${seriesId}`)
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="series-desc-edit"]')
      if (b) b.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-edit-panel"]'), { timeout: 10000 })
    await sleep(600)
    const hasSeriesSkip = await page.evaluate(() => !!document.querySelector('[data-testid="series-skip-start"]'))
    check('BUG-496 SeriesEditPanel 不再含 series-skip-start', !hasSeriesSkip, `series-skip-start存在=${hasSeriesSkip}`)
    await page.screenshot(path.join(OUT, '01_series_edit_no_skip.png'))

    // 关闭剧集编辑模态（重载重置状态）
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3000)
    await navToSeries()

    // ── ② 打开单集编辑面板，写入前跳/后跳 ──
    await page.evaluate((id) => {
      const row = document.querySelector(`[data-testid="episode-pick"][data-episode-id="${id}"]`)
      if (row) row.click()
    }, targetEpId)
    await sleep(700)
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="episode-edit"]')
      if (b) b.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-edit-panel"]'), { timeout: 10000 })
    await sleep(700)

    const startVal = '10'
    const endVal = '20'
    const okStartReal = await page.evaluate((args) => {
      const el = document.querySelector(args.sel)
      if (!el) return false
      const proto = Object.getPrototypeOf(el)
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      setter.call(el, args.val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }, { sel: '[data-testid="episode-skip-start"]', val: startVal })
    const okEndReal = await page.evaluate((args) => {
      const el = document.querySelector(args.sel)
      if (!el) return false
      const proto = Object.getPrototypeOf(el)
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      setter.call(el, args.val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }, { sel: '[data-testid="episode-skip-end"]', val: endVal })
    check('BUG-496 episode-skip-start 可写入', okStartReal, `ok=${okStartReal}`)
    check('BUG-496 episode-skip-end 可写入', okEndReal, `ok=${okEndReal}`)
    await sleep(300)

    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="episode-save"]')
      if (b) b.click()
    })
    await sleep(2000)
    await page.screenshot(path.join(OUT, '02_after_save.png'))

    // ── ③ 重载、重新聚焦同一集，断言输入框回显已保存值 ──
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3000)
    await navToSeries()
    await page.evaluate((id) => {
      const row = document.querySelector(`[data-testid="episode-pick"][data-episode-id="${id}"]`)
      if (row) row.click()
    }, targetEpId)
    await sleep(700)
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="episode-edit"]')
      if (b) b.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-edit-panel"]'), { timeout: 10000 })
    await sleep(700)
    const readStart = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-skip-start"]')
      return el ? el.value : null
    })
    const readEnd = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-skip-end"]')
      return el ? el.value : null
    })
    check('BUG-496 保存后重载读回 episode-skip-start', readStart === startVal, `read=${readStart} expect=${startVal}`)
    check('BUG-496 保存后重载读回 episode-skip-end', readEnd === endVal, `read=${readEnd} expect=${endVal}`)
    await page.screenshot(path.join(OUT, '03_after_reload_readback.png'))

    // ── ④ 再次确认 SeriesEditPanel 仍不含 series-skip-start ──
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="series-desc-edit"]')
      if (b) b.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-edit-panel"]'), { timeout: 10000 })
    await sleep(500)
    const stillNoSeriesSkip = await page.evaluate(() => !document.querySelector('[data-testid="series-skip-start"]'))
    check('BUG-496 SeriesEditPanel 持久不含 series-skip-start', stillNoSeriesSkip)
    await page.screenshot(path.join(OUT, '04_series_edit_final.png'))

    // 收集页面错误用于诊断
    const pageErrs = page.pageErrors().concat(page.consoleErrors())
    if (pageErrs.length) {
      console.log('PAGE ERRORS:\n' + pageErrs.slice(0, 10).join('\n'))
    }
  } finally {
    await browser.close()
  }
  const passed = checks.filter((c) => c.ok).length
  console.log(`\nRESULT: ${passed}/${checks.length} passed`)
  require('fs').writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ passed, total: checks.length, checks }, null, 2))
  if (passed !== checks.length) process.exitCode = 1
})().catch((e) => { console.error('SCRIPT ERROR', e); process.exit(3) })
