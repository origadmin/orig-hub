#!/usr/bin/env node
'use strict'
/**
 * BUG-1385 第二批写面真栈判据（D1 监控 / D2 筛选 / D3 搜索）：
 *   R1 三个无上下文 tab（筛选规则 / 跨频道搜索 / 账号）可见，两个下钻页仍不暴露裸 tab
 *   R2 筛选规则页：新建 / 编辑 / 删除动作可见，列表来自 /filters
 *   R3 跨频道搜索页：keyword 源站筛选框可见
 *   R4 频道树选中后：标记已读 / 暂停动作可见且 path 行值可被宿主解析（点按不报 422/needsConfig）
 *   R5 全程无 needsConfig 误报
 *
 * 静态判据见 scripts/verify_bug1385_tg_ref_write_surfaces.py（10/10）。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}

async function clickTab(page, testId) {
  const present = await page.evaluate((id) => !!document.querySelector(`[data-testid="${id}"]`), testId)
  if (!present) return false
  await page.click(`[data-testid="${testId}"]`)
  await sleep(900)
  return true
}

async function main() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(URL, { waitForReady: true })
    await sleep(1500)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="plugins-chevron"]')
      if (c && c.getAttribute('aria-expanded') === 'false') c.click()
    })
    // 有界等待插件导航项出现（daemon 重启后首屏加载较慢），不写死 sleep。
    let navReady = false
    for (let i = 0; i < 16; i++) {
      await sleep(400)
      navReady = await page.evaluate(() => !!document.querySelector('[data-testid="nav-plugin-tg-ref"]'))
      if (navReady) break
    }
    if (!navReady) throw new Error('nav-plugin-tg-ref not found within 6.4s')
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => document.querySelectorAll(
        '[data-testid^="plugin-page-tab-"],[data-testid^="plugin-tree-node-"]',
      ).length > 0)
      if (ready) break
    }

    // R1 tab 结构
    const tabs = await page.evaluate(() => ({
      filters: !!document.querySelector('[data-testid="plugin-page-tab-filters"]'),
      search: !!document.querySelector('[data-testid="plugin-page-tab-search"]'),
      account: !!document.querySelector('[data-testid="plugin-page-tab-account"]'),
      messagesBare: !!document.querySelector('[data-testid="plugin-page-tab-messages"]'),
      messageBare: !!document.querySelector('[data-testid="plugin-page-tab-message"]'),
    }))
    check('R1a 筛选/搜索/账号无上下文 tab 可见',
      tabs.filters && tabs.search && tabs.account, JSON.stringify(tabs))
    check('R1b 下钻页无裸 tab', !tabs.messagesBare && !tabs.messageBare)

    // R2 筛选规则页
    await clickTab(page, 'plugin-page-tab-filters')
    for (let i = 0; i < 12; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-filter-new"]'))
      if (ready) break
    }
    const filters = await page.evaluate(() => ({
      newBtn: !!document.querySelector('[data-testid="plugin-action-filter-new"]'),
      editBtn: !!document.querySelector('[data-testid="plugin-action-filter-edit"]'),
      deleteBtn: !!document.querySelector('[data-testid="plugin-action-filter-delete"]'),
      rows: document.querySelectorAll('[data-testid="plugin-table-row"]').length,
      text: (document.body.innerText || '').slice(0, 400),
    }))
    check('R2 筛选规则页 CRUD 动作可见',
      filters.newBtn && filters.editBtn && filters.deleteBtn, JSON.stringify({ ...filters, text: undefined }))

    // R3 跨频道搜索页
    await clickTab(page, 'plugin-page-tab-search')
    for (let i = 0; i < 12; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-filter-keyword"]'))
      if (ready) break
    }
    const search = await page.evaluate(() => ({
      keyword: !!document.querySelector('[data-testid="plugin-filter-keyword"]'),
      apply: !!document.querySelector('[data-testid="plugin-filter-apply"]'),
    }))
    check('R3 跨频道搜索页 keyword 源站筛选可见', search.keyword && search.apply, JSON.stringify(search))

    // R4 回到浏览 tab（默认页 id 为 main），选中频道后监控写面动作可见且可点（不报 422）
    await clickTab(page, 'plugin-page-tab-main')
    for (let i = 0; i < 12; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => document.querySelectorAll('[data-testid^="plugin-tree-node-"]').length > 0)
      if (ready) break
    }
    // 有界等待频道树真正出现再点选；切 tab 后首帧较慢。
    let treeReady = false
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      treeReady = await page.evaluate(() => document.querySelectorAll('[data-testid^="plugin-tree-node-"]').length > 0)
      if (treeReady) break
    }
    if (treeReady) {
      await page.evaluate(() => {
        const n = document.querySelector('[data-testid^="plugin-tree-node-"]')
        if (n) n.click()
      })
    }
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      const ready = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-mark-read"]'))
      if (ready) break
    }
    const monitor = await page.evaluate(() => ({
      markRead: !!document.querySelector('[data-testid="plugin-action-mark-read"]'),
      pause: !!document.querySelector('[data-testid="plugin-action-pause-toggle"]'),
    }))
    check('R4a 监控写面动作可见', monitor.markRead && monitor.pause, JSON.stringify(monitor))

    if (monitor.markRead) {
      await page.click('[data-testid="plugin-action-mark-read"]')
      await sleep(1500)
    }
    const after = await page.evaluate(() => {
      const text = document.body.innerText || ''
      return {
        needsConfig: text.includes('尚未完成必要配置'),
        unresolved: text.includes('{chatId}'),
        err422: text.includes('422'),
      }
    })
    check('R4b 标记已读 path 行值解析、无 422/未解析占位符',
      !after.needsConfig && !after.unresolved && !after.err422, JSON.stringify(after))
    check('R5 全程无 needsConfig 误报', !after.needsConfig)
  } finally {
    if (browser) await browser.close()
  }
  console.log(`\nBUG-1385 write-surface live: ${pass}/${pass + fail}`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('ERR', e.message); process.exit(1) })
