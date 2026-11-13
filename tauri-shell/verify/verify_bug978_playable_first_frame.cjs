#!/usr/bin/env node
'use strict'

/**
 * verify_bug978_playable_first_frame.cjs —— BUG-978 验收（含反向证伪）。
 *
 * 用户 2026-11-13：「逻辑完全不对. 缓存了没法播放.」
 *
 * 现场（CDP 实测，真栈）：1080p HEVC/mov 条目（item 2374）字节 703MB 完整在盘，
 * 点播放却先直投 `/raw`，`readyState=4`、`currentTime` 在走、`videoWidth` 恒 0（有声音无画面）
 * 8–12 秒，直到零帧预算（12s）耗尽切 `/stream` 才出画 ⇒ 用户读作「缓存了却不能播」。
 *
 * 判据：
 *   S1 编码黑名单必须收 hevc/hev1/hvc1（本机实测直投零帧，见 api/media.ts 注释）。
 *   R1 点播放后 **3500ms 内**必须出画（`videoWidth > 0`）。
 *   R2 出画那一刻的 `currentSrc` 必须是 `/stream`（转码/代理），**不得**是 `/raw`
 *      —— 这才是「不再先黑屏 12 秒」的直接证据。
 *   R3 底栏 `data-has-bytes="1"` 时不得再自称「无本地文件」（同一行两个答案）。
 *
 * 反向证伪：从黑名单里去掉 `hevc` ⇒ R1/R2 必红（首帧 >12s 或首帧时 src=/raw）。
 *
 * Usage: APP_PORT(5180) SERIES_ID(1021) EP_INDEX(3) node verify_bug978_playable_first_frame.cjs [--runtime]
 * Exit:  0 全通过 / 2 断言失败
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const MEDIA_TS = path.join(ROOT, 'tauri-shell', 'src', 'api', 'media.ts')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug978')
const APP_URL = `http://127.0.0.1:${Number(process.env.APP_PORT || 5180)}/`
const SERIES_ID = Number(process.env.SERIES_ID || 1021)
const EP_INDEX = Number(process.env.EP_INDEX || 3)
const FIRST_FRAME_BUDGET_MS = Number(process.env.FIRST_FRAME_BUDGET_MS || 3500)
const RUNTIME = process.argv.includes('--runtime')

let checks = 0
const fails = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) fails.push(name)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// ───────────────────────────── 静态段 ─────────────────────────────
console.log('[静态] 编码黑名单')
const mediaSrc = fs.readFileSync(MEDIA_TS, 'utf8')
const deny = mediaSrc.match(/const NATIVE_DENY_CODEC = \/(.+?)\//)
check(
  'S1 黑名单收录 hevc / hev1 / hvc1',
  !!deny && /hevc/.test(deny[1]) && /hev1/.test(deny[1]) && /hvc1/.test(deny[1]),
  deny ? deny[1] : 'not found',
)

// ───────────────────────────── 运行时段 ─────────────────────────────
async function runtime() {
  console.log('[运行时] 真栈 · 冷/静态代理首帧')
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto(APP_URL)
  await delay(1500)
  await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 30000 },
  )
  await delay(600)
  await page.evaluate((id) => {
    document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
  }, SERIES_ID)
  await delay(3000)

  const picked = await page.evaluate((idx) => {
    const rows = Array.from(document.querySelectorAll('[data-testid="episode-pick"]'))
    const row = rows[idx]
    row?.querySelector('[data-testid="episode-row-play"]')?.click()
    return {
      text: (row?.innerText || '').replace(/\s+/g, ' ').trim(),
      episodeId: row?.getAttribute('data-episode-id') ?? null,
    }
  }, EP_INDEX)
  console.log('PICK', JSON.stringify(picked))

  const t0 = Date.now()
  let firstFrame = null
  for (let i = 0; i < 60; i += 1) {
    await delay(150)
    const s = await page.evaluate(() => {
      const v = document.querySelector('video')
      return {
        w: v?.videoWidth ?? 0,
        src: v?.currentSrc || '',
        rs: v?.readyState ?? 0,
      }
    })
    if (s.w > 0) {
      firstFrame = { ms: Date.now() - t0, src: s.src, w: s.w, rs: s.rs }
      break
    }
    if (Date.now() - t0 > 15000) break
  }
  console.log('FIRST_FRAME', JSON.stringify(firstFrame))

  const pathOf = (u) => {
    try {
      return new URL(u).pathname
    } catch {
      return ''
    }
  }
  check(
    `R1 首帧在 ${FIRST_FRAME_BUDGET_MS}ms 内出现`,
    !!firstFrame && firstFrame.ms <= FIRST_FRAME_BUDGET_MS,
    firstFrame ? `${firstFrame.ms}ms w=${firstFrame.w}` : 'no frame within 15s',
  )
  check(
    'R2 首帧来自 /stream（不是 /raw）',
    !!firstFrame && /\/stream$/.test(pathOf(firstFrame.src)),
    firstFrame ? pathOf(firstFrame.src) : 'n/a',
  )

  // R3 底栏自相矛盾：有字节却说「无本地文件」
  const bar = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="viewer-status-bar"]')
    return {
      hasBytes: el?.getAttribute('data-has-bytes'),
      file: el?.querySelector('[data-testid="viewer-status-file"]')?.innerText || '',
      text: (el?.innerText || '').replace(/\s+/g, ' ').trim(),
    }
  })
  console.log('BAR', JSON.stringify(bar))
  check(
    'R3 有字节时底栏不自称「无本地文件」',
    !(bar.hasBytes === '1' && /无本地文件|no local file/.test(bar.file)),
    `hasBytes=${bar.hasBytes}`,
  )

  await page.screenshot(path.join(SHOTS, '01-first-frame.png'))
  await browser.close()
}

;(async () => {
  if (RUNTIME) await runtime()
  console.log(`\nRESULT: ${fails.length ? `${fails.length} FAIL` : 'ALL PASS'}`)
  if (fails.length) {
    console.log('FAILED:', fails.join(' | '))
    process.exit(2)
  }
})().catch((e) => {
  console.error('FATAL', e && e.message)
  process.exit(2)
})
