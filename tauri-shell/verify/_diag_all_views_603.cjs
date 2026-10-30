'use strict'
/**
 * 全视图现状取证（只读）：逐个 nav 域截图 + dump 行文本。
 * 用途：确认用户截图里的「单列文件列表（config / events）」来自哪个视图，
 * 并一次性记录当前所有一级视图的真实渲染状态。
 *
 * 用法：node tauri-shell/verify/_diag_all_views_603.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'all-views')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const VIEWS = ['nav-files', 'nav-download', 'nav-series', 'nav-tg', 'nav-share', 'nav-settings']

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.setViewport({ width: 1343, height: 827 })
  await page.goto(APP, { waitUntil: 'load', timeout: 60000 })
  await sleep(3000)

  const report = []
  for (const v of VIEWS) {
    const ok = await page.evaluate((sel) => {
      const el = document.querySelector(`[data-testid="${sel}"]`)
      if (!el) return false
      el.click()
      return true
    }, v)
    await sleep(2500)
    const info = await page.evaluate(() => {
      const rows = []
      const seen = new Set()
      const nodes = document.querySelectorAll('[data-testid]')
      for (const n of nodes) {
        const id = n.getAttribute('data-testid')
        if (!/-row$|-card$|file-list-row|cache-task-row|series-card$/.test(id)) continue
        if (seen.has(id)) continue
        seen.add(id)
        const list = document.querySelectorAll(`[data-testid="${id}"]`)
        const texts = []
        for (let i = 0; i < Math.min(list.length, 12); i++) {
          texts.push((list[i].innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70))
        }
        rows.push({ testid: id, count: list.length, sample: texts })
      }
      const ctx = document.querySelector('[data-testid="context-bar-title"]')
      return { ctx: ctx ? ctx.innerText.replace(/\s+/g, ' ') : null, rows }
    })
    await page.screenshot(path.join(OUT, v + '.png'))
    console.log('=== ' + v + ' (clicked=' + ok + ') ctx=' + info.ctx + ' ===')
    for (const r of info.rows) {
      console.log('  [' + r.testid + '] x' + r.count)
      r.sample.forEach((t, i) => console.log('     ' + String(i + 1).padStart(2) + ' | ' + t))
    }
    report.push({ view: v, clicked: ok, ...info })
  }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  console.log('shots -> ' + OUT)
  await browser.close()
}

main().catch((e) => {
  console.error('FAILED: ' + e.message)
  process.exit(1)
})
