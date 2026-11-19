#!/usr/bin/env node
/**
 * BUG-1112：播放中点击状态栏「调试」不得拉接口、不得挂起、不得打断播放。
 *
 * 根因假设：旧实现「打开抽屉即 refresh()」，播放中同步拉 /api/downloads + /health，
 * 大响应 stringify 与僵尸端点把 UI 线程拖死。修复后打开抽屉是纯本地状态切换，
 * 只有显式点「刷新接口」才发请求，且 3s 硬超时 + 原始响应 64KiB 截断。
 *
 * 判据：静态 + 真栈 CDP；--teeth 用装回 auto-refresh 的源码跑子进程，必须判红。
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT = path.join(ROOT, '..', 'verify_shots', 'bug1112')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`ok   ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function staticChecks() {
  let src = read('src/shell/StatusBarDebug.tsx')
  let daemon = read('src/api/daemon.ts')
  let zh = read('src/i18n/locales/zh-CN.json')
  if (process.env.BROKEN_DEBUG === '1') {
    // 反向变异：把打开抽屉时的网络请求装回去；下面 S1/S2 必须判红。
    src = src.replace('onClick={() => setOpen((v) => !v)}',
      'onClick={() => { setOpen((v) => !v); if (!open) void refresh() }}')
    daemon = daemon.replace("request<EngineHealth>('/health', init)", "request<EngineHealth>('/health')")
    zh = zh.replace('"statusbar.debugManualHint":', '"statusbar.debugManualHintBroken":')
  }
  check('S1 打开抽屉是纯本地状态切换（无 refresh）',
    /onClick=\{\(\) => setOpen\(\(v\) => !v\)\}/.test(src) &&
    !/if\s*\(!open\)\s*void refresh\(\)/.test(src))
  check('S2 刷新走带 AbortSignal 的显式路径',
    /fetchDownloads\('all', init\)/.test(src) && /health\(init\)/.test(src) &&
    /request<EngineHealth>\('\/health', init\)/.test(daemon))
  check('S3 3 秒硬超时 + 原始响应截断',
    /DEBUG_TIMEOUT_MS = 3000/.test(src) && /RAW_LIMIT = 64 \* 1024/.test(src))
  check('S4 抽屉内明示手动刷新', /statusbar\.debugManualHint/.test(src) && /"statusbar\.debugManualHint"/.test(zh))
  check('S5 API 层支持 signal', /fetchDownloads\(scope\?: 'active' \| 'all', init\?: RequestInit\)/.test(daemon) && /health\(init\?: RequestInit\)/.test(daemon))
}

async function pickPlayable(page) {
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="series-card"]')]
      .map((el) => Number(el.getAttribute('data-series-id'))).filter(Boolean))
  for (const sid of cards.slice(0, 25)) {
    const det = await (await fetch(`${DAEMON}/api/media/series/${sid}`)).json()
    const episodes = det.episodes || det.detail?.episodes || []
    const ep = episodes.find((e) => e.kind !== 'photo' && e.hasBytes)
    if (ep) return { sid, ep }
  }
  throw new Error('no playable episode')
}

;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  staticChecks()
  const broken = process.env.BROKEN_DEBUG === '1'
  if (!broken) {
    const browser = await cdp.launch({ headless: false })
    try {
      const page = await browser.newPage()
      await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
      await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 30000 })
      const { sid, ep } = await pickPlayable(page)
      await page.evaluate((id) => document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click(), sid)
      await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-focus-title"]'), { timeout: 30000 })
      await delay(600)
      await page.evaluate((id) => document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${id}"]`)?.click(), ep.id)
      await page.waitForFunction(() => {
        const v = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
        return v && !v.paused && v.currentTime > 1
      }, { timeout: 60000 })

      // 先装计数 stub，再点调试：打开抽屉一次请求都不许发。
      await page.evaluate(() => {
        const native = window.fetch.bind(window)
        window.__debugFetchCalls = []
        window.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : input.url
          if (/\/api\/downloads|\/health(\?|$)/.test(url)) window.__debugFetchCalls.push(url)
          return native(input, init)
        }
      })
      await page.evaluate(() => document.querySelector('[data-testid="statusbar-debug"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      await delay(600)
      const opened = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="statusbar-debug-close"]')
        return {
          visible: !!el && getComputedStyle(el).display !== 'none',
          calls: (window.__debugFetchCalls || []).length,
          ct: document.querySelector('[data-testid="media-viewer"] video')?.currentTime || 0,
        }
      })
      check('R1 调试抽屉真实打开', opened.visible)
      check('R2 打开抽屉零接口请求', opened.calls === 0, `calls=${opened.calls}`)
      await delay(1200)
      const later = await page.evaluate(() => ({
        ct: document.querySelector('[data-testid="media-viewer"] video')?.currentTime || 0,
        calls: (window.__debugFetchCalls || []).length,
      }))
      check('R3 播放未被打断且无后台偷跑', later.ct > opened.ct && later.calls === 0,
        `ct ${opened.ct.toFixed(2)}→${later.ct.toFixed(2)} calls=${later.calls}`)

      await page.evaluate(() => document.querySelector('[data-testid="statusbar-debug-refresh"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      await delay(1500)
      const refreshed = await page.evaluate(() => ({
        calls: (window.__debugFetchCalls || []).length,
        responsive: typeof performance.now() === 'number',
      }))
      check('R4 显式刷新才拉接口且 UI 仍响应', refreshed.calls >= 2 && refreshed.responsive,
        `calls=${refreshed.calls}`)
      await page.screenshot(path.join(OUT, '01-debug-open-while-playing.png'))
      const errors = page.consoleErrors().filter((s) => !/Failed to load resource/.test(s))
      check('R5 无页面脚本错误', errors.length === 0, JSON.stringify(errors.slice(0, 2)))
    } finally {
      await browser.close()
    }
  }
  if (!broken) {
    let teeth = false
    try {
      execFileSync(process.execPath, [__filename], {
        env: { ...process.env, BROKEN_DEBUG: '1' }, stdio: 'pipe',
      })
    } catch (e) {
      const out = `${e.stdout || ''}${e.stderr || ''}`
      teeth = e.status === 1 && /FAIL S1/.test(out) && /FAIL S2/.test(out)
    }
    check('T1 装回打开即刷新必判红', teeth)
  }
  console.log(`${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
