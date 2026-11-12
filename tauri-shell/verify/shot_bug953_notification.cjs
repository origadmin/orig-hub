'use strict'
/**
 * BUG-953 截图证据（真实栈 + 真实浏览器，零依赖 CDP）。
 *
 * 两个缺陷（用户 2026-11-13 截图 + 原话「右下角通知位置不对,压过了状态栏.
 * 透明状态影响了观看」）：
 *   1. toast 栈 `fixed bottom-3`（12px）压进 `h-8`（32px）状态栏 → 改 `bottom-9`；
 *   2. 类型样式用 10% 透明底（`bg-success/10` 等），浮层底下内容透出来 → 改实底
 *      `bg-surface` + 类型色边框 + 圆点。
 *
 * 触发：dev 钩子 `window.__origPanel.openSeries(<id>)` 打开有缺口的剧集详情，
 * BUG-942 的缺口 warn toast 会真实弹出（`notification-toast`）。
 *
 * 断言带牙口（装回旧实现必红）：
 *   - toast rect.bottom <= innerHeight - 32（旧 bottom-3 ⇒ innerHeight-12 ⇒ 红）
 *   - toast 背景 alpha === 1（旧 /10 半透明 ⇒ alpha 0.1 ⇒ 红）
 *   - 静态门：notifications.ts 不得再含 10% 透明 toast 底色
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug953')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG953_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG953_DAEMON || 'http://127.0.0.1:19786'
const SERIES_QUERY = process.env.BUG953_SERIES || encodeURIComponent('异世界竿师')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function assert(cond, msg) {
  if (!cond) throw new Error('BUG-953 shot assertion failed: ' + msg)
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

/** 静态门：透明 toast 底色必须已从样式表常量里消失（装回旧实现必红）。 */
function staticGate() {
  const p = path.join(ROOT, 'tauri-shell/src/store/notifications.ts')
  const src = fs.readFileSync(p, 'utf8')
  const banned = ['bg-success/10', 'bg-amber-500/10', 'bg-danger/10', 'bg-success/40', 'bg-danger/40']
  const hit = banned.filter((b) => src.includes(b))
  assert(hit.length === 0, 'NOTIFICATION_KIND_STYLE still has translucent toast backgrounds: ' + hit.join(', '))
  assert(src.includes('bg-surface text-fg-strong'), 'toast kinds must use solid bg-surface + strong text')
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
    // 媒体库面板挂载后才会注册 dev 钩子。
    const hooked = await waitFor(page, 'script', 5000) // 占位等待，真正判断在下方 evaluate
    let ready = false
    for (let i = 0; i < 40 && !ready; i++) {
      ready = await page.evaluate(() => !!(window).__origPanel?.openSeries)
      if (!ready) await delay(250)
    }
    assert(ready, 'dev hook window.__origPanel.openSeries not registered (is this the dev build?)')

    await page.evaluate((id) => (window).__origPanel.openSeries(id), sid)
    const toasts = await waitFor(page, '[data-testid="notification-toast"]', 20000)
    assert(toasts > 0, 'no gap toast appeared (series has no gap? data changed)')

    const probe = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="notification-toast"]')
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      const m = cs.backgroundColor.match(/rgba?\(([^)]+)\)/)
      const parts = m ? m[1].split(',').map(Number) : []
      const alpha = parts.length >= 4 ? parts[3] : 1
      // 状态栏 = MainLayout 底栏 h-8 (32px)
      const barTop = window.innerHeight - 32
      return {
        bottom: r.bottom,
        top: r.top,
        right: r.right,
        alpha,
        barTop,
        innerHeight: window.innerHeight,
        text: el.textContent.slice(0, 80),
        statusbarOverlap: r.bottom > barTop + 1,
      }
    })

    assert(!probe.statusbarOverlap,
      `toast overlaps status bar: toast.bottom=${probe.bottom} > barTop=${probe.barTop}`)
    assert(probe.alpha === 1,
      `toast background is translucent (alpha=${probe.alpha}) — bottom content shows through`)
    assert(probe.text.length > 0, 'toast has no text')

    await page.screenshot(path.join(SHOTS, '01-toast-above-statusbar.png'))
    console.log('BUG-953 probe:', JSON.stringify(probe))
    console.log('BUG-953 screenshots written to', SHOTS)
  } finally {
    try { await browser.close() } catch { /* best effort */ }
  }
})().catch((e) => {
  console.error('BUG-953 verify FAILED:', e.message)
  process.exit(1)
})
