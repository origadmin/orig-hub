#!/usr/bin/env node
'use strict'

/**
 * BUG-1201 / M6-1 验收：新建下载弹窗长内容下底部动作必须可达。
 *
 * 判据（docs/design/specs/ui-regression-fixes-2026-11-30.md §3）：
 *   C1 面板是三段式：header shrink-0 / body 唯一滚动 / footer shrink-0。
 *   C2 `add-dialog-start` 底部在视口内且 elementFromPoint 命中按钮。
 *   C3 滚动 body 到底后 footer top 不变（footer 不参与滚动）。
 *
 * 前提：dev 栈 5180 可达。两档视口：1200×780（基准）与 1024×680（小窗回归）。
 *
 * Usage: APP_PORT(5180) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const OUT = path.resolve(
  process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-verify-m6-add-dialog'),
)
const VIEWPORTS = [
  { width: 1200, height: 780 },
  { width: 1024, height: 680 },
]
const TOL = 2

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass: !!pass, detail })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

async function main() {
  if (OUT.toLowerCase().includes('orig-hub')) {
    console.error('[verify] Refusing to write artifacts inside the repo. Set ORIG_VERIFY_OUT.')
    process.exit(2)
  }
  fs.mkdirSync(OUT, { recursive: true })

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'), {
      timeout: 20000,
    })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="context-new-download"]'),
      { timeout: 20000 },
    )

    for (const vp of VIEWPORTS) {
      await page.setViewport(vp)
      await page.evaluate(() => document.querySelector('[data-testid="context-new-download"]').click())
      await page.waitForFunction(
        () => !!document.querySelector('[data-testid="add-download-dialog"]'),
        { timeout: 10000 },
      )
      const name = `${vp.width}x${vp.height}`

      const m = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="add-download-dialog"]')
        const body = document.querySelector('[data-testid="add-download-dialog-body"]')
        const footer = document.querySelector('[data-testid="add-download-dialog-footer"]')
        const btn = document.querySelector('[data-testid="add-dialog-start"]')
        if (!panel || !body || !footer || !btn) {
          return { ok: false, why: 'missing panel/body/footer/start' }
        }
        const br = btn.getBoundingClientRect()
        const cs = getComputedStyle(body)
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2)
        const footerTopBefore = footer.getBoundingClientRect().top
        body.scrollTop = body.scrollHeight
        const footerTopAfter = footer.getBoundingClientRect().top
        return {
          ok: true,
          buttonBottom: br.bottom,
          viewportHeight: window.innerHeight,
          hit: !!hit && (hit === btn || btn.contains(hit)),
          overflowY: cs.overflowY,
          bodyScrollable: body.scrollHeight > body.clientHeight,
          footerTopBefore,
          footerTopAfter,
          panelHeight: panel.getBoundingClientRect().height,
        }
      })

      check(
        `${name} C1 三段式（body 唯一滚动 / footer 固定）`,
        m.ok === true && m.overflowY === 'auto' && Math.abs(m.footerTopBefore - m.footerTopAfter) <= TOL,
        JSON.stringify(m),
      )
      check(
        `${name} C2 开始下载按钮在视口内且可命中`,
        m.ok === true && m.buttonBottom <= m.viewportHeight - TOL && m.hit === true,
        `buttonBottom=${m.buttonBottom} viewport=${m.viewportHeight} hit=${m.hit}`,
      )
      check(
        `${name} C3 body 滚动到底后 footer 不位移`,
        m.ok === true && Math.abs(m.footerTopBefore - m.footerTopAfter) <= TOL,
        `before=${m.footerTopBefore} after=${m.footerTopAfter}`,
      )

      await page.screenshot(path.join(OUT, `m6-add-dialog-${name}.png`), { fullPage: false })
      await page.evaluate(() => document.querySelector('[data-testid="dialog-close"]')?.click())
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="add-download-dialog"]'),
        { timeout: 5000 },
      )
    }

    const failed = checks.filter((c) => !c.pass).length
    console.log(`\n[verify] ${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${checks.length} checks)`)
    return failed === 0 ? 0 : 2
  } finally {
    await browser.close()
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error('[verify] error', e)
    process.exit(2)
  })
