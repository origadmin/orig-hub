/**
 * BUG-564 / M-P0 验收：一次快照 → 两侧行 + 列表零轮询 + scope 缺省。
 *
 * 用 CDP Network 域抓真实 wire 请求（不靠页面内 hook，导航不会冲掉），
 * 用原生 http 读 SSE 首帧验证 activity 差分载荷形状。
 *
 * 判定：
 *  - 稳态 12s 窗口内 /api/downloads 与 /api/tg/cache/tasks 增量请求 = 0；
 *  - 所有 /api/downloads wire URL 不含 scope=；
 *  - 下载页引擎行 + TG 入库行同拍渲染（两类都来自同一份快照）；
 *  - SSE activity 首帧是 {rev, rows, ...} JSON（不是空对象脏信号）。
 */
const path = require('path')
const http = require('http')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const DAEMON = 19786
const URL = 'http://127.0.0.1:5180/'
const WINDOW_MS = 12000

function sseFirstActivity(timeoutMs = 6000) {
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      try { req.destroy() } catch (e) {}
      resolve(v)
    }
    const req = http.get(`http://127.0.0.1:${DAEMON}/api/events`, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        buf += chunk
        // 只处理**完整帧**：split 的最后一个元素可能是未收完的尾巴（\n\n 还没到），
        // 把它当帧解析必然 JSON.parse 失败。
        const frames = buf.split('\n\n')
        const complete = buf.endsWith('\n\n') ? frames : frames.slice(0, -1)
        if (!buf.endsWith('\n\n')) buf = frames[frames.length - 1]
        else buf = ''
        for (const f of complete) {
          const lines = f.split('\n')
          const ev = (lines.find((l) => l.startsWith('event:')) || '').slice(6).trim()
          // SSE 规范：一个事件的数据可拆成多行 `data:`，须按 '\n' 合并
          // （daemon 对大载荷 hello 帧就是这么发的，实测 85KB）。
          const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
          if (ev === 'activity' && data) {
            try { done({ payload: JSON.parse(data), raw: data }) } catch (e) { done({ parseError: String(e), raw: data }) }
          }
        }
      })
      res.on('end', () => done({ error: 'stream ended' }))
      res.on('error', () => done({ error: 'stream error' }))
    })
    req.on('error', () => done({ error: 'connect error' }))
    setTimeout(() => done({ error: 'timeout', raw: '' }), timeoutMs)
  })
}

async function main() {
  const results = []
  const ok = (name, cond, detail) => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + detail : ''}`)

  // 1) SSE 首帧：差分载荷形状（引擎重建后才可能是新形状）
  const first = await sseFirstActivity()
  const payload = first.payload
  ok(
    'SSE activity 首帧为差分载荷（rev + rows）',
    !!payload && typeof payload.rev === 'number' && Array.isArray(payload.rows),
    `raw=${(first.raw || first.error || '').slice(0, 120)}`,
  )

  const browser = await cdp.launch({ headless: true })
  const page = await browser.newPage()

  // 2) Network 域抓真实 wire
  await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
  const reqs = []
  page.conn.on('Network.requestWillBeSent', (p) => {
    try { reqs.push({ url: p.request.url, ts: Date.now() }) } catch (e) {}
  })

  await page.goto(URL, { waitForRoot: true, settleMs: 5000 })
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="nav-download"]')
    if (el) el.click()
  })
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="ingest-group-row"], [data-testid="dl-empty"]'),
    15000,
  )
  // 页面稳定后开始计数窗口
  const t0 = Date.now()
  const mark = reqs.length
  const rows = await page.evaluate(() => ({
    ingest: document.querySelectorAll('[data-testid="ingest-group-row"]').length,
    engine: document.querySelectorAll('[data-testid="download-item"], [data-testid="download-row"]').length,
  }))
  ok('两侧行同拍渲染（引擎 + TG）', rows.ingest > 0 && rows.engine > 0, `engine=${rows.engine} ingest=${rows.ingest}`)
  await page.screenshot(path.resolve(__dirname, '../verify_shots/BUG-564-single-snapshot.png'))

  await new Promise((r) => setTimeout(r, WINDOW_MS))
  const steady = reqs.slice(mark)
  const dl = steady.filter((r) => /\/api\/downloads(\?|$)/.test(r.url) && r.ts >= t0)
  const tg = steady.filter((r) => /\/api\/tg\/cache\/tasks/.test(r.url) || /\/api\/cache\/tasks/.test(r.url))
  ok('稳态窗口内 /api/downloads 增量请求 = 0', dl.length === 0, `count=${dl.length} urls=${dl.map((r) => r.url.slice(0, 90)).join(' ; ')}`)
  ok('稳态窗口内 cache/tasks 增量请求 = 0', tg.length === 0, `count=${tg.length}`)
  const allDl = reqs.filter((r) => /\/api\/downloads(\?|$)/.test(r.url))
  const scoped = allDl.filter((r) => r.url.includes('scope='))
  ok('wire 上 /api/downloads 不带 scope=', scoped.length === 0, `scoped=${scoped.length}/${allDl.length}`)

  console.log(results.join('\n'))
  const fails = results.filter((r) => r.startsWith('FAIL')).length
  console.log(`\n合计 ${results.length} 项，PASS ${results.length - fails}，FAIL ${fails}`)
  console.log(`wire 明细: downloads=${allDl.length} cacheTasks=${reqs.filter((r) => /cache\/tasks/.test(r.url)).length}`)
  await browser.close()
  process.exit(fails > 0 ? 1 : 0)
}

main().catch((e) => { console.error('PROBE ERROR', e); process.exit(2) })
