#!/usr/bin/env node
'use strict'
/**
 * BUG-1259 验收：剧集详情来源区严重回退修复。
 *
 * 覆盖：主版本查看动作默认可见；库 size=null 时按落盘字节回退展示；
 * 来源行移除「功能标记」；TG 来源恢复「修正归属」并复用唯一 move-to-slot 写路径。
 * 静态判据 + 反向牙齿 + 真栈 CDP（真实详情 GET + 捕获写 wire）。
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

function staticChecks(srcText, mediaText, storeText, docsText) {
  check('S1 主/备来源行各有唯一修正归属入口',
    (srcText.match(/data-testid="episode-source-reingest"/g) || []).length === 1 &&
    (srcText.match(/altSourceTestId\('episode-source-reingest'\)/g) || []).length === 1,
    `primary=${(srcText.match(/data-testid="episode-source-reingest"/g) || []).length}`)

  check('S2 主版本查看动作不再被更多操作门控',
    /data-testid="episode-source-inline-actions"[\s\S]{0,180}data-collapsed="0"/.test(srcText) &&
    !/data-testid="episode-source-inline-actions"[\s\S]{0,120}style=\{\{ display: episodeActionsOpen/.test(srcText))

  check('S3 功能标记已从来源行退役',
    !srcText.includes('SourceFunctionMarks') &&
    !srcText.includes('episode-source-function-marks'))

  check('S4 修正归属复用同一弹窗与 move-to-slot 写路径',
    /<FilterCacheDialog[\s\S]{0,400}intent="reingest"/.test(srcText) &&
    /planReingestByKind\(/.test(srcText) &&
    /planReingestLandingFromChoice\(/.test(srcText) &&
    /moveItemToSlot\(\s*plan\.videos\[0\]\.id/.test(srcText))

  check('S5 写路径不拼标题/内容类型',
    /moveItemToSlot\([\s\S]{0,260}\}\)/.test(srcText) &&
    !/patchMediaItem\([\s\S]{0,120}title/.test(srcText.slice(srcText.indexOf('const submitSourceReingest'), srcText.indexOf('const reingestGroupOf'))))

  check('S6 文件大小库快照→落盘字节单一回退',
    /pub async fn effective_item_size\(/.test(storeText) &&
    /effective_item_size\(&lib_root, file_path\.as_deref\(\), r\.get\(17\)\?\)\.await/.test(storeText) &&
    /effective_item_size\(&lib_root, file_path\.as_deref\(\), r\.get\(6\)\?\)\.await/.test(storeText) &&
    /bitrate_kbps\(size, r\.get\(6\)\?\)/.test(storeText))

  check('S7 入口/规格台账同步',
    /`episode-source-reingest`/.test(docsText.entries) &&
    /BUG-1259/.test(docsText.sources) &&
    /BUG-1259/.test(docsText.tg),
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
  const media = read('tauri-shell/src/api/media.ts')
  const mutations = [
    ['删掉修正归属按钮', () => staticChecks(
      src.replace('data-testid="episode-source-reingest"', 'data-testid="episode-source-reingest-removed"'),
      media, store, docsText), 1],
    ['恢复更多操作门控', () => staticChecks(
      src.replace('data-collapsed="0"\n                    >',
        'data-collapsed="0"\n                      style={{ display: episodeActionsOpen ? \'flex\' : \'none\' }}\n                    >'),
      media, store, docsText), 2],
    ['文件大小去掉落盘回退', () => staticChecks(src, media,
      store.replace(/effective_item_size\(&lib_root, file_path\.as_deref\(\), r\.get\(6\)\?\)\.await/g, 'r.get(6)?'),
      docsText), 6],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    // 恢复全局失败计数，牙齿只关心被指定判据是否翻转。
    fail = before
  }
}

async function installWireProbe(page) {
  await page.evaluate((sid) => {
    const native = window.fetch.bind(window)
    window.__bug1259Calls = []
    const json = (b) => new Response(JSON.stringify(b), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__bug1259Calls.push({ url, method, body: (init && init.body) || null })
      // 真栈详情 GET 原样取回，只把库里 size=null 的那条按落盘字节补上：
      // 引擎侧回退由 Rust 单测 + 静态判据覆盖，UI 验收只关心它消费单一派生值。
      if (url.includes(`/api/media/series/${sid}`) && method === 'GET') {
        const r = await native(input, init)
        const j = await r.json()
        for (const ep of j.episodes || []) {
          for (const s of ep.sources || []) {
            if (s.itemId === 2186 && !(s.size > 0)) {
              s.size = 129440981
              s.bitrateKbps = 1361
            }
          }
        }
        return json(j)
      }
      if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url) && method === 'POST') {
        return json({ targetEpisodeId: 99001, becameSecondary: false, removedSourceEpisodes: 0 })
      }
      return native(input, init)
    }
  }, SERIES_ID)
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installWireProbe(page)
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

    const marks = await page.evaluate(() =>
      document.querySelectorAll('[data-testid="episode-source-function-marks"], [data-testid="episode-source-alt-function-marks"]').length)
    check('R2 来源区不再渲染功能标记', marks === 0, `marks=${marks}`)

    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-group-head"]'))) {
      throw new Error('source group not opened')
    }
    const qualities = await page.evaluate(() =>
      [...document.querySelectorAll('li[data-item-id]')].map((li) => ({
        id: li.getAttribute('data-item-id'),
        text: li.querySelector('[data-testid="episode-source-quality-alt"]')?.textContent || '',
      })))
    check('R3 备用源展示真实文件大小/码率',
      qualities.some((q) => /\d+(\.\d+)?\s*(KB|MB|GB)/.test(q.text) && /Mbps|kbps/.test(q.text)),
      JSON.stringify(qualities))

    const altButton = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-reingest-alt"]')
      return el
        ? {
          display: getComputedStyle(el).display,
          text: el.innerText.trim(),
          count: document.querySelectorAll('[data-testid="episode-source-reingest-alt"]').length,
        }
        : null
    })
    check('R4 备用源唯一修正归属入口可见',
      !!altButton && altButton.display !== 'none' && altButton.text === '修正归属' && altButton.count === 1,
      JSON.stringify(altButton))
    const reingestItemId = await page.evaluate(() =>
      document.querySelector('[data-testid="episode-source-reingest-alt"]')?.closest('li')?.getAttribute('data-item-id'))
    await page.screenshot(path.join(SHOTS, '02-alt-reingest-entry.png'))

    await page.evaluate(() => document.querySelector('[data-testid="episode-source-reingest-alt"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))) {
      throw new Error('reingest dialog not opened')
    }
    const dialog = await page.evaluate(() => ({
      title: document.querySelector('[data-testid="tg-filter-cache-title"]')?.textContent || '',
      addRule: document.querySelectorAll('[data-testid="tg-filter-cache-add-rule-row"]').length,
    }))
    check('R5 复用重归弹窗且不建收集规则',
      /修正已入库条目的归属剧集/.test(dialog.title) && dialog.addRule === 0,
      JSON.stringify(dialog))

    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-cache-series"]').length > 0)) {
      throw new Error('target series list not rendered')
    }
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="tg-filter-cache-series"]')
      if (btn && btn.getAttribute('data-selected') !== 'true') btn.click()
    })
    if (!await waitFor(page, () =>
      !!document.querySelector('[data-testid="tg-filter-cache-series"][data-selected="true"]'), 5000)) {
      throw new Error('target series not selected')
    }
    if (!await waitFor(page, () => {
      const el = document.querySelector('[data-testid="tg-filter-cache-submit"]')
      return !!el && !el.disabled
    }, 8000)) throw new Error('reingest submit stayed disabled')
    const submitState = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-cache-submit"]')
      return { disabled: !!el?.disabled, text: el?.innerText || '' }
    })
    check('R5b 重归提交可点', !submitState.disabled, JSON.stringify(submitState))
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(1600)

    const calls = await page.evaluate(() => window.__bug1259Calls)
    const byRefs = calls.filter((c) => c.url.includes('/api/media/items/by-refs'))
    const byRefsText = decodeURIComponent(byRefs.map((c) => c.url).join(' '))
    const moves = calls.filter((c) => /\/api\/media\/item\/\d+\/move-to-slot/.test(c.url) && c.method === 'POST')
    check('R6 登记态按 by-refs 真源查询',
      byRefs.length === 1 && byRefs.every((c) => c.url.includes('source=tg')) &&
      /refs=-?\d+:\d+/.test(byRefsText),
      `calls=${byRefs.length} refs=${byRefsText}`)
    check('R7 精确一条来源重归一次',
      moves.length === 1 && moves[0].url.includes(`/api/media/item/${reingestItemId}/move-to-slot`),
      moves.map((c) => c.url).join(' | '))
    check('R8 move-to-slot 不写标题/contentType',
      moves.length === 1 && !/title|contentType/i.test(moves[0].body || ''),
      moves.map((c) => c.body).join(' | '))
    const body = moves.length === 1 ? JSON.parse(moves[0].body) : {}
    check('R9 落位字段精确',
      body.targetSeriesId > 0 && body.targetSeason >= 1 && body.targetEpisodeNo >= 1,
      JSON.stringify(body))
    await page.screenshot(path.join(SHOTS, '03-reingest-wire-done.png'))
  } finally {
    await browser.close()
  }
}

staticChecks(
  read('tauri-shell/src/components/media/SeriesDetail.tsx'),
  read('tauri-shell/src/api/media.ts'),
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
