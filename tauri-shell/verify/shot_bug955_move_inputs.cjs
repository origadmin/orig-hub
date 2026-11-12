'use strict'
/**
 * BUG-955 截图证据（真实栈 + 真实浏览器，零依赖 CDP）。
 *
 * 缺陷（用户 2026-11-13 截图 + 原话「上下调整按钮样式不统一.这个连框都不统一了.
 * 没有统一样式模板吗? 所有组件必须出自统一模板」）：
 *   剧集「移到指定集」弹窗的季号/集号是裸 <input type="number"> 手写样式：
 *   原生 spinner 挤进框内 + 边框/圆角/底色/字号全部脱离统一 Input 模板。
 *
 * 修复：
 *   1. 模板层（ui/input.tsx）统一抑制原生 spinner（appearance: textfield + WebKit
 *      内外箭头 appearance:none）——所有经模板渲染的输入框一处生效；
 *   2. 移动弹窗两框迁移到统一 Input（sm 变体，调用方只留 w-16 布局类）；
 *   3. TemplateRenderer 数字/文本字段同样收口到模板。
 *
 * 断言带牙口（装回旧实现必红）：
 *   - 两框 computed appearance === 'textfield'（旧裸 input ⇒ 'auto' ⇒ 红）
 *   - 两框高度 === 32px（h-8 模板；旧手写 py-1.5+text-12 ≈ 26px ⇒ 红）
 *   - 两框边框宽 === 0px（旧手写 border border-border ⇒ 1px ⇒ 红）
 *   - 静态门：SeriesDetail.tsx 不许再有裸 <input type="number">；
 *     input.tsx 必须含 spinner 抑制类。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug955')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG955_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG955_DAEMON || 'http://127.0.0.1:19786'
const SERIES_QUERY = process.env.BUG955_SERIES || encodeURIComponent('异世界竿师')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function assert(cond, msg) {
  if (!cond) throw new Error('BUG-955 shot assertion failed: ' + msg)
}

async function clickSel(page, sel, { timeout = 20000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const els = Array.from(document.querySelectorAll(s))
      const el = els.find((e) => e.offsetParent !== null) || els[0]
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await delay(250)
  }
  return false
}

async function waitFor(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}

/** 静态门：裸 number input 必须从源码消失，模板必须自带 spinner 抑制。 */
function staticGate() {
  const detailSrc = fs.readFileSync(
    path.join(ROOT, 'tauri-shell/src/components/media/SeriesDetail.tsx'),
    'utf8',
  )
  assert(!/<input[^>]*type="number"/.test(detailSrc),
    'SeriesDetail.tsx still renders a raw <input type="number"> (must go through the Input template)')
  const shellSrc = fs.readFileSync(
    path.join(ROOT, 'tauri-shell/src/shell/TemplateRenderer.tsx'),
    'utf8',
  )
  assert(!/<input[^>]*type="number"/.test(shellSrc),
    'TemplateRenderer.tsx still renders a raw <input type="number"> (must go through the Input template)')
  const inputSrc = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/ui/input.tsx'), 'utf8')
  for (const cls of ['[appearance:textfield]', '[&::-webkit-inner-spin-button]:appearance-none']) {
    assert(inputSrc.includes(cls), `ui/input.tsx template is missing spinner suppression class: ${cls}`)
  }
}

;(async () => {
  staticGate()

  // 活库取一个真实存在的剧集 id（dev 栈与用户同一数据根）。
  const res = await fetch(`${DAEMON}/api/media/series?query=${SERIES_QUERY}`)
  assert(res.ok, 'daemon series query failed: ' + res.status)
  const data = await res.json()
  const sid = data?.items?.[0]?.id
  assert(Number.isFinite(sid), 'no series found for query ' + SERIES_QUERY)

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid="nav-files"]', 30000)
    await clickSel(page, '[data-testid="nav-files"]')
    let ready = false
    for (let i = 0; i < 40 && !ready; i++) {
      ready = await page.evaluate(() => !!(window).__origPanel?.openSeries)
      if (!ready) await delay(250)
    }
    assert(ready, 'dev hook window.__origPanel.openSeries not registered (is this the dev build?)')

    await page.evaluate((id) => (window).__origPanel.openSeries(id), sid)
    await waitFor(page, '[data-testid="series-multi-play"]', 25000)
    // BUG-725 语义：进多选态即默认全选 ⇒ series-move-selected 可用。
    await clickSel(page, '[data-testid="series-multi-play"]')
    await clickSel(page, '[data-testid="series-move-selected"]')
    const opened = await waitFor(page, '[data-testid="series-move-dialog"]', 15000)
    assert(opened > 0, 'move dialog did not open')

    const probe = await page.evaluate(() => {
      const read = (tid) => {
        const el = document.querySelector(`[data-testid="${tid}"]`)
        if (!el) return null
        const cs = getComputedStyle(el)
        return {
          tag: el.tagName,
          type: el.getAttribute('type'),
          appearance: cs.appearance,
          height: parseFloat(cs.height),
          borderWidth: parseFloat(cs.borderTopWidth),
          fromTemplate: (el.className || '').includes('[appearance:textfield]'),
        }
      }
      return {
        season: read('series-move-target-season'),
        episode: read('series-move-target-episode'),
      }
    })

    for (const [name, p] of [['season', probe.season], ['episode', probe.episode]]) {
      assert(p, `move dialog ${name} input not found`)
      assert(p.tag === 'INPUT' && p.type === 'number', `${name} input missing`)
      assert(p.fromTemplate,
        `${name} input is not rendered by the unified Input template (missing spinner-suppression class)`)
      assert(p.appearance === 'textfield',
        `${name} input still shows native spinner (appearance=${p.appearance}) — template suppression inactive`)
      assert(Math.abs(p.height - 32) <= 1,
        `${name} input height ${p.height}px != template h-8 (32px)`)
      assert(p.borderWidth === 0,
        `${name} input has a bespoke frame (border ${p.borderWidth}px) — callers must not hand-roll borders`)
    }

    await page.screenshot(path.join(SHOTS, '01-move-dialog-template-inputs.png'))
    console.log('BUG-955 probe:', JSON.stringify(probe))
    console.log('BUG-955 screenshots written to', SHOTS)
  } finally {
    try { await browser.close() } catch { /* best effort */ }
  }
})().catch((e) => {
  console.error('BUG-955 verify FAILED:', e.message)
  process.exit(1)
})
