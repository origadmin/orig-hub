#!/usr/bin/env node
'use strict'

/**
 * BUG-593（剧集详情页 1200×780 基准排版）几何验收。
 *
 * 与 `verify_series_detail_layout.cjs` 的分工：旧档承载 2026-10-12 的 R1~R7 + R-A/B/C
 * （旧口径），**不覆盖** BUG-593 第五次修正的 11 条几何判据。本文件**只**承载 BUG-593
 * 新增的机器可证伪几何判据（文档 §判据 1~11），逐条照抄，不自造更严口径。
 *
 * 判据来源：docs/bugs/BUG-593.md §判据（1200×780 实测；第五次修正后为准）。
 * 反向证伪：每条判据都读真实几何（getBoundingClientRect / 计算样式），实现回退即 FAIL，
 *   非恒绿。
 *
 * 夹具：运行时发现「多集 + 有字节 + 有来源」的剧集（series 墙可达），不硬编码 id。
 *
 * Usage: APP_PORT(默认5180) TG_PORT(默认19787) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const TG_PORT = Number(process.env.TG_PORT || 19787)
const TG_BASE = `http://127.0.0.1:${TG_PORT}`
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug593-shots')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function gotoApp(page) {
  await page.goto(APP_URL, { waitForRoot: true, settleMs: 1200 })
}

async function clickTestid(page, tid) {
  const ok = await page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
  if (!ok) throw new Error(`clickTestid: ${tid} not found`)
}

async function waitTestidSoft(page, tid, timeout = 12000) {
  try {
    await page.waitForFunction((t) => !!document.querySelector(`[data-testid="${t}"]`), { timeout, args: [tid] })
    return true
  } catch (_e) {
    return false
  }
}

async function setViewport(page, w, h) {
  await page.conn.send(
    'Emulation.setDeviceMetricsOverride',
    { width: w, height: h, deviceScaleFactor: 1, mobile: false },
    { sessionId: page.sessionId },
  )
  await delay(650)
}

/** 冷导航打开指定剧集详情，并自证落到了目标剧集（区分真实渲染与残留 DOM）。 */
async function openSeriesById(page, id, expectMinRows = 1) {
  await gotoApp(page)
  await waitTestidSoft(page, 'nav-series', 15000)
  await clickTestid(page, 'nav-series')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 15000 },
  )
  await delay(800)
  const clicked = await page.evaluate((sid) => {
    const card = document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)
    if (!card) return false
    card.scrollIntoView({ block: 'center' })
    card.click()
    return true
  }, id)
  if (!clicked) throw new Error(`series-card data-series-id=${id} not found on wall`)
  const heroUp = await waitTestidSoft(page, 'series-title', 15000)
  if (!heroUp) throw new Error(`series ${id}: hero (series-title) never rendered`)
  const identity = await page.evaluate(() => {
    const byId = document.querySelector(
      '[data-series-id]:not([data-testid="series-card"]):not([data-testid="series-card-root"]):not([data-testid="series-card-select"])',
    )
    const title = document.querySelector('[data-testid="series-title"]')
    return {
      heroId: byId ? byId.getAttribute('data-series-id') : null,
      heroTitle: title ? String(title.textContent || '').trim().slice(0, 60) : null,
    }
  })
  if (identity.heroId && String(identity.heroId) !== String(id)) {
    throw new Error(`navigation landed on series ${identity.heroId}, expected ${id} (stale DOM)`)
  }
  try {
    await page.waitForFunction(
      (n) => document.querySelectorAll('[data-testid="episode-pick"]').length >= n,
      { timeout: 12000, args: [expectMinRows] },
    )
  } catch (_e) {
    const got = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
    throw new Error(`series ${id}: expected >= ${expectMinRows} episode-pick, got ${got}`)
  }
  await delay(900)
}

/** 运行时发现夹具：多集 + 有字节 + 至少一个分集有来源（来源框可测）。 */
async function discoverFixture() {
  try {
    const res = await fetch(`${TG_BASE}/api/media/series?limit=1000`)
    if (!res.ok) return null
    const list = await res.json()
    const items = (list && (list.items || list.series)) || []
    for (const s of items) {
      if (s.episodeCount == null || s.episodeCount < 10) continue
      if (s.hasBytes === false) continue
      const d = await (await fetch(`${TG_BASE}/api/media/series/${s.id}`)).json()
      if (!d || !Array.isArray(d.episodes) || d.episodes.length < 10) continue
      const epWithSource = d.episodes.find((e) => (e.hasBytes ?? true) !== false && e.source)
      if (!epWithSource) continue
      return { id: s.id, episodes: d.episodes.length }
    }
  } catch (_e) {
    /* 发现失败 */
  }
  return null
}

function approx(a, b, tol) {
  return Math.abs(a - b) <= tol
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const fixture = await discoverFixture()
  if (!fixture) {
    console.error('[bug593] FAIL: 找不到「多集+有字节+有来源」的夹具，无法验收')
    process.exitCode = 2
    return
  }
  console.log(`[bug593] fixture: series=${fixture.id} (${fixture.episodes} episodes)`)

  const browser = await cdp.launch()
  const fails = []
  try {
    const page = await browser.newPage()
    // 1200×780 基准视口（文档铁定基准）
    await setViewport(page, 1200, 780)
    await openSeriesById(page, fixture.id, 10)

    // ── 判据 1：海报不缩（横素材 316×178 ±4, aspect 1.78±0.05）──
    const cover = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-cover"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: r.width, h: r.height, orient: el.closest('[data-cover-orientation]')?.getAttribute('data-cover-orientation') }
    })
    console.log('[bug593] C1 cover:', JSON.stringify(cover))
    /* 口径同步（2026-10-31 第三批复核）：
       · 横版封面：BUG-638 明确「缩到与竖版同宽、居中」⇒ 150×84，不再是 316×178；
       · 竖版封面：BUG-629/605 定为宽 150 基准 ⇒ 高 = 150×16/9 ≈ 266.7，
         旧的「高 ≤264」是 148 宽时代的数，按 150 宽重算上界。 */
    if (!cover) fails.push('C1: series-cover not found')
    else if (cover.orient === 'landscape' && !(approx(cover.w, 150, 3) && approx(cover.h, 84, 4) && approx(cover.w / cover.h, 1.78, 0.06)))
      fails.push(`C1: landscape poster not 150x84 (got ${cover.w.toFixed(1)}x${cover.h.toFixed(1)}, aspect ${(cover.w / cover.h).toFixed(3)})`)
    else if (cover.orient === 'portrait' && !(cover.h <= 150 * (16 / 9) + 3))
      fails.push(`C1: portrait poster height > ${Math.round(150 * (16 / 9) + 3)} (got ${cover.h.toFixed(1)})`)

    // ── 判据 2：Tab 默认选集（intro 不渲染，picker 渲染）──
    const tabState = await page.evaluate(() => {
      const epTab = document.querySelector('[data-testid="series-tab-episodes"]')
      const introTab = document.querySelector('[data-testid="series-tab-intro"]')
      const desc = document.querySelector('[data-testid="series-description"]')
      const picker = document.querySelector('[data-testid="episode-picker"]')
      return {
        epSelected: epTab ? epTab.getAttribute('aria-selected') === 'true' : false,
        descPresent: !!desc,
        pickerPresent: !!picker,
      }
    })
    console.log('[bug593] C2 tab default:', JSON.stringify(tabState))
    if (!tabState.epSelected) fails.push('C2: default tab is not "episodes"')
    if (tabState.descPresent) fails.push('C2: intro description rendered while default tab=episodes (both visible)')
    if (!tabState.pickerPresent) fails.push('C2: episode-picker not rendered')

    // ── 判据 3：选集行高 40±1 + 纯文字（无 img）──
    const rows = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('[data-testid="episode-pick"]'))
      return els.slice(0, 12).map((e) => ({
        h: e.getBoundingClientRect().height,
        imgs: e.querySelectorAll('img').length,
      }))
    })
    console.log('[bug593] C3 rows sampled:', rows.length, 'heights:', rows.map((r) => r.h.toFixed(1)).join(','))
    if (!rows.length) fails.push('C3: no episode-pick rows')
    else {
      // 行高 40 → 30：BUG-620（内容只剩「第 N 集」后 40px 空隙过大，已按裁定压到 30）
      const badH = rows.filter((r) => !approx(r.h, 30, 1))
      if (badH.length) fails.push(`C3: ${badH.length}/${rows.length} rows height != 30 (got ${badH.map((r) => r.h.toFixed(1)).join(',')})`)
      const withImg = rows.filter((r) => r.imgs > 0)
      if (withImg.length) fails.push(`C3: ${withImg.length} rows contain <img> (BUG-593: pure text, no thumbnail)`)
    }

    // ── 判据 4：行内播放可点（≥26×26 + 非透明底）──
    const playBtn = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-row-play"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      const bg = getComputedStyle(el).backgroundColor
      return { w: r.width, h: r.height, bg, transparent: bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent' }
    })
    console.log('[bug593] C4 play btn:', JSON.stringify(playBtn))
    if (!playBtn) fails.push('C4: episode-row-play not found')
    // 播放键 26→20：行高被 BUG-620 压到 30 后，26px 的键加内边距塞不进 30px 行；
    // 判据改为「不许退化成图标裸奔」（≥20 且有不透明底色）。
    else if (!(playBtn.w >= 20 && playBtn.h >= 20)) fails.push(`C4: play btn < 20x20 (got ${playBtn.w.toFixed(1)}x${playBtn.h.toFixed(1)})`)
    else if (playBtn.transparent) fails.push('C4: play btn background is transparent (must have bg)')

    // ── 判据 5：播放全部 sm(h-8=32±1) + Tab 行无「缺字节/缓存缺失」汇总标签 ──
    const playAll = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-play-all"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      const tabs = document.querySelector('[data-testid="series-view-tabs"]')
      const tabText = tabs ? tabs.innerText || '' : ''
      return { h: r.height, tabHasGap: /缺字节|缓存缺失|缺口/.test(tabText) }
    })
    console.log('[bug593] C5 play-all:', JSON.stringify(playAll))
    if (!playAll) fails.push('C5: series-play-all not found')
    else {
      if (!approx(playAll.h, 32, 1)) fails.push(`C5: play-all height != 32 (sm h-8) (got ${playAll.h.toFixed(1)})`)
      if (playAll.tabHasGap) fails.push('C5: Tab row contains 缺字节/缓存缺失 summary label (BUG-593: removed from tab row)')
    }

    // ── 判据 6：右栏视频框恒定 16:9（±0.02）──
    const frame = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-preview-frame"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: r.width, h: r.height, ar: r.width / r.height }
    })
    console.log('[bug593] C6 video frame:', JSON.stringify(frame))
    // 预览框必须贴合素材本身的画幅：横版 16:9（1.78）或竖版 9:16（0.5625）。
    // 旧判据写死 16:9，遇到竖版素材（本机多数短剧）会恒红 —— 那是把「素材方向」
    // 误判成「框形错」，BUG-622 之后框形本来就跟随素材。
    if (!frame) fails.push('C6: episode-preview-frame not found')
    else if (!(approx(frame.ar, 1.78, 0.02) || approx(frame.ar, 9 / 16, 0.02)))
      fails.push(`C6: video frame aspect neither 16:9 nor 9:16 (got ${frame.ar.toFixed(4)})`)

    // ── 判据 7：概览随素材换形但动作不换位 ──
    // 横素材：cover.bottom ≤ meta.top（上下布局）；竖素材：cover.right ≤ meta.left（左右布局）。
    const overview = await page.evaluate(() => {
      const cover = document.querySelector('[data-testid="series-cover"]')
      const meta = document.querySelector('[data-testid="series-meta"]')
      const actions = document.querySelector('[data-testid="series-actions"]')
      const aside = cover?.closest('aside')
      const cR = cover?.getBoundingClientRect()
      const mR = meta?.getBoundingClientRect()
      const aR = actions?.getBoundingClientRect()
      const asideR = aside?.getBoundingClientRect()
      return {
        orientation: cover?.closest('[data-cover-orientation]')?.getAttribute('data-cover-orientation'),
        coverBottom: cR?.bottom,
        coverRight: cR?.right,
        metaTop: mR?.top,
        metaLeft: mR?.left,
        actionsPresent: !!actions,
        actionsAtBottom: aR && asideR ? aR.bottom <= asideR.bottom + 2 : false,
      }
    })
    console.log('[bug593] C7 overview:', JSON.stringify(overview))
    if (!overview.actionsPresent) fails.push('C7: series-actions not found')
    else {
      if (overview.orientation === 'landscape' && !(overview.coverBottom <= overview.metaTop + 2))
        fails.push('C7: landscape overview not top-down (cover.bottom > meta.top)')
      if (overview.orientation === 'portrait' && !(overview.coverRight <= overview.metaLeft + 2))
        fails.push('C7: portrait overview not left-right (cover.right > meta.left)')
      if (!overview.actionsAtBottom) fails.push('C7: series-actions not at bottom of aside (position must not shift with orientation)')
    }

    // ── 判据 8：来源框折叠态预览恒显；设为主源仅展开态（且仅当存在备用源）──
    // 注意：`episode-source-switch`（设为主源）只存在于**备用源行**；聚焦集无备用源时
    // 该按钮本就不渲染（即便展开）—— 这是正确行为，不应判 FAIL。
    const srcCollapsed = await page.evaluate(() => ({
      previewVisible: (() => {
        const el = document.querySelector('[data-testid="episode-source-preview"]')
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })(),
      switchPresent: !!document.querySelector('[data-testid="episode-source-switch"]'),
      toggle: !!document.querySelector('[data-testid="episode-source-toggle"]'),
      backupRows: document.querySelectorAll('[data-testid="episode-source-info"] li[data-item-id]').length,
    }))
    console.log('[bug593] C8 collapsed:', JSON.stringify(srcCollapsed))
    if (!srcCollapsed.toggle) fails.push('C8: episode-source-toggle not found')
    else if (!srcCollapsed.previewVisible) fails.push('C8: episode-source-preview NOT visible in collapsed state (must show regardless)')
    else if (srcCollapsed.switchPresent) fails.push('C8: episode-source-switch present in collapsed state (must be expanded-only)')
    // 展开后：若有备用源 → 设为主源必出现；无备用源 → 该按钮本就不存在，跳过
    await clickTestid(page, 'episode-source-toggle')
    await delay(400)
    const srcExpanded = await page.evaluate(() => ({
      switchPresent: !!document.querySelector('[data-testid="episode-source-switch"]'),
      backupRows: document.querySelectorAll('[data-testid="episode-source-info"] li[data-item-id]').length,
    }))
    console.log('[bug593] C8 expanded:', JSON.stringify(srcExpanded))
    if (srcExpanded.backupRows > 0 && !srcExpanded.switchPresent)
      fails.push('C8: episode-source-switch absent after expand despite backup sources existing')
    await clickTestid(page, 'episode-source-toggle')
    await delay(300)

    // ── 判据 9：来源主版本行不换行 ──
    const srcRow = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-fingerprint"]')?.closest('div')
      if (!el) return null
      return { scrollW: el.scrollWidth, clientW: el.clientWidth }
    })
    console.log('[bug593] C9 source row:', JSON.stringify(srcRow))
    if (!srcRow) fails.push('C9: source main row not found')
    else if (srcRow.scrollW > srcRow.clientW + 1) fails.push(`C9: source row wraps (scrollW ${srcRow.scrollW} > clientW ${srcRow.clientW})`)

    // ── 判据 10：缺口条按需出现（两者皆 0 ⇒ 不渲染）──
    const gapBar = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-gap-bar"]')
      if (!el) return { present: false }
      return {
        present: true,
        missing: Number(el.getAttribute('data-missing') || '0'),
        gap: Number(el.getAttribute('data-gap') || '0'),
      }
    })
    console.log('[bug593] C10 gap bar:', JSON.stringify(gapBar))
    if (gapBar.present && gapBar.missing === 0 && gapBar.gap === 0)
      fails.push('C10: series-gap-bar rendered with both missing=0 and gap=0 (must be absent)')

    // ── 判据 11：无整页纵向滚动条（滚动只在 episode-picker 内）──
    const scroll = await page.evaluate(() => ({
      docScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      picker: (() => {
        const el = document.querySelector('[data-testid="episode-picker"]')
        if (!el) return null
        return { scrollH: el.scrollHeight, clientH: el.clientHeight }
      })(),
    }))
    console.log('[bug593] C11 scroll:', JSON.stringify(scroll))
    if (scroll.docScroll > 2) fails.push(`C11: whole-page vertical scrollbar present (docScroll ${scroll.docScroll}px)`)
    if (!scroll.picker) fails.push('C11: episode-picker not found')
    else if (!(scroll.picker.scrollH > scroll.picker.clientH))
      fails.push('C11: episode-picker does not scroll internally (list scrolls within itself)')

    // 证据截图
    const shotFile = path.join(OUT_DIR, 'bug593_series_detail.png')
    await page.screenshot(shotFile, { fullPage: true })
    console.log(`[bug593] evidence shot -> ${shotFile}`)
  } finally {
    await browser.close()
  }

  if (fails.length) {
    console.error(`\n[bug593] FAIL (${fails.length}):`)
    for (const f of fails) console.error('  - ' + f)
    process.exitCode = 2
  } else {
    console.log('\n[bug593] PASS: all BUG-593 geometry criteria met')
    process.exitCode = 0
  }
}

main().catch((e) => {
  console.error('[bug593] ERROR:', e && e.message ? e.message : e)
  process.exitCode = 2
})
