#!/usr/bin/env node
/**
 * BUG-1217 P0 判据：启动分段计时日志只补可观测性，不改启动路径。
 * 静态核 11 个 daemon stage + 5 个 store stage；--teeth 装回旧实现/破坏前缀必 FAIL + exit 1。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const MAIN = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-daemon/src/main.rs'), 'utf8')
const STORE = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-media/src/store.rs'), 'utf8')

const OLD_DAEMON = [
  'process start',
  'cwd anchored to data root',
  'config loaded',
  'state built; serving /health from here',
]
const NEW_DAEMON = [
  'engine task store opened',
  'daemon media store opened',
  'media handler state built',
  'share listener restored',
  'registry plugins restore queued',
  'transcode scheduler started',
]
const STORE_STAGES = [
  'conn opened',
  'schema migrations done',
  'BUG-304 reconcile done',
  'BUG-1076 index reconcile done',
  'BUG-309 recount done',
]

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

function daemonChecks(src) {
  const has = (n) => src.includes(`stage("${n}"`)
  const lines = src.split('\n')
  const topLevel = (n) => lines.some((l) => l.trim().startsWith(`stage("${n}"`))
  return {
    old: OLD_DAEMON.every(has),
    bound: src.includes('stage(&format!("bound'),
    added: NEW_DAEMON.every(has) && NEW_DAEMON.every(topLevel),
    prefix: src.includes('[daemon][boot] +{:>6}ms'),
    noAwait: !/\bstage\([^)]*\)\.await/.test(src),
    noFfmpeg: !/\bstage\([^)]*ffmpeg/i.test(src),
  }
}

function storeChecks(src) {
  const has = (n) => src.includes(`boot("${n}"`)
  const lines = src.split('\n')
  const topLevel = (n) => lines.some((l) => l.trim().startsWith(`boot("${n}"`))
  return {
    added: STORE_STAGES.every(has) && STORE_STAGES.every(topLevel),
    prefix: src.includes('[store][boot] +{:>6}ms'),
    timer: src.includes('let t_open = std::time::Instant::now()'),
    noAwait: !/\bboot\([^)]*\)\.await/.test(src),
  }
}

function staticGate() {
  const d = daemonChecks(MAIN)
  ok('A1 既有 4 个 daemon stage 名未改名', d.old)
  ok('A1b 动态 bound stage 保留', d.bound)
  ok('A2 六个新增 daemon stage 存在且为顶层语句', d.added)
  ok('A3 daemon 日志前缀固定 [daemon][boot]', d.prefix)
  ok('I1 stage 只打印，不 await / 不改控制流', d.noAwait)
  ok('I2 ffmpeg warm-up 未混入启动 stage 清单', d.noFfmpeg)

  const s = storeChecks(STORE)
  ok('A4 五个 store 内部 stage 存在且为顶层语句', s.added)
  ok('A5 store 日志前缀固定 [store][boot]（与 daemon 基准区分）', s.prefix)
  ok('A6 Store::open 计时基准 t_open 存在', s.timer)
  ok('I1b store boot 只打印，不 await', s.noAwait)
}

function teeth() {
  console.log('\n--- 反向变异：装回旧实现/破坏契约必须 FAIL ---')
  const noDaemon = MAIN.replace('    stage("transcode scheduler started"); // BUG-1217 P0\n', '')
  ok('T1 删 daemon 分段打点被抓', !daemonChecks(noDaemon).added)

  const noStore = STORE.replace('        boot("BUG-309 recount done");\n', '')
  ok('T2 删 store 分段打点被抓', !storeChecks(noStore).added)

  const wrongPrefix = STORE.replace('[store][boot] +{:>6}ms', '[store][timing] +{:>6}ms')
  ok('T3 改 store 日志前缀被抓', !storeChecks(wrongPrefix).prefix)

  const renamed = MAIN.replace('stage("process start")', 'stage("boot start")')
  ok('T4 改既有 stage 名被抓', !daemonChecks(renamed).old)

  const awaited = MAIN.replace(
    'stage("engine task store opened"); // BUG-1217 P0：state built 分段计时',
    'stage("engine task store opened").await; // BUG-1217 P0：state built 分段计时')
  ok('T5 把打印改成同步等待被抓', !daemonChecks(awaited).noAwait)
}

staticGate()
if (process.argv.includes('--teeth')) teeth()
console.log('\nRESULT ' + pass + '/' + (pass + fail) + ' PASS')
process.exit(fail ? 1 : 0)
