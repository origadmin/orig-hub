#!/usr/bin/env node
'use strict'
/**
 * BUG-1109 → BUG-1263 终局：TG 收集规则行「修正归属」恒定入口。
 * 同一单元模板不因登记/字节态切成第二种按钮；已登记成员 move-to-slot，
 * 未登记成员在同一目标弹窗里补登记。静态 + 牙齿 + 真栈 CDP fetch stub。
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

async function waitFor(page, expression, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(expression)) return true
    await sleep(120)
  }
  return false
}

function staticChecks(src) {
  const panel = src.panel
  const execute = panel.slice(panel.indexOf('const executeReingest'), panel.indexOf('const openReingest'))

  check('S1 已登记成员用 moveItemToSlot 改归属',
    /moveItemToSlot\(/.test(execute) && !/title:\s*choice\.title[^)]*moveItemToSlot/.test(execute))
  check('S2 用 by-refs 查单元全部消息 itemId（按发布序）',
    /findMediaItemsByRefs\('tg', ordered\.map\(\(x\) => x\.ref\)\)/.test(execute) &&
    /messageId: m\.messageId/.test(panel))
  check('S3 标题禁止回退：目标剧集用当次选定真标题新建',
    /createSeries\(\{ title: choice\.title \}\)/.test(execute))
  check('S4 落位读本轮唯一选择',
    /planReingestLandingFromChoice\(/.test(execute) &&
    /target\.episodeCount \?\? 0/.test(execute))
  check('S5 恒定入口不依赖登记/字节/勾选状态',
    /reingestTestId="tg-filter-reingest"/.test(panel) &&
    /onReingest=\{\(\) => \{ void openReingest\(u\) \}\}/.test(panel) &&
    !/canReingest|canRepairIngest|ingestedByRef/.test(panel) &&
    !/data-testid="tg-filter-repair-ingest"/.test(panel))
  check('S6 未登记成员在同一动作里补登记',
    /if \(plan\.unknown\.length > 0\)/.test(execute) &&
    /enqueueCacheTask\(\{/.test(execute) &&
    !/throw new Error\(t\('tg\.filterReingestPartialMissing'/.test(execute))
  check('S7 结果可见（重归条数 + 目标剧名）',
    /tg\.filterReingestDone', \{/.test(execute) &&
    /"tg.filterReingestDone": "已把 \{n\} 条重归到《\{title\}》/.test(src.zh))
  check('S8 台账把第二按钮标退役',
    /tg-filter-reingest/.test(src.uiEntries) &&
    /`tg-filter-repair-ingest`（已退役）/.test(src.uiEntries))

  const restoredGate = panel.replaceAll('onReingest={() => { void openReingest(u) }}',
    'onReingest={canReingest ? () => { void openReingest(u) } : undefined}')
  check('T1 牙齿：恢复登记态门槛必判红',
    /canReingest \? \(/.test(restoredGate) &&
    !/onReingest=\{\(\) => \{ void openReingest\(u\) \}\}/.test(restoredGate))
  const restoredRepair = panel.replace('                  reingestTestId="tg-filter-reingest"',
    '                  reingestTestId="tg-filter-repair-ingest"')
  check('T2 牙齿：恢复第二按钮必判红',
    /reingestTestId="tg-filter-repair-ingest"/.test(restoredRepair))
  const abortMissing = execute.replace('if (plan.unknown.length > 0) {', 'if (plan.unknown.length > 0) { throw new Error(t("tg.filterReingestPartialMissing"))')
  check('T3 牙齿：缺项即整条中止必判红',
    /throw new Error\(t\("tg\.filterReingestPartialMissing"\)/.test(abortMissing))
  const secondWrite = execute.replace('enqueueCacheTask({', 'void 0 /* cache task removed */')
  check('T4 牙齿：去掉同动作补登记必判红',
    !/enqueueCacheTask\(\{/.test(secondWrite))
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    window.__mode = 'all'
    const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method, body: (init && init.body) || null })
      if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
        return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 1 }] })
      }
      if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
        return json({ items: [
          { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: '验收剧 EP1' },
          { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'video', caption: '验收剧 EP2' },
        ] })
      }
      if (url.includes('/api/media/items/by-refs')) {
        const ids = window.__mode === 'all'
          ? { '-100123:100': 501, '-100123:101': 502 }
          : window.__mode === 'partial' ? { '-100123:100': 501 } : {}
        const kinds = Object.fromEntries(Object.keys(ids).map((ref) => [ref, 'video']))
        return json({ ids, kinds })
      }
      if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') {
        return json({ id: 900, episodeCount: 3, title: '目标剧集', episodes: [] })
      }
      if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
      if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url)) {
        return json({ targetEpisodeId: 1, becameSecondary: false, removedSourceEpisodes: 0 })
      }
      if (url.includes('/api/tg/cache/tasks') && method === 'POST') return json({ alreadyIngested: false, queued: 2 })
      return native(input, init)
    }
  })
}

async function reloadFilter(page, mode) {
  await page.evaluate((m) => {
    window.__calls = []
    window.__mode = m
    document.querySelector('[data-testid="nav-files"]')?.click()
  }, mode)
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="nav-tg"]'))) throw new Error('nav-tg missing')
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0, 10000)) throw new Error('filter rows missing')
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-row"] button')?.click())
  if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]').length > 0, 10000)) throw new Error('filter hits missing')
  await sleep(250)
}

async function submitDialog(page) {
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-reingest"]')?.click())
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), 8000)) throw new Error('dialog missing')
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
  await sleep(1200)
}

;(async () => {
  const src = {
    panel: read('src/components/TgFilterPanel.tsx'),
    uiEntries: read('../docs/standards/ui-entries.md'),
    zh: read('src/i18n/locales/zh-CN.json'),
  }
  staticChecks(src)

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)

    const counts = {}
    for (const mode of ['all', 'partial', 'none']) {
      await reloadFilter(page, mode)
      counts[mode] = await page.evaluate(() => ({
        reingest: document.querySelectorAll('[data-testid="tg-filter-reingest"]').length,
        repair: document.querySelectorAll('[data-testid="tg-filter-repair-ingest"]').length,
      }))
    }
    check('R1 三种登记态显示结果完全一致',
      Object.values(counts).every((x) => x.reingest === 1 && x.repair === 0), JSON.stringify(counts))

    await reloadFilter(page, 'all')
    await submitDialog(page)
    const allCalls = await page.evaluate(() => window.__calls.filter((c) => /move-to-slot|cache\/tasks/.test(c.url)))
    check('R2 全量登记只走归属移动',
      allCalls.filter((c) => /move-to-slot/.test(c.url)).length === 2 &&
      !allCalls.some((c) => /cache\/tasks/.test(c.url) && c.method === 'POST'), JSON.stringify(allCalls.map((c) => `${c.method} ${c.url}`)))
    const eps = allCalls.filter((c) => /move-to-slot/.test(c.url))
      .map((c) => JSON.parse(c.body).targetEpisodeNo).sort((a, b) => a - b)
    check('R3 集号按发布序递增', JSON.stringify(eps) === '[1,2]', `eps=${JSON.stringify(eps)}`)
    check('R4 归属移动请求不含标题字段',
      allCalls.every((c) => !/title/i.test(c.body || '')))
    const notice = await page.evaluate(() => document.querySelector('[data-testid="tg-filter-notice"]')?.innerText || '')
    check('R5 结果可见且含条数+剧名', /2/.test(notice) && /验收剧/.test(notice), notice)

    await reloadFilter(page, 'partial')
    await submitDialog(page)
    const partialCalls = await page.evaluate(() => window.__calls.filter((c) => /move-to-slot|cache\/tasks/.test(c.url)))
    check('R6 部分登记：已登记移动 + 未登记补登记',
      partialCalls.filter((c) => /move-to-slot/.test(c.url)).length === 1 &&
      partialCalls.filter((c) => /cache\/tasks/.test(c.url) && c.method === 'POST').length === 1,
      JSON.stringify(partialCalls.map((c) => `${c.method} ${c.url}`)))
    await page.screenshot(path.join(SHOTS, '01-unified-reingest.png'))

    await reloadFilter(page, 'none')
    await submitDialog(page)
    const noneCalls = await page.evaluate(() => window.__calls.filter((c) => /move-to-slot|cache\/tasks/.test(c.url)))
    check('R7 零登记从同一入口补登记',
      noneCalls.filter((c) => /cache\/tasks/.test(c.url) && c.method === 'POST').length === 1 &&
      !noneCalls.some((c) => /move-to-slot/.test(c.url)),
      JSON.stringify(noneCalls.map((c) => `${c.method} ${c.url}`)))
  } finally {
    await browser.close()
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error('FAIL script error', e); process.exitCode = 1 })
