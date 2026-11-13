'use strict'

/**
 * BUG-981 验收：进详情页就后台探测**本剧所有有字节的集**并回填，不在播放时现探。
 *
 * 用户原话（2026-11-13）：「进入详情页面,后台请求数据时自动探测视频回填.这才是正确逻辑吧?」
 *
 * 这条同时钉住三条排除项（上一轮裁定）：
 *   - 不在入库路径探（入库时文件可能还没下完，探的是文件头）；
 *   - 不做全库回填（459 集 × ffprobe 的成本与收益不对等）；
 *   - **不新增状态档**：探测结论只服务「信息展示 / 选路」，不改变任何用户可见状态
 *     （BUG-979 刚删掉「待优化」，不能再以任何名义复活）。
 *
 * 判据：
 *   静态 S1–S3：探测集 = `episodes` 里 `hasMediaBytes` 的集（并上当前集来源）、
 *              并发池 ≤3、失败静默（不进 `onError`）；
 *   运行时 R1–R3：进详情页 12s 内页面确实对**每一集**发了 `/format`；探测完这些
 *                条目的引擎缓存都 `available:true`（真正回填，不是只发请求）；
 *                行状态不受影响（仍 `playable`，没有新增档）。
 *
 * 反向变异：把探测集改回只探当前集（`[cur.itemId]`）⇒ R1 红（请求数 < 集数）。
 *
 * 用法：node verify_bug981_detail_probe_backfill.cjs [--runtime]
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SRC = path.join(__dirname, '..', 'src')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const SHOTS = path.join(__dirname, '..', '..', 'verify_shots', 'bug981')
const RUNTIME = process.argv.includes('--runtime')

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('[静态] 详情页探测 = 本剧有字节的集，并发受限，失败静默')
const src = read(path.join('components', 'media', 'SeriesDetail.tsx'))

const block = (() => {
  const a = src.indexOf('const probeIds = (() => {')
  const b = src.indexOf('}, [formatIdsKey])', a)
  return a < 0 || b < 0 ? '' : src.slice(a, b)
})()
check('S0 找到探测块', block.length > 0, 'probeIds / effect 未找到')

check(
  'S1 探测集来自 episodes 且只取有字节的集',
  /for \(const e of props\.detail\.episodes\) if \(hasMediaBytes\(e\)\) ids\.add\(e\.itemId\)/.test(
    block,
  ),
  block.slice(0, 160),
)

check(
  'S2 并发受限（≤3 个 ffprobe 子进程同时跑）',
  /const CONCURRENCY = ([1-3])\b/.test(block),
  block.match(/CONCURRENCY[^\n]*/)?.[0] || 'no CONCURRENCY',
)

check(
  'S3 失败静默：catch 里不调 onError / 不写用户可见错误',
  /catch \{[\s\S]{0,120}?\}/.test(block) && !/onError/.test(block),
  '探测块里有 onError',
)

async function runtime() {
  console.log('\n[运行时] 真栈：进详情页 → 每一集都被探过 → 缓存有结论')

  const list = await (await fetch(`${DAEMON}/api/media/series?limit=80`)).json()
  const rows = list.series || list.items || []
  let sample = null
  for (const s of rows) {
    if (!s.id || s.episodeCount === 0) continue
    let d
    try {
      d = await (await fetch(`${DAEMON}/api/media/series/${s.id}`)).json()
    } catch {
      continue
    }
    const eps = (d.episodes || []).filter((e) => e.hasBytes)
    if (eps.length >= 2) {
      sample = { id: s.id, title: d.title || s.title, eps }
      break
    }
  }
  if (!sample) {
    check('R0 取到 ≥2 个有字节集的剧', false, 'no sample')
    return
  }
  console.log(`  sample: series=${sample.id} «${sample.title}» eps=${sample.eps.length}`)

  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto(APP)
  await delay(1200)
  // 只统计「这次进详情页之后」发出的请求：先清空已有 performance 条目。
  await page.evaluate(() => performance.clearResourceTimings())
  await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 30000 },
  )
  await delay(300)
  await page.evaluate(() => performance.clearResourceTimings())
  await page.evaluate((id) => {
    document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
  }, sample.id)
  await delay(12000)

  const probed = await page.evaluate(() => {
    const ids = new Set()
    for (const e of performance.getEntriesByType('resource')) {
      const m = /\/api\/media\/items\/(\d+)\/format/.exec(e.name)
      if (m) ids.add(Number(m[1]))
    }
    return [...ids]
  })
  const expected = sample.eps.map((e) => e.itemId)
  const missing = expected.filter((id) => !probed.includes(id))
  console.log(`  probed=${probed.length} expected=${expected.length} missing=${missing.join(',') || '-'}`)
  check(
    'R1 每一集都被探测过（进详情页即探，不等点开）',
    missing.length === 0,
    `missing=${missing.join(',')}`,
  )

  // 回填 = 引擎侧真的写了 format_json（再取一次必须 available 且带编码）
  const bad = []
  for (const id of expected) {
    const r = await (await fetch(`${DAEMON}/api/media/items/${id}/format`)).json()
    if (!r.available || !r.format?.codec) bad.push(`${id}:${r.reason || 'no codec'}`)
  }
  check('R2 探测结论已落库（每个条目都能直接读出编码）', bad.length === 0, bad.join('; '))

  // 不新增状态档：行状态仍然只有 979 之后的五档里的 playable
  const states = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="episode-play-state"]')).map((el) =>
      el.getAttribute('data-state'),
    ),
  )
  const legal = new Set(['playable', 'processing', 'error', 'cancelled', 'missing'])
  check(
    'R3 探测不改变用户可见状态（仍是五档之一）',
    states.length > 0 && states.every((s) => legal.has(s)),
    states.join(','),
  )

  await page.screenshot(path.join(SHOTS, 'detail-after-probe.png'))
  await browser.close?.()
}

;(async () => {
  if (RUNTIME) await runtime()
  else console.log('\n[提示] 加 --runtime 跑真栈断言')
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('脚本异常:', e)
  process.exit(2)
})
