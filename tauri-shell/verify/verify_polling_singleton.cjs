#!/usr/bin/env node
'use strict'

/**
 * BUG-973 门禁：**全局只存在一个更新循环**（§D1 轮询三律 + 单一轮询源）。
 *
 * 两种模式：
 *
 *   node verify_polling_singleton.cjs                 # 静态（默认，永远可跑）
 *   node verify_polling_singleton.cjs --runtime --url http://127.0.0.1:5180
 *
 * 静态断言（判据来源 `docs/rules/code-constraints.md` §D1）：
 *   S1 `src/` 下 `setInterval(` 只允许出现在白名单文件；
 *   S2 转码页零 `setInterval`（它的时效性全部来自全局循环）；
 *   S3 转码页只注册一条 lane，且 key = `transcode-jobs`；
 *   S4 转码页不复用 `fetchTranscodeQueue` 做轮询（配置不进更新循环）；
 *   S5 全仓 `addPollLane({ key: '…' })` 的 key 无重复字面量（同一数据两个源 = 缺陷）。
 *   S6 任何 lane 的定义体内都不许调 `getConfig()`（BUG-985：配置变更走事件，不走轮询）；
 *   S7 插件导航（`shell/pluginNav.ts`）不注册 lane，且订阅 `onConfigChanged`。
 *
 * 运行时断言（`--runtime`，连 dev 服务）：
 *   R1 `window.__origPoller.heartbeat === true`（心跳真的在跑，且只有一个）；
 *   R2 `lanes` 的 key 唯一；
 *   R3 每条 lane 的 `periodMs >= 5000`（频率上限）；
 *   R4 空任务流 12s 内 `transcode-jobs.lastRunAt` 不增长（有活才轮 / 终态即停）；
 *   R5 稳态 12s 内 `/api/config` 请求数不增长（BUG-985）。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src')

/**
 * `setInterval` 白名单：这些文件持有的是**非数据轮询**的节拍，登记理由写死在这里
 * （新增一项 = 一次设计评审，不是改一行配置）。
 */
const INTERVAL_ALLOWED = new Map([
  ['src/lib/poller.ts', '全局唯一更新循环的实现体（本条门禁的主语）'],
  ['src/components/media/VideoPlayer.tsx', '播放时钟/进度同步的渲染节拍（不是数据拉取）'],
  ['src/components/media/Deck.tsx', '堆叠封面自动跑马（视觉动画）'],
  ['src/components/TgPanel.tsx', '「在 TG 中定位」瞬态任务的重试节拍（随 locateReq 存活）'],
  ['src/lib/appTrace.ts', '崩溃诊断心跳（写 lastBeat，不发请求）'],
  ['src/lib/decodeHealth.ts', '解码健康采样的元素绑定探测（DOM 时钟同步）'],
])

/**
 * 代码里（非注释）的 `setInterval(` 调用次数。
 *
 * 逐行丢掉注释行再匹配：本仓大量注释在解释「原先 `setInterval(tick, 1000)` 无条件轮询」
 * 这类历史，若连注释一起数，门禁会被自己的文档判红（假阳性 = 门禁失效的另一种形态）。
 */
function intervalCalls(text) {
  let n = 0
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('*') || line.startsWith('//') || line.startsWith('/*')) continue
    const hits = line.match(INTERVAL_CALL)
    if (hits) n += hits.length
  }
  return n
}

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === '__tests__') continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(ent.name)) {
      out.push(p)
    }
  }
  return out
}

/** 调用形态的匹配（注释里的 `setInterval` 字样不算 —— 后面没有左括号）。 */
const INTERVAL_CALL = /\b(?:window\.)?setInterval\s*\(/g
/** 无 `g` 的同一模式：`test()` 不会带 lastIndex 状态（否则同一正则第二处判假）。 */
const INTERVAL_CALL_ONCE = /\b(?:window\.)?setInterval\s*\(/
const LANE_CALL = /addPollLane\s*\(\s*\{/g

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass, detail })
  const mark = pass ? 'PASS' : 'FAIL'
  console.log(`${mark}  ${name}${detail ? ` — ${detail}` : ''}`)
}

function staticChecks() {
  const files = walk(SRC)

  // ── S1 setInterval 只允许白名单 ────────────────────────────────
  const offenders = []
  for (const abs of files) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    const text = fs.readFileSync(abs, 'utf8')
    const n = intervalCalls(text)
    if (n === 0) continue
    if (INTERVAL_ALLOWED.has(rel)) continue
    offenders.push(`${rel}(${n})`)
  }
  check(
    'S1 setInterval 只出现在白名单文件',
    offenders.length === 0,
    offenders.length === 0 ? `whitelist=${INTERVAL_ALLOWED.size}` : `越界: ${offenders.join(', ')}`,
  )

  // ── S2/S3/S4 转码页 ─────────────────────────────────────────
  const tcPath = path.join(SRC, 'domains/plugins/TranscodePanel.tsx')
  const tc = fs.readFileSync(tcPath, 'utf8')
  check('S2 转码页零 setInterval', intervalCalls(tc) === 0)
  const laneCalls = (tc.match(LANE_CALL) || []).length
  check('S3 转码页只注册一条 lane', laneCalls === 1, `calls=${laneCalls}`)
  const laneKey = (tc.match(/key:\s*'([a-z-]+)'/) || [])[1] || ''
  check('S3b lane key = transcode-jobs', laneKey === 'transcode-jobs', `key=${laneKey || '(none)'}`)
  const queueFetches = (tc.match(/fetchTranscodeQueue\s*\(/g) || []).length
  check(
    'S4 queue 配置不参与轮询（fetchTranscodeQueue 仅 1 处调用）',
    queueFetches === 1,
    `calls=${queueFetches}`,
  )

  // ── S5 全仓 lane key 唯一 ────────────────────────────────────
  const keyFiles = new Map()
  for (const abs of files) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    const text = fs.readFileSync(abs, 'utf8')
    // 逐个 addPollLane({…}) 块里取 key（块内最近的一个 key: 'x'）
    let m
    LANE_CALL.lastIndex = 0
    while ((m = LANE_CALL.exec(text)) !== null) {
      const seg = text.slice(m.index, m.index + 400)
      const km = seg.match(/key:\s*'([^']+)'/)
      if (!km) continue
      keyFiles.set(km[1], [...(keyFiles.get(km[1]) || []), rel])
    }
  }
  const dups = [...keyFiles.entries()].filter(([, v]) => v.length > 1)
  check(
    'S5 全仓 lane key 唯一（同一数据只允许一个轮询源）',
    dups.length === 0,
    dups.length === 0
      ? `lanes=${[...keyFiles.keys()].join(',')}`
      : dups.map(([k, v]) => `${k}@${v.join('+')}`).join('; '),
  )

  /*
   * ── S6 配置永不进更新循环（BUG-985）──
   *
   * 「获取 → 缓存 → 读取；没有变更就一直读缓存」要求变更由**事件**告知。
   * 只要有一条 lane 的 tick 调 `getConfig()`，那就等于「用轮询代替通知」：
   * `getConfig()` 的 TTL 是 4s，而 lane 最短 5s ⇒ 每一拍必然穿透缓存发真实请求，
   * 稳态下就是「config 一直在请求」（实测 30s 一拍、永不停）。
   *
   * 判据是**结构**的（lane 定义体内不得出现 `getConfig(`），不看它写在哪个文件 ——
   * 换文件、换组件都逃不掉。
   */
  const cfgInLane = []
  for (const abs of files) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    const text = fs.readFileSync(abs, 'utf8')
    LANE_CALL.lastIndex = 0
    let m
    while ((m = LANE_CALL.exec(text)) !== null) {
      // lane 定义体取 1200 字符窗口（现有最长 lane ≈ 900 字符，留余量）
      const seg = text.slice(m.index, m.index + 1200)
      if (/getConfig\s*\(/.test(seg)) {
        const km = seg.match(/key:\s*'([^']+)'/)
        cfgInLane.push(`${rel}#${km ? km[1] : '?'}`)
      }
    }
  }
  check(
    'S6 没有 lane 在轮询 /api/config（变更必须走 config 事件）',
    cfgInLane.length === 0,
    cfgInLane.length === 0 ? 'no lane touches getConfig()' : `违规: ${cfgInLane.join(', ')}`,
  )

  /*
   * ── S7 插件导航零轮询（BUG-985）──
   *
   * 侧栏插件项是 config 的消费者，它曾经是唯一的 config 轮询来源。现在只允许：
   * 挂载读一次 + `onConfigChanged` 订阅。两者缺一都会退回「读不到变更」或「靠轮询发现」。
   */
  const navPath = path.join(SRC, 'shell/pluginNav.ts')
  const nav = fs.readFileSync(navPath, 'utf8')
  const navLanes = (nav.match(/addPollLane\s*\(/g) || []).length
  const navSub = (nav.match(/onConfigChanged\s*\(/g) || []).length
  check('S7 插件导航不注册轮询 lane', navLanes === 0, `addPollLane=${navLanes}`)
  check('S7b 插件导航订阅 config 事件', navSub >= 1, `onConfigChanged=${navSub}`)
}

async function runtimeChecks(url) {
  const cdp = require('./lib/cdp.cjs')
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-transcode"]')?.click()
    })
    // 等面板挂载 + 首拍对齐
    for (let i = 0; i < 40; i++) {
      const ok = await page.evaluate(
        () => !!document.querySelector('[data-testid="transcode-panel"]'),
      )
      if (ok) break
      await new Promise((r) => setTimeout(r, 500))
    }

    const snap = () =>
      page.evaluate(() => {
        const p = window.__origPoller
        return p
          ? { heartbeat: p.heartbeat, lanes: p.lanes, violations: p.violations }
          : { heartbeat: false, lanes: [], violations: ['__origPoller missing'] }
      })

    const s1 = await snap()
    check('R1 全局心跳在跑', s1.heartbeat === true, `heartbeat=${s1.heartbeat}`)
    check('R1b 无重复 lane 注册', (s1.violations || []).length === 0, JSON.stringify(s1.violations))
    const keys = s1.lanes.map((l) => l.key)
    check('R2 lane key 唯一', new Set(keys).size === keys.length, keys.join(','))
    const fast = s1.lanes.filter((l) => l.periodMs < 5000)
    check(
      'R3 所有 lane 周期 ≥ 5000ms',
      fast.length === 0,
      fast.length === 0 ? s1.lanes.map((l) => `${l.key}:${l.periodMs}`).join(',') : JSON.stringify(fast),
    )

    const before = (s1.lanes.find((l) => l.key === 'transcode-jobs') || {}).lastRunAt || 0
    // BUG-985：`/api/config` 的请求数在观察窗内不得增长（旧实现 30s 一拍，永远在请求）。
    const cfgCount = () =>
      page.evaluate(
        () =>
          performance
            .getEntriesByType('resource')
            .filter((e) => e.name.includes('/api/config')).length,
      )
    const cfgBefore = await cfgCount()
    await new Promise((r) => setTimeout(r, 12000))
    const s2 = await snap()
    const cfgAfter = await cfgCount()
    const after = (s2.lanes.find((l) => l.key === 'transcode-jobs') || {}).lastRunAt || 0
    /*
     * 空任务流下这条 lane 走 30s 兜底（发现外部入队），因此 12s 观察窗内**允许 0 次**，
     * 若恰好命中一次则间隔必须 ≥ 25s —— 断的是「别退回 5s/1.5s 的常驻刷新」，
     * 不是「必须一动不动」。
     */
    check(
      'R4 空任务流下不进入 5s 节奏（≥25s 兜底）',
      after === before || after - before >= 25000,
      `lastRunAt ${before} → ${after}`,
    )

    /*
     * R5（BUG-985）：稳态下 `/api/config` 一次都不该被拉。
     * 12s 观察窗内多出一次就说明有东西在轮询它（旧实现是 plugin-nav 的 30s lane，
     * 窗口拉长到 45s 实测间隔恰为 30607ms）。
     */
    check(
      'R5 稳态 12s 内零 /api/config 请求',
      cfgAfter === cfgBefore,
      `config requests ${cfgBefore} → ${cfgAfter}`,
    )

    await page.screenshot(path.join(ROOT, '..', 'verify_shots', 'bug973_poller.png'))
  } finally {
    await browser.close()
  }
}

;(async () => {
  staticChecks()
  const args = process.argv.slice(2)
  if (args.includes('--runtime')) {
    const i = args.indexOf('--url')
    const url = i >= 0 ? args[i + 1] : 'http://127.0.0.1:5180'
    await runtimeChecks(url)
  }
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  process.exit(failed.length === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verifier crashed:', e && e.message)
  process.exit(2)
})
