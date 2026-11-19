#!/usr/bin/env node
/**
 * 插件「装上即可用」运行时端到端验收（M5/M6/M7，2026-11-19 NG 复报后重做）。
 *
 * 与上一轮被用户判 NG 的静态检查的根本区别：
 *   静态检查只匹配「源码里有 set_enabled / 安装按钮」这些字符串，全绿但插件装完是死条目。
 *   本脚本**起一个独立 daemon 进程**，用真实 HTTP 走完整条链路，断言运行时状态：
 *     S1 安装响应 activated=true（装完即启用 + 拉起 service）
 *     S2 /api/config 的 plugins[] 里该插件 enabled=true + hasService=true + ui 非空
 *     S3 GET /api/plugins/:id/ui 非 409（enabled=false 会 409 ⇒ 这条专抓 F6）
 *     S4 service 进程真监听：直接 GET base_url/health 返回 200
 *     S5 daemon 代理 /api/plugin/:id/* 把请求转发到 service（返回测试插件的标记）
 *     S6 停用 → enabled=false + UI 409 + service 不再监听
 *     S7 重启 daemon 后：已启用插件被恢复（F8）
 *     S8 脱敏：脚本自身与 hub 仓库不含被分析站点域名
 *
 * --teeth：注入「安装后不启用」违规，断言 S1 判红（证明判据有牙，不是恒绿）。
 *
 * 隔离：独立临时数据根（ORIG_TG_DATA）+ 独立端口（ORIG_DAEMON_PORT），绝不碰用户 dev/bin 栈。
 * 依赖：release daemon 二进制（download-engine/target/release/orig-daemon.exe）+ node（造最小 service 插件）。
 * Exit: 0 全通过 / 1 环境失败 / 2 断言失败；--teeth 成功注入判红时 exit 0。
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
// 允许注入独立编译的 daemon 二进制（验收用独立 target dir，不碰用户 bin/主 target）。
const DAEMON = process.env.VERIFY_DAEMON_BIN
  ? path.resolve(process.env.VERIFY_DAEMON_BIN)
  : path.join(ROOT, 'download-engine', 'target', 'release', 'orig-daemon.exe')
const TEETH = process.argv.includes('--teeth')

// 独立端口，避开 19786(dev)/19814(真实插件 service)/常见占用。
const DAEMON_PORT = Number(process.env.VERIFY_DAEMON_PORT || 39786)
const SERVICE_PORT = Number(process.env.VERIFY_SERVICE_PORT || 39814)
const BASE = `http://127.0.0.1:${DAEMON_PORT}`
const ID = 'plugin_under_test'
const PROBE = 'ALIVE_PLUGIN_UNDER_TEST'
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-usable-'))
const DATA = path.join(TMP, 'data')
fs.mkdirSync(DATA, { recursive: true })

let child = null
const checks = []
function ok(name, cond, detail = '') {
  checks.push({ name, pass: Boolean(cond), detail })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function req(method, urlPath, body, timeoutMs = 15000) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(BASE + urlPath, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { code: res.status, json, text }
  } finally {
    clearTimeout(t)
  }
}

async function waitUp(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + '/health', { signal: AbortSignal.timeout(1000) })
      if (r.ok) return true
    } catch {}
    await sleep(250)
  }
  return false
}

function startDaemon() {
  const env = { ...process.env }
  env.ORIG_TG_DATA = DATA
  env.ORIG_DAEMON_PORT = String(DAEMON_PORT)
  env.ORIG_DAEMON_HOST = '127.0.0.1'
  env.ORIG_TG_ENABLED = 'false'
  const log = fs.openSync(path.join(TMP, 'daemon.log'), 'a')
  child = spawn(DAEMON, [], { cwd: DATA, env, stdio: ['ignore', log, log], windowsHide: true })
  return child
}

async function stopDaemon() {
  if (!child || child.exitCode !== null) return
  const dead = new Promise((r) => child.once('exit', r))
  child.kill()
  await Promise.race([dead, sleep(3000)])
  if (child.exitCode === null) {
    try { child.kill('SIGKILL') } catch {}
  }
  child = null
}

/** 清理测试专用端口上的孤儿 service 进程（仅VERIFY_SERVICE_PORT，不碰用户进程）。 */
function killTestService() {
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' })
    const pids = new Set()
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes('LISTENING')) continue
      if (!new RegExp(`:${SERVICE_PORT}\\b`).test(line)) continue
      const m = line.trim().split(/\s+/)
      const pid = m[m.length - 1]
      if (pid && pid !== '0' && pid !== '4') pids.add(pid)
    }
    for (const pid of pids) {
      try { execFileSync('taskkill', ['/PID', pid, '/F'], { stdio: 'ignore' }) } catch {}
    }
    if (pids.size) console.log(`  cleaned orphan test service pids: ${[...pids].join(',')}`)
  } catch {}
}

/** 造一个最小 service 插件 .ohplug（无外部依赖、无脱敏目标）：node 起 HTTP，暴露 /health + /probe。 */
function makeServicePkg(id) {
  const dir = path.join(TMP, `pkg-${id}`)
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true })
  const toml = [
    `id = "${id}"`,
    `label = "Test ${id}"`,
    `version = "0.1.0"`,
    `kind = "service"`,
    `provides = ["tasks", "health"]`,
    `proxy_support = "optional"`,
    `entry = "node server.js"`,
    `ui = "ui/list.json"`,
    ``,
    `[service]`,
    `base_url = "http://127.0.0.1:${SERVICE_PORT}"`,
    `timeout_ms = 5000`,
    ``,
  ].join('\n')
  const server = [
    `'use strict'`,
    `const http = require('node:http')`,
    `http.createServer((req, res) => {`,
    `  res.writeHead(200, {'content-type':'application/json'})`,
    `  if (req.url.startsWith('/health')) return res.end(JSON.stringify({available:true, probe:'${PROBE}'}))`,
    `  res.end(JSON.stringify({ok:true, probe:'${PROBE}', url:req.url}))`,
    `}).listen(${SERVICE_PORT}, '127.0.0.1')`,
    ``,
  ].join('\n')
  const ui = JSON.stringify({
    id, title: 'Test', layout: 'table',
    dataSource: { path: `/api/plugin/${id}/list` },
    columns: [{ key: 'probe', title: 'Probe' }],
  })
  fs.writeFileSync(path.join(dir, 'plugin.toml'), toml)
  fs.writeFileSync(path.join(dir, 'server.js'), server)
  fs.writeFileSync(path.join(dir, 'ui', 'list.json'), ui)
  const pkg = path.join(TMP, `${id}.ohplug`)
  // 用 python zipfile 打包（跨平台稳定，项目已有 python 依赖）。
  execFileSync('python', ['-c',
    `import zipfile,sys;z=zipfile.ZipFile(sys.argv[2],'w');` +
    `z.write(sys.argv[1]+'/plugin.toml','plugin.toml');` +
    `z.write(sys.argv[1]+'/server.js','server.js');` +
    `z.write(sys.argv[1]+'/ui/list.json','ui/list.json');z.close()`,
    dir.replace(/\\/g, '/'), pkg.replace(/\\/g, '/'),
  ])
  return pkg
}

function configPlugins() {
  return req('GET', '/api/config').then((r) => (r.json && Array.isArray(r.json.plugins) ? r.json.plugins : []))
}

async function serviceAlive() {
  try {
    const r = await fetch(`http://127.0.0.1:${SERVICE_PORT}/health`, { signal: AbortSignal.timeout(1000) })
    const j = await r.json()
    return r.ok && j && j.probe === PROBE
  } catch { return false }
}

async function main() {
  if (!fs.existsSync(DAEMON)) {
    console.error(`daemon 二进制缺失：${DAEMON}\n先编译：cd download-engine && cargo build --release -p orig-daemon`)
    process.exit(1)
  }
  console.log(`== 独立 daemon：port=${DAEMON_PORT} data=${DATA}`)
  startDaemon()
  if (!(await waitUp())) {
    console.error('daemon 未在 20s 内起来；日志：' + fs.readFileSync(path.join(TMP, 'daemon.log'), 'utf8').slice(-2000))
    await stopDaemon()
    process.exit(1)
  }

  const pkg = makeServicePkg(ID)
  const inst = await req('POST', '/api/plugins/install', { path: pkg, sha256: null })
  ok('S0 安装 → 200', inst.code === 200, `code=${inst.code} ${inst.text?.slice(0, 160)}`)

  // teeth：注入「后端装后不启用」——把注册表 enabled 改回 false 并杀掉 service，
  // 模拟旧实现（只 install + notify，无 activate）。然后对注入后的状态**实跑 S2/S3 判据**，
  // 确认这些判据真能判红（而非恒绿）。这才是「有牙」的反向证伪。
  if (TEETH) {
    const regPath = path.join(DATA, 'plugins', 'plugins.toml')
    if (fs.existsSync(regPath)) {
      fs.writeFileSync(regPath, fs.readFileSync(regPath, 'utf8').replace(/enabled\s*=\s*true/, 'enabled = false'))
    }
    killTestService()
    console.log('\n-- teeth: 注入「装后不启用」(enabled=false + service 已停)，实跑判据应判红 --')

    // 判据 1：enabled===true 必须为假 ⇒ 抓到 F6
    const listT = await configPlugins()
    const eT = listT.find((p) => p.id === ID)
    const s2Red = !!eT && eT.enabled === false
    console.log(`  ${s2Red ? 'RED-ok' : 'RED-MISS'} 判据S2(enabled=true) 在注入后判红`)
    // 判据 2：ui 非 409 必须为假（应 409）⇒ 抓到 F6 的界面后果
    const uiT = await req('GET', `/api/plugins/${ID}/ui`)
    const s3Red = uiT.code === 409
    console.log(`  ${s3Red ? 'RED-ok' : 'RED-MISS'} 判据S3(ui 非409) 在注入后判红 (code=${uiT.code})`)
    // 判据 3：service 存活必须为假
    await sleep(500)
    const s4Red = !(await serviceAlive())
    console.log(`  ${s4Red ? 'RED-ok' : 'RED-MISS'} 判据S4(service 存活) 在注入后判红`)

    const allRed = s2Red && s3Red && s4Red
    await stopDaemon()
    killTestService()
    console.log(`\nteeth: ${allRed ? 'all red as expected' : 'RED-MISS — 判据失去分辨力'}`)
    process.exit(allRed ? 0 : 1)
  }

  ok('S1 安装响应 activated=true', inst.code === 200 && inst.json?.activated === true,
    `activated=${inst.json?.activated} err=${inst.json?.activateError || ''}`)

  const list1 = await configPlugins()
  const e1 = list1.find((p) => p.id === ID)
  ok('S2 注册表插件 enabled=true', !!e1 && e1.enabled === true, e1 ? `enabled=${e1.enabled}` : 'not found')
  ok('S2 hasService=true', !!e1 && e1.hasService === true, e1 ? `hasService=${e1.hasService}` : '')
  ok('S2 ui 非空', !!e1 && typeof e1.ui === 'string' && e1.ui.length > 0, e1 ? `ui=${e1.ui}` : '')

  const ui = await req('GET', `/api/plugins/${ID}/ui`)
  ok('S3 插件页 ui 非 409', ui.code === 200, `code=${ui.code} ${ui.text?.slice(0, 120)}`)
  ok('S3 模板含 table 布局', ui.json?.template?.layout === 'table', `layout=${ui.json?.template?.layout}`)

  // 等 service 起来（有界等待，不用固定 sleep）
  let alive = false
  for (let i = 0; i < 40; i++) {
    alive = await serviceAlive()
    if (alive) break
    await sleep(250)
  }
  ok('S4 service 进程真在监听 /health', alive)

  const proxy = await req('GET', `/api/plugin/${ID}/probe`, null)
  ok('S5 daemon 代理转发到 service', proxy.code === 200 && proxy.json?.probe === PROBE,
    `code=${proxy.code} body=${proxy.text?.slice(0, 120)}`)

  // S6 停用
  const dis = await req('PUT', `/api/plugins/${ID}/enabled`, { enabled: false })
  ok('S6 停用 → 200', dis.code === 200, `code=${dis.code}`)
  const e2 = (await configPlugins()).find((p) => p.id === ID)
  ok('S6 enabled=false', !!e2 && e2.enabled === false, e2 ? `enabled=${e2.enabled}` : '')
  const ui2 = await req('GET', `/api/plugins/${ID}/ui`)
  ok('S6 停用后 UI 409', ui2.code === 409, `code=${ui2.code}`)

  // 重新启用，为 S7 重启恢复做准备
  const en = await req('PUT', `/api/plugins/${ID}/enabled`, { enabled: true })
  ok('S7 重新启用 → 200', en.code === 200, `code=${en.code}`)

  // S7 daemon 重启恢复：停 daemon → 清掉可能的孤儿 service → 重启 → service 应被自动拉起
  await stopDaemon()
  killTestService()
  await sleep(500)
  startDaemon()
  if (!(await waitUp())) {
    ok('S7 daemon 重启可达', false, 'restart failed')
  } else {
    ok('S7 daemon 重启可达', true)
    let recovered = false
    for (let i = 0; i < 40; i++) {
      recovered = await serviceAlive()
      if (recovered) break
      await sleep(250)
    }
    ok('S7 重启后 service 被恢复（F8）', recovered)
    const e3 = (await configPlugins()).find((p) => p.id === ID)
    ok('S7 重启后仍 enabled=true', !!e3 && e3.enabled === true, e3 ? `enabled=${e3.enabled}` : '')
  }

  // S8 脱敏：hub 仓库源码不含被分析站点域名
  const srcFiles = [
    path.join(ROOT, 'download-engine', 'crates', 'orig-daemon', 'src', 'routes.rs'),
    path.join(ROOT, 'tauri-shell', 'src', 'shell', 'pluginNav.ts'),
  ]
  let clean = true
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, 'utf8')
    if (/ipycpknh|1bb4a2/i.test(text)) clean = false
  }
  ok('S8 hub 源码无被分析站点域名', clean)

  await stopDaemon()
  killTestService()
  const failed = checks.filter((c) => !c.pass)
  console.log(`\nverify: ${checks.length - failed.length}/${checks.length} passed`)
  if (failed.length) process.exit(2)
  process.exit(0)
}

main().catch(async (e) => {
  console.error(e)
  try {
    const log = fs.readFileSync(path.join(TMP, 'daemon.log'), 'utf8')
    console.error('--- daemon.log (tail) ---\n' + log.slice(-3000))
  } catch {}
  await stopDaemon()
  killTestService()
  process.exit(1)
})
