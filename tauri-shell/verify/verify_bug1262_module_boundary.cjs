#!/usr/bin/env node
'use strict'
/**
 * BUG-1262 验收：修正归属只在 TG 域，媒体剧集详情来源行不得跨模块混写。
 * BUG-1264 后媒体域功能标记恢复，但不得因此重新挂 TG 弹窗。
 * 静态 + 牙齿 + 真栈 CDP（详情来源行零 TG 重归入口）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1262')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES_ID = Number(process.env.BUG1262_SERIES || 967)

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeoutMs = 12000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}

function staticChecks(detail, panel, specTg, specSources, entries) {
  check('S1 媒体详情不导入 TG 弹窗/规划函数',
    !/from '\.\.\/TgPanel'/.test(detail) &&
    !/from '\.\.\/TgFilterPanel'/.test(detail) &&
    !detail.includes('FilterCacheDialog') &&
    !detail.includes('planReingestByKind'))

  check('S2 媒体详情来源行无修正归属入口（功能标记允许且应存在）',
    !detail.includes('episode-source-reingest') &&
    !detail.includes('setSourceReingest') &&
    /import \{ SourceFunctionMarks \} from '\.\/SourceFunctionMarks'/.test(detail) &&
    (detail.match(/<SourceFunctionMarks/g) || []).length === 2 &&
    detail.includes('itemId={cur.itemId}') &&
    detail.includes('itemId={s.itemId}'))

  check('S3 TG 弹窗与提交类型不跨模块导出',
    !/export function FilterCacheDialog/.test(panel) &&
    !/export interface IngestChoice/.test(panel))

  check('S4 TG 域内仍保留 A/B 两个纠错入口',
    panel.includes('reingestTestId="tg-link-reingest"') &&
    /reingestTestId="tg-filter-reingest"/.test(read('tauri-shell/src/components/TgFilterPanel.tsx')))

  check('S5 规格与入口台账标注模块边界',
    /BUG-1262/.test(specTg) && /D 面禁入/.test(specTg) &&
    /BUG-1262/.test(specSources) &&
    /`episode-source-reingest`（已退役）/.test(entries))
}

function teeth() {
  const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const panel = read('tauri-shell/src/components/TgPanel.tsx')
  const specTg = read('docs/design/specs/feature-tg.md')
  const specSources = read('docs/design/specs/feature-media-sources.md')
  const entries = read('docs/standards/ui-entries.md')
  const mutations = [
    ['装回跨模块导入', () => staticChecks(
      detail.replace("import { cleanTitle } from '../../lib/titleClean'",
        "import { FilterCacheDialog } from '../TgPanel'\nimport { cleanTitle } from '../../lib/titleClean'"),
      panel, specTg, specSources, entries), 1],
    ['装回详情来源行按钮', () => staticChecks(
      detail.replace('                      {/* BUG-1264：功能标记是媒体来源域能力，主源/备用源同口径恢复；',
        '                      <button data-testid="episode-source-reingest" />\n' +
        '                      {/* BUG-1264：功能标记是媒体来源域能力，主源/备用源同口径恢复；'),
      panel, specTg, specSources, entries), 2],
    ['TG 弹窗重新导出', () => staticChecks(detail,
      panel.replace('function FilterCacheDialog(props: {', 'export function FilterCacheDialog(props: {'),
      specTg, specSources, entries), 3],
    ['删掉 TG 链接卡入口', () => staticChecks(detail,
      panel.replace('reingestTestId="tg-link-reingest"', 'reingestTestId="tg-link-reingest-removed"'),
      specTg, specSources, entries), 4],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    if (!await waitFor(page, () => !!(window).__origPanel?.openSeries, 15000)) {
      throw new Error('__origPanel.openSeries dev hook not available')
    }
    await page.evaluate((sid) => (window).__origPanel.openSeries(sid), SERIES_ID)
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-primary-row"]'), 15000)) {
      throw new Error('series detail source row not rendered')
    }
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-group-head"]'))) {
      throw new Error('source group not opened')
    }
    const state = await page.evaluate(() => ({
      detailReingest: document.querySelectorAll('[data-testid="episode-source-reingest"], [data-testid="episode-source-reingest-alt"]').length,
      tgDialog: document.querySelectorAll('[data-testid="tg-filter-cache-dialog"]').length,
      sourceRow: document.querySelectorAll('[data-testid="episode-source-primary-row"]').length,
    }))
    check('R1 真栈详情来源区无跨模块纠错入口',
      state.sourceRow === 1 && state.detailReingest === 0 && state.tgDialog === 0,
      JSON.stringify(state))
    await page.screenshot(path.join(SHOTS, '01-no-cross-module-entry.png'))
  } finally {
    await browser.close()
  }
}

staticChecks(
  read('tauri-shell/src/components/media/SeriesDetail.tsx'),
  read('tauri-shell/src/components/TgPanel.tsx'),
  read('docs/design/specs/feature-tg.md'),
  read('docs/design/specs/feature-media-sources.md'),
  read('docs/standards/ui-entries.md'),
)
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
