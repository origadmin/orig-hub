'use strict'

/**
 * BUG-1178 验收：来源「不同内容」分组必须按钮唯一、收起内容不残留。
 *
 * 真栈 CDP：找一组多来源组的真实剧集，断言
 *   U1 收起态每组一块 quick；U2 展开后该组 quick 块消失；
 *   U3 同一 itemId 的跳转/查看按钮恒 ≤1；U4 组内 <ul> 仍按 display 隐藏（BUG-1110 不回退）。
 * --teeth：静态反向证伪——把 quick 块改回无条件渲染，静态门必须判红。
 *
 * Run: node tauri-shell/verify/verify_bug1178_source_button_uniqueness.cjs [--teeth]
 */
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SOURCE = path.resolve(__dirname, '../src/components/media/SeriesDetail.tsx')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => { try { resolve(JSON.parse(buf)) } catch (e) { reject(e) } })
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
      if (groups.size >= 2) return { id: s.id, episodeNo: e.episodeNo }
    }
  }
  return null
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

async function main() {
  console.log('A. static rule (feature-media-sources.md D2=B)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  check('A1 quick block gated by !open', /\{!open \? \(\s*\n\s*<div[\s\S]{0,400}data-testid="episode-source-group-quick"/.test(src))
  check('A2 quick block close marker present', (() => {
    const start = src.indexOf('data-testid="episode-source-group-quick"')
    const close = src.indexOf(') : null}', start)
    const ul = src.indexOf('<ul', start)
    return start > 0 && close > start && ul > close && close - start < 8000
  })())
  if (TEETH) {
    const mutant = src.replace('{!open ? (\n                          <div\n                            className="flex flex-wrap cursor-pointer items-center gap-1 border-t',
      '<div\n                            className="flex flex-wrap cursor-pointer items-center gap-1 border-t')
    check('T1 unconditional quick block must fail static gate',
      !/\{!open \? \(\s*\n\s*<div[\s\S]{0,400}data-testid="episode-source-group-quick"/.test(mutant))
  }

  console.log('B. live DOM uniqueness (real series with >=2 source groups)')
  const f = await fixture()
  check('B0 fixture found', !!f, f ? `series=${f.id} ep=${f.episodeNo}` : '')
  if (!f) throw new Error('no multi-group fixture')

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    check('B1 open series domain', await clickTestId(page, 'nav-series'))
    await sleep(900)
    const opened = await page.evaluate((id) => {
      const h = window.__origPanel
      if (!h || typeof h.openSeries !== 'function') return false
      h.openSeries(id)
      return true
    }, f.id)
    check('B2 open fixture series', opened)
    await sleep(800)
    const total = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    let focused = false
    for (let i = 0; i < total; i += 1) {
      await clickTestId(page, 'episode-pick', i)
      await sleep(250)
      if (await page.evaluate(() => document.querySelectorAll('[data-testid="episode-source-group"]').length) >= 2) { focused = true; break }
    }
    check('B3 focused multi-group episode', focused, `eps=${total}`)
    if (!focused) throw new Error('could not focus multi-group episode')

    const closed = await page.evaluate(() => ({
      groups: document.querySelectorAll('[data-testid="episode-source-group"]').length,
      quick: document.querySelectorAll('[data-testid="episode-source-group-quick"]').length,
      ulHidden: [...document.querySelectorAll('[data-testid="episode-source-group-items"]')]
        .every((e) => getComputedStyle(e).display === 'none'),
    }))
    check('B4 every closed group has exactly one quick block', closed.quick === closed.groups && closed.groups > 0, JSON.stringify(closed))
    check('B5 collapsed group bodies hidden by display', closed.ulHidden)
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1178-collapsed-one-quick-per-group.png'))

    await clickTestId(page, 'episode-source-group-toggle', 0)
    await sleep(300)
    const openedState = await page.evaluate(() => {
      const groups = [...document.querySelectorAll('[data-testid="episode-source-group"]')]
      const openIdx = groups.findIndex((g) => g.dataset.open === '1')
      const openGroup = groups[openIdx]
      const quick = openGroup ? openGroup.querySelectorAll('[data-testid="episode-source-group-quick"]').length : -1
      const dupes = {}
      for (const id of ['episode-source-group-quick-jump-tg', 'episode-source-group-quick-view',
        'episode-source-jump-tg', 'episode-source-view']) {
        for (const el of document.querySelectorAll(`[data-testid="${id}"]`)) {
          const owner = el.closest('[data-testid="episode-source-group"]')
          const item = el.closest('[data-item-id]')
          const k = `${id}:${owner ? groups.indexOf(owner) : '?'}:${item ? item.getAttribute('data-item-id') : '?'}`
          dupes[k] = (dupes[k] || 0) + 1
        }
      }
      // R1（用户 2026-11-25「内容重复显示」）：组内不再渲染指纹，
      // 一屏内同一 hash 只应由组头出现一次。
      const headText = openGroup?.querySelector('[data-testid="episode-source-group-toggle"]')?.textContent || ''
      const innerFingerprints = openGroup
        ? [...openGroup.querySelectorAll('[data-testid]')]
            .filter((e) => /内容\s+[0-9a-f]{12}/.test(e.textContent || ''))
            .filter((e) => !e.closest('[data-testid="episode-source-group-toggle"]'))
            .filter((e) => !e.closest('[data-testid="episode-source-group-head"]')).length
        : -1
      return {
        openIdx, quick, dupes: Object.values(dupes).filter((n) => n > 1).length,
        headText, innerFingerprints,
      }
    })
    check('B6 expanded group drops its quick block', openedState.quick === 0, JSON.stringify(openedState))
    check('B7 no source function button rendered twice', openedState.dupes === 0, JSON.stringify(openedState))
    check('B9 R1 fingerprint rendered once in group (no duplicate content row)',
      openedState.innerFingerprints === 0, JSON.stringify(openedState))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1178-expanded-no-dup-buttons.png'))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1176-fingerprint-not-duplicated.png'))
    const errs = [
      ...(await page.consoleErrors()).filter((s) => !/Failed to load resource|favicon\.ico/.test(String(s))),
      ...(await page.pageErrors()),
    ]
    check('B8 no runtime errors', errs.length === 0, JSON.stringify(errs))
  } catch (e) {
    fails.push('CDP exception')
    console.log('  EXCEPTION ' + (e && e.stack ? e.stack : e))
  } finally {
    await browser.close()
  }

  console.log(`\nRESULT ${pass} PASS / ${fails.length} FAIL`)
  if (fails.length) { console.log('FAILED: ' + fails.join(' | ')); process.exitCode = 1 }
}
main()
