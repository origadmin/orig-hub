#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1354 / D2 用户裁定：季 A、批量入口 A + 配合选择、对比区必须挂上入库动作）：
 *   S1–S5 季号解析纯函数行为（S1E2 / 第2季第3集 / Season 2 EP3 / 无季归 1）；
 *   D2a 剧集聚合键含季，S1E1 与 S2E1 不并成一条；
 *   D2b 批量探测入口：有勾选→勾选∩可见，零勾选→当前筛选全集；
 *   D2c 对比区每行有「选此来源」动作，点了写勾选并收起对比区回到入库卡片；
 *   L1–L3 真栈 DOM：入口存在、对比行有动作、点击后对比区收起。
 *
 * Run: node tauri-shell/verify/verify_tg_season_batch_compare.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const MOD = 'tauri-shell/src/domains/tg/episodeSlot.ts'
const PANEL = 'tauri-shell/src/components/TgFilterPanel.tsx'
const modSrc = read(MOD)
const panel = read(PANEL)

function loadMod(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}
const mod = loadMod(modSrc)
ok('S1 S2E3 解析为第 2 季', mod.parseSeasonOf('S2E3') === 2)
ok('S2 第2季第3集解析为第 2 季', mod.parseSeasonOf('第2季第3集') === 2)
ok('S3 Season 2 EP3 解析为第 2 季', mod.parseSeasonOf('Season 2 EP3') === 2)
ok('S4 无季信号归第 1 季，不凭空造季', mod.parseSeasonOf('EP3') === 1
  && mod.parseSeasonOf('') === 1)
ok('S5 槽位键带季不撞号', mod.episodeSlotKey(2, 3) === '2:3'
  && mod.episodeSlotKey(1, 3) === '1:3')

const seasonAgg = (s) =>
  /function episodeSlotsOfUnit\(/.test(s)
  && /parseSeasonOf\(m\.caption\)/.test(s)
  && /episodeSlotKey\(season, n\)/.test(s)
  && /data-testid=\{`tg-filter-episode-S\$\{season\}E\$\{n\}`\}/.test(s)
const batchEntry = (s) =>
  /data-testid="tg-filter-probe-all"/.test(s)
  && /const useSelected = selected\.size > 0/.test(s)
  && /visibleUnits\.filter\(\(u\) => selected\.has\(u\.key\)\)/.test(s)
  && /: visibleUnits/.test(s)
  && /for \(const u of pool\) probeOne\(u\)/.test(s)
const compareAction = (s) =>
  /data-testid="tg-filter-episode-compare-pick"/.test(s)
  && /setSelected\(new Set\(\[u\.key\]\)\)/.test(s)
  && /setEpisodeChip\(null\)/.test(s)

ok('D2a 剧集聚合键带季', seasonAgg(panel))
ok('D2b 批量探测入口按勾选/筛选全集分流', batchEntry(panel))
ok('D2c 对比区每行有入库方向动作', compareAction(panel))

if (process.argv.includes('--teeth')) {
  const badSeason = modSrc.replace(/for \(const re of patterns\) \{/, 'for (const re of []) {')
  let seasonRed = false
  try { seasonRed = loadMod(badSeason).parseSeasonOf('S2E3') !== 2 } catch { seasonRed = true }
  ok('牙齿 S 季信号被抹掉必红', badSeason !== modSrc && seasonRed)
  ok('牙齿 D2a 聚合退回裸集号必红',
    !seasonAgg(panel.replace('parseSeasonOf(m.caption)', '1')))
  ok('牙齿 D2b 去掉勾选分流必红',
    !batchEntry(panel.replace('const useSelected = selected.size > 0', 'const useSelected = false')))
  ok('牙齿 D2c 对比区退回只读必红',
    !compareAction(panel.replace('data-testid="tg-filter-episode-compare-pick"', 'data-testid="gone"')))
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const base = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(base)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    // 先点开一条有命中的收集规则，进入命中工作台（批量入口与对比区都在这里）。
    const picked = await page.evaluate(async () => {
      for (const row of document.querySelectorAll('[data-testid="tg-filter-row"]')) {
        const c = row.querySelector('[data-testid="tg-filter-hits-count"]')
        if (!((Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0) > 0)) continue
        const b = row.querySelector('button')
        if (!b) continue
        b.click()
        await new Promise((z) => setTimeout(z, 1500))
        if (document.querySelector('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')) return true
      }
      return false
    })
    if (!picked) { ok('L0 真栈命中夹具', false, 'dev 栈没有可用命中规则'); return }
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-probe-all"]'),
      { timeout: 30000 },
    )
    const scope = await page.evaluate(() =>
      document.querySelector('[data-testid="tg-filter-probe-all"]')?.getAttribute('data-scope'))
    ok('L1 真栈有批量探测入口且标注作用域', scope === 'all' || scope === 'selected', String(scope))

    const opened = await page.evaluate(async () => {
      const btns = [...document.querySelectorAll('[data-testid^="tg-filter-episode-S"]')]
      const best = btns
        .map((b) => ({ b, n: Number((b.innerText.match(/\((\d+)\)/) || [])[1] || 0) }))
        .sort((a, b) => b.n - a.n)[0]
      if (!best) return false
      best.b.click()
      await new Promise((z) => setTimeout(z, 1500))
      return !!document.querySelector('[data-testid="tg-filter-episode-compare"]')
    })
    ok('L2 真栈点季集槽位能展开对比区', opened)
    if (opened) {
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"]').length > 0,
        { timeout: 15000 },
      ).catch(() => {})
      const picked = await page.evaluate(async () => {
        const b = document.querySelector('[data-testid="tg-filter-episode-compare-pick"]')
        if (!b) return { hasButton: false }
        b.click()
        await new Promise((z) => setTimeout(z, 300))
        return {
          hasButton: true,
          compareGone: !document.querySelector('[data-testid="tg-filter-episode-compare"]'),
        }
      })
      ok('L3 对比区动作可把来源带回入库勾选并收起对比区',
        picked.hasButton && picked.compareGone, JSON.stringify(picked))
    }
  } finally {
    await browser.close?.()
  }
}

function finish() {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  live().then(finish).catch((e) => { ok('L 真栈异常', false, String(e)); finish() })
} else finish()
