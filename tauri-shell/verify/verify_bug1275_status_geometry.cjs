#!/usr/bin/env node
'use strict'
/**
 * BUG-1275 / BUG-1275 判据：同一列表内状态徽标共用同一几何；
 * 能用「分区」表达的状态不额外挂徽标（docs/standards/status-presentation.md）。
 *
 * 静态：
 *   S1 「有更新」徽标存在且几何合规（11px / px-1.5 py-0.5 / leading-4 / rounded-md）
 *   S2 收集规则列表**不再**渲染「已停止」徽标（已停止规则分区到历史）
 *   S3 活动列表按 doneAt 分区（historyFilters 只取 doneAt>0）
 *   S4 无 12px 状态徽标旧串
 *   S5 默认态零文字徽标（M11 不回归）
 * 牙齿：
 *   T1 把有更新改回 12px 必红；T2 去掉 leading-4 必红；T3 改 padding 必红；
 *   T4 装回「已停止」徽标必红；T5 历史过滤改回全量必红
 * 真栈（--live）：活动列表内不存在 done 徽标；有更新徽标 fontSize=11px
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

const PARTITION = (c) =>
  /historyFilters = useMemo\(\s*\(\) => filters\.filter\(\(f\) => f\.doneAt && f\.doneAt > 0\)/.test(
    c.replace(/\s+/g, ' '),
  )

function staticChecks() {
  const code = stripComments(read(PANEL))
  const nb = badgeClass(code, 'tg-filter-new-badge')
  check('S1 有更新徽标几何合规', GEOM(nb), nb.replace(/\s+/g, ' ').slice(0, 140))
  check('S2 收集规则列表不再渲染「已停止」徽标', !/tg-filter-done-badge/.test(code))
  check('S3 活动列表按 doneAt 分区到历史', PARTITION(code))
  check('S4 无 12px 状态徽标旧串', !/text-\[12px\]/.test(nb))
  check('S5 默认态零文字徽标（M11 不回归）', !/tg-filter-listening-badge/.test(code))
}

function teeth() {
  const code = stripComments(read(PANEL))
  const nb = badgeClass(code, 'tg-filter-new-badge')
  check('T1 有更新改回 12px 必红', !GEOM(nb.replace(/text-\[11px\]/, 'text-[12px]')))
  check('T2 去掉 leading-4 必红', !GEOM(nb.replace(/leading-4/, '')))
  check('T3 改 padding 必红', !GEOM(nb.replace(/px-1\.5\s+py-0\.5/, 'px-2 py-1')))
  check(
    'T4 装回「已停止」徽标必红',
    /tg-filter-done-badge/.test(
      code.replace('data-testid="tg-filter-row"', 'data-testid="tg-filter-done-badge"'),
    ),
  )
  check(
    'T5 历史过滤改回全量必红',
    !PARTITION(code.replace('filters.filter((f) => f.doneAt && f.doneAt > 0)', 'filters')),
  )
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
        const els = [...document.querySelectorAll(`[data-testid="${tid}"]`)]
        if (els.length === 0) continue
        out[tid] = els.map((el) => {
          const r = el.getBoundingClientRect()
          return { h: Math.round(r.height * 100) / 100, fs: getComputedStyle(el).fontSize }
        })
      }
      return out
    })
    check(
      'R1 活动列表无「已停止」徽标',
      !m['tg-filter-done-badge'],
      JSON.stringify(m['tg-filter-done-badge'] || []),
    )
    const nb = m['tg-filter-new-badge'] || []
    if (nb.length === 0) {
      console.log('SKIP R2：当前无「有更新」规则')
    } else {
      check('R2 有更新徽标字号 11px', nb.every((v) => v.fs === '11px'), JSON.stringify(nb))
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
