#!/usr/bin/env node
'use strict'
/**
 * BUG-1105：倍速 2X 回退到 1X 的运行时验收。
 *
 * 判据不是 React state，也不是按钮文案，而是 `<video>.playbackRate`：
 *  1. 真实播放器菜单选 2X ⇒ 元素 rate=2 且按钮=2x；
 *  2. 模拟媒体元素在换源/重载后把 rate 复位为 1 并派发 ratechange ⇒ 宿主必须立即补回 2；
 *  3. 反向变异：剥掉 onRateChange 防回退处理器后，静态判据必须 FAIL。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const APP = 'http://127.0.0.1:5180/'
const DAEMON = 19786
const PLAYER = path.resolve(__dirname, '..', 'src', 'components', 'media', 'VideoPlayer.tsx')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

function getJson(reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: DAEMON, path: reqPath, timeout: 15000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        try { resolve(JSON.parse(text)) } catch (e) { reject(new Error(`${reqPath}: non-JSON ${res.statusCode}: ${text.slice(0, 120)}`)) }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`${reqPath}: timeout`)))
    req.on('error', reject)
  })
}

function staticChecks(source) {
  check('S1 VideoPlayer 在 ratechange 时回写用户倍速', /onRateChange:\s*\(\)\s*=>/.test(source) && /v\.playbackRate = wanted/.test(source))
  check('S2 wanted 来自用户档位而非硬编码 1', /const wanted = hasVideoTrack \? playbackRate : 1/.test(source))
  check('S3 相等不回写，避免 ratechange 回环', /Math\.abs\(v\.playbackRate - wanted\) > 0\.001/.test(source))
}

async function pickVideo() {
  const d = await getJson('/api/media/items?page=1&page_size=100')
  const v = (d.items || []).find((x) => x.kind === 'video' && x.cacheStatus !== 'uncached')
  if (!v) throw new Error('no playable video item in media library')
  return v
}

async function setRate(page, target) {
  const opened = await page.evaluate(() => {
    const b = [...document.querySelectorAll('[data-testid="media-viewer"] button')]
      .find((x) => /^\d+(\.\d+)?x$/.test((x.textContent || '').trim()))
    if (!b) return false
    b.click()
    return true
  })
  if (!opened) throw new Error('speed button not found')
  await delay(200)
  const clicked = await page.evaluate((t) => {
    const m = [...document.querySelectorAll('[data-testid="media-viewer"] [role="menuitemradio"]')]
      .find((el) => (el.textContent || '').trim().startsWith(`${t}x`))
    if (!m) return false
    m.click()
    return true
  }, target)
  if (!clicked) throw new Error(`rate ${target}x not found`)
  await delay(350)
}

async function snapshot(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="media-viewer"]')
    const v = root && root.querySelector('video')
    const label = root && [...root.querySelectorAll('button')]
      .find((x) => /^\d+(\.\d+)?x$/.test((x.textContent || '').trim()))
    return { elemRate: v ? v.playbackRate : null, uiLabel: label ? label.textContent.trim() : null }
  })
}

;(async () => {
  const source = fs.readFileSync(PLAYER, 'utf8')
  staticChecks(source)
  if (process.argv.includes('--teeth')) {
    const teeth = source.replace(/onRateChange:\s*\(\)\s*=>\s*\{[\s\S]*?\},\n/, '')
    check('T1 反向变异：剥掉 ratechange 防护后静态判据判红', !/onRateChange:\s*\(\)\s*=>/.test(teeth))
    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
    process.exit(fail === 0 ? 0 : 1)
  }

  const item = await pickVideo()
  const browser = await cdp.launch({ headless: false, args: ['--autoplay-policy=no-user-gesture-required'] })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate((it) => {
      const src = `http://127.0.0.1:${19786}/api/media/items/${it.id}/raw`
      window.__origStore.getState().openViewer({
        items: [{ key: `media-${it.id}`, chatId: 0, messageId: it.id, kind: 'video', caption: '', description: null, src, mediaItemId: it.id, hasBytes: true }],
        index: 0,
        title: 'BUG-1105',
      })
    }, item)
    await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video')
      return !!v && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 30000, intervalMs: 250 })

    await setRate(page, 2)
    const after2 = await snapshot(page)
    check('R1 真实菜单选 2X ⇒ 元素 playbackRate=2', after2.elemRate === 2, JSON.stringify(after2))
    check('R2 UI 标签与真实速率一致', after2.uiLabel === '2x', JSON.stringify(after2))

    await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video')
      v.playbackRate = 1
      v.dispatchEvent(new Event('ratechange', { bubbles: true }))
    })
    let reapplied = false
    try {
      await page.waitForFunction(() => {
        const v = document.querySelector('[data-testid="media-viewer"] video')
        return !!v && Math.abs(v.playbackRate - 2) < 0.001
      }, { timeout: 3000, intervalMs: 100 })
      reapplied = true
    } catch { /* 判红 */ }
    const afterReset = await snapshot(page)
    check('R3 元素被复位为 1X 后宿主自动补回 2X', reapplied, JSON.stringify(afterReset))
    check('R4 回补期间 UI 仍显示 2x', afterReset.uiLabel === '2x', JSON.stringify(afterReset))
  } finally {
    await browser.close().catch(() => {})
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug1105_rate_reapply: crashed', e && e.stack ? e.stack : e)
  process.exit(1)
})
