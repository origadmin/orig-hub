#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1360 / 收集规则标题栏动作行元素过载）：
 *
 *   T1 标题栏只留 导航 + 检索 + 两个筛选开关（直接子元素 ≤ 5）
 *   T2 「跳过命中水印」的状态与结果只渲染 1 个节点（计数并入开关，无独立 span）
 *   T3 批量动作「探测当前筛选」不在标题栏内
 *   T4 列表计数「N 条」不在标题栏内（按 P3 只在结果头出现）
 *   G1–G5（2026-12-18 BUG-1387 覆盖 B）：三行统一 h-10（40px），消除第一行偏高与
 *     剧集条纵向滚动箭头；交互命中区用作用域 `tg-workbench-row` 的 -8px 伪元素，
 *     仍 ≥36px 但不溢出本行。标题栏三控件、剧集条两按钮、列表工具两按钮保持 compact-hit。
 *   G/L6–G/L7 真栈量三行高度并对每个控件做 ±18px 命中测试。
 *
 * 依据：docs/standards/page-structure-standard.md P3 / §2；context-actions.md A1；
 *   docs/standards/toolbar-content-standard.md §3 L6；docs/standards/style.md §3。
 *
 * Run: node tauri-shell/verify/verify_bug1360_toolbar_density.cjs [--self-test] [--teeth] [--live]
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
const STYLE_REL = 'tauri-shell/src/styles.css'
const P = read(PANEL_REL)
const S = read(STYLE_REL)

/** 取标题栏 JSX 区间（从 <header 到 </header>）。 */
function headerSlice(src) {
  const a = src.indexOf('<header className="tg-workbench-row flex h-10')
  if (a < 0) return ''
  const b = src.indexOf('</header>', a)
  return b > a ? src.slice(a, b) : ''
}
const H = headerSlice(P)

/** G 组：视觉行高保持紧凑，交互命中区走伪元素外扩，不靠加高控件。 */
function sliceBetween(src, from, to) {
  const marker = src.indexOf(from)
  if (marker < 0) return ''
  // 两条紧凑行都是 <div>；不能把更早的 <header> 算进来，否则 py-2.5 会串味。
  const a = src.lastIndexOf('<div', marker) >= 0 ? src.lastIndexOf('<div', marker) : marker
  const b = to ? src.indexOf(to, marker) : src.length
  return b > a ? src.slice(a, b) : ''
}
const EPISODE_BAR = sliceBetween(P, 'data-testid="tg-filter-episode-bar"', 'data-testid="tg-filter-registered-unsupported"')
const LIST_TOOLS = sliceBetween(P, 'data-testid="tg-filter-list-tools"', 'data-testid="tg-filter-hits"')
const HEADER_MARKERS = [
  'data-testid="tg-filter-back"',
  'data-testid="tg-filter-only-missing"',
  'data-testid="tg-filter-only-registered"',
]
const EPISODE_MARKERS = [
  'data-testid={`tg-filter-episode-S${season}E${n}`}',
  'data-testid="tg-filter-episode-clear"',
]
const TOOL_MARKERS = [
  'data-testid="tg-filter-probe-all"',
  'data-testid="tg-filter-skip-watermark"',
]

function tagAt(src, marker) {
  const i = src.indexOf(marker)
  if (i < 0) return null
  const a = Math.max(src.lastIndexOf('<button', i), src.lastIndexOf('<Button', i))
  // JSX 的 `=>` 也有 `>`，不能用第一个 `>` 当标签结尾；取换行后的独立 `>`。
  const tail = src.slice(i)
  const rel = tail.search(/\n\s*>/)
  const b = rel >= 0 ? i + rel + tail.slice(rel).indexOf('>') : src.indexOf('>', i)
  return a >= 0 && b > a ? { a, b, text: src.slice(a, b + 1) } : null
}
function compactCoverage(src, markers) {
  return markers.every((m) => {
    const tag = tagAt(src, m)
    return !!tag && /tg-compact-hit/.test(tag.text)
  })
}
function stripHitAt(src, marker) {
  const tag = tagAt(src, marker)
  if (!tag) return src
  return src.slice(0, tag.a) + tag.text.replace('tg-compact-hit', '') + src.slice(tag.b + 1)
}
function hitCssOf(css) {
  const global = /\.tg-compact-hit\s*::after\s*\{[^}]*position:\s*absolute[^}]*inset:\s*-10px\s+-3px/s.test(css)
  const scoped = /\.tg-workbench-row\s+\.tg-compact-hit\s*::after\s*\{[^}]*inset:\s*-8px\s+-3px/s.test(css)
  return global && scoped
}
const compactRowsOk = /h-10/.test(H) && /h-10/.test(EPISODE_BAR) && /h-10/.test(LIST_TOOLS)
  && !/py-2\.5/.test(H) && !/py-1/.test(LIST_TOOLS)
const compactHeaderOk = compactCoverage(H, HEADER_MARKERS)
const compactEpisodeOk = compactCoverage(EPISODE_BAR, EPISODE_MARKERS)
const compactToolsOk = compactCoverage(LIST_TOOLS, TOOL_MARKERS)
const hitCssOk = hitCssOf(S)

// 判据自身验牙：删类名 / 改伪元素 inset / 抹掉紧凑行高，任一必须红。
if (process.argv.includes('--self-test')) {
  const validCss = '.tg-compact-hit{position:relative}.tg-compact-hit::after{content:"";position:absolute;inset:-10px -3px}'
    + '.tg-workbench-row .tg-compact-hit::after{inset:-8px -3px}'
  ok('SELF-1 合法伪命中区样式通过', hitCssOf(validCss) === true)
  ok('SELF-2 作用域 inset 改 0 必红', hitCssOf(validCss.replace('inset:-8px -3px', 'inset:0')) === false)
  ok('SELF-2b 缺作用域规则必红', hitCssOf(validCss.replace('.tg-workbench-row .tg-compact-hit::after{inset:-8px -3px}', '')) === false)
  const validTag = '<button data-testid="tg-filter-episode-clear" className="tg-compact-hit">x</button>'
  ok('SELF-3 有类名通过', compactCoverage(validTag, ['data-testid="tg-filter-episode-clear"']) === true)
  ok('SELF-4 去类名必红',
    compactCoverage(validTag.replace('tg-compact-hit', ''), ['data-testid="tg-filter-episode-clear"']) === false)
  const compactRows = (h, ep, tools) => /h-10/.test(h) && /h-10/.test(ep) && /h-10/.test(tools)
  ok('SELF-5 行高 token 被回退必红',
    compactRows('<div class="h-10">', '<div class="h-10">', '<div class="h-10">') === true
    && compactRows('<div class="py-2.5">', '<div class="h-10">', '<div class="h-10">') === false)
  console.log(`\nSELF ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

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

// G1–G5：BUG-1360 复报拍板 B —— 视觉行高不变，命中区用伪元素扩到 ≥36px。
ok('G1 三行统一 h-10 token（BUG-1387）', compactRowsOk,
  `header=${/h-10/.test(H)} episode=${/h-10/.test(EPISODE_BAR)} tools=${/h-10/.test(LIST_TOOLS)}`)
ok('G2 标题栏三控件带紧凑命中区', compactHeaderOk)
ok('G3 剧集条两按钮带紧凑命中区', compactEpisodeOk)
ok('G4 列表工具两按钮带紧凑命中区', compactToolsOk)
ok('G5 样式表定义 ≥36px 伪命中区', hitCssOk)

if (process.argv.includes('--teeth')) {
  // broken = 变异后原判据确实失败（true 表示这颗牙齿有牙）。
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')
  const mutatedHeader = (tag) => headerSlice(P.replace('</header>', `<i data-testid="${tag}" /></header>`))
  mutant('T1 把探测塞回标题栏', /tg-filter-probe-all/.test(mutatedHeader('tg-filter-probe-all')))
  mutant('T2 恢复独立计数 span',
    /data-testid="tg-filter-watermark-skip"/.test(P + '\n<span data-testid="tg-filter-watermark-skip" />'))
  mutant('T3 探测留在标题栏', /tg-filter-probe-all/.test(mutatedHeader('tg-filter-probe-all')))
  mutant('T4 计数留在标题栏', /tg-filter-hit-count/.test(mutatedHeader('tg-filter-hit-count')))

  mutant('G2 标题栏控件摘掉命中区',
    !compactCoverage(stripHitAt(H, 'data-testid="tg-filter-only-missing"'), ['data-testid="tg-filter-only-missing"']))
  mutant('G3 剧集条按钮摘掉命中区',
    !compactCoverage(stripHitAt(EPISODE_BAR, 'data-testid="tg-filter-episode-clear"'), ['data-testid="tg-filter-episode-clear"']))
  mutant('G4 列表工具摘掉命中区',
    !compactCoverage(stripHitAt(LIST_TOOLS, 'data-testid="tg-filter-probe-all"'), ['data-testid="tg-filter-probe-all"']))
  mutant('G5 作用域伪命中区 inset 改 0',
    hitCssOf(S.replace('inset: -8px -3px', 'inset: 0')) === false)
  mutant('G1 标题栏行高回退 py-2.5',
    /py-2\.5/.test(H.replace('h-10', 'py-2.5')))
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

    const rows = await page.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const h = (el) => (el ? Math.round(el.getBoundingClientRect().height) : null)
      return {
        header: h(q('[data-testid="tg-filter-panel"] header')),
        episode: h(q('[data-testid="tg-filter-episode-bar"]')),
        tools: h(q('[data-testid="tg-filter-list-tools"]')),
      }
    })
    ok('G/L6 真栈三行统一 36–44px',
      rows.header >= 36 && rows.header <= 44
      && (rows.episode === null || (rows.episode >= 36 && rows.episode <= 44))
      && rows.tools >= 36 && rows.tools <= 44,
      JSON.stringify(rows))

    const hits = await page.evaluate(() => {
      const nodes = [
        ...document.querySelectorAll(
          '[data-testid="tg-filter-back"],[data-testid="tg-filter-only-missing"],[data-testid="tg-filter-only-registered"],'
          + '[data-testid^="tg-filter-episode-S"],[data-testid="tg-filter-episode-clear"],'
          + '[data-testid="tg-filter-probe-all"],[data-testid="tg-filter-skip-watermark"]',
        ),
      ]
      return nodes.map((el) => {
        const r = el.getBoundingClientRect()
        const x = r.left + r.width / 2
        const y = r.top + r.height / 2
        const up = document.elementFromPoint(x, y - 18)
        const down = document.elementFromPoint(x, y + 18)
        return {
          id: el.getAttribute('data-testid'),
          visual: Math.round(r.height),
          up: el === up || el.contains(up),
          down: el === down || el.contains(down),
        }
      })
    })
    ok('G/L7 真栈紧凑控件命中区覆盖 ±18px',
      hits.length > 0 && hits.every((h) => h.up && h.down),
      JSON.stringify(hits))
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
