'use strict'
/**
 * BUG-1241 验收：剧集详情常驻「工具+菜单」行 ≤ 2；本集动作收进「更多」，
 * 展开后全部动作仍可达（不是删除功能）。
 *
 * 判据（真栈 CDP，testid 驱动）：
 *  L1 详情打开；L2 默认仅 ≤2 条常驻含按钮横行；
 *  L3 本集动作条默认 display:none（折叠）；
 *  L4 点「更多操作」后动作条 display:flex 且按钮可见；
 *  L5 再点收起恢复；
 *  L6 既有按钮 testid 仍全在 DOM（零功能删除）。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1241_UI || 'http://127.0.0.1:5180/'

let pass = 0, fail = 0
function ok(n, c, d) {
  if (c) { pass++; console.log('PASS ' + n) }
  else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) }
}

;(async () => {
  const b = await cdp.launch()
  const p = await b.newPage()
  try {
    await p.goto(UI, { waitUntil: 'domcontentloaded' })
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 1300))
    const opened = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="series-card"]')
      if (!el || el.offsetParent === null) return false
      el.click(); return true
    })
    ok('L1 剧集详情打开', opened)
    await new Promise((r) => setTimeout(r, 1200))

    // 口径：用户「工具+菜单」= 含 ≥2 颗按钮的常驻动作横行（真栈几何见 BUG-1241）。
    // 单颗「更多操作」toggle 属内容区入口（BUG-350 裁定：头部不混操作控件），不算工具带。
    const rows = await p.evaluate(() => {
      const ids = ['context-bar', 'series-actions-row', 'episode-action-secondary', 'episode-source-primary-row']
      return ids.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`)
        const disp = el ? getComputedStyle(el).display : 'missing'
        // 真实可见性：父级 display:none 时子按钮 getClientRects().length === 0
        const btns = el ? Array.from(el.querySelectorAll('button')).filter((x) => x.getClientRects().length > 0).length : 0
        const visible = disp !== 'none' && disp !== 'missing'
        return { id, disp, visible, btns, stands: visible && btns > 0 }
      })
    })
    // BUG-1259 覆盖 BUG-1241：来源行「预览 / 展开」是内容查看动作，必须常驻，
    // 不占本集二级工具条的 2 行预算；其余常驻含按钮横行仍 ≤2。
    const standing = rows.filter((r) => r.stands && r.id !== 'episode-source-primary-row')
    ok('L2 常驻含按钮横行 ≤2（来源行查看动作例外）', standing.length <= 2, JSON.stringify(rows))
    const sec = rows.find((r) => r.id === 'episode-action-secondary')
    ok('L3 本集动作条默认折叠', sec && sec.disp === 'none', JSON.stringify(sec))

    // 展开
    const toggle = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-actions-toggle"]')
      if (!el || el.offsetParent === null) return false
      el.click(); return true
    })
    ok('L4a 更多操作按钮可见可点', toggle)
    await new Promise((r) => setTimeout(r, 500))
    const expanded = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-action-secondary"]')
      const gotoBtn = document.querySelector('[data-testid="episode-goto-item"]')
      return {
        disp: el ? getComputedStyle(el).display : 'missing',
        collapsed: el?.getAttribute('data-collapsed'),
        gotoVisible: gotoBtn ? getComputedStyle(gotoBtn).display !== 'none' : false,
        aria: document.querySelector('[data-testid="episode-actions-toggle"]')?.getAttribute('aria-expanded'),
      }
    })
    ok('L4b 展开后动作条可见', expanded.disp === 'flex' && expanded.collapsed === '0' && expanded.aria === 'true', JSON.stringify(expanded))
    ok('L4c 展开后动作按钮可点', expanded.gotoVisible, JSON.stringify(expanded))

    // 收起
    await p.evaluate(() => document.querySelector('[data-testid="episode-actions-toggle"]')?.click())
    await new Promise((r) => setTimeout(r, 400))
    const collapsed = await p.evaluate(() => ({
      disp: getComputedStyle(document.querySelector('[data-testid="episode-action-secondary"]')).display,
      aria: document.querySelector('[data-testid="episode-actions-toggle"]')?.getAttribute('aria-expanded'),
    }))
    ok('L5 可收起', collapsed.disp === 'none' && collapsed.aria === 'false', JSON.stringify(collapsed))
    const srcInline = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-inline-actions"]')
      return el ? { disp: getComputedStyle(el).display, collapsed: el.getAttribute('data-collapsed') } : null
    })
    // BUG-1259 覆盖 BUG-1241：来源行的「预览 / 展开」是内容查看动作，不是本集二级工具；
    // 全局动作条收起时它仍必须可见，否则主版本卡就是「无内容展示」。
    ok('L5b 来源行查看动作默认可见（BUG-1259）', srcInline && srcInline.disp === 'flex' && srcInline.collapsed === '0', JSON.stringify(srcInline))

    const ids = await p.evaluate(() => ['episode-goto-item','episode-move-up','episode-move-down','episode-remove']
      .filter((id) => !document.querySelector(`[data-testid="${id}"]`)))
    ok('L6 全部动作 testid 保留（零功能删除）', ids.length === 0, 'missing=' + ids.join(','))
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1241_toolbar_rows.png'))
  } catch (e) {
    ok('L-EXCEPTION', false, e.message)
  } finally {
    try { await b.close() } catch (_) {}
  }
  console.log(`结果: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
