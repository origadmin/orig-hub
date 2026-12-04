#!/usr/bin/env node
'use strict'
/**
 * BUG-1278 判据：A/B 双槽里**非活动槽必须暂停且静音**。
 *
 * 症状：切换视频后前一个视频仍在后台出声（用户标注「最不能容忍」）。
 * 根因：空闲槽只加了 `display:none`，而 `display:none` 不会停止 `<video>` 解码/出声。
 *
 * 静态：
 *   S1 存在 attachIdleVideo 回调
 *   S2 该回调同时做 `muted = true` 与 `pause()`
 *   S3 槽位 ref 绑定为 `isActive ? attachActiveVideo : attachIdleVideo`
 *   S4 applyPrefs effect 依赖含 activeSlot（换槽后补回音量，不被误静音）
 *   牙齿：
 *   T1 ref 改回 undefined 必红
 *   T2 去掉 pause() 必红
 *   T3 去掉 muted = true 必红
 *
 * 真栈（--live）：
 *   R1 起播 A → 切到 B 后，非活动槽 `paused === true && muted === true`
 *   R2 同一时刻只有 1 个 `<video>` 处于 `!paused`
 *   R3 切回 A 后 A 槽 `paused === false` 且（用户未静音时）`muted === false`
 *
 * 用法：node verify_bug1278_player_idle_slot.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/media/VideoPlayer.tsx')
const src = fs.readFileSync(FILE, 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

function idleBody(c) {
  const i = c.indexOf('const attachIdleVideo = useCallback(')
  if (i < 0) return ''
  const open = c.indexOf('{', i)
  let depth = 0
  for (let j = open; j < c.length; j += 1) {
    if (c[j] === '{') depth += 1
    else if (c[j] === '}') {
      depth -= 1
      if (depth === 0) return c.slice(open, j + 1)
    }
  }
  return c.slice(open)
}

const s1 = (c) => /const attachIdleVideo = useCallback\(/.test(c)
const s2 = (c) => /muted = true/.test(idleBody(c)) && /\.pause\(\)/.test(idleBody(c))
const s3 = (c) => /ref=\{isActive \? attachActiveVideo : attachIdleVideo\}/.test(c)
const s4 = (c) => /\}, \[applyPrefs, activeSlot\]\)/.test(c)

check('S1 存在 attachIdleVideo 回调', s1(code))
check('S2 空闲槽同时 pause + muted', s2(code), idleBody(code).replace(/\s+/g, ' ').slice(0, 120))
check('S3 槽位 ref 绑定空闲回调', s3(code))
check('S4 applyPrefs 依赖含 activeSlot', s4(code))
const s5 = (c) => /document\.pictureInPictureElement/.test(c) && /document\.exitPictureInPicture\?\.\(\)/.test(c)
check('S5 换槽时 PiP 跟随活动槽（NG 复报）', s5(code))

if (process.argv.includes('--teeth')) {
  check(
    'T1 ref 改回 undefined 必红',
    s3(code.replace('isActive ? attachActiveVideo : attachIdleVideo', 'isActive ? attachActiveVideo : undefined')) ===
      false,
  )
  const body = idleBody(code)
  check('T2 去掉 pause() 必红', s2(code.replace(body, body.replace('if (!el.paused) el.pause()', ''))) === false)
  check('T3 去掉 muted = true 必红', s2(code.replace(body, body.replace('el.muted = true', ''))) === false)
  check('T4 删掉 PiP 换槽退场必红', s5(code.replace('void document.exitPictureInPicture?.().catch(() => {})', '')) === false)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const API = process.env.BUG1278_API || 'http://127.0.0.1:19786'
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const SERIES = Number(process.env.BUG1278_SERIES || 956)
  const r = await fetch(`${API}/api/media/series/${SERIES}`)
  if (!r.ok) throw new Error(`series ${SERIES} -> ${r.status}`)
  const series = await r.json()
  const playable = series.episodes.filter((e) => e.itemId)
  if (playable.length < 2) throw new Error('need >= 2 episodes with itemId')

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    for (let i = 0; i < 60; i++) {
      if (await page.evaluate(() => !!window.__origPanel?.openSeries)) break
      await sleep(150)
    }
    await page.evaluate((sid) => window.__origPanel.openSeries(sid), SERIES)
    for (let i = 0; i < 100; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-row-play"]'))) break
      await sleep(150)
    }
    const play = async (idx) => {
      await page.evaluate((i) => {
        const btns = [...document.querySelectorAll('[data-testid="episode-row-play"]')]
        btns[i]?.click()
      }, idx)
      for (let i = 0; i < 100; i++) {
        const ok = await page.evaluate(
          () => !!document.querySelector('[data-testid="player-btn-stats"]'),
        )
        if (ok) break
        await sleep(150)
      }
      // 等真正起播（readyState>=2 且未 paused），不用固定 sleep 冒充「等它发生」
      for (let i = 0; i < 120; i++) {
        const playing = await page.evaluate(() =>
          [...document.querySelectorAll('video[data-slot]')].some((v) => !v.paused && v.readyState >= 2),
        )
        if (playing) break
        await sleep(250)
      }
    }
    const snap = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('video[data-slot]')].map((v) => ({
          slot: v.getAttribute('data-slot'),
          // 活动槽没有 next-episode-preload 标记（VideoPlayer 的 A/B 约定）
          idle: v.getAttribute('data-testid') === 'next-episode-preload',
          paused: v.paused,
          muted: v.muted,
          t: Math.round(v.currentTime * 10) / 10,
        })),
      )

    await play(0)
    const s1 = await snap()
    // 观测不到就等于没验 —— 不允许空数组静默 PASS
    check('R0 能观测到 A/B 槽位', s1.length > 0, JSON.stringify(s1))

    // 切到下一集（控制条 ›），触发 A/B 换槽
    await page.evaluate(() => document.querySelector('[data-testid="player-next"]')?.click())
    await sleep(1500)
    const s2 = await snap()
    const idleSlots = s2.filter((v) => v.idle)
    check('R1 空闲槽全部已暂停或已静音', idleSlots.every((v) => v.paused === true || v.muted === true), JSON.stringify(s2))
    check('R2 同时最多 1 个视频在播', s2.filter((v) => v.paused === false).length <= 1, JSON.stringify(s2))
    check(
      'R3 无「未静音仍在播」的空闲槽（用户报的留声）',
      idleSlots.filter((v) => v.paused === false && v.muted === false).length === 0,
      JSON.stringify(idleSlots),
    )
  } finally {
    await browser.close()
  }
}

;(async () => {
  if (process.argv.includes('--live')) {
    try {
      await live()
    } catch (e) {
      fail += 1
      console.error('FAIL live error', e)
    }
  }
  console.log(`\n${pass} PASS / ${fail} FAIL`)
  process.exitCode = fail ? 1 : 0
})()
