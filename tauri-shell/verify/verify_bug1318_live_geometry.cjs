#!/usr/bin/env node
'use strict'
/**
 * BUG-1318 真栈几何判据（CDP + 真实渲染截图）。
 * 用户裁定：UI 改动必须真截图、多视口几何，不能只靠静态锚。
 *
 * 前置：vite :5180 + daemon :19786（带 sprite 的剧集）。
 * 断言：
 *  L1 找到含 sprite 的剪辑集并打开编辑器，帧铺在 episode-skip-track 内；
 *  L2 帧 left% == 帧 seconds / duration，误差 ≤2px；
 *  L3 点 hover 卡的「填终点」后输入框写帧秒数，端点标签可见；
 *  L4 1200×800 / 1024×768 两视口悬停卡 portal 到 body 且不越界；
 *  L5 截图落 verify_shots/bug1318/。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1318')
fs.mkdirSync(SHOTS, { recursive: true })
const SERIES_ID = 1541
const TARGET_ITEM = 4191

let pass = 0; let fail = 0
const ok = (n, c, d) => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickSel(page, sel, timeout = 12000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)) return true
    await sleep(250)
  }
  return false
}
async function waitSel(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await page.evaluate((s) => document.querySelectorAll(s).length > 0, sel)) return true
    await sleep(250)
  }
  return false
}
/** 在 episode rows 中找带目标 itemId 的行并点开；找不到就退回第一行。 */
async function openTargetEpisode(page) {
  const candidates = await page.evaluate((item) => {
    const rows = Array.from(document.querySelectorAll('[data-testid="episode-edit"]'))
    const hit = rows.find((r) => r.getAttribute('data-item-id') === String(item) ||
      (r.textContent || '').includes(String(item)))
    return (hit ? [hit] : rows.slice(0, 3)).map((r) => {
      const id = Array.from(r.attributes).map((a) => `${a.name}=${a.value}`).join(' ')
      return { attrs: id, text: (r.textContent || '').slice(0, 80) }
    })
  }, TARGET_ITEM)
  if (!candidates.length) return null
  // 用真实属性选择器点击；优先目标 itemId 的 data 属性。
  const hit = await page.evaluate((item) => {
    const rows = Array.from(document.querySelectorAll('[data-testid="episode-edit"]'))
    const el = rows.find((r) => r.getAttribute('data-item-id') === String(item)) || rows[0]
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.click()
    return true
  }, TARGET_ITEM)
  return { candidates, hit }
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.setViewport({ width: 1200, height: 800 })
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    ok('L0 app mounted', await waitSel(page, '[data-testid="nav-series"]', 30000))
    await clickSel(page, '[data-testid="nav-series"]')
    await sleep(1200)
    ok('L1 series card present', await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES_ID}"]`, 15000))
    ok('L1 episode rows rendered', await waitSel(page, '[data-testid="episode-edit"]', 20000))
    const opened = await openTargetEpisode(page)
    ok('L1 opened episode edit', !!opened?.hit, JSON.stringify(opened?.candidates))
    ok('L1 editor present', await waitSel(page, '[data-testid="skip-segment-editor"]', 12000))

    // 若默认 source 不是目标 item，尝试点 skip source 按钮
    const hasFrames = async () => page.evaluate(() =>
      document.querySelectorAll('[data-testid^="episode-skip-track-frame-"]').length)
    let frames = await hasFrames()
    if (!frames) {
      await clickSel(page, `[data-testid="episode-skip-source-${TARGET_ITEM}"]`, 6000)
      await sleep(1000)
      frames = await hasFrames()
    }
    ok('L1 sprite frames laid on track', frames > 0, `frames=${frames}`)
    if (frames) {
      const geo = await page.evaluate(() => {
        const track = document.querySelector('[data-testid="episode-skip-track"]')
        const tr = track.getBoundingClientRect()
        const D = Number(track.getAttribute('data-duration'))
        const fs = Array.from(document.querySelectorAll('[data-testid^="episode-skip-track-frame-"]'))
          .slice(0, 6).map((el) => ({
            sec: Number(el.getAttribute('data-seconds')),
            left: el.getBoundingClientRect().left,
            w: el.getBoundingClientRect().width,
          }))
        return { tr: { left: tr.left, width: tr.width }, D, fs }
      })
      const maxErr = Math.max(...geo.fs.map((f) =>
        Math.abs((f.left - geo.tr.left) - (f.sec / geo.D) * geo.tr.width)))
      ok('L2 帧 left 与 sec/D 误差 ≤2px', maxErr <= 2, `err=${maxErr.toFixed(2)} D=${geo.D} frames=${JSON.stringify(geo.fs)}`)
      const spriteLayer = await page.evaluate(() =>
        !!document.querySelector('[data-testid="episode-skip-track-sprite"]'))
      ok('L2 sprite layer inside track', spriteLayer)
    }

    // L3 悬停 cards：两视口
    for (const vp of [{ width: 1200, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewport(vp)
      await sleep(400)
      // 切视口后鼠标仍停旧坐标，须先移开再回轨道，才能触发新的 pointermove。
      await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 }, { sessionId: page.sessionId })
      await sleep(200)
      const rect = await page.evaluate((vpSize) => {
        const t = document.querySelector('[data-testid="episode-skip-track"]')
        if (!t) return null
        t.scrollIntoView({ block: 'center' })
        const r = t.getBoundingClientRect()
        return {
          x: Math.min(vpSize.width - 3, Math.max(3, Math.round(r.left + r.width * 0.45))),
          y: Math.min(vpSize.height - 3, Math.max(3, Math.round(r.top + r.height / 2))),
        }
      }, vp)
      if (!rect) { ok(`L4 hover @${vp.width} track missing`, false); continue }
      await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y }, { sessionId: page.sessionId })
      const card = await (async () => {
        const s = Date.now()
        while (Date.now() - s < 5000) {
          const c = await page.evaluate((pointer) => {
            const el = document.querySelector('[data-testid="episode-skip-hover-card"]')
            if (!el) return null
            const r = el.getBoundingClientRect()
            // fixed 卡必须贴着鼠标（钳制后仍应在指针附近），不能跑到页面顶部。
            const dx = Math.max(0, r.left - pointer.x, pointer.x - r.right)
            const dy = Math.max(0, r.top - pointer.y, pointer.y - r.bottom)
            return {
              parentIsBody: el.parentElement === document.body,
              left: r.left, top: r.top, right: r.right, bottom: r.bottom,
              zoom: !!document.querySelector('[data-testid="episode-skip-hover-frame"]'),
              nearPointer: Math.hypot(dx, dy) < 160,
            }
          }, rect)
          if (c) return c
          await sleep(150)
        }
        return null
      })()
      ok(`L4 hover card portal@${vp.width}`, !!card?.parentIsBody, JSON.stringify(card))
      ok(`L4 hover frame zoom@${vp.width}`, !!card?.zoom)
      ok(`L4 hover in viewport@${vp.width}`, !!card && card.left >= 0 && card.top >= 0 &&
        card.right <= vp.width + 1 && card.bottom <= vp.height + 1, JSON.stringify(card))
      ok(`L4 hover near pointer@${vp.width}`, !!card?.nearPointer, JSON.stringify(card) + ' pointer=' + JSON.stringify(rect))
      if (vp.width === 1200) await page.screenshot(path.join(SHOTS, 'bug1318-1200x800.png'))
      else await page.screenshot(path.join(SHOTS, 'bug1318-1024x768.png'))
    }

    // L3 点 hover「填终点」：读当前帧 label，断言输入框被写、端点可读
    await page.setViewport({ width: 1200, height: 800 })
    await sleep(300)
    await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 }, { sessionId: page.sessionId })
    await sleep(200)
    const l3rect = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="episode-skip-track"]')
      if (!t) return null
      const r = t.getBoundingClientRect()
      return { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height / 2) }
    })
    if (l3rect) {
      await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: l3rect.x, y: l3rect.y }, { sessionId: page.sessionId })
      await sleep(300)
    }
    const labelBefore = await page.evaluate(() =>
      document.querySelector('[data-testid="episode-skip-hover-card"]')?.textContent?.trim() || '')
    if (await clickSel(page, '[data-testid="episode-skip-hover-end"]', 4000)) {
      await sleep(400)
      const endVal = await page.evaluate(() =>
        document.querySelector('[data-testid="episode-skip-end-0"]')?.value ?? null)
      ok('L3 click frame writes end seconds', endVal !== null && endVal !== '', `end=${endVal} hover=${labelBefore}`)
      const endpoint = await page.evaluate(() =>
        document.querySelector('[data-testid="episode-skip-endpoint-end-0"]')?.textContent || null)
      ok('L3 endpoint label visible', !!endpoint && endpoint.includes('终'), String(endpoint))
      await page.screenshot(path.join(SHOTS, 'bug1318-frame-filled.png'))
    } else {
      ok('L3 hover end button reachable', false)
    }
  } catch (e) {
    ok('harness', false, String(e?.stack || e).slice(0, 1200))
  } finally {
    await browser.close()
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exitCode = fail ? 1 : 0
})().catch((e) => { console.error(e); process.exitCode = 1 })
