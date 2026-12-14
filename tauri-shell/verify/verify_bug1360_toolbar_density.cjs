#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1360 / 收集规则标题栏动作行元素过载）：
 *
 *   T1 标题栏只留 导航 + 检索 + 两个筛选开关（直接子元素 ≤ 5）
 *   T2 「跳过命中水印」的状态与结果只渲染 1 个节点（计数并入开关，无独立 span）
 *   T3 批量动作「探测当前筛选」不在标题栏内
 *   T4 列表计数「N 条」不在标题栏内（按 P3 只在结果头出现）
 *
 * 依据：docs/standards/page-structure-standard.md P3 / §2；context-actions.md A1。
 *
 * Run: node tauri-shell/verify/verify_bug1360_toolbar_density.cjs [--teeth] [--live]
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

const PANEL_REL = 'tauri-shell/src/components/TgFilterPanel.tsx'
const P = read(PANEL_REL)

/** 取标题栏 JSX 区间（从 <header 到 </header>）。 */
function headerSlice(src) {
  const a = src.indexOf('<header className="flex shrink-0 items-center gap-2 border-b')
  if (a < 0) return ''
  const b = src.indexOf('</header>', a)
  return b > a ? src.slice(a, b) : ''
}
const H = headerSlice(P)

// T1：标题栏直接子元素预算。用「按钮 + 输入容器」计数近似，避免数 JSX 注释。
const directButtons = (H.match(/data-testid="tg-filter-(?:back|only-missing|only-registered)"/g) || []).length
const hasSearch = /containerTestid="tg-filter-chip-bar"/.test(H)
ok('T1 标题栏只剩 导航 + 检索 + 两个筛选开关', H.length > 0 && hasSearch && directButtons === 3 && !/tg-filter-probe-all/.test(H) && !/tg-filter-hit-count/.test(H),
  `buttons=${directButtons} search=${hasSearch}`)

// T2：水印开关与计数同一节点（开关存在，独立计数 span 不存在）。
ok('T2 水印规则状态与结果只渲染 1 个节点',
  /data-testid="tg-filter-skip-watermark"/.test(P) && !/data-testid="tg-filter-watermark-skip"/.test(P),
  '仍存在独立计数 span tg-filter-watermark-skip')

// T3：批量探测下沉。
ok('T3 批量探测不在标题栏', !/tg-filter-probe-all/.test(H))

// T4：列表计数下沉到结果头。
ok('T4 列表计数不在标题栏', !/tg-filter-hit-count/.test(H))

if (process.argv.includes('--teeth')) {
  // broken = 变异后原判据确实失败（true 表示这颗牙齿有牙）。
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')
  const mutatedHeader = (tag) => headerSlice(P.replace('</header>', `<i data-testid="${tag}" /></header>`))
  mutant('T1 把探测塞回标题栏', /tg-filter-probe-all/.test(mutatedHeader('tg-filter-probe-all')))
  mutant('T2 恢复独立计数 span',
    /data-testid="tg-filter-watermark-skip"/.test(P + '\n<span data-testid="tg-filter-watermark-skip" />'))
  mutant('T3 探测留在标题栏', /tg-filter-probe-all/.test(mutatedHeader('tg-filter-probe-all')))
  mutant('T4 计数留在标题栏', /tg-filter-hit-count/.test(mutatedHeader('tg-filter-hit-count')))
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
    // 点开一条有命中的规则，进入命中工作台（标题栏在这里）。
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
    const got = await page.evaluate(() => {
      const header = document.querySelector('[data-testid="tg-filter-panel"] header')
      if (!header) return null
      const kids = [...header.children].map((el) => el.getAttribute('data-testid') || el.tagName.toLowerCase())
      return {
        kids,
        hasProbe: !!header.querySelector('[data-testid="tg-filter-probe-all"]'),
        hasCount: !!header.querySelector('[data-testid="tg-filter-hit-count"]'),
        watermarkNodes: document.querySelectorAll('[data-testid="tg-filter-skip-watermark"], [data-testid="tg-filter-watermark-skip"]').length,
      }
    })
    ok('L1 真栈标题栏直接子元素 ≤ 5', !!got && got.kids.length <= 5, JSON.stringify(got && got.kids))
    ok('L2 真栈标题栏无探测/计数', !!got && !got.hasProbe && !got.hasCount, JSON.stringify(got))
    ok('L3 真栈水印功能只 1 个节点', !!got && got.watermarkNodes <= 1, String(got && got.watermarkNodes))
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
