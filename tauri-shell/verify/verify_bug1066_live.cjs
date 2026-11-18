'use strict'

/**
 * BUG-1066 真栈 CDP 验收：缓存入库弹窗在目标季已有 EP999 时，
 * 选择「追加」必须显示 / 预览从 EP1000 起，且 TAB / help / warning 都说续排。
 *
 * 夹具只替换外部 API 载荷（5 条视频组 + 一部已有 EP999 的剧），
 * 真实弹窗、真实组件、真实 fetch / 状态 / 渲染链全部保留。
 * 截图：verify_shots/bug1066/append.png、by-title.png。
 *
 * Run: node tauri-shell/verify/verify_bug1066_live.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SHOT_DIR = path.join(ROOT, '..', 'verify_shots', 'bug1066')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
const fails = []
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1
    console.log(`  PASS ${name}`)
  } else {
    fails.push(name)
    console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`)
  }
}

async function click(page, testId) {
  const ok = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, testId)
  if (!ok) throw new Error(`missing [data-testid="${testId}"]`)
  await sleep(250)
}

/**
 * 在文档创建前注入：让 TG 面板有一条真实可点的视频组，剧集列表有一部目标剧，
 * 目标剧详情只有 S1E999。其它端点原样透传。
 */
function INSTALL_FIXTURE() {
  window.__fx1066 = {
    channelsHits: 0,
    messagesHits: 0,
    seriesListHits: 0,
    seriesDetailHits: 0,
  }
  const json = (body) => new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
  const series = {
    id: 88001,
    title: '《琼明神女录 黄豆版》第5集 连载中 全系列完整版',
    kind: 'series',
    createdAt: 0,
    updatedAt: 0,
    episodeCount: 999,
    seasonCount: 1,
    filingKey: 'bug1066-fixture-key',
    contentType: 'main',
    tags: [],
    poster: null,
    coverItemId: null,
    coverKind: null,
  }
  const detail = {
    ...series,
    episodes: [{ id: 99001, itemId: 99001, season: 1, episodeNo: 999, kind: 'video' }],
  }
  const messages = [1, 2, 3, 4, 5].map((n) => ({
    channelId: 424242,
    messageId: 1000 + n,
    caption: `《琼明神女录 黄豆版》第${n}集 连载中 全系列完整版`,
    captionSegments: [],
    mimeType: 'video/mp4',
    type: 'video',
    downloaded: false,
    createdAt: 1700000000 + n,
    date: 1700000000 + n,
    groupId: '1066-fixture-group',
    unitMessageIds: [1001, 1002, 1003, 1004, 1005],
    unitTypes: ['video'],
    size: 1024,
  }))
  const orig = window.fetch
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    const method = ((init && init.method) || 'GET').toUpperCase()
    if (method === 'GET' && /\/api\/tg\/monitor\/channels(?:\?|$)/.test(url)) {
      window.__fx1066.channelsHits++
      return json([{
        id: 424242,
        channelId: 424242,
        title: 'BUG1066 fixture channel',
        addedAt: 0,
        newCount: 5,
      }])
    }
    if (method === 'GET' && /\/api\/tg\/monitor\/filters(?:\?|$)/.test(url)) return json([])
    if (method === 'GET' && /\/api\/tg\/monitor\/messages(?:\?|$)/.test(url)) {
      window.__fx1066.messagesHits++
      return json({ items: messages, hasMore: false })
    }
    if (method === 'GET' && /\/api\/tg\/downloaded\/424242(?:\?|$)/.test(url)) {
      return json({ downloaded: {} })
    }
    if (method === 'GET' && /\/api\/media\/series(?:\?|$)/.test(url)) {
      window.__fx1066.seriesListHits++
      return json({ items: [series] })
    }
    const m = url.match(/\/api\/media\/series\/(\d+)(?:\?.*)?$/)
    if (m && method === 'GET') {
      window.__fx1066.seriesDetailHits++
      return json({ ...detail, id: Number(m[1]) })
    }
    return orig(input, init)
  }
  return true
}

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const hasEntry = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(hasEntry, { timeout: 12000, intervalMs: 250 })
    .then(() => true).catch(() => false)
  if (!has) {
    const menu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!menu) return false
    const row = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-monitor-row"]'),
      { timeout: 25000, intervalMs: 250 }).then(() => true).catch(() => false)
    if (!row) return false
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]').click())
    // 相册折叠态按 §2 只在 TgCardDetail 渲染动作按钮；先展开唯一相册卡。
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="album-cover"]') ||
        !!document.querySelector('[data-testid="album-cache-ingest"]') ||
        !!document.querySelector('[data-testid="bubble-cache-ingest"]'),
      { timeout: 25000, intervalMs: 250 }).catch(() => {})
    await page.evaluate(() => document.querySelector('[data-testid="album-cover"]')?.click())
    has = await page.waitForFunction(hasEntry, { timeout: 25000, intervalMs: 250 })
      .then(() => true).catch(() => false)
  }
  if (!has) return false
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  return await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
    { timeout: 20000, intervalMs: 200 }).then(() => true).catch(() => false)
}

function probe(page) {
  return page.evaluate(() => {
    const text = (sel) => (document.querySelector(sel)?.textContent || '').trim().replace(/\s+/g, ' ')
    const attr = (sel, name) => document.querySelector(sel)?.getAttribute(name) ?? null
    const helpEl = document.querySelector('[data-testid="tg-filter-cache-episode-help-tip"]') ||
      document.querySelector('[data-testid="tg-filter-cache-episode-help"]')
    const help = (helpEl?.getAttribute('aria-label') || helpEl?.getAttribute('title') || helpEl?.textContent || '')
      .replace(/\s+/g, ' ')
    const warning = [...document.querySelectorAll('[data-testid="tg-filter-cache-num-advanced-block"] p')]
      .map((p) => (p.textContent || '').replace(/\s+/g, ' ')).join(' | ')
    return {
      epStart: Number(attr('[data-testid="tg-filter-cache-episode-row"]', 'data-ep-start')),
      epEnd: Number(attr('[data-testid="tg-filter-cache-episode-row"]', 'data-ep-end')),
      inferred: attr('[data-testid="tg-filter-cache-episode-row"]', 'data-inferred'),
      mode: text('[data-testid="tg-filter-cache-episode-mode"]'),
      target: text('[data-testid="tg-filter-cache-episode-target"]'),
      help,
      warning,
      byTitleRadio: !!document.querySelector('[data-testid="tg-filter-cache-num-byTitle"]'),
      appendChecked: document.querySelector('[data-testid="tg-filter-cache-num-append"]')?.checked === true,
      byTitleChecked: document.querySelector('[data-testid="tg-filter-cache-num-byTitle"]')?.checked === true,
      hits: window.__fx1066 || null,
      videos: document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]').length,
    }
  })
}

async function main() {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.conn.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: `(${INSTALL_FIXTURE.toString()})();` },
      { sessionId: page.sessionId },
    )
    check('R0 缓存入库弹窗可打开（夹具 5 条视频组）', await openCacheDialog(page))
    if (!fails.length) {
      const hasSeries = await page.waitForFunction(
        () => !!document.querySelector('[data-testid="tg-filter-cache-series"]'),
        { timeout: 20000, intervalMs: 200 }).then(() => true).catch(() => false)
      const dialogText = await page.evaluate(() =>
        (document.querySelector('[data-testid="tg-filter-cache-dialog"]')?.textContent || '')
          .replace(/\s+/g, ' ').slice(0, 700))
      check('R1 剧集列表非空壳', hasSeries, dialogText)
      if (hasSeries) {
        await click(page, 'tg-filter-cache-series')
        await page.waitForFunction(
          () => (window.__fx1066 && window.__fx1066.seriesDetailHits > 0) &&
            document.querySelector('[data-testid="tg-filter-cache-season-row"]')
              ?.getAttribute('data-season-source') === 'latest',
          { timeout: 15000, intervalMs: 150 })

        // BUG-928：HelpDot 说明只在点击后挂载 role=tooltip，不能读 title 假装验过。
        await click(page, 'tg-filter-cache-episode-help')
        const a = await probe(page)
        check('R2 夹具端点被真实调用（频道 / 消息 / 剧集详情）',
          a.hits && a.hits.channelsHits >= 1 && a.hits.messagesHits >= 1 && a.hits.seriesDetailHits >= 1,
          JSON.stringify(a.hits))
        check('R3 默认推断为 append（不是按标题集号）',
          a.inferred === 'append' && a.mode.includes('追加') && !a.mode.includes('按标题集号'),
          JSON.stringify({ inferred: a.inferred, mode: a.mode }))
        check('R4 ★ 已有 EP999 + 新批 1~5 ⇒ 预览从 EP1000 起',
          a.epStart === 1000 && a.epEnd >= 1000 && a.videos === 5,
          JSON.stringify({ epStart: a.epStart, epEnd: a.epEnd, videos: a.videos, target: a.target }))
        check('R5 TAB / help / warning 都说续排，旧谎报文案已消失',
          a.help.includes('从该季第 999 集之后续排') &&
            a.warning.includes('只用于识别相对顺序') &&
            !a.help.includes('「追加」不改变这些编号') &&
            !a.warning.includes('按标题集号入库'),
          JSON.stringify({ help: a.help, warning: a.warning }))

        fs.mkdirSync(SHOT_DIR, { recursive: true })
        await page.screenshot(path.join(SHOT_DIR, 'append.png'))

        check('R6 新增「按标题集号」互斥选项且默认选中 append',
          a.byTitleRadio && a.appendChecked && !a.byTitleChecked,
          JSON.stringify({ byTitleRadio: a.byTitleRadio, appendChecked: a.appendChecked }))
        await click(page, 'tg-filter-cache-num-byTitle')
        const b = await probe(page)
        check('R7 切到「按标题集号」后标签联动，不再谎称追加',
          b.byTitleChecked && b.mode.includes('按标题集号') && !b.mode.includes('追加'),
          JSON.stringify({ checked: b.byTitleChecked, mode: b.mode }))
        await page.screenshot(path.join(SHOT_DIR, 'by-title.png'))
      }
    }
  } catch (e) {
    check('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    await browser.close()
  }
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(fails.length === 0 ? 0 : 1)
}

main().catch((e) => { console.error(e); process.exit(1) })
