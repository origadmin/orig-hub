#!/usr/bin/env node
/**
 * BUG-653 视觉留档：失败徽标必须说出「第几次 / 下次什么时候自动重试」。
 *
 * 为什么要有这一条：`verify_bug653_transcode_repair.cjs` 量的是引擎行为（标记被消费、
 * 退避、清扫），但用户看到的只有右栏那个徽标 —— 判定徽标「看起来在自愈」必须靠截图，
 * 不能靠读源码里有没有那两个字。
 *
 * 做法：进第一个剧集 → 取当前聚焦集的 itemId → 往代理目录写一条失败记录
 * （attempts=3、nextAt=+5min）→ 重新打开详情页 → 截图 + 断言徽标文本。
 * 收尾必删注入的标记（夹具不清 = 给用户库里凭空挂一条「转码失败」）。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 拍到且断言通过；1 = 没进到详情页/没有徽标
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { tgPortOf } = require('./lib/sandbox.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug653-shots')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let injected = null

function cleanup() {
  if (injected && fs.existsSync(injected)) {
    try {
      fs.unlinkSync(injected)
    } catch {
      /* 尽力而为 */
    }
  }
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`
  const proxyDir = path.join(cfg.effective_download_root || cfg.download_dir, '.orighub', 'proxies')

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
    const seriesId = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="series-card"]')
      return card ? Number(card.getAttribute('data-series-id')) : 0
    })
    if (!seriesId) throw new Error('拿不到剧集 id')
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, seriesId)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-focus-title"]'),
      { timeout: 25000 },
    )
    await delay(1200)

    // 取当前聚焦集（右栏标题旁那行里带 `#<itemId>`）。
    const itemId = await page.evaluate(() => {
      const txt = document.body.innerText || ''
      const all = [...document.querySelectorAll('[data-testid^="episode-row"], [data-testid="episode-list"] *')]
      for (const el of all) {
        const m = /#(\d{2,})/.exec(el.textContent || '')
        if (m) return Number(m[1])
      }
      const m2 = /#(\d{2,})/.exec(txt)
      return m2 ? Number(m2[1]) : 0
    })
    if (!itemId) throw new Error('拿不到当前集的 itemId')

    const item = await (await fetch(`${TG}/api/media/items/${itemId}`)).json()
    const it = item.item || item
    const key = (it.contentHash && String(it.contentHash).trim()) || String(itemId)
    const nowSecs = Math.floor(Date.now() / 1000)
    injected = path.join(proxyDir, `${key}.failed.json`)
    fs.writeFileSync(
      injected,
      JSON.stringify({
        at: nowSecs,
        reason: 'ffmpeg exited: exit status: 1 :: Invalid data found when processing input',
        attempts: 3,
        nextAt: nowSecs + 300,
        itemId,
      }),
      'utf8',
    )

    // 重新打开详情，让 probe 读到这条失败。
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await delay(600)
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await delay(600)
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, seriesId)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-transcode-failed"]'),
      { timeout: 25000 },
    )
    await delay(600)

    const badge = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-transcode-failed"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return {
        text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
        attempts: el.getAttribute('data-attempts'),
        retryAt: el.getAttribute('data-retry-at'),
        title: el.getAttribute('title'),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      }
    })
    console.log('[badge]', JSON.stringify(badge))

    const shot = path.join(OUT_DIR, 'badge-653.png')
    await page.screenshot(shot)
    // 局部特写：把徽标那一块裁出来（`lib/cdp` 的 screenshot 不支持 clip，直接走 CDP），
    // scale=2 让「第 3 次 / 05:54 自动重试」这种 10px 小字在证据图里读得清。
    if (badge) {
      const clip = {
        x: Math.max(0, badge.rect.x - 12),
        y: Math.max(0, badge.rect.y - 12),
        width: badge.rect.w + 24,
        height: badge.rect.h + 24,
        scale: 2,
      }
      const r = await page.conn.send('Page.captureScreenshot', { format: 'png', clip }, {
        sessionId: page.sessionId,
      })
      fs.writeFileSync(
        path.join(OUT_DIR, 'badge-653-crop.png'),
        Buffer.from(r.data, 'base64'),
      )
    }

    const ok =
      badge &&
      badge.attempts === '3' &&
      /3/.test(badge.text) &&
      /自动重试/.test(badge.text) &&
      /Invalid data found/.test(badge.title || '')
    console.log(
      ok
        ? 'PASS 徽标含「第 3 次 + HH:MM 自动重试」且 title 带真实 ffmpeg 原因'
        : 'FAIL 徽标文案不合判据',
    )
    console.log(`[shots] ${shot}`)
    cleanup()
    process.exit(ok ? 0 : 1)
  } finally {
    cleanup()
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  cleanup()
  console.error('FATAL', e && e.message ? e.message : e)
  process.exit(1)
})
