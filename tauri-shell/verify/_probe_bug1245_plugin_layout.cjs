'use strict'
/**
 * BUG-1245 布局共通化取证：把「声明式插件页」与「内置 Telegram 面板」放在同一把尺子上量。
 *
 * 只做取证，不做断言（断言由 verify_bug1245_plugin_layout.cjs 承担）。
 * 输出：
 *   verify_shots/bug1245_builtin_tg.png           内置 TG 原生面板
 *   verify_shots/bug1245_plugin_tgref.png         插件页（tg-ref 声明式 · 一级）
 *   verify_shots/bug1245_plugin_tgref_messages.png插件页（tg-ref 声明式 · drill 二级）
 *   verify_shots/bug1245_plugin_stream.png        插件页（stream-ingest 声明式 · 有图）
 *   verify_shots/bug1245_layout.json              几何/信息密度对比数据
 *
 * 用法：node tauri-shell/verify/_probe_bug1245_plugin_layout.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const OUT = path.join(ROOT, 'verify_shots')
const UI = process.env.BUG1245_UI || 'http://127.0.0.1:5180/'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 统一量尺。args.sels = 依次尝试的「行/卡」选择器，取第一个有命中的。
 * 量的都是「一屏里重复出现的那个单元」——插件页是 plugin-card/plugin-row，
 * 内置 TG 面板是 tg-group-row（频道行）/ tg-bubble-shell（消息行）。
 */
const MEASURE = `((sels) => {
  const all = (s) => Array.from(document.querySelectorAll(s))
  const info = (el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const btns = Array.from(el.querySelectorAll('button,[role="button"]'))
    const imgs = Array.from(el.querySelectorAll('img'))
    const texts = Array.from(el.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.textContent||'').trim())
    const fonts = texts.map(e => parseFloat(getComputedStyle(e).fontSize)).filter(n => n > 0)
    const ir = imgs.length ? imgs[0].getBoundingClientRect() : null
    return {
      w: Math.round(r.width), h: Math.round(r.height),
      minFont: fonts.length ? Math.min(...fonts) : null,
      maxFont: fonts.length ? Math.max(...fonts) : null,
      leaves: texts.length,
      textLen: (el.textContent||'').trim().length,
      btns: btns.length,
      btnLabels: btns.map(b => (b.textContent||'').trim()).filter(Boolean).slice(0, 6),
      minBtnH: btns.length ? Math.round(Math.min(...btns.map(b => b.getBoundingClientRect().height))) : 0,
      imgs: imgs.length,
      imgBox: ir ? Math.round(ir.width) + 'x' + Math.round(ir.height) : null,
      radius: cs.borderRadius,
      border: cs.borderTopWidth,
      bg: cs.backgroundColor,
    }
  }
  let hit = null, n = 0
  for (const s of sels) {
    const els = all(s)
    if (els.length) { hit = s; n = els.length; break }
  }
  const els = hit ? all(hit) : []
  return {
    url: location.href,
    selector: hit,
    count: n,
    first: els[0] ? info(els[0]) : null,
    sample: els.slice(0, 3).map(info),
    testids: Array.from(new Set(all('[data-testid]').map(e => e.getAttribute('data-testid')))).slice(0, 60),
  }
})`

/** 有界等待：等到条件成立或超时，不做固定 sleep（固定 sleep 不算「等它发生」）。 */
async function waitFor(p, expr, timeoutMs = 20000, stepMs = 400) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const ok = await p.evaluate(`(() => { try { return !!(${expr}) } catch (e) { return false } })()`)
    if (ok) return true
    await sleep(stepMs)
  }
  return false
}

/** CDP 的 evaluate(string) 只求值不求调用 ⇒ 必须显式把选择器注入成调用形式。 */
function measure(p, sels) {
  return p.evaluate(`(${MEASURE})(${JSON.stringify(sels)})`)
}

async function openPlugin(p, id) {
  const r = await p.evaluate((pid) => {
    const t = document.querySelector(`[data-testid="nav-plugin-${pid}"]`)
    if (t) { t.click(); return 'direct' }
    const head = document.querySelector('[data-testid="nav-plugins"]')
    if (head) { head.click(); return 'expand' }
    return 'none'
  }, id)
  if (r === 'expand') {
    await sleep(800)
    await p.evaluate((pid) => {
      document.querySelector(`[data-testid="nav-plugin-${pid}"]`)?.click()
    }, id)
  }
  return r
}

async function shoot(p, name) {
  const file = path.join(OUT, name + '.png')
  await p.screenshot(file)
  return file
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const b = await cdp.launch()
  const p = await b.newPage()
  const out = {}
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await sleep(3500)

    // 1) 内置 TG 原生面板
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await sleep(4500)
    out.builtinTg = await measure(p, [
      '[data-testid="tg-group-row"]',
      '[data-testid="tg-bubble-shell"]',
    ])
    out.builtinTgShot = await shoot(p, 'bug1245_builtin_tg')

    // 2) tg-ref 声明式页（一级）
    out.tgRefClick = await openPlugin(p, 'tg-ref')
    out.tgRefReady = await waitFor(
      p,
      `document.querySelectorAll('[data-testid="plugin-card"]').length > 0 ||
       (!document.querySelector('[data-testid="plugin-loading"]') &&
        !!document.querySelector('[data-testid="plugin-card-empty"]'))`,
    )
    out.tgRef = await measure(p, [
      '[data-testid="plugin-card"]',
      '[data-testid="plugin-row"]',
    ])
    out.tgRefShot = await shoot(p, 'bug1245_plugin_tgref')

    // 2b) drill 进二级页
    out.tgRefDrillClick = await p.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button,[role="button"]'))
      const t = btns.find(b => (b.textContent || '').trim().includes('查看内容'))
      if (!t) return false
      t.click(); return true
    })
    out.tgRefDrillReady = await waitFor(
      p,
      `document.querySelectorAll('[data-testid="plugin-card"]').length > 0`,
      20000,
    )
    out.tgRefDrill = await measure(p, [
      '[data-testid="plugin-card"]',
      '[data-testid="plugin-row"]',
    ])
    out.tgRefDrillShot = await shoot(p, 'bug1245_plugin_tgref_messages')

    // 3) stream-ingest 声明式页（有图）
    out.streamClick = await openPlugin(p, 'stream-ingest')
    out.streamReady = await waitFor(
      p,
      `document.querySelectorAll('[data-testid="plugin-card"]').length > 0`,
    )
    out.stream = await measure(p, [
      '[data-testid="plugin-card"]',
      '[data-testid="plugin-row"]',
    ])
    out.streamShot = await shoot(p, 'bug1245_plugin_stream')
  } catch (e) {
    out.error = e.message
  } finally {
    try { await b.close() } catch (_) { /* ignore */ }
  }
  fs.writeFileSync(path.join(OUT, 'bug1245_layout.json'), JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out, null, 2))
}

main()
