#!/usr/bin/env node
'use strict'

/**
 * BUG-649 验收：筛选规则的「完成」态（片子更新完了，不再进入筛选抓取）。
 *
 * 用户 2026-10-31 第 6 条原话：
 *   「TG插件筛选需要提供完成功能,点击完成后说明这部片子更新完了,不再进入筛选抓取。
 *     后续如果有第二季可以重新开始」
 *
 * 判据（UI + 引擎两侧同源，避免「界面变了但库里没变」）：
 *   C1 点「完成」后行内出现「已完成」徽标，按钮 `data-done="1"`；
 *   C2 引擎 `GET /api/tg/monitor/filters` 里该规则 `doneAt > 0`（写穿到库，不是本地假态）；
 *   C3 完成后 `newHits === 0`（不再累计「新命中」）；
 *   C4 点「↺ 重新开始」后 `doneAt === 0` 且界面上徽标消失（第二季路径可用）；
 *   C5 规则条数不变、标题不变（完成不是删除）。
 *
 * Usage: APP_PORT(5180) DAEMON_PORT(19786) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug649-shots')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let TG_PORT = null
async function tgPort() {
  if (TG_PORT) return TG_PORT
  for (let p = DAEMON_PORT; p < DAEMON_PORT + 8; p += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/tg/monitor/filters`)
      if (r.ok) {
        TG_PORT = p
        return p
      }
    } catch {
      /* 继续探下一个端口 */
    }
  }
  throw new Error('tg api not found in port range')
}

async function filters() {
  const p = await tgPort()
  const r = await fetch(`http://127.0.0.1:${p}/api/tg/monitor/filters`)
  const d = await r.json()
  return d.items || []
}

const READ_ROW = () => {
  const row = document.querySelector('[data-testid="tg-filter-row"]')
  if (!row) return null
  const btn = row.querySelector('[data-testid="tg-filter-done"]')
  return {
    label: (row.textContent || '').trim().slice(0, 40),
    done: btn?.getAttribute('data-done'),
    badge: !!row.querySelector('[data-testid="tg-filter-done-badge"]'),
    rows: document.querySelectorAll('[data-testid="tg-filter-row"]').length,
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const before = await filters()
  if (before.length === 0) {
    console.error('没有筛选规则，无法验收（先建一条规则再跑）')
    process.exit(2)
  }
  const target = before[0]

  const browser = await cdp.launch()
  const checks = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  const notes = []
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1200)

    const s0 = await page.evaluate(READ_ROW)
    add('C0 前置：首条规则初始未完成', Boolean(s0) && s0.done === '0' && !s0.badge, JSON.stringify(s0))

    await page.evaluate(() =>
      document.querySelector('[data-testid="tg-filter-row"] [data-testid="tg-filter-done"]')?.click(),
    )
    await delay(1800)
    const s1 = await page.evaluate(READ_ROW)
    await page.screenshot(path.join(OUT_DIR, 'done-649.png'))
    add(
      'C1 点完成后出现「已完成」徽标，按钮 data-done=1',
      Boolean(s1) && s1.done === '1' && s1.badge,
      JSON.stringify(s1),
    )

    const mid = await filters()
    const hit = mid.find((f) => f.id === target.id)
    add(
      'C2 引擎里 doneAt > 0（写穿到库）',
      Boolean(hit) && (hit.doneAt ?? 0) > 0,
      `doneAt=${hit?.doneAt}`,
    )
    add(
      'C3 完成后 newHits 归零（不再累计新命中）',
      Boolean(hit) && (hit.newHits ?? 0) === 0,
      `newHits=${hit?.newHits} hits=${hit?.hits}`,
    )
    add(
      'C5 完成不是删除：规则条数与标题不变',
      mid.length === before.length && hit?.label === target.label,
      `rows ${before.length}->${mid.length} label="${hit?.label}"`,
    )

    await page.evaluate(() =>
      document.querySelector('[data-testid="tg-filter-row"] [data-testid="tg-filter-done"]')?.click(),
    )
    await delay(1800)
    const s2 = await page.evaluate(READ_ROW)
    const after = await filters()
    const again = after.find((f) => f.id === target.id)
    add(
      'C4 点「重新开始」后 doneAt 归零、徽标消失（第二季路径）',
      Boolean(s2) && s2.done === '0' && !s2.badge && (again?.doneAt ?? 0) === 0,
      `ui=${JSON.stringify(s2)} doneAt=${again?.doneAt}`,
    )
    notes.push(`hits 快照: before=${target.hits} afterDone=${hit?.hits} afterReopen=${again?.hits}`)
  } finally {
    await browser.close?.()
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  for (const n of notes) console.log(`NOTE  ${n}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
