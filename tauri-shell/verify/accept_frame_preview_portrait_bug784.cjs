'use strict'
/**
 * BUG-784 界面验收（真实栈 + 真实鼠标悬停）：竖版视频的位置帧预览不再变形。
 *
 *   C1 打开竖版剧集 958 的某一集播放页（`media-viewer` 出现）
 *   C2 进度条就绪（宽度 >100）
 *   C3 真实鼠标悬停（CDP Input.dispatchMouseEvent，非合成事件）
 *   C4 ★ 预览盒出现，且**内容是竖版**：高/宽 ≈ 16/9（tile 90×160），不是 16:9 横版
 *   C5 ★ 预览内容宽高比 ≈ 源视频宽高比（0.563 ± 0.10）
 *   C6 截图留档（人工可看）
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug784')
fs.mkdirSync(SHOTS, { recursive: true })
const TG = process.env.ORIG_TG_BASE || 'http://127.0.0.1:19787'
const SERIES = process.env.BUG784_SERIES || '958'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickSel(page, sel, { timeout = 20000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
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
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(900)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    await waitFor(page, '[data-testid="episode-preview-frame"]')

    const itemId = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="episode-preview-frame"] img')
      return m ? m.getAttribute('src') : null
    })
    console.log('poster src=', itemId)

    const okPlay = await clickSel(page, '[data-testid="episode-row-play"]')
    check('C1 open viewer', okPlay && (await waitFor(page, '[data-testid="media-viewer"]')) > 0)

    const barReady = await (async () => {
      const started = Date.now()
      while (Date.now() - started < 25000) {
        const w = await page.evaluate(() => {
          const bar = [...document.querySelectorAll('[role="slider"]')].find(
            (el) => el.getBoundingClientRect().width > 100,
          )
          return bar ? Math.round(bar.getBoundingClientRect().width) : 0
        })
        if (w > 100) return w
        await delay(300)
      }
      return 0
    })()
    check('C2 progress bar ready', barReady > 100, `width=${barReady}`)

    const dur = await (async () => {
      const started = Date.now()
      while (Date.now() - started < 30000) {
        const d = await page.evaluate(() => {
          const v = document.querySelector('[data-testid="media-viewer"] video')
          return v && Number.isFinite(v.duration) ? v.duration : 0
        })
        if (d > 0) return d
        await delay(400)
      }
      return 0
    })()
    check('C2b video duration known (preview needs it)', dur > 0, `duration=${dur}`)

    // 预生成雪碧图（避免悬停瞬间才起 ffmpeg）
    await page.evaluate(async (base) => {
      const items = [...document.querySelectorAll('[data-testid^="episode-list-play-state-"]')]
      void items
      await fetch(`${base}/api/media/stats`).catch(() => {})
    }, TG)

    // 真实鼠标悬停 25%
    const r = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('[role="slider"]')].find(
        (el) => el.getBoundingClientRect().width > 100,
      )
      const b = bar.getBoundingClientRect()
      return { left: b.left, top: b.top, width: b.width, height: b.height }
    })
    const x = r.left + r.width * 0.25
    const y = r.top + r.height / 2
    await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.max(4, r.left - 30), y: Math.max(4, r.top - 40) }, { sessionId: page.sessionId })
    await delay(80)
    await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' }, { sessionId: page.sessionId })
    await delay(1200)

    const prev = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="player-frame-preview"]')
      if (!el) return null
      const tile = el.querySelector('div')
      const tr = tile.getBoundingClientRect()
      const ir = el.getBoundingClientRect()
      return {
        sec: el.getAttribute('data-sec'),
        tileW: Math.round(tr.width),
        tileH: Math.round(tr.height),
        bgPos: getComputedStyle(tile).backgroundPosition,
        box: { x: ir.x, y: ir.y, w: ir.width, h: ir.height },
      }
    })
    check('C3/C4 frame preview appears on real hover', !!prev, prev ? `sec=${prev.sec}` : 'null')
    const aspect = prev ? prev.tileH / prev.tileW : 0
    check('C4 preview tile is portrait (h/w ≈ 16/9), not landscape', !!prev && aspect > 1.4, `tile=${prev?.tileW}x${prev?.tileH} h/w=${aspect.toFixed(2)}`)
    check('C5 preview aspect ≈ source (0.563 ± 0.10)', !!prev && Math.abs(prev.tileW / prev.tileH - 0.563) < 0.1, `w/h=${prev ? (prev.tileW / prev.tileH).toFixed(3) : '-'}`)

    await page.screenshot(path.join(SHOTS, '03-hover-preview.png'))
    if (prev) {
      const pad = 12
      const clip = {
        x: Math.max(0, prev.box.x - pad),
        y: Math.max(0, prev.box.y - pad),
        width: prev.box.w + pad * 2,
        height: prev.box.h + pad * 2,
        scale: 2,
      }
      const shot = await page.conn.send('Page.captureScreenshot', { format: 'png', clip }, { sessionId: page.sessionId, timeoutMs: 30000 })
      fs.writeFileSync(path.join(SHOTS, '04-preview-crop.png'), Buffer.from(String(shot.data || ''), 'base64'))
    }
    check('C6 screenshot saved', fs.existsSync(path.join(SHOTS, '03-hover-preview.png')))

    console.log(`checks=${checks} failed=${failed}`)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    check('no exception', false, String(e && e.message))
    process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
})()
