#!/usr/bin/env node
'use strict'
/**
 * BUG-1387 / M42：TG 面板容量判据（纯函数真跑 + 真栈几何）。
 *
 * 与上一版（错误地把按钮下沉）不同：本判据钉死「按钮留在 context-bar-header」，
 * 只在面板内部验滚动容器、windowRows 截断、显示更多、徽标封顶。
 *
 * Run: node tauri-shell/verify/verify_bug1387_tg_panel_capacity.cjs [--self-test|--teeth|--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

/** TS 转 CJS 后在隔离沙箱真跑，不靠匹配新代码串。 */
function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}

let mod = null
try { mod = loadModule(read('tauri-shell/src/domains/tg/panelCapacity.ts')) } catch (e) { /* 下面报红 */ }

function pureCases() {
  if (!mod || typeof mod.windowRows !== 'function') {
    ok('M42 纯函数可真跑', false, 'panelCapacity.ts 导出缺失')
    return
  }
  const { windowRows, nextPageCount, formatTgHistoryCount, TG_PANEL_PAGE_SIZE } = mod
  ok('M42 纯函数可真跑', true)
  ok('M42 PAGE_SIZE=100', TG_PANEL_PAGE_SIZE === 100, String(TG_PANEL_PAGE_SIZE))
  const rows = Array.from({ length: 1000 }, (_, i) => i)
  ok('M42 windowRows 1000 行只出 100', windowRows(rows, 100).length === 100)
  ok('M42 windowRows 尾行正确', windowRows(rows, 100)[99] === 99 && windowRows(rows, 100)[100] === undefined)
  ok('M42 windowRows 边界 0/-1/NaN', windowRows(rows, 0).length === 0 && windowRows(rows, -1).length === 0 && windowRows(rows, NaN).length === 0)
  ok('M42 windowRows 超量不越界', windowRows(rows, 5000).length === 1000)
  ok('M42 nextPageCount 100→200→1000', nextPageCount(100, 1000) === 200 && nextPageCount(900, 1000) === 1000 && nextPageCount(1000, 1000) === 1000)
  ok('M42 nextPageCount 边界', nextPageCount(0, 0) === 0 && nextPageCount(-5, 10) === 10 && nextPageCount(50, 30) === 30 && nextPageCount(10, 1000, 0) === 0)
  ok('M42 徽标封顶 0/999/1000/10000',
    formatTgHistoryCount(0) === '' && formatTgHistoryCount(999) === '999' && formatTgHistoryCount(1000) === '999+' && formatTgHistoryCount(10000) === '999+',
    JSON.stringify([0, 999, 1000, 10000].map(formatTgHistoryCount)))
  ok('M42 徽标非有限数不当 1000+',
    formatTgHistoryCount(NaN) === '' && formatTgHistoryCount(Infinity) === '' && formatTgHistoryCount(-1) === '')
}

function selfTest() {
  ok('SELF windowRows 截断正确', windowRowsOf([1, 2, 3], 2).join() === '1,2')
}
function windowRowsOf(a, n) { return a.slice(0, n) }

/** 剧集条内层滚动区撑满谓词：flex-1 伸展 + min-w-0 允许内容溢出收缩。 */
function innerFitsBar(cls) {
  return /\bflex-1\b/.test(cls) && /\bmin-w-0\b/.test(cls)
}
function episodeInnerClass(src) {
  const m = src.match(/data-testid="tg-filter-episode-bar"[\s\S]{0,160}?<div className="([^"]+)"/)
  return m ? m[1] : ''
}
/**
 * BUG-1387 四次报「内容没撑满，滚动条倒是出来了」：
 * 内容明显未占满整行（contentRight - innerX < available - 8）时，绝不允许出现
 * 横向滚动条（scrollW <= clientW）；收缩态下 ::after 的 -3px 会让 scrollW=clientW+2
 * 凭空造出滚动条，此谓词必红。内容真溢出时才允许滚动。
 */
function noGhostScrollbar(g) {
  if (g.innerW === null || g.innerScrollW === null || g.contentSpan === null || g.epAvailable === null) return false
  const contentFits = g.contentSpan < g.epAvailable - 8
  if (!contentFits) return true // 真溢出，允许横向滚动
  return g.innerScrollW <= g.innerW
}

function teeth() {
  const panel = read('tauri-shell/src/components/TgPanel.tsx')
  const ctx = read('tauri-shell/src/shell/ContextBar.tsx')
  const css = read('tauri-shell/src/styles.css')
  const tgFilter = read('tauri-shell/src/components/TgFilterPanel.tsx')
  const rows = Array.from({ length: 1000 }, (_, i) => i)
  // 真反向：把当前源码的关键串改坏，检查判据谓词是否变红
  ok('TEETH 当前源码通过监控截断判据', panel.includes('windowRows(monitoredRows'))
  const mutantPanel = panel.replace('windowRows(monitoredRows, monitorVisible)', 'monitoredRows')
  ok('TEETH 变异后监控截断消失', !mutantPanel.includes('windowRows(monitoredRows') && mutantPanel !== panel)
  const mutantCtx = ctx.replace('formatTgHistoryCount(doneCount)', 'doneCount')
  ok('TEETH 变异后徽标封顶消失', !mutantCtx.includes('formatTgHistoryCount(doneCount)') && mutantCtx !== ctx)
  const mutantCss = css.replace('.tg-workbench-row .tg-compact-hit::after', '.tg-compact-hit::after-x')
  ok('TEETH 变异后命中区作用域消失', !mutantCss.includes('.tg-workbench-row .tg-compact-hit::after') && mutantCss !== css)
  ok('TEETH 纯函数截断反向', mod && mod.windowRows(rows, 100).length === 100 && mod.windowRows(rows, 101).length === 101)
  // BUG-1387/1391 宽度收缩：内层滚动区必须 flex-1 + min-w-0
  const epCls = episodeInnerClass(tgFilter)
  ok('TEETH 当前源码剧集条内层撑满谓词通过', innerFitsBar(epCls), epCls || '未找到内层 div')
  const noFlex = tgFilter.replace(epCls, epCls.replace(/\bflex-1\b/, ''))
  ok('TEETH 变异后去掉 flex-1 撑满谓词必红', !innerFitsBar(episodeInnerClass(noFlex)) && noFlex !== tgFilter)
  const noMinW = tgFilter.replace(epCls, epCls.replace(/\bmin-w-0\b/, ''))
  ok('TEETH 变异后去掉 min-w-0 撑满谓词必红', !innerFitsBar(episodeInnerClass(noMinW)) && noMinW !== tgFilter)
  // BUG-1387 四次报「内容没撑满却出滚动条」：喂旧 bin 收缩态实测几何，虚假滚动条谓词必红
  const ghost = { innerW: 211, innerScrollW: 213, epAvailable: 936, contentSpan: 211 }
  const stretched = { innerW: 936, innerScrollW: 936, epAvailable: 936, contentSpan: 211 }
  ok('TEETH 旧收缩态（scrollW=clientW+2）虚假滚动条必红', !noGhostScrollbar(ghost))
  ok('TEETH 撑满态（无溢出）无虚假滚动条必绿', noGhostScrollbar(stretched))
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const endpoints = require('./_lib_endpoints.cjs')
  const ep = await endpoints.resolve()
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', settleMs: 1200, timeout: 90000, attempts: 3 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-panel-root"]'), { timeout: 30000 })

    // L1 按钮仍在标题栏
    const buttons = await page.evaluate(() => {
      const header = document.querySelector('[data-testid="context-bar-header"]')
      return {
        monitor: !!header && !!header.querySelector('[data-testid="tg-monitor-menu"]'),
        history: !!header && !!header.querySelector('[data-testid="tg-history-menu"]'),
      }
    })
    ok('L1 真栈监控按钮仍在标题栏', buttons.monitor, JSON.stringify(buttons))
    ok('L1 真栈历史按钮仍在标题栏', buttons.history, JSON.stringify(buttons))

    // L2 打开监控面板：列表有滚动、行数 ≤100、显示更多存在（大数据时）
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]').click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-list"]'), { timeout: 15000 })
    const mon = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="tg-monitor-list"]')
      return {
        overflow: getComputedStyle(list).overflowY,
        rows: document.querySelectorAll('[data-testid="tg-monitor-row"]').length,
        more: !!document.querySelector('[data-testid="tg-monitor-show-more"]'),
        total: document.querySelector('[data-testid="tg-monitor-show-more"]')?.getAttribute('data-total') || null,
      }
    })
    ok('L2 真栈监控列表可滚动', mon.overflow === 'auto' || mon.overflow === 'scroll', JSON.stringify(mon))
    if (mon.rows === 0 && !mon.more) {
      console.log('SKIP L2 真栈监控无数据（dev 栈 tg_running=None），容量由纯函数+静态判据承担')
    } else {
      ok('L2 真栈监控首屏 ≤100 行', mon.rows <= 100, JSON.stringify(mon))
      ok('L2 真栈监控显示更多按总量出现', mon.more ? Number(mon.total) > 100 : true, JSON.stringify(mon))
    }
    // 真点「显示更多」：可见行数按页增加且仍受总量约束
    if (mon.more) {
      const before = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-monitor-row"]').length)
      await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-show-more"]').click())
      await page.waitForTimeout?.(300)
      const after = await page.evaluate(() => ({
        rows: document.querySelectorAll('[data-testid="tg-monitor-row"]').length,
        total: Number(document.querySelector('[data-testid="tg-monitor-show-more"]')?.getAttribute('data-total') || 0),
      }))
      ok('L2 真栈点显示更多按页增加', after.rows > before && after.rows <= Math.min(before + 100, after.total),
        `${before}→${after.rows}/${after.total}`)
    }
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]').click())

    // L2 历史面板
    await page.evaluate(() => document.querySelector('[data-testid="tg-history-menu"]').click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-history-overlay"]'), { timeout: 15000 })
    const hist = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="tg-history-overlay"] .overflow-y-auto')
      const badge = document.querySelector('[data-testid="tg-history-count"]')
      return {
        rows: document.querySelectorAll('[data-testid="tg-history-row"]').length,
        more: !!document.querySelector('[data-testid="tg-history-show-more"]'),
        total: document.querySelector('[data-testid="tg-history-show-more"]')?.getAttribute('data-total') || null,
        scrollable: list ? getComputedStyle(list).overflowY : null,
        badgeText: badge ? badge.textContent.trim() : null,
        badgeExact: badge ? badge.getAttribute('data-exact') : null,
      }
    })
    ok('L2 真栈历史列表可滚动', hist.scrollable === 'auto' || hist.scrollable === 'scroll', JSON.stringify(hist))
    if (hist.rows === 0 && !hist.more) {
      console.log('SKIP L2 真栈历史无数据，容量由纯函数+静态判据承担')
    } else {
      ok('L2 真栈历史首屏 ≤100 行', hist.rows <= 100, JSON.stringify(hist))
      ok('L2 真栈历史显示更多按总量出现', hist.more ? Number(hist.total) > 100 : true, JSON.stringify(hist))
    }
    if (hist.badgeExact && Number(hist.badgeExact) > 999) {
      ok('L2 真栈徽标封顶 999+', hist.badgeText === '999+', JSON.stringify(hist))
    } else {
      ok('L2 真栈徽标精确值保留', hist.badgeExact === null || hist.badgeText === hist.badgeExact, JSON.stringify(hist))
    }
    await page.evaluate(() => document.querySelector('[data-testid="tg-history-close"]')?.click())

    // L3 订阅节头分隔线上下留白
    const gaps = await page.evaluate(() => {
      const header = document.querySelector('#tg-section-filter')
      const channel = document.querySelector('#tg-section-channels')
      if (!header || !channel) return null
      return {
        above: Math.round(header.getBoundingClientRect().bottom - (document.querySelector('#tg-filter-list-body')?.getBoundingClientRect().bottom ?? header.getBoundingClientRect().bottom)),
        below: Math.round(channel.getBoundingClientRect().top - header.getBoundingClientRect().top),
      }
    })
    ok('L3 真栈订阅节上下留白', !!gaps && gaps.above >= 3 && gaps.below >= 3, JSON.stringify(gaps))

    // L3 筛选工作台几何：点开确定性夹具「红尘之殇」（有剧集槽）进入工作台，
    // 量三行同高、剧集条无纵向滚动、内层滚动区撑满整行可用宽度。
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0, { timeout: 30000 })
    const openedFixture = await page.evaluate(() => {
      const row = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
        .find((r) => (r.textContent || '').includes('红尘之殇'))
      const chip = row?.querySelector('[data-testid="tg-filter-chip"]')
      if (!chip) return false
      chip.click()
      return true
    })
    ok('L3 真栈夹具「红尘之殇」存在', openedFixture)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 30000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-episode-bar"]'), { timeout: 30000 })
    const geo = await page.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const h = (el) => (el ? Math.round(el.getBoundingClientRect().height) : null)
      const ep = q('[data-testid="tg-filter-episode-bar"]')
      const inner = ep && ep.firstElementChild
      const ecs = ep ? getComputedStyle(ep) : null
      return {
        header: h(q('[data-testid="tg-filter-panel"] header')),
        episode: h(ep),
        tools: h(q('[data-testid="tg-filter-list-tools"]')),
        epOverflowY: inner ? getComputedStyle(inner).overflowY : null,
        epScrollH: inner ? inner.scrollHeight : null,
        epClientH: inner ? inner.clientHeight : null,
        epAvailable: ep && ecs ? ep.clientWidth - parseFloat(ecs.paddingLeft) - parseFloat(ecs.paddingRight) : null,
        innerW: inner ? inner.clientWidth : null,
        innerScrollW: inner ? inner.scrollWidth : null,
        innerFlexGrow: inner ? getComputedStyle(inner).flexGrow : null,
        contentSpan: inner && inner.children.length
          ? Math.round(Math.max(...[...inner.children].map((c) => c.getBoundingClientRect().right)) - inner.getBoundingClientRect().left)
          : null,
      }
    })
    ok('L3 真栈三行同高 36–44px',
      geo.header >= 36 && geo.header <= 44
      && (geo.episode === null || (geo.episode >= 36 && geo.episode <= 44))
      && geo.tools >= 36 && geo.tools <= 44
      && (geo.episode === null || Math.abs(geo.header - geo.episode) <= 2)
      && Math.abs(geo.header - geo.tools) <= 2,
      JSON.stringify(geo))
    ok('L3 真栈剧集条无纵向滚动',
      geo.epOverflowY === null
      || (geo.epOverflowY === 'hidden' && geo.epScrollH <= geo.epClientH + 1),
      JSON.stringify(geo))
    ok('L3 真栈剧集条内层滚动区撑满整行可用宽度',
      geo.innerW !== null && geo.epAvailable !== null
      && Math.abs(geo.innerW - geo.epAvailable) <= 2,
      JSON.stringify(geo))
    ok('L3 真栈内容未撑满时不得出现虚假横向滚动条',
      noGhostScrollbar(geo),
      JSON.stringify(geo))
  } finally {
    await browser.close()
  }
}

const mode = process.argv[2]
let run = Promise.resolve()
if (mode === '--self-test') selfTest()
else if (mode === '--teeth') teeth()
else {
  pureCases()
  if (mode === '--live') {
    run = live().catch((e) => { console.error(e); fail += 1 })
  }
}
run.then(() => {
  console.log(`\nBUG-1387 M42 ${mode || 'pure'} ${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
})
