#!/usr/bin/env node
'use strict'
/**
 * BUG-1376：一个内容单元一颗主入库动作 + 普通频道详情水印探测入口。
 * 静态判据 + 纯函数夹具 + 真 DOM；--teeth 验牙。
 * Run: node tauri-shell/verify/verify_bug1376_tg_ingest_watermark_ui.cjs [--teeth]
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(REPO, 'verify_shots', 'bug1376')
const TEETH = process.argv.includes('--teeth')
const STATIC_ONLY = process.env.STATIC_ONLY === '1' || TEETH
fs.mkdirSync(OUT, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function loadSelection() {
  const esbuild = require('esbuild')
  const src = path.join(ROOT, 'src', 'domains', 'tg', 'ingestActionSelection.ts')
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-1376-')), 'selection.cjs')
  esbuild.buildSync({ entryPoints: [src], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out).selectIngestActions
}

function predicates(panel, media, probe) {
  const calls = (panel.match(/selectIngestActions\(/g) || []).length
  return {
    sharedSelector: calls === 2 &&
      /const embedActions = selectIngestActions\(/.test(panel) &&
      /const fixedActions = replacement[\s\S]*?selectIngestActions\(/.test(panel),
    singleExclusive: /embedActions\.single && onIngest && cacheSingle/.test(panel) &&
      /embedActions\.group && onIngestGroup && cacheGroup/.test(panel),
    fixedExclusive: /fixedActions\?\.single && onLinkIngest && replacement\.single/.test(panel) &&
      /fixedActions\?\.group && onLinkIngestGroup && replacement\.group/.test(panel),
    detailProbeSlot: /watermarkProbe\?: ReactNode/.test(media) &&
      /\{watermarkProbe\}/.test(media),
    channelProbe: /<TgWatermarkProbe channelId=\{m\.chatId\} messageId=\{m\.messageId\} \/>/.test(panel),
    probeContract: /probeTgHit\(props\.channelId, props\.messageId\)/.test(probe) &&
      /deriveWatermarkVerdictFromStates\(/.test(probe) &&
      /tg\.watermarkColor\.unconfirmed/.test(probe) &&
      /tg\.probeNoText/.test(probe),
  }
}

function staticChecks() {
  const panel = read('src/components/TgPanel.tsx')
  const media = read('src/components/tg/TgMediaCard.tsx')
  const probe = read('src/components/tg/TgWatermarkProbe.tsx')
  const p = predicates(panel, media, probe)
  check('S1 两处动作都走共享选择器', p.sharedSelector, JSON.stringify(p))
  check('S2 链接卡详情单条与整组互斥', p.singleExclusive)
  check('S3 频道流固定槽单条与整组互斥', p.fixedExclusive)
  check('S4 内容详情有水印探测承载槽', p.detailProbeSlot)
  check('S5 普通频道视频详情挂探测入口', p.channelProbe)
  check('S6 探测组件复用既有端点与 BL15 判定', p.probeContract)

  const select = loadSelection()
  check('P1 单条单元只出缓存入库', JSON.stringify(select({ hasSingle: true, groupSize: 0 })) ===
    JSON.stringify({ single: true, group: false }))
  check('P2 相册单元只出整组入库', JSON.stringify(select({ hasSingle: true, groupSize: 3 })) ===
    JSON.stringify({ single: false, group: true }))
  check('P3 无目标不出入库按钮', JSON.stringify(select({ hasSingle: false, groupSize: 0 })) ===
    JSON.stringify({ single: false, group: false }))

  if (TEETH) {
    const old = (input) => ({ single: !!input.hasSingle, group: (input.groupSize || 0) > 1 })
    check('T1 旧并存选择器在相册夹具必红',
      JSON.stringify(old({ hasSingle: true, groupSize: 3 })) !==
      JSON.stringify(select({ hasSingle: true, groupSize: 3 })))
    const oldPanel = panel
      .replace(/const embedActions = selectIngestActions\(\{[\s\S]*?\}\)\n/, 'const embedActions = { single: true, group: true }\n')
      .replace(/embedActions\.single/g, 'true')
      .replace(/embedActions\.group/g, 'true')
      .replace(/const fixedActions = replacement[\s\S]*?: null/, 'const fixedActions = replacement ? { single: true, group: true } : null')
      .replace(/fixedActions\?\.single/g, 'true')
      .replace(/fixedActions\?\.group/g, 'true')
      .replace('<TgWatermarkProbe channelId={m.chatId} messageId={m.messageId} />', '')
    const q = predicates(oldPanel, media.replace(/\{watermarkProbe\}/, ''), probe.replace('probeTgHit(props.channelId, props.messageId)', ''))
    check('T2 装回旧实现后动作与入口判据必红',
      !q.sharedSelector && !q.singleExclusive && !q.fixedExclusive && !q.channelProbe && !q.probeContract,
      JSON.stringify(q))
    check('T3 未突变源码六项静态判据复绿',
      p.sharedSelector && p.singleExclusive && p.fixedExclusive && p.detailProbeSlot && p.channelProbe && p.probeContract)
  }
  return p
}

function installStub(page) {
  return page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__bug1376 = { calls: [] }
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json' },
    })
    const channel = { id: 424242, channelId: 424242, title: 'BUG1376 普通频道', addedAt: 0, newCount: 1 }
    const video = {
      channelId: 424242, messageId: 9101, caption: 'BUG1376 普通视频', type: 'video',
      hasMedia: true, date: 1765000000, createdAt: 1765000000, downloaded: false,
      mimeType: 'video/mp4', size: 4096,
    }
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = ((init && init.method) || 'GET').toUpperCase()
      window.__bug1376.calls.push({ url, method, body: (init && init.body) || null })
      if (method === 'GET' && /\/api\/tg\/monitor\/channels(?:\?|$)/.test(url)) return json([channel])
      if (method === 'GET' && /\/api\/tg\/monitor\/filters(?:\?|$)/.test(url)) return json([])
      if (method === 'GET' && /\/api\/tg\/monitor\/messages(?:\?|$)/.test(url))
        return json({ items: [video], hasMore: false })
      if (method === 'GET' && /\/api\/tg\/downloaded\/424242(?:\?|$)/.test(url)) return json({ downloaded: {} })
      if (method === 'POST' && /\/api\/tg\/monitor\/probe(?:\?|$)/.test(url)) return json({
        status: 'ok', cached: false, cancelled: false, frames: [], format: null,
        watermark: {
          verdict: 2, ocrOk: true, texts: ['BUG1376 污染台标'],
          listStates: [{ text: 'BUG1376 污染台标', state: 'black' }],
        },
      })
      return native(input, init)
    }
  })
}

async function liveChecks() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 900 })
    await installStub(page)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-menu"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-row"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-bubble-shell"]'), { timeout: 20000 })

    const collapsed = await page.evaluate(() => ({
      single: document.querySelectorAll('[data-testid="bubble-cache-ingest"]').length,
      group: document.querySelectorAll('[data-testid="tg-link-ingest-group"]').length,
    }))
    check('R1 普通单条只有一颗入库按钮',
      collapsed.single === 1 && collapsed.group === 0, JSON.stringify(collapsed))

    await page.evaluate(() => {
      const shell = document.querySelector('[data-testid="tg-bubble-shell"]')
      const toggle = Array.from(shell?.querySelectorAll('button') ?? [])
        .find((b) => b.hasAttribute('aria-expanded'))
      toggle?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-channel-watermark-probe"]'), { timeout: 15000 })
    check('R2 普通频道详情出现水印检测入口', true)

    await page.evaluate(() => document.querySelector('[data-testid="tg-channel-watermark-probe"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-channel-watermark-verdict"][data-verdict="2"]'), { timeout: 15000 })
    const dom = await page.evaluate(() => ({
      verdict: document.querySelector('[data-testid="tg-channel-watermark-verdict"]')?.textContent || '',
      texts: Array.from(document.querySelectorAll('[data-testid="tg-channel-watermark-texts"] span'))
        .map((e) => `${e.textContent}|${e.getAttribute('data-state')}`),
      probes: window.__bug1376.calls.filter((c) => c.method === 'POST' && c.url.includes('/api/tg/monitor/probe')).length,
    }))
    check('R3 污染水印判定与逐条名单态可见',
      dom.verdict.includes('污染水印') && dom.texts.some((t) => t.includes('black')) && dom.probes === 1,
      JSON.stringify(dom))
    await page.screenshot(path.join(OUT, 'channel-detail-watermark.png'))
  } finally {
    await browser.close()
  }
}

function main() {
  staticChecks()
  if (!STATIC_ONLY) {
    liveChecks().catch((e) => { fail += 1; console.error('FAIL live error', e) }).finally(() => {
      console.log(`RESULT ${pass}/${pass + fail}`)
      if (fail) process.exitCode = 1
    })
    return
  }
  console.log(`RESULT ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}
main()
