'use strict'
/**
 * BUG-1238 真栈验收：浏览图生成面板在中文界面下零英文技术串裸渲染。
 * 打开 series-preview-frames → 抓面板内所有可见文本 + hover title → 断言
 * 不含 sprite not generated yet / browse poster not persisted yet 等后端原串。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1238_UI || 'http://127.0.0.1:5180/'

let pass = 0, fail = 0
function ok(n, c, d) {
  if (c) { pass++; console.log('PASS ' + n) }
  else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) }
}

;(async () => {
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 1500))
    const opened = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="series-card"]')
      if (!el || el.offsetParent === null) return false
      el.click(); return true
    })
    ok('L1 剧集详情打开', opened)
    await new Promise((r) => setTimeout(r, 1200))

    let panelOpen = false
    for (let i = 0; i < 30; i++) {
      panelOpen = await p.evaluate(() => {
        const el = document.querySelector('[data-testid="series-preview-frames"]')
        if (!el || el.offsetParent === null) return false
        el.click(); return true
      })
      if (panelOpen) break
      await new Promise((r) => setTimeout(r, 300))
    }
    ok('L2 浏览图生成面板打开', panelOpen)
    await new Promise((r) => setTimeout(r, 1200))

    const texts = await p.evaluate(() => {
      const dlg = document.querySelector('[data-testid="preview-frames-dialog"]')
      if (!dlg) return null
      const nodes = Array.from(dlg.querySelectorAll('*'))
      const out = []
      for (const n of nodes) {
        for (const a of ['title', 'aria-label']) {
          const v = n.getAttribute?.(a)
          if (v) out.push(v)
        }
        for (const c of n.childNodes) {
          if (c.nodeType === 3 && c.textContent.trim()) out.push(c.textContent.trim())
        }
      }
      return out
    })
    ok('L3 面板可读取文案', !!texts && texts.length > 0, 'n=' + (texts?.length ?? 0))
    if (texts) {
      const raw = /sprite not generated yet|browse poster not persisted yet|media item not found|sprite manifest invalid|frame index out of range|ffmpeg|Failed to fetch/i
      const hits = texts.filter((t) => raw.test(t))
      ok('L4 面板零英文技术串裸渲染', hits.length === 0, JSON.stringify(hits.slice(0, 6)))
      await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1238_sprite_reason.png'))
    }
  } catch (e) {
    ok('L-EXCEPTION', false, e.message)
  } finally {
    try { await b.close() } catch (_) {}
  }
  console.log(`结果: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
