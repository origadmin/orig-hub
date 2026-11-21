'use strict'

/**
 * verify_series_frame_poster.cjs — 剧集封面「无图 ⇒ 抽视频帧」验收（含反向证伪 + CDP 真实渲染）。
 *
 * 设计真源：docs/design/episode-frame-poster.md
 * 用户 2026-11-06 第 3 条：「剧集中,当视频没图的时候应该抽出视频中的某一帧
 * 作为图片.当前显示无图ICON」。
 *
 * A 纯函数判据（esbuild 转译 lib/seriesFrame.ts）+ 反向变异（装回「一律不抽帧」必红）
 * B vite 实际服务模块码含新符号（防 BUG-400 陈旧模块假绿）
 * C CDP 真实浏览器渲染：真实无封面剧集 ⇒ 左栏 series-cover-frame 为 data:image、
 *   ICON 不在；截图 verify_shots/series_frame_poster.png
 * 找不到夹具 / 引擎不可用 ⇒ NO_FIXTURE / ENGINE_PENDING，非零退出，**不假绿**。
 */

const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'lib', 'seriesFrame.ts')
const SHOTS = path.join(ROOT, 'verify_shots')
const EVIDENCE = path.join(SHOTS, 'series_frame_poster.json')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const VITE = APP.replace(/\/$/, '')
const DAEMON = 'http://127.0.0.1:19786'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail === undefined ? null : detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

function load(source) {
  const out = esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18' })
  const mod = { exports: {} }
  const stubRequire = (p) => p.includes('api/media')
    ? { mediaItemStreamUrl: (id) => `/api/media/items/${id}/stream` }
    : require(p)
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.code)(mod, mod.exports, stubRequire)
  return mod.exports
}

const src = fs.readFileSync(SRC, 'utf8')
const api = load(src)
const yes = () => true
const no = () => false

// ---------- A 纯函数判据 ----------
const videoEp = (id, kind = 'video', poster = null) => ({ itemId: id, kind, poster })
const detail = (o) => ({ coverKind: 'video', coverItemId: null, coverHasBytes: undefined, episodes: [], ...o })

check('已有封面 ⇒ 不抽帧', api.seriesFrameTarget(detail({}), 'http://x/cover.jpg', yes) === null)
check('coverKind=video + 可解码封面条目 ⇒ 选它',
  api.seriesFrameTarget(detail({ coverItemId: 2187 }), null, yes) === 2187)
check('封面条目不可解码 ⇒ 退到第一条视频分集',
  api.seriesFrameTarget(detail({ coverItemId: 9999, episodes: [videoEp(2186)] }), null,
    (id) => id === 2186) === 2186)
check('photo 分集跳过',
  api.seriesFrameTarget(detail({ episodes: [videoEp(100, 'photo'), videoEp(200)] }), null, yes) === 200)
check('coverHasBytes=false ⇒ 不抽帧（BUG-250）',
  api.seriesFrameTarget(detail({ coverHasBytes: false, episodes: [videoEp(300)] }), null, yes) === null)
check('无可解码条目 ⇒ null',
  api.seriesFrameTarget(detail({ episodes: [videoEp(400)] }), null, no) === null)
check('抽帧 key 跨视图共用（BUG-1122：同条目只抽一次）', api.seriesFrameKey(2187) === 'v-2187-f10', api.seriesFrameKey(2187))
check('BUG-1122：plan 的端点恒为 /stream、key 恒为共用 key', (() => {
  const p = api.seriesFramePlan(2187, 435, 640)
  return p.src.endsWith('/stream') && p.key === 'v-2187-f10' && p.seekTo === 30 && p.maxW === 640
})(), api.seriesFramePlan(2187, 435, 640))
check('片头黑场规避：长视频取 10% 且封顶 30s', api.seriesFrameSeek(435) === 30, api.seriesFrameSeek(435))
check('片头黑场规避：短视频不越过片尾', api.seriesFrameSeek(20) === 3, api.seriesFrameSeek(20))
check('片头黑场规避：无时长时退到 3s（不是 1s）', api.seriesFrameSeek(null) === 3, api.seriesFrameSeek(null))

// 反向证伪：装回旧实现（有可解码视频也不抽帧）后，同一份夹具必须判红。
// 夹具需带一条可解码视频分集：BUG-1122 后 target 的兜底来源是 episodes，
// 只给 coverItemId 会让新旧实现都返回 null，牙齿判据失效（旧脚本的坑）。
const legacy = load(src.replace(/if \(cover\) return null[\s\S]*?return null\r?\n}/, 'if (cover) return null\n  return null\n}'))
const toothDetail = detail({ coverItemId: 2187, episodes: [videoEp(2187)] })
const legacyResult = legacy.seriesFrameTarget(toothDetail, null, yes)
check('牙齿：装回旧实现必判红', legacyResult === null && api.seriesFrameTarget(toothDetail, null, yes) === 2187,
  `legacy=${legacyResult} new=${api.seriesFrameTarget(toothDetail, null, yes)}`)

// ---------- B vite 实际服务模块码 ----------
async function moduleCode(p) {
  const r = await fetch(VITE + p, { signal: AbortSignal.timeout(12000) })
  return { status: r.status, body: await r.text() }
}

async function staticChecks() {
  const detailMod = await moduleCode('/src/components/media/SeriesDetail.tsx')
  check('vite 服务 SeriesDetail 模块 200', detailMod.status === 200, detailMod.status)
  check('vite 模块含 seriesFrameTarget（防陈旧缓存）', detailMod.body.includes('seriesFrameTarget'))
  check('vite 模块含 series-cover-frame', detailMod.body.includes('series-cover-frame'))
  check('vite 模块含 series-cover-fallback + data-reason',
    detailMod.body.includes('series-cover-fallback') && detailMod.body.includes('data-reason'))
  const posterCalls = [...detailMod.body.matchAll(/requestVideoPoster\(([\s\S]{0,180}?)\)/g)].map((m) => m[1])
  check('剧集详情抽帧统一走 seriesFramePlan（装回 /raw 或写死 1s 必判红）',
    posterCalls.length >= 2 && posterCalls.every((c) => c.includes('plan.src') || c.includes('framePlan.src')) &&
      !posterCalls.some((c) => c.includes('mediaItemUrl(')),
    `calls=${posterCalls.length}`)
  const lib = await moduleCode('/src/lib/seriesFrame.ts')
  check('vite 服务 seriesFrame.ts 200', lib.status === 200, lib.status)
  check('vite 服务的新 lib 含唯一判据', lib.body.includes('seriesFrameTarget'))
}

// ---------- C CDP 真实渲染 ----------
async function findFixture() {
  const r = await fetch(DAEMON + '/api/media/series?limit=200', { signal: AbortSignal.timeout(10000) })
  const list = await r.json()
  const rows = list.items || []
  for (const s of rows) {
    const d = await fetch(DAEMON + '/api/media/series/' + s.id, { signal: AbortSignal.timeout(10000) })
      .then((x) => x.json()).catch(() => null)
    if (!d) continue
    const eps = d.episodes || []
    const hasCover = (d.coverKind === 'photo' && d.coverItemId != null) || !!d.poster ||
      eps.some((e) => e.kind !== 'photo' && e.poster)
    if (hasCover) continue
    const playable = eps.find((e) => e.kind !== 'photo' && e.itemId &&
      ((e.sources || []).some((x) => x.hasBytes) || e.streamReady !== false))
    if (playable) return { id: s.id, title: s.title, itemId: playable.itemId }
  }
  return null
}

async function liveChecks() {
  const fixture = await findFixture()
  if (!fixture) {
    console.log('NO_FIXTURE — 库中找不到「无封面且含可解码视频分集」的剧集')
    process.exitCode = 2
    return
  }
  console.log(`  fixture: series ${fixture.id} (${fixture.title}) item ${fixture.itemId}`)
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    for (let i = 0; i < 3; i++) {
      try { await page.goto(APP, { waitForRoot: true, settleMs: 1800 }); break }
      catch (e) {
        const rs = await page.evaluate(() => document.readyState).catch(() => 'n/a')
        console.log(`  goto retry#${i + 1}: ${e.message}; readyState=${rs}`)
        if (i === 2) throw e
        await delay(2000)
      }
    }
    const navOk = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (!el) return false
      el.click(); return true
    })
    check('nav-series 可点击', navOk)
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 25000 })
    const clicked = await page.evaluate((sid) => {
      const root = document.querySelector(`[data-testid="series-card-root"][data-series-id="${sid}"]`)
      const card = (root && root.querySelector('[data-testid="series-card"]')) ||
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)
      if (!card) return false
      card.click(); return true
    }, fixture.id)
    check('目标剧集卡片可点击', clicked, `series=${fixture.id}`)
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="series-cover"]'))) break
      await delay(500)
    }
    // 抽帧需要 seek + 解码，给足 20s；期间轮询而非固定等待
    let frame = null
    for (let i = 0; i < 40; i++) {
      frame = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="series-cover-frame"]')
        const fb = document.querySelector('[data-testid="series-cover-fallback"]')
        return el ? { src: (el.getAttribute('src') || '').slice(0, 40), tag: el.tagName }
          : { fallback: fb ? fb.getAttribute('data-reason') : null }
      })
      if (frame.src) break
      await delay(500)
    }
    check('左栏剧集封面渲染抽帧图（不是 ICON）', !!frame.src, JSON.stringify(frame))
    check('抽帧图是 data:image（运行时帧，不落库）', /^data:image\//.test(frame.src || ''), frame.src)
    const iconGone = await page.evaluate(() => !document.querySelector('[data-testid="series-cover-fallback"]'))
    check('无图 ICON 已从剧集封面消失', iconGone)
    // 牙齿：seek 1s 命中片头黑场时，虽然 <img> 存在、ICON 消失，画面仍是全黑 ⇒ 必须判红。
    const luminance = await page.evaluate(async () => {
      const img = document.querySelector('[data-testid="series-cover-frame"]')
      if (!img || !(img instanceof HTMLImageElement)) return -1
      await img.decode().catch(() => {})
      const c = document.createElement('canvas')
      c.width = 32
      c.height = 18
      const ctx = c.getContext('2d', { willReadFrequently: true })
      if (!ctx) return -1
      ctx.drawImage(img, 0, 0, 32, 18)
      const d = ctx.getImageData(0, 0, 32, 18).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3
      return sum / (d.length / 4)
    })
    check('抽出的帧不是纯黑画面（seek 1s 黑帧必判红）', luminance > 8, `luma=${Number(luminance).toFixed(1)}`)
    await page.screenshot(path.join(SHOTS, 'series_frame_poster.png'))
    const shot = path.join(SHOTS, 'series_frame_poster.png')
    check('真实渲染截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000)
    fs.writeFileSync(EVIDENCE, JSON.stringify({ fixture, frame, luminance, checks, results }, null, 2))
  } finally {
    await browser.close().catch(() => {})
  }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  console.log('[A] pure predicate + mutation')
  console.log('[B] served module code')
  await staticChecks()
  console.log('[C] CDP live render')
  await liveChecks()
  const callSites = (fs.readFileSync(__filename, 'utf8').match(/^\s*check\(/gm) || []).length
  check('断言计数自检（脚本内 check 调用点 = 实跑 + 1）', callSites === checks + 1,
    `callSites=${callSites} checks=${checks}`)
  console.log(`PASS ${checks}/${checks}`)
  const prev = fs.existsSync(EVIDENCE) ? JSON.parse(fs.readFileSync(EVIDENCE, 'utf8')) : {}
  fs.writeFileSync(EVIDENCE, JSON.stringify({ ...prev, checks, results }, null, 2))
}
main().catch((e) => { console.error('VERIFY_FAIL', e && e.stack || e); process.exit(1) })
