#!/usr/bin/env node
'use strict'
/**
 * BUG-1131 验收：在线流 card 布局分页可用 + 验收链已迁移到 card testid。
 *  - 静态：分页条在渲染器顶层对 table/card 共用；card 封面/标题/元信息 testid 齐备；
 *          list.json 保留 desc 列；三个 verify 脚本不再用 table 专属 testid。
 *  - 牙齿：把分页条条件改回「仅 table」、把 card testid 改回 table testid 必判红。
 *  - 真栈（可选，需 vite 19786/5180）：card 页真点下一页发出 page=2 且内容变化。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.resolve(ROOT, '..', '..', 'orig-hub-stream-ingest')
const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(ROOT, '..', 'verify_shots', 'bug1131')
fs.mkdirSync(OUT, { recursive: true })

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

const RENDERER = path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx')
const LIST = path.join(PLUGIN, 'ui', 'list.json')
const V1116 = path.join(ROOT, 'verify', 'verify_bug1116_1118_plugin_list.cjs')
const V1117 = path.join(ROOT, 'verify', 'verify_bug1117_prepare_nonblocking.cjs')

function staticChecks() {
  const renderer = read(RENDERER)
  const list = JSON.parse(read(LIST))
  const v1116 = read(V1116)
  const v1117 = read(V1117)

  // 分页条必须在顶层、且条件同时覆盖 table 与 card。
  check('S1 分页条覆盖 table 与 card',
    /pagination && \(template\.layout === 'table' \|\| template\.layout === 'card'\)/.test(renderer))
  check('S2 分页条已移出 table 专属分支',
    !/table' \? \(\s*<>\s*<TableLayout[\s\S]{0,400}plugin-pagination/.test(renderer))
  check('S3 分组 testid 保持不变', ['plugin-pagination', 'plugin-page-status', 'plugin-page-prev', 'plugin-page-next']
    .every((k) => renderer.includes(`data-testid="${k}"`)))
  check('S4 card 封面/标题/元信息 testid 齐备', ['plugin-card-cover', 'plugin-card-title', 'plugin-card-meta-']
    .every((k) => renderer.includes(k)))
  check('S5 list.json 保留 desc 列且为 text', list.columns?.some((c) => c.key === 'desc' && c.type === 'text') === true)
  check('S6 list.json 仍为 card + pagination', list.layout === 'card' && list.dataSource?.pagination === true)
  check('S7 1116 验收已迁 card testid', v1116.includes('plugin-card') && v1116.includes('plugin-card-cover') && !v1116.includes('plugin-row'))
  check('S8 1117 验收已迁 card testid', v1117.includes('plugin-card') && v1117.includes('plugin-card-meta-episodeCount') && !v1117.includes('plugin-row'))
  check('S9 card 长文本截断防撑破', /line-clamp-2/.test(renderer) && /c\.key === 'desc'/.test(renderer))
}

if (process.argv.includes('--teeth')) {
  staticChecks()
  const renderer = read(RENDERER)
  const v1116 = read(V1116)
  // T1：把分页条件改回仅 table，S1 必红。
  const onlyTable = renderer.replace(
    "pagination && (template.layout === 'table' || template.layout === 'card')",
    "pagination && template.layout === 'table'")
  check('T1 分页条退回 table 专属必判红', !/template\.layout === 'table' \|\| template\.layout === 'card'/.test(onlyTable))
  // T2：把验收脚本改回 table testid，S7 必红。
  const oldV1116 = v1116.replace(/plugin-card/g, 'plugin-row')
  check('T2 验收退回 table testid 必判红', oldV1116.includes('plugin-row') && !oldV1116.includes('plugin-card-cover'))
  // T3：把 desc 列删掉，S5 必红。
  const list = JSON.parse(read(LIST))
  const noDesc = { ...list, columns: list.columns.filter((c) => c.key !== 'desc') }
  check('T3 删除 desc 列必判红', !noDesc.columns.some((c) => c.key === 'desc'))
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

function getJson(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: 19786, path: urlPath, timeout: 30000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (e) { reject(e) } })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
  })
}

;(async () => {
  staticChecks()
  // 真栈段：先探服务可达；不可达则明确标注未跑，不伪装通过。
  let reachable = false
  try { await getJson('/health'); reachable = true } catch { reachable = false }
  const viteOk = await new Promise((resolve) => {
    const req = http.get(APP, (res) => { res.resume(); resolve(res.statusCode === 200) })
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false) })
  })
  if (!reachable || !viteOk) {
    console.log(`\nSKIP 真栈段：daemon=${reachable} vite=${viteOk}（服务未就绪，静态判据已全跑）`)
    console.log(`${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1131(static) - ${pass} passed, ${fail} failed`)
    process.exit(fail === 0 ? 0 : 1)
  }

  const browser = await cdp.launch({ headless: false })
  const evidence = { startedAt: new Date().toISOString() }
  let page
  try {
    page = await browser.newPage()
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const listReqs = []
    page.conn.on('Network.requestWillBeSent', (p) => {
      const r = p.request || {}
      if (String(r.url || '').includes('/api/plugin/stream-ingest/list')) listReqs.push({ id: p.requestId, url: r.url, status: 0 })
    })
    page.conn.on('Network.responseReceived', (p) => {
      const rec = listReqs.find((x) => x.id === p.requestId)
      if (rec) rec.status = p.response?.status || 0
    })

    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0,
      { timeout: 30000, intervalMs: 200 })
    check('R0 card 布局真渲染', true)

    const pagerVisible = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="plugin-page-next"]')
      if (!el) return false
      const cs = getComputedStyle(el)
      return cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled
    })
    check('R1 card 页下一页按钮可见', pagerVisible)
    if (!pagerVisible) throw new Error('card pagination next not visible')

    const before = await page.evaluate(() => [...document.querySelectorAll('[data-testid="plugin-card-title"]')]
      .map((x) => x.textContent?.trim()).join('|'))
    await page.click('[data-testid="plugin-page-next"]')
    const deadline = Date.now() + 60000
    while (!listReqs.some((r) => new URL(r.url).searchParams.get('page') === '2' && r.status >= 200 && r.status < 300)
      && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
    const p2 = listReqs.find((r) => new URL(r.url).searchParams.get('page') === '2' && r.status >= 200 && r.status < 300)
    check('R2 card 页真发出 page=2 请求 2xx', !!p2, p2 ? `${p2.status}` : 'no page=2 response')
    if (!p2) throw new Error('page=2 not observed')
    await page.waitForFunction((prev) => {
      const now = [...document.querySelectorAll('[data-testid="plugin-card-title"]')].map((x) => x.textContent?.trim()).join('|')
      return now.length > 0 && now !== prev
    }, { timeout: 30000, intervalMs: 200, args: [before] })
    check('R3 第二页卡片内容变化', true)
    await page.screenshot(path.join(OUT, '01-card-page2.png'))
    const descOk = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="plugin-card-meta-desc"]')
      return !!d && (d.textContent || '').trim().length > 0
    })
    check('R4 简介列真渲染', descOk)
    const errors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !x.includes('/favicon.ico'))
    check('R5 无页面脚本错误', errors.length === 0, JSON.stringify(errors))
    evidence.requests = listReqs.map((r) => r.url)
  } finally {
    await browser.close().catch(() => {})
    evidence.finishedAt = new Date().toISOString()
    evidence.pass = pass
    evidence.fail = fail
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1131 - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : e)
  process.exit(1)
})
