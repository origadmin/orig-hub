#!/usr/bin/env node
'use strict'
/**
 * BUG-1301 判据：选帧浏览图不被裁切 + 生成图不再马赛克。
 *  L1 纯函数行为：spriteTileBackground（真转译执行，不是读字符串）
 *  L2 静态结构：两处消费点共用 helper；后端 384 / rev v4 / q:v 4 / JPEG 88
 *  L3 反向证伪：改回原生像素定位、rows 分母、旧尺寸必须 FAIL
 *  L4 真 daemon API：显式生成一条 → manifest 新 tile 尺寸 + 单帧真字节
 *  L5 真浏览器 DOM：候选格 / 帧格的 computed background-size/position
 *
 * Run: node tauri-shell/verify/verify_bug1301_sprite_frame_clarity.cjs [--static-only]
 * Env: BUG1301_DAEMON=http://127.0.0.1:29786 BUG1301_UI=http://127.0.0.1:5180/
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1301_DAEMON || SCHEME + '127.0.0.1:29786'
const UI = process.env.BUG1301_UI || SCHEME + '127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')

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

/* ---------- L2/L3 契约谓词 ---------- */
const contractFrontend = (detail, helper) =>
  /import \{ spriteTileBackground \} from '\.\.\/\.\.\/lib\/spriteFrame'/.test(detail) &&
  (detail.match(/spriteTileBackground\(/g) || []).length >= 2 &&
  /aspectRatio: frame\.ratio/.test(detail) &&
  /aspectRatio: `\$\{frameMeta\.tile_w\} \/ \$\{frameMeta\.tile_h\}`/.test(detail) &&
  !/backgroundPosition: [`']?-\$\{/.test(detail) &&
  /backgroundSize: `\$\{grid \* 100\}% \$\{grid \* 100\}%`/.test(helper) &&
  /Math\.floor\(idx \/ grid\)/.test(helper)
const contractBackend = (routes) =>
  // 锚到真实语句（断言字符串里也含同一字面量，不能只做裸串匹配）。
  /const LONG: f64 = 384\.0;\n/.test(routes) &&
  /const SPRITE_REV: &str = "v4";\n/.test(routes) &&
  /JpegEncoder::new_with_quality\(&mut out, 88\)\n/.test(routes) &&
  /"\-q:v",[\s\S]{0,160}?"4"/.test(routes) &&
  /sprite_clarity_contract_bug1301/.test(routes)

function staticGate() {
  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const helper = read('tauri-shell/src/lib/spriteFrame.ts')
  const routes = read('download-engine/crates/orig-media/src/routes.rs')
  ok('L2-1 两处选帧消费点共用百分比背景 helper', contractFrontend(detail, helper))
  ok('L2-2 后端 384 单格 / rev v4 / q:v 4 / JPEG 88', contractBackend(routes))

  const pixel = detail.replace(
    /style=\{spriteTileBackground\(imgUrl, frameMeta\.cols, i\)\}/,
    "style={{ backgroundPosition: `-${i * frameMeta.tile_w}px 0px` }}")
  ok('T1 牙齿：帧格退回原生像素定位 ⇒ L2-1 必红', !contractFrontend(pixel, helper))
  const rows = helper.replace(
    'backgroundSize: `${grid * 100}% ${grid * 100}%`',
    'backgroundSize: `${grid * 100}% 100%`')
  ok('T2 牙齿：分母退回 rows / 单轴 ⇒ L2-1 必红', !contractFrontend(detail, rows))
  const stretched = detail.replace('aspectRatio: frame.ratio', '')
  ok('T2b 牙齿：槽退回固定比例（竖版被拉伸）⇒ L2-1 必红', !contractFrontend(stretched, helper))
  const oldDims = routes.replace('const LONG: f64 = 384.0', 'const LONG: f64 = 160.0')
  ok('T3 牙齿：单格退回 160 ⇒ L2-2 必红', !contractBackend(oldDims))
  const oldRev = routes.replace('const SPRITE_REV: &str = "v4"', 'const SPRITE_REV: &str = "v3"')
  ok('T4 牙齿：rev 退回 v3（旧低清继续命中）⇒ L2-2 必红', !contractBackend(oldRev))
  const defaultQuality = routes.replace('JpegEncoder::new_with_quality(&mut out, 88)', 'write_to(Jpeg)')
  ok('T5 牙齿：JPEG 退回默认质量 ⇒ L2-2 必红', !contractBackend(defaultQuality))
}

/* ---------- L1 纯函数真行为（转译 TS 后执行） ---------- */
function behaviorGate() {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const src = read('tauri-shell/src/lib/spriteFrame.ts')
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const exportsObj = {}
  new Function('exports', 'require', js)(exportsObj, require)
  const fn = exportsObj.spriteTileBackground
  const s0 = fn('img.jpg', 10, 0)
  const s9 = fn('img.jpg', 10, 9)
  const s37 = fn('img.jpg', 10, 37)
  ok('L1-1 第 0 格映射到左上角',
    s0.backgroundSize === '1000% 1000%' && s0.backgroundPosition === '0.000000% 0.000000%',
    JSON.stringify(s0))
  ok('L1-2 第 9 格映射到首行末列', s9.backgroundPosition === '100.000000% 0.000000%', JSON.stringify(s9))
  ok('L1-3 第 37 格映射到第 4 行第 8 列',
    s37.backgroundPosition === '77.777778% 33.333333%', JSON.stringify(s37))
  ok('L1-4 单列退化为 0%（不产生除零）',
    fn('img.jpg', 1, 5).backgroundPosition === '0% 0%', JSON.stringify(fn('img.jpg', 1, 5)))
}

/* ---------- L4 真 daemon API ---------- */
async function json(p, options) {
  const r = await fetch(DAEMON + p, options)
  let body = null
  try { body = await r.json() } catch { /* handled by caller */ }
  return { status: r.status, body }
}

async function findFixture() {
  const list = await json('/api/media/series')
  if (!Array.isArray(list.body?.items)) return null
  for (const s of list.body.items) {
    const d = await json('/api/media/series/' + s.id)
    const ep = (d.body?.episodes || []).find(
      (e) => e.kind !== 'photo' && e.itemId > 0 && e.hasBytes !== false)
    if (ep) return { seriesId: s.id, itemId: ep.itemId }
  }
  return null
}

async function apiGate() {
  const health = await json('/health')
  ok('L4-0 真 daemon 可达', health.status === 200, 'status=' + health.status)
  const fixture = await findFixture()
  if (!fixture) { skip('L4 真生成', '库内没有可生成雪碧图的视频条目'); return null }
  const gen = await json('/api/media/items/sprite/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ item_ids: [fixture.itemId] }),
  })
  ok('L4-1 显式生成请求被真 daemon 接受', gen.status === 200, 'status=' + gen.status)
  let meta = null
  const until = Date.now() + 180000
  while (Date.now() < until) {
    meta = await json('/api/media/items/' + fixture.itemId + '/sprite/meta')
    if (meta.status === 200 && meta.body?.tile_w >= 384) break
    await sleep(1000)
  }
  ok('L4-2 新 manifest 单格长边 = 384（旧 v3 产物不再命中）',
    meta?.status === 200 && meta.body?.tile_w === 384 && meta.body?.tile_h > 0,
    JSON.stringify(meta?.body))
  if (meta?.status === 200) {
    const frame = await fetch(DAEMON + '/api/media/items/' + fixture.itemId + '/sprite/frame/0')
    ok('L4-3 新单帧仍有真实 JPEG 字节',
      frame.status === 200 && (frame.headers.get('content-type') || '').includes('image/jpeg'),
      'status=' + frame.status)
  }
  return meta?.status === 200 ? { ...fixture, cols: meta.body.cols } : null
}

/* ---------- L5 真浏览器 DOM ---------- */
async function domGate(ctx) {
  if (STATIC_ONLY || !ctx) { skip('L5 真 DOM', STATIC_ONLY ? '--static-only' : '无可用夹具'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(1800)
    await page.evaluate((sid) => {
      document.querySelector('[data-testid="series-card"][data-series-id="' + sid + '"]')?.click()
    }, ctx.seriesId)
    await sleep(2200)
    await page.evaluate(() => document.querySelector('[data-testid="series-cover-pick"]')?.click())
    const until = Date.now() + 12000
    let thumb = null
    while (Date.now() < until) {
      thumb = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="series-cover-option"][data-kind="video"][data-ready="1"]')
        const inner = el?.querySelector('[data-testid="series-cover-option-sprite"] > span')
        if (!inner) return null
        const cs = getComputedStyle(inner)
        return { size: cs.backgroundSize, pos: cs.backgroundPosition, repeat: cs.backgroundRepeat }
      })
      if (thumb) break
      await sleep(250)
    }
    ok('L5-1 候选格背景按 cols 缩放且用百分比定位',
      !!thumb && /1000% 1000%/.test(thumb.size) && /%/.test(thumb.pos) && !/px/.test(thumb.pos),
      JSON.stringify(thumb))
    await page.evaluate(() => document.querySelector('[data-testid="series-cover-pick-frame"]')?.click())
    let cell = null
    if (thumb) {
      const until2 = Date.now() + 8000
      while (Date.now() < until2) {
        cell = await page.evaluate(() => {
          const inner = document.querySelector('[data-testid="frame-pick-cell"] > span')
          if (!inner) return null
          const cs = getComputedStyle(inner)
          return { size: cs.backgroundSize, pos: cs.backgroundPosition }
        })
        if (cell) break
        await sleep(250)
      }
    }
    ok('L5-2 逐帧面板格子同样不露相邻帧',
      !!cell && /1000% 1000%/.test(cell.size) && /%/.test(cell.pos) && !/px/.test(cell.pos),
      JSON.stringify(cell))
  } finally {
    await browser.close()
  }
}

async function main() {
  staticGate()
  behaviorGate()
  let ctx = null
  try {
    if (!STATIC_ONLY) ctx = await apiGate()
    await domGate(ctx)
  } finally { /* 生成为可再生产物，不回滚夹具 */ }
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  fail += 1
  console.error('FAIL harness error', e)
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
  process.exitCode = 1
})
