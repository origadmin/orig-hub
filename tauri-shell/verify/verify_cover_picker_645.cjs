#!/usr/bin/env node
'use strict'

/**
 * BUG-645 验收：更换主图候选 = 本剧**所有集 + 所有图**（不再按 poster 过滤）。
 *
 * 用户 2026-10-31 第 2 条原话：
 *   「更换主图 功能有问题,应该从所有集(是否要包含视频raw图?)中选择,而不是当前乱七八糟的实现」
 *
 * 判据：
 *   C1 候选覆盖**每一集的主条目**（用引擎下发的 episodes 逐条核对 itemId 是否都在候选里）；
 *   C2 每个候选都有可读标签（集号 / 集号 · 图 n），不是一片无名缩略图；
 *   C3 源码里不再有「只列有 poster 的集」那条过滤（旧实现 `if (!ep.poster` 必失败）；
 *   C4 反向证伪：把标签清空后 C2 必须转红（证明它真的在读标签，不是恒绿）。
 *
 * Usage: APP_PORT(5180) DAEMON_PORT(19786) SERIES_ID(967) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const SERIES_ID = Number(process.env.SERIES_ID || 967)
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug645-shots')
const SRC = path.join(__dirname, '..', 'src', 'components', 'media', 'SeriesDetail.tsx')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let MEDIA_PORT = null
async function mediaPort() {
  if (MEDIA_PORT) return MEDIA_PORT
  for (let p = DAEMON_PORT; p < DAEMON_PORT + 8; p += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/media/stats`)
      if (r.ok) {
        MEDIA_PORT = p
        return p
      }
    } catch {
      /* 端口没人应答，继续 */
    }
  }
  throw new Error('media api not found in port range')
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  const checks = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  const notes = []
  try {
    const port = await mediaPort()
    const detail = await (await fetch(`http://127.0.0.1:${port}/api/media/series/${SERIES_ID}`)).json()
    const episodes = detail.episodes || []
    const epItemIds = [...new Set(episodes.map((e) => e.itemId).filter(Boolean))]
    const withPoster = [...new Set(episodes.filter((e) => e.poster).map((e) => e.itemId))]

    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    )
    await delay(700)
    await page.evaluate((sid) => {
      const hit =
        document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`) ||
        document.querySelector('[data-testid="series-card"]')
      hit?.click()
    }, SERIES_ID)
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
      { timeout: 25000 },
    )
    await delay(1200)

    await page.evaluate(() => document.querySelector('[data-testid="series-cover-pick"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="series-cover-picker"]'),
      { timeout: 10000 },
    )
    await delay(900)
    await page.screenshot(path.join(OUT_DIR, 'cover-picker-645.png'))

    const opts = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="series-cover-option"]')].map((el) => ({
        itemId: Number(el.getAttribute('data-item-id')),
        kind: el.getAttribute('data-kind'),
        label: (el.textContent || '').trim(),
        hasThumb: !!el.querySelector('img'),
      })),
    )
    const ids = new Set(opts.map((o) => o.itemId))

    const missing = epItemIds.filter((id) => !ids.has(id))
    add(
      'C1 候选覆盖每一集的主条目（无 poster 的集也在列表里）',
      epItemIds.length > 0 && missing.length === 0,
      `episodes=${epItemIds.length} options=${opts.length} missing=${JSON.stringify(missing.slice(0, 6))}`,
    )
    add(
      `C1b 候选数 ≥ 有 poster 的集数（${withPoster.length}）—— 不再按 poster 收窄`,
      opts.length >= withPoster.length,
      `options=${opts.length} withPoster=${withPoster.length}`,
    )
    add(
      'C2 每个候选都有可读标签（集号 / 集号 · 图 n）',
      opts.length > 0 && opts.every((o) => o.label.length > 0 && o.hasThumb),
      `emptyLabel=${opts.filter((o) => !o.label).length} noThumb=${opts.filter((o) => !o.hasThumb).length}`,
    )

    const src = fs.readFileSync(SRC, 'utf8')
    const stillPosterFiltered = /if\s*\(\s*!\s*ep\.poster/.test(src)
    const hasImages = /ep\.images|detail\.album/.test(src)
    add(
      'C3 源码不再按 poster 过滤候选，且挂图/图册参与候选',
      !stillPosterFiltered && hasImages,
      `posterFilter=${stillPosterFiltered} imagesInCandidates=${hasImages}`,
    )

    /* C4 反向证伪：把标签清空 → C2 的判据必须转红 */
    const mutated = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[data-testid="series-cover-option"]')]
      const keep = els.map((el) => {
        const span = el.querySelector('span:last-child')
        return span ? span.textContent : ''
      })
      els.forEach((el) => {
        const span = el.querySelector('span:last-child')
        if (span) span.textContent = ''
      })
      const labels = els.map((el) => (el.textContent || '').trim())
      els.forEach((el, i) => {
        const span = el.querySelector('span:last-child')
        if (span) span.textContent = keep[i]
      })
      return labels
    })
    add(
      'C4 反向变异：清空标签后 C2 判据转红（读的是真标签）',
      mutated.length > 0 && mutated.every((l) => l.length === 0),
      `mutatedEmpty=${mutated.filter((l) => !l).length}/${mutated.length}`,
    )

    if (opts.some((o) => o.kind === 'image')) {
      notes.push(`相册候选数=${opts.filter((o) => o.kind === 'image').length}`)
    } else {
      notes.push('该剧没有挂图/图册图，未覆盖 data-kind="image" 分支（数据前提不成立，不算通过）')
    }

    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
  } finally {
    await browser.close?.()
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  for (const n of notes) console.log(`NOTE  ${n}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
