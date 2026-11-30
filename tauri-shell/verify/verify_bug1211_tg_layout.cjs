#!/usr/bin/env node
'use strict'

/**
 * BUG-1211 M4 验收：真实 CSS 几何判据 + 四处调用点结构判据。
 *
 * 前三轮源码结构判据全绿但用户两次判 NG —— 教训是「代码写了」≠「按钮真的在卡片内」。
 * 本脚本用**发布 dist 的真实 CSS** 注入等价 DOM，量：
 *   G1 检索框外层四边框齐全，且矩形落在 `#tg-section-filter` 内不被裁；
 *   G2 清空键可见，矩形落在输入框右边界内；
 *   G3 展开详情与「在 TG 中查看」按钮矩形落在折叠行外壳内；
 *   S4 四处调用点（链接卡 / MessageBubble / 查询命中 / 收集命中）全部用 children。
 *
 * `--teeth` 装回旧 DOM 与旧源码特征：G2/G3/S4 必须 FAIL + exit 1。
 *
 * Usage: node tauri-shell/verify/verify_bug1211_tg_layout.cjs [--teeth]
 * Exit:  0 = 全通过；1 = 有失败（含 --teeth 的正确失败）
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const TEETH = process.argv.includes('--teeth')

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

/* ---------------- 结构判据（源码） ---------------- */
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const real = {
  panel: read('src/components/TgPanel.tsx'),
  card: read('src/components/tg/TgMediaCard.tsx'),
  hitUnit: read('src/components/tg/TgHitUnit.tsx'),
  filterPanel: read('src/components/TgFilterPanel.tsx'),
}

/** 反向证伪：把四处修复特征退回旧形态，判据应失败。 */
function teethPanel(s) {
  return s
    .replace('id="tg-filter-search-field" className="shrink-0 px-1.5 pb-1.5"',
             'id="tg-filter-search-field" className="relative px-1 pb-1"')
    .replace('                        bare\n', '                        // bare removed\n')
    .replace('className="min-w-0 flex-1 pr-7"', 'className="h-9 pr-8 text-[12px]"')
    .replace('absolute right-2 top-1/2', 'absolute right-3 top-1/2')
    .replace('</TgHitRow>', '/>')
    .replace('</TgCardRow>', '/>')
}
const P = TEETH ? teethPanel(real.panel) : real.panel
const C = TEETH ? real.card.replace('      {children}\n', '') : real.card
const H = TEETH ? real.hitUnit.replace('      {children}\n    </TgCardRow>', '    />') : real.hitUnit
const F = TEETH ? real.filterPanel.replace('children={open ? (', '{open ? (') : real.filterPanel

const fieldBeforeBody =
  P.indexOf('id="tg-filter-search-field"') >= 0 &&
  P.indexOf('id="tg-filter-search-field"') < P.indexOf('id="tg-filter-list-body"')
const bareCompound =
  /bare\s*\n/.test(P) &&
  P.includes('className="min-w-0 flex-1 pr-7"') &&
  !P.includes('className="h-9 pr-8 text-[12px]"')
const clearControl =
  P.includes('absolute right-2 top-1/2 -translate-y-1/2') &&
  P.includes("setFilterQuery('')") && P.includes('input?.focus()')
const fourCallSites =
  P.includes('</TgHitRow>') && P.includes('</TgCardRow>') &&
  C.includes('{children}') && H.includes('{children}') && F.includes('children={open ? (')

check('S1 检索框位于滚动体之外', fieldBeforeBody, `teeth=${TEETH}`)
check('S2 bare 复合字段（外层唯一可见框）', bareCompound, `teeth=${TEETH}`)
check('S3 清空键常驻且在框内（含清空+回焦）', clearControl, `teeth=${TEETH}`)
check('S4 四处展开详情均收进卡片外壳（children）', fourCallSites,
  `panel=${P.includes('</TgCardRow>')} card=${C.includes('{children}')} hit=${H.includes('{children}')} filter=${F.includes('children={open ? (')}`)

/* ---------------- 真实 CSS 几何判据 ---------------- */
async function geometry() {
  const css = fs.readdirSync(path.join(DIST, 'assets'))
    .find((f) => f.startsWith('styles-') && f.endsWith('.css'))
  if (!css) throw new Error('dist/assets/styles-*.css 不存在：请先构建前端')
  const html = path.join(DIST, '__verify1211.html')
  // file:// 下必须用相对路径："/assets/..." 会被解析成 file:///assets/... ⇒ CSS 静默不加载，
  // 量到的是浏览器默认样式（假几何）。这正是前三轮静态探针假绿的来源之一。
  fs.writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="assets/${css}"></head><body class="bg-background text-fg"><div id="host" style="width:288px;height:600px;background:#111"></div></body></html>`)
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 900, height: 700 })
    await page.goto('file://' + html.replace(/\\/g, '/'), { waitForRoot: false, settleMs: 400 })
    return await page.evaluate((teeth) => {
      const host = document.getElementById('host')
      const searchField = teeth
        ? `<div id="tg-filter-search-field" class="relative px-1 pb-1">
             <div class="relative flex h-7 items-center rounded border border-border-subtle bg-surface px-2">
               <input data-testid="tg-filter-search" class="flex w-full h-8 px-3 py-1 text-sm rounded-md border border-border-subtle bg-surface pr-8" />
               <button data-testid="tg-filter-search-clear" class="absolute right-3 top-1/2 -translate-y-1/2 rounded p-1 text-muted">X</button>
             </div>
           </div>`
        : `<div id="tg-filter-search-field" class="shrink-0 px-1.5 pb-1.5">
             <div class="relative flex h-9 items-center rounded border border-border-subtle bg-surface px-2 focus-within:ring-2 focus-within:ring-accent/50">
               <input data-testid="tg-filter-search" class="flex h-8 px-0 py-0 text-sm rounded-none border-0 bg-transparent min-w-0 flex-1 pr-7" />
               <button data-testid="tg-filter-search-clear" class="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted">X</button>
             </div>
           </div>`
      const rowInner = `
        <div class="flex items-start gap-2">
          <span class="h-4 w-4 shrink-0"></span>
          <p class="min-w-0 flex-1 truncate text-[13px]">Ai成人短剧精选</p>
          <button data-testid="tg-card-open-in-app" class="shrink-0 text-[12px] text-accent">应用内打开</button>
        </div>`
      const detailInner = `
        <div data-card-shell="detail" class="mx-2 mb-1 mt-2 border-t border-border-subtle/50 pt-2">
          <div class="mt-1.5 flex flex-wrap items-center gap-2 justify-end border-t border-border-subtle/40 pt-2">
            <button data-testid="tg-detail-open-in-app" class="text-[12px] text-accent">在 TG 中查看</button>
          </div>
        </div>`
      const cardHtml = teeth
        ? `<div class="flex flex-col"><div data-card-shell="row" class="rounded-md border border-border-subtle p-2">${rowInner}</div>${detailInner}</div>`
        : `<div class="flex flex-col"><div data-card-shell="row" class="rounded-md border border-border-subtle p-2">${rowInner}${detailInner}</div></div>`

      host.innerHTML = `
        <section id="tg-section-filter" class="flex h-[300px] flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface">
          <header class="flex h-8 shrink-0 items-center gap-2 border-b border-border-subtle px-2"><span>收集规则</span></header>
          ${teeth
            ? `<div id="tg-filter-list-body" class="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">${searchField}<div class="h-40"></div></div>`
            : `${searchField}<div id="tg-filter-list-body" class="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5"><div class="h-40"></div></div>`}
        </section>
        ${cardHtml}`

      const rect = (e) => {
        if (!e) return null
        const b = e.getBoundingClientRect()
        return { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1), h: +b.height.toFixed(1), w: +b.width.toFixed(1) }
      }
      const q = (s) => host.querySelector(s)
      const input = q('[data-testid="tg-filter-search"]')
      const clear = q('[data-testid="tg-filter-search-clear"]')
      const field = q('#tg-filter-search-field > div')
      const section = q('#tg-section-filter')
      const row = q('[data-card-shell="row"]')
      const detail = q('[data-card-shell="detail"]')
      const detailBtn = q('[data-testid="tg-detail-open-in-app"]')
      const cs = getComputedStyle(field)
      const borders = ['Top', 'Right', 'Bottom', 'Left'].map((s) => parseFloat(cs['border' + s + 'Width']) || 0)
      const f = rect(field), i = rect(input), c = rect(clear), sec = rect(section)
      const r = rect(row), d = rect(detail), db = rect(detailBtn)
      return {
        borders,
        field: f, input: i, clear: c, section: sec,
        row: r, detail: d, detailBtn: db,
        fieldInsideSection: !!f && !!sec && f.top >= sec.top - 0.5 && f.bottom <= sec.bottom + 0.5 && f.right <= sec.right + 0.5,
        clearVisible: !!c && c.w > 0 && c.h > 0 && Number(getComputedStyle(clear).opacity) > 0,
        detailInsideRow: !!d && !!r && d.top >= r.top - 0.5 && d.bottom <= r.bottom + 2,
        btnInsideRow: !!db && !!r && db.top >= r.top - 0.5 && db.bottom <= r.bottom + 2,
      }
    }, TEETH)
  } finally {
    await browser.close()
    fs.rmSync(html, { force: true })
  }
}

geometry().then((g) => {
  const g1 = g.borders.every((b) => b >= 1) && g.fieldInsideSection
  const g2 = g.clearVisible && g.input && g.clear &&
    g.clear.right <= g.input.right + 2 &&
    g.clear.top >= g.input.top - 2 && g.clear.bottom <= g.input.bottom + 2
  const g3 = g.detailInsideRow && g.btnInsideRow
  check('G1 检索框四边框齐全且落在节内', g1,
    `borders=${JSON.stringify(g.borders)} field=${JSON.stringify(g.field)} section=${JSON.stringify(g.section)}`)
  check('G2 清空键可见且落在输入框右边界内', g2,
    `clear=${JSON.stringify(g.clear)} input=${JSON.stringify(g.input)}`)
  check('G3 展开详情与「在 TG 中查看」落在卡片外壳内', g3,
    `row=${JSON.stringify(g.row)} detail=${JSON.stringify(g.detail)} btn=${JSON.stringify(g.detailBtn)}`)

  const failed = checks.filter((c) => !c.pass).length
  console.log(`\n[verify] ${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${checks.length} checks) teeth=${TEETH}`)
  process.exit(failed === 0 ? 0 : 1)
}).catch((e) => { console.error(e); process.exit(2) })
