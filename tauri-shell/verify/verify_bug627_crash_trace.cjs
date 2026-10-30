#!/usr/bin/env node
'use strict'

/**
 * BUG-627 验收（前端一半）：崩溃留痕的「读得到、读得出原因」。
 *
 * 用户的诉求是「发生崩溃时能靠日志找到原因」。崩溃可能是渲染进程被硬杀 ——
 * 进程内任何事后写盘都来不及，所以判据不是「有 try/catch」，而是：
 *   C1 面包屑模块已初始化（`session.start` 落进了环形缓冲）；
 *   C2 心跳在走（`orighub.session.v1.lastBeat` 2.5 秒内前进）—— 崩溃时间点由此推断；
 *   C3 **模拟一次非正常结束**（会话记录 clean=false 且来不及写干净标记，正是硬崩的
 *      形态）⇒ 下次启动必须补出 `session.abnormal-end`，并带上上一会话的最后事件；
 *   C4 播放期面包屑真的在记（`video.src` 入缓冲）——播放崩溃是用户报的那一次。
 *
 * 壳侧落盘那半（`append_client_log` → `logs/shell-client.log`、panic → `logs/shell-panic.log`）
 * 由 `src-tauri` 的单测覆盖：`cargo test crash_trace`。
 *
 * Usage: APP_PORT(5180) SERIES_ID(968) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug627-shots')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
  const checks = []
  const notes = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1343, height: 827, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2000 })

    /* ── C1：模块初始化 ─────────────────────────────────────────────── */
    const boot = await page.evaluate(() => {
      const dump = typeof window.__orighubTrace === 'function' ? window.__orighubTrace() : []
      return { hasApi: typeof window.__orighubTrace === 'function', dump }
    })
    add(
      'C1 面包屑已初始化（session.start 入缓冲）',
      boot.hasApi && boot.dump.some((l) => l.includes('session.start')),
      `api=${boot.hasApi} entries=${boot.dump.length}`,
    )

    /* ── C2：心跳在走 ───────────────────────────────────────────────── */
    const beat1 = await page.evaluate(() => JSON.parse(localStorage.getItem('orighub.session.v1') || '{}').lastBeat || 0)
    await delay(2600)
    const beat2 = await page.evaluate(() => JSON.parse(localStorage.getItem('orighub.session.v1') || '{}').lastBeat || 0)
    add('C2 心跳推进（崩溃时间点可定位）', beat2 > beat1, `lastBeat ${beat1} -> ${beat2}`)

    /* ── C3：播放期面包屑 ───────────────────────────────────────────── */
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(700)
    await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      hit?.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1200)
    await page.evaluate(() => document.querySelector('[data-testid="series-play-all"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('video'), { timeout: 20000 })
    await page.evaluate(() => {
      const v = document.querySelector('video')
      v.muted = true
      return v.play().catch(() => {})
    })
    await delay(2500)
    const played = await page.evaluate(() => window.__orighubTrace())
    add(
      'C3 播放期面包屑（video.src）已记录',
      played.some((l) => l.includes('video.src')),
      played.filter((l) => l.includes('video.')).slice(-3).join(' || ') || 'none',
    )

    /* ── C4：模拟硬崩 → 下次启动必须报「异常结束」并带上一会话的事件 ──── */
    const planted = await page.evaluate(() => {
      const now = Date.now()
      // 用**本页自己的 sid**：硬崩的语义是「这一会话没能写下 clean=true」，
      // 换 sid 会变成「上一会话」而本页 pagehide 仍会把记录刷成 clean=true（模拟失效）。
      const sid = JSON.parse(localStorage.getItem('orighub.session.v1') || '{}').sid
      const session = { sid, startedAt: now - 90000, lastBeat: now - 45000, clean: false }
      const buf = JSON.parse(localStorage.getItem('orighub.trace.v1') || '[]')
      buf.push({ t: now - 46000, ev: 'video.src', data: { item: 'crash-fixture' }, sid })
      localStorage.setItem('orighub.trace.v1', JSON.stringify(buf))
      localStorage.setItem('orighub.session.v1', JSON.stringify(session))
      // 硬崩 = 进程没机会执行 pagehide：屏蔽该键在卸载阶段的任何写入（一次性，导航后失效）
      const orig = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (k === 'orighub.session.v1') return
        return orig.call(this, k, v)
      }
      return session
    })
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2500 })
    const after = await page.evaluate(() => {
      const dump = window.__orighubTrace()
      const line = dump.find((l) => l.includes('session.abnormal-end'))
      return { has: Boolean(line), line: line || null }
    })
    add(
      'C4 硬崩后启动报出 session.abnormal-end',
      after.has,
      after.line || `planted sid=${planted.sid} 未回放出异常结束`,
    )
    add(
      'C5 异常结束记录带上上一会话的最后事件',
      Boolean(after.line && after.line.includes('video.src') && after.line.includes('crash-fixture')),
      (after.line || '').slice(0, 240),
    )

    await page.screenshot(path.join(OUT_DIR, 'trace-627.png'))
    const dump = await page.evaluate(() => window.__orighubTrace())
    fs.writeFileSync(path.join(OUT_DIR, 'trace-dump.json'), JSON.stringify(dump, null, 2))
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
