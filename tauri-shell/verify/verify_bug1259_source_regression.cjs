#!/usr/bin/env node
'use strict'
/**
 * BUG-1259 验收（BUG-1262/1264 收敛后口径）：
 * 主版本查看动作默认可见；库 size=null 时按落盘字节回退；媒体来源域功能标记恢复；
 * 剧集详情来源行不再挂 TG 修正归属，也不跨模块导入 TgPanel/TgFilterPanel。
 * 静态判据 + 反向牙齿 + 真栈 CDP。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1259')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES_ID = Number(process.env.BUG1259_SERIES || 967)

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

function staticChecks(srcText, storeText, docsText) {
  check('S1 详情来源行无修正归属入口',
    !srcText.includes('episode-source-reingest') &&
    !srcText.includes('setSourceReingest'),
    `hits=${(srcText.match(/episode-source-reingest/g) || []).length}`)

  check('S2 主版本查看动作不再被更多操作门控',
    /data-testid="episode-source-inline-actions"[\s\S]{0,180}data-collapsed="0"/.test(srcText) &&
    !/data-testid="episode-source-inline-actions"[\s\S]{0,120}style=\{\{ display: episodeActionsOpen/.test(srcText))

  check('S3 功能标记已在媒体来源域恢复',
    /import \{ SourceFunctionMarks \} from '\.\/SourceFunctionMarks'/.test(srcText) &&
    (srcText.match(/<SourceFunctionMarks/g) || []).length === 2 &&
    srcText.includes('itemId={cur.itemId}') &&
    srcText.includes('itemId={s.itemId}'))

  check('S4 媒体详情不导入 TG 域弹窗/规划函数',
    !/from '\.\.\/TgPanel'/.test(srcText) &&
    !/from '\.\.\/TgFilterPanel'/.test(srcText) &&
    !srcText.includes('FilterCacheDialog') &&
    !srcText.includes('planReingestByKind') &&
    !srcText.includes('planReingestLandingFromChoice'))

  check('S5 文件大小库快照→落盘字节单一回退',
    /pub async fn effective_item_size\(/.test(storeText) &&
    /effective_item_size\(&lib_root, file_path\.as_deref\(\), r\.get\(17\)\?\)\.await/.test(storeText) &&
    /effective_item_size\(&lib_root, file_path\.as_deref\(\), r\.get\(6\)\?\)\.await/.test(storeText) &&
    /bitrate_kbps\(size, r\.get\(6\)\?\)/.test(storeText))

  check('S6 入口/规格台账同步恢复与限缩',
    /`episode-source-reingest`（已退役）/.test(docsText.entries) &&
    /`episode-source-function-marks` \|/.test(docsText.entries) &&
    /BUG-1264/.test(docsText.sources) &&
    /BUG-1263/.test(docsText.tg),
    'entries / feature-media-sources / feature-tg')
}

function teeth() {
  const src = read('tauri-shell/src/components/media/SeriesDetail.tsx')
  const store = read('download-engine/crates/orig-media/src/media.rs')
  const docsText = {
    entries: read('docs/standards/ui-entries.md'),
    sources: read('docs/design/specs/feature-media-sources.md'),
    tg: read('docs/design/specs/feature-tg.md'),
  }
  const mutations = [
    ['装回详情修正归属按钮', () => staticChecks(
      src.replace('                      {/* BUG-1264：功能标记是媒体来源域能力，主源/备用源同口径恢复；',
        '                      <button data-testid="episode-source-reingest" />\n' +
        '                      {/* BUG-1264：功能标记是媒体来源域能力，主源/备用源同口径恢复；'),
      store, docsText), 1],
    ['恢复更多操作门控', () => staticChecks(
      src.replace('data-collapsed="0"\n                    >',
        'data-collapsed="0"\n                      style={{ display: episodeActionsOpen ? \'flex\' : \'none\' }}\n                    >'),
      store, docsText), 2],
    ['恢复跨模块导入', () => staticChecks(
      src.replace("import { cleanTitle } from '../../lib/titleClean'",
        "import { FilterCacheDialog } from '../TgPanel'\nimport { cleanTitle } from '../../lib/titleClean'"),
      store, docsText), 4],
    ['文件大小去掉落盘回退', () => staticChecks(src,
      store.replace(/effective_item_size\(&lib_root, file_path\.as_deref\(\), r\.get\(6\)\?\)\.await/g, 'r.get(6)?'),
      docsText), 5],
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

    const inline = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-inline-actions"]')
      return el
        ? {
          display: getComputedStyle(el).display,
          collapsed: el.getAttribute('data-collapsed'),
          preview: !!el.querySelector('[data-testid="episode-source-preview"]'),
          toggle: !!el.querySelector('[data-testid="episode-source-toggle"]'),
        }
        : null
    })
    check('R1 主版本查看动作默认可见',
      !!inline && inline.display !== 'none' && inline.collapsed === '0' && inline.preview && inline.toggle,
      JSON.stringify(inline))
    await page.screenshot(path.join(SHOTS, '01-primary-actions-visible.png'))

    // BUG-664/675：管理动作在展开态才出现，功能标记必须按真实路径展开后验收。
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-group-head"]'))) {
      throw new Error('source group not opened')
    }
    const marks = await page.evaluate(() =>
      document.querySelectorAll('[data-testid="episode-source-function-marks"], [data-testid="episode-source-alt-function-marks"]').length)
    check('R2 媒体来源域功能标记已恢复', marks >= 1, `marks=${marks}`)

    const qualities = await page.evaluate(() =>
      [...document.querySelectorAll('li[data-item-id]')].map((li) => ({
        id: li.getAttribute('data-item-id'),
        text: li.querySelector('[data-testid="episode-source-quality-alt"]')?.textContent || '',
      })))
    check('R3 备用源展示真实文件大小/码率',
      qualities.some((q) => /\d+(\.\d+)?\s*(KB|MB|GB)/.test(q.text) && /Mbps|kbps/.test(q.text)),
      JSON.stringify(qualities))

    const cross = await page.evaluate(() => ({
      reingest: document.querySelectorAll('[data-testid="episode-source-reingest"], [data-testid="episode-source-reingest-alt"]').length,
      dialog: document.querySelectorAll('[data-testid="tg-filter-cache-dialog"]').length,
      tgView: document.querySelectorAll('[data-testid="episode-source-view-tg"], [data-testid="episode-source-view-tg-alt"]').length,
    }))
    check('R4 详情来源区无 TG 修正归属跨模块入口',
      cross.reingest === 0 && cross.dialog === 0 && cross.tgView > 0,
      JSON.stringify(cross))
    await page.screenshot(path.join(SHOTS, '02-source-domain-actions-only.png'))
  } finally {
    await browser.close()
  }
}

staticChecks(
  read('tauri-shell/src/components/media/SeriesDetail.tsx'),
  read('download-engine/crates/orig-media/src/media.rs'),
  {
    entries: read('docs/standards/ui-entries.md'),
    sources: read('docs/design/specs/feature-media-sources.md'),
    tg: read('docs/design/specs/feature-tg.md'),
  },
)
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
