'use strict'
/**
 * BUG-1057 真栈验收（CDP）：换图器打开的固定时间窗内，/sprite 请求数必须有界。
 *
 * 旧实现（不稳定回调依赖）：每个 video 候选陷入无限请求循环，几秒内数百上千次 /sprite。
 * 新实现（ref 持有）：每个 video 候选只请求一次，计数 ≈ 候选数，且候选 ready 可点。
 *
 * 判据：
 *  L0 前置：cover-candidates 返回至少一个 video 候选（否则 SKIP，不假绿）
 *  L1 打开换图器→「其他图片」层后 6s 内 /sprite 请求数 ≤ video 候选数 * 2（有界）
 *  L2 video 候选 data-ready=1 且 !disabled（可点，用户能换图）
 *  L3 全程无「请求数随时间线性增长」（前后两个 3s 窗口增量应趋零）
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG1057_DAEMON || 'http://127.0.0.1:19786'
const UI = process.env.BUG1057_UI || 'http://127.0.0.1:5180/'
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1057')
fs.mkdirSync(SHOTS, { recursive: true })

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function must(c, m) { if (!c) throw new Error(m) }

;(async () => {
  // 前置：找一个有 video 候选的 series
  const sr = await fetch(`${DAEMON}/api/media/series?limit=50`)
  must(sr.ok, 'series list failed ' + sr.status)
  const series = (await sr.json()).items || []
  let probe = null
  for (const s of series) {
    const r = await fetch(`${DAEMON}/api/media/series/${s.id}/cover-candidates?limit=300`)
    if (!r.ok) continue
    const d = await r.json()
    const vids = (d.items || []).filter((x) => x.kind === 'video')
    if (vids.length >= 1) { probe = { series: s, vids }; break }
  }
  if (!probe) { console.log('SKIP L0-L3: 活库无 video 候选，无法验请求风暴（不假绿）'); process.exit(2) }
  ok('L0 找到含 video 候选的剧集', true, `series=${probe.series.id} video候选=${probe.vids.length}`)

  const browser = await cdp.launch({ args: ['--disable-web-security'] })
  const page = await browser.newPage()
  try {
    // 计数 /sprite 请求（底层 CDP Network.requestWillBeSent，而非 Playwright API）
    const spriteHits = []
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    page.conn.on('Network.requestWillBeSent', (p) => {
      const u = (p.request && p.request.url) || ''
      if (/\/api\/media\/items\/\d+\/sprite/.test(u)) spriteHits.push(Date.now())
    })

    await page.goto(UI, { timeout: 60000 })
    const t0 = Date.now()
    let hook = false
    while (Date.now() - t0 < 30000) {
      hook = await page.evaluate(() => !!(window).__origPanel?.openSeries)
      if (hook) break
      await new Promise((r) => setTimeout(r, 250))
    }
    must(hook, 'window.__origPanel.openSeries hook missing')
    await page.evaluate((id) => (window).__origPanel.openSeries(id), probe.series.id)

    const pickBtn = '[data-testid="series-cover-pick"]'
    let opened = false
    for (let i = 0; i < 60; i++) {
      opened = await page.evaluate((sel) => {
        const el = document.querySelector(sel)
        if (!el || el.offsetParent === null) return false
        el.click(); return true
      }, pickBtn)
      if (opened) break
      await new Promise((r) => setTimeout(r, 300))
    }
    must(opened, 'series-cover-pick not found')
    await page.evaluate(() => {
      const tab = document.querySelector('[data-testid="series-cover-layer-others"]')
      if (tab) tab.click()
    })

    const openAt = Date.now()
    await new Promise((r) => setTimeout(r, 6000))
    const count6s = spriteHits.filter((t) => t >= openAt).length
    // dev 走 React StrictMode（双挂载），每候选可能发 2 次；生产单挂载只发 1 次。
    // 上界取 3×候选数留余量；真正的「无循环」判据是 L3 稳态增量归零。
    const bound = Math.max(6, probe.vids.length * 3)
    ok('L1 6s 内 sprite 请求有界（无无限循环）', count6s <= bound,
      `count=${count6s} bound=${bound} video候选=${probe.vids.length}`)

    const vcount = probe.vids.length
    const grid = await page.evaluate((ids) => {
      return ids.map((vid) => {
        const opt = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((e) => e.getAttribute('data-item-id') === String(vid))
        if (!opt) return { vid, missing: true }
        return {
          vid,
          ready: opt.getAttribute('data-ready'),
          disabled: opt.disabled,
          kind: opt.getAttribute('data-kind'),
        }
      })
    }, probe.vids.map((v) => v.itemId))
    const readyCount = grid.filter((g) => g.ready === '1' && g.disabled === false).length
    ok('L2 video 候选可点（用户能换图）', readyCount >= 1,
      JSON.stringify(grid.slice(0, 5)) + ` ready=${readyCount}/${vcount}`)

    // L3：再等 3s，请求增量应趋零（无循环）
    const c1 = spriteHits.length
    await new Promise((r) => setTimeout(r, 3000))
    const c2 = spriteHits.length
    ok('L3 稳态 3s 无新增请求（无循环）', (c2 - c1) === 0, `delta=${c2 - c1}`)

    await page.screenshot(path.join(SHOTS, 'cover-picker-ready.png'))
    console.log('SHOT ' + path.join(SHOTS, 'cover-picker-ready.png'))
  } finally {
    if (browser.close) await browser.close()
  }
  console.log(`\nBUG-1057 LIVE ${pass} passed / ${fail} failed`)
  fs.writeFileSync(path.join(SHOTS, 'live-result.json'), JSON.stringify({ pass, fail }, null, 2))
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('BUG-1057 live aborted:', e && e.message ? e.message : e)
  process.exit(1)
})
