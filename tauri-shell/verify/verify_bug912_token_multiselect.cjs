#!/usr/bin/env node
'use strict'
/**
 * verify_bug912_token_multiselect.cjs — 缓存入库弹窗：拆分 chips 的受体是**筛选词**，不是标题。
 *
 * 用户 2026-11-11 原话：
 *   「缓存入库 筛选实现违规,我自己说过拆分内容是多选(你无法知道筛选的内容是否被错误拆分)
 *     这个需求明确提过,仍然实现错误.」
 *
 * 违规现场（旧实现）：
 *   1. 点 chip ⇒ `setQuery(next.join(' '))` —— 筛选动作改写标题（一张表单两个写入口）；
 *   2. `visible` 由 `splitTitleTokens(trimmed)` **自动全量拆词**决定，`pickedSegments`
 *      只用于渲染 `data-picked` ⇒ 多选完全空转，拆错时用户无从纠正。
 *
 * 三段（真实运行栈）：
 *   A vite 服务模块码：chip 不再写标题、`visible` 只由勾选片段驱动、无「自动全量拆词」残留、
 *     字号 12px、有清除入口；两处反向变异（装回 `setQuery(next.join(' '))` /
 *     装回 `splitTitleTokens(trimmed)`）必须判红。
 *   B CDP 真 DOM（受控标题）：0 勾选 = 全量（不是 0 行）、点 chip 输入框值不变、
 *     多选 = 并集、取消勾选 = 收缩、清除 = 回全量。
 *   C 真 DOM 反向变异：隐藏 chips 容器 / 把字号压到 11px / 篡改 data-picked /
 *     改写标题，四组分别让「可见 / 字号 / 勾选同源 / 标题不变」判据判红后恢复复测。
 *
 * 无 TG 剧集夹具时 NO_FIXTURE exit 2（绝不假绿）。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'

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
    const req = http.get(url, { timeout: 20000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

/* ---------------- A. 模块码契约 ---------------- */

function contract(code) {
  return {
    // ① chip 不得再写标题：这条是本缺陷的直接判据
    noTitleWriteFromChip: !/setQuery\(\s*next\.join/.test(code),
    // ② 筛选真源 = 勾选片段
    pickedDrivesFilter:
      /const pickedTokens = splitTitleTokens\(pickedSegments\.join/.test(code),
    // ③ 不得退回「自动全量拆词」当筛选词（标准 §3.1 末条）
    noAutoSplitFilter:
      !/splitTitleTokens\(trimmed\)/.test(code) && !/\btokens\.length === 0\b/.test(code),
    // ④ 勾选可清除（多选必须可归零）
    chipHasClear: /tg-filter-cache-token-clear/.test(code),
    // ⑤ 勾选数可探针化
    chipPickedCount: /"data-picked-count"|data-picked-count/.test(code),
    // ⑥ 字号 ≥12px（标准 §3 第 7 行：11px 不合格）
    chipFontAtLeast12:
      /h-6 rounded-full border px-2 text-xs/.test(code) &&
      !/px-2 py-0\.5 text-\[11px\]/.test(code),
    // ⑦ 「筛掉」与「没有」分开说
    emptyDistinguishesFiltered: /清除筛选词可看全部/.test(code),
  }
}

async function segmentA() {
  console.log('[A] vite 服务模块码契约 + 反向变异验牙')
  const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
  check('A:模块可取', r.status === 200, `status=${r.status}`)
  check('A:模块非空壳', r.body.length > 100000, `bytes=${r.body.length}`)
  const c = contract(r.body)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  // 反向变异 1：装回「chip 写标题」
  const legacyWrite = r.body + "\nfunction _mut912(){ setQuery(next.join(' ')) }"
  check('A:reverse:装回 setQuery(next.join(\' \')) 使 noTitleWriteFromChip 判红',
    contract(legacyWrite).noTitleWriteFromChip === false)

  // 反向变异 2：把筛选真源换回「自动全量拆词」
  const legacyFilter = r.body.replace(
    /const pickedTokens = splitTitleTokens\(pickedSegments\.join\([^)]*\)\)/,
    'const pickedTokens = splitTitleTokens(trimmed)')
  check('A:reverse:筛选词换回 splitTitleTokens(trimmed) 使 pickedDrivesFilter 判红',
    legacyFilter !== r.body && contract(legacyFilter).pickedDrivesFilter === false)

  // 反向变异 3：字号退回 11px
  const legacyFont = r.body.replace('h-6 rounded-full border px-2 text-xs', 'px-2 py-0.5 text-[11px]')
  check('A:reverse:字号退回 11px 使 chipFontAtLeast12 判红',
    legacyFont !== r.body && contract(legacyFont).chipFontAtLeast12 === false)

  evidence('bug912_module_contract.json', { contract: c, bytes: r.body.length })
}

/* ---------------- 打开真实弹窗（与 BUG-913 同一路径） ---------------- */

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
    .then(() => true).catch(() => false)
  if (!has) {
    const menu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!menu) return false
    const row = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-monitor-row"]'),
      { timeout: 25000, intervalMs: 250 }).then(() => true).catch(() => false)
    if (!row) return false
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
      .then(() => true).catch(() => false)
  }
  if (!has) return false
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  return await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
    { timeout: 20000, intervalMs: 200 }).then(() => true).catch(() => false)
}

/* ---------------- B. 真 DOM 行为 ---------------- */

function measure(page) {
  return page.evaluate(() => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    const wrap = document.querySelector('[data-testid="tg-filter-cache-tokens"]')
    const chips = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-token"]'))
    const series = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-series"]'))
    const empty = document.querySelector('[data-testid="tg-filter-cache-empty"]')
    return {
      title: input ? input.value : null,
      chips: chips.map((el) => ({
        text: (el.textContent || '').trim(),
        picked: el.getAttribute('data-picked') === 'true',
        ariaPressed: el.getAttribute('aria-pressed') === 'true',
        fontSize: parseFloat(getComputedStyle(el).fontSize),
        h: Math.round(el.getBoundingClientRect().height),
      })),
      pickedCount: wrap ? wrap.getAttribute('data-picked-count') : null,
      /* 可见性：容器被隐藏（display:none / 零宽）时「chips 存在」不算通过。 */
      chipsVisible: !!wrap && getComputedStyle(wrap).display !== 'none' &&
        wrap.getBoundingClientRect().width > 0,
      hasClear: !!document.querySelector('[data-testid="tg-filter-cache-token-clear"]'),
      ids: series.map((el) => el.getAttribute('data-series-id')),
      titles: series.map((el) => (el.querySelector('.truncate')?.textContent || '').trim()),
      /* 与 `normTitle` 同构（NFKC + 去空白 + 小写）——匹配判据用的是这个形态，
         用原样标题比对会把「神女录 》」这类空格差异误判成不命中。 */
      titlesNorm: series.map((el) =>
        (el.querySelector('.truncate')?.textContent || '')
          .normalize('NFKC').replace(/\s+/g, '').toLowerCase()),
      emptyText: empty ? (empty.textContent || '').trim() : null,
    }
  })
}

async function setTitle(page, text) {
  await page.evaluate((t) => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, t)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
  await page.waitForFunction(
    (t) => document.querySelector('[data-testid="tg-filter-cache-name"]')?.value === t,
    { timeout: 5000, intervalMs: 100, args: [text] })
}

async function clickChip(page, text) {
  const ok = await page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-token"]'))
      .find((n) => (n.textContent || '').trim() === t)
    if (!el) return false
    el.click()
    return true
  }, text)
  check(`B:chip「${text}」可点到`, ok)
  await new Promise((r) => setTimeout(r, 250))
}

async function segmentB(page) {
  console.log('\n[B] CDP 真 DOM：筛选词多选（受控标题）')
  // 剧集列表是异步拉的（`listSeries`）：必须先等「有行」或「空态/错误」落定，
  // 否则量到的是 loading 态（`series === null`），会把「还没加载」误判成「没有剧集」。
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-series"]') ||
      !!document.querySelector('[data-testid="tg-filter-cache-empty"]'),
    { timeout: 20000, intervalMs: 200 }).catch(() => {})
  const base = await measure(page)
  if (base.ids.length === 0) {
    const diag = await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
      return (dlg ? dlg.innerText : '').slice(0, 300)
    })
    console.log('  dialog text -> ' + JSON.stringify(diag))
  }
  check('B:剧集列表非空壳（有真实剧集可分筛选）', base.ids.length > 0, `series=${base.ids.length}`)

  const first = base.titles[0]
  const last = base.titles[base.titles.length - 1]
  const tail = (s) => s.replace(/[\s#]+/g, '').slice(-3)
  let k1 = tail(first)
  let k2 = tail(last)
  if (base.ids.length === 1) k2 = 'ZZQNOISE2'
  check('B:构造得出两个不同筛选词', k1 && k2 && k1 !== k2, `${k1} / ${k2}`)

  const typed = `${k1} ${k2} ZZQNOISE`
  await setTitle(page, typed)
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="tg-filter-cache-token"]').length >= 3,
    { timeout: 5000, intervalMs: 100 })

  const m0 = await measure(page)
  check('B:标题拆分出 3 个 chip', m0.chips.length === 3,
    JSON.stringify(m0.chips.map((c) => c.text)))
  check('B:字号 ≥12px（11px 违规）', m0.chips.every((c) => c.fontSize >= 12),
    JSON.stringify(m0.chips.map((c) => c.fontSize)))
  check('B:初始 0 勾选', m0.pickedCount === '0', `picked=${m0.pickedCount}`)
  // ★ 关键牙口：0 勾选 = 不筛选（全量）。旧实现自动全量拆词会把列表筛成 0 行。
  check('B:★ 0 勾选 = 全量（不再自动全量拆词当筛选词）',
    m0.ids.length === base.ids.length, `${m0.ids.length}/${base.ids.length}`)
  check('B:0 勾选时无「清除」按钮', m0.hasClear === false)

  await clickChip(page, k1)
  const m1 = await measure(page)
  check('B:★ 点 chip 后标题输入框不变（受体是筛选词，不是标题）',
    m1.title === typed, `${JSON.stringify(m1.title)}`)
  check('B:勾选计数 = 1', m1.pickedCount === '1', `picked=${m1.pickedCount}`)
  check('B:chip 呈勾选态（data-picked / aria-pressed 同源）',
    m1.chips.find((c) => c.text === k1)?.picked === true &&
    m1.chips.find((c) => c.text === k1)?.ariaPressed === true)
  check('B:单筛选词命中 ≥1 行', m1.ids.length >= 1, `rows=${m1.ids.length}`)
  const k1n = k1.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  check('B:命中行都含该筛选词',
    m1.titlesNorm.every((t) => t.includes(k1n)),
    JSON.stringify(m1.titles))
  check('B:出现「清除」按钮', m1.hasClear === true)
  await page.screenshot(path.join(SHOTS, 'bug912_filtered_rows.png'))
  console.log(`  screenshot -> ${path.join(SHOTS, 'bug912_filtered_rows.png')}`)

  await clickChip(page, k2)
  const m2 = await measure(page)
  check('B:★ 多选 = 并集（勾第二个后 ⊇ 单勾第一个）',
    m2.ids.length >= m1.ids.length && m1.ids.every((id) => m2.ids.includes(id)),
    `${m1.ids.length} -> ${m2.ids.length}`)
  check('B:勾选计数 = 2', m2.pickedCount === '2', `picked=${m2.pickedCount}`)
  check('B:多选后标题仍不变', m2.title === typed, JSON.stringify(m2.title))

  await clickChip(page, k1)
  const m3 = await measure(page)
  check('B:★ 取消勾选 = 收缩（⊆ 并集，且不再强制含 k1）',
    m3.ids.every((id) => m2.ids.includes(id)) && m3.pickedCount === '1',
    `${m2.ids.length} -> ${m3.ids.length}`)

  await page.click('[data-testid="tg-filter-cache-token-clear"]')
  await new Promise((r) => setTimeout(r, 250))
  const m4 = await measure(page)
  check('B:★ 清除 = 回到全量', m4.ids.length === base.ids.length && m4.pickedCount === '0',
    `${m4.ids.length}/${base.ids.length} picked=${m4.pickedCount}`)

  // 「筛掉」与「没有」分开说：只勾一个必然不命中的词 ⇒ 提示清除筛选，而不是「还没有剧集」
  await clickChip(page, 'ZZQNOISE')
  const m5 = await measure(page)
  check('B:未命中时区分「筛掉」与「没有」',
    m5.ids.length === 0 && /清除筛选词/.test(m5.emptyText || ''), m5.emptyText)

  await page.screenshot(path.join(SHOTS, 'bug912_token_multiselect.png'))
  console.log(`  screenshot -> ${path.join(SHOTS, 'bug912_token_multiselect.png')}`)
  return { base, typed, k1, k2, m0, m1, m2, m3, m4, m5 }
}

/* ---------------- C. 真 DOM 反向变异 ---------------- */

/** 三条「必须能被打假」的判据（B 段实际用到的同一批谓词）。 */
function predicates(m) {
  return {
    chipsVisible: m.chips.length === 3 && m.chipsVisible === true,
    chipFontOk: m.chips.length > 0 && m.chips.every((c) => c.fontSize >= 12),
    chipPickedMirrors: m.chips.filter((c) => c.picked).length === Number(m.pickedCount),
  }
}

async function segmentC(page, snap) {
  console.log('\n[C] 真 DOM 反向变异：断言必须有牙')
  const b0 = await measure(page)
  const p0 = predicates(b0)
  for (const [k, v] of Object.entries(p0)) check(`C:基线:${k}`, v, JSON.stringify(b0.chips.map((c) => c.fontSize)))

  // 牙 1：隐藏 chips 容器 ⇒ chipsVisible 判红（「存在」必须包含「看得见」）
  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-tokens"]').style.display = 'none'
  })
  check('C:隐藏容器后 chipsVisible 判红', predicates(await measure(page)).chipsVisible === false)
  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-tokens"]').style.display = ''
  })
  check('C:恢复可见后 chipsVisible 重新为真', predicates(await measure(page)).chipsVisible === true)

  // 牙 2：把 chip 字号压到 11px ⇒ chipFontOk 判红
  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-token"]').style.fontSize = '11px'
  })
  check('C:字号压到 11px 后 chipFontOk 判红', predicates(await measure(page)).chipFontOk === false)
  await page.evaluate(() => {
    document.querySelector('[data-testid="tg-filter-cache-token"]').style.fontSize = ''
  })
  check('C:恢复字号后 chipFontOk 重新为真', predicates(await measure(page)).chipFontOk === true)

  // 牙 3：篡改「已勾选」那个 chip 的 data-picked ⇒「勾选态与计数同源」判红
  const flipped = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="tg-filter-cache-token"][data-picked="true"]')
    if (!el) return null
    el.setAttribute('data-picked', 'false')
    return (el.textContent || '').trim()
  })
  check('C:存在已勾选 chip 可就地篡改', !!flipped, String(flipped))
  check('C:篡改 data-picked 后 chipPickedMirrors 判红',
    predicates(await measure(page)).chipPickedMirrors === false)
  await page.evaluate((text) => {
    const chip = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-token"]'))
      .find((n) => (n.textContent || '').trim() === text)
    if (chip) chip.setAttribute('data-picked', 'true')
  }, flipped)
  check('C:恢复 data-picked 后 chipPickedMirrors 重新为真',
    predicates(await measure(page)).chipPickedMirrors === true)

  // 牙 4：改标题 ⇒ B 段的 `title === typed` 读的是活值（非恒真常量）
  const poisoned = await page.evaluate((typed) => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, typed + ' TAINT')
    const now = input.value
    setter.call(input, typed)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { now }
  }, snap.typed)
  check('C:改标题后 titleUnchanged 谓词判红（非恒真）',
    poisoned.now !== snap.typed && (poisoned.now || '').endsWith('TAINT'), poisoned.now)

  await new Promise((r) => setTimeout(r, 300))
  const restored = await measure(page)
  check('C:恢复后标题与 chips 回到基线',
    restored.title === snap.typed && restored.chips.length === 3,
    `${restored.title} / ${restored.chips.length}`)
}

async function main() {
  const t0 = Date.now()
  let browser
  try {
    await segmentA()
    browser = await cdp.launch()
    const page = await browser.newPage()
    const opened = await openCacheDialog(page)
    if (!opened) {
      console.log('\nNO_FIXTURE: 真实栈没有可用的 TG 缓存入库入口，UI 段未验收（不假绿）。')
      evidence('bug912_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    const snap = await segmentB(page)
    await segmentC(page, snap)
    evidence('bug912_measurements.json', snap)
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug912_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug912_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
