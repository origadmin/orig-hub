#!/usr/bin/env node
/**
 * BUG-647 视觉留档：横版主图在纵图槽内的实际形态。
 *
 * 为什么单独写一个：剧集 967（BUG-633/647 一直用的夹具）的 `poster` 只有 16×9 的
 * 占位数据，几何断言全绿但**截图上是空框** —— 用户看不到效果就无法确认。
 * 这里改用剧集 325（同一个片名，真实 480×270 横版 poster）做视觉对照：
 * 同一个 150×9:16 槽里，横图上下居中、左右/上下空余由 `bg-surface-2` 补。
 *
 * Usage: APP_PORT(5180) SERIES_ID(325) ORIG_VERIFY_OUT
 * Exit:  0 = 拍到；1 = 没找到该卡（说明剧集不在库里/被筛掉）
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 325)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug647-shots')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )

    // 剧集墙是虚拟/懒加载，目标卡不一定在第一屏 —— 滚到出现为止。
    let found = false
    for (let i = 0; i < 40 && !found; i += 1) {
      found = await page.evaluate((id) => {
        if (document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)) return true
        const card = document.querySelector('[data-testid="series-card"]')
        if (!card) return false
        let sc = card.parentElement
        while (sc && sc.scrollHeight <= sc.clientHeight + 4) sc = sc.parentElement
        if (sc) sc.scrollTop += 900
        else window.scrollBy(0, 900)
        return false
      }, SERIES_ID)
      if (!found) await delay(500)
    }
    if (!found) {
      console.error(`找不到剧集 ${SERIES_ID} 的卡片（可能不在库或被筛选隐藏）`)
      process.exit(1)
    }

    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="series-cover"]'),
      { timeout: 25000 },
    )
    await delay(1500)
    await page.screenshot(path.join(OUT_DIR, `cover-landscape-${SERIES_ID}.png`))

    const info = await page.evaluate(() => {
      const slot = document.querySelector('[data-testid="series-cover"]')
      const img = slot?.querySelector('img')
      const r = slot?.getBoundingClientRect()
      const ir = img?.getBoundingClientRect()
      return {
        title: document.querySelector('[data-testid="series-overview"]')?.textContent?.slice(0, 24),
        slot: `${Math.round(r?.width)}x${Math.round(r?.height)}`,
        img: `${Math.round(ir?.width)}x${Math.round(ir?.height)}`,
        natural: `${img?.naturalWidth}x${img?.naturalHeight}`,
        contain: /object-contain/.test(img?.className || ''),
        bg: getComputedStyle(slot).backgroundColor,
        dx: Math.round(Math.abs((ir?.x ?? 0) + (ir?.width ?? 0) / 2 - ((r?.x ?? 0) + (r?.width ?? 0) / 2))),
        dy: Math.round(Math.abs((ir?.y ?? 0) + (ir?.height ?? 0) / 2 - ((r?.y ?? 0) + (r?.height ?? 0) / 2))),
      }
    })
    console.log(JSON.stringify(info, null, 1))
    console.log(`shot -> ${path.join(OUT_DIR, `cover-landscape-${SERIES_ID}.png`)}`)
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error('FAIL', e)
  process.exit(1)
})
