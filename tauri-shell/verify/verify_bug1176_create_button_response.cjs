'use strict'

/**
 * BUG-1176 验收（2026-11-25 用户二次裁定重写）：归属是基础规则，零冲突提示。
 *
 * 用户原话（二次裁定）：「黄色提示感觉有点突兀，用户不清楚自己需要什么吗？
 * 选中上面原点和不选新建这是基础规则。还有按钮叫都叫新建改进需要改一下。」
 *
 * 判据取自用户原话：
 *   1. 无任何冲突提示层（黄色框 / 页脚 hint / blocked-reason / 拦截）；
 *   2. 选中=归入、不选=入库，点击直接发请求；
 *   3. 主按钮动作文案不是含糊的「新建」。
 *
 * Run: node tauri-shell/verify/verify_bug1176_create_button_response.cjs [--teeth]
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

function staticCheck(src) {
  return {
    noNear: !/\bconst near = /.test(src) && !/\bdupWarn\b/.test(src),
    noDupMarkup: !/data-testid="tg-filter-cache-dup"/.test(src) &&
      !/data-testid="tg-filter-cache-dup-hint"/.test(src),
    noBlockedReason: !/data-blocked-reason/.test(src),
    noDisabled: !/disabled=\{dupWarn\}/.test(src),
    ingestLabel: /zh \? '入库' : 'Ingest'/.test(src),
    basicRule: /const chosen = selectedId != null[\s\S]{0,160}exact \?\? null/.test(src),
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
  console.log('A. static contract (user second ruling: no hint, basic rule, ingest label)')
  const src = fs.readFileSync(SOURCE, 'utf8')
  const st = staticCheck(src)
  check('A1 no near/dupWarn conflict layer', st.noNear)
  check('A2 no yellow box / footer hint markup', st.noDupMarkup)
  check('A3 no blocked-reason', st.noBlockedReason)
  check('A4 no silent disabled', st.noDisabled)
  check('A5 primary label is 入库/Ingest (not 新建)', st.ingestLabel)
  check('A6 chosen = selection or exact title (basic rule)', st.basicRule)

  if (TEETH) {
    console.log('T. reverse falsification (string mutation, working tree untouched)')
    const withNear = src.replace('  const exact = all.find((s) => s.title === trimmed)',
      '  const near = !exact && trimmed ? all.find((s) => normTitle(s.title) === normTitle(trimmed)) : undefined\n  const exact = all.find((s) => s.title === trimmed)')
    check('T1 reintroducing near conflict layer must fail', !staticCheck(withNear).noNear)
    const withBox = src.replace('        {err ? (',
      '        <p data-testid="tg-filter-cache-dup">冲突</p>\n        {err ? (')
    check('T2 reintroducing yellow box must fail', !staticCheck(withBox).noDupMarkup)
    const withLabel = src.replace("zh ? '入库' : 'Ingest'", "zh ? '新建' : 'Create'")
    check('T3 reverting label to 新建 must fail', !staticCheck(withLabel).ingestLabel)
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
    const initial = await page.evaluate(() => ({
      label: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.textContent || '',
      dupNodes: document.querySelectorAll('[data-testid="tg-filter-cache-dup"], [data-testid="tg-filter-cache-dup-hint"]').length,
    }))
    check('B2 primary label is 入库 on no selection', initial.label.includes('入库'), JSON.stringify(initial))
    check('B3 no conflict hint nodes', initial.dupNodes === 0, JSON.stringify(initial))

    // 输入与已有剧集仅差空白的标题（旧实现会触发黄色框）
    await typeInput(page, 'tg-filter-cache-name', '有五个姐姐 的我')
    await sleep(400)
    const nearState = await page.evaluate(() => ({
      dupNodes: document.querySelectorAll('[data-testid="tg-filter-cache-dup"], [data-testid="tg-filter-cache-dup-hint"]').length,
      blocked: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.getAttribute('data-blocked-reason'),
      disabled: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.disabled,
      label: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.textContent || '',
    }))
    check('B4 near-duplicate title still renders zero hint', nearState.dupNodes === 0, JSON.stringify(nearState))
    check('B5 primary stays unblocked and clickable', !nearState.blocked && !nearState.disabled, JSON.stringify(nearState))
    check('B6 primary label remains 入库 (no selection)', nearState.label.includes('入库'), JSON.stringify(nearState))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-no-hint-basic-rule.png'))

    // 基础规则：点击直接发请求
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await sleep(700)
    check('B7 no-selection click emits request directly', await page.evaluate(() => (window.__wire1176 || []).length > 0))

    // 基础规则：选中顶部剧集 = 归入
    const picked = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="90001"]')
      if (!row) return false
      row.click(); return true
    })
    await sleep(400)
    const afterPick = await page.evaluate(() => ({
      selected: document.querySelector('[data-testid="tg-filter-cache-series"][data-series-id="90001"]')?.getAttribute('data-selected'),
      label: document.querySelector('[data-testid="tg-filter-cache-submit"]')?.textContent || '',
    }))
    check('B8 selection files into series (归入)', picked && afterPick.selected === 'true' && afterPick.label.includes('归入'), JSON.stringify(afterPick))
    await page.screenshot(path.resolve(ROOT, '../verify_shots/bug1176-selection-files-in.png'))

    const errors = (page.pageErrors() || []).filter((e) => !/favicon/.test(String(e)))
    check('B9 no runtime page errors', errors.length === 0, JSON.stringify(errors))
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
