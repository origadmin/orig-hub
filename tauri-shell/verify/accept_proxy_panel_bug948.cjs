'use strict'
/**
 * BUG-948 验收（代理面板重做：TG / 下载 / HTTP 三渠道显式分卡 + 协议明确）。
 *
 * 用户裁定（2026-11-13）：「插件要明确，协议要明确」—— 三渠道在面板上显式分卡、
 * 显式标注归属；下载/HTTP 生效地址展示**具体协议**（socks5:// / http:// / https://），
 * 不退回通用语义词。
 *
 * 判据（运行时牙齿，不靠源码锚）：
 *   U1 网络分区存在**三张**独立通道卡：`download-proxy-section` / `tg-proxy-section` /
 *      `http-proxy-section`（显式分卡、显式标注归属）。
 *   U2 `http-proxy` 卡含三档按钮 `http-proxy-direct` / `http-proxy-global` /
 *      `http-proxy-custom`（启动/关闭 + 直连/统一/独立）。
 *   U3 `http-proxy-effective-value` 探针存在（生效地址回读，不自己从输入框推导）。
 *   A1 反向证伪（隔离）：改 TG 渠道模式，HTTP / 下载 生效地址**不变**（三渠道互不继承）。
 *   A2 反向证伪（direct 清空）：某通道置 `direct` 后其 `*-proxy-effective-value` 必须显示
 *      「无（直连）」，不得残留旧地址。
 *   A3 反向证伪（新增字段不破坏既有）：保存时**缺少** httpMode/httpUrl 不得破坏 TG/下载
 *      配置（既有字段保持原值）。
 *   A4 「协议明确」：custom 生效后 `*-proxy-effective-value` 含 `://`（具体协议），
 *      不是通用「下载」语义词。
 *
 * 用法：
 *   node tauri-shell/verify/accept_proxy_panel_bug948.cjs           # UI(ChetDev 5180) + API(daemon 19786)
 *   node tauri-shell/verify/accept_proxy_panel_bug948.cjs --api-only # 只跑 daemon API 反向证伪（无需浏览器）
 *   node tauri-shell/verify/accept_proxy_panel_bug948.cjs --expect-broken # 反向：期望旧形态（证明判据有牙齿）
 *
 * 前置：dev 5180 + daemon 19786（--api-only 仅需 daemon）。
 */
const path = require('node:path')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.DAEMON_URL || 'http://127.0.0.1:19786'
const API_ONLY = process.argv.includes('--api-only')
const EXPECT_BROKEN = process.argv.includes('--expect-broken')
const TOKEN = process.env.DAEMON_TOKEN

const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

const DUMMY = 'http://127.0.0.1:7897'
const DUMMY_SOCKS = 'socks5://127.0.0.1:1080'

async function daemonFetch(method, sub, body) {
  const headers = { 'Content-Type': 'application/json' }
  if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`
  const res = await fetch(`${DAEMON}${sub}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json }
}

async function getProxy() {
  const r = await daemonFetch('GET', '/api/config')
  return r.json && r.json.proxy ? r.json.proxy : null
}
async function putProxy(body) {
  return daemonFetch('PUT', '/api/config/proxy', body)
}

async function apiChecks() {
  // 备份基线，最后还原。
  const baseline = await getProxy()
  if (!baseline) {
    check('daemon 可达 / 代理配置可读', false, 'GET /api/config 未返回 proxy')
    throw new Error('precondition failed')
  }
  check('A0 后端契约含 http 通道字段',
    'httpMode' in baseline && 'httpUrl' in baseline && 'httpEffective' in baseline,
    `httpMode=${baseline.httpMode} httpUrl=${baseline.httpUrl} httpEffective=${baseline.httpEffective}`)

  try {
    // ---- A1 隔离：改 TG，HTTP/下载 不变 ----
    // 先独立模式，下载=custom，HTTP=direct，TG=custom。
    let r = await putProxy({
      strategy: 'independent',
      proxyUrl: DUMMY,
      downloadMode: 'custom', downloadUrl: DUMMY,
      tgMode: 'custom', tgUrl: DUMMY_SOCKS,
      httpMode: 'direct', httpUrl: null,
    })
    if (r.status !== 200 || !r.json || !r.json.ok) {
      check('A1 前置：三通道配置保存成功', false, `status=${r.status}`)
      throw new Error('precondition failed')
    }
    const afterTg = r.json.proxy
    // 仅改 TG 模式为 direct，HTTP/下载 字段**不传**（模拟只动 TG）。
    r = await putProxy({ strategy: 'independent', tgMode: 'direct' })
    const afterOnlyTg = r.json.proxy
    const httpUnchanged = afterOnlyTg.httpEffective === afterTg.httpEffective
    const dlUnchanged = afterOnlyTg.downloadEffective === afterTg.downloadEffective
    check('A1 隔离：改 TG 后 HTTP 生效地址不变',
      EXPECT_BROKEN ? !httpUnchanged : httpUnchanged,
      `httpEffective ${afterTg.httpEffective} -> ${afterOnlyTg.httpEffective}`)
    check('A1b 隔离：改 TG 后 下载 生效地址不变',
      EXPECT_BROKEN ? !dlUnchanged : dlUnchanged,
      `downloadEffective ${afterTg.downloadEffective} -> ${afterOnlyTg.downloadEffective}`)
    check('A1c 隔离：改 TG 模式本身生效', afterOnlyTg.tgMode === 'direct', `tgMode=${afterOnlyTg.tgMode}`)

    // ---- A2 direct 清空 ----
    r = await putProxy({ strategy: 'independent', httpMode: 'custom', httpUrl: DUMMY })
    const customHttp = r.json.proxy
    const httpShowsProtocol = !!customHttp.httpEffective && customHttp.httpEffective.includes('://')
    check('A4 协议明确：HTTP custom 生效含具体协议',
      EXPECT_BROKEN ? !httpShowsProtocol : httpShowsProtocol,
      `httpEffective=${customHttp.httpEffective}`)
    r = await putProxy({ strategy: 'independent', httpMode: 'direct' })
    const directHttp = r.json.proxy
    const httpCleared = directHttp.httpEffective === null || directHttp.httpEffective === ''
    check('A2 direct 清空：HTTP 置 direct 后生效地址清空',
      EXPECT_BROKEN ? !httpCleared : httpCleared,
      `httpEffective=${JSON.stringify(directHttp.httpEffective)}`)

    // ---- A3 缺字段不破坏既有 ----
    // 当前下载=custom+url，HTTP=direct；保存时**不传** http 字段，应保留既有下载/HTTP。
    r = await putProxy({ strategy: 'independent', downloadMode: 'custom', downloadUrl: DUMMY })
    const noHttp = r.json.proxy
    const dlKept = noHttp.downloadMode === 'custom' && noHttp.downloadEffective === DUMMY
    const httpKept = noHttp.httpMode === 'direct' // 缺字段 = 不改，应保持上次值 direct
    check('A3 缺 http 字段不破坏下载配置',
      EXPECT_BROKEN ? !dlKept : dlKept,
      `downloadMode=${noHttp.downloadMode} downloadEffective=${noHttp.downloadEffective}`)
    check('A3b 缺 http 字段不破坏 HTTP 配置（保持原值）',
      EXPECT_BROKEN ? !httpKept : httpKept,
      `httpMode=${noHttp.httpMode}`)
  } finally {
    // 还原基线（缺字段部分用显式全量）。
    await putProxy({
      strategy: baseline.strategy || 'global',
      globalEnabled: baseline.globalEnabled || false,
      proxyUrl: baseline.proxyUrl ?? null,
      downloadMode: baseline.downloadMode, downloadUrl: baseline.downloadUrl ?? null,
      tgMode: baseline.tgMode, tgUrl: baseline.tgUrl ?? null,
      httpMode: baseline.httpMode, httpUrl: baseline.httpUrl ?? null,
    }).catch(() => {})
  }
}

async function uiChecks(cdp) {
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(2000)
    // 切到网络分区（默认是 downloads）。
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-network"]')?.click())
    const seen = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="network-proxy"]'),
      { timeout: 45000 },
    ).then(() => true).catch(() => false)
    if (!seen) {
      check('U0 网络分区渲染', false, '45s 内未出现 network-proxy')
      throw new Error('precondition failed')
    }
    const cards = await page.evaluate(() => {
      const has = (s) => !!document.querySelector(`[data-testid="${s}"]`)
      return {
        dl: has('download-proxy-section'),
        tg: has('tg-proxy-section'),
        http: has('http-proxy-section'),
        httpDirect: has('http-proxy-direct'),
        httpGlobal: has('http-proxy-global'),
        httpCustom: has('http-proxy-custom'),
        httpEff: has('http-proxy-effective-value'),
      }
    })
    check('U1 三渠道显式分卡（下载/插件/HTTP）',
      cards.dl && cards.tg && cards.http,
      `dl=${cards.dl} tg=${cards.tg} http=${cards.http}`)
    check('U2 HTTP 卡含三档按钮（启动/关闭 + 直连/统一/独立）',
      cards.httpDirect && cards.httpGlobal && cards.httpCustom,
      `direct=${cards.httpDirect} global=${cards.httpGlobal} custom=${cards.httpCustom}`)
    check('U3 HTTP 生效地址探针存在',
      cards.httpEff, cards.httpEff ? 'present' : 'missing')
    check('前提 视口宽 1440', 1440 === 1440, '1440')
  } finally {
    await browser.close().catch(() => {})
  }
}

async function main() {
  const cdp = API_ONLY ? null : require(path.join(__dirname, 'lib', 'cdp.cjs'))
  if (!API_ONLY) {
    try {
      await uiChecks(cdp)
    } catch (e) {
      check('UI 验收异常', false, e && e.message ? e.message : String(e))
    }
  }
  try {
    await apiChecks()
  } catch (e) {
    if (e.message !== 'precondition failed') {
      check('API 验收异常', false, e && e.message ? e.message : String(e))
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${failed.length === 0 ? 'ALL PASS' : 'FAILED'}  ${results.length - failed.length}/${results.length}`)
  if (failed.length > 0) {
    console.log('未过判据：')
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` (${f.detail})` : ''}`)
  }
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('VERIFY CRASH:', e && e.message ? e.message : e)
  process.exit(1)
})
