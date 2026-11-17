#!/usr/bin/env node
/**
 * BUG-996 循环播放：CDP 真栈三场景验收（需 dev 5180 + daemon 19786）。
 *
 * 与静态脚本 `verify_bug996_loop.cjs` 互补：静态守「代码级不变量」，本脚本守
 * 「真的在播」—— 在真实 dev 页面 + 真实 `<video>` 上自然 `ended`，断言回绕后续播。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug996_loop_runtime.cjs            # 开循环，三场景须 resumed + 零控制台错误
 *   node tauri-shell/verify/verify_bug996_loop_runtime.cjs --teeth    # 子进程关循环，须 FAIL + exit 1（有牙证明）
 *
 * 不在 dev 栈时打印 SKIP 并 exit 0（GUI 终验交用户双击 `bin/orig-hub.exe`）。
 *
 * 场景：
 *   A `items=1, index=0, continuous 缺省`          非多选开循环 ⇒ 回本条 currentTime≈0 且 paused=false、index 不变
 *   B `items=2, index=1, continuous: true`          多选末尾开循环 ⇒ 回绕后真实 <video> src 变链首、index 回 0、paused=false
 *   C `items=2, index=0, continuous: true`          多选首条开循环 ⇒ 段间推进到 index=1 且 paused=false
 *   D `items=2, index=0, continuous 缺省`           非多选（但浏览范围 2 条）开循环 ⇒ **留在本条**：
 *                                                   index 仍 0、src 不变、paused=false（BUG-1036 判据）
 *
 * BUG-1036：多选必须**显式**传 `continuous: true`。旧脚本用 `items.length` 冒充「多选」，
 * 正是本次事故的同一类错误（判据读「范围多大」而不是「本次怎么进来的」）。
 *
 * 关键：选择器必须排除隐藏的下一集预载 `<video data-testid="next-episode-preload">`，
 * 否则会选错元素把「回绕后正在播」误判成「停住」。
 */
'use strict'

const path = require('node:path')
const { spawnSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const IDS = [2356, 2374]
const ROOT = path.resolve(__dirname, '..', '..')

// 排除隐藏的下一集预载 <video>（data-testid="next-episode-preload"）：它排在真实播放器前，
// 选错元素会把「回绕后正在播」误判成「停住」。
const VIDEO = '[data-testid="media-viewer"] video:not([data-testid="next-episode-preload"])'

// BUG-1041：真实条目都带 `duration`。旧脚本用裸数据（无 duration）⇒ VideoPlayer 的
// `computePlayedSegments(null, null)` 得到 `played=[{0,Infinity}]` ⇒ 到末尾走"跨段推进"
// seek 回 0（假续播，与循环开关无关），把 onTime 末端绕过循环判定的真 bug 掩盖成全绿。
// 这里必须带真实 duration，让 played 成为有限区间、真正走到 onTime 的末端分支。
const DURATION = { 2356: 574, 2374: 1023 }
const item = (id) => ({
  key: `media-${id}`,
  chatId: 0,
  messageId: id,
  kind: 'video',
  caption: `loop probe ${id}`,
  description: null,
  src: `${DAEMON}/api/media/items/${id}/raw`,
  poster: null,
  episodeNo: null,
  seriesId: null,
  duration: DURATION[id],
})

async function openScenario(page, ids, index, openLoop, continuous) {
  await page.evaluate(
    ({ items, idx, cont }) => window.__origStore.getState().openViewer({
      items, index: idx, title: 'loop probe',
      ...(cont ? { continuous: true } : {}),
    }),
    { items: ids.map(item), idx: index, cont: Boolean(continuous) },
  )
  await page.waitForFunction(
    (sel) => {
      const v = document.querySelector(sel)
      return !!v && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 1
    },
    { timeout: 20000, intervalMs: 200, args: [VIDEO] },
  )
  if (!openLoop) return
  // 唤起控制条（onMouseEnter -> pokeControls），再点循环开关。
  await page.evaluate(() => {
    const host = document.querySelector('[data-testid="media-viewer"]') || document.querySelector('video').parentElement
    host.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="player-loop"]'), { timeout: 5000, intervalMs: 100 })
  await page.evaluate((sel) => {
    const v = document.querySelector(sel)
    v.muted = true
    v.volume = 0
    const btn = document.querySelector('[data-testid="player-loop"]')
    if (btn.getAttribute('data-active') !== '1') btn.click()
  }, VIDEO)
  await page.waitForFunction(
    () => document.querySelector('[data-testid="player-loop"]')?.getAttribute('data-active') === '1',
    { timeout: 5000, intervalMs: 100 },
  )
}

/** 把 currentTime 推到末尾前 0.6s，等 ended 真发生；再「等它发生」判定是否回绕续播。 */
async function playToEnd(page) {
  const before = await page.evaluate(async (sel) => {
    const v = document.querySelector(sel)
    const target = Math.max(0, v.duration - 0.6)
    v.currentTime = target
    try { await v.play() } catch (_e) { /* ignore */ }
    return { target, duration: v.duration, src: v.currentSrc || v.src }
  }, VIDEO)
  let ended = true
  try {
    await page.waitForFunction(
      (sel) => {
        const v = document.querySelector(sel)
        return !v || v.currentTime < 1 || v.ended
      },
      { timeout: 8000, intervalMs: 100, args: [VIDEO] },
    )
  } catch (_e) { ended = false }
  let settled = true
  try {
    await page.waitForFunction(
      (sel, prevSrc) => {
        const v = document.querySelector(sel)
        return v && ((v.currentSrc || v.src) !== prevSrc || v.paused === false)
      },
      { timeout: 4000, intervalMs: 150, args: [VIDEO, before.src] },
    )
  } catch (_e) { settled = false }
  // 真判据是「回绕后确实在播」，不是「换源了」。换源要加载元数据 / canplay 才补播，
  // 立即采样会把「正在起播」误判成「停住」。有界等待 + 轨迹，等它发生。
  const t0 = Date.now()
  let resumed = false
  try {
    await page.waitForFunction(
      (sel) => {
        const v = document.querySelector(sel)
        return v && v.paused === false && v.currentTime > 0.05
      },
      { timeout: 10000, intervalMs: 150, args: [VIDEO] },
    )
    resumed = true
  } catch (_e) { /* 超时即真停住 */ }
  const resumeMs = Date.now() - t0
  const after = await page.evaluate((sel) => {
    const v = document.querySelector(sel)
    return {
      index: window.__origStore.getState().viewer?.index,
      src: v ? (v.currentSrc || v.src) : null,
      t: v ? v.currentTime : null,
      paused: v ? v.paused : null,
      ended: v ? v.ended : null,
    }
  }, VIDEO)
  return { before, ended, settled, resumed, resumeMs, after }
}

function run() {
  const argv = process.argv.slice(2)
  const openLoop = !argv.includes('--loop=off')
  const teeth = argv.includes('--teeth')

  if (teeth) {
    /* 子进程关循环：判据仍是「应续播」，实际停住 ⇒ FAIL + exit 1，证明脚本有牙。 */
    const proc = spawnSync(process.execPath, [__filename, '--loop=off'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 300000,
    })
    const hasFail = /verify_bug996_loop_runtime: FAIL/.test(proc.stdout || '')
    if (proc.status !== 1 || !hasFail) {
      console.log('FAIL teeth — 关循环时未抓到「停住」（脚本无牙）')
      process.exit(1)
    }
    console.log('verify_bug996_loop_runtime --teeth: OK')
    process.exit(0)
  }

  ;(async () => {
    let browser
    try {
      browser = await cdp.launch()
    } catch (e) {
      console.log('SKIP dev stack unavailable:', e && e.message ? e.message : e)
      process.exit(0)
    }
    const scenarios = [
      // BUG-1036：多选 = `continuous: true`（真信号）；`items.length` 不是判据。
      { label: 'A single (items=1, index=0)', ids: [IDS[0]], index: 0, continuous: false, expectIndex: 0, expectSrcChange: false },
      { label: 'B multi last (items=2, index=1, continuous)', ids: IDS, index: 1, continuous: true, expectIndex: 0, expectSrcChange: true },
      { label: 'C multi first (items=2, index=0, continuous)', ids: IDS, index: 0, continuous: true, expectIndex: 1, expectSrcChange: true },
      { label: 'D non-multi with wide range (items=2, index=0, no continuous)', ids: IDS, index: 0, continuous: false, expectIndex: 0, expectSrcChange: false },
    ]
    const failed = []
    try {
      for (const sc of scenarios) {
        console.log(`\n=== ${sc.label} ===`)
        const page = await browser.newPage()
        await page.goto(APP)
        await page.waitForFunction(() => !!window.__origStore, { timeout: 30000, intervalMs: 200 })
        const opened = await openScenario(page, sc.ids, sc.index, openLoop, sc.continuous)
        console.log('opened:', JSON.stringify(opened))
        const res = await playToEnd(page)
        console.log('playToEnd:', JSON.stringify(res))
        const errs = (await page.consoleErrors()).filter((x) => !x.includes('favicon'))
        console.log('consoleErrors:', errs.length, JSON.stringify([...new Set(errs)].slice(0, 2)))
        // BUG-1036：判据不止「续播了」——非多选还必须**留在本条**（index 不变、src 不变），
        // 否则「循环」等于「连播」，用户看到的正是播完跳下一个视频。
        const srcChanged = res.after.src !== res.before.src
        const okScenario = res.ended && res.resumed && errs.length === 0
          && res.after.index === sc.expectIndex
          && srcChanged === sc.expectSrcChange
        console.log(
          `${okScenario ? 'ok  ' : 'FAIL'} ${sc.label} — ended=${res.ended} resumed=${res.resumed} ` +
          `index=${res.after.index}(want ${sc.expectIndex}) srcChanged=${srcChanged}(want ${sc.expectSrcChange}) errs=${errs.length}`,
        )
        if (!okScenario) failed.push(sc.label)
      }
    } finally {
      await browser.close()
    }
    const total = scenarios.length
    console.log(`\nverify_bug996_loop_runtime: ${total - failed.length}/${total}`)
    if (failed.length) {
      console.log('verify_bug996_loop_runtime: FAIL')
      process.exit(1)
    }
    console.log('verify_bug996_loop_runtime: OK')
  })().catch((e) => {
    console.error('RUNTIME_FAILED', e && e.stack ? e.stack : e)
    process.exit(1)
  })
}

run()
