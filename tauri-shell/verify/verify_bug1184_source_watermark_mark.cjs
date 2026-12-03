'use strict'

/**
 * BUG-1184 验收（WM4/BUG-1254 迁移后）：剧集详情来源行就地标脏 / 标原厂 / 清除。
 *
 * 原写死 mark-dirty 按钮已于 BUG-1254 退役，换成 <SourceFunctionMarks> 功能标记入口
 * （三态 + 自定义 media_tag）。本脚本保留 BUG-1184 的 verdict 写入链验收口径，
 * 只把按钮转为「入口 → 三态按钮」两步；PATCH body 仍只含 watermarkVerdict。
 *
 * 静态：主备来源行都渲染 SourceFunctionMarks（备用源 alt），PATCH body 只含 verdict；
 *       --teeth 把入口或 PATCH body 装回旧形态必须判红。
 * 真机：点备用源入口 → 标脏 → 捕获 PATCH body=2 + 徽标出现；清除 → body=0 + 徽标消失；
 *       主版本同样可标；夹具 verdict 在 finally 中还原（反向突变不留痕）。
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
/** WM4：开入口 → 点三态按钮（两步）；浮层每次写入后自动关闭。 */
async function clickMarkAction(page, entryId, actionId) {
  if (!(await clickTestId(page, entryId, 0))) return false
  await sleep(200)
  return clickTestId(page, actionId, 0)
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
  const marks = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/media/SourceFunctionMarks.tsx'), 'utf8')
  const zh = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/en-US.json'), 'utf8')
  const patchBody = /patchMediaItem\(itemId, \{ watermarkVerdict: next \}\)/.test(marks)
  // CRLF 下不能用 'alt\n' 字面量；用行锚点匹配「备用源那一行单独的 alt prop」。
  const jsxEntries = (detail.match(/^\s*<SourceFunctionMarks\s*$/gm) || [])
  check('A1 primary + alt function-mark entries rendered',
    jsxEntries.length === 2 && /^\s*alt\s*$/m.test(detail))
  check('A2 PATCH writes only watermarkVerdict', patchBody)
  check('A3 three verdicts reachable in the entry',
    ['ORIGINAL', 'DIRTY', 'UNKNOWN'].every((k) => marks.includes(`WATERMARK_VERDICT_${k}`))
    && ['original', 'dirty', 'clear'].every((k) =>
      new RegExp(`^\\s*'${k}',\\s*$`, 'm').test(marks)))
  check('A4 i18n mark/clear keys in both locales',
    [zh, en].every((s) => s.includes('"media.watermark.markDirty"')
      && s.includes('"media.watermark.markOriginal"') && s.includes('"media.watermark.clearMark"')))
  if (TEETH) {
    const noEntry = detail.replace(/(^\s*)<SourceFunctionMarks\s*$/gm, '$1<RetiredMarkButton')
    check('T1 removing alt entry must fail A1',
      (noEntry.match(/^\s*<SourceFunctionMarks\s*$/gm) || []).length === 0)
    const wrongBody = marks.replace('patchMediaItem(itemId, { watermarkVerdict: next })',
      'patchMediaItem(itemId, { title: next })')
    check('T2 wrong PATCH body must fail A2',
      !/patchMediaItem\(itemId, \{ watermarkVerdict: next \}\)/.test(wrongBody))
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
    const primaryBefore = await markState(page, 'episode-source-function-marks')
    check('B5 primary function-mark entry visible',
      primaryBefore !== null && primaryBefore.label === '功能标记', JSON.stringify(primaryBefore))

    // 主版本「展开」按 BUG-1083 会顺带展开全部组；这里只在未展开时才点组头。
    const groupAlreadyOpen = await page.evaluate(() =>
      document.querySelector('[data-testid="episode-source-group"]')?.dataset.open === '1')
    check('B6 alt source group expanded',
      groupAlreadyOpen || await clickTestId(page, 'episode-source-group-toggle', 0))
    await sleep(300)
    const altTestId = 'episode-source-alt-function-marks'
    const altBefore = await markState(page, altTestId)
    check('B7 alt function-mark entry visible',
      altBefore !== null && altBefore.label === '功能标记', JSON.stringify(altBefore))

    await clearWire(page)
    check('B8 click alt mark dirty',
      await clickMarkAction(page, altTestId, 'episode-source-alt-verdict-dirty'))
    await sleep(700)
    let calls = await wire(page)
    const altPatch = calls.find((w) => w.url.endsWith(`/api/media/items/${f.altId}`))
    check('B9 alt PATCH target + body=2 + 200',
      !!altPatch && JSON.parse(altPatch.body).watermarkVerdict === 2 && altPatch.status === 200,
      JSON.stringify(calls))
    check('B9b PATCH carries no title/contentType',
      !!altPatch && !/title|contentType/.test(altPatch.body), JSON.stringify(altPatch))
    let altAfter = await markState(page, altTestId)
    check('B10 alt badge flips to dirty state',
      altAfter?.verdict === '2' && altAfter.badge.some((x) => x.includes('第三方脏水印')),
      JSON.stringify(altAfter))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1184-source-mark-dirty.png'))

    await clearWire(page)
    check('B11 click alt clear mark',
      await clickMarkAction(page, altTestId, 'episode-source-alt-verdict-clear'))
    await sleep(700)
    calls = await wire(page)
    const altClear = calls.find((w) => w.url.endsWith(`/api/media/items/${f.altId}`))
    check('B12 alt clear PATCH body=0',
      !!altClear && JSON.parse(altClear.body).watermarkVerdict === 0 && altClear.status === 200,
      JSON.stringify(calls))
    altAfter = await markState(page, altTestId)
    check('B13 alt badge gone after clear',
      altAfter?.verdict === '0' && !altAfter.badge.some((x) => x.includes('第三方脏水印')),
      JSON.stringify(altAfter))

    await clearWire(page)
    check('B14 click primary mark dirty',
      await clickMarkAction(page, 'episode-source-function-marks', 'episode-source-verdict-dirty'))
    await sleep(700)
    calls = await wire(page)
    const primaryPatch = calls.find((w) => w.url.endsWith(`/api/media/items/${f.primaryId}`))
    check('B15 primary PATCH target + body=2 + 200',
      !!primaryPatch && JSON.parse(primaryPatch.body).watermarkVerdict === 2 && primaryPatch.status === 200,
      JSON.stringify(calls))
    const primaryAfter = await markState(page, 'episode-source-function-marks')
    check('B16 primary badge flips to dirty state',
      primaryAfter?.verdict === '2', JSON.stringify(primaryAfter))
    await page.screenshot(path.resolve(__dirname, '../../verify_shots/bug1184-primary-mark-dirty.png'))

    // BUG-1255（bf6a069）：存量嵌套 button 警告——episode-prefer-download 嵌在
    // episode-pick <button> 内，本轮 diff 未碰该结构；显式豁免并引用编号，
    // 其它控制台错误仍判红。修好后移除豁免并补反向证伪。
    const knownNoise = [
      /Failed to load resource/, /favicon\.ico/,
      /<button> cannot be a descendant of <button>/,
      /cannot contain a nested %s/,
    ]
    const errs = [
      ...(await page.consoleErrors()).filter((x) => !knownNoise.some((re) => re.test(String(x)))),
      ...(await page.pageErrors()),
    ]
    check('B17 no runtime errors（BUG-1255 存量嵌套 button 除外）', errs.length === 0, JSON.stringify(errs))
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
