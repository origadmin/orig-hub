#!/usr/bin/env node
'use strict'
/**
 * BUG-1260 验收：启动慢根因是壳把 orig-tg 的 /health 200 当作 daemon，且把旧 daemon
 * 当作本次 spawn 的新实例。判据必须同时满足 daemon 身份与 spawn-time 就绪。
 * 静态 + 牙齿 + 真栈 /health 探针（捕获状态码、响应体、配置端口与壳 trace 尾部）。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const os = require('node:os')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1260')
fs.mkdirSync(SHOTS, { recursive: true })
const LIB = path.join(ROOT, 'src-tauri', 'src', 'lib.rs')
const SPEC = path.join(REPO, 'docs', 'design', 'specs', 'daemon-keepalive.md')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(p, 'utf8')

function daemonIdentity(v) {
  return !!v && v.status === 'ok' && typeof v.version === 'string' &&
    typeof v.build === 'string' && typeof v.startedAt === 'number'
}

function staticChecks(lib, spec) {
  const predicate = lib.match(/fn health_identifies_daemon[\s\S]*?\n}/)?.[0] || ''
  const alive = lib.match(/fn daemon_alive_on[\s\S]*?\n}/)?.[0] || ''
  const started = lib.match(/fn daemon_started_after_spawn[\s\S]*?\n}/)?.[0] || ''
  const readyCalls = lib.match(/daemon_ready_on\(p, spawned_at_ms\)/g) || []

  check('S1 身份判据要求 status/version/build/startedAt',
    /status.*"ok"/.test(predicate) &&
    /version/.test(predicate) && /build/.test(predicate) && /startedAt/.test(predicate))
  check('S2 daemon_alive_on 走身份判据而非裸 HTTP 200',
    /health_identifies_daemon\(&v\)/.test(alive) && !/Ok\(true\)/.test(alive))
  check('S3 spawn 后只认本次新 daemon',
    lib.includes('let spawned_at_ms') && readyCalls.length >= 2)
  check('S4 startedAt 早于本次 spawn 判否',
    /saturating_add\(1000\)/.test(started) && /unwrap_or\(false\)/.test(started))
  check('S5 两条反向单测存在',
    lib.includes('fn tg_health_must_not_count_as_daemon') &&
    lib.includes('fn old_daemon_must_not_satisfy_new_spawn'))
  check('S6 规格写明 /health 200 不够且 TG 不得冒充',
    /BUG-1260/.test(spec) && /version/.test(spec) && /startedAt/.test(spec) &&
    /orig-tg/.test(spec))
}

function teeth() {
  const lib = read(LIB)
  const spec = read(SPEC)
  const mutations = [
    ['删掉 version 身份字段', () => staticChecks(
      lib.replace(/v\.get\("version"\)\.and_then\(\|x\| x\.as_str\(\)\)\.is_some\(\)/, 'true'), spec), 1],
    ['daemon_alive_on 退回裸 200', () => staticChecks(
      lib.replace('health_identifies_daemon(&v)', 'true'), spec), 2],
    ['spawn 就绪退回 daemon_alive_on', () => staticChecks(
      lib.replace(/daemon_ready_on\(p, spawned_at_ms\)/g, 'daemon_alive_on(p)'), spec), 3],
    ['startedAt 判据改成恒真', () => staticChecks(
      lib.replace(/fn daemon_started_after_spawn[\s\S]*?\n}/,
        'fn daemon_started_after_spawn(_started_at: Option<u64>, _spawned_at_ms: u64) -> bool { true }'), spec), 4],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

function probe(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 3000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode || 0, body, headers: res.headers }))
    })
    req.on('timeout', () => req.destroy(new Error(`timeout ${urlPath}`)))
    req.on('error', reject)
  })
}

function daemonPort() {
  if (process.env.BUG1260_DAEMON_PORT) return Number(process.env.BUG1260_DAEMON_PORT)
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  const file = path.join(appData, 'com.origadmin.orighub', 'daemon.endpoint')
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').trim()
    const parsed = Number(raw.split(':').pop())
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return 19786
}

function tail(file, maxLines = 160) {
  if (!file || !fs.existsSync(file)) return ''
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(-maxLines).join('\n')
}

async function live() {
  const dPort = daemonPort()
  const configResp = await probe(dPort, '/api/config')
  const config = JSON.parse(configResp.body)
  const tgPort = Number(process.env.BUG1260_TG_PORT ||
    config.plugins?.find?.((p) => p.id === 'tg')?.port || 0)
  const dHealth = await probe(dPort, '/health')
  const tgHealth = tgPort > 0 ? await probe(tgPort, '/health') : { status: 0, body: '', headers: {} }
  const dJson = JSON.parse(dHealth.body || '{}')
  const tgJson = JSON.parse(tgHealth.body || '{}')
  const trace = tail(path.join(os.tmpdir(), 'orighub-shell-trace.log'))

  check('R1 daemon /health 200 且带 daemon 身份',
    dHealth.status === 200 && daemonIdentity(dJson), `${dPort} ${JSON.stringify(dJson)}`)
  check('R2 TG /health 200 但不得带 daemon 身份',
    tgPort > 0 && tgHealth.status === 200 && !daemonIdentity(tgJson), `${tgPort} ${JSON.stringify(tgJson)}`)
  check('R3 同一判据能区分 daemon 与 TG',
    daemonIdentity(dJson) && !daemonIdentity(tgJson))

  fs.writeFileSync(path.join(SHOTS, 'health-probe.json'), JSON.stringify({
    at: new Date().toISOString(),
    daemonPort: dPort,
    tgPort,
    config: { status: configResp.status, plugins: config.plugins || [] },
    daemonHealth: { status: dHealth.status, headers: dHealth.headers, body: dJson },
    tgHealth: { status: tgHealth.status, headers: tgHealth.headers, body: tgJson },
  }, null, 2))
  fs.writeFileSync(path.join(SHOTS, 'shell-trace-tail.log'), trace)
}

staticChecks(read(LIB), read(SPEC))
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
