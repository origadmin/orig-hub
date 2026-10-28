#!/usr/bin/env node
/** 一次性取证截图：剧集图册分组（BUG-060 ③）。用法 node _shot_series_album_060.cjs <seriesId> <outPath> */
const path = require('path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
const APP = 'http://127.0.0.1:5180/'
const sid = Number(process.argv[2] || 5)
const out = process.argv[3] || path.join(process.env.TEMP || '.', 'series-album-060.png')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
;(async () => {
  const b = await cdp.launch()
  const p = await b.newPage()
  await p.goto(APP, { timeout: 60000 })
  await p.waitForFunction(() => !!document.querySelector('[data-testid="nav-child-lib-series"]'), { timeout: 60000 })
  await p.evaluate(() => document.querySelector('[data-testid="nav-child-lib-series"]').click())
  await sleep(1500)
  await p.evaluate((id) => document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click(), sid)
  await p.waitForFunction(() => !!document.querySelector('[data-testid="series-album"]'), { timeout: 20000 })
  await sleep(800)
  const info = await p.evaluate(() =>
    [...document.querySelectorAll('[data-testid="series-album-group"]')].map((g) => ({
      kind: g.getAttribute('data-kind'),
      count: g.getAttribute('data-count'),
      head: (g.querySelector('[data-testid="series-album-group-head"]')?.textContent || '').trim(),
      thumbs: g.querySelectorAll('[data-testid="series-album-item"]').length,
    })),
  )
  console.log(JSON.stringify(info, null, 2))
  const box = await p.evaluate(() => {
    const el = document.querySelector('[data-testid="series-album"]')
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
  })
  await p.screenshot(out, { clip: { x: box.x - 8, y: box.y - 8, width: box.w + 16, height: box.h + 16 } })
  console.log('shot', out, JSON.stringify(box))
  await b.close()
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
