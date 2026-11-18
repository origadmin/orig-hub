#!/usr/bin/env node
'use strict'
/**
 * verify_bug1062_config_no_storm.cjs — /api/config 请求风暴回归（BUG-1062）。
 *
 * 现象：WEB 方式网络失败时，request() catch 每次都触发 discoverDaemonPort()，
 * 旧实现用 /api/config 做 5 端口探活 ⇒ 一次失败 = 5 次 config 请求（实测 25 次/60s），
 * 与 BUG-985「稳态零 config，配置只读一次 + 变更走事件」直接冲突。
 *
 * 修复：广撒网探活改 /health；只有 /health 通过的端口才发唯一一次 /api/config
 * （读权威端口 + 排除 BUG-616 僵尸）。config 请求数与网络失败解耦。
 *
 * 验收（静态 + 反向变异牙齿，均零磁盘污染）：
 *   S1 discoverDaemonPort 广撒网用 /health，不再循环打 /api/config；
 *   S2 /api/config 只在 /health 通过分支内出现且仅一次（僵尸判据仍有效）；
 *   S3 request() catch 仍调用 discoverDaemonPort（BUG-616 端口自愈不回退）；
 *   S4 getConfig 缓存契约未破坏（TTL/在途去重仍在，BUG-911 不回退）；
 *   --teeth：把探活改回 /api-config 广撒网 ⇒ S1/S2 必红；删 config 确认 ⇒ S2 必红。
 *
 * 退出码：0=全绿；1=断言失败。
 * 运行：node verify_bug1062_config_no_storm.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const DAEMON_TS = path.resolve(__dirname, '..', 'src', 'api', 'daemon.ts')
let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS  ${name}`) }
  else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function discoverBody(src) {
  const start = src.indexOf('export function discoverDaemonPort()')
  if (start < 0) return ''
  const end = src.indexOf('\n}\n', start)
  return src.slice(start, end < 0 ? src.length : end + 2)
}

/** 去掉 // 行注释后的代码文本，避免注释里的路径污染结构计数。 */
function stripComments(s) {
  return s.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n')
}

function gate() {
  const src = read(DAEMON_TS)
  const body = stripComments(discoverBody(src))

  // S1：广撒网探活用 /health，循环里第一次 fetch 必须是 /health
  ok('S1 端口自愈广撒网用 /health 探活',
    /fetch\(`http:\/\/127\.0\.0\.1:\$\{p\}\/health`/.test(body) &&
    /hb\.status !== 'ok'/.test(body),
    'discoverDaemonPort must gate candidates on /health status=ok')
  // 旧风暴形态：循环体内直接 fetch /api/config 探活（无 /health 前置）——必须不存在
  const healthIdx = body.indexOf('/health')
  const firstConfigIdx = body.indexOf('/api/config')
  ok('S1b 广撒网阶段（首个 /health 之前）不出现 /api/config',
    healthIdx >= 0 && firstConfigIdx > healthIdx,
    `health@${healthIdx} config@${firstConfigIdx}`)

  // S2：/api/config 只在 /health 通过分支内、且函数体内仅一次（僵尸判据保留）
  const configCount = (body.match(/\/api\/config/g) || []).length
  ok('S2 config 确认在每个候选仅一次且保留僵尸判据',
    configCount === 1 && /if \(!r\.ok\) continue/.test(body) && /cfg\.port/.test(body),
    `/api/config occurrences=${configCount}`)

  // S3：request() catch 仍触发端口自愈（BUG-616 不回退）
  ok('S3 网络失败仍触发 discoverDaemonPort（BUG-616 自愈保留）',
    /void discoverDaemonPort\(\)/.test(src),
    'request() catch must still self-heal port')

  // S4：getConfig 缓存/去重契约未破坏（BUG-911 不回退）
  ok('S4 getConfig 在途去重与失败负 TTL 仍在',
    /CONFIG_MIN_INTERVAL_MS/.test(src) && /configCache\?\.p === p/.test(src) &&
    /now - configCache\.at < CONFIG_MIN_INTERVAL_MS/.test(src),
    'config dedupe contract intact')
}

function teeth() {
  const st = fs.statSync(DAEMON_TS)
  const orig = read(DAEMON_TS)
  // T0：把探活改回旧形态（循环直接打 /api/config，无 /health 前置）⇒ S1/S1b 必红
  const healthProbe = /        \/\/ 广撒网只用 \/health[\s\S]*?        if \(hb\.status !== 'ok'\) continue\n/
  const storm = orig.replace(healthProbe, '')
  try {
    fs.writeFileSync(DAEMON_TS, storm, 'utf8')
    const body = stripComments(discoverBody(read(DAEMON_TS)))
    ok('T0 反向变异（去掉 /health 前置）S1 判红',
      !/fetch\(`http:\/\/127\.0\.0\.1:\$\{p\}\/health`/.test(body),
      'S1 still green on mutated source')
  } finally {
    fs.writeFileSync(DAEMON_TS, orig, 'utf8')
    fs.utimesSync(DAEMON_TS, new Date(st.atimeMs), new Date(st.mtimeMs))
  }
  // T1：删掉 config 确认分支 ⇒ S2 必红
  const confirm = /        \/\/ 该端口 \/health 通过[\s\S]*?        return true\n/
  const noConfirm = orig.replace(confirm, '        return true\n')
  try {
    fs.writeFileSync(DAEMON_TS, noConfirm, 'utf8')
    const body = stripComments(discoverBody(read(DAEMON_TS)))
    ok('T1 反向变异（删 config 确认）S2 判红',
      (body.match(/\/api\/config/g) || []).length !== 1,
      'S2 still green on mutated source')
  } finally {
    fs.writeFileSync(DAEMON_TS, orig, 'utf8')
    fs.utimesSync(DAEMON_TS, new Date(st.atimeMs), new Date(st.mtimeMs))
  }
}

console.log('[BUG-1062] config 请求风暴验收')
gate()
if (process.argv.includes('--teeth')) teeth()
console.log(`\n结果：PASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
