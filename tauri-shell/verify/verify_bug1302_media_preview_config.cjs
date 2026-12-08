#!/usr/bin/env node
'use strict'
/**
 * BUG-1302 判据：媒体图质量配置 / 只读时间轴帧条 / 浏览图优先 / 后台任务化。
 *
 * L1 行为：cargo test 真跑 Rust 纯函数（配置范围、ffmpeg gate、时间轴目标帧、单格尺寸）
 * L2 静态：端点注册、UI 落点、编排顺序、唯一轮询 lane、灯箱层级
 * L3 反向证伪：改坏任一契约必须 FAIL
 * L4 真 daemon：配置 GET/PUT 往返 + 后台任务创建/列表/取消
 * L5 真浏览器 DOM：后台入队回执 + 灯箱 computed z-index 高于普通弹窗
 *
 * Run: node tauri-shell/verify/verify_bug1302_media_preview_config.cjs [--static-only] [--self-test]
 * Env: BUG1302_DAEMON=http://127.0.0.1:29786 BUG1302_UI=http://127.0.0.1:5180/
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '../..')
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1302_DAEMON || SCHEME + '127.0.0.1:29786'
const UI = process.env.BUG1302_UI || SCHEME + '127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')

let pass = 0
let fail = 0
let skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, why) => { skipped += 1; console.log('SKIP ' + name + ' — ' + why) }
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ---------- L1：真跑 Rust 行为单测 ---------- */
function behaviorGate() {
  try {
    const out = execFileSync('cargo', [
      'test', '-p', 'orig-media', '--lib',
      '--manifest-path', 'download-engine/Cargo.toml',
      'bug1302', '--', '--test-threads=1',
    ], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 })
    const m = out.match(/test result: ok\. (\d+) passed; 0 failed/)
    ok('L1 BUG-1302 纯函数单测真跑且零失败', !!m, m ? m[0] : out.slice(-800))
  } catch (e) {
    ok('L1 BUG-1302 纯函数单测真跑且零失败', false, String(e.stdout || e.stderr || e).slice(-1200))
  }
}

/* ---------- L2/L3 静态契约 ---------- */
const routes = () => read('download-engine/crates/orig-media/src/routes.rs')
const daemon = () => read('download-engine/crates/orig-daemon/src/routes.rs')
const settingsPanel = () => read('tauri-shell/src/components/SettingsPanel.tsx')
const skipEditor = () => read('tauri-shell/src/components/media/SkipSegmentEditor.tsx')
const detail = () => read('tauri-shell/src/components/media/SeriesDetail.tsx')
const transcode = () => read('tauri-shell/src/domains/plugins/TranscodePanel.tsx')
const lightbox = () => read('tauri-shell/src/components/media/Lightbox.tsx')

const contractBackend = (r, d) =>
  /pub async fn ensure_preview_artifacts/.test(r) &&
  /ensure_browse_poster_first\(st, id, &settings\)/.test(r) &&
  /ensure_sprite_manifest\(st, id\)/.test(r) &&
  r.indexOf('ensure_browse_poster_first(st, id, &settings)') < r.indexOf('ensure_sprite_manifest(st, id)') &&
  /pub async fn get_media_preview_settings/.test(r) &&
  /pub async fn put_media_preview_settings/.test(r) &&
  /pub async fn create_preview_job/.test(r) &&
  /pub async fn list_preview_jobs/.test(r) &&
  /pub async fn cancel_preview_job/.test(r) &&
  /preview_gate_reason\(&current\)/.test(r) &&
  /sprite_rev_of\(s: &MediaPreviewSettings\)/.test(r) &&
  /api\/media\/preview\/settings/.test(d) &&
  /api\/media\/preview\/jobs/.test(d) &&
  /api\/media\/preview\/jobs\/:id\/cancel/.test(d)

const contractSettingsUi = (s) =>
  /loadMediaPreviewSettings/.test(s) &&
  /saveMediaPreviewSettings/.test(s) &&
  /data-testid="media-preview-settings"/.test(s) &&
  /data-testid="media-preview-gate-reason"/.test(s) &&
  /disabled=\{!previewSettings\.configurable \|\| previewSaving\}/.test(s) &&
  /media-preview-\$\{row\.key\}/.test(s)

const contractReadOnlyStrip = (e) =>
  /mediaItemSpriteMetaUrl\(itemId\)/.test(e) &&
  /mediaItemSpriteJpgUrl\(itemId\)/.test(e) &&
  /fillFromFrame\('start', i\)/.test(e) &&
  /fillFromFrame\('end', i\)/.test(e) &&
  !/mediaItemSpriteUrl\(/.test(e) &&
  !/\/api\/media\/items\/\$\{[^}]+\}\/sprite['"`]/.test(e)

const contractBackgroundUi = (dt, tr) =>
  /createPreviewJobs\(/.test(dt) &&
  /preview-frames-generate-background/.test(dt) &&
  /preview-frames-job-notice/.test(dt) &&
  /listPreviewJobs/.test(tr) &&
  /cancelPreviewJob/.test(tr) &&
  /previewJobsSignature/.test(tr) &&
  /addPollLane\(\{[\s\S]{0,4000}key: 'transcode-jobs'/.test(tr) &&
  (tr.match(/addPollLane\(\{/g) || []).length === 1

const contractLightbox = (l) =>
  /top-\[var\(--titlebar-h\)\] z-\[70\]/.test(l)

function staticGate() {
  const r = routes(); const d = daemon()
  const s = settingsPanel(); const e = skipEditor()
  const dt = detail(); const tr = transcode(); const l = lightbox()
  ok('L2-1 后端编排真源 + 配置/任务端点注册', contractBackend(r, d))
  ok('L2-2 设置页四项配置受 ffmpeg gate 且禁用时给原因', contractSettingsUi(s))
  ok('L2-3 区间帧条只读 meta+jpg，点帧只写秒数', contractReadOnlyStrip(e))
  ok('L2-4 后台生成入队 + 唯一轮询 lane 的媒体图片任务区', contractBackgroundUi(dt, tr))
  ok('L2-5 灯箱是最上层查看态 z-[70]', contractLightbox(l))

  const noGate = r.replace('preview_gate_reason(&current).unwrap_or("ffmpeg not ready")', '"stub"')
  ok('T1 牙齿：去掉 PUT 的 ffmpeg 409 gate ⇒ L2-1 必红', !contractBackend(noGate, d))
  const reversed = r.replace(
    /let \(poster_done, poster_err\) =[\s\S]{0,2400}?let \(sprite, sprite_err\) =/,
    'let (sprite, sprite_err) = (None, None); let (poster_done, poster_err) = (false, None);')
  ok('T2 牙齿：把编排顺序改坏 ⇒ L2-1 必红', !contractBackend(reversed, d))
  const generateStrip = e.replace('mediaItemSpriteMetaUrl(itemId)', 'mediaItemSpriteUrl(itemId)')
  ok('T3 牙齿：区间面改调生成端点 ⇒ L2-3 必红', !contractReadOnlyStrip(generateStrip))
  const secondLane = tr.replace(
    "key: 'transcode-jobs'", "key: 'preview-jobs'")
  ok('T4 牙齿：新增第二条轮询 lane ⇒ L2-4 必红', !contractBackgroundUi(dt, secondLane))
  const oldZ = l.replace('top-[var(--titlebar-h)] z-[70]', 'top-[var(--titlebar-h)] z-50')
  ok('T5 牙齿：灯箱退回普通弹窗层 ⇒ L2-5 必红', !contractLightbox(oldZ))
}

/* ---------- 判据自身验牙：每组反例都必须让对应契约变红 ---------- */
function selfTest() {
  const r = routes(); const d = daemon()
  const s = settingsPanel(); const e = skipEditor()
  const dt = detail(); const tr = transcode(); const l = lightbox()

  const noGate = r.replace('preview_gate_reason(&current).unwrap_or("ffmpeg not ready")', '"stub"')
  ok('ST1 自测：删 ffmpeg gate 后契约必须红', !contractBackend(noGate, d))

  const reversed = r.replace(
    /let \(poster_done, poster_err\) =[\s\S]{0,2400}?let \(sprite, sprite_err\) =/,
    'let (sprite, sprite_err) = (None, None); let (poster_done, poster_err) = (false, None);')
  ok('ST2 自测：浏览图/雪碧图编排倒序后契约必须红', !contractBackend(reversed, d))

  const generateStrip = e.replace('mediaItemSpriteMetaUrl(itemId)', 'mediaItemSpriteUrl(itemId)')
  ok('ST3 自测：只读帧条改调生成端点后契约必须红', !contractReadOnlyStrip(generateStrip))

  const secondLane = tr.replace("key: 'transcode-jobs'", "key: 'preview-jobs'")
  ok('ST4 自测：新增第二条轮询 lane 后契约必须红', !contractBackgroundUi(dt, secondLane))

  const oldZ = l.replace('top-[var(--titlebar-h)] z-[70]', 'top-[var(--titlebar-h)] z-50')
  ok('ST5 自测：灯箱退回普通弹窗层后契约必须红', !contractLightbox(oldZ))

  ok('ST6 自测：未变异源码仍须全绿',
    contractBackend(r, d) && contractSettingsUi(s) && contractReadOnlyStrip(e) &&
    contractBackgroundUi(dt, tr) && contractLightbox(l))
}

/* ---------- L4：真 daemon API 往返 ---------- */
async function json(p, options) {
  const r = await fetch(DAEMON + p, options)
  let body = null
  try { body = await r.json() } catch { /* caller checks status */ }
  return { status: r.status, body }
}
async function findFixture() {
  const list = await json('/api/media/series')
  if (!Array.isArray(list.body?.items)) return null
  for (const s of list.body.items) {
    const d = await json('/api/media/series/' + s.id)
    const ep = (d.body?.episodes || []).find((x) => x.kind === 'video' && x.itemId > 0)
    if (ep) return { seriesId: s.id, itemId: ep.itemId }
  }
  return null
}
async function apiGate() {
  const health = await json('/health')
  ok('L4-0 真 daemon 可达', health.status === 200, 'status=' + health.status)
  if (health.status !== 200) return null

  const before = await json('/api/media/preview/settings')
  ok('L4-1 配置端点返回真值 + ffmpeg gate', before.status === 200 &&
    typeof before.body?.configurable === 'boolean' &&
    [256, 384, 512, 768].includes(before.body?.tileLong),
    JSON.stringify(before.body))
  if (before.status === 200 && before.body.configurable) {
    const nextInterval = before.body.intervalMinSecs === 6 ? 4 : 6
    const saved = await json('/api/media/preview/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intervalMinSecs: nextInterval }),
    })
    ok('L4-2 真 PUT 改变生效值', saved.status === 200 && saved.body?.intervalMinSecs === nextInterval,
      JSON.stringify(saved.body))
    const reread = await json('/api/media/preview/settings')
    ok('L4-3 GET 回读与 PUT 响应一致', reread.body?.intervalMinSecs === nextInterval,
      JSON.stringify(reread.body))
    await json('/api/media/preview/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intervalMinSecs: before.body.intervalMinSecs }),
    })
  } else {
    skip('L4-2/L4-3 配置往返', 'ffmpeg 未就绪，409 gate 生效')
  }

  const fixture = await findFixture()
  if (!fixture) { skip('L4 后台任务', '库内没有视频条目'); return null }
  const created = await json('/api/media/preview/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ itemIds: [fixture.itemId] }),
  })
  ok('L4-4 真后台任务创建返回任务快照', created.status === 200 &&
    typeof created.body?.id === 'string' && created.body?.total === 1,
    JSON.stringify(created.body))
  const listed = await json('/api/media/preview/jobs')
  ok('L4-5 任务列表包含刚创建的任务', listed.status === 200 &&
    (listed.body || []).some((j) => j.id === created.body?.id), 'status=' + listed.status)
  if (created.status === 200) {
    const cancelled = await json('/api/media/preview/jobs/' + created.body.id + '/cancel', { method: 'POST' })
    ok('L4-6 取消端点回读 cancelRequested', cancelled.status === 200 &&
      cancelled.body?.cancelRequested === true, JSON.stringify(cancelled.body))
  }
  return fixture
}

/* ---------- L5：真浏览器 DOM ---------- */
async function domGate(ctx) {
  if (STATIC_ONLY || !ctx) { skip('L5 真 DOM', STATIC_ONLY ? '--static-only' : '无可用夹具'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(1800)
    // 用当前视图真正可见的卡片，而不是 API 第一页夹具 —— 列表筛选/分页会让夹具不在 DOM 里。
    const ids = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="series-card"]'))
        .slice(0, 8)
        .map((el) => el.getAttribute('data-series-id'))
        .filter(Boolean))
    let opened = false
    for (const sid of ids) {
      await page.evaluate((id) => {
        document.querySelector('[data-testid="series-card"][data-series-id="' + id + '"]')?.click()
      }, sid)
      await sleep(1400)
      if (await page.evaluate(() => !!document.querySelector('[data-testid="series-preview-frames"]'))) {
        opened = true
        break
      }
      await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
      await sleep(1000)
    }
    ok('L5-0 找到含视频集的可见剧集', opened, JSON.stringify(ids))
    if (!opened) return
    await page.evaluate(() => document.querySelector('[data-testid="series-preview-frames"]')?.click())
    await sleep(1200)
    ok('L5-1 详情面板有后台生成按钮',
      await page.evaluate(() => !!document.querySelector('[data-testid="preview-frames-generate-background"]')))
    await page.evaluate(() => document.querySelector('[data-testid="preview-frames-generate-background"]')?.click())
    let notice = null
    const until = Date.now() + 10000
    while (Date.now() < until) {
      notice = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="preview-frames-job-notice"]')
        return el ? el.textContent : null
      })
      if (notice) break
      await sleep(250)
    }
    ok('L5-2 后台入队回执在真 DOM 可见', !!notice && notice.trim().length > 0, String(notice))

    // 有已生成产物时，灯箱必须压在普通弹窗之上（M1 的原始报障）。
    const poster = await page.evaluate(() =>
      document.querySelector('[data-testid="preview-frames-poster-open"]') !== null)
    if (poster) {
      await page.evaluate(() => document.querySelector('[data-testid="preview-frames-poster-open"]')?.click())
      let z = null
      const until2 = Date.now() + 6000
      while (Date.now() < until2) {
        z = await page.evaluate(() => {
          const lb = document.querySelector('[data-testid="lightbox"]')
          const dialog = document.querySelector('[data-testid="preview-frames-dialog"]')?.parentElement
          return lb ? {
            lightbox: Number(getComputedStyle(lb).zIndex),
            dialog: dialog ? Number(getComputedStyle(dialog).zIndex) : null,
          } : null
        })
        if (z && z.lightbox > 0) break
        await sleep(250)
      }
      ok('L5-3 灯箱 computed z-index 高于生成弹窗',
        !!z && z.lightbox >= 70 && (z.dialog === null || z.lightbox > z.dialog), JSON.stringify(z))
    } else {
      skip('L5-3 灯箱层级', '本夹具还没有已落库浏览图')
    }
  } finally {
    await browser.close()
  }
}

async function main() {
  if (SELF_TEST) {
    selfTest()
    console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
    process.exitCode = fail ? 1 : 0
    return
  }
  behaviorGate()
  staticGate()
  let ctx = null
  try {
    if (!STATIC_ONLY) ctx = await apiGate()
    await domGate(ctx)
  } finally { /* 产物与任务均为可再生产物，不回滚夹具 */ }
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  fail += 1
  console.error('FAIL harness error', e)
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
  process.exitCode = 1
})
