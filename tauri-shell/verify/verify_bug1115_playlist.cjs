#!/usr/bin/env node
'use strict'
/**
 * BUG-1115 真栈验收：在线流「播放」必须打开整部剧集列表，而不是固定第 1 集。
 * 无 stub：点击真 UI、读真 prepare 响应、断言播放器右栏列表与 detail.episodes 一致，并真实切换到第 2 集解码。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.resolve(ROOT, '..', '..', 'orig-hub-stream-ingest')
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(ROOT, '..', 'verify_shots', 'bug1115')
/* VideoPlayer 有 A/B 双槽；非活动槽带 next-episode-preload，必须排除，
   否则读到的只是「下一集预载」，会把第 2 集误判成第 3 集。 */
const MAIN_VIDEO_SELECTOR = '[data-testid="media-viewer"] video:not([data-testid="next-episode-preload"])'
fs.mkdirSync(OUT, { recursive: true })
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function detailOf(id) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: 19786, path: `/api/plugin/stream-ingest/detail?id=${encodeURIComponent(id)}`, timeout: 30000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('detail timeout')))
  })
}

function staticChecks() {
  const s = read(path.join(PLUGIN, 'server.js'))
  check('S1 prepare 从 detail.episodes 取集数真源', /const detail = await site\.detail\(cfg, body\.id\)/.test(s) && /const episodes = detail\.episodes\.length/.test(s))
  check('S2 viewer.items 由 episodes 映射', /items: episodes\.map\(\(e\) => \(\{/.test(s))
  check('S3 后续集走按需准备', /p === '\/play' && method === 'GET'/.test(s) && /ensurePrepared\(cfg, id, ep\)/.test(s))
  check('S4 同集并发准备去重', /const preparing = new Map\(\)/.test(s) && /preparing\.get\(key\)/.test(s))
  check('S5 viewer.index 按选中 ep 定位', /findIndex\(\(e\) => e\.ep === ep\)/.test(s))
  const self = read(__filename)
  check('S6 真解码判据排除预载槽', /MAIN_VIDEO_SELECTOR = '\[data-testid="media-viewer"\] video:not\(\[data-testid="next-episode-preload"\]\)'/.test(self))
  return s
}

if (process.argv.includes('--teeth')) {
  const s = staticChecks()
  const oldSingle = s.replace(/items: episodes\.map\(\(e\) => \(\{/, 'items: [{')
  const oldLazy = s.replace(/p === '\/play' && method === 'GET'/, "p === '/no-play' && method === 'GET'")
  const oldIndex = s.replace(/findIndex\(\(e\) => e\.ep === ep\)/, '0')
  const self = read(__filename)
  const oldSelector = self.replace(/video:not\(\[data-testid="next-episode-preload"\]\)/, 'video')
  check('T1 装回单集 viewer 必判红', !/items: episodes\.map\(\(e\) => \(\{/.test(oldSingle))
  check('T2 去掉按需播放必判红', !/p === '\/play' && method === 'GET'/.test(oldLazy))
  check('T3 固定 index=0 必判红', !/findIndex\(\(e\) => e\.ep === ep\)/.test(oldIndex))
  check('T4 读回预载槽的假判据必判红', !/MAIN_VIDEO_SELECTOR = '\[data-testid="media-viewer"\] video:not\(\[data-testid="next-episode-preload"\]\)'/.test(oldSelector))
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

;(async () => {
  staticChecks()
  const browser = await cdp.launch({ headless: false })
  const evidence = { startedAt: new Date().toISOString() }
  let page
  try {
    page = await browser.newPage()
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const reqById = new Map()
    const previewResponses = []
    page.conn.on('Network.requestWillBeSent', (p) => {
      const r = p.request || {}
      if (!r.url || !r.url.includes('/api/plugin/stream-ingest/prepare')) return
      reqById.set(p.requestId, { requestId: p.requestId, url: r.url, method: r.method, postData: r.postData || null, status: 0 })
    })
    page.conn.on('Network.responseReceived', (p) => {
      const response = p.response || {}
      const rec = reqById.get(p.requestId)
      if (rec) rec.status = response.status || 0
      const url = response.url || ''
      if (/\/preview\//.test(url) && /ep[-=]2/.test(url)) {
        previewResponses.push({ url, status: response.status || 0 })
      }
    })

    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-row"]').length > 0, {
      timeout: 20000, intervalMs: 200,
    })

    // 选一条真实多集剧；不能拿单集剧冒充「列表」。
    const picked = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="plugin-row"]')]
      for (let i = 0; i < rows.length; i += 1) {
        const count = Number((rows[i].querySelector('[data-testid="plugin-cell-episodeCount"]')?.textContent || '').trim())
        if (count > 1) {
          return { index: i, id: (rows[i].querySelector('[data-testid="plugin-cell-id"]')?.textContent || '').trim(), count }
        }
      }
      return null
    })
    check('R0 找到真实多集剧', !!picked && picked.count > 1, JSON.stringify(picked))
    if (!picked) throw new Error('no multi-episode fixture in real plugin list')
    evidence.picked = picked

    await page.evaluate((idx) => {
      const row = document.querySelectorAll('[data-testid="plugin-row"]')[idx]
      row.querySelector('[data-testid="plugin-action-prepare"]').click()
    }, picked.index)

    let prepareResp = null
    const prepareDeadline = Date.now() + 120000
    while (Date.now() < prepareDeadline) {
      prepareResp = [...reqById.values()].find((r) => r.method === 'POST' && r.status >= 200 && r.status < 300) || null
      if (prepareResp) break
      await new Promise((r) => setTimeout(r, 200))
    }
    check('R-prepare 真请求返回 2xx', !!prepareResp, prepareResp ? `${prepareResp.status} ${prepareResp.url}` : 'no 2xx prepare response')
    if (!prepareResp) throw new Error('prepare response not observed')
    const body = await page.conn.send('Network.getResponseBody', { requestId: prepareResp.requestId }, { sessionId: page.sessionId })
    const prepareBody = JSON.parse(body.body || '{}')
    evidence.prepare = prepareBody
    const detail = await detailOf(picked.id)
    evidence.detail = detail
    const eps = detail.episodes || []
    check('R1 prepare 返回整部列表', Array.isArray(prepareBody.viewer?.items) && prepareBody.viewer.items.length === eps.length && eps.length > 1,
      JSON.stringify({ items: prepareBody.viewer?.items?.length, episodes: eps.length }))
    check('R2 列表按 detail 顺序与集号生成', prepareBody.viewer.items.map((x) => x.episodeNo).join(',') === eps.map((e) => e.ep).join(','),
      JSON.stringify(prepareBody.viewer.items.map((x) => x.episodeNo)))
    check('R3 每项都有可播入口', prepareBody.viewer.items.every((x) => /\/play/.test(String(x.src || ''))))
    check('R4 播放器右栏显示完整列表', await page.waitForFunction((n) => {
      const box = document.querySelector('[data-testid="viewer-sequence"]')
      return !!box && box.querySelectorAll('[data-testid="viewer-sequence-item"]').length === n
    }, { timeout: 30000, intervalMs: 200, args: [eps.length] }).then(() => true, () => false), `${eps.length} 集`)

    await page.waitForFunction((selector) => {
      const v = document.querySelector(selector)
      return !!v && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 120000, intervalMs: 250, args: [MAIN_VIDEO_SELECTOR] })
    check('R5 第 1 集真解码', true)
    await page.screenshot(path.join(OUT, '01-playlist-open.png'))

    // 点列表第 2 项：必须按需准备并切到该集真解码，不能只是列表好看。
    await page.evaluate(() => {
      const btns = document.querySelectorAll('[data-testid="viewer-sequence-item"]')
      if (btns[1]) btns[1].click()
    })
    // /play 会 302 到真实 /preview/...ep-2.mp4，currentSrc 不再是 /play?ep=2。
    // 主播放槽必须排除 next-episode-preload，否则读到的是第 3 集预载。
    await page.waitForFunction((selector) => {
      const btns = document.querySelectorAll('[data-testid="viewer-sequence-item"]')
      const selected = btns[1] && btns[1].getAttribute('aria-current') === 'true'
      const v = document.querySelector(selector)
      const src = v ? (v.currentSrc || v.src || '') : ''
      return !!selected && !!v && /ep[-=]2/.test(src) && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 600000, intervalMs: 500, args: [MAIN_VIDEO_SELECTOR] })
    check('R6 第 2 集主播放槽真解码', true)
    evidence.previewEp2 = previewResponses
    check('R6b 第 2 集按需字节 206', previewResponses.some((x) => x.status === 206), JSON.stringify(previewResponses))
    const falseNoBytes = await page.evaluate(() => (document.body.innerText || '').includes('没有可缓冲的字节'))
    check('R7 不误报无字节错误', !falseNoBytes)
    await page.screenshot(path.join(OUT, '02-playlist-ep2-decoded.png'))

    const consoleErrors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !x.includes('/favicon.ico'))
    evidence.consoleErrors = consoleErrors
    check('R8 无页面脚本错误', consoleErrors.length === 0, JSON.stringify(consoleErrors))
  } finally {
    await browser.close().catch(() => {})
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1115_playlist - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug1115_playlist: crashed', e && e.stack ? e.stack : e)
  process.exit(1)
})
