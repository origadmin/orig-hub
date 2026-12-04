#!/usr/bin/env node
'use strict'
/**
 * BUG-1277 真栈判据：调试叠层零逐帧合成 + 播放器存活 + 无异常。
 *
 * 方法论教训（2026-12-04 真栈取证）：headless:false 自动化窗口会失焦，Chromium
 * 对后台窗口 rAF 节流/暂停，帧间隔出现 7–11s gap——测的是窗口焦点不是产品代码。
 * 同期 CPU profile 主线程采样绝大多数在 `(idle)`，无 JS 同步热点。因此不用帧率
 * 做硬判据；首轮「点击 5s 卡顿」根因（trace() 整环重写）由静态判据
 * `verify_bug1277_trace_hotpath.cjs`（S1–S7 + T1–T4）锁死。本脚本只判稳定的真栈事实：
 *
 *   R0 叠层常驻挂载（隐藏态也在 DOM，不条件渲染——BUG-1112/L8 纪律）
 *   R1 叠层背景不透明 rgb(0,0,0) 且无 box-shadow（无逐帧 alpha 合成）
 *   R2 播放器在播期间存活（readyState>=2 且未 ended，不卡死）
 *   R3 无 console/page 错误（面板逻辑不抛异常）
 *
 * 用法：node verify_bug1277_debug_panel_live.cjs [--live]
 * 前置：dev 栈已起（19786/5180 就绪）。
 */
const cdp = require('./lib/cdp.cjs')

const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES = Number(process.env.BUG1277_SERIES || 956)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? `  ${info}` : ''}`)
  ok ? pass++ : fail++
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!window.__origPanel?.openSeries)) break
      await sleep(150)
    }
    await page.evaluate((s) => window.__origPanel.openSeries(s), SERIES)
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-row-play"]')))
        break
      await sleep(150)
    }
    await page.evaluate(() => document.querySelector('[data-testid="episode-row-play"]')?.click())
    let playing = false
    for (let i = 0; i < 120; i++) {
      playing = await page.evaluate(() =>
        [...document.querySelectorAll('video')].some((v) => !v.paused && v.readyState >= 2),
      )
      if (playing) break
      await sleep(250)
    }
    check('R2 播放器起播成功', playing, `playing=${playing}`)
    await sleep(800)

    // 叠层常驻挂载（隐藏态也在 DOM），读其样式即可验证零逐帧合成，无需依赖开关触发。
    const overlay = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="player-debug-overlay"]')
      if (!el) return null
      const cs = getComputedStyle(el)
      return {
        present: true,
        display: cs.display,
        bg: cs.backgroundColor,
        shadow: cs.boxShadow,
        backdrop: cs.backdropFilter || cs.webkitBackdropFilter || '',
      }
    })
    console.log('  overlay', JSON.stringify(overlay))

    const errors = await page.evaluate(() => {
      const e = window.__orighubErrors
      return Array.isArray(e) ? e.slice(-5) : []
    })
    // 已知无害噪声：favicon 404、BUG-1075 裁定的 /stream 410（播放器走 raw 直投）。
    const noise = /favicon\.ico|\/stream\].*410|410 \(Gone\).*\/stream/
    const cdpErrors = [...(page._consoleErrors || []), ...(page._pageErrors || [])].filter(
      (s) => !noise.test(s),
    )

    check('R0 叠层常驻挂载', !!overlay && overlay.present, JSON.stringify(overlay))
    check(
      'R1 叠层不透明且无阴影/模糊（无逐帧 alpha 合成）',
      !!overlay &&
        /^rgb\(0, 0, 0\)$/.test(overlay.bg || '') &&
        (overlay.shadow === 'none' || overlay.shadow === '') &&
        (overlay.backdrop === 'none' || overlay.backdrop === ''),
      JSON.stringify(overlay),
    )
    check(
      'R3 无面板逻辑错误（排除 favicon/stream410 噪声）',
      errors.length === 0 && cdpErrors.length === 0,
      JSON.stringify({ errors, cdpErrors: cdpErrors.slice(-3) }),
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
      fail++
      console.error('FAIL live error', e)
    }
  }
  console.log(`\n${pass} PASS / ${fail} FAIL`)
  process.exitCode = fail ? 1 : 0
})()
