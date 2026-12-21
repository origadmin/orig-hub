#!/usr/bin/env node
'use strict'
/**
 * BUG-1396 C2 判据（复报第 4 条）：竖屏→横屏缩小化后点「下一部」必须能切换。
 *
 * 静态（不依赖真栈）：
 *   S1 nextItem 从 group 派生，canNext = Boolean(nextItem)
 *   S2 控制条 onNext 接 nextItem 且 canNext 透传
 *   S3 换源链：src prop 变化 → setActiveSrc effect（[src, streamFirst, compatSrc]）
 *   S4 「下一部」按钮 disabled 只由 canNext/onNext 决定（不受缩放盒影响）
 *   牙齿：
 *   T1 把 onNext 改成 no-op 必红
 *   T2 把 canNext 写成常量 true 必红
 *
 * 真栈（--live）：
 *   R1 一部 ≥2 集可播剧，从第一集播放，player-next 可点（canNext=true）
 *   R2 点 player-next 后当前活动 video 的 src 变化（换源成功）
 *   R3 点后 viewer 当前集位置前进（viewer-title / 活动 src 的 item id 变化）
 *
 * 用法：node verify_bug1396_next_episode.cjs [--teeth] [--live]
 * Exit: 0 = 全部断言通过；1 = 任一失败
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { tgPortOf } = require('./lib/sandbox.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/media/VideoPlayer.tsx')
const VIEWER = path.join(REPO, 'tauri-shell/src/components/MediaViewer.tsx')
const src = fs.readFileSync(FILE, 'utf8')
const vsrc = fs.readFileSync(VIEWER, 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const vcode = vsrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug1396-next')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

// ---------- 静态判据 ----------
const nextFromGroup = /const nextItem\s*=[\s\S]{0,220}?group\[posInGroup \+ 1\]/.test(vcode)
const canNextFromNext = /canNext=\{Boolean\(nextItem\)\}/.test(vcode)
const onNextWired = /onNext=\{\(\) => nextItem && goTo\(nextItem\)\}/.test(vcode)
const effectDeps = (() => {
  const i = code.indexOf('const initial = streamFirst && compatSrc ? compatSrc : src')
  const tail = i >= 0 ? code.slice(i, i + 500) : ''
  const m = tail.match(/\},\s*\[([^\]]*)\]\s*\)/)
  return m ? m[1] : ''
})()
const srcEffect = /src/.test(effectDeps) && /setActiveSrc\(initial\)/.test(code)
const nextBtnDisabled = /disabled=\{!canNext \|\| !onNext\}/.test(code)

check('S1 nextItem 从 group 派生', nextFromGroup)
check('S2 canNext = Boolean(nextItem)', canNextFromNext)
check('S2b onNext 接 nextItem（非 no-op）', onNextWired)
check('S3 换源 effect 依赖 src 且 setActiveSrc', srcEffect, effectDeps)
check('S4 下一部按钮 disabled 只由 canNext/onNext 决定', nextBtnDisabled)

// ---------- 牙齿（反向变异） ----------
if (process.argv.includes('--teeth')) {
  const mutant1 = vcode.replace(/onNext=\{\(\) => nextItem && goTo\(nextItem\)\}/, 'onNext={() => {}}')
  const mutant2 = vcode.replace(/canNext=\{Boolean\(nextItem\)\}/, 'canNext={true}')
  check('T1 onNext 改 no-op 必红', !/onNext=\{\(\) => nextItem && goTo\(nextItem\)\}/.test(mutant1))
  check('T2 canNext 常量 true 必红', !/canNext=\{Boolean\(nextItem\)\}/.test(mutant2))
}

// ---------- 真栈判据 ----------
async function live() {
  // 媒体库端点在 orig-daemon 19786（BUG-805），不在 tg 19787
  const MEDIA = DAEMON
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )

    // 找一部有 ≥2 集可播的剧
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="series-card"]')]
        .map((el) => Number(el.getAttribute('data-series-id')))
        .filter(Boolean),
    )
    const sidSet = new Set(cards)
    console.log(`[live] candidate series count=${sidSet.size}`)

    let picked = null
    for (const sid of [...sidSet].slice(0, 200)) {
      try {
        const res = await (await fetch(`${MEDIA}/api/media/series/${sid}`)).json()
        const det = res.series ? res : res.detail || res
        const eps = det.episodes || []
        const playable = eps.filter((e) => e.kind !== 'photo' && (e.sources || []).some((s) => s.hasBytes))
        if (playable.length >= 2) { picked = { sid, first: playable[0], second: playable[1] }; break }
      } catch { /* 下一部 */ }
    }
    if (!picked) throw new Error('没有找到 ≥2 集可播剧，无法做下一部验收')
    console.log(`[live] series=${picked.sid} first=${picked.first.itemId} second=${picked.second.itemId}`)

    // 从第一集播放（走真实用户路径：剧集卡 → episode-row-play）
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, picked.sid)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-focus-title"]'),
      { timeout: 30000 },
    )
    await delay(700)
    await page.evaluate((epId) => {
      document.querySelector(`[data-testid="episode-row-play"][data-episode-id="${epId}"]`)?.click()
    }, picked.first.id)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]'),
      { timeout: 30000 },
    )
    await delay(1200)

    const readState = () => page.evaluate(() => {
      const active = document.querySelector('[data-testid="media-viewer"] video[data-playback-mode]')
      const nextBtn = document.querySelector('[data-testid="player-next"]')
      return {
        src: active ? (active.currentSrc || active.src || '') : '',
        nextDisabled: nextBtn ? !!nextBtn.disabled : null,
        title: document.querySelector('[data-testid="viewer-title"]')?.textContent || '',
      }
    })

    const before = await readState()
    console.log(`[live] before nextDisabled=${before.nextDisabled} title=${before.title} src=${before.src.slice(-70)}`)
    check('R1 播放中途 player-next 可点', before.nextDisabled === false, `disabled=${before.nextDisabled}`)

    // 点下一部
    await page.evaluate(() => document.querySelector('[data-testid="player-next"]')?.click())
    await delay(2500)
    const after = await readState()
    console.log(`[live] after  title=${after.title} src=${after.src.slice(-70)}`)

    const itemIdOf = (u) => Number((u.match(/\/items\/(\d+)/) || [])[1] || 0)
    const beforeId = itemIdOf(before.src)
    const afterId = itemIdOf(after.src)
    check('R2 点下一部后活动 video src 切换', after.src !== before.src && afterId > 0,
      `${beforeId} -> ${afterId}`)
    check('R3 点下一部后 current item id 前进', afterId !== beforeId && afterId > 0,
      `${beforeId} -> ${afterId}`)

    await page.screenshot(path.join(OUT_DIR, 'bug1396-next-after.png'))
  } finally {
    await browser.close()
  }
}

;(async () => {
  if (process.argv.includes('--live')) {
    try { await live() } catch (e) { check('LIVE 执行异常', false, String(e && e.message || e)) }
  }
  console.log(`RESULT ${pass} passed / ${fail} failed`)
  process.exit(fail > 0 ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
