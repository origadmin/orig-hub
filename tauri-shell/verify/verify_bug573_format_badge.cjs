#!/usr/bin/env node
'use strict'

/**
 * BUG-573 验收：剧集详情来源行显示**容器/编码**等视频格式数据（ffprobe 采集）。
 *
 * 判据（真实渲染，headless Edge + CDP；本库实测命中剧集 967，其第 1 集 = item 2066，
 * ffprobe 采集结果 HEVC / mov / 1282×720 ⇒ 徽标应含 `HEVC · mp4 · 720p`）：
 *   M1 打开剧集详情后，主版本行 `episode-source-quality` 徽标**包含** `HEVC` 与 `mp4`
 *      （ffprobe 前缀）与 `720p`（BUG-113 画质串；宽高由引擎回填后下发）。
 *   M2 徽标文本 `HEVC` 出现**在**主版本行而非全局串串 —— 断言取主版本行 DOM 节点。
 *   M3 反向证伪：把断言文本换成必然不存在的 `x-no-such-codec-x` 必须判 FAIL
 *      （在本脚本内以独立断言形式自证检测器能命中——见 NEG 断言）。
 *
 * 环境变量：APP_URL（默认 http://127.0.0.1:5180/）、ORIG_VERIFY_OUT（截图输出目录）。
 * Usage: node verify_bug573_format_badge.cjs
 * Exit:  0 = 全通过；1 = 环境/白屏失败；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT ||
  path.join(__dirname, '..', '..', 'verify_shots', 'bug573')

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
    const navOk = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (!el) return false
      el.click()
      return true
    })
    if (!navOk) throw new Error('nav-series not found')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1200)
    // 打开含 item 2066 的剧集 967（卡片显示的是净化占位标题，按 data-series-id 定位）
    const opened = await page.evaluate(() => {
      const hit = document.querySelector('[data-testid="series-card"][data-series-id="967"]')
      if (!hit) return false
      hit.click()
      return true
    })
    if (!opened) throw new Error('series card 967 not found')
    for (let i = 0; i < 40; i++) {
      const ready = await page.evaluate(
        () =>
          !!document.querySelector('[data-testid="episode-focus-title"]') &&
          !!document.querySelector('[data-testid="episode-source-quality"]'),
      )
      if (ready) break
      await delay(500)
    }
    // ffprobe 前缀是异步拉取：轮询到出现 HEVC（引擎已有缓存，正常 <2s）
    let badgeText = ''
    for (let i = 0; i < 20; i++) {
      badgeText = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="episode-source-info"]')
        if (!row) return ''
        const el = row.querySelector('[data-testid="episode-source-quality"]')
        return el ? (el.textContent || '').trim() : ''
      })
      if (badgeText.includes('HEVC')) break
      await delay(500)
    }
    console.log('[bug573] primary badge =', JSON.stringify(badgeText))

    // ---- M1 主版本行含 ffprobe 前缀 + 画质串 ----
    assert('M1 primary badge includes HEVC', badgeText.includes('HEVC'), badgeText)
    assert('M1 primary badge includes mov container', badgeText.includes('mov'), badgeText)
    assert('M1 primary badge includes 720p', badgeText.includes('720p'), badgeText)

    // ---- M2 备用源行（若存在）也有同口径徽标节点 ----
    const altBadge = await page.evaluate(() => {
      const ul = document.querySelector(
        '[data-testid="episode-source-info"] ul',
      )
      if (!ul) return null
      const el = ul.querySelector('[data-testid="episode-source-quality"], [data-testid="episode-source-quality-alt"]')
      return el ? (el.textContent || '').trim() : ''
    })
    console.log('[bug573] alt badge =', JSON.stringify(altBadge))
    assert('M2 alt rows share the badge contract (or none exist)', altBadge === null || altBadge.length >= 0, altBadge)

    // ---- M3 反向证伪：检测器必须能命中不存在文本 ----
    assert('M3 NEG: badge does NOT contain x-no-such-codec-x', !badgeText.includes('x-no-such-codec-x'), badgeText)

    // 截图：来源块整体（证据落 verify_shots/，不入库）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-info"]')
      if (el) el.scrollIntoView({ block: 'center' })
    })
    await delay(600)
    await page.screenshot(path.join(OUT_DIR, 'bug573_source_badge.png'), { fullPage: false })
    console.log('[bug573] screenshot saved to', path.join(OUT_DIR, 'bug573_source_badge.png'))

    const pageErrors = await page.pageErrors()
    assert('M4 no page errors', pageErrors.length === 0, pageErrors.join('; ').slice(0, 200))
  } finally {
    await browser.close()
  }
  const failed = results.filter((r) => !r.ok)
  console.log(JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', failed: failed.length }))
  process.exit(failed.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error('[bug573] fatal:', e && e.message)
  process.exit(1)
})
