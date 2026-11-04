'use strict'
/**
 * BUG-789 诊断（只读 + 真实点击）：「待优化」→「已缓存」切换卡死取证。
 *
 * 路径（用户 2026-11-04 原文）：点「待优化」集 → 播放页进 preparing →
 * 再点「已缓存」集 ⇒ 无法播放、卡死。
 *
 * 产出：每 500ms 采样 preparing 遮罩 / 可见 video 状态 / currentSrc /
 * currentTime / readyState / error，以及 probe|stream|bake 网络请求时间线；
 * 截图落 verify_shots/bug789。不写库、不改用户数据。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug789')
fs.mkdirSync(SHOTS, { recursive: true })

const SERIES = process.env.BUG789_SERIES || '958'
const ENGINE = process.env.BUG789_ENGINE || 'http://127.0.0.1:19787'
const UI = process.env.BUG789_UI || 'http://127.0.0.1:5180/'
const SAMPLE_MS = Number(process.env.BUG789_SAMPLE_MS || 30000)
/** 故障窗口：让 /stream?probe=1 恒答 ready=false（模拟用户环境里的「列表说已缓存、
 *  probe 说没好」不一致），用来验证切换后是否被锁在 preparing 遮罩。 */
const FAKE_PROBE = process.env.BUG789_FAKE_PROBE === '1'

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function httpJson(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${ENGINE}${pathname}`, { timeout: 15000 }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }) }
        catch { resolve({ status: res.statusCode, json: null, raw: buf }) }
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

const snap = () => page.evaluate(() => {
  const viewer = document.querySelector('[data-testid="media-viewer"]')
  const hold = document.querySelectorAll('[data-testid="viewer-stream-preparing"]')
  const videos = [...document.querySelectorAll('[data-testid="media-viewer"] video')]
    .filter((v) => {
      const r = v.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && !v.closest('[inert]')
    })
    .map((v) => ({
      src: (v.currentSrc || v.src || '').slice(-95),
      t: Number(v.currentTime.toFixed(2)),
      paused: v.paused,
      ready: v.readyState,
      net: v.networkState,
      error: v.error ? `${v.error.code}:${v.error.message}` : null,
      autoplay: v.autoplay,
    }))
  const active = document.querySelector('[data-testid="media-viewer"] [aria-current="true"]')
  return {
    viewer: Boolean(viewer),
    hold: hold.length,
    holdText: (hold[0]?.textContent || '').trim().slice(0, 60),
    videos,
    active: active ? active.getAttribute('data-testid') : null,
  }
})

let page
;(async () => {
  const r = await httpJson(`/api/media/series/${SERIES}`)
  const eps = (r.json && r.json.episodes) || []
  const ready = eps.find((e) => e.streamReady === true)
  const notReady = eps.find((e) => e.streamReady === false)
  console.log(`SERIES ${SERIES} episodes=${eps.length} ready=${ready ? ready.itemId : 'none'} notReady=${notReady ? notReady.itemId : 'none'}`)
  console.log('readiness:', eps.map((e) => `${e.itemId}:${e.streamReady === true ? 'R' : e.streamReady === false ? 'P' : '?'}`).join(' '))
  if (!ready || !notReady) { console.log('DIAG ABORT: need both ready and preparing episodes'); process.exit(2) }

  const browser = await cdp.launch()
  page = await browser.newPage()
  const netLog = []
  const consoleLog = []
  await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
  await page.conn.send('Runtime.enable', {}, { sessionId: page.sessionId })
  page.conn.on('Network.requestWillBeSent', (params) => {
    const u = params?.request?.url || ''
    if (/probe|\/stream|bake|prepare/i.test(u)) netLog.push(`${Date.now()} REQ ${u.slice(-120)}`)
  })
  page.conn.on('Runtime.consoleAPICalled', (params) => {
    const txt = (params?.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
    consoleLog.push(`${params?.type}: ${txt.slice(0, 200)}`)
  })
  page.conn.on('Runtime.exceptionThrown', (params) => {
    consoleLog.push(`EXCEPTION: ${JSON.stringify(params?.exceptionDetails?.text || '').slice(0, 200)}`)
  })

  try {
    if (FAKE_PROBE) {
      await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          window.__probeObs = [];
          const of = window.fetch;
          window.fetch = async function (...a) {
            const u = String((a[0] && (a[0].url || a[0])) || '');
            const r = await of.apply(this, a);
            if (u.includes('probe=1')) {
              try {
                const j = await r.clone().json();
                window.__probeObs.push({ t: Date.now(), u: u.slice(-70), ready: j.ready });
                j.ready = false; j.failed = false; j.exhausted = false;
                return new Response(JSON.stringify(j), {
                  status: r.status, headers: { 'content-type': 'application/json' },
                });
              } catch (e) { return r; }
            }
            return r;
          };
        })();`,
      }, { sessionId: page.sessionId })
    }
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(900)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    await waitFor(page, '[data-testid="episode-play-state"]', 30000)

    const nrIdx = eps.findIndex((e) => e.itemId === notReady.itemId)
    const clicked = await page.evaluate((idx) => {
      const b = [...document.querySelectorAll('[data-testid="episode-row-play"]')][idx]
      if (!b) return false
      b.scrollIntoView({ block: 'center' })
      b.click()
      return true
    }, nrIdx)
    console.log(`STEP1 clicked preparing episode idx=${nrIdx} ok=${clicked}`)
    await waitFor(page, '[data-testid="media-viewer"]', 20000)
    await delay(1500)
    console.log('STEP1 state:', JSON.stringify(await snap()))
    await page.screenshot(path.join(SHOTS, '01-preparing.png'))

    const sel = `[data-testid="episode-list-item-${ready.itemId}"]`
    const found = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    console.log(`STEP2 clicked ready episode ${ready.itemId} ok=${found}`)

    const started = Date.now()
    let last = null
    while (Date.now() - started < SAMPLE_MS) {
      const s = await snap()
      const line = `${((Date.now() - started) / 1000).toFixed(1)}s hold=${s.hold} videos=${s.videos.length} ${s.videos.map((v) => `t=${v.t} ready=${v.ready} paused=${v.paused} src=${v.src.slice(-45)}`).join(' | ')}`
      if (line !== last) { console.log(line); last = line }
      await delay(500)
    }
    await page.screenshot(path.join(SHOTS, '02-after-switch.png'))
    console.log('--- network (probe/stream/bake) ---')
    console.log(netLog.slice(-40).join('\n') || '(none)')
    console.log('--- console ---')
    console.log(consoleLog.slice(-30).join('\n') || '(none)')
    console.log('--- page consoleErrors ---')
    console.log((await page.consoleErrors()).slice(-10).join('\n') || '(none)')
    if (FAKE_PROBE) {
      const obs = await page.evaluate(() => window.__probeObs || [])
      console.log('--- probe observations (real engine answers) ---')
      console.log(obs.slice(-12).map((o) => `${o.u} ready=${o.ready}`).join('\n') || '(none)')
    }
    console.log('FINAL:', JSON.stringify(await snap()))
  } finally {
    await browser.close()
  }
})().catch((e) => { console.error('DIAG ERROR', e); process.exit(1) })
