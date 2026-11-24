#!/usr/bin/env node
'use strict'
/**
 * BUG-1169 验收：重归落位后剧集详情必须立即看到新集，不再读写前缓存。
 *
 * 判据：
 *  A 静态：重归成功后按前缀作废 detail/list 缓存（不是只改 notice）。
 *  B 真机：先打开剧集详情（缓存「只有 EP1-3」）→ 走唯一重归弹窗选季2/起点7 →
 *     DB 侧快照翻到「含 EP7」→ 回到详情必须出现「第7集」，且详情端点被重读。
 *  T 反向突变：删掉任一缓存作废调用，静态门必须判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1169_UI || 'http://127.0.0.1:5180/'
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const src = () => fs.readFileSync(PANEL, 'utf8')

const detail = (with7) => ({
  id: 900,
  title: '第二季目标',
  episodeCount: with7 ? 4 : 3,
  seasonCount: 2, tags: [],
  episodes: [
    { id: 11, season: 1, episodeNo: 1, itemId: 501, kind: 'video', duration: 100 },
    { id: 12, season: 1, episodeNo: 2, itemId: 502, kind: 'video', duration: 100 },
    { id: 13, season: 1, episodeNo: 3, itemId: 503, kind: 'video', duration: 100 },
    ...(with7 ? [{ id: 14, season: 2, episodeNo: 7, itemId: 504, kind: 'video', duration: 655 }] : []),
  ],
})

function staticGate() {
  console.log('\n[A 静态门：写后缓存失效]')
  const s = src()
  ok('A1 成功后作废目标剧详情缓存',
    /invalidateCache\(cacheKey\.seriesDetail\(targetSeriesId\)\)/.test(s))
  ok('A2 成功后作废剧集目录缓存', /invalidateCache\(cacheKey\.seriesListPrefix\(\)\)/.test(s))
  ok('A3 成功后作废条目列表缓存', /invalidateCache\(cacheKey\.mediaListPrefix\(\)\)/.test(s))
  ok('A4 落位仍读本轮 choice（不是第二套 state）',
    /planReingestLandingFromChoice\(\s*plan\.videos, target\.episodeCount \?\? 0, choice,/.test(s))
  // T：把 A1 的调用删掉，门必须红（防止「加了但没参与判据」）。
  const broken = s.replace('invalidateCache(cacheKey.seriesDetail(targetSeriesId))', '')
  ok('T1 反向突变「删详情缓存失效」被 A1 判红',
    broken !== s && !/invalidateCache\(cacheKey\.seriesDetail\(targetSeriesId\)\)/.test(broken))
}

async function uiGate() {
  console.log('\n[B 真机门：写前打开详情 → 重归 → 回到详情见 EP7]')
  let b, p
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1280, height: 860 } })
    p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })
    await p.evaluate(() => {
      window.__detailAfter = false
      window.__detailGets = 0
      window.__moves = []
      const native = window.fetch.bind(window)
      const json = (x) => new Response(JSON.stringify(x), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
          return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 0 }] })
        }
        if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
          return json({ items: [
            { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: 'EP1' },
            { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'video', caption: 'EP2' },
            { channelId: -100123, messageId: 102, groupId: 'grp1', downloaded: true, type: 'video', caption: 'EP3' },
          ] })
        }
        if (url.includes('/api/media/items/by-refs')) return json({
          ids: { '-100123:100': 501, '-100123:101': 502, '-100123:102': 503 },
          kinds: { '-100123:100': 'video', '-100123:101': 'video', '-100123:102': 'video' },
        })
        if ((url.endsWith('/api/media/series') || url.includes('/api/media/series?')) && method === 'GET') {
          return json({ items: [{ id: 900, title: '第二季目标', episodeCount: 3, filingKey: 'tg:-100123:grp1', tags: [], favorite: false }] })
        }
        if (/\/api\/media\/series\/900(?:\?|$)/.test(url) && method === 'GET') {
          window.__detailGets += 1
          return json(window.__detailAfter
            ? { id: 900, title: '第二季目标', episodeCount: 4, seasonCount: 2, tags: [],
                episodes: [
                  { id: 11, season: 1, episodeNo: 1, itemId: 501, kind: 'video', duration: 100 },
                  { id: 12, season: 1, episodeNo: 2, itemId: 502, kind: 'video', duration: 100 },
                  { id: 13, season: 1, episodeNo: 3, itemId: 503, kind: 'video', duration: 100 },
                  { id: 14, season: 2, episodeNo: 7, itemId: 504, kind: 'video', duration: 655 },
                ] }
            : { id: 900, title: '第二季目标', episodeCount: 3, seasonCount: 1, tags: [],
                episodes: [
                  { id: 11, season: 1, episodeNo: 1, itemId: 501, kind: 'video', duration: 100 },
                  { id: 12, season: 1, episodeNo: 2, itemId: 502, kind: 'video', duration: 100 },
                  { id: 13, season: 1, episodeNo: 3, itemId: 503, kind: 'video', duration: 100 },
                ] })
        }
        if (url.includes('/move-to-slot')) {
          window.__moves.push({ url, body: init && init.body ? String(init.body) : '' })
          return json({ targetEpisodeId: 11, becameSecondary: false, removedSourceEpisodes: 0 })
        }
        if (url.includes('/episodes/') && url.includes('/images')) return json({ ok: true, attached: 1 })
        return native(input, init)
      }
    })
    await p.evaluate(async () => {
      const cache = await import('/src/lib/fetchCache.ts')
      cache.invalidateCache()
    })

    // 先打开详情，灌入写前缓存。
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 900))
    const cards = await p.evaluate(() => [...document.querySelectorAll('[data-testid="series-card"]')]
      .map((x) => x.getAttribute('data-series-id')))
    console.log('  DIAG cards=', JSON.stringify(cards))
    await p.evaluate(() => document.querySelector('[data-testid="series-card"][data-series-id="900"]')?.click())
    await new Promise((r) => setTimeout(r, 900))
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="episode-picker"]')),
      { timeout: 15000, intervalMs: 200 })
    const before = await p.evaluate(() =>
      [...document.querySelectorAll('[data-testid="episode-pick"]')]
        .map((x) => x.textContent || '').join('|'))
    ok('B1 写前详情只有 EP1–EP3（模拟用户先打开详情）',
      /第\s*3\s*集/.test(before) && !/第\s*7\s*集/.test(before), before.slice(0, 200))

    // 走唯一重归路径。
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await new Promise((r) => setTimeout(r, 1500))
    await p.evaluate(() => { document.querySelector('[data-testid="tg-filter-row"] button')?.click() })
    await new Promise((r) => setTimeout(r, 1400))
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-reingest"]')?.click())
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="tg-filter-cache-dialog"]')),
      { timeout: 15000, intervalMs: 200 })
    await p.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-cache-name"]')
      if (!el) return
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, '第二季目标')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await new Promise((r) => setTimeout(r, 250))
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')),
      { timeout: 15000, intervalMs: 200 })
    await p.evaluate(() => {
      document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')?.click()
      document.querySelector('[data-testid="tg-filter-cache-season-mode-custom"]')?.click()
    })
    await new Promise((r) => setTimeout(r, 150))
    const setVal = async (sel, value) => p.evaluate(({ sel, value }) => {
      const el = document.querySelector(sel)
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }, { sel, value })
    await setVal('[data-testid="tg-filter-cache-season-custom"]', '2')
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-num-advanced"]')?.click())
    await new Promise((r) => setTimeout(r, 120))
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-num-custom"]')?.click())
    await new Promise((r) => setTimeout(r, 120))
    await setVal('[data-testid="tg-filter-cache-num-start"]', '7')
    await new Promise((r) => setTimeout(r, 220))
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await new Promise((r) => setTimeout(r, 1800))

    const wire = await p.evaluate(() => window.__moves.map((w) => {
      try { return JSON.parse(w.body) } catch { return {} }
    }))
    ok('B2 wire 落位 S2E7/E8/E9（用户填 7 真进请求）',
      wire.length === 3 && wire.every((x) => x.targetSeason === 2)
        && wire.map((x) => x.targetEpisodeNo).join(',') === '7,8,9',
      JSON.stringify(wire.map((x) => [x.targetSeason, x.targetEpisodeNo])))

    // 翻到「写后 DB 快照」，再回详情。
    await p.evaluate(() => { window.__detailAfter = true })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 700))
    await p.evaluate(() => document.querySelector('[data-testid="series-card"][data-series-id="900"]')?.click())
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="episode-picker"]')),
      { timeout: 15000, intervalMs: 200 })
    const after = await p.evaluate(() => ({
      text: [...document.querySelectorAll('[data-testid="episode-pick"]')]
        .map((x) => x.textContent || '').join('|'),
      gets: window.__detailGets,
    }))
    ok('B3 回到详情立即看到第7集（不是写前缓存）',
      /第\s*7\s*集/.test(after.text), after.text.slice(0, 240))
    ok('B4 写后详情端点被再次读取（缓存确实失效）', after.gets >= 4, `gets=${after.gets}`)

    const SHOTS = path.join(ROOT, 'verify_shots', 'bug1169-reingest-visible')
    fs.mkdirSync(SHOTS, { recursive: true })
    await p.screenshot(path.join(SHOTS, 'ep7-visible.png'))
    ok('B5 真机截图落盘', true, SHOTS)
  } catch (e) {
    try { console.log('  DIAG errors=', JSON.stringify(p.pageErrors().slice(-5))) } catch {}
    ok('B 真机链路', false, String(e))
  } finally { if (b) await b.close() }
}

staticGate()
uiGate().finally(() => {
  console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
  process.exit(fail === 0 ? 0 : 1)
})
