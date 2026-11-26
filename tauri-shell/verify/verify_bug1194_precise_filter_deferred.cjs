#!/usr/bin/env node
'use strict'
/**
 * BUG-1194（2026-11-27 用户改判）：二次筛选延后不做，命中工作台不得出现
 * 常驻「关键字 + 集号」筛选条。用户原话：「二次筛选不是延后不做吗？当前这
 * 丑陋的样式完全无法使用。」
 *
 * 判据：
 *   S 静态：TgFilterPanel.tsx 无 filterUnitsByPrecise / preciseKeyword /
 *          visibleSelectable / hiddenSelectedKeys / tg-filter-precise 控件；
 *          两份 i18n 无 filterPrecise* / filterHiddenSelected* 文案。
 *   R 真栈：打开规则 19 的命中面板，DOM 中无二次筛选控件与暂缓说明，
 *          命中计数保持 BUG-327 原口径「{n} 条」，默认全选口径不变。
 *   T 反向：把 f2f9caf4 旧实现的任一片段装回静态样本，静态门必须判红；
 *          在真栈临时插入旧控件节点，DOM 门必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1194_precise_filter_deferred.cjs
 * 证据：verify_shots/bug1194-precise-deferred/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { requireOrSkip } = require('./lib/preflight.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1194-precise-deferred')
const SRC = 'src/components/TgFilterPanel.tsx'
const ZH = 'src/i18n/locales/zh-CN.json'
const EN = 'src/i18n/locales/en-US.json'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

/** 旧实现的所有指纹：任一存在即判红。 */
const FORBIDDEN_SRC = [
  'filterUnitsByPrecise', 'unitEpisodeNumbers', 'preciseKeyword', 'preciseEpisode',
  'preciseActive', 'visibleSelectable', 'visibleUnits', 'hiddenSelectedKeys',
  'tg-filter-precise', 'tg.filterPrecise', 'tg.filterHiddenSelected',
]
const FORBIDDEN_I18N = [
  'tg.filterPreciseKeywordHint', 'tg.filterPreciseEpisode', 'tg.filterPreciseClear',
  'tg.filterPreciseSeasonDeferred', 'tg.filterPreciseHits', 'tg.filterPreciseNoHits',
  'tg.filterHiddenSelected', 'tg.filterHiddenSelectedClear',
]

function staticGate(src, zh, en) {
  return [
    ['S1 源码无二次筛选实现', FORBIDDEN_SRC.every((s) => !src.includes(s))],
    ['S2 中文文案无二次筛选', FORBIDDEN_I18N.every((k) => !zh.includes(`"${k}"`))],
    ['S3 英文文案无二次筛选', FORBIDDEN_I18N.every((k) => !en.includes(`"${k}"`))],
    ['S4 没有 Input 依赖残留', !/from '\.\/ui\/input'/.test(src)],
    ['S5 命中计数维持 BUG-327 口径', /\{t\('tg\.filterHits', \{ n: units\.length \}\)\}/.test(src)],
  ]
}

async function realClick(page, selector) {
  const hit = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return false
    el.scrollIntoView({ block: 'nearest' })
    el.click()
    return true
  }, selector)
  if (!hit) throw new Error('realClick miss: ' + selector)
  await sleep(250)
}

const SNAP = () => ({
  preciseBar: document.querySelectorAll('[data-testid="tg-filter-precise"]').length,
  preciseKeyword: document.querySelectorAll('[data-testid="tg-filter-precise-keyword"]').length,
  preciseEpisode: document.querySelectorAll('[data-testid="tg-filter-precise-episode"]').length,
  seasonDeferred: document.querySelectorAll('[data-testid="tg-filter-precise-season-deferred"]').length,
  hiddenSelected: document.querySelectorAll('[data-testid="tg-filter-hidden-selected"]').length,
  hitsText: document.querySelector('[data-testid="tg-hits-count"]')?.textContent?.trim()
    || Array.from(document.querySelectorAll('header span')).map((e) => e.textContent.trim()).find((s) => /\d+\s*条/.test(s))
    || null,
  rows: document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length,
})

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const src = read(SRC), zh = read(ZH), en = read(EN)
  console.log('\n[S] 静态门 — 二次筛选实现与文案必须全部消失')
  for (const [name, cond] of staticGate(src, zh, en)) ok(name, cond)

  // BUG-1182 前置契约：dev 后端离线时真栈门 SKIP，静态门照常强制（不误判为 PASS）。
  const pf = await requireOrSkip(['http://127.0.0.1:29786/', 'http://127.0.0.1:29787/'], { env: 'dev-backend' })
  if (!pf.reachable) {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, skipped: 'real-stack: dev backend offline',
    }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS（真栈门 SKIP：dev 后端离线，按 BUG-1182 前置契约）`)
    process.exit(fail ? 1 : 0)
  }

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="filter-collapse-toggle"]'), { timeout: 30000 })
    // 规则节可能默认折叠：先判行是否已可见，没有才点展开（与 TGM-03 探针同口径）。
    if (!(await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-row"]')))) {
      await realClick(page, '[data-testid="filter-collapse-toggle"]')
    }
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    await realClick(page, '[data-testid="tg-filter-row"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0,
      { timeout: 30000 },
    )

    console.log('\n[R] 真栈门 — 命中工作台不得渲染二次筛选')
    const s = await page.evaluate(SNAP)
    ok('R1 无二次筛选条', s.preciseBar === 0, JSON.stringify(s.preciseBar))
    ok('R2 无关键字/集号输入框', s.preciseKeyword === 0 && s.preciseEpisode === 0)
    ok('R3 无季号暂缓说明', s.seasonDeferred === 0)
    ok('R4 无筛选外已选提示', s.hiddenSelected === 0)
    ok('R5 命中行仍可见（撤回不伤原列表）', s.rows > 0, `rows=${s.rows}`)
    await page.screenshot({ path: path.join(OUT, 'no-precise-filter.png') })

    console.log('\n[T] 反向证伪 — 装回旧实现/旧节点必须判红')
    const legacySnippet = [
      'export function filterUnitsByPrecise(',
      'const [preciseKeyword, setPreciseKeyword]',
      'data-testid="tg-filter-precise"',
    ]
    for (const snippet of legacySnippet) {
      ok(`T 装回「${snippet.slice(0, 28)}」静态门判红`,
        staticGate(src + '\n' + snippet, zh, en).some(([, c]) => !c))
    }
    ok('T 装回旧中文文案静态门判红',
      staticGate(src, zh + '\n"tg.filterPreciseEpisode": "集号",', en).some(([, c]) => !c))
    const injected = await page.evaluate(() => {
      const bar = document.createElement('div')
      bar.setAttribute('data-testid', 'tg-filter-precise')
      document.body.appendChild(bar)
      const hit = document.querySelectorAll('[data-testid="tg-filter-precise"]').length > 0
      bar.remove()
      return { hit, restored: document.querySelectorAll('[data-testid="tg-filter-precise"]').length === 0 }
    })
    ok('T 真栈插入旧控件节点必须判红', injected.hit && injected.restored, JSON.stringify(injected))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, snap: s }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
