'use strict'
/**
 * BUG-786 复现探针（只读 + 播放，不写用户数据）：
 * 剧集 967 第 5 集（item 2046）带跳过区间 [0,140]、冷缓存。
 * 记录：预烤门控出现/消失时刻、video 挂载 src（是否带 ?t=）、
 *       currentTime 时间线、首次到达 ~140s 的时刻、/stream 请求序列。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'verify_shots', 'bug786')
fs.mkdirSync(OUT, { recursive: true })
const ENGINE = process.env.BUG786_ENGINE || 'http://127.0.0.1:19787'
const UI = process.env.BUG786_UI || 'http://127.0.0.1:5180/'
const SERIES = process.env.BUG786_SERIES || '967'
const TARGET_EP = Number(process.env.BUG786_EP || 5)
const MAX_MS = Number(process.env.BUG786_MAX_MS || 420000)

const delay = (ms) => new Promise((r) => setTimeout(r, ms))
function httpJson(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${ENGINE}${pathname}`, { timeout: 15000 }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null })
        } catch {
          resolve({ status: res.statusCode, json: null, raw: buf })
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
  })
}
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
  const streamReqs = []
  page.conn.on('Network.requestWillBeSent', (p) => {
    const u = p.request && p.request.url
    if (u && u.includes('/stream') && !u.includes('probe=1')) {
      streamReqs.push({ t: Date.now(), url: u })
    }
  })
  await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })

  await page.goto(UI, { timeout: 60000 })
  await waitFor(page, '[data-testid^="nav-"]', 30000)
  await clickSel(page, '[data-testid="nav-series"]')
  await delay(900)
  await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
  await waitFor(page, '[data-testid="episode-row-play"]', 30000)
  console.log('detail ready; clicking ep', TARGET_EP)

  // 点目标集的播放按钮（行上有 data-episode-id；用 API 的 episode id 精确定位）
  const r = await httpJson(`/api/media/series/${SERIES}`)
  const targetEp = (r.json.episodes || []).find((e) => e.episodeNo === TARGET_EP)
  const TARGET_ITEM = targetEp ? targetEp.itemId : 0
  console.log('target episode id=', targetEp && targetEp.id, 'item=', TARGET_ITEM)
  const clicked = await page.evaluate((epId) => {
    const el = document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${epId}"]`)
    if (!el) return null
    el.scrollIntoView({ block: 'center' })
    el.click()
    return epId
  }, targetEp && targetEp.id)
  console.log('clicked play row:', clicked)

  const t0 = Date.now()
  const log = []
  const mark = (s) => {
    log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`)
    console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`)
  }

  let gateSeen = false
  let gateGoneAt = null
  let videoSeenAt = null
  let firstAtTargetAt = null
  let srcLogged = ''
  let jumpedFrom = null

  while (Date.now() - t0 < MAX_MS) {
    const st = await page.evaluate((item) => {
      const gate = document.querySelector('[data-testid="viewer-stream-preparing"]')
      const vs = [...document.querySelectorAll('video')]
      const v =
        vs.find((el) => (el.currentSrc || el.src || '').includes(`/items/${item}/`)) || null
      return {
        gate: gate ? (gate.textContent || '').slice(0, 40) : null,
        video: v
          ? {
              src: v.currentSrc || v.src,
              t: v.currentTime,
              paused: v.paused,
              ready: v.readyState,
              net: v.networkState,
              seekStart: v.seekable.length ? v.seekable.start(0) : null,
              seekEnd: v.seekable.length ? v.seekable.end(v.seekable.length - 1) : null,
            }
          : null,
      }
    }, TARGET_ITEM)
    if (st.gate && !gateSeen) {
      gateSeen = true
      mark(`GATE appears: ${st.gate}`)
    }
    if (!st.gate && gateSeen && gateGoneAt == null) {
      gateGoneAt = Date.now() - t0
      mark(`GATE gone after ${((gateGoneAt) / 1000).toFixed(1)}s`)
    }
    if (st.video) {
      if (!videoSeenAt) {
        videoSeenAt = Date.now() - t0
        srcLogged = st.video.src
        mark(`VIDEO mounted src=${st.video.src.slice(-90)}`)
      }
      if (st.video.t >= 130 && firstAtTargetAt == null) {
        firstAtTargetAt = Date.now() - t0
        mark(`>>> reached t=${st.video.t.toFixed(1)} (target ~140)`)
        jumpedFrom = log.filter((l) => /t=/.test(l)).slice(-6)
      }
    }
    await delay(400)
  }

  console.log('--- summary ---')
  console.log('gateSeen:', gateSeen, 'gateGoneAt(ms):', gateGoneAt, 'videoSeenAt(ms):', videoSeenAt)
  console.log('firstAtTargetAt(ms):', firstAtTargetAt)
  console.log('mounted src:', srcLogged)
  console.log('stream requests:')
  for (const r of streamReqs) console.log(`  +${((r.t - t0) / 1000).toFixed(1)}s ${r.url.slice(-110)}`)
  fs.writeFileSync(
    path.join(OUT, 'probe786-timeline.json'),
    JSON.stringify({ log, streamReqs }, null, 2),
  )
  await browser.close().catch(() => {})
})().catch((e) => {
  console.error('PROBE ERROR', e)
  process.exit(1)
})
