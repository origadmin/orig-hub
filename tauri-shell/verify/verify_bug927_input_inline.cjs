#!/usr/bin/env node
'use strict'
/**
 * verify_bug927_input_inline.cjs — 行内小尺寸输入框（季号 / 行内集号）必须与 `EP n` 徽标同盒模型。
 *
 * 规则来源（用户 2026-11-11）：
 *   「季号的自定义输入框大小问题提出很多遍了，仍然错误。上面的 EP 的大小为什么是正常的?」
 *
 * 根因（不是"某次 class 写错"，是模板本身）：
 *   `components/ui/input.tsx` 的 `stripSizing()` 会**静默剥掉**调用方传的 `h-*`，
 *   而 `text-[12px]` 这类任意字号当时又没被剥，于是调用方以为改小了、实际仍是 `h-8 text-sm`。
 *   只要修法停留在"调用方再传一个小一点的 h-*"，缺陷就必然复发。
 *
 * 现在的形态（唯一出口）：
 *   `INLINE_CONTROL_GEOMETRY` 这一个常量同时被「`EP n` 徽标」与「`Input variant="inline"`」
 *   消费；`stripSizing` 连 `h-[…]` / `text-[…]` 一起剥 ⇒ 调用方无法再绕过模板改尺寸。
 *
 * 三段：
 *   A 模块码契约（vite 真实服务）＋ 3 组反向变异（装回 h-[22px] / 收回 stripSizing / 徽标手写 class）；
 *   B CDP 真弹窗：季号输入框与 EP 徽标**等高 ±1px、同字号、同内边距、同圆角**，
 *     且输入框不是 32px 标准尺寸；
 *   C 真 DOM 反向变异：把输入框撑回 32px / 缩到 14px，谓词必须判红，恢复后复绿。
 *
 * 无可用弹窗夹具 ⇒ `NO_FIXTURE` exit 2（不假绿）。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 20000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

/* ---------------- A. 模块码契约 ---------------- */

function contractInput(code) {
  // ★ 只对**常量的值**做断言：模块里还有注释与 stripSizing 的正则字面量，
  //   直接扫全文会把注释里的 `h-[22px]` 当成"变体带固定高度"（假红）。
  const m = /INLINE_CONTROL_GEOMETRY\s*=\s*(["'`])([\s\S]*?)\1/.exec(code)
  const geo = m ? m[2] : ''
  return {
    // ① 盒模型常量只有一处定义、且被导出（两处消费才有意义）
    geometryExported: /export const INLINE_CONTROL_GEOMETRY\s*=/.test(code),
    // ② 常量里带的行内盒模型要素（少一个就会与徽标错位）
    geometryHasPadding: /\bpx-1\.5\b/.test(geo),
    geometryHasFont: /text-\[11px\]/.test(geo),
    geometryHasMono: /font-mono/.test(geo),
    // ③ 盒模型常量带**显式高度**：自然高度下 <input>=19px 而 <button>=17px（CDP 实测），
    //    不钉死就必然差 2px —— 这正是用户反复看到的"输入框比 EP 大一头"。
    geometryHasExplicitHeight: /\bh-\[19px\]/.test(geo),
    geometryHasNoVerticalPadding: /\bpy-0\b/.test(geo),
    // ④ stripSizing 必须连 h-[…] 与 text-[…] 一起剥，否则调用方仍能绕过模板
    stripsArbitraryHeight: /\^h-\(\\d\|\\\[\)/.test(code),
    stripsArbitraryFont: /text-\(\\\[\|xs\$/.test(code),
  }
}

function contractTgPanel(code) {
  return {
    // ⑤ 徽标与输入框消费同一个常量（而不是各自手写一串 class）
    badgeUsesGeometry: /INLINE_CONTROL_GEOMETRY/.test(code),
    // ⑥ 季号输入框走模板变体
    seasonUsesInlineVariant: /variant:\s*"inline"/.test(code) || /variant="inline"/.test(code),
  }
}

async function segmentA() {
  console.log('[A] vite 服务模块码契约 + 反向变异验牙')
  const base = APP.replace(/\/$/, '')
  const rIn = await get(base + '/src/components/ui/input.tsx')
  const rTg = await get(base + '/src/components/TgPanel.tsx')
  check('A:input 模块可取', rIn.status === 200, `status=${rIn.status}`)
  check('A:TgPanel 模块可取', rTg.status === 200, `status=${rTg.status}`)

  const ci = contractInput(rIn.body)
  for (const [k, v] of Object.entries(ci)) check(`A:${k}`, v)
  const ct = contractTgPanel(rTg.body)
  for (const [k, v] of Object.entries(ct)) check(`A:${k}`, v)

  // 反向变异 1：把显式高度从盒模型常量里去掉（回到"自然高度"，input 19 / button 17 漂移）
  check('A:reverse:变异锚点 INLINE_CONTROL_GEOMETRY 存在',
    rIn.body.split('INLINE_CONTROL_GEOMETRY').length > 1,
    `occurrences=${rIn.body.split('INLINE_CONTROL_GEOMETRY').length - 1}`)
  const legacyH = rIn.body.split('h-[19px] ').join('')
  check('A:reverse:去掉显式高度使 geometryHasExplicitHeight 判红',
    legacyH !== rIn.body && contractInput(legacyH).geometryHasExplicitHeight === false)

  // 反向变异 1b：高度值被改成 22px（另一个"看起来改了"的形态）也必须判红
  const legacy22 = rIn.body.split('h-[19px]').join('h-[22px]')
  check('A:reverse:高度改成 22px 使 geometryHasExplicitHeight 判红',
    legacy22 !== rIn.body && contractInput(legacy22).geometryHasExplicitHeight === false)

  // 反向变异 2：把 stripSizing 收回「只剥 h-数字」（BUG-927 的原始形态）
  const legacyStrip = rIn.body.split('/^h-(\\d|\\[)/').join('/^h-\\d/')
  check('A:reverse:stripSizing 收回 ^h-\\d 使 stripsArbitraryHeight 判红',
    legacyStrip !== rIn.body && contractInput(legacyStrip).stripsArbitraryHeight === false)

  // 反向变异 3：徽标改回手写 class（模板常量不再被消费）
  const legacyBadge = rTg.body.split('INLINE_CONTROL_GEOMETRY').join('__handwritten__')
  check('A:reverse:徽标改回手写 class 使 badgeUsesGeometry 判红',
    legacyBadge !== rTg.body &&
    contractTgPanel(legacyBadge).badgeUsesGeometry === false)

  evidence('bug927_module_contract.json', { input: ci, tgpanel: ct })
}

/* ---------------- 打开真实弹窗 ---------------- */

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
    .then(() => true).catch(() => false)
  if (!has) {
    const menu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!menu) return false
    const row = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-monitor-row"]'),
      { timeout: 25000, intervalMs: 250 }).then(() => true).catch(() => false)
    if (!row) return false
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
      .then(() => true).catch(() => false)
  }
  if (!has) return false
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  return await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
    { timeout: 20000, intervalMs: 200 }).then(() => true).catch(() => false)
}

/* ---------------- B. 真 DOM 几何 ---------------- */

/** 量一个元素的盒模型读数（高度/字号/内边距/圆角/边框）。 */
const MEASURE = () => {
  const pick = (sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return {
      testid: el.getAttribute('data-testid'),
      tag: el.tagName,
      h: Math.round(r.height * 10) / 10,
      w: Math.round(r.width * 10) / 10,
      fontSize: parseFloat(cs.fontSize),
      padY: parseFloat(cs.paddingTop),
      padX: parseFloat(cs.paddingLeft),
      radius: parseFloat(cs.borderTopLeftRadius),
      borderW: parseFloat(cs.borderTopWidth),
      lineHeight: cs.lineHeight,
      fontFamily: cs.fontFamily.split(',')[0].replace(/["']/g, ''),
      visible: r.width > 0 && r.height > 0,
    }
  }
  const badge = document.querySelector('[data-testid^="tg-filter-cache-order-ep-"]')
  return {
    seasonInput: pick('[data-testid="tg-filter-cache-season-custom"]'),
    epBadge: badge ? pick(`[data-testid="${badge.getAttribute('data-testid')}"]`) : null,
    orderRows: document.querySelectorAll('[data-testid="tg-filter-cache-order-row"]').length,
  }
}

async function segmentB(page) {
  console.log('\n[B] CDP 真弹窗：季号输入框 vs EP 徽标同盒模型')
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-season-row"]'),
    { timeout: 20000, intervalMs: 200 }).catch(() => {})

  // 切到「自定义」才会出现季号输入框（季号输入只在手填模式下存在）
  const switched = await page.evaluate(() => {
    const r = document.querySelector('[data-testid="tg-filter-cache-season-mode-custom"]')
    if (!r) return false
    r.click()
    return true
  })
  check('B:季行在位且可切到「自定义」', switched)
  await page.waitForFunction(
    () => !!document.querySelector('input[data-testid="tg-filter-cache-season-custom"]'),
    { timeout: 5000, intervalMs: 100 }).catch(() => {})

  let m = await page.evaluate(MEASURE)
  if (!m.epBadge || !m.epBadge.visible) {
    // 顺序区在列表下方，可能尚未渲染（批次不是多视频）——滚到编号区再试
    await page.evaluate(() => {
      document.querySelector('[data-testid="tg-filter-cache-season-row"]')
        ?.scrollIntoView({ block: 'center' })
    })
    await new Promise((r) => setTimeout(r, 250))
    m = await page.evaluate(MEASURE)
  }
  check('B:季号输入框在位', !!m.seasonInput && m.seasonInput.visible, JSON.stringify(m.seasonInput))
  check('B:EP 徽标在位', !!m.epBadge && m.epBadge.visible, JSON.stringify(m.epBadge))
  check('B:季号输入框是 <input>（模板渲染，不是 radio 撞名）',
    m.seasonInput.tag === 'INPUT', m.seasonInput.tag)

  const si = m.seasonInput
  const ep = m.epBadge
  check('B:★ 季号输入框与 EP 徽标等高（±1px）', Math.abs(si.h - ep.h) <= 1,
    `season=${si.h} vs ep=${ep.h}`)
  check('B:★ 同字号', si.fontSize === ep.fontSize, `${si.fontSize} vs ${ep.fontSize}`)
  check('B:★ 同纵向内边距', si.padY === ep.padY, `${si.padY} vs ${ep.padY}`)
  check('B:★ 同横向内边距', si.padX === ep.padX, `${si.padX} vs ${ep.padX}`)
  check('B:★ 同圆角', si.radius === ep.radius, `${si.radius} vs ${ep.radius}`)
  check('B:★ 同边框宽度', si.borderW === ep.borderW, `${si.borderW} vs ${ep.borderW}`)
  check('B:★ 同字体族（等宽）', si.fontFamily === ep.fontFamily,
    `${si.fontFamily} vs ${ep.fontFamily}`)
  // 旧实现的铁证：模板默认 32px（h-8）+ text-sm(14px)，一眼就比徽标高一头
  check('B:★ 季号输入框不是模板标准尺寸（h<30 且字号<14）',
    si.h < 30 && si.fontSize < 14, `h=${si.h} fontSize=${si.fontSize}`)
  check('B:季号输入框可容纳 1-2 位数字（w≥24）', si.w >= 24, `w=${si.w}`)

  // 截图必须真的拍到「季号输入框 vs EP 徽标」：滚动体是 `tg-filter-cache-body`，
  // 只调 `scrollIntoView` 会被 React 重渲染冲掉，这里直接把滚动体贴到底并回读确认。
  // ★ 必须先等剧集列表加载完：加载态下内容很短（scrollHeight == clientHeight），
  //   这时贴底是空操作，截图就还停在列表顶部。
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-series"]'),
    { timeout: 20000, intervalMs: 200 }).catch(() => {})
  await new Promise((r) => setTimeout(r, 300))
  const scrolled = await page.evaluate(() => {
    const body = document.querySelector('[data-testid="tg-filter-cache-body"]')
    if (!body) return { ok: false, why: 'no body' }
    body.scrollTop = body.scrollHeight
    return { ok: true, top: Math.round(body.scrollTop), h: body.scrollHeight, client: body.clientHeight }
  })
  check('B:滚动体可滚到季/集区（截图才拍得到）',
    scrolled.ok === true && scrolled.top > 0, JSON.stringify(scrolled))
  await new Promise((r) => setTimeout(r, 400))
  // 二次校正：目标行必须真的进入可视区
  const inView = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="tg-filter-cache-season-row"]')
    const body = document.querySelector('[data-testid="tg-filter-cache-body"]')
    if (!row || !body) return { ok: false }
    const r = row.getBoundingClientRect()
    const b = body.getBoundingClientRect()
    return { ok: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, top: Math.round(r.top), bTop: Math.round(b.top) }
  })
  check('B:季行在滚动体可视区内', inView.ok === true, JSON.stringify(inView))
  const shot = path.join(SHOTS, 'bug927_season_input_vs_ep_badge.png')
  await page.screenshot(shot)
  console.log(`  screenshot -> ${shot}`)
  evidence('bug927_geometry.json', { seasonInput: si, epBadge: ep, orderRows: m.orderRows })
  return { si, ep }
}

/* ---------------- C. 反向变异 ---------------- */

async function segmentC(page) {
  console.log('\n[C] 真 DOM 反向变异：等高谓词必须有牙')
  const predicate = async () => {
    const m = await page.evaluate(MEASURE)
    return { equal: Math.abs(m.seasonInput.h - m.epBadge.h) <= 1, si: m.seasonInput.h, ep: m.epBadge.h }
  }
  const green = await predicate()
  check('C:基线:等高谓词为真', green.equal === true, JSON.stringify(green))

  // 变异 1：撑回模板标准 32px（复刻 BUG-927 的现场）
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="tg-filter-cache-season-custom"]')
    el.dataset.prevStyle = el.getAttribute('style') || ''
    el.style.height = '32px'
    el.style.fontSize = '14px'
  })
  const tall = await predicate()
  check('C:撑回 32px/14px 后等高谓词判红', tall.equal === false, JSON.stringify(tall))

  // 变异 2：缩成 14px（另一侧的漂移也必须被抓到）
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="tg-filter-cache-season-custom"]')
    el.style.height = '14px'
    el.style.fontSize = '11px'
  })
  const tiny = await predicate()
  check('C:缩到 14px 后等高谓词判红', tiny.equal === false, JSON.stringify(tiny))

  // 恢复：清掉内联样式 ⇒ 回到模板变体
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="tg-filter-cache-season-custom"]')
    el.setAttribute('style', el.dataset.prevStyle || '')
    delete el.dataset.prevStyle
  })
  const back = await predicate()
  check('C:清除内联样式后谓词复绿', back.equal === true, JSON.stringify(back))
}

async function main() {
  const t0 = Date.now()
  let browser
  try {
    await segmentA()
    browser = await cdp.launch()
    const page = await browser.newPage()
    const opened = await openCacheDialog(page)
    if (!opened) {
      console.log('\nNO_FIXTURE: 真实栈没有可用的 TG 缓存入库入口，UI 段未验收（不假绿）。')
      evidence('bug927_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    const snap = await segmentB(page)
    await segmentC(page)
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug927_verdict.json', {
      verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows, snap,
    })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug927_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
