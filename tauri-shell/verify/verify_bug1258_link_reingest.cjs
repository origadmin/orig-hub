#!/usr/bin/env node
'use strict'
/**
 * BUG-1258 入口 + BUG-1263 恒定判据：TG 链接卡必须保留「修正归属」出口，
 * 且它属于 TG ref/组，恒定显示，不因登记态或字节态出现第二种模板结果。
 *
 * 静态核白名单 / 恒定渲染 / 同一写路径；真栈 CDP 用桩预览 + 桩 by-refs
 * 打开链接卡，捕获从按钮到目标弹窗再到 move-to-slot 的真实 wire。
 * 反向证伪：删按钮或恢复登记态门槛，静态判据必须 FAIL。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.resolve(__dirname, '../../verify_shots/bug1258')
fs.mkdirSync(SHOTS, { recursive: true })

const APP = 'http://127.0.0.1:5180/'
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn)) return true
    await sleep(150)
  }
  return false
}

function staticChecks() {
  const panel = read('src/components/TgPanel.tsx')
  const spec = read('src/components/tg/TgCardSpec.tsx')
  const feature = read('../docs/design/specs/feature-tg.md')
  const entries = read('../docs/standards/ui-entries.md')
  const cardRule = read('../docs/rules/tg-card-standard.md')

  check('S1 链接卡渲染修正归属且 testid 唯一',
    /reingestTestId="tg-link-reingest"/.test(panel) &&
    /TgCardReingestButton/.test(read('src/components/tg/TgMediaCard.tsx')) &&
    /label=\{t\('tg\.filterReingest'\)\}/.test(read('src/components/tg/TgMediaCard.tsx')))
  check('S2 入口绑定 TG ref/组，恒定渲染，不受登记/字节态驱动',
    /onReingest=\{\(\) => \{/.test(panel) &&
    !/ingestedCountByUrl/.test(panel) &&
    !/findMediaItemIdsByRefs/.test(panel) &&
    !/downloaded \? onReingest/.test(panel) &&
    !/\{onReingest \? \(/.test(panel))
  check('S3 写路径复用 A 面纯函数；未登记成员在同一目标补登记',
    /planReingestByKind\(/.test(panel) &&
    /planReingestLandingFromChoice\(/.test(panel) &&
    /moveItemToSlot\(/.test(panel) &&
    /plan\.unknown\.length > 0/.test(panel) &&
    /enqueueCacheTask\(\{/.test(panel.slice(panel.indexOf('const onLinkReingest'),
      panel.indexOf('const onAlbumCancel'))))
  check('S4 弹窗一次选择，仍用 reingest intent',
    /chooseIngestTitle\(title, ordered\.length, groups, 'reingest'\)/.test(panel) &&
    /props\.intent === 'reingest'/.test(read('src/components/TgPanel.tsx')))
  check('S5 文案/动作白名单/入口登记已同步',
    /"tg\.filterReingest": "修正归属"/.test(read('src/i18n/locales/zh-CN.json')) &&
    /'reingest'\]/.test(spec) &&
    /`tg-link-reingest`/.test(entries) &&
    /`reingest`/.test(cardRule) &&
    /BUG-1263/.test(feature))

  const noButton = panel.replace('reingestTestId="tg-link-reingest"',
    'reingestTestId="tg-link-reingest-removed"')
  check('T1 牙齿：删掉链接卡按钮后 S1 必红',
    !/reingestTestId="tg-link-reingest"/.test(noButton))
  const oldGate = panel.replace('onReingest={() => {',
    'onReingest={p.item.downloaded ? () => {')
  check('T2 牙齿：恢复字节态门槛后 S2 必红',
    /p\.item\.downloaded \? \(/.test(oldGate) &&
    !/onReingest=\{\(\) => \{/.test(oldGate))
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    const json = (b, status = 200) => new Response(JSON.stringify(b), {
      status,
      headers: { 'content-type': 'application/json' },
    })
    const preview = {
      chatId: -100123,
      messageId: 100,
      title: 'BUG1258 来源频道',
      username: 'bug1258',
      hasThumb: false,
      url: 'https://t.me/bug1258/100',
      item: { id: 100, type: 'video', caption: 'BUG1258 第一集 EP1', downloaded: true, groupId: 'g1258' },
      album: [
        { id: 100, type: 'video', caption: 'BUG1258 第一集 EP1', downloaded: true, groupId: 'g1258' },
        { id: 101, type: 'video', caption: 'BUG1258 第二集 EP2', downloaded: true, groupId: 'g1258' },
      ],
    }
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method, body: (init && init.body) || null })
      if (url.includes('/api/tg/monitor/search') && method === 'GET') {
        return json({ items: [{
          id: 9001,
          chatId: -100999,
          messageId: 9001,
          caption: 'BUG1258 转发：https://t.me/bug1258/100',
          type: 'video',
          date: 1764700000,
          downloaded: true,
        }] })
      }
      if (url.includes('/api/tg/link') && method === 'GET') return json({ preview })
      if (url.includes('/api/media/items/by-refs')) {
        return json({
          ids: { '-100123:100': 501, '-100123:101': 502 },
          kinds: { '-100123:100': 'video', '-100123:101': 'video' },
        })
      }
      if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') {
        return json({ id: 900, title: 'BUG1258 目标剧', episodeCount: 0, episodes: [] })
      }
      if (url.includes('/api/media/series') && method === 'POST') return json({ id: 900 })
      if (/\/api\/media\/item\/\d+\/move-to-slot/.test(url) && method === 'POST') {
        return json({ targetEpisodeId: 770, becameSecondary: false, removedSourceEpisodes: 0 })
      }
      return native(input, init)
    }
  })
}

async function runLive() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-global-search-input"]'))) {
      throw new Error('TG global search input not found')
    }
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-global-search-input"]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, 'BUG1258')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-hit-row"]').length > 0, 12000)) {
      throw new Error('global search rows not rendered')
    }
    await page.evaluate(() => document.querySelector('[data-testid="tg-hit-row"]')?.click())
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-link-embed"]').length > 0, 12000)) {
      throw new Error('link preview not rendered')
    }
    await page.evaluate(() => document.querySelector('[data-testid="tg-link-row"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-link-detail"]'))) {
      throw new Error('link detail not expanded')
    }
    const entry = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-link-reingest"]')
      return {
        exists: !!el,
        visible: !!el && getComputedStyle(el).display !== 'none',
        text: el ? el.innerText.trim() : null,
      }
    })
    check('R1 已登记链接卡可见修正归属', entry.exists && entry.visible && entry.text === '修正归属', JSON.stringify(entry))
    await page.screenshot(path.join(SHOTS, '01-link-reingest-entry.png'))

    await page.evaluate(() => document.querySelector('[data-testid="tg-link-reingest"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))) {
      throw new Error('reingest dialog not opened')
    }
    const dialog = await page.evaluate(() => ({
      title: document.querySelector('[data-testid="tg-filter-cache-title"]')?.innerText || '',
      addRule: document.querySelectorAll('[data-testid="tg-filter-cache-add-rule-row"]').length,
    }))
    check('R2 复用重归弹窗且不建收集规则',
      /修正已入库条目的归属剧集/.test(dialog.title) && dialog.addRule === 0,
      JSON.stringify(dialog))

    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(1400)
    const calls = await page.evaluate(() => window.__calls)
    const byRefs = calls.filter((c) => c.url.includes('/api/media/items/by-refs'))
    const byRefsText = decodeURIComponent(byRefs.map((c) => c.url).join(' '))
    const moves = calls.filter((c) => /\/api\/media\/item\/\d+\/move-to-slot/.test(c.url))
    check('R3 登记态按 by-refs 真源查询',
      byRefs.length > 0 && byRefs.every((c) => c.url.includes('source=tg')) &&
      byRefsText.includes('-100123:100') && byRefsText.includes('-100123:101'),
      `calls=${byRefs.length} urls=${byRefsText}`)
    check('R4 两条已登记视频各重归一次',
      moves.length === 2, `moves=${moves.length}`)
    check('R5 重归请求不含标题字段（禁回写标题）',
      moves.length > 0 && moves.every((c) => !/title/i.test(c.body || '')),
      moves.map((c) => c.body).join(' | '))
    const seasons = moves.map((c) => JSON.parse(c.body).targetSeason)
    const eps = moves.map((c) => JSON.parse(c.body).targetEpisodeNo).sort((a, b) => a - b)
    check('R6 显式落位按弹窗选择逐条生效',
      seasons.length === 2 && seasons.every((s) => s === 1) && JSON.stringify(eps) === '[1,2]',
      `seasons=${seasons} eps=${eps}`)
    await page.screenshot(path.join(SHOTS, '02-link-reingest-done.png'))
  } finally {
    await browser.close()
  }
}

staticChecks()
runLive().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
