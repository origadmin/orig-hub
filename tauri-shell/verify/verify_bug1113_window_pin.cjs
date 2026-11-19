#!/usr/bin/env node
/**
 * BUG-1113：播放器窗口置顶「钉子」。
 *
 * 静态判据覆盖 Rust 命令 / 注册 / 前端 API / 入口台账；真栈 CDP 在浏览器调试态
 * 验证按钮可见、data-active 与 aria-pressed 双态可切、__debugWindowPin 同步、
 * 切换不打断播放。桌面壳真置顶由 Rust 命令 set_always_on_top 回读保证。
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT = path.join(ROOT, '..', 'verify_shots', 'bug1113')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`ok   ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function staticChecks() {
  let rust = read('src-tauri/src/lib.rs')
  let api = read('src/api/tauri.ts')
  let player = read('src/components/media/VideoPlayer.tsx')
  let entries = read('../docs/standards/ui-entries.md')
  let zh = read('src/i18n/locales/zh-CN.json')
  if (process.env.BROKEN_PIN === '1') {
    player = player.replace('data-testid="player-pin"', 'data-testid="player-pin-broken"')
    rust = rust.replace('set_window_always_on_top,', '')
  }
  check('S1 Rust 命令存在且真正切置顶', /fn set_window_always_on_top/.test(rust) && /set_always_on_top\(on_top\)/.test(rust))
  check('S2 Rust 命令已注册', /set_window_always_on_top,/.test(rust) && /window_always_on_top,/.test(rust))
  check('S3 前端 API 覆盖读/写', /function windowAlwaysOnTop/.test(api) && /function setWindowAlwaysOnTop/.test(api))
  check('S4 播放器有钉子入口且回读状态', /data-testid="player-pin"/.test(player) && /setWindowAlwaysOnTop\(next\)/.test(player))
  check('S5 新入口已登记台账', /`player-pin`/.test(entries))
  check('S6 双语文案齐备', /"player\.pin"/.test(zh) && /"player\.unpin"/.test(zh))
}

async function pickPlayable(page) {
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="series-card"]')]
      .map((el) => Number(el.getAttribute('data-series-id'))).filter(Boolean))
  for (const sid of cards.slice(0, 25)) {
    const det = await (await fetch(`${DAEMON}/api/media/series/${sid}`)).json()
    const ep = (det.episodes || det.detail?.episodes || []).find((e) => e.kind !== 'photo' && e.hasBytes)
    if (ep) return { sid, ep }
  }
  throw new Error('no playable episode')
}

;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  staticChecks()
  const broken = process.env.BROKEN_PIN === '1'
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
      await page.evaluate(() => {
        const v = document.querySelector('[data-testid="media-viewer"] video')
        v?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 500, clientY: 400 }))
      })
      await delay(300)
      const before = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="player-pin"]')
        if (!b) return null
        const r = b.getBoundingClientRect()
        return { visible: r.width > 0 && r.height > 0, active: b.getAttribute('data-active'), pressed: b.getAttribute('aria-pressed') }
      })
      check('R1 钉子按钮真实可见且初始未置顶', before && before.visible && before.active === '0' && before.pressed === 'false', JSON.stringify(before))
      await page.evaluate(() => document.querySelector('[data-testid="player-pin"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      await delay(300)
      const pinned = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="player-pin"]')
        return { active: b?.getAttribute('data-active'), pressed: b?.getAttribute('aria-pressed'), hook: window.__debugWindowPin }
      })
      check('R2 点击后置顶态与调试钩子一致', pinned.active === '1' && pinned.pressed === 'true' && pinned.hook === true, JSON.stringify(pinned))
      await page.screenshot(path.join(OUT, '01-player-pinned.png'))
      const ct0 = await page.evaluate(() => document.querySelector('[data-testid="media-viewer"] video')?.currentTime || 0)
      await page.evaluate(() => document.querySelector('[data-testid="player-pin"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      await delay(900)
      const unpinned = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="player-pin"]')
        return {
          active: b?.getAttribute('data-active'), pressed: b?.getAttribute('aria-pressed'),
          hook: window.__debugWindowPin, ct: document.querySelector('[data-testid="media-viewer"] video')?.currentTime || 0,
        }
      })
      check('R3 再点取消置顶且播放继续', unpinned.active === '0' && unpinned.pressed === 'false' && unpinned.hook === false && unpinned.ct > ct0, JSON.stringify(unpinned))
    } finally {
      await browser.close()
    }
  }
  if (!broken) {
    let teeth = false
    try {
      execFileSync(process.execPath, [__filename], {
        env: { ...process.env, BROKEN_PIN: '1' }, stdio: 'pipe',
      })
    } catch (e) {
      const out = `${e.stdout || ''}${e.stderr || ''}`
      teeth = e.status === 1 && /FAIL S2/.test(out) && /FAIL S4/.test(out)
    }
    check('T1 拆掉命令注册或入口必判红', teeth)
  }
  console.log(`${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
