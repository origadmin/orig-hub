'use strict'

/**
 * BUG-1176 验收（2026-11-25 用户裁定重写）：缓存入库归属唯一入口。
 *
 * 用户原话：「顶部视频选择框代表内容加入这个剧集……选中代表我要归入，
 * 然后我选择仍然新建，谁为主？……不能既要又要」。
 *
 * 判据取自用户原话，不取自实现方自产条款：
 *   1. 选中顶部剧集 = 归入，禁止第二条「仍然新建」出口；
 *   2. 冲突态主按钮可点、点击有可见反馈但不发请求；
 *   3. 唯一出路是回顶部选择框或改标题。
 *
 * Run: node tauri-shell/verify/verify_bug1176_create_button_response.cjs [--teeth]
 *   --teeth 追加反向证伪：装回「静默禁用」与装回「双出口」必须各自判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SOURCE = path.join(ROOT, 'src/components/TgPanel.tsx')
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
const fails = []
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

function staticCheck(sourceText) {
  return {
    noDisabled: !/disabled=\{dupWarn\}/.test(sourceText),
    noEscapeAction: !/data-testid="tg-filter-cache-dup-new"/.test(sourceText) &&
      !/data-testid="tg-filter-cache-dup-use"/.test(sourceText),
    noForceNew: !/setForceNew|\[forceNew/.test(sourceText),
    singleSemantics: /const dupWarn = !chosen && !!near/.test(sourceText),
    hasBlockedReason: /data-blocked-reason=\{dupWarn/.test(sourceText),
    hasFooterHint: /data-testid="tg-filter-cache-dup-hint"/.test(sourceText),
  }
}

function INSTALL_FIXTURE() {
  const json = (body) => new Response(JSON.stringify(body), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
  const series = {
    id: 90001, title: '有五个姐姐的我', kind: 'series', createdAt: 0, updatedAt: 0,
    episodeCount: 3, seasonCount: 1, filingKey: 'verify1176-key',
    contentType: 'main', tags: [], poster: null, coverItemId: null, coverKind: null,
  }
  const detail = {
    ...series,
    episodes: [1, 2, 3].map((n) => ({ id: 91000 + n, itemId: 92000 + n, season: 1, episodeNo: n, kind: 'video' })),
  }
  const messages = [1, 2, 3].map((n) => ({
    channelId: 515151, messageId: 1000 + n,
    caption: `有五个姐姐的我 第二季 EP${n}`,
    captionSegments: [], mimeType: 'video/mp4', type: 'video',
    downloaded: false, createdAt: 1700000000 + n, date: 1700000000 + n,
    groupId: 'verify1176-group', unitMessageIds: [1001, 1002, 1003],
    unitTypes: ['video'], size: 1024,
  }))
  window.__wire1176 = []
  const orig = window.fetch
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    const method = ((init && init.method) || 'GET').toUpperCase()
    if (method === 'POST' && /\/api\/tg\/cache\/tasks/.test(url)) {
      try { window.__wire1176.push(JSON.parse(init.body)) } catch (_e) { /* noop */ }
    }
    if (method === 'GET' && /\/api\/tg\/monitor\/channels(?:\?|$)/.test(url)) {
      return json([{ id: 515151, channelId: 515151, title: 'verify channel', addedAt: 0, newCount: 3 }])
    }
    if (method === 'GET' && /\/api\/tg\/monitor\/filters(?:\?|$)/.test(url)) return json([])
    if (method === 'GET' && /\/api\/tg\/monitor\/messages(?:\?|$)/.test(url)) return json({ items: messages, hasMore: false })
    if (method === 'GET' && /\/api\/tg\/downloaded\/515151(?:\?|$)/.test(url)) return json({ downloaded: {} })
    if (method === 'GET' && /\/api\/media\/series(?:\?|$)/.test(url)) return json({ items: [series] })
    const m = url.match(/\/api\/media\/series\/(\d+)(?:\?.*)?$/)
    if (m && method === 'GET') return json({ ...detail, id: Number(m[1]) })
    return orig(input, init)
  }
  return true
}

async function openDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), { timeout: 40000 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const entry = () => !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(entry, { timeout: 12000, intervalMs: 250 }).then(() => true).catch(() => false)
  if (!has) {
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-row"]'), { timeout: 25000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    await page.waitForFunction(entry, { timeout: 25000 }).catch(() => {})
    await page.evaluate(() => document.querySelector('[data-testid="album-cover"]')?.click())
    has = await page.waitForFunction(entry, { timeout: 25000 }).then(() => true).catch(() => false)
  }
  if (!has) throw new Error('cache-ingest entry not found')
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') || document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), { timeout: 20000 })
}

function typeInput(page, testId, value) {
  return page.evaluate((args) => {
    const el = document.querySelector(`[data-testid="${args.id}"]`)
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, args.value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, { id: testId, value })
}

async function main() {
  console.log('A. static contract (user ruling 2026-11-25: single filing entry)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const st = staticCheck(src)
  check('A1 no silent disabled on primary button', st.noDisabled)
  check('A2 no second escape exit (仍然新建 / 归入它)', st.noEscapeAction)
  check('A3 forceNew dual channel removed', st.noForceNew)
  check('A4 dupWarn derives only from chosen + near', st.singleSemantics)
  check('A5 blocked reason exposed on button', st.hasBlockedReason)
  check('A6 footer hint rendered', st.hasFooterHint)

  if (TEETH) {
    console.log('T. reverse falsification (temporary source copy, working tree untouched)')
    const withDisabled = src.replace('onClick={submit}\n            data-testid="tg-filter-cache-submit"',
      'onClick={submit}\n            disabled={dupWarn}\n            data-testid="tg-filter-cache-submit"')
    check('T1 silent disabled must fail static gate', !staticCheck(withDisabled).noDisabled)
    const withEscape = src.replace('{dupWarn && near ? (',
      '{dupWarn && near ? (\n          <button data-testid="tg-filter-cache-dup-new">仍然新建</button>', 1)
    check('T2 second escape exit must fail static gate', !staticCheck(withEscape).noEscapeAction)
    const withDual = src.replace('const dupWarn = !chosen && !!near', 'const dupWarn = !chosen && !forceNew && !!near')
    check('T3 forceNew dual channel must fail static gate', !staticCheck(withDual).singleSemantics)
  }

  console.log('B. live dialog behavior (dev 5180, user-ruling assertions)')
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument',
      { source: `(${INSTALL_FIXTURE.toString()})();` }, { sessionId: page.sessionId })
    await openDialog(page)
    await sleep(500)

    check('B1 dialog opened', await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]')))
    await typeInput(page, 'tg-filter-cache-name', '有五个姐姐 的我')
    await sleep(400)
    const state = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-cache-submit"]')
      return {
        disabled: b && b.disabled,
        blocked: b && b.getAttribute('data-blocked-reason'),
        hintVisible: !!document.querySelector('[data-testid="tg-filter-cache-dup-hint"]'),
        secondExits: document.querySelectorAll('[data-testid="tg-filter-cache-dup-new"], [data-testid="tg-filter-cache-dup-use"]').length,
      }
    })
    check('B2 primary button stays clickable in conflict', state.disabled === false, JSON.stringify(state))
    check('B3 conflict reason shown at click point', state.hintVisible && state.blocked === 'dup', JSON.stringify(state))
    check('B4 no second exit rendered (user: 不能既要又要)', state.secondExits === 0, JSON.stringify(state))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-single-filing-entry.png'))

    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(400)
    const afterClick = await page.evaluate(() => {
      const err = document.querySelector('[data-testid="tg-filter-cache-error"]')
      return {
        wire: (window.__wire1176 || []).length,
        errText: err ? err.textContent || '' : '',
        dupInView: (() => {
          const el = document.querySelector('[data-testid="tg-filter-cache-dup"]')
          if (!el) return false
          const r = el.getBoundingClientRect()
          return r.top >= 0 && r.bottom <= window.innerHeight
        })(),
      }
    })
    check('B5 conflict click sends no request', afterClick.wire === 0, JSON.stringify(afterClick))
    check('B6 conflict click points to the single entry only',
      afterClick.errText.includes('上方') && afterClick.errText.includes('标题'), JSON.stringify(afterClick))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-single-exit-hint.png'))

    // 唯一出路：点顶部已有剧集 = 归入（用户：选中代表我要归入）
    const picked = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="90001"]')
      if (!row) return false
      row.click()
      return true
    })
    await sleep(400)
    const afterPick = await page.evaluate(() => ({
      selected: document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="90001"]')?.getAttribute('data-selected'),
      hint: !!document.querySelector('[data-testid="tg-filter-cache-dup-hint"]'),
      blocked: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.getAttribute('data-blocked-reason'),
      buttonText: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.textContent || '',
    }))
    check('B7 top selection files in (no second exit needed)', picked && afterPick.selected === 'true' && !afterPick.hint && !afterPick.blocked, JSON.stringify(afterPick))
    check('B8 primary becomes 归入 after selection', afterPick.buttonText.includes('归入'), JSON.stringify(afterPick))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-top-selection-files-in.png'))

    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(600)
    check('B9 selected filing click emits request', await page.evaluate(() => (window.__wire1176 || []).length > 0))
    const errors = (page.pageErrors() || []).filter((e) => !/favicon/.test(String(e)))
    check('B10 no runtime page errors', errors.length === 0, JSON.stringify(errors))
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
