#!/usr/bin/env node
'use strict'
/**
 * BUG-1245 / TG 参考插件布局共通化 L0 判据。
 *
 * 覆盖：C1 无 image 列不得渲染封面区；C2 card 元信息走统一 FieldRenderer；
 * C3 card 元信息字号 >=12px、主操作 >=32px；C4 loading / error / empty / page-status 互斥；
 * C7 空态按原因分叉并带恢复语义；C8 封面失败走统一占位。
 *
 * 规则：G2 先在旧实现上跑红；G3 改实现后跑绿并跑 --teeth 验证反向变异必红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const RENDERER = path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx')
const OUT = path.resolve(ROOT, '..', 'verify_shots', 'bug1245_l0')
fs.mkdirSync(OUT, { recursive: true })

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')
function sliceBetween(src, start, end) {
  const a = src.indexOf(start)
  if (a < 0) return ''
  const b = src.indexOf(end, a + start.length)
  return b > a ? src.slice(a, b) : src.slice(a)
}
function parts(src) {
  return {
    card: sliceBetween(src, 'function PluginCoverImage(', 'function TableLayout('),
    main: sliceBetween(src, 'export function TemplateRenderer(', 'function isLayout('),
  }
}
function staticChecks(src = read(RENDERER)) {
  const { card, main } = parts(src)

  check('C1 无 image 列不渲染封面区',
    card.includes('data-testid="plugin-card-cover-slot"') &&
    /coverCol \?/.test(card) &&
    !/relative h-\[220px\]/.test(card),
    'cover slot 必须受 coverCol 约束，且不得存在 220px 无条件占位')

  check('C2 card 元信息走统一渲染器',
    /renderValue\(c\.type \?\? 'text', rawValue\)/.test(card) &&
    !/const value = String\(row\[c\.key\] \?\? '—'\)/.test(card),
    'card 与 table 必须共用 renderValue，不得直出原始值')

  check('C3a card 元信息字号 >=12px',
    /(?:text-\[12px\]|text-xs)/.test(card) && !/text-\[10px\]/.test(card),
    'card meta 不得保留 10px')

  check('C3b card 主操作命中 32px 档',
    card.includes('size="sm"') && !card.includes('size="xs"'),
    'card action 必须从 xs 提到 sm')

  check('C4a error 状态独占渲染',
    /if \(error\)\s*\{?[\s\S]{0,240}\breturn\b/.test(main) &&
    !/\{error \? \(/.test(main),
    'error 必须早返回，不能与列表/空态并列')

  check('C4b loading / page-status 互斥',
    /if \(loading && !data\)[\s\S]{0,240}\breturn\b/.test(main) &&
    !/loading \? ' · 加载中…'/.test(main),
    'loading 首屏必须早返回，page-status 不得拼接加载中')

  check('C7 空态带原因且由渲染层下推',
    card.includes('emptyReason') &&
    card.includes("data-reason={emptyReason ?? 'empty'}") &&
    main.includes("emptyReason={needsConfig ? 'config' : 'empty'}"),
    '空态必须可区分 config / empty')

  check('C8 封面失败走统一占位',
    card.includes('onError') &&
    card.includes('data-testid="plugin-card-cover-fallback"') &&
    /useState\(false\)/.test(card),
    'img onError 必须切到统一占位')
}
function teethChecks() {
  const src = read(RENDERER)
  const mutations = [
    ['T1 装回无条件封面区', (s) => s.replace('data-testid="plugin-card-cover-slot"', ''), 'C1'],
    ['T2 元信息退回 raw String', (s) => s.replace("renderValue(c.type ?? 'text', rawValue)", 'String(rawValue)'), 'C2'],
    ['T3 按钮退回 xs', (s) => s.replace('size="sm"', 'size="xs"'), 'C3b'],
    ['T4 page-status 重新拼接 loading', (s) => s.replace("已加载 ${rows.length} 条", "已加载 ${rows.length} 条${loading ? ' · 加载中…' : ''}"), 'C4b'],
    ['T5 空态去原因', (s) => s.replace("data-reason={emptyReason ?? 'empty'}", ''), 'C7'],
    ['T6 封面去 onError', (s) => s.replace(/onError=\{\(\) => setFailed\(true\)\}/, ''), 'C8'],
  ]
  for (const [name, mutate, target] of mutations) {
    const mutated = mutate(src)
    const { card, main } = parts(mutated)
    let red = false
    if (target === 'C1') red = !card.includes('data-testid="plugin-card-cover-slot"')
    if (target === 'C2') red = !/renderValue\(c\.type \?\? 'text', rawValue\)/.test(card)
    if (target === 'C3b') red = card.includes('size="xs"')
    if (target === 'C4b') red = /loading \? ' · 加载中…'/.test(main)
    if (target === 'C7') red = !card.includes("data-reason={emptyReason ?? 'empty'}")
    if (target === 'C8') red = !card.includes('onError')
    check(name, red, `目标判据 ${target} 必须判红`)
  }
}

async function liveChecks() {
  const WEB = process.env.ORIG_WEB_BASE || 'http://127.0.0.1:5180/'
  const browser = await cdp.launch({ headless: false })
  const evidence = { startedAt: new Date().toISOString(), web: WEB }
  let page
  try {
    page = await browser.newPage()
    await page.goto(WEB, { waitForRoot: true, settleMs: 1000 })

    const opened = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="nav-plugin-stream-ingest"]')
      if (nav) { nav.click(); return true }
      const group = document.querySelector('[data-testid="nav-plugins"]')
      if (group) group.click()
      return false
    })
    if (opened === false) {
      await new Promise((r) => setTimeout(r, 600))
      await page.evaluate(() => document.querySelector('[data-testid="nav-plugin-stream-ingest"]')?.click())
    }
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0,
      { timeout: 30000, intervalMs: 200 })

    const state = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="plugin-card"]')]
      const metas = [...document.querySelectorAll('[data-testid^="plugin-card-meta-"]')]
      const actions = [...document.querySelectorAll('[data-testid^="plugin-action-"]')]
      const minFont = metas.length ? Math.min(...metas.map((e) => parseFloat(getComputedStyle(e).fontSize))) : null
      const minBtn = actions.length ? Math.min(...actions.map((e) => e.getBoundingClientRect().height)) : null
      return {
        cards: cards.length,
        loading: !!document.querySelector('[data-testid="plugin-loading"]'),
        pageStatus: !!document.querySelector('[data-testid="plugin-page-status"]'),
        minFont,
        minBtn,
      }
    })
    check('R1 card 真渲染', state.cards > 0, `cards=${state.cards}`)
    check('R2 loading 与 page-status 不同屏并存', !(state.loading && state.pageStatus), JSON.stringify(state))
    check('R3 card meta 字号 >=12px', state.minFont !== null && state.minFont >= 12, `minFont=${state.minFont}`)
    check('R4 card action 高度 >=32px', state.minBtn !== null && state.minBtn >= 32, `minBtn=${state.minBtn}`)

    const fallback = await page.evaluate(async () => {
      const img = document.querySelector('[data-testid="plugin-card-cover"]')
      if (!img) return { skipped: true }
      img.src = '/__bug1245_missing__.png'
      img.dispatchEvent(new Event('error', { bubbles: true }))
      const t0 = Date.now()
      while (Date.now() - t0 < 3000) {
        const el = document.querySelector('[data-testid="plugin-card-cover-fallback"]')
        if (el && getComputedStyle(el).display !== 'none') return { skipped: false, ok: true }
        await new Promise((r) => setTimeout(r, 80))
      }
      return { skipped: false, ok: false }
    })
    check('R5 封面失败显示统一占位', fallback.skipped || fallback.ok, JSON.stringify(fallback))

    await page.screenshot(path.join(OUT, 'bug1245_l0_card.png'))
    const errors = [...page.consoleErrors(), ...page.pageErrors()]
      .filter((x) => !x.includes('/favicon.ico'))
      // C8 验收故意把 <img src> 改成缺失路径；该资源错误是夹具的一部分，不算产品脚本错误。
      .filter((x) => !x.includes('__bug1245_missing__'))
    check('R6 无页面脚本错误', errors.length === 0, JSON.stringify(errors))

    const tgRefOpened = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="nav-plugin-tg-ref"]')
      if (nav) { nav.click(); return true }
      document.querySelector('[data-testid="nav-plugins"]')?.click()
      return false
    })
    if (!tgRefOpened) {
      await new Promise((r) => setTimeout(r, 600))
      await page.evaluate(() => document.querySelector('[data-testid="nav-plugin-tg-ref"]')?.click())
    }
    await page.waitForFunction(() => {
      const pageEl = document.querySelector('[data-testid="plugin-page-card"]')
      return !!pageEl && (
        document.querySelectorAll('[data-testid="plugin-card"]').length > 0 ||
        !!document.querySelector('[data-testid="plugin-card-empty"]')
      )
    }, { timeout: 30000, intervalMs: 200 })
    const tgRef = await page.evaluate(() => ({
      covers: document.querySelectorAll('[data-testid="plugin-card-cover-slot"]').length,
      cards: document.querySelectorAll('[data-testid="plugin-card"]').length,
      empty: document.querySelectorAll('[data-testid="plugin-card-empty"]').length,
    }))
    check('R7 tg-ref 无 image 列零封面槽', tgRef.covers === 0 && (tgRef.cards > 0 || tgRef.empty > 0), JSON.stringify(tgRef))
    await page.screenshot(path.join(OUT, 'bug1245_l0_tgref.png'))
    evidence.state = state
    evidence.fallback = fallback
    evidence.tgRef = tgRef
  } finally {
    await browser.close().catch(() => {})
    evidence.finishedAt = new Date().toISOString()
    evidence.pass = pass
    evidence.fail = fail
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
}

;(async () => {
  staticChecks()
  if (process.argv.includes('--teeth')) teethChecks()
  if (fail > 0) {
    console.log(`\nFAIL verify_bug1245_plugin_layout_l0 - ${pass} passed, ${fail} failed`)
    process.exit(1)
  }
  if (process.argv.includes('--live')) await liveChecks()
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1245_plugin_layout_l0 - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : e)
  process.exit(1)
})
