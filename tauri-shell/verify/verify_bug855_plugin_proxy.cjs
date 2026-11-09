#!/usr/bin/env node
'use strict'

/**
 * BUG-855 验收：`/api/plugin/:id/*` 必须真把请求转发到插件自带服务，失败必须直出原因。
 *
 * 缺陷形态（修复前实测）：设计契约要求插件页的 `dataSource.path` / `actions[].path`
 * 落在 `/api/plugin/<id>/`，但 daemon 侧该前缀路由数为 0：
 *
 *   GET /api/plugin/demo848/tasks → 404 Not Found
 *
 * 于是每个插件页都能渲染、数据永远取不到。缺的不是一行转发代码，是「插件服务寻址契约」
 * —— 本档补上 `plugin.toml [service] base_url`（只允许回环）+ `ANY /api/plugin/:id/*rest`。
 *
 * 断言（全部打真实 HTTP，不看 struct）：
 *   S1 GET 转发：200 + 插件侧响应体原样回来
 *   S2 查询串透传：`?x=1` 到插件侧仍是 `x=1`
 *   S3 方法与请求体透传：POST + JSON body + content-type 到插件侧可复述
 *   S4 没声明 `[service]` ⇒ 501 + 原因（插件没提供数据服务，不是宿主坏了）
 *   S5 未注册 ⇒ 404（不得与 S4 混为一谈）
 *   S6 插件超时 ⇒ 504 + 原因（不得吞成空数据）
 *   S7 插件没起 ⇒ 502 + 目标地址（不得吞成空数据）
 *   S8 注册表里写了非回环 base_url ⇒ 500 + 「loopback」（手改 toml 也拦得住）
 *   S9 插件被停用 ⇒ 409
 *   S10 夹具自清：注册表逐字节复原、删除后 404（残留 = 0）
 *
 * 用法：node tauri-shell/verify/verify_bug855_plugin_proxy.cjs
 * 退出码：0 = 全过；1 = 有 FAIL；2 = 运行错误
 */
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const DAEMON = process.env.ORIG_DAEMON || 'http://127.0.0.1:19786'
let checks = 0
let failed = 0
function ok(name, cond, detail) {
  checks += 1
  if (!cond) failed += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
}

/** 与 daemon 的 `tg_data_dir()` 同款判定（含真实库数据的目录优先）。 */
function dataDir() {
  const cands = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'com.origadmin.orighub') : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'OrigHub') : null,
  ].filter(Boolean)
  for (const c of cands) {
    if (fs.existsSync(path.join(c, 'tg', 'store.db'))) return c
  }
  return cands[cands.length - 1] || os.tmpdir()
}

async function getJson(url, init) {
  const res = await fetch(url, init)
  const text = await res.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  return { status: res.status, body, text }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/** 起一个「插件自带服务」假实现，端口由系统分配（listen(0)）。 */
function startPluginService() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/tasks') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, items: ['a', 'b', 'c'] }))
      return
    }
    if (url.pathname === '/echo') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ path: url.pathname, query: url.search.replace(/^\?/, '') }))
      return
    }
    if (url.pathname === '/slow') {
      // 比注册表里的 timeout_ms 慢得多，用于证明超时会 504 而不是静默等待
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, slow: true }))
      }, 3000)
      return
    }
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          method: req.method,
          path: url.pathname,
          ctype: req.headers['content-type'] || null,
          body: raw,
        }),
      )
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function tomlFor(port, { foreign = false, disabled = false, timeoutMs = 800, deadPort = 0 } = {}) {
  const base = foreign ? 'http://10.0.0.5:19801' : `http://127.0.0.1:${port}`
  return [
    '[[plugins]]',
    'id = "demo855"',
    'label = "Demo 855"',
    'version = "1.0"',
    'kind = "service"',
    'enabled = ' + (disabled ? 'false' : 'true'),
    'installed_at = 1762700000',
    '',
    '[plugins.service]',
    `base_url = "${base}"`,
    `timeout_ms = ${timeoutMs}`,
    '',
    '[[plugins]]',
    'id = "nosvc855"',
    'label = "No service 855"',
    'version = "1.0"',
    'kind = "library"',
    'enabled = true',
    'installed_at = 1762700000',
    '',
    '[[plugins]]',
    'id = "dead855"',
    'label = "Dead endpoint 855"',
    'version = "1.0"',
    'kind = "service"',
    'enabled = true',
    'installed_at = 1762700000',
    '',
    '[plugins.service]',
    `base_url = "http://127.0.0.1:${deadPort}"`,
    // 故意给足超时：本机实测「连不被监听的端口」要约 2s 才回 ECONNREFUSED，
    // 若把 dead 条目也设 800ms，测出来的会是「超时(504)」而不是「连不上(502)」，
    // 那是断言写错了对象，不是产品错了。
    'timeout_ms = 5000',
    '',
  ].join('\n')
}

/** 拿一个「刚空出来」的端口：绑定后立刻释放，之后连它必然是 ECONNREFUSED。 */
function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
}

async function main() {
  const root = path.join(dataDir(), 'plugins')
  const toml = path.join(root, 'plugins.toml')
  const existed = fs.existsSync(toml)
  const backup = existed ? fs.readFileSync(toml) : null
  fs.mkdirSync(root, { recursive: true })

  const restore = () => {
    try {
      if (backup === null) {
        if (fs.existsSync(toml)) fs.rmSync(toml, { force: true })
      } else {
        fs.writeFileSync(toml, backup)
      }
    } catch (e) {
      console.error('CLEANUP ERR', e)
    }
  }

  const { server, port } = await startPluginService()
  const deadPort = await freePort()
  console.log(`# plugin service stub on 127.0.0.1:${port} / dead endpoint on 127.0.0.1:${deadPort}`)

  try {
    fs.writeFileSync(toml, tomlFor(port, { deadPort }), 'utf8')

    // ── S1/S2/S3：转发真正发生 ────────────────────────────────────────
    const t1 = await getJson(`${DAEMON}/api/plugin/demo855/tasks`)
    ok(
      'S1 GET 转发：200 + 插件侧响应体原样回来',
      t1.status === 200 && t1.body && Array.isArray(t1.body.items) && t1.body.items.length === 3,
      `status=${t1.status} body=${t1.text.slice(0, 90)}`,
    )

    const t2 = await getJson(`${DAEMON}/api/plugin/demo855/echo?x=1&y=2`)
    ok(
      'S2 查询串透传：插件侧收到的仍是 x=1&y=2',
      t2.status === 200 && t2.body && t2.body.query === 'x=1&y=2',
      `status=${t2.status} query=${t2.body && t2.body.query}`,
    )

    const t3 = await getJson(`${DAEMON}/api/plugin/demo855/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    })
    ok(
      'S3 方法与请求体透传：POST + json body + content-type 可复述',
      t3.status === 200 &&
        t3.body &&
        t3.body.method === 'POST' &&
        String(t3.body.body).includes('hello') &&
        String(t3.body.ctype).includes('json'),
      `status=${t3.status} method=${t3.body && t3.body.method} ctype=${t3.body && t3.body.ctype}`,
    )

    // ── S4/S5：不是「没实现」，而是有原因 ────────────────────────────
    const t4 = await getJson(`${DAEMON}/api/plugin/nosvc855/tasks`)
    ok(
      'S4 未声明 [service] ⇒ 501 + 原因（插件没提供数据服务）',
      t4.status === 501 && /no data service/.test(t4.text) && /nosvc855/.test(t4.text),
      `status=${t4.status} ${t4.text.slice(0, 110)}`,
    )

    const t5 = await getJson(`${DAEMON}/api/plugin/ghost855/tasks`)
    ok(
      'S5 未注册 ⇒ 404（与 S4 的 501 严格分开）',
      t5.status === 404 && /not registered/.test(t5.text),
      `status=${t5.status} ${t5.text.slice(0, 80)}`,
    )

    // ── S6：超时 504 ──────────────────────────────────────────────────
    const t6 = await getJson(`${DAEMON}/api/plugin/demo855/slow`)
    ok(
      'S6 插件超时 ⇒ 504 + 原因（不得静默等待或吞成空数据）',
      t6.status === 504 && /timed out/.test(t6.text),
      `status=${t6.status} ${t6.text.slice(0, 110)}`,
    )

    // ── S7：插件没起 ⇒ 502 ────────────────────────────────────────────
    // 用「刚释放的空端口」而不是「关掉刚才那个服务」：连接池里可能留着到旧 origin
    // 的空闲连接，复用它会变成等响应而不是立刻 ECONNREFUSED，测出来的是 504。
    const t7 = await getJson(`${DAEMON}/api/plugin/dead855/tasks`)
    ok(
      'S7 插件没起 ⇒ 502 + 目标地址（取不到 ≠ 没有）',
      t7.status === 502 && /unreachable/.test(t7.text) && t7.text.includes(String(deadPort)),
      `status=${t7.status} ${t7.text.slice(0, 120)}`,
    )

    // ── S8：手改 toml 写成非回环也拦得住 ──────────────────────────────
    fs.writeFileSync(toml, tomlFor(port, { foreign: true, deadPort }), 'utf8')
    const t8 = await getJson(`${DAEMON}/api/plugin/demo855/tasks`)
    ok(
      'S8 非回环 base_url ⇒ 500 + 「loopback」（不把 SSRF 面开在本地端口上）',
      t8.status === 500 && /loopback/.test(t8.text),
      `status=${t8.status} ${t8.text.slice(0, 120)}`,
    )

    // ── S9：停用 ⇒ 409 ────────────────────────────────────────────────
    fs.writeFileSync(toml, tomlFor(port, { disabled: true, deadPort }), 'utf8')
    const t9 = await getJson(`${DAEMON}/api/plugin/demo855/tasks`)
    ok(
      'S9 插件被停用 ⇒ 409（停用的插件不该还能被转发）',
      t9.status === 409 && /disabled/.test(t9.text),
      `status=${t9.status} ${t9.text.slice(0, 80)}`,
    )

    // ── S10：/api/config 如实下发 hasService ──────────────────────────
    const cfg = await getJson(`${DAEMON}/api/config`)
    const byId = new Map((cfg.body?.plugins || []).map((p) => [p.id, p]))
    ok(
      'S10 /api/config 的 registry 条目带 hasService（界面据此区分 501 与 502）',
      byId.get('demo855')?.hasService === true && byId.get('nosvc855')?.hasService === false,
      `demo855=${byId.get('demo855')?.hasService} nosvc855=${byId.get('nosvc855')?.hasService}`,
    )
  } finally {
    restore()
  }

  // ── S11：夹具自清 ─────────────────────────────────────────────────
  const after = await getJson(`${DAEMON}/api/plugin/demo855/tasks`)
  ok(
    'S11 清理后 404（残留 = 0）',
    after.status === 404,
    `status=${after.status}`,
  )
  const restored = existed ? fs.readFileSync(toml).equals(backup) : !fs.existsSync(toml)
  ok('S11b 注册表逐字节复原', restored, existed ? 'compared' : 'absent')

  console.log(`\n${checks - failed}/${checks} checks passed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(2)
})
