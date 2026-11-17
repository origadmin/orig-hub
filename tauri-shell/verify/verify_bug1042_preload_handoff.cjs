#!/usr/bin/env node
/**
 * BUG-1042 连播预载接管：真栈有界验收（需 dev 5180 + daemon 19786）。
 *
 * 判据不是"有预载元素"，而是**换集瞬间主 <video> 已持有下一集缓冲**：
 *   - 主槽在 idx 变化的第一个采样点 buffered 覆盖新集首个可播起点（item 2315 = 378s）
 *   - 从 idx 变化到真正续播的 paused 窗口 < 300ms
 *
 * `--teeth`：子进程清空空闲槽 src（强制冷启动），必须 FAIL + exit 1。
 *
 * BUG-1048：夹具补上 `streamSrc`，强制走真实「带格式探测」路径；旧实现会在
 * 切段时因 fmt 未定卸载播放器，H10/H11（进度圈恒 0）必红。
 */
'use strict'

const net = require('node:net')
const { spawnSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const VIDEO = '[data-testid="media-viewer"] video:not([data-testid="next-episode-preload"])'
// BUG-1048：给三集打 streamSrc 以走真实格式探测路径；链首 2320 是 HEVC，
// 不给 streamSrc 以免按 BUG-1047 A 走「需兼容副本」分支（本脚本只验接管）。
const ITEMS = [
  { id: 2320, duration: 590, stream: false }, { id: 2316, duration: 672, stream: true },
  { id: 2315, duration: 758, stream: true }, { id: 2616, duration: 677, stream: true },
]
const FIRST_PLAYABLE = 378

/** 连播回绕：末集没有 nextUp，循环目标必须是链首且预载槽命中（BUG-1042 §回片头）。 */
/** BUG-1049：网络层计数转换入队请求；播放/切段/回绕必须为 0。 */
async function installTranscodeProbe(page) {
  await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.__transcodePosts = [];
      const of = window.fetch;
      window.fetch = function (...a) {
        const u = String((a[0] && (a[0].url || a[0])) || '');
        const m = String((a[1] && a[1].method) || 'GET').toUpperCase();
        if (/\\/api\\/media\\/transcode\\/jobs(?:\\?|$)/.test(u) && m === 'POST') {
          window.__transcodePosts.push({ url: u, at: Date.now() });
        }
        return of.apply(this, a);
      };
    })()`,
  }, { sessionId: page.sessionId })
}

async function measureWrap(page, breakPreload) {
  await page.goto(APP)
  await page.waitForFunction(() => !!window.__origStore, { timeout: 30000, intervalMs: 200 })
  await page.evaluate(({ daemon, items }) => window.__origStore.getState().openViewer({
    items: items.map((it) => ({
      key: `media-${it.id}`, chatId: 0, messageId: it.id, kind: 'video',
      caption: `wrap ${it.id}`, description: null,
      src: `${daemon}/api/media/items/${it.id}/raw`,
      ...(it.stream ? { streamSrc: `${daemon}/api/media/items/${it.id}/stream` } : {}),
      poster: null, episodeNo: null, seriesId: 1077,
      duration: it.duration, hasBytes: true,
    })),
    index: 3, title: 'BUG-1042 wrap probe', continuous: true,
  }), { daemon: DAEMON, items: ITEMS })
  await page.waitForFunction((sel) => {
    const v = document.querySelector(sel)
    return !!v && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 1
  }, { timeout: 20000, intervalMs: 200, args: [VIDEO] })
  await page.evaluate(() => {
    const h = document.querySelector('[data-testid="media-viewer"]')
    if (h) h.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="player-loop"]'), { timeout: 5000, intervalMs: 100 })
  await page.evaluate((sel) => {
    document.querySelectorAll('[data-testid="media-viewer"] video').forEach((x) => { x.muted = true })
    const v = document.querySelector(sel)
    v.muted = true
    const b = document.querySelector('[data-testid="player-loop"]')
    if (b && b.getAttribute('data-active') !== '1') b.click()
  }, VIDEO)
  await page.waitForFunction(() => document.querySelector('[data-testid="player-loop"]')?.getAttribute('data-active') === '1', { timeout: 5000, intervalMs: 100 })
  await new Promise((r) => setTimeout(r, 3000))
  const pre = await page.evaluate(() => {
    const p = document.querySelector('[data-testid="media-viewer"] video[data-testid="next-episode-preload"]')
      || document.querySelector('[data-slot="a"]')
    if (!p) return null
    const b = p.buffered
    return { ready: p.readyState, bufEnd: b.length ? +b.end(b.length - 1).toFixed(2) : 0,
      src: (p.currentSrc || p.src) }
  })
  if (breakPreload) {
    await page.evaluate(() => {
      document.querySelectorAll('[data-testid="media-viewer"] video').forEach((x) => {
        x.removeAttribute('src'); x.load()
      })
    })
  }
  await page.evaluate(async (sel) => {
    const v = document.querySelector(sel)
    v.currentTime = 179.5
    try { await v.play() } catch (_e) { /* ignore */ }
  }, VIDEO)

  const t0 = Date.now()
  let wrappedMs = null, firstAfter = null, resumedMs = null, spinnerFrames = 0
  for (let i = 0; i < 160; i++) {
    await new Promise((r) => setTimeout(r, 50))
    const s = await page.evaluate((sel) => {
      const v = document.querySelector(sel)
      const b = v ? v.buffered : null
      return v ? { idx: window.__origStore.getState().viewer?.index,
        t: +v.currentTime.toFixed(2), paused: v.paused, ready: v.readyState,
        bufEnd: b && b.length ? +b.end(b.length - 1).toFixed(2) : 0,
        hold: document.querySelectorAll('[data-testid="player-buffering"]').length } : null
    }, VIDEO)
    if (!s) continue
    if (s.hold > 0) spinnerFrames++
    if (s.idx === 0 && wrappedMs == null) { wrappedMs = Date.now() - t0; firstAfter = s }
    if (wrappedMs != null && s.paused === false && s.t >= 429 && s.t < 440) { resumedMs = Date.now() - t0; break }
  }
  const errs = (await page.consoleErrors()).filter((x) => !x.includes('favicon'))
  return { pre, wrappedMs, firstAfter,
    remounted: Boolean(firstAfter && firstAfter.ready === 0),
    pausedWindowMs: resumedMs != null ? resumedMs - wrappedMs : null,
    spinnerFrames,
    transcodePosts: await page.evaluate(() => window.__transcodePosts || []),
    errs: [...new Set(errs)].slice(0, 3) }
}

function devUp() {
  return new Promise((resolve) => {
    const s = net.connect(5180, '127.0.0.1')
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.once('error', () => resolve(false))
    s.setTimeout(800, () => { s.destroy(); resolve(false) })
  })
}

async function measure(page, breakPreload) {
  await page.goto(APP)
  await page.waitForFunction(() => !!window.__origStore, { timeout: 30000, intervalMs: 200 })
  await page.evaluate(({ daemon, items }) => window.__origStore.getState().openViewer({
    items: items.map((it) => ({
      key: `media-${it.id}`, chatId: 0, messageId: it.id, kind: 'video',
      caption: `probe ${it.id}`, description: null,
      src: `${daemon}/api/media/items/${it.id}/raw`,
      ...(it.stream ? { streamSrc: `${daemon}/api/media/items/${it.id}/stream` } : {}),
      poster: null, episodeNo: null, seriesId: 1077,
      duration: it.duration, hasBytes: true,
    })),
    index: 1, title: 'BUG-1042 handoff probe', continuous: true,
  }), { daemon: DAEMON, items: ITEMS })
  await page.waitForFunction((sel) => {
    const v = document.querySelector(sel)
    return !!v && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 1
  }, { timeout: 20000, intervalMs: 200, args: [VIDEO] })
  // 预热空闲槽（真实场景用户看完整集，远不止 3s）
  await new Promise((r) => setTimeout(r, 3000))
  const pre = await page.evaluate(() => {
    const p = document.querySelector('[data-testid="media-viewer"] video[data-testid="next-episode-preload"]')
      || document.querySelector('[data-slot="b"]')
    if (!p) return null
    const b = p.buffered
    return { ready: p.readyState, bufEnd: b.length ? +b.end(b.length - 1).toFixed(2) : 0,
      src: (p.currentSrc || p.src) }
  })
  if (breakPreload) {
    await page.evaluate(() => {
      const p = document.querySelector('[data-slot="b"]')
      if (p) { p.removeAttribute('src'); p.load() }
    })
  }
  await page.evaluate(async (sel) => {
    document.querySelectorAll('[data-testid="media-viewer"] video').forEach((x) => { x.muted = true })
    const v = document.querySelector(sel)
    v.muted = true
    v.currentTime = 112.5
    try { await v.play() } catch (_e) { /* ignore */ }
  }, VIDEO)

  const t0 = Date.now()
  let switchMs = null
  let firstAfter = null
  let resumedMs = null
  let spinnerFrames = 0
  for (let i = 0; i < 160; i++) {
    await new Promise((r) => setTimeout(r, 50))
    const s = await page.evaluate((sel) => {
      const v = document.querySelector(sel)
      const b = v ? v.buffered : null
      return v ? {
        idx: window.__origStore.getState().viewer?.index,
        t: +v.currentTime.toFixed(2), paused: v.paused, ready: v.readyState,
        bufEnd: b && b.length ? +b.end(b.length - 1).toFixed(2) : 0,
        hold: document.querySelectorAll('[data-testid="player-buffering"]').length,
      } : null
    }, VIDEO)
    if (!s) continue
    if (s.hold > 0) spinnerFrames++
    if (s.idx === 2 && switchMs == null) { switchMs = Date.now() - t0; firstAfter = s }
    if (switchMs != null && s.paused === false && s.t >= FIRST_PLAYABLE) {
      resumedMs = Date.now() - t0
      break
    }
  }
  const errs = (await page.consoleErrors()).filter((x) => !x.includes('favicon'))
  return { pre, switchMs, firstAfter, pausedWindowMs: resumedMs != null ? resumedMs - switchMs : null,
    spinnerFrames,
    transcodePosts: await page.evaluate(() => window.__transcodePosts || []),
    errs: [...new Set(errs)].slice(0, 3) }
}

async function run(breakPreload) {
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await installTranscodeProbe(page)
    return {
      forward: await measure(page, breakPreload),
      wrap: await measureWrap(page, breakPreload),
    }
  } finally { await browser.close() }
}

;(async () => {
  if (!(await devUp())) { console.log('SKIP: dev 5180 未启动'); process.argv.push('--skip') }
  if (process.argv.includes('--skip')) process.exit(0)

  if (process.argv.includes('--teeth')) {
    const child = spawnSync(process.execPath, [__filename, '--break-preload'], { encoding: 'utf8' })
    const out = child.stdout || ''
    console.log(out.trim())
    if (child.status === 0) {
      console.error('FAIL: 强制冷启动后仍判绿 —— 验收无牙')
      process.exit(1)
    }
    console.log('ok   强制冷启动被判红（exit 1）—— 验收有牙')
    console.log('verify_bug1042_preload_handoff --teeth: OK')
    process.exit(0)
  }

  const r = await run(process.argv.includes('--break-preload'))
  const f = r.forward
  const w = r.wrap
  console.log('[forward] preload:', JSON.stringify(f.pre), 'switch:', f.switchMs,
    'ms; first:', JSON.stringify(f.firstAfter), 'paused:', f.pausedWindowMs, 'ms; spinnerFrames:', f.spinnerFrames,
    'transcodePosts:', f.transcodePosts.length)
  console.log('[wrap]    preload:', JSON.stringify(w.pre), 'wrapped:', w.wrappedMs,
    'ms; first:', JSON.stringify(w.firstAfter), 'paused:', w.pausedWindowMs, 'ms; spinnerFrames:', w.spinnerFrames,
    'transcodePosts:', w.transcodePosts.length)
  console.log('consoleErrors:', f.errs.length + w.errs.length, JSON.stringify([...f.errs, ...w.errs]))

  const checks = [
    ['H1 换集确实发生', f.switchMs != null],
    ['H2 预载目标就是下一集 raw URL', Boolean(f.pre && /2315\/raw/.test(f.pre.src || ''))],
    ['H3 接管瞬间主元素已持有缓冲', Boolean(f.firstAfter && f.firstAfter.bufEnd >= FIRST_PLAYABLE)],
    ['H4 换集 paused 窗口 < 300ms', f.pausedWindowMs != null && f.pausedWindowMs < 300],
    ['H5 回绕确实发生（index→0）', w.wrappedMs != null],
    ['H6 末集预载目标是链首且已缓冲', Boolean(w.pre && /2320\/raw/.test(w.pre.src || '') && w.pre.ready >= 2)],
    ['H7 回绕走槽位接管而非重挂载（首采样 readyState>0、落可播起点）', Boolean(w.firstAfter && !w.remounted && w.firstAfter.t >= 429)],
    ['H8 回绕 paused 窗口 < 300ms', w.pausedWindowMs != null && w.pausedWindowMs < 300],
    ['H9 零控制台错误', f.errs.length === 0 && w.errs.length === 0],
    ['H10 换段窗口无 player-buffering 进度圈（BUG-1048）', f.spinnerFrames === 0],
    ['H11 回绕窗口无 player-buffering 进度圈（BUG-1048）', w.spinnerFrames === 0],
    ['H12 换集窗口零转码入队（BUG-1049）', f.transcodePosts.length === 0],
    ['H13 回绕窗口零转码入队（BUG-1049）', w.transcodePosts.length === 0],
  ]
  let failed = 0
  for (const [name, ok] of checks) {
    console.log(ok ? `ok   ${name}` : `FAIL ${name}`)
    if (!ok) failed++
  }
  if (failed) { console.error(`verify_bug1042_preload_handoff: ${checks.length - failed}/${checks.length} FAIL`); process.exit(1) }
  console.log(`verify_bug1042_preload_handoff: ${checks.length}/${checks.length} OK`)
})().catch((e) => { console.error('VERIFY_FAIL', e.stack || e); process.exit(1) })
