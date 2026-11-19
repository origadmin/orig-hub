#!/usr/bin/env node
'use strict'
/** 真栈截图：BUG-1105 倍速 2x、BUG-1106 播放打开播放器、BUG-1107 入库可见结果。 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1105_1107')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 19786
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
fs.mkdirSync(OUT, { recursive: true })

function getJson(reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: DAEMON, path: reqPath, timeout: 15000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (e) { reject(e) } })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
  })
}

async function stubPlugin(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      if (url.includes('/api/plugin/stream-ingest/list')) return json({ items: [{ id: 'shot-1', title: '截图验收条目', score: 9, episodeCount: 1, playAt: '-' }] })
      if (url.includes('/api/plugin/stream-ingest/prepare')) return json({ message: '第1集已准备，正在打开播放器', viewer: { title: '截图验收 · 第1集', index: 0, items: [{ key: 'shot-1:ep1', chatId: 0, messageId: 0, kind: 'video', caption: '', description: '截图验收', src: 'http://127.0.0.1:19814/preview/14749%2Fep-1.mp4', delivery: 'local', hasBytes: true }] } })
      if (url.includes('/api/plugin/stream-ingest/ingest')) return json({ ohcId: 'shot-1', message: '已入库：1 集' })
      return native(input, init)
    }
  })
}

async function setRate(page, target) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('[data-testid="media-viewer"] button')].find((x) => /^\d+(\.\d+)?x$/.test((x.textContent || '').trim()))
    if (b) b.click()
  })
  await delay(220)
  await page.evaluate((t) => {
    const m = [...document.querySelectorAll('[data-testid="media-viewer"] [role="menuitemradio"]')].find((el) => (el.textContent || '').trim().startsWith(`${t}x`))
    if (m) m.click()
  }, target)
  await delay(350)
}

;(async () => {
  const d = await getJson('/api/media/items?page=1&page_size=20')
  const item = (d.items || []).find((x) => x.kind === 'video')
  if (!item) throw new Error('no video item for speed shot')
  const browser = await cdp.launch({ headless: false, args: ['--autoplay-policy=no-user-gesture-required'] })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })

    await page.evaluate((it) => {
      const src = `http://127.0.0.1:${19786}/api/media/items/${it.id}/raw`
      window.__origStore.getState().openViewer({ items: [{ key: it.id, chatId: 0, messageId: it.id, kind: 'video', caption: '', description: null, src, mediaItemId: it.id, hasBytes: true }], index: 0, title: '倍速截图' })
    }, item)
    await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video')
      return !!v && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 30000, intervalMs: 250 })
    await setRate(page, 2)
    await page.screenshot(path.join(OUT, '01-speed-2x.png'))
    await page.evaluate(() => window.__origStore.getState().closeViewer())
    await delay(400)

    await stubPlugin(page)
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-row"]'), { timeout: 15000 })
    await page.click('[data-testid="plugin-action-prepare"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-viewer"] video'), { timeout: 8000 })
    await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video')
      return !!v && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 20000, intervalMs: 250 })
    await delay(500)
    await page.screenshot(path.join(OUT, '02-stream-play-opened.png'))
    await page.evaluate(() => window.__origStore.getState().closeViewer())
    await delay(400)
    await page.click('[data-testid="plugin-action-ingest"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-action-result"]'), { timeout: 8000 })
    await page.screenshot(path.join(OUT, '03-stream-ingest-result.png'))
    console.log('shots ->', OUT)
  } finally {
    await browser.close().catch(() => {})
  }
})().catch((e) => { console.error('shot failed:', e && e.message); process.exit(1) })
