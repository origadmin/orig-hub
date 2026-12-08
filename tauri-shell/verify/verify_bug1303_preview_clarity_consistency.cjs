#!/usr/bin/env node
'use strict'
/**
 * BUG-1303 判据：同一视频同一参数，浏览图只能由单帧直出产生；雪碧图不得二次编码覆盖。
 *
 * 层次：
 *   L2 静态：ensure_sprite_manifest 不写 media_item.poster；浏览图只走 ensure_browse_poster_first；
 *            纯读 sprite/meta/jpg/frame 端点零 update_media_item。
 *   L3 牙齿：装回雪碧图裁片落库 / 删单帧落库 / 倒序编排 / 纯读端点触发生成，均必红。
 *   L4 真 daemon：把目标条目的雪碧图临时换成红色 JPEG、删 poster marker，再命中 /sprite；
 *            浏览图字节必须不变。旧实现会从被污染的雪碧图裁片重写 poster，判红。
 *   S2 自测：--self-test 五组（三组源码变异 + 判据非恒绿 + 同值正例）不依赖实现状态。
 *
 * Run:
 *   node tauri-shell/verify/verify_bug1303_preview_clarity_consistency.cjs [--static-only] [--live] [--self-test]
 * Env: BUG1303_DAEMON=http://127.0.0.1:19786
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '../..')
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1303_DAEMON || SCHEME + '127.0.0.1:19786'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')
const REQUIRE_LIVE = process.argv.includes('--live')

const ROUTES_REL = 'download-engine/crates/orig-media/src/routes.rs'
const DAEMON_REL = 'download-engine/crates/orig-daemon/src/routes.rs'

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

/* ---------- L2/L3：源码契约（只作结构门，主判据在 L4 落库真源） ---------- */

function fnBody(src, signature) {
  const start = src.indexOf(signature)
  if (start < 0) return null
  const brace = src.indexOf('{', start)
  if (brace < 0) return null
  let depth = 0
  for (let i = brace; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return src.slice(brace, i + 1)
    }
  }
  return null
}

const contractBackend = (src) => {
  const sprite = fnBody(src, 'pub async fn ensure_sprite_manifest')
  const preview = fnBody(src, 'pub async fn ensure_preview_artifacts')
  const first = fnBody(src, 'async fn ensure_browse_poster_first')
  if (!sprite || !preview || !first) return false
  return (
    // 用户可观察契约：雪碧图生成/命中路径不再二次编码覆盖浏览图。
    !/persist_browse_poster\s*\(/.test(src) &&
    !/update_media_item\s*\(/.test(sprite) &&
    // 浏览图唯一落库来自单帧直出，且编排顺序是“浏览图先、雪碧图后”。
    /persist_preview_poster\(st, id, &key, &rev, &encoded\)/.test(first) &&
    preview.indexOf('ensure_browse_poster_first') >= 0 &&
    preview.indexOf('ensure_sprite_manifest') >= 0 &&
    preview.indexOf('ensure_browse_poster_first') < preview.indexOf('ensure_sprite_manifest')
  )
}

const contractReadOnly = (src) => {
  const meta = fnBody(src, 'pub async fn media_item_sprite_meta')
  const jpg = fnBody(src, 'pub async fn media_item_sprite_jpg')
  const frame = fnBody(src, 'pub async fn media_item_sprite_frame')
  return !!meta && !!jpg && !!frame &&
    [meta, jpg, frame].every((body) => !/ensure_sprite_manifest\s*\(/.test(body) &&
      !/update_media_item\s*\(/.test(body))
}

const contractRoutes = (src) =>
  /\/api\/media\/items\/:id\/sprite\/meta/.test(src) &&
  /\/api\/media\/items\/:id\/sprite\.jpg/.test(src) &&
  /\/api\/media\/items\/:id\/sprite\/frame\/:index/.test(src)

function staticGate() {
  const r = read(ROUTES_REL)
  const d = read(DAEMON_REL)
  ok('L2-1 浏览图唯一落库路径，雪碧图不再写 poster', contractBackend(r))
  ok('L2-2 sprite/meta|jpg|frame 是纯读，不触发生成也不写库', contractReadOnly(r))
  ok('L2-3 三个只读端点仍注册在 daemon', contractRoutes(d))

  const injected = r.replace(
    '    // 生成锁：同一 item 并发请求只起一次 ffmpeg',
    '    persist_browse_poster(st, id, &manifest).await?;\n    // 生成锁：同一 item 并发请求只起一次 ffmpeg')
  ok('T1 牙齿：把雪碧图裁片落库装回命中路径 ⇒ L2-1 必红', !contractBackend(injected))

  const noFirst = r.replace(
    'persist_preview_poster(st, id, &key, &rev, &encoded).await?;',
    'let _ = encoded;')
  ok('T2 牙齿：删单帧直出落库 ⇒ L2-1 必红', !contractBackend(noFirst))

  const reversed = r.replace(
    /let \(poster_done, poster_err\) = match ensure_browse_poster_first[\s\S]{0,1800}?let \(sprite, sprite_err\) = match ensure_sprite_manifest/,
    (m) => m.replace(/let \(poster_done, poster_err\) = match ensure_browse_poster_first[\s\S]*?\};\n/, '')
      .replace(/let \(sprite, sprite_err\) = match ensure_sprite_manifest/, 'let (poster_done, poster_err) = (false, None);\n    let (sprite, sprite_err) = match ensure_sprite_manifest'))
  ok('T3 牙齿：编排倒序成雪碧图先行 ⇒ L2-1 必红', !contractBackend(reversed))

  const metaBody = fnBody(r, 'pub async fn media_item_sprite_meta')
  const generating = metaBody
    ? r.replace(metaBody, metaBody.replace(
      '    let dir = sprite_dir(&st).await;',
      '    let _ = ensure_sprite_manifest(&st, id).await;\n    let dir = sprite_dir(&st).await;'))
    : r
  ok('T4 牙齿：只读 meta 改为触发生成 ⇒ L2-2 必红', !contractReadOnly(generating))
}

/* ---------- S2：判据自身验牙 ---------- */
const posterUnchanged = (before, after) => before === after

function selfTest() {
  const r = read(ROUTES_REL)
  const injected = r.replace(
    '    // 生成锁：同一 item 并发请求只起一次 ffmpeg',
    '    persist_browse_poster(st, id, &manifest).await?;\n    // 生成锁：同一 item 并发请求只起一次 ffmpeg')
  ok('ST1 自测：雪碧图裁片落库变异必须让契约红', !contractBackend(injected))

  const noFirst = r.replace(
    'persist_preview_poster(st, id, &key, &rev, &encoded).await?;',
    'let _ = encoded;')
  ok('ST2 自测：单帧落库缺失变异必须让契约红', !contractBackend(noFirst))

  const missingPreview = r.replace('pub async fn ensure_preview_artifacts(', 'fn retired_preview_artifacts(')
  ok('ST3 自测：编排真源不存在必须让契约红', !contractBackend(missingPreview))

  ok('ST4 自测：判据不得把「poster 被改写」判成通过', !posterUnchanged('before', 'after'))
  ok('ST5 自测：前后字节相同必须判通过', posterUnchanged('same', 'same'))
}

/* ---------- L4：真 daemon 落库真源 ---------- */

async function json(p, options) {
  const r = await fetch(DAEMON + p, options)
  let body = null
  try { body = await r.json() } catch { /* status 由调用方判 */ }
  return { status: r.status, body }
}

async function findFixture() {
  const list = await json('/api/media/items?limit=500')
  const items = list.body?.items || []
  for (const item of items) {
    if (item.kind === 'video' && item.bytesPresence === 'present' && (item.duration || 0) > 0) {
      return item
    }
  }
  return null
}

function ffmpegPathOf(cfg) {
  const p = (cfg.plugins || []).find((x) => x.id === 'ffmpeg' && x.enabled && x.path)
  return p ? p.path : null
}

function spriteRev(settings) {
  return `v4-${settings.tileLong}-${settings.spriteQuality}-${settings.posterQuality}-${settings.intervalMinSecs}`
}

async function getItem(id) {
  return json('/api/media/items/' + id)
}

async function ensureArtifacts(id) {
  const created = await json('/api/media/preview/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ itemIds: [id] }),
  })
  if (created.status !== 200) return { created, meta: null, item: null }
  const until = Date.now() + 180000
  let meta = null
  let item = null
  while (Date.now() < until) {
    meta = await json('/api/media/items/' + id + '/sprite/meta')
    item = await getItem(id)
    if (meta.status === 200 && item.status === 200 &&
        typeof item.body?.poster === 'string' && item.body.poster.length > 0) break
    await sleep(1000)
  }
  return { created, meta, item }
}

async function apiGate() {
  const health = await json('/health')
  ok('L4-0 真 daemon 可达', health.status === 200, 'status=' + health.status)
  if (health.status !== 200) return null

  const cfg = await json('/api/config')
  const settings = await json('/api/media/preview/settings')
  const ffmpeg = ffmpegPathOf(cfg.body || {})
  const root = cfg.body?.effective_download_root
  ok('L4-1 真 daemon 给出下载根、配置版本与 ffmpeg 路径',
    cfg.status === 200 && settings.status === 200 && !!ffmpeg && typeof root === 'string' && root.length > 0,
    JSON.stringify({ root, ffmpeg, settings: settings.status }))

  const item0 = await findFixture()
  if (!item0) {
    if (REQUIRE_LIVE) ok('L4-2 找到可生成预览图的视频夹具', false, '库内无可用视频')
    else skip('L4-2 找到可生成预览图的视频夹具', '库内无可用视频')
    return null
  }
  ok('L4-2 找到可生成预览图的视频夹具', true, 'id=' + item0.id)

  const art = await ensureArtifacts(item0.id)
  ok('L4-3 后台编排生成浏览图与雪碧图', art.created.status === 200 &&
    art.meta?.status === 200 && typeof art.item?.body?.poster === 'string' && art.item.body.poster.length > 0,
    JSON.stringify({ created: art.created.status, meta: art.meta?.status, poster: typeof art.item?.body?.poster }))
  if (art.meta?.status !== 200 || !art.item?.body?.poster) return null

  const key = String(item0.contentHash || item0.id)
  const rev = spriteRev(settings.body)
  const dir = path.join(root, '.orighub', 'sprites')
  const jpg = path.join(dir, `${key}.${rev}.jpg`)
  const marker = path.join(dir, `${key}.${rev}.poster.done`)
  if (!fs.existsSync(jpg)) {
    if (REQUIRE_LIVE) ok('L4-4 找到当前版本雪碧图文件', false, jpg)
    else skip('L4-4 找到当前版本雪碧图文件', jpg)
    return null
  }
  ok('L4-4 找到当前版本雪碧图文件', true, jpg)

  const originalPoster = art.item.body.poster
  const originalJpg = fs.readFileSync(jpg)
  const originalMarker = fs.existsSync(marker) ? fs.readFileSync(marker) : null
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bug1303-'))
  const poison = path.join(temp, 'poison.jpg')
  let spriteHit = null
  let afterSprite = null
  let afterFrame = null
  try {
    execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'color=c=red:s=64x64', '-frames:v', '1', '-y', poison,
    ], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })
    if (originalMarker) fs.unlinkSync(marker)
    fs.writeFileSync(jpg, fs.readFileSync(poison))

    // 旧实现在缓存命中时会读这张被污染的雪碧图，裁中间帧二次编码写回 media_item.poster。
    spriteHit = await json('/api/media/items/' + item0.id + '/sprite')
    afterSprite = await getItem(item0.id)
    ok('L4-5 雪碧图生成/命中绝不改写浏览图', spriteHit.status === 200 &&
      afterSprite.body?.poster === originalPoster,
      JSON.stringify({ status: spriteHit.status, changed: afterSprite.body?.poster !== originalPoster }))

    await json('/api/media/items/' + item0.id + '/sprite/frame/0')
    await json('/api/media/items/' + item0.id + '/sprite/meta')
    afterFrame = await getItem(item0.id)
    ok('L4-6 纯读帧/清单绝不改写浏览图', afterFrame.body?.poster === originalPoster,
      JSON.stringify({ changed: afterFrame.body?.poster !== originalPoster }))
  } finally {
    fs.writeFileSync(jpg, originalJpg)
    if (originalMarker) fs.writeFileSync(marker, originalMarker)
    else if (fs.existsSync(marker)) fs.unlinkSync(marker)
    await json('/api/media/items/' + item0.id, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ poster: originalPoster }),
    })
    fs.rmSync(temp, { recursive: true, force: true })
  }
  return { itemId: item0.id }
}

async function main() {
  if (SELF_TEST) {
    selfTest()
    console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
    process.exitCode = fail ? 1 : 0
    return
  }
  staticGate()
  if (!STATIC_ONLY) await apiGate()
  else skip('L4 真 daemon', '--static-only')
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  fail += 1
  console.error('FAIL harness error', e)
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skipped + ' skipped')
  process.exitCode = 1
})
