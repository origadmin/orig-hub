#!/usr/bin/env node
'use strict'

/**
 * BUG-574 验收：下载状态弹窗与剧集详情的状态一致性（事实优先于勾选）。
 *
 * 前提：存在一条 running 的 TG 入库批次（验收现场：任务 229 重试后 running，
 * 在传剧集 = SERIES_TITLE《别有用心的姐夫》964；也可用任意在传批次 + 其剧集）。
 * 判据（真实渲染，headless Edge + CDP）：
 *   A1 下载视图在传入库行可点开状态弹窗（`ingest-detail-sheet` 在场）；
 *   A2 在传条目行 `[data-inflight="1"]`：`data-selected="1"`（有效选中=事实）、
 *      状态词**不**是「不下载」、复选框 `aria-checked="true"`；
 *   A3 全选表头框 `aria-checked="true"`（列内全部被标记才允许）；
 *   A4 剧集详情（SERIES_TITLE）：缺字节在传分集的任务态徽标 `data-status="running"`
 *      （在传期间剧集详情必须与下载面板同拍，不再冻结在旧快照）。
 *
 * 反向证伪（验牙）：A2/A4 在旧实现下必然失败（旧代码在传时 data-selected="0"、
 * 状态词=「不下载」；剧集详情无轮询 ⇒ 徽标停留旧态），检测器能命中。
 *
 * 环境变量：APP_URL（默认 http://127.0.0.1:5180/）、ORIG_VERIFY_OUT、
 *           SERIES_TITLE（在传批次所属剧集标题，默认 别有用心的姐夫）。
 * Usage: node verify_bug574_state_consistency.cjs
 * Exit:  0 = 全通过；1 = 环境/白屏失败；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const SERIES_ID = process.env.SERIES_ID || '964' // 在传批次所属剧集（别有用心的姐夫）
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT ||
  path.join(__dirname, '..', '..', 'verify_shots', 'bug574')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const assert = (name, ok, detail) => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail == null ? '' : '  — ' + detail}`)
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    // vite 首次整页加载可 >30s（已知坑）：导航带重试
    for (let i = 0; i < 3; i++) {
      try {
        await page.goto(APP_URL, { waitForRoot: true, settleMs: 1800 })
        break
      } catch (e) {
        if (i === 2) throw e
        await delay(2000)
      }
    }

    // ---- 下载视图：在传入库行 → 状态弹窗 ----
    const navOk = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-download"]')
      if (!el) return false
      el.click()
      return true
    })
    if (!navOk) throw new Error('nav-download not found')
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          '[data-testid="ingest-group-row"][data-status="running"]',
        ).length > 0,
      { timeout: 20000 },
    )
    await page.evaluate(() => {
      document
        .querySelector('[data-testid="ingest-group-row"][data-status="running"]')
        .click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="ingest-detail-sheet"]'),
      { timeout: 10000 },
    )
    // 条目清单懒加载：等 manifest 渲染出条目行
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="ingest-sheet-entry"]').length > 0,
      { timeout: 15000 },
    )
    await delay(600)

    const sheet = await page.evaluate(() => {
      const flying = document.querySelector(
        '[data-testid="ingest-sheet-entry"][data-inflight="1"]',
      )
      if (!flying) return { hasInflight: false }
      const state = flying.querySelector('[data-testid="ingest-sheet-entry-state"]')
      const box = flying.querySelector('[data-testid="ingest-sheet-entry-checkbox"]')
      const all = document.querySelector('[data-testid="ingest-sheet-select-all-box"]')
      return {
        hasInflight: true,
        selected: flying.getAttribute('data-selected'),
        stateText: state ? state.textContent.trim() : null,
        boxChecked: box ? box.getAttribute('aria-checked') : null,
        allChecked: all ? all.getAttribute('aria-checked') : null,
      }
    })
    assert('A1 状态弹窗打开且存在在传条目', sheet.hasInflight === true)
    if (sheet.hasInflight) {
      assert(
        'A2a 在传条目 data-selected=1（有效选中=事实，BUG-574）',
        sheet.selected === '1',
        `data-selected=${sheet.selected}`,
      )
      assert(
        'A2b 在传条目状态词不是「不下载」',
        sheet.stateText !== '不下载',
        `状态词=${sheet.stateText}`,
      )
      assert(
        'A2c 在传条目复选框勾选（aria-checked=true）',
        sheet.boxChecked === 'true',
        `aria-checked=${sheet.boxChecked}`,
      )
      assert(
        'A3 全选表头框勾选（列内全部被标记）',
        sheet.allChecked === 'true',
        `aria-checked=${sheet.allChecked}`,
      )
    }
    await page.screenshot(path.join(OUT_DIR, 'bug574_sheet_running_checked.png'))

    // ---- 关闭弹窗 → 剧集详情：在传分集任务态徽标 ----
    await page.pressKey('Escape')
    await delay(400)
    const navSeries = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-child-lib-series"]')
      if (!el) return false
      el.click()
      return true
    })
    if (!navSeries) throw new Error('nav-child-lib-series not found')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    // 在传批次所属剧集：按 data-series-id 定位（卡片标题是净化占位，不可靠）
    const opened = await page.evaluate((sid) => {
      const hit = document.querySelector(
        `[data-testid="series-card"][data-series-id="${sid}"]`,
      )
      if (!hit) return false
      hit.click()
      return true
    }, SERIES_ID)
    if (!opened) throw new Error(`series card not found: ${SERIES_ID}`)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-row-play"]').length > 0,
      { timeout: 20000 },
    )
    // 给 by-item 快照 + 轮询一拍留时间
    await delay(2500)
    const detail = await page.evaluate(() => {
      const pills = [...document.querySelectorAll('[data-testid="episode-nobytes"]')]
      return {
        total: pills.length,
        statuses: pills.map((p) => p.getAttribute('data-status')),
        hasRunning: pills.some((p) => p.getAttribute('data-status') === 'running'),
      }
    })
    assert(
      'A4 剧集详情在传分集任务态徽标 = running（与下载同拍）',
      detail.hasRunning === true,
      `缺字节分集徽标=${JSON.stringify(detail.statuses)}`,
    )
    await page.screenshot(path.join(OUT_DIR, 'bug574_series_detail_running.png'))

    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length === 0 ? 0 : 2)
  } finally {
    await browser.close().catch(() => {})
  }
}

main().catch((e) => {
  console.error('ENV FAIL:', e && e.message)
  process.exit(1)
})
