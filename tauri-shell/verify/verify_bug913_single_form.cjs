#!/usr/bin/env node
'use strict'
/**
 * verify_bug913_single_form.cjs — 缓存入库弹窗「只允许标题 + 内容 + 带圈 ?」。
 *
 * 用户 2026-11-11 原话：
 *   「缓存入库问题,内容只有标题+内容+带圈?说明. 不存在第三种形式. 这是标准和规范.
 *     当前: 将编号 6 条视频（季 1 · EP1–EP6）/ 顺序（6 条 · 传入顺序 = 集号顺序，可调）
 *     这些内容是绝对性违规.」
 *
 * 三段（真实运行栈）：
 *   A vite 服务模块码：两段违规常驻说明句必须消失；合规三件套必须存在
 *     （区块标题「顺序」/ 带圈 `?` / 「落位 + 值」成对槽）；反向变异装回旧句判红；
 *   B CDP 真 DOM：弹窗内无违规整句、`tg-filter-cache-order-help` 存在且是带圈 `?`、
 *     `tg-filter-cache-forecast` 是「静态标题 + 值」两个 span；截图；
 *   C 真 DOM 反向变异：把旧句写回 forecast ⇒ B 的「无第三种形式」断言判红，恢复复测。
 *
 * 无 TG 夹具时 NO_FIXTURE exit 2（绝不假绿）。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 10000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

/* 违规形态：不带标题的整句常驻说明（既非标题/内容/?)。
   两种语言各一条，来自用户原话里的实际文案。 */
const VIOLATIONS = [
  /将编号 \$\{vids\} 条视频（季 \$\{effSeason\} · EP1–EP\$\{vids\}）/,
  /顺序（\$\{order\.length\} 条 · 传入顺序 = 集号顺序，可调）/,
  /Will number \$\{vids\} video\(s\) \(season/,
  /Order \(\$\{order\.length\} · order = episode numbers, adjustable\)/,
]
const DOM_VIOLATIONS = [
  /将编号\s*\d+\s*条视频（季\s*\d+\s*·\s*EP\d+–EP\d+）/,
  /顺序（\d+\s*条\s*·\s*传入顺序 = 集号顺序，可调）/,
  /Will number \d+ video\(s\) \(season/,
  /Order \(\d+ · order = episode numbers, adjustable\)/,
  // 同族「无标题整句」：只在没有前置标题时才违规 —— 新实现写成「季号 1」「剧集 新建 X」，
  // 因此这些模式在新 DOM 里必须不出现（标题/值之间不是 `→` 也不是整句）。
  /→\s*将落入季\s*\d+/,
  /→\s*will file into season\s*\d+/,
  /将新建『[^』]+』/,
  /将归入『[^』]+』/,
]

function contract(code) {
  return {
    noViolatingSentence: VIOLATIONS.every((re) => !re.test(code)),
    hasOrderTitle: /'顺序'|"顺序"|顺序/.test(code),
    hasCircleHelp: /tg-filter-cache-order-help/.test(code) && /HelpCircle/.test(code),
    hasLandingLabel: /落位|Landing/.test(code),
    forecastKeepsTestId: /tg-filter-cache-forecast/.test(code),
    helpIsRoundNoBorder: /rounded-full/.test(code) && !/border.*HelpCircle/.test(code),
    // 同族整句一并收口：季落入提示 / 剧集预览都必须带静态标题。
    seasonTargetLabelled: /tg-filter-cache-season-target/.test(code) &&
      !/将落入季 \$\{effSeason\}/.test(code),
    seriesTargetLabelled: !/将新建『|将归入『|will file into season/.test(code),
  }
}

async function segmentA() {
  console.log('\n[A] vite 服务模块码契约 + 反向变异验牙')
  const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
  check('A:模块可取', r.status === 200, `status=${r.status}`)
  check('A:模块非空壳', r.body.length > 100000, `bytes=${r.body.length}`)
  const c = contract(r.body)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  const legacy = r.body
    .replace(/const vids = /, 'const vids = /' + '将编号 ${vids} 条视频（季 ${effSeason} · EP1–EP${vids}）/ + /')
  check('A:reverse:装回「将编号…」整句使 noViolatingSentence 判红',
    legacy !== r.body && !contract(legacy).noViolatingSentence)

  // 用必然存在的 testid 字面量做锚点，避免依赖单/双引号形态（vite 转译会改引号）。
  const legacyOrder = r.body.replace(
    'tg-filter-cache-order-help', '顺序（${order.length} 条 · 传入顺序 = 集号顺序，可调）')
  check('A:reverse:装回「顺序（…）」整句使 noViolatingSentence 判红',
    legacyOrder !== r.body && !contract(legacyOrder).noViolatingSentence)

  const noHelp = r.body.replace(/tg-filter-cache-order-help/g, 'order-help-gone')
  check('A:reverse:删掉带圈 ? 使 hasCircleHelp 判红',
    !contract(noHelp).hasCircleHelp)
  evidence('bug913_module_contract.json', { contract: c, bytes: r.body.length })
}

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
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
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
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

function measure(page) {
  return page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
    const text = dlg ? dlg.innerText : ''
    const help = document.querySelector('[data-testid="tg-filter-cache-order-help"]')
    const fc = document.querySelector('[data-testid="tg-filter-cache-forecast"]')
    const spans = fc ? Array.from(fc.querySelectorAll('span')) : []
    const cs = help ? getComputedStyle(help) : null
    const r = help ? help.getBoundingClientRect() : null
    return {
      dialogText: text,
      help: help ? {
        exists: true,
        rounded: cs.borderRadius,
        hasBorder: parseFloat(cs.borderTopWidth) > 0,
        w: Math.round(r.width), h: Math.round(r.height),
        hasSvg: !!help.querySelector('svg'),
        title: help.getAttribute('title') || '',
        aria: help.getAttribute('aria-label') || '',
      } : { exists: false },
      forecast: fc ? {
        exists: true,
        label: spans[0]?.textContent.trim() ?? '',
        value: spans[1]?.textContent.trim() ?? '',
        text: fc.textContent.trim(),
      } : { exists: false },
      rows: document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]').length,
    }
  })
}

function domContract(m) {
  return {
    noViolatingSentenceInDom: DOM_VIOLATIONS.every((re) => !re.test(m.dialogText)),
    helpExists: m.help.exists,
    helpIsRoundNoBorder: m.help.exists && parseFloat(m.help.rounded) >= 8 &&
      m.help.hasBorder === false,
    helpHasSvg: m.help.exists && m.help.hasSvg,
    helpHasExplanation: m.help.exists && (m.help.title.length > 6 || m.help.aria.length > 6),
    forecastHasLabelAndValue: m.forecast.exists && !!m.forecast.label && !!m.forecast.value,
    forecastLabelIsStatic: m.forecast.exists && /落位|Landing/.test(m.forecast.label),
  }
}

async function main() {
  const t0 = Date.now()
  let browser
  try {
    await segmentA()
    browser = await cdp.launch()
    const page = await browser.newPage()
    const opened = await openCacheDialog(page)
    if (!opened) {
      console.log('\nNO_FIXTURE: 真实栈没有可用的 TG 缓存入库入口，UI 段未验收（不假绿）。')
      evidence('bug913_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    console.log('\n[B] CDP 真实 DOM：只允许标题 + 内容 + 带圈 ?')
    const m = await measure(page)
    const c = domContract(m)
    for (const [k, v] of Object.entries(c)) check(`B:${k}`, v, JSON.stringify(m.forecast))
    check('B:顺序行非空壳（有真实行）', m.rows > 0, `rows=${m.rows}`)
    await page.screenshot(path.join(SHOTS, 'bug913_single_form.png'))
    console.log(`  screenshot -> ${path.join(SHOTS, 'bug913_single_form.png')}`)

    console.log('\n[C] 真 DOM 反向变异：把旧整句写回')
    const mutated = await page.evaluate(() => {
      const fc = document.querySelector('[data-testid="tg-filter-cache-forecast"]')
      const before = fc ? fc.innerHTML : ''
      if (fc) fc.innerHTML = '<span>将编号 6 条视频（季 1 · EP1–EP6）</span>'
      const dlg = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
      const text = dlg ? dlg.innerText : ''
      if (fc) fc.innerHTML = before
      return { text }
    })
    check('C:装回旧句后 DOM 出现违规整句（noViolatingSentenceInDom 有牙）',
      DOM_VIOLATIONS.some((re) => re.test(mutated.text)), mutated.text.slice(0, 80))
    const restored = domContract(await measure(page))
    check('C:恢复后全部判据重新为真',
      Object.values(restored).every(Boolean),
      JSON.stringify(Object.entries(restored).filter(([, v]) => !v)))

    evidence('bug913_measurements.json', { before: m, contract: c, restored })
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug913_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug913_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
