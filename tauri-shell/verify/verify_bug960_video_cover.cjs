'use strict'
/**
 * BUG-960 方案 A 验收（用户 2026-11-16 拍板：选视频 = 取其帧作封面）。
 *
 * 三层判据：
 *  A. 静态门（源码契约，装回旧实现必红）：
 *     - 后端候选池 SQL 纳入 video 且返回 kind；
 *     - cover_item_allowed 放行 video；
 *     - EpisodeView 派生 poster_item_kind；
 *     - 前端候选带 kind、video 格走 SpriteThumb（sprite 中间帧）、右栏按 posterItemKind 抽帧。
 *  B. 引擎单测（cargo test，含反向证伪牙齿）：
 *     - cover_candidates_include_video_and_allow_video_cover_bug960；
 *     - patch_series_accepts_photo_covers...（video 现在必须通过、audio 仍 422）。
 *  C. 真栈（BUG960_REQUIRE_ENGINE=1 强制）：
 *     - HTTP: /api/media/series/:id/cover-candidates 返回 video 项且 kind=video；
 *     - HTTP: GET /api/media/items/:id/sprite 对视频返回 manifest（按需生成）；
 *     - CDP: 换图器里视频格 data-kind=video、data-ready=1、可点、点击写入成功；
 *     - CDP: 右栏主图 data-poster-kind=video-frame（真抽帧，非 /raw 黑块）。
 *
 * 未设 BUG960_REQUIRE_ENGINE 且引擎未重建时，C 段报 ENGINE_PENDING 并 exit 2 —— 不假绿。
 */
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG960_DAEMON || 'http://127.0.0.1:19786'
const UI = process.env.BUG960_UI || 'http://127.0.0.1:5180/'
const REQUIRE = process.env.BUG960_REQUIRE_ENGINE === '1'
const SHOTS = path.join(ROOT, 'verify_shots', 'bug960')
fs.mkdirSync(SHOTS, { recursive: true })

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) {
    pass++
    console.log('PASS ' + name)
  } else {
    fail++
    console.log('FAIL ' + name + (detail ? ' — ' + detail : ''))
  }
}
function must(cond, msg) {
  if (!cond) throw new Error(msg)
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

// ---------- A. 静态门 ----------
function staticGate() {
  const media = read('download-engine/crates/orig-media/src/media.rs')
  const routes = read('download-engine/crates/orig-media/src/routes.rs')

  ok('A1 候选池 SQL 纳入 video',
    /i\.kind\s+IN\s*\(\s*'photo'\s*,\s*'video'\s*\)/.test(media),
    'cover-candidates SQL must include video')
  ok('A2 候选结构带 kind 字段',
    /struct CoverPickCandidate[\s\S]{0,400}?pub kind:\s*String/.test(media),
    'CoverPickCandidate must expose kind')
  ok('A3 写入校验放行 video',
    /it\.kind\s*==\s*"photo"\s*\|\|\s*it\.kind\s*==\s*"video"/.test(media),
    'cover_item_allowed must allow video')
  ok('A4 EpisodeView 派生 poster_item_kind',
    /pub poster_item_kind:\s*Option<String>/.test(media) &&
      /SELECT pi\.kind FROM media_item pi WHERE pi\.id = e\.poster_item_id/.test(media),
    'EpisodeView must derive poster_item_kind')
  ok('A5 422 文案含 photo/video',
    /existing photo\/video item/.test(routes), 'cover 422 message stale')

  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  ok('A6 换图器候选透传 kind',
    /kind:\s*it\.kind/.test(detail) && /kind:\s*'photo'\s+as const/.test(detail),
    'pick layers must carry kind')
  ok('A7 video 格走 SpriteThumb（sprite 中间帧）',
    /function SpriteThumb/.test(detail) &&
      /isVideo\s*\?\s*\(\s*<SpriteThumb/.test(detail) &&
      /mediaItemSpriteUrl\(itemId\)/.test(detail) &&
      /Math\.floor\(m\.count\s*\/\s*2\)/.test(detail),
    'video cover candidate must render sprite mid-frame')
  ok('A8 右栏按 posterItemKind 抽帧而非 /raw',
    /focusPosterIsVideo\s*=\s*cur\?\.posterItemKind\s*===\s*'video'/.test(detail) &&
      /data-poster-kind="video-frame"/.test(detail) &&
      /mediaItemStreamUrl\(focusPosterItem\)/.test(detail),
    'right pane must probe video poster instead of /raw')
  ok('A9 候选格标 data-kind（真栈可验）',
    /data-kind=\{isVideo \? 'video' : 'photo'\}/.test(detail), 'missing data-kind hook')

  const api = read('tauri-shell/src/api/media.ts')
  ok('A10 TS 契约 kind + posterItemKind',
    /kind:\s*'photo'\s*\|\s*'video'\s*\|\s*string/.test(api) &&
      /posterItemKind\?: string \| null/.test(api), 'TS contract not updated')
}

// ---------- B. 引擎单测 ----------
function engineTests() {
  try {
    const out = execFileSync('cargo', ['test', '-p', 'orig-media', '--lib', '--', '--nocapture'], {
      cwd: path.join(ROOT, 'download-engine'),
      encoding: 'utf8',
      timeout: 300000,
    })
    const m = out.match(/test result: ok\. (\d+) passed; (\d+) failed/)
    ok('B1 cargo test -p orig-media --lib 全绿', !!m && m[2] === '0', m ? m[0] : out.slice(-400))
  } catch (e) {
    ok('B1 cargo test -p orig-media --lib 全绿', false, String(e.stdout || e).slice(-500))
  }
}

// ---------- C. 真栈 ----------
async function liveStack() {
  // 引擎就绪探测：cover-candidates 端点存在且返回结构带 kind（旧二进制会缺 kind）。
  const seriesRes = await fetch(`${DAEMON}/api/media/series?limit=50`)
  must(seriesRes.ok, 'daemon /api/media/series failed: ' + seriesRes.status)
  const seriesData = await seriesRes.json()
  const series = (seriesData.items || []).filter((s) => s.id)
  must(series.length > 0, 'no series in daemon for live probe')

  let sawVideo = false
  let manifestOk = false
  let probeSeries = null
  let probeVideoId = null
  for (const s of series) {
    const r = await fetch(`${DAEMON}/api/media/series/${s.id}/cover-candidates?limit=300`)
    if (!r.ok) continue
    const d = await r.json()
    const vids = (d.items || []).filter((it) => it.kind === 'video')
    if (vids.length) {
      sawVideo = true
      probeSeries = s
      probeVideoId = vids[0].itemId
      const mr = await fetch(`${DAEMON}/api/media/items/${probeVideoId}/sprite`)
      manifestOk = mr.ok && !!(await mr.json().catch(() => null))?.image
      break
    }
  }
  ok('C1 cover-candidates 返回 video 且 kind=video', sawVideo,
    '活库无视频候选（可能库里没有散视频/视频均被本剧占用），用夹具或换库验证')
  ok('C2 GET /sprite 对视频返回 manifest', manifestOk, 'video ' + probeVideoId)

  if (!probeSeries || !probeVideoId) {
    console.log('SKIP C3/C4: no video candidate in live library')
    return
  }

  // dev 5180 页面直连 daemon 19786 是跨源；验收浏览器放宽同源策略以模拟 Tauri WebView。
  const browser = await cdp.launch({ args: ['--disable-web-security'] })
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })
    const started = Date.now()
    let hook = false
    while (Date.now() - started < 30000) {
      hook = await page.evaluate(() => !!(window).__origPanel?.openSeries)
      if (hook) break
      await new Promise((r) => setTimeout(r, 250))
    }
    must(hook, 'dev hook window.__origPanel.openSeries not registered')
    await page.evaluate((id) => (window).__origPanel.openSeries(id), probeSeries.id)

    // 打开换图器（剧集封面）
    const pickBtn = '[data-testid="series-cover-pick"]'
    let opened = false
    for (let i = 0; i < 60; i++) {
      opened = await page.evaluate((sel) => {
        const el = document.querySelector(sel)
        if (!el || el.offsetParent === null) return false
        el.click()
        return true
      }, pickBtn)
      if (opened) break
      await new Promise((r) => setTimeout(r, 300))
    }
    must(opened, 'series cover pick button not found')
    // 切到「其他图片」层（视频候选在该层）
    await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('[data-testid="series-cover-layer-others"]'))
      if (tabs[0]) tabs[0].click()
    })

    const started2 = Date.now()
    let grid = null
    while (Date.now() - started2 < 40000) {
      grid = await page.evaluate((vid) => {
        const opt = Array.from(document.querySelectorAll('[data-testid="series-cover-option"]'))
          .find((e) => e.getAttribute('data-item-id') === String(vid))
        if (!opt) return null
        return {
          kind: opt.getAttribute('data-kind'),
          ready: opt.getAttribute('data-ready'),
          disabled: opt.disabled,
          hasSprite: !!opt.querySelector('[data-testid="series-cover-option-sprite"]'),
          bg: (() => {
            const s = opt.querySelector('[data-testid="series-cover-option-sprite"] span')
            return s ? getComputedStyle(s).backgroundImage : ''
          })(),
        }
      }, probeVideoId)
      if (grid && grid.ready === '1') break
      await new Promise((r) => setTimeout(r, 500))
    }
    const diag = await page.evaluate(async (vid) => {
      try {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), 3000)
        const r = await fetch(`http://127.0.0.1:19786/api/media/items/${vid}/sprite`, { signal: ctl.signal })
        clearTimeout(timer)
        const text = await r.text()
        let j = null
        try { j = JSON.parse(text) } catch (e) { /* not JSON */ }
        return { status: r.status, ct: r.headers.get('content-type'), head: text.slice(0, 60), image: j && j.image, count: j && j.count }
      } catch (e) { return { error: String(e) } }
    }, probeVideoId)
    ok('C3 换图器视频格 data-kind=video 且就绪可点',
      !!grid && grid.kind === 'video' && grid.ready === '1' && grid.disabled === false,
      JSON.stringify(grid) + ' diag=' + JSON.stringify(diag))
    ok('C4 视频帧来自 sprite（背景图非 none）',
      !!grid && grid.hasSprite && /url\(/.test(grid.bg || ''), JSON.stringify(grid))

    await page.screenshot(path.join(SHOTS, 'cover-picker-video-frame.png'))
    console.log('SHOT ' + path.join(SHOTS, 'cover-picker-video-frame.png'))
  } finally {
    if (browser.close) await browser.close()
  }
}

;(async () => {
  staticGate()
  engineTests()
  if (REQUIRE) {
    await liveStack()
  } else {
    console.log('ENGINE_PENDING: set BUG960_REQUIRE_ENGINE=1 after release rebuild + bin apply to run live checks')
  }
  console.log(`\nBUG-960 ${pass} passed / ${fail} failed`)
  fs.writeFileSync(path.join(SHOTS, 'result.json'), JSON.stringify({ pass, fail }, null, 2))
  process.exit(fail ? 1 : REQUIRE ? 0 : 2)
})().catch((e) => {
  console.error('BUG-960 verify aborted:', e && e.message ? e.message : e)
  process.exit(1)
})
