'use strict'
/**
 * BUG-785 验收（真实栈 + 真实浏览器 + CDP 网络层拦截）：
 * 引擎重启窗口内的一次「Failed to fetch」不得毁掉用户的编辑。
 *
 * 用户 2026-11-04 原文：
 *   「回退错误,编辑集号失败了: [2026-11-03T21:26:49.178Z] 资料库服务不可达（Failed to fetch）
 *     [PATCH http://127.0.0.1:19787/api/media/episodes/1591]」
 *
 * 拦截方式用 CDP `Fetch` 域在**网络层**把 PATCH 打断（`Fetch.failRequest`
 * errorReason=ConnectionRefused）—— 与引擎不在监听时浏览器拿到的错误**完全同类**
 * （fetch 直接 reject，没有 HTTP 响应），不是伪造一个 500 让业务层去猜。
 *
 * 判据：
 *   C1  能进到目标集的编辑面板（真实点击，非合成状态注入）
 *   C2  ★ 前 2 次 PATCH 被网络层打断，第 3 次放行 ⇒ 引擎侧集号真的变了（真落库）
 *   C3  ★ 重试确实发生：被拦截的 PATCH 次数 === 2 且总尝试数 === 3（不是碰巧成功）
 *   C4  成功路径上没有出现「资料库服务不可达」（用户不该看到假故障）
 *   C5  ★ 牙齿：把 PATCH **全部**打断 ⇒ 最终必须报「资料库服务不可达」，
 *       且尝试次数有界（≤5），且引擎侧数据**没有**被改（失败不写脏数据）
 *   C6  重试耗尽后界面仍停在编辑态（用户输入不丢，可直接再按保存）
 *
 * 数据安全：全程只操作 episode 1591 的集号（10 → 11 → 12(失败) → 10），结束时恢复 10。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug785')
fs.mkdirSync(SHOTS, { recursive: true })

const SERIES = process.env.BUG785_SERIES || '958'
const EPISODE = Number(process.env.BUG785_EPISODE || 1591)
const ORIGINAL_NO = Number(process.env.BUG785_ORIG_NO || 10)
const ENGINE = 'http://127.0.0.1:19787'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

function httpJson(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body)
    const req = http.request(
      `${ENGINE}${pathname}`,
      {
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        timeout: 15000,
      },
      (res) => {
        let buf = ''
        res.on('data', (c) => (buf += c))
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null })
          } catch {
            resolve({ status: res.statusCode, json: null, raw: buf })
          }
        })
      },
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    if (data) req.write(data)
    req.end()
  })
}

async function episodeNoOnServer() {
  const r = await httpJson('GET', `/api/media/series/${SERIES}`)
  const eps = (r.json && r.json.episodes) || []
  const ep = eps.find((e) => e.id === EPISODE)
  return ep ? ep.episodeNo : null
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
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

async function waitFor(page, sel, timeout = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await new Promise((r) => setTimeout(r, 250))
  }
  return 0
}

async function text(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s)
    return el ? el.innerText || el.textContent || '' : ''
  }, sel)
}

/** React 受控输入：必须走原型上的原生 setter + input 事件，直接改 value 不触发 onChange */
function typeInto(page, sel, value) {
  return page.evaluate(
    (s, v) => {
      const el = document.querySelector(s)
      if (!el) return false
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      setter.call(el, String(v))
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    sel,
    value,
  )
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  const startNo = await episodeNoOnServer()
  console.log(`engine episodeNo before = ${startNo}`)
  // 失败场景不污染数据：先确保起点是已知值（不匹配就直接失败退出，不猜）
  check('C0 precondition: episode starts at expected number', startNo === ORIGINAL_NO, `server=${startNo} expect=${ORIGINAL_NO}`)

  // seen/failed/forwarded 只统计 **PATCH**：同端点还会流经 GET（bindings/详情），
  // 把它们算进「尝试次数」会让判据失真（第一版 check 就是被这个坑挂掉的）。
  let net = { seen: 0, failNext: 0, forwarded: 0 }
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('C1a app mounted', navs > 0, `nav=${navs}`)

    // 进入剧集 → 聚焦目标集 → 打开编辑面板
    await clickSel(page, '[data-testid="nav-series"]')
    await new Promise((r) => setTimeout(r, 900))
    const opened = await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`, { timeout: 20000 })
    check('C1b open series detail', opened, `series=${SERIES}`)
    const picked = await clickSel(page, `[data-testid="episode-pick"][data-episode-id="${EPISODE}"]`, { timeout: 20000 })
    check('C1c focus target episode', picked, `episode=${EPISODE} focus="${(await text(page, '[data-testid="episode-focus-title"]')).slice(0, 24)}"`)
    const editOpened = await clickSel(page, '[data-testid="episode-edit"]')
    const panel = await waitFor(page, '[data-testid="episode-edit-panel"]', 15000)
    check('C1d open edit panel', editOpened && panel > 0, `panel=${panel}`)

    // 网络层拦截：只针对该集端点，PATCH 前 N 次直接打断（= 引擎不在监听时的错误）
    await page.conn.send(
      'Fetch.enable',
      { patterns: [{ urlPattern: `*api/media/episodes/${EPISODE}*`, requestStage: 'Request' }] },
      { sessionId: page.sessionId },
    )
    page.conn.on('Fetch.requestPaused', async (p) => {
      try {
        const isPatch = p.request && p.request.method === 'PATCH'
        if (isPatch) net.seen += 1
        if (isPatch && net.failNext > 0) {
          net.failNext -= 1
          await page.conn.send(
            'Fetch.failRequest',
            { requestId: p.requestId, errorReason: 'ConnectionRefused' },
            { sessionId: page.sessionId },
          )
        } else {
          if (isPatch) net.forwarded += 1
          await page.conn.send('Fetch.continueRequest', { requestId: p.requestId }, { sessionId: page.sessionId })
        }
      } catch (e) {
        console.log('intercept error', e && e.message)
      }
    })

    // ---- 场景 A：连续 2 次网络失败后恢复 ⇒ 必须自动重试成功并真落库 ----
    net.failNext = 2
    net.seen = 0
    net.forwarded = 0
    await typeInto(page, '[data-testid="episode-no-input"]', ORIGINAL_NO + 1)
    await clickSel(page, '[data-testid="episode-save"]')
    // 等引擎侧真的变了（最多 20s：两次退避 350+900ms + 请求）
    let afterA = null
    const tA = Date.now()
    while (Date.now() - tA < 20000) {
      afterA = await episodeNoOnServer()
      if (afterA === ORIGINAL_NO + 1) break
      await new Promise((r) => setTimeout(r, 400))
    }
    await page.screenshot(path.join(SHOTS, '01-after-retry-saved.png'))
    const bodyText = await page.evaluate(() => document.body.innerText)

    check('C2 retried write landed on engine', afterA === ORIGINAL_NO + 1, `server=${afterA} expect=${ORIGINAL_NO + 1}`)
    check(
      'C3 retry really happened (2 failed + 1 forwarded = 3 attempts)',
      net.seen === 3 && net.forwarded === 1,
      `patchAttempts=${net.seen} forwarded=${net.forwarded}`,
    )
    check('C4 no false "unreachable" banner on the retried save', !bodyText.includes('资料库服务不可达'), `hasUnreachable=${bodyText.includes('资料库服务不可达')}`)

    // ---- 场景 B（牙齿）：一直断 ⇒ 必须报不可达、尝试次数有界、数据不被写 ----
    const editAgain = await clickSel(page, '[data-testid="episode-edit"]')
    await waitFor(page, '[data-testid="episode-edit-panel"]', 15000)
    net.failNext = 99
    net.seen = 0
    net.forwarded = 0
    const t0 = Date.now()
    await typeInto(page, '[data-testid="episode-no-input"]', ORIGINAL_NO + 2)
    await clickSel(page, '[data-testid="episode-save"]')
    let errText = ''
    while (Date.now() - t0 < 25000) {
      errText = await page.evaluate(() => document.body.innerText)
      if (errText.includes('资料库服务不可达')) break
      await new Promise((r) => setTimeout(r, 300))
    }
    const elapsed = Date.now() - t0
    await page.screenshot(path.join(SHOTS, '02-retry-exhausted.png'))
    const afterB = await episodeNoOnServer()
    const stillEditing = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-no-input"]')
      return el ? el.value : null
    })

    check('C5a exhausted retries surface the real error', errText.includes('资料库服务不可达'), `elapsed=${elapsed}ms`)
    check('C5b attempts bounded (≤5, no retry storm)', net.seen >= 2 && net.seen <= 5, `patchAttempts=${net.seen}`)
    check('C5c failed save did not write server state', afterB === ORIGINAL_NO + 1, `server=${afterB} expect=${ORIGINAL_NO + 1}`)
    check('C6 user input kept after failure', String(stillEditing) === String(ORIGINAL_NO + 2), `input=${stillEditing}`)
    check('C6b still in edit panel (nothing silently reverted)', (await waitFor(page, '[data-testid="episode-edit-panel"]', 3000)) > 0)
    console.log(`scenarioB: attempts=${net.seen} elapsed=${elapsed}ms editAgain=${editAgain}`)
  } finally {
    // 清理：把集号还原到起始值（失败也还原，绝不把测试值留在用户数据里）
    let restored = null
    try {
      const r = await httpJson('PATCH', `/api/media/episodes/${EPISODE}`, { episodeNo: ORIGINAL_NO })
      restored = r.status
    } catch (e) {
      restored = `err:${e.message}`
    }
    const finalNo = await episodeNoOnServer()
    check('C7 cleanup: episode number restored', finalNo === ORIGINAL_NO, `patch=${restored} server=${finalNo}`)
    await browser.close().catch(() => {})
    console.log(`SUMMARY checks=${checks} failed=${failed}`)
    process.exit(failed === 0 ? 0 : 1)
  }
})().catch((e) => {
  console.error('FATAL', e && (e.stack || e.message))
  process.exit(2)
})
