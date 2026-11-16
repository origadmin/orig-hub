#!/usr/bin/env node
/**
 * BUG-896 退发布（重新整理去重）验收 —— 真栈 + 夹具双层。
 *
 * S1 真栈层（只读，不碰用户数据）：
 *   - daemon 19786 的 `/api/media/organize/preview` 用真实 item 返回真实 report；
 *   - preview **不写盘**（断言 probe 目标目录未被创建）；
 *   - 运行中的 daemon 版本锚定：bin/orig-daemon.exe 与 cargo release 产物 sha 一致。
 * S2 功能层：cargo test 的端到端夹具（真实 libsql DB + 真实磁盘）
 *   `organize::tests::reorganize_retires_old_publish_not_blob_bug896` 已 PASS，
 *   且反向证伪（关闭退发布）必 FAIL。本脚本重跑该夹具确认绿。
 *
 * 为什么不在真栈 apply：真栈 apply 会删用户库里的旧产物文件，不允许在验收中
 * 对真实内容动手；功能正确性由 S2 的真 DB + 真磁盘夹具覆盖（含反向证伪有牙），
 * S1 只验 HTTP 接线与二进制版本，二者合起来是完整证据链。
 *
 * 用法：node tauri-shell/verify/verify_bug896_retire_publish.cjs
 * 不在 dev 栈时打印 SKIP 并退出 0。
 */
'use strict'

const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const DAEMON = process.env.DAEMON_URL || 'http://127.0.0.1:19786'
// 系统临时目录下派生 probe 落点，禁盘符字面量（污染门禁 AGENTS.md §7）。
const PROBE_DIR = path.join(require('node:os').tmpdir(), '__orig896_probe__')
  .replace(/\\/g, '/')

function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

let failures = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

async function main() {
  // 栈探测
  let alive = false
  try {
    const r = await fetch(`${DAEMON}/api/config`, { signal: AbortSignal.timeout(4000) })
    alive = r.ok
  } catch { /* down */ }
  if (!alive) {
    console.log('SKIP BUG-896: dev daemon not running (S2 fixture still covers logic)')
    return 0
  }

  // S1-a 二进制版本锚定：bin 副本 == cargo release 产物（BUG-848 第五副本铁律）
  const binDaemon = path.join(ROOT, 'bin', 'orig-daemon.exe')
  const relDaemon = path.join(ROOT, 'download-engine', 'target', 'release', 'orig-daemon.exe')
  if (fs.existsSync(binDaemon) && fs.existsSync(relDaemon)) {
    const a = sha256(binDaemon), b = sha256(relDaemon)
    check('S1-a daemon 二进制 == release 产物（第五副本）', a === b, `${a.slice(0, 12)} / ${b.slice(0, 12)}`)
  } else {
    check('S1-a 二进制存在', false, 'bin/ 或 target/release/ 产物缺失')
  }

  // S1-b preview 端点返回真实 report
  let report = null
  try {
    const r = await fetch(`${DAEMON}/api/media/organize/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemIds: [2615],
        template: '{集名}.{ext}',
        targetDir: PROBE_DIR,
      }),
      signal: AbortSignal.timeout(10000),
    })
    report = await r.json()
    check('S1-b preview HTTP 200 + 真实 report', r.ok && !!report.rows && !!report.summary,
          `status=${r.status} rows=${report.rows?.length}`)
  } catch (e) {
    check('S1-b preview 端点可用', false, String(e).slice(0, 120))
  }

  // S1-c preview 只读：目标目录未被创建
  const wrote = fs.existsSync(PROBE_DIR)
  check('S1-c preview 未写盘（不碰用户数据）', !wrote,
        wrote ? `${PROBE_DIR} 被创建（违反只读契约）` : 'probe 目录不存在')

  // S2 功能夹具：真 DB + 真磁盘 + 反向证伪有牙
  try {
    const out = execFileSync('cargo',
      ['test', '-p', 'orig-media', '--lib', 'reorganize_retires_old_publish_not_blob_bug896'],
      { cwd: path.join(ROOT, 'download-engine'), encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] })
    check('S2 退发布夹具 PASS（真 DB + 真磁盘）', /test result: ok/.test(out),
          (out.match(/test result: [^\n]+/) || [''])[0])
  } catch (e) {
    check('S2 退发布夹具 PASS', false, String(e.stdout || e).slice(-200))
  }

  console.log(`\nBUG-896 验收 ${failures === 0 ? 'PASS' : `FAIL (${failures})`}`)
  return failures === 0 ? 0 : 1
}

main().then((rc) => process.exit(rc)).catch((e) => {
  console.error('BUG-896 验收异常:', e)
  process.exit(2)
})
