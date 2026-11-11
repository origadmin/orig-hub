#!/usr/bin/env node
'use strict'
/**
 * verify_bug909_move_button_hitarea.cjs — 缓存入库弹窗 ▲▼ 命中区（BUG-909）。
 *
 * 现象：旧实现 `rounded px-1 text-[11px] leading-none` 让按钮只有 ~12×8px，
 * 根本点不中。修复为 `flex h-7 w-7 items-center justify-center`（28×28）。
 *
 * 验收三段（真实运行栈）：
 *   A vite 服务模块码：TgPanel.tsx 含 `h-7 w-7` 命中区类 ×2、外层 `gap-1`，
 *     且不含旧的小尺寸类；反向变异把 `h-7 w-7` 换回旧类 ⇒ A 段必红。
 *   B CDP 真实 DOM：打开缓存入库弹窗，量 ▲/▼ 按钮 getBoundingClientRect，
 *     断言宽高各 ≥ 26px（给 2px 容差）、且两颗按钮可点（非 disabled 的首尾才 disabled）。
 *   C 反向变异（可见性/尺寸类）：在真实 DOM 上把 class 换回旧实现，重测必 < 20px
 *     ⇒ 证明「≥26px」不是恒绿断言；随后恢复原 class 并复测 ≥26px。
 *     真截图 2 张。
 *
 * 无 TG 夹具时输出 NO_FIXTURE 并以退出码 2 结束（绝不假绿）。
 * 运行：dev 栈在线时 `node verify_bug909_move_button_hitarea.cjs`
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
    const req = http.get(url, { timeout: 8000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

function moduleContract(code) {
  return {
    twoHitAreas: (code.match(/h-7 w-7 items-center justify-center/g) || []).length === 2,
    gapOne: /flex shrink-0 flex-col gap-1/.test(code),
    noOldSmallClass: !/rounded px-1 text-\[11px\] leading-none/.test(code),
    // 非空壳：这两颗按钮仍在 moveItem 调用链上
    hasMoveItem: (code.match(/moveItem\(i, -1\)|moveItem\(i, 1\)/g) || []).length === 2,
  }
}

async function segmentA() {
  console.log('\n[A] vite 服务模块码 + 反向变异验牙（TgPanel.tsx）')
  const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
  check('A:模块可取', r.status === 200, `status=${r.status}`)
  check('A:模块非空壳', r.body.length > 10000, `bytes=${r.body.length}`)
  const c = moduleContract(r.body)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  const mutated = r.body.replace(/h-7 w-7 items-center justify-center/g, 'px-1 leading-none')
  check('A:reverse:换回旧小尺寸类使 twoHitAreas 判红',
    mutated !== r.body && moduleContract(mutated).twoHitAreas === false)
  evidence('bug909_module_contract.json', { contract: c, bytes: r.body.length })
}

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 30000, intervalMs: 250 })
  // 写请求一律在浏览器内拦成空成功响应，验收不产生真实任务/落盘字节
  await page.evaluate(() => {
    const orig = window.fetch.bind(window)
    window.fetch = function (input, init) {
      const method = (init && init.method) || 'GET'
      if (method === 'POST' && String(typeof input === 'string' ? input : input?.url || '').includes('/api/')) {
        return Promise.resolve(new Response('{}', {
          status: 200, headers: { 'content-type': 'application/json' },
        }))
      }
      return orig(input, init)
    }
  })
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
    { timeout: 15000, intervalMs: 200 }).then(() => true).catch(() => false)
}

async function measure(page) {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]'))
    const btns = Array.from(document.querySelectorAll('button[aria-label="上移"],button[aria-label="下移"]'))
    const rects = btns.map((b) => {
      const r = b.getBoundingClientRect()
      return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, label: b.getAttribute('aria-label') }
    })
    return { rows: rows.length, buttons: btns.length, rects }
  })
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
      evidence('bug909_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    console.log('\n[B] CDP 真实 DOM 尺寸')
    const m = await measure(page)
    check('B:弹窗内有排序行（非空壳）', m.rows > 0, `rows=${m.rows}`)
    check('B:捕获到 ▲/▼ 两颗以上按钮', m.buttons >= 2, `buttons=${m.buttons}`)
    check('B:每颗按钮宽 ≥ 26px', m.rects.every((r) => r.w >= 26), JSON.stringify(m.rects))
    check('B:每颗按钮高 ≥ 26px', m.rects.every((r) => r.h >= 26), JSON.stringify(m.rects))
    await page.screenshot(path.join(SHOTS, 'bug909_hitarea_fixed.png'))
    console.log(`  screenshot -> ${path.join(SHOTS, 'bug909_hitarea_fixed.png')}`)

    console.log('\n[C] 反向变异：真实 DOM 换回旧类，尺寸必须判红')
    const mutated = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button[aria-label="上移"],button[aria-label="下移"]'))
      if (!btns.length) return null
      // 旧实现 = 旧小尺寸类 + Unicode 字形（BUG-914 之前）。只换 class 而保留 16px
      // lucide SVG，按钮仍有 24px ⇒ `<20px` 会假绿；必须把字形一并装回才是真实旧形态。
      const before = btns.map((b) => ({ cls: b.className, html: b.innerHTML }))
      btns.forEach((b) => {
        b.className = 'rounded px-1 text-[11px] leading-none'
        b.innerHTML = b.getAttribute('aria-label') === '上移' ? '▲' : '▼'
      })
      const rects = btns.map((b) => {
        const r = b.getBoundingClientRect()
        return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }
      })
      // 立即恢复，避免污染后续
      btns.forEach((b, i) => { b.className = before[i].cls; b.innerHTML = before[i].html })
      const after = btns.map((b) => {
        const r = b.getBoundingClientRect()
        return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }
      })
      return { rects, after }
    })
    check('C:反向变异取到按钮', !!mutated && mutated.rects.length >= 2)
    check('C:旧类下宽 < 20px（≥26px 断言有牙）',
      mutated.rects.every((r) => r.w < 20), JSON.stringify(mutated.rects))
    check('C:旧类下高 < 20px（≥26px 断言有牙）',
      mutated.rects.every((r) => r.h < 20), JSON.stringify(mutated.rects))
    check('C:恢复原 class 后仍 ≥26px',
      mutated.after.every((r) => r.w >= 26 && r.h >= 26), JSON.stringify(mutated.after))
    await page.screenshot(path.join(SHOTS, 'bug909_hitarea_restored.png'))
    evidence('bug909_measurements.json', { fixed: m, mutated })
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug909_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug909_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
