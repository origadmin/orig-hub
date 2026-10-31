#!/usr/bin/env node
/**
 * BUG-657B 验收：进度条位置帧悬停预览（「±10s 盲猜」的地基）。
 *
 * 服务端：`GET /api/media/items/:id/sprite`（清单，首次生成后落盘缓存）+
 * `GET /api/media/items/:id/sprite.jpg`（10 列网格、每格 160×90）。
 * 前端：进度条悬停/拖拽时按 `时间 → (行, 列)` 显示那一格的画面帧 + 时间。
 *
 * 断言：
 *   B1 后端清单 ready=true、interval/count/tile 合法；jpg 200 且 >10KB；
 *   B2 二次请求 < 500ms（落盘缓存命中，不再起 ffmpeg）；
 *   B3 悬停前**无**预览元素（非恒绿：预览只在 hover 态出现）；
 *   B4 悬停后预览出现，data-sec 随悬停位置变化（时间→帧映射真实生效）；
 *   B5 截图留档。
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
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug657b')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`

  // ① 找一个已缓存、有时长的视频条目（sprite 需要本地字节）
  const list = await (await fetch(`${TG}/api/media/items?limit=300`)).json()
  const items = list.items || list
  const cand = items.find(
    (i) => i.kind === 'video' && i.bytesPresence === 'present' && (i.duration || 0) > 20,
  )
  if (!cand) throw new Error('没有已缓存且时长 >20s 的视频条目')
  const id = cand.id
  console.log(`[acc] item=${id} duration=${cand.duration}s`)

  // B1：后端清单 + 图片
  const t0 = Date.now()
  const res = await fetch(`${TG}/api/media/items/${id}/sprite`)
  if (!res.ok) throw new Error(`sprite manifest failed: ${res.status} ${await res.text()}`)
  const m = await res.json()
  const firstMs = Date.now() - t0
  const b1 =
    m.ready === true &&
    m.interval > 0 &&
    m.count > 0 &&
    m.cols > 0 &&
    m.tile_w > 0 &&
    m.tile_h > 0 &&
    typeof m.image === 'string'
  console.log(`[acc] B1 manifest=${JSON.stringify(m)} (${firstMs}ms) → ${b1 ? 'PASS' : 'FAIL'}`)

  const jpg = await fetch(`${TG}/api/media/items/${id}/sprite.jpg`)
  const jpgBytes = (await jpg.arrayBuffer()).byteLength
  const jpgType = jpg.headers.get('content-type') || ''
  const b1b = jpg.status === 200 && jpgBytes > 10 * 1024 && jpgType.includes('jpeg')
  console.log(`[acc] B1b jpg=${jpg.status} ${jpgType} ${(jpgBytes / 1024).toFixed(0)}KB → ${b1b ? 'PASS' : 'FAIL'}`)

  // B2：二次请求走落盘缓存（不再起 ffmpeg）
  const t1 = Date.now()
  const res2 = await fetch(`${TG}/api/media/items/${id}/sprite`)
  await res2.json()
  const secondMs = Date.now() - t1
  const b2 = res2.ok && secondMs < 500
  console.log(`[acc] B2 second=${secondMs}ms → ${b2 ? 'PASS' : 'FAIL'}`)

  // ③ UI：打开播放器，悬停进度条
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
    // 找包含目标条目的剧集：直接从媒体库走更绕，剧集页点播放最稳 —— 用目标条目的
    // seriesId；没有剧集归属就用第一个剧集里的任一已缓存视频（预览是通用能力）。
    let targetItem = null
    if (cand.seriesId) {
      targetItem = id
    }
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="series-card"]')]
        .map((el) => Number(el.getAttribute('data-series-id')))
        .filter(Boolean),
    )
    let opened = false
    for (const sid of cards.slice(0, 6)) {
      const det = await (await fetch(`${TG}/api/media/series/${sid}`)).json()
      const eps = (det.series ? det : det.detail || det).episodes || []
      const video = targetItem
        ? eps.find((e) => e.itemId === targetItem)
        : eps.find(
            (e) =>
              e.kind !== 'photo' &&
              (e.sources || []).some((s) => s.hasBytes),
          )
      if (!video) continue
      // 预生成该集雪碧图（首生成可能要几十秒，不能让悬停等它）
      try {
        await fetch(`${TG}/api/media/items/${video.itemId}/sprite`, { method: 'GET' })
      } catch { /* 预生成失败不拦路，悬停时自然回落无预览 */ }
      await page.evaluate((x) => {
        document.querySelector(`[data-testid="series-card"][data-series-id="${x}"]`)?.click()
      }, sid)
      await page.waitForFunction(
        () => !!document.querySelector('[data-testid="episode-focus-title"]'),
        { timeout: 30000 },
      )
      await delay(800)
      await page.evaluate((rowId) => {
        document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${rowId}"]`)?.click()
      }, video.id)
      const ok = await page
        .waitForFunction(
          () =>
            !!document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]'),
          { timeout: 30000 },
        )
        .then(() => true)
        .catch(() => false)
      if (ok) {
        opened = true
        break
      }
    }
    if (!opened) throw new Error('没能打开任何可播剧集的播放器')

    // 等播放器就绪（进度条挂载即可，不必等起播）
    await page.waitForFunction(
      () => {
        const bar = document.querySelector('[role="slider"][aria-label]')
        return bar && bar.getBoundingClientRect().width > 100
      },
      { timeout: 20000 },
    )

    // 等元数据就绪：预览的 `sec = pct% × displayDur()`，冷流元数据未加载时
    // `displayDur()` 回 0 → 预览刻意不渲染（除零保护）。不等这条会误判为功能缺失。
    await page.waitForFunction(
      () => {
        const v = document.querySelector(
          '[data-testid="media-viewer"] video[data-playback-mode]',
        )
        return v && Number.isFinite(v.duration) && v.duration > 0
      },
      { timeout: 45000 },
    )

    // B3：悬停前无预览
    const before = await page.evaluate(
      () => !!document.querySelector('[data-testid="player-frame-preview"]'),
    )
    const b3 = !before
    console.log(`[acc] B3 preview-before-hover=${before} (expect false) → ${b3 ? 'PASS' : 'FAIL'}`)

    // 悬停：**真实输入事件**（CDP Input.dispatchMouseEvent）。合成 dispatchEvent 的
    // mouseover/pointermove 在 React 合成事件层不可靠（mouseenter 的 relatedTarget
    // 委托、pointerId 信任链都不保证），真实鼠标移动是唯一等价真人的链路。
    // 先移到条外再移到目标点，保证 mouseenter（→ 取清单）真实触发一次。
    const barRect = async () => {
      const r = await page.evaluate(() => {
        const bar = [...document.querySelectorAll('[role="slider"]')].find(
          (el) => el.getBoundingClientRect().width > 100,
        )
        if (!bar) return null
        const b = bar.getBoundingClientRect()
        return { left: b.left, top: b.top, width: b.width, height: b.height }
      })
      if (!r) throw new Error('no bar')
      return r
    }
    const hoverAt = async (frac) => {
      const r = await barRect()
      const x = r.left + r.width * frac
      const y = r.top + r.height / 2
      const sessionId = page.sessionId
      await page.conn.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: Math.max(4, r.left - 30), y: Math.max(4, r.top - 40) },
        { sessionId },
      )
      await delay(60)
      await page.conn.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x, y, pointerType: 'mouse' },
        { sessionId },
      )
      await delay(60)
    }

    // 悬停前诊断基线：B3 已断言无预览，这里只记 bar 高度（6px = 未悬停）
    const diag = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('[role="slider"]')].find(
        (el) => el.getBoundingClientRect().width > 100,
      )
      return { barH: bar ? bar.getBoundingClientRect().height : null }
    })
    console.log(`[acc] B4 diag1=${JSON.stringify(diag)}`)

    await hoverAt(0.25)
    let secA = null
    for (let i = 0; i < 60; i += 1) {
      secA = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="player-frame-preview"]')
        return el ? Number(el.getAttribute('data-sec')) : null
      })
      if (secA != null) break
      await delay(500)
      await hoverAt(0.25)
    }
    if (secA == null) {
      // 失败路径诊断：区分「清单 fetch 打到了 vite（SPA fallback 返 HTML）」
      // 与「pointermove 链路断了（barH 仍 6px）」两类根因
      const after = await page.evaluate(async () => {
        const bar = [...document.querySelectorAll('[role="slider"]')].find(
          (el) => el.getBoundingClientRect().width > 100,
        )
        const spriteEntry = performance
          .getEntriesByType('resource')
          .find((e) => e.name.includes('/sprite'))
        let pageSprite = null
        if (spriteEntry) {
          try {
            const r = await fetch(spriteEntry.name)
            const body = await r.text()
            pageSprite = {
              status: r.status,
              json: body.trimStart().startsWith('{'),
              body: body.slice(0, 120),
            }
          } catch (e) {
            pageSprite = { error: String(e) }
          }
        }
        return {
          spriteFetched: !!spriteEntry,
          spriteUrl: spriteEntry ? spriteEntry.name : null,
          pageSprite,
          barH: bar ? bar.getBoundingClientRect().height : null,
          marks: document.querySelectorAll('[data-testid="player-timeline-mark"]').length,
          previewEl: !!document.querySelector('[data-testid="player-frame-preview"]'),
        }
      })
      console.log(`[acc] B4 diag2=${JSON.stringify(after)}`)
    }
    await hoverAt(0.75)
    await delay(400)
    const secB = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="player-frame-preview"]')
      return el ? Number(el.getAttribute('data-sec')) : null
    })
    const b4 = secA != null && secB != null && secB !== secA && Math.abs(secB - secA) > 5
    console.log(`[acc] B4 sec@25%=${secA} sec@75%=${secB} → ${b4 ? 'PASS' : 'FAIL'}`)

    const shot = path.join(OUT_DIR, 'bug657b-frame-preview.png')
    await page.screenshot(shot)
    console.log(`[shots] ${shot}`)

    const ok = b1 && b1b && b2 && b3 && b4
    console.log(ok
      ? 'PASS BUG-657B：雪碧图清单/图片/缓存命中 + 悬停帧预览随位置变化'
      : 'FAIL BUG-657B')
    process.exit(ok ? 0 : 1)
  } finally {
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e)
  process.exit(1)
})
