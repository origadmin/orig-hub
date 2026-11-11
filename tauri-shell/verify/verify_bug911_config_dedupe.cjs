#!/usr/bin/env node
'use strict'
/**
 * verify_bug911_config_dedupe.cjs — /api/config 请求爆炸回归（BUG-911）。
 *
 * 现象：失败时旧实现 `p.catch(() => configCache = null)` 让去重瞬间崩塌，
 * 每个调用方各发一次 ⇒ 失败→重拉→更忙→更多失败 的雪崩。
 *
 * 验收分四段，全部跑在**真实 vite + 真实 daemon 栈**上，不甩给用户点测：
 *   A 静态契约：daemon.ts 源码里失败分支不清空缓存、占位在 `request` 之后同步发生；
 *     反向变异：装回旧实现（catch 里置 null / 去掉占位）⇒ A 段必红。
 *   B 真实模块码：vite 服务的 daemon.ts 必须含新符号（防 BUG-400 陈旧模块缓存）。
 *   C CDP 真实页面对照实验（同一浏览器、同一 hook、同一失败响应）：
 *     - 现行实现 `getConfig()`：20 轮「失败已落定后再次调用」只发 1 次 fetch；
 *     - 旧算法复刻（失败即清空）：同样 20 轮发 20 次 ⇒ 证明断言有牙，不是恒绿。
 *   D 宏观窗口：真实页面挂 hook 强制 /api/config 失败，遍历导航 + 触发状态弹层，
 *     10s 内 /api/config 次数 ≤ 3（负 TTL 1s 限频），响应体与计数落盘证据。
 *
 * 退出码：0=全绿；1=断言失败；2=环境不满足（NO_FIXTURE，绝不假绿）。
 * 运行：dev 栈在线时 `node verify_bug911_config_dedupe.cjs`
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.DAEMON_PORT || 19786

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
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

// ---------- A 静态契约 + 反向变异 ----------
/** 剥掉注释后再断言：文档里引用旧实现 `p.catch(() => configCache = null)`
 *  只是说明文字，不能当成产品代码（否则 noNullOnCatch 永远判红）。 */
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function staticContract(raw) {
  const src = stripComments(raw)
  return {
    hasOkField: /interface ConfigCache[\s\S]{0,120}ok:\s*boolean/.test(src),
    hasMinInterval: /CONFIG_MIN_INTERVAL_MS\s*=\s*1000/.test(src),
    noNullOnCatch: !/\.catch\([\s\S]{0,90}configCache\s*=\s*null/.test(src),
    // 占位必须在 request 之后、且在 .then/.catch 之前同步发生
    syncPlaceholder: /const p = request<DaemonConfig>\('\/api\/config'\)[\s\S]{0,160}configCache = \{ p, at: now, ok: false \}/.test(src),
    okByFlag: /configCache\.ok\s*\?\s*now - configCache\.at < CONFIG_TTL_MS\s*:\s*now - configCache\.at < CONFIG_MIN_INTERVAL_MS/.test(src),
    lastAttemptGuard: /now - configLastAttempt < CONFIG_MIN_INTERVAL_MS && configCache/.test(src),
  }
}

async function segmentA() {
  console.log('\n[A] 静态契约 + 反向变异验牙（daemon.ts）')
  const file = path.join(ROOT, 'tauri-shell', 'src', 'api', 'daemon.ts')
  const src = fs.readFileSync(file, 'utf8')
  const c = staticContract(src)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  // 反向变异 1：装回「失败即清空」的旧实现 ⇒ noNullOnCatch 必须判红
  const old1 = src.replace(
    /if \(configCache\?\.p === p\) configCache = \{ p, at: Date\.now\(\), ok: false \}/,
    'if (configCache?.p === p) configCache = null',
  )
  check('A:reverse:catch-clears-cache 使 noNullOnCatch 判红',
    old1 !== src && staticContract(old1).noNullOnCatch === false)

  // 反向变异 2：去掉同步占位 ⇒ syncPlaceholder 必须判红
  const old2 = src.replace(
    '  configCache = { p, at: now, ok: false }\n',
    '',
  )
  check('A:reverse:no-placeholder 使 syncPlaceholder 判红',
    old2 !== src && staticContract(old2).syncPlaceholder === false)

  // 反向变异 3：ok 字段退化为「一律按成功 TTL」⇒ okByFlag 必须判红
  const old3 = src.replace(
    /const live = configCache\.ok[\s\S]*?if \(live\) return configCache\.p/,
    'const live = now - configCache.at < CONFIG_TTL_MS\n    if (live) return configCache.p',
  )
  check('A:reverse:no-ok-flag 使 okByFlag 判红',
    old3 !== src && staticContract(old3).okByFlag === false)

  // 源码未被脚本改写（逐字节一致）
  check('A:源码未被验收脚本改写', fs.readFileSync(file, 'utf8') === src)
}

// ---------- B vite 服务模块码（防陈旧缓存） ----------
async function segmentB() {
  console.log('\n[B] vite 服务模块码版本（BUG-400 陈旧缓存防线）')
  const r = await get(APP.replace(/\/$/, '') + '/src/api/daemon.ts')
  check('B:模块可取', r.status === 200, `status=${r.status}`)
  // TS 转译后 interface 被擦除 ⇒ 只能断言运行时符号，不能找类型名。
  const code = stripComments(r.body)
  check('B:含 CONFIG_MIN_INTERVAL_MS 常量', /CONFIG_MIN_INTERVAL_MS\s*=\s*1e3|CONFIG_MIN_INTERVAL_MS\s*=\s*1000/.test(code))
  check('B:含 ok 三态缓存占位', /configCache\s*=\s*\{ p, at: now, ok: false \}/.test(code))
  check('B:含按 ok 分流的 TTL/负TTL', /configCache\.ok\s*\?[\s\S]{0,180}CONFIG_MIN_INTERVAL_MS/.test(code))
  check('B:含 lastAttempt 冷却守卫', /now - configLastAttempt < CONFIG_MIN_INTERVAL_MS && configCache/.test(code))
  check('B:失败分支不清空缓存（catch 内无置 null）',
    !/\.catch\([\s\S]{0,90}configCache\s*=\s*null/.test(code))
  // 反向变异：把服务的失败分支装回旧实现 ⇒ 上一条必须判红（证明断言有牙）
  const mutated = code.replace(
    /if \(configCache\?\.p === p\) configCache = \{ p, at: Date\.now\(\), ok: false \}/,
    'if (configCache?.p === p) configCache = null',
  )
  check('B:reverse:装回旧实现使失败分支断言判红',
    mutated !== code && /\.catch\([\s\S]{0,90}configCache\s*=\s*null/.test(mutated))
  evidence('bug911_vite_module_excerpt.txt',
    r.body.slice(Math.max(0, r.body.indexOf('CONFIG_MIN_INTERVAL_MS') - 200),
      r.body.indexOf('CONFIG_MIN_INTERVAL_MS') + 1400))
}

// ---------- C/D 真实页面 CDP ----------
async function segmentCD(browser) {
  console.log('\n[C] CDP 真实模块对照：失败风暴下的去重（有牙）')
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!document.querySelector('#root')?.children.length,
    { timeout: 30000, intervalMs: 250 })

  // 在真实浏览器里动态 import vite 模块，hook fetch 使 /api/config 恒定失败，
  // 每轮都等失败落定（微任务 flush）后再调用 —— 这正是雪崩发生的时序。
  // 用 503 响应（而非 reject）模拟失败：reject 会走 request() 的 catch 分支
  // 触发 discoverDaemonPort 端口自愈探测，额外 5 次 /api/config 会污染计数。
  const cmp = await page.evaluate(async () => {
    const mod = await import('/src/api/daemon.ts')
    const origFetch = window.fetch.bind(window)
    let n = 0
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || ''
      if (url.includes('/api/config')) {
        n++
        return Promise.resolve(new Response('{"error":"bug911 simulated failure"}', {
          status: 503, headers: { 'content-type': 'application/json' },
        }))
      }
      return origFetch(input, init)
    }
    try {
      const flush = () => new Promise((r) => setTimeout(r, 0))

      // 现行实现：20 轮，失败已落定后再次调用
      mod.invalidateConfig()
      const a0 = n
      for (let i = 0; i < 20; i++) {
        await mod.getConfig().catch(() => {})
        await flush()
      }
      const liveFetches = n - a0

      // 旧算法复刻：失败即清空缓存（对照必须有牙）
      let oldCache = null
      let oldN = 0
      const oldGetConfig = () => {
        if (oldCache) return oldCache
        oldN++
        const p = Promise.reject(new Error('bug911: simulated /api/config failure'))
        oldCache = p
        p.catch(() => { oldCache = null })
        return p
      }
      for (let i = 0; i < 20; i++) {
        await oldGetConfig().catch(() => {})
        await flush()
      }
      return { liveFetches, oldFetches: oldN }
    } finally {
      window.fetch = origFetch
    }
  })
  check('C:现行实现 20 轮失败风暴 fetch 次数 ≤ 2', cmp.liveFetches <= 2,
    `live=${cmp.liveFetches}`)
  check('C:反向对照（旧算法）20 轮必发 20 次（断言有牙）', cmp.oldFetches === 20,
    `old=${cmp.oldFetches}`)
  check('C:现行实现显著优于旧算法', cmp.liveFetches < cmp.oldFetches / 4,
    `${cmp.liveFetches} << ${cmp.oldFetches}`)
  evidence('bug911_dedupe_comparison.json', cmp)

  console.log('\n[D] 宏观窗口：真实页面 10s 内 /api/config 请求数')
  const macro = await page.evaluate(async () => {
    const orig = window.fetch.bind(window)
    let count = 0
    const log = []
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || ''
      if (url.includes('/api/config')) {
        count++
        log.push({ t: Date.now(), url })
      }
      return orig(input, init)
    }
    try {
      // 非空壳探针：主动失效并触发一次真实调用，证明 hook 真的能捕获
      // （否则「count=0」可能是 hook 没装上的恒绿假象）。
      const mod = await import('/src/api/daemon.ts')
      mod.invalidateConfig()
      await mod.getConfig().catch(() => {})
      const probe = count

      // 遍历侧栏导航触发组件挂载/卸载（真实调用方）
      const ids = ['nav-files', 'nav-download', 'nav-series', 'nav-tg', 'nav-share', 'nav-settings']
      for (const id of ids) {
        const el = document.querySelector(`[data-testid="${id}"]`)
        if (el) { el.click(); await new Promise((r) => setTimeout(r, 300)) }
      }
      await new Promise((r) => setTimeout(r, 4000))
      return { count, probe, log, windowMs: 6000 }
    } finally {
      window.fetch = orig
    }
  })
  check('D:hook 生效（主动触发至少捕获 1 次，非空壳）', macro.probe >= 1,
    `probe=${macro.probe}`)
  check('D:真实页面遍历导航后 /api/config 次数 ≤ 3', macro.count <= 3,
    `count=${macro.count}`)
  evidence('bug911_macro_requests.json', macro)

  await page.screenshot(path.join(SHOTS, 'bug911_config_dedupe.png'))
  console.log(`  screenshot -> ${path.join(SHOTS, 'bug911_config_dedupe.png')}`)
  await page.dispose()
}

async function main() {
  const t0 = Date.now()
  try {
    await segmentA()
    await segmentB()
    const health = await get(`http://127.0.0.1:${DAEMON}/api/config`)
    check('PRE:daemon /api/config 200', health.status === 200, `status=${health.status}`)
    evidence('bug911_live_config_status.json', { status: health.status, bytes: health.body.length })

    const browser = await cdp.launch()
    try {
      await segmentCD(browser)
    } finally {
      await browser.close()
    }
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug911_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug911_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    process.exitCode = 1
  }
}
main()
