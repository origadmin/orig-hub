'use strict'
/**
 * BUG-1341 诊断探针（非验收）：把「入库前预检五帧」在真实 DOM 里的样子抓出来。
 *
 * 目的：在写判据之前先取证 —— 用户报「生成内容图片无法查看」，到底是
 *   (a) 后端不产出（帧全 unknown）,
 *   (b) 产出了但 DOM 没渲染,
 *   (c) 渲染了但尺寸小到无法目检、且没有放大入口。
 * 只有 (b)/(c) 才是前端缺陷。本探针把三条分别量出来，输出 JSON + 截图。
 *
 * 用法：node tauri-shell/verify/_probe_bug1341_frames_dom.cjs
 * 前置：dev 5180 + daemon 19786 + orig-tg 19787。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1341-frames-dom')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const report = {}
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)

    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-tg"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    report.rows = await page.evaluate(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length,
    )

    // 第一级：选中一条「有命中」的筛选规则 → 右侧命中列表出现
    const picked = await page.evaluate(async () => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      const scored = rows.map((r) => {
        const c = r.querySelector('[data-testid="tg-filter-hits-count"]')
        const n = Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0
        return { r, n }
      })
      scored.sort((a, b) => b.n - a.n)
      for (const s of scored) {
        if (s.n <= 0) continue
        const btn = s.r.querySelector('button')
        if (btn) btn.click()
        await new Promise((r) => setTimeout(r, 1500))
        const hits = document.querySelectorAll(
          '[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]',
        ).length
        if (hits > 0) return { label: (s.r.innerText || '').slice(0, 60), count: s.n, hits }
      }
      return null
    })
    report.pickedFilter = picked
    if (!picked) throw new Error('没有任何规则能出命中单元，探针无从继续')
    report.hits = await page.evaluate(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]').length,
    )

    // 第二级：展开命中单元，找第一个出探测卡的（只有视频类单元才有探测卡）
    const found = await page.evaluate(async () => {
      const hits = [
        ...document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]'),
      ]
      for (let i = 0; i < hits.length; i += 1) {
        const body = hits[i].querySelector('button, [role="button"]') || hits[i]
        body.click()
        await new Promise((r) => setTimeout(r, 150))
        const probe = document.querySelector('[data-testid="tg-filter-probe-button"]')
        if (probe) return { index: i, text: (hits[i].innerText || '').slice(0, 140) }
        body.click()
        await new Promise((r) => setTimeout(r, 60))
      }
      return null
    })
    report.expandedRow = found
    if (!found) {
      report.debugPanelText = await page.evaluate(() => {
        const p = document.querySelector('[data-testid="tg-filter-panel"]')
        return p ? (p.innerText || '').slice(0, 800) : null
      })
      report.debugTestIds = await page.evaluate(() =>
        [...new Set([...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')))].slice(0, 80),
      )
      await page.screenshot(path.join(OUT, 'no-probe-card.png'))
      throw new Error(`没有命中单元能展开出探测卡（hits=${report.hits}），探针无从继续`)
    }

    // 点探测，等结果
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-button"]')
      if (b) b.click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-probe-result"]'),
      { timeout: 120000 },
    )
    await sleep(600)

    report.dom = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('[data-testid="tg-filter-probe-frame"]')]
      const stage = document.querySelector('[data-testid="tg-filter-probe-result"]')
      return {
        tileCount: tiles.length,
        tiles: tiles.map((el) => {
          const r = el.getBoundingClientRect()
          const img = el.querySelector('img')
          return {
            pct: el.getAttribute('data-pct'),
            status: el.getAttribute('data-status'),
            w: Math.round(r.width),
            h: Math.round(r.height),
            hasImg: !!img,
            imgSrcHead: img ? String(img.getAttribute('src')).slice(0, 32) : null,
            text: (el.innerText || '').trim(),
            title: el.getAttribute('title'),
            cursor: getComputedStyle(el).cursor,
          }
        }),
        resultText: (stage ? stage.innerText : '').slice(0, 400),
        hasLightbox: !!document.querySelector('[data-testid="lightbox"]'),
        resultHeight: stage ? Math.round(stage.getBoundingClientRect().height) : 0,
      }
    })

    // 点第一块瓦片，看有没有放大
    report.afterClick = await page.evaluate(async () => {
      const tile = document.querySelector('[data-testid="tg-filter-probe-frame"]')
      if (!tile) return { clicked: false }
      tile.click()
      await new Promise((r) => setTimeout(r, 500))
      const lb = document.querySelector('[data-testid="lightbox"]')
      const stage = document.querySelector('[data-testid="lightbox-stage"]')
      const img = stage ? stage.querySelector('img') : null
      const r = img ? img.getBoundingClientRect() : null
      return {
        clicked: true,
        lightboxOpened: !!lb,
        lightboxImgW: r ? Math.round(r.width) : null,
        lightboxImgH: r ? Math.round(r.height) : null,
      }
    })

    await page.screenshot(path.join(OUT, 'probe-frames.png'))
    report.consoleErrors = page.consoleErrors ? page.consoleErrors().slice(0, 10) : []
  } catch (e) {
    report.error = e.message
    throw e
  } finally {
    await browser.close()
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  }

  console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error('PROBE FAILED:', e.message)
  process.exit(1)
})
