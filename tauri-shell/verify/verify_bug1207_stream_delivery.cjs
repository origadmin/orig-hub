#!/usr/bin/env node
'use strict'
/**
 * BUG-1207 验收：在线流字节必须如实标 delivery=online（禁止误标 local 导致双槽并发预载 OOM）。
 *
 * 根因：orig-hub-stream-ingest/server.js /prepare 把远程字节标成 delivery:'local'，
 * 宿主播放器据此认为本地可预热 ⇒ A/B 两个 <video> 同时 preload="auto" 拉两路远程流，
 * 切换时 WebView2 不释放解码器 → heap 41.9→83.5MB → 第二次切换主线程卡死 / Out of Memory。
 *
 * 判据：
 *   S1 插件源码 /prepare 的 viewer item delivery='online'（且不再标 local）
 *   S2 播放器 A/B 槽初始化与 effect 对 onlineStream 禁用空闲槽预热
 *   S3 播放器 <video> preload 在线流用 metadata（不预拉整片）
 *   G1 真栈 /prepare 响应：所有 items.delivery === 'online'
 *   T1 反向突变：把 delivery 改回 local，S1 必判红（有牙）
 *
 * Usage: node tauri-shell/verify/verify_bug1207_stream_delivery.cjs
 * Exit 0=全绿; 2=失败
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

const ROOT = path.resolve(__dirname, '..', '..', '..')
const PLUGIN = path.join(ROOT, 'orig-hub-stream-ingest', 'server.js')
const PLAYER = path.join(__dirname, '..', 'src', 'components', 'media', 'VideoPlayer.tsx')
const checks = []
const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail })

const serverSrc = fs.readFileSync(PLUGIN, 'utf8')
const playerSrc = fs.readFileSync(PLAYER, 'utf8')

/* ── S1：插件 delivery=online ─────────────────────────────────────── */
const prepareBlock = serverSrc.split("viewer: {")[1]?.split("if (p === '/ingest'")[0] || ''
add('S1 /prepare viewer items 标 delivery=online',
  /delivery:\s*'online'/.test(prepareBlock) && !/delivery:\s*'local'/.test(prepareBlock),
  /delivery:\s*'online'/.test(prepareBlock) ? "delivery='online' 且无 local" : '未找到 online 标记')

/* ── S2：播放器在线流禁用空闲槽 ───────────────────────────────────── */
const onlineGuards = (playerSrc.match(/!onlineStream\s*&&\s*!copyUnavailable/g) || []).length
add('S2 A/B 槽初始化与 effect 均对 onlineStream 禁用预热',
  onlineGuards >= 2 && /copyUnavailable,\s*copyPending,\s*onlineStream/.test(playerSrc),
  `online guards=${onlineGuards}`)

/* ── S3：在线流 preload=metadata ──────────────────────────────────── */
add('S3 在线流 <video> preload=metadata',
  /preload=\{onlineStream\s*\?\s*'metadata'\s*:\s*'auto'\}/.test(playerSrc),
  /preload=\{onlineStream\s*\?\s*'metadata'/.test(playerSrc) ? 'metadata/auto 分流' : '未找到')

/* ── G1：真栈 /prepare 响应（若插件在跑） ──────────────────────────── */
function postJson(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let raw = ''
      res.on('data', (c) => { raw += c })
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(raw) }) } catch (e) { reject(e) } })
    })
    req.on('error', reject)
    req.setTimeout(30000, () => req.destroy(new Error('timeout')))
    req.end(data)
  })
}
;(async () => {
  let liveOk = false, liveDetail = 'plugin not listening'
  try {
    const r = await postJson(19814, '/prepare', { id: '16777', ep: 1 })
    const items = r.json?.viewer?.items || []
    liveOk = r.status === 200 && items.length > 0 && items.every((i) => i.delivery === 'online')
    liveDetail = `status=${r.status} deliveries=${JSON.stringify(items.slice(0, 3).map((i) => i.delivery))}`
  } catch (e) { liveDetail = String(e.message || e) }
  add('G1 真栈 /prepare 所有 items.delivery=online', liveOk, liveDetail)

  /* ── T1：反向突变 ───────────────────────────────────────────────── */
  const mutant = serverSrc.replace("delivery: 'online'", "delivery: 'local'")
  const mutantBlock = mutant.split('viewer: {')[1]?.split("if (p === '/ingest'")[0] || ''
  const teeth = !/delivery:\s*'online'/.test(mutantBlock)
  add('T1 把 delivery 改回 local，S1 判据必红（有牙）', teeth,
    teeth ? 'mutant S1=false' : 'mutant still true (no teeth)')

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed`)
  process.exit(fails.length === 0 ? 0 : 2)
})().catch((e) => {
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  console.error(e)
  process.exit(2)
})
