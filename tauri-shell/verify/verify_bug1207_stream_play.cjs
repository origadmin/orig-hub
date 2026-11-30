#!/usr/bin/env node
'use strict'
/**
 * BUG-1207 根因 B 取证/验收：在线流点播必须真解码，且准备阶段不得把渲染进程拖死。
 *
 * 用户本轮事实：shell-client.log 会话 smx360flexyos —— /play?id=16777&ep=1
 * video.src → video.waiting readyState=0/seekableEnd=null 持续 29s → 无首帧卸载。
 * 本脚本从真 UI 点击开始抓 /prepare /play /preview 的 wire 时序 + video 解码时间线。
 *
 * Usage: node tauri-shell/verify/verify_bug1207_stream_play.cjs
 * Exit 0=全绿; 2=断言失败; 1=环境致命错误
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP = 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '../verify_shots/bug1207-stream-play')
const MAIN_VIDEO = '[data-testid="media-viewer"] video:not([data-testid="next-episode-preload"])'
fs.mkdirSync(OUT, { recursive: true })

let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

;(async () => {
  const browser = await cdp.launch({ headless: false })
  const ev = { startedAt: new Date().toISOString(), wire: [], video: [] }
  let page
  try {
    page = await browser.newPage()
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const watch = /\/(prepare|play|preview|api\/plugin\/stream-ingest)/
    page.conn.on('Network.responseReceived', (p) => {
      const u = p.response?.url || ''
      if (watch.test(u)) {
        ev.wire.push({ url: u.slice(0, 160), status: p.response.status, type: p.response.mimeType || '', at: Date.now() })
      }
    })
    page.conn.on('Network.loadingFailed', (p) => {
      ev.wire.push({ url: '(failed)', error: p.errorText, at: Date.now() })
    })

    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0, {
      timeout: 30000, intervalMs: 200,
    })
    const picked = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="plugin-card"]')]
      for (let i = 0; i < cards.length; i += 1) {
        const raw = (cards[i].querySelector('[data-testid="plugin-card-meta-episodeCount"]')?.textContent || '')
        if (Number(raw.replace(/[^\d]/g, '').trim()) > 1) return { index: i }
      }
      return null
    })
    check('R0 找到真实多集剧', !!picked, JSON.stringify(picked))
    if (!picked) throw new Error('no multi-episode fixture')

    const clickedAt = Date.now()
    await page.evaluate((idx) => {
      const card = document.querySelectorAll('[data-testid="plugin-card"]')[idx]
      const play = card.querySelector('[data-testid="plugin-action-play"]') ||
        card.querySelector('[data-testid="plugin-action-prepare"]')
      play?.click()
    }, picked.index)

    // 观察 20 秒：video 的 readyState/videoWidth 时间线（用户报的是 29s 无首帧）
    const deadline = Date.now() + 20000
    let decoded = false
    while (Date.now() < deadline) {
      const snap = await page.evaluate((sel) => {
        const v = document.querySelector(sel)
        return v ? { readyState: v.readyState, w: v.videoWidth, h: v.videoHeight, err: v.error?.code || 0, net: v.networkState, t: v.currentTime } : null
      }, MAIN_VIDEO)
      if (snap) ev.video.push({ ...snap, at: Date.now() - clickedAt })
      if (snap && snap.readyState >= 2 && snap.w > 0) { decoded = true; break }
      await new Promise((r) => setTimeout(r, 1000))
    }
    check('R1 在线流点播真解码（readyState>=2 && videoWidth>0）', decoded,
      `video samples=${ev.video.length} last=${JSON.stringify(ev.video[ev.video.length - 1] || null)}`)

    const bad = ev.wire.filter((w) => w.status >= 400 || w.error)
    check('R2 播放链路无 4xx/5xx wire', bad.length === 0, JSON.stringify(bad.slice(0, 5)))
    check('R3 /play 或 /preview 命中真实字节', ev.wire.some((w) => /\/(play|preview)/.test(w.url) && (w.status === 200 || w.status === 206 || w.status === 302)),
      JSON.stringify(ev.wire.filter((w) => /\/(play|preview)/.test(w.url)).slice(0, 6)))
    const errors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !x.includes('/favicon.ico'))
    check('R4 无页面脚本错误', errors.length === 0, JSON.stringify(errors.slice(0, 5)))
    await page.screenshot(path.join(OUT, 'stream-play.png'))
  } catch (e) {
    console.error('FATAL', e && e.stack ? e.stack : e)
    fail += 1
  } finally {
    await browser.close().catch(() => {})
    ev.finishedAt = new Date().toISOString()
    fs.writeFileSync(path.join(OUT, 'wire.json'), JSON.stringify(ev, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1207_stream_play - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 2)
})()
