#!/usr/bin/env node
'use strict'
/**
 * BUG-1275 判据：同一列表内状态徽标必须共用同一几何（docs/standards/status-presentation.md）。
 *
 * 静态：
 *   S1 「有更新」徽标存在且几何合规（11px / px-1.5 py-0.5 / leading-4 / rounded-md）
 *   S2 「已停止」徽标同上
 *   S3 两枚同字号、同 padding
 *   S4 无 12px 旧串
 *   S5 默认态零文字徽标（M11 不回归）
 * 牙齿：
 *   T1 把有更新改回 12px 必红；T2 去掉 leading-4 必红；T3 改 padding 必红
 * 真栈（--live）：量同屏两枚徽标 height 差 ≤2px、fontSize 相同
 *
 * 用法：node verify_bug1275_status_geometry.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const PANEL = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (c) =>
  c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

/** 从 data-testid 锚点后截一段，取 className={cn(...)} 的实参。 */
function badgeClass(code, tid) {
  const i = code.indexOf(`data-testid="${tid}"`)
  if (i < 0) return ''
  const seg = code.slice(i, i + 900)
  const m = seg.match(/className=\{cn\(([\s\S]*?)\)\}/)
  return m ? m[1] : ''
}

const GEOM = (c) =>
  /text-\[11px\]/.test(c) &&
  /px-1\.5\s+py-0\.5/.test(c) &&
  /leading-4/.test(c) &&
  /rounded-md/.test(c)

function staticChecks() {
  const code = stripComments(read(PANEL))
  const nb = badgeClass(code, 'tg-filter-new-badge')
  const db = badgeClass(code, 'tg-filter-done-badge')
  check('S1 有更新徽标几何合规', GEOM(nb), nb.replace(/\s+/g, ' ').slice(0, 140))
  check('S2 已停止徽标几何合规', GEOM(db), db.replace(/\s+/g, ' ').slice(0, 140))
  check(
    'S3 两枚同字号同 padding',
    /text-\[11px\]/.test(nb) && /text-\[11px\]/.test(db) &&
      /px-1\.5\s+py-0\.5/.test(nb) && /px-1\.5\s+py-0\.5/.test(db),
  )
  check('S4 无 12px 旧串', !/text-\[12px\]/.test(nb) && !/text-\[12px\]/.test(db))
  check('S5 默认态零文字徽标（M11 不回归）', !/tg-filter-listening-badge/.test(code))
}

function teeth() {
  const code = stripComments(read(PANEL))
  const nb = badgeClass(code, 'tg-filter-new-badge')
  check('T1 有更新改回 12px 必红', !GEOM(nb.replace(/text-\[11px\]/, 'text-[12px]')))
  check('T2 去掉 leading-4 必红', !GEOM(nb.replace(/leading-4/, '')))
  check('T3 改 padding 必红', !GEOM(nb.replace(/px-1\.5\s+py-0\.5/, 'px-2 py-1')))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/', {
      waitForRoot: true,
      settleMs: 1200,
    })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await sleep(3000)
    const m = await page.evaluate(() => {
      const out = {}
      for (const tid of ['tg-filter-new-badge', 'tg-filter-done-badge']) {
        const el = document.querySelector(`[data-testid="${tid}"]`)
        if (!el) continue
        const r = el.getBoundingClientRect()
        out[tid] = { h: Math.round(r.height * 100) / 100, fs: getComputedStyle(el).fontSize }
      }
      return out
    })
    const vals = Object.values(m)
    if (vals.length === 0) {
      console.log('SKIP 真栈：当前无异常态徽标（无有更新/已停止规则）')
      return
    }
    check('R1 真栈徽标字号统一 11px', vals.every((v) => v.fs === '11px'), JSON.stringify(m))
    if (vals.length >= 2) {
      const hs = vals.map((v) => v.h)
      check('R2 真栈徽标高度差 ≤2px', Math.max(...hs) - Math.min(...hs) <= 2, JSON.stringify(hs))
    }
  } finally {
    await browser.close()
  }
}

;(async () => {
  staticChecks()
  if (process.argv.includes('--teeth')) teeth()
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
