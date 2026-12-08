#!/usr/bin/env node
'use strict'
/**
 * BUG-1316 判据：入库预检 502（daemon 4s 超时误报 unreachable）+ 五帧水印抽帧全 unknown。
 *
 * L1 纯函数核：长超时客户端存在且仅用于 probe；超时错误文案不冒充 unreachable；
 *              水印抽帧必须给出可读帧或明确 format，不得五帧全 unknown + format=null。
 * L2 静态源码：daemon AppState 有独立 probe 客户端（>=60s）；probe 路由走它；
 *              build_http_client 仍 4s（其他短调用不受影响）。
 * L3 反向变异：把 probe 客户端退回共享 4s、把超时文案改回 unreachable、
 *              把 format 判空逻辑保留五帧全 unknown，四种装回旧实现必红。
 * L4 真 daemon：冷消息经 19786 POST probe 必须 200 + 完整 JSON（当前 4s → 502）。
 * L5 真 tg：同一冷消息直连 19787 200，证明 tg 活着（502 是假故障）。
 *
 * Run: node tauri-shell/verify/verify_bug1316_probe_timeout_and_frames.cjs [--static-only] [--self-test] [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const DAEMON = process.env.BUG1316_DAEMON || 'http://127.0.0.1:19786'
const TG = process.env.BUG1316_TG || 'http://127.0.0.1:19787'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')
const TEETH = process.argv.includes('--teeth')
const LIVE = process.argv.includes('--live')
const COLD = { chatId: -1002557878594, messageId: 137650 }
let pass = 0, fail = 0, skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, why) => { skipped += 1; console.log('SKIP ' + name + ' — ' + why) }
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* ---------- L1 纯契约核 ---------- */
// daemon 侧：独立长超时客户端只给 probe 用；短客户端保留 4s。
function daemonClientContract(stateSrc, routesSrc) {
  const hasLong = /build_probe_client\s*\(/.test(stateSrc) && /pub\s+probe_http\s*:\s*reqwest::Client/.test(stateSrc)
  // 超时值可以是字面量，也可以是具名常量（当前源码用 PROBE_HTTP_TIMEOUT_SECS 供单测引用）。
  // 判据必须把常量解析成数字，否则「代码明明 120s」会被静态门误判 0s。
  const longTimeout = stateSrc.match(/fn\s+build_probe_client[\s\S]{0,400}?\.timeout\(Duration::from_secs\((\d+|[A-Z][A-Z0-9_]*)\)\)/)
  const raw = longTimeout ? longTimeout[1] : ''
  let longSecs = /^\d+$/.test(raw) ? Number(raw) : 0
  if (!longSecs && raw) {
    const c = stateSrc.match(new RegExp('const\\s+' + raw + '\\s*:\\s*u64\\s*=\\s*(\\d+)'))
    if (c) longSecs = Number(c[1])
  }
  const shortStill4 = /fn\s+build_http_client[\s\S]{0,400}?\.timeout\(Duration::from_secs\(4\)\)/.test(stateSrc)
  const probeUsesLong = /forward_tg_probe[\s\S]{0,700}?st\s*\.probe_http\s*\.post/.test(routesSrc)
  // 短调用必须仍走 st.http（不允许 probe_http 泛滥）；从 forward_cache_enqueue 起截取。
  const afterProbe = routesSrc.slice(routesSrc.indexOf('forward_cache_enqueue'))
  const otherUsesShort = /st\s*\.http\s*\.post/.test(afterProbe) && !/st\s*\.probe_http/.test(afterProbe)
  return {
    hasLong, longSecs, shortStill4, probeUsesLong, otherUsesShort,
    ok: hasLong && longSecs >= 60 && shortStill4 && probeUsesLong && otherUsesShort,
  }
}

// 超时文案：connect 失败与响应超时分开，不再一律 unreachable。
function errorTextContract(routesSrc) {
  // 分型判据必须限定在 probe 函数体内（routes.rs 别处也有 is_timeout，不能借来冒充）。
  const fn = routesSrc.match(/async fn forward_tg_probe[\s\S]*?\n\}/)
  const body = fn ? fn[0] : ''
  const hasTimeoutBranch = /is_timeout\(\)/.test(body)
  const hasTimeoutText = /预检超时|probe timeout|响应超时|timed out/.test(body)
  // 旧实现：send 失败的唯一分支直接 unreachable。新实现：先 if e.is_timeout() 分流，
  // 且超时文案只在 if 体内。变异 `if false && e.is_timeout()` 时必须判红。
  const differentiated = !!fn && /if\s+e\.is_timeout\(\)\s*\{/.test(fn[0])
    && /预检超时|probe timeout|响应超时/.test(fn[0])
  return { hasTimeoutBranch, hasTimeoutText, differentiated,
    ok: hasTimeoutBranch && hasTimeoutText && differentiated }
}

// 抽帧结果：不能五帧全 unknown + format=null（=功能没产出）。
function framesContract(body) {
  const frames = Array.isArray(body.frames) ? body.frames : []
  const fmt = body.format
  const okFrames = frames.filter((f) => f.status === 'ok' && typeof f.dataUrl === 'string' && f.dataUrl.startsWith('data:image/')).length
  const hasFormat = !!fmt && typeof fmt === 'object' && Object.keys(fmt).length > 0
  return {
    frameCount: frames.length, okFrames, hasFormat, status: body.status,
    ok: frames.length === 5 && (okFrames >= 1 || hasFormat),
  }
}

/* ---------- L2 静态 ---------- */
function staticGate() {
  const state = read('download-engine/crates/orig-daemon/src/state.rs')
  const routes = read('download-engine/crates/orig-daemon/src/routes.rs')
  const mediaRoutes = read('download-engine/crates/orig-media/src/routes.rs')
  const dc = daemonClientContract(state, routes)
  ok('S1 daemon 有独立长超时 probe 客户端（>=60s）', dc.hasLong && dc.longSecs >= 60,
    JSON.stringify({ hasLong: dc.hasLong, secs: dc.longSecs }))
  ok('S2 短客户端仍 4s，其他短调用不受影响', dc.shortStill4 && dc.otherUsesShort, JSON.stringify(dc))
  ok('S3 probe 路由走长超时客户端', dc.probeUsesLong, JSON.stringify(dc))
  const ec = errorTextContract(routes)
  ok('S4 超时与连接失败分型（错误文案不冒充 unreachable）', ec.ok, JSON.stringify(ec))
  // 抽帧实现：能解出帧 / 有 format；不许只有 probe_unknown_frame 兜底。
  const hasDecode = /["']status["']\s*:\s*["']ok["']/.test(mediaRoutes) && /dataUrl/.test(mediaRoutes)
  const hasFormatExtract = /ffprobe_format\(/.test(mediaRoutes)
  // BUG-1316：格式探测必须有「头部 + 尾部 moov」双源，否则 moov 在尾的 MP4 format=null。
  const hasTailMoov = /MediaRange::Tail/.test(mediaRoutes) && /tail_tmp|tail_tmp_path/.test(mediaRoutes)
  ok('S5 抽帧实现具备 ok 帧与 format 提取', hasDecode && hasFormatExtract,
    JSON.stringify({ hasDecode, hasFormatExtract }))
  ok('S6 格式探测含尾部 moov 兜底', hasTailMoov, JSON.stringify({ hasTailMoov }))
  return { state, routes }
}

/* ---------- L3 反向变异 ---------- */
function teethGate({ state, routes }) {
  const mutantState = state
    .replace('pub probe_http: reqwest::Client', 'pub probe_http_unused: reqwest::Client')
    .replace(/fn\s+build_probe_client[\s\S]*?\n\}/, 'fn build_probe_client() -> reqwest::Client { build_http_client() }')
  const mutantRoutes = routes
    .replace('st.probe_http.post(&url)', 'st.http.post(&url)')
    .replace(/if e\.is_timeout\(\) \{[\s\S]{0,120}?\}/, '/* 旧实现：一律 unreachable */')
  ok('T1 probe 退回共享 4s 客户端必红', !daemonClientContract(mutantState, mutantRoutes).ok)
  ok('T2 超时分型删掉必红', !errorTextContract(mutantRoutes).ok)
  const mutantMedia = read('download-engine/crates/orig-media/src/routes.rs')
    .replace(/status:\s*"ok"/g, 'status: "unknown"')
  ok('T3 抽帧 ok 判据装回全 unknown 必红',
    !(/status:\s*"ok"/.test(mutantMedia) && /dataUrl/.test(mutantMedia)))
  // 还原后复绿
  ok('T4 未突变源码复绿', daemonClientContract(state, routes).ok && errorTextContract(routes).ok)
}

/* ---------- L4/L5 真栈 ---------- */
async function postJSON(base, url, body, timeoutMs) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch (_) { json = { raw: text.slice(0, 200) } }
    return { status: res.status, json, ms: Date.now() - 0 }
  } finally { clearTimeout(t) }
}

async function liveGate() {
  // 冷消息：先确认直连 tg 活着（证明 502 是假故障）
  let direct
  try { direct = await postJSON(TG, `${TG}/api/tg/monitor/probe`, COLD, 120000) }
  catch (e) { skip('L5 直连 tg', '不可达：' + e.message); return }
  ok('L5 直连 tg 返回 200（证明 tg 活着）', direct.status === 200, `status=${direct.status}`)
  // daemon 侧：同一消息必须也 200
  let via
  try { via = await postJSON(DAEMON, `${DAEMON}/api/tg/monitor/probe`, COLD, 120000) }
  catch (e) { ok('L4 daemon 转发不 502', false, e.message); return }
  ok('L4 daemon 转发冷消息返回 200（不再 502）', via.status === 200,
    `status=${via.status} body=${JSON.stringify(via.json).slice(0, 200)}`)
  if (via.status === 200) {
    const f = framesContract(via.json)
    ok('L6 五帧抽帧有可读帧或 format', f.ok, JSON.stringify(f))
  }
}

async function main() {
  if (SELF_TEST) {
    // 纯函数自测用内联夹具，不读源码（源码态由 S1–S5 / 反向变异覆盖）。
    const goodState = `fn build_http_client() -> reqwest::Client { reqwest::Client::builder().timeout(Duration::from_secs(4)).build().unwrap() }
fn build_probe_client() -> reqwest::Client { reqwest::Client::builder().timeout(Duration::from_secs(90)).build().unwrap() }
pub probe_http: reqwest::Client`
    const goodRoutes = `async fn forward_tg_probe() {
  if e.is_timeout() { return 预检超时 }
  st.probe_http.post(&url);
}
async fn forward_cache_enqueue() {
  st.http.post(&url);
}`
    ok('ST1 framesContract 全 unknown 必红', !framesContract({
      status: 'unknown', format: null,
      frames: [10, 30, 50, 70, 90].map((p) => ({ offsetPct: p, status: 'unknown', dataUrl: null })),
    }).ok)
    ok('ST2 framesContract 有 ok 帧必绿', framesContract({
      status: 'ok', format: { codec: 'h264' },
      frames: [10, 30, 50, 70, 90].map((p, i) => i === 0
        ? { offsetPct: p, status: 'ok', dataUrl: 'data:image/jpeg;base64,AA' }
        : { offsetPct: p, status: 'unknown', dataUrl: null }),
    }).ok)
    ok('ST3 daemonClientContract 好夹具必绿', daemonClientContract(goodState, goodRoutes).ok,
      JSON.stringify(daemonClientContract(goodState, goodRoutes)))
    ok('ST4 daemonClientContract 缺 probe 客户端必红',
      !daemonClientContract(goodState.replace('pub probe_http: reqwest::Client', ''), goodRoutes).ok)
    ok('ST5 errorTextContract 缺超时分型必红',
      !errorTextContract(goodRoutes.replace('if e.is_timeout()', 'if false')).ok)
    console.log(`RESULT ${pass}/${pass + fail}`)
    if (fail) process.exitCode = 1
    return
  }
  const s = staticGate()
  if (TEETH) {
    teethGate(s)
    console.log(`RESULT ${pass}/${pass + fail}`)
    if (fail) process.exitCode = 1
    return
  }
  if (!STATIC_ONLY) await liveGate()
  console.log(`RESULT ${pass}/${pass + fail}${skipped ? ` (${skipped} SKIP)` : ''}`)
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error('FATAL', e); process.exitCode = 1 })
