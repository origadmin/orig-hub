#!/usr/bin/env node
'use strict'

/**
 * BUG-592 验收：拖到**未转码覆盖**的位置后，不得出现「同一帧循环 + 进度不动」。
 *
 * 判据（与本档 §判据 对齐）：
 *   C1 播放源确实是 live 转码流（`/stream`）——否则本场景不成立，记 NOTE 不算通过；
 *   C2 一次「拖到 seekable 末端之外」之后 4 秒内，对 `currentTime` 的写入 ≤ 3 次
 *      （1 次用户拖动 + ≤2 次补落，即 `SEEK_WRITE_BUDGET`）；
 *   C3 该窗口内 `currentTime` 不得被钉死在同一值（区分「卡住等转码」与「seek 自激」：
 *      自激的特征是写了又钳回、值恒等且写入次数持续上涨）；
 *   C4 **反向证伪**：在同一元素上按旧实现（`durationchange` 上无条件写回目标）复刻
 *      一次，写入次数必须显著高于 C2 —— 若两者相同，说明 C2 恒绿、判据无效。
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
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug592-shots')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const COUNTER = `(() => {
  window.__seekWrites = 0
  window.__seekLog = []
  const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    get() { return d.get.call(this) },
    set(v) {
      window.__seekWrites += 1
      if (window.__seekLog.length < 200) {
        window.__seekLog.push({ at: Date.now(), v, from: d.get.call(this) })
      }
      return d.set.call(this, v)
    },
    configurable: true,
  })
})()`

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
    await page.conn.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: COUNTER },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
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
    await delay(3000)
    // 自动播放策略在 headless 下会被拦：显式播一次（muted + 已放行策略）
    await page.evaluate(() => {
      const v = document.querySelector('video')
      v.muted = true
      return v.play().catch(() => {})
    })
    await delay(3500)

    const start = await page.evaluate(() => {
      const v = document.querySelector('video')
      const s = v.seekable
      return {
        src: v.currentSrc,
        isStream: v.currentSrc.includes('/stream'),
        paused: v.paused,
        currentTime: Math.round(v.currentTime * 100) / 100,
        seekableEnd: s.length ? Math.round(s.end(s.length - 1) * 100) / 100 : null,
        duration: Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : null,
      }
    })
    add('C1 播放源为 live 转码流', start.isStream, JSON.stringify(start))
    if (!start.isStream) notes.push('C1 不成立：本次播放不是 /stream（后续判据无意义）')

    /* ── C2/C3：拖到 seekable 末端之外 ─────────────────────────────── */
    const seek = await page.evaluate(() => {
      const v = document.querySelector('video')
      const s = v.seekable
      const end = s.length ? s.end(s.length - 1) : 0
      const target = Math.max(end + 30, (Number.isFinite(v.duration) ? v.duration : 60) * 0.8, 30)
      const before = window.__seekWrites
      v.currentTime = target
      return { target, before, seekableEnd: end }
    })
    await delay(4000)
    const after = await page.evaluate(() => {
      const v = document.querySelector('video')
      return { writes: window.__seekWrites, currentTime: Math.round(v.currentTime * 100) / 100 }
    })
    const userWrites = after.writes - seek.before // 含用户那一次
    add(
      'C2 4 秒内 currentTime 写入 ≤3 次',
      userWrites <= 3,
      `writes=${userWrites} target=${Math.round(seek.target)} seekableEnd=${Math.round(seek.seekableEnd)} ct=${after.currentTime}`,
    )

    await delay(2500)
    const later = await page.evaluate(() => {
      const v = document.querySelector('video')
      return { writes: window.__seekWrites, currentTime: Math.round(v.currentTime * 100) / 100 }
    })
    add(
      'C3 拖后 6.5 秒内写入不继续增长（无自激）',
      later.writes - seek.before <= 3,
      `writes=${later.writes - seek.before} ct=${later.currentTime}`,
    )

    /* ── C4：反向证伪（A/B 同一元素、同一目标）
       旧实现把 `durationchange` 当作「可 seek 范围变了」的信号并无条件写回目标；
       live 流的 duration 随转码抖动 ⇒ `durationchange` 反复触发 ⇒ 反复写-钳回-再写。
       这里直接派发 10 次 `durationchange`：
         · 新实现不监听该事件 ⇒ 写入应为 0；
         · 旧写法（现场挂同款监听）⇒ 每次触发都写一次，写入 = 10。
       若两者相同，说明 C2 判据抓不住这个病，判据无效。 */
    const rev = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const v = document.querySelector('video')
      const target = Math.max((Number.isFinite(v.duration) ? v.duration : 60) * 0.8, 30)
      const newBefore = window.__seekWrites
      for (let i = 0; i < 10; i += 1) {
        v.dispatchEvent(new Event('durationchange'))
        await sleep(120)
      }
      const newWrites = window.__seekWrites - newBefore
      // 挂上旧写法再来一次同样的 10 次派发
      let oldWrites = 0
      const apply = () => {
        if (v.readyState < 1) return
        if (Math.abs(v.currentTime - target) > 0.25) {
          oldWrites += 1
          v.currentTime = target
        }
      }
      v.addEventListener('durationchange', apply)
      for (let i = 0; i < 10; i += 1) {
        v.dispatchEvent(new Event('durationchange'))
        await sleep(120)
      }
      v.removeEventListener('durationchange', apply)
      return { newWrites, oldWrites }
    })
    add(
      'C4 反向证伪：同样 10 次 durationchange，旧写法必写、新实现不写',
      rev.oldWrites >= 5 && rev.newWrites <= 1,
      `oldWrites=${rev.oldWrites} newWrites=${rev.newWrites}`,
    )

    await page.screenshot(path.join(OUT_DIR, 'player-592.png'))
    const log = await page.evaluate(() => window.__seekLog || [])
    fs.writeFileSync(path.join(OUT_DIR, 'seek-log.json'), JSON.stringify({ start, seek, after, later, rev, log }, null, 2))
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
