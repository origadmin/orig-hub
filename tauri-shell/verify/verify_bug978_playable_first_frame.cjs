#!/usr/bin/env node
'use strict'

/**
 * verify_bug978_playable_first_frame.cjs —— HEVC 支持口径验收（BUG-978 / BUG-1047 A / BUG-1073）。
 *
 * 本脚本保留了 BUG-978 的历史文件名，但判据已随两次裁定迁移：
 *   1. 2026-11-09 干净短 HEVC 样本在 Edge/Chrome 156 上实测可解 —— 那是**内核能力**；
 *   2. 2026-11-13 真实 1080p HEVC/mov（item 2374）直投 `/raw` 8–12s 零帧 —— 那是**真实字节**；
 *   3. 2026-11-18 BUG-1047 A 把可播性真源收进后端 `derive_direct_playable()`，
 *      hevc/hev1/hvc1 一律 `directPlayable=false`；
 *   4. 2026-11-19 BUG-1075：无兼容副本时 `/stream` 410，播放器不得回退 `/raw`，
 *      必须停在 halted 并给「生成可播放副本」出口。
 *
 * 因此「HEVC 能播」的当前唯一保证路径是：**显式生成 H.264/mp4 兼容副本**，
 * 不是按 codec 名放开直投，也不是恢复播放期 live ffmpeg。
 *
 * 判据：
 *   S1 后端 DENY_CODEC 收录 hevc/hev1/hvc1；
 *   S2 前端只读 `/format.directPlayable`，不再自带本地黑名单；
 *   S3 `/stream` 无副本返回 410 + x-orig-stream: unavailable；
 *   S4 无副本时不回退 `/raw`、进 halted + 生成副本出口；
 *   R0 真栈 /format=false 且 /stream=410；
 *   R1 点开后只发 probe，不发 `/stream` 媒体请求、不发 `/raw`；
 *   R2 停在 halted[stream-unavailable]，且「生成可播放副本」可见。
 *
 * Usage: APP_PORT/SERIES_ID/EP_INDEX/ITEM_ID 可覆盖；--static-only / --teeth
 * Exit: 0 全通过 / 2 断言失败
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const MEDIA_RS = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'media.rs')
const ROUTES_RS = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs')
const API_TS = path.join(ROOT, 'tauri-shell', 'src', 'api', 'media.ts')
const VP_TS = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'VideoPlayer.tsx')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug978')
const APP_URL = `http://127.0.0.1:${Number(process.env.APP_PORT || 5180)}/`
const DAEMON = `http://127.0.0.1:${Number(process.env.DAEMON_PORT || 19786)}`
const ITEM_ID = Number(process.env.ITEM_ID || 2374)
const SERIES_ID = Number(process.env.SERIES_ID || 1021)
const EP_INDEX = Number(process.env.EP_INDEX || 3)
const TEETH = process.argv.includes('--teeth')
const STATIC_ONLY = process.argv.includes('--static-only') || TEETH

let checks = 0
const fails = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) fails.push(name)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

function staticChecks(src) {
  const rs = stripComments(src.engine)
  // routes.rs 内含字符串/文档示例，简单 stripComments 会吞掉下行代码；此判据只看原文字面量。
  const routes = src.routes
  const api = stripComments(src.api)
  const vp = stripComments(src.vp)
  const denyAt = rs.indexOf('const DENY_CODEC')
  const denyBlock = denyAt >= 0 ? rs.slice(denyAt, rs.indexOf('];', denyAt)) : ''
  const noCopyAt = routes.indexOf('"no playable copy is available')
  const noCopyBlock = noCopyAt >= 0 ? routes.slice(noCopyAt - 200, noCopyAt + 500) : ''
  check('S1 后端 DENY_CODEC 收录 hevc/hev1/hvc1',
    /"hevc", "hev1", "hvc1"/.test(denyBlock) && /derive_direct_playable/.test(rs))
  check('S2 前端只读 directPlayable，无本地 codec 黑名单',
    /return fmt\?\.directPlayable !== false/.test(api) && !/NATIVE_DENY_CODEC/.test(api))
  check('S3 /stream 无副本返回 410 unavailable',
    /StatusCode::GONE/.test(noCopyBlock) &&
      /"x-orig-stream",\s*HeaderValue::from_static\("unavailable"\)/.test(noCopyBlock))
  check('S4 无副本不回退 /raw，进 halted + 生成副本出口',
    /const derivedFallback = nativePlayable && compatSrc && compatSrc !== src \? compatSrc : undefined/.test(vp) &&
      /haltMissingPlayableCopy\('stream-unavailable'\)/.test(vp) &&
      /data-testid="player-generate-playable-copy"/.test(vp))
}

function teeth(src) {
  console.log('[反向证伪] 静态变异')
  const cases = [
    {
      name: 'T1 后端放开 hevc ⇒ S1 必红',
      target: 'S1 后端 DENY_CODEC 收录 hevc/hev1/hvc1',
      mutate: (s) => ({ ...s, engine: s.engine.replace('"hevc", "hev1", "hvc1",', '') }),
    },
    {
      name: 'T2 前端恢复本地黑名单 ⇒ S2 必红',
      target: 'S2 前端只读 directPlayable，无本地 codec 黑名单',
      mutate: (s) => ({ ...s, api: `${s.api}\nconst NATIVE_DENY_CODEC = /hevc/` }),
    },
    {
      name: 'T3 无副本不再 410 ⇒ S3 必红',
      target: 'S3 /stream 无副本返回 410 unavailable',
      mutate: (s) => {
        const at = s.routes.indexOf('"no playable copy is available')
        if (at < 0) return s
        const cut = s.routes.lastIndexOf('StatusCode::GONE', at + 400)
        if (cut < 0 || cut < at - 400) return s
        return {
          ...s,
          routes: s.routes.slice(0, cut) + 'StatusCode::ACCEPTED' + s.routes.slice(cut + 'StatusCode::GONE'.length),
        }
      },
    },
    {
      name: 'T4 恢复 /raw 隐式回退 ⇒ S4 必红',
      target: 'S4 无副本不回退 /raw，进 halted + 生成副本出口',
      mutate: (s) => ({
        ...s,
        vp: s.vp.replace(
          'const derivedFallback = nativePlayable && compatSrc && compatSrc !== src ? compatSrc : undefined',
          'const derivedFallback = compatSrc && compatSrc !== src ? (nativePlayable ? compatSrc : src) : undefined',
        ),
      }),
    },
  ]
  let red = 0
  for (const c of cases) {
    const snapshot = [...fails]
    staticChecks(c.mutate(src))
    const hit = fails.length > snapshot.length && fails.includes(c.target)
    fails.length = snapshot.length
    checks -= 1
    console.log(`  ${hit ? '✓' : '✗'} ${c.name}`)
    if (hit) red += 1
  }
  console.log(`TEETH: ${red === cases.length ? 'OK' : 'FAIL'}（${red}/${cases.length} 判红）`)
  if (red !== cases.length) fails.push('TEETH 未全部判红')
}

async function assertBackendFacts() {
  const fmtRes = await fetch(`${DAEMON}/api/media/items/${ITEM_ID}/format`)
  const fmt = await fmtRes.json()
  check('R0a /format 判不可直投', fmtRes.status === 200 && fmt.directPlayable === false,
    `status=${fmtRes.status} codec=${fmt?.format?.codec} directPlayable=${fmt.directPlayable}`)
  const streamRes = await fetch(`${DAEMON}/api/media/items/${ITEM_ID}/stream`)
  check('R0b /stream 410 unavailable', streamRes.status === 410 &&
    streamRes.headers.get('x-orig-stream') === 'unavailable',
    `status=${streamRes.status} x-orig-stream=${streamRes.headers.get('x-orig-stream')}`)
}

async function runtime() {
  console.log('[运行时] 真栈 · HEVC 无兼容副本')
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    const network = { stream: [], raw: [] }
    page.conn.on('Network.responseReceived', (p) => {
      const u = String(p.response?.url || '')
      const rec = { status: p.response.status, url: u }
      if (/\/api\/media\/items\/\d+\/stream/.test(u)) network.stream.push(rec)
      if (/\/api\/media\/items\/\d+\/raw/.test(u)) network.raw.push(rec)
    })
    await page.goto(APP_URL)
    await delay(1200)
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 30000 },
    )
    await page.evaluate((id) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
    }, SERIES_ID)
    await delay(2500)
    network.stream.length = 0
    network.raw.length = 0
    await page.evaluate((idx) => {
      document.querySelectorAll('[data-testid="episode-pick"]')[idx]
        ?.querySelector('[data-testid="episode-row-play"]')?.click()
    }, EP_INDEX)
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="player-decode-error-halted"]')),
      { timeout: 25000 },
    )
    const state = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="player-decode-error-halted"]')
      const btn = document.querySelector('[data-testid="player-generate-playable-copy"]')
      return {
        reason: el?.getAttribute('data-reason') || null,
        halted: Boolean(el && getComputedStyle(el).display !== 'none'),
        fatal: Boolean(document.querySelector('[data-testid="player-decode-error"]')),
        generate: Boolean(btn && getComputedStyle(btn).display !== 'none'),
      }
    })
    const streamMedia = network.stream.filter((r) => !r.url.includes('probe=1'))
    check('R1 只发 probe，不发 /stream 媒体请求与 /raw',
      streamMedia.length === 0 && network.raw.length === 0,
      `stream=${JSON.stringify(streamMedia)} raw=${JSON.stringify(network.raw)}`)
    check('R2 停在 halted[stream-unavailable] 且有生成副本出口',
      state.halted && state.reason === 'stream-unavailable' && !state.fatal && state.generate,
      JSON.stringify(state))
    await page.screenshot(path.join(SHOTS, '01-hevc-no-copy-halted.png'))
  } finally {
    await browser.close()
  }
}

;(async () => {
  const src = {
    engine: fs.readFileSync(MEDIA_RS, 'utf8'),
    routes: fs.readFileSync(ROUTES_RS, 'utf8'),
    api: fs.readFileSync(API_TS, 'utf8'),
    vp: fs.readFileSync(VP_TS, 'utf8'),
  }
  console.log('[静态] HEVC 支持口径结构性判据')
  staticChecks(src)
  if (TEETH) teeth(src)
  if (!STATIC_ONLY) {
    await assertBackendFacts()
    await runtime()
  }
  console.log(`\nRESULT: ${fails.length ? `${fails.length} FAIL` : 'ALL PASS'}（${checks} checks）`)
  if (fails.length) {
    console.log('FAILED:', fails.join(' | '))
    process.exit(2)
  }
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : String(e))
  process.exit(2)
})
