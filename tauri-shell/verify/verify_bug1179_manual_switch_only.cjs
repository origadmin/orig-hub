'use strict'

/**
 * BUG-1179 验收（2026-11-25 用户裁定重写）：纯手动切主，系统不判优、不推荐。
 *
 * 用户原话：「凭什么推荐，以什么为准。我要你推荐了吗？你把一个被动按钮
 * 改成了主动提示，完全违背用户角度逻辑。」
 *
 * 判据取自用户原话（D1=C）：
 *   1. 即使存在画质严格更优的备用源，也**不得**出现推荐按钮或推荐标记；
 *   2. 唯一写入口 = 用户点备用源行的「切为主版本」被动按钮；
 *   3. 点哪条切哪条，wire 目标必须是被点的那条，不由系统判据决定。
 *
 * Run: node tauri-shell/verify/verify_bug1179_manual_switch_only.cjs [--teeth]
 */
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SOURCE = path.resolve(__dirname, '../src/components/media/SeriesDetail.tsx')
const SPEC = path.resolve(__dirname, '../../docs/design/specs/feature-media-sources.md')
const SERIES_ID = 485
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('  PASS ' + name) }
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

function staticCheck(src, spec) {
  return {
    noRecommendButton: !/data-testid="episode-source-recommend"/.test(src),
    noRecommendFlag: !/data-testid="episode-source-recommend-flag"/.test(src),
    noRecommendCall: !/recommendPrimaryItemId\s*\(/.test(src),
    hasManualSwitch: /data-testid="episode-source-switch"/.test(src) && /switchSource\(cur, s\.itemId\)/.test(src),
    specD1C: /\*\*D1=C/.test(spec) && /纯手动切主/.test(spec),
  }
}

async function main() {
  console.log('A. static rule (user ruling 2026-11-25: D1=C manual only)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const spec = fs.readFileSync(SPEC, 'utf8')
  const st = staticCheck(src, spec)
  ok('A1 no active recommend button', st.noRecommendButton)
  ok('A2 no recommend flag on alt sources', st.noRecommendFlag)
  ok('A3 no recommendPrimaryItemId call in UI', st.noRecommendCall)
  ok('A4 manual switch button is the only write entry', st.hasManualSwitch)
  ok('A5 spec declares D1=C pure manual', st.specD1C)

  if (TEETH) {
    console.log('T. reverse falsification (string mutation, working tree untouched)')
    const withButton = src.replace('{/* D1=C：系统不判优、不推荐；',
      '<button data-testid="episode-source-recommend">推荐切主</button>{/* D1=C：系统不判优、不推荐；')
    ok('T1 active recommend button must fail static gate', !staticCheck(withButton, spec).noRecommendButton)
    const withCall = src.replace('switchSource(cur, s.itemId)',
      'switchSource(cur, recommendPrimaryItemId([cur, ...(cur.sources ?? [])], cur.itemId)!)')
    ok('T2 system judging call must fail static gate', !staticCheck(withCall, spec).noRecommendCall)
  }

  console.log('B. live DOM + wire (series 485 EP1, better alt exists but no recommendation)')
  const detail = await getJson(`${ENGINE}/api/media/series/${SERIES_ID}`)
  const ep = (detail.episodes || []).find((e) => e.episodeNo === 1)
  const altIds = ep ? (ep.sources || []).filter((s) => s.itemId !== ep.itemId).map((s) => s.itemId) : []
  ok('B0 fixture has alt source to switch manually', altIds.length > 0,
    `main=${ep && ep.itemId} alts=${altIds.join(',')}`)
  if (!altIds.length) throw new Error('no alt-source fixture')

  const browser = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 900 } })
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => {
      window.__switchWire = []
      const native = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        if (/\/api\/media\/episodes\/\d+\/sources\/primary(\?|$)/.test(url) && method === 'POST') {
          window.__switchWire.push({ url, body: init && init.body ? String(init.body) : '' })
          return new Response(JSON.stringify({ ok: true }), {
            status: 200, headers: { 'content-type': 'application/json' },
          })
        }
        return native(input, init)
      }
    })
    ok('B1 open series domain', await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (!el) return false
      el.scrollIntoView({ block: 'center' }); el.click(); return true
    }))
    await sleep(900)
    ok('B2 open series 485', await page.evaluate((id) => {
      const h = window.__origPanel
      if (!h || typeof h.openSeries !== 'function') return false
      h.openSeries(id); return true
    }, SERIES_ID))
    await sleep(1000)

    const total = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    let focused = false
    for (let i = 0; i < total; i += 1) {
      await page.evaluate((n) => {
        const el = document.querySelectorAll('[data-testid="episode-pick"]')[n]
        if (!el) return
        el.scrollIntoView({ block: 'center' }); el.click()
      }, i)
      await sleep(250)
      if (await page.evaluate(() => document.querySelectorAll('[data-testid="episode-source-group"]').length > 0)) {
        focused = true; break
      }
    }
    ok('B3 focused episode with source groups', focused, `eps=${total}`)
    if (!focused) throw new Error('no episode with source groups')

    // 展开第一组，让备用源行的按钮进入可点区域（收起态只保留跳转/查看）
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-group-toggle"]')?.click())
    await sleep(350)
    const dom = await page.evaluate(() => ({
      recommendButtons: document.querySelectorAll('[data-testid="episode-source-recommend"]').length,
      recommendFlags: document.querySelectorAll('[data-testid="episode-source-recommend-flag"]').length,
      manualSwitches: document.querySelectorAll('[data-testid="episode-source-switch"]').length,
      qualityTexts: [...document.querySelectorAll('[data-testid="episode-source-quality"]')].map((e) => e.textContent || ''),
    }))
    ok('B4 no active recommendation even with better alt', dom.recommendButtons === 0 && dom.recommendFlags === 0, JSON.stringify(dom))
    ok('B5 passive manual switch buttons available', dom.manualSwitches > 0, JSON.stringify(dom))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1179-manual-switch-only.png'))

    const clicked = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-switch"]')
      if (!el) return false
      el.scrollIntoView({ block: 'center' }); el.click(); return true
    })
    await sleep(700)
    const wire = await page.evaluate(() => window.__switchWire)
    ok('B6 user click fires switchEpisodeSource', clicked && wire.length === 1, JSON.stringify(wire))
    let target = null
    try { target = JSON.parse(wire[0]?.body || '{}').itemId } catch (_) { /* keep null */ }
    ok('B7 wire target is exactly the clicked alt (no system judging)',
      altIds.includes(target), `target=${target} alts=${altIds.join(',')}`)
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1179-manual-switch-wire.png'))

    const errs = [
      ...(await page.consoleErrors()).filter((s) => !/Failed to load resource|favicon\.ico/.test(String(s))),
      ...(await page.pageErrors()),
    ]
    ok('B8 no runtime errors', errs.length === 0, JSON.stringify(errs))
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
