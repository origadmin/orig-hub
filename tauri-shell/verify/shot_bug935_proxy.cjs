'use strict'
/**
 * BUG-935 截图证据（真实栈 + 真实浏览器，零依赖 CDP）。
 *
 * 第四次裁定模型：**一份统一代理地址 + 每个通道三档互斥**（直连 / 使用统一地址 /
 * 独立设置）。顶层策略二选一与总开关已删除。
 *
 * 导航：nav-settings → settings-tab-network → data-sec="network-proxy"
 * 锚点：proxy-address-section / proxy-address-url
 *       / download-proxy-section / tg-proxy-section / proxy-effective-section
 *       / nav-download → context-new-download → add-dialog-proxy-source
 *
 * 数据安全：只读 UI + 点击档位按钮 + 填输入框（仅改本地 UI 状态，不触发保存 PUT），
 * 不改库、不改服务端。每张截图都带结构断言，装回旧实现即抛错（不恒绿）。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug935')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG935_UI || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function assert(cond, msg) {
  if (!cond) throw new Error('BUG-935 shot assertion failed: ' + msg)
}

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

async function setInput(page, sel, value) {
  return page.evaluate(({ s, v }) => {
    const el = document.querySelector(s)
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, { s: sel, v: value })
}

async function struct(page) {
  return page.evaluate(() => {
    const ids = [
      'proxy-address-section', 'proxy-address-url',
      'download-proxy-section', 'tg-proxy-section', 'proxy-effective-section',
      'proxy-strategy-section', 'global-proxy-section', 'proxy-users-section',
    ]
    const found = {}
    for (const id of ids) found[id] = document.querySelectorAll(`[data-testid="${id}"]`).length
    const active = (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      return el ? el.getAttribute('data-active') : null
    }
    return {
      found,
      dlDirect: active('download-proxy-direct'),
      dlGlobal: active('download-proxy-global'),
      dlCustom: active('download-proxy-custom'),
      tgDirect: active('tg-proxy-direct'),
      tgGlobal: active('tg-proxy-global'),
      tgCustom: active('tg-proxy-custom'),
      customInputs: document.querySelectorAll('[data-testid$="-custom-url"]').length,
      addr: (document.querySelector('[data-testid="proxy-address-url"]') || {}).value || '',
    }
  })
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

    // ① 默认：一份统一地址 + 两条通道三档，顶层策略二选一必须已消失。
    let s = await struct(page)
    assert(s.found['proxy-address-section'] === 1, 'one unified address section')
    assert(s.found['download-proxy-section'] === 1, 'download channel picker')
    assert(s.found['tg-proxy-section'] === 1, 'TG channel picker')
    assert(s.found['proxy-strategy-section'] === 0, 'top-level strategy buttons removed')
    assert(s.found['global-proxy-section'] === 0, 'master global switch removed')
    assert(s.found['proxy-users-section'] === 0, 'independent-mode wrapper removed')
    assert(s.dlDirect === 'true' && s.tgDirect === 'true', 'both channels default to direct')
    assert(s.customInputs === 0, 'custom address inputs hidden unless custom is selected')
    await page.screenshot(path.join(SHOTS, '01-one-address-three-modes.png'))
    console.log('shot: 01-one-address-three-modes.png')

    // ② 最常见需求：TG 有代理才能下、普通下载不走 —— 只填一份地址，TG 选「使用统一地址」。
    assert(await setInput(page, '[data-testid="proxy-address-url"]', 'http://127.0.0.1:7897'),
      'unified address input present')
    assert(await clickSel(page, '[data-testid="tg-proxy-global"]'), 'TG global button')
    await delay(500)
    s = await struct(page)
    assert(s.addr === 'http://127.0.0.1:7897', 'unified address entered once')
    assert(s.tgGlobal === 'true' && s.dlDirect === 'true',
      'TG inherits unified address while downloads stay direct')
    await page.screenshot(path.join(SHOTS, '02-tg-proxy-download-direct.png'))
    console.log('shot: 02-tg-proxy-download-direct.png')

    // ③ 下载侧「独立设置」：选中后才出现自己的地址输入框（罕见分支）。
    assert(await clickSel(page, '[data-testid="download-proxy-custom"]'), 'download custom button')
    await delay(500)
    s = await struct(page)
    assert(s.dlCustom === 'true' && s.customInputs === 1, 'custom input appears only when selected')
    await page.screenshot(path.join(SHOTS, '03-download-custom-address.png'))
    console.log('shot: 03-download-custom-address.png')

    // ④ 新建下载对话框：徽标由引擎 downloadMode 派生，不得写死「沿用全局」。
    await clickSel(page, '[data-testid="nav-download"]')
    await waitFor(page, '[data-testid="context-new-download"]', 20000)
    await clickSel(page, '[data-testid="context-new-download"]')
    await waitFor(page, '[data-testid="add-dialog-proxy-source"]', 20000)
    await delay(500)
    await page.screenshot(path.join(SHOTS, '04-add-dialog-proxy-source.png'))
    console.log('shot: 04-add-dialog-proxy-source.png')

    const badge = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="add-dialog-proxy-badge"]')
      return el ? el.textContent.trim() : null
    })
    const derived = badge && (
      /^(下载与插件|Downloads & plugins) · (直连|使用统一地址|独立设置|Direct|Use unified address|Custom)$/.test(badge) ||
      /配置不可用|config unavailable|Unknown/i.test(badge)
    )
    console.log('badge:', badge, 'derived:', Boolean(derived))
    assert(derived, 'add-dialog proxy badge is not engine-derived: ' + badge)
  } finally {
    await browser.close()
  }
  console.log('BUG-935 screenshots written to', SHOTS)
})().catch((e) => { console.error('SHOT ERROR', e); process.exit(1) })
