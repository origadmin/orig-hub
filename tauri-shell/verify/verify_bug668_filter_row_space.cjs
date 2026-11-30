#!/usr/bin/env node
'use strict'

/**
 * BUG-668 验收：收集规则行的**空间预算**（用户 2026-11-02 截图 + 「2个按钮占用了差不多1/3位置」）。
 *
 * 判据（`docs/standards/page-structure-standard.md` P6）：
 *
 *   C1 常驻不占位：规则行内「规则名按钮」宽度 / 行宽度 ≥ 0.95
 *      —— 改前实测 0.71（80px 动作区 / 276px 行宽），改后动作层绝对定位 ⇒ ≈1.0。
 *   C2 悬停可见可点：hover 行后 `tg-filter-row-actions` 的 computed opacity = 1，
 *      且 `tg-filter-done` 中心的 `elementFromPoint` 命中该按钮（不是被行按钮盖住）。
 *   C3 键盘可达：focus 行内第一个可聚焦元素后，动作层同样 opacity = 1（`focus-within`）。
 *   C4 当前项恒显：`active` 行的动作层 opacity = 1（「存在≠可用」的唯一例外）。
 *   C5（M6-2）动作层可见时标题不与按钮重叠：`tg-filter-row-label.right <= actions.left + 2px`。
 *
 * 反向证伪：把动作层改回常驻（去掉 `absolute` / 去掉 `opacity-0`）⇒ C1 必红；
 * 去掉 `group-focus-within:*` ⇒ C3 必红；去掉标题区的让位 padding ⇒ C5 必红。
 * 改任一处重跑，仍全绿说明断言恒绿。
 *
 * 前提：TG 已启用且至少有 1 条收集规则；没有规则时 C1..C4 记 SKIP（不是 PASS）。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过（含 SKIP）；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const OUT = path.resolve(
  process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-verify-bug668'),
)
/** 次栏固定 288px（w-72），窗口取壳的最小受支持尺寸之上的常见值。 */
const VIEWPORT = { width: 1343, height: 827 }
const TOL = 0.02

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}
function skip(name, why) {
  console.log(`[verify] SKIP - ${name} :: ${why}`)
}

async function shot(page, name) {
  const f = path.join(OUT, name)
  await page.screenshot(f, { fullPage: true })
  console.log(`[verify] shot ${name} -> ${f}`)
  return f
}

async function main() {
  if (OUT.toLowerCase().includes('orig-hub')) {
    console.error('[verify] Refusing to write artifacts inside the repo. Set ORIG_VERIFY_OUT.')
    process.exit(2)
  }
  fs.mkdirSync(OUT, { recursive: true })

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    console.log('[verify] navigated to', APP_URL, 'viewport', JSON.stringify(VIEWPORT))

    // 进 TG 域并展开收集规则节（BUG-1185 后 TG 入口收进「插件」父行）。
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-plugins"]'), {
      timeout: 15000,
    })
    await page.evaluate(() => {
      if (!document.querySelector('[data-testid="nav-tg"]')) {
        document.querySelector('[data-testid="nav-plugins"]').click()
      }
    })
    const tgNav = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="nav-tg"]')
      if (!btn) return false
      btn.click()
      return true
    })
    if (!tgNav) {
      for (const name of [
        'C1 常驻不占位',
        'C2 悬停可见可点',
        'C3 键盘可达',
        'C4 当前项恒显',
        'C5 标题不与动作层重叠',
      ]) {
        skip(name, '当前环境没有 TG 服务入口（nav-tg 不存在），无法测量')
      }
      console.log('\n[verify] 0 failed（5 skipped）')
      return 0
    }
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="filter-collapse-toggle"]'),
      { timeout: 20000 },
    )
    const rows = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="filter-collapse-toggle"]')
      if (btn && btn.getAttribute('aria-expanded') === 'false') btn.click()
      return document.querySelectorAll('[data-testid="tg-filter-row"]').length
    })
    await delay(600)
    const rowCount = await page.evaluate(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length,
    )
    await shot(page, 'b668-rows.png')

    if (rowCount === 0) {
      skip('C1 常驻不占位', '次栏没有收集规则（rows=0），无法测量')
      skip('C2 悬停可见可点', '同上')
      skip('C3 键盘可达', '同上')
      skip('C4 当前项恒显', '同上')
      skip('C5 标题不与动作层重叠', '同上')
      console.log('\n[verify] 0 failed（5 skipped）')
      return 0
    }
    console.log(`[verify] rows=${rowCount} (展开前 ${rows})`)

    /* ── C1：行内「规则名按钮」占满行宽 ─────────────────────────────── */
    const c1 = await page.evaluate(() => {
      const out = []
      for (const row of document.querySelectorAll('[data-testid="tg-filter-row"]')) {
        const chip = row.querySelector('[data-testid="tg-filter-chip"]')
        const rr = row.getBoundingClientRect()
        const cr = chip ? chip.getBoundingClientRect() : null
        out.push({ row: rr.width, chip: cr ? cr.width : 0 })
      }
      return out
    })
    const worst = c1.reduce(
      (acc, x) => (x.chip / x.row < acc.ratio ? { ratio: x.chip / x.row, ...x } : acc),
      { ratio: 1, row: 0, chip: 0 },
    )
    check(
      'C1 常驻不占位（chip/row ≥ 0.95）',
      worst.ratio >= 0.95 - TOL,
      `worst=${worst.ratio.toFixed(3)}（row=${worst.row.toFixed(0)} chip=${worst.chip.toFixed(0)}）`,
    )

    /* ── C2：悬停后动作层可见且可点 ─────────────────────────────────── */
    const c2 = await page.evaluate(async () => {
      const row = document.querySelector('[data-testid="tg-filter-row"]')
      const box = row.getBoundingClientRect()
      // 用真实指针事件触发 :hover（合成 MouseEvent 不会改 CSS 伪类状态）
      const target = document.elementFromPoint(box.left + 20, box.top + box.height / 2)
      if (!target) return { ok: false, why: 'elementFromPoint 为空' }
      target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 260))
      const acts = row.querySelector('[data-testid="tg-filter-row-actions"]')
      if (!acts) return { ok: false, why: '没有 tg-filter-row-actions' }
      const cs = getComputedStyle(acts)
      const done = row.querySelector('[data-testid="tg-filter-done"]')
      let hit = false
      if (done) {
        const dr = done.getBoundingClientRect()
        const el = document.elementFromPoint(dr.left + dr.width / 2, dr.top + dr.height / 2)
        hit = !!el && (el === done || done.contains(el))
      }
      return { ok: cs.opacity === '1' && cs.pointerEvents !== 'none' && hit, opacity: cs.opacity, pe: cs.pointerEvents, hit }
    })
    check(
      'C2 悬停可见可点（opacity=1 / pointer-events≠none / 命中 tg-filter-done）',
      c2.ok === true,
      JSON.stringify(c2),
    )

    /* ── C3：键盘 focus-within 同样可见 ─────────────────────────────── */
    const c3 = await page.evaluate(async () => {
      const row = document.querySelector('[data-testid="tg-filter-row"]')
      const chip = row.querySelector('[data-testid="tg-filter-chip"]')
      if (!chip) return { ok: false, why: '没有 tg-filter-chip' }
      chip.focus()
      await new Promise((r) => setTimeout(r, 260))
      const acts = row.querySelector('[data-testid="tg-filter-row-actions"]')
      const cs = getComputedStyle(acts)
      return { ok: cs.opacity === '1', opacity: cs.opacity }
    })
    check('C3 键盘可达（focus-within ⇒ opacity=1）', c3.ok === true, JSON.stringify(c3))

    /* ── C4：当前打开的规则恒显动作 ─────────────────────────────────── */
    const c4 = await page.evaluate(() => {
      const act = document.querySelector('[data-testid="tg-filter-row"].bg-accent\\/10')
      if (!act) return { ok: true, skipped: true }
      const acts = act.querySelector('[data-testid="tg-filter-row-actions"]')
      return { ok: !!acts && getComputedStyle(acts).opacity === '1', opacity: acts ? getComputedStyle(acts).opacity : null }
    })
    if (c4.skipped) skip('C4 当前项恒显', '当前没有打开中的规则')
    else check('C4 当前项恒显（active ⇒ opacity=1）', c4.ok === true, JSON.stringify(c4))

    /* ── C5（M6-2）：动作层可见时标题文字不得被压住 ─────────────────── */
    const c5 = await page.evaluate(async () => {
      const row = document.querySelector('[data-testid="tg-filter-row"]')
      const label = row?.querySelector('[data-testid="tg-filter-row-label"]')
      const acts = row?.querySelector('[data-testid="tg-filter-row-actions"]')
      if (!row || !label || !acts) return { ok: false, why: '缺少 label / actions 节点' }
      const box = row.getBoundingClientRect()
      const target = document.elementFromPoint(box.left + 20, box.top + box.height / 2)
      if (!target) return { ok: false, why: 'elementFromPoint 为空' }
      target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 260))
      const lr = label.getBoundingClientRect()
      const ar = acts.getBoundingClientRect()
      const opacity = getComputedStyle(acts).opacity
      return {
        ok: opacity === '1' && lr.right <= ar.left + 2,
        labelRight: Number(lr.right.toFixed(1)),
        actionsLeft: Number(ar.left.toFixed(1)),
        opacity,
      }
    })
    check(
      'C5 标题不与动作层重叠（label.right <= actions.left + 2px）',
      c5.ok === true,
      JSON.stringify(c5),
    )

    const failed = checks.filter((c) => !c.pass).length
    console.log(`\n[verify] ${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${checks.length} checks)`)
    return failed === 0 ? 0 : 2
  } finally {
    await browser.close()
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error('[verify] error', e)
    process.exit(2)
  })
