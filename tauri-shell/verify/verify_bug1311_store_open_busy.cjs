#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1311）：多进程启动期共开同一媒体库不得因 5s busy_timeout 假死。
 * 真栈证据：daemon.console.log 中 `schema migrations done` 实测 +17s~+23s，
 * 而 Store::open 的 busy_timeout 只有 5000ms ⇒ 第二个打开者（orig-tg）
 * 在迁移写锁上等 5s 即 Err → exit 5 = EXIT_STORE_FAILED，用户看到「来源服务未连接」。
 *
 * B1 busy_timeout 有界覆盖实测迁移窗口（≥60s）
 * B2 WAL 仍开启（读不被写阻塞）
 * B3 WAL/busy 设置失败仍只 warn 不阻断启动（内存库夹具可用）
 * B4 orig-tg 仍对 Store::open 失败硬退出，不静默回落空库
 * B5 daemon 失败诊断仍带本次注入路径 + stderr
 * 牙齿：超时改回 5000 / 去 WAL / 去 exit 5 / 去诊断字段，必红且 exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1
    console.log('PASS ' + name)
  } else {
    fail += 1
    console.log('FAIL ' + name + (detail ? ' — ' + detail : ''))
  }
}

const STORE = 'download-engine/crates/orig-media/src/store.rs'
const STATE = 'download-engine/crates/orig-daemon/src/state.rs'
const TG = 'download-engine/crates/orig-tg/src/main.rs'
const store = read(STORE)
const state = read(STATE)
const tg = read(TG)

const busyMs = () => {
  const m = store.match(/PRAGMA busy_timeout=(\d+)/)
  return m ? Number(m[1]) : null
}
const checks = (s, d, t) => ({
  b1: (busyMsOf(s) ?? 0) >= 60000,
  b2: /PRAGMA journal_mode=WAL/.test(s),
  b3: /WAL pragma failed \(continuing in default journal mode\)/.test(s),
  b4: /Store::open\(&config\.db_path\)/.test(t)
    && /exit\(EXIT_STORE_FAILED\)/.test(t),
  b5: /launch=\[ORIG_TG_DB=\{\}/.test(d) && /stderr=\{\}/.test(d),
})
function busyMsOf(s) {
  const m = s.match(/PRAGMA busy_timeout=(\d+)/)
  return m ? Number(m[1]) : null
}

const c = checks(store, state, tg)
ok('B1 busy_timeout 覆盖 23s 迁移窗口（≥60s）', c.b1, `got=${busyMs()}`)
ok('B2 WAL 仍开启', c.b2)
ok('B3 WAL/busy 失败只 warn 不阻断', c.b3)
ok('B4 orig-tg Store 失败仍硬退出、不回落空库', c.b4)
ok('B5 失败诊断带注入路径与 stderr', c.b5)

if (process.argv.includes('--teeth')) {
  // 每个变异都产生完整的 (store, state, tg) 三元组，避免把变异送错源文件。
  const cases = [
    ['超时改回 5000', () => checks(store.replace('busy_timeout=60000', 'busy_timeout=5000'), state, tg), 'b1'],
    ['去 WAL', () => checks(store.replace('PRAGMA journal_mode=WAL; ', ''), state, tg), 'b2'],
    ['去硬退出', () => checks(store, state, tg.replace('std::process::exit(EXIT_STORE_FAILED);', '')), 'b4'],
    ['去诊断 stderr', () => checks(store, state.split('stderr={}').join('stderr=<omitted>'), tg), 'b5'],
  ]
  for (const [name, run, key] of cases) {
    const next = run()
    ok('牙齿 ' + name, !next[key], '改坏未让判据变红')
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
