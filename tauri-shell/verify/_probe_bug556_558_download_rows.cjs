#!/usr/bin/env node
'use strict'
/**
 * 2026-10-29 三点验收（真实运行栈，CDP）：
 *   BUG-556 下载行动作按钮样式统一 —— 引擎行不再带 SVG 前缀，与 TG 入库行同形
 *           （同高 32、同字号 12、均纯文字）。
 *   BUG-557 剧集详情「返回」进标题行 —— `series-back` 与 `series-title` 同一行
 *           （offsetTop 差 ≤ 4px）、返回在标题左侧。
 *   BUG-558 下载页 TG 入库行有真实频道/消息外链 —— `ingest-group-origin-ext`
 *           存在且 href 形如 https://t.me/c/<chatId>/<msgId>。
 *
 * 用法: node _probe_bug556_558_download_rows.cjs
 * Exit: 0 = 全 PASS；1 = 有 FAIL
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-556-558')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
const assert = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail == null ? '' : '  — ' + detail}`)
}

async function gotoApp(page) {
  for (let i = 0; i < 3; i++) {
    try {
      await page.goto(APP_URL, { waitForRoot: true, settleMs: 1800 })
      return
    } catch (e) {
      if (i === 2) throw e
      await delay(2000)
    }
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await gotoApp(page)

    // ---------------- BUG-556 / BUG-558：下载页 ----------------
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="download-item"],[data-testid="ingest-group-row"]').length > 0,
      { timeout: 25000 },
    ).catch(() => {})
    await delay(1500)
    await page.screenshot(path.join(OUT_DIR, 'download.png'))

    const dl = await page.evaluate(() => {
      const box = (el) => {
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }
      }
      const btn = (b) => {
        const cs = getComputedStyle(b)
        return {
          text: (b.textContent || '').trim(),
          svg: !!b.querySelector('svg'),
          h: Math.round(b.getBoundingClientRect().height),
          w: Math.round(b.getBoundingClientRect().width),
          fs: cs.fontSize,
        }
      }
      const engine = [...document.querySelectorAll('[data-testid="download-item"]')].map((el) => ({
        status: el.getAttribute('data-status'),
        // 动作区 = 最后一个 flex 容器里的按钮（排除行选择 checkbox）
        actions: [...el.querySelectorAll('button')]
          .filter((b) => b.getAttribute('role') !== 'checkbox' && !b.hasAttribute('aria-label'))
          .map(btn),
      }))
      const ingest = [...document.querySelectorAll('[data-testid="ingest-group-row"]')].map((el) => {
        const ext = el.querySelector('[data-testid="ingest-group-origin-ext"]')
        const origin = el.querySelector('[data-testid="ingest-group-origin"]')
        const actBox = el.querySelector('[data-testid="ingest-group-actions"]')
        return {
          status: el.getAttribute('data-status'),
          extHref: ext ? ext.getAttribute('href') : null,
          extBox: ext ? box(ext) : null,
          originText: origin ? origin.textContent.trim() : null,
          actions: actBox ? [...actBox.querySelectorAll('button')].map(btn) : [],
        }
      })
      return { engine, ingest }
    })

    // BUG-556：引擎行动作按钮全部无 svg（与入库行同形）
    const engineBtns = dl.engine.flatMap((r) => r.actions)
    assert(
      'BUG-556 引擎行动作按钮无图标前缀（纯文字，与入库行同形）',
      engineBtns.length > 0 && engineBtns.every((b) => !b.svg),
      engineBtns.map((b) => `${b.text}${b.svg ? '(svg)' : ''}`).join(', '),
    )
    // 同高（32）
    const allBtns = [...engineBtns, ...dl.ingest.flatMap((r) => r.actions)]
    assert(
      'BUG-556 两类行动作按钮同高（32px）',
      allBtns.length > 0 && allBtns.every((b) => b.h === 32),
      `heights=${[...new Set(allBtns.map((b) => b.h))].join('/')}`,
    )
    // 同字号
    assert(
      'BUG-556 两类行动作按钮同字号',
      allBtns.length > 0 && new Set(allBtns.map((b) => b.fs)).size === 1,
      `fontSizes=${[...new Set(allBtns.map((b) => b.fs))].join('/')}`,
    )

    // BUG-558：入库行外链存在且形状正确
    const withExt = dl.ingest.filter((r) => r.extHref)
    assert(
      'BUG-558 TG 入库行有 t.me 外链（ingest-group-origin-ext）',
      withExt.length > 0,
      `rows=${dl.ingest.length}, withExt=${withExt.length}`,
    )
    assert(
      'BUG-558 外链 href 形如 https://t.me/c/<chatId>/<msgId>',
      withExt.length > 0 && withExt.every((r) => /^https:\/\/t\.me\/c\/-?\d+\/\d+$/.test(r.extHref)),
      withExt.map((r) => r.extHref).slice(0, 3).join(' , '),
    )

    // ---------------- BUG-557：剧集详情返回进标题行 ----------------
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]').click())
    await delay(600)
    await page.evaluate(() => document.querySelector('[data-testid="nav-child-lib-series"]').click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    ).catch(() => {})
    await delay(1200)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="series-card"]')
      if (c) c.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-back"]'), { timeout: 20000 }).catch(() => {})
    await delay(1200)
    await page.screenshot(path.join(OUT_DIR, 'series-detail.png'))

    const geo = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="series-back"]')
      const t = document.querySelector('[data-testid="series-title"]')
      if (!b || !t) return null
      const rb = b.getBoundingClientRect()
      const rt = t.getBoundingClientRect()
      return {
        back: { top: Math.round(rb.top), left: Math.round(rb.left), right: Math.round(rb.right), h: Math.round(rb.height) },
        title: { top: Math.round(rt.top), left: Math.round(rt.left) },
        sameRow: Math.abs(rb.top + rb.height / 2 - (rt.top + rt.height / 2)) <= 6,
        backLeftOfTitle: rb.right <= rt.left + 1,
      }
    })
    fs.writeFileSync(path.join(OUT_DIR, 'geo.json'), JSON.stringify(geo, null, 2))
    assert('BUG-557 series-back 与 series-title 存在', geo != null)
    if (geo) {
      assert('BUG-557 返回与标题同一行（垂直中心差 ≤ 6px）', geo.sameRow, `back.top=${geo.back.top} title.top=${geo.title.top}`)
      assert('BUG-557 返回在标题左侧', geo.backLeftOfTitle, `back.right=${geo.back.right} title.left=${geo.title.left}`)
    }

    const failed = results.filter((r) => !r.ok)
    console.log(`\nOUT_DIR = ${OUT_DIR}`)
    console.log(failed.length === 0 ? 'ALL PASS' : `${failed.length} FAIL`)
    process.exit(failed.length === 0 ? 0 : 1)
  } finally {
    await browser.close().catch(() => {})
  }
}

main().catch((e) => {
  console.error('PROBE FAILED:', e && e.stack ? e.stack : e)
  process.exit(1)
})
