#!/usr/bin/env node
'use strict'
/**
 * BUG-1300 基础契约门禁（不再用自证式字符串 / 自造 mock 判据）：
 *  A. 入库面折叠行必须有入库动作；未入库零修正，已入库才显示修正。
 *  B. 换图「选中帧 = 落库帧 = 渲染帧」：DB 列 / PATCH / 视图 / URL 全链。
 *  L1 Rust 行为单测另由 cargo test 跑；本脚本覆盖 L2 静态 + L3 反向证伪 +
 *     L4 真 daemon API 往返 + L5 真浏览器 DOM。
 *
 * Run: node tauri-shell/verify/verify_bug1300_base_contracts.cjs [--static-only]
 * Env: BUG1300_DAEMON=http://127.0.0.1:29786  BUG1300_UI=http://127.0.0.1:5180/
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1300_DAEMON || SCHEME + '127.0.0.1:29786'
const UI = process.env.BUG1300_UI || SCHEME + '127.0.0.1:5180/'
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

/* ---------------- L2 契约谓词（同一函数复用于 L3 反向证伪） ---------------- */
const contractAIngest = (panel) => {
  const start = panel.indexOf('const HitRowWithDeep = memo')
  const block = start >= 0 ? panel.slice(start, start + 4200) : ''
  return /primaryAction=\{[\s\S]{0,120}canIngest \? \(/.test(block) &&
    /testId="tg-hit-row-cache-ingest"/.test(block) &&
    /onClick=\{handleIngest\}/.test(block) &&
    /showReingest=\{item\.registered === true\}/.test(block)
}
const contractADetail = (panel) =>
  /onIngestClick: \(\) => void/.test(panel) && /onIngestClick=\{handleIngest\}/.test(panel)
const contractAUnit = (unit) =>
  /primaryAction\?: ReactNode/.test(unit) && /primaryAction=\{primaryAction\}/.test(unit)
const contractAFilter = (filter) =>
  (filter.match(/showReingest=\{u\.members\.every\(/g) || []).length >= 2
const contractAAll = (panel, unit, filter) =>
  contractAIngest(panel) && contractADetail(panel) && contractAUnit(unit) && contractAFilter(filter)

const contractBBackend = (media) =>
  /ALTER TABLE media_series ADD COLUMN cover_frame_index INTEGER/.test(media) &&
  /pub cover_frame_index: Option<i64>/.test(media) &&
  /s\.cover_frame_index,/.test(media) &&
  /cover_frame_index: Option<Option<i64>>/.test(media) &&
  /cover_frame_index = \?9 WHERE id = \?10/.test(media) &&
  /cur_cover_item_id != cover_item_id/.test(media)
const contractBRender = (presentation, frameLib) =>
  /mediaItemSpriteFrameUrl\(detail\.coverItemId, detail\.coverFrameIndex\)/.test(presentation) &&
  /detail\.coverFrameIndex != null\) return null/.test(frameLib)
const contractBWrite = (detail) =>
  /const saveCover = \(itemId: number \| null, frameIndex\?: number \| null\)/.test(detail) &&
  /patch\.coverFrameIndex = itemId == null \? null : \(frameIndex \?\? null\)/.test(detail) &&
  /saveCover\(itemId, pickFrameIndex\[itemId\] \?\? null\)/.test(detail) &&
  /const frameUnknown = isVideo && !canGenerate && pickFrameIndex\[c\.itemId\] == null/.test(detail) &&
  /coverFrameIndex: i,/.test(detail) &&
  /pickTarget === 'cover'/.test(detail)
const contractBAll = (media, presentation, frameLib, detail) =>
  contractBBackend(media) && contractBRender(presentation, frameLib) && contractBWrite(detail)

function staticGate() {
  const panel = read('tauri-shell/src/components/TgPanel.tsx')
  const unit = read('tauri-shell/src/components/tg/TgHitUnit.tsx')
  const filter = read('tauri-shell/src/components/TgFilterPanel.tsx')
  const media = read('download-engine/crates/orig-media/src/media.rs')
  const presentation = read('tauri-shell/src/lib/episodePresentation.ts')
  const frameLib = read('tauri-shell/src/lib/seriesFrame.ts')
  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const api = read('tauri-shell/src/api/media.ts')

  ok('A1 查询命中折叠行有入库动作 + 登记态互斥修正', contractAIngest(panel))
  ok('A2 展开详情复用同一入库动作（不是第二套）', contractADetail(panel))
  ok('A3 命中行模板透传 primaryAction', contractAUnit(unit))
  ok('A4 收集规则所有命中行显式传 showReingest', contractAFilter(filter))
  ok('B1 后端 cover_frame_index：迁移 / 视图 / patch / UPDATE / 换条目清旧帧', contractBBackend(media))
  ok('B2 渲染唯一链按选中帧直读 sprite/frame/N，且不再异步另抽', contractBRender(presentation, frameLib))
  ok('B3 换图写入：帧号同帧落库、未知帧禁点、帧弹窗按受体分流', contractBWrite(detail))
  ok('B4 API 类型暴露 coverFrameIndex（读 + patch）',
    /coverFrameIndex\?: number \| null/.test(api) &&
    (api.match(/coverFrameIndex\?: number \| null/g) || []).length >= 2)
  ok('B5 Rust 行为单测存在',
    /async fn bug1300_cover_frame_index_roundtrip/.test(media))

  /* ---- L3 反向证伪：把契约改坏，同一谓词必须翻红 ---- */
  const noPrimary = panel.replace(/primaryAction=\{\s*canIngest \? \(/, 'primaryAction={null}{')
  ok('T1 牙齿：折叠行删掉入库动作 ⇒ A1 必红', !contractAIngest(noPrimary))
  const alwaysReingest = panel.replace('showReingest={item.registered === true}', 'showReingest')
  ok('T2 牙齿：修正退回默认常显 ⇒ A1 必红', !contractAIngest(alwaysReingest))
  const noUnitSlot = unit.replace('primaryAction={primaryAction}', '')
  ok('T3 牙齿：模板不透传动作槽 ⇒ A3 必红', !contractAUnit(noUnitSlot))
  const noColumn = media.replace('ALTER TABLE media_series ADD COLUMN cover_frame_index INTEGER', '')
  ok('T4 牙齿：删掉 DB 列迁移 ⇒ B1 必红', !contractBBackend(noColumn))
  const staleFrame = media.replace('cur_cover_item_id != cover_item_id', 'false')
  ok('T5 牙齿：换条目不清旧帧 ⇒ B1 必红', !contractBBackend(staleFrame))
  const spriteSheet = presentation.replace(
    'mediaItemSpriteFrameUrl(detail.coverItemId, detail.coverFrameIndex)',
    'mediaItemSpriteJpgUrl(detail.coverItemId)')
  ok('T6 牙齿：渲染退回整张雪碧图 ⇒ B2 必红', !contractBRender(spriteSheet, frameLib))
  const asyncProbe = frameLib.replace('if (detail.coverFrameIndex != null) return null', '')
  ok('T7 牙齿：恢复异步另抽 ⇒ B2 必红', !contractBRender(presentation, asyncProbe))
  const dropFrame = detail.replace(
    'patch.coverFrameIndex = itemId == null ? null : (frameIndex ?? null)', '')
  ok('T8 牙齿：落库丢弃帧号 ⇒ B3 必红', !contractBWrite(dropFrame))
  const coverSwallow = detail.replace('coverFrameIndex: i,', '')
  ok('T9 牙齿：帧弹窗吞掉 cover 目标（不写帧号）⇒ B3 必红', !contractBWrite(coverSwallow))
}

/* ---------------- L4 真 daemon API 往返（不是 installStub） ---------------- */
async function json(pathname, options) {
  const r = await fetch(DAEMON + pathname, options)
  let body = null
  try { body = await r.json() } catch { /* 非 JSON 响应按失败处理 */ }
  return { status: r.status, body }
}
async function patchSeries(id, patch) {
  // 刚重启 daemon 的首批请求可能撞 SQLite 迁移/自愈窗口返回 500；有界重试，
  // 错误不是被吞掉 —— 三次全失败仍按 500 判 FAIL。
  let last = null
  for (let i = 0; i < 3; i += 1) {
    last = await json('/api/media/series/' + id, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch),
    })
    if (last.status < 500) return last
    await sleep(400)
  }
  return last
}

async function findCandidate() {
  const list = await json('/api/media/series')
  if (!Array.isArray(list.body?.items)) return null
  for (const s of list.body.items) {
    if (s.coverKind !== 'video' || !s.coverItemId || s.coverHasBytes === false) continue
    const meta = await json('/api/media/items/' + s.coverItemId + '/sprite/meta')
    const count = meta.body?.count
    if (meta.status === 200 && Number.isInteger(count) && count >= 3) {
      return { seriesId: s.id, itemId: s.coverItemId, count }
    }
  }
  return null
}

async function httpGate() {
  const health = await json('/health')
  ok('L4-0 真 daemon 可达', health.status === 200, 'status=' + health.status)
  const candidate = await findCandidate()
  if (!candidate) {
    skip('L4 真 API 往返', '库内没有 coverKind=video 且雪碧图已生成的剧集')
    return null
  }
  const beforeBody = await json('/api/media/series/' + candidate.seriesId)
  const before = beforeBody.body
  ok('L4-1 详情含 coverFrameIndex 字段（新二进制已上线）',
    beforeBody.status === 200 && Object.prototype.hasOwnProperty.call(before, 'coverFrameIndex'),
    'keys=' + Object.keys(before).filter((k) => k.toLowerCase().includes('frame')).join(','))
  const target = 1
  const patched = await patchSeries(candidate.seriesId, {
    coverItemId: candidate.itemId, coverFrameIndex: target,
  })
  ok('L4-2 PATCH 同帧写入成功', patched.status === 200, 'status=' + patched.status)
  const after = await json('/api/media/series/' + candidate.seriesId)
  ok('L4-3 详情回读 = 写入帧号', after.body?.coverFrameIndex === target,
    'got=' + after.body?.coverFrameIndex)
  const frame = await fetch(DAEMON + '/api/media/items/' + candidate.itemId + '/sprite/frame/' + target)
  ok('L4-4 落库帧号有真实单帧字节（不是整张雪碧图）',
    frame.status === 200 && (frame.headers.get('content-type') || '').includes('image/jpeg'),
    'status=' + frame.status + ' ct=' + frame.headers.get('content-type'))
  return {
    seriesId: candidate.seriesId,
    itemId: candidate.itemId,
    target,
    restore: {
      coverItemId: before.coverItemId ?? null,
      coverFrameIndex: before.coverFrameIndex ?? null,
    },
  }
}

/* ---------------- L5 真浏览器 DOM：渲染 URL 必须带落库帧号 ---------------- */
async function domGate(ctx) {
  if (STATIC_ONLY || !ctx) { skip('L5 真 DOM 渲染帧', STATIC_ONLY ? '--static-only' : '无可用夹具'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(2200)
    await page.evaluate((sid) => {
      document.querySelector('[data-testid="series-card"][data-series-id="' + sid + '"]')?.click()
    }, ctx.seriesId)
    let render = null
    const until = Date.now() + 15000
    while (Date.now() < until) {
      render = await page.evaluate(() => {
        const box = document.querySelector('[data-testid="series-cover"]')
        const img = box?.querySelector('img')
        return { id: box?.closest('[data-series-id]')?.getAttribute('data-series-id') || null,
          src: img?.getAttribute('src') || null, count: document.querySelectorAll('[data-testid="series-cover"] img').length }
      })
      if (render.src) break
      await sleep(200)
    }
    const want = '/api/media/items/' + ctx.itemId + '/sprite/frame/' + ctx.target
    ok('L5-1 剧集头封面 src = 选中帧单帧端点',
      !!render && render.src != null && render.src.includes(want),
      JSON.stringify(render) + ' want=' + want)
    ok('L5-2 封面不是整张雪碧图', !render?.src?.includes('/sprite.jpg'), JSON.stringify(render))
  } finally {
    await browser.close()
  }
}

async function main() {
  staticGate()
  let ctx = null
  try {
    if (!STATIC_ONLY) ctx = await httpGate()
    await domGate(ctx)
  } finally {
    if (ctx) {
      const restored = await patchSeries(ctx.seriesId, ctx.restore)
      ok('L4-5 夹具恢复原封面 / 原帧号', restored.status === 200, 'status=' + restored.status)
    }
  }
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  fail += 1
  console.error('FAIL harness error', e)
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
  process.exitCode = 1
})
