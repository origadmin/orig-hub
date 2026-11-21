#!/usr/bin/env node
'use strict'
/**
 * BUG-1117 真栈验收：点击「播放」必须先打开播放页，不能把首集下载/解流堵在点击线程里。
 * 判据：真 UI 点击 → prepare 响应耗时 < 8s、播放列表 < 10s 出现；随后 /play 真解码仍成立。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.resolve(ROOT, '..', '..', 'orig-hub-stream-ingest')
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(ROOT, '..', 'verify_shots', 'bug1117')
const MAIN_VIDEO_SELECTOR = '[data-testid="media-viewer"] video:not([data-testid="next-episode-preload"])'
const PREPARE_BUDGET_MS = 8000
const VIEWER_BUDGET_MS = 10000
fs.mkdirSync(OUT, { recursive: true })

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function staticChecks() {
  const server = read(path.join(PLUGIN, 'server.js'))
  const block = server.split("if (p === '/prepare'")[1]?.split("if (p === '/ingest'")[0] || ''
  check('S1 prepare 只读详情不等待字节', /const detail = await site\.detail\(cfg, body\.id\)/.test(block) && !/ensurePrepared/.test(block))
  check('S2 首集字节由 /play 按需准备', /p === '\/play' && method === 'GET'/.test(server) && /ensurePrepared\(cfg, id, ep\)/.test(server))
  check('S3 viewer 不依赖已准备文件', !/localPath:.*r\.file/.test(server))
  check('S4 预算判据已固化', /PREPARE_BUDGET_MS = 8000/.test(read(__filename)))
}

if (process.argv.includes('--teeth')) {
  staticChecks()
  const old = 'const r = await ensurePrepared(cfg, body.id, ep)'
  check('T1 装回阻塞式 prepare 必判红', /ensurePrepared/.test(old))
  check('T2 装回 localPath 依赖必判红', /localPath:.*r\.file/.test('localPath: r.file'))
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
    const prepare = { requestAt: 0, responseAt: 0, status: 0, url: '' }
    page.conn.on('Network.requestWillBeSent', (p) => {
      const r = p.request || {}
      if (r.url && r.url.includes('/api/plugin/stream-ingest/prepare')) {
        // CDP 事件投递顺序不保证；墙钟以 clickedAt 为唯一基线，事件 timestamp 仅留证据。
        if (!prepare.requestAt) prepare.requestAt = Date.now()
        prepare.cdpRequestTs = Number(p.timestamp || 0)
        prepare.url = r.url
      }
    })
    page.conn.on('Network.responseReceived', (p) => {
      if ((p.response?.url || '').includes('/api/plugin/stream-ingest/prepare')) {
        if (!prepare.responseAt) prepare.responseAt = Date.now()
        prepare.cdpResponseTs = Number(p.timestamp || 0)
        prepare.status = p.response.status || 0
      }
    })

    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0, {
      timeout: 30000, intervalMs: 200,
    })
    const picked = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="plugin-card"]')]
      for (let i = 0; i < cards.length; i += 1) {
        const raw = (cards[i].querySelector('[data-testid="plugin-card-meta-episodeCount"]')?.textContent || '')
        const count = Number(raw.replace(/[^\d]/g, '').trim())
        if (count > 1) return { index: i, count }
      }
      return null
    })
    check('R0 找到真实多集剧', !!picked, JSON.stringify(picked))
    if (!picked) throw new Error('no multi-episode fixture')
    evidence.picked = picked

    const clickedAt = Date.now()
    await page.evaluate((idx) => {
      const card = document.querySelectorAll('[data-testid="plugin-card"]')[idx]
      card.querySelector('[data-testid="plugin-action-prepare"]').click()
    }, picked.index)

    const deadline = Date.now() + 60000
    while (!prepare.responseAt && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    const clickToResponseMs = prepare.responseAt ? prepare.responseAt - clickedAt : -1
    evidence.prepare = { ...prepare, clickToResponseMs }
    check('R1 prepare 真请求 2xx', prepare.status >= 200 && prepare.status < 300, `${prepare.status} ${prepare.url}`)
    check('R2 prepare 响应不阻塞点击线程（<8s）', clickToResponseMs >= 0 && clickToResponseMs < PREPARE_BUDGET_MS, `${clickToResponseMs}ms`)

    const viewerOk = await page.waitForFunction(() => {
      const box = document.querySelector('[data-testid="viewer-sequence"]')
      return !!box && box.querySelectorAll('[data-testid="viewer-sequence-item"]').length > 1
    }, { timeout: VIEWER_BUDGET_MS, intervalMs: 100 }).then(() => true, () => false)
    evidence.viewerOpenMs = Date.now() - clickedAt
    check('R3 播放页在 10s 内打开', viewerOk, `${evidence.viewerOpenMs}ms`)
    await page.screenshot(path.join(OUT, '01-viewer-open-fast.png'))

    // 打开之后才允许慢慢准备字节；但最终必须真解码，不能用「秒开」换「永远黑屏」。
    await page.waitForFunction((selector) => {
      const v = document.querySelector(selector)
      return !!v && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 600000, intervalMs: 500, args: [MAIN_VIDEO_SELECTOR] })
    check('R4 首集最终真解码', true)
    const falseNoBytes = await page.evaluate(() => (document.body.innerText || '').includes('没有可缓冲的字节'))
    check('R5 不误报无字节', !falseNoBytes)
    await page.screenshot(path.join(OUT, '02-first-episode-decoded.png'))

    const errors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !x.includes('/favicon.ico'))
    evidence.consoleErrors = errors
    check('R6 无页面脚本错误', errors.length === 0, JSON.stringify(errors))
  } finally {
    await browser.close().catch(() => {})
    evidence.finishedAt = new Date().toISOString()
    evidence.pass = pass
    evidence.fail = fail
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1117 - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : e)
  process.exit(1)
})
