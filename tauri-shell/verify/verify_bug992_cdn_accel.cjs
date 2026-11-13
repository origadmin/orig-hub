'use strict'
/**
 * BUG-992 验收：下载弹窗 CDN 加速选择块 + `AddReq` 单任务覆盖字段。
 *
 * 零依赖 CDP（真实 Edge/Chrome + 真实 vite :5180 前端 + 真实运行 daemon）。
 *
 * 验收策略（不改动服务端、不污染用户数据）：
 *   1. 在页面文档加载前包裹 `window.fetch`：
 *        - GET  `/api/config/resolver` → 注入**代表性**加速源清单（确定性地驱动
 *          「加速源多选」分支，避免依赖运行 daemon 的构建版本/配置）。
 *        - POST `/api/downloads`      → 捕获请求体后**直接回 200 假响应**，
 *          前端据此走完提交流程，但**不真正落库**（无副作用）。
 *        - 其余请求 → 透传真实服务端。
 *   2. 断言结构（装回旧实现即失败，不恒绿）：
 *        - `add-dialog-cdn-accel` 常显（移除该块 → 断言失败）。
 *        - 三态档位 `add-dialog-cdn-mode-{global,on,off}` 均存在。
 *        - 跟随全局（默认）提交时 payload 不含 `accel` / `accel_sources`（不覆盖全局）。
 *        - 强制开启 → payload `accel === true`；强制关闭 → `accel === false`。
 *        - 勾选加速源 + 强制开启 → payload `accel_sources` 含所选 id（限定候选集）。
 *        - 强制关闭时加速源列表仍保留可读（不隐藏）。
 *   3. 对**真实** `/api/config/resolver` 做只读探测并留痕（informational，不阻塞）。
 *
 * 反向变异：删除 AddDownloadDialog 的 CDN 块（或不再传字段）时，`add-dialog-cdn-accel`
 * 与 payload 断言会直接抛错，杜绝恒绿。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug992')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG992_UI || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function assert(cond, msg) {
  if (!cond) throw new Error('BUG-992 assertion failed: ' + msg)
}
function info(msg) {
  console.log('  · ' + msg)
}

async function clickSel(page, sel, { timeout = 20000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const els = Array.from(document.querySelectorAll(s))
      const el = els.find((e) => e.offsetParent !== null) || els[0]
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

async function setInput(page, sel, value) {
  return page.evaluate(({ s, v }) => {
    const el = document.querySelector(s)
    if (!el) return false
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, { s: sel, v: value })
}

// 打开新建下载对话框，返回是否成功。
async function openDialog(page) {
  await waitFor(page, '[data-testid="nav-download"]', 30000)
  await clickSel(page, '[data-testid="nav-download"]')
  await waitFor(page, '[data-testid="context-new-download"]', 20000)
  await clickSel(page, '[data-testid="context-new-download"]')
  return (await waitFor(page, '[data-testid="add-dialog-cdn-accel"]', 20000)) > 0
}

// 读取并清空最近一次被拦截的 POST /api/downloads 请求体（已 JSON.parse）。
async function lastCapturedPost(page) {
  return page.evaluate(() => {
    const arr = window.__capturedPosts || []
    const raw = arr[arr.length - 1]
    if (!raw) return null
    try { return JSON.parse(raw) } catch { return { __parseError: raw } }
  })
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })

    // —— 只读探测真实 resolver 端点（注入前，走真实服务端；informational）——
    const realResolver = await page.evaluate(async () => {
      try {
        const r = await fetch('http://127.0.0.1:19786/api/config/resolver')
        const ok = r.ok
        const body = ok ? await r.json() : null
        return { ok, body }
      } catch (e) { return { ok: false, error: String(e) } }
    })
    info('real /api/config/resolver reachable=' + realResolver.ok +
      (realResolver.body ? ' sources=' + ((realResolver.body.sources) || []).length : ''))

    // 页面加载后注入 fetch 包裹（应用动态解析全局 fetch，加载后注入仍生效）：
    //   - GET  /api/config/resolver → 注入代表性加速源清单（确定性驱动多选分支）
    //   - POST /api/downloads      → 捕获请求体并回 200 假响应（无副作用、不落库）
    //   - 其余 → 透传真实服务端
    await page.evaluate(() => {
      const orig = window.fetch.bind(window)
      window.__capturedPosts = []
      const SAMPLE_RESOLVER = {
        enabled: true,
        probe_timeout_ms: 1500,
        mirror_prefixes: ['ghfast.top', 'ghproxy'],
        sources: [
          { id: 'ghfast.top', label: 'ghfast.top', prefix: 'https://ghfast.top', from: 'builtin', healthy: true, reason: null },
          { id: 'ghproxy', label: 'ghproxy', prefix: 'https://mirror.ghproxy.com', from: 'builtin', healthy: true, reason: null },
        ],
      }
      window.fetch = function (url, opts) {
        opts = opts || {}
        const method = (opts.method || 'GET').toUpperCase()
        const u = String(url)
        if (method === 'GET' && /\/api\/config\/resolver$/.test(u)) {
          return Promise.resolve(new Response(JSON.stringify(SAMPLE_RESOLVER), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }))
        }
        if (method === 'POST' && /\/api\/downloads$/.test(u)) {
          window.__capturedPosts.push(typeof opts.body === 'string' ? opts.body : null)
          return Promise.resolve(new Response(JSON.stringify({ id: 'captured' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }))
        }
        return orig(url, opts)
      }
    })

    // ① 弹窗打开后 CDN 块必须常显（反向变异：删除块即失败）。
    const opened = await openDialog(page)
    assert(opened, 'add-dialog-cdn-accel must render (block present)')
    info('add-dialog-cdn-accel present')

    // ② 三态档位齐全。
    const modes = await page.evaluate(() => {
      const ids = ['add-dialog-cdn-mode-global', 'add-dialog-cdn-mode-on', 'add-dialog-cdn-mode-off']
      const out = {}
      for (const id of ids) out[id] = document.querySelectorAll(`[data-testid="${id}"]`).length
      return out
    })
    assert(modes['add-dialog-cdn-mode-global'] === 1 && modes['add-dialog-cdn-mode-on'] === 1 && modes['add-dialog-cdn-mode-off'] === 1,
      'three-state accel control present: ' + JSON.stringify(modes))
    info('three-state control present')

    // ③ 加速源清单分支（注入的样例源）应渲染为多选。
    const srcCount = await waitFor(page, '[data-testid="add-dialog-cdn-source"]', 10000)
    assert(srcCount === 2, 'sample sources rendered as multi-select, got ' + srcCount)
    info('source multi-select rendered (' + srcCount + ')')
    await page.screenshot(path.join(SHOTS, '01-block-with-sources.png'))
    console.log('shot: 01-block-with-sources.png')

    // ④ 默认（跟随全局）：payload 不得含 accel / accel_sources。
    await setInput(page, 'input[placeholder="https://example.com/file.zip"]', 'https://github.com/o/r/releases/x.zip')
    await clickSel(page, '[data-testid="add-dialog-start"]')
    await delay(400)
    let body = await lastCapturedPost(page)
    assert(body && typeof body === 'object' && !('accel' in body) && !('accel_sources' in body),
      'follow-global must omit accel & accel_sources, got ' + JSON.stringify(body))
    info('follow-global payload omits override fields: ' + JSON.stringify(pick(body)))
    await page.evaluate(() => { window.__capturedPosts = [] })

    // ⑤ 强制开启：payload accel === true。
    assert(await openDialog(page), 'reopen dialog (force-on)')
    await setInput(page, 'input[placeholder="https://example.com/file.zip"]', 'https://github.com/o/r/releases/y.zip')
    await clickSel(page, '[data-testid="add-dialog-cdn-mode-on"]')
    await clickSel(page, '[data-testid="add-dialog-start"]')
    await delay(400)
    body = await lastCapturedPost(page)
    assert(body && body.accel === true, 'force-on must send accel=true, got ' + JSON.stringify(body))
    assert(!('accel_sources' in body), 'no source selected → accel_sources omitted, got ' + JSON.stringify(body))
    info('force-on payload: ' + JSON.stringify(pick(body)))
    await page.evaluate(() => { window.__capturedPosts = [] })

    // ⑥ 强制关闭：payload accel === false，且加速源列表仍保留可读（不隐藏）。
    assert(await openDialog(page), 'reopen dialog (force-off)')
    await setInput(page, 'input[placeholder="https://example.com/file.zip"]', 'https://github.com/o/r/releases/z.zip')
    await clickSel(page, '[data-testid="add-dialog-cdn-mode-off"]')
    // 强制关闭时列表仍可读：
    const srcAfterOff = await page.evaluate(() => document.querySelectorAll('[data-testid="add-dialog-cdn-source"]').length)
    assert(srcAfterOff === 2, 'sources retained & readable when forced off, got ' + srcAfterOff)
    await clickSel(page, '[data-testid="add-dialog-start"]')
    await delay(400)
    body = await lastCapturedPost(page)
    assert(body && body.accel === false, 'force-off must send accel=false, got ' + JSON.stringify(body))
    info('force-off payload: ' + JSON.stringify(pick(body)) + ' (sources retained: ' + srcAfterOff + ')')
    await page.evaluate(() => { window.__capturedPosts = [] })

    // ⑦ 勾选加速源 + 强制开启：payload accel_sources 含所选 id（限定候选集）。
    assert(await openDialog(page), 'reopen dialog (source subset)')
    await setInput(page, 'input[placeholder="https://example.com/file.zip"]', 'https://github.com/o/r/releases/w.zip')
    await clickSel(page, '[data-testid="add-dialog-cdn-mode-on"]')
    // 勾选第一个加速源，并回读其 id（样例里 id === label 文本）。
    const firstSourceId = await page.evaluate(() => {
      const wrap = document.querySelector('[data-testid="add-dialog-cdn-source"]')
      const cb = wrap && wrap.querySelector('input[type="checkbox"]')
      if (!cb) return null
      cb.click()
      // 选中态 label 文字 = 源 id（样例数据 id===label）。
      return wrap.textContent.trim()
    })
    assert(firstSourceId, 'first source id readable')
    // 提交前截图：强制开启 + 已勾选加速源的选中态（提交后弹窗会关闭）。
    await page.screenshot(path.join(SHOTS, '02-force-on-with-source.png'))
    console.log('shot: 02-force-on-with-source.png')
    await clickSel(page, '[data-testid="add-dialog-start"]')
    await delay(400)
    body = await lastCapturedPost(page)
    assert(body && Array.isArray(body.accel_sources) && body.accel_sources.length === 1,
      'one source selected → accel_sources length 1, got ' + JSON.stringify(body))
    assert(body.accel === true, 'source subset implies accel on, got ' + JSON.stringify(body))
    assert(firstSourceId && body.accel_sources[0] === firstSourceId,
      'accel_sources[0] must equal selected id (' + firstSourceId + '), got ' + JSON.stringify(body))
    info('source-subset payload: ' + JSON.stringify(pick(body)))

    console.log('BUG-992 acceptance: ALL ASSERTIONS PASSED')
    console.log('evidence: ' + SHOTS)
  } finally {
    await browser.close()
  }
})().catch((e) => { console.error('VERIFY ERROR', e); process.exit(1) })

function pick(body) {
  if (!body || typeof body !== 'object') return body
  const { url, filename, output_path, max_connections, interfaces, classify, overwrite, accel, accel_sources } = body
  return { url, max_connections, classify, overwrite, accel, accel_sources }
}
