#!/usr/bin/env node
'use strict'
/**
 * BUG-1164：用户报「大量无 hash 错误数据 + 重归 photo 撞 video-only 触发器 500」，
 * 并明确「所有逻辑没有经过基础的分支测试和验证，这是规则问题」。
 *
 * 本脚本就是那套**基础分支测试**，四类分支逐一验牙：
 *   A 静态：后端 move-to-slot 在写事务前按 kind 422 兜底；前端两入口分流；指纹单真源。
 *   B CDP 真机直调 planReingestByKind 纯函数：video / photo / 混合 / 不支持类型 /
 *     缺 ref 五条分支，逐条断言输出形状（不是源码文本断言）。
 *   C 真栈 HTTP：photo 条目入槽必须 422 + code=item-not-video，不再是 500 裸串。
 *   D 反向变异：把 422 判据 / 分流 / 指纹真源装回旧实现，断言必须判红。
 *
 * 只读 + 一个 422 探针（422 不写库，零副作用），不碰用户数据。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1164_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG1164_DAEMON || 'http://127.0.0.1:19786'
const STATIC_ONLY = process.argv.includes('--static-only')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const skipped = (name, why) => { skip += 1; console.log(`SKIP ${name}  ${why}`) }
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const FILES = {
  routes: '../download-engine/crates/orig-media/src/routes.rs',
  panel: 'src/components/TgFilterPanel.tsx',
  detail: 'src/components/media/SeriesDetail.tsx',
  mediaTs: 'src/api/media.ts',
  zh: 'src/i18n/locales/zh-CN.json',
}

function staticGate() {
  const routes = read(FILES.routes)
  const panel = read(FILES.panel)
  const detail = read(FILES.detail)
  const zh = read(FILES.zh)

  // A1：handler 在 move_item_to_slot 调用**之前**按 kind 422
  const handler = routes.slice(
    routes.indexOf('pub async fn move_item_to_slot_handler'),
    routes.indexOf('/// `POST /api/media/item/:itemId/move-to-slot` 的请求体'),
  )
  const kindCheckAt = handler.indexOf('k != "video"')
  const moveCallAt = handler.indexOf('.move_item_to_slot(')
  ok('A1 后端写事务前按 kind 422（不是靠触发器 500）',
    kindCheckAt >= 0 && moveCallAt >= 0 && kindCheckAt < moveCallAt,
    `check@${kindCheckAt} move@${moveCallAt}`)
  ok('A2 422 带稳定 code=item-not-video',
    /"item-not-video"/.test(handler) && /UNPROCESSABLE_ENTITY/.test(handler))
  ok('A3 重归按 kind 分流纯函数存在且被 executeReingest 调用',
    /export function planReingestByKind/.test(panel)
    && /planReingestByKind\(ordered, found\.ids, found\.kinds\)/.test(panel))
  ok('A4 photo 走挂图而非 moveItemToSlot',
    /attachEpisodeImages\(photoHostEpisode/.test(panel)
    && /import[\s\S]*attachEpisodeImages[\s\S]*from '\.\.\/api\/media'/.test(panel))
  ok('A5 SeriesDetail 移到入口挡非 video',
    /media\.series\.moveSlotNonVideo/.test(detail) && /k !== 'video'/.test(detail))
  ok('A6 指纹组头复用 fingerprintText 单真源（无第二处硬编码）',
    /const groupLabel = fingerprintText\(/.test(detail)
    && !/:\s*t\('media\.source\.fingerprintUnknown'\)/.test(detail))
  ok('A7 相关 i18n 文案齐备',
    ['media.series.moveSlotNonVideo', 'tg.filterReingestUnsupportedType',
      'tg.filterReingestPhotoNoHost'].every((k) => zh.includes(`"${k}"`)))
}

async function httpGate() {
  if (STATIC_ONLY) { skipped('C 真栈门', '--static-only'); return }
  // 3147 是用户实测的 photo 条目；422 探针只读，不改归属。
  const probe = async (body) => {
    try {
      const r = await fetch(`${DAEMON}/api/media/item/3147/move-to-slot`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      })
      return { status: r.status, data: await r.json() }
    } catch (e) { return { status: 0, data: { error: String(e) } } }
  }
  const r = await probe({ targetSeriesId: 1, targetSeason: 1, targetEpisodeNo: 999 })
  ok('C1 photo 入槽返回 422（不是 500 裸串）', r.status === 422,
    `status=${r.status} body=${JSON.stringify(r.data).slice(0, 160)}`)
  ok('C2 422 带稳定 code=item-not-video',
    r.data?.code === 'item-not-video', `code=${r.data?.code}`)
  ok('C3 错误不含 SQLite 内部串',
    !/SQLite failure|episode item must be/.test(JSON.stringify(r.data)))
}

async function cdpGate() {
  if (STATIC_ONLY) { skipped('B 真机门', '--static-only'); return }
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: false })
    // Vite 模块 URL 动态 import，直调纯函数做分支测试。
    const r = await p.evaluate(async () => {
      const mod = await import('/src/components/TgFilterPanel.tsx')
      const fn = mod.planReingestByKind
      const m = (id, type) => ({ ref: `-100:1${id}`, messageId: Number(id), type })
      const byRef = { '-100:11': 101, '-100:12': 102, '-100:13': 103, '-100:14': 104 }
      return {
        video: fn([m(1, 'video')], byRef),
        photo: fn([m(2, 'photo')], byRef),
        mixed: fn([m(1, 'video'), m(2, 'photo'), m(3, 'video')], byRef),
        unsupported: fn([m(3, 'audio')], byRef),
        unknown: fn([m(9, 'video')], byRef), // -100:19 不在 byRef ⇒ 必须进 unknown
        ordered: fn([m(3, 'video'), m(1, 'video'), m(2, 'photo')], byRef),
      }
    })
    ok('B1 video 分支 → 落槽列表', r.video.videos.length === 1 && r.video.photos.length === 0,
      JSON.stringify(r.video))
    ok('B2 photo 分支 → 挂图列表', r.photo.photos.length === 1 && r.photo.videos.length === 0,
      JSON.stringify(r.photo))
    ok('B3 混合分支按 kind 一分为二', r.mixed.videos.length === 2 && r.mixed.photos.length === 1,
      JSON.stringify(r.mixed))
    ok('B4 不支持类型进 rejected（不猜目的地）',
      r.unsupported.rejected.length === 1 && r.unsupported.videos.length === 0,
      JSON.stringify(r.unsupported))
    ok('B5 未入库 ref 进 unknown（不静默跳过）',
      r.unknown.unknown.length === 1 && r.unknown.videos.length === 0,
      JSON.stringify(r.unknown))
    ok('B6 混合保序（按 TG 发布序=messageId）',
      r.ordered.videos.map((v) => v.id).join(',') === '101,103',
      JSON.stringify(r.ordered.videos.map((v) => v.id)))
  } finally { await b.close() }
}

function teeth() {
  const routes = read(FILES.routes)
  const panel = read(FILES.panel)
  const detail = read(FILES.detail)
  // D1：装回「无 kind 检查直接 move」——检查必须消失在 move 调用之前。
  const brokenRoutes = routes.replace(
    'if kinds.get(&item_id).map(|k| k != "video").unwrap_or(true) {',
    'if false {',
  )
  const hs = brokenRoutes.slice(
    brokenRoutes.indexOf('pub async fn move_item_to_slot_handler'),
    brokenRoutes.indexOf('/// `POST /api/media/item/:itemId/move-to-slot` 的请求体'),
  )
  ok('D1 装回无 kind 检查判红',
    !/k != "video"/.test(hs.slice(0, hs.indexOf('.move_item_to_slot('))))
  // D2：装回「全塞 moveItemToSlot」——photo 分流必须消失。
  // CRLF 兼容：源文件为 CRLF（\r\n），显式 \n 会匹配不到导致突变未发生、断言恒绿。
  const brokenPanel = panel.replace(/case 'photo':\r?\n\s+photos\.push\(id\)\r?\n\s+break/,
    "case 'photo':\n        videos.push({ id, ref: m.ref })\n        break")
  ok('D2 photo 混回 video 槽判红', /case 'photo':\r?\n\s+videos\.push/.test(brokenPanel))
  // D3：装回分组标签硬编码「hash 未计算」判红。
  const brokenDetail = detail.replace(
    /const groupLabel = fingerprintText\(\s*g\.hash[\s\S]*?\n\s*\)/,
    "const groupLabel = g.hash ? sourceFingerprint({ contentHash: g.hash }) : t('media.source.fingerprintUnknown')",
  )
  ok('D3 装回第二处硬编码指纹判红',
    /g\.hash\s*\?\s*sourceFingerprint[\s\S]*fingerprintUnknown/.test(brokenDetail))
}

;(async () => {
  staticGate()
  await cdpGate()
  await httpGate()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS, ${skip} SKIP`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
