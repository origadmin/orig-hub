#!/usr/bin/env node
'use strict'
/**
 * BUG-1385 续（用户复验 NG「功能相似度约 1/3」）真栈判据：
 *   R1 频道树显示收藏快捷入口（Saved Messages，chatId 来自会话真源）
 *   R2 内容流有水印探测动作，点击后出现三态结果面板
 *   R3 入库流程暴露剧集线索 / EP 覆盖 / 水印判定纠正字段
 *   R4 全程无 needsConfig 误报
 *
 * 静态判据见 scripts/verify_bug1385_tg_ref_gaps.py（8/8）。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}

async function main() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(URL, { waitForReady: true })
    await sleep(1500)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="plugins-chevron"]')
      if (c && c.getAttribute('aria-expanded') === 'false') c.click()
    })
    await sleep(400)
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => document.querySelectorAll(
        '[data-testid="plugin-tree-shortcut-saved"],[data-testid^="plugin-tree-node-"]',
      ).length > 0)
      if (ready) break
    }

    const shortcut = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="plugin-tree-shortcut-saved"]')
      return { present: !!b, label: b ? (b.textContent || '').trim() : '' }
    })
    check('R1 收藏快捷入口可见（Saved Messages）', shortcut.present, JSON.stringify(shortcut))

    await page.evaluate(() => {
      const n = document.querySelector('[data-testid^="plugin-tree-node-"]')
      if (n) n.click()
    })
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-watermark-probe"]'))
      if (ready) break
    }
    const hasProbe = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-watermark-probe"]'))
    check('R2a 内容流存在水印探测动作', hasProbe)
    if (hasProbe) {
      await page.click('[data-testid="plugin-action-watermark-probe"]')
      for (let i = 0; i < 50; i++) {
        await sleep(500)
        const ready = await page.evaluate(() => !!document.querySelector('[data-testid="probe-result"]'))
        if (ready) break
      }
    }
    const probe = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="probe-result"]')
      return {
        present: !!el,
        verdict: el?.querySelector('[data-verdict]')?.getAttribute('data-verdict') ?? null,
        text: (el?.textContent || '').trim().slice(0, 120),
      }
    })
    check('R2b 探测结果显示三态判定', probe.present && ['0', '1', '2'].includes(probe.verdict), JSON.stringify(probe))

    const hasIngest = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-ingest-selected"]'))
    check('R3a 批量入库入口可见', hasIngest)
    if (hasIngest) {
      await page.click('[data-testid="plugin-action-ingest-selected"]')
      await sleep(1200)
    }
    const form = await page.evaluate(() => {
      const text = document.body.innerText || ''
      return {
        open: !!document.querySelector('[data-testid="plugin-ingest-heading"]'),
        seriesHint: text.includes('剧集线索'),
        episodeOverrides: text.includes('EP 覆盖'),
        watermarkVerdict: text.includes('水印判定'),
        needsConfig: text.includes('尚未完成必要配置'),
      }
    })
    check('R3b 入库弹窗暴露三项纠正字段',
      form.open && form.seriesHint && form.episodeOverrides && form.watermarkVerdict, JSON.stringify(form))
    check('R4 无 needsConfig 误报', !form.needsConfig)
  } finally {
    if (browser) await browser.close()
  }
  console.log(`\nBUG-1385 gap-close live: ${pass}/${pass + fail}`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('ERR', e.message); process.exit(1) })
