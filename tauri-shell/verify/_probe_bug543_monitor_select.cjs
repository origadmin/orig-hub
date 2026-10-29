'use strict'
/**
 * BUG-543 探针（只读）：详情栏监控状态是否在 header 右端、是否 `select`。
 *
 * 前置：dev server（默认 5180）+ TG 已登录且至少有一个监控频道。
 * 若监控列表为空（未登录 / 没加监控），输出 `skip` 并 exit 0 —— 这不是失败，
 * 而是「本机无法构造前置条件」，必须由用户双击验收，不许写成 PASS。
 *
 * 判据（与 docs/bugs/BUG-543.md 一致）：
 *   1) `tg-channel-monitor-select` 存在且 tagName = SELECT；
 *   2) 其右边界贴 header 内容区右端（差 ≤ 16px）；
 *   3) 标题行内不再有 `tg-channel-monitored-state`；
 *   4) 当前值 = 监控真值（'monitoring' / 'off'）。
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await cdp.launch()
  const fails = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="nav-tg"]'),
      { timeout: 45000 },
    )
    await delay(1000)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
    await delay(2500)

    // 打开监控面板
    await page.evaluate(() => {
      const m = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (m && m.getAttribute('aria-expanded') !== 'true') m.click()
    })
    await delay(1200)

    const rows = await page.evaluate(
      () => document.querySelectorAll('[data-testid="tg-monitor-row"]').length,
    )
    if (rows === 0) {
      console.log(
        JSON.stringify(
          {
            skip: true,
            reason: '没有监控频道（未登录或未添加监控）—— 本机无法构造前置条件，需用户双击验收',
          },
          null,
          2,
        ),
      )
      return
    }

    // 点第一条监控行 → 进入频道详情
    await page.evaluate(() => {
      const row = document.querySelector('[data-testid="tg-monitor-row"]')
      if (row) row.click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-channel-header"]'),
      { timeout: 20000 },
    )
    await delay(800)

    const m = await page.evaluate(() => {
      const header = document.querySelector('[data-testid="tg-channel-header"]')
      const sel = document.querySelector('[data-testid="tg-channel-monitor-select"]')
      const legacy = document.querySelectorAll('[data-testid="tg-channel-monitored-state"]').length
      if (!header) return { error: 'no header' }
      const hr = header.getBoundingClientRect()
      const cs = getComputedStyle(header)
      const padRight = parseFloat(cs.paddingRight) || 0
      const innerRight = hr.right - padRight
      if (!sel) return { error: 'no select', legacy }
      const sr = sel.getBoundingClientRect()
      return {
        tag: sel.tagName,
        value: sel.value,
        text: (sel.textContent || '').replace(/\s+/g, ' ').trim(),
        rightGap: Math.round((innerRight - sr.right) * 100) / 100,
        h: Math.round(sr.height * 100) / 100,
        legacy,
      }
    })

    if (m.error) fails.push(m.error)
    if (m.legacy) fails.push(`标题行内仍有旧状态文本: ${m.legacy} 处`)
    if (!m.error) {
      if (m.tag !== 'SELECT') fails.push(`不是 SELECT: ${m.tag}`)
      if (m.rightGap > 16) fails.push(`未贴右端: 距 header 内容区右边界 ${m.rightGap}px`)
      if (m.value !== 'monitoring' && m.value !== 'off') fails.push(`值非法: ${m.value}`)
    }

    console.log(JSON.stringify({ pass: fails.length === 0, fails, measured: m }, null, 2))
    process.exitCode = fails.length === 0 ? 0 : 1
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[probe] ERROR', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
