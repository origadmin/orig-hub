#!/usr/bin/env node
'use strict'
/**
 * BUG-1185 验收（闸3）：侧栏四个一级可开合父行必须是同一 DOM 结构原语。
 *
 * 判据取用户原话「1种功能,2个样式,绝对违规,不尊规范」：
 *  「插件」胶囊（chevron 外挂） vs 「全部下载」通栏长条（chevron 内嵌）= 违规。
 *
 * 真机 CDP 几何断言：
 *  - 四行（files/download/series/plugins）都有外层容器承载 rowCls 背景；
 *  - 每行容器内恰有一个内容 button + 一个 chevron button；
 *  - chevron 中心必须落在其父行背景 rect 内（容差 2px）；
 *  - 四行 rect 的 left/right 对齐（同一通栏宽度）；
 *  - 点 chevron 只切本组开合、不改导航视图。
 *
 * 反向证伪：MUTATE=1 时把插件行 DOM 改回旧结构（rowCls 挂内部 button、
 * chevron 外挂背景），以上几何断言必须变红；绿则脚本自身失效。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SHOTS = path.resolve(__dirname, '../../verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })
const MUTATE = process.env.MUTATE === '1'
let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const ROWS = [
  { key: 'files', row: 'nav-files-row', btn: 'nav-files', chev: 'files-chevron' },
  { key: 'download', row: 'nav-download-row', btn: 'nav-download', chev: 'download-chevron' },
  { key: 'series', row: 'nav-series-row', btn: 'nav-series', chev: 'series-chevron' },
  { key: 'plugins', row: 'nav-plugins-row', btn: 'nav-plugins', chev: 'plugins-chevron' },
]

/** 反向变异：把插件行改成「胶囊 + 外挂 chevron」的旧结构。 */
const mutate = () => {
  const row = document.querySelector('[data-testid="nav-plugins-row"]')
  if (!row) return false
  // 旧结构：外层去掉背景类，背景只挂内容 button（不撑满，宽度随内容），
  // chevron 落在背景之外——复现用户图1「胶囊 + 外挂箭头」。
  row.className = 'flex items-center'
  const content = row.querySelector('[data-testid="nav-plugins"]')
  if (content) {
    content.className = [
      'inline-flex items-center rounded-md px-2.5 py-2 text-sm text-fg-soft',
      'gap-2.5',
    ].join(' ')
    content.style.flex = '0 0 auto'
  }
  return true
}

;(async () => {
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1500 })

    const navCount = await page.evaluate(() => document.querySelectorAll('[data-testid="sidebar-nav"]').length)
    check('R0 侧栏已挂载', navCount === 1, `sidebar-nav=${navCount}`)
    if (navCount !== 1) throw new Error('sidebar not mounted')

    if (MUTATE) {
      const ok = await page.evaluate(mutate)
      check('R-MUT 反向变异已装回旧结构', ok)
      await sleep(300)
    }

    // 几何取证：一次 evaluate 取回四行的 rect / 结构信息。
    // 关键：背景由 class 决定（激活态 bg-accent/15，静止态 hover:bg-surface-2，
    // 后者 computed backgroundColor 在静止时透明），所以「谁承载 rowCls」看 class，
    // 几何断言用「实际承载背景类的元素 rect」——旧结构背景缩到内部 button，
    // chevron 落在其外，判据必然红。
    const geo = await page.evaluate((rows) => {
      const BG_CLASSES = ['bg-accent/15', 'hover:bg-surface-2']
      const hasBg = (el) => BG_CLASSES.some((c) => el.classList.contains(c))
      const out = {}
      for (const r of rows) {
        const rowEl = document.querySelector(`[data-testid="${r.row}"]`)
        const btn = document.querySelector(`[data-testid="${r.btn}"]`)
        const chev = document.querySelector(`[data-testid="${r.chev}"]`)
        if (!rowEl || !btn || !chev) { out[r.key] = { missing: true }; continue }
        const rr = rowEl.getBoundingClientRect()
        const cr = chev.getBoundingClientRect()
        const br = btn.getBoundingClientRect()
        const cx = cr.left + cr.width / 2
        const cy = cr.top + cr.height / 2
        // 承载背景的元素：优先外层容器，否则找第一个带 bg 类的后代（=旧结构）。
        const bgEl = hasBg(rowEl) ? rowEl : Array.from(rowEl.querySelectorAll('*')).find(hasBg)
        // 没有承载背景的元素 = 旧结构（背景类错挂在已移除的节点）⇒ 判红，
        // 严禁用 row rect 兜底，否则「背景消失」会被算成「背景通栏」假绿。
        const gr = bgEl ? bgEl.getBoundingClientRect() : null
        out[r.key] = {
          row: { x: rr.x, y: rr.y, w: rr.width, h: rr.height, right: rr.right },
          btn: { x: br.x, w: br.width, h: br.height },
          chev: { x: cr.x, y: cr.y, w: cr.width, h: cr.height, cx, cy },
          bgRect: gr ? { x: gr.x, w: gr.width, h: gr.height, right: gr.right } : null,
          inside: !!gr && cx >= gr.left - 2 && cx <= gr.right + 2 && cy >= gr.top - 2 && cy <= gr.bottom + 2,
          bgOwnerIsRow: bgEl === rowEl,
          radius: getComputedStyle(rowEl).borderRadius,
          btnParent: btn.parentElement === rowEl,
          chevParent: chev.parentElement === rowEl,
          buttonCount: rowEl.querySelectorAll('button').length,
        }
      }
      return out
    }, ROWS)

    for (const r of ROWS) {
      const g = geo[r.key]
      check(`R1-${r.key} 三控件齐备`, !g.missing, g.missing ? `${r.row}/${r.btn}/${r.chev} 缺失` : '')
      if (g.missing) continue
      check(`R2-${r.key} 外层容器承载背景类`, g.bgOwnerIsRow === true,
        `ownerIsRow=${g.bgOwnerIsRow} bgRect.w=${g.bgRect ? g.bgRect.w.toFixed(1) : 'NO-BG'}`)
      check(`R3-${r.key} 内容 button 是容器直接子节点`, g.btnParent === true)
      check(`R4-${r.key} chevron 是容器直接子节点`, g.chevParent === true)
      check(`R5-${r.key} 容器内恰两个 button`, g.buttonCount === 2, `count=${g.buttonCount}`)
      check(`R6-${r.key} chevron 中心落在背景 rect 内`, g.inside,
        `chevCx=${g.chev.cx.toFixed(1)} bg=[${g.bgRect.x.toFixed(1)},${g.bgRect.right.toFixed(1)}]`)
    }

    const present = ROWS.map((r) => geo[r.key]).filter((g) => !g.missing)
    if (present.length === 4) {
      const xs = present.map((g) => g.row.x)
      const widths = present.map((g) => g.row.w)
      const heights = present.map((g) => g.row.h)
      const same = (arr) => Math.max(...arr) - Math.min(...arr) <= 2
      check('R7 四行左缘对齐', same(xs), `xs=${xs.map((x) => x.toFixed(1)).join(',')}`)
      check('R8 四行通栏宽度一致', same(widths), `w=${widths.map((w) => w.toFixed(1)).join(',')}`)
      check('R9 四行高度一致', same(heights), `h=${heights.map((h) => h.toFixed(1)).join(',')}`)
    }

    // 交互不回退：点插件 chevron 只切本组开合。
    if (!MUTATE) {
      const before = await page.evaluate(() => ({
        expanded: document.querySelector('[data-testid="plugins-chevron"]')?.getAttribute('aria-expanded'),
        nav: document.querySelector('[data-testid="sidebar-nav"] [class*="bg-accent/15"]')?.textContent || '',
        childCount: document.querySelectorAll('[data-testid="nav-tg"],[data-testid="nav-transcode"]').length,
      }))
      await page.evaluate(() => document.querySelector('[data-testid="plugins-chevron"]')?.click())
      await sleep(400)
      const after = await page.evaluate(() => ({
        expanded: document.querySelector('[data-testid="plugins-chevron"]')?.getAttribute('aria-expanded'),
        nav: document.querySelector('[data-testid="sidebar-nav"] [class*="bg-accent/15"]')?.textContent || '',
        childCount: document.querySelectorAll('[data-testid="nav-tg"],[data-testid="nav-transcode"]').length,
      }))
      check('R10 chevron 切本组开合', before.expanded !== after.expanded,
        `${before.expanded}→${after.expanded}`)
      check('R11 不改导航选中视图', before.nav === after.nav, `"${before.nav}"→"${after.nav}"`)
      check('R12 子项随开合增减', before.childCount !== after.childCount,
        `${before.childCount}→${after.childCount}`)
      await page.evaluate(() => document.querySelector('[data-testid="plugins-chevron"]')?.click())
      await sleep(300)

      const shot = path.join(SHOTS, 'bug1185-sidebar-uniformity.png')
      await page.screenshot(shot)
      check('R13 截图落盘', fs.existsSync(shot), shot)
    }

    await browser.close()
  } catch (e) {
    fail += 1
    console.log(`FAIL EXCEPTION  ${e && e.stack ? e.stack : e}`)
  }
  console.log(`\n${MUTATE ? '[MUTATE] ' : ''}RESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
})()
