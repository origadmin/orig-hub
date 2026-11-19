#!/usr/bin/env node
'use strict'
/**
 * BUG-1110 复报：来源组必须有「组的操作概念」，且组内不得二次展开。
 * 真栈 CDP：找一组至少两个来源组的真实剧集，验证单组开关 / 全部开关 / 组内单层。
 */
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SHOTS = path.resolve(__dirname, '../../verify_shots/bug1110')
fs.mkdirSync(SHOTS, { recursive: true })
let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => {
        try { resolve(JSON.parse(buf)) } catch (e) { reject(e) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

async function fixture() {
  const list = await getJson(`${ENGINE}/api/media/series`)
  for (const s of list.items || []) {
    const d = await getJson(`${ENGINE}/api/media/series/${s.id}`)
    for (const e of d.episodes || []) {
      const groups = new Set((e.sources || []).map((x) => x.contentHash || `item:${x.itemId}`))
      if (groups.size >= 2) return { id: s.id, title: s.title, episodeNo: e.episodeNo, groups: groups.size }
    }
  }
  return null
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await sleep(250)
  }
  return 0
}

async function clickTestId(page, id, nth = 0) {
  return page.evaluate((s, i) => {
    const el = document.querySelectorAll(`[data-testid="${s}"]`)[i]
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, id, nth)
}

;(async () => {
  const f = await fixture()
  check('R0 真栈存在多来源组夹具', !!f, f ? `series=${f.id} ep=${f.episodeNo} groups=${f.groups}` : '')
  if (!f) throw new Error('no multi-group source fixture')

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    check('R1 app mounted', await waitFor(page, '[data-testid^="nav-"]') > 0)
    check('R2 open series domain', await clickTestId(page, 'nav-series'))
    await sleep(1200)
    check('R3 series cards rendered', await waitFor(page, '[data-testid="series-card"]') > 0)

    const opened = await page.evaluate((id) => {
      const h = window.__origPanel
      if (!h || typeof h.openSeries !== 'function') return false
      h.openSeries(id)
      return true
    }, f.id)
    check('R4 open fixture series by id', opened)
    check('R5 episode picker rendered', await waitFor(page, '[data-testid="episode-picker"]') > 0)

    const total = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    let focused = false
    for (let i = 0; i < total; i += 1) {
      await clickTestId(page, 'episode-pick', i)
      await sleep(350)
      const n = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-source-group"]').length)
      if (n >= 2) { focused = true; break }
    }
    check('R6 focused an episode with >=2 source groups', focused, `eps=${total}`)
    if (!focused) throw new Error('could not focus multi-group episode')

    const initial = await page.evaluate(() => ({
      groups: [...document.querySelectorAll('[data-testid="episode-source-group"]')].map((e) => e.dataset.open),
      hidden: [...document.querySelectorAll('[data-testid="episode-source-group-items"]')]
        .every((e) => getComputedStyle(e).display === 'none'),
      altToggles: document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length,
    }))
    check('R7 all groups start closed', initial.groups.every((v) => v === '0'), JSON.stringify(initial.groups))
    check('R8 group bodies hidden by display, not hidden attr', initial.hidden)
    check('R9 no per-item second expand toggle', initial.altToggles === 0, `n=${initial.altToggles}`)

    check('R10 click one group toggle', await clickTestId(page, 'episode-source-group-toggle', 0))
    await sleep(300)
    const one = await page.evaluate(() => ({
      opens: [...document.querySelectorAll('[data-testid="episode-source-group"]')].map((e) => e.dataset.open),
      visibleItems: [...document.querySelectorAll('[data-testid="episode-source-group-items"]')]
        .filter((e) => getComputedStyle(e).display !== 'none').length,
    }))
    check('R11 only that group opens', one.opens.filter((v) => v === '1').length === 1, JSON.stringify(one.opens))
    check('R12 opened group renders all its items once', one.visibleItems === 1, JSON.stringify(one))

    check('R13 bulk expand-all', await clickTestId(page, 'episode-sources-expand-all'))
    await sleep(300)
    const all = await page.evaluate(() => ({
      groups: [...document.querySelectorAll('[data-testid="episode-source-group"]')].map((e) => e.dataset.open),
      visibleItems: [...document.querySelectorAll('[data-testid="episode-source-group-items"]')]
        .filter((e) => getComputedStyle(e).display !== 'none').length,
    }))
    check('R14 all groups open by one bulk action', all.groups.every((v) => v === '1'), JSON.stringify(all.groups))
    check('R15 no nested expand appears after bulk action',
      await page.evaluate(() => document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length) === 0)
    await page.screenshot(path.join(SHOTS, '01-source-groups-single-level.png'))
    check('R16 screenshot saved', fs.existsSync(path.join(SHOTS, '01-source-groups-single-level.png')))

    const errs = [
      ...(await page.consoleErrors()).filter((s) => !/Failed to load resource|favicon\.ico/.test(String(s))),
      ...(await page.pageErrors()),
    ]
    check('R17 no page errors', errs.length === 0, errs.slice(0, 2).join(' | '))
  } finally {
    await browser.close()
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error('FAIL script error', e); process.exitCode = 1 })
