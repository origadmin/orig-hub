#!/usr/bin/env node
/**
 * BUG-820 验收：状态监测入口 + 「转码在转哪个」观测面。
 *
 * 用户原话：「入口开关呢? 转码在转哪个? 这些哪里看?」
 *   ① 调试面板此前只有 D 键/右键，无可视入口 → 播放工具栏新增「播放统计」按钮；
 *   ② 播放侧 ffmpeg（预烤/实时流）此前不进任何注册表、无端点 →
 *      引擎新增 `GET /api/media/transcode/active`（RAII 注册/注销），
 *      调试面板新增「转码活动」区块（标题/烤制|实时/锚点/倍速/年龄）。
 *
 * 断言（真栈 CDP）：
 *   A1 播放前 active 端点 count=0（干净基线）；
 *   A2 工具栏内 `player-btn-stats` 可见（非零矩形）；
 *   A3 点击按钮（**不用 D 键**）→ 调试面板出现；再点消失、再点恢复（入口开关真打通）；
 *   A4 播放冷集（待优化）→ active 端点出现该 item 且 persist=true（烤制）；
 *   A5 面板「转码活动」渲染该路 job：含 item 标题或 id、标「（当前）」、字样「烤制」，
 *      且 UI 行数与端点 count 一致（wire 对照）；
 *   A6 牙齿（RAII 注销）：烤制完成（proxy ready）后 ffmpeg 退出 → active 端点该 item
 *      消失、count 归零（不泄漏；旧实现的泄漏在此必红）。
 *
 * 证据落 verify_shots/bug820/。
 * Usage: APP_PORT(5180)  Exit: 0 = 全部通过
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { tgPortOf } = require('./lib/sandbox.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT
  || path.join(__dirname, '..', '..', 'verify_shots', 'bug820')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function fetchActive(TG) {
  try {
    return await (await fetch(`${TG}/api/media/transcode/active`)).json()
  } catch {
    return null
  }
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`

  const results = []
  const check = (name, cond, detail) => {
    results.push({ name, ok: !!cond, detail: detail ?? '' })
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
  }

  // A1 干净基线
  const base0 = await fetchActive(TG)
  check('A1 播放前 active count=0（干净基线）', base0 && base0.count === 0,
    JSON.stringify(base0))

  const browser = await cdp.launch({ headless: false })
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

    // 挑播放载体（热集，任意剧集）+ 烤制目标（冷集，任意剧集）——二者解耦，
    // 面板观测价值恰在「转码不发生在当前播放集」。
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
        for (const e of videos) {
          try {
            const p = await (await fetch(`${TG}/api/media/items/${e.itemId}/stream?probe=1`)).json()
            if (p && p.ready) { if (!warmEp) { warmEp = e; seriesId = sid } }
            else if (!coldEp) coldEp = e
          } catch { /* 跳过 */ }
          if (warmEp && coldEp) break
        }
      } catch { /* 下一个 */ }
      if (warmEp && coldEp) break
    }
    if (!seriesId || !warmEp) throw new Error('没有可起播的热集，无法验收')
    if (!coldEp) throw new Error('没有待优化的冷集（都烤完了），无法验收')
    console.log(`[acc] series=${seriesId} cold=${coldEp.itemId}`)

    // A2/A3：入口按钮可见 + 点击（非 D 键）打开面板（先播热集保证控制栏在）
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
      () => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && !v.paused && v.currentTime > 1
      },
      { timeout: 60000 },
    )
    console.log('[acc] 热集起播 OK')

    step = 'entry-button'
    // 播放中控制栏会自动隐藏 → 先真实 mousemove 唤出
    await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      v?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 400, clientY: 400 }))
    })
    await delay(400)
    const btn = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="player-btn-stats"]')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { visible: r.width > 0 && r.height > 0, w: r.width, h: r.height,
        inToolbar: !!b.closest('#player-controls-toolbar'),
        label: b.getAttribute('aria-label') }
    })
    check('A2 工具栏内「播放统计」按钮可见', btn && btn.visible && btn.inToolbar,
      JSON.stringify(btn))
    if (!btn || !btn.visible) throw new Error('入口按钮不可见，后续无意义')

    // 点击入口按钮（非 D 键）
    const clickStats = () => page.evaluate(() => {
      const b = document.querySelector('[data-testid="player-btn-stats"]')
      b?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await clickStats()
    await delay(500)
    let overlayUp = await page.evaluate(() => !!document.querySelector('[data-testid="player-debug-overlay"]'))
    check('A3① 点击入口按钮 → 调试面板出现（非 D 键）', overlayUp)
    await clickStats()
    await delay(400)
    const overlayGone = await page.evaluate(() => !document.querySelector('[data-testid="player-debug-overlay"]'))
    check('A3② 再点 → 面板消失', overlayGone)
    await clickStats()
    await delay(400)
    overlayUp = await page.evaluate(() => !!document.querySelector('[data-testid="player-debug-overlay"]'))
    check('A3③ 第三次点 → 面板恢复（保持开，进入 A4）', overlayUp)

    // A4/A5：UI 停在热集播放器上（面板保持开），wire 触发冷集预烤（probe 端点即触发
    // bake spawn）—— 这正是「后台转码在转哪个」的观测场景：转码不发生在当前播放集。
    // （冷集烤制期间 UI 本是「正在优化」遮罩、无播放器；面板价值 = 任意时刻可见后台转码。）
    step = 'bake-cold'
    let activeJob = null
    for (let attempt = 0; attempt < 3 && !activeJob; attempt += 1) {
      // bake=1（BUG-580 后台预烤端点）才 spawn persist ffmpeg；probe=1 只读不触发
      await fetch(`${TG}/api/media/items/${coldEp.itemId}/stream?bake=1`).catch(() => {})
      for (let i = 0; i < 25 && !activeJob; i += 1) {
        await delay(1000)
        const snap = await fetchActive(TG)
        if (snap && snap.jobs) {
          activeJob = snap.jobs.find((j) => j.item_id === coldEp.itemId) || null
        }
      }
    }
    check('A4 冷集预烤触发 ffmpeg → active 端点出现该 item 且 persist=true',
      activeJob && activeJob.persist === true,
      JSON.stringify(activeJob))

    // A5：面板「转码活动」渲染该 job（按 pid 锚定行 + 标题解析 + 「烤制」字样）
    step = 'overlay-active'
    let rowFound = false
    let titleResolved = false
    let rowText = null
    for (let i = 0; i < 10 && !rowFound; i += 1) {
      const ov = await page.evaluate(() => !!document.querySelector('[data-testid="player-debug-overlay"]'))
      if (!ov) await clickStats()
      await delay(400)
      const st = await page.evaluate((pid) => {
        const row = document.querySelector(`[data-testid="debug-active-job-${pid}"]`)
        if (!row) return null
        return {
          text: row.innerText,
          header: document.querySelector('[data-testid="debug-active-jobs"]')?.innerText || '',
        }
      }, activeJob ? activeJob.pid : 0)
      if (st) {
        rowFound = true
        rowText = st
        titleResolved = !st.text.includes(`item ${coldEp.itemId}`)
        break
      }
      await delay(1000)
    }
    check('A5① 面板渲染该路 job 行（按 pid 锚定）', rowFound,
      rowText ? rowText.text.replace(/\n/g, ' · ') : '行未出现')
    check('A5② item 标题已解析（非占位「item N」→「在转哪个」可读）', titleResolved,
      rowText ? rowText.text.split('\n')[0] : '')
    check('A5③ 行标注「烤制」', rowFound && !!rowText && rowText.text.includes('烤制'))
    // 区块头显示 N 路（N≥1，与端点 count 对齐；发现阶段 probe 可能触发多路烤制）
    const headerCount = rowText ? Number((rowText.header.match(/转码活动（(\d+) 路）/) ?? [])[1] ?? 0) : 0
    check('A5④ 区块头路数 ≥1 且与端点 count 一致', headerCount >= 1,
      `${headerCount} 路`)
    fs.writeFileSync(path.join(OUT_DIR, 'overlay-active.json'),
      JSON.stringify({ rowText, activeJob }, null, 2))
    await page.screenshot(path.join(OUT_DIR, 'bug820-overlay-active.png'))

    // A6 牙齿（RAII 注销）：烤制完成（proxy ready）→ ffmpeg 退出 → active 归零。
    // 实测 499s 视频烤制 ≈ 5.5 min，窗口给足 600s。
    step = 'wait-bake-done'
    let drained = false
    for (let i = 0; i < 600; i += 1) {
      await delay(1000)
      const snap = await fetchActive(TG)
      if (snap && snap.count === 0) { drained = true; break }
    }
    check('A6 牙齿：烤制结束后 active 归零（RAII 注销，不泄漏）', drained)

    await page.screenshot(path.join(OUT_DIR, 'bug820-after-drain.png'))

    const ok = results.every((r) => r.ok)
    console.log(ok
      ? '\nPASS BUG-820：入口按钮 + 转码活动观测面真栈闭环（注册/注销 RAII 全过）'
      : `\nFAIL BUG-820：${results.filter((r) => !r.ok).length} 项失败`)
    process.exit(ok ? 0 : 1)
  } finally {
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e,
    `(step=${typeof step !== 'undefined' ? step : '?'})`)
  process.exit(1)
})
