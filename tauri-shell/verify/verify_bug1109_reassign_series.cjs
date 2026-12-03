#!/usr/bin/env node
'use strict'
/**
 * BUG-1109（2026-12-03 复报）：TG 收集规则的错误入库单元必须保留纠错出口。
 *
 * 三态：
 *   - 全量/部分登记（ingestedCount > 0）：「修正归属」，部分登记只重归已登记成员并如实报缺项；
 *   - 零登记但有已缓存字节：「修复入库」，复用普通入库提交函数强制下发整组消息；
 *   - 仍缺字节：保持勾选入库路径。
 *
 * 静态 + 反向证伪 + 真栈 CDP fetch stub。旧门槛 `ingestedCount === members.length`
 * 与「缺项即整条中止」都必须判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.resolve(__dirname, '../../verify_shots/bug1109')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = 'http://127.0.0.1:5180/'
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, expression, timeoutMs = 6000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(expression)) return true
    await sleep(120)
  }
  return false
}

async function clickTestId(page, testId) {
  const clicked = await page.evaluate((tid) => {
    const el = document.querySelector(`[data-testid="${tid}"]`)
    if (!el) return false
    el.click()
    return true
  }, testId)
  if (!clicked) throw new Error(`missing testid: ${testId}`)
}

function staticChecks(src) {
  const panel = src.panel
  const confirmBlock = panel.slice(panel.indexOf('const executeReingest'), panel.indexOf('const executeReingest') + 5200)

  check('S1 修正用 moveItemToSlot 而非 enqueueCacheTask 覆写',
    /moveItemToSlot\(/.test(confirmBlock) && !/enqueueCacheTask\(/.test(confirmBlock))
  check('S2 用 by-refs 查单元全部消息 itemId（按发布序）',
    /findMediaItemsByRefs\('tg', ordered\.map\(\(x\) => x\.ref\)\)/.test(confirmBlock) &&
    /messageId: m\.messageId/.test(panel))
  check('S3 标题禁止回退：目标剧集用当次选定真标题新建',
    /createSeries\(\{ title: choice\.title \}\)/.test(confirmBlock) &&
    /moveItemToSlot\(/.test(confirmBlock) &&
    !/title:\s*choice\.title[^)]*moveItemToSlot/.test(confirmBlock))
  check('S4 重归接目标剧集现有最大集号之后',
    /planReingestLandingFromChoice\(/.test(confirmBlock) &&
    /target\.episodeCount \?\? 0/.test(confirmBlock))
  check('S5 登记计数不再被 pickable 清零',
    /const ingestedCount = unitRefs\(u\)\s*\.filter/.test(panel) &&
    !/const ingestedCount = !pickable/.test(panel))
  check('S6 入口三态：>0 修正归属 / 零登记有字节修复入库',
    /const canReingest = !pickable && ingestedCount > 0/.test(panel) &&
    /const canRepairIngest = !pickable && ingestedCount === 0/.test(panel) &&
    /data-testid="tg-filter-reingest"/.test(panel) &&
    /data-testid="tg-filter-repair-ingest"/.test(panel))
  check('S7 部分登记不整条中止，结果如实报缺项',
    /const skippedMissing = plan\.unknown\.length/.test(confirmBlock) &&
    /skippedMissing > 0\s*\?\s*t\('tg\.filterReingestPartialDone'/.test(confirmBlock) &&
    !/if \(plan\.unknown\.length > 0\) \{\s*throw new Error\(t\('tg\.filterReingestPartialMissing'/.test(confirmBlock))
  check('S8 零登记修复复用同一入库提交函数（无第二套 enqueue）',
    /const submitIngest = useCallback\(async \(picked: HitUnit\[\], forceAll = false\)/.test(panel) &&
    /await submitIngest\(\[u\], true\)/.test(panel) &&
    panel.split("data-testid=\"tg-filter-repair-ingest\"").length === 2)
  check('S9 结果可见（重归条数 + 目标剧名）',
    /tg\.filterReingestDone', \{/.test(confirmBlock) &&
    /"tg.filterReingestDone": "已把 \{n\} 条重归到《\{title\}》/.test(src.zh))
  check('S10 新文案已登记（zh/en）',
    /"tg.filterRepairIngest": "修复入库"/.test(src.zh) &&
    /"tg.filterReingestPartialDone"/.test(src.zh) &&
    /"tg.filterRepairIngest"/.test(src.en) &&
    /"tg.filterReingestPartialDone"/.test(src.en))
  check('S11 两个纠错入口已登记台账',
    /tg-filter-reingest/.test(src.uiEntries) && /tg-filter-repair-ingest/.test(src.uiEntries))

  // 反向证伪：旧实现必须全部判红。
  const oldGate = panel.replace(
    /const canReingest = !pickable && ingestedCount > 0/,
    'const canReingest = !pickable && ingestedCount === u.members.length',
  )
  check('T1 牙齿：装回「整组全登记」门槛必判红',
    !/const canReingest = !pickable && ingestedCount > 0/.test(oldGate) &&
    /ingestedCount === u\.members\.length/.test(oldGate.slice(
      oldGate.indexOf('const canReingest'), oldGate.indexOf('const canReingest') + 180)))

  const noRepair = panel.replace(/const canRepairIngest = [^\n]*\n/, 'const canRepairIngest = false\n')
  check('T2 牙齿：删掉零登记修复出口必判红',
    /const canRepairIngest = !pickable && ingestedCount === 0/.test(panel) &&
    !/const canRepairIngest = !pickable && ingestedCount === 0/.test(noRepair))

  const abortPartial = confirmBlock.replace(
    /const skippedMissing = plan\.unknown\.length/,
    'if (plan.unknown.length > 0) throw new Error(t("tg.filterReingestPartialMissing"))\n      const skippedMissing = plan.unknown.length',
  )
  check('T3 牙齿：恢复「缺项即整条中止」必判红',
    /const skippedMissing = plan\.unknown\.length/.test(confirmBlock) &&
    /if \(plan\.unknown\.length > 0\) throw new Error/.test(abortPartial))

  const secondSubmit = panel.replace('await submitIngest([u], true)', 'void enqueueCacheTask({ chatId: u.channelId, messageIds: [] })')
  check('T4 牙齿：零登记修复另起一套 enqueue 必判红',
    /await submitIngest\(\[u\], true\)/.test(panel) &&
    !/await submitIngest\(\[u\], true\)/.test(secondSubmit))
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    window.__byRefsMode = 'all'
    const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method, body: (init && init.body) || null })
      if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
        // BUG-1251：活动列表只显示 newHits>0，桩数据必须落在活动口径。
        return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 1 }] })
      }
      if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
        return json({ items: [
          { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: '验收剧 EP1' },
          { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'video', caption: '验收剧 EP2' },
        ] })
      }
      if (url.includes('/api/media/items/by-refs')) {
        const ids = window.__byRefsMode === 'all'
          ? { '-100123:100': 501, '-100123:101': 502 }
          : window.__byRefsMode === 'partial'
            ? { '-100123:100': 501 }
            : {}
        return json({ ids })
      }
      if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') return json({ id: 900, episodeCount: 3, title: '目标剧集' })
      if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
      if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url)) return json({ targetEpisodeId: 1, becameSecondary: false, removedSourceEpisodes: 0 })
      if (url.includes('/api/tg/cache/tasks') && method === 'POST') return json({ alreadyIngested: false, queued: 2 })
      return native(input, init)
    }
  })
}

async function reloadFilter(page, mode) {
  await page.evaluate((m) => {
    window.__calls = []
    window.__byRefsMode = m
    const files = document.querySelector('[data-testid="nav-files"]'); if (files) files.click()
  }, mode)
  await waitFor(page, () => !!document.querySelector('[data-testid="nav-tg"]'))
  await page.evaluate(() => {
    const tg = document.querySelector('[data-testid="nav-tg"]'); if (tg) tg.click()
  })
  const rowsReady = await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0, 10000)
  if (!rowsReady) throw new Error('filter rows not rendered')
  await page.evaluate(() => {
    const row = document.querySelector('[data-testid="tg-filter-row"] button')
    if (row) row.click()
  })
  await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]').length > 0, 10000)
  await sleep(250)
}

async function submitDialog(page) {
  const dialogReady = await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), 8000)
  if (!dialogReady) throw new Error('cache dialog not opened')
  await clickTestId(page, 'tg-filter-cache-submit')
  await sleep(1200)
}

;(async () => {
  const src = {
    panel: read('src/components/TgFilterPanel.tsx'),
    uiEntries: read('../docs/standards/ui-entries.md'),
    zh: read('src/i18n/locales/zh-CN.json'),
    en: read('src/i18n/locales/en-US.json'),
  }
  staticChecks(src)

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)

    // R1–R5：全量登记仍是原「修正归属」路径。
    await reloadFilter(page, 'all')
    const allEntries = await page.evaluate(() => ({
      reingest: document.querySelectorAll('[data-testid="tg-filter-reingest"]').length,
      repair: document.querySelectorAll('[data-testid="tg-filter-repair-ingest"]').length,
    }))
    check('R1 全量登记显示修正归属且不显示修复入库', allEntries.reingest === 1 && allEntries.repair === 0, JSON.stringify(allEntries))
    await clickTestId(page, 'tg-filter-reingest')
    await submitDialog(page)
    const allCalls = await page.evaluate(() => window.__calls.filter((c) => /by-refs|move-to-slot|series\/900/.test(c.url)))
    const allMoves = allCalls.filter((c) => /move-to-slot/.test(c.url))
    check('R2 全量登记：两条消息各重归一次', allMoves.length === 2, `moves=${allMoves.length}`)
    const eps = allMoves.map((c) => JSON.parse(c.body).targetEpisodeNo).sort((a, b) => a - b)
    // 弹窗未选既有剧时按默认标题新建（本桩标题=验收剧、episodeCount=0），落位从 1 递增。
    check('R3 新建目标剧集时集号递增（1/2）', JSON.stringify(eps) === '[1,2]', `eps=${eps}`)
    check('R4 重归请求不含标题字段（禁止标题回退）',
      allMoves.every((c) => !/title/i.test(c.body || '')))
    const allNotice = await page.evaluate(() => {
      const e = document.querySelector('[data-testid="tg-filter-notice"]'); return e ? e.innerText : null
    })
    check('R5 结果可见且含条数+剧名', !!allNotice && /2/.test(allNotice) && /验收剧/.test(allNotice), allNotice)

    // R6–R8：部分登记仍有修正归属，只重归已登记成员并如实报缺项。
    await reloadFilter(page, 'partial')
    const partialEntries = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-filter-reingest"]').length)
    check('R6 部分登记仍显示修正归属', partialEntries === 1, `buttons=${partialEntries}`)
    await clickTestId(page, 'tg-filter-reingest')
    await submitDialog(page)
    const partialCalls = await page.evaluate(() => window.__calls.filter((c) => /by-refs|move-to-slot/.test(c.url)))
    const partialMoves = partialCalls.filter((c) => /move-to-slot/.test(c.url))
    check('R7 部分登记只重归已登记成员（1 条）', partialMoves.length === 1, `moves=${partialMoves.length}`)
    const partialNotice = await page.evaluate(() => {
      const e = document.querySelector('[data-testid="tg-filter-notice"]'); return e ? e.innerText : null
    })
    check('R8 部分登记结果如实报缺项', !!partialNotice && /1/.test(partialNotice) && /未登记/.test(partialNotice), partialNotice)
    await page.screenshot(path.join(SHOTS, '01-partial-repair.png'))

    // R9–R11：零登记但有已缓存字节，必须给「修复入库」出口。
    await reloadFilter(page, 'none')
    const noneEntries = await page.evaluate(() => ({
      reingest: document.querySelectorAll('[data-testid="tg-filter-reingest"]').length,
      repair: document.querySelectorAll('[data-testid="tg-filter-repair-ingest"]').length,
    }))
    check('R9 零登记已缓存显示修复入库', noneEntries.reingest === 0 && noneEntries.repair === 1, JSON.stringify(noneEntries))
    await clickTestId(page, 'tg-filter-repair-ingest')
    await submitDialog(page)
    const repairCalls = await page.evaluate(() => window.__calls.filter((c) => /cache\/tasks|move-to-slot/.test(c.url)))
    const enqueued = repairCalls.filter((c) => /cache\/tasks/.test(c.url) && c.method === 'POST')
    const movesAfterRepair = repairCalls.filter((c) => /move-to-slot/.test(c.url))
    check('R10 修复入库走同一入库提交函数（整组下发）', enqueued.length === 1, `enqueue=${enqueued.length}`)
    check('R11 修复入库不误走归属移动', movesAfterRepair.length === 0, `moves=${movesAfterRepair.length}`)
    await page.screenshot(path.join(SHOTS, '02-unregistered-repair-entry.png'))
  } finally {
    await browser.close()
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error('FAIL script error', e); process.exitCode = 1 })
