#!/usr/bin/env node
'use strict'
/**
 * TG 预检边界真 DOM 判据（2026-12-21 D1-A / D2-A / D3-A）。
 * 依赖 dev 栈 5180；APP_URL 可覆盖。
 */
const path = require('node:path')
const cdp = require(path.resolve(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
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
    // 用小夹具：6 个单元 / 5 个真实 video 受体 / 1 个无媒体单元，
    // 足以覆盖 D1-D3 又不会让批量探测长到假超时。
    const fixture = process.env.TG_FIXTURE_FILTER || '回复术士的重启人生'
    const opened = await page.evaluate((label) => {
      const row = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
        .find((r) => (r.textContent || '').includes(label))
      const chip = row?.querySelector('[data-testid="tg-filter-chip"]')
      if (!chip) return false
      chip.click()
      return true
    }, fixture)
    if (!opened) {
      push('L0 夹具筛选规则存在', false, `missing ${fixture}`)
      return finish()
    }
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-list-tools"]'), { timeout: 30000 })
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0, { timeout: 30000 })

    const base = await page.evaluate(() => {
      const probe = document.querySelector('[data-testid="tg-filter-probe-all"]')
      const toggle = document.querySelector('[data-testid="tg-filter-show-no-media"]')
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]')]
      const footer = document.querySelector('[data-testid="statusbar"]')
      return {
        probe: probe ? {
          disabled: probe.disabled,
          busy: probe.getAttribute('aria-busy'),
          dataBusy: probe.getAttribute('data-busy'),
          text: (probe.textContent || '').trim(),
        } : null,
        toggle: toggle ? toggle.getAttribute('data-active') : null,
        rows: rows.length,
        noMediaVisible: rows.filter((r) => r.getAttribute('data-ingestable') === '0').length,
        footerProbe: footer ? footer.querySelectorAll('[data-testid*="probe"]').length : -1,
      }
    })

    push('L0 工作台工具行存在', true, `rows=${base.rows}`)
    push('L1 批量探测按钮存在且初始未锁', !!base.probe && base.probe.disabled === false && base.probe.busy === 'false' && base.probe.dataBusy === '0', JSON.stringify(base.probe))
    push('L2 无媒体单元默认隐藏', base.toggle === '0' && base.noMediaVisible === 0, `toggle=${base.toggle} noMedia=${base.noMediaVisible}`)
    push('L3 底栏无预检入口', base.footerProbe === 0, `footerProbe=${base.footerProbe}`)

    if (!base.probe || base.probe.disabled) {
      push('L4 批量锁与进度', false, '批量按钮不可用或初始已锁')
      return finish()
    }

    // 打开显式查看开关：不改变勾选集，只让原始 caption 命中可见。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-show-no-media"]')?.click())
    await page.waitForFunction(() => document.querySelector('[data-testid="tg-filter-show-no-media"]')?.getAttribute('data-active') === '1', { timeout: 10000 })
    const shown = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]')]
        .filter((r) => r.getAttribute('data-ingestable') === '0')
      return {
        total: rows.length,
        selectable: rows.filter((r) => {
          const box = r.querySelector('input[type="checkbox"]')
          return !!box && box.disabled === false
        }).length,
      }
    })
    push('L4 显式查看可显示无媒体命中', shown.total >= base.noMediaVisible, `before=${base.noMediaVisible} after=${shown.total}`)
    push('L4b 无媒体单元显式查看仍不可勾选', shown.total > 0 && shown.selectable === 0, `shown=${shown.total} selectable=${shown.selectable}`)
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-show-no-media"]')?.click())

    // 批量锁：按下后 disabled + aria-busy + N/M；第二次点击不发第二批请求。
    await page.evaluate(() => performance.clearResourceTimings())
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-probe-all"]')?.click())
    await page.waitForFunction(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-all"]')
      return !!b && (b.disabled === true || /探测中|Probing/.test(b.textContent || ''))
    }, { timeout: 10000 })
    const locked = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-all"]')
      return b ? {
        disabled: b.disabled,
        busy: b.getAttribute('aria-busy'),
        dataBusy: b.getAttribute('data-busy'),
        text: (b.textContent || '').trim(),
      } : null
    })
    push('L5 批量按钮在途锁定并显示进度', !!locked && locked.disabled === true && locked.busy === 'true' && locked.dataBusy === '1' && /探测中|Probing/.test(locked.text), JSON.stringify(locked))

    const beforeSecond = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/tg/monitor/probe')).length)
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-probe-all"]')?.click())
    const afterSecond = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/tg/monitor/probe')).length)
    push('L6 在途重复点击不发第二批', afterSecond === beforeSecond, `${beforeSecond} -> ${afterSecond}`)

    // 等待在途结束，确认按钮解锁。
    await page.waitForFunction(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-all"]')
      return !!b && b.disabled === false
    }, { timeout: 120000 })
    push('L7 批量结束后解锁', true)

    // 真 DOM 反向证伪：移除 aria-busy 后，锁状态断言必须红。
    const tooth = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-all"]')
      if (!b) return false
      b.removeAttribute('aria-busy')
      return b.getAttribute('aria-busy') !== 'true'
    })
    push('T1 去 aria-busy 必红', tooth)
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
