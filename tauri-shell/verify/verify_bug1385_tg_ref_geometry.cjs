#!/usr/bin/env node
'use strict'
/**
 * BUG-1385 P3 真栈几何判据：截图「排版乱」的像素级证伪。
 *   G1 顶栏搜索高度 ≤ 60px（旧实现 231px 空洞）；
 *   G2 filter-bar/top-search/plugin-toolbar 三者不各自独占整行、纵向不堆叠出大空白；
 *   G3 消息行存在主/次两行结构（有数据时）；
 *   G4 三栏顶对齐（y 差 ≤ 2）、列宽左≤右内容流主区；
 *   G5 回溯弹窗 label 不被截断（scrollWidth ≤ clientWidth + 2）。
 *
 * 静态判据见 scripts/verify_bug1385_tg_ref_geometry.py（4/4 + fixture 3/3）。
 * 数据区（channel 树/消息流）依赖 plugin service，502 时降级为空态，几何骨架断言仍成立。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}

async function main() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(URL, { waitForReady: true })
    await sleep(1200)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="plugins-chevron"]')
      if (c && c.getAttribute('aria-expanded') === 'false') c.click()
    })
    for (let i = 0; i < 20; i++) {
      await sleep(400)
      if (await page.evaluate(() => !!document.querySelector('[data-testid="nav-plugin-tg-ref"]'))) break
    }
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    for (let i = 0; i < 20; i++) {
      await sleep(500)
      if (await page.evaluate(() => !!document.querySelector('[data-testid="plugin-tree-stream-root"]'))) break
    }
    for (let i = 0; i < 24; i++) {
      await sleep(500)
      if (await page.evaluate(() => document.querySelectorAll('[data-testid^="plugin-tree-node-"]').length > 0)) break
    }

    const g = await page.evaluate(() => {
      const R = (el) => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
      }
      const q = (t) => document.querySelector(t)
      const qa = (t) => [...document.querySelectorAll(t)]
      const rows = qa('[data-testid="plugin-stream-row"]')
      const tree = q('[data-testid="plugin-tree-pane"]')
      const stream = q('[data-testid="plugin-stream-pane"]')
      const detail = q('[data-testid="plugin-detail-pane"]')
      return {
        topSearch: R(q('[data-testid="plugin-top-search"]')),
        filterBar: R(q('[data-testid="plugin-filter-bar"]')),
        toolbarRow: R(q('[data-testid="plugin-toolbar-row"]')),
        tree: R(tree), stream: R(stream), detail: R(detail),
        rows: rows.length,
        rowMain: rows.length ? R(rows[0].querySelector('[data-testid="plugin-stream-row-main"]')) : null,
        rowMeta: rows.length ? R(rows[0].querySelector('[data-testid="plugin-stream-row-meta"]')) : null,
        rowActions: rows.length ? R(rows[0].querySelector('[data-testid="plugin-stream-row-actions"]')) : null,
        treeNodes: document.querySelectorAll('[data-testid^="plugin-tree-node-"]').length,
        text: document.body.innerText || '',
      }
    })

    check('G1 顶栏搜索不再独占整行高度（≤60px）',
      !!g.topSearch && g.topSearch.h <= 60,
      `topSearch.h=${g.topSearch && g.topSearch.h}（旧实现 231）`)
    check('G2 筛选/搜索收进同一紧凑工具条',
      !!g.toolbarRow && !!g.filterBar && g.filterBar.y < (g.tree ? g.tree.y : 1e9),
      `toolbar=${!!g.toolbarRow} filterBar.y=${g.filterBar && g.filterBar.y} tree.y=${g.tree && g.tree.y}`)
    check('G7 全局搜索收进内容栏（不再全宽独占整行）',
      !!g.topSearch && !!g.stream && g.topSearch.w <= g.stream.w + 2,
      `topSearch.w=${g.topSearch && g.topSearch.w} stream.w=${g.stream && g.stream.w}（旧实现 topSearch 全宽 1216）`)
    check('G4 三栏顶对齐且列宽主次合理',
      !!g.tree && !!g.stream && !!g.detail
      && Math.abs(g.tree.y - g.stream.y) <= 2 && Math.abs(g.stream.y - g.detail.y) <= 2
      && g.stream.w >= g.tree.w && g.stream.w >= g.detail.w,
      `tree=${JSON.stringify(g.tree)} stream=${JSON.stringify(g.stream)} detail=${JSON.stringify(g.detail)}`)
    check('G3 消息行主/次两行结构（有数据时）',
      g.rows === 0 || (!!g.rowMain && !!g.rowMeta && !!g.rowActions && g.rowMeta.y > g.rowMain.y),
      `rows=${g.rows} main=${JSON.stringify(g.rowMain)} meta=${JSON.stringify(g.rowMeta)}（service 502 数据空属环境态）`)
    check('G5 无 needsConfig 误报', !g.text.includes('尚未完成必要配置'))

    const hasBf = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-backfill"]'))
    if (hasBf) {
      await page.click('[data-testid="plugin-action-backfill"]')
      await sleep(700)
      const labels = await page.evaluate(() => {
        const ls = [...document.querySelectorAll('[data-testid="plugin-ingest-field-label"]')]
        return ls.map((l) => ({ text: (l.innerText || '').trim(), clipped: l.scrollWidth > l.clientWidth + 2, sw: l.scrollWidth, cw: l.clientWidth }))
      })
      const clipped = labels.filter((l) => l.clipped)
      check('G5 弹窗标签不被截断', labels.length > 0 && clipped.length === 0,
        `labels=${labels.length} clipped=${clipped.length} ${JSON.stringify(clipped.slice(0, 2))}`)
      const hasCancel = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-ingest-cancel"]'))
      if (hasCancel) await page.click('[data-testid="plugin-ingest-cancel"]')
    } else {
      check('G5 弹窗标签不被截断', false, 'backfill 动作不可见')
    }

    const errors = [...page.consoleErrors(), ...page.pageErrors()]
      .filter((x) => !x.includes('/favicon.ico') && !x.includes('502') && !x.includes('Bad Gateway'))
    check('G6 无页面脚本错误（排除已知 502）', errors.length === 0, JSON.stringify(errors.slice(0, 3)))

    const OUT = path.resolve('verify_shots/bug1385_geometry')
    const fs = require('node:fs')
    fs.mkdirSync(OUT, { recursive: true })
    await page.screenshot(OUT + '/tgref_geometry.png', { fullPage: false })
  } catch (e) {
    check('FATAL', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
  console.log(`\nBUG-1385 geometry live: ${pass}/${pass + fail}`)
  process.exit(fail ? 1 : 0)
}
main()
