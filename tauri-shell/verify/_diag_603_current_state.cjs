'use strict'
/**
 * BUG-603 现状取证（只读）：请求风暴量化 + 文件视图行文本 dump。
 *
 * 目的：把用户的截图（文件列表里交替出现 config / events）变成可复算的数字，
 * 同时量化 /api/config 与 /api/events 的实际请求速率。
 *
 * 用法：node tauri-shell/verify/_diag_603_current_state.cjs
 * 产物：verify_shots/603-current/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', '603-current')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const SAMPLE_MS = Number(process.env.SAMPLE_MS || 25000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function normPath(u) {
  try {
    const url = new URL(u)
    let p = url.pathname.replace(/\/-?\d{6,}/g, '/:id').replace(/\/\d{4,}/g, '/:n')
    if (url.search) p += '?' + [...url.searchParams.keys()].sort().join(',')
    return p
  } catch {
    return u.slice(0, 80)
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.setViewport({ width: 1343, height: 827 })
  const conn = page.conn || page._conn
  const sid = page.sessionId

  const reqs = []
  conn.on('Network.requestWillBeSent', (p) => {
    if (p.sessionId && p.sessionId !== sid) return
    reqs.push({ id: p.requestId, url: p.request.url, t: Date.now() })
  })
  const failed = []
  conn.on('Network.loadingFailed', (p) => {
    if (p.sessionId && p.sessionId !== sid) return
    const hit = reqs.find((r) => r.id === p.requestId)
    failed.push({ url: hit ? hit.url : p.requestId, err: p.errorText })
  })
  await conn.send('Network.enable', {}, { sessionId: sid })

  await page.goto(APP, { waitUntil: 'load', timeout: 60000 })
  await sleep(2500)

  // 进文件管理域（用户截图所在视图）
  try {
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-files"]')
      if (el) el.click()
    })
    await sleep(2000)
  } catch (e) {
    console.log('nav-files click skipped: ' + e.message)
  }

  const t0 = Date.now()
  const base = reqs.length
  await sleep(SAMPLE_MS)
  const window = reqs.slice(base)
  const secs = (Date.now() - t0) / 1000

  const byPath = {}
  for (const r of window) {
    const k = normPath(r.url)
    byPath[k] = (byPath[k] || 0) + 1
  }
  const top = Object.entries(byPath).sort((a, b) => b[1] - a[1])

  console.log('=== 采样窗口 %ss，请求 %d（%.2f req/s） ===', secs.toFixed(1), window.length, window.length / secs)
  console.log('--- 路径分桶 Top 12 ---')
  for (const [p, n] of top.slice(0, 12)) console.log(String(n).padStart(6) + '  ' + p)
  const cfg = window.filter((r) => /\/api\/config/.test(r.url)).length
  const evt = window.filter((r) => /\/api\/events/.test(r.url)).length
  console.log('--- 关键项 ---')
  console.log('api/config 次数: ' + cfg)
  console.log('api/events 次数: ' + evt)

  const failByPath = {}
  for (const f of failed) {
    const k = normPath(f.url)
    failByPath[k] = (failByPath[k] || 0) + 1
  }
  console.log('--- 失败 Top 8 ---')
  for (const [p, n] of Object.entries(failByPath).sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    console.log(String(n).padStart(6) + '  ' + p)
  }

  const rows = await page.evaluate(() => {
    const out = []
    const nodes = document.querySelectorAll('[data-testid="file-list-row"]')
    for (let i = 0; i < Math.min(nodes.length, 40); i++) {
      out.push((nodes[i].innerText || '').replace(/\s+/g, ' ').trim().slice(0, 90))
    }
    return { count: nodes.length, rows: out }
  })
  console.log('=== 文件视图行数: ' + rows.count + ' ===')
  rows.rows.forEach((t, i) => console.log(String(i + 1).padStart(3) + ' | ' + t))

  const banner = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="files-unavailable-banner"]')
    return el ? el.innerText.replace(/\s+/g, ' ') : null
  })
  console.log('=== 不可用横幅: ' + (banner || '(无)'))

  await page.screenshot(path.join(OUT, 'files-view.png'))
  console.log('shot -> ' + path.join(OUT, 'files-view.png'))

  fs.writeFileSync(
    path.join(OUT, 'report.json'),
    JSON.stringify({ window: window.length, secs, top, cfg, evt, rows: rows.rows, banner }, null, 2),
  )
  await browser.close()
}

main().catch((e) => {
  console.error('FAILED: ' + e.message)
  process.exit(1)
})
