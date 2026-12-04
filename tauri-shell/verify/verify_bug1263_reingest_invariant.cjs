#!/usr/bin/env node
'use strict'
/**
 * BUG-1263 验收：修正归属属于 TG 域、绑定 TG ref/组，恒定显示。
 * 同一模板不得因登记态/字节态出现两种显示结果；未登记成员在同一写路径补登记。
 * 静态 + 牙齿 + 真栈 CDP（三种登记态 DOM 对照与 wire）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1263')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeoutMs = 10000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}

function staticChecks(d) {
  const filter = d.filter
  const panel = d.panel
  const detail = d.detail
  const execute = filter.slice(filter.indexOf('const executeReingest'), filter.indexOf('const openReingest'))

  check('S1 规则行恒定渲染唯一修正归属入口',
    /reingestTestId="tg-filter-reingest"/.test(filter) &&
    /onReingest=\{\(\) => \{ void openReingest\(u\) \}\}/.test(filter) &&
    !/canReingest|canRepairIngest|ingestedByRef/.test(filter) &&
    !/reingestTestId="tg-filter-repair-ingest"/.test(filter))
  check('S2 链接卡恒定渲染修正归属入口',
    /reingestTestId="tg-link-reingest"/.test(panel) &&
    /onReingest=\{\(\) => \{/.test(panel) &&
    /TgCardReingestButton/.test(d.card) &&
    /onReingest: \(\) => void/.test(d.card) &&
    !/ingestedCountByUrl|findMediaItemIdsByRefs/.test(panel))
  /* BUG-1280 M18 / BUG-1284 M19：未登记成员不再补登记，by-refs 缺失直接中止；
     只有已入库条目走 moveItemToSlot，不新建"空剧集"也不产生半截状态。 */
  check('S3 写路径只改已登记条目，未登记直接中止',
    /findMediaItemsByRefs\('tg', ordered\.map\(\(x\) => x\.ref\)\)/.test(execute) &&
    /planReingestByKind\(/.test(execute) &&
    /moveItemToSlot\(/.test(execute) &&
    /if \(plan\.unknown\.length > 0\)[\s\S]*?throw new Error\(/.test(execute) &&
    !/enqueueCacheTask\(\{/.test(execute))
  check('S4 已登记归属移动不写标题/内容类型',
    /moveItemToSlot\(\s*plan\.videos\[i\]\.id, targetSeriesId/.test(execute) &&
    !/targetTitle|contentType:\s*choice\.contentType[^)]*moveItemToSlot/.test(execute))
  check('S5 媒体详情仍不得导入 TG 域',
    !/from '\.\.\/TgPanel'/.test(detail) &&
    !/from '\.\.\/TgFilterPanel'/.test(detail) &&
    !/episode-source-reingest/.test(detail))
  check('S6 规格与台账写明恒定入口',
    /BUG-1263/.test(d.feature) &&
    /恒定/.test(d.feature) &&
    /`tg-filter-repair-ingest`（已退役）/.test(d.entries))
}

function teeth() {
  const d = {
    filter: read('tauri-shell/src/components/TgFilterPanel.tsx'),
    panel: read('tauri-shell/src/components/TgPanel.tsx'),
    card: read('tauri-shell/src/components/tg/TgMediaCard.tsx'),
    detail: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
    feature: read('docs/design/specs/feature-tg.md'),
    entries: read('docs/standards/ui-entries.md'),
  }
  const mutations = [
    ['规则行恢复登记态门槛', () => staticChecks({ ...d, filter: d.filter.replace('onReingest={() => { void openReingest(u) }}', 'onReingest={canReingest ? () => { void openReingest(u) } : undefined}') }), 1],
    ['链接卡恢复登记态门槛', () => staticChecks({ ...d, panel: d.panel.replace('onReingest={() => {', 'onReingest={p.item.downloaded ? () => {') }), 2],
    ['未登记成员不再补登记', () => staticChecks({ ...d, filter: d.filter.replace('if (plan.unknown.length > 0) {', 'if (false) {') }), 3],
    ['详情重新导入 TG 弹窗', () => staticChecks({ ...d, detail: d.detail.replace("import { cleanTitle } from '../../lib/titleClean'", "import { FilterCacheDialog } from '../TgPanel'\nimport { cleanTitle } from '../../lib/titleClean'") }), 5],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    window.__mode = 'all'
    const json = (b, status = 200) => new Response(JSON.stringify(b), {
      status, headers: { 'content-type': 'application/json' },
    })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method, body: (init && init.body) || null })
      if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
        return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 1 }] })
      }
      if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
        /* BUG-1284 M19：登记态由筛选端点同源带出；不得用 downloaded 冒充。
           all = 全登记，partial = 组内一登记一未登记（整组不可修正），none = 全未登记。 */
        const reg = (id) =>
          window.__mode === 'all' || (window.__mode === 'partial' && id === 100)
        return json({ items: [
          { channelId: -100123, messageId: 100, groupId: 'grp1263', downloaded: true, registered: reg(100), type: 'video', caption: 'BUG1263 EP1' },
          { channelId: -100123, messageId: 101, groupId: 'grp1263', downloaded: true, registered: reg(101), type: 'video', caption: 'BUG1263 EP2' },
        ] })
      }
      if (url.includes('/api/media/items/by-refs')) {
        const ids = window.__mode === 'all'
          ? { '-100123:100': 501, '-100123:101': 502 }
          : window.__mode === 'partial' ? { '-100123:100': 501 } : {}
        const kinds = ids['-100123:100'] ? { '-100123:100': 'video' } : {}
        if (ids['-100123:101']) kinds['-100123:101'] = 'video'
        return json({ ids, kinds })
      }
      if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') {
        return json({ id: 900, episodeCount: 3, title: 'BUG1263 目标剧', episodes: [] })
      }
      if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
      if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url)) {
        return json({ targetEpisodeId: 770, becameSecondary: false, removedSourceEpisodes: 0 })
      }
      if (url.includes('/api/tg/cache/tasks') && method === 'POST') {
        return json({ alreadyIngested: false, queued: 2 })
      }
      return native(input, init)
    }
  })
}

async function reload(page, mode) {
  await page.evaluate((m) => {
    window.__calls = []
    window.__mode = m
    document.querySelector('[data-testid="nav-files"]')?.click()
  }, mode)
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="nav-tg"]'))) throw new Error('nav-tg missing')
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0)) throw new Error('filter rows missing')
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-row"] button')?.click())
  if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]').length > 0)) throw new Error('filter hits missing')
  await sleep(250)
}

async function submit(page) {
  const el = await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-reingest"]'))
  /* M19：未登记单元根本没有修正归属入口 —— 这是正确行为，不是测试故障。 */
  if (!el) return false
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-reingest"]')?.click())
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))) throw new Error('dialog missing')
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
  await sleep(1200)
  return true
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)

    const counts = {}
    for (const mode of ['all', 'partial', 'none']) {
      await reload(page, mode)
      counts[mode] = await page.evaluate(() => ({
        reingest: document.querySelectorAll('[data-testid="tg-filter-reingest"]').length,
        repair: document.querySelectorAll('[data-testid="tg-filter-repair-ingest"]').length,
      }))
    }
    check('R1 已登记单元显示修正归属，未登记不显示（M19 排他）',
      counts.all.reingest === 1 && counts.partial.reingest === 0 &&
      counts.none.reingest === 0 &&
      Object.values(counts).every((x) => x.repair === 0),
      JSON.stringify(counts))
    await page.screenshot(path.join(SHOTS, '01-constant-entry.png'))

    await reload(page, 'none')
    const noneSubmitted = await submit(page)
    const noneCalls = await page.evaluate(() => window.__calls.filter((c) =>
      /cache\/tasks|move-to-slot/.test(c.url)))
    /* BUG-1280 M18 / BUG-1284（2026-12-05 用户裁定）：状态唯一——未入库不得修正，
       入口不再恒定显示，零登记单元点不进弹窗 ⇒ 写路径零调用。
       旧判据「零登记从同一入口补登记」已被明确推翻，装回旧实现必须判红。 */
    check('R2 零登记不进修正路径（M18 状态唯一，写入零调用）',
      !noneSubmitted && !noneCalls.some((c) => c.method === 'POST' && /cache\/tasks|move-to-slot/.test(c.url)),
      JSON.stringify(noneCalls.map((c) => `${c.method} ${c.url}`)))

    await reload(page, 'all')
    await submit(page)
    const allCalls = await page.evaluate(() => window.__calls.filter((c) =>
      /cache\/tasks|move-to-slot/.test(c.url)))
    check('R3 已登记从同一入口只改归属',
      allCalls.filter((c) => /move-to-slot/.test(c.url)).length === 2 &&
      !allCalls.some((c) => /cache\/tasks/.test(c.url) && c.method === 'POST'),
      JSON.stringify(allCalls.map((c) => `${c.method} ${c.url}`)))
  } finally {
    await browser.close()
  }
}

staticChecks({
  filter: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  panel: read('tauri-shell/src/components/TgPanel.tsx'),
  card: read('tauri-shell/src/components/tg/TgMediaCard.tsx'),
  detail: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
  feature: read('docs/design/specs/feature-tg.md'),
  entries: read('docs/standards/ui-entries.md'),
})
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
