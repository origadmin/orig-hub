'use strict'
/**
 * BUG-1012 侧栏溢出可滚动 —— 几何真判据 + 反向证伪。
 *
 * 现象：内容变多时底部项被窗口裁切、无法滚动到（旧实现 nav=overflow-hidden）。
 * 判据（viewport-相对，不用 DOM hidden 属性 —— BUG-1030 实证 hidden 恒绿）：
 *   A. <nav> computed overflowY === 'auto'（可滚动），非 hidden/clip；
 *   B. 压缩窗口高度后 nav.scrollHeight > nav.clientHeight（内容确实溢出）；
 *   C. 底部设置项可见：滚到底后 nav-settings 的 rect 全在 viewport 内；
 *   D. 反向证伪：把 nav 的 overflowY 强制设回 hidden ⇒ 判据 A 必须 FAIL（有牙）。
 * 真实 Edge + dev :5180 活栈；证据截图落 verify_shots/bug1012-sidebar-scroll.png。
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
  // 压缩视口高度，逼出溢出（导航项足够多时必然 scrollHeight > clientHeight）
  await page.evaluate(() => {
    // CDP 里直接改 viewport 无法用 window.resizeTo；用 CSS 把 nav 限高模拟小窗
    const nav = document.querySelector('nav')
    if (nav) nav.style.maxHeight = '220px'
  })
  await new Promise((r) => setTimeout(r, 400))

  const geo = await page.evaluate(() => {
    const nav = document.querySelector('nav')
    if (!nav) return { error: 'no nav' }
    const cs = getComputedStyle(nav)
    const before = {
      overflowY: cs.overflowY,
      overflowX: cs.overflowX,
      clientHeight: nav.clientHeight,
      scrollHeight: nav.scrollHeight,
    }
    nav.scrollTop = nav.scrollHeight // 滚到底
    const settings = document.querySelector('[data-testid="nav-settings"]')
    const rect = settings && settings.getBoundingClientRect()
    const vh = window.innerHeight
    return {
      before,
      scrolledTo: nav.scrollTop,
      settingsVisible: !!(rect && rect.top >= 0 && rect.bottom <= vh && rect.height > 0),
      settingsRect: rect && { top: rect.top, bottom: rect.bottom, height: rect.height },
      vh,
    }
  })
  console.log('GEO', JSON.stringify(geo))

  assert(!geo.error, '页面存在 <nav>')
  assert(geo.before.overflowY === 'auto', `nav overflowY 应为 auto，实得 ${geo.before.overflowY}`)
  assert(geo.before.scrollHeight > geo.before.clientHeight,
    `内容应溢出（scrollHeight ${geo.before.scrollHeight} > clientHeight ${geo.before.clientHeight}）`)
  assert(geo.scrolledTo > 0, `nav 应可滚动（scrollTop=${geo.scrolledTo}）`)
  assert(geo.settingsVisible, `滚到底后 nav-settings 应可见，实得 ${JSON.stringify(geo.settingsRect)}`)

  await page.screenshot(path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1012-sidebar-scroll.png'))

  // 反向证伪：强制 overflowY=hidden ⇒ 同一「可滚动」判据必须 FAIL
  await page.evaluate(() => {
    const nav = document.querySelector('nav')
    if (nav) nav.style.overflowY = 'hidden'
  })
  await new Promise((r) => setTimeout(r, 200))
  const mutant = await page.evaluate(() => getComputedStyle(document.querySelector('nav')).overflowY)
  console.log('MUTANT overflowY', mutant)
  assert(mutant !== 'auto', '反向证伪：强制 hidden 后 overflowY 必须不再是 auto')

  await browser.close()
  console.log('verify_bug1012_sidebar_scroll: 5/5 PASS（含反向证伪）')
}

main().catch((e) => {
  console.error('FATAL', e.message || e)
  process.exit(1)
})
