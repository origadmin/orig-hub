'use strict'

/**
 * BUG-1179 验收：媒体详情「推荐切主」按钮必须在备用源严格更优时出现，
 * 点击后真发 switchEpisodeSource 且目标 itemId 是更优的那一条。
 *
 * 真栈 CDP：series 485 EP1 主 itemId=1260（720p/3638kbps/236MB），
 * 备用 itemId=3201（1438p/6634kbps/483MB）严格更优。
 *  - B1 主版本行出现且仅出现一颗 episode-source-recommend；
 *  - B2 点击后 wire POST /api/media/episodes/<epId>/sources/primary 的 body.itemId=3201；
 *  - B3 无运行期错误。
 * --teeth：静态反向证伪——把候选全集装回 cur.sources（不含主条目）必须判红。
 *
 * Run: node tauri-shell/verify/verify_bug1179_recommend_primary.cjs [--teeth]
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
const shortEdge = (s) => Math.min(s.width || 0, s.height || 0)
const rank = (s) => [shortEdge(s), s.bitrateKbps > 0 ? s.bitrateKbps : 0, s.size > 0 ? s.size : 0]
function better(a, b) {
  const ar = rank(a); const br = rank(b)
  for (let i = 0; i < ar.length; i += 1) {
    if (ar[i] > br[i]) return true
    if (ar[i] < br[i]) return false
  }
  return false
}

async function main() {
  console.log('A. static rule (BUG-1179 candidate set)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const fixed = 'recommendPrimaryItemId([cur, ...(cur.sources ?? [])], cur.itemId)'
  ok('A1 candidate set includes current item', src.includes(fixed))
  ok('A2 spec keeps D1=B (recommend-only, no auto switch)',
    fs.readFileSync(SPEC, 'utf8').includes('D1=B'))
  if (TEETH) {
    const mutant = src.replace(fixed, 'recommendPrimaryItemId(cur.sources ?? [], cur.itemId)')
    ok('T1 old candidate set must fail static gate', !mutant.includes(fixed) && mutant.includes('recommendPrimaryItemId(cur.sources ?? [], cur.itemId)'))
  }

  console.log('B. live DOM + wire (series 485 EP1)')
  const detail = await getJson(`${ENGINE}/api/media/series/${SERIES_ID}`)
  const ep = (detail.episodes || []).find((e) => e.episodeNo === 1)
  const best = ep ? (ep.sources || []).filter((s) => s.itemId !== ep.itemId && better(s, ep)).sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))[0] : null
  ok('B0 fixture has strictly better alt source', !!best,
    best ? `main=${ep.itemId} best=${best.itemId}` : `series=${SERIES_ID} ep1 missing`)
  if (!best) throw new Error('no better-alt fixture')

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
    const eps = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    let ep1 = false
    for (let i = 0; i < eps; i += 1) {
      await page.evaluate((n) => {
        const el = document.querySelectorAll('[data-testid="episode-pick"]')[n]
        if (!el) return
        el.scrollIntoView({ block: 'center' }); el.click()
      }, i)
      await sleep(250)
      if (await page.evaluate(() => document.querySelector('[data-testid="episode-source-recommend"]') !== null)) { ep1 = true; break }
    }
    ok('B3 recommend button appears on the better-alt episode', ep1, `eps=${eps}`)
    if (!ep1) throw new Error('recommend button still missing')
    const count = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-source-recommend"]').length)
    ok('B4 recommend button unique', count === 1, `count=${count}`)
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1179-recommend-primary-visible.png'))
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-recommend"]')
      el.scrollIntoView({ block: 'center' }); el.click()
    })
    await sleep(700)
    const wire = await page.evaluate(() => window.__switchWire)
    ok('B5 switchEpisodeSource really fired', wire.length === 1, JSON.stringify(wire))
    let target = null
    try { target = JSON.parse(wire[0]?.body || '{}').itemId } catch (_) { /* keep null */ }
    ok('B6 wire target is the strictly better item', target === best.itemId,
      `target=${target} expect=${best.itemId} body=${wire[0]?.body}`)
    const errs = [
      ...(await page.consoleErrors()).filter((s) => !/Failed to load resource|favicon\.ico/.test(String(s))),
      ...(await page.pageErrors()),
    ]
    ok('B7 no runtime errors', errs.length === 0, JSON.stringify(errs))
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
