#!/usr/bin/env node
/**
 * BUG-656 A4 诊断：跳到设了 head gap（首个可播区间起点）的冷集时，客户端到底发了什么请求。
 *
 * 抓 CDP Network 域里所有 /api/media/items/.../stream 请求（含 probe=1），
 * 回答三个问题：
 *   Q1 换集后客户端 probe 应答的 ready/mode 是什么？
 *   Q2 起播的 /stream 请求带没带 `?t=`（锚点）？
 *   Q3 请求顺序与时间线（probe → stream 的先后）。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 */
'use strict'

const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { tgPortOf } = require('./lib/sandbox.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-diag-656-anchor')
const SKIP_TEST_SEC = 30
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  fs_mkdir(OUT_DIR)
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  const TG = `http://127.0.0.1:${tgPort}`

  // ① 找「热+冷」双集剧集：剧集列表端点（与 UI series-card 同源）
  const sres = await (await fetch(`${TG}/api/media/series?limit=100`)).json()
  const seriesIds = (sres.items || sres || []).map((s) => s.id).filter(Boolean)
  let seriesId = null, warmEp = null, coldEp = null
  for (const sid of seriesIds) {
    let eps = []
    try {
      const det = await (await fetch(`${TG}/api/media/series/${sid}`)).json()
      eps = (det.series ? det : det.detail || det).episodes || []
    } catch { continue }
    let warm = null, cold = null
    const cached = []
    for (const e of eps) {
      if (e.kind === 'photo' || !e.itemId) continue
      if (!(e.sources || []).some((s) => s.hasBytes)) continue
      cached.push(e)
      try {
        const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
        if (p && p.ready) { if (!warm) warm = e } else if (!cold) cold = e
      } catch { if (!cold) cold = e }
      if (warm && (cold || cached.length >= 2)) break
    }
    // 冷集耗尽时的兜底：任取另一个缓存集，稍后用 stream/reset 钉成冷态
    if (warm && !cold) cold = cached.find((e) => e.itemId !== warm.itemId) || null
    if (warm && cold) { seriesId = sid; warmEp = warm; coldEp = cold; break }
  }
  console.log(`[diag] scanned ${seriesIds.length} series`)
  if (!seriesId) throw new Error('no warm+cold series found')
  console.log(`[diag] series=${seriesId} warm=${warmEp.itemId} cold=${coldEp.itemId} coldEpId=${coldEp.id}`)

  // ①.5 重置冷集代理缓存（官方端点），杜绝「开盖即烤」让夹具分钟级蒸发
  const rs = await fetch(`${TG}/api/media/items/${coldEp.itemId}/stream/reset`, { method: 'POST' })
  console.log(`[diag] stream/reset cold=${coldEp.itemId} → ${rs.status} ${await rs.text()}`)

  // ② 夹具：冷集 head gap {0,30}（诊断完恢复）
  const pr = await fetch(`${TG}/api/media/episodes/${coldEp.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skipSegments: [{ start: 0, end: SKIP_TEST_SEC }] }),
  })
  if (!pr.ok) throw new Error(`PATCH failed: ${pr.status}`)
  console.log(`[diag] skipSegments head gap {0,${SKIP_TEST_SEC}} patched on ep ${coldEp.id}`)

  const browser = await cdp.launch()
  const collected = []
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    // Network 事件采集
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const rec = (p) => {
      const u = p && p.request ? p.request.url : ''
      if (u.includes(':19787/') || u.includes('/api/media/')) {
        collected.push({
          at: Date.now(),
          kind: 'req',
          method: p.request.method,
          url: u,
          range: p.request.headers && p.request.headers.Range,
        })
      }
    }
    const recResp = (p) => {
      const u = p && p.response ? p.response.url : ''
      if (u.includes(':19787/') || u.includes('/api/media/')) {
        collected.push({
          at: Date.now(),
          kind: 'resp',
          status: p.response.status,
          url: u,
          mode: p.response.headers && p.response.headers['x-orig-stream'],
        })
      }
    }
    // conn.on 支持按方法订阅（cdp.cjs 事件分发按方法名）
    page.conn.on('Network.requestReceived', rec)
    page.conn.on('Network.responseReceived', recResp)

    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )
    await page.evaluate(
      (x) => document.querySelector(`[data-testid="series-card"][data-series-id="${x}"]`)?.click(),
      seriesId,
    )
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-focus-title"]'),
      { timeout: 30000 },
    )
    await delay(800)
    collected.length = 0 // 打开详情页的噪音不记
    collected.push({ at: Date.now(), kind: 'mark', url: 'open-warm' })
    await page.evaluate(
      (rowId) =>
        document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${rowId}"]`)?.click(),
      warmEp.id,
    )
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]'),
      { timeout: 30000 },
    )
    await page.waitForFunction(
      () => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && !v.paused && v.currentTime > 1
      },
      { timeout: 30000 },
    )
    console.log('[diag] warm playing; switching to cold')
    collected.push({ at: Date.now(), kind: 'mark', url: 'switch-cold' })
    await page.evaluate(() => document.querySelector('[data-testid="viewer-tab-list"]')?.click())
    let rowReady = false
    for (let i = 0; i < 40 && !rowReady; i += 1) {
      rowReady = await page.evaluate(
        (itemId) => !!document.querySelector(`[data-testid="episode-list-item-${itemId}"]`),
        coldEp.itemId,
      )
      if (!rowReady) await delay(250)
    }
    await page.evaluate(
      (itemId) => document.querySelector(`[data-testid="episode-list-item-${itemId}"]`)?.click(),
      coldEp.itemId,
    )
    // 每秒采样主视频状态，共 20s
    for (let i = 0; i < 20; i += 1) {
      const st = await page.evaluate(() => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        if (!v) return { el: false }
        return {
          el: true,
          t: Math.round(v.currentTime * 10) / 10,
          paused: v.paused,
          readyState: v.readyState,
          networkState: v.networkState,
          src: (v.currentSrc || v.src || '').slice(-90),
          speed: v.getAttribute('data-content-speed'),
          offset: v.getAttribute('data-content-offset'),
        }
      })
      console.log(`[diag] t+${i}s ${JSON.stringify(st)}`)
      await delay(1000)
    }
    // 起播后的内容位置
    const content = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      if (!v) return null
      const speed = Number(v.getAttribute('data-content-speed') || 1) || 1
      const offset = Number(v.getAttribute('data-content-offset') || 0) || 0
      return { t: v.currentTime, speed, offsetAttr: offset, content: v.currentTime * speed + offset }
    })
    console.log(`[diag] content=${JSON.stringify(content)}`)
    collected.push({ at: Date.now(), kind: 'mark', url: 'sampled' })

    // 只留换集之后的记录
    const switchAt = collected.find((c) => c.kind === 'mark' && c.url === 'switch-cold').at
    const after = collected.filter((c) => c.at >= switchAt)
    for (const c of after) {
      const t0 = after[0].at
      console.log(`[diag] +${String(c.at - t0).padStart(6)}ms ${c.kind} ${c.method || c.status || ''} ${c.mode || c.range || ''} ${c.url.slice(0, 140)}`)
    }
    require('node:fs').writeFileSync(
      path.join(OUT_DIR, 'diag656-anchor.json'),
      JSON.stringify(after, null, 2),
    )
  } finally {
    // 夹具恢复（不依赖 exit 展开finally）
    await fetch(`${TG}/api/media/episodes/${coldEp.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skipSegments: null }),
    }).catch(() => {})
    console.log('[diag] fixture restored')
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e)
  process.exit(1)
})

function fs_mkdir(d) {
  require('node:fs').mkdirSync(d, { recursive: true })
}
