#!/usr/bin/env node
/**
 * BUG-970：详情页改剧集标题后，返回剧集墙卡片必须同步显示新标题。
 *
 * 根因：refreshAll() 在 seriesDetail 视图只重取详情缓存（openSeries），
 * 未重取剧集墙的 `series` state —— 缓存虽全清，state 里的旧数组不会自更新。
 *
 * 判据（真栈 + 真实 UI 交互，非 code-only）：
 *   - UI：点卡片进详情 → 点编辑 → 改标题 → 保存 → 返回墙 → 卡片标题 == 新标题；
 *   - HTTP：后端 series 详情与列表端点都返回新标题（证明不是后端派生陈旧）；
 *   - 还原：再次编辑改回原标题，卡片与后端都回到原值（不留测试污染）。
 *
 * 基址可覆盖：ORIG_DAEMON_BASE / ORIG_WEB_BASE / ORIG_SERIES_ID。
 */
'use strict'

const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const DAEMON = (process.env.ORIG_DAEMON_BASE || 'http://127.0.0.1:19786').replace(/\/+$/, '')
const WEB = (process.env.ORIG_WEB_BASE || 'http://127.0.0.1:5180/').replace(/\/+$/, '') + '/'
const SERIES_ID = Number(process.env.ORIG_SERIES_ID || 964)
const SHOTS = path.join(ROOT, 'verify_shots', 'bug970')
const MARK = ' BUG970验收'

let pass = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`)
  return r.json()
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })

  // 原标题（用于还原）
  const before = await getJson(`${DAEMON}/api/media/series/${SERIES_ID}`)
  const originalTitle = before.title
  if (!originalTitle) throw new Error('剧集没有标题，无法验收')
  const newTitle = originalTitle + MARK
  console.log(`目标剧集 #${SERIES_ID} 原标题="${originalTitle}" → 临时标题="${newTitle}"`)

  const cdp = require('./lib/cdp.cjs')
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    // 首次整页加载可 >30s，导航带重试
    for (let i = 0; i < 3; i++) {
      try { await page.goto(WEB, { waitForRoot: true, settleMs: 1800 }); break }
      catch (e) {
        console.log(`  goto#${i + 1} failed: ${e.message}`)
        if (i === 2) throw e
        await delay(2000)
      }
    }

    // 进剧集域 → 点目标卡片（data-series-id 精确定位，禁模糊文本点击 BUG-394）
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card-root"]').length > 0,
      { timeout: 25000 })
    await delay(1000)
    const cardClick = await page.evaluate((sid) => {
      // 点封面按钮（series-card）才是「打开详情」；外层 root 是选中逻辑。
      const card = document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)
      if (!card) return false
      card.click()
      return true
    }, SERIES_ID)
    ok('A1 目标剧集卡片可定位', cardClick)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-edit"]'),
      { timeout: 25000 })
    await delay(600)

    // 改标题：点编辑 → 填新标题 → 保存
    await page.evaluate(() => document.querySelector('[data-testid="series-edit"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-title-input"]'),
      { timeout: 15000 })
    const didFill = await page.evaluate((val) => {
      const el = document.querySelector('[data-testid="series-title-input"]')
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set
      setter.call(el, val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }, newTitle)
    ok('A2 标题输入框已填新值', didFill)
    await page.evaluate(() => document.querySelector('[data-testid="series-save"]')?.click())

    // 等后端保存完成（编辑面板关闭 + 详情标题更新）
    await page.waitForFunction((t) => {
      const el = document.querySelector('[data-testid="series-title"]')
      return !!el && (el.textContent || '').includes(t)
    }, { timeout: 25000, args: [newTitle] })
    await delay(800)

    // HTTP 断言：详情 + 列表都返回新标题
    const detailAfter = await getJson(`${DAEMON}/api/media/series/${SERIES_ID}`)
    ok('A3 后端详情返回新标题', detailAfter.title === newTitle, `got=${detailAfter.title}`)
    const listAfter = await getJson(`${DAEMON}/api/media/series?page=1&page_size=200`)
    const row = (listAfter.items || []).find((x) => x.id === SERIES_ID)
    ok('A4 后端列表返回新标题', row?.title === newTitle, `got=${row?.title}`)

    // 返回剧集墙 → 断言该卡片标题已同步（这正是 BUG-970 的核心判据）
    await page.evaluate(() => document.querySelector('[data-testid="series-back"]')?.click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card-root"]').length > 0,
      { timeout: 25000 })
    await delay(1200)
    const cardTitle = await page.evaluate((sid) => {
      const card = document.querySelector(`[data-testid="series-card-root"][data-series-id="${sid}"]`)
      if (!card) return null
      const p = card.querySelector('p[title]')
      return p ? (p.getAttribute('title') || p.textContent || '').trim() : null
    }, SERIES_ID)
    ok('A5 剧集墙卡片标题已同步新标题', cardTitle === newTitle, `cardTitle=${cardTitle}`)

    const shot = path.join(SHOTS, 'series-card-after-rename.png')
    await page.screenshot(shot)
    ok('A6 截图落盘', fs.existsSync(shot) && fs.statSync(shot).size > 10000)

    // ---- 还原：再次进详情，把标题改回原值 ----
    await page.evaluate((sid) => {
      document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click()
    }, SERIES_ID)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-edit"]'),
      { timeout: 25000 })
    await delay(600)
    await page.evaluate(() => document.querySelector('[data-testid="series-edit"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-title-input"]'),
      { timeout: 15000 })
    await page.evaluate((val) => {
      const el = document.querySelector('[data-testid="series-title-input"]')
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set
      setter.call(el, val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, originalTitle)
    await page.evaluate(() => document.querySelector('[data-testid="series-save"]')?.click())
    await page.waitForFunction((t) => {
      const el = document.querySelector('[data-testid="series-title"]')
      return !!el && (el.textContent || '').trim() === t
    }, { timeout: 25000, args: [originalTitle] })
    await delay(800)

    const restored = await getJson(`${DAEMON}/api/media/series/${SERIES_ID}`)
    ok('A7 原标题已还原（无测试污染）', restored.title === originalTitle, `got=${restored.title}`)
  } finally {
    await browser.close()
  }

  console.log(`\nBUG-970: ${pass} passed / ${fails.length} failed`)
  if (fails.length) { console.log('FAILED:', fails.join(', ')); process.exit(1) }
}

main().catch((e) => { console.error('FATAL', e); process.exit(2) })
