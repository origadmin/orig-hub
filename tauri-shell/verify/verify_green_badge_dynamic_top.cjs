#!/usr/bin/env node
'use strict'
/**
 * 判据（收集规则顺序：进入置顶 + 点击不变 + 新绿标浮顶）。
 *
 * 编号沿革：BUG-1286（进入时置顶）→ BUG-1353（绿标动态浮顶）→
 * BUG-1359（用户 2026-12-14 裁定：点击后顺序变更属严重回退）。
 *
 * 最终口径：
 *   G1 进入时绿标置顶；运行中新绿标到达前插到顶（动态，不是进入时冻结）
 *   G2 点击后顺序**完全不变**：点击只写读集影响绿点/已读态，不参与排序
 *   G3 真栈 DOM：绿标规则在活动列表最前，徽标计数来自真 API
 *
 * 完整行为判据见 verify_bug1359_rule_order_stable.cjs（真跑纯函数）。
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
const shownStart = P.indexOf('const shownRules = useMemo')
const shown = shownStart >= 0 ? P.slice(shownStart, shownStart + 2600) : ''

// G1：顺序由纯函数派生，且新绿标前插（unshift）；没有「按 rank 每轮重排」。
const floatsReal = (src = shown, orderSrc = read('tauri-shell/src/domains/tg/ruleOrder.ts')) =>
  /deriveRuleOrder\(/.test(src) && /base\.unshift\(id\)/.test(orderSrc)
// G2：点击不改排序键；排序派生不读读集；排序容器只在 shownRules 写一次。
const stable = (src = shown, panelSrc = P) =>
  !/readFilterIds/.test(src)
  && !/rank\(a\) - rank\(b\)/.test(src)
  && /setReadFilterIds\(\(prev\) => new Set\(prev\)\.add\(f\.id\)\)/.test(panelSrc)
  && (panelSrc.match(/ruleSeqRef\.current\s*=/g) || []).length === 1
// G3：绿点 = 有 newHits 且未读；计数仍来自 newHits。
const badge = (src = P) =>
  /\(f\.newHits \?\? 0\) > 0 && !readFilterIds\.has\(f\.id\)/.test(src)
  && /data-testid="tg-filter-new-badge"/.test(src)
  && /data-count=\{f\.newHits\}/.test(src)

ok('G1 进入置顶 + 新绿标前插（纯函数派生）', floatsReal())
ok('G2 点击后顺序不变（读集不进排序键）', stable())
ok('G3 绿点读 newHits 且已读即隐藏', badge())

if (process.argv.includes('--teeth')) {
  const ORDER = read('tauri-shell/src/domains/tg/ruleOrder.ts')
  const mutant = (label, cond) => ok('牙齿 ' + label, !cond, '改坏未让判据变红')
  mutant('G1 去掉新绿标前插', floatsReal(shown, ORDER.replace(/base\.unshift\(id\)/, 'base.push(id)')))
  mutant('G2 把读集塞回排序派生', stable(shown + ' readFilterIds'))
  mutant('G2 点击写排序容器', stable(shown, P + '\nruleSeqRef.current = null'))
  mutant('G3 徽标读错计数', badge(P.replace('data-count={f.newHits}', 'data-count={f.hits}')))
  mutant('G3 绿点不读未读态', badge(P.replace('(f.newHits ?? 0) > 0 && !readFilterIds.has(f.id)', 'f.newHits && f.newHits > 0')))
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
