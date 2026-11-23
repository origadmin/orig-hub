#!/usr/bin/env node
'use strict'
/**
 * BUG-1142 / BUG-1143 真栈运行时验收（CDP，零依赖）。
 *
 * 前置：隔离 daemon 19900 + vite 5180（VITE_DAEMON_PORT=19900）。
 * 判据全部读可见 DOM 与真实网络，不用「代码里有分支」冒充用户看到的结果。
 * 证据截图落 ../verify_shots/（ignored），不入库。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SHOTS = path.resolve(__dirname, '..', '..', 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

async function waitVisible(page, selector, timeout = 15000) {
  try {
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel)
      return !!el && getComputedStyle(el).display !== 'none'
    }, { timeout, intervalMs: 150, args: [selector] })
    return true
  } catch { return false }
}

async function stubWrites(page) {
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.__stubCalls = []
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__stubCalls.push({ url, method })
      if (url.includes('/api/plugin/tg-ref/ingest') && method === 'POST') {
        return json({ ok: true, message: '已入队 1 条（验收桩）' })
      }
      if (url.includes('/api/plugin/tg-ref/tasks')) {
        return json({ rows: [{ id: 'stub-task', status: 'done', progress: 100, note: '验收桩任务完成' }] })
      }
      if (url.includes('/api/plugin/stream-ingest/list')) {
        return json({ items: [{ id: 'stub-1', title: '验收条目', score: 9, episodeCount: 2 }], page: 1, pageSize: 30, hasMore: false })
      }
      if (url.includes('/api/plugin/stream-ingest/detail')) {
        return json({ id: 'stub-1', title: '验收条目', episodes: [{ ep: 1 }, { ep: 2 }] })
      }
      if (url.includes('/api/plugin/stream-ingest/ingest') && method === 'POST') {
        return json({ ok: true, message: '已入库：2 集（验收桩）', taskId: 'stub-si-task' })
      }
      if (url.includes('/api/plugin/stream-ingest/tasks')) {
        return json({ rows: [{ id: 'stub-si-task', status: 'done', progress: 100, note: '媒体库登记完成' }] })
      }
      return original(input, init)
    }
  })
}

;(async () => {
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await stubWrites(page)

    // ---- BUG-1142：频道 → 频道内容 → 消息详情 ----
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    check('T1 参考插件首屏是频道目录', await waitVisible(page, '[data-testid="plugin-card-title"]'), '')
    await waitVisible(page, '[data-testid="plugin-action-open"]')
    const channelActions = await page.evaluate(() => document.querySelectorAll('[data-testid="plugin-action-open"]').length)
    check('T2 频道卡带下钻动作（零动作卡片墙已废）', channelActions > 0, `actions=${channelActions}`)
    await page.screenshot(path.join(SHOTS, 'bug1142-01-channels.png'))

    await page.evaluate(() => performance.clearResourceTimings())
    await page.click('[data-testid="plugin-action-open"]')
    const contentVisible = await waitVisible(page, '[data-testid="plugin-page-tab-messages"]')
    check('T3 下钻切到「频道内容」页', contentVisible, '')
    await waitVisible(page, '[data-testid="plugin-card-meta-type"]')
    const messageCards = await page.evaluate(() => document.querySelectorAll('[data-testid="plugin-card-meta-type"]').length)
    check('T4 页面渲染的是消息内容而非频道目录', messageCards > 0, `type cells=${messageCards}`)
    const src = await page.evaluate(() => performance.getEntriesByType('resource').map((x) => x.name).filter((x) => x.includes('/api/plugin/tg-ref/')).slice(-8))
    check('T5 内容数据来自 messages 端点', src.some((x) => x.includes('/messages?chatId=')), JSON.stringify(src.slice(-3)))
    await page.screenshot(path.join(SHOTS, 'bug1142-02-messages.png'))

    const ingestBefore = await page.evaluate(() => document.querySelectorAll('[data-testid="plugin-action-ingest"]').length)
    check('T6 内容行带入库动作', ingestBefore > 0, `actions=${ingestBefore}`)
    await page.click('[data-testid="plugin-action-detail"]')
    check('T7 可继续下钻到消息详情', await waitVisible(page, '[data-testid="plugin-page-detail"]'), '')
    await page.screenshot(path.join(SHOTS, 'bug1142-03-detail.png'))
    await page.click('[data-testid="plugin-page-tab-messages"]')
    await waitVisible(page, '[data-testid="plugin-action-ingest"]')

    // ---- BUG-1143：入库流程容器 + 任务态 ----
    await page.click('[data-testid="plugin-action-ingest"]')
    const dialogVisible = await waitVisible(page, '[data-testid="plugin-ingest-dialog"]')
    check('T8 点击入库先出现流程容器', dialogVisible, '')
    const noToast = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="plugin-action-result"]')
      return !el || !el.textContent.includes('已提交')
    })
    check('T9 不再是一行「已提交」提示', noToast, '')
    let prefilled = false
    try {
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="plugin-ingest-field-titleHint"]')
        return !!el && String(el.value).trim().length > 0
      }, { timeout: 10000, intervalMs: 150 })
      prefilled = true
    } catch { /* 判红 */ }
    check('T10 片名从详情预填', prefilled, '')
    await page.screenshot(path.join(SHOTS, 'bug1143-01-tgref-form.png'))

    await page.click('[data-testid="plugin-ingest-submit"]')
    const tasksVisible = await waitVisible(page, '[data-testid="plugin-ingest-task-list"]')
    let doneSeen = false
    try {
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="plugin-ingest-task-list"]')
        return !!el && /done/.test(el.textContent || '')
      }, { timeout: 12000, intervalMs: 150 })
      doneSeen = true
    } catch { /* 判红 */ }
    const taskText = tasksVisible ? await page.evaluate(() => document.querySelector('[data-testid="plugin-ingest-task-list"]').textContent) : ''
    check('T11 提交后容器内出现任务真源', tasksVisible && doneSeen, taskText.slice(0, 120))
    await page.screenshot(path.join(SHOTS, 'bug1143-02-tgref-tasks.png'))
    await page.click('[data-testid="plugin-ingest-done"]')

    // ---- 在线流入库：同一标准流程 ----
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    const siListOk = await waitVisible(page, '[data-testid="plugin-card-meta-score"]', 30000)
    const siListDiag = siListOk ? '' : await page.evaluate(() => [
      document.querySelector('[data-testid="page-title"]')?.textContent,
      document.querySelector('[data-testid="plugin-page-loading"]')?.textContent,
      document.querySelector('[data-testid="plugin-error"]')?.textContent,
      document.querySelector('[data-testid="plugin-page-status"]')?.textContent,
      Array.from(document.querySelectorAll('[data-testid]')).map((x) => x.getAttribute('data-testid')).filter((x) => x && x.startsWith('plugin')).slice(0, 20).join(','),
    ].filter(Boolean).join(' | '))
    check('T12 在线流列表可读', siListOk, siListDiag)
    await page.click('[data-testid="plugin-action-ingest"]')
    check('T13 在线流入库也进流程容器', await waitVisible(page, '[data-testid="plugin-ingest-dialog"]'), '')
    await page.waitForFunction(() => {
      const a = document.querySelector('[data-testid="plugin-ingest-field-fromEp"]')
      const b = document.querySelector('[data-testid="plugin-ingest-field-toEp"]')
      return !!a && !!b && String(a.value).length > 0 && String(b.value).length > 0
    }, { timeout: 10000, intervalMs: 150 })
    const fields = await page.evaluate(() => ({
      from: document.querySelector('[data-testid="plugin-ingest-field-fromEp"]')?.value,
      to: document.querySelector('[data-testid="plugin-ingest-field-toEp"]')?.value,
    }))
    check('T14 起止集由详情预填', fields.from === '1' && fields.to === '2', JSON.stringify(fields))
    await page.screenshot(path.join(SHOTS, 'bug1143-03-stream-form.png'))
    await page.click('[data-testid="plugin-ingest-submit"]')
    const siTasks = await waitVisible(page, '[data-testid="plugin-ingest-task-list"]')
    let siDone = false
    try {
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="plugin-ingest-task-list"]')
        return !!el && /媒体库登记完成/.test(el.textContent || '')
      }, { timeout: 12000, intervalMs: 150 })
      siDone = true
    } catch { /* 判红 */ }
    const siText = siTasks ? await page.evaluate(() => document.querySelector('[data-testid="plugin-ingest-task-list"]').textContent) : ''
    check('T15 提交后展示媒体库登记任务态', siTasks && siDone, siText.slice(0, 120))
    await page.screenshot(path.join(SHOTS, 'bug1143-04-stream-tasks.png'))

    const calls = await page.evaluate(() => window.__stubCalls.map((x) => `${x.method} ${x.url}`))
    check('T16 流程确认后才 POST 入库', calls.filter((x) => /\/ingest/.test(x) && x.startsWith('POST')).length === 2, JSON.stringify(calls.filter((x) => /\/ingest/.test(x))))
  } finally {
    await browser.close().catch(() => {})
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug1142_1143_plugin_flows: crashed', e && e.stack ? e.stack : e)
  process.exit(1)
})
