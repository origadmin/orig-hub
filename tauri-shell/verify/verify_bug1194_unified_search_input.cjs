#!/usr/bin/env node
'use strict'
/**
 * BUG-1194 / M21（2026-12-08 22:50 用户追加裁定）统一 token 搜索框判据。
 *
 * 用户原话：「不需要多此一举的\"+ 添加文字\",点击就是光标,输入就是搜索.
 *   媒体库的搜索框改成一样的. 媒体库现在样式是破的.」
 *
 * 可观察契约：
 *   C1 两个视图的搜索框是同一种输入形态——同高、同圆角、同边框、同底色；
 *   C2 点容器任意处即聚焦光标，不存在先点「+ 添加文字」的额外一步；
 *   C3 输入即过滤（不等回车），回车只把文本固化为可删标签；
 *   C4 媒体库搜索框在标题栏内单行不溢出，既有清除/chip 语义不回退。
 *
 * Run: node tauri-shell/verify/verify_bug1194_unified_search_input.cjs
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

/* ---------- L1：静态契约（夹具/牙齿共用，不读当前实现） ---------- */
function unifiedContract(src) {
  if (/data-testid="tg-filter-chip-add"/.test(src)) return { ok: false, why: 'extra add-text button remains' }
  if (/\{chipInputOpen \? \(/.test(src)) return { ok: false, why: 'input still hidden behind a toggle' }
  if (!/(data-testid|testid)="tg-filter-chip-input"/.test(src)) return { ok: false, why: 'input missing' }
  if (!/TOOLBAR_FIELD_HEIGHT/.test(src)) return { ok: false, why: 'not using shared height token' }
  if (!/effectiveChips/.test(src) || !/chipDraft/.test(src)) return { ok: false, why: 'typed text not part of live filter' }
  return { ok: true, why: '' }
}

const GOOD = `<header>
<div data-testid="tg-filter-chip-bar" className={cn(TOOLBAR_FIELD_HEIGHT, 'rounded-md border')}>
<input data-testid="tg-filter-chip-input" value={chipDraft} data-chips={effectiveChips.join(',')} />
</div>
</header>`

function staticGate() {
  const r = unifiedContract(read('tauri-shell/src/components/TgFilterPanel.tsx'))
  ok('S1 无「+ 添加文字」、输入常驻、草稿参与实时过滤、共享高度 token', r.ok, r.why)
}

function teeth() {
  ok('T0 干净夹具通过', unifiedContract(GOOD).ok)
  ok('T1 装回「+ 添加文字」必红', !unifiedContract(GOOD + '\n<button data-testid="tg-filter-chip-add">+ 添加文字</button>').ok)
  ok('T2 输入重新藏进开关必红', !unifiedContract(GOOD.replace('<input', '{chipInputOpen ? (<input').replace('/>', '/>) : null}')).ok)
  ok('T3 草稿不参与过滤必红', !unifiedContract(GOOD.replace('value={chipDraft}', 'value=""')).ok)
  ok('T4 去掉共享高度 token 必红', !unifiedContract(GOOD.replace('TOOLBAR_FIELD_HEIGHT', 'h-9')).ok)
}

function selfTest() {
  ok('ST1 正常夹具绿', unifiedContract(GOOD).ok)
  ok('ST2 缺输入红', !unifiedContract(GOOD.replace(/<input[^>]*>/, '')).ok)
  ok('ST3 缺高度 token 红', !unifiedContract(GOOD.replace('TOOLBAR_FIELD_HEIGHT, ', '')).ok)
  ok('ST4 缺草稿红', !unifiedContract(GOOD.replace('chipDraft', 'draft')).ok)
  ok('ST5 有额外添加按钮红', !unifiedContract(GOOD + 'data-testid="tg-filter-chip-add"').ok)
}

/* ---------- L5：真浏览器 DOM / 几何 / 交互 ---------- */
async function domGate() {
  if (STATIC_ONLY) { skip('L5 真 DOM', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const { requireOrSkip } = require(path.join(ROOT, 'tauri-shell/verify/lib/preflight.cjs'))
  const pf = await requireOrSkip(['http://127.0.0.1:19786/', 'http://127.0.0.1:19787/'], { env: 'running-backend' })
  if (!pf.reachable) { skip('L5 真 DOM', '运行栈不可达'); return }
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })

    // --- TG 筛选面板 ---
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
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
    const tgSnap = () => page.evaluate(() => {
      const panel = document.querySelector('[data-testid="tg-filter-panel"]')
      const bar = panel.querySelector('[data-testid="tg-filter-chip-bar"]')
      const input = panel.querySelector('[data-testid="tg-filter-chip-input"]')
      const count = panel.querySelector('[data-testid="tg-filter-hit-count"]')
      const cs = bar ? getComputedStyle(bar) : null
      const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } }
      return {
        addButton: !!panel.querySelector('[data-testid="tg-filter-chip-add"]'),
        input: !!input,
        inputVisible: !!input && getComputedStyle(input).display !== 'none',
        barRect: r(bar),
        focused: document.activeElement === input,
        chips: Array.from(panel.querySelectorAll('[data-testid="tg-filter-keyword-chip"]'))
          .map((c) => c.textContent.replace(/×/g, '').trim()),
        visible: Number(count?.getAttribute('data-visible') || -1),
        rows: panel.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length,
        style: cs ? { h: cs.height, radius: cs.borderRadius, border: cs.borderTopWidth, bg: cs.backgroundColor } : null,
      }
    })
    const tgBefore = await tgSnap()
    ok('R1 TG 面板无「+ 添加文字」入口', !tgBefore.addButton)
    ok('R2 输入框默认可见', tgBefore.input && tgBefore.inputVisible)
    ok('R3 TG 控件与媒体库共用高度 token（32px）', tgBefore.style && Math.abs(parseFloat(tgBefore.style.h) - 32) <= 1,
      JSON.stringify(tgBefore.style))

    // 清空初始标签 → 点容器空白处应直接聚焦输入框。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-chip-remove"]')?.click())
    await sleep(300)
    await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="tg-filter-chip-bar"]')
      const r = bar.getBoundingClientRect()
      bar.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.right - 40, clientY: (r.top + r.bottom) / 2 }))
    })
    await sleep(150)
    ok('R4 点击控件容器即聚焦光标', (await tgSnap()).focused)

    // 输入即搜索：不按回车也应收敛可见数。
    const base = await tgSnap()
    let typed = base
    let committed = base
    if (!base.input) {
      skip('R5/R6 输入即搜索与回车固化', '旧实现无常驻输入框（已由 R2 判红）')
    } else {
      await page.evaluate(() => {
        const input = document.querySelector('[data-testid="tg-filter-chip-input"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, '绝无此关键词ZZZ')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await sleep(400)
      typed = await tgSnap()
      ok('R5 输入即过滤（不按回车）', typed.visible < base.visible && typed.visible === typed.rows,
        JSON.stringify({ before: base.visible, after: typed.visible, rows: typed.rows }))

      // 回车固化为可删标签，且过滤口径不变。
      await page.pressKey('Enter')
      await sleep(300)
      committed = await tgSnap()
      ok('R6 回车把输入固化为可删标签', committed.chips.length === 1 && committed.chips[0] === '绝无此关键词ZZZ',
        JSON.stringify(committed.chips))
    }
    const outDir = path.join(ROOT, 'verify_shots', 'bug1194-unified-search-input')
    fs.mkdirSync(outDir, { recursive: true })
    await page.screenshot(path.join(outDir, 'tg.png'))

    // --- 媒体库搜索框 ---（先关筛选面板，否则导航被面板遮挡）
    const mediaPage = await browser.newPage()
    await mediaPage.goto(UI, { timeout: 60000, waitForRoot: false })
    await mediaPage.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    await mediaPage.waitForFunction(() => !!document.querySelector('[data-testid="media-search-input"]'), { timeout: 30000 })
    await sleep(500)
    const media = await mediaPage.evaluate(() => {
      const input = document.querySelector('[data-testid="media-search-input"]')
      const bar = input.closest('[data-testid="token-search-input"]') || input.parentElement
      const header = document.querySelector('[data-testid="context-bar-header"]')
      const cs = bar ? getComputedStyle(bar) : null
      const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom } }
      return {
        style: cs ? { h: cs.height, radius: cs.borderRadius, border: cs.borderTopWidth, bg: cs.backgroundColor } : null,
        barRect: r(bar), headerRect: r(header),
        clear: !!document.querySelector('[data-testid="files-global-search-clear"]'),
        addText: /\+ 添加文字/.test(header?.textContent || ''),
      }
    })
    ok('R7 媒体库框与 TG 框同高/同圆角/同边框/同底色',
      !!media.style && !!tgBefore.style &&
      Math.abs(parseFloat(media.style.h) - parseFloat(tgBefore.style.h)) <= 1 &&
      media.style.radius === tgBefore.style.radius &&
      media.style.border === tgBefore.style.border &&
      media.style.bg === tgBefore.style.bg,
      JSON.stringify({ tg: tgBefore.style, media: media.style }))
    ok('R8 媒体库框单行且在标题栏内不溢出',
      !!media.barRect && !!media.headerRect &&
      media.barRect.h <= 40 && media.barRect.x >= media.headerRect.x - 1 &&
      media.barRect.right <= media.headerRect.right + 1,
      JSON.stringify({ bar: media.barRect, header: media.headerRect }))
    ok('R9 媒体库无「+ 添加文字」', !media.addText)

    await mediaPage.evaluate(() => {
      const bar = document.querySelector('[data-testid="token-search-input"]') || document.querySelector('[data-testid="media-search-input"]').parentElement
      const r = bar.getBoundingClientRect()
      bar.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.right - 60, clientY: (r.top + r.bottom) / 2 }))
    })
    await sleep(150)
    ok('R10 媒体库点容器即聚焦光标', await mediaPage.evaluate(() =>
      document.activeElement === document.querySelector('[data-testid="media-search-input"]')))
    // 既有 BUG-1028 语义：有筛选/关键词时唯一的 X 清除入口出现。
    await mediaPage.evaluate(() => {
      const input = document.querySelector('[data-testid="media-search-input"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'bug1194')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await sleep(400)
    ok('R11 有关键词时出现唯一清除入口', await mediaPage.evaluate(() =>
      !!document.querySelector('[data-testid="files-global-search-clear"]')))
    await mediaPage.screenshot(path.join(outDir, 'media.png'))
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, skipped, tgBefore, base, typed, committed, media,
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
