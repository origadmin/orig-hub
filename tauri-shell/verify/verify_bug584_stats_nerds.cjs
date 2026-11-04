#!/usr/bin/env node
/**
 * BUG-584 验收：播放调试面板 = YouTube「Stats for Nerds」完整形态。
 *
 * 真栈（daemon+orig-tg+vite）真实播放一条视频，按 D 键唤出调试叠层，断言：
 *   A1 按 D 后叠层出现（`player-debug-overlay`）；
 *   A2 「实时 fps」为 >0 的数字（rVFC 采样真实在跑 —— 旧面板无此行，装回旧版必败）；
 *   A3 「帧间隔 p50/90/99」为 ms 数字；
 *   A4 「流模式」已解析（proxy 静态代理 / part 生成中 / none 实时冷转码，非「…」）；
 *   A5 「缓冲区间」时间轴条在场（dur>0 时渲染）；
 *   A6 「丢帧/秒」sparkline（≥2 个 tick 后出现）；
 *   A7 「供给速率」在 seek 后出现非「—」读数（buffered 末端增长 ÷ 墙钟秒）；
 *   A8 ffmpeg 服务端信息五行在场（启用/硬解/硬编/生效/来源）；
 *   A9 牙齿：再按 D 叠层消失、再按恢复（真实开关，非恒显）。
 *
 * 证据落 verify_shots/bug584/（overlay 截图 + 文本快照）。
 *
 * Usage: APP_PORT(5180)  Exit: 0 = 全部通过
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
const OUT_DIR = process.env.ORIG_VERIFY_OUT
  || path.join(__dirname, '..', '..', 'verify_shots', 'bug584')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`

  // headful：rVFC 帧回调依赖真实合成帧，headless 下可能不产出 → 用真窗口采样
  const browser = await cdp.launch({ headless: false })
  let step = 'init'
  const results = []
  const check = (name, cond, detail) => {
    results.push({ name, ok: !!cond, detail: detail ?? '' })
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
  }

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

    // 挑一条热集（stream probe ready → 起播快、有确定 duration，缓冲条可渲染）
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="series-card"]')]
        .map((el) => Number(el.getAttribute('data-series-id')))
        .filter(Boolean),
    )
    let seriesId = 0
    let warmEp = null
    for (const sid of cards.slice(0, 10)) {
      try {
        const res = await (await fetch(`${TG}/api/media/series/${sid}`)).json()
        const det = res.series ? res : res.detail || res
        const eps = det.episodes || []
        for (const e of eps.filter((x) => x.kind !== 'photo' && (x.sources || []).some((s) => s.hasBytes))) {
          const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
          if (p && p.ready) { warmEp = e; seriesId = sid; break }
        }
      } catch { /* 下一个 */ }
      if (warmEp) break
    }
    if (!seriesId || !warmEp) throw new Error('没有找到热集（stream ready）无法验收调试面板')
    console.log(`[acc] series=${seriesId} warm=${warmEp.itemId}`)

    // 打开并起播
    step = 'open-play'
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
      () => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && !v.paused && v.currentTime > 1
      },
      { timeout: 60000 },
    )
    console.log('[acc] 热集起播 OK')

    // 按 D：容器聚焦 + keydown（处理器要求播放器聚焦且目标非输入框）
    step = 'press-d'
    await page.evaluate(() => {
      const container = document.querySelector('[data-testid="media-viewer"] [tabindex="0"]')
      if (container) container.focus()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="player-debug-overlay"]'),
      { timeout: 3000 },
    ).catch(() => {})
    const overlayUp = await page.evaluate(() => !!document.querySelector('[data-testid="player-debug-overlay"]'))
    check('A1 按 D 后调试叠层出现', overlayUp)
    if (!overlayUp) throw new Error('叠层未出现，后续断言无意义')

    // 等采样攒够（≥3 个 1s tick + 2.5s 流模式探测）
    await delay(6000)

    const readOverlay = () => page.evaluate(() => {
      const el = document.querySelector('[data-testid="player-debug-overlay"]')
      if (!el) return null
      const rows = {}
      for (const div of el.querySelectorAll(':scope > div.flex')) {
        const k = div.querySelector('span')?.textContent || ''
        const val = div.querySelector('span.font-mono')?.textContent || div.children[1]?.textContent || ''
        if (k) rows[k] = val
      }
      return {
        text: el.innerText,
        rows,
        hasBufferBar: el.innerText.includes('缓冲区间'),
        hasSparkline: !!el.querySelector('svg[aria-label="dropped frames per second"]'),
      }
    })

    let ov = await readOverlay()
    if (!ov) throw new Error('叠层读取失败')

    // A2/A3 fps 与帧间隔
    const fpsVal = ov.rows['实时 fps'] || ''
    const fpsNum = Number.parseFloat(fpsVal)
    check('A2 实时 fps 为 >0 数字（rVFC 真采样）', Number.isFinite(fpsNum) && fpsNum > 0,
      `实时 fps=${fpsVal}`)
    const gapsVal = ov.rows['帧间隔 p50/90/99'] || ''
    check('A3 帧间隔分位为 ms 数字', /\d+(\.\d+)?\/\d+(\.\d+)?\/\d+(\.\d+)? ms/.test(gapsVal),
      `值=${gapsVal}`)

    // A4 流模式已解析
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="player-debug-overlay"]')
      return el && /proxy 静态代理|part 生成中|none 实时冷转码/.test(el.innerText)
    }, { timeout: 8000 }).catch(() => {})
    ov = await readOverlay()
    const modeVal = ov.rows['流模式'] || ''
    check('A4 流模式已解析（非「…」）', modeVal !== '' && modeVal !== '…', `流模式=${modeVal}`)

    // A5 缓冲区间条
    check('A5 缓冲区间时间轴条在场', ov.hasBufferBar && ov.text.includes('缓冲区间'))

    // A6 丢帧 sparkline（等最多 15s 攒 2+ tick）
    let sparkSeen = false
    for (let i = 0; i < 15 && !sparkSeen; i += 1) {
      sparkSeen = await page.evaluate(() =>
        !!document.querySelector('[data-testid="player-debug-overlay"] svg[aria-label="dropped frames per second"]'))
      if (!sparkSeen) await delay(1000)
    }
    check('A6 丢帧/秒 sparkline 在场', sparkSeen)

    // A7 供给速率：buffered 末端增长 ÷ 墙钟秒。
    // 热集 = 本地静态代理：若整段已缓冲则末端永不增长（速率真不可观测），
    // 所以两级策略——①大跳到已缓冲区外；②仍无读数则切冷集（live 转码流末端持续增长，即 YouTube 语义场景）。
    step = 'seek-for-supply'
    const supplyPoll = async (ms, interval = 1000) => {
      const deadline = Date.now() + ms
      let val = '—'
      while (Date.now() < deadline) {
        await delay(interval)
        const cur = await readOverlay()
        val = cur?.rows['供给速率'] || '—'
        if (val && val !== '—') break
      }
      return val
    }
    let supplyVal = '—'
    const jumpInfo = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      if (!v || v.buffered.length === 0) return null
      const end = v.buffered.end(v.buffered.length - 1)
      const target = Math.min(v.duration - 1, Math.max(end, v.currentTime) + Math.max(30, (v.duration - end) / 2))
      if (target <= end) return { covered: true, end, duration: v.duration }
      v.currentTime = target
      return { covered: false, end, duration: v.duration, target }
    })
    console.log('[acc] A7 jump:', JSON.stringify(jumpInfo))
    if (jumpInfo && !jumpInfo.covered) {
      supplyVal = await supplyPoll(8000)
    }
    if (supplyVal === '—') {
      // 回退：切冷集（probe not ready 且有字节），live 转码流缓冲末端持续增长
      console.log('[acc] A7 热集上不可观测，回退冷集（live 流）')
      step = 'cold-episode'
      let coldEp = null
      try {
        const res = await (await fetch(`${TG}/api/media/series/${seriesId}`)).json()
        const det = res.series ? res : res.detail || res
        for (const e of (det.episodes || []).filter(
          (x) => x.kind !== 'photo' && (x.sources || []).some((s) => s.hasBytes) && x.itemId !== warmEp.itemId,
        )) {
          const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
          if (!(p && p.ready)) { coldEp = e; break }
        }
      } catch { /* 尽力而为 */ }
      if (coldEp) {
        await page.evaluate(() => document.querySelector('[data-testid="viewer-tab-list"]')?.click())
        let rowReady = false
        for (let i = 0; i < 40 && !rowReady; i += 1) {
          rowReady = await page.evaluate(
            (itemId) => !!document.querySelector(`[data-testid="episode-list-item-${itemId}"]`),
            coldEp.itemId,
          )
          if (!rowReady) await delay(250)
        }
        if (!rowReady) throw new Error('选集列表里找不到冷集')
        await page.evaluate((itemId) => {
          document.querySelector(`[data-testid="episode-list-item-${itemId}"]`)?.click()
        }, coldEp.itemId)
        await page.waitForFunction(
          () => {
            const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
            return v && !v.paused && v.currentTime > 0.5
          },
          { timeout: 150000 },
        ).catch(() => {})
        // 换集 = VideoPlayer 重挂，debug 复位 → 重新聚焦按 D
        await page.evaluate(() => {
          const container = document.querySelector('[data-testid="media-viewer"] [tabindex="0"]')
          if (container) container.focus()
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
        })
        await page.waitForFunction(
          () => !!document.querySelector('[data-testid="player-debug-overlay"]'),
          { timeout: 3000 },
        ).catch(() => {})
        supplyVal = await supplyPoll(30000)
        console.log(`[acc] A7 cold=${coldEp.itemId} supply=${supplyVal}`)
      } else {
        console.log('[acc] A7 本剧集无第二集可做 live 观测')
      }
    }
    check('A7 供给速率有读数（× 实时）', supplyVal !== '—', `供给速率=${supplyVal}`)

    // 大跳后可能贴着片尾 → 拨回中部，避免播完触发连播推进干扰 A8/A9
    await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      if (v && Number.isFinite(v.duration)) {
        v.currentTime = Math.min(Math.max(15, v.currentTime), v.duration / 2)
        if (v.paused) v.play().catch(() => {})
      }
    })
    await delay(1000)

    // A8 ffmpeg 五行
    ov = await readOverlay()
    const ffRows = ['ffmpeg', '硬解', '硬编', '生效', '来源'].filter((k) => k in (ov?.rows || {}))
    check('A8 ffmpeg 服务端信息五行在场', ffRows.length === 5, `有 ${ffRows.length}/5`)

    // 证据快照（在隐藏前抓）
    const finalOv = await readOverlay()
    fs.writeFileSync(path.join(OUT_DIR, 'overlay-text.json'), JSON.stringify(finalOv, null, 2))
    await page.screenshot(path.join(OUT_DIR, 'bug584-stats-overlay.png'))

    // A9 牙齿：再按 D → 消失；再按 → 恢复（每次按键前重聚焦点）
    const pressD = () => page.evaluate(() => {
      const container = document.querySelector('[data-testid="media-viewer"] [tabindex="0"]')
      if (container) container.focus()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
    })
    await pressD()
    await delay(600)
    const overlayGone = await page.evaluate(() => !document.querySelector('[data-testid="player-debug-overlay"]'))
    check('A9 牙齿① 再按 D 叠层消失（真实开关）', overlayGone)
    await page.screenshot(path.join(OUT_DIR, 'bug584-overlay-hidden.png'))
    await pressD()
    await delay(600)
    const overlayBack = await page.evaluate(() => !!document.querySelector('[data-testid="player-debug-overlay"]'))
    check('A9 牙齿② 第三次按 D 叠层恢复', overlayBack)

    const ok = results.every((r) => r.ok)
    console.log(ok
      ? `\nPASS BUG-584：Stats-for-Nerds 全字段真栈可见（fps/帧间隔/流模式/缓冲条/sparkline/供给速率/ffmpeg），开关可切换`
      : `\nFAIL BUG-584：${results.filter((r) => !r.ok).length} 项失败`)
    process.exit(ok ? 0 : 1)
  } finally {
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e,
    `(step=${typeof step !== 'undefined' ? step : '?'})`)
  process.exit(1)
})
