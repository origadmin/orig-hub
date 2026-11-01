#!/usr/bin/env node
/**
 * BUG-656 验收：跳集后的加载态与起播位置。
 *
 * 真栈实证（verify_bug656_diag.cjs，2026-10-31）：跳到**冷**集后元素停在
 * `paused=true rs=0` 并 `stalled`——从未起播 ⇒ 永远不发 `waiting` ⇒ 转圈恒不出现，
 * 只渲染居中播放按钮，观感即用户报的「不是读缓存转圈，而是会暂停播放，暂停位置是开始」。
 *
 * 断言（修复后必须全绿）：
 *   A1 切到冷集后 3s 内出现 `[data-testid="player-buffering"]` 转圈（加载态可见）；
 *   A2 转圈期间居中大播放按钮**不**渲染（不再把「加载中」误报成「已暂停」）；
 *   A3 数据到位后**无需点击**自动起播（autoPlay 自愈，tryAutoplay 补一发）；
 *   A4 设了 head gap 的冷集：起播内容位置 = 首个可播区间起点（锚定 `?t=` 起转，容差 ±3s）；
 *   A5（wire 级，BUG-658）：orig-tg.log 出现本冷集 `anchored live stream from 30.000s`
 *      且时间戳在近 10 分钟内 —— 「`?t=` 真的发出去了」的不可伪造证据。
 *      （656 的 A4 曾被热夹具假阳性骗过：钳制 seek 在完整代理上也能瞬时落点，
 *      但锚定请求从未发生；A5 对旧行为必败。）
 * 反向证伪（验牙）：A2 若把「加载中」判据删掉（回到 isBuffering-only），
 *   冷集上转圈不出现 ⇒ A1 必败；A4/A5 若锚定分支被删，冷流从 0:00 产出
 *   ⇒ 起播位置 ≈0 且无锚定日志 ⇒ 必败。
 *
 * 夹具自清：测试用的 skipSegments（head gap）经 PATCH 写入，finally 恢复 null。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 全部断言通过；1 = 任一失败
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { tgPortOf } = require('./lib/sandbox.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug656')
const SKIP_TEST_SEC = 30
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let patchedEpisode = null // { id, restored: boolean }

async function restoreFixture(TG) {
  if (!patchedEpisode || patchedEpisode.restored) return
  patchedEpisode.restored = true
  try {
    await fetch(`${TG}/api/media/episodes/${patchedEpisode.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skipSegments: null }),
    })
  } catch { /* 尽力而为 */ }
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`

  const browser = await cdp.launch()
  let step = 'init'
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )

    // 挑剧集：第一集 = 代理已就绪（起播快）；第二集 = 冷（probe not ready，有字节）
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="series-card"]')]
        .map((el) => Number(el.getAttribute('data-series-id')))
        .filter(Boolean),
    )
    let seriesId = 0
    let warmEp = null
    let coldEp = null
    for (const sid of cards.slice(0, 10)) {
      try {
        const res = await (await fetch(`${TG}/api/media/series/${sid}`)).json()
        const det = res.series ? res : res.detail || res
        const eps = det.episodes || []
        const videos = eps.filter(
          (e) => e.kind !== 'photo' && (e.sources || []).some((s) => s.hasBytes),
        )
        let warm = null
        let cold = null
        for (const e of videos) {
          try {
            const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
            if (p && p.ready) { if (!warm) warm = e } else if (!cold) cold = e
          } catch { /* 跳过 */ }
          if (warm && cold) break
        }
        if (warm && cold) {
          seriesId = sid
          warmEp = warm
          coldEp = cold
          break
        }
      } catch { /* 下一个 */ }
    }
    if (!seriesId) throw new Error('没有找到「热+冷」双集剧集，无法做跳集验收')
    console.log(`[acc] series=${seriesId} warm=${warmEp.itemId} cold=${coldEp.itemId}`)

    // 夹具：给冷集设跳过窗口起点（A4），测试完恢复
    const patchRes = await fetch(`${TG}/api/media/episodes/${coldEp.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skipSegments: [{ start: 0, end: SKIP_TEST_SEC }] }),
    })
    if (!patchRes.ok) throw new Error(`PATCH skipSegments 失败: ${patchRes.status}`)
    patchedEpisode = { id: coldEp.id, restored: false }

    // 打开热集
    step = 'open-warm'
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, seriesId)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-focus-title"]'),
      { timeout: 30000 },
    )
    await delay(800)
    await page.evaluate((rowId) => {
      document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${rowId}"]`)?.click()
    }, warmEp.id)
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
    console.log('[acc] 热集起播 OK')

    // 跳到冷集
    step = 'switch-cold'
    await page.evaluate(() => document.querySelector('[data-testid="viewer-tab-list"]')?.click())
    let rowReady = false
    for (let i = 0; i < 40 && !rowReady; i += 1) {
      rowReady = await page.evaluate(
        (itemId) => !!document.querySelector(`[data-testid="episode-list-item-${itemId}"]`),
        coldEp.itemId,
      )
      if (!rowReady) await delay(250)
    }
    if (!rowReady) throw new Error('选集列表里找不到目标冷集')
    const switchAt = Date.now()
    await page.evaluate((itemId) => {
      document.querySelector(`[data-testid="episode-list-item-${itemId}"]`)?.click()
    }, coldEp.itemId)

    // A1/A2：3s 内转圈出现 & 播放大按钮不渲染
    let spinnerSeenAt = -1
    let centerBtnDuringLoading = null
    for (let i = 0; i < 30; i += 1) {
      const st = await page.evaluate(() => ({
        spinner: !!document.querySelector('[data-testid="player-buffering"]'),
        center: [...document.querySelectorAll('[data-testid="media-viewer"] button[aria-label]')]
          .some((b) => {
            const lb = b.getAttribute('aria-label') || ''
            return (/播放$|^Play$/.test(lb)) && b.getBoundingClientRect().width > 48
          }),
        paused: document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')?.paused ?? null,
        t: document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')?.currentTime ?? null,
      }))
      if (st.spinner && spinnerSeenAt < 0) spinnerSeenAt = Date.now() - switchAt
      if (st.spinner && !st.paused && st.center && centerBtnDuringLoading === null) {
        centerBtnDuringLoading = st
      }
      if (st.spinner && !st.center) break // 已到「转圈且无暂停按钮」的目标态
      await delay(150)
    }
    const a1 = spinnerSeenAt >= 0 && spinnerSeenAt <= 3000
    console.log(`[acc] A1 spinner at ${spinnerSeenAt}ms → ${a1 ? 'PASS' : 'FAIL'}`)

    const stateAtLoad = await page.evaluate(() => {
      const spinner = !!document.querySelector('[data-testid="player-buffering"]')
      const center = [...document.querySelectorAll('[data-testid="media-viewer"] button[aria-label]')]
        .some((b) => {
          const lb = b.getAttribute('aria-label') || ''
          return (/播放$|^Play$/.test(lb)) && b.getBoundingClientRect().width > 48
        })
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      return { spinner, center, paused: v ? v.paused : null, t: v ? v.currentTime : null }
    })
    const a2 = stateAtLoad.spinner && !stateAtLoad.center
    console.log(`[acc] A2 loading-state center-btn hidden → ${a2 ? 'PASS' : 'FAIL'} ${JSON.stringify(stateAtLoad)}`)

    await page.screenshot(path.join(OUT_DIR, 'bug656-loading-state.png'))

    // A3：不点击，等自动起播（冷转码首帧一般 3~15s；给足 120s）
    step = 'wait-autoplay'
    const started = await page.waitForFunction(
      () => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && !v.paused && v.currentTime > 0.5
      },
      { timeout: 120000 },
    ).then(() => true).catch(() => false)
    const a3 = started
    console.log(`[acc] A3 auto-start without click → ${a3 ? 'PASS' : 'FAIL'}`)

    // A4：起播内容位置 = 跳过窗口起点（±3s）。内容位置 = currentTime × speed + offset
    let a4 = false
    let contentAtStart = null
    if (started) {
      for (let i = 0; i < 12; i += 1) {
        const c = await page.evaluate(() => {
          const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
          if (!v) return null
          const speed = Number(v.getAttribute('data-content-speed') || 1) || 1
          const offset = Number(v.getAttribute('data-content-offset') || 0) || 0
          return Math.round((v.currentTime * speed + offset) * 10) / 10
        })
        if (c != null) { contentAtStart = c; break }
        await delay(250)
      }
      a4 = contentAtStart != null && Math.abs(contentAtStart - SKIP_TEST_SEC) <= 3
    }
    console.log(`[acc] A4 content-at-start=${contentAtStart} (expect ~${SKIP_TEST_SEC}) → ${a4 ? 'PASS' : 'FAIL'}`)

    await page.screenshot(path.join(OUT_DIR, 'bug656-started-at-skip.png'))

    const ok4 = a1 && a2 && a3 && a4

    // A5（wire 级）：服务端日志出现本冷集的锚定行（BUG-658）
    let a5 = false
    try {
      const logPath = path.join(
        process.env.APPDATA || '',
        'com.origadmin.orighub',
        'logs',
        'orig-tg.log',
      )
      const lines = fs.readFileSync(logPath, 'utf8').split('\n')
      const needle = `item ${coldEp.itemId}: anchored live stream from ${SKIP_TEST_SEC}.000s`
      const now = Date.now()
      a5 = lines.some((raw) => {
        // 日志带 ANSI 色码（\x1b[..m），剥离后再匹配时间戳
        const l = raw.replace(/\x1b\[[0-9;]*m/g, '')
        if (!l.includes(needle)) return false
        const m = l.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/)
        if (!m) return false
        return now - Date.parse(`${m[1]}Z`) < 10 * 60 * 1000
      })
    } catch {
      a5 = false
    }
    console.log(
      `[acc] A5 anchored-log(item=${coldEp.itemId}, t=${SKIP_TEST_SEC}s, <10min) → ${a5 ? 'PASS' : 'FAIL'}`,
    )

    const ok = ok4 && a5
    // 夹具恢复必须在 process.exit 之前显式做——process.exit 不展开 finally
    await restoreFixture(TG)
    console.log(ok
      ? 'PASS BUG-656：冷集跳转=转圈加载态、无暂停假象、到位自动起播、落点=窗口起点（含锚定 wire 证据）'
      : `FAIL BUG-656（step=${step}）`)
    process.exit(ok ? 0 : 1)
  } finally {
    await restoreFixture(TG)
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e, `(step=${typeof step !== 'undefined' ? step : '?'})`)
  process.exit(1)
})
