#!/usr/bin/env node
'use strict'
/**
 * verify_bug914_move_icon_standard.cjs — 缓存入库 ▲▼ 图标标准（BUG-914）。
 *
 * 依据 `docs/standards/page-structure-standard.md` §4：
 *   图标 = lucide 16px（h-4 w-4）；禁止用 Unicode 字形冒充图标；图标钮热区 ≥24×24。
 * BUG-909 只把按钮盒修成 28×28，图标仍是 12px 的 `▲`/`▼` 文本字形。
 *
 * 三段（真实运行栈）：
 *   A vite 服务模块码 + 两组反向变异（缩图 / 装回 Unicode 字形）⇒ 断言必红；
 *   B CDP 真实 DOM：每颗按钮内 svg 存在且 16×16（±2px）、按钮仍 28×28、
 *     textContent 不含 ▲▼，并截图；
 *   C 真实 DOM 反向变异：把 svg 换回 ▲/▼ 文本 ⇒ hasSvg 判红；恢复后复测 16×16。
 *
 * 无 TG 夹具时输出 NO_FIXTURE 并以退出码 2 结束（绝不假绿）。
 * 运行：dev 栈在线时 `node verify_bug914_move_icon_standard.cjs`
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
    const req = http.get(url, { timeout: 10000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

function iconContract(code) {
  return {
    upIcon: /jsxDEV\(ArrowUp, \{ className: "h-4 w-4"/.test(code),
    downIcon: /jsxDEV\(ArrowDown, \{ className: "h-4 w-4"/.test(code),
    noGlyph: !/[▲▼]/.test(code),
    hitAreasKept: (code.match(/h-7 w-7 items-center justify-center/g) || []).length === 2,
    moveItemKept: (code.match(/moveItem\(i, -1\)|moveItem\(i, 1\)/g) || []).length === 2,
  }
}

async function segmentA() {
  console.log('\n[A] vite 服务模块码 + 反向变异验牙（TgPanel.tsx）')
  const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
  check('A:模块可取', r.status === 200, `status=${r.status}`)
  check('A:模块非空壳', r.body.length > 10000, `bytes=${r.body.length}`)
  const c = iconContract(r.body)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  const shrunk = r.body.replace(/className: "h-4 w-4"/g, 'className: "h-3 w-3"')
  check('A:reverse:缩到 12px 使 upIcon/downIcon 判红',
    shrunk !== r.body && !iconContract(shrunk).upIcon && !iconContract(shrunk).downIcon)

  const legacy = r.body
    .replace(/jsxDEV\(ArrowUp, \{ className: "h-4 w-4"/g, 'jsxDEV(Fragment, { children: "▲"')
    .replace(/jsxDEV\(ArrowDown, \{ className: "h-4 w-4"/g, 'jsxDEV(Fragment, { children: "▼"')
  check('A:reverse:装回 Unicode 字形使 noGlyph 判红',
    legacy !== r.body && iconContract(legacy).noGlyph === false)
  evidence('bug914_module_contract.json', { contract: c, bytes: r.body.length })
}

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 30000, intervalMs: 250 })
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

function measure(page) {
  return page.evaluate(() => {
    const round = (v) => Math.round(v * 10) / 10
    const btns = Array.from(document.querySelectorAll('button[aria-label="上移"],button[aria-label="下移"]'))
    return {
      rows: document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]').length,
      buttons: btns.map((b) => {
        const svg = b.querySelector('svg')
        const r = b.getBoundingClientRect()
        const s = svg ? svg.getBoundingClientRect() : null
        // 盒 16×16 不等于图标不小：Chevron 的可见笔画只有 ~10x5px。
        // lucide 的 ArrowUp/ArrowDown 由多条 path 组成（竖线 + 箭头），只量第一条
        // 会把 9.3px 的图标误读成 4.7px ⇒ 必须取所有 path 的联合 bbox。
        const vb = svg?.viewBox?.baseVal?.width || 24
        const scale = s ? s.width / vb : 0
        const boxes = svg ? Array.from(svg.querySelectorAll('path'))
          .filter((p) => typeof p.getBBox === 'function').map((p) => p.getBBox()) : []
        const un = boxes.length ? {
          x0: Math.min(...boxes.map((b) => b.x)),
          y0: Math.min(...boxes.map((b) => b.y)),
          x1: Math.max(...boxes.map((b) => b.x + b.width)),
          y1: Math.max(...boxes.map((b) => b.y + b.height)),
        } : null
        return {
          label: b.getAttribute('aria-label'),
          w: round(r.width), h: round(r.height),
          hasSvg: !!svg,
          iw: s ? round(s.width) : null, ih: s ? round(s.height) : null,
          inkW: un ? round((un.x1 - un.x0) * scale) : 0,
          inkH: un ? round((un.y1 - un.y0) * scale) : 0,
          text: b.textContent.trim(),
        }
      }),
    }
  })
}

function assertIcons(m, prefix) {
  check(`${prefix}:有排序行（非空壳）`, m.rows > 0, `rows=${m.rows}`)
  check(`${prefix}:捕获到上下移按钮`, m.buttons.length >= 2, `buttons=${m.buttons.length}`)
  check(`${prefix}:每颗按钮内是 svg`, m.buttons.every((b) => b.hasSvg), JSON.stringify(m.buttons))
  check(`${prefix}:图标宽 16±2px`, m.buttons.every((b) => b.iw >= 14 && b.iw <= 18), JSON.stringify(m.buttons))
  check(`${prefix}:图标高 16±2px`, m.buttons.every((b) => b.ih >= 14 && b.ih <= 18), JSON.stringify(m.buttons))
  check(`${prefix}:图标可见笔画高 ≥ 8px（不是 16px 空盒）`,
    m.buttons.every((b) => b.inkH >= 8), JSON.stringify(m.buttons.map((b) => b.inkH)))
  check(`${prefix}:按钮热区仍 28×28（BUG-909 不回归）`,
    m.buttons.every((b) => b.w >= 26 && b.h >= 26), JSON.stringify(m.buttons))
  check(`${prefix}:按钮文本不含 Unicode 箭头`, m.buttons.every((b) => !/[▲▼]/.test(b.text)), JSON.stringify(m.buttons))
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
      evidence('bug914_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    console.log('\n[B] CDP 真实 DOM 图标几何')
    const m = await measure(page)
    assertIcons(m, 'B')
    await page.screenshot(path.join(SHOTS, 'bug914_icon_fixed.png'))
    console.log(`  screenshot -> ${path.join(SHOTS, 'bug914_icon_fixed.png')}`)

    console.log('\n[C] 反向变异：真实 DOM 装回 Unicode 字形')
    const mutated = await page.evaluate(() => {
      const round = (v) => Math.round(v * 10) / 10
      const btns = Array.from(document.querySelectorAll('button[aria-label="上移"],button[aria-label="下移"]'))
      if (!btns.length) return null
      const before = btns.map((b) => b.innerHTML)
      btns.forEach((b) => {
        b.innerHTML = b.getAttribute('aria-label') === '上移' ? '▲' : '▼'
      })
      const legacy = btns.map((b) => ({ svg: !!b.querySelector('svg'), text: b.textContent.trim() }))
      btns.forEach((b, i) => { b.innerHTML = before[i] })

      const inkOf = () => btns.map((b) => {
        const svg = b.querySelector('svg')
        const r = svg?.getBoundingClientRect()
        const vb = svg?.viewBox?.baseVal?.width || 24
        const boxes = svg ? Array.from(svg.querySelectorAll('path'))
          .filter((p) => typeof p.getBBox === 'function').map((p) => p.getBBox()) : []
        if (!boxes.length || !r) return 0
        const y0 = Math.min(...boxes.map((x) => x.y))
        const y1 = Math.max(...boxes.map((x) => x.y + x.height))
        return round((y1 - y0) * r.width / vb)
      })
      // 第二组变异：16×16 的 svg 盒不变，把整组 path 换成 Chevron 的单条细笔画。
      // 若判据只看盒尺寸就会是假绿；量可见笔画高度才能验到「ICON 过小」本身。
      const beforeSvg = btns.map((b) => b.querySelector('svg')?.innerHTML || '')
      btns.forEach((b) => {
        const svg = b.querySelector('svg')
        if (svg) svg.innerHTML = '<path d="M6 15l6-6 6 6"></path>'
      })
      const chevronInk = inkOf()
      btns.forEach((b, i) => {
        const svg = b.querySelector('svg')
        if (svg) svg.innerHTML = beforeSvg[i]
      })
      const afterInk = inkOf()
      const after = btns.map((b) => {
        const s = b.querySelector('svg')?.getBoundingClientRect()
        return { svg: !!s, iw: s ? round(s.width) : null, ih: s ? round(s.height) : null }
      })
      return { legacy, after, chevronInk, afterInk }
    })
    check('C:反向变异取到按钮', !!mutated && mutated.legacy.length >= 2)
    check('C:旧字形下 svg 消失且含 ▲/▼（hasSvg 断言有牙）',
      mutated.legacy.every((x) => !x.svg && /[▲▼]/.test(x.text)), JSON.stringify(mutated.legacy))
    check('C:Chevron 细笔画可见高度 < 6px（inkH≥8 断言有牙）',
      mutated.chevronInk.every((v) => v < 6), JSON.stringify(mutated.chevronInk))
    check('C:恢复整组笔画后可见高度仍 ≥ 8px',
      mutated.afterInk.every((v) => v >= 8), JSON.stringify(mutated.afterInk))
    check('C:恢复后 svg 仍为 16×16',
      mutated.after.every((x) => x.svg && x.iw >= 14 && x.iw <= 18 && x.ih >= 14 && x.ih <= 18),
      JSON.stringify(mutated.after))
    await page.screenshot(path.join(SHOTS, 'bug914_icon_restored.png'))
    evidence('bug914_measurements.json', { fixed: m, mutated })
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug914_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug914_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
