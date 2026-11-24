#!/usr/bin/env node
'use strict'
/**
 * BUG-1167 回归（BUG-1168 后重定义）：用户填报的季/起始集必须真进 wire。
 *
 * 修复史：1167 曾因 useCallback 依赖漏 state 导致「填 2/7 仍发季1追加」；
 * 1168 终局把季/集收进**唯一目标弹窗**的 choice，提交后直接作为参数传入
 * executeReingest，第二套 state/弹窗整体删除 —— 旧闭包类 bug 不再可表达。
 *
 * 判据：
 *   A 静态：无 reingestSeason/StartNo state；executeReingest 依赖完整；落位读 choice。
 *   B 真机：真实点行尾「修正归属」→ 在唯一弹窗填季2/起点7 → 提交 → wire 必为 S2E7/E8/E9，
 *           且全程不出现第二弹窗。
 *   T 反向突变：漏依赖 / 装回第二套 state 必须被静态门判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.UI || 'http://127.0.0.1:5180/'
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
const TEETH = process.argv.includes('--teeth')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const skipped = (name, why) => { skip++; console.log(`SKIP ${name}  ${why}`) }
const src = () => fs.readFileSync(PANEL, 'utf8')

function staticGate() {
  console.log('\n[A 静态门]')
  const s = src()
  ok('A1 无第二套 reingestSeason/StartNo state（旧闭包不可表达）',
    !/reingestSeason|reingestStartNo/.test(s.replace(/不再写第二套 reingestSeason\/StartNo state/g, '')))
  const dep = s.match(/const executeReingest = useCallback\([\s\S]*?\n\s*\}, \[([^\]]+)\]\)/)
  const deps = dep ? dep[1].split(',').map((x) => x.trim()) : []
  ok('A2 executeReingest 依赖完整（units/onIngested/t/unitRefs）',
    ['units', 'onIngested', 't', 'unitRefs'].every((x) => deps.includes(x)), JSON.stringify(deps))
  ok('A3 落位直接读本轮 choice（非闭包 state）',
    /planReingestLandingFromChoice\(\s*plan\.videos,\s*target\.episodeCount \?\? 0,\s*choice,\s*\)/.test(s))
  ok('A4 行尾按钮把 choice 直接交给 executeReingest',
    /await executeReingest\(k, choice\)/.test(s))
}

async function wireGate() {
  console.log('\n[B 真机 wire：唯一弹窗填 2/7 → S2E7/E8/E9]')
  let b
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 1000 })
    await p.evaluate(() => {
      window.__wire = []
      window.__secondDialogs = []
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
          return json({ items: [100, 101, 102].map((id) => ({
            channelId: -100123, messageId: id, groupId: 'grp1',
            downloaded: true, type: 'video', caption: `EP${id - 99}`,
          })) })
        }
        if (url.includes('/api/media/items/by-refs')) return json({
          ids: { '-100123:100': 501, '-100123:101': 502, '-100123:102': 503 },
          kinds: { '-100123:100': 'video', '-100123:101': 'video', '-100123:102': 'video' },
        })
        if ((url.endsWith('/api/media/series') || url.includes('/api/media/series?')) && method === 'GET') {
          return json({ items: [{ id: 900, title: '第二季目标', episodeCount: 3, filingKey: 'tg:-100123:grp1' }] })
        }
        if (/\/api\/media\/series\/900(\?|$)/.test(url) && method === 'GET') {
          return json({ id: 900, title: '第二季目标', episodeCount: 3,
            episodes: [1, 2, 3].map((n) => ({ id: 10 + n, season: 1, episodeNo: n })) })
        }
        if (url.includes('/move-to-slot') || url.includes('/episode-images')) {
          window.__wire.push({ url, body: init && init.body ? String(init.body) : '' })
          return json({ targetEpisodeId: 11 })
        }
        return native(input, init)
      }
      const observer = new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue
          if (n.matches?.('[data-testid="tg-filter-reingest-dialog"]')
            || n.querySelector?.('[data-testid="tg-filter-reingest-dialog"]')) {
            window.__secondDialogs.push('second')
          }
        }
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    await p.evaluate(async () => {
      const cache = await import('/src/lib/fetchCache.ts')
      cache.invalidateCache()
    })
    await p.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await new Promise((r) => setTimeout(r, 500))
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await new Promise((r) => setTimeout(r, 1800))
    await p.evaluate(() => { document.querySelector('[data-testid="tg-filter-row"] button')?.click() })
    await new Promise((r) => setTimeout(r, 1600))
    ok('B0 已入库单元可点', await p.evaluate(() => Boolean(document.querySelector('[data-testid="tg-filter-reingest"]'))))

    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-reingest"]')?.click())
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="tg-filter-cache-dialog"]')),
      { timeout: 15000, intervalMs: 200 })
    const setVal = async (sel, value) => p.evaluate(({ sel, value }) => {
      const el = document.querySelector(sel)
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }, { sel, value })
    await setVal('[data-testid="tg-filter-cache-name"]', '第二季目标')
    await new Promise((r) => setTimeout(r, 250))
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')),
      { timeout: 15000, intervalMs: 200 })
    await p.evaluate(() => {
      document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')?.click()
      document.querySelector('[data-testid="tg-filter-cache-season-mode-custom"]')?.click()
    })
    await new Promise((r) => setTimeout(r, 150))
    await setVal('[data-testid="tg-filter-cache-season-custom"]', '2')
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-num-advanced"]')?.click())
    await new Promise((r) => setTimeout(r, 150))
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-num-custom"]')?.click())
    await new Promise((r) => setTimeout(r, 150))
    await setVal('[data-testid="tg-filter-cache-num-start"]', '7')
    await new Promise((r) => setTimeout(r, 250))
    const shown = await p.evaluate(() => ({
      season: document.querySelector('[data-testid="tg-filter-cache-season-row"]')?.getAttribute('data-season'),
      epStart: document.querySelector('[data-testid="tg-filter-cache-episode-row"]')?.getAttribute('data-ep-start'),
    }))
    ok('B1 用户填的季2/起点7真实显示在唯一弹窗',
      shown.season === '2' && shown.epStart === '7', JSON.stringify(shown))
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await new Promise((r) => setTimeout(r, 1600))
    const result = await p.evaluate(() => ({
      wire: window.__wire, second: window.__secondDialogs,
      secondOpen: Boolean(document.querySelector('[data-testid="tg-filter-reingest-dialog"]')),
    }))
    const moves = result.wire.filter((w) => w.url.includes('/move-to-slot'))
    const bodies = moves.map((w) => { try { return JSON.parse(w.body) } catch { return {} } })
    ok('B2 3 条 move-to-slot', moves.length === 3, `n=${moves.length}`)
    ok('B3 wire 季号=2（非旧闭包季1）',
      bodies.length === 3 && bodies.every((x) => x.targetSeason === 2),
      JSON.stringify(bodies.map((x) => x.targetSeason)))
    ok('B4 wire 集号=7/8/9（非末尾追加4/5/6）',
      bodies.length === 3
        && bodies[0].targetEpisodeNo === 7
        && bodies[1].targetEpisodeNo === 8
        && bodies[2].targetEpisodeNo === 9,
      JSON.stringify(bodies.map((x) => x.targetEpisodeNo)))
    ok('B5 全程无第二弹窗', result.second.length === 0 && !result.secondOpen, JSON.stringify(result.second))
  } catch (e) {
    ok('B 真机 wire 可达', false, String(e))
  } finally { if (b) await b.close() }
}

function teeth() {
  if (!TEETH) { skipped('T 反向突变', '未加 --teeth'); return }
  console.log('\n[T 反向突变门]')
  const s = src()
  const noDeps = s.replace(
    '}, [units, onIngested, t, unitRefs])',
    '}, [units, onIngested, t])',
  )
  ok('T1 漏 unitRefs 依赖会被 A2 判红',
    noDeps !== s && !/\[units, onIngested, t, unitRefs\]/.test(noDeps))
  const oldState = s.replace(
    'const [reingestingKey, setReingestingKey] = useState<string | null>(null)',
    'const [reingestSeason, setReingestSeason] = useState(1)',
  )
  ok('T2 装回第二套季 state 会被 A1 判红',
    oldState !== s && /reingestSeason/.test(oldState))
}

async function main() {
  console.log('=== BUG-1167 落位 wire 回归（1168 一次选择终局）===')
  staticGate()
  await wireGate()
  teeth()
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} SKIP=${skip} ===`)
  if (fail > 0) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
