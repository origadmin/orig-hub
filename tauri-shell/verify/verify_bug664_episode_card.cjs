#!/usr/bin/env node
'use strict'

/**
 * BUG-664 验收：本集详情卡四项几何/层级（用户 2026-11-02 截图四框）。
 *
 * 判据来源 = 用户红框的**像素坐标**（625×641 截图，1px 线扫描），逐条转成断言：
 *
 *   C1 红框 1（x=3..617, y=5..42）「标题按 1 红框指定」
 *      ⇒ header.left ≈ frame.left（|Δ|≤2px，标题行从卡片内容左边界起）
 *      ⇒ header.bottom ≤ frame.top（标题行在视频框**之上**，不是挤在右侧列）
 *   C2 红框 2（x=5..227, y=53..290）「视频图按 2 居中」
 *      ⇒ |frame.centerY − row.centerY| ≤ 2px
 *   C3 数字 3（x=574..583, y=31..47，标题行右端）「编辑本集放 3 位置」
 *      ⇒ header 包含 episode-edit
 *      ⇒ |edit.right − header.right| ≤ 2px（右端对齐）
 *      ⇒ 动作条按钮 rows === 1（编辑本集搬走后不再撑成两行）
 *   C4 红框 4（x=14..181, y=555..584）「4 内容仅在展开中可以查看」
 *      ⇒ 折叠态 episode-source-jump-tg / episode-source-view-tg 计数 = 0
 *      ⇒ 展开后 > 0（正对照：证明这一集确实有 TG 坐标，不是「没数据所以没有」）
 *      ⇒ BUG-675：折叠态 `episode-source-alt-actions` 计数 = 0（切主/移除也不许常驻）
 *      ⇒ BUG-675：展开主源**不**连带展开备用源动作行
 *      ⇒ BUG-675：备用源自己的展开开关能放出整行动作（正对照，防「删按钮」式假绿）
 *
 * 反向证伪：把 `self-center` 改回 `self-start` ⇒ C2 必红（框贴列顶，中心差 ≥ 60px）；
 * 把 header 塞回右列 ⇒ C1 两条同时红。改这两处任一条重跑，若仍全绿说明断言恒绿。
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
  process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-verify-bug664'),
)
const VIEWPORT = { width: 1343, height: 827 }
const TOL = 2

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

async function clickTid(page, tid) {
  return page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
}
async function waitTid(page, tid, timeout = 12000) {
  await page.waitForFunction((t) => !!document.querySelector(`[data-testid="${t}"]`), {
    timeout,
    args: [tid],
  })
}
async function shot(page, name) {
  const f = path.join(OUT, name)
  await page.screenshot(f, { fullPage: true })
  let size = -1
  try {
    size = fs.statSync(f).size
  } catch (_e) {}
  console.log(`[verify] shot ${name} -> ${f} (${size} bytes)`)
  return f
}

async function main() {
  const resolved = OUT.toLowerCase()
  if (resolved.includes('orig-hub')) {
    console.error(`[verify] Refusing to write artifacts inside the repo (${OUT}). Set ORIG_VERIFY_OUT to a temp directory.`)
    process.exit(2)
  }
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    console.log('[verify] navigated to', APP_URL, 'viewport', JSON.stringify(VIEWPORT))

    // 进剧集详情并选中一集（右栏才有内容）
    await waitTid(page, 'nav-series', 15000)
    await clickTid(page, 'nav-series')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 15000 },
    )
    await delay(1000)
    await page.evaluate(() => {
      const card = document.querySelector('[data-testid="series-card"]')
      if (card) {
        card.scrollIntoView({ block: 'center' })
        card.click()
      }
    })
    await waitTid(page, 'episode-focus-title', 20000)
    await delay(1200)
    await page.evaluate(() => {
      const pick = document.querySelector('[data-testid="episode-pick"]')
      if (pick) pick.click()
    })
    await delay(1000)
    await shot(page, 'b664-card.png')

    /* ── C1 / C2 / C3：同一帧几何 ─────────────────────────────────────── */
    const geo = await page.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const header = q('[data-zone="header"]')
      const frame = q('[data-testid="episode-preview-frame"]')
      const row = q('[data-testid="episode-focus-top"]')
      const edit = q('[data-testid="episode-edit"]')
      const bar = q('[data-testid="episode-action-secondary"]')
      if (!header || !frame || !row || !edit || !bar) {
        return { ok: false, missing: { header: !!header, frame: !!frame, row: !!row, edit: !!edit, bar: !!bar } }
      }
      const h = header.getBoundingClientRect()
      const f = frame.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      const e = edit.getBoundingClientRect()
      const btns = Array.from(bar.querySelectorAll('button')).map((b) => {
        const x = b.getBoundingClientRect()
        return { id: b.getAttribute('data-testid'), top: Math.round(x.top), bottom: Math.round(x.bottom) }
      })
      return {
        ok: true,
        headerLeft: +h.left.toFixed(1),
        headerRight: +h.right.toFixed(1),
        headerBottom: +h.bottom.toFixed(1),
        frameLeft: +f.left.toFixed(1),
        frameTop: +f.top.toFixed(1),
        frameCenterY: +(f.top + f.height / 2).toFixed(1),
        rowCenterY: +(r.top + r.height / 2).toFixed(1),
        editRight: +e.right.toFixed(1),
        editInHeader: header.contains(edit),
        rows: new Set(btns.map((b) => b.top)).size,
        buttons: btns.map((b) => b.id),
      }
    })
    console.log('[bug664] GEO:', JSON.stringify(geo))
    if (!geo.ok) {
      check('C1..C3 结构齐备', false, JSON.stringify(geo.missing))
    } else {
      const dLeft = Math.abs(geo.headerLeft - geo.frameLeft)
      check('C1a 标题行左边界 = 卡片内容左边界', dLeft <= TOL, `header.left=${geo.headerLeft} frame.left=${geo.frameLeft} Δ=${dLeft.toFixed(1)}px`)
      check('C1b 标题行在视频框之上（非右侧列）', geo.headerBottom <= geo.frameTop + 0.5, `header.bottom=${geo.headerBottom} frame.top=${geo.frameTop}`)
      const dCenter = Math.abs(geo.frameCenterY - geo.rowCenterY)
      check('C2 视频图在左列垂直居中', dCenter <= TOL, `frame.centerY=${geo.frameCenterY} row.centerY=${geo.rowCenterY} Δ=${dCenter.toFixed(1)}px`)
      check('C3a 编辑本集在标题行内', geo.editInHeader === true, `editInHeader=${geo.editInHeader}`)
      const dRight = Math.abs(geo.editRight - geo.headerRight)
      check('C3b 编辑本集右端对齐标题行右边界', dRight <= TOL, `edit.right=${geo.editRight} header.right=${geo.headerRight} Δ=${dRight.toFixed(1)}px`)
      check('C3c 动作条一行', geo.rows === 1, `rows=${geo.rows} buttons=${JSON.stringify(geo.buttons)}`)
    }

    /* ── C4：来源区动作仅在展开态 ─────────────────────────────────────── */
    /* BUG-675（用户 2026-11-02）：「第三栏所有功能都在展开中，这是强制要求的」。
       BUG-664 的判据原来只数 `episode-source-jump-tg` / `episode-source-view-tg`，
       于是备用源行里**无条件下渲染**的「切为主版本 / 移除」两颗按钮（
       `episode-source-switch` / `episode-source-detach`）从来没被数进去 ⇒
       折叠态下四颗按钮全挂着，闸门照样全绿。判据必须数**整行动作**，不是数某几颗钮。 */
    const countJumps = () =>
      page.evaluate(() => ({
        primary: document.querySelectorAll(
          '[data-testid="episode-source-jump-tg"], [data-testid="episode-source-jump-tg-alt"], [data-testid="episode-source-view-tg"], [data-testid="episode-source-view-tg-alt"]',
        ).length,
        altActions: document.querySelectorAll('[data-testid="episode-source-alt-actions"]').length,
        altManage: document.querySelectorAll(
          '[data-testid="episode-source-switch"], [data-testid="episode-source-detach"]',
        ).length,
        altToggle: document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length,
        toggle: !!document.querySelector('[data-testid="episode-source-toggle"]'),
      }))
    const collapsed = await countJumps()
    console.log('[bug664] C4 collapsed:', JSON.stringify(collapsed))
    check('C4a 折叠态无跳转按钮', collapsed.primary === 0, `count=${collapsed.primary}`)
    // BUG-675：折叠态备用源**整行动作**也不许出现（不是只数跳转钮）
    check(
      'C4a2 折叠态无备用源动作行（切主/移除也不许出现）',
      collapsed.altActions === 0 && collapsed.altManage === 0,
      `altActions=${collapsed.altActions} altManage=${collapsed.altManage}`,
    )
    if (!collapsed.toggle) {
      check('C4b 展开后出现跳转按钮', false, 'episode-source-toggle 缺失（无法展开，判据不可测）')
    } else {
      await clickTid(page, 'episode-source-toggle')
      await delay(700)
      const expanded = await countJumps()
      console.log('[bug664] C4 expanded:', JSON.stringify(expanded))
      await shot(page, 'b664-source-expanded.png')
      check('C4b 展开后出现跳转按钮（正对照）', expanded.primary > 0, `count=${expanded.primary}`)
      // BUG-675：展开**主版本**不得连带展开备用源的动作行（各行的展开态互不串台）
      check(
        'C4b2 展开主源不连带展开备用源动作行',
        expanded.altActions === 0,
        `altActions=${expanded.altActions}`,
      )
      // 收起复原，避免污染后续探针的折叠态假设
      await clickTid(page, 'episode-source-toggle')
      await delay(400)
      const again = await countJumps()
      check('C4c 收起后跳转按钮消失', again.primary === 0, `count=${again.primary}`)
    }
    /* BUG-675 正对照：备用源**自己的**展开开关必须能把动作行放出来。
       没有这一条，「把四颗按钮全删了」也能让上面三条全绿 —— 那是另一种错。 */
    if (collapsed.altToggle > 0) {
      const opened = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="episode-source-alt-toggle"]')
        if (!el) return false
        el.click()
        return true
      })
      await delay(500)
      const altExpanded = await countJumps()
      console.log('[bug676] alt expanded:', JSON.stringify(altExpanded))
      await shot(page, 'b676-alt-source-expanded.png')
      check(
        'C4d 备用源展开后出现整行动作（正对照）',
        opened && altExpanded.altActions === 1 && altExpanded.altManage === 2,
        `altActions=${altExpanded.altActions} altManage=${altExpanded.altManage}`,
      )
      // 收起复原
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="episode-source-alt-toggle"]')
        if (el) el.click()
      })
      await delay(300)
    } else {
      console.log('[bug676] 本集无备用源（episode-source-alt-toggle 计数 0）⇒ C4d 不适用')
    }

    const benign = (u) => /favicon\.ico/.test(String(u || ''))
    const errs = page.pageErrors().slice(0, 10)
    const cerrs = page.consoleErrors().slice(0, 10).filter((e) => !benign(e))
    console.log('[verify] PAGE_ERRORS:', JSON.stringify(errs))
    console.log('[verify] CONSOLE_ERRORS(non-benign):', JSON.stringify(cerrs))
    check('no page errors', errs.length === 0, JSON.stringify(errs))
    check('no console errors (favicon excluded)', cerrs.length === 0, JSON.stringify(cerrs))

    fs.writeFileSync(
      path.join(OUT, 'result.json'),
      JSON.stringify({ app: APP_URL, viewport: VIEWPORT, geo, collapsed, checks, at: new Date().toISOString() }, null, 2),
    )
    const failed = checks.filter((c) => !c.pass)
    console.log('\n[verify] === SUMMARY ===')
    console.log(`[verify] total=${checks.length} passed=${checks.length - failed.length} failed=${failed.length}`)
    console.log('[verify] artifacts at', OUT)
    if (failed.length) {
      console.log('[verify] FAILED:', failed.map((c) => c.name).join(' | '))
      process.exitCode = 2
    } else {
      console.log('[verify] ALL CHECKS PASSED')
    }
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error('[verify] ERROR', e && e.message ? e.message : e)
  process.exit(1)
})
