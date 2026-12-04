#!/usr/bin/env node
'use strict'
/**
 * BUG-1274（WM10）判据：标记自定义「输入 → 列表 → 显示」，独立表、与标签零共享。
 *
 * 覆盖：
 *   S1  组件含 listMarks / createMark / setItemMarks / getItemMarks
 *   S2  组件不含 media_tag / TagPicker / setItemTags / listTags / createTag / getItemTags
 *   S3  浮层含输入框 / 提交 / 列表 / 已挂 chips 四个锚点
 *   S4  后端 schema 含 media_mark + media_item_mark
 *   S5  后端路由注册 /api/media/marks 与 /api/media/items/:id/marks
 *   S6  浮层内按钮 h-7（≤28px）、11px 字，且全组件无 min-h-9
 *   牙齿：删输入框 / 换回 setItemTags / 装回 min-h-9 各自必须 FAIL
 *   真栈（--live）：输入新标记 → 列表出现 → 勾选 → chip 显示 → 重开仍在 →
 *                 媒体库标签入口不可见 → 清理
 *
 * 用法：
 *   node verify_bug1274_marks_custom.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src')
const ENGINE = path.join(ROOT, 'download-engine', 'crates')

const read = (p) => fs.readFileSync(p, 'utf8')
let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

/**
 * 去注释后再判定：源码注释里会写「不得出现 TagPicker / min-h-9」这类**反向说明**，
 * 直接 grep 会把说明本身当成违规（BUG-1274 首跑 S2/S6 误判的真因）。
 */
const stripComments = (c) =>
  c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

// ---- 判定函数（可被牙齿喂变异源码）----
const s1 = (c) =>
  /listMarks/.test(c) && /createMark/.test(c) && /setItemMarks/.test(c) && /getItemMarks/.test(c)
const s2 = (c) =>
  !/media_tag|media_item_tag|TagPicker|setItemTags|listTags|createTag|getItemTags/.test(c)
const s3 = (c) =>
  /mark-input/.test(c) && /mark-submit/.test(c) && /mark-list/.test(c) && /mark-chip-/.test(c)
const s6 = (c) =>
  /h-7/.test(c) && /text-\[11px\]/.test(c) && !/min-h-9/.test(c)

function staticChecks() {
  const comp = stripComments(read(path.join(SRC, 'components/media/SourceFunctionMarks.tsx')))
  const api = read(path.join(SRC, 'api/media.ts'))
  const schema = read(path.join(ENGINE, 'orig-media/src/schema.rs'))
  const routes = read(path.join(ENGINE, 'orig-daemon/src/routes.rs'))

  check('S1 组件含标记三段 API', s1(comp))
  check('S2 组件与媒体库标签零共享', s2(comp))
  check('S3 浮层四锚点齐备（输入/提交/列表/chips）', s3(comp))
  check(
    'S4 后端独立表 media_mark + media_item_mark',
    /CREATE TABLE IF NOT EXISTS media_mark\b/.test(schema) &&
      /CREATE TABLE IF NOT EXISTS media_item_mark\b/.test(schema) &&
      /"media_mark"/.test(schema) &&
      /"media_item_mark"/.test(schema),
  )
  check(
    'S5 路由注册 marks 端点',
    /\/api\/media\/marks/.test(routes) &&
      /\/api\/media\/items\/:id\/marks/.test(routes) &&
      /list_media_marks/.test(routes) &&
      /set_media_item_marks/.test(routes),
  )
  check('S6 浮层按钮 h-7/11px 且无 min-h-9', s6(comp))
  check('S7 API 层有 listMarks/createMark/setItemMarks', s1(api))
}

function teeth() {
  const comp = stripComments(read(path.join(SRC, 'components/media/SourceFunctionMarks.tsx')))
  const cases = [
    ['T1 删输入框必红', s3(comp.replace(/mark-input/g, 'zzzinput'))],
    ['T2 换回 setItemTags 必红', s2(comp.replace('setItemMarks', 'setItemTags'))],
    ['T3 装回 min-h-9 必红', s6(comp.replace(/h-7/g, 'min-h-9'))],
    ['T4 删 createMark 必红', s1(comp.replace(/createMark/g, 'zzzCreate'))],
  ]
  for (const [name, survived] of cases) check(name, survived === false, `survived=${survived}`)
}

// ---- 真栈（可选）----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const API = process.env.BUG1274_API || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES = Number(process.env.BUG1274_SERIES || 956)

async function jget(p) {
  const r = await fetch(API + p)
  if (!r.ok) throw new Error(`GET ${p} -> ${r.status}`)
  return r.json()
}
async function jsend(p, method, body) {
  const r = await fetch(API + p, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, json: await r.json().catch(() => null) }
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const stamp = Date.now().toString().slice(-6)
  const markName = `__v1274_${stamp}`
  let markId = null
  let itemId = null

  const series = await jget(`/api/media/series/${SERIES}`)
  const ep = series.episodes[0]
  if (!ep) throw new Error('series has no episodes')
  itemId = ep.itemId

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    for (let i = 0; i < 60; i++) {
      if (await page.evaluate(() => !!window.__origPanel?.openSeries)) break
      await sleep(150)
    }
    await page.evaluate((sid) => window.__origPanel.openSeries(sid), SERIES)
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-toggle"]'))) break
      await sleep(150)
    }
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-group-head"]'))) break
      await sleep(150)
    }
    await page.evaluate(() =>
      document.querySelector('[data-testid="episode-source-function-marks"]')?.scrollIntoView({ block: 'center' }),
    )
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-mark-float"]'))) break
      await sleep(150)
    }
    check('R1 浮层含输入框与列表', await page.evaluate(() =>
      !!document.querySelector('[data-testid="episode-source-mark-input"]') &&
      !!document.querySelector('[data-testid="episode-source-mark-list"]')))

    // 输入 → 回车 → 列表出现该标记
    await page.evaluate((name) => {
      const el = document.querySelector('[data-testid="episode-source-mark-input"]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, name)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    }, markName)
    await sleep(1500)

    const listed = await page.evaluate((name) =>
      [...document.querySelectorAll('[data-testid="episode-source-mark-list"] button')]
        .some((b) => b.textContent.includes(name)), markName)
    check('R2 输入后标记出现在列表', listed)

    const chip = await page.evaluate((name) =>
      !!document.querySelector('[data-testid="episode-source-mark-picked"]') &&
      document.querySelector('[data-testid="episode-source-mark-picked"]').textContent.includes(name), markName)
    check('R3 新标记自动勾选并显示 chip', chip)

    const all = await jget('/api/media/marks')
    markId = (all.items || []).find((m) => m.name === markName)?.id ?? null
    const mine = await jget(`/api/media/items/${itemId}/marks`)
    check('R4 已挂载落库（独立 media_item_mark）', !!markId && (mine.markIds || []).includes(markId),
      `markId=${markId} mine=${JSON.stringify(mine.markIds)}`)

    // 零共享：媒体库标签入口看不到该标记
    const tags = await jget('/api/media/tags')
    check('R5 标签入口不可见（零共享）',
      !(tags.items || []).some((t) => t.name === markName))

    // 重开浮层仍在
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    for (let i = 0; i < 60; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-mark-float"]'))) break
      await sleep(150)
    }
    const still = await page.evaluate((name) =>
      [...document.querySelectorAll('[data-testid="episode-source-mark-list"] button')]
        .some((b) => b.textContent.includes(name) && b.getAttribute('aria-pressed') === 'true'), markName)
    check('R6 重开浮层仍为已勾选', still)

    // 几何：浮层内按钮高度 ≤28px
    const geo = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="episode-source-mark-float"]')
      const hs = [...f.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().height))
      return { hs, max: Math.max(...hs) }
    })
    check('R7 浮层内按钮高度 ≤28px', geo.max <= 28, JSON.stringify(geo))
  } finally {
    await browser.close()
    if (markId) await jsend(`/api/media/marks/${markId}`, 'DELETE')
    if (itemId) await jsend(`/api/media/items/${itemId}/marks`, 'PUT', { markIds: [] })
  }
}

;(async () => {
  staticChecks()
  if (process.argv.includes('--teeth')) teeth()
  if (process.argv.includes('--live')) {
    try {
      await live()
    } catch (e) {
      fail += 1
      console.error('FAIL live error', e)
    }
  }
  console.log(`\n${pass} PASS / ${fail} FAIL`)
  process.exitCode = fail ? 1 : 0
})()
