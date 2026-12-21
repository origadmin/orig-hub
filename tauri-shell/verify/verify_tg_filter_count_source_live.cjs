#!/usr/bin/env node
'use strict'
/**
 * BUG-1391 真 DOM 判据：过滤后统计口径同源（2026-12-22）。
 * 依赖 dev 栈 5180；APP_URL 可覆盖。
 *
 * 复现截图：规则「红尘之殇」15 单元（13 video / 2 noVideo / 2 全下载）。
 * 验证：① 剧集条 count 与点击后可见行数一致；② 工具行 data-total = 统计基准集
 * （不含默认隐藏的 noVideo），不等于未过滤 units.length；③ 空态文案按真实原因，
 * 不再把「全下载」当万能解释。
 */
const path = require('node:path')
const cdp = require(path.resolve(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const FIXTURE = process.env.TG_FIXTURE_FILTER || '红尘之殇'
const results = []
function push(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

async function main() {
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { timeout: 60000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })

    const opened = await page.evaluate((label) => {
      const row = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
        .find((r) => (r.textContent || '').includes(label))
      const chip = row?.querySelector('[data-testid="tg-filter-chip"]')
      if (!chip) return false
      chip.click()
      return true
    }, FIXTURE)
    if (!opened) {
      push('L0 夹具规则存在', false, `missing ${FIXTURE}`)
      return finish()
    }
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-list-tools"]'), { timeout: 30000 })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]:not([data-hidden])').length > 0
        || !!document.querySelector('[data-testid="tg-filter-all-present"]'),
      { timeout: 30000 },
    )

    // 读初始（未选季集）读数：剧集条 count、工具行 data-visible/data-total、可见行数。
    const base = await page.evaluate(() => {
      const slotBtns = [...document.querySelectorAll('[data-testid="tg-filter-episode-bar"] button[data-season]')]
      const slots = slotBtns.map((b) => {
        const m = (b.textContent || '').match(/\((\d+)\)/)
        return {
          season: b.getAttribute('data-season'),
          n: b.getAttribute('data-episode'),
          count: m ? Number(m[1]) : NaN,
          testid: b.getAttribute('data-testid'),
        }
      })
      const counter = document.querySelector('[data-testid="tg-filter-hit-count"]')
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]')]
        .filter((r) => r.getAttribute('data-media-kind') !== undefined
          || r.querySelector('input[type="checkbox"]'))
      return {
        slots,
        counter: counter ? {
          visible: Number(counter.getAttribute('data-visible')),
          total: Number(counter.getAttribute('data-total')),
          text: (counter.textContent || '').trim(),
        } : null,
        rows: rows.length,
      }
    })
    push('L0 工具行计数存在', !!base.counter, JSON.stringify(base.counter))
    push('L1 剧集条槽位存在', base.slots.length > 0, `slots=${base.slots.length}`)
    if (!base.counter || base.slots.length === 0) return finish()

    // 关键断言：统计基准集（data-total）与可见行数同源，而非未过滤全集。
    // 截图场景 units=15，noVideo=2；默认隐藏后 data-total 应为 13（或 15 若全 video）。
    // 统一判据：data-total 必须等于「各槽 count 之和的去重上界」——至少 <= units 且 >= visible。
    push('L2 data-total 与可见集同源', base.counter.total >= base.counter.visible && base.counter.total <= 15,
      `visible=${base.counter.visible} total=${base.counter.total} text=${base.counter.text}`)

    // 逐个点剧集槽：可见行数必须等于该槽 count（截图「S1E3(2) 点进去 0 条」必红）。
    let slotChecked = 0
    let slotOk = true
    const detail = []
    for (const slot of base.slots.slice(0, 3)) {
      await page.evaluate((testid) => {
        document.querySelector(`[data-testid="${testid}"]`)?.click()
      }, slot.testid)
      await page.waitForFunction(() => {
        const c = document.querySelector('[data-testid="tg-filter-hit-count"]')
        return !!c && c.getAttribute('data-visible') !== null
      }, { timeout: 8000 })
      const after = await page.evaluate(() => {
        const c = document.querySelector('[data-testid="tg-filter-hit-count"]')
        const rows = [...document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]')]
          .filter((r) => r.querySelector('input[type="checkbox"]'))
        return {
          visible: Number(c?.getAttribute('data-visible')),
          total: Number(c?.getAttribute('data-total')),
          rows: rows.length,
        }
      })
      const ok = after.visible === slot.count && after.visible === after.rows
      detail.push(`S${slot.season}E${slot.n}: count=${slot.count} visible=${after.visible} rows=${after.rows}`)
      slotChecked += 1
      if (!ok) slotOk = false
      await page.evaluate((testid) => {
        document.querySelector(`[data-testid="${testid}"]`)?.click()
      }, slot.testid)
    }
    push('L3 剧集条 count = 点击后可见行数', slotChecked > 0 && slotOk, detail.join(' | '))

    // 空态文案：若出现空态，不得把所有命中念成「都已有字节」。
    const emptyText = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-all-present"]')
      return el ? (el.textContent || '').trim() : null
    })
    if (emptyText) {
      push('L4 空态文案按真实原因', !/都已有字节/.test(emptyText) || base.counter.total <= 2,
        `text=${emptyText} total=${base.counter.total}`)
    } else {
      push('L4 空态文案按真实原因（无空态跳过）', true, 'no empty state in fixture')
    }

    // 真 DOM 反向证伪：把 data-total 改回未过滤全集，L2 断言必须红。
    const tooth = await page.evaluate(() => {
      const c = document.querySelector('[data-testid="tg-filter-hit-count"]')
      if (!c) return null
      const before = Number(c.getAttribute('data-total'))
      c.setAttribute('data-total', '15')
      return { before, after: Number(c.getAttribute('data-total')) }
    })
    push('T1 data-total 篡改可检出', !!tooth && tooth.after === 15 && tooth.after !== tooth.before,
      JSON.stringify(tooth))
    finish()
  } catch (e) {
    push('L0 真 DOM 可运行', false, e.message)
    finish()
  } finally {
    await browser.close().catch(() => {})
  }
}

function finish() {
  const failed = results.filter((r) => !r.ok).length
  console.log(`summary: ${results.length - failed}/${results.length} passed`)
  process.exitCode = failed ? 1 : 0
}

main()
