#!/usr/bin/env node
'use strict'

/**
 * BUG-575/576 验收（真实渲染，headless Edge + CDP）。
 *
 * BUG-576（返回按钮）：
 *   N1 剧集下钻态：`series-back` 渲染在页面标题行（ContextBar）**最左侧**——
 *      `back.right <= page-title.left + 2`、与 `page-title` 垂直中心对齐（±3px）、
 *      computed 样式有边框且背景非透明（标题按钮标准：sm + subtle，BUG-541/542）。
 *   N2 点击 `series-back` ⇒ 退出下钻回剧集墙（面包屑尾节消失、剧集卡在场）。
 * BUG-575（大小读数）：
 *   M1 条目表「大小」列宽 = 132px（132 = 16px 槽 + 余量，跨单位最宽 17 字符 ≈124px）。
 *   M2 在传条目大小为**共享单位**形态（`X / Y MB`，单个单位词）且不截断
 *      （scrollWidth <= clientWidth）。
 *   M3 探针：最宽跨单元串 `999.9 MB / 1.2 GB` 与同单元串 `999.9 / 999.9 MB` 以
 *      同款类名渲染进同宽列，均不截断（验牙：116px 旧列宽下 M3 必然失败）。
 *
 * 前提：存在一条 running 的视频入库批（验收现场 = 重试任务 235，0/10 视频批）。
 * Usage: node verify_bug575_576.cjs
 * Exit:  0 = 全通过；1 = 环境/白屏失败；2 = 断言失败
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT ||
  path.join(__dirname, '..', '..', 'verify_shots', 'bug575-576')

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
    for (let i = 0; i < 3; i++) {
      try {
        await page.goto(APP_URL, { waitForRoot: true, settleMs: 1800 })
        break
      } catch (e) {
        if (i === 2) throw e
        await delay(2000)
      }
    }

    // ---------- BUG-576：返回按钮 ----------
    await page.evaluate(() => document.querySelector('[data-testid="nav-child-lib-series"]').click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 25000 },
    )
    await page.evaluate(() =>
      document.querySelector('[data-testid="series-card"][data-series-id="964"]').click(),
    )
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-title"]'), {
      timeout: 20000,
    })
    await delay(1200)

    const back = await page.evaluate(() => {
      const g = (t) => document.querySelector(`[data-testid="${t}"]`)
      const back = g('series-back')
      const title = g('page-title')
      if (!back || !title) return { present: false }
      const rb = back.getBoundingClientRect()
      const rt = title.getBoundingClientRect()
      const cs = getComputedStyle(back)
      const bg = cs.backgroundColor
      return {
        present: true,
        leftmost: rb.right <= rt.left + 2,
        titleLeft: Math.round(rt.left),
        backRight: Math.round(rb.right),
        vAlign: Math.abs(rb.top + rb.height / 2 - (rt.top + rt.height / 2)) <= 3,
        bordered: parseFloat(cs.borderTopWidth) > 0,
        filled: bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent',
        text: back.textContent.trim(),
        inBar: !!back.closest('[data-testid="page-title"]') || rb.top < 120,
      }
    })
    assert('N1a 返回按钮在场（页面标题行）', back.present === true)
    if (back.present) {
      assert(
        'N1b 返回在标题最左侧（back.right <= title.left+2）',
        back.leftmost === true,
        `back.right=${back.backRight} title.left=${back.titleLeft}`,
      )
      assert('N1c 与标题垂直中心对齐（±3px）', back.vAlign === true)
      assert(
        'N1d 标题按钮标准：有边框 + 有底色（subtle）',
        back.bordered && back.filled,
        `border=${back.bordered} filled=${back.filled} text=${back.text}`,
      )
      assert('N1e 位于页面顶栏（y<120，不在内容卡内）', back.inBar === true)
    }
    await page.screenshot(path.join(OUT_DIR, 'bug576_back_in_titlebar.png'))

    await page.evaluate(() => document.querySelector('[data-testid="series-back"]').click())
    await delay(1500)
    const backOut = await page.evaluate(() => ({
      wall: document.querySelectorAll('[data-testid="series-card"]').length > 0,
      crumb: document.querySelector('[data-testid="series-back"]') === null,
    }))
    assert('N2 点击返回退出下钻回剧集墙（按钮随之消失）', backOut.wall && backOut.crumb)

    // ---------- BUG-575：大小读数 ----------
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="ingest-group-row"]').length > 0,
      { timeout: 20000 },
    )
    const picked = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="ingest-group-row"]')]
      for (const r of rows) {
        if (r.querySelector('[data-testid="ingest-group-bytes"]')) {
          r.click()
          return true
        }
      }
      return false
    })
    assert('M0 在传视频组行带共享单位字节读数', picked === true)
    if (picked) {
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="ingest-sheet-entry"]').length > 0,
        { timeout: 15000 },
      )
      await delay(600)
      const m = await page.evaluate(() => {
        const col = document
          .querySelector('[data-testid="ingest-sheet-col-size"]')
          .getBoundingClientRect()
        const cells = [...document.querySelectorAll('[data-testid="ingest-sheet-entry-size"]')]
          .map((el) => ({
            text: el.textContent.trim(),
            truncated: el.scrollWidth > el.clientWidth + 1,
          }))
          .filter((c) => c.text && c.text !== '—')
        // 探针：最宽形态以同款类名塞进同宽列（验牙）
        const probe = document.createElement('span')
        probe.className = 'truncate text-right font-mono'
        probe.style.cssText = 'position:absolute;visibility:hidden;width:132px;font-size:12px'
        probe.textContent = '999.9 MB / 1.2 GB'
        document.body.appendChild(probe)
        const crossFits = probe.scrollWidth <= probe.clientWidth + 1
        probe.textContent = '999.9 / 999.9 MB'
        const sameFits = probe.scrollWidth <= probe.clientWidth + 1
        probe.remove()
        return { colW: Math.round(col.width), cells, crossFits, sameFits }
      })
      assert('M1 大小列宽 = 132px', m.colW === 132, `w=${m.colW}`)
      const pairCell = m.cells.find((c) => c.text.includes('/'))
      assert(
        'M2 在传条目大小为共享单位形态且不截断',
        pairCell && !pairCell.truncated && /^\d+(\.\d+)? \/ \d+(\.\d+)? (B|KB|MB|GB|TB)$/.test(pairCell.text),
        pairCell ? JSON.stringify(pairCell) : 'no pair cell',
      )
      assert(
        'M3 探针：最宽形态在 132px 列内均不截断（116px 旧列必失败）',
        m.crossFits && m.sameFits,
        `cross=${m.crossFits} same=${m.sameFits}`,
      )
      await page.screenshot(path.join(OUT_DIR, 'bug575_size_shared_unit.png'))
    }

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
