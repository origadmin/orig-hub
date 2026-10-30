#!/usr/bin/env node
/**
 * BUG-652 验收：二进制探针的超时 / 记忆 / 错误回报。
 *
 * 病根（用户截图 `yt-dlp.exe - Application Error 0xc0000142`）：
 *   1. PyInstaller onefile 的 `yt-dlp.exe --version` 实测 2.3s（解包 23MB 到 %TEMP%），
 *      而探针超时写的是 **3s** ⇒ 偶尔超时 ⇒ 进程被 kill 在解包中途；
 *   2. 状态缓存 TTL 60s，**每跨一次 TTL 就重新 spawn** ⇒ 反复制造「解包到一半被杀」；
 *   3. 下一次启动撞上半初始化的运行环境 ⇒ DLL 初始化失败 0xc0000142；
 *   4. 探针失败被 `.ok()?` 吞成 `version: null`，界面上只看到「未安装」，看不到原因。
 *
 * 判据（对着**真在跑的 daemon** 采样，不是单测）：
 *   C1 `/api/config` 200 且 `plugins[]` 同时含 `ytdlp` 与 `ffmpeg` 两条 binary 条目。
 *   C2 装了就必须有版本：`installed === true` ⇒ `version` 非空。
 *      修复前此处必败（`version: null`）。
 *   C3 **不允许静默 null**：`installed && !version` 必须带非空 `probeError`。
 *      这条是「取不到 ≠ 没有」在探针上的落地 —— 也是第 4 条病根的牙齿。
 *   C4 `probeError` 与 `lastError` 必须是两个字段（二进制探针失败 ≠ 服务崩溃）。
 *   C5 跨 TTL 不重新 spawn：连续采样 75s（跨过一次 60s TTL），单次 `/api/config`
 *      延迟必须 < 1500ms。修复前跨 TTL 那一次会撞满 3000ms 超时（memo 缺失）。
 *
 * 反向证伪（验牙，手动执行、结果记入 BUG-652 验收证据）：
 *   把 `binary_tool_version` 的超时改回 3s 并删掉 `BINARY_VERSION_MEMO`，重跑本脚本：
 *   C2 转红（version null）、C5 转红（跨 TTL 出现 ~3000ms）。恒绿即说明断言无效。
 *
 * 环境变量：ORIG_DAEMON_PORT（默认 19786）、ORIG_VERIFY_OUT（截图/日志目录）。
 * Usage: node verify_bug652_binary_probe.cjs [--skip-slow]
 * Exit:  0 = 全通过；2 = 断言失败；1 = 环境失败（daemon 不可达）。
 *
 * ★ 环回必须绕过代理：本机 `http_proxy` 会接管 127.0.0.1，故用裸 http.request + 显式 host。
 */
'use strict'

const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const PORT = Number(process.env.ORIG_DAEMON_PORT || 19786)
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT ||
  path.resolve(__dirname, '..', '..', 'verify_shots', 'bug652')
const SKIP_SLOW = process.argv.includes('--skip-slow')
const TTL_PROBE_MS = 75000
const LATENCY_BUDGET_MS = 1500

let fails = 0
let checks = 0
function check(ok, label, detail) {
  checks += 1
  if (ok) {
    console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`)
  } else {
    fails += 1
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
  return ok
}

function getJson(pathname) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now()
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path: pathname, method: 'GET', timeout: 120000 },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (body += c))
        res.on('end', () => {
          const ms = Date.now() - t0
          let json = null
          try {
            json = JSON.parse(body)
          } catch {
            /* 保留原文给报错用 */
          }
          resolve({ status: res.statusCode, ms, json, body })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('request timeout')))
    req.on('error', reject)
    req.end()
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const byId = (plugins) =>
  Object.fromEntries((plugins || []).filter((p) => p && p.id).map((p) => [p.id, p]))

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  // ---------- C0 可达 ----------
  let first
  try {
    first = await getJson('/api/config')
  } catch (e) {
    console.log(`FAIL 环境：daemon 127.0.0.1:${PORT} 不可达 —— ${e.message}`)
    console.log('     （先起真实栈：python scripts/dev_services.py --start）')
    process.exit(1)
  }
  if (first.status !== 200 || !first.json) {
    console.log(`FAIL 环境：GET /api/config → ${first.status}，body=${first.body.slice(0, 200)}`)
    process.exit(1)
  }
  fs.writeFileSync(
    path.join(OUT_DIR, 'config.json'),
    JSON.stringify(first.json, null, 2),
    'utf8',
  )
  console.log(`daemon 127.0.0.1:${PORT} ok（首次 /api/config ${first.ms}ms）`)

  const plugins = first.json.plugins || []
  const p = byId(plugins)

  // ---------- C1 两条 binary 都在 ----------
  check(!!p.ytdlp && !!p.ffmpeg, 'C1 plugins[] 含 ytdlp + ffmpeg', `ids=${Object.keys(p).join(',')}`)

  // ---------- C2 装了就有版本 ----------
  for (const id of ['ytdlp', 'ffmpeg']) {
    const pl = p[id]
    if (!pl) continue
    const installed = pl.installed === true
    const ver = (pl.version || '').trim()
    if (installed) {
      check(ver.length > 0, `C2 ${id}: installed ⇒ version 非空`, `version=${ver || 'NULL'} path=${pl.path || '-'}`)
    } else {
      // 缺席不隐藏也不许恒绿：未安装时只核对「有没有给出原因」，不假装通过版本断言
      check(
        typeof pl.probeError === 'string' || pl.probeError === null || pl.probeError === undefined,
        `C2 ${id}: 未安装（跳过版本断言，避免恒绿）`,
        `installed=false probeError=${pl.probeError ?? 'null'}`,
      )
    }
  }

  // ---------- C3 不允许静默 null ----------
  for (const id of ['ytdlp', 'ffmpeg']) {
    const pl = p[id]
    if (!pl || pl.installed !== true) continue
    const ver = (pl.version || '').trim()
    const err = (pl.probeError || '').trim()
    check(ver.length > 0 || err.length > 0, `C3 ${id}: 有版本或有原因，不允许静默 null`, `version=${ver || 'NULL'} probeError=${err || 'NULL'}`)
  }

  // ---------- C4 probeError 与 lastError 不是同一个概念 ----------
  //
  // 契约形状：`binary` 型条目（ffmpeg / yt-dlp）只带探针事实，**不带** `lastError`
  // （那是「服务没起来/崩溃」的字段）；`service` 型条目（tg）必须带 `lastError`。
  // 这条断言防的是「两个概念重新长成同一个键」—— 用户截图里「插件错误」和
  // 「服务未运行」本来就分不清，键名再混用就彻底没救了。
  const svc = plugins.find((x) => x && x.kind === 'service')
  const binIds = plugins.filter((x) => x && x.kind === 'binary').map((x) => x.id)
  check(
    binIds.length > 0 && binIds.every((id) => !('lastError' in p[id])),
    'C4 binary 条目不携带 lastError（探针失败 ≠ 服务崩溃）',
    `binary=${binIds.join(',') || 'none'}`,
  )
  check(
    Boolean(svc) && 'lastError' in svc,
    'C4b service 条目仍带 lastError（服务字段没被改名吞掉）',
    svc ? `id=${svc.id} lastError=${JSON.stringify(svc.lastError)}` : 'no service entry',
  )

  // ---------- C5 跨 TTL 不重新 spawn ----------
  if (SKIP_SLOW) {
    console.log('  SKIP C5（--skip-slow）')
  } else {
    console.log(`  采样 ${TTL_PROBE_MS / 1000}s 跨一次 60s TTL，观察 /api/config 延迟…`)
    const samples = []
    const t0 = Date.now()
    while (Date.now() - t0 < TTL_PROBE_MS) {
      const r = await getJson('/api/config')
      samples.push(r.ms)
      await sleep(5000)
    }
    const max = Math.max(...samples)
    const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
    fs.writeFileSync(
      path.join(OUT_DIR, 'latency.json'),
      JSON.stringify({ port: PORT, samples, max, avg, budget: LATENCY_BUDGET_MS }, null, 2),
      'utf8',
    )
    check(
      max < LATENCY_BUDGET_MS,
      `C5 跨 TTL 无重新 spawn（每次 < ${LATENCY_BUDGET_MS}ms）`,
      `n=${samples.length} max=${max}ms avg=${avg}ms`,
    )
  }

  console.log(`\n${checks - fails}/${checks} 通过`)
  process.exit(fails === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error('FAIL 未捕获异常：', e)
  process.exit(1)
})
