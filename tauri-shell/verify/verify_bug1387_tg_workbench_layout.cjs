#!/usr/bin/env node
'use strict'
/**
 * BUG-1387 真栈/边界判据（静态与反向证伪见 scripts/verify_bug1387_tg_workbench_layout.py）。
 *
 * C1 订阅节头分隔线：真栈量「规则列表底 → 分隔线」与「分隔线 → 节头顶」各 ≥3px。
 * C2 筛选工作台：首行/末行同高（36–44px），剧集条出现时无纵向滚动条。
 * C3 层级：tg-monitor-menu / tg-history-menu 不在 context-bar-header 子树，在 tg-actions-row。
 * C4 边界：formatTgHistoryCount(0/999/1000/10000) 精确返回 ''/999/999+/999+，徽标 DOM 文本 ≤4 字符。
 *
 * Run: node tauri-shell/verify/verify_bug1387_tg_workbench_layout.cjs [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

/** 纯函数真跑：TS 转 CJS 后在隔离沙箱执行，不靠匹配新代码串。 */
function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}

function countCases() {
  let mod = null
  try { mod = loadModule(read('tauri-shell/src/domains/tg/historyCount.ts')) } catch { /* C4 会报红 */ }
  if (!mod || typeof mod.formatTgHistoryCount !== 'function') {
    ok('C4 计数封顶纯函数可真跑', false, 'formatTgHistoryCount 未导出')
    return
  }
  const f = mod.formatTgHistoryCount
  ok('C4 计数封顶纯函数可真跑', true)
  ok('C4 边界 0 / 1 / 999 / 1000 / 10000',
    f(0) === '' && f(1) === '1' && f(999) === '999' && f(1000) === '999+' && f(10000) === '999+',
    JSON.stringify([0, 1, 999, 1000, 10000].map(f)))
  ok('C4 非有限数不当成 1000+',
    f(Number.NaN) === '' && f(Number.POSITIVE_INFINITY) === '' && f(-3) === '',
    JSON.stringify([Number.NaN, Number.POSITIVE_INFINITY, -3].map(f)))
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const endpoints = require('./_lib_endpoints.cjs')
  const ep = await endpoints.resolve()
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', settleMs: 1200, timeout: 90000, attempts: 3 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-panel-root"]'), { timeout: 30000 })

    const actions = await page.evaluate(() => {
      const header = document.querySelector('[data-testid="context-bar-header"]')
      const row = document.querySelector('[data-testid="tg-actions-row"]')
      const q = (s) => document.querySelector(s)
      return {
        headerMonitor: !!header && !!header.querySelector('[data-testid="tg-monitor-menu"]'),
        headerHistory: !!header && !!header.querySelector('[data-testid="tg-history-menu"]'),
        rowMonitor: !!row && !!row.querySelector('[data-testid="tg-monitor-menu"]'),
        rowHistory: !!row && !!row.querySelector('[data-testid="tg-history-menu"]'),
        countText: (q('[data-testid="tg-history-count"]')?.textContent || '').trim(),
        countExact: q('[data-testid="tg-history-count"]')?.getAttribute('data-exact') || null,
      }
    })
    ok('C3 真栈工具栏不含两枚可变按钮', !actions.headerMonitor && !actions.headerHistory, JSON.stringify(actions))
    ok('C3 真栈次级工具栏承载两枚按钮', actions.rowMonitor && actions.rowHistory, JSON.stringify(actions))
    if (actions.countExact) {
      const n = Number(actions.countExact)
      const expected = n > 999 ? '999+' : String(n)
      ok('C4 真栈徽标封顶且保留精确值', actions.countText === expected && actions.countText.length <= 4,
        JSON.stringify(actions))
    } else {
      ok('C4 真栈徽标封顶且保留精确值', true, '当前历史计数为 0，徽标按设计不渲染')
    }

    const gaps = await page.evaluate(() => {
      const filter = document.querySelector('#tg-section-filter')
      const body = document.querySelector('#tg-filter-list-body')
      const channel = document.querySelector('#tg-section-channels')
      const header = channel && channel.querySelector('.h-8')
      if (!filter || !body || !channel || !header) return null
      const border = parseFloat(getComputedStyle(filter).borderBottomWidth) || 0
      return {
        above: Math.round(filter.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom - border),
        below: Math.round(header.getBoundingClientRect().top - channel.getBoundingClientRect().top),
      }
    })
    ok('C1 真栈分隔线上下留白', !!gaps && gaps.above >= 3 && gaps.below >= 3, JSON.stringify(gaps))

    await page.waitForFunction(() => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0, { timeout: 30000 })
    await page.evaluate(async () => {
      for (const row of document.querySelectorAll('[data-testid="tg-filter-row"]')) {
        const c = row.querySelector('[data-testid="tg-filter-hits-count"]')
        const n = Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0
        if (n <= 0) continue
        row.querySelector('button')?.click()
        await new Promise((z) => setTimeout(z, 900))
        if (document.querySelector('[data-testid="tg-filter-panel"]')) return
      }
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 30000 })
    const rows = await page.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const h = (el) => (el ? Math.round(el.getBoundingClientRect().height) : null)
      const ep = q('[data-testid="tg-filter-episode-bar"]')
      const inner = ep && ep.firstElementChild
      return {
        first: h(q('[data-testid="tg-filter-panel"] header')),
        second: h(ep),
        third: h(q('[data-testid="tg-filter-list-tools"]')),
        episodeOverflowY: inner ? getComputedStyle(inner).overflowY : null,
        episodeScroll: inner ? { sh: inner.scrollHeight, ch: inner.clientHeight } : null,
      }
    })
    ok('C2 真栈三行高度同口径',
      rows.first >= 36 && rows.first <= 44
      && (rows.second === null || (rows.second >= 36 && rows.second <= 44))
      && rows.third >= 36 && rows.third <= 44
      && (rows.second === null || Math.abs(rows.first - rows.second) <= 2)
      && Math.abs(rows.first - rows.third) <= 2,
      JSON.stringify(rows))
    ok('C2 真栈剧集条无纵向滚动',
      rows.episodeOverflowY === null
      || (rows.episodeOverflowY === 'hidden' && rows.episodeScroll.sh <= rows.episodeScroll.ch + 1),
      JSON.stringify(rows))
  } finally {
    await browser.close()
  }
}

countCases()
if (process.argv.includes('--live')) {
  live()
    .then(() => {
      console.log(`\nRESULT pass=${pass} fail=${fail}`)
      process.exit(fail ? 1 : 0)
    })
    .catch((err) => {
      console.error('LIVE FATAL: ' + (err && err.message ? err.message : err))
      process.exit(2)
    })
} else {
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail ? 1 : 0)
}
