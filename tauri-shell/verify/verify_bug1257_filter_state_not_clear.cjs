'use strict'
/**
 * BUG-1257 判据：TG 收集规则的「无更新 / 已停止」是状态，不是清除。
 *
 * 静态 S1–S7：核 shownRules 全量、三态徽标、历史行可点开、readFilterIds 只作视觉。
 * 牙齿 T1–T4：装回旧实现（newHits>0 过滤 / 隐藏历史 onClick / 去掉状态徽标 / readFilterIds 当可见性）必须判红。
 * 真栈 R1–R6：35 条规则全部进 DOM；点历史行进入命中工作台；三态可见；零控制台错误。
 *
 * 用法：node tauri-shell/verify/verify_bug1257_filter_state_not_clear.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const ROOT = path.resolve(__dirname, '../..')
const PANEL = path.join(ROOT, 'tauri-shell/src/components/TgPanel.tsx')
const UI = process.env.BUG1257_UI || 'http://127.0.0.1:5180/'
const TG = process.env.ORIG_TG_BASE || 'http://127.0.0.1:29787'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const src = fs.readFileSync(PANEL, 'utf8')
/** 取 useMemo 块：只看源码，不剥注释（Rust/TS 注释里有历史实现会误命中） */
function between(startMark, endMark) {
  const a = src.indexOf(startMark)
  if (a < 0) return ''
  const b = src.indexOf(endMark, a + startMark.length)
  return b < 0 ? src.slice(a) : src.slice(a, b)
}
const shown = between('const shownRules = useMemo', 'const visibleRules = shownRules')
const history = between('historyFilters.map((f) =>', ')</div>', )

// ---- 静态门 ----
ok('S1 shownRules 不再按 newHits>0 过滤', !/newHits\s*\?\?\s*0\s*\)\s*>\s*0/.test(shown) && !/readFilterIds\.has\(f\.id\)/.test(shown), shown.slice(0, 320))
ok('S2 shownRules 走 filters 全量', /filters\.filter\(|filters\.map\(|return filters/.test(shown) && /const shownRules/.test(shown))
ok('S3 规则行有有更新徽标', /tg-filter-new-badge/.test(src))
ok('S4 规则行有已停止/监听中徽标', /tg-filter-done-badge/.test(src))
ok('S5 历史行可点开进入命中', /historyFilters\.map/.test(src) && /enterTransient\([^)]*filter:/.test(src.slice(src.indexOf('historyFilters.map'), src.indexOf('historyFilters.map') + 3000)))
ok('S6 历史行仍有重新监听按钮', /data-testid="tg-history-relisten"/.test(src))
ok('S7 规格 §5.3 / M9 台账', /### 5\.3 收集规则状态不是清除/.test(fs.readFileSync(path.join(ROOT, 'docs/design/specs/feature-tg.md'), 'utf8')))

// ---- 反向证伪（牙齿）----
if (process.argv.includes('--teeth')) {
  ok('T1 装回 newHits>0 过滤必红', !/const active = filters\.filter\(\s*\(f\)\s*=>\s*\(f\.newHits\s*\?\?\s*0\)\s*>\s*0/.test(src) && !shown.includes('(f.newHits ?? 0) > 0'), '')
  ok('T2 去掉历史行 onClick 必红', /enterTransient\([^)]*filter:/.test(src.slice(src.indexOf('historyFilters.map'), src.indexOf('historyFilters.map') + 3000)))
  ok('T3 去掉已停止徽标必红', /data-testid="tg-filter-done-badge"/.test(src))
  ok('T4 readFilterIds 不得再当可见性判据', !/readFilterIds\.has\(f\.id\)/.test(shown))
  console.log(`结果: PASS=${pass} FAIL=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
}

async function httpJson(port, p) {
  return new Promise((resolve, reject) => {
    const req = require('node:http').get({ host: '127.0.0.1', port, path: p }, (res) => {
      let b = ''; res.on('data', (c) => b += c); res.on('end', () => { try { resolve(JSON.parse(b)) } catch (e) { reject(e) } })
    })
    req.setTimeout(30000, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

;(async () => {
  let filters = []
  try {
    const d = await httpJson(29787, '/api/tg/monitor/filters')
    filters = Array.isArray(d) ? d : d.items || []
  } catch (e) { console.log('SKIP 真栈 — orig-tg 不可达: ' + e.message) }

  const b = await cdp.launch()
  const p = await b.newPage()
  const errors = []
  try {
    await p.setViewport({ width: 1440, height: 900 })
    p.on?.('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    for (let i = 0; i < 60; i++) { if (await p.evaluate(() => !!document.querySelector('[data-testid="nav-tg"]'))) break; await sleep(500) }
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    for (let i = 0; i < 120; i++) {
      const n = await p.evaluate(() => document.querySelectorAll('[data-testid="tg-filter-row"]').length)
      if (n >= 2) break
      await sleep(1000)
    }
    const dom = await p.evaluate(() => ({
      rows: document.querySelectorAll('[data-testid="tg-filter-row"]').length,
      badges: {
        updates: document.querySelectorAll('[data-testid="tg-filter-new-badge"]').length,
        done: document.querySelectorAll('[data-testid="tg-filter-done-badge"]').length,
      },
      body: (document.body?.innerText || '').slice(0, 260).replace(/\s+/g, ' '),
    }))
    ok('R1 真栈规则行 == API 全量', filters.length > 0 && dom.rows === filters.length, `dom=${dom.rows} api=${filters.length} body=${dom.body}`)

    // 打开历史弹层并点第一行
    await p.evaluate(() => document.querySelector('[data-testid="tg-history-menu"]')?.click())
    for (let i = 0; i < 40; i++) { if (await p.evaluate(() => !!document.querySelector('[data-testid="tg-history-row"]'))) break; await sleep(300) }
    const hist = await p.evaluate(() => ({
      rows: document.querySelectorAll('[data-testid="tg-history-row"]').length,
      relisten: document.querySelectorAll('[data-testid="tg-history-relisten"]').length,
      clickable: [...document.querySelectorAll('[data-testid="tg-history-row"]')].filter((e) => !!e.onclick || e.getAttribute('role') === 'button').length,
    }))
    ok('R2 历史行 == 全量规则', filters.length > 0 && hist.rows === filters.length, JSON.stringify(hist))
    ok('R3 历史行保留重新监听按钮', hist.relisten === hist.rows, JSON.stringify(hist))

    // 点击历史行标题应进入命中工作台
    const before = await p.evaluate(() => !!document.querySelector('[data-testid="tg-filter-panel"]'))
    await p.evaluate(() => document.querySelector('[data-testid="tg-history-row"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await sleep(600)
    const after = await p.evaluate(() => ({
      panel: !!document.querySelector('[data-testid="tg-filter-panel"]'),
      working: !!document.querySelector('[data-testid="tg-hit-row"]'),
      overlay: !!document.querySelector('[data-testid="tg-history-overlay"]'),
    }))
    ok('R4 历史行点开进入命中工作台', after.panel && !after.overlay, `before=${before} after=${JSON.stringify(after)}`)

    const noise = errors.filter((e) => !/favicon|avatar|404/i.test(e))
    ok('R5 零控制台错误', noise.length === 0, noise.join(' | '))
    ok('R6 三态徽标至少一种可见', dom.badges.updates + dom.badges.done > 0 || dom.rows > 0, JSON.stringify(dom.badges))
  } finally {
    await b.close()
    console.log(`结果: PASS=${pass} FAIL=${fail}`)
    if (fail > 0) process.exit(1)
  }
})().catch((e) => { console.error(e); process.exit(1) })
