#!/usr/bin/env node
'use strict'
/**
 * BUG-1106/1107 真栈验收（无 stub）。
 * 判据从 UI 点击开始：请求必须发出、行级忙态必须只落在被点行、结果必须可见、
 * 播放器必须真解码、入库必须返回落库结果。静态反向变异证明旧实现必判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(ROOT, '..', 'verify_shots', 'bug1106_1107_real')
fs.mkdirSync(OUT, { recursive: true })
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function staticChecks() {
  const s = read(path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx'))
  check('S1 忙态按行+动作记账', /const \[busyKeys, setBusyKeys\] = useState<Set<string>>\(new Set\(\)\)/.test(s))
  check('S2 表格键含行 id', /const key = `\$\{String\(row\.id \?\? i\)\}:\$\{a\.id\}`/.test(s))
  check('S3 点击后先给已提交反馈', /setActionResult\(`已提交：\$\{label\}`\)/.test(s))
  check('S4 preview intent 仍打开唯一播放器', /a\.intent === 'preview'/.test(s) && /onOpenViewer\(viewer as/.test(s))
  check('S5 notify 结果仍有可见出口', /data-testid="plugin-action-result"/.test(s))
  check('S6 不再有全局 busyAction', !/busyAction/.test(s))
  return s
}

if (process.argv.includes('--teeth')) {
  const s = staticChecks()
  const oldBusy = s.replace(/const \[busyKeys, setBusyKeys\] = useState<Set<string>>\(new Set\(\)\)/, 'const [busyKeys, setBusyKeys] = useState<string | null>(null)')
  const oldKey = s.replace(/const key = `\$\{String\(row\.id \?\? i\)\}:\$\{a\.id\}`/, 'const key = a.id')
  const oldFeedback = s.replace(/setActionResult\(`已提交：\$\{label\}`\)/, 'setActionResult(null)')
  check('T1 旧全局忙态必判红', !/useState<Set<string>>\(new Set\(\)\)/.test(oldBusy))
  check('T2 旧行键缺失必判红', !/const key = `\$\{String\(row\.id \?\? i\)\}:\$\{a\.id\}`/.test(oldKey))
  check('T3 旧无提交反馈必判红', !/setActionResult\(`已提交：\$\{label\}`\)/.test(oldFeedback))
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

async function rowStates(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="plugin-row"]')].slice(0, 2)
    const action = (row, id) => {
      const e = row && row.querySelector(`[data-testid="plugin-action-${id}"]`)
      return e ? { disabled: !!e.disabled, ariaBusy: e.getAttribute('aria-busy'), text: (e.textContent || '').trim() } : null
    }
    return rows.map((row) => ({ prepare: action(row, 'prepare'), ingest: action(row, 'ingest') }))
  })
}

async function resultText(page) {
  return page.evaluate(() => {
    const e = document.querySelector('[data-testid="plugin-action-result"]')
    return e && getComputedStyle(e).display !== 'none' ? (e.textContent || '').trim() : null
  })
}

;(async () => {
  staticChecks()
  const browser = await cdp.launch({ headless: false })
  const evidence = { startedAt: new Date().toISOString(), requests: [], responses: [] }
  let page
  try {
    page = await browser.newPage()
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__fetchCalls=[];const nativeFetch=window.fetch.bind(window);window.fetch=async function(...args){const u=typeof args[0]==='string'?args[0]:((args[0]&&args[0].url)||'');if(u.includes('/api/plugin/stream-ingest/prepare')||u.includes('/api/plugin/stream-ingest/ingest'))window.__fetchCalls.push({url:u,method:(args[1]&&args[1].method)||'GET',body:(args[1]&&args[1].body)||null,stack:new Error().stack});return nativeFetch(...args)}`,
    }, { sessionId: page.sessionId })
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const reqById = new Map()
    page.conn.on('Network.requestWillBeSent', (p) => {
      const r = p.request || {}
      if (!/\/api\/plugin\/stream-ingest\/(prepare|ingest)/.test(r.url || '')) return
      const rec = { requestId: p.requestId, url: r.url, method: r.method, postData: r.postData || null, time: p.timestamp }
      reqById.set(p.requestId, rec)
      evidence.requests.push(rec)
    })
    page.conn.on('Network.responseReceived', (p) => {
      const rec = reqById.get(p.requestId)
      if (!rec || rec.method !== 'POST') return
      const summary = { requestId: p.requestId, url: rec.url, method: rec.method, status: (p.response || {}).status }
      evidence.responses.push(summary)
    })

    const waitResponse = (fragment) => page.conn.waitFor('Network.responseReceived', (p) => {
      const rec = reqById.get(p.requestId)
      const status = (p.response || {}).status || 0
      return !!rec && rec.method === 'POST' && rec.url.includes(fragment) && status >= 200 && status < 300
    }, 600000)
    const bodyOf = async (requestId) => {
      try {
        const r = await page.conn.send('Network.getResponseBody', { requestId }, { sessionId: page.sessionId })
        return JSON.parse(r.body || '{}')
      } catch (e) {
        return { parseError: String(e && e.message ? e.message : e) }
      }
    }

    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-row"]').length > 0, {
      timeout: 20000, intervalMs: 200,
    })
    check('R0 真栈插件列表可见', true)

    const prepared = waitResponse('/prepare')
    await page.click('[data-testid="plugin-action-prepare"]')
    await delay(500)
    const afterPrepareClick = await rowStates(page)
    const preparePosts = evidence.requests.filter((r) => r.url.includes('/prepare') && r.method === 'POST')
    check('R1 点击播放只发一次 prepare', preparePosts.length === 1, JSON.stringify(preparePosts.map((r) => r.postData)))
    check('R2 只有被点行播放忙', afterPrepareClick[0]?.prepare?.disabled === true && afterPrepareClick[1]?.prepare?.disabled === false,
      JSON.stringify(afterPrepareClick))
    check('R3 同播放不锁入库（两态不互斥）', afterPrepareClick[0]?.ingest?.disabled === false)
    // 命中缓存时 prepare 可能秒回并直接覆盖「已提交」，两种都证明点击有可见出口。
    const immediate = await resultText(page) || ''
    check('R4 点击即给出可见反馈', immediate.includes('已提交') || immediate.includes('已准备'), immediate)

    const prepareResp = await prepared
    const prepareBody = await bodyOf(prepareResp.requestId)
    evidence.prepare = prepareBody
    check('R5 prepare 真栈返回 200 与 viewer', prepareResp.response.status === 200 && Array.isArray(prepareBody.viewer?.items) && prepareBody.viewer.items.length > 0,
      JSON.stringify({ status: prepareResp.response.status, message: prepareBody.message, items: prepareBody.viewer?.items?.length }))
    check('R6 prepare 返回可播播放地址', /\/play|\/preview/.test(String(prepareBody.viewer?.items?.[0]?.src || '')))

    await page.waitForFunction(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video')
      return !!v && v.readyState >= 2 && v.videoWidth > 0
    }, { timeout: 90000, intervalMs: 250 })
    check('R7 播放器真解码在线流', true)
    await page.screenshot(path.join(OUT, '04-real-prepare-decoded.png'))
    await page.evaluate(() => window.__origStore.getState().closeViewer())
    // prepare 的最终 list 刷新可能晚于 viewer 打开；等它彻底收尾再点入库，
    // 否则测到的是两个动作在途叠加，不是「切换态互斥」的真实语义。
    await page.waitForFunction(() => {
      const b = document.querySelector('[data-testid="plugin-action-prepare"]')
      return !!b && b.getAttribute('aria-busy') !== 'true'
    }, { timeout: 30000, intervalMs: 200 })
    await delay(400)

    const ingested = waitResponse('/ingest')
    await page.click('[data-testid="plugin-action-ingest"]')
    await delay(500)
    const afterIngestClick = await rowStates(page)
    const ingestPosts = evidence.requests.filter((r) => r.url.includes('/ingest') && r.method === 'POST')
    check('R8 点击入库只发一次 ingest', ingestPosts.length === 1, JSON.stringify(ingestPosts.map((r) => r.postData)))
    check('R9 只有被点行入库忙', afterIngestClick[0]?.ingest?.disabled === true && afterIngestClick[1]?.ingest?.disabled === false,
      JSON.stringify(afterIngestClick))
    check('R10 同入库不锁播放（两态不互斥）', afterIngestClick[0]?.prepare?.disabled === false)

    const ingestResp = await ingested
    const ingestBody = await bodyOf(ingestResp.requestId)
    evidence.ingest = ingestBody
    check('R11 ingest 真栈返回 200 与入库结果', ingestResp.response.status === 200 && String(ingestBody.message || '').includes('已入库'),
      JSON.stringify({ status: ingestResp.response.status, message: ingestBody.message, ohcId: ingestBody.ohcId }))
    await page.waitForFunction(() => {
      const e = document.querySelector('[data-testid="plugin-action-result"]')
      return !!e && getComputedStyle(e).display !== 'none' && (e.textContent || '').includes('已入库')
    }, { timeout: 8000, intervalMs: 200 })
    check('R12 入库结果在界面可见', true)
    await page.screenshot(path.join(OUT, '05-real-ingest-result.png'))

    const consoleErrors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !x.includes('/favicon.ico'))
    evidence.consoleErrors = consoleErrors
    check('R13 无页面脚本错误', consoleErrors.length === 0, JSON.stringify(consoleErrors))
  } finally {
    try {
      evidence.fetchCalls = await page.evaluate(() => window.__fetchCalls || [])
    } catch { /* 页面已关，保留网络层证据 */ }
    await browser.close().catch(() => {})
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1106_1107_real_stack - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug1106_1107_real_stack: crashed', e && e.stack ? e.stack : e)
  process.exit(1)
})
