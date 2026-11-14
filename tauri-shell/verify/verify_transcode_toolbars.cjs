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
      /* BUG-993：门禁盲区就在这里 —— 旧版只量容器 `subH === 32`，从不量行内控件。
         现在把 Tab + 行内动作逐个量高/底色/字号，对齐 `docs/standards/tabs.md` T4/T6/T8。 */
      const measure = () => {
        const els = sub
          ? [...sub.querySelectorAll('[role="tab"], [data-testid="transcode-refresh"], [data-testid="mutant-control"]')]
          : []
        return els.map((el) => {
          const cs = getComputedStyle(el)
          return {
            id: el.getAttribute('data-testid') || el.getAttribute('role'),
            h: Math.round(el.getBoundingClientRect().height),
            bg: cs.backgroundColor,
            fs: cs.fontSize,
          }
        })
      }
      return {
        actRowH: r(acts) ? Math.round(r(acts).height) : 0,
        pickH: r(pick) ? Math.round(r(pick).height) : 0,
        actPadT: acts ? getComputedStyle(acts).paddingTop : null,
        actPadB: acts ? getComputedStyle(acts).paddingBottom : null,
        subH: r(sub) ? Math.round(r(sub).height) : 0,
        tabCount: tabs.length,
        role: sub ? sub.getAttribute('role') : null,
        controls: measure(),
        subChildCount: sub ? sub.children.length : 0,
        badgeInSub: !!(sub && sub.querySelector('[data-testid="transcode-concurrency"]')),
        badgeInActs: !!(acts && acts.querySelector('[data-testid="transcode-concurrency"]')),
        badgeAnywhere: !!document.querySelector('[data-testid="transcode-concurrency"]'),
        /* BUG-1010：下划线是否**压住**分隔线（不是「紧挨着」）。三件事一起量：
           ① Tab 盒高必须 32（`-mb-px` 生效）；② Tab 底边与行底边严格相等；
           ③ 行底那一像素在 Tab 横向范围内命中的元素仍是 Tab（绿线盖住了灰线）。 */
        tab: (() => {
          const t = sub ? sub.querySelector('[role="tab"]') : null
          if (!t || !sub) return null
          const tb = t.getBoundingClientRect()
          const sb = sub.getBoundingClientRect()
          const cs = getComputedStyle(t)
          const hit = document.elementFromPoint(tb.left + tb.width / 2, sb.bottom - 0.5)
          return {
            h: Math.round(tb.height),
            bottom: tb.bottom,
            rowBottom: sb.bottom,
            bottomDelta: +(sb.bottom - tb.bottom).toFixed(2),
            lh: cs.lineHeight,
            fs: cs.fontSize,
            mb: cs.marginBottom,
            coversRowBottom: !!(hit && (hit === t || t.contains(hit))),
          }
        })(),
      }
    })

    /** T4/T6/T8 的合并判据：4 个控件、彼此同高、与行高同线（容器有 1px 下边框，
     *  实测 `h-full` 控件 = 31px 而容器 = 32px，公差 2px）、全透明、全 12px。
     *  不写死 `=== 32`：那会把「有边框」这一正常事实误判成缺陷（旧门禁恒绿的反面）。 */
    const ctlPass = (list, subH) =>
      list.length === 4 &&
      list.every(
        (c) =>
          c.h === list[0].h &&
          Math.abs(c.h - subH) <= 2 &&
          (c.bg === 'rgba(0, 0, 0, 0)' || c.bg === 'transparent') &&
          c.fs === '12px',
      )

    check('T2 动作行按钮高度 = 28px', geo.pickH === 28, `pick=${geo.pickH}px row=${geo.actRowH}px`)
    check(
      'T2b 动作行垂直内边距对称且行高 37px（与 series-actions-row 同款）',
      geo.actPadT === geo.actPadB && geo.actRowH === 37,
      `padT=${geo.actPadT} padB=${geo.actPadB} row=${geo.actRowH}px`,
    )
    check(
      'T3 次栏 = tablist + 3 段',
      geo.role === 'tablist' && geo.tabCount === 3 && geo.subH === 32,
      `role=${geo.role} tabs=${geo.tabCount} h=${geo.subH}px`,
    )
    check(
      'T8 Tab 行控件同高/无底色/12px（tabs.md T4+T6+T8）',
      ctlPass(geo.controls, geo.subH),
      `subH=${geo.subH} ${JSON.stringify(geo.controls)}`,
    )
    check(
      'T9 并发读数不进 Tab 行（检出后须归主工具栏，tabs.md T7+T8）',
      !geo.badgeInSub && (geo.badgeAnywhere ? geo.badgeInActs : true),
      `inSub=${geo.badgeInSub} inActs=${geo.badgeInActs} anywhere=${geo.badgeAnywhere}`,
    )
    check('T10 Tab 行元素数 = Tab 数 + 1（tabs.md T7）', geo.subChildCount === 4, `n=${geo.subChildCount}`)
    /*
     * T11（BUG-1010，零公差）：旧 T8 允许 `|h - subH| <= 2`，于是「Tab 31px + 下划线
     * 悬空 1px + 分隔线露出 1px 灰」这种错位永远是绿的。用户裁定「上下位置和参考
     * 不一样 px 级别错误。标准订制有问题！导致违反！重新规范。px 级别对齐。」
     * ⇒ 这里只认三条硬相等：Tab 盒 32、Tab 底 == 行底、行底那一像素命中 Tab。
     */
    check(
      'T11 Tab 下划线覆盖分隔线（零公差，tabs.md T4 重订）',
      !!geo.tab &&
        geo.tab.h === 32 &&
        geo.tab.bottomDelta === 0 &&
        geo.tab.coversRowBottom &&
        geo.tab.lh === '18px' &&
        geo.tab.fs === '12px',
      JSON.stringify(geo.tab),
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

    // ── TEETH：把违规控件装回 Tab 行，T8/T10 判据必须转红 ──────
    if (process.argv.includes('--teeth')) {
      const mutated = await page.evaluate(() => {
        const sub = document.querySelector('[data-testid="transcode-subbar"]')
        const m = document.createElement('button')
        m.setAttribute('data-testid', 'mutant-control')
        m.style.cssText = 'height:28px;background:#123456;font-size:11px'
        m.textContent = 'mutant'
        sub.appendChild(m)
        const els = [
          ...sub.querySelectorAll(
            '[role="tab"], [data-testid="transcode-refresh"], [data-testid="mutant-control"]',
          ),
        ]
        const rows = els.map((el) => {
          const cs = getComputedStyle(el)
          return {
            id: el.getAttribute('data-testid') || el.getAttribute('role'),
            h: Math.round(el.getBoundingClientRect().height),
            bg: cs.backgroundColor,
            fs: cs.fontSize,
          }
        })
        const n = sub.children.length
        m.remove()
        return { rows, n }
      })
      check(
        'TEETH 装回 28px 实心控件后 T8/T10 必红（禁恒绿）',
        !ctlPass(mutated.rows, geo.subH) && mutated.n === 5,
        JSON.stringify(mutated),
      )

      /* T11 的牙：把 `-mb-px` 去掉（回到旧 `h-full` 写法）⇒ Tab 31px、下划线悬空
         1px、行底那一像素被行自身命中 ⇒ 判据必须转红。 */
      const t11mut = await page.evaluate(() => {
        const sub = document.querySelector('[data-testid="transcode-subbar"]')
        const tab = sub ? sub.querySelector('[role="tab"]') : null
        if (!tab || !sub) return null
        const back = tab.style.marginBottom
        tab.style.marginBottom = '0px'
        const tb = tab.getBoundingClientRect()
        const sb = sub.getBoundingClientRect()
        const hit = document.elementFromPoint(tb.left + tb.width / 2, sb.bottom - 0.5)
        const out = {
          h: Math.round(tb.height),
          bottomDelta: +(sb.bottom - tb.bottom).toFixed(2),
          coversRowBottom: !!(hit && (hit === tab || tab.contains(hit))),
        }
        tab.style.marginBottom = back
        return out
      })
      check(
        'TEETH 去掉 -mb-px 后 T11 必红（下划线回退为悬空）',
        !!t11mut && !(t11mut.h === 32 && t11mut.bottomDelta === 0),
        JSON.stringify(t11mut),
      )
    }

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

    /*
     * ── T12 跨页 px 对账（BUG-1010）──────────────────────────────
     * 用户要求的是「和参考一样」。参考 = 媒体详情 `series-view-tabs`。
     * 两页若各写一遍 class 串就必然会漂（旧实现：行高 18 vs 16、内边距 4/4 vs 8/4）。
     * 这里把两页都量一遍，逐项**严格相等**（0 公差）—— 任何一侧改动都会被这条拦住。
     */
    const transcodePx = geo.tab
      ? { rowH: geo.subH, tabH: geo.tab.h, delta: geo.tab.bottomDelta, lh: geo.tab.lh }
      : null

    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(1600)
    await page.evaluate(() => {
      const card = document.querySelector('[data-testid="series-card-root"]')
      const btn =
        card &&
        [...card.querySelectorAll('button')].find(
          (b) => b.getAttribute('data-testid') !== 'series-card-select',
        )
      if (btn) btn.click()
    })
    let seriesPx = null
    for (let k = 0; k < 40; k++) {
      const got = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="series-view-tabs"]')
        const tab = row ? row.querySelector('[role="tab"]') : null
        if (!row || !tab) return null
        const rb = row.getBoundingClientRect()
        const tb = tab.getBoundingClientRect()
        const cs = getComputedStyle(tab)
        const hit = document.elementFromPoint(tb.left + tb.width / 2, rb.bottom - 0.5)
        return {
          rowH: Math.round(rb.height),
          tabH: Math.round(tb.height),
          delta: +(rb.bottom - tb.bottom).toFixed(2),
          lh: cs.lineHeight,
          coversRowBottom: !!(hit && (hit === tab || tab.contains(hit))),
        }
      })
      if (got) {
        seriesPx = got
        break
      }
      await sleep(400)
    }
    await page.screenshot(path.join(SHOTS, 'bug1010_series_tabrow.png'))
    check(
      'T12 跨页 px 对账：格式转换次栏 == 媒体详情 Tab 行（0 公差）',
      !!seriesPx &&
        !!transcodePx &&
        seriesPx.rowH === transcodePx.rowH &&
        seriesPx.tabH === transcodePx.tabH &&
        seriesPx.delta === transcodePx.delta &&
        seriesPx.lh === transcodePx.lh &&
        seriesPx.coversRowBottom,
      `transcode=${JSON.stringify(transcodePx)} series=${JSON.stringify(seriesPx)}`,
    )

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
