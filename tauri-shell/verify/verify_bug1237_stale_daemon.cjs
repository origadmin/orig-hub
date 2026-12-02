'use strict'
/**
 * BUG-1237 验收：启动期发现 stale daemon（exe 比进程新）必须同端口换掉旧实例，
 * 不得复用后等 15 分钟失联再弹「下载引擎曾意外中断，已自动恢复」。
 *
 * 判据：
 *  A 静态契约门（Rust 源码）：
 *    A1 纯函数 should_replace_stale(owner_known, stale)：stale=true 且 owner 确知 ⇒ 替换
 *    A2 ensure_daemon 在 match owner 之前调用 daemon_report 拿 stale，并纳入复用否决
 *    A3 stale 受控替换后暂停 watchdog（避免 kill→spawn 窗口误判）
 *    A4 watchdog emit 只在 ensure_daemon 返回 started:true 时发（真恢复才提示）
 *  B 单测：cargo test -p orig-hub（stale 判定纯函数，含反向证伪）
 *  C 反向变异：装回旧实现（stale 不否决复用 / emit 无 started 门控）必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1237_stale_daemon.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const F = 'tauri-shell/src-tauri/src/lib.rs'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const read = () => fs.readFileSync(path.join(ROOT, F), 'utf8')
function segment(src, a, b) {
  const i = src.indexOf(a), j = i >= 0 ? src.indexOf(b, i) : -1
  return i >= 0 && j > i ? src.slice(i, j) : ''
}

function inspect() {
  const s = read()
  const ensure = segment(s, 'fn ensure_daemon(', '/// 前端探针：')
  const watch = segment(s, 'const WATCHDOG_POLL', '/// 前端探针：')
  const reportCall = ensure.indexOf('let report = daemon_report(')
  const ownerMatch = ensure.indexOf('match owner {')
  const emitAt = watch.indexOf('app.emit("daemon-watchdog-recovered"')
  const replaceBranch = segment(ensure, 'if should_replace_stale(owner, stale) {', 'let mut v = daemon_report')
  return {
    // A1 纯函数：三态 owner + stale 的唯一判据（owner=None 仍复用；stale 且 owner 确知 ⇒ 替换）
    pureFn:
      /fn should_replace_stale\(/.test(s) &&
      /should_replace_stale\(Some\(true\), Some\(true\)\)/.test(s) &&
      /should_replace_stale\(Some\(false\), Some\(true\)\)/.test(s) &&
      /!should_replace_stale\(None, Some\(true\)\)/.test(s) &&
      /!should_replace_stale\(Some\(true\), None\)/.test(s),
    // A2 daemon_report 在 match owner 之前取、且 stale 进入复用否决
    staleGate:
      /let report = daemon_report\(&app, port, alive,/.test(ensure) &&
      reportCall > 0 && ownerMatch > 0 && reportCall < ownerMatch &&
      /let stale = report\.get\("stale"\)\.and_then\(\|v\| v\.as_bool\(\)\)/.test(ensure) &&
      /should_replace_stale\(owner, stale\)/.test(ensure),
    // A3 stale 受控替换分支内设置 watchdog 暂停（不是仅在别处有常量就算）
    watchdogPause:
      /watchdog_pause_until/.test(replaceBranch) &&
      /WATCHDOG_PAUSE_AFTER_EXPLICIT/.test(replaceBranch),
    // A4 emit 只在真 started:true 时发
    emitGated:
      emitAt > 0 &&
      /v\.get\("started"\)\.and_then\(\|x\| x\.as_bool\(\)\) == Some\(true\)/.test(
        watch.slice(Math.max(0, emitAt - 300), emitAt)),
  }
}

function staticGate() {
  const g = inspect()
  ok('A1 should_replace_stale 纯函数含反向证伪', g.pureFn)
  ok('A2 stale 在复用决策前取值并否决复用', g.staleGate)
  ok('A3 stale 受控替换暂停 watchdog', g.watchdogPause)
  ok('A4 watchdog emit 仅真恢复时发', g.emitGated)
  return g
}

function cargoTest() {
  if (STATIC_ONLY) return
  try {
    const out = execFileSync('cargo', ['test', '-p', 'orig-hub', 'stale', '--', '--nocapture'], {
      cwd: path.join(ROOT, 'tauri-shell', 'src-tauri'), encoding: 'utf8', timeout: 180000,
    })
    ok('B1 cargo test stale 判据通过', /test result: ok/.test(out), out.slice(-300))
  } catch (e) {
    ok('B1 cargo test stale 判据通过', false, String(e.stdout || e.message).slice(-400))
  }
}

function teeth() {
  console.log('=== C 反向变异（装回旧实现必须判红）===')
  const mutants = [
    {
      name: 'C1 去掉 stale 提取（旧实现拿不到 stale）',
      file: F,
      from: '    let stale = report.get("stale").and_then(|v| v.as_bool());',
      to: '    let stale: Option<bool> = None;',
      mustRed: ['A2'],
    },
    {
      name: 'C2 emit 无 started 门控（旧实现）',
      file: F,
      from: '                    if v.get("started").and_then(|x| x.as_bool()) == Some(true) {',
      to: '                    if true {',
      mustRed: ['A4'],
    },
  ]
  for (const m of mutants) {
    const src = fs.readFileSync(path.join(ROOT, m.file), 'utf8')
    const crlf = src.includes('\r\n')
    const norm = crlf ? src.replace(/\r\n/g, '\n') : src
    if (!norm.includes(m.from)) { ok(m.name + ' 变异锚点存在', false, 'anchor missing'); continue }
    const mut0 = norm.replace(m.from, m.to)
    fs.writeFileSync(path.join(ROOT, m.file), crlf ? mut0.replace(/\n/g, '\r\n') : mut0)
    let red = []
    try {
      const g = inspect()
      if (!g.staleGate) red.push('A2')
      if (!g.emitGated) red.push('A4')
    } finally {
      fs.writeFileSync(path.join(ROOT, m.file), src)
    }
    ok(m.name + ' 判红', m.mustRed.every((x) => red.includes(x)), 'red=' + JSON.stringify(red))
  }
}

;(async () => {
  console.log('=== A 静态契约门 ===')
  staticGate()
  if (TEETH) teeth()
  cargoTest()
  console.log(`总计: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
