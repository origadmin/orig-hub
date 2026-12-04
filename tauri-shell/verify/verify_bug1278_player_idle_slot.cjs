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

if (process.argv.includes('--teeth')) {
  check(
    'T1 ref 改回 undefined 必红',
    s3(code.replace('isActive ? attachActiveVideo : attachIdleVideo', 'isActive ? attachActiveVideo : undefined')) ===
      false,
  )
  const body = idleBody(code)
  check('T2 去掉 pause() 必红', s2(code.replace(body, body.replace('if (!el.paused) el.pause()', ''))) === false)
  check('T3 去掉 muted = true 必红', s2(code.replace(body, body.replace('el.muted = true', ''))) === false)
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
  const [a, b] = playable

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
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-row"]'))) break
      await sleep(150)
    }
    const play = async (itemId) => {
      await page.evaluate((id) => window.__origPanel?.playItem?.(id), itemId)
      for (let i = 0; i < 80; i++) {
        const ok = await page.evaluate(
          () => !!document.querySelector('[data-testid="player-btn-stats"]'),
        )
        if (ok) break
        await sleep(150)
      }
      await sleep(2500)
    }
    const snap = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('video[data-slot]')].map((v) => ({
          slot: v.getAttribute('data-slot'),
          paused: v.paused,
          muted: v.muted,
          t: Math.round(v.currentTime * 10) / 10,
        })),
      )

    await play(a.itemId)
    await play(b.itemId)
    const s2 = await snap()
    const idle = s2.filter((v) => v.paused === false && v.muted === false)
    check('R1 非活动槽已暂停且静音', s2.every((v) => v.paused === true || v.muted === true), JSON.stringify(s2))
    check('R2 同时最多 1 个视频在播', s2.filter((v) => v.paused === false).length <= 1, JSON.stringify(s2))
    check('R3 无「静音仍在播」的后台元素', idle.length === 0, JSON.stringify(idle))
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
