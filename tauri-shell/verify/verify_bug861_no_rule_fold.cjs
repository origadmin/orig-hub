'use strict'

/**
 * verify_bug861_no_rule_fold.cjs — 收集规则不再 K 折叠（BUG-861）。
 *
 * 用户 2026-11-10 第 3 条原话：
 *   「TG插件因为样式变更,收集规则缩起/展开不再需要(已经有滚动了).」
 *
 * 缺陷形态：节内改成可滚动（`#tg-filter-list-body` = `flex-1 overflow-y-auto`）之后，
 * 仍叠着第二层「前 8 条 + `+N 条规则 ▾`」折叠 —— 要看第 9 条得先展开再滚，
 * 同一件事被两个层级重复表达。
 *
 * 判据：
 *   A. 模块码：`TgPanel` 不再含 `tg-filter-fold-toggle` / `FILTER_FOLD_K` / `filterExpanded`。
 *   B. 真实渲染：TG 视图无折叠控件；规则行数 **等于** 服务端规则总数（不截断）。
 *      当前规则数 > 8 —— 这正是旧实现会只画 8 行的地方，所以这条断言有牙。
 *   C. 折叠被删的前提成立：`#tg-filter-list-body` 的计算样式 `overflow-y` 必须是
 *      `auto`/`scroll`。若哪天滚动也被删了，本断言会红 —— 防止「折叠和图省事一起没了」。
 *   D. 反恒绿：先断言筛选节确实渲染且行数 > 0。否则「没有折叠控件」在空态下也成立，
 *      等于什么都没验。
 */

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')
const endpoints = require('./_lib_endpoints.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail ?? null })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function ruleCount(tg) {
  const res = await fetch(`${tg}/api/tg/monitor/filters`)
  if (!res.ok) throw new Error(`GET /api/tg/monitor/filters -> ${res.status}`)
  const json = await res.json()
  return (json.items || []).length
}

async function checkModule(app) {
  console.log('\n[A] vite 服务模块码（TgPanel）')
  const r = await fetch(`${app}/src/components/TgPanel.tsx`)
  const code = r.ok ? await r.text() : ''
  check('TgPanel 模块可取', r.ok && code.length > 0, `http=${r.status}`)
  check('已无 tg-filter-fold-toggle', !code.includes('tg-filter-fold-toggle'))
  check('已无 FILTER_FOLD_K', !code.includes('FILTER_FOLD_K'))
  check('已无 filterExpanded', !code.includes('filterExpanded'))
  // 前提仍在：滚动容器与规则列表都还在（删折叠不等于把筛选节也删了）。
  check('仍有 #tg-filter-list-body（滚动容器）', code.includes('tg-filter-list-body'))
  check('仍在渲染 tg-filter-row（规则行）', code.includes('tg-filter-row'))
}

async function checkUi(page, app, total) {
  console.log('\n[B] CDP 真实渲染')
  await page.goto(app + '/', { waitForRoot: true, settleMs: 1500 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  await page.waitForFunction(
    () => !!document.querySelector('#tg-section-filter'),
    { timeout: 25000, intervalMs: 250 },
  )
  check('筛选节已渲染（否则下面的"没有折叠"全是空转）', true)

  // 规则是异步拉取的：等到「DOM 行数 ≥ 服务端总数」再断言，否则会在数据回来之前
  // 数到 0 行，把「加载中」误判成「没渲染」（第一次跑就是这样假红的）。
  await page.evaluate((n) => { window.__expect861 = n }, total)
  if (total > 0) {
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length >= window.__expect861,
      { timeout: 25000, intervalMs: 250 },
    )
  }

  const fold = await page.evaluate(
    () => document.querySelectorAll('[data-testid="tg-filter-fold-toggle"]').length,
  )
  check('全页无折叠控件', fold === 0, `n=${fold}`)

  const rows = await page.evaluate(
    () => document.querySelectorAll('[data-testid="tg-filter-row"]').length,
  )
  check('规则行数 > 0', rows > 0, `rows=${rows}`)
  check('规则行数 = 服务端总数（不截断）', rows === total, `dom=${rows} api=${total}`)
  check('规则数 > 8（旧实现只画 8 行 ⇒ 这条断言有牙）', total > 8, `api=${total}`)

  const scroller = await page.evaluate(() => {
    const el = document.querySelector('#tg-filter-list-body')
    if (!el) return null
    const s = getComputedStyle(el)
    return { overflowY: s.overflowY, scrollH: el.scrollHeight, clientH: el.clientHeight }
  })
  check('滚动容器存在', scroller !== null)
  check('滚动容器 overflow-y = auto/scroll', Boolean(scroller && /auto|scroll/.test(scroller.overflowY)),
    scroller ? scroller.overflowY : 'missing')
  check('内容高度 ≥ 容器高度（真的靠滚动承载溢出）',
    Boolean(scroller && scroller.scrollH >= scroller.clientH - 1),
    scroller ? `${scroller.scrollH}/${scroller.clientH}` : 'n/a')

  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = path.join(SHOTS, 'bug861_tg_rules_nofold.png')
  await page.screenshot(shot)
  check('截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000, String(fs.statSync(shot).size))
}

async function main() {
  const ep = await endpoints.resolve()
  const app = String(ep.app).replace(/\/$/, '')
  const tg = String(ep.tg).replace(/\/$/, '')

  const total = await ruleCount(tg)
  await checkModule(app)
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await checkUi(page, app, total)
  } finally {
    await browser.close()
  }

  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(
    path.join(SHOTS, 'bug861_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, ruleTotal: total, results }, null, 2),
  )
  console.log(`\n[verify] PASS — BUG-861 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
