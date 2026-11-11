#!/usr/bin/env node
'use strict'
/**
 * BUG-876 / BUG-929 isolated live-stack acceptance.
 *
 * User verdict being verified (2026-11-11):
 *   "速度上不去是没有配置代理. 细化代理仍然未实现,配置代理没有丝毫改动."
 *   "/api/downloads/tg%3A264?action=retry 路径被转码,禁止转码 ... 都Post请求了为什么还使用转码路径和query路径?"
 *
 * This script starts a REAL orig-daemon + orig-tg pair on two random free ports,
 * with a private CWD (so `save_proxy("download-engine.toml")` cannot touch
 * bin/download-engine.toml) and a private ORIG_TG_DATA. It never touches the
 * release stack (19786/19787) nor the dev stack (29786/29787/5180).
 *
 * Static gates prove the source shape; this gate proves the running process
 * actually changed its proxy channel after a config save. `tg.applied` is only
 * believed when /api/tg/diag on the live orig-tg says the same thing.
 *
 * Usage:
 *   node tauri-shell/verify/verify_bug876_929_live_stack.cjs
 *   node tauri-shell/verify/verify_bug876_929_live_stack.cjs --self-test
 *
 * --self-test re-evaluates the collected evidence with one deliberately wrong
 * expectation; the gate MUST turn FAIL on that mutated case. No always-green.
 */
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const SELF_TEST = process.argv.includes('--self-test')
const DEBUG = path.join(ROOT, 'download-engine', 'target', 'debug')
const DAEMON_BIN = path.join(DEBUG, 'orig-daemon.exe')
const TG_BIN = path.join(DEBUG, 'orig-tg.exe')
const STACK_DIR = path.join(ROOT, 'verify_shots', 'live-stack-bug876-929')
const EVIDENCE = path.join(ROOT, 'verify_shots', SELF_TEST
  ? 'bug876_929_live_stack_selftest.json'
  : 'bug876_929_live_stack.json')
const RESERVED = new Set([19786, 19787, 29786, 29787, 5180])
const FILE_PROXY = 'socks5://127.0.0.1:7897'
const FILE_PROXY_SOURCE = 'tg/config.json proxy (direct mode)'
const CUSTOM_PROXY = 'socks5://127.0.0.1:18080'
const CUSTOM_SOURCE = 'download-engine.toml [proxy].tg_url'

if (typeof fetch !== 'function') {
  console.error('FAIL: node >= 18 required (global fetch)')
  process.exit(2)
}
for (const bin of [DAEMON_BIN, TG_BIN]) {
  if (!fs.existsSync(bin)) {
    console.error(`FAIL: missing ${bin}; run: cargo build -p orig-daemon -p orig-tg`)
    process.exit(2)
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close(() => resolve(p))
    })
  })
}
async function twoFreePorts() {
  for (let i = 0; i < 40; i += 1) {
    const a = await freePort()
    const b = await freePort()
    if (a !== b && !RESERVED.has(a) && !RESERVED.has(b)) return [a, b]
  }
  throw new Error('could not reserve two distinct non-reserved ports')
}

async function req(port, method, urlPath, body, timeoutMs = 25000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* keep raw text */ }
    return { status: res.status, text, json }
  } finally {
    clearTimeout(timer)
  }
}

async function until(label, fn, timeoutMs, intervalMs = 250) {
  const t0 = Date.now()
  let last = ''
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) {
      last = String(e && e.message ? e.message : e)
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`${label}: bounded wait exhausted (${timeoutMs}ms); last=${last}`)
}

const cases = []
function check(name, expected, actual, note) {
  const pass = JSON.stringify(expected) === JSON.stringify(actual)
  cases.push({ name, expected, actual, pass, note: note || '' })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`)
  if (!pass) console.log(`        expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`)
  return pass
}
function at(obj, ...keys) {
  let cur = obj
  for (const k of keys) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = cur[k]
  }
  return cur === undefined ? undefined : cur
}
async function step(name, fn) {
  try { return await fn() } catch (e) {
    check(name, 'no exception', `EXCEPTION: ${String(e && e.message ? e.message : e)}`)
    return null
  }
}

/** Only ever kills PIDs listening on OUR two isolated ports. Never the release/dev stacks. */
function killIsolated(daemonProc, ports) {
  try { if (daemonProc && !daemonProc.killed) daemonProc.kill() } catch { /* already gone */ }
  let table = ''
  try { table = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }) } catch { return }
  const pids = new Set()
  for (const port of ports) {
    const re = new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'gmi')
    let m
    while ((m = re.exec(table)) !== null) {
      const pid = Number(m[1])
      if (Number.isInteger(pid) && pid > 0) pids.add(pid)
    }
  }
  for (const pid of pids) {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ }
  }
}

async function main() {
  const [daemonPort, tgPort] = await twoFreePorts()
  console.log(`isolated stack: daemon=${daemonPort} orig-tg=${tgPort}`)
  console.log(`release/dev ports protected: ${[...RESERVED].join(', ')}`)

  // Private CWD: download-engine.toml is relative to CWD in Config::load/save_proxy.
  if (STACK_DIR.endsWith(path.join('verify_shots', 'live-stack-bug876-929'))) {
    fs.rmSync(STACK_DIR, { recursive: true, force: true })
  }
  fs.mkdirSync(path.join(STACK_DIR, 'data', 'tg'), { recursive: true })
  fs.mkdirSync(path.join(STACK_DIR, 'dl'), { recursive: true })
  fs.writeFileSync(
    path.join(STACK_DIR, 'download-engine.toml'),
    '[proxy]\nmode = "direct"\nurl = ""\ntg_mode = "inherit"\ntg_url = ""\n',
  )
  // Reproduce the reported live mismatch: HTTP direct, yet TG inherits a socks5
  // proxy from tg/config.json.
  fs.writeFileSync(
    path.join(STACK_DIR, 'data', 'tg', 'config.json'),
    JSON.stringify({ api_id: '', api_hash: '', proxy: FILE_PROXY }, null, 2),
  )
  const tomlPath = path.join(STACK_DIR, 'download-engine.toml')
  const daemonLogPath = path.join(STACK_DIR, 'daemon.log')
  const daemonLog = fs.openSync(daemonLogPath, 'a')

  const env = {
    ...process.env,
    ORIG_DAEMON_PORT: String(daemonPort),
    ORIG_TG_PORT: String(tgPort),
    ORIG_TG_PATH: TG_BIN,
    ORIG_TG_DATA: path.join(STACK_DIR, 'data'),
    ORIG_TG_DB: path.join(STACK_DIR, 'data', 'store.db'),
    ORIG_TG_SESSION: path.join(STACK_DIR, 'data', 'tg.session'),
    ORIG_TG_DOWNLOAD_DIR: path.join(STACK_DIR, 'dl'),
    ORIG_TG_OFFLINE: '1',
    ORIG_TG_HASH_BACKFILL_DELAY_SECS: '999999',
  }
  // Do not leak a release token or a shell PORT into the isolated stack.
  delete env.PORT
  delete env.SURGE_TOKEN
  delete env.ORIG_PROXY_MODE
  delete env.ORIG_PROXY_URL
  delete env.ORIG_PROXY_TG_MODE
  delete env.ORIG_PROXY_TG_URL
  delete env.ORIG_TG_PROXY
  delete env.ORIG_TG_PROXY_SOURCE

  const daemon = spawn(DAEMON_BIN, [], {
    env,
    cwd: STACK_DIR,
    stdio: ['ignore', daemonLog, daemonLog],
    windowsHide: true,
  })
  daemon.on('error', (e) => console.log(`  daemon spawn error: ${e.message}`))

  const startedAt = new Date().toISOString()
  let fatal = null
  try {
    await until('daemon /health', async () => {
      const r = await req(daemonPort, 'GET', '/health', undefined, 2000)
      return r.status === 200
    }, 30000)
    check('P1 isolated daemon /health 200', 200,
      (await req(daemonPort, 'GET', '/health')).status)

    // tg_start() waits up to 30s for orig-tg to listen; supervise may also heal.
    await until('orig-tg /api/tg/diag', async () => {
      const r = await req(tgPort, 'GET', '/api/tg/diag', undefined, 2000)
      return r.status === 200
    }, 60000)

    const diagOf = async () => (await req(tgPort, 'GET', '/api/tg/diag')).json
    const configOf = async () => (await req(daemonPort, 'GET', '/api/config')).json
    const putProxy = async (body) => req(daemonPort, 'PUT', '/api/config/proxy', body, 70000)

    // ---- Reproduce the user's现场: UI says direct, TG really uses socks5 ----
    const d0 = await diagOf()
    check('C1 initial live diag reproduces the mismatch (proxy)', 'proxy', at(d0, 'proxy_mode'))
    check('C1b initial live diag source is tg/config.json', FILE_PROXY_SOURCE, at(d0, 'proxy_source'))
    check('C1c initial live diag endpoint carries 7897', true,
      String(at(d0, 'proxy_endpoint') || '').includes('7897'))

    const c0 = await configOf()
    check('C2 GET /api/config downgrades nothing: HTTP mode', 'direct', at(c0, 'proxy', 'mode'))
    check('C2b GET /api/config tgMode', 'inherit', at(c0, 'proxy', 'tgMode'))
    check('C2c GET /api/config tgEffective is the inherited socks5', FILE_PROXY, at(c0, 'proxy', 'tgEffective'))
    check('C2d GET /api/config tgSource', FILE_PROXY_SOURCE, at(c0, 'proxy', 'tgSource'))

    // ---- R1 case 1: force direct. The RUNNING process must actually change. ----
    const p1 = await step('C3', async () => (await putProxy({
      mode: 'direct', url: null, tgMode: 'direct', tgUrl: '',
    })).json)
    check('C3 PUT direct: changed', true, at(p1, 'tg', 'changed'))
    check('C3b PUT direct: orig-tg was running before', true, at(p1, 'tg', 'runningBefore'))
    check('C3c PUT direct: restarted', true, at(p1, 'tg', 'restarted'))
    check('C3d PUT direct: applied (live readback agreed)', true, at(p1, 'tg', 'applied'))
    check('C3e PUT direct: effective is no proxy', null, at(p1, 'tg', 'effective'))
    check('C3f PUT direct: source is none', null, at(p1, 'tg', 'source'))
    check('C3g PUT direct: expectedMode', 'direct', at(p1, 'tg', 'expectedMode'))
    check('C3h PUT direct: expectedSource', 'none', at(p1, 'tg', 'expectedSource'))
    check('C3i PUT direct: runningMode read back', 'direct', at(p1, 'tg', 'runningMode'))
    check('C3j PUT direct: runningSource read back', 'none', at(p1, 'tg', 'runningSource'))
    check('C3k PUT direct: proxy view tgMode', 'direct', at(p1, 'proxy', 'tgMode'))

    const d1 = await diagOf()
    check('C4 live /api/tg/diag after direct: proxy_mode', 'direct', at(d1, 'proxy_mode'))
    check('C4b live /api/tg/diag after direct: proxy_source', 'none', at(d1, 'proxy_source'))
    check('C4c live /api/tg/diag after direct: no endpoint', null, at(d1, 'proxy_endpoint'))

    const toml1 = fs.readFileSync(tomlPath, 'utf8')
    check('C5 toml persists tg_mode = "direct"', true, toml1.includes('tg_mode = "direct"'))
    check('C5b toml clears tg_url', true, /tg_url\s*=\s*""\s*$/m.test(toml1))

    // No always-green: saving the SAME effective value must not claim a change/restart.
    const p1b = await step('C6', async () => (await putProxy({
      mode: 'direct', url: null, tgMode: 'direct', tgUrl: '',
    })).json)
    check('C6 repeated direct: changed is false', false, at(p1b, 'tg', 'changed'))
    check('C6b repeated direct: restarted is false', false, at(p1b, 'tg', 'restarted'))
    check('C6c repeated direct: still applied', true, at(p1b, 'tg', 'applied'))

    // ---- R1 case 2: dedicated custom TG proxy ----
    const p2 = await step('C7', async () => (await putProxy({
      mode: 'direct', url: null, tgMode: 'custom', tgUrl: CUSTOM_PROXY,
    })).json)
    check('C7 PUT custom: changed', true, at(p2, 'tg', 'changed'))
    check('C7b PUT custom: restarted', true, at(p2, 'tg', 'restarted'))
    check('C7c PUT custom: applied', true, at(p2, 'tg', 'applied'))
    check('C7d PUT custom: effective', CUSTOM_PROXY, at(p2, 'tg', 'effective'))
    check('C7e PUT custom: source', CUSTOM_SOURCE, at(p2, 'tg', 'source'))
    check('C7f PUT custom: runningMode', 'proxy', at(p2, 'tg', 'runningMode'))
    check('C7g PUT custom: runningSource', CUSTOM_SOURCE, at(p2, 'tg', 'runningSource'))
    check('C7h PUT custom: proxy view tgMode', 'custom', at(p2, 'proxy', 'tgMode'))
    check('C7i PUT custom: proxy view tgEffective', CUSTOM_PROXY, at(p2, 'proxy', 'tgEffective'))

    const d2 = await diagOf()
    check('C8 live diag after custom: proxy_mode', 'proxy', at(d2, 'proxy_mode'))
    check('C8b live diag after custom: proxy_source', CUSTOM_SOURCE, at(d2, 'proxy_source'))
    check('C8c live diag after custom: endpoint carries 18080', true,
      String(at(d2, 'proxy_endpoint') || '').includes('18080'))

    const toml2 = fs.readFileSync(tomlPath, 'utf8')
    check('C9 toml persists tg_mode = "custom"', true, toml2.includes('tg_mode = "custom"'))
    check('C9b toml persists dedicated tg_url', true, toml2.includes(`tg_url = "${CUSTOM_PROXY}"`))

    // ---- Negative: custom without url is rejected BEFORE any state changes ----
    const bad = await step('C10', () => putProxy({
      mode: 'direct', url: null, tgMode: 'custom', tgUrl: '',
    }))
    check('C10 custom without tgUrl -> 400', 400, bad && bad.status)
    check('C10b rejection text', true,
      String((bad && bad.text) || '').includes('custom TG proxy requires tgUrl'))
    const d2b = await diagOf()
    check('C10c rejected write did not disturb running proxy', CUSTOM_SOURCE, at(d2b, 'proxy_source'))
    // A 400 must be atomic. The first live run (59/62) caught a half-written
    // in-memory config here: the process kept the old proxy while memory lost
    // tg_url, and the next legacy save reported changed=false (false green).
    const c10cfg = await configOf()
    check('C10d rejected write left tgUrl intact', CUSTOM_PROXY, at(c10cfg, 'proxy', 'tgUrl'))
    check('C10e rejected write left tgEffective intact', CUSTOM_PROXY, at(c10cfg, 'proxy', 'tgEffective'))
    check('C10f rejected write left tgMode intact', 'custom', at(c10cfg, 'proxy', 'tgMode'))

    // ---- Legacy caller: no TG fields must NOT silently reset the TG channel ----
    const p3 = await step('C11', async () => (await putProxy({ mode: 'system', url: null })).json)
    check('C11 legacy PUT keeps tgMode custom', 'custom', at(p3, 'proxy', 'tgMode'))
    check('C11b legacy PUT changed=false', false, at(p3, 'tg', 'changed'))
    check('C11c legacy PUT restarted=false', false, at(p3, 'tg', 'restarted'))
    check('C11d legacy PUT keeps tgEffective', CUSTOM_PROXY, at(p3, 'proxy', 'tgEffective'))

    // ---- R1 case 3: back to inherit, three modes are genuinely reversible ----
    // Return HTTP to `direct` as well, so the inherit source label goes back to
    // the exact initial value instead of the `system mode` variant C11 produced.
    // This also proves both proxy channels can be written in one save.
    const p4 = await step('C12', async () => (await putProxy({
      mode: 'direct', url: null, tgMode: 'inherit', tgUrl: '',
    })).json)
    check('C12 PUT inherit: changed', true, at(p4, 'tg', 'changed'))
    check('C12b PUT inherit: restarted', true, at(p4, 'tg', 'restarted'))
    check('C12c PUT inherit: applied', true, at(p4, 'tg', 'applied'))
    check('C12d PUT inherit: effective is file proxy', FILE_PROXY, at(p4, 'tg', 'effective'))
    check('C12e PUT inherit: source', FILE_PROXY_SOURCE, at(p4, 'tg', 'source'))
    const d4 = await diagOf()
    check('C12f live diag back at tg/config.json proxy', FILE_PROXY_SOURCE, at(d4, 'proxy_source'))
    check('C12g inherit save also restored HTTP mode to direct', 'direct', at(p4, 'proxy', 'mode'))

    // ---- BUG-929: literal ':' path segment + action in JSON body, on the real stack ----
    const a1 = await step('C13', () => req(daemonPort, 'POST', '/api/downloads/tg:264',
      { action: 'bogus_929' }))
    check('C13 literal tg:264 + body action -> 400', 400, a1 && a1.status)
    check('C13b body action was actually read (unknown action)', true,
      String((a1 && a1.text) || '').includes('unknown action'))
    check('C13c no %3A in the real request path', true,
      !String((a1 && a1.text) || '').includes('tg%3A264'))

    // Deprecated query alias still serves legacy clients.
    const a2 = await step('C14', () => req(daemonPort, 'POST',
      '/api/downloads/tg:264?action=bogus_929', undefined))
    check('C14 deprecated query alias -> 400', 400, a2 && a2.status)
    check('C14b deprecated query alias reads action', true,
      String((a2 && a2.text) || '').includes('unknown action'))

    // Body is the SINGLE source of truth: with both present, query must be ignored.
    const a3 = await step('C15', () => req(daemonPort, 'POST',
      '/api/downloads/tg:264?action=cancel', { action: 'bogus_929' }))
    check('C15 body wins over query -> 400', 400, a3 && a3.status)
    check('C15b body wins over query -> unknown action', true,
      String((a3 && a3.text) || '').includes('unknown action'))

    // DELETE /api/files must take `path` from the body, not the query string.
    const a4 = await step('C16', () => req(daemonPort, 'DELETE', '/api/files',
      { path: path.join(STACK_DIR, 'definitely-not-here.bin') }))
    check('C16 DELETE /api/files with body is not a 400 missing-param', true,
      Boolean(a4) && a4.status !== 400)
  } catch (e) {
    fatal = String(e && e.message ? e.message : e)
    console.log(`FATAL ${fatal}`)
  } finally {
    killIsolated(daemon, [daemonPort, tgPort])
    try { fs.closeSync(daemonLog) } catch { /* already closed */ }
  }

  const failures = cases.filter((c) => !c.pass).map((c) => c.name)
  const evidence = {
    generatedAt: startedAt,
    root: ROOT,
    ports: { daemon: daemonPort, tg: tgPort },
    protectedPorts: [...RESERVED],
    daemonBin: DAEMON_BIN,
    tgBin: TG_BIN,
    cwd: STACK_DIR,
    toml: tomlPath,
    daemonLog: daemonLogPath,
    tgLog: path.join(STACK_DIR, 'data', 'logs', 'orig-tg.log'),
    fatal,
    total: cases.length,
    passed: cases.length - failures.length,
    failed: failures.length,
    cases,
  }
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true })
  fs.writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2))
  console.log(`\nevidence: ${EVIDENCE}`)
  console.log(`BUG-876/929 LIVE STACK: ${evidence.passed}/${evidence.total} PASS`)
  if (fatal) console.log(`FATAL: ${fatal}`)
  if (failures.length) console.log(`FAILURES: ${failures.join(', ')}`)

  if (SELF_TEST) {
    // Mutate one expectation on the SAME collected evidence. A gate that still
    // passes after this is an always-green gate and must be rejected.
    const target = cases.find((c) => c.name === 'C4 live /api/tg/diag after direct: proxy_mode')
    if (!target) {
      console.log('SELF-TEST FAIL: C4 missing from evidence')
      process.exitCode = 1
      return
    }
    const mutated = cases.map((c) => (c === target
      ? { ...c, expected: 'proxy' }   // wrong on purpose: live value is 'direct'
      : { ...c }))
    const mutatedFailures = mutated.filter((c) => JSON.stringify(c.expected) !== JSON.stringify(c.actual))
    const ok = mutatedFailures.length === 1 && mutatedFailures[0].name === target.name
    console.log(ok
      ? 'SELF-TEST PASS  wrong expectation makes the live gate FAIL: -> C4'
      : `SELF-TEST FAIL  mutated evidence produced ${mutatedFailures.length} failures`)
    process.exitCode = ok && failures.length === 0 && !fatal ? 0 : 1
    return
  }

  process.exitCode = failures.length === 0 && !fatal ? 0 : 1
}

main().catch((e) => {
  console.error(`FATAL ${e && e.stack ? e.stack : e}`)
  process.exitCode = 1
})
