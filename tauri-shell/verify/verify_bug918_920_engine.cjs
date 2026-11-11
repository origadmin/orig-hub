#!/usr/bin/env node
'use strict'
/**
 * verify_bug918_920_engine.cjs — 引擎侧两条复报的验收（BUG-918 整组补齐 / BUG-920 通道可见）。
 *
 * 为什么要一个「起隔离实例」的脚本：这两条的缺陷都在**引擎**里（分别是入队展开、任务行
 * 字段），前端无论怎么改都测不到；而用户正在跑的 dev 栈不能停（常驻进程归用户）。
 * 所以这里起一个**端口/数据目录全隔离**的 orig-tg 实例（`ORIG_TG_OFFLINE=1`，本地库照常
 * 服务），打真 HTTP、读真 SQLite —— 真二进制 + 真 axum + 真迁移，不是源码静态断言。
 *
 * A 段｜通道三件套（BUG-920 的出口条件）：`/api/tg/diag` 必须给出
 *   `proxy_mode` / `proxy_source` / `proxy_endpoint`，且**代理凭据不得出现**。
 *   原病：用户原话「仍然不明确 TG 下载是否通过代理，下载弹出中没有任何状态标记」。
 *   `proxy` 键保留兼容但值已脱敏 —— 这串会进界面、被截图、被贴到对话里。
 *
 * B 段｜任务行三件套（同一份真源）：`/api/tg/cache/tasks` 与 `/tasks/all` 的**每一行**
 *   都要带 `proxyMode` / `proxySource` / `proxyEndpoint`。只测 helper 不够 ——
 *   原病正是「值在配置里、任务行一个字都没有」。
 *   另起一个**不配代理**的实例，断言 `direct / none / null`（不许留伪造标签）。
 *
 * C 段｜反向变异 = 旧二进制必败：把用户 dev 栈正在用的 `bin/orig-tg.exe`（旧实现）
 *   只读复制出来，用**完全相同的环境变量**起一个实例，断言它的 diag **没有**
 *   `proxy_mode`。若它也过 ⇒ A 段断言无牙（对旧实现恒绿），脚本当场判红。
 *
 * D 段｜入队展开（BUG-918）走 `cargo test`：`enqueue_cache_task_core` 是 HTTP handler
 *   直接调的那个函数，测试里用真 libSQL 建库、真 `media_message` 种子。这条无法用 HTTP
 *   验（入队要 MTProto 授权），所以把 cargo 用例的**退出码与通过数**作为门禁读数，
 *   拒绝「没跑=过」。
 *
 * 退出码：0=全绿；1=断言失败；2=缺前置（release 产物未构建 / 旧二进制缺失）。
 * 运行：`node verify_bug918_920_engine.cjs`
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const ENGINE = path.join(ROOT, 'download-engine')
const NEW_BIN = path.join(ENGINE, 'target', 'release', 'orig-tg.exe')
const OLD_BIN = path.join(ROOT, 'bin', 'orig-tg.exe')
// 凭据刻意带 `user:pass@`：脱敏与否必须能被这条断言分开，否则「脱敏」是空话。
const PROXY_RAWV = 'socks5://alice:s3cr3t@127.0.0.1:7897'
const PROXY_MASKED = 'socks5://127.0.0.1:7897'
const PROXY_SRC = 'download-engine.toml [proxy].url'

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
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 5000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 0, body: 'timeout' })
    })
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 取一个真能绑上的端口：Windows 会吞掉一些区间，写死端口号是给自己埋坑。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close(() => resolve(p))
    })
  })
}

/**
 * 起一个隔离实例。
 *
 * `seed(dbPath)` 的存在是为了 B 段：任务行来自**内存快照**（1s 轮询端点的契约就是
 * 不碰 SQLite），启动时才从库里装载。所以「种子行」必须落在启动之前 ——
 * 先拉起一次建库，停掉，写种子，再拉起。这不是为了迁就脚本，而是产品真实的加载语义。
 */
async function startInstance(opts) {
  const { bin, dir, proxy, proxySource } = opts
  const port = await freePort()
  const env = {
    ...process.env,
    ORIG_TG_OFFLINE: '1',
    ORIG_TG_PORT: String(port),
    ORIG_TG_DB: path.join(dir, 'store.db'),
    ORIG_TG_SESSION: path.join(dir, 'tg.session'),
    ORIG_TG_DOWNLOAD_DIR: path.join(dir, 'dl'),
    // 关掉启动回填：验收只要通道与任务行，不需要它去扫库（隔离验收脚本的既有做法）。
    ORIG_TG_HASH_BACKFILL_DELAY_SECS: '999999',
  }
  delete env.ORIG_TG_PROXY
  delete env.ORIG_TG_PROXY_SOURCE
  if (proxy) env.ORIG_TG_PROXY = proxy
  if (proxySource) env.ORIG_TG_PROXY_SOURCE = proxySource

  const spawnOnce = () => {
    const logPath = path.join(dir, `tg-${port}.log`)
    const fd = fs.openSync(logPath, 'a')
    const proc = spawn(bin, [], { env, cwd: dir, stdio: ['ignore', fd, fd], windowsHide: true })
    proc.on('error', (e) => console.log(`  spawn error: ${e.message}`))
    return { proc, logPath }
  }
  const waitUp = async (label) => {
    for (let i = 0; i < 100; i++) {
      const r = await get(`http://127.0.0.1:${port}/api/tg/diag`)
      if (r.status === 200) return r
      await sleep(200)
    }
    throw new Error(`${label}: 隔离实例 10s 内未就绪（port=${port}）`)
  }
  const stop = async (proc) => {
    if (!proc || proc.exitCode !== null) return
    proc.kill()
    for (let i = 0; i < 50 && proc.exitCode === null; i++) await sleep(100)
  }

  let { proc } = spawnOnce()
  await waitUp('warmup')
  if (opts.seed) {
    await stop(proc)
    opts.seed(path.join(dir, 'store.db'))
    ;({ proc } = spawnOnce())
    await waitUp('seeded')
  }
  return { port, proc, stop: () => stop(proc), dir }
}

/** 仅 B 段用：一条**失败态**任务行（失败态不会被启动恢复重新入队，避免假流量）。 */
function seedFailedGroupTask(dbPath) {
  // node:sqlite 是 Node 22 内置能力，不引第三方依赖（本仓验收脚本零依赖的既有约束）。
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    const now = Math.floor(Date.now() / 1000)
    db.prepare(
      `INSERT INTO cache_task
         (chat_id, group_id, item_key, items, total, done, status, current_id, dir, error,
          created_at, updated_at, priority)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      -1004493170102,
      -1004493170102,
      'g:-1004493170102:14324684376715077',
      '[8520]',
      7,
      1,
      'failed',
      8520,
      'library',
      '1/10 item(s) failed: -1004418016251:9711 download too slow: 39596.6s spent across attempts',
      now,
      now,
      0,
    )
    // BUG-920 的 `attempts` 列必须真的存在（迁移到位），且存量行默认为 0 ——
    // 若这里抛错，说明迁移没跑（列缺失），比断言更早暴露。
    db.prepare(
      'INSERT INTO cache_task_item_wall (task_id, message_id, accum_ms, started_at) VALUES (1, 8520, 0, NULL)',
    ).run()
  } finally {
    db.close()
  }
}

function proxyTrio(body) {
  const d = JSON.parse(body)
  return {
    mode: d.proxy_mode,
    source: d.proxy_source,
    endpoint: d.proxy_endpoint,
    legacy: d.proxy,
    raw: body,
  }
}

async function main() {
  for (const [label, p] of [
    ['release 产物 orig-tg.exe', NEW_BIN],
    ['旧二进制 bin/orig-tg.exe', OLD_BIN],
  ]) {
    if (!fs.existsSync(p)) {
      console.log(`NO_PREREQ: ${label} 不存在（${p}）；先 cargo build --release -p orig-tg`)
      process.exit(2)
    }
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug918920-'))
  const instances = []
  try {
    // ─────────── A 段：通道三件套（真 HTTP / 真二进制） ───────────
    const aDir = path.join(tmp, 'a')
    fs.mkdirSync(aDir, { recursive: true })
    const a = await startInstance({
      bin: NEW_BIN,
      dir: aDir,
      proxy: PROXY_RAWV,
      proxySource: PROXY_SRC,
      seed: seedFailedGroupTask,
    })
    instances.push(a)

    const diagA = await get(`http://127.0.0.1:${a.port}/api/tg/diag`)
    check('A0 /api/tg/diag 可达（真 HTTP）', diagA.status === 200, `status=${diagA.status}`)
    const t = proxyTrio(diagA.body)
    check('A1 proxy_mode 是结论而不是「未配置」', t.mode === 'proxy', JSON.stringify(t.mode))
    check(
      'A2 proxy_source 指出哪份配置胜出',
      t.source === PROXY_SRC,
      JSON.stringify(t.source),
    )
    check(
      'A3 proxy_endpoint 保留 scheme://host:port',
      t.endpoint === PROXY_MASKED,
      JSON.stringify(t.endpoint),
    )
    check(
      'A4 兼容键 proxy 同值且同样脱敏',
      t.legacy === PROXY_MASKED,
      JSON.stringify(t.legacy),
    )
    check(
      'A5 整个响应体不得出现代理凭据',
      !t.raw.includes('alice') && !t.raw.includes('s3cr3t') && !t.raw.includes('@'),
      `body 长度 ${t.raw.length}`,
    )

    // ─────────── B 段：任务行三件套（真 SQLite 种子 + 真快照装载） ───────────
    const single = parse(await get(`http://127.0.0.1:${a.port}/api/tg/cache/tasks`))
    const task = single && single.task
    check('B0 种下的失败任务真的进了快照', !!task, JSON.stringify(single && single.task === null))
    for (const k of ['proxyMode', 'proxySource', 'proxyEndpoint']) {
      check(`B1 /cache/tasks 任务行带 ${k}`, task && k in task, task ? Object.keys(task).join(',') : 'no task')
    }
    check('B2 行内 proxyMode=proxy', task && task.proxyMode === 'proxy', JSON.stringify(task && task.proxyMode))
    check(
      'B3 行内 proxySource 与诊断端点同源',
      task && task.proxySource === PROXY_SRC,
      JSON.stringify(task && task.proxySource),
    )
    check(
      'B4 行内 proxyEndpoint 脱敏',
      task && task.proxyEndpoint === PROXY_MASKED,
      JSON.stringify(task && task.proxyEndpoint),
    )
    const allBody = await get(`http://127.0.0.1:${a.port}/api/tg/cache/tasks/all`)
    check('B5 /tasks/all 可达', allBody.status === 200, `status=${allBody.status}`)
    check(
      'B6 行内不得出现代理凭据（整包扫）',
      !allBody.body.includes('alice') && !allBody.body.includes('s3cr3t') && !allBody.body.includes('@'),
      `body 长度 ${allBody.body.length}`,
    )
    const all = parse(allBody)
    const row0 = all && Array.isArray(all.tasks) ? all.tasks[0] : null
    check('B7 /tasks/all 也有这条任务', !!row0, all ? JSON.stringify(all.counts) : 'no body')
    check(
      'B8 /tasks/all 行同样带三件套',
      row0 && row0.proxyMode === 'proxy' && row0.proxySource === PROXY_SRC && row0.proxyEndpoint === PROXY_MASKED,
      row0 ? JSON.stringify({ m: row0.proxyMode, s: row0.proxySource, e: row0.proxyEndpoint }) : 'no row',
    )
    evidence('bug918_920_proxy_trio_live.json', {
      diag: JSON.parse(diagA.body),
      taskRow: task,
      allRow: row0,
    })

    // 直连实例：三件套必须是 direct/none/null（不留伪造标签）
    const dDir = path.join(tmp, 'direct')
    fs.mkdirSync(dDir, { recursive: true })
    const d = await startInstance({ bin: NEW_BIN, dir: dDir, seed: seedFailedGroupTask })
    instances.push(d)
    const diagD = proxyTrio((await get(`http://127.0.0.1:${d.port}/api/tg/diag`)).body)
    check('B9 未配代理 ⇒ proxy_mode=direct', diagD.mode === 'direct', JSON.stringify(diagD.mode))
    check('B10 未配代理 ⇒ proxy_source=none', diagD.source === 'none', JSON.stringify(diagD.source))
    check('B11 未配代理 ⇒ proxy_endpoint=null', diagD.endpoint === null, JSON.stringify(diagD.endpoint))
    const dTask = parse(await get(`http://127.0.0.1:${d.port}/api/tg/cache/tasks`))
    check(
      'B12 直连任务行同样是 direct/none/null',
      dTask && dTask.task && dTask.task.proxyMode === 'direct' && dTask.task.proxySource === 'none' && dTask.task.proxyEndpoint === null,
      dTask && dTask.task ? JSON.stringify({ m: dTask.task.proxyMode, s: dTask.task.proxySource, e: dTask.task.proxyEndpoint }) : 'no task',
    )

    // ─────────── C 段：反向变异 = 旧二进制必败（证明断言有牙） ───────────
    const oldCopy = path.join(tmp, 'orig-tg-old.exe')
    fs.copyFileSync(OLD_BIN, oldCopy)
    const cDir = path.join(tmp, 'old')
    fs.mkdirSync(cDir, { recursive: true })
    const c = await startInstance({
      bin: oldCopy,
      dir: cDir,
      proxy: PROXY_RAWV,
      proxySource: PROXY_SRC,
    })
    instances.push(c)
    const diagOld = await get(`http://127.0.0.1:${c.port}/api/tg/diag`)
    check('C0 旧二进制照样能起来（对比有效）', diagOld.status === 200, `status=${diagOld.status}`)
    const oOld = JSON.parse(diagOld.body)
    check(
      'C1 旧实现确实没有 proxy_mode（A 段断言非恒绿）',
      !('proxy_mode' in oOld),
      Object.keys(oOld).filter((k) => k.startsWith('proxy')).join(',') || 'none',
    )
    check(
      'C2 旧实现确实没有 proxy_source',
      !('proxy_source' in oOld),
      Object.keys(oOld).filter((k) => k.startsWith('proxy')).join(',') || 'none',
    )
    evidence('bug918_920_old_binary_diag.json', oOld)

    // ─────────── D 段：入队展开与超时归因（cargo 用例退出码 + 通过数） ───────────
    for (const filter of ['bug918', 'bug920']) {
      const out = cargoTest(filter)
      check(
        `D:${filter} cargo 用例真跑且全过`,
        out.ok && out.passed >= 1 && out.failed === 0,
        `passed=${out.passed} failed=${out.failed} exit=${out.exit}`,
      )
    }
  } finally {
    for (const i of instances) {
      try {
        await i.stop()
      } catch (_) {
        /* 兜底：脚本本身不能因清理失败而挂住 */
      }
    }
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch (_) {
      console.log(`  warn: 临时目录未清理（${tmp}）`)
    }
  }

  const failed = rows.filter((r) => !r.ok).length
  console.log(`\n${checks - failed}/${checks} PASS`)
  if (failed) process.exit(1)
}

function parse(res) {
  try {
    return JSON.parse(res.body)
  } catch (_) {
    return null
  }
}

/**
 * 跑一条 cargo 用例并解析读数。
 *
 * 为什么要解析 `test result:` 而不是只看退出码：`--filter` 命中 0 条时 cargo 也退 0，
 * 那是**恒绿**的经典形态（用例名改了、门禁照样绿）。所以必须断言 `passed >= 1`。
 */
function cargoTest(filter) {
  let out = ''
  let exit = 0
  try {
    out = execFileSync('cargo', ['test', '-p', 'orig-media', '--lib', filter, '--', '--test-threads=4'], {
      cwd: ENGINE,
      encoding: 'utf8',
      maxBuffer: 32 << 20,
    })
  } catch (e) {
    exit = e.status === undefined ? 1 : e.status
    out = `${e.stdout || ''}${e.stderr || ''}`
  }
  const m = /test result: (\w+)\. (\d+) passed; (\d+) failed/.exec(out)
  return {
    ok: !!m && m[1] === 'ok',
    passed: m ? Number(m[2]) : 0,
    failed: m ? Number(m[3]) : 1,
    exit,
  }
}

main().catch((e) => {
  console.error(`\n${checks - rows.filter((r) => !r.ok).length}/${checks} PASS — ${e.message}`)
  process.exit(1)
})
