'use strict'
/**
 * verify_bug1191_new_hit_marker.cjs — 筛选结果「距上次访问新增」标识（BUG-1191）。
 *
 * 用户原话（2026-11-26）：「收集->筛选. 默认感觉不应该全选,还有需要标识哪些是新增的
 *   (首次进入框颜色不一样? 或者其他).」
 *
 * 边界：默认全选与 BUG-327「缺字节 = 要下载的 ⇒ 默认全选，用户只做减法」冲突，
 * 本轮只验收不冲突的「跨会话新增标识」；默认勾选取消与否须用户拍板，脚本不改它。
 *
 * 判据：
 *   A. 首次访问（无基线）不把整页误标成新增；建立 localStorage 基线。
 *   B. 从基线里删掉一个单元键再进入 → 该单元带 `data-new-since-visit="1"` 与琥珀描边。
 *   C. 反向证伪：把基线补成当前全集后再进入 → 无新增标记（旧实现/空差集必红不了）。
 *   D. 会话内新增 `data-new-hit` 与跨会话 `data-new-since-visit` 是两套独立属性。
 *
 * 前置：dev 5180 + daemon。脚本备份并恢复被改的 seen 键。
 * 用法：node tauri-shell/verify/verify_bug1191_new_hit_marker.cjs
 * 产物：verify_shots/bug1191-new-hit-marker/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1191-new-hit-marker')
const SEEN_PREFIX = 'orighub.tg.filter.seen.'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail ?? null })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function realClick(page, selector) {
  const deadline = Date.now() + 15000
  let pt = null
  while (Date.now() < deadline) {
    pt = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      const x = Math.round(r.left + r.width / 2)
      const y = Math.round(r.top + r.height / 2)
      const hit = document.elementFromPoint(x, y)
      return { x, y, hitOk: !!hit && (el === hit || el.contains(hit)) }
    }, selector)
    if (pt && pt.hitOk) break
    await sleep(200)
  }
  if (!pt || !pt.hitOk) throw new Error(`realClick: 不可点 ${selector} — ${JSON.stringify(pt)}`)
  const conn = page.conn || page._conn
  for (const type of ['mousePressed', 'mouseReleased']) {
    await conn.send(
      'Input.dispatchMouseEvent',
      { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 },
      { sessionId: page.sessionId },
    )
  }
  await sleep(300)
}

const ROWS = () => {
  const rows = Array.from(document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]'))
  return {
    total: rows.length,
    sinceVisit: rows.filter((r) => r.getAttribute('data-new-since-visit') === '1').length,
    inSession: rows.filter((r) => r.getAttribute('data-new-hit') === '1').length,
    amberRing: rows.filter((r) => r.className.includes('ring-amber-500')).length,
    firstMarkedText: (() => {
      const r = rows.find((x) => x.getAttribute('data-new-since-visit') === '1')
      return r ? r.textContent.trim().slice(0, 60) : null
    })(),
  }
}

async function openFilter(page, label) {
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-row"]'),
    { timeout: 30000 },
  )
  // 规则行标题带命中计数，计数一变文字就不等；统一点第一条（与 TGM-03 探针同口径）。
  await realClick(page, '[data-testid="tg-filter-row"]')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0,
    { timeout: 30000 },
  )
  return page.evaluate(() => {
    const row = document.querySelector('[data-testid="tg-filter-row"]')
    return row ? row.textContent.trim().slice(0, 40) : null
  })
}

const seenKeys = (page) =>
  page.evaluate((prefix) => Object.keys(localStorage).filter((k) => k.startsWith(prefix)), SEEN_PREFIX)

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch({ headless: true })
  let pageRef = null
  let backup = []
  try {
    const page = await browser.newPage()
    pageRef = page
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })

    console.log('\n[A] 首次访问只建基线')
    backup = await page.evaluate((prefix) =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith(prefix))
        .map((k) => [k, localStorage.getItem(k)]),
      SEEN_PREFIX,
    )
    await page.evaluate((prefix) => {
      Object.keys(localStorage).filter((k) => k.startsWith(prefix)).forEach((k) => localStorage.removeItem(k))
    }, SEEN_PREFIX)
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    const label = await openFilter(page)
    check('筛选面板有命中行', (await page.evaluate(ROWS)).total > 0, label || '')
    const first = await page.evaluate(ROWS)
    check('首访不把整页标成新增', first.sinceVisit === 0 && first.amberRing === 0, JSON.stringify(first))
    const keysAfterFirst = await seenKeys(page)
    check('首访写入按规则持久化的已见基线', keysAfterFirst.length === 1, JSON.stringify(keysAfterFirst))
    const seenKey = keysAfterFirst[0]
    const baseline = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), seenKey)
    check('基线非空', baseline.length > 0, `count=${baseline.length}`)

    console.log('\n[B] 基线缺一项 ⇒ 跨会话新增标记')
    const removed = baseline[0]
    await page.evaluate(
      (k, arr) => localStorage.setItem(k, JSON.stringify(arr)),
      seenKey,
      baseline.slice(1),
    )
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    await openFilter(page, label)
    const marked = await page.evaluate(ROWS)
    check('缺基线的单元被标为距上次访问新增', marked.sinceVisit >= 1, JSON.stringify(marked))
    check('新增单元带琥珀描边', marked.amberRing === marked.sinceVisit, JSON.stringify(marked))
    check('跨会话标记不复用会话内属性', marked.inSession === 0, JSON.stringify(marked))
    await page.screenshot(path.join(OUT, 'new-since-visit.png'))

    console.log('\n[C] 反向证伪：基线补齐后标记消失')
    const currentSeen = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), seenKey)
    await page.evaluate(
      (k, arr) => localStorage.setItem(k, JSON.stringify(arr)),
      seenKey,
      currentSeen,
    )
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    await openFilter(page, label)
    const empty = await page.evaluate(ROWS)
    check('基线补齐后无新增标记（检测器有牙）', empty.sinceVisit === 0 && empty.amberRing === 0, JSON.stringify(empty))
    check('被删的键确实回到基线中', currentSeen.includes(removed), String(removed))

    fs.writeFileSync(
      path.join(OUT, 'result.json'),
      JSON.stringify({ at: new Date().toISOString(), checks, results }, null, 2),
    )
    console.log(`\n[verify] PASS — BUG-1191 ${checks}/${checks}`)
  } finally {
    if (pageRef) {
      await pageRef.evaluate((pairs) => {
        for (const [k, v] of pairs) localStorage.setItem(k, v)
      }, backup).catch(() => {})
    }
    await browser.close()
  }
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
