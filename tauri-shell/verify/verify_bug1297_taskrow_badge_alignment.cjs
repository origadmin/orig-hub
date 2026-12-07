#!/usr/bin/env node
'use strict'
/**
 * BUG-1297 判据：下载行的状态徽标与右侧动作按钮必须同高、同中线。
 *
 * 实测（用户截图）：「完成」22px，右侧「重试 / 去媒体库查看 / 删除」32px，
 * 顶部虽对齐但中线差 5px，视觉上不在一条水平线。
 *
 * 静态 S1–S2 / 牙齿 T1：
 *   S1 TaskRow 的状态徽标显式取 h-8（与 Button size=sm 同一高度原语）
 *   S2 动作按钮仍是 size="sm"（判据不被改按钮绕过）
 *   T1 去掉徽标 h-8 必红
 *
 * 真栈 R0–R2（--live）：
 *   R0 下载域存在完整行（完成 + 三按钮）
 *   R1 徽标与每个按钮的高度差 <= 1px
 *   R2 徽标与每个按钮的垂直中线差 <= 1px
 *
 * 用法：node verify_bug1297_taskrow_badge_alignment.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/domains/download/TaskRow.tsx')
const raw = fs.readFileSync(FILE, 'utf8')
const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

const s1 = (c) => /<Badge variant=\{badge\.variant\} className="h-8">/.test(c)
const s2 = (c) => /<Button key=\{a\.key\} size="sm"/.test(c)

check('S1 状态徽标取 h-8（与动作按钮同高）', s1(code))
check('S2 动作按钮仍是 size=sm（未被改按钮绕过）', s2(code))
if (process.argv.includes('--teeth')) {
  check('T1 去掉徽标 h-8 必红',
    s1(code.replace('<Badge variant={badge.variant} className="h-8">', '<Badge variant={badge.variant}>')) === false)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]')?.click())

    let geo = null
    for (let i = 0; i < 80; i++) {
      geo = await page.evaluate(() => {
        const row = [...document.querySelectorAll('[data-testid="ingest-group-row"]')]
          .find((r) => r.getAttribute('data-status') === 'done' &&
            r.querySelector('[data-testid="ingest-group-golibrary"]'))
        if (!row) return null
        const badge = [...row.querySelectorAll('span')].find((e) => (e.textContent || '').trim() === '完成')
        const btns = [...row.querySelectorAll('button')].filter((b) =>
          ['重试', '去媒体库查看', '删除'].includes((b.textContent || '').trim()),
        )
        if (!badge || btns.length < 3) return null
        const box = (e) => {
          const r = e.getBoundingClientRect()
          return { h: Math.round(r.height * 10) / 10, mid: Math.round((r.top + r.height / 2) * 10) / 10 }
        }
        return { badge: box(badge), buttons: btns.map((b) => ({ label: b.textContent.trim(), ...box(b) })) }
      })
      if (geo) break
      await sleep(200)
    }
    check('R0 找到含完成徽标 + 三按钮的下载行', !!geo)
    if (!geo) return
    const dh = geo.buttons.map((b) => Math.abs(b.h - geo.badge.h))
    const dm = geo.buttons.map((b) => Math.abs(b.mid - geo.badge.mid))
    check('R1 徽标与按钮同高（<=1px）', Math.max(...dh) <= 1,
      `badge=${geo.badge.h} buttons=${geo.buttons.map((b) => b.h).join(',')}`)
    check('R2 徽标与按钮中线一致（<=1px）', Math.max(...dm) <= 1,
      `badge=${geo.badge.mid} buttons=${geo.buttons.map((b) => b.mid).join(',')}`)
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live().catch((e) => check('live execution', false, String(e))).finally(summary)
} else {
  summary()
}
