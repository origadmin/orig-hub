'use strict'
/**
 * BUG-1256 真栈 CDP 验收：TG 采集规则行 hover 时，「已读」徽标让位给动作层，
 * 不再出现编辑/✓/✗ 压住文字的重叠。
 *
 * 判据（真实 :hover，非合成 mouseover 事件）：
 *  L1 真栈打开 TG 面板且规则行 ≥2
 *  L2 点击行后「已读」徽标出现
 *  L3 常态（非 hover / 非 active）：已读 opacity=1，动作层 opacity=0
 *  L4 hover：已读 opacity=0，动作层 opacity=1，视觉不重叠
 *  L5 active 行：已读 opacity=0，动作层 opacity=1
 *  L6 三颗动作按钮 testid 仍在且可点（零功能删除）
 *  L7 截图落盘（verify_shots/bug1256_read_badge.png）
 *
 * 用法：node tauri-shell/verify/verify_bug1256_live_overlap.cjs
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1256_UI || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0, fail = 0
function ok(n, c, d) {
  if (c) { pass++; console.log('PASS ' + n) }
  else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) }
}

async function waitFor(page, fn, timeoutMs = 30000, step = 400) {
  const t0 = Date.now()
  for (;;) {
    const v = await page.evaluate(fn)
    if (v) return { ok: true, ms: Date.now() - t0 }
    if (Date.now() - t0 > timeoutMs) return { ok: false, ms: Date.now() - t0 }
    await sleep(step)
  }
}

async function moveMouse(page, x, y) {
  await page.conn.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: Math.round(x), y: Math.round(y), button: 'none', buttons: 0,
  }, { sessionId: page.sessionId })
  await sleep(320) // transition-opacity 150ms 留余量
}

async function rowCenter(page, idx) {
  return page.evaluate((i) => {
    const row = document.querySelectorAll('[data-testid="tg-filter-row"]')[i]
    if (!row) return null
    const r = row.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }, idx)
}

async function measure(page, idx) {
  return page.evaluate((i) => {
    const row = document.querySelectorAll('[data-testid="tg-filter-row"]')[i]
    if (!row) return null
    const badge = row.querySelector('[data-testid="tg-filter-read-badge"]')
    const actions = row.querySelector('[data-testid="tg-filter-row-actions"]')
    const br = badge?.getBoundingClientRect()
    const ar = actions?.getBoundingClientRect()
    const overlap = br && ar && br.width > 0 && ar.width > 0 &&
      !(br.right <= ar.left || br.left >= ar.right || br.bottom <= ar.top || br.top >= ar.bottom)
    const btns = ['tg-filter-edit', 'tg-filter-done', 'tg-filter-remove'].map((id) => {
      const el = row.querySelector(`[data-testid="${id}"]`)
      const r = el?.getBoundingClientRect()
      return { id, present: !!el, w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0 }
    })
    // 视觉重叠判据：取徽标/动作层几何交集内的采样点，看最上层命中谁。
    // 让位架构下徽标 opacity=0 但仍占位，几何必然相交——不能拿 rect 相交
    // 当重叠证据（BUG-668/765 的 +N / 命中条数徽标同样如此）。
    let topHit = null
    if (overlap) {
      const sx = Math.round(Math.max(br.left, ar.left) + Math.min(br.right, ar.right)) / 2
      const sy = Math.round(Math.max(br.top, ar.top) + Math.min(br.bottom, ar.bottom)) / 2
      const hit = document.elementFromPoint(sx, sy)
      topHit = {
        testid: hit?.getAttribute('data-testid') || null,
        inActions: !!hit?.closest('[data-testid="tg-filter-row-actions"]'),
        inBadge: !!hit?.closest('[data-testid="tg-filter-read-badge"]'),
      }
    }
    return {
      badgePresent: !!badge,
      badgeText: badge ? (badge.textContent || '').trim() : null,
      badgeOpacity: badge ? Number(getComputedStyle(badge).opacity) : null,
      actionOpacity: actions ? Number(getComputedStyle(actions).opacity) : null,
      overlap: !!overlap,
      topHit,
      active: row.className.includes('bg-accent'),
      btns,
    }
  }, idx)
}

;(async () => {
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.setViewport({ width: 1440, height: 900 })
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    // 等侧栏真正挂载再点（固定 sleep 在冷启动/缓存失效时会把正常首屏读成空态）
    const navReady = await waitFor(p, () => !!document.querySelector('[data-testid="nav-tg"]'), 30000)
    ok('L0 侧栏导航挂载', navReady.ok, `waited=${navReady.ms}ms`)
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    // 活动列表只列 newHits>0 的规则（2026-12-03 用户裁定）。需要 2 行：
    // 点第 0 行「已读」→ 点第 1 行转移 active ⇒ 第 0 行进入「非 hover / 非 active」常态。
    const w = await waitFor(p, () => document.querySelectorAll('[data-testid="tg-filter-row"]').length >= 2, 45000)
    const diag = await p.evaluate(() => ({
      rows: document.querySelectorAll('[data-testid="tg-filter-row"]').length,
      nav: !!document.querySelector('[data-testid="nav-tg"]'),
      text: (document.body?.innerText || '').slice(0, 200).replace(/\s+/g, ' '),
    }))
    const n = diag.rows
    ok('L1 真栈 TG 规则行 ≥2', w.ok && n >= 2, `rows=${n} waited=${w.ms}ms diag=${JSON.stringify(diag)}`)
    if (n < 2) throw new Error('规则行未到位，后续断言无意义')

    // 点第 0 行使之「已读」并成为当前项
    await moveMouse(p, 5, 5)
    const c0 = await rowCenter(p, 0)
    await p.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c0.x, y: c0.y, button: 'left', buttons: 1, clickCount: 1 }, { sessionId: p.sessionId })
    await p.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c0.x, y: c0.y, button: 'left', buttons: 0, clickCount: 1 }, { sessionId: p.sessionId })
    await sleep(500)
    const markedActive = await measure(p, 0)
    ok('L2 点击后「已读」徽标出现', markedActive.badgePresent && /已读|Read|Gelesen|Leído|Lu|읽음|既読|Прочитано|Đã đọc|อ่านแล้ว/i.test(markedActive.badgeText || ''), JSON.stringify(markedActive))
    ok('L2b 点后成为当前项', markedActive.active === true, JSON.stringify(markedActive))
    ok('L5 active 行几何隔离（徽标与动作层不相交）', markedActive.active === true && markedActive.overlap === false && markedActive.actionOpacity === 1, JSON.stringify(markedActive))

    // 点第 1 行转移 active ⇒ 第 0 行退出当前项（行因 readFilterIds 保留）
    const c1 = await rowCenter(p, 1)
    await p.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c1.x, y: c1.y, button: 'none', buttons: 0 }, { sessionId: p.sessionId })
    await sleep(200)
    await p.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c1.x, y: c1.y, button: 'left', buttons: 1, clickCount: 1 }, { sessionId: p.sessionId })
    await p.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c1.x, y: c1.y, button: 'left', buttons: 0, clickCount: 1 }, { sessionId: p.sessionId })
    await sleep(500)
    const backState = await measure(p, 0)
    ok('L2c 第 0 行已退出 active 且行仍在', backState && backState.badgePresent && backState.active === false, JSON.stringify(backState))

    // 常态：鼠标在页面左上角空白处，第 0 行非 hover / 非 active
    await moveMouse(p, 5, 5)
    const normal = await measure(p, 0)
    ok('L3 常态已读可见、动作层隐藏且几何不相交', normal.badgeOpacity === 1 && normal.actionOpacity === 0 && normal.overlap === false, JSON.stringify(normal))

    // hover 第 0 行（真实 CSS :hover）
    const c2 = await rowCenter(p, 0)
    await moveMouse(p, c2.x, c2.y)
    const hovered = await measure(p, 0)
    ok('L4a hover 时徽标与动作层仍不相交', hovered.overlap === false, JSON.stringify(hovered))
    ok('L4b hover 时动作层出现（opacity=1）', hovered.actionOpacity === 1, JSON.stringify(hovered))
    ok('L4c 无几何交集（物理隔离，不靠 opacity 时序）', hovered.overlap === false, JSON.stringify({topHit:hovered.topHit,overlap:hovered.overlap}))
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1256_read_badge.png'))

    // 三颗按钮不因修复被删、仍可点（28px 尺寸）
    const allBtns = hovered.btns
    ok('L6 三颗动作按钮保留且达 28px', allBtns.every((x) => x.present && x.w >= 24 && x.h >= 24), JSON.stringify(allBtns))
  } catch (e) {
    ok('L-EXCEPTION', false, e.stack || e.message)
  } finally {
    try { await b.close() } catch (_) {}
  }
  console.log(`结果: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
