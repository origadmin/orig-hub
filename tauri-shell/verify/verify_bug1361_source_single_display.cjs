#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1361 / 同集来源唯一性）：
 *
 *   S1 对比区已删除（`tg-filter-episode-compare` 不再渲染）
 *   S2 第二数据源已删除（`compareHits` / 独立 onlyRegistered:false 请求不存在）
 *   S3 无手写单位格式化（`Math.round(... / 1024) KB`、`${duration}s`）
 *   S4 卡片区走唯一格式化真源 `fmtSize` / `fmtDuration`
 *   S5 列表计数只有一个渲染点
 *
 *   L1 真栈选中集后无对比区
 *   L2 真栈列表行数 = 计数 data-visible（不再出现「标题 3 / 行 2」）
 *
 * 依据：context-actions.md A2「出现两处就是一处错的，必须删掉一处」；
 *       page-structure-standard.md P3 / P10；格式化唯一真源 lib/tgmedia.ts。
 *
 * Run: node tauri-shell/verify/verify_bug1361_source_single_display.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skipped = (name, detail) => { skip += 1; console.log('SKIP ' + name + (detail ? ' — ' + detail : '')) }

const PANEL_REL = 'tauri-shell/src/components/TgFilterPanel.tsx'
const CARD_REL = 'tauri-shell/src/components/tg/TgMediaCard.tsx'
const P = read(PANEL_REL)
const CARD = read(CARD_REL)

// S1：对比区整块删除（含 testid 与专用 i18n 调用）。
ok('S1 对比区已删除', !/tg-filter-episode-compare/.test(P))

// S2：第二数据源删除。
ok('S2 第二数据源 compareHits 已删除', !/compareHits/.test(P))

// S3：无手写单位格式化。
ok('S3 无手写 KB / 秒格式化',
  !/Math\.round\([^)]*\/\s*1024\)\s*KB/.test(P) && !/\$\{[^}]*\.duration\}s/.test(P))

// S4：卡片区唯一格式化真源。
ok('S4 卡片区走 fmtSize / fmtDuration',
  /fmtSize\(/.test(CARD) && /fmtDuration\(/.test(CARD))

// S5：列表计数只有一个渲染点。
ok('S5 列表计数只有 1 个渲染点',
  (P.match(/data-testid="tg-filter-hit-count"/g) || []).length === 1)

if (process.argv.includes('--teeth')) {
  // broken = 变异后原判据确实失败（true 表示这颗牙齿有牙）。
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')
  mutant('S1 恢复对比区',
    /tg-filter-episode-compare/.test(P + '\n<div data-testid="tg-filter-episode-compare" />'))
  mutant('S2 恢复第二数据源', /compareHits/.test(P + '\nconst compareHits = []'))
  mutant('S3 恢复手写 KB', /Math\.round\([^)]*\/\s*1024\)\s*KB/.test(P + '\nMath.round(m.size / 1024) KB'))
  mutant('S4 卡片区改手写单位', !/fmtSize\(/.test(CARD.replaceAll('fmtSize(', 'rawSize(')))
  mutant('S5 计数出现两处',
    (P + '\n<span data-testid="tg-filter-hit-count" />').match(/data-testid="tg-filter-hit-count"/g).length !== 1)
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const base = process.env.BASE_URL || 'http://127.0.0.1:5180'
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
    await page.evaluate(async () => {
      for (const row of document.querySelectorAll('[data-testid="tg-filter-row"]')) {
        const c = row.querySelector('[data-testid="tg-filter-hits-count"]')
        const n = Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0
        if (n <= 0) continue
        row.querySelector('button')?.click()
        await new Promise((z) => setTimeout(z, 1200))
        if (document.querySelector('[data-testid="tg-filter-panel"]')) return
      }
    })
    await page.waitForFunction(
      () => document.querySelector('[data-testid="tg-filter-panel"]') !== null,
      { timeout: 30000 },
    )
    const picked = await page.evaluate(() => {
      const chip = document.querySelector('[data-testid^="tg-filter-episode-S"]')
      if (!chip) return false
      chip.click()
      return true
    })
    if (!picked) {
      // 数据条件不足（当前规则没有带集号的命中）⇒ 按 BUG-1341 L5c 纪律 SKIP，
      // 但仍做负向断言：没有集槽位时更不该出现对比区。
      const noCompare = await page.evaluate(
        () => !document.querySelector('[data-testid="tg-filter-episode-compare"]'))
      ok('L1 真栈未选集时无对比区', noCompare)
      skipped('L2 真栈集槽位来源单一渲染', '当前规则无 tg-filter-episode-S* 命中')
      return
    }
    await new Promise((r) => setTimeout(r, 600))
    const got = await page.evaluate(() => ({
      compare: !!document.querySelector('[data-testid="tg-filter-episode-compare"]'),
      rows: document.querySelectorAll('[data-testid="tg-filter-row"], [data-testid="tg-filter-hit-row"], [data-testid="tg-hit-row"]').length,
      visible: Number(document.querySelector('[data-testid="tg-filter-hit-count"]')?.getAttribute('data-visible') ?? -1),
    }))
    ok('L1 真栈选中集后无对比区', !got.compare, JSON.stringify(got))
    ok('L2 真栈列表计数与实际可见一致', got.visible >= 0 && got.rows === got.visible,
      JSON.stringify(got))
  } finally {
    await browser.close?.()
  }
}

function finish() {
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  live().then(finish).catch((e) => { ok('L 真栈异常', false, String(e)); finish() })
} else finish()
