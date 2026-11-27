#!/usr/bin/env node
'use strict'
/**
 * BUG-1168 验收：重归只能选一次。
 *
 * 旧实现：行尾「修正归属」→ 目标剧集弹窗（用户选剧/季/集）→ 提交后丢弃 choice，
 * 再弹第二套 `tg-filter-reingest-dialog` 要求重新填季/起始集 ⇒ 用户报
 * 「选择完成后，重归再选择一次」。
 *
 * 本脚本三层判据：
 *   A 静态：无第二弹窗；按钮把本单元 groups 喂进唯一目标弹窗；提交直接 executeReingest。
 *   B 纯函数：`planReingestLandingFromChoice` 逐 case 验 landingRows / numbering / append。
 *   C 真机 wire：真实点击行尾按钮 → 在目标弹窗选剧 900 + 季2 + 起始4 → 提交 →
 *     捕获 move-to-slot body 必须是 S2E4/E5/E6，且全程不出现第二弹窗。
 *   T 反向突变：把任一关键改动改回旧形态，静态门必须判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1168_UI || 'http://127.0.0.1:5180/'
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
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
  ok('A1 无第二套重归弹窗 testid', !/data-testid="tg-filter-reingest-dialog"/.test(s))
  ok('A2 无第二套季/集 state', !/setReingestSeason|setReingestStartNo/.test(s))
  ok('A3 目标弹窗提交后直接执行重归（不再 setReingestKey）',
    /await executeReingest\(\s*[\w.]+,\s*choice\s*\)/.test(s) && !/setReingestKey\(/.test(s))
  ok('A4 行尾按钮把本单元 groups + reingest intent 喂进唯一目标弹窗',
    /onChooseIngestTitle\(\s*unitTitle\(\w+\), \w+\.members\.length, groups, 'reingest'\s*\)/.test(s)
    && /const groups: IngestGroupDesc\[\] = \[/.test(s))
  ok('A5 落位真源来自本轮 choice',
    /planReingestLandingFromChoice\(\s*plan\.videos, target\.episodeCount \?\? 0, choice,\s*\)/.test(s))
  ok('A6 旧 dev hook open 已移除（禁止绕过真实选择路径）',
    !/__debugReingest = \{[\s\S]{0,200}?open:/.test(s))
}

const CASES = [
  // name, videos, episodeCount, choice, expSeason, expEps, expSource
  ['landingRows 逐行 4/5/6 + 季2 ⇒ 直接采用', [{ messageId: 1 }, { messageId: 2 }, { messageId: 3 }], 3,
    { numbering: { mode: 'custom', season: 2, startNo: 4 }, landingRows: [
      { messageId: 1, kind: 'video', episodeNo: 4 },
      { messageId: 2, kind: 'video', episodeNo: 5 },
      { messageId: 3, kind: 'video', episodeNo: 6 },
    ], explicitNumbering: true }, 2, [4, 5, 6], 'landingRows'],
  ['无逐行数据 + custom 季2起点7 ⇒ 7/8/9', [{ messageId: 1 }, { messageId: 2 }, { messageId: 3 }], 3,
    { numbering: { mode: 'custom', season: 2, startNo: 7 } }, 2, [7, 8, 9], 'numbering'],
  ['无逐行数据 + append ⇒ 接目标剧末尾', [{ messageId: 1 }, { messageId: 2 }], 3,
    { numbering: { mode: 'append', season: 1 } }, 1, [4, 5], 'append'],
  ['无逐行数据 + fromStart ⇒ 从 1 起', [{ messageId: 1 }, { messageId: 2 }], 3,
    { numbering: { mode: 'fromStart', season: 1 } }, 1, [1, 2], 'numbering'],
  ['无逐行数据 + byTitle ⇒ 从 1 起（无提示兜底）', [{ messageId: 1 }], 3,
    { numbering: { mode: 'byTitle', season: 1 } }, 1, [1], 'numbering'],
  // BUG-1164：逐行集号必须保留，只给未解析行兜底；整批回退会让不同集撞同一槽位。
  ['逐行数据不完整 ⇒ 保留已解析行，仅未解析行从 numbering 起点兜底', [{ messageId: 1 }, { messageId: 2 }], 3,
    { numbering: { mode: 'custom', season: 1, startNo: 8 }, landingRows: [
      { messageId: 1, kind: 'video', episodeNo: 4 },
    ] }, 1, [4, 8], 'landingRows'],
  // 反向证伪：真库 11-20 批次形态——21 条里 1 条解析失败，旧实现整批回退到 [1..21] 撞 S1E1。
  ['一条解析失败不得拖累其余逐行集号（BUG-1164 撞槽形态）',
    [{ messageId: 1 }, { messageId: 2 }, { messageId: 3 }, { messageId: 4 }], 3,
    { numbering: { mode: 'custom', season: 1, startNo: 1 }, landingRows: [
      { messageId: 1, kind: 'video', episodeNo: 9 },
      { messageId: 2, kind: 'video', episodeNo: 8 },
      { messageId: 3, kind: 'video', episodeNo: 0 },
      { messageId: 4, kind: 'video', episodeNo: 10 },
    ] }, 1, [9, 8, 1, 10], 'landingRows'],
]

async function pureGate() {
  console.log('\n[B 纯函数门]')
  let b
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })
    const rows = await p.evaluate(async (cases) => {
      const mod = await import('/src/components/TgFilterPanel.tsx')
      const fn = mod.planReingestLandingFromChoice
      if (typeof fn !== 'function') return { err: 'planReingestLandingFromChoice not exported' }
      return {
        rows: cases.map((c) => {
          const got = fn(c[1], c[2], c[3])
          return {
            name: c[0],
            season: got.season, episodes: got.episodes, source: got.source,
            expSeason: c[4], expEps: c[5], expSource: c[6],
            pass: got.season === c[4] && got.source === c[6]
              && JSON.stringify(got.episodes) === JSON.stringify(c[5]),
          }
        }),
      }
    }, CASES)
    if (rows.err) { ok('B0 纯函数可导入', false, rows.err); return }
    for (const r of rows.rows) {
      ok('B ' + r.name, r.pass,
        `got S${r.season} E[${r.episodes}] ${r.source} / exp S${r.expSeason} E[${r.expEps}] ${r.expSource}`)
    }
    await wireGate(p)
  } catch (e) {
    ok('B/C 真机可达', false, String(e))
  } finally { if (b) await b.close() }
}

async function wireGate(p) {
  console.log('\n[C 真机 UI → wire 门：一次选择，不再二次弹窗]')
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
        return json({ items: [
          { id: 900, title: '第二季目标', episodeCount: 3, filingKey: 'tg:-100123:grp1' },
        ] })
      }
      if (/\/api\/media\/series\/900$/.test(url) && method === 'GET') {
        return json({ id: 900, title: '第二季目标', episodeCount: 3,
          episodes: [{ id: 11, season: 1, episodeNo: 1 }, { id: 12, season: 1, episodeNo: 2 }, { id: 13, season: 1, episodeNo: 3 }] })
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
          window.__secondDialogs.push('tg-filter-reingest-dialog')
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  // 清掉已缓存的剧集目录，确保目标弹窗读到 stub 的剧 900。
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

  const hook = await p.evaluate(() => Boolean(window.__debugReingest?.units))
  if (!hook) { skipped('C 真机 wire', 'dev 只读探针不可用（TG 面板未挂载）'); return }
  ok('C0 已入库单元可用', await p.evaluate(() => window.__debugReingest.units().length > 0))

  await p.evaluate(() => {
    const row = [...document.querySelectorAll('[data-testid="tg-filter-reingest"]')][0]
    row?.click()
  })
  await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="tg-filter-cache-dialog"]')),
    { timeout: 15000, intervalMs: 200 })
  ok('C1 行尾重归打开唯一目标弹窗', true)

  // 真实用户路径：把预填标题改成目标剧名，筛选列表才会露出要归入的剧集。
  await p.evaluate(() => {
    const el = document.querySelector('[data-testid="tg-filter-cache-name"]')
    if (!el) return
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, '第二季目标')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await new Promise((r) => setTimeout(r, 300))

  try {
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')),
      { timeout: 15000, intervalMs: 200 })
  } catch (e) {
    const dump = await p.evaluate(() => ({
      body: (document.querySelector('[data-testid="tg-filter-cache-body"]')?.textContent || '').slice(0, 500),
      ids: [...document.querySelectorAll('[data-testid="tg-filter-cache-series"]')]
        .slice(0, 5).map((x) => x.getAttribute('data-series-id')),
    }))
    ok('C1b 唯一目标弹窗加载剧900', false, `${String(e)} :: ${JSON.stringify(dump)}`)
    return
  }
  await p.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')?.click()
    document.querySelector('[data-testid="tg-filter-cache-season-mode-custom"]')?.click()
  })
  await new Promise((r) => setTimeout(r, 200))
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
  await new Promise((r) => setTimeout(r, 150))
  await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-num-custom"]')?.click())
  await new Promise((r) => setTimeout(r, 150))
  await setVal('[data-testid="tg-filter-cache-num-start"]', '4')
  await new Promise((r) => setTimeout(r, 250))

  const chosen = await p.evaluate(() => {
    const ruleRow = document.querySelector('[data-testid="tg-filter-cache-add-rule-row"]')
    return {
      season: document.querySelector('[data-testid="tg-filter-cache-season-row"]')?.getAttribute('data-season'),
      epStart: document.querySelector('[data-testid="tg-filter-cache-episode-row"]')?.getAttribute('data-ep-start'),
      series: document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="900"]')?.getAttribute('data-selected'),
      title: document.querySelector('[data-testid="tg-filter-cache-title"]')?.textContent || '',
      submit: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.textContent || '',
      ruleVisible: ruleRow ? getComputedStyle(ruleRow).display !== 'none' : false,
    }
  })
  ok('C2 唯一目标弹窗内已选剧900/季2/起点4',
    chosen.season === '2' && chosen.epStart === '4' && chosen.series === 'true', JSON.stringify(chosen))
  ok('C2b 弹窗按重归动作呈现（标题/按钮/无添加规则）',
    chosen.title.includes('修正') && chosen.submit.includes('修正归属') && !chosen.ruleVisible,
    JSON.stringify({ title: chosen.title, submit: chosen.submit, ruleVisible: chosen.ruleVisible }))

  const SHOTS = path.join(ROOT, 'verify_shots', 'bug1168-reingest-once')
  try {
    fs.mkdirSync(SHOTS, { recursive: true })
    await p.screenshot(path.join(SHOTS, 'single-target-dialog.png'))
    ok('C3 一次选择弹窗截图落盘', true, SHOTS)
  } catch (e) { ok('C3 截图落盘', false, String(e)) }

  await p.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
  await new Promise((r) => setTimeout(r, 1800))
  const result = await p.evaluate(() => ({
    wire: window.__wire,
    second: window.__secondDialogs,
    dialogOpen: Boolean(document.querySelector('[data-testid="tg-filter-reingest-dialog"]')),
    targetOpen: Boolean(document.querySelector('[data-testid="tg-filter-cache-dialog"]')),
    notice: document.querySelector('[data-testid="tg-filter-notice"]')?.textContent || '',
  }))
  const moves = result.wire.filter((w) => w.url.includes('/move-to-slot'))
  const bodies = moves.map((w) => { try { return JSON.parse(w.body) } catch { return {} } })
  ok('C4 发出 3 条 move-to-slot', moves.length === 3, `n=${moves.length}`)
  ok('C5 wire 季号=2（首轮选择未被丢弃）',
    bodies.length === 3 && bodies.every((x) => x.targetSeason === 2),
    JSON.stringify(bodies.map((x) => x.targetSeason)))
  ok('C6 wire 集号=4/5/6（首轮起点真进落位）',
    bodies.length === 3
      && bodies[0].targetEpisodeNo === 4
      && bodies[1].targetEpisodeNo === 5
      && bodies[2].targetEpisodeNo === 6,
    JSON.stringify(bodies.map((x) => x.targetEpisodeNo)))
  ok('C7 全程没有第二套季/集选择弹窗',
    result.second.length === 0 && !result.dialogOpen, JSON.stringify(result.second))
  ok('C8 目标弹窗提交后关闭（一次选择即执行）', !result.targetOpen, result.notice)
}

function teeth() {
  console.log('\n[T 反向突变门]')
  const s = src()
  const oldCall = s.replace(/if \(choice\) await executeReingest\(\s*([\w.]+),\s*choice\s*\)/,
    'if (choice) setReingestKey($1)')
  ok('T1 改回「二次弹窗 setReingestKey」会被 A3 判红',
    oldCall !== s && !/await executeReingest\(\s*[\w.]+,\s*choice\s*\)/.test(oldCall))
  const oldDialog = s.replace(
    '{/* BUG-1168：不再有第二弹窗。目标剧集弹窗提交后直接落位。 */}',
    '<div data-testid="tg-filter-reingest-dialog" />',
  )
  ok('T2 装回第二弹窗会被 A1 判红',
    oldDialog !== s && /data-testid="tg-filter-reingest-dialog"/.test(oldDialog))
  const oldLanding = s.replace(
    'planReingestLandingFromChoice(\n        plan.videos, target.episodeCount ?? 0, choice,\n      )',
    "planReingestLanding(plan.videos.length, target.episodeCount ?? 0, 1, '')",
  )
  ok('T3 丢弃首轮 choice 改回写死季1追加，会被 A5 判红',
    oldLanding !== s && !/planReingestLandingFromChoice\(\s*plan\.videos/.test(oldLanding))
}

async function main() {
  console.log('=== BUG-1168 重归一次选择验收 ===')
  staticGate()
  await pureGate()
  teeth()
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} SKIP=${skip} ===`)
  if (fail > 0) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
