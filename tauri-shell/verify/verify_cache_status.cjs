'use strict'

/**
 * verify_cache_status.cjs — BUG-845「缓存状态单一真源」验收（含反向证伪）。
 *
 * 判据：界面四态 `cached / queued / caching / uncached` 必须由
 * `src/lib/cacheStatus.ts#resolveCacheStatus()` 一处给出，且**后端单字段优先**。
 * 反向变异：把 `if (backend)` 改成恒假（= 装回「前端拿 cacheTasks 现拼」的旧实现），
 * 「有后端 cached 字段但任务在跑」这一例必须立刻失败 —— 断言有牙，不是恒绿。
 *
 * 零依赖浏览器：用 esbuild 把纯 TS 模块转成 CJS 后直接加载。
 */

const fs = require('fs')
const path = require('path')
const esbuild = require('esbuild')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'lib', 'cacheStatus.ts')
const SHOTS = path.join(ROOT, 'verify_shots')
const EVIDENCE = path.join(SHOTS, 'cache_status_selftest.json')

let checks = 0
const results = []

function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail === undefined ? null : detail })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

function load(source) {
  const out = esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18' })
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func
  const fn = new Function('module', 'exports', 'require', out.code)
  fn(mod, mod.exports, require)
  return mod.exports
}

const src = fs.readFileSync(SRC, 'utf8')
const api = load(src)
const task = (status) => ({ status })

// ---- 正例：后端单字段是真源 ----
check('后端 cached 优先，任务 running 也不降级',
  api.resolveCacheStatus({ cacheStatus: 'cached' }, task('running')) === 'cached',
  api.resolveCacheStatus({ cacheStatus: 'cached' }, task('running')))
check('后端 cached + 无任务仍是 cached',
  api.resolveCacheStatus({ cacheStatus: 'cached' }, null) === 'cached')
check('uncached + 排队 → queued（待缓存）',
  api.resolveCacheStatus({ cacheStatus: 'uncached' }, task('queued')) === 'queued')
check('uncached + 在跑 → caching（缓存中）',
  api.resolveCacheStatus({ cacheStatus: 'uncached' }, task('running')) === 'caching')
check('uncached + 失败 → failed',
  api.resolveCacheStatus({ cacheStatus: 'uncached' }, task('failed')) === 'failed')
check('uncached + 无任务 → uncached（未缓存）',
  api.resolveCacheStatus({ cacheStatus: 'uncached' }, null) === 'uncached')
check('后端 caching 不被覆盖',
  api.resolveCacheStatus({ cacheStatus: 'caching' }, task('queued')) === 'caching')
check('四态文案映射唯一（cached → media.cacheStatus.cached）',
  api.cacheStatusWord('cached', (k, _v, fb) => (k === 'media.cacheStatus.cached' ? '可直放' : fb)) === '可直放')

// ---- 迁移期兜底（老引擎不下发字段）----
check('老引擎 + 有字节 → cached',
  api.resolveCacheStatus({ hasBytes: true }, null) === 'cached')
check('老引擎 + 排队 → queued',
  api.resolveCacheStatus({}, task('queued')) === 'queued')
check('老引擎 + 无字节无任务 → uncached',
  api.resolveCacheStatus({}, null) === 'uncached')

// ---- 反向证伪：装回旧实现（忽略后端单字段），断言必须失败 ----
const mutated = src.replace('if (backend) {', 'if (false && backend) {')
check('变异确实改动了源码（否则本段无牙）', mutated !== src)
const old = load(mutated)
const oldVerdict = old.resolveCacheStatus({ cacheStatus: 'cached' }, task('running'))
check('反向变异：后端 cached + 任务在跑 → 旧实现必判错',
  oldVerdict !== 'cached', `旧实现给出 ${oldVerdict}`)

// ---- 恒绿自检：断言计数 = 脚本里 check( 调用点 ----
const callSites = (fs.readFileSync(__filename, 'utf8').match(/^check\(/gm) || []).length
// 本条自身尚未计入 checks ⇒ 调用点数应 = 已执行数 + 1。
check('断言计数与调用点数一致（禁恒绿）', callSites === checks + 1, `calls=${callSites} executed=${checks}`)

fs.mkdirSync(SHOTS, { recursive: true })
fs.writeFileSync(EVIDENCE, JSON.stringify({
  at: new Date().toISOString(),
  src: 'tauri-shell/src/lib/cacheStatus.ts',
  checks,
  passed: results.filter((r) => r.ok).length,
  mutation: { applied: mutated !== src, verdict: oldVerdict },
  results,
}, null, 2))
console.log(`\n[verify] PASS — 缓存状态单字段 ${checks}/${checks}，证据 ${EVIDENCE}`)
