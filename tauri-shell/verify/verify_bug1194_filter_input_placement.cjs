#!/usr/bin/env node
'use strict'
/**
 * BUG-1194 / M20（2026-12-08 22:30 用户直接 NG）筛选控件位置与行数判据。
 *
 * 用户原话：「问题说的很明确吧. 筛选改成输入框. 现在位置不对,样式不对,组件多了一行.
 *   完全一点也没有根据需求操作.」
 * M19 原话：「点击规则内容,筛选: XXX 这里应该是XXX的输入框,相当于标签一样带X,
 *   后续可以+自定义文字,比如 第五集,YYY. 更精细化.」
 *
 * 可观察契约（不是实现细节）：
 *   C1 筛选控件占标题位，与「返回内容 / 缺失 / 已入库 / 条数」同一行；
 *   C2 控件是输入形态（标签 × + 添加文字 / 内联输入），不再是静态文本「筛选命中」；
 *   C3 面板只有一行控件——标题栏与命中列表之间不得再出现可交互行；
 *   C4 chip 初值=规则关键词、X 可删、逗号可追加多片、AND 口径保持。
 *
 * Run: node tauri-shell/verify/verify_bug1194_filter_input_placement.cjs
 *      [--static-only] [--self-test] [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1194_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0, skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, why) => { skipped += 1; console.log('SKIP ' + name + ' — ' + why) }
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* ---------- L1：静态布局口径（夹具与牙齿共用，不读当前实现） ---------- */
function layoutContract(src) {
  const header = src.match(/<header\b[\s\S]*?<\/header>/)
  if (!header) return { ok: false, why: 'no header' }
  const h = header[0]
  const inHeader = h.includes('data-testid="tg-filter-chip-bar"') || h.includes('containerTestid="tg-filter-chip-bar"')
  if (!inHeader) return { ok: false, why: 'chip bar not in title row' }
  if (/tg\.filterHitsTitle/.test(h)) return { ok: false, why: 'static hits title still in title row' }
  const titled = /title=\{t\('tg\.filterMatchOn'\)\}/.test(h) || /containerTitle=\{t\('tg\.filterMatchOn'\)\}/.test(h)
  if (!titled) return { ok: false, why: 'caption hint not on control' }
  const rest = src.replace(h, '')
  if (rest.includes('data-testid="tg-filter-chip-bar"') || rest.includes('containerTestid="tg-filter-chip-bar"')) return { ok: false, why: 'chip bar duplicated outside title row' }
  // M21：内联 div 收进共享 TokenSearchInput；单行/横向滚动由真 DOM 几何判据覆盖。
  const bar = h.match(/<div\b[^>]*data-testid="tg-filter-chip-bar"[\s\S]*?>/)
  if (bar && /flex-wrap/.test(bar[0])) return { ok: false, why: 'chip bar wraps into a second row' }
  if (bar && !/overflow-x-auto/.test(bar[0])) return { ok: false, why: 'chip bar cannot scroll horizontally' }
  return { ok: true, why: '' }
}

/* ---------- L2：静态门（当前实现必须满足） ---------- */
function staticGate() {
  const src = read('tauri-shell/src/components/TgFilterPanel.tsx')
  const r = layoutContract(src)
  ok('S1 筛选控件在标题行、无静态标题、无第二控件行', r.ok, r.why)
  const zh = JSON.parse(read('tauri-shell/src/i18n/locales/zh-CN.json'))
  const en = JSON.parse(read('tauri-shell/src/i18n/locales/en-US.json'))
  ok('S2 输入/标签文案齐备', ['tg.filterKeywordChipAdd', 'tg.filterKeywordChipHint', 'tg.filterKeywordChipRemove', 'tg.filterMatchOn']
    .every((k) => typeof zh[k] === 'string' && typeof en[k] === 'string'))
}

/* ---------- L3：反向证伪——把旧布局装回必须红 ---------- */
const GOOD = `<header className="flex shrink-0 items-center gap-2">
<button data-testid="tg-filter-back">back</button>
<div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" data-testid="tg-filter-chip-bar" title={t('tg.filterMatchOn')}>
<span data-testid="tg-filter-keyword-chip">kw<button data-testid="tg-filter-chip-remove">×</button></span>
<button data-testid="tg-filter-chip-add">+</button>
</div>
</header>
<div className="min-h-0 flex-1" data-testid="tg-filter-hits"></div>`

function teeth() {
  ok('T0 干净夹具通过', layoutContract(GOOD).ok)
  ok('T1 chip 挪回第二行必红', !layoutContract(GOOD.replace(
    '</button>\n<div className="flex min-w-0 flex-1', '</button>\n</header>\n<div data-testid="tg-filter-chip-bar" className="flex min-w-0 flex-1').replace(
    '</div>\n</header>\n<div className="min-h-0', '</div>\n<div className="min-h-0')).ok)
  ok('T2 装回静态「筛选命中」标题必红', !layoutContract(GOOD.replace(
    '<button data-testid="tg-filter-back">', '<h3>{t(\'tg.filterHitsTitle\')}</h3><button data-testid="tg-filter-back">')).ok)
  ok('T3 chip 行会换行（多一行）必红', !layoutContract(GOOD.replace('flex min-w-0', 'flex flex-wrap min-w-0')).ok)
  ok('T4 caption 提示丢失必红', !layoutContract(GOOD.replace(" title={t('tg.filterMatchOn')}", '')).ok)
}

/* ---------- 判据自身验牙 ---------- */
function selfTest() {
  ok('ST1 正常夹具绿', layoutContract(GOOD).ok)
  ok('ST2 无 header 红', !layoutContract('<div></div>').ok)
  ok('ST3 chip 在 header 外红', !layoutContract(GOOD.replace(
    '<div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" data-testid="tg-filter-chip-bar"',
    '<div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" data-testid="tg-filter-other"')).ok)
  ok('ST4 无横向滚动红', !layoutContract(GOOD.replace('overflow-x-auto', 'overflow-visible')).ok)
  ok('ST5 静态标题红', !layoutContract(GOOD.replace('<button data-testid="tg-filter-back">',
    '<h3>{t(\'tg.filterHitsTitle\')}</h3><button data-testid="tg-filter-back">')).ok)
}

/* ---------- L5：真浏览器 DOM 几何与交互 ---------- */
async function domGate() {
  if (STATIC_ONLY) { skip('L5 真 DOM 几何', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const { requireOrSkip } = require(path.join(ROOT, 'tauri-shell/verify/lib/preflight.cjs'))
  const pf = await requireOrSkip(
    ['http://127.0.0.1:19786/', 'http://127.0.0.1:19787/'],
    { env: 'running-backend' },
  )
  if (!pf.reachable) { skip('L5 真 DOM 几何', '运行栈不可达'); return }
  const titles = [
    JSON.parse(read('tauri-shell/src/i18n/locales/zh-CN.json'))['tg.filterHitsTitle'],
    JSON.parse(read('tauri-shell/src/i18n/locales/en-US.json'))['tg.filterHitsTitle'],
  ]
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    const ruleLabel = await page.evaluate(() =>
      document.querySelector('[data-testid="tg-filter-row-label"]')?.textContent?.trim() || '')
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="tg-filter-row"]')?.querySelector('button')
      btn?.scrollIntoView({ block: 'nearest' })
      btn?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 30000 })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0,
      { timeout: 30000 },
    )
    const snap = () => page.evaluate((titlesIn) => {
      const panel = document.querySelector('[data-testid="tg-filter-panel"]')
      const header = panel.querySelector('header')
      const bar = panel.querySelector('[data-testid="tg-filter-chip-bar"]')
      const back = panel.querySelector('[data-testid="tg-filter-back"]')
      const hits = panel.querySelector('[data-testid="tg-filter-hits"]')
      const r = (e) => {
        if (!e) return null
        const b = e.getBoundingClientRect()
        return { top: b.top, bottom: b.bottom, height: b.height, cy: (b.top + b.bottom) / 2 }
      }
      const kids = Array.from(panel.children)
      const between = kids.slice(kids.indexOf(header) + 1, kids.indexOf(hits))
      const chips = Array.from(panel.querySelectorAll('[data-testid="tg-filter-keyword-chip"]'))
      const chipRects = chips.map(r)
      const barRect = r(bar)
      return {
        inHeader: !!bar && !!header && header.contains(bar),
        bar: barRect,
        back: r(back),
        barHeight: barRect ? barRect.height : -1,
        chipAligned: !!barRect && chipRects.length > 0 && chipRects.every((c) => Math.abs(c.cy - barRect.cy) <= 14),
        headerText: header ? (header.textContent || '') : '',
        staticTitle: titlesIn.some((t) => !!t && (header?.textContent || '').includes(t)),
        interactiveBetween: between.filter((e) => e.querySelector('button,input')).length,
        betweenText: between.map((e) => (e.textContent || '').trim()).filter(Boolean),
        chips: chips.map((c) => c.textContent.replace(/×/g, '').trim()),
        hasRemove: chips.every((c) => !!c.querySelector('[data-testid="tg-filter-chip-remove"]')),
        addInHeader: !!panel.querySelector('header [data-testid="tg-filter-chip-add"]'),
        inputInHeader: !!panel.querySelector('header [data-testid="tg-filter-chip-input"]'),
        rows: panel.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length,
        captionHint: bar?.getAttribute('title') || '',
      }
    }, titles)

    const before = await snap()
    ok('R1 筛选控件占据标题行（与返回/状态同排）', before.inHeader,
      JSON.stringify({ inHeader: before.inHeader, bar: before.bar, back: before.back }))
    ok('R2 控件与返回按钮同一水平线（视口相对）',
      !!before.bar && !!before.back && Math.abs(before.bar.cy - before.back.cy) <= 18,
      JSON.stringify({ bar: before.bar, back: before.back }))
    ok('R3 控件保持单行（芯片不换行）', before.barHeight > 0 && before.barHeight <= 44 && before.chipAligned,
      JSON.stringify({ height: before.barHeight, chipAligned: before.chipAligned }))
    ok('R4 标题位不再有静态「筛选命中」', !before.staticTitle, before.headerText)
    ok('R5 标题栏与列表之间无第二控件行', before.interactiveBetween === 0,
      JSON.stringify({ n: before.interactiveBetween, text: before.betweenText }))
    ok('R6 caption-only 口径保留为控件提示', /消息正文|caption/i.test(before.captionHint), before.captionHint)
    ok('R7 规则关键词成为可删标签',
      before.chips.length === 1 && before.chips[0] === ruleLabel && before.hasRemove,
      JSON.stringify({ label: ruleLabel, chips: before.chips, hasRemove: before.hasRemove }))
    ok('R8 输入入口在标题行', before.inputInHeader)

    // 删除初始标签：列表只能放宽，不能收窄。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-chip-remove"]')?.click())
    await sleep(400)
    const removed = await snap()
    ok('R9 X 删除后标签清空且列表放宽', removed.chips.length === 0 && removed.rows >= before.rows,
      JSON.stringify({ before: before.rows, removed: removed.rows }))

    // 真用户输入：点添加 → 标题行内出现输入框 → 回车提交「第五集,YYY」。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-chip-add"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-chip-input"]'), { timeout: 5000 })
    const open = await snap()
    ok('R10 输入框保持在标题行', open.inputInHeader)
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="tg-filter-chip-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '第五集,YYY')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.focus()
    })
    await page.pressKey('Enter')
    await sleep(500)
    const added = await snap()
    ok('R11 逗号分隔一次输入拆成两片',
      added.chips.length === 2 && added.chips.includes('第五集') && added.chips.includes('YYY'),
      JSON.stringify(added.chips))
    ok('R12 追加后控件仍在标题行、仍单行',
      added.inHeader && added.chipAligned && added.barHeight <= 44 && added.interactiveBetween === 0,
      JSON.stringify({ inHeader: added.inHeader, height: added.barHeight, aligned: added.chipAligned }))

    const out = path.join(ROOT, 'verify_shots', 'bug1194-filter-input-placement')
    fs.mkdirSync(out, { recursive: true })
    await page.screenshot(path.join(out, 'placement.png'))
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, skipped, ruleLabel, before, removed, open, added,
    }, null, 2))
  } finally {
    await browser.close()
  }
}

async function main() {
  if (SELF_TEST) selfTest()
  else { staticGate(); if (TEETH) teeth() }
  if (!SELF_TEST) await domGate()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS${skipped ? `, ${skipped} SKIP` : ''}`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
