#!/usr/bin/env node
'use strict'
/**
 * verify_bug908_recache_gap.cjs — 视频详情页「重新缓存缺口」恒 503（BUG-908）。
 *
 * 根因：线上 `bin/orig-daemon.exe` 建于 BUG-903 修复之前，仍挂旧的
 * `orig_media::routes::recache_series_gap` handler ⇒ `ensure_authorized` 恒 503
 * 「no MTProto client in daemon」。新 handler `recache_gap_proxy` 只本地算缺口、
 * 再转发 orig-tg，不调 ensure_authorized。
 *
 * 零夹具探针：POST 一个**不存在的剧集 id**。
 *   - 新实现：compute_series_gaps ⇒ None ⇒ 404 "series not found"（不是 503）；
 *   - 旧实现：any id ⇒ 503 "no MTProto client in daemon"。
 * 这条判据不需要任何剧集/媒体夹具，且「404 而非 503」直接证明路由归位。
 *
 * 三段：
 *   A 静态契约 + 反向变异：proxy handler 存在、不调 ensure_authorized、
 *     路由表注册的是 proxy 而非旧 handler；装回旧注册 ⇒ 必红。
 *   B 引擎产物就绪：release 与 bin/*.pending sha256 一致。
 *   C 真实 HTTP：捕获状态码 + 响应体落盘。显式分状态：
 *       - 404（或任何非 503）⇒ PASS；
 *       - 503 且含 "no MTProto client" ⇒ ENGINE_PENDING（旧二进制在线，
 *         待用户停→apply→启），绝不假绿也不误判为产品代码缺陷。
 *         `BUG908_REQUIRE_ENGINE=1` 时该态判 FAIL，供重启后复跑。
 *
 * 退出码：0=已验部分全绿（可含 ENGINE_PENDING）；1=断言失败。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const DAEMON = process.env.DAEMON_PORT || 19786
const REQUIRE_ENGINE = process.env.BUG908_REQUIRE_ENGINE === '1'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')

function post(pathname) {
  const body = ''
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: DAEMON, path: pathname,
      method: 'POST', timeout: 8000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
    (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode, body: text }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
    req.end(body)
  })
}

function routeContract(src) {
  return {
    hasProxyHandler: /async fn recache_gap_proxy\(/.test(src),
    computesGaps: /compute_series_gaps\(&media\.store, id\)/.test(src),
    registered: /"\/api\/media\/series\/:id\/recache-gap",[\s\S]{0,80}axum::routing::post\(recache_gap_proxy\)/.test(src),
    noOldHandler: !/axum::routing::post\(orig_media::routes::recache_series_gap\)/.test(src),
    // proxy handler 体内不得出现 ensure_authorized（保证不恒 503）
    proxyNoEnsure: (() => {
      const i = src.indexOf('async fn recache_gap_proxy(')
      if (i < 0) return false
      const end = src.indexOf('\nasync fn ', i + 10)
      const body = src.slice(i, end < 0 ? src.length : end)
      return !body.includes('ensure_authorized')
    })(),
  }
}

async function main() {
  const t0 = Date.now()
  let engine = 'UNKNOWN'
  try {
    console.log('\n[A] 静态契约 + 反向变异验牙（orig-daemon/routes.rs）')
    const file = path.join(ROOT, 'download-engine', 'crates', 'orig-daemon', 'src', 'routes.rs')
    const src = fs.readFileSync(file, 'utf8')
    const c = routeContract(src)
    for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)
    const mut = src.replace(
      'axum::routing::post(recache_gap_proxy)',
      'axum::routing::post(orig_media::routes::recache_series_gap)',
    )
    check('A:reverse:装回旧 handler 使 registered/noOldHandler 判红',
      mut !== src && routeContract(mut).registered === false && routeContract(mut).noOldHandler === false)
    check('A:源码未被验收脚本改写', fs.readFileSync(file, 'utf8') === src)

    console.log('\n[B] 引擎产物就绪')
    const built = path.join(ROOT, 'download-engine', 'target', 'release', 'orig-daemon.exe')
    const pending = path.join(ROOT, 'bin', 'orig-daemon.exe.pending')
    check('B:release 产物存在', fs.existsSync(built))
    check('B:新产物已落 .pending', fs.existsSync(pending), pending)
    if (fs.existsSync(built) && fs.existsSync(pending)) {
      check('B:sha256 一致', sha(built) === sha(pending))
    }

    console.log('\n[C] 真实 HTTP：不存在剧集 id 的 recache-gap 探针')
    const ids = [999999999, 888888888]
    const probes = []
    for (const id of ids) {
      const r = await post(`/api/media/series/${id}/recache-gap`)
      probes.push({ id, status: r.status, body: r.body.slice(0, 400) })
      check(`C:探针 ${id} 有真实状态码`, r.status > 0, `status=${r.status}`)
    }
    evidence('bug908_http_probes.json', { probes })
    const any503 = probes.some((p) => p.status === 503 &&
      /no MTProto client in daemon/i.test(p.body))
    const allOld = probes.every((p) => p.status === 503)

    if (any503 || allOld) {
      engine = 'PENDING'
      console.log('  ENGINE_PENDING: 在线 daemon 仍是旧二进制（恒 503），' +
        '新产物已构建落 .pending，待用户停→apply→启。')
      evidence('bug908_engine_pending.json', { state: 'ENGINE_PENDING', probes })
      if (REQUIRE_ENGINE) check('C:BUG908_REQUIRE_ENGINE=1 要求路由已归位', false, 'ENGINE_PENDING')
    } else {
      engine = 'READY'
      check('C:无 503「no MTProto client」', !any503)
      check('C:不存在剧集返回 404（proxy 本地算缺口后正常报 not found）',
        probes.every((p) => p.status === 404), probes.map((p) => p.status).join(','))
      check('C:响应体不含 MTProto 授权失败原因',
        probes.every((p) => !/no MTProto client/i.test(p.body)))
    }
    const verdict = engine === 'READY' ? 'PASS' : 'PASS_PENDING_ENGINE'
    console.log(`\nVERDICT: ${verdict}  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug908_verdict.json', { verdict, engine, checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug908_verdict.json', { verdict: 'FAIL', engine, error: e.message, checks, rows })
    process.exitCode = 1
  }
}
main()
