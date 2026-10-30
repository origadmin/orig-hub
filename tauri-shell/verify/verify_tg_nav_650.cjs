#!/usr/bin/env node
'use strict'

/**
 * BUG-650 / BUG-651 验收（TG 面板左栏两条）。
 *
 * 用户 2026-10-31 原话：
 *   第 7 条「订阅分组 默认展开」
 *   第 8 条「监控状态 文字删掉说了好多次了」
 *
 * 判据：
 *   C1 进入 TG 面板后订阅分组**默认展开**：`channel-collapse-toggle` 的
 *      `aria-expanded="true"` 且 `#tg-channel-list` 存在（旧实现初值 false ⇒ 必红）；
 *   C1b 对应地，分组行 `tg-group-row` 立即可见（展开不是只翻了个 aria）；
 *   C2 面板可见文本里**不含**「监控状态」（标签整块删除）；
 *   C2b 反向证伪：把原生下拉的 aria-label 之外的文本节点临时插回「监控状态」，
 *       同一判据必须转红（证明 C2 真的在扫文本）。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug650-shots')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  const checks = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  const notes = []
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="channel-collapse-toggle"]'),
      { timeout: 25000 },
    )
    await delay(1500)
    await page.screenshot(path.join(OUT_DIR, 'tg-panel-650.png'))

    const nav = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="channel-collapse-toggle"]')
      return {
        expanded: btn?.getAttribute('aria-expanded'),
        list: !!document.querySelector('#tg-channel-list'),
        groups: document.querySelectorAll('[data-testid="tg-group-row"]').length,
      }
    })
    add(
      'C1 订阅分组默认展开（aria-expanded=true 且列表存在）',
      nav.expanded === 'true' && nav.list,
      `aria-expanded=${nav.expanded} list=${nav.list}`,
    )
    add(
      'C1b 订阅分组行立即可见（展开真正生效）',
      nav.groups > 0,
      `groups=${nav.groups}`,
    )

    const text = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' '))
    add(
      'C2 面板文本里不再有「监控状态」标签',
      !text.includes('监控状态'),
      `contains=${text.includes('监控状态')}`,
    )

    /* C2b 反向证伪：插回同样的文本，判据必须转红 */
    const mutated = await page.evaluate(() => {
      const host = document.querySelector('[data-testid="channel-collapse-toggle"]')?.parentElement
      if (!host) return null
      const probe = document.createElement('span')
      probe.id = 'probe-monitor-label'
      probe.textContent = '监控状态'
      host.appendChild(probe)
      const t = (document.body.innerText || '').replace(/\s+/g, ' ')
      probe.remove()
      return t.includes('监控状态')
    })
    add(
      'C2b 反向变异：插回「监控状态」文本后判据转红（有牙）',
      mutated === true,
      `mutatedContains=${mutated}`,
    )

    notes.push(`TG 面板章节数=${await page.evaluate(() => document.querySelectorAll('section[id^="tg-section"]').length)}`)
  } finally {
    await browser.close?.()
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  for (const n of notes) console.log(`NOTE  ${n}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
