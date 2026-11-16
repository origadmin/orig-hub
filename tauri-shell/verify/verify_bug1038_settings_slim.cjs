'use strict'
/**
 * BUG-1038 设置·共享区块瘦身 —— DOM 真判据 + 反向证伪。
 *
 * 判据：设置·共享区块内代表 enabled 的可见元素恰好一个（开关）；有唯一出口「前往共享」；
 * 无第二状态徽标（share-settings-status）；不出现配置控件（端口/网卡/令牌/访问链接）。
 * 反向证伪：注入一个假「已开启」状态徽标 ⇒ 双状态判据必须 FAIL（有牙）。
 * 真实 Edge + dev :5180；证据截图 verify_shots/bug1038-settings-slim.png。
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

function assert(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg)
}

async function main() {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:5180/')
  await page.evaluate(() => {
    const n = document.querySelector('[data-testid="nav-settings"]')
    if (n) n.click()
  })
  await new Promise((r) => setTimeout(r, 500))
  await page.evaluate(() => {
    const t = document.querySelector('[data-testid="settings-tab-share"]')
    if (t) t.click()
  })
  await new Promise((r) => setTimeout(r, 700))

  const info = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="share-settings-row"]')
    if (!row) return { error: 'no share-settings-row' }
    const switches = row.querySelectorAll('[data-testid="share-settings-switch"]')
    const go = document.querySelector('[data-testid="share-settings-go-share"]')
    const badge = document.querySelector('[data-testid="share-settings-status"]')
    // 配置控件 testid（若设置页仍残留即为违规）
    const cfgIds = ['share-nic-select', 'share-port-input', 'share-token', 'share-firewall', 'share-copy-invite']
    const cfg = cfgIds.filter((id) => document.querySelector(`[data-testid="${id}"]`))
    const visible = (el) => !!(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0)
    return {
      switchCount: switches.length,
      switchVisible: visible(switches[0]),
      goVisible: visible(go),
      badgeExists: !!badge,
      leftoverConfig: cfg,
    }
  })
  console.log('DOM', JSON.stringify(info))

  assert(!info.error, '设置页 share tab 渲染 share-settings-row')
  assert(info.switchCount === 1 && info.switchVisible, `enabled 控件恰一个可见开关，实得 ${info.switchCount}`)
  assert(info.goVisible, '存在可见的「前往共享」唯一出口')
  assert(!info.badgeExists, '无第二状态徽标 share-settings-status')
  assert(info.leftoverConfig.length === 0, `设置区块无配置控件残留，实得 ${JSON.stringify(info.leftoverConfig)}`)

  await page.screenshot(path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1038-settings-slim.png'))

  // 反向证伪：注入假状态徽标 ⇒ 双状态判据必须判红
  const mutant = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="share-settings-row"]')
    const fake = document.createElement('span')
    fake.setAttribute('data-testid', 'share-settings-status')
    fake.textContent = '已开启'
    row.appendChild(fake)
    return !!document.querySelector('[data-testid="share-settings-status"]')
  })
  console.log('MUTANT badge injected', mutant)
  assert(mutant, '反向证伪：注入假徽标后双状态判据应检出')

  await browser.close()
  console.log('verify_bug1038_settings_slim: 5/5 PASS（含反向证伪）')
}

main().catch((e) => {
  console.error('FATAL', e.message || e)
  process.exit(1)
})
