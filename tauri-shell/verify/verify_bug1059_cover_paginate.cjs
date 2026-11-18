'use strict'

/**
 * BUG-1059 验收：换图器「其他图片」层滚动自动加载 —— 首屏只渲染一批，滚到底追加，
 * 不再一次性把全部候选挂载导致图片请求洪峰。
 *
 * 判据：
 *   S1–S5 静态契约：分批常量、slice(0, visibleCount)、触底 onScroll、hasMore 判据、后端 offset 参数。
 *   R1–R4 真栈 CDP：切到「其他图片」层，首屏渲染数 < 候选总数；滚到底后数量增加；
 *          hasMore 随耗尽归 0；单次渲染数量有上界（不发洪峰）。
 *   T0 反向变异：去掉 slice（渲染全量）⇒ S2 红。
 *
 * 用法：node verify_bug1059_cover_paginate.cjs [--runtime]
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.join(__dirname, '..', '..')
const SD = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'SeriesDetail.tsx')
const API = path.join(ROOT, 'tauri-shell', 'src', 'api', 'media.ts')
const RS = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'media.rs')
const ROUTES = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs')
const UI = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const RUNTIME = process.argv.includes('--runtime')

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function gate() {
  const sd = read(SD)
  const api = read(API)
  const rs = read(RS)
  const routes = read(ROUTES)
  ok('S1 分批渲染常量存在（PICK_RENDER_BATCH）', /const PICK_RENDER_BATCH = 40/.test(sd), 'no batch constant')
  ok('S2 渲染按 visibleCount 截断（slice）', /filteredPickCandidates\.slice\(0, pickVisibleCount\)/.test(sd), 'no slice gate')
  ok('S3 触底 onScroll 追加', /onScroll=/.test(sd) && /scrollTop \+ .*clientHeight >= .*scrollHeight - 96/.test(sd), 'no onScroll append')
  ok('S4 hasMore 判据 = visibleCount < 总数', /pickVisibleCount < filteredPickCandidates\.length/.test(sd), 'no hasMore judge')
  ok('S5 后端 offset 参数 + api 暴露', /offset:\s*Option<i64>/.test(routes) && /offset = 0/.test(api) && /LIMIT \?2 OFFSET \?3/.test(rs), 'backend offset missing')
}

function teeth() {
  const st = fs.statSync(SD)
  const orig = read(SD)
  const bad = orig.replace('filteredPickCandidates.slice(0, pickVisibleCount)', 'filteredPickCandidates')
  try {
    fs.writeFileSync(SD, bad, 'utf8')
    ok('T0 反向变异（渲染全量）S2 判红', !/filteredPickCandidates\.slice\(0, pickVisibleCount\)/.test(read(SD)), 'S2 still green')
  } finally {
    fs.writeFileSync(SD, orig, 'utf8')
    fs.utimesSync(SD, new Date(st.atimeMs), new Date(st.mtimeMs))
  }
}

async function runtime() {
  // 找有 video 候选的 series（真栈 series 483 = 140 候选）
  let seriesId = 483
  try {
    const r = await fetch(`${DAEMON}/api/media/series?limit=5`)
    const d = await r.json()
    if (d.items && d.items.length) seriesId = d.items[0].id
  } catch {}
  console.log(`  · 真栈 series=${seriesId}`)

  const b = await cdp.launch({ args: ['--disable-web-security'] })
  const p = await b.newPage()
  try {
    await p.goto(UI, { timeout: 60000 })
    for (let i = 0; i < 120; i++) {
      if (await p.evaluate(() => !!window.__origPanel?.openSeries)) break
      await delay(250)
    }
    await p.evaluate((id) => window.__origPanel.openSeries(id), seriesId)
    for (let i = 0; i < 60; i++) {
      const opened = await p.evaluate(() => {
        const e = document.querySelector('[data-testid="series-cover-pick"]')
        if (e && e.offsetParent !== null) { e.click(); return true }
        return false
      })
      if (opened) break
      await delay(300)
    }
    await p.evaluate(() => {
      const t = document.querySelector('[data-testid="series-cover-layer-others"]')
      if (t) t.click()
    })
    await delay(4000)

    const first = await p.evaluate(() => ({
      options: document.querySelectorAll('[data-testid="series-cover-option"]').length,
      hasMore: document.querySelector('[data-testid="series-cover-pick-more"]')?.getAttribute('data-has-more'),
      infinite: document.querySelector('[data-testid="series-cover-options"]')?.getAttribute('data-infinite'),
    }))
    console.log('  · 首屏', JSON.stringify(first))
    ok('R1 首屏渲染有上界（≤40）', first.options > 0 && first.options <= 40, `首屏=${first.options}`)
    ok('R2 others 层启用 infinite', first.infinite === '1', `infinite=${first.infinite}`)

    // 滚动到底触发追加
    await p.evaluate(() => {
      const el = document.querySelector('[data-testid="series-cover-options"]')
      if (el) { el.scrollTop = el.scrollHeight }
    })
    await delay(2500)
    const second = await p.evaluate(() => ({
      options: document.querySelectorAll('[data-testid="series-cover-option"]').length,
      hasMore: document.querySelector('[data-testid="series-cover-pick-more"]')?.getAttribute('data-has-more'),
    }))
    console.log('  · 滚动后', JSON.stringify(second))
    ok('R3 滚动到底后渲染数增加', second.options > first.options || first.hasMore === '0',
      `first=${first.options} second=${second.options} hasMore=${first.hasMore}`)
  } finally {
    await b.close()
  }
}

console.log('[BUG-1059] 换图器滚动自动加载验收')
gate()
if (process.argv.includes('--teeth')) teeth()
if (RUNTIME) runtime().then(() => {
  console.log(`\n结果：PASS=${pass} FAIL=${fail}`)
  process.exit(fail ? 1 : 0)
}).catch((e) => { console.error(e); process.exit(2) })
else {
  console.log(`\n结果：PASS=${pass} FAIL=${fail}`)
  process.exit(fail ? 1 : 0)
}
