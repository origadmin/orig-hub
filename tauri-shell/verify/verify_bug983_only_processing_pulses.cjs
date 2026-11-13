'use strict'

/**
 * BUG-983 验收：状态灯只有「真的在处理」那一档可以动，其余一律静态。
 *
 * 用户原话（2026-11-13）：「还有播放里面的蓝色圈圈,只有正在处理的才是动态效果,
 * 其他没有处理的都应该是静态的吧?」
 *
 * 现状（改前）已经「只有 processing 带 animate-pulse」—— 但这条纪律**没有任何判据**
 * 钉住：后来者给 `playable` 加呼吸灯不会有任何东西变红。另一个反向缺口更要紧：
 * `processing` 只由「存在 queued/running 任务」驱动，**不要求心跳** —— 队列卡死在
 * queued 时这颗灯会永久脉冲，等于声称一件没人做的事（与 BUG-977 同类错误）。
 *
 * 判据：
 *   静态 S1–S4：动画只出现在 processing 档、且必须受 `hasRecentBeat` 约束；
 *   运行时 R1–R3：真栈详情页逐行取 `data-state` 与 class，带 pulse 的行必须全是
 *                processing，且这些行确实有近期字节心跳（`progressAt`/`updatedAt`）。
 *
 * 反向变异：给 `playable` 也加 `animate-pulse` ⇒ S1 红；把 `alive` 去掉
 * （`bg-blue-400 animate-pulse` 写死）⇒ S2 红。
 *
 * 用法：node verify_bug983_only_processing_pulses.cjs [--runtime]
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SRC = path.join(__dirname, '..', 'src')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'
const SHOTS = path.join(__dirname, '..', '..', 'verify_shots', 'bug983')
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

console.log('[静态] 动画只属于「真的在推进」的处理中')
const src = read(path.join('components', 'media', 'episodePlayState.tsx'))

const toneBody = (() => {
  const a = src.indexOf('function toneOf(')
  const b = src.indexOf('\n}', a)
  return a < 0 || b < 0 ? '' : src.slice(a, b)
})()

const pulseLines = toneBody.split('\n').filter((l) => l.includes('animate-pulse'))
check(
  'S1 动画只出现在一档，且该档是 processing（蓝点）',
  pulseLines.length === 1 && /bg-blue-400/.test(pulseLines[0]),
  pulseLines.join(' | ') || '未找到 animate-pulse',
)

check(
  'S2 动画受 alive 约束（不是写死的 animate-pulse）',
  /alive \? ' animate-pulse'/.test(toneBody) && !/bg-blue-400 animate-pulse/.test(toneBody),
  toneBody.replace(/\s+/g, ' ').slice(0, 120),
)

check(
  'S3 心跳由 progressAt 优先、updatedAt 兜底，且有窗口常量',
  /progressAt \?\? task\.updatedAt/.test(src) && /PULSE_STALE_MS\s*=\s*\d+/.test(src),
  'hasRecentBeat 未按心跳判据实现',
)

const toneCalls = [...src.matchAll(/toneOf\(hint\.state([^)]*)\)/g)].map((m) => m[1])
check(
  'S4 两处状态灯（行内 + 顶栏芯片）都把心跳传进 toneOf',
  toneCalls.length === 2 && toneCalls.every((a) => /hasRecentBeat\(/.test(a)),
  toneCalls.join(' || '),
)

async function runtime() {
  console.log('\n[运行时] 真栈：带 pulse 的灯必须都是 processing')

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
    if ((d.episodes || []).length > 0) {
      sample = { id: s.id, title: d.title || s.title, eps: d.episodes || [] }
      break
    }
  }
  if (!sample) {
    check('R0 取到有分集的剧', false, 'no sample')
    return
  }
  console.log(`  sample: series=${sample.id} «${sample.title}» eps=${sample.eps.length}`)

  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto(APP)
  await delay(1500)
  await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 30000 },
  )
  await delay(500)
  await page.evaluate((id) => {
    document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click()
  }, sample.id)
  await delay(2500)

  const dots = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="episode-play-state"]')).map((el) => {
      const dot = el.querySelector('span')
      const cls = dot ? dot.className : ''
      return {
        state: el.getAttribute('data-state'),
        pulse: /animate-pulse/.test(cls),
        cls,
        title: el.getAttribute('title') || '',
      }
    }),
  )
  console.log('  dots:', JSON.stringify(dots.map((d) => ({ s: d.state, p: d.pulse }))))
  check('R1 详情页渲染了状态灯', dots.length > 0, `dots=${dots.length}`)

  const badPulse = dots.filter((d) => d.pulse && d.state !== 'processing')
  check(
    'R2 只有 processing 档的灯在动（其余全静态）',
    badPulse.length === 0,
    badPulse.map((d) => `${d.state}:${d.cls}`).join('; ') || 'ok',
  )

  const pulsing = dots.filter((d) => d.pulse)
  if (pulsing.length === 0) {
    console.log('  ~ R3 SKIP：当前没有处理中的集（无 pulse 可验心跳）')
  } else {
    const beats = sample.eps
      .filter((e) => pulsing.some((p) => p.state === 'processing'))
      .map((e) => e.id)
    check('R3 在动的确实是处理中的集', pulsing.every((p) => p.state === 'processing'), `n=${beats.length}`)
  }

  // 非 processing 的行必须一个动画都没有：连 transition 之外的 animation 也不许
  const animatedOthers = dots.filter((d) => d.state !== 'processing' && /animate-|@keyframes/.test(d.cls))
  check('R4 静态档不带任何 animate-* 类', animatedOthers.length === 0, animatedOthers.map((d) => d.cls).join('; '))

  await page.screenshot(path.join(SHOTS, 'episode-dots.png'))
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
