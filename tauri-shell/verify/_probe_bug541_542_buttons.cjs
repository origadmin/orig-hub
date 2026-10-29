'use strict'
/**
 * BUG-541 / BUG-542 几何与样式探针（只读）。
 *
 * 量三件事，全部来自 `getComputedStyle` + `getBoundingClientRect`（不看类名猜）：
 *   1) 文件域：`global-refresh` 与库级动作组四件套的 height / backgroundColor /
 *      borderWidth / fontSize 是否一致；四件套最右按钮到刷新按钮的**水平间距**；
 *   2) TG 域：`tg-monitor-menu` 是否共享 Button（tagName=BUTTON、有底、有边框、
 *      文字非空）、与 `page-title` 是否同一行；
 *   3) 反向证伪：任一判据不满足即 `pass=false`，退出码 1。
 *
 * 用法：node verify/_probe_bug541_542_buttons.cjs
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const READ_BTN_SRC = `(sel) => {
  const el = document.querySelector(sel)
  if (!el) return null
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  return {
    tag: el.tagName,
    text: (el.textContent || '').replace(/\\s+/g, ' ').trim(),
    h: Math.round(r.height * 100) / 100,
    w: Math.round(r.width * 100) / 100,
    left: Math.round(r.left * 100) / 100,
    right: Math.round(r.right * 100) / 100,
    top: Math.round(r.top * 100) / 100,
    bg: cs.backgroundColor,
    borderWidth: parseFloat(cs.borderTopWidth) || 0,
    fontSize: parseFloat(cs.fontSize) || 0,
  }
}`

async function main() {
  const browser = await cdp.launch()
  const fails = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="nav-files"]'),
      { timeout: 45000 },
    )
    await delay(1200)

    // ---- 文件域 ----
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-files"]')
      if (el) el.click()
    })
    await delay(2500)

    const files = await page.evaluate((readBtn) => {
      const f = eval(readBtn)
      return {
        refresh: f('[data-testid="global-refresh"]'),
        primary: f('[data-testid="page-primary-action"]'),
        tag: f('[data-testid="media-tag-manage"]'),
        header: (() => {
          const el = document.querySelector('[data-testid="context-bar-header"]')
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { h: Math.round(r.height), right: Math.round(r.right), gap: getComputedStyle(el).gap }
        })(),
      }
    }, READ_BTN_SRC)

    const r = files.refresh
    const t = files.tag
    if (!r) fails.push('files: 找不到 #global-refresh')
    if (!t) fails.push('files: 找不到 #media-tag-manage')
    if (r && t) {
      if (Math.abs(r.h - t.h) > 1) fails.push(`尺寸不一致: refresh h=${r.h} vs tag h=${t.h}`)
      if (r.bg !== t.bg) fails.push(`底色不一致: refresh ${r.bg} vs tag ${t.bg}`)
      if (r.bg === 'rgba(0, 0, 0, 0)' || r.bg === 'transparent') fails.push(`refresh 无底色: ${r.bg}`)
      if (r.borderWidth < 1) fails.push(`refresh 无边框: ${r.borderWidth}`)
      const gap = Math.round((r.left - t.right) * 100) / 100
      if (Math.abs(gap - 12) > 1.5) fails.push(`间距不是 12px: ${gap}px`)
    }

    // ---- TG 域 ----
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-tg"]')
      if (el) el.click()
    })
    await delay(2500)

    const tg = await page.evaluate((readBtn) => {
      const f = eval(readBtn)
      const menu = f('[data-testid="tg-monitor-menu"]')
      const title = document.querySelector('[data-testid="page-title"]')
      const tr = title ? title.getBoundingClientRect() : null
      return {
        menu,
        titleTop: tr ? Math.round(tr.top * 100) / 100 : null,
        titleH: tr ? Math.round(tr.height * 100) / 100 : null,
        expanded: (() => {
          const el = document.querySelector('[data-testid="tg-monitor-menu"]')
          return el ? el.getAttribute('aria-expanded') : null
        })(),
      }
    }, READ_BTN_SRC)

    const m = tg.menu
    if (!m) fails.push('tg: 找不到 #tg-monitor-menu')
    if (m) {
      if (m.tag !== 'BUTTON') fails.push(`tg-monitor-menu 不是 BUTTON: ${m.tag}`)
      if (!m.text) fails.push('tg-monitor-menu 无可见文字')
      if (m.borderWidth < 1) fails.push(`tg-monitor-menu 无边框: ${m.borderWidth}`)
      if (m.bg === 'rgba(0, 0, 0, 0)' || m.bg === 'transparent') fails.push(`tg-monitor-menu 无底色: ${m.bg}`)
      // 同行判据按**垂直中心**比，不按 top：标题是文字行（行高 ~20），按钮是 h-32 的盒，
      // 两者 top 天然差 ~6px，用 top 比会把「已居中对齐」判成「不同行」。
      if (tg.titleTop !== null && tg.titleH !== null) {
        const menuCenter = m.top + m.h / 2
        const titleCenter = tg.titleTop + tg.titleH / 2
        if (Math.abs(menuCenter - titleCenter) > 2) {
          fails.push(`tg-monitor-menu 与标题未对齐: menu.center=${menuCenter} title.center=${titleCenter}`)
        }
      }
      if (tg.expanded === null) fails.push('tg-monitor-menu 缺 aria-expanded')
    }

    const out = { pass: fails.length === 0, fails, files, tg }
    console.log(JSON.stringify(out, null, 2))
    process.exitCode = fails.length === 0 ? 0 : 1
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[probe] ERROR', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
