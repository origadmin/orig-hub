#!/usr/bin/env node
/*
 * BUG-1065 永久回归：WEB 访问源（CORS）支持运行期增加 / 删除。
 *
 * 真实运行 daemon（独立端口、独立 data 根、关闭 TG），用真实 HTTP 预检断言：
 *   1. 未加入的 LAN 源不放行；
 *   2. PUT /api/config/cors 加入后立即放行；
 *   3. 内置本机源始终放行；
 *   4. PUT 清空后立即失效；
 *   5. 非法 origin 422 且不改清单；
 *   6. toml 持久化包含用户源。
 *
 * --teeth：用「内存静态白名单」桩服务装回旧实现；S3 必须判红，证明非恒绿。
 */
'use strict'

const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const ROOT = path.resolve(__dirname, '../..')
const TEETH = process.argv.includes('--teeth')
const REMOTE = 'http://192.168.28.81:5180'
const BUILTIN = 'http://127.0.0.1:5180'

function fail(msg) {
  console.error(`FAIL ${msg}`)
  process.exitCode = 1
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

function call(port, method, url, { origin, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body)
    const headers = {}
    if (origin) headers.Origin = origin
    if (payload) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: url, headers },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          body: text,
        }))
      },
    )
    req.once('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function allowOrigin(res) {
  return res.headers['access-control-allow-origin'] || null
}

async function waitHealth(port, child) {
  for (let i = 0; i < 80; i += 1) {
    if (child && child.exitCode != null) throw new Error(`daemon exited: ${child.exitCode}`)
    try {
      const r = await call(port, 'GET', '/health')
      if (r.status === 200) return
    } catch (_) {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('daemon /health timeout')
}

function staticStub(port) {
  const allowed = new Set([BUILTIN])
  const srv = http.createServer((req, res) => {
    let text = ''
    req.on('data', (c) => (text += c))
    req.on('end', () => {
      const origin = req.headers.origin
      if (origin && allowed.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'content-type,authorization')
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"status":"ok"}')
        return
      }
      if (req.method === 'PUT' && req.url === '/api/config/cors') {
        // 旧实现：配置只能启动期固定，PUT 是空操作。
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"ok":true,"cors_origins":[],"default_cors_origins":[]}')
        return
      }
      if (req.url === '/api/config') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('{"cors_origins":[]}')
        return
      }
      res.writeHead(404)
      res.end()
    })
  })
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)))
}

async function main() {
  const port = await freePort()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug1065-'))
  let child = null
  let stub = null
  try {
    if (TEETH) {
      stub = await staticStub(port)
    } else {
      const exe = path.join(ROOT, 'download-engine/target/debug/orig-daemon.exe')
      if (!fs.existsSync(exe)) {
        throw new Error(`missing daemon binary: ${exe} (run cargo build -p orig-daemon first)`)
      }
      const env = {
        ...process.env,
        ORIG_DAEMON_PORT: String(port),
        ORIG_DAEMON_HOST: '127.0.0.1',
        ORIG_TG_ENABLED: 'false',
        ORIG_TG_DATA: tmp,
        ORIG_CORS_ORIGINS: '',
      }
      delete env.PORT
      child = spawn(exe, [], { cwd: tmp, env, stdio: 'ignore', windowsHide: true })
    }
    await waitHealth(port, child)

    const checks = []
    const check = (name, ok, detail) => {
      checks.push({ name, ok: Boolean(ok), detail })
      if (!ok) fail(`${name}: ${detail}`)
    }

    const before = await call(port, 'OPTIONS', '/api/config', {
      origin: REMOTE,
    })
    check('S1 remote origin denied before add', allowOrigin(before) == null,
      `ACAO=${allowOrigin(before)} status=${before.status}`)

    const added = await call(port, 'PUT', '/api/config/cors', {
      body: { origins: [REMOTE] },
    })
    check('S2 PUT accepts remote origin', added.status === 200,
      `status=${added.status} body=${added.body.slice(0, 200)}`)

    const after = await call(port, 'OPTIONS', '/api/config', { origin: REMOTE })
    check('S3 remote origin allowed immediately after add', allowOrigin(after) === REMOTE,
      `ACAO=${allowOrigin(after)} status=${after.status}`)

    const normalGet = await call(port, 'GET', '/api/config', { origin: REMOTE })
    check('S4 normal GET mirrors CORS decision', allowOrigin(normalGet) === REMOTE,
      `ACAO=${allowOrigin(normalGet)} status=${normalGet.status}`)

    const builtin = await call(port, 'OPTIONS', '/api/config', { origin: BUILTIN })
    check('S5 built-in origin stays allowed', allowOrigin(builtin) === BUILTIN,
      `ACAO=${allowOrigin(builtin)}`)

    const invalid = await call(port, 'PUT', '/api/config/cors', {
      body: { origins: ['http://bad.example/path'] },
    })
    check('S6 invalid origin rejected with 422', invalid.status === 422,
      `status=${invalid.status}`)

    if (!TEETH) {
      const toml = path.join(tmp, 'download-engine.toml')
      const text = fs.existsSync(toml) ? fs.readFileSync(toml, 'utf8') : ''
      check('S7 user origin persisted to toml', text.includes(`cors_origins = "${REMOTE}"`),
        `toml=${text.replace(/\n/g, ' | ').slice(0, 240)}`)
    }

    const cleared = await call(port, 'PUT', '/api/config/cors', { body: { origins: [] } })
    check('S8 PUT accepts empty user list', cleared.status === 200,
      `status=${cleared.status}`)
    const afterClear = await call(port, 'OPTIONS', '/api/config', { origin: REMOTE })
    check('S9 remote origin denied immediately after delete', allowOrigin(afterClear) == null,
      `ACAO=${allowOrigin(afterClear)}`)
    const stillBuiltin = await call(port, 'OPTIONS', '/api/config', { origin: BUILTIN })
    check('S10 built-in origin survives user clear', allowOrigin(stillBuiltin) === BUILTIN,
      `ACAO=${allowOrigin(stillBuiltin)}`)

    const failed = checks.filter((c) => !c.ok).length
    console.log(`${TEETH ? 'TEETH ' : ''}verify_bug1065_cors_origins: ${checks.length - failed}/${checks.length} PASS`)
    if (failed) process.exitCode = 1
  } finally {
    if (child && child.exitCode == null) {
      const exited = new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve(null)
        })
      })
      child.kill()
      await exited
    }
    if (stub) await new Promise((resolve) => stub.close(resolve))
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

main().catch((e) => {
  fail(e && e.stack ? e.stack : String(e))
})
