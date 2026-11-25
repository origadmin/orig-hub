'use strict'

/**
 * BUG-1176 验收：缓存入库主按钮在近似同名冲突下必须有可见反馈，禁止静默禁用。
 *
 * Run: node tauri-shell/verify/verify_bug1176_create_button_response.cjs [--teeth]
 *   --teeth 追加静态反向证伪：把旧写法 `disabled={dupWarn}` 装回临时副本，静态门必须判红。
 *
 * 真机部分走 dev 5180 + 夹具（真实弹窗组件、真实 React state / fetch），
 * 断言 wire 数与 DOM 反馈；不依赖源码文本推断行为。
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
    hasReveal: /const revealDupChoice/.test(sourceText),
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
  console.log('A. static contract (ingest-dialog-standard.md D7)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const st = staticCheck(src)
  check('A1 no silent disabled on primary button', st.noDisabled)
  check('A2 conflict feedback helper present', st.hasReveal)
  check('A3 blocked reason exposed on button', st.hasBlockedReason)
  check('A4 footer hint rendered', st.hasFooterHint)

  if (TEETH) {
    console.log('T. reverse falsification (temporary source copy, working tree untouched)')
    const mutant = src.replace('onClick={submit}\n            data-testid="tg-filter-cache-submit"',
      'onClick={submit}\n            disabled={dupWarn}\n            data-testid="tg-filter-cache-submit"')
    const m = staticCheck(mutant)
    check('T1 old disabled={dupWarn} must fail static gate', !m.noDisabled)
    if (!(!m.noDisabled)) fails.push('T1')
  }

  console.log('B. live dialog behavior (dev 5180)')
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
      }
    })
    check('B2 primary button stays clickable in conflict', state.disabled === false, JSON.stringify(state))
    check('B3 conflict reason shown at click point', state.hintVisible && state.blocked === 'dup', JSON.stringify(state))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-conflict-primary-clickable.png'))

    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(400)
    const afterClick = await page.evaluate(() => ({
      wire: (window.__wire1176 || []).length,
      focused: document.activeElement && document.activeElement.getAttribute('data-testid'),
      dupInView: (() => {
        const el = document.querySelector('[data-testid="tg-filter-cache-dup"]')
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.top >= 0 && r.bottom <= window.innerHeight
      })(),
    }))
    check('B4 conflict click sends no request', afterClick.wire === 0, JSON.stringify(afterClick))
    check('B5 conflict click reveals and focuses escape action',
      afterClick.focused === 'tg-filter-cache-dup-new' && afterClick.dupInView, JSON.stringify(afterClick))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-conflict-escape-revealed.png'))

    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-dup-new"]')?.click())
    await sleep(300)
    const unblocked = await page.evaluate(() => ({
      hint: !!document.querySelector('[data-testid="tg-filter-cache-dup-hint"]'),
      blocked: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.getAttribute('data-blocked-reason'),
    }))
    check('B6 escape action unblocks primary button', !unblocked.hint && !unblocked.blocked, JSON.stringify(unblocked))

    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(600)
    check('B7 unblocked click emits request', await page.evaluate(() => (window.__wire1176 || []).length > 0))
    const errors = (page.pageErrors() || []).filter((e) => !/favicon/.test(String(e)))
    check('B8 no runtime page errors', errors.length === 0, JSON.stringify(errors))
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
