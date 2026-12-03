'use strict'
/**
 * BUG-1249/1250 取证：花絮（omake/pt）在剧集详情里是否可达、水印裁定入口是否可见。
 * 用法：node tauri-shell/verify/_probe_bug1249_extra_browse.cjs
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const ROOT = path.resolve(__dirname, '../..')
const OUT = path.join(ROOT, 'verify_shots')
const UI = process.env.BUG1249_UI || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(p, expr, timeoutMs = 20000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const ok = await p.evaluate(`(() => { try { return !!(${expr}) } catch (e) { return false } })()`)
    if (ok) return true
    await sleep(400)
  }
  return false
}

async function main() {
  const b = await cdp.launch()
  const p = await b.newPage()
  const out = {}
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await waitFor(p, `document.querySelectorAll('[data-testid="series-card"]').length > 0`)

    // 找到目标剧集卡（风华神女录 / 有五个姐姐的我）
    out.cards = await p.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="series-card"]'))
      return cards.slice(0, 2).map((c) => c.outerHTML.slice(0, 700))
    })
    const opened = await p.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="series-card"]'))
      const hit = cards.find((c) => (c.getAttribute('data-series-id') === '951'))
      if (!hit) return false
      hit.click(); return true
    })
    out.opened = opened
    await sleep(2500)

    out.detail = await p.evaluate(() => {
      const g = (s) => Array.from(document.querySelectorAll(s))
      const txt = (s) => { const e = document.querySelector(s); return e ? (e.textContent || '').trim().slice(0, 140) : null }
      return {
        title: txt('[data-testid="series-detail-title"]') || txt('[data-testid="page-title"]'),
        mainRows: g('[data-testid="episode-row"]').length,
        extraBucket: !!document.querySelector('[data-testid="episode-extra-bucket"]'),
        extraRows: g('[data-testid="episode-extra-row"]').map((e) => ({
          type: e.getAttribute('data-content-type'),
          epId: e.getAttribute('data-episode-id'),
          text: (e.textContent || '').trim().slice(0, 80),
        })),
        rightEmpty: txt('[data-testid="episode-detail-empty"]'),
        testids: Array.from(new Set(g('[data-testid]').map((e) => e.getAttribute('data-testid')))).filter((t) => /episode|watermark|source/.test(t)).slice(0, 60),
      }
    })

    if (out.detail.extraRows.length) {
      await p.evaluate(() => document.querySelector('[data-testid="episode-extra-row"]')?.click())
      await sleep(1500)
      out.afterClick = await p.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button,[role="button"]'))
        return {
          playButtons: btns.map((b) => (b.textContent || '').trim()).filter((t) => /播放|继续播放/.test(t)).slice(0, 8),
          focused: document.querySelector('[data-testid="episode-extra-row"]')?.getAttribute('aria-current'),
          rightText: (document.querySelector('section:last-of-type')?.textContent || '').trim().slice(0, 180),
        }
      })
    }
    await p.screenshot(path.join(OUT, 'bug1249_extra_browse.png'))
  } catch (e) { out.error = e.message } finally { try { await b.close() } catch (_) {} }
  require('node:fs').writeFileSync(path.join(OUT, 'bug1249_extra_browse.json'), JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out, null, 2))
}
main()
