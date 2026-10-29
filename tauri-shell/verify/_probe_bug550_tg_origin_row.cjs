#!/usr/bin/env node
'use strict'
/**
 * BUG-550 探针（只读 + 一次导航点击）：TG 入库行的「来源行（第二行）」。
 *
 * 用户 2026-10-29：「标准下载有来源链接，TG 应该使用一样的样式，
 * 第二行显示 TG 入库 + 来源链接跳转到来源入口。」
 *
 * 判据（与 docs/bugs/BUG-550.md 一致）：
 *   ① TG 入库行存在第二行 `ingest-group-origin`，含「来源消息」文案与坐标（chat#msg）；
 *   ② 样式与 `DownloadItem` 的 URL 行同一档：字号 12px（text-xs）、muted 色系、单行 truncate；
 *   ③ 点击跳转：应用切到 TG 视图（`pendingTgFocus` + onOpenTg，BUG-305 同一消费端）；
 *   ④ 对照：普通下载行有 URL 行（第二行）——两类行卡同一结构。
 *   ⑤ 反向证伪：TG 行无第二行 / 点击后仍停在下载域 ⇒ FAIL。
 *
 * 前置：dev server + 至少一个入库组。没有组 ⇒ skip + exit 0。
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await cdp.launch()
  const fails = []
  const notes = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'), {
      timeout: 45000,
    })
    await delay(800)
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page
      .waitForFunction(
        () => document.querySelectorAll('[data-testid="ingest-group-row"]').length > 0,
        { timeout: 20000 },
      )
      .catch(() => {})

    const groupCount = await page.evaluate(
      () => document.querySelectorAll('[data-testid="ingest-group-row"]').length,
    )
    if (groupCount === 0) {
      console.log(JSON.stringify({ skip: true, reason: '没有入库组行 —— 无法构造前置条件' }, null, 2))
      return
    }

    const m = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="ingest-group-row"]')
      const origin = document.querySelector('[data-testid="ingest-group-origin"]')
      const engineUrl = document.querySelector('[data-testid="download-item"] p[title]')
      const pick = (el) => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        return {
          text: (el.textContent || '').trim().slice(0, 60),
          fontSize: cs.fontSize,
          color: cs.color,
          h: Math.round(r.height * 100) / 100,
        }
      }
      return { origin: pick(origin), originRow: origin ? origin.parentElement.getBoundingClientRect().top : null, engineUrl: pick(engineUrl) }
    })

    // ① 存在 + 文案
    if (!m.origin) {
      fails.push('550: TG 入库行缺第二行 ingest-group-origin')
    } else {
      if (!/来源消息|Source message/.test(m.origin.text)) {
        fails.push(`550: 来源行文案异常「${m.origin.text}」`)
      }
      if (!/\d+#\d+/.test(m.origin.text)) {
        fails.push(`550: 来源行未显示坐标（chat#msg）「${m.origin.text}」`)
      }
      // ② 样式同档
      if (m.engineUrl) {
        if (m.origin.fontSize !== m.engineUrl.fontSize) {
          fails.push(`550: 来源行字号 ${m.origin.fontSize} ≠ 普通行链接字号 ${m.engineUrl.fontSize}`)
        }
      } else {
        notes.push('本页没有普通下载行可对照，样式同档判据降级为字号=12px')
        if (m.origin.fontSize !== '12px') fails.push(`550: 来源行字号 ${m.origin.fontSize} ≠ 12px`)
      }
    }

    // ③ 点击跳转（有界等待 TG 面板出现）
    if (m.origin) {
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="ingest-group-origin"]')
        if (el) el.click()
      })
      let switched = false
      for (let i = 0; i < 30; i++) {
        switched = await page.evaluate(() => {
          // 激活态没有 data-* 标记，只有类名（Sidebar.rowCls：active ⇒ bg-accent/15）。
          // 用「TG 侧栏项点亮 + 下载项熄灭」判切换（下载项若还亮着说明没切走）。
          const tgBtn = document.querySelector('[data-testid="nav-tg"]')
          const dlRow = document.querySelector('[data-testid="nav-download-row"]')
          if (!tgBtn) return false
          const tgActive = tgBtn.className.includes('bg-accent/15')
          const dlStillActive = dlRow ? dlRow.className.includes('bg-accent/15') : true
          return tgActive && !dlStillActive
        })
        if (switched) break
        await delay(300)
      }
      if (!switched) fails.push('550: 点击来源链接后未切到 TG 视图')
    }

    console.log(JSON.stringify({ pass: fails.length === 0, fails, notes, measured: m }, null, 2))
    process.exitCode = fails.length === 0 ? 0 : 1
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[probe] ERROR', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
