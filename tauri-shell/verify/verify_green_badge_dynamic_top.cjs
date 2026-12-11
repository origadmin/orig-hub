#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1353 / 收集规则绿标动态置顶，推翻 BUG-1286 会话快照）：
 *   G1 运行中 newHits 由 0→>0 的规则实时浮到活动列表顶部（不再进入时排一次就冻结）；
 *   G2 点击已读后 newHits 归零，该行仍留在绿标后的第二档，不消失、不跳出可视区；
 *   G3 真栈 DOM：当前有绿标的规则在列表最前，且徽标计数来自真 API。
 *
 * Run: node tauri-shell/verify/verify_green_badge_dynamic_top.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const P = read('tauri-shell/src/components/TgPanel.tsx')

// G1：无快照；排序键直接由 newHits 派生，每次 filters 变化重排。
const dynamic = (src = P) =>
  !/ruleOrderRef/.test(src)
  && /\(f\.newHits \?\? 0\) > 0 && !readFilterIds\.has\(f\.id\)/.test(src)
  && /rank\(a\) - rank\(b\) \|\| a\.id - b\.id/.test(src)
// G2：已读行留在第二档；点击处同步写入 readFilterIds，且 useMemo 依赖它。
const pinned = (src = P) =>
  /readFilterIds\.has\(f\.id\)\) return 1/.test(src)
  && /\[filters, filterQuery, readFilterIds\]/.test(src)
  && /setReadFilterIds\(\(prev\) => new Set\(prev\)\.add\(f\.id\)\)/.test(src)
// G3：徽标仍从 newHits 渲染，读集不误伤绿标计数。
const badge = (src = P) =>
  /f\.newHits && f\.newHits > 0/.test(src)
  && /data-testid="tg-filter-new-badge"/.test(src)
  && /data-count=\{f\.newHits\}/.test(src)

ok('G1 绿标动态置顶、无会话排序快照', dynamic())
ok('G2 已读行钉在绿标后第二档、点击即写入读集', pinned())
ok('G3 绿标计数仍来自 newHits', badge())

if (process.argv.includes('--teeth')) {
  const mutant = (from, to, check, label) => {
    const next = P.replace(from, to)
    ok('牙齿 ' + label, next !== P && !check(next), '改坏未让判据变红')
  }
  mutant('rank(a) - rank(b) || a.id - b.id', 'a.id - b.id', dynamic, 'G1 退回按 id 原序')
  mutant('readFilterIds.has(f.id)) return 1', 'readFilterIds.has(f.id)) return 2', pinned,
    'G2 已读行沉底消失')
  mutant('[filters, filterQuery, readFilterIds]', '[filters, filterQuery]', pinned,
    'G2 useMemo 漏依赖读集')
  mutant('data-count={f.newHits}', 'data-count={f.hits}', badge, 'G3 徽标读错计数')
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const base = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const tg = process.env.TG_BASE || 'http://127.0.0.1:29787'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(base)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const got = await page.evaluate(async (tgBase) => {
      const r = await fetch(tgBase + '/api/tg/monitor/filters')
      if (!r.ok) throw new Error(`filters API ${r.status}`)
      const j = await r.json()
      const greens = (j.items || [])
        .filter((f) => (f.newHits ?? 0) > 0 && !(f.doneAt && f.doneAt > 0))
        .map((f) => f.label)
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
        .map((row) => ({
          label: row.querySelector('[data-testid="tg-filter-row-label"]')?.textContent?.trim(),
          badge: row.querySelector('[data-testid="tg-filter-new-badge"]')?.getAttribute('data-count'),
        }))
      return { greens, rows }
    }, tg)
    // 真栈只读：不改后端已读游标（避免像 BUG-1355 那样用判据污染真实数据）。
    ok('L1 真栈有绿标样本可核', got.greens.length > 0,
      `greens=${JSON.stringify(got.greens)}`)
    const head = got.rows.slice(0, got.greens.length).map((r) => r.label)
    const sorted = got.greens.length > 0
      && got.greens.every((label) => head.includes(label))
      && got.rows.slice(0, got.greens.length).every((r) => Number(r.badge) > 0)
    ok('L2 真栈绿标规则排在活动列表最前', sorted,
      JSON.stringify({ greens: got.greens, head, first: got.rows.slice(0, 4) }))
  } finally {
    await browser.close?.()
  }
}

function finish() {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  live().then(finish).catch((e) => { ok('L 真栈异常', false, String(e)); finish() })
} else finish()
