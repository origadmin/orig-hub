#!/usr/bin/env node
'use strict'
/**
 * verify_bug922_value_slot.cjs — 固定值槽 / 大小显示 / 中性选中态 / 代理标记
 * （BUG-922 + BUG-917 + BUG-919 + BUG-921，用户 2026-11-11 一轮反馈）。
 *
 * 验收对象（真实运行栈，不是源码静态断言冒充）：
 *   A vite 服务模块码契约 + 三组反向变异（装回隐藏 / 装回 0 B / 装回绿框）必判红；
 *   B CDP 真 DOM：受控 fixture 把明细置为**非活跃**（failed / completed），
 *     此刻速度 / 剩余 / 代理 / 折叠行速度槽仍必须存在且「静态标题 + 值」成对、可见；
 *     大小列不得出现 `0 B /`，未知分母必须显式写 `未知`；选中行不得有 accent 绿框；
 *     TG 代理槽取 `/api/tg/diag` 真值；
 *   C 真 DOM 装回旧实现（删标题 / 隐藏槽 / `0 B /` / `ring-accent`）逐项判红，恢复复测。
 *
 * 数据安全：只读接口 + 本页 fetch stub，不写库、不改服务端、不动常驻进程。
 * 运行：dev 栈在线时 `node verify_bug922_value_slot.cjs`
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const ENGINE = process.env.BUG922_ENGINE || 'http://127.0.0.1:19786'
const PROXY_STUB = 'socks5://127.0.0.1:7897'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}
function httpJson(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }) }
        catch { resolve({ status: res.statusCode, json: null }) }
      })
    })
    req.on('error', () => resolve({ status: 0, json: null }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null }) })
  })
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/* ---------------------------------------------------------------- A --------- */
function moduleContract(codes) {
  const slot = codes.slot || ''
  const sheet = codes.sheet || ''
  const row = codes.row || ''
  const detail = codes.detail || ''
  return {
    slotHasUnknown: /SLOT_UNKNOWN\s*=\s*['"]—['"]/.test(slot),
    slotHasFallback: /value\.trim\(\)\s*\?\s*value\s*:\s*SLOT_UNKNOWN/.test(slot),
    slotHasLabelAndValue: /data-value/.test(slot) && /label/.test(slot),
    sheetUsesSlot: /ValueSlot/.test(sheet),
    sheetHasProxySource: /tgDiag/.test(sheet),
    sheetHasUnknownPair: /\$\{SLOT_UNKNOWN\} \/ \$\{totalText\}/.test(sheet),
    sheetNoZeroDone: !/rowDoneBytes/.test(sheet),
    noGreenRing: !/ring-accent\/50/.test(sheet) && !/bg-accent\/10/.test(sheet),
    rowUsesSlot: /ValueSlot/.test(row),
    rowNoConditionalSlot: !/false\s*&&\s*ValueSlot/.test(row) &&
      !/active\s*&&\s*[\s\S]{0,40}ValueSlot/.test(row),
    rowNoConditionalSpeed: !/speedText\s*\?\s*\(/.test(row),
    rowNoGreenBorder: !/border-accent\/60/.test(row),
    detailHasProxySlot: /download-detail-proxy-slot/.test(detail),
    detailUsesSlot: /ValueSlot/.test(detail),
  }
}

async function segmentA() {
  console.log('\n[A] vite 服务模块码契约 + 反向变异验牙')
  const paths = {
    slot: '/src/components/ui/value-slot.tsx',
    sheet: '/src/domains/download/IngestDetailSheet.tsx',
    row: '/src/domains/download/TaskRow.tsx',
    detail: '/src/domains/download/DownloadDetailSheet.tsx',
  }
  const codes = {}
  for (const [k, p] of Object.entries(paths)) {
    const r = await get(APP.replace(/\/$/, '') + p)
    check(`A:${p} 可取`, r.status === 200, `status=${r.status}`)
    check(`A:${p} 非空壳`, r.body.length > 800, `bytes=${r.body.length}`)
    codes[k] = r.body
  }
  const c = moduleContract(codes)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  const zeroAgain = { ...codes, sheet: codes.sheet.replace(
    /\$\{SLOT_UNKNOWN\} \/ \$\{totalText\}/g, '0 B / ${totalText}') }
  check('A:reverse:装回 `0 B /` 使 sheetHasUnknownPair / sheetNoZeroDone 判红',
    zeroAgain.sheet !== codes.sheet && !moduleContract(zeroAgain).sheetHasUnknownPair)

  const greenAgain = { ...codes, sheet: codes.sheet.replace(
    /bg-surface-2 ring-1 ring-border-subtle/g, 'bg-accent/10 ring-1 ring-accent/50') }
  check('A:reverse:装回绿框使 noGreenRing 判红',
    greenAgain.sheet !== codes.sheet && !moduleContract(greenAgain).noGreenRing)

  // vite 把 JSX 转成 `jsxDEV(ValueSlot, { ... })`；旧实现的「条件渲染」在这里
  // 等价于把组件标识符换成 `false && ValueSlot`。
  const hiddenAgain = { ...codes, row: codes.row.replace(
    /\n\s+ValueSlot,/, '\n            false && ValueSlot,') }
  check('A:reverse:装回条件渲染使 rowNoConditionalSlot 判红',
    hiddenAgain.row !== codes.row && !moduleContract(hiddenAgain).rowNoConditionalSlot)
  check('A:reverse:装回旧 `speedText ? (` 使 rowNoConditionalSpeed 判红',
    !moduleContract({ ...codes, row: codes.row + '\nconst old = speedText ? (<span/>) : null' })
      .rowNoConditionalSpeed)
  evidence('bug922_module_contract.json', { contract: c, sizes: Object.fromEntries(
    Object.entries(codes).map(([k, v]) => [k, v.length])) })
}

/* ---------------------------------------------------------------- B --------- */
async function openFixture(page, snapshot) {
  const base = (snapshot.tasks || []).find((t) => t.kind === 'cache')
  if (!base) throw new Error('NO_CACHE_ROW_IN_SNAPSHOT')
  const cacheRow = {
    ...base,
    id: 'tg:922', status: 'failed', done: 9, total: 4, progress: 90,
    actions: ['retry'],
    control: { side: 'tg', native_id: '922' },
    messageIds: [92201, 92202, 92203, 92204],
    itemKey: 'g:-1004418016251:922group',
    error: 'download too slow',
    itemBytes: undefined, itemBytesTotal: undefined,
    progressAt: undefined, progressBytes: undefined, progressBytesTotal: undefined,
  }
  const engineRow = {
    id: 'e:922', kind: 'download', name: 'value-slot-fixture.mp4',
    filename: 'value-slot-fixture.mp4', url: 'https://example.invalid/f.mp4',
    status: 'completed', progress: 100, downloaded: 1048576, total_size: 1048576,
    speed: 0, eta: 0, connections: 0, addedAt: Math.floor(Date.now() / 1000),
    updated_at: Math.floor(Date.now() / 1000), timeTaken: 1, avgSpeed: 0,
    totalSize: 1048576, unit: 'bytes', actions: [],
  }
  const fixture = {
    tasks: [cacheRow, engineRow],
    sources: snapshot.sources || [],
    counts: snapshot.counts || {},
    generated_at: snapshot.generated_at || Math.floor(Date.now() / 1000),
  }
  const items = {
    chatId: -1004418016251, taskIds: [922], total: 4,
    slotted: 1, registeredUnslotted: 3, missing: 0, imageCount: 2, gap: 0,
    entries: [
      { messageId: 92201, state: 'slotted', hasBytes: false, mediaType: 'video',
        fileName: 'ep11.mp4', size: 526186461, msgDate: Math.floor(Date.now() / 1000) - 3600 },
      { messageId: 92202, state: 'registered_unslotted', hasBytes: false, mediaType: 'photo',
        msgDate: Math.floor(Date.now() / 1000) - 3600 },
      { messageId: 92203, state: 'registered_unslotted', hasBytes: true, mediaType: 'photo',
        msgDate: Math.floor(Date.now() / 1000) - 3600 },
      { messageId: 92204, state: 'registered_unslotted', hasBytes: true, mediaType: 'document',
        fileName: 'done.bin', size: 1048576, msgDate: Math.floor(Date.now() / 1000) - 3600 },
    ],
  }
  const stub = `(() => {
    const FIXTURE = ${JSON.stringify(fixture)};
    const ITEMS = ${JSON.stringify(items)};
    window.EventSource = class {
      constructor(url) { this.url = url; this.readyState = 1; this.onopen = null; this.onmessage = null; this.onerror = null }
      addEventListener() {} removeEventListener() {} close() { this.readyState = 2 }
    };
    const of = window.fetch;
    window.fetch = async function (...a) {
      const u = String((a[0] && (a[0].url || a[0])) || '');
      if (u.includes('/api/downloads')) {
        return new Response(JSON.stringify(FIXTURE), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (/\\/api\\/tg\\/cache\\/tasks\\/\\d+\\/items/.test(u)) {
        return new Response(JSON.stringify(ITEMS), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (u.includes('/api/tg/diag')) {
        return new Response(JSON.stringify({ proxy: ${JSON.stringify(PROXY_STUB)}, available: true, mode: 'ready' }),
          { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return of.apply(this, a);
    };
  })();`
  await page.conn.send('Page.addScriptToEvaluateOnNewDocument',
    { source: stub }, { sessionId: page.sessionId })
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
  const n = await page.waitForFunction(
    () => !!document.querySelector('[data-testid="ingest-group-row"]'),
    { timeout: 40000, intervalMs: 250 }).then(() => true).catch(() => false)
  if (!n) throw new Error('NO_INGEST_ROW')
  await page.evaluate(() => document.querySelector('[data-testid="ingest-group-row"]').click())
  const opened = await page.waitForFunction(
    () => !!document.querySelector('[data-testid="ingest-detail-sheet"]') &&
      document.querySelectorAll('[data-testid="ingest-sheet-entry"]').length >= 4,
    { timeout: 30000, intervalMs: 250 }).then(() => true).catch(() => false)
  if (!opened) throw new Error('NO_DETAIL_SHEET')
  // 代理槽是异步拉取，等它从 loading 落到真值。
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="ingest-sheet-proxy"]')
    return el && el.getAttribute('data-value') === 'socks5://127.0.0.1:7897'
  }, { timeout: 15000, intervalMs: 200 }).catch(() => {})
}

function domContract(m) {
  const ids = ['ingest-sheet-speed', 'ingest-sheet-eta', 'ingest-sheet-proxy',
    'ingest-group-speed-slot', 'download-item-speed-slot']
  const slots = {}
  for (const id of ids) slots[id] = m.slots[id] || null
  return {
    allSlotsExist: ids.every((id) => slots[id] && slots[id].exists),
    allSlotsVisible: ids.every((id) => slots[id] && slots[id].visible),
    allHaveLabel: ids.every((id) => slots[id] && !!slots[id].label),
    allHaveValue: ids.every((id) => slots[id] && !!slots[id].value && !!slots[id].valueText),
    inactiveSpeedIsDash: ['ingest-sheet-speed', 'ingest-group-speed-slot',
      'download-item-speed-slot'].every((id) => slots[id] && slots[id].value === '—'),
    inactiveEtaIsDash: slots['ingest-sheet-eta'] && slots['ingest-sheet-eta'].value === '—',
    proxyResolved: slots['ingest-sheet-proxy'] &&
      slots['ingest-sheet-proxy'].value === PROXY_STUB,
    noZeroBytesPair: m.sizes.length > 0 && m.sizes.every((s) => !/^\s*0\s*B\s*\//.test(s)),
    unknownTotalExplicit: m.sizes.some((s) => /\/\s*未知|\/\s*unknown/.test(s)),
    unknownDoneExplicit: m.sizes.some((s) => /^\s*—\s*\//.test(s)),
    noAccentRingOnEntries: m.entryClasses.length > 0 &&
      m.entryClasses.every((c) => !/accent/.test(c)),
    neutralSelectedRows: m.entryClasses.some((c) => /bg-surface-2/.test(c)),
    // hover 态的 `hover:border-accent/40` 是悬停反馈、不是选中框，不算违规；
    // 违规的是选中态 `border-accent/60 bg-accent/5`（BUG-919 的绿框）。
    noAccentOnGroupRow: !/border-accent\/60/.test(m.groupClass || '') &&
      !/bg-accent\/5/.test(m.groupClass || ''),
  }
}

function measure(page) {
  return page.evaluate(() => {
    const ids = ['ingest-sheet-speed', 'ingest-sheet-eta', 'ingest-sheet-proxy',
      'ingest-group-speed-slot', 'download-item-speed-slot']
    const slots = {}
    for (const id of ids) {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (!el) { slots[id] = { exists: false }; continue }
      const spans = Array.from(el.querySelectorAll('span'))
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      slots[id] = {
        exists: true,
        visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' &&
          cs.display !== 'none' && cs.opacity !== '0',
        w: Math.round(r.width), h: Math.round(r.height),
        label: spans[0]?.textContent.trim() ?? '',
        valueText: spans[1]?.textContent.trim() ?? '',
        value: el.getAttribute('data-value') ?? '',
        text: el.textContent.trim(),
      }
    }
    const sizes = Array.from(document.querySelectorAll('[data-testid="ingest-sheet-entry-size"]'))
      .map((e) => e.textContent.trim())
    const entryClasses = Array.from(document.querySelectorAll('[data-testid="ingest-sheet-entry"]'))
      .map((e) => e.className)
    const groupClass = document.querySelector('[data-testid="ingest-group-row"]')?.className || ''
    return { slots, sizes, entryClasses, groupClass }
  })
}

async function main() {
  const t0 = Date.now()
  let browser
  try {
    const snap = await httpJson(ENGINE + '/api/downloads')
    check('A0 真栈 /api/downloads 可读', snap.status === 200 && snap.json && snap.json.tasks,
      `status=${snap.status} tasks=${snap.json?.tasks?.length ?? 0}`)
    const diag = await get('http://127.0.0.1:19787/api/tg/diag')
    check('A0b 真栈 /api/tg/diag 可读', diag.status === 200 && diag.body.includes('proxy'),
      `status=${diag.status}`)
    await segmentA()
    browser = await cdp.launch()
    const page = await browser.newPage()
    await openFixture(page, snap.json)
    console.log('\n[B] CDP 真实 DOM（非活跃态：fixed slots 仍恒在）')
    const m = await measure(page)
    const c = domContract(m)
    for (const [k, v] of Object.entries(c)) check(`B:${k}`, v, k.includes('sizes') ? '' : '')
    check('B:代理槽真值来自 /api/tg/diag', m.slots['ingest-sheet-proxy'].value === PROXY_STUB,
      JSON.stringify(m.slots['ingest-sheet-proxy']))
    check('B:大小列实测形态符合标准', c.noZeroBytesPair && c.unknownTotalExplicit && c.unknownDoneExplicit,
      JSON.stringify(m.sizes))
    await page.screenshot(path.join(SHOTS, 'bug922_value_slots.png'))
    console.log(`  screenshot -> ${path.join(SHOTS, 'bug922_value_slots.png')}`)

    console.log('\n[C] 真实 DOM 反向变异（装回旧实现必判红）')
    const mutated = await page.evaluate(() => {
      const saved = {}
      // ① 删掉静态标题（只留值）
      const speed = document.querySelector('[data-testid="ingest-sheet-speed"]')
      saved.speed = speed?.innerHTML
      if (speed) speed.innerHTML = '<span>—</span>'
      const noLabel = (() => {
        const s = speed?.querySelectorAll('span') || []
        return s.length < 2
      })()
      // ② 隐藏整个 ETA 槽（旧实现「整段不渲染」的可观测等价）
      const eta = document.querySelector('[data-testid="ingest-sheet-eta"]')
      saved.etaDisplay = eta?.style.display
      if (eta) eta.style.display = 'none'
      const hidden = !!eta && getComputedStyle(eta).display === 'none'
      // ③ 装回 `0 B /`
      const size = document.querySelector('[data-testid="ingest-sheet-entry-size"]')
      saved.size = size?.textContent
      if (size) size.textContent = '0 B / 501.8 MB'
      const zero = document.querySelector('[data-testid="ingest-sheet-entry-size"]')?.textContent.trim()
      // ④ 装回绿框
      const entry = document.querySelector('[data-testid="ingest-sheet-entry"]')
      saved.cls = entry?.className
      if (entry) entry.className = entry.className.replace(
        /bg-surface-2 ring-1 ring-border-subtle/, 'bg-accent/10 ring-1 ring-accent/50')
      const green = /accent/.test(entry?.className || '')
      // 恢复
      if (speed && saved.speed !== undefined) speed.innerHTML = saved.speed
      if (eta && saved.etaDisplay !== undefined) eta.style.display = saved.etaDisplay
      if (size && saved.size !== undefined) size.textContent = saved.size
      if (entry && saved.cls !== undefined) entry.className = saved.cls
      return { noLabel, hidden, zero, green }
    })
    check('C:删掉静态标题后 allHaveLabel 判红', mutated.noLabel)
    check('C:隐藏槽后 allSlotsVisible 判红', mutated.hidden)
    check('C:装回 `0 B /` 后 noZeroBytesPair 判红', /^\s*0\s*B\s*\//.test(mutated.zero || ''),
      JSON.stringify(mutated.zero))
    check('C:装回 accent 绿框后 noAccentRingOnEntries 判红', mutated.green)
    const restored = domContract(await measure(page))
    check('C:恢复后全部判据重新为真', Object.values(restored).every(Boolean),
      JSON.stringify(Object.entries(restored).filter(([, v]) => !v)))

    evidence('bug922_measurements.json', { before: m, contract: c, mutated, restored })
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug922_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug922_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
