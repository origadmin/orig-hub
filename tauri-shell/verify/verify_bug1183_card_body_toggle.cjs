'use strict'

/**
 * BUG-1183 验收：来源「卡片本体」即开合入口，不能只有 15px 组头文字可点。
 *
 * 静态：组头整行 / 收起态 quick 行都有 onClick，且跳过 button,a；
 *       --teeth 把 quick 的 onClick 或跳过守卫装回去必须判红。
 * 真机：点第二组卡片 quick 空白处展开；点组头整行收起；先开第一组再点第二组仍可展开；
 *       文字按钮只切一次；动作链接不误触发；展开全部仍有效。
 *
 * Run: node tauri-shell/verify/verify_bug1183_card_body_toggle.cjs [--teeth]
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
async function clickGroupBlank(page, part, groupIndex = 0) {
  // 直接点该组内的容器本体（event.target = 容器），模拟用户点卡片空白处。
  return page.evaluate((partId, gi) => {
    const g = document.querySelectorAll('[data-testid="episode-source-group"]')[gi]
    const el = g && g.querySelector(`[data-testid="${partId}"]`)
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, part, groupIndex)
}
async function state(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-testid="episode-source-group"]')]
    .map((g) => ({
      hash: g.dataset.hash,
      open: g.dataset.open,
      ul: getComputedStyle(g.querySelector('[data-testid="episode-source-group-items"]')).display,
      quick: g.querySelectorAll('[data-testid="episode-source-group-quick"]').length,
    })))
}

async function main() {
  console.log('A. static card-body entry')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const hasOnClickAfter = (s, testid) => {
    const at = s.indexOf(`data-testid="${testid}"`)
    if (at < 0) return false
    const oc = s.indexOf('onClick=', at)
    return oc > at && oc - at < 800
  }
  const guardCount = (src.match(/\.closest\('button,a'\)/g) || []).length
  check('A1 head row has card-body onClick', hasOnClickAfter(src, 'episode-source-group-head'))
  check('A2 quick row has card-body onClick', hasOnClickAfter(src, 'episode-source-group-quick'))
  check('A3 both handlers skip action buttons/links', guardCount >= 2, `guards=${guardCount}`)
  check('A4 label button keeps its own toggle',
    /onClick=\{\(\) => toggleSourceGroup\(g\.key\)\}\s*aria-expanded=\{open\}/.test(src))
  check('A5 group key is contentHash-based (not card index)',
    src.includes('`hash:${hash}`') && /const key = hash\s*\?/.test(src))
  if (TEETH) {
    const noQuick = src.replace(/(data-testid="episode-source-group-quick"[\s\S]{0,500}?)onClick=\{\(e\) => \{[\s\S]{0,400}?toggleSourceGroup\(g\.key\)[\s\S]{0,120}?\}\}/, '$1')
    check('T1 removing quick onClick must fail A2',
      !hasOnClickAfter(noQuick, 'episode-source-group-quick'))
    const noGuard = src.replace(/\.closest\('button,a'\)/g, '.closest("never")')
    check('T2 removing action-skip guard must fail A3',
      (noGuard.match(/\.closest\('button,a'\)/g) || []).length < 2)
  }

  console.log('B. live second-card toggle (real series with >=2 source groups)')
  const f = await fixture()
  check('B0 fixture found', !!f, f ? `series=${f.id} ep=${f.episodeNo}` : '')
  if (!f) throw new Error('no multi-group fixture')
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    check('B1 open series domain', await clickTestId(page, 'nav-series'))
    await sleep(900)
    check('B2 open fixture series', await page.evaluate((id) => {
      const h = window.__origPanel
      if (!h || typeof h.openSeries !== 'function') return false
      h.openSeries(id)
      return true
    }, f.id))
    await sleep(800)
    const eps = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    let focused = false
    for (let i = 0; i < eps; i += 1) {
      await clickTestId(page, 'episode-pick', i)
      await sleep(250)
      if ((await state(page)).length >= 2) { focused = true; break }
    }
    check('B3 focused multi-group episode', focused, `eps=${eps}`)
    if (!focused) throw new Error('could not focus multi-group episode')

    const initial = await state(page)
    check('B4 starts collapsed', initial.length >= 2 && initial.every((g) => g.open === '0'), JSON.stringify(initial))
    check('B4b distinct HASH groups (no same-hash merge)',
      initial.length === new Set(initial.map((g) => g.hash)).size, JSON.stringify(initial))

    check('B5 click second card body (quick blank)', await clickGroupBlank(page, 'episode-source-group-quick', 1))
    await sleep(350)
    let s = await state(page)
    check('B6 second group expanded by card body',
      s[1]?.open === '1' && s[1]?.ul === 'flex' && s[1]?.quick === 0, JSON.stringify(s))
    check('B6b first HASH group unchanged while second expands',
      s[0]?.open === '0', JSON.stringify(s))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1183-second-card-expanded.png'))

    check('B7 click second card head row collapses', await clickGroupBlank(page, 'episode-source-group-head', 1))
    await sleep(350)
    s = await state(page)
    check('B8 second group collapsed by head row', s[1]?.open === '0' && s[1]?.quick === 1, JSON.stringify(s))
    check('B8b first HASH group unchanged while second collapses',
      s[0]?.open === '0', JSON.stringify(s))

    check('B9 click first card head row', await clickGroupBlank(page, 'episode-source-group-head', 0))
    await sleep(300)
    check('B10 click second card body again', await clickGroupBlank(page, 'episode-source-group-quick', 1))
    await sleep(350)
    s = await state(page)
    check('B11 both groups can stay open', s[0]?.open === '1' && s[1]?.open === '1', JSON.stringify(s))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1183-both-open.png'))

    check('B12 label button toggles exactly once', await clickTestId(page, 'episode-source-group-toggle', 1))
    await sleep(350)
    s = await state(page)
    check('B13 second group closed (no double toggle)', s[1]?.open === '0', JSON.stringify(s))
    check('B13b first HASH group stays open (independent toggle)',
      s[0]?.open === '1', JSON.stringify(s))

    const actionSafe = await page.evaluate(() => {
      const g = document.querySelectorAll('[data-testid="episode-source-group"]')[1]
      const a = g?.querySelector('[data-testid="episode-source-group-quick-view"]')
      if (!a) return { found: false }
      const prevent = (e) => { e.preventDefault(); document.removeEventListener('click', prevent, true) }
      document.addEventListener('click', prevent, true)
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return { found: true, open: g.dataset.open }
    })
    await sleep(200)
    s = await state(page)
    check('B14 action link does not toggle card',
      actionSafe.found && s[1]?.open === '0', JSON.stringify({ actionSafe, s }))

    check('B15 expand-all still opens every group', await clickTestId(page, 'episode-sources-expand-all', 0))
    await sleep(350)
    s = await state(page)
    check('B16 expand-all keeps both groups open', s.every((g) => g.open === '1'), JSON.stringify(s))

    const errs = [
      ...(await page.consoleErrors()).filter((x) => !/Failed to load resource|favicon\.ico/.test(String(x))),
      ...(await page.pageErrors()),
    ]
    check('B17 no runtime errors', errs.length === 0, JSON.stringify(errs))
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
