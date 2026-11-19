#!/usr/bin/env node
'use strict'

/**
 * verify_bug978_playable_first_frame.cjs —— HEVC 可播性判据验收。
 *
 * 保留 BUG-978 历史文件名；判据已由 BUG-1078 纠正：
 *   - BUG-978 曾用 `cdp.launch()`（默认 headless=true）测 item 2374 得 videoWidth=0，
 *     据此把 hevc/hev1/hvc1 写入 DENY_CODEC。verify/lib/cdp.cjs:830 明确默认 headless，
 *     且 headless 下 videoWidth 恒 0 ⇒ 该证据是测量假象。
 *   - BUG-1078 用 `verify_hevc_direct_capability.cjs`（headless:false）在 Edge 157 对
 *     12 个真栈 HEVC/mov 样本实测：12/12 readyState>=2 && videoWidth>0，
 *     首帧 0.12–0.92s；同一 item 2374 首帧 0.18s/1920x1080。
 *   - 结论：HEVC 可直投；可播性判据 = 真实解码，非 codec 名、非 canPlayType。
 *     真解不了的形式（MPEG-TS 容器、mpeg4 等老编码）继续禁用并保留 halted 出口。
 *
 * 判据：
 *   S1 后端 DENY_CODEC 不含 hevc/hev1/hvc1，仍含真实不可解码族 + DENY_CONTAINER；
 *   S2 前端只读 /format.directPlayable，无本地 codec 黑名单；
 *   S3 单测钉住 HEVC→true；
 *   S4 /stream 无副本仍 410 + halted + 生成副本出口（针对真不可播项）；
 *   S5 实测探针必须 headless:false（headless 的 videoWidth 不得作结论）；
 *   R0 真栈 HEVC /format=true；MPEG-TS item /format=false 且 /stream=410；
 *   R1 有头 CDP 加载 HEVC /raw 真实出帧（readyState>=2 && videoWidth>0）。
 *
 * Usage: HEVC_ITEM/MPEGTS_ITEM 可覆盖；--static-only / --teeth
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
const PROBE_CJS = path.join(__dirname, 'verify_hevc_direct_capability.cjs')
const DAEMON = `http://127.0.0.1:${Number(process.env.DAEMON_PORT || 19786)}`
const HEVC_ITEM = Number(process.env.HEVC_ITEM || 415)
const MPEGTS_ITEM = Number(process.env.MPEGTS_ITEM || 488)
const WATCH_MS = Number(process.env.PROBE_WATCH_MS || 8000)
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
  const routes = src.routes
  const api = stripComments(src.api)
  const vp = stripComments(src.vp)
  const denyAt = rs.indexOf('const DENY_CODEC')
  const denyBlock = denyAt >= 0 ? rs.slice(denyAt, rs.indexOf('];', denyAt)) : ''
  const noCopyAt = routes.indexOf('"no playable copy is available')
  const noCopyBlock = noCopyAt >= 0 ? routes.slice(noCopyAt - 200, noCopyAt + 500) : ''

  check('S1 后端 DENY_CODEC 不含 hevc 族，保留真实不可解码族',
    /derive_direct_playable/.test(rs) &&
      !/"(hevc|hev1|hvc1)"/.test(denyBlock) &&
      /"mpeg4"/.test(denyBlock) &&
      /DENY_CONTAINER/.test(rs) && /"mpegts"/.test(rs),
    `deny=${denyBlock.trim().slice(0, 120)}`)
  check('S2 前端只读 directPlayable，无本地 codec 黑名单',
    /return fmt\?\.directPlayable !== false/.test(api) && !/NATIVE_DENY_CODEC/.test(api))
  check('S3 单测钉住 HEVC→可直投',
    /for codec in \["hevc", "hev1", "hvc1"\]/.test(src.engine) &&
      /Some\(true\), "codec=\{codec\}"/.test(src.engine))
  check('S4 真不可播项：/stream 410 + halted + 生成副本出口',
    /StatusCode::GONE/.test(noCopyBlock) &&
      /"x-orig-stream",\s*HeaderValue::from_static\("unavailable"\)/.test(noCopyBlock) &&
      /haltMissingPlayableCopy\('stream-unavailable'\)/.test(vp) &&
      /data-testid="player-generate-playable-copy"/.test(vp))
  check('S5 实测探针 headless:false',
    /cdp\.launch\(\{\s*headless:\s*false\s*\}\)/.test(src.probe) &&
      /readyState>=2 && videoWidth>0/.test(src.probe))
}

function teeth(src) {
  console.log('[反向证伪] 静态变异')
  const cases = [
    {
      name: 'T1 后端恢复 hevc 黑名单 ⇒ S1 必红',
      target: 'S1 后端 DENY_CODEC 不含 hevc 族，保留真实不可解码族',
      mutate: (s) => ({
        ...s,
        engine: s.engine.replace(
          'const DENY_CODEC: &[&str] = &["mpeg4"',
          'const DENY_CODEC: &[&str] = &["hevc", "hev1", "hvc1", "mpeg4"',
        ),
      }),
    },
    {
      name: 'T2 前端恢复本地黑名单 ⇒ S2 必红',
      target: 'S2 前端只读 directPlayable，无本地 codec 黑名单',
      mutate: (s) => ({ ...s, api: `${s.api}\nconst NATIVE_DENY_CODEC = /hevc/` }),
    },
    {
      name: 'T3 单测改回 HEVC→false ⇒ S3 必红',
      target: 'S3 单测钉住 HEVC→可直投',
      mutate: (s) => ({ ...s, engine: s.engine.replace('Some(true), "codec={codec}"', 'Some(false), "codec={codec}"') }),
    },
    {
      name: 'T4 探针改回 headless ⇒ S5 必红',
      target: 'S5 实测探针 headless:false',
      mutate: (s) => ({ ...s, probe: s.probe.replace('headless: false', 'headless: true') }),
    },
  ]
  let red = 0
  for (const c of cases) {
    const snapshotFails = [...fails]
    const snapshotChecks = checks
    staticChecks(c.mutate(src))
    const hit = fails.includes(c.target) && fails.length > snapshotFails.length
    checks = snapshotChecks
    fails.length = snapshotFails.length
    console.log(`  ${hit ? '✓' : '✗'} ${c.name}`)
    if (hit) red += 1
  }
  console.log(`TEETH: ${red === cases.length ? 'OK' : 'FAIL'}（${red}/${cases.length} 判红）`)
  if (red !== cases.length) fails.push('TEETH 未全部判红')
}

async function assertBackendFacts() {
  const hRes = await fetch(`${DAEMON}/api/media/items/${HEVC_ITEM}/format`)
  const h = await hRes.json()
  check('R0a HEVC /format 判可直投',
    hRes.status === 200 && h.directPlayable === true && /hevc|hev1|hvc1/.test(h?.format?.codec || ''),
    `status=${hRes.status} codec=${h?.format?.codec} directPlayable=${h.directPlayable}`)
  const mRes = await fetch(`${DAEMON}/api/media/items/${MPEGTS_ITEM}/format`)
  const m = await mRes.json()
  check('R0b MPEG-TS /format 判不可直投',
    mRes.status === 200 && m.directPlayable === false,
    `status=${mRes.status} container=${m?.format?.container} directPlayable=${m.directPlayable}`)
  const sRes = await fetch(`${DAEMON}/api/media/items/${MPEGTS_ITEM}/stream`)
  check('R0c MPEG-TS /stream 410 unavailable',
    sRes.status === 410 && sRes.headers.get('x-orig-stream') === 'unavailable',
    `status=${sRes.status} x-orig-stream=${sRes.headers.get('x-orig-stream')}`)
}

async function runtime() {
  console.log('[运行时] 真栈 · HEVC 原文件直投真实出帧（headless:false）')
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.evaluate((url) => {
      document.body.innerHTML = ''
      document.body.style.background = '#000'
      const v = document.createElement('video')
      v.id = 'probe'
      v.muted = true
      v.autoplay = true
      v.preload = 'auto'
      v.playsInline = true
      v.style.width = '480px'
      v.style.height = '270px'
      window.__p = { t0: performance.now(), firstFrameAt: null, maxReady: 0 }
      v.addEventListener('loadeddata', () => {
        if (v.videoWidth > 0 && window.__p.firstFrameAt === null) {
          window.__p.firstFrameAt = (performance.now() - window.__p.t0) / 1000
        }
      })
      v.src = url
      document.body.appendChild(v)
      void v.play().catch(() => {})
    }, `${DAEMON}/api/media/items/${HEVC_ITEM}/raw`)

    const deadline = Date.now() + WATCH_MS
    let state = null
    while (Date.now() < deadline) {
      state = await page.evaluate(() => {
        const p = window.__p
        const v = document.getElementById('probe')
        if (!p || !v) return null
        p.maxReady = Math.max(p.maxReady, v.readyState)
        return {
          firstFrameAt: p.firstFrameAt,
          maxReady: p.maxReady,
          videoWidth: v.videoWidth,
          currentTime: v.currentTime,
          error: v.error ? `${v.error.code}` : null,
        }
      })
      if (!state) break
      if (state.firstFrameAt !== null && state.videoWidth > 0) break
      await delay(300)
    }
    check('R1 HEVC /raw 真实出帧（readyState>=2 && videoWidth>0）',
      Boolean(state && state.maxReady >= 2 && state.videoWidth > 0 && state.error === null),
      JSON.stringify(state))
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
    probe: fs.readFileSync(PROBE_CJS, 'utf8'),
  }
  console.log('[静态] HEVC 可播性判据（BUG-1078 纠正）')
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
