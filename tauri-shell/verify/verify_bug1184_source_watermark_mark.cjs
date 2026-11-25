'use strict'

/**
 * BUG-1184 验收：剧集详情来源行就地标第三方脏水印 / 取消。
 *
 * 静态：主备来源行动作条都有 mark-dirty 按钮，PATCH body 只含 watermarkVerdict，双语齐备；
 *       --teeth 把按钮或 PATCH body 装回旧形态必须判红。
 * 真机：真栈点备用源按钮 → 捕获 PATCH body=2 → 徽标变「第三方脏水印」；再点 → body=0 → 徽标消失；
 *       主版本行同样可标；夹具 verdict 在 finally 中还原（反向突变不留痕）。
 *
 * Run: node tauri-shell/verify/verify_bug1184_source_watermark_mark.cjs [--teeth]
 */
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const ROOT = path.resolve(__dirname, '../..')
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
async function patchVerdict(id, verdict) {
  const r = await fetch(`${ENGINE}/api/media/items/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ watermarkVerdict: verdict }),
  })
  return r.status
}
async function fixture() {
  const list = await getJson(`${ENGINE}/api/media/series`)
  for (const s of list.items || []) {
    const d = await getJson(`${ENGINE}/api/media/series/${s.id}`)
    for (const e of d.episodes || []) {
      if ((e.sources || []).length > 0) {
        return {
          id: s.id,
          episodeNo: e.episodeNo,
          primaryId: e.itemId,
          primaryVerdict: e.watermarkVerdict ?? 0,
          altId: e.sources[0].itemId,
          altVerdict: e.sources[0].watermarkVerdict ?? 0,
        }
      }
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
async function markState(page, testId) {
  return page.evaluate((id) => {
    const b = document.querySelector(`[data-testid="${id}"]`)
    if (!b) return null
    const group = b.closest('[data-testid="episode-source-group"]')
      || b.closest('[data-testid="episode-source-primary-row"]')
    return {
      label: b.textContent.trim(),
      verdict: b.dataset.verdict,
      badge: group ? [...group.querySelectorAll('[data-testid$="verdict"],[data-testid$="verdict-alt"]')]
        .map((e) => e.textContent.trim()) : [],
    }
  }, testId)
}
async function wire(page) {
  return page.evaluate(() => (window.__wire || []).map((w) => ({
    url: w.url, method: w.method, body: w.body, status: w.status,
  })))
}
async function clearWire(page) { await page.evaluate(() => { window.__wire = [] }) }

async function main() {
  console.log('A. static contract')
  const detail = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/media/SeriesDetail.tsx'), 'utf8')
  const zh = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/en-US.json'), 'utf8')
  const patchBody = /patchMediaItem\(itemId, \{ watermarkVerdict: verdict \}\)/.test(detail)
  check('A1 primary + alt mark buttons rendered',
    detail.includes('data-testid={SRC_TID.markDirty}')
    && detail.includes('data-testid={altSourceTestId(SRC_TID.markDirty)}'))
  check('A2 PATCH writes only watermarkVerdict', patchBody)
  check('A3 dirty/unknown constants drive toggle',
    /WATERMARK_VERDICT_DIRTY/.test(detail) && /WATERMARK_VERDICT_UNKNOWN/.test(detail)
    && /markSourceWatermark\(/.test(detail))
  check('A4 i18n mark/clear keys in both locales',
    [zh, en].every((s) => s.includes('"media.watermark.markDirty"') && s.includes('"media.watermark.clearDirty"')))
  if (TEETH) {
    const noButton = detail.replace('data-testid={altSourceTestId(SRC_TID.markDirty)}',
      'data-testid={altSourceTestId(SRC_TID.markDirtyOld)}')
    check('T1 removing alt button must fail A1',
      !noButton.includes('data-testid={altSourceTestId(SRC_TID.markDirty)}'))
    const wrongBody = detail.replace('patchMediaItem(itemId, { watermarkVerdict: verdict })',
      'patchMediaItem(itemId, { title: verdict })')
    check('T2 wrong PATCH body must fail A2',
      !/patchMediaItem\(itemId, \{ watermarkVerdict: verdict \}\)/.test(wrongBody))
  }

  console.log('B. live mark / clear with captured PATCH body')
  const f = await fixture()
  check('B0 fixture found', !!f, f ? JSON.stringify(f) : '')
  if (!f) throw new Error('no episode with alt source')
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
      if (await page.evaluate(() => document.querySelectorAll('[data-testid="episode-source-group"]').length) > 0) {
        focused = true
        break
      }
    }
    check('B3 focused episode with sources', focused, `eps=${eps}`)
    if (!focused) throw new Error('no episode with source groups')

    await page.evaluate(() => {
      window.__wire = []
      const native = window.fetch.bind(window)
      window.fetch = async (...args) => {
        const url = typeof args[0] === 'string' ? args[0] : ((args[0] && args[0].url) || '')
        const init = args[1] || {}
        const res = await native(...args)
        if (url.includes('/api/media/items/') && String(init.method || '').toUpperCase() === 'PATCH') {
          window.__wire.push({ url, method: init.method, body: String(init.body || ''), status: res.status })
        }
        return res
      }
    })

    check('B4 expand primary action row', await clickTestId(page, 'episode-source-toggle', 0))
    await sleep(300)
    const primaryBefore = await markState(page, 'episode-source-mark-dirty')
    check('B5 primary mark button visible', primaryBefore !== null && primaryBefore.label === '标为第三方脏水印',
      JSON.stringify(primaryBefore))

    // 主版本「展开」按 BUG-1083 会顺带展开全部组；这里只在未展开时才点组头。
    const groupAlreadyOpen = await page.evaluate(() =>
      document.querySelector('[data-testid="episode-source-group"]')?.dataset.open === '1')
    check('B6 alt source group expanded',
      groupAlreadyOpen || await clickTestId(page, 'episode-source-group-toggle', 0))
    await sleep(300)
    const altTestId = 'episode-source-mark-dirty-alt'
    const altBefore = await markState(page, altTestId)
    check('B7 alt mark button visible', altBefore !== null && altBefore.label === '标为第三方脏水印',
      JSON.stringify(altBefore))

    await clearWire(page)
    check('B8 click alt mark dirty', await clickTestId(page, altTestId, 0))
    await sleep(700)
    let calls = await wire(page)
    const altPatch = calls.find((w) => w.url.endsWith(`/api/media/items/${f.altId}`))
    check('B9 alt PATCH target + body=2 + 200',
      !!altPatch && JSON.parse(altPatch.body).watermarkVerdict === 2 && altPatch.status === 200,
      JSON.stringify(calls))
    check('B9b PATCH carries no title/contentType',
      !!altPatch && !/title|contentType/.test(altPatch.body), JSON.stringify(altPatch))
    let altAfter = await markState(page, altTestId)
    check('B10 alt badge + button flip to dirty state',
      altAfter?.verdict === '2' && altAfter.label === '取消脏水印标记'
      && altAfter.badge.some((x) => x.includes('第三方脏水印')), JSON.stringify(altAfter))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1184-source-mark-dirty.png'))

    await clearWire(page)
    check('B11 click alt clear dirty', await clickTestId(page, altTestId, 0))
    await sleep(700)
    calls = await wire(page)
    const altClear = calls.find((w) => w.url.endsWith(`/api/media/items/${f.altId}`))
    check('B12 alt clear PATCH body=0',
      !!altClear && JSON.parse(altClear.body).watermarkVerdict === 0 && altClear.status === 200,
      JSON.stringify(calls))
    altAfter = await markState(page, altTestId)
    check('B13 alt badge gone after clear',
      altAfter?.verdict === '0' && altAfter.label === '标为第三方脏水印'
      && !altAfter.badge.some((x) => x.includes('第三方脏水印')), JSON.stringify(altAfter))

    await clearWire(page)
    check('B14 click primary mark dirty', await clickTestId(page, 'episode-source-mark-dirty', 0))
    await sleep(700)
    calls = await wire(page)
    const primaryPatch = calls.find((w) => w.url.endsWith(`/api/media/items/${f.primaryId}`))
    check('B15 primary PATCH target + body=2 + 200',
      !!primaryPatch && JSON.parse(primaryPatch.body).watermarkVerdict === 2 && primaryPatch.status === 200,
      JSON.stringify(calls))
    const primaryAfter = await markState(page, 'episode-source-mark-dirty')
    check('B16 primary badge + button flip to dirty state',
      primaryAfter?.verdict === '2' && primaryAfter.label === '取消脏水印标记',
      JSON.stringify(primaryAfter))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1184-primary-mark-dirty.png'))

    const errs = [
      ...(await page.consoleErrors()).filter((x) => !/Failed to load resource|favicon\.ico/.test(String(x))),
      ...(await page.pageErrors()),
    ]
    check('B17 no runtime errors', errs.length === 0, JSON.stringify(errs))
  } catch (e) {
    fails.push('CDP exception')
    console.log('  EXCEPTION ' + (e && e.stack ? e.stack : e))
  } finally {
    if (f) {
      for (const [id, verdict] of [[f.altId, f.altVerdict], [f.primaryId, f.primaryVerdict]]) {
        try {
          const status = await patchVerdict(id, verdict)
          console.log(`  RESTORE item=${id} verdict=${verdict} status=${status}`)
        } catch (e) { console.log('  RESTORE FAILED ' + id + ' ' + e) }
      }
    }
    await browser.close()
  }
  console.log(`\nRESULT ${pass} PASS / ${fails.length} FAIL`)
  if (fails.length) { console.log('FAILED: ' + fails.join(' | ')); process.exitCode = 1 }
}
main()
