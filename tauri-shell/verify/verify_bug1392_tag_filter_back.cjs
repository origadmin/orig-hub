#!/usr/bin/env node
'use strict'
/**
 * BUG-1392：媒体库「点 #标签 → 下钻详情 → 返回」后标签 chip 与清除入口丢失、内容锁死。
 *
 * 真源 activeTagId（MediaLibraryPanel）与镜像 useFilesSearch.chips 之间靠推送 effect
 * 单向同步；FilesGlobalSearch 下钻卸载时无条件清镜像，而推送 effect 不含 view 依赖，
 * 返回时不回填 ⇒ 标签丢失但内容仍锁在过滤子集。
 *
 * Run: node tauri-shell/verify/verify_bug1392_tag_filter_back.cjs [--self-test|--teeth|--live]
 * Exit: 0 = 全绿；1 = 有断言失败。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

/** 面板 chips 推送 effect 的 body 与依赖列表（含前置 view 守卫）。 */
function pushEffect(src) {
  const rx = /useEffect\(\(\) => \{([\s\S]*?)\}, \[([^\]]+)\]\)/g
  let m
  while ((m = rx.exec(src))) {
    if (m[1].includes('const chips: FilterChip[] = []')) {
      return { body: m[1], deps: m[2].split(',').map((s) => s.trim()) }
    }
  }
  return null
}
/** FilesGlobalSearch 卸载 cleanup 的 body（含 [] 后的逗号，容忍多行）。 */
function unmountBody(src) {
  const m = src.match(/useEffect\(\s*\(\)\s*=>\s*\(\)\s*=>\s*\{([\s\S]*?)\},\s*\[\],\s*\)/)
  return m ? m[1] : ''
}
/** 判据谓词：卸载 cleanup 是否双写 chips。 */
const unmountWritesChips = (src) => unmountBody(src).includes('setChips')

/* ---------- L2 结构：chips 单一写入出口 + 返回回填门控 ---------- */
function staticSource() {
  const panel = read('tauri-shell/src/components/MediaLibraryPanel.tsx')
  const search = read('tauri-shell/src/shell/FilesGlobalSearch.tsx')
  const eff = pushEffect(panel)
  ok('L2 面板 chips 推送 effect 存在', !!eff)
  ok('L2 推送 effect 依赖含 view（下钻往返触发回填）', !!eff && eff.deps.includes('view'),
    eff ? eff.deps.join(',') : 'missing')
  ok('L2 推送 effect 在 detail 视图推空、不残留标签',
    !!eff && /if\s*\(\s*view\s*===\s*'seriesDetail'/.test(eff.body))
  ok('L2 FilesGlobalSearch 卸载只清 input/committed，不写 chips（单一写入出口）',
    !!unmountBody(search) && !unmountWritesChips(search), unmountBody(search).replace(/\s+/g, ' ').trim())
}

/* ---------- L3 反向牙齿 ---------- */
function teeth() {
  const panel = read('tauri-shell/src/components/MediaLibraryPanel.tsx')
  const search = read('tauri-shell/src/shell/FilesGlobalSearch.tsx')
  const eff = pushEffect(panel)
  ok('TEETH 当前源码推送 effect 含 view', !!eff && eff.deps.includes('view'),
    eff ? eff.deps.join(',') : 'missing')
  // 仅在 chips effect 自己的依赖数组里去掉 view，避免误伤其他 effect
  const depLine = eff ? `[${eff.deps.join(', ')}]` : ''
  const mutant = eff
    ? panel.replace(depLine, `[${eff.deps.filter((d) => d !== 'view').join(', ')}]`)
    : panel
  const eff2 = pushEffect(mutant)
  ok('TEETH 变异后去掉 view 依赖必红', !!eff2 && !eff2.deps.includes('view') && mutant !== panel)
  ok('TEETH 当前源码卸载不双写 chips', !unmountWritesChips(search))
  const injected = search.replace(
    /(useEffect\(\s*\(\)\s*=>\s*\(\)\s*=>\s*\{\s*useFilesSearch\.getState\(\)\.clear\(\)\s*\n)/,
    '$1      useFilesSearch.getState().setChips([], null)\n',
  )
  ok('TEETH 变异注入卸载双写 chips 必被检出', injected !== search && unmountWritesChips(injected))
}

/* ---------- L1 真 DOM 行为 ---------- */
async function live() {
  const cdp = require('./lib/cdp.cjs')
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { timeout: 60000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-series"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]').click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 30000 })
    await sleep(500)

    const snap = () => page.evaluate(() => ({
      chips: [...(document.querySelectorAll('[data-testid="files-search-chips"] [data-chip]') || [])]
        .map((n) => (n.textContent || '').trim().replace(/\s+/g, '')),
      cards: document.querySelectorAll('[data-testid="series-card"]').length,
      hasClear: !!document.querySelector('[data-testid="files-global-search-clear"]'),
      hasBack: !!document.querySelector('[data-testid="series-back"]'),
      hasWall: !!document.querySelector('[data-testid="series-wall-scroll"]'),
    }))

    const base = await snap()
    ok('L0 全量剧集墙有卡片、无筛选', base.cards > 0 && base.chips.length === 0, JSON.stringify(base))

    const clickedTag = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="tag-token"]')
      if (!t) return null
      const title = (t.getAttribute('title') || '').trim()
      t.click()
      return title.replace(/^#/, '')
    })
    await sleep(1000)
    const afterTag = await snap()
    ok('L1 点 #标签 → chips 出现 + 卡片收敛 + 清除 X 存在',
      !!clickedTag && afterTag.chips.includes(clickedTag) && afterTag.cards < base.cards && afterTag.hasClear,
      `tag=${clickedTag} ${JSON.stringify(afterTag)}`)

    await page.evaluate(() => document.querySelector('[data-testid="series-card"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-back"]'), { timeout: 30000 })
    await sleep(600)
    const inDetail = await snap()
    ok('L2 下钻进详情', inDetail.hasBack && !inDetail.hasWall, JSON.stringify(inDetail))

    await page.evaluate(() => document.querySelector('[data-testid="series-back"]').click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-wall-scroll"]'), { timeout: 30000 })
    await sleep(1000)
    const afterBack = await snap()
    ok('L3 返回后标签 chip 恢复、清除入口存在、内容仍等于过滤子集（不锁死）',
      afterBack.chips.includes(clickedTag) && afterBack.hasClear && afterBack.cards === afterTag.cards,
      `want_tag=${clickedTag} want_cards=${afterTag.cards} got=${JSON.stringify(afterBack)}`)

    await page.evaluate(() => document.querySelector('[data-testid="files-global-search-clear"]')?.click())
    await sleep(1000)
    const afterClear = await snap()
    ok('L4 点清除 X 恢复全量内容',
      afterClear.chips.length === 0 && afterClear.cards === base.cards,
      `want_cards=${base.cards} got=${JSON.stringify(afterClear)}`)
  } finally {
    await browser.close().catch(() => {})
  }
}

const mode = process.argv[2]
let run = Promise.resolve()
if (mode === '--self-test') {
  ok('SELF 判据可加载', typeof staticSource === 'function')
} else if (mode === '--teeth') {
  teeth()
} else {
  staticSource()
  if (mode === '--live') run = live().catch((e) => { console.error(e); fail += 1 })
}
run.then(() => {
  console.log(`\nBUG-1392 ${mode || 'static'} ${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
})
