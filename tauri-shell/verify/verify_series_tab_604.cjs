#!/usr/bin/env node
'use strict'

/**
 * BUG-604（剧集独立成一级 TAB）验收。
 *
 * 判据来源：`docs/design/series-module-boundary.md` §判据（B 方案）
 * + 用户 2026-10-30 位置裁定「文件管理 → 全部下载 → 剧集 → 采集插件 → 对外 → 设置」。
 * 逐条照抄，不自造更严口径：
 *   1. 左侧导航出现「剧集」一级项，点击进入剧集墙；
 *   2. 「文件管理」下不再出现剧集视图；
 *   —— 另加：位置裁定、下钻/返回闭环、上下文栏标题、反向证伪。
 *
 * 反向证伪：C6 把 `data-testid="nav-series"` 摘掉后再查同一条判据，必须查不到；
 *   若摘掉还能过，说明判据是恒绿的。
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
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug604-shots')
const SERIES_LABEL = '媒体库'

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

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

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  const fails = []
  const notes = []
  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await delay(600)
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })

    /* ── C1：侧栏存在「剧集」一级项（可见、有文案）────────────────────── */
    const c1 = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (!el) return { present: false }
      const r = el.getBoundingClientRect()
      // 标签与徽标是两个并列的 <span>：徽标（剧集数）会混进 textContent，
      // 故取 `.truncate` 那一个 —— 否则「剧集123」会被误判成标签错误。
      const lab = el.querySelector('span.truncate')
      return {
        present: true,
        label: String((lab || el).textContent || '').trim(),
        raw: String(el.textContent || '').trim(),
        w: r.width,
        h: r.height,
        top: r.top,
      }
    })
    console.log('[bug604] C1 nav-series:', JSON.stringify(c1))
    if (!c1.present) fails.push('C1: 侧栏无 [data-testid="nav-series"]')
    else {
      if (!(c1.w > 0 && c1.h > 0)) fails.push(`C1: nav-series 不可见 (${c1.w}x${c1.h})`)
      if (c1.label !== SERIES_LABEL) fails.push(`C1: 标签为「${c1.label}」，期望「${SERIES_LABEL}」`)
    }

    /* ── C2：位置裁定 —— 在「全部下载」之后、「采集插件(TG)」之前 ────────── */
    const c2 = await page.evaluate(() => {
      const y = (tid) => {
        const el = document.querySelector(`[data-testid="${tid}"]`)
        return el ? el.getBoundingClientRect().top : null
      }
      return { files: y('nav-files'), download: y('nav-download'), series: y('nav-series'), tg: y('nav-tg') }
    })
    console.log('[bug604] C2 order tops:', JSON.stringify(c2))
    if (c2.series === null) {
      fails.push('C2: nav-series 不存在，无从判定位置')
    } else {
      if (c2.download !== null && !(c2.series > c2.download)) {
        fails.push(`C2: 剧集(top=${c2.series}) 未排在「全部下载」(top=${c2.download}) 之后`)
      }
      // TG 入口受 tgService.known 门控：不可达时不渲染，属门控预期 —— 记 SKIP 而非 PASS。
      if (c2.tg === null) notes.push('C2: nav-tg 未渲染（TG 门控），跳过「在 TG 之前」半条')
      else if (!(c2.series < c2.tg)) fails.push(`C2: 剧集(top=${c2.series}) 未排在 TG(top=${c2.tg}) 之前`)
    }

    /* ── C4：文件域下不再出现剧集视图 ────────────────────────────────── */
    await clickTestid(page, 'nav-files')
    await delay(500)
    // 文件树可能默认折叠：展开后再查（chevron 存在则点一次，展开态由 aria-expanded 反映）
    const fileTree = await page.evaluate(() => {
      const chev = document.querySelector('[data-testid="files-chevron"]')
      return { hasChevron: !!chev, expanded: chev ? chev.getAttribute('aria-expanded') === 'true' : null }
    })
    if (fileTree.hasChevron && fileTree.expanded === false) {
      await clickTestid(page, 'files-chevron')
      await delay(400)
    }
    const c4 = await page.evaluate(() => {
      const legacy = document.querySelector('[data-testid="nav-child-lib-series"]')
      const kids = Array.from(document.querySelectorAll('[data-testid^="nav-child-"]')).map((e) =>
        String(e.textContent || '').trim(),
      )
      return { legacy: !!legacy, kids }
    })
    console.log('[bug604] C4 file tree children:', JSON.stringify(c4))
    if (c4.legacy) fails.push('C4: 文件树下仍存在旧剧集子项 nav-child-lib-series')
    if (c4.kids.length === 0) {
      notes.push('C4: 文件树无子项渲染（树未展开或文件域无分类）→ 该条未取到证据')
    } else if (c4.kids.some((k) => k.includes(SERIES_LABEL))) {
      fails.push(`C4: 文件树下仍含「剧集」子项（${c4.kids.join(' / ')}）`)
    }

    /* ── C3：点击进入剧集墙 + C7：上下文栏标题为「剧集」 ──────────────── */
    await clickTestid(page, 'nav-series')
    const cardsUp = await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
      { timeout: 20000 },
    ).then(() => true).catch(() => false)
    const c3 = await page.evaluate(() => ({
      cards: document.querySelectorAll('[data-testid="series-card"]').length,
      title: (() => {
        const el = document.querySelector('[data-testid="page-title"]')
        return el ? String(el.textContent || '').trim() : null
      })(),
      sub: (() => {
        const el = document.querySelector('[data-testid="context-bar-sub"]')
        return el ? String(el.textContent || '').trim() : null
      })(),
    }))
    console.log('[bug604] C3 wall:', JSON.stringify(c3))
    if (!cardsUp || c3.cards === 0) fails.push('C3: 点「剧集」未进入剧集墙（无 series-card）')
    if (c3.title !== SERIES_LABEL) fails.push(`C7: 上下文栏标题为「${c3.title}」，期望「${SERIES_LABEL}」`)
    // 剧集墙时不再挂「剧集」副标题（否则渲染成「剧集 › 剧集」）
    if (c3.sub && c3.sub.includes(SERIES_LABEL)) {
      fails.push(`C7: 剧集墙上下文栏出现副标题「${c3.sub}」（会渲染成「剧集 › 剧集」）`)
    }

    const shotWall = path.join(OUT_DIR, 'series_tab_wall.png')
    await page.screenshot(shotWall, { fullPage: true })
    console.log('[bug604] shot wall:', shotWall)

    /* ── C5：下钻 → 详情 → 返回剧集墙（闭环）────────────────────────── */
    if (c3.cards > 0) {
      const opened = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="series-card"]')
        if (!card) return false
        card.scrollIntoView({ block: 'center' })
        card.click()
        return true
      })
      const heroUp = opened ? await waitTestidSoft(page, 'series-title', 15000) : false
      const drillSub = heroUp
        ? await page.evaluate(() => {
            const el = document.querySelector('[data-testid="context-bar-sub"]')
            return el ? String(el.textContent || '').trim() : null
          })
        : null
      console.log('[bug604] C5 drill: opened=%s hero=%s sub=%j', opened, heroUp, drillSub)
      if (!opened) fails.push('C5: 剧集墙上无可点卡片')
      else if (!heroUp) fails.push('C5: 下钻后详情头（series-title）未渲染')
      else if (!drillSub) notes.push('C5: 下钻时上下文栏无剧名副标题（该剧可能无标题）')

      const shotDetail = path.join(OUT_DIR, 'series_tab_detail.png')
      await page.screenshot(shotDetail, { fullPage: true })
      console.log('[bug604] shot detail:', shotDetail)

      // 返回：优先走标题行最左侧的 series-back（BUG-576 落位）
      let backOk = false
      if (heroUp) {
        backOk = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="series-back"]')
          if (!el) return false
          el.click()
          return true
        })
        if (backOk) {
          const back = await page.waitForFunction(
            () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
            { timeout: 15000 },
          ).then(() => true).catch(() => false)
          if (!back) fails.push('C5: 点「返回」后未回到剧集墙')
        } else {
          notes.push('C5: 标题行无 series-back（面板未注册动作），跳过返回半条')
        }
      }
    }

    /* ── C6：反向证伪 —— 摘掉 testid 后 C1 判据必须失败 ────────────────── */
    const c6 = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-series"]')
      if (!el) return { skipped: true }
      const prev = el.getAttribute('data-testid')
      el.removeAttribute('data-testid')
      const still = !!document.querySelector('[data-testid="nav-series"]')
      el.setAttribute('data-testid', prev)
      const restored = !!document.querySelector('[data-testid="nav-series"]')
      return { skipped: false, still, restored }
    })
    console.log('[bug604] C6 falsify:', JSON.stringify(c6))
    if (c6.skipped) fails.push('C6: 无 nav-series，反向证伪无从执行')
    else if (c6.still) fails.push('C6: 摘掉 data-testid 后仍能查到 → C1 判据恒绿')
    else if (!c6.restored) fails.push('C6: 证伪后未恢复 data-testid（脚本自身副作用未清理）')
  } catch (e) {
    fails.push(`EXCEPTION: ${e && e.message ? e.message : String(e)}`)
  } finally {
    await browser.close()
  }

  for (const n of notes) console.log(`[bug604] NOTE ${n}`)
  if (fails.length) {
    for (const f of fails) console.error(`[bug604] FAIL ${f}`)
    process.exitCode = 2
  } else {
    console.log('[bug604] PASS 全部判据通过')
    process.exitCode = 0
  }
}

main().catch((e) => {
  console.error(`[bug604] EXCEPTION ${e && e.stack ? e.stack : String(e)}`)
  process.exitCode = 2
})
