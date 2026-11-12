'use strict'
/**
 * BUG-935 截图证据（真实栈 + 真实浏览器，零依赖 CDP）。
 *
 * 第五次裁定模型：**顶层「全局统一 ⇄ 独立配置」互斥排他**。
 *   - 全局模式：一份地址 + 一个总开关统一接管，通道区结构性锁定、禁止各插件单独配置；
 *   - 独立模式：才显示两条通道各自的 direct / global / custom 三档。
 *
 * 导航：nav-settings → settings-tab-network → data-sec="network-proxy"
 * 锚点：proxy-strategy-section / proxy-strategy-global / proxy-strategy-independent
 *       / global-proxy-section / global-proxy-toggle / proxy-channels-locked
 *       / download-proxy-section / tg-proxy-section / proxy-address-url
 *       / nav-download → context-new-download → add-dialog-proxy-badge
 *
 * 数据安全：只读 UI + 点击按钮 + 填输入框（仅改本地编辑态，不触发保存 PUT），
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
      // 侧栏 nav-* 存在两份（宽/窄态）：只点当前可见的那一份。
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
      'proxy-strategy-section', 'proxy-strategy-global', 'proxy-strategy-independent',
      'global-proxy-section', 'global-proxy-toggle', 'proxy-channels-locked',
      'proxy-address-section', 'proxy-address-url', 'proxy-effective-section',
      'download-proxy-section', 'tg-proxy-section',
    ]
    const found = {}
    for (const id of ids) found[id] = document.querySelectorAll(`[data-testid="${id}"]`).length
    const active = (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      return el ? el.getAttribute('data-active') : null
    }
    return {
      found,
      strategyGlobal: active('proxy-strategy-global'),
      strategyIndependent: active('proxy-strategy-independent'),
      globalToggle: active('global-proxy-toggle'),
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

    // ① 缺省必须是「全局统一」：模式显式可见、通道区锁定、没有任何 per-channel 选择器。
    let s = await struct(page)
    assert(s.found['proxy-strategy-section'] === 1, 'exclusive mode picker present')
    assert(s.found['proxy-strategy-global'] === 1 && s.found['proxy-strategy-independent'] === 1,
      'both exclusive modes are visible')
    assert(s.strategyGlobal === 'true' && s.strategyIndependent === 'false',
      'default is Global, never "neither"')
    assert(s.found['global-proxy-section'] === 1 && s.globalToggle === 'false',
      'global switch present and off')
    assert(s.found['proxy-channels-locked'] === 1, 'channels locked in Global mode')
    assert(s.found['download-proxy-section'] === 0 && s.found['tg-proxy-section'] === 0,
      'no per-channel picker in Global mode')
    assert(s.customInputs === 0, 'no per-channel address input in Global mode')
    await page.screenshot(path.join(SHOTS, '01-global-default.png'))
    console.log('shot: 01-global-default.png')

    // ② 全局开代理：只填一份地址 + 点总开关，两条通道由全局接管，仍不许单独配置。
    assert(await setInput(page, '[data-testid="proxy-address-url"]', 'http://127.0.0.1:7897'),
      'unified address input present')
    assert(await clickSel(page, '[data-testid="global-proxy-toggle"]'), 'global switch clicked')
    await delay(500)
    s = await struct(page)
    assert(s.addr === 'http://127.0.0.1:7897', 'one address entered once')
    assert(s.globalToggle === 'true' && s.strategyGlobal === 'true', 'proxy on, still Global')
    assert(s.found['proxy-channels-locked'] === 1 && s.found['download-proxy-section'] === 0,
      'channels stay locked after turning the switch on')
    await page.screenshot(path.join(SHOTS, '02-global-enabled.png'))
    console.log('shot: 02-global-enabled.png')

    // ③ 切到「独立配置」：排他的另一态；通道三档出现，总开关区消失。
    assert(await clickSel(page, '[data-testid="proxy-strategy-independent"]'),
      'independent mode button')
    await delay(500)
    s = await struct(page)
    assert(s.strategyIndependent === 'true' && s.strategyGlobal === 'false',
      'modes are mutually exclusive')
    assert(s.found['proxy-channels-locked'] === 0, 'lock removed in Independent mode')
    assert(s.found['download-proxy-section'] === 1 && s.found['tg-proxy-section'] === 1,
      'both channel pickers appear')
    assert(s.found['global-proxy-section'] === 0, 'global switch hidden in Independent mode')
    assert(s.dlDirect === 'true' && s.tgDirect === 'true', 'both channels default to direct')
    await page.screenshot(path.join(SHOTS, '03-independent-default.png'))
    console.log('shot: 03-independent-default.png')

    // ④ 常见分流：TG 使用统一地址、普通下载直连 —— 仍只填过一次地址。
    assert(await clickSel(page, '[data-testid="tg-proxy-global"]'), 'TG uses unified address')
    await delay(500)
    s = await struct(page)
    assert(s.tgGlobal === 'true' && s.dlDirect === 'true',
      'TG inherits unified address while downloads stay direct')
    assert(s.addr === 'http://127.0.0.1:7897', 'address is still the single one')
    await page.screenshot(path.join(SHOTS, '04-independent-tg-only.png'))
    console.log('shot: 04-independent-tg-only.png')

    // ⑤ 罕见分支：下载选「独立设置」后才出现第二个地址输入框。
    assert(await clickSel(page, '[data-testid="download-proxy-custom"]'), 'download custom button')
    await delay(500)
    s = await struct(page)
    assert(s.dlCustom === 'true' && s.customInputs === 1,
      'custom input appears only when custom is selected')
    await page.screenshot(path.join(SHOTS, '05-independent-download-custom.png'))
    console.log('shot: 05-independent-download-custom.png')

    // ⑥ 新建下载对话框徽标由引擎 strategy 派生（截图不改服务端，故是「全局统一」）。
    await clickSel(page, '[data-testid="nav-download"]')
    await waitFor(page, '[data-testid="context-new-download"]', 20000)
    await clickSel(page, '[data-testid="context-new-download"]')
    await waitFor(page, '[data-testid="add-dialog-proxy-source"]', 20000)
    await delay(500)
    await page.screenshot(path.join(SHOTS, '06-add-dialog-badge.png'))
    console.log('shot: 06-add-dialog-badge.png')

    const badge = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="add-dialog-proxy-badge"]')
      return el ? el.textContent.trim() : null
    })
    const derived = badge && /^(下载与插件|Downloads & plugins) · (全局统一|独立配置|直连|使用统一地址|独立设置|Global unified|Independent|Direct|Use unified address|Custom)$/.test(badge)
    console.log('badge:', badge, 'derived:', Boolean(derived))
    assert(derived, 'add-dialog proxy badge is not engine-derived: ' + badge)
  } finally {
    await browser.close()
  }
  console.log('BUG-935 screenshots written to', SHOTS)
})().catch((e) => { console.error('SHOT ERROR', e); process.exit(1) })
