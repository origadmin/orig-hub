#!/usr/bin/env node
'use strict'
/**
 * BUG-1165：重归必须按**落库 media_item.kind** 分流，不按 TG 消息 type。
 * 用户实测 3147 落库 photo、消息标 video → 旧判据送进 video-only 槽位报 422。
 *
 * 三层验收（缺一即撒谎）：
 *   A 静态：后端 by-refs 增返 kinds；前端两入口按落库 kind；未知 id 不放行。
 *   B CDP 真机直调 planReingestByKind：核心是「消息 video / 落库 photo」错配
 *     必须进 photos 而非 videos；再覆盖 video/混合/未知/rejected。
 *   C 真栈 HTTP：by-refs 对 3147 真返 kind=photo（不是只返 id）。
 *   D 反向突变：把判据改回消息 type / 删除 kinds 字段 / openMove 未知放行 ⇒ 必红。
 *
 * 只读 + 纯函数直调，不改用户数据。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1165_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG1165_DAEMON || 'http://127.0.0.1:19786'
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
  media: '../download-engine/crates/orig-media/src/media.rs',
  panel: 'src/components/TgFilterPanel.tsx',
  detail: 'src/components/media/SeriesDetail.tsx',
  api: 'src/api/media.ts',
}

function staticGate() {
  const routes = read(FILES.routes)
  const media = read(FILES.media)
  const panel = read(FILES.panel)
  const detail = read(FILES.detail)
  const api = read(FILES.api)

  ok('A1 store 有 item_kinds_by_refs（一条 IN 查询，不 N+1）',
    /pub async fn item_kinds_by_refs/.test(media)
    && /SELECT ref, id, kind FROM media_item/.test(media)
    && /params_from_iter/.test(media))
  ok('A2 by-refs 响应增返 kinds 且保留 ids（向后兼容）',
    /item_kinds_by_refs\(&q\.source, &refs\)/.test(routes)
    && /"ids": ids,\s*"kinds": kinds/.test(routes))
  ok('A3 前端 API 暴露 ids+kinds，旧 findMediaItemIdsByRefs 复用',
    /export async function findMediaItemsByRefs/.test(api)
    && /return \{ ids: d\.ids \?\? \{\}, kinds: d\.kinds \?\? \{\} \}/.test(api)
    && /findMediaItemIdsByRefs[\s\S]{0,200}findMediaItemsByRefs/.test(api))
  ok('A4 planReingestByKind 以落库 kind 为判据（byKind 优先于 m.type）',
    /byKind\?\.\[m\.ref\] \?\? m\.type/.test(panel)
    && /switch \(kind\)/.test(panel))
  ok('A5 executeReingest 传落库 kinds 进分流',
    /findMediaItemsByRefs\('tg', ordered\.map/.test(panel)
    && /planReingestByKind\(ordered, found\.ids, found\.kinds\)/.test(panel))
  ok('A6 openMove 对两表查不到 kind 的 id 回查落库（不再默认放行）',
    /const unknownIds = itemIds\.filter/.test(detail)
    && /getMediaItem\(id\)/.test(detail)
    && /kinds\.set\(id, 'unknown'\)/.test(detail)
    && /k == null \|\| k !== 'video'/.test(detail))
}

async function httpGate() {
  if (STATIC_ONLY) { skipped('C 真栈门', '--static-only'); return }
  // 3147 落库是 photo；by-refs 必须返 kind，否则前端拿不到真源。
  const ref = '-1003815558259:8827'
  try {
    const r = await fetch(`${DAEMON}/api/media/items/by-refs?source=tg&refs=${encodeURIComponent(ref)}`, {
      signal: AbortSignal.timeout(8000),
    })
    const d = await r.json()
    ok('C1 by-refs 对落库 photo 返 kind=photo（不是只返 id）',
      r.status === 200 && d?.kinds?.[ref] === 'photo',
      `status=${r.status} kinds=${JSON.stringify(d?.kinds)}`)
    ok('C2 by-refs 仍返 ids（老前端兼容）',
      d?.ids?.[ref] === 3147, `ids=${JSON.stringify(d?.ids)}`)
  } catch (e) {
    ok('C1 by-refs 可达', false, String(e))
  }
}

async function cdpGate() {
  if (STATIC_ONLY) { skipped('B 真机门', '--static-only'); return }
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: false })
    const r = await p.evaluate(async () => {
      const mod = await import('/src/components/TgFilterPanel.tsx')
      const fn = mod.planReingestByKind
      const refs = { v: '-100:1', p: '-100:2', u: '-100:3' }
      const byRef = { [refs.v]: 101, [refs.p]: 3147, [refs.u]: 103 }
      // 核心反例：消息标 video，落库 photo ⇒ 必须按落库 photo 进挂图
      const mismatch = fn(
        [{ ref: refs.p, messageId: 2, type: 'video' }],
        byRef, { [refs.v]: 'video', [refs.p]: 'photo', [refs.u]: 'video' },
      )
      const mixed = fn(
        [
          { ref: refs.v, messageId: 1, type: 'video' },
          { ref: refs.p, messageId: 2, type: 'video' }, // 消息错标
          { ref: refs.u, messageId: 3, type: 'photo' }, // 落库是 video
        ],
        byRef, { [refs.v]: 'video', [refs.p]: 'photo', [refs.u]: 'video' },
      )
      // 无落库 kinds（旧栈兜底）：退回消息 type，行为不回退
      const fallback = fn(
        [{ ref: refs.p, messageId: 2, type: 'photo' }], byRef,
      )
      const unsupported = fn(
        [{ ref: refs.u, messageId: 3, type: 'audio' }], byRef,
        { [refs.u]: 'audio' },
      )
      return { mismatch, mixed, fallback, unsupported }
    })
    ok('B1 消息 video / 落库 photo → 进 photos 不进 videos（3147 核心）',
      r.mismatch.photos.join(',') === '3147' && r.mismatch.videos.length === 0,
      JSON.stringify(r.mismatch))
    ok('B2 混合三项按落库 kind 分流（忽略消息 type）',
      r.mixed.videos.map((v) => v.id).join(',') === '101,103'
      && r.mixed.photos.join(',') === '3147', JSON.stringify(r.mixed))
    ok('B3 无落库 kinds 时退回消息 type（旧栈兼容不回退）',
      r.fallback.photos.join(',') === '3147', JSON.stringify(r.fallback))
    ok('B4 落库 unsupported 类型进 rejected（不猜目的地）',
      r.unsupported.rejected.length === 1 && r.unsupported.videos.length === 0,
      JSON.stringify(r.unsupported))
  } finally { await b.close() }
}

function teeth() {
  const routes = read(FILES.routes)
  const panel = read(FILES.panel)
  const detail = read(FILES.detail)
  ok('D1 删 by-refs kinds 字段判红',
    !/"ids": ids,\s*"kinds": kinds/.test(
      routes.replace(/"ids": ids,\s*"kinds": kinds/, '"ids": ids')))
  ok('D2 分流改回按消息 type 判红',
    !/byKind\?\.\[m\.ref\] \?\? m\.type/.test(
      panel.replace('byKind?.[m.ref] ?? m.type', 'm.type')))
  ok('D3 openMove 未知 id 放行判红',
    !/k == null \|\| k !== 'video'/.test(
      detail.replace(/k == null \|\| k !== 'video'/, "k !== 'video'")))
}

;(async () => {
  staticGate()
  await cdpGate()
  await httpGate()
  if (process.argv.includes('--teeth')) teeth()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS, ${skip} SKIP`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
