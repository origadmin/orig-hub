#!/usr/bin/env node
'use strict'

/**
 * verify_bug1182_preflight.cjs — verify 前置条件规范的自检 + 反向证伪（BUG-1182 选 A）。
 *
 * 规范真源：docs/standards/verification-preconditions.md
 * 共享实现：tauri-shell/verify/lib/preflight.cjs
 *
 * 五段，缺一不算通过：
 *   A. 端点不可达 + 带 preflight ⇒ SKIP、exit 0、产品断言数 0；
 *   B. 端点就绪 + 带 preflight ⇒ 继续执行业务断言、PASS、exit 0；
 *   C. teeth：同一不可达端点拿掉 preflight ⇒ 业务断言抛错、FAIL、exit 1；
 *   D. `--expect-*` 自检钩子双向验证：期望与实际相反必须判红；
 *   E. 超时 / 4xx 的边界语义：悬挂端点 skip 且 reason=timeout，404 算依赖在听。
 *
 * 运行：node tauri-shell/verify/verify_bug1182_preflight.cjs
 * 证据：verify_shots/bug1182-preflight/{selftest.json,selftest.log}
 * 零第三方依赖；夹具用 node:http 自起，不需要 dev 栈。
 */

const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { preflight, requireOrSkip } = require('./lib/preflight.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const LIB = path.join(__dirname, 'lib', 'preflight.cjs')
const EVIDENCE_DIR = path.join(ROOT, 'verify_shots', 'bug1182-preflight')
const DEAD_URL = 'http://127.0.0.1:1/' // 特权端口，本机不会监听

const LOG = []
const checks = []
const scenarios = []

function log(line = '') {
  LOG.push(line)
  console.log(line)
}

function expect(name, cond, detail) {
  const ok = Boolean(cond)
  checks.push({ name, ok, detail: detail === undefined ? null : String(detail) })
  log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  return ok
}

/** 起一个 HTTP 夹具：status 可配；hang=true 表示永不响应（用于超时段）。 */
function startFixture({ status = 200, hang = false } = {}) {
  const sockets = new Set()
  const server = http.createServer((_req, res) => {
    if (hang) return // 故意悬挂，交给 preflight 的超时收口
    res.writeHead(status, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () =>
          new Promise((done) => {
            for (const s of sockets) s.destroy()
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
            server.close(done)
            setTimeout(done, 1000).unref()
          }),
      })
    })
  })
}

/** 异步 spawn：spawnSync 会冻结父进程事件循环，夹具就没法应答子进程。 */
function runNode(args) {
  const cmd = [process.execPath, ...args].join(' ')
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => child.kill(), 15000)
    const settle = (code) => {
      clearTimeout(timer)
      resolve({ cmd, code, out, err })
    }
    child.on('close', settle)
    child.on('error', (e) => {
      err += String(e && e.message ? e.message : e)
      settle(null)
    })
  })
}

/** 子进程入口：exampleEntry 代表一个「依赖外部端点」的真实 verify。 */
async function childEntry(mode, url, env) {
  if (mode === 'with') {
    const pf = await requireOrSkip([url], { env })
    if (!pf.reachable) return // 入口已打印 SKIP；正常返回 ⇒ exit 0
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 1500)
  let res
  try {
    res = await fetch(url, { signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
  const ok = res.status === 200
  console.log(`  ${ok ? '✓' : '✗'} 业务断言：端点返回 200 — status=${res.status}`)
  if (!ok) throw new Error('ASSERT_FAILED: 业务断言：端点返回 200')
  console.log('[verify] PASS — example-entry 1/1')
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true })
  const servers = []
  try {
    const live = await startFixture()
    servers.push(live)
    const liveUrl = `http://127.0.0.1:${live.port}/`
    const hang = await startFixture({ hang: true })
    servers.push(hang)
    const hangUrl = `http://127.0.0.1:${hang.port}/`
    const notFound = await startFixture({ status: 404 })
    servers.push(notFound)
    const notFoundUrl = `http://127.0.0.1:${notFound.port}/`

    log('[A] 不可达 + preflight ⇒ SKIP exit 0，产品断言 0 条')
    const a = await runNode([__filename, '--__child', 'with', DEAD_URL, 'fixture-dead'])
    scenarios.push({ name: 'A', ...a })
    expect('A：exit 0', a.code === 0, `code=${a.code}`)
    expect('A：输出规范 SKIP 行', a.out.includes(`SKIP fixture-dead: ${DEAD_URL} unreachable`), a.out.trim().slice(0, 200))
    expect('A：无 FAIL 行', !/FAIL/.test(a.out + a.err), '')
    expect('A：SKIP 不计入产品断言（无 PASS n/n）', !/\[verify\] PASS/.test(a.out), '')

    log('\n[B] 就绪 + preflight ⇒ 继续执行业务断言，PASS exit 0')
    const b = await runNode([__filename, '--__child', 'with', liveUrl, 'fixture-live'])
    scenarios.push({ name: 'B', ...b })
    expect('B：exit 0', b.code === 0, `code=${b.code}`)
    expect('B：业务断言真的执行了', /业务断言：端点返回 200/.test(b.out), '')
    expect('B：PASS 1/1', /\[verify\] PASS — example-entry 1\/1/.test(b.out), b.out.trim().slice(0, 200))

    log('\n[C] teeth：拿掉 preflight，同一死端口必须判红')
    const c = await runNode([__filename, '--__child', 'without', DEAD_URL, 'fixture-dead'])
    scenarios.push({ name: 'C', ...c })
    expect('C：exit 1（不是恒绿护身符）', c.code === 1, `code=${c.code}`)
    expect('C：输出 FAIL', /FAIL/.test(c.out + c.err), (c.err || c.out).trim().slice(0, 200))

    log('\n[D] --expect-* 自检钩子双向验证')
    const d1 = await runNode([LIB, '--expect-skip', '--url', DEAD_URL, '--env', 'cli-dead'])
    scenarios.push({ name: 'D1', ...d1 })
    expect('D1：expect-skip 对死端口 exit 0', d1.code === 0, `code=${d1.code}`)
    expect('D1：打印规范 SKIP 行', d1.out.includes(`SKIP cli-dead: ${DEAD_URL} unreachable`), d1.out.trim().slice(0, 200))
    const d2 = await runNode([LIB, '--expect-skip', '--url', liveUrl, '--env', 'cli-live'])
    scenarios.push({ name: 'D2', ...d2 })
    expect('D2：expect-skip 对活端口必须判红 exit 1', d2.code === 1, `code=${d2.code}`)
    const d3 = await runNode([LIB, '--expect-ok', '--url', liveUrl, '--env', 'cli-live'])
    scenarios.push({ name: 'D3', ...d3 })
    expect('D3：expect-ok 对活端口 exit 0', d3.code === 0, `code=${d3.code}`)
    const d4 = await runNode([LIB, '--expect-ok', '--url', DEAD_URL, '--env', 'cli-dead'])
    scenarios.push({ name: 'D4', ...d4 })
    expect('D4：expect-ok 对死端口必须判红 exit 1', d4.code === 1, `code=${d4.code}`)

    log('\n[E] 边界语义：悬挂端点超时 / 404 算依赖在听')
    const started = Date.now()
    const timedOut = await preflight(hangUrl, { timeoutMs: 200 })
    const elapsed = Date.now() - started
    expect('E：悬挂端点判 skipped', timedOut.skipped === true, JSON.stringify(timedOut))
    expect('E：reason=timeout', timedOut.reason === 'timeout', String(timedOut.reason))
    expect('E：200ms 超时快速收口（< 1500ms）', elapsed < 1500, `${elapsed}ms`)
    const found = await preflight(notFoundUrl, { timeoutMs: 1000 })
    expect('E：404 视为「端口在听」', found.ok && found.status === 404, JSON.stringify(found))
  } catch (e) {
    expect('夹具与场景运行期无异常', false, e && e.message ? e.message : e)
  } finally {
    for (const s of servers) await s.close()
  }

  const passed = checks.filter((c) => c.ok).length
  const failed = checks.length - passed
  const verdict = failed === 0 ? 'PASS' : 'FAIL'
  log(`\n[verify] ${verdict} — BUG-1182 preflight ${passed}/${checks.length}（FAIL=${failed}）`)

  const evidence = {
    bug: 'BUG-1182',
    ranAt: new Date().toISOString(),
    node: process.version,
    deadUrl: DEAD_URL,
    counts: { checks: checks.length, passed, failed },
    checks,
    scenarios,
    result: verdict,
  }
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'selftest.json'), JSON.stringify(evidence, null, 2) + '\n')
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'selftest.log'), LOG.join('\n') + '\n')
  if (failed) process.exitCode = 1
}

if (process.argv[2] === '--__child') {
  childEntry(process.argv[3], process.argv[4], process.argv[5] || 'child').catch((e) => {
    console.error('[verify] FAIL — ' + (e && e.message ? e.message : e))
    process.exitCode = 1
  })
} else {
  main().catch((e) => {
    console.error('[verify] FAIL — ' + (e && e.message ? e.message : e))
    process.exitCode = 1
  })
}
