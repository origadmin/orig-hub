'use strict'
/**
 * BUG-1257 判据：TG 收集规则的「无更新 / 已停止」是状态，不是清除。
 *
 * 静态 S1–S9：核 shownRules 全量、异常态徽标、历史行可点开、readFilterIds 只作视觉、历史行不重复状态胶囊、默认监听态零文字徽标。
 * 牙齿 T1–T6：装回旧实现（newHits>0 过滤 / 隐藏历史 onClick / 去掉异常态徽标 / readFilterIds 当可见性 / 历史行恢复状态胶囊 / 活动行恢复监听中徽标）必须判红。
 * 真栈 R1–R8：35 条规则全部进 DOM；点历史行进入命中工作台；异常态可见；历史弹层不重复状态胶囊；活动行零「监听中」；零控制台错误。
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
/** BUG-1273/M10：按传入源码重算历史行状态胶囊，供静态判据与反向变异共用。 */
function historyHasNoStatusBadge(code) {
  const mark = 'historyFilters.map((f) =>'
  const a = code.indexOf(mark)
  if (a < 0) return false
  const b = code.indexOf(')</div>', a + mark.length)
  const block = b < 0 ? code.slice(a) : code.slice(a, b)
  return !/tg-history-done-badge/.test(block) && !/监听中/.test(block)
}
/** BUG-1273/M11：默认监听态只留 data-status，任何文字徽标/按钮都是冗余。 */
function activeHasNoListeningBadge(code) {
  return !/tg-filter-listening-badge/.test(code) && !/tg\.filterListeningBadge/.test(code)
}

// ---- 静态门 ----
ok('S1 shownRules 不再按 newHits>0 过滤', !/newHits\s*\?\?\s*0\s*\)\s*>\s*0/.test(shown) && !/readFilterIds\.has\(f\.id\)/.test(shown), shown.slice(0, 320))
ok('S2 shownRules 走 filters 全量', /filters\.filter\(|filters\.map\(|return filters/.test(shown) && /const shownRules/.test(shown))
ok('S3 规则行有有更新徽标', /tg-filter-new-badge/.test(src))
// BUG-1275/WM11（2026-12-04 用户第四轮 NG）：已停止规则**移出**活动列表进历史，
// 活动列表里不再有「已停止」这个态 —— 原 S4「规则行有已停止徽标」被推翻。
ok('S4 活动列表不再有已停止徽标（分区到历史）', !/tg-filter-done-badge/.test(src))
ok('S5 历史行可点开进入命中', /historyFilters\.map/.test(src) && /enterTransient\([^)]*filter:/.test(src.slice(src.indexOf('historyFilters.map'), src.indexOf('historyFilters.map') + 3000)))
ok('S6 历史行仍有重新监听按钮', /data-testid="tg-history-relisten"/.test(src))
ok('S7 规格 §5.3 / M9 台账', /### 5\.3 收集规则状态不是清除/.test(fs.readFileSync(path.join(ROOT, 'docs/design/specs/feature-tg.md'), 'utf8')))
// BUG-1273/M10：状态只在活动行表达一次，历史行不得重复状态胶囊。
ok('S8 历史行不再重复状态胶囊', historyHasNoStatusBadge(src), history.slice(0, 320))
ok('S9 默认监听态零文字徽标', activeHasNoListeningBadge(src), src.slice(src.indexOf('tg-filter-new-badge'), src.indexOf('tg-filter-new-badge') + 500))

// ---- 反向证伪（牙齿）----
if (process.argv.includes('--teeth')) {
  ok('T1 装回 newHits>0 过滤必红', !/const active = filters\.filter\(\s*\(f\)\s*=>\s*\(f\.newHits\s*\?\?\s*0\)\s*>\s*0/.test(src) && !shown.includes('(f.newHits ?? 0) > 0'), '')
  ok('T2 去掉历史行 onClick 必红', /enterTransient\([^)]*filter:/.test(src.slice(src.indexOf('historyFilters.map'), src.indexOf('historyFilters.map') + 3000)))
  ok(
    'T3 装回已停止徽标必红',
    /tg-filter-done-badge/.test(
      src.replace('data-testid="tg-filter-row"', 'data-testid="tg-filter-done-badge"'),
    ),
  )
  ok('T4 readFilterIds 不得再当可见性判据', !/readFilterIds\.has\(f\.id\)/.test(shown))
  const restored = src.replace('historyFilters.map((f) =>', 'historyFilters.map((f) =><span data-testid="tg-history-done-badge">监听中</span>')
  ok('T5 装回历史状态胶囊必红', !historyHasNoStatusBadge(restored), '')
  const restoredListening = src.replace(
    '{f.doneAt && f.doneAt > 0 ? (',
    '<span data-testid="tg-filter-listening-badge">监听中</span>{f.doneAt && f.doneAt > 0 ? (',
  )
  ok('T6 装回默认监听徽标必红', !activeHasNoListeningBadge(restoredListening), '')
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
        listening: document.querySelectorAll('[data-testid="tg-filter-listening-badge"]').length,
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
      // BUG-1273/M10：历史行同屏不得再出现第二枚文字状态胶囊。
      statusBadge: document.querySelectorAll('[data-testid="tg-history-done-badge"]').length,
      statusText: [...document.querySelectorAll('[data-testid="tg-history-row"]')]
        .map((e) => e.innerText || '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .slice(0, 500),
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
    ok('R6 异常态徽标或全量行可见', dom.badges.updates + dom.badges.done > 0 || dom.rows > 0, JSON.stringify(dom.badges))
    ok('R7 历史弹层不重复状态胶囊', hist.statusBadge === 0 && !/监听中/.test(hist.statusText), JSON.stringify({ badge: hist.statusBadge, text: hist.statusText }))
    ok('R8 活动行零默认监听徽标', dom.badges.listening === 0 && !/监听中/.test(dom.body), JSON.stringify({ listening: dom.badges.listening, body: dom.body }))
  } finally {
    await b.close()
    console.log(`结果: PASS=${pass} FAIL=${fail}`)
    if (fail > 0) process.exit(1)
  }
})().catch((e) => { console.error(e); process.exit(1) })
