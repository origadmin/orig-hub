#!/usr/bin/env node
/**
 * BUG-656 诊断：跳集点击后的真实起播行为。
 *
 * 用户现象（2026-10-31）：「跳集点击,点上去不是读缓存转圈,而是会暂停播放.
 * 而且暂停位置是开始,然后点击播放还是第二次点击才能到正确位置(这需要确认)」。
 *
 * 三个待确认假设：
 *   H1 冷流从不发 `waiting` ⇒ `player-buffering` 转圈恒不出现；
 *   H2 重挂后 `autoPlay` 不起作用 ⇒ paused=true 停在 0:00 等手点；
 *   H3 手点播放后落点不在正确位置（需第二次点击）。
 *
 * 做法：真栈进剧集详情 → 点 episode-row-play 打开播放器 → 等起播（currentTime>1）
 * → 在右栏点另一集 → 每 200ms 采样 20s（readyState/paused/currentTime/buffered/
 * 转圈/居中播放钮）→ 模拟点播放 → 再采 12s。全程事件面包屑（waiting/playing/
 * canplay/loadedmetadata）进 window.__ev656。输出 JSON 时间线 + 截图。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 诊断跑完（无论假设成立与否，本脚本是取证不是判定）；1 = 没跑起来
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
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug656-diag')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`

  const browser = await cdp.launch()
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

    // 找一个「≥2 个有字节视频集」的剧集（用引擎 API 挑，不靠 UI 猜）
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="series-card"]')]
        .map((el) => Number(el.getAttribute('data-series-id')))
        .filter(Boolean),
    )
    if (!cards.length) throw new Error('没有任何剧集卡')
    let seriesId = 0
    let episodes = []
    for (const sid of cards.slice(0, 8)) {
      try {
        const res = await (await fetch(`${TG}/api/media/series/${sid}`)).json()
        const det = res.series ? res : res.detail || res
        const eps = det.episodes || []
        // 第一集必须「代理已在盘上」（probe ready，起播快）；
        // 第二集只要求有字节可点 —— 冷转码正是用户跳集时的真实场景。
        const ready = []
        const playable = []
        for (const e of eps) {
          if (e.kind === 'photo') continue
          if (!(e.sources || []).some((s) => s.hasBytes)) continue
          playable.push(e)
          try {
            const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
            if (p && p.ready) ready.push(e)
          } catch { /* 跳过 */ }
        }
        if (ready.length >= 1 && playable.length >= 2) {
          seriesId = sid
          // 第一集用 ready 的，第二集从剩余里挑（优先 cold，还原用户场景）
          episodes = [ready[0], playable.find((e) => e.itemId !== ready[0].itemId)]
          break
        }
      } catch {
        /* 下一个 */
      }
    }
    if (!seriesId) throw new Error('没有找到 ≥2 个可播视频集的剧集')
    console.log(`[diag] series=${seriesId} playable=${episodes.length}`)
    const firstRowId = episodes[0].id
    const firstItemId = episodes[0].itemId
    const secondItemId = episodes[1].itemId

    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, seriesId)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-focus-title"]'),
      { timeout: 30000 },
    )
    await delay(800)

    // 装事件面包屑（在任何视频元素出现前装到 window 上，由捕获监听）
    await page.evaluate(() => {
      window.__ev656 = []
      const mark = (e) => {
        const v = e.target
        if (!(v instanceof HTMLVideoElement)) return
        window.__ev656.push({
          at: Date.now(),
          ev: e.type,
          t: Math.round(v.currentTime * 100) / 100,
          rs: v.readyState,
          paused: v.paused,
        })
      }
      for (const type of [
        'loadstart', 'loadedmetadata', 'canplay', 'play', 'playing',
        'waiting', 'pause', 'stalled', 'error', 'seeked',
      ]) {
        window.addEventListener(type, mark, true)
      }
    })

    // 打开第一集
    await page.evaluate((itemId) => {
      const btn = document.querySelector(
        `[data-testid="episode-row-play"][data-episode-id="${itemId}"]`,
      )
      if (!btn) throw new Error(`找不到 episode-row-play(${itemId})`)
      btn.click()
    }, firstRowId)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]'),
      { timeout: 30000 },
    )
    // 等真正播起来（currentTime > 1），最多 30s；期间也在采样起播行为
    await page.waitForFunction(
      () => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && v.currentTime > 1
      },
      { timeout: 30000 },
    ).catch(() => console.log('[diag] 第一集 30s 内没播过 1s —— 这本身就是 H2 证据，继续'))

    // 跳集：右栏默认在「介绍」TAB（BUG-459），先切到「选集」，等列表出现再点目标集
    const t0 = Date.now()
    await page.evaluate(() => {
      document.querySelector('[data-testid="viewer-tab-list"]')?.click()
    })
    await page.evaluate(() => {
      document.querySelector('[data-testid="viewer-tab-list"]')?.click()
    })
    let rowReady = false
    for (let i = 0; i < 40 && !rowReady; i += 1) {
      rowReady = await page.evaluate(
        (itemId) => !!document.querySelector(`[data-testid="episode-list-item-${itemId}"]`),
        secondItemId,
      )
      if (!rowReady) await delay(250)
    }
    if (!rowReady) throw new Error(`列表切换后仍找不到 episode-list-item-${secondItemId}`)
    await page.evaluate((itemId) => {
      window.__ev656.push({ at: Date.now(), ev: 'CLICK-EPISODE', t: -1, rs: -1, paused: null, itemId })
      const row = document.querySelector(`[data-testid="episode-list-item-${itemId}"]`)
      if (!row) throw new Error(`找不到 episode-list-item-${itemId}`)
      row.click()
    }, secondItemId)

    // 采样 20s（200ms 一拍）
    const samples = []
    for (let i = 0; i < 100; i += 1) {
      const s = await page.evaluate(() => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        if (!v) return null
        let bEnd = 0
        try {
          if (v.buffered.length > 0) bEnd = v.buffered.end(v.buffered.length - 1)
        } catch { /* detached */ }
        return {
          at: Date.now(),
          rs: v.readyState,
          paused: v.paused,
          t: Math.round(v.currentTime * 100) / 100,
          bEnd: Math.round(bEnd * 100) / 100,
          buffering: !!document.querySelector('[data-testid="player-buffering"]'),
          centerPlay: !!document.querySelector('[aria-label]') &&
            [...document.querySelectorAll('button[aria-label]')].some((b) =>
              /播放|Play/.test(b.getAttribute('aria-label') || '') &&
              b.closest('[data-testid="media-viewer"]') &&
              b.querySelector('svg') && b.getBoundingClientRect().width > 48),
        }
      })
      if (s) samples.push(s)
      await delay(200)
    }

    // 模拟第一次点播放（优先居中大按钮，退化到 video 点击）
    const playClick = await page.evaluate(() => {
      window.__ev656.push({ at: Date.now(), ev: 'CLICK-PLAY#1', t: -1, rs: -1, paused: null })
      const btns = [...document.querySelectorAll('[data-testid="media-viewer"] button[aria-label]')]
      const center = btns.find((b) => {
        const lb = b.getAttribute('aria-label') || ''
        return /播放$|^Play$/.test(lb) && b.getBoundingClientRect().width > 48
      })
      if (center) { center.click(); return 'center' }
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      if (v) { v.click(); return 'video' }
      return 'none'
    })

    const samples2 = []
    for (let i = 0; i < 60; i += 1) {
      const s = await page.evaluate(() => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        if (!v) return null
        let bEnd = 0
        try {
          if (v.buffered.length > 0) bEnd = v.buffered.end(v.buffered.length - 1)
        } catch { /* detached */ }
        return {
          at: Date.now(),
          rs: v.readyState,
          paused: v.paused,
          t: Math.round(v.currentTime * 100) / 100,
          bEnd: Math.round(bEnd * 100) / 100,
          buffering: !!document.querySelector('[data-testid="player-buffering"]'),
        }
      })
      if (s) samples2.push(s)
      await delay(200)
    }

    // 结论判定（H1/H2/H3）
    const afterSwitch = samples.filter((s) => s.at >= t0)
    const everBuffering = afterSwitch.some((s) => s.buffering)
    const everPlayed = afterSwitch.some((s) => !s.paused && s.rs >= 3)
    const firstPlaying = afterSwitch.find((s) => !s.paused && s.rs >= 3) || null
    const H1 = !everBuffering // 全程无转圈
    const H2 = !everPlayed // 20s 内从未自动起播
    let H3 = null
    if (firstPlaying) {
      H3 = {
        autoPlayAtSec: firstPlaying.t,
        note: '若 t 显著 > 0 且跳变，需查落点；= 0 表示从 0:00 起播',
      }
    }
    const verdict = { H1_noSpinner: H1, H2_noAutoplay: H2, H3_playClick: playClick, H3_detail: H3 }
    console.log('[verdict]', JSON.stringify(verdict))
    console.log('[events]', JSON.stringify(
      (await page.evaluate(() => window.__ev656)).slice(0, 80),
    ))

    const shot = path.join(OUT_DIR, 'bug656-after-switch.png')
    await page.screenshot(shot)
    fs.writeFileSync(
      path.join(OUT_DIR, 'bug656-timeline.json'),
      JSON.stringify({ verdict, samples, samples2 }, null, 2),
    )
    console.log(`[shots] ${shot}`)
    process.exit(0)
  } finally {
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e)
  process.exit(1)
})
