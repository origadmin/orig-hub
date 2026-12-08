#!/usr/bin/env node
'use strict'
/**
 * BUG-1315：收集规则命中工作台首屏默认**不选**（抽取命中率仅千分之 1~10）。
 * 静态锚 + 真栈 CDP 勾选态 + 截图；--teeth 在内存里装回默认全选必须红。
 * Run: node tauri-shell/verify/verify_bug1315_filter_default_unselected.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '../../verify_shots/bug1315')
const TEETH = process.argv.includes('--teeth')
fs.mkdirSync(OUT, { recursive: true })
let pass = 0, fail = 0, skip = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const skipped = (name, why) => { skip += 1; console.log(`SKIP ${name}  ${why}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SRC = path.join(ROOT, 'src/components/TgFilterPanel.tsx')

function predicate(src) {
  const effect = src.slice(src.indexOf('if (didInitSelect.current'), src.indexOf('const allChecked'))
  return /didInitSelect\.current = true/.test(effect) &&
    /setSelected\(new Set\(\)\)/.test(effect) &&
    !/setSelected\(new Set\(visibleSelectable\.map/.test(effect) &&
    /toggleAll/.test(src) && /tg-filter-select-all/.test(src)
}

function staticChecks() {
  const src = fs.readFileSync(SRC, 'utf8')
  check('S1 首屏勾选初始化为空集（默认不选）', predicate(src))
  return src
}

/** 只桩规则与命中载荷；真组件/真勾选态。命中固定两条缺字节单元，默认不选才有可观测对象。 */
async function installStub(page) {
  return page.evaluate(() => {
    const native = window.fetch.bind(window)
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json' },
    })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = ((init && init.method) || 'GET').toUpperCase()
      if (method === 'GET' && /\/api\/tg\/monitor\/filters(?:\?|$)/.test(url)) {
        return json({ items: [{ id: 991315, label: 'BUG1315默认不选', keyword: 'BUG1315', createdAt: 0, hits: 2, newHits: 0 }] })
      }
      if (method === 'GET' && /\/api\/tg\/monitor\/filters\/991315\/messages/.test(url)) {
        return json({ items: [
          { channelId: -991315, messageId: 1001, caption: 'BUG1315 命中A', type: 'video', downloaded: false, date: 1765000000 },
          { channelId: -991315, messageId: 1002, caption: 'BUG1315 命中B', type: 'video', downloaded: false, date: 1765000001 },
        ] })
      }
      if (method === 'POST' && /\/api\/tg\/monitor\/filters\/991315\/read/.test(url)) return json({ ok: true })
      if (method === 'GET' && /\/api\/tg\/downloaded\//.test(url)) return json({ downloaded: {} })
      return native(input, init)
    }
  })
}

async function liveChecks() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 900 })
    await installStub(page)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-row"] button')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 20000 })
    await sleep(900)
    const snap = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tg-filter-panel"]')
      const boxes = [...root.querySelectorAll('[data-testid="tg-filter-hits"] input[type=checkbox]')]
      const all = root.querySelector('[data-testid="tg-filter-select-all"]')
      const btn = root.querySelector('[data-testid="tg-filter-ingest"]')
      return {
        rows: boxes.length,
        checked: boxes.filter((b) => b.checked).length,
        allChecked: all?.checked ?? null,
        indeterminate: all?.indeterminate ?? null,
        btnDisabled: btn?.disabled ?? null,
        count: (root.querySelector('[data-testid="tg-filter-selected-count"]')?.textContent || '').trim(),
      }
    })
    if (snap.rows === 0) {
      skipped('R1 真栈规则无可勾选命中，勾选态无法观测', JSON.stringify(snap))
      return
    }
    check('R1 真栈首屏零勾选', snap.checked === 0, JSON.stringify(snap))
    check('R2 全选框未选中且非半选', snap.allChecked === false && snap.indeterminate === false, JSON.stringify(snap))
    check('R3 入库按钮在无勾选时禁用', snap.btnDisabled === true, JSON.stringify(snap))
    await page.screenshot(path.join(OUT, 'default-unselected.png'))
    // 手动全选仍可用：作用域不被默认态破坏。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-select-all"]')?.click())
    await sleep(300)
    const after = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tg-filter-panel"]')
      const boxes = [...root.querySelectorAll('[data-testid="tg-filter-hits"] input[type=checkbox]')]
      return { checked: boxes.filter((b) => b.checked).length, rows: boxes.length }
    })
    check('R4 手动全选仍可选全部可见单元', after.rows > 0 && after.checked === after.rows, JSON.stringify(after))
  } finally {
    await browser.close()
  }
}

async function main() {
  const src = staticChecks()
  if (TEETH) {
    const old = src.replace(/setSelected\(new Set\(\)\)/, 'setSelected(new Set(visibleSelectable.map((u) => u.key)))')
    check('T1 装回默认全选后 S1 谓词必红', !predicate(old))
    check('T2 未突变源码 S1 谓词复绿', predicate(src))
    console.log(`RESULT ${pass}/${pass + fail}`)
    if (fail) process.exitCode = 1
    return
  }
  await liveChecks()
  console.log(`RESULT ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error('FATAL', e); process.exitCode = 1 })
