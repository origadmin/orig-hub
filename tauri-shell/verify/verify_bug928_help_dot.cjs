#!/usr/bin/env node
'use strict'
/**
 * verify_bug928_help_dot.cjs — 带圈 `?` 必须「点了有提示」；没提示就不该有这个圈。
 *
 * 规则来源（用户 2026-11-11）：
 *   「?圈点击没有提示。这是完全的实现错误，如果有应该提示，如果没有不应该有?圈。」
 *
 * 旧实现（错的）：`<span role="note" title="...">` —— `title` 是**原生悬停提示**，
 *   点击不触发；`aria-label` 只服务读屏。于是「看得见 ?、点它没反应」，入口承诺不兑现。
 * 新实现：`<button aria-expanded>` + `role="tooltip"` 浮层（`position: fixed`，
 *   避让弹窗 body 的 `overflow-y-auto` 裁切），Esc / 点外面关闭。
 *
 * 三段：
 *   A 模块码契约＋反向变异：HelpDot 是 button、有 aria-expanded、浮层 testid 为 `${testId}-tip`；
 *     弹窗里三处 `?` 全部走 HelpDot（不得残留裸 `title=` 的旧形态）。
 *   B CDP 真弹窗：三处 `?`（顺序 / 季 / 集）逐个点开 ⇒ 浮层出现、文本非空、aria-expanded=true、
 *     浮层可见且不被裁切；Esc 关闭；点浮层外面关闭。
 *   C 真 DOM 反向变异：把浮层从 DOM 里摘掉 / 把 aria-expanded 改回 false
 *     ⇒ 「点了有提示」谓词必须判红（证明它不是恒真）。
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

/** 三处 `?` 的 testid（顺序 / 季 / 集），与 `ui-entries.md` 登记一致。 */
const DOTS = [
  'tg-filter-cache-order-help',
  'tg-filter-cache-season-help',
  'tg-filter-cache-episode-help',
]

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

function contractHelpDot(code) {
  return {
    // 注意：vite 转译后 JSX 变成 `jsxDEV("button", {…})`，没有 `<button` 字面量，
    // 所以谓词咬「元素名 + 属性对象」这一形态，不能咬 JSX 源码形态。
    isButton: /["']button["']\s*,\s*\{/.test(code),
    hasAriaExpanded: /["']aria-expanded["']\s*:\s*open/.test(code),
    hasTooltipRole: /role["']?\s*:\s*["']tooltip["']/.test(code),
    tooltipTestId: /\$\{testId\}-tip/.test(code),
    // 浮层必须 fixed：弹窗 body 有 overflow-y-auto，absolute 会被裁掉
    fixedLayer: /["']fixed /.test(code),
    // 不得把说明只挂在 title 上（旧实现 role="note" + title，点击不触发）
    noTitleOnly: !/["']note["']/.test(code) && !/["']title["']\s*:\s*text/.test(code),
  }
}

function contractTgPanel(code) {
  const old = code.match(/title=\{\s*zh\s*\?/g) || []
  const helpDotRefs = (code.match(/\bHelpDot\b/g) || []).length
  return {
    // 三处 `?` 全部走 HelpDot：出现次数 = 1 处 import + ≥3 处调用
    // （转译后是 `jsxDEV(\n HelpDot,\n {...` 形态，不咬 JSX 写法）
    usesHelpDot3: helpDotRefs >= 4,
    helpDotRefs,
    // 已不再引用裸图标（换成 HelpDot 后不该再手写 HelpCircle 圈）
    noRawHelpCircle: !/HelpCircle/.test(code),
    // 记录弹窗里剩余 `title=zh?...`（合法用于 label 的原生 title，仅作观察值）
    oldPatternCount: old.length,
  }
}

async function segmentA() {
  console.log('[A] vite 服务模块码契约 + 反向变异验牙')
  const base = APP.replace(/\/$/, '')
  const rH = await get(base + '/src/components/ui/help-dot.tsx')
  const rT = await get(base + '/src/components/TgPanel.tsx')
  check('A:help-dot 模块可取', rH.status === 200, `status=${rH.status}`)
  check('A:TgPanel 模块可取', rT.status === 200, `status=${rT.status}`)

  const ch = contractHelpDot(rH.body)
  for (const [k, v] of Object.entries(ch)) check(`A:helpdot:${k}`, v)
  const ct = contractTgPanel(rT.body)
  check('A:tgpanel:usesHelpDot3', ct.usesHelpDot3)
  check('A:tgpanel:noRawHelpCircle', ct.noRawHelpCircle)

  // 反向变异 1：把 button 换回 span（旧实现的根形态）
  const legacySpan = rH.body.replace(/(["'])button\1/g, '$1span$1')
  check('A:reverse:改回 "span" 使 isButton 判红',
    legacySpan !== rH.body && contractHelpDot(legacySpan).isButton === false)

  // 反向变异 2：删掉 aria-expanded
  const legacyNoAria = rH.body.replace(/["']aria-expanded["']\s*:\s*open\s*,?/, '')
  check('A:reverse:删掉 aria-expanded 判红',
    legacyNoAria !== rH.body && contractHelpDot(legacyNoAria).hasAriaExpanded === false)

  // 反向变异 3：浮层 testid 改成固定串（多实例会撞车）
  const legacyTipId = rH.body.split('${testId}-tip').join('help-tip')
  check('A:reverse:浮层 testid 固定串使 tooltipTestId 判红',
    legacyTipId !== rH.body && contractHelpDot(legacyTipId).tooltipTestId === false)

  // 反向变异 4：回到 role="note" + title（点击无反应的旧形态）
  const legacyNote = rH.body +
    '\nconst __mut = { "role": "note", "title": text }'
  check('A:reverse:装回 role=note/title 使 noTitleOnly 判红',
    contractHelpDot(legacyNote).noTitleOnly === false)

  evidence('bug928_module_contract.json', { helpdot: ch, tgpanel: ct })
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

/* ---------------- B. 真 DOM ---------------- */

/** 读一处 `?` 的状态：元素形态、aria-expanded、浮层是否在、浮层几何。 */
const probe = (testId) => {
  const btn = document.querySelector(`[data-testid="${testId}"]`)
  const tip = document.querySelector(`[data-testid="${testId}-tip"]`)
  if (!btn) return { exists: false }
  const br = btn.getBoundingClientRect()
  let tipGeo = null
  if (tip) {
    const tr = tip.getBoundingClientRect()
    const body = document.querySelector('[data-testid="tg-filter-cache-body"]')
    const bRect = body ? body.getBoundingClientRect() : null
    tipGeo = {
      text: (tip.textContent || '').trim(),
      w: Math.round(tr.width),
      h: Math.round(tr.height),
      // 浮层必须在视口内（position: fixed + 夹取），且不被滚动体裁切
      inViewport: tr.left >= -1 && tr.top >= -1 &&
        tr.right <= window.innerWidth + 1 && tr.bottom <= window.innerHeight + 1,
      // 若浮层在弹窗滚动体内，超出 body 边界即视为被裁切
      insideBodyOverflow: bRect
        ? tr.top >= bRect.top - 1 && tr.bottom <= bRect.bottom + 1
        : null,
      position: getComputedStyle(tip).position,
      role: tip.getAttribute('role'),
    }
  }
  return {
    exists: true,
    tag: btn.tagName,
    ariaExpanded: btn.getAttribute('aria-expanded'),
    dataOpen: btn.getAttribute('data-open'),
    hasTitleAttr: btn.hasAttribute('title'),
    ariaLabel: btn.getAttribute('aria-label') || '',
    w: Math.round(br.width),
    h: Math.round(br.height),
    tip: tipGeo,
  }
}

async function segmentB(page) {
  console.log('\n[B] CDP 真弹窗：三处 ? 点了必须有提示')
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-season-row"]'),
    { timeout: 20000, intervalMs: 200 }).catch(() => {})
  // 把滚动体贴到底，保证三处 `?` 都在渲染树里
  await page.evaluate(() => {
    const body = document.querySelector('[data-testid="tg-filter-cache-body"]')
    if (body) body.scrollTop = body.scrollHeight
  })
  await new Promise((r) => setTimeout(r, 300))

  const seen = {}
  for (const id of DOTS) {
    // 真实用户只会点「看得见的 ?」：先把目标按钮滚进滚动体可视区再点
    await page.evaluate((t) => {
      const el = document.querySelector(`[data-testid="${t}"]`)
      const body = document.querySelector('[data-testid="tg-filter-cache-body"]')
      if (!el || !body) return
      const r = el.getBoundingClientRect()
      const b = body.getBoundingClientRect()
      if (r.top < b.top || r.bottom > b.bottom) body.scrollTop += r.top - b.top - 40
    }, id)
    await new Promise((r) => setTimeout(r, 200))

    const before = await page.evaluate(probe, id)
    check(`B:${id} 在位`, before.exists === true, JSON.stringify(before))
    check(`B:${id} 是 <button>（可点击，不是 span+title）`, before.tag === 'BUTTON', before.tag)
    check(`B:${id} 初始未展开且无浮层`,
      before.ariaExpanded === 'false' && before.tip === null,
      `aria-expanded=${before.ariaExpanded} tip=${before.tip === null ? 'none' : 'present'}`)
    check(`B:${id} 有 aria-label（读屏也有说明）`, before.ariaLabel.length > 0,
      before.ariaLabel.slice(0, 40))

    await page.evaluate((t) => {
      document.querySelector(`[data-testid="${t}"]`).click()
    }, id)
    await page.waitForFunction(
      (t) => !!document.querySelector(`[data-testid="${t}-tip"]`),
      { timeout: 5000, intervalMs: 100, args: [id] }).catch(() => {})
    const open = await page.evaluate(probe, id)
    check(`B:★ ${id} 点击 ⇒ 浮层出现`, !!open.tip, JSON.stringify(open.tip))
    check(`B:${id} 浮层文本非空（有说明就必须看得见）`, (open.tip?.text || '').length > 0,
      (open.tip?.text || '').slice(0, 60))
    check(`B:${id} aria-expanded=true 且 data-open=true`,
      open.ariaExpanded === 'true' && open.dataOpen === 'true',
      `aria-expanded=${open.ariaExpanded} data-open=${open.dataOpen}`)
    check(`B:${id} 浮层 role=tooltip`, open.tip?.role === 'tooltip', open.tip?.role)
    check(`B:${id} 浮层 position=fixed（不被滚动体裁切）`,
      open.tip?.position === 'fixed', open.tip?.position)
    check(`B:${id} 浮层在视口内`, open.tip?.inViewport === true, JSON.stringify(open.tip))
    check(`B:${id} 浮层有实际尺寸`, (open.tip?.w || 0) >= 120 && (open.tip?.h || 0) >= 20,
      `${open.tip?.w}x${open.tip?.h}`)
    seen[id] = { before, open }

    // Esc 关闭
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await new Promise((r) => setTimeout(r, 200))
    const closed = await page.evaluate(probe, id)
    check(`B:${id} Esc ⇒ 关闭`, closed.exists === true && closed.tip === null &&
      closed.ariaExpanded === 'false',
      `exists=${closed.exists} tip=${closed.tip === null ? 'none' : 'present'} aria-expanded=${closed.ariaExpanded}`)
    // Esc 只关浮层，不得连带关掉承载它的弹窗（实测不抢捕获阶段就会整个弹窗消失）
    const dialogAlive = await page.evaluate(
      () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))
    check(`B:${id} Esc 只关浮层，弹窗仍在`, dialogAlive === true)

    // 点外面关闭
    await page.evaluate((t) => {
      document.querySelector(`[data-testid="${t}"]`).click()
    }, id)
    await page.waitForFunction(
      (t) => !!document.querySelector(`[data-testid="${t}-tip"]`),
      { timeout: 5000, intervalMs: 100, args: [id] }).catch(() => {})
    await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
      dlg?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    await new Promise((r) => setTimeout(r, 200))
    const outside = await page.evaluate(probe, id)
    check(`B:${id} 点浮层外面 ⇒ 关闭`, outside.tip === null && outside.ariaExpanded === 'false',
      `tip=${outside.tip === null ? 'none' : 'present'}`)
  }

  // 证据截图：季行 `?` 打开态
  await page.evaluate((t) => {
    document.querySelector(`[data-testid="${t}"]`).click()
  }, DOTS[1])
  await page.waitForFunction(
    (t) => !!document.querySelector(`[data-testid="${t}-tip"]`),
    { timeout: 5000, intervalMs: 100, args: [DOTS[1]] }).catch(() => {})
  const shot = path.join(SHOTS, 'bug928_help_dot_tip.png')
  await page.screenshot(shot)
  console.log(`  screenshot -> ${shot}`)
  evidence('bug928_dom.json', seen)
  return seen
}

/* ---------------- C. 反向变异 ---------------- */

async function segmentC(page) {
  console.log('\n[C] 真 DOM 反向变异：谓词必须有牙')
  const id = DOTS[1]
  const predicate = async () => {
    const p = await page.evaluate(probe, id)
    return { ok: !!p.tip && (p.tip.text || '').length > 0, p }
  }
  // 截图后浮层仍是打开态
  const green = await predicate()
  check('C:基线:打开态浮层谓词为真', green.ok === true, JSON.stringify(green.p?.tip))

  // 变异 1：把浮层从 DOM 摘掉（模拟旧实现「点了没反应」）
  await page.evaluate((t) => {
    const tip = document.querySelector(`[data-testid="${t}-tip"]`)
    if (tip) { tip.dataset.parked = '1'; tip.remove() }
  }, id)
  const gone = await predicate()
  check('C:摘掉浮层 ⇒ 谓词判红', gone.ok === false, JSON.stringify(gone.p?.tip))

  // 把浮层放回去（用 parked 备份重建一个等价节点，避免自伤 React 后续 diff 崩溃）
  await page.evaluate((t) => {
    const btn = document.querySelector(`[data-testid="${t}"]`)
    const span = document.createElement('span')
    span.setAttribute('role', 'tooltip')
    span.setAttribute('data-testid', `${t}-tip`)
    span.style.position = 'fixed'
    span.textContent = 'restored'
    document.body.appendChild(span)
    if (btn) btn.setAttribute('aria-expanded', 'true')
  }, id)
  const back = await predicate()
  check('C:放回等价浮层 ⇒ 谓词复绿', back.ok === true, JSON.stringify(back.p?.tip))

  // 变异 2：把 aria-expanded 改回 false（承诺与状态不一致也必须被抓到）
  await page.evaluate((t) => {
    document.querySelector(`[data-testid="${t}"]`)?.setAttribute('aria-expanded', 'false')
  }, id)
  const ariaOff = await page.evaluate((t) => {
    const btn = document.querySelector(`[data-testid="${t}"]`)
    const tip = document.querySelector(`[data-testid="${t}-tip"]`)
    return { consistent: btn.getAttribute('aria-expanded') === 'true' && !!tip }
  }, id)
  check('C:aria-expanded 与浮层不一致 ⇒ 一致性谓词判红',
    ariaOff.consistent === false, JSON.stringify(ariaOff))

  // 清理注入节点，避免影响后续脚本观感
  await page.evaluate((t) => {
    document.querySelector(`[data-testid="${t}-tip"]`)?.remove()
    const btn = document.querySelector(`[data-testid="${t}"]`)
    if (btn) btn.setAttribute('aria-expanded', 'false')
  }, id)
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
      evidence('bug928_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    const snap = await segmentB(page)
    await segmentC(page)
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug928_verdict.json', {
      verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows, dots: Object.keys(snap),
    })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug928_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
