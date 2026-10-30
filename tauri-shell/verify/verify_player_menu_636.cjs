#!/usr/bin/env node
'use strict'

/**
 * BUG-636 验收：播放页「菜单 ICON 不要，`>` ICON 改成菜单 ICON」。
 *
 * 用户 2026-10-31 第 3 条前半原话：
 *   「播放页面菜单ICON不要, > ICON改成菜单ICON.」
 * 读法（与 BUG-636 档一致）：选集列表头那枚「横线+播放三角」的装饰图标（看起来像菜单）
 * 删掉；右上角那颗 `>`（chevron）换成真正的菜单图标（☰），折叠/展开同一个图标，
 * 状态由 `aria-expanded` + 底色表达。
 *
 * 判据：
 *   C1a `viewer-side-toggle` 内的 svg 必须是 `lucide-menu`；
 *   C1b 同类 svg 里不得再有 `lucide-chevron-left` / `lucide-chevron-right`；
 *   C2  折叠 → 展开走一遍：图标类名**不变**（同一个图标），`aria-expanded` 必须翻转；
 *   C3  选集列表头不含任何 svg（装饰图标已删），标题左缘贴容器内边距；
 *   C4  反向变异：把 svg 的 class 篡改成 `lucide-chevron-left`，C1a/C1b 的判据必须转红
 *       —— 证明这两条不是恒绿（否则「改了图标但断言没跟着抓」会被漏掉）。
 *
 * Usage: APP_PORT(5180) SERIES_ID(968) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 968)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug636-shots')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/** 读侧栏开关上的图标类名与展开态。 */
const READ_TOGGLE = () => {
  const btn = document.querySelector('[data-testid="viewer-side-toggle"]')
  if (!btn) return null
  return {
    expanded: btn.getAttribute('aria-expanded'),
    classes: [...btn.querySelectorAll('svg')].map((s) => s.getAttribute('class') || ''),
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
  const checks = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1343, height: 827, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(700)
    await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      hit?.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1200)
    await page.evaluate(() => document.querySelector('[data-testid="series-play-all"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="media-viewer"]'), {
      timeout: 20000,
    })
    await delay(1500)

    const has = (classes, needle) => classes.some((c) => c.includes(needle))

    /* ── C1：切换按钮的图标 ─────────────────────────────────── */
    const t1 = await page.evaluate(READ_TOGGLE)
    add(
      'C1a 侧栏开关用的是菜单图标（lucide-menu）',
      Boolean(t1) && has(t1.classes, 'lucide-menu'),
      `classes=${JSON.stringify(t1?.classes)}`,
    )
    add(
      'C1b 不再出现 `>` / `<` 折角图标（lucide-chevron-*）',
      Boolean(t1) &&
        !t1.classes.some((c) => /lucide-chevron-(left|right)/.test(c)) &&
        has(t1.classes, 'lucide-menu'),
      `classes=${JSON.stringify(t1?.classes)}`,
    )

    /* ── C2：折叠 → 展开同一图标，状态靠 aria-expanded ─────────── */
    const wasExpanded = t1?.expanded === 'true'
    await page.evaluate(() =>
      document.querySelector('[data-testid="viewer-side-toggle"]')?.click(),
    )
    await delay(400)
    const t2 = await page.evaluate(READ_TOGGLE)
    await page.evaluate(() =>
      document.querySelector('[data-testid="viewer-side-toggle"]')?.click(),
    )
    await delay(400)
    const t3 = await page.evaluate(READ_TOGGLE)
    add(
      'C2 折叠/展开图标不变（同一枚），aria-expanded 随之翻转',
      Boolean(t2 && t3) &&
        JSON.stringify(t2.classes) === JSON.stringify(t3.classes) &&
        JSON.stringify(t1.classes) === JSON.stringify(t2.classes) &&
        t2.expanded === (wasExpanded ? 'false' : 'true') &&
        t3.expanded === t1.expanded,
      `seq=${t1?.expanded}->${t2?.expanded}->${t3?.expanded} sameIcon=${JSON.stringify(t1?.classes) === JSON.stringify(t2.classes)}`,
    )

    /* ── C3：选集列表头不再有装饰图标 ─────────────────────────── */
    await page.evaluate(() =>
      document.querySelector('[data-testid="viewer-tab-list"]')?.click(),
    )
    await delay(600)
    const header = await page.evaluate(() => {
      const h = document.querySelector('[data-testid="episode-list-header"]')
      if (!h) return null
      const title = h.querySelector('span')
      const hr = h.getBoundingClientRect()
      const tr = title ? title.getBoundingClientRect() : null
      return {
        svg: h.querySelectorAll('svg').length,
        titleLeftGap: tr ? Math.round(tr.left - hr.left) : null,
        text: (title?.textContent || '').trim().slice(0, 20),
      }
    })
    add(
      'C3 选集列表头没有装饰图标（svg 数 = 0），标题直接占位',
      Boolean(header) && header.svg === 0 && header.titleLeftGap != null && header.titleLeftGap <= 16,
      `svg=${header?.svg} gap=${header?.titleLeftGap} text="${header?.text}"`,
    )

    /* ── C4：反向证伪（判据有牙） ─────────────────────────────── */
    const mutated = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="viewer-side-toggle"]')
      const svg = btn?.querySelector('svg')
      if (!svg) return null
      const keep = svg.getAttribute('class') || ''
      svg.setAttribute('class', 'lucide lucide-chevron-right h-4 w-4')
      const classes = [...btn.querySelectorAll('svg')].map((s) => s.getAttribute('class') || '')
      svg.setAttribute('class', keep)
      return { classes, keep }
    })
    add(
      'C4 反向变异：写回 chevron 图标时 C1a/C1b 判据必须转红（有牙）',
      Boolean(mutated) &&
        !mutated.classes.some((c) => c.includes('lucide-menu')) &&
        mutated.classes.some((c) => /lucide-chevron-(left|right)/.test(c)),
      `mutated=${JSON.stringify(mutated?.classes)}`,
    )

    await page.screenshot(path.join(OUT_DIR, 'after-636.png'))
  } finally {
    await browser.close?.()
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
