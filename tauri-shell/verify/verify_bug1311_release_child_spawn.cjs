#!/usr/bin/env node
/* BUG-1311: release daemon child-spawn diagnostics and TG listen contract. */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const net = require('net')
const crypto = require('crypto')
const { spawn, spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '../..')
const STATE_FILE = path.join(ROOT, 'download-engine/crates/orig-daemon/src/state.rs')
const ROUTES_FILE = path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs')
const SPEC_FILE = path.join(ROOT, 'docs/design/specs/release-child-spawn-diagnostics.md')
const DAEMON_RELEASE = process.env.BUG1311_DAEMON || path.join(ROOT, 'download-engine/target/release/orig-daemon.exe')

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' — ' + detail}`)
}

function classifyFailure(msg) {
  if (typeof msg !== 'string' || !msg.trim()) return { ok: false, reason: 'empty lastError' }
  const required = [
    ['exit status', /exit status/i],
    ['ORIG_TG_DB', /ORIG_TG_DB=/],
    ['ORIG_TG_SESSION', /ORIG_TG_SESSION=/],
    ['ORIG_TG_PORT', /ORIG_TG_PORT=/],
    ['stderr', /stderr=(?:<empty>|<unavailable>|\S)/i],
  ]
  const missing = required.filter(([, re]) => !re.test(msg)).map(([name]) => name)
  if (missing.length) return { ok: false, reason: 'missing ' + missing.join(',') }
  if (/ORIG_TG_API_(?:ID|HASH)=/.test(msg)) return { ok: false, reason: 'credential leaked' }
  return { ok: true, reason: '' }
}

function classifySuccess(plugin) {
  if (!plugin || plugin.id !== 'tg') return { ok: false, reason: 'tg plugin missing' }
  if (plugin.enabled !== true) return { ok: false, reason: 'tg not enabled' }
  if (plugin.running !== true) return { ok: false, reason: 'tg not running' }
  if (plugin.port !== 19787 && plugin.port !== undefined) return { ok: false, reason: 'unexpected port ' + plugin.port }
  if (plugin.lastError !== null && plugin.lastError !== undefined && String(plugin.lastError).trim()) {
    return { ok: false, reason: 'lastError not empty: ' + plugin.lastError }
  }
  return { ok: true, reason: '' }
}

function staticChecks(stateSrc, routesSrc, specSrc) {
  const checks = []
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail })
  add('S1 规格文件存在并声明 BUG-1311', /BUG-1311/.test(specSrc) && /19787/.test(specSrc))
  add('S2 DB 注入值与失败消息同源于 ORIG_TG_DB={}', /ORIG_TG_DB=\{\}/.test(stateSrc))
  add('S3 SESSION 注入值与失败消息同源', /ORIG_TG_SESSION=\{\}/.test(stateSrc))
  add('S4 PORT 注入值与失败消息同源', /ORIG_TG_PORT=\{\}/.test(stateSrc))
  add('S5 子进程 stderr 被单独捕获', /cmd\.stderr\(/.test(stateSrc) && /TG_STDERR_DIAG_FILE/.test(stateSrc))
  add('S6 失败消息带 stderr 字段', /stderr=\{\}/.test(stateSrc))
  add('S7 失败经 set_tg_last_error 下发', /set_tg_last_error\(&msg\)/.test(stateSrc))
  add('S8 成功必须真监听且清错', /tg_port_has_listener\(/.test(stateSrc) && /clear_tg_last_error\(\)/.test(stateSrc))
  add('S9 routes 原样下发 lastError', /entry\["lastError"\]\s*=\s*serde_json::json!\(last_error\)/.test(routesSrc))
  add('S10 诊断不含 TG 凭据值', !/ORIG_TG_API_(?:ID|HASH)=\{\}/.test(stateSrc))
  return checks
}

function mutatedSources(src) {
  const cases = []
  const one = (name, from, to) => {
    if (!src.includes(from)) return
    cases.push({ name, state: src.split(from).join(to) })
  }
  one('T1 删 DB 诊断', 'ORIG_TG_DB={}', 'db={}')
  one('T2 删 SESSION 诊断', 'ORIG_TG_SESSION={}', 'session={}')
  one('T3 删 PORT 诊断', 'ORIG_TG_PORT={}', 'port={}')
  one('T4 删 stderr 诊断', 'stderr={}', 'detail={}')
  one('T5 删 stderr 捕获', 'cmd.stderr(', 'cmd.stdio(')
  return cases
}

function httpJson(port, reqPath, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: reqPath, method: 'GET', timeout: timeoutMs,
      headers: { accept: 'application/json' },
    }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode} ${reqPath}`))
        try { resolve(JSON.parse(body)) } catch (e) { reject(new Error(`bad JSON from ${reqPath}: ${e.message}`)) }
      })
    })
    req.on('timeout', () => req.destroy(new Error(`timeout ${reqPath}`)))
    req.on('error', reject)
    req.end()
  })
}

async function waitFor(fn, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (e) { last = e }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  if (last) throw last
  return null
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

function killTree(pid) {
  try {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' })
    if (r.status !== 0 && !/not found/i.test(r.stdout || '')) return false
    return true
  } catch (_) {
    try { process.kill(pid) } catch (_) {}
    return false
  }
}

async function livePositive() {
  const cfg = await httpJson(19786, '/api/config', 8000)
  const plugins = Array.isArray(cfg.plugins) ? cfg.plugins : []
  const tg = plugins.find((p) => p && p.id === 'tg')
  const verdict = classifySuccess(tg)
  check('R1 release /api/config 报告 TG running=true', verdict.ok, verdict.reason)
  // TG 刚完成 store 迁移时 /health 可能短暂不响应；有界重试 20s，超时才算 FAIL。
  const health = await waitFor(async () => {
    try {
      const h = await httpJson(19787, '/health', 3000)
      return h && h.status === 'ok' ? h : null
    } catch (_) { return null }
  }, 20000, 1000)
  check('R2 release TG 19787 真监听', !!health, JSON.stringify(health || null))
}

async function liveNegative() {
  if (!fs.existsSync(DAEMON_RELEASE)) {
    check('R3 隔离 daemon 可启动', false, 'missing ' + DAEMON_RELEASE)
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1311-'))
  fs.mkdirSync(path.join(tmp, 'tg'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'logs'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'tg', 'store.db'), '')
  const badDb = path.join(tmp, 'missing-media', 'media_library.db')
  const daemonPort = await freePort()
  const tgPort = await freePort()
  const env = {
    ...process.env,
    ORIG_DAEMON_PORT: String(daemonPort),
    ORIG_TG_PORT: String(tgPort),
    ORIG_TG_DATA: tmp,
    ORIG_TG_DB: badDb,
    ORIG_TG_SESSION: path.join(tmp, 'tg', 'session.session'),
    ORIG_ENGINE_TASKS_DB: path.join(tmp, 'engine_tasks.db'),
    ORIG_LOG_DIR: path.join(tmp, 'logs'),
    ORIG_TG_OFFLINE: '1',
    ORIG_TG_HASH_BACKFILL_DELAY_SECS: '999999',
  }
  const child = spawn(DAEMON_RELEASE, [], { cwd: tmp, env, stdio: 'ignore', windowsHide: true })
  try {
    await waitFor(async () => {
      try { const h = await httpJson(daemonPort, '/health', 2000); return h && h.status === 'ok' } catch (_) { return null }
    }, 30000)
    check('R3 隔离 daemon 可启动', true, `port=${daemonPort}`)
    const failure = await waitFor(async () => {
      const cfg = await httpJson(daemonPort, '/api/config', 3000)
      const tg = (cfg.plugins || []).find((p) => p && p.id === 'tg')
      if (tg && tg.lastError && /exited without listening|did not begin listening/.test(tg.lastError)) return tg.lastError
      return null
    }, 60000)
    check('R4 错误注入触发 TG 启动失败', !!failure, failure || 'no failure within 60s')
    if (failure) {
      const verdict = classifyFailure(failure)
      check('R5 lastError 带齐注入路径与 stderr', verdict.ok, verdict.reason)
      check('R6 lastError 的 DB 路径等于实际注入值', failure.includes(badDb), badDb)
    } else {
      check('R5 lastError 带齐注入路径与 stderr', false, 'no failure captured')
      check('R6 lastError 的 DB 路径等于实际注入值', false, 'no failure captured')
    }
  } finally {
    killTree(child.pid)
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
  }
}

function selfTest() {
  const oldMsg = 'orig-tg (x) exited without listening on 127.0.0.1:19787 (exit status: Some(5))'
  const goodMsg = 'orig-tg (x) exited without listening (exit status: Some(5)); launch=[ORIG_TG_DB=<db>, ORIG_TG_SESSION=<session>, ORIG_TG_PORT=19787]; stderr=[fatal] open store failed'
  check('C1 旧 lastError 必须 FAIL', !classifyFailure(oldMsg).ok, classifyFailure(oldMsg).reason)
  check('C2 完整 lastError 必须 PASS', classifyFailure(goodMsg).ok)
  check('C3 缺 DB 字段必须 FAIL', !classifyFailure(goodMsg.replace('ORIG_TG_DB=', 'db=')).ok)
  check('C4 缺 stderr 字段必须 FAIL', !classifyFailure(goodMsg.replace('stderr=', 'detail=')).ok)
  check('C5 凭据泄漏必须 FAIL', !classifyFailure(goodMsg + ' ORIG_TG_API_HASH=secret').ok)
  const okPlugin = { id: 'tg', enabled: true, running: true, port: 19787, lastError: null }
  const badPlugin = { ...okPlugin, running: false, lastError: oldMsg }
  check('C6 成功插件判定 PASS', classifySuccess(okPlugin).ok)
  check('C7 失败插件判定 FAIL', !classifySuccess(badPlugin).ok)
  const fixtureState = `
const TG_STDERR_DIAG_FILE = "orig-tg.stderr.log";
cmd.stderr(std::process::Stdio::from(stderr_file));
if tg_port_has_listener(port) { clear_tg_last_error(); return Ok(true); }
let msg = format!(
  "orig-tg ({}) exited without listening on 127.0.0.1:{} (exit status: {:?}); launch=[ORIG_TG_DB={}, ORIG_TG_SESSION={}, ORIG_TG_PORT={}]; stderr={}",
  bin.display(), port, status.code(), db_path.display(), session_path.display(), port, stderr_tail
);
set_tg_last_error(&msg);
`
  const routes = fs.readFileSync(ROUTES_FILE, 'utf8')
  const spec = fs.readFileSync(SPEC_FILE, 'utf8')
  const base = staticChecks(fixtureState, routes, spec)
  check('C8 静态判据正文可运行', base.length === 10 && base.every((c) => typeof c.ok === 'boolean') && base.every((c) => c.ok), `${base.filter((c) => c.ok).length}/${base.length}`)
  const mutations = mutatedSources(fixtureState)
  check('C9 反向变异集非空', mutations.length >= 4, `${mutations.length} cases`)
  const detect = mutations.filter((m) => {
    const after = staticChecks(m.state, routes, spec)
    return base.some((c) => c.ok && !after.find((x) => x.name === c.name).ok)
  })
  check('C10 每个反向变异都被静态判据抓到', detect.length === mutations.length, `${detect.length}/${mutations.length}`)
}

async function main() {
  const args = new Set(process.argv.slice(2))
  if (args.has('--self-test')) {
    selfTest()
  } else {
    const state = fs.readFileSync(STATE_FILE, 'utf8')
    const routes = fs.readFileSync(ROUTES_FILE, 'utf8')
    const spec = fs.readFileSync(SPEC_FILE, 'utf8')
    for (const c of staticChecks(state, routes, spec)) check(c.name, c.ok, c.detail)
    if (args.has('--teeth')) {
      const digest = crypto.createHash('sha256').update(state).digest('hex')
      console.log('BASELINE_SHA256 state.rs=' + digest)
      for (const m of mutatedSources(state)) {
        const before = staticChecks(state, routes, spec)
        const after = staticChecks(m.state, routes, spec)
        const red = before.some((c) => c.ok && !after.find((x) => x.name === c.name).ok)
        check(m.name + ' 必须 FAIL + exit 1', red)
      }
    }
    if (args.has('--live') || args.has('--positive')) {
      try { await livePositive() } catch (e) { check('R1/R2 release 真栈可读', false, e.message) }
    }
    if (args.has('--live') || args.has('--negative')) {
      try { await liveNegative() } catch (e) { check('R3-R6 隔离 daemon 真栈可读', false, e.message) }
    }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`RESULT ${results.length - failed.length}/${results.length} PASS${failed.length ? ' FAILED=' + failed.map((r) => r.name).join(',') : ''}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e)
  process.exit(1)
})
