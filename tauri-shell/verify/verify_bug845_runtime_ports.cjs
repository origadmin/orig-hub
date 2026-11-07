'use strict'

/**
 * BUG-845 —— 验收脚本的端口必须来自「启动时登记的真源」，不得硬编码。
 *
 * 契约依据：
 *   orig-daemon/src/state.rs:266  `/api/config.port` + daemon.endpoint 是唯一真源
 *   orig-daemon/src/main.rs::bind_with_fallback   绑不上会顺延，实际端口写端点文件
 *   scripts/dev_services.py --status             输出本次启动登记的 port / tg_port
 *   tauri-shell/src/api/daemon.ts               前端 19786 只是「初值」，随后被真源覆盖
 *
 * 本脚本的 daemon 端口本身也不猜：从 `dev_services.py --status` 的登记值取。
 * 假 daemon 监听系统分配端口（listen(0)），证明解析跟着注册值走而不是跟着常量走。
 *
 * 用法：node tauri-shell/verify/verify_bug845_runtime_ports.cjs
 */

const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const VERIFY = __dirname
const LIB = path.join(VERIFY, '_lib_endpoints.cjs')
const SCRIPTS = [
  'accept_stream_readiness_bug783.cjs',
  'accept_preparing_switch_bug788_789.cjs',
  'accept_multi_switch_no_deadlock_bug795.cjs',
  'accept_ffmpeg_no_orphan_bug799.cjs',
]

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 静态判据：脚本里不许出现规范端口字面量，必须走运行时解析。 */
function staticOk(src) {
  const hasLiteral = /\b1978[67]\b/.test(src)
  const usesResolver = src.includes("require('./_lib_endpoints.cjs')")
  const consumesRegistered = /ep\.(daemon|daemonPort)/.test(src)
  return !hasLiteral && usesResolver && consumesRegistered
}

/** 起一个假 daemon + 假 orig-tg，端口由系统分配，模拟「本次启动登记」。 */
async function startFakeStack(configPortOverride) {
  let daemonPort = 0
  let tgPort = 0
  const tg = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok' }))
  })
  const daemon = http.createServer((req, res) => {
    if (req.url && req.url.startsWith('/api/config')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          port: configPortOverride === undefined ? daemonPort : configPortOverride,
          plugins: [{ id: 'tg', port: tgPort, running: true, enabled: true }],
        }),
      )
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((r) => tg.listen(0, '127.0.0.1', r))
  tgPort = tg.address().port
  await new Promise((r) => daemon.listen(0, '127.0.0.1', r))
  daemonPort = daemon.address().port
  return { daemon, tg, daemonPort, tgPort }
}

function closeStack(stack) {
  stack.daemon.close()
  stack.tg.close()
}

/** 在子进程里跑 resolve()，避免 fatal() 的 process.exit 杀掉验收脚本。 */
function resolveInChild(libPath, env) {
  const code = `
    const lib = require(${JSON.stringify(libPath)});
    lib.resolve().then((ep) => {
      console.log('__RESULT__' + JSON.stringify({
        daemon: ep.daemon, daemonPort: ep.daemonPort,
        tg: ep.tg, tgPort: ep.tgPort, configPort: ep.config.port,
      }));
    }).catch((e) => { console.error('__ERR__' + e.message); process.exit(3); });
  `
  // 清掉父进程可能残留的端点覆盖，保证每条判据只受本用例指定的真源影响。
  const clean = {
    ...process.env,
    DAEMON_URL: '',
    ORIG_DAEMON_API: '',
    ORIG_DAEMON_ENDPOINT_FILE: '',
    TG_URL: '',
    ORIG_TG_API: '',
    ...env,
  }
  // 必须用异步 spawn：假 daemon/tg 服务跑在本进程的 event loop 上，同步
  // spawnSync 会把 loop 堵死 ⇒ 假栈永远不回包 ⇒ 所有判据都以「超时」假绿/假红。
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', code], { env: clean })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    const timer = setTimeout(() => child.kill(), 30000)
    child.on('close', (code) => {
      clearTimeout(timer)
      const line = stdout.split('\n').find((x) => x.startsWith('__RESULT__'))
      resolve({
        status: code,
        stderr,
        value: line ? JSON.parse(line.slice('__RESULT__'.length)) : null,
      })
    })
  })
}

/** 把公共解析库做反向变异，写到临时目录（不碰仓库文件）。 */
function mutantLib(mutator) {
  const src = fs.readFileSync(LIB, 'utf8')
  const mutated = mutator(src)
  if (mutated === src) throw new Error('mutator did not change the source')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bug845-mutant-'))
  const p = path.join(dir, '_lib_endpoints.cjs')
  fs.writeFileSync(p, mutated, 'utf8')
  return p
}

async function main() {
  // ── A. 静态：四条播放域脚本零硬编码 ──────────────────────────────
  for (const s of SCRIPTS) {
    const src = fs.readFileSync(path.join(VERIFY, s), 'utf8')
    check(`A1 ${s} 端口来自运行时真源`, staticOk(src))
  }
  const sample = fs.readFileSync(path.join(VERIFY, SCRIPTS[0]), 'utf8')
  const oldScript = sample.replace(
    "let ENGINE = ''",
    "const ENGINE = 'http://127.0.0.1:19787'",
  )
  check('A2 反向变异：装回硬编码端口必须判红', !staticOk(oldScript))

  // ── B. 动态：系统分配端口的假栈，解析必须跟着登记值走 ─────────────
  const stack = await startFakeStack(undefined)
  const base = `http://127.0.0.1:${stack.daemonPort}`
  const r = await resolveInChild(LIB, { DAEMON_URL: base })
  check('B1 假栈 resolve 成功（不猜规范端口）', r.status === 0 && r.value !== null, r.stderr.slice(0, 160))
  if (r.value) {
    check('B2 daemonPort = config.port（本次登记值）', r.value.daemonPort === stack.daemonPort,
      `${r.value.daemonPort} vs ${stack.daemonPort}`)
    check('B3 tgPort = plugins[tg].port（本次登记值）', r.value.tgPort === stack.tgPort,
      `${r.value.tgPort} vs ${stack.tgPort}`)
    check('B4 解析结果不是任何写死的规范端口',
      ![19786, 19787].includes(r.value.daemonPort) && ![19786, 19787].includes(r.value.tgPort),
      `daemon=${r.value.daemonPort} tg=${r.value.tgPort}`)
  } else {
    check('B2 daemonPort = config.port（本次登记值）', false, 'no result')
    check('B3 tgPort = plugins[tg].port（本次登记值）', false, 'no result')
    check('B4 解析结果不是任何写死的规范端口', false, 'no result')
  }

  // 端点文件优先：daemon 启动时写出的 daemon.endpoint 就是「注册端口」。
  const endpointFile = path.join(os.tmpdir(), `bug845-endpoint-${process.pid}.txt`)
  fs.writeFileSync(endpointFile, `127.0.0.1:${stack.daemonPort}`, 'utf8')
  const rFile = await resolveInChild(LIB, {
    DAEMON_URL: '',
    ORIG_DAEMON_API: '',
    ORIG_DAEMON_ENDPOINT_FILE: endpointFile,
  })
  check('B5 启动时端点文件 daemon.endpoint 生效',
    rFile.status === 0 && rFile.value && rFile.value.daemonPort === stack.daemonPort,
    rFile.value ? String(rFile.value.daemonPort) : rFile.stderr.slice(0, 140))

  // ── C. 反向变异：公共解析库装回旧行为必须被判红 ───────────────────
  const driftPort = stack.daemonPort === 65535 ? 65534 : stack.daemonPort + 1
  const m1 = mutantLib((src) =>
    src
      .replace('let tgPort = null', 'let tgPort = 19787 // MUTANT-BUG845')
      .replace('if (Number.isInteger(config.tg_port) && config.tg_port > 0) {', 'if (false) { // MUTANT-BUG845')
      .replace('} else if (Array.isArray(config.plugins)) {', '} else if (false) { // MUTANT-BUG845'),
  )
  const rM1 = await resolveInChild(m1, { DAEMON_URL: base })
  check('C1 反向变异：tg 端口写死规范值必被判红',
    rM1.status !== 0 || !rM1.value || rM1.value.tgPort !== stack.tgPort,
    rM1.value ? `tgPort=${rM1.value.tgPort} registered=${stack.tgPort}` : rM1.stderr.slice(0, 140))

  const m2 = mutantLib((src) =>
    src.replace(
      'if (loopback && registeredDaemonPort !== null && Number(anchor.port) !== registeredDaemonPort) {',
      'if (false) { // MUTANT-BUG845: no registration self-check',
    ),
  )
  // 让假栈把 config.port 报成与锚点不同的值：有自证必 FATAL，去掉自证会蒙混过关。
  const driftStack = await startFakeStack(driftPort)
  const driftBase = `http://127.0.0.1:${driftStack.daemonPort}`
  const rGood = await resolveInChild(LIB, { DAEMON_URL: driftBase })
  const rM2 = await resolveInChild(m2, { DAEMON_URL: driftBase })
  check('C2 登记端口与锚点不一致必须 FATAL（不是超时假绿）',
    rGood.status !== 0 && rGood.value === null &&
      /does not match the bootstrap anchor port/.test(rGood.stderr),
    `status=${rGood.status} stderr=${rGood.stderr.trim().slice(0, 120)}`)
  check('C3 反向变异：去掉登记自证即失去拦截（证明 C2 有牙）',
    rM2.status === 0 && rM2.value !== null,
    `status=${rM2.status} value=${rM2.value ? rM2.value.daemonPort : 'null'}`)

  closeStack(stack)
  closeStack(driftStack)
  fs.unlinkSync(endpointFile)
  await sleep(50)

  // ── D. 真实栈对账：端口取自本次启动登记，而非常量 ─────────────────
  let status = null
  try {
    status = JSON.parse(
      execFileSync('python', ['scripts/dev_services.py', '--status'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 20000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    )
  } catch {
    status = null
  }
  check('D1 dev 栈登记状态可读', status !== null && status.ready === true, JSON.stringify(status))
  if (status) {
    check('D2 登记端口 port / tg_port 均为有效数字',
      Number.isInteger(status.port) && Number.isInteger(status.tg_port),
      `port=${status.port} tg_port=${status.tg_port}`)
    const cfg = await new Promise((resolve) => {
      http.get(`http://127.0.0.1:${status.port}/api/config`, { timeout: 6000 }, (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => { try { resolve(JSON.parse(b)) } catch { resolve(null) } })
      }).on('error', () => resolve(null)).on('timeout', function () { this.destroy(); resolve(null) })
    })
    const tgPlugin = (cfg && cfg.plugins || []).find((p) => p && p.id === 'tg')
    check('D3 真栈 /api/config.port 与登记一致', cfg && cfg.port === status.port,
      `config.port=${cfg && cfg.port} status.port=${status.port}`)
    check('D4 真栈 plugins[tg].port 与登记一致', tgPlugin && tgPlugin.port === status.tg_port,
      `plugin.port=${tgPlugin && tgPlugin.port} status.tg_port=${status.tg_port}`)
    const series = await new Promise((resolve) => {
      http.get(`http://127.0.0.1:${status.port}/api/media/series/958`, { timeout: 6000 }, (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(b) }) } catch { resolve(null) } })
      }).on('error', () => resolve(null)).on('timeout', function () { this.destroy(); resolve(null) })
    })
    check('D5 登记端口上的媒体域确为 daemon（A0 前置）',
      !!(series && series.status === 200 && (series.json.episodes || []).length > 0),
      `status=${series && series.status} episodes=${series && (series.json.episodes || []).length}`)
    // 四条脚本运行时真正调用的解析器，在真栈上必须解析到同一组登记端口。
    const real = await resolveInChild(LIB, { DAEMON_URL: `http://127.0.0.1:${status.port}` })
    check('D6 真栈 resolve 与登记状态一致（脚本 ENGINE 的来源）',
      real.status === 0 && real.value && real.value.daemonPort === status.port &&
        real.value.tgPort === status.tg_port,
      real.value ? `${real.value.daemonPort}/${real.value.tgPort}` : real.stderr.slice(0, 140))
  } else {
    for (const n of ['D2', 'D3', 'D4', 'D5', 'D6']) check(`${n} 依赖 D1`, false, 'status unavailable')
  }

  console.log(`\nSUMMARY checks=${checks} failed=${failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(2)
})
