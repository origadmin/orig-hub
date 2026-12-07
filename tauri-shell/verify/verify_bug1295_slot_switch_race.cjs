#!/usr/bin/env node
'use strict'
/**
 * BUG-1295 判据：切集瞬间不允许「活动槽仍指向旧集并继续播」的中间帧。
 *
 * 症状（用户 2026-12-07）：进入 → 第一集 → 点第二集，第一集仍在后台播。
 * 根因：旧实现 `activeSlot = slots.x === slotTarget ? ... : 'a'` 渲染期字符串反查 +
 *       fallback 'a'。点击下一集那一帧 props.src 已变、slots 还是旧的，反查落空
 *       fallback 到旧集所在槽，该槽仍 autoPlay=true ⇒ ~170ms 旧集在播窗口。
 * 修法：槽位在渲染期同步派生（slotPlanRef + setSlots render-phase adjust），
 *       目标变化那一帧活动槽就承载新目标 src，空闲槽 attachIdleVideo pause+muted。
 *
 * 静态：
 *   S1 存在 render-phase slotPlan 派生（slotPlanRef + 目标/preload 双条件）
 *   S2 activeSlot 直接读 slotPlanRef.current.active（不再字符串反查 + fallback 'a'）
 *   S3 删除旧的异步 setSlots effect（slotTarget/preloadSrc 依赖的那一段）
 *   S4 目标未命中任何槽时，翻到当前活动槽的对面槽（不 fallback 旧源）
 *   S5 空闲槽仍 pause + muted（BUG-1278 不回退）
 *   牙齿：
 *   T1 activeSlot 改回字符串反查 + fallback 'a' 必红
 *   T2 删掉 slotPlanRef 必红
 *   T3 删掉 attachIdleVideo 的 pause() 必红
 *
 * 真栈（--live）：高频采样点击下一集后的 600ms，断言"活动槽 id != 目标集"的帧数为 0
 *   （点击前的基线帧不计，从活动槽首帧等于目标集开始计）。
 *   用法：node verify_bug1295_slot_switch_race.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/media/VideoPlayer.tsx')
const src = fs.readFileSync(FILE, 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

const s1 = (c) => /slotPlanRef\s*=\s*useRef</.test(c) &&
  /slotPlanRef\.current\.target\s*!==\s*slotTarget/.test(c) &&
  /slotPlanRef\.current\.preload\s*!==\s*nextPreloadSrc/.test(c)
const s2 = (c) => /const activeSlot:\s*'a'\s*\|\s*'b'\s*=\s*slotPlanRef\.current\.active/.test(c)
const s3 = (c) => !/setSlots\(\(prev\)\s*=>\s*\{[\s\S]{0,400}prev\[activeSlot\] === slotTarget/.test(c) &&
  !/\}, \[slotTarget, preloadSrc, activeSlot, copyUnavailable, copyPending, onlineStream\]\)/.test(c)
const s4 = (c) => /nextActive:\s*'a'\s*\|\s*'b'\s*=\s*hit\s*\?\?\s*\(prevActive === 'a' \? 'b' : 'a'\)/.test(c)
const idleBody = (c) => {
  const i = c.indexOf('const attachIdleVideo = useCallback(')
  if (i < 0) return ''
  const open = c.indexOf('{', i)
  let d = 0
  for (let j = open; j < c.length; j += 1) {
    if (c[j] === '{') d += 1
    else if (c[j] === '}') { d -= 1; if (d === 0) return c.slice(open, j + 1) }
  }
  return c.slice(open)
}
const s5 = (c) => /muted = true/.test(idleBody(c)) && /\.pause\(\)/.test(idleBody(c))

check('S1 渲染期 slotPlan 双条件派生', s1(code))
check('S2 activeSlot 读 slotPlanRef.active', s2(code))
check('S3 旧异步 setSlots effect 已移除', s3(code))
check('S4 未命中翻对面槽（非 fallback 旧源）', s4(code))
check('S5 空闲槽仍 pause+muted（BUG-1278 不回退）', s5(code))

if (process.argv.includes('--teeth')) {
  check('T1 activeSlot 改回字符串反查必红',
    s2(code.replace("const activeSlot: 'a' | 'b' = slotPlanRef.current.active",
      "const activeSlot: 'a' | 'b' = slots.a === slotTarget ? 'a' : slots.b === slotTarget ? 'b' : 'a'")) === false)
  check('T2 删掉 slotPlanRef 必红', s1(code.replace(/slotPlanRef/g, 'slotPlanX')) === false)
  const body = idleBody(code)
  check('T3 删掉空闲槽 pause() 必红',
    s5(code.replace(body, body.replace('if (!el.paused) el.pause()', ''))) === false)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const API = process.env.BUG1295_API || 'http://127.0.0.1:19786'
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const SERIES = Number(process.env.BUG1295_SERIES || 956)
  const r = await fetch(`${API}/api/media/series/${SERIES}`)
  if (!r.ok) throw new Error(`series ${SERIES} -> ${r.status}`)
  const series = await r.json()
  const ids = series.episodes.filter((e) => e.itemId).slice(0, 3).map((e) => e.itemId)
  if (ids.length < 3) throw new Error('need >= 3 episodes with itemId')

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    for (let i = 0; i < 80; i++) { if (await page.evaluate(() => !!window.__origPanel?.openSeries)) break; await sleep(150) }
    await page.evaluate((s) => window.__origPanel.openSeries(s), SERIES)
    for (let i = 0; i < 100; i++) {
      if (await page.evaluate(() => document.querySelectorAll('[data-testid="episode-row-play"]').length >= 3)) break
      await sleep(150)
    }
    await page.evaluate(() => document.querySelectorAll('[data-testid="episode-row-play"]')[0]?.click())
    for (let i = 0; i < 120; i++) {
      if (await page.evaluate(() => [...document.querySelectorAll('video')].some((v) => !v.paused && v.readyState >= 2))) break
      await sleep(200)
    }
    await sleep(600)
    await page.evaluate(() => {
      window.__s1295 = []
      const grab = () => window.__s1295.push({
        ms: performance.now(),
        vs: [...document.querySelectorAll('video')].map((v) => ({
          active: v.getAttribute('data-testid') !== 'next-episode-preload',
          id: ((v.currentSrc || v.src || '').match(/items\/(\d+)\//) || [])[1],
          paused: v.paused, muted: v.muted,
        })),
      })
      window.__s1295t = setInterval(grab, 16); grab()
    })
    // 点击时刻（页面时钟）：只有 t >= clickedAt 的帧属于「点击之后」。
    const clickedAt = await page.evaluate((id) => {
      const t = performance.now()
      document.querySelector(`[data-testid="episode-list-item-${id}"]`)?.click()
      return t
    }, ids[2])
    await sleep(700)
    const samples = await page.evaluate(() => { clearInterval(window.__s1295t); return window.__s1295 })
    const target = String(ids[2])
    const pre = samples.find((s) => s.ms < clickedAt)
    // 点击前的活动集 = 旧集（基线）。用户症状就是切到目标后旧集仍占活动槽在播。
    const before = pre?.vs.filter((v) => v.active)?.[0]?.id ?? ''
    let started = false, bad = 0, staleFrames = 0
    for (const s of samples) {
      if (s.ms < clickedAt) continue // 点击前基线帧不计
      const active = s.vs.filter((v) => v.active)
      // 目标命中之后的帧才算「切集完成」
      if (active.some((v) => v.id === target)) started = true
      // 竞态判据：点击后活动槽仍指向旧集（用户「点了第二集第一集还在」的本质）。
      // 不附加 paused 条件：Chrome 上旧集先 pause 再换槽，WebView2 上 pause 时机不同
      // 会残留音频，两者同源于「活动槽指向旧集」这一帧。
      if (before && active.some((v) => v.id === before)) staleFrames += 1
      if (started) {
        if (active.some((v) => v.id && v.id !== target)) bad += 1
        if (s.vs.filter((v) => !v.paused).length > 1) bad += 1
        if (s.vs.some((v) => !v.active && v.id && !v.paused && !v.muted)) bad += 1
      }
    }
    check('R0 采样非空且活动槽命中目标', started && samples.length > 5, JSON.stringify({ n: samples.length, started, before }))
    check('R1 切集后无「旧集占活动槽仍在播」的竞态帧', staleFrames === 0, `stale=${staleFrames} before=${before} target=${target}`)
    check('R2 目标起播后活动槽恒为目标且仅一个在播', bad === 0, `bad=${bad} target=${target}`)
  } finally { await browser.close() }
}

;(async () => {
  if (process.argv.includes('--live')) {
    try { await live() } catch (e) { fail += 1; console.error('FAIL live error', e) }
  }
  console.log(`\n${pass} PASS / ${fail} FAIL`)
  process.exitCode = fail ? 1 : 0
})()
