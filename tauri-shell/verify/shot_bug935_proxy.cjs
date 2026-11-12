'use strict'
/**
 * BUG-935 截图证据（真实栈 + 真实浏览器，零依赖 CDP）。
 *
 * 目的：把「全局 ⇄ 独立互斥模型」的设置页 UI 真渲染出来，作为交付证据。
 * 导航：nav-settings → settings-tab-network → data-sec="network-proxy"
 * 锚点：proxy-strategy-section / proxy-strategy-global / proxy-strategy-independent
 *       / global-proxy-section / download-proxy-section / tg-proxy-section
 *       / nav-download → context-new-download → add-dialog-proxy-source
 *
 * 数据安全：只读 UI + 点击策略单选（仅改本地 UI 状态，不触发保存 PUT），不改库、不改服务端。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug935')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG935_UI || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickSel(page, sel, { timeout = 20000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      // 侧栏 nav-* 存在两份（宽/窄态）：只点当前可见的那一份，避免命中隐藏副本。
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

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid="nav-settings"]', 30000)
    await clickSel(page, '[data-testid="nav-settings"]')
    await waitFor(page, '[data-testid="settings-tab-network"]', 20000)
    await clickSel(page, '[data-testid="settings-tab-network"]')
    await waitFor(page, '[data-sec="network-proxy"]', 25000)
    await delay(800)

    // 全局模式默认视图（互斥模型的分支之一）。
    await page.screenshot(path.join(SHOTS, '01-proxy-global-default.png'))
    console.log('shot: 01-proxy-global-default.png')

    // 切到独立模式，展示另一侧分支（仅改本地 UI 状态，不保存）。
    const switched = await clickSel(page, '[data-testid="proxy-strategy-independent"]')
    if (switched) {
      await delay(600)
      await page.screenshot(path.join(SHOTS, '02-proxy-independent.png'))
      console.log('shot: 02-proxy-independent.png')
    }

    // 切回全局，展示完整区块（策略 + 全局段 + 独立段同屏互斥呈现）。
    await clickSel(page, '[data-testid="proxy-strategy-global"]')
    await delay(600)
    const sec = await page.evaluate(() => {
      const el = document.querySelector('[data-sec="network-proxy"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    if (sec) {
      await page.screenshot(path.join(SHOTS, '03-proxy-full-section.png'))
      console.log('shot: 03-proxy-full-section.png')
    }

    // 新建下载对话框：代理显示值由引擎 proxy 视图派生（不再是写死的「沿用全局」）。
    await clickSel(page, '[data-testid="nav-download"]')
    await waitFor(page, '[data-testid="context-new-download"]', 20000)
    await clickSel(page, '[data-testid="context-new-download"]')
    await waitFor(page, '[data-testid="add-dialog-proxy-source"]', 20000)
    await delay(500)
    await page.screenshot(path.join(SHOTS, '04-add-dialog-proxy-source.png'))
    console.log('shot: 04-add-dialog-proxy-source.png')

    // 证据不只看图：徽标必须由引擎 proxy 视图派生，写死的「沿用全局」必须判 FAIL。
    const badge = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="add-dialog-proxy-badge"]')
      return el ? el.textContent.trim() : null
    })
    const derived =
      badge &&
      /^(全局模式|独立模式|Global mode|Independent mode) · /.test(badge) ||
      (badge && /配置不可用|config unavailable|Unknown/i.test(badge))
    console.log('badge:', badge, 'derived:', Boolean(derived))
    if (!derived) throw new Error('add-dialog proxy badge is not engine-derived: ' + badge)
  } finally {
    await browser.close()
  }
  console.log('BUG-935 screenshots written to', SHOTS)
})().catch((e) => { console.error('SHOT ERROR', e); process.exit(1) })
