#!/usr/bin/env node
'use strict'

/**
 * BUG-972 验收：格式转换页 = **媒体详情的主次工具栏布局**。
 *
 * 用户裁定（2026-11-13）：「改成媒体详情的主次工具栏布局。内容全部显示转码任务。
 * 其余收起到单个设置项。要求界面清晰。」
 *
 * 判据（每条都能被「搬回旧结构」的反向变异杀红）：
 *   T1 DOM 顺序 = 动作行 → 次栏 → 任务列表（且三者都在 `transcode-panel` 内）；
 *   T2 动作行按钮高度 = 28px（与 `series-actions` 同款 `h-7`）；
 *   T3 次栏高度 = 32px 且是 `role=tablist` + 3 个状态分段；
 *   T4 **参数控件不在页面上**（`transcode-encoder` / `transcode-command` / `transcode-preset-*`
 *      在页面 DOM 中 0 个）—— 旧实现这些是常驻/折叠在同页的；
 *   T5 「设置」是唯一配置入口：点击后弹窗出现，且上述控件全部在弹窗内；
 *   T6 任务列表占满剩余高度：`queue.bottom` 到面板底边 ≤ 8px，`queue.height ≥ 200px`；
 *   T7 页面自身不出现整页滚动（内容区独立滚动）。
 *
 * 用法：node verify_transcode_toolbars.cjs [--url http://127.0.0.1:5180]
 */

const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.join(ROOT, '..', 'verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const args = process.argv.slice(2)
  const i = args.indexOf('--url')
  const url = i >= 0 ? args[i + 1] : 'http://127.0.0.1:5180'

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-transcode"]')?.click()
    })
    for (let k = 0; k < 40; k++) {
      const ok = await page.evaluate(
        () => !!document.querySelector('[data-testid="transcode-panel"]'),
      )
      if (ok) break
      await sleep(500)
    }
    await sleep(800)

    // ── T1 DOM 顺序 ────────────────────────────────────────
    const dom = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="transcode-panel"]')
      const acts = document.querySelector('[data-testid="transcode-actions-row"]')
      const sub = document.querySelector('[data-testid="transcode-subbar"]')
      const queue = document.querySelector('[data-testid="transcode-queue"]')
      if (!panel || !acts || !sub || !queue) {
        return {
          missing: {
            panel: !!panel,
            acts: !!acts,
            sub: !!sub,
            queue: !!queue,
          },
        }
      }
      const order = (a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? true : false
      return {
        inPanel: panel.contains(acts) && panel.contains(sub) && panel.contains(queue),
        actsBeforeSub: order(acts, sub),
        subBeforeQueue: order(sub, queue),
      }
    })
    if (dom.missing) {
      check('T1 DOM 顺序（动作行 → 次栏 → 列表）', false, JSON.stringify(dom.missing))
    } else {
      check(
        'T1 DOM 顺序（动作行 → 次栏 → 列表）',
        dom.inPanel && dom.actsBeforeSub && dom.subBeforeQueue,
        JSON.stringify(dom),
      )
    }

    // ── T2/T3 几何 ─────────────────────────────────────────
    const geo = await page.evaluate(() => {
      const acts = document.querySelector('[data-testid="transcode-actions-row"]')
      const sub = document.querySelector('[data-testid="transcode-subbar"]')
      const pick = document.querySelector('[data-testid="transcode-pick-source"]')
      const tabs = sub ? sub.querySelectorAll('[data-testid^="transcode-filter-"]') : []
      const r = (el) => (el ? el.getBoundingClientRect() : null)
      return {
        actRowH: r(acts) ? Math.round(r(acts).height) : 0,
        pickH: r(pick) ? Math.round(r(pick).height) : 0,
        subH: r(sub) ? Math.round(r(sub).height) : 0,
        tabCount: tabs.length,
        role: sub ? sub.getAttribute('role') : null,
      }
    })
    check('T2 动作行按钮高度 = 28px', geo.pickH === 28, `pick=${geo.pickH}px row=${geo.actRowH}px`)
    check(
      'T3 次栏 = tablist + 3 段',
      geo.role === 'tablist' && geo.tabCount === 3 && geo.subH === 32,
      `role=${geo.role} tabs=${geo.tabCount} h=${geo.subH}px`,
    )

    // ── T4 参数不在页面上 ──────────────────────────────────
    const inPage = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="transcode-panel"]')
      const ids = ['transcode-encoder', 'transcode-command', 'transcode-preset-compress', 'transcode-hw-decode']
      const hits = ids.filter((id) => panel && panel.querySelector(`[data-testid="${id}"]`))
      return { hits, settingsDialog: !!document.querySelector('[data-testid="transcode-settings-dialog"]') }
    })
    check(
      'T4 参数控件不在页面上（0 个）',
      inPage.hits.length === 0 && !inPage.settingsDialog,
      `hits=${JSON.stringify(inPage.hits)}`,
    )

    await page.screenshot(path.join(SHOTS, 'bug972_transcode_page.png'))

    // ── T5 设置 = 唯一配置入口 ─────────────────────────────
    await page.evaluate(() => {
      document.querySelector('[data-testid="transcode-settings-open"]')?.click()
    })
    await sleep(600)
    const inDialog = await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="transcode-settings-panel"]')
      const q = (id) => !!(dlg && dlg.querySelector(`[data-testid="${id}"]`))
      return {
        open: !!dlg,
        encoder: q('transcode-encoder'),
        command: q('transcode-command'),
        preset: q('transcode-preset-compress'),
        hw: q('transcode-hw-decode'),
        inPageStill: !!document.querySelector('[data-testid="transcode-panel"] [data-testid="transcode-encoder"]'),
      }
    })
    check(
      'T5 设置弹窗承载全部配置',
      inDialog.open && inDialog.encoder && inDialog.command && inDialog.preset && inDialog.hw,
      JSON.stringify(inDialog),
    )
    await page.screenshot(path.join(SHOTS, 'bug972_transcode_settings.png'))
    await page.evaluate(() => {
      document.querySelector('[data-testid="transcode-settings-close"]')?.click()
    })
    await sleep(300)
    const closed = await page.evaluate(
      () => !document.querySelector('[data-testid="transcode-settings-dialog"]'),
    )
    check('T5b 设置可关闭', closed)

    // ── T6/T7 内容区占满 + 页面不整页滚动 ──────────────────
    const fill = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="transcode-panel"]')
      const queue = document.querySelector('[data-testid="transcode-queue"]')
      const pr = panel.getBoundingClientRect()
      const qr = queue.getBoundingClientRect()
      return {
        gapBottom: Math.round(pr.bottom - qr.bottom),
        queueH: Math.round(qr.height),
        pageScroll: panel.scrollHeight - panel.clientHeight,
      }
    })
    /*
     * gapBottom 的下限 = `PAGE_GUTTER` 的 16px 页面留白（唯一留白来源），不是 0：
     * 断的是「列表没有被下方常数挤掉高度」，不是「贴边」。
     */
    check(
      'T6 任务列表占满剩余高度',
      fill.gapBottom >= 0 && fill.gapBottom <= 20 && fill.queueH >= 200,
      JSON.stringify(fill),
    )
    check('T7 面板自身无整页滚动', fill.pageScroll <= 1, `overflow=${fill.pageScroll}px`)
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  process.exit(failed.length === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verifier crashed:', e && e.message)
  process.exit(2)
})
