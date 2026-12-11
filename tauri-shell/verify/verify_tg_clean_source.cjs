#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1350 / TG 干净源择优，S1–S4）。当前覆盖 S2 前端两处增量：
 *   V1 剧集聚合条与 chip 同源 parseEpisodeRange，点 E<n> 与 chip 输入第<n>集结果一致；
 *   V2 同集来源对比区跨 onlyRegistered/onlyMissing 互斥取全集，只读展示证据；
 *   V5 聚合条紧凑单行、不恢复已 NG 的常驻条；
 *   V6 §6.3 原位清单一个不动（chip / 互斥 / 默认不选 / 修正归属）。
 * S3（verdict 选主 + 五道闸）与 V3/V4/V7 在同一文件后续阶段补齐。
 *
 * Run: node tauri-shell/verify/verify_tg_clean_source.cjs [--teeth]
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
const S = {
  FILTER: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  LANDING: read('tauri-shell/src/domains/tg/ingestLanding.ts'),
  SPEC: read('docs/design/specs/feature-tg.md'),
}

// V1 聚合条：与 chip 同一集号真源，点 E<n> 进入 episodeChip 并参与 AND 过滤
const v1 = (s = S) => /parseEpisodeRange[\s\S]{0,200}episodeRules/.test(s.FILTER)
  && /function episodeNumbersOfUnit\(/.test(s.FILTER)
  && /const \[episodeChip, setEpisodeChip\] = useState<number \| null>\(null\)/.test(s.FILTER)
  && /data-testid=\{`tg-filter-episode-E\$\{n\}`\}/.test(s.FILTER)
  && /episodeChip === null \|\| episodeNumbersOfUnit\(u, episodeRules\)\.includes\(episodeChip\)/.test(s.FILTER)
  && /function normalizeCnEpisodeText\(/.test(s.LANDING)
  && /normalizeCnEpisodeText\(/.test(s.LANDING.slice(s.LANDING.indexOf('export function parseEpisodeRange')))

// V2 对比区：显式跨互斥取全集；只展示 verdict/分辨率/体积/时长，不写 verdict
const v2 = (s = S) => /const \[compareHits, setCompareHits\]/.test(s.FILTER)
  && /listTgMonitorFilterMessages\(filter\.id,[\s\S]{0,160}onlyRegistered: false/.test(s.FILTER)
  && /data-testid="tg-filter-episode-compare"/.test(s.FILTER)
  && /data-testid="tg-filter-episode-compare-row"/.test(s.FILTER)
  && /const v = watermarkMarkVerdict\(u\)/.test(s.FILTER)
  && /data-verdict=\{v\}/.test(s.FILTER)
  && /compareUnits/.test(s.FILTER)
  && /m\?\.width && m\?\.height/.test(s.FILTER)
  && !/addBlacklist\(/.test(s.FILTER.slice(s.FILTER.indexOf('data-testid="tg-filter-episode-compare"'), s.FILTER.indexOf('data-testid="tg-filter-episode-compare"') + 6000))

// V5 紧凑单行：横向滚动 + nowrap，禁用 flex-wrap；不得出现已 NG 的旧常驻条 testid
const v5 = (s = S) => /data-testid="tg-filter-episode-bar"/.test(s.FILTER)
  && /overflow-x-auto/.test(s.FILTER)
  && /whitespace-nowrap/.test(s.FILTER)
  && !/tg-filter-precise/.test(s.FILTER)

// V6 原位清单：chip / 两互斥开关 / 默认不选 / 修正归属仍在
const v6 = (s = S) => /containerTestid="tg-filter-chip-bar"/.test(s.FILTER)
  && /data-testid="tg-filter-only-missing"/.test(s.FILTER)
  && /data-testid="tg-filter-only-registered"/.test(s.FILTER)
  && /setSelected\(new Set\(\)\)/.test(s.FILTER)
  && /reingestTestId="tg-filter-reingest"/.test(s.FILTER)
  && /## 9\.10/.test(s.SPEC)

const CHECKS = [['V1 剧集聚合条与 chip 同源（含中文集号）', v1],
  ['V2 同集对比区跨互斥取全集且只读', v2],
  ['V5 聚合条紧凑单行、旧常驻条未复活', v5],
  ['V6 原位清单零改动', v6]]
for (const [name, fn] of CHECKS) ok(name, fn())

if (process.argv.includes('--teeth')) {
  const mutant = (key, from, to, check, label) => {
    const next = { ...S, [key]: S[key].replace(from, to) }
    ok(`牙齿 ${label}`, next[key] !== S[key] && !check(next), '改坏未让判据变红')
  }
  mutant('FILTER', /const \[episodeChip, setEpisodeChip\] = useState<number \| null>\(null\)/,
    'const [episodeChip, setEpisodeChip] = useState<number | null>(6)', v1, 'V1 默认锁死 E6')
  mutant('FILTER', /episodeChip === null \|\| episodeNumbersOfUnit\(u, episodeRules\)\.includes\(episodeChip\)/,
    'true', v1, 'V1 聚合条不参与过滤')
  mutant('LANDING', /function normalizeCnEpisodeText\(/, 'function oldCnEpisodeText(', v1, 'V1 中文集号归一被删')
  mutant('FILTER', /onlyRegistered: false/, 'onlyRegistered: true', v2, 'V2 对比沿用互斥开关')
  mutant('FILTER', /data-testid="tg-filter-episode-compare"/, 'data-testid="gone"', v2, 'V2 对比区消失')
  mutant('FILTER', /overflow-x-auto/, 'flex-wrap', v5, 'V5 聚合条换行')
  mutant('FILTER', /containerTestid="tg-filter-chip-bar"/, 'containerTestid="gone"', v6, 'V6 chip 被移除')
}

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

async function liveGates() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const picked = await page.evaluate(async () => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      for (const r of rows) {
        const c = r.querySelector('[data-testid="tg-filter-hits-count"]')
        if (!((Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0) > 0)) continue
        const b = r.querySelector('button')
        if (!b) continue
        b.click()
        await new Promise((z) => setTimeout(z, 1500))
        if (document.querySelector('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')) return true
      }
      return false
    })
    if (!picked) { ok('L5 真栈命中夹具', false, 'dev 栈没有可用命中规则'); return }
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-episode-bar"]'),
      { timeout: 30000 },
    )
    const bar = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-episode-bar"]')
      const btns = [...el.querySelectorAll('[data-testid^="tg-filter-episode-E"]')]
      const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top))
      return { count: btns.length, height: Math.round(el.getBoundingClientRect().height),
        tops: [...new Set(tops)] }
    })
    ok('L5a 剧集聚合条单行紧凑', bar.count > 0 && bar.height <= 60 && bar.tops.length <= 1,
      JSON.stringify(bar))
    const n = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid^="tg-filter-episode-E"]')]
      const best = rows.map((b) => ({ b, n: Number((b.innerText.match(/\((\d+)\)/) || [])[1] || 0) }))
        .sort((a, b) => b.n - a.n)[0]
      if (!best) return null
      best.b.click()
      return Number((best.b.getAttribute('data-testid') || '').replace(/\D/g, ''))
    })
    if (!n) { ok('L5b 可点集号', false, '聚合条没有可点集号'); return }
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-episode-compare"]'),
      { timeout: 30000 },
    )
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"]').length > 0,
      { timeout: 30000 },
    ).catch(() => {})
    const compare = await page.evaluate(() => ({
      active: document.querySelector('[data-testid^="tg-filter-episode-E"][data-active="1"]')?.getAttribute('data-testid'),
      rows: [...document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"]')]
        .map((r) => ({ key: r.getAttribute('data-unit-key'), verdict: r.getAttribute('data-verdict') })),
      captions: [...document.querySelectorAll('[data-testid="tg-filter-episode-compare-row"] span[title]')]
        .map((s) => s.getAttribute('title') || '').filter(Boolean),
    }))
    ok('L5b 同集对比区呈现全集来源与 verdict',
      compare.active === `tg-filter-episode-E${n}` && compare.rows.length > 0
        && compare.rows.every((r) => ['0', '1', '2'].includes(r.verdict)),
      JSON.stringify({ n, active: compare.active, rows: compare.rows.length }))

    // 静态 V1 已钉死「与 chip 同一 parseEpisodeRange 真源」；真栈这里核对聚合计数、
    // 可见单元与跨互斥对比区三者同源，避免日历式 caption 让 chip 文本对照变成假红。
    const byEpisode = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')]
        .map((r) => r.getAttribute('data-unit-key')).sort())
    const barCount = await page.evaluate((num) => {
      const b = document.querySelector(`[data-testid="tg-filter-episode-E${num}"]`)
      return Number(((b ? b.innerText : '').match(/\((\d+)\)/) || [])[1] || 0)
    }, n)
    const compareKeys = compare.rows.map((r) => r.key)
    ok('L5c 聚合计数 = 可见单元 ⊆ 跨互斥对比全集', byEpisode.length > 0
      && barCount === byEpisode.length
      && byEpisode.every((k) => compareKeys.includes(k)),
      JSON.stringify({ n, barCount, visible: byEpisode.length, compare: compareKeys.length }))

    const inPlace = await page.evaluate(() => ({
      chip: !!document.querySelector('[data-testid="tg-filter-chip-bar"]'),
      missing: !!document.querySelector('[data-testid="tg-filter-only-missing"]'),
      registered: !!document.querySelector('[data-testid="tg-filter-only-registered"]'),
    }))
    ok('L5d chip 与互斥开关原位保留', inPlace.chip && inPlace.missing && inPlace.registered,
      JSON.stringify(inPlace))
  } finally {
    await browser.close?.()
  }
}
function finish() {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  liveGates().then(finish).catch((e) => { ok('L5 真栈异常', false, String(e)); finish() })
} else finish()
