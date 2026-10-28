'use strict'
/**
 * BUG-507 验收：左栏只剩 2 个次 TAB，监控上移到 root 标题右上角。
 *
 * 用户裁定（2026-10-29）：
 *   「监控可以放右上角最root标题. 这是一个方案. 频道也可以使用别的方案.
 *     次TAB可以留2个,结果你给我弄的什么乱七八糟.」
 *
 * 本脚本证明**结构事实**，不证明「代码看起来改了」：
 *   ① 左栏（aside 内）恰好 2 个 section，id 只允许 filter / channels；
 *      不存在 `tg-section-monitor`（监控不是次 TAB）。
 *   ② root 标题（context-bar）里有 `tg-monitor-menu`，可见可点。
 *   ③ 点开后 `tg-monitor-list` 出现在 `body` 下而不在 `aside` 里 —— 监控不是
 *      左栏的子节；行数 > 0 且每行有可用 Switch（写面没丢）。
 *   ④ 底栏（BUG-508 同批）：高度 32、零溢出、状态串单行。
 *
 * 变异对照（禁恒绿）：`--mutation`
 *   a) 把 `tg-monitor-menu` 藏掉（复现「入口不在 root 标题」）⇒ ② 必败；
 *   b) 往 aside 里注入第三个 section（复现「监控又在左栏」）⇒ ① 必败；
 *   c) 强行给状态串换行（复现 BUG-508 的破版）⇒ ④ 必败。
 *
 * 用法：node tauri-shell/verify/accept_tg_rail_two_tabs_507.cjs [--mutation]
 */
const path = require('path')
const os = require('os')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const MUTATE = process.argv.includes('--mutation')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(4500)
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-tg"]')?.click()
    })
    await sleep(2500)

    // ── ① 左栏节数 = 2 ──
    const rail = await page.evaluate(() => {
      /*
       * 不能写 `document.querySelector('aside')` —— 外壳一级导航也是 <aside>，
       * 选错容器会得到 ids=[]，于是「恰好 2 节」这条**恒假**（第一版就是这么失败的）。
       * 从左栏自己的节往上找最近的 aside 才是这栏。
       */
      const a = document.querySelector('#tg-section-filter')?.closest('aside') ?? null
      if (!a) return null
      // 不能被 `:scope > div > section` 这种层级猜测绑死（布局层会动），
      // 直接取 aside 里所有带 tg-section-* id 的节点 —— 那才是「次 TAB」本身。
      const secs = Array.from(a.querySelectorAll('[id^="tg-section-"]'))
      return {
        ids: secs.map((s) => s.id),
        hasMonitor: secs.some((s) => s.id === 'tg-section-monitor'),
        // 顺带记录节头文字，用于人读对照（断言不依赖文案）
        titles: secs.map((s) => (s.querySelector('h3')?.innerText || '').trim()),
      }
    })
    check(
      '507-① 左栏恰好 2 个次 TAB（id 只有 filter / channels）',
      !!rail &&
        rail.ids.length === 2 &&
        rail.ids.every((id) => id === 'tg-section-filter' || id === 'tg-section-channels'),
      JSON.stringify(rail),
    )
    check('507-①b 左栏内不存在 tg-section-monitor', !!rail && !rail.hasMonitor, JSON.stringify(rail?.ids))

    // ── ② root 标题里的监控入口 ──
    const entry = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="context-bar"]')
      const btn = bar ? bar.querySelector('[data-testid="tg-monitor-menu"]') : null
      if (!btn) return { inBar: false }
      const r = btn.getBoundingClientRect()
      return {
        inBar: true,
        visible: r.width > 0 && r.height > 0,
        expanded: btn.getAttribute('aria-expanded'),
        right: Math.round(r.right),
      }
    })
    check(
      '507-② 监控入口在 root 标题右槽且可见',
      entry.inBar && entry.visible,
      JSON.stringify(entry),
    )

    // ── ③ 面板在 body 下，不在 aside 里；行与写面都在 ──
    await page.evaluate(() => {
      document.querySelector('[data-testid="tg-monitor-menu"]')?.click()
    })
    await sleep(1200)
    const panel = await page.evaluate(() => {
      const list = document.querySelector('[data-testid="tg-monitor-list"]')
      const railEl = document.querySelector('#tg-section-filter')?.closest('aside') ?? null
      const inAside = !!(railEl && railEl.querySelector('[data-testid="tg-monitor-list"]'))
      const rows = document.querySelectorAll('[data-testid="tg-monitor-row"]').length
      const slots = document.querySelectorAll('[data-testid="tg-monitor-row-switch-slot"]')
      let usable = 0
      slots.forEach((s) => {
        const sw = s.querySelector('button, [role="switch"], input')
        const r = s.getBoundingClientRect()
        if (sw && r.width > 0 && r.height > 0 && !sw.disabled) usable += 1
      })
      const r = list ? list.getBoundingClientRect() : null
      return {
        found: !!list,
        inAside,
        parentIsBody: list ? list.closest('aside') === null : null,
        rows,
        slots: slots.length,
        usable,
        rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) } : null,
      }
    })
    check(
      '507-③ 监控列表挂在 body 下（不是左栏子节）',
      panel.found && !panel.inAside && panel.parentIsBody === true,
      JSON.stringify(panel),
    )
    check(
      '507-③b 面板内行数与可用写面一致（rows = usable switches）',
      panel.rows > 0 && panel.usable === panel.rows,
      `rows=${panel.rows} slots=${panel.slots} usable=${panel.usable}`,
    )

    // ── ④ 底栏：定高单行、零溢出（BUG-508） ──
    const bar = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="statusbar"]')
      if (!f) return null
      const fr = f.getBoundingClientRect()
      const over = []
      f.querySelectorAll('*').forEach((n) => {
        const b = n.getBoundingClientRect()
        if (b.width === 0 && b.height === 0) return
        if (b.bottom > fr.bottom + 0.5 || b.top < fr.top - 0.5) {
          over.push({
            tag: n.tagName,
            txt: (n.innerText || '').trim().slice(0, 20),
            top: Math.round(b.top),
            bottom: Math.round(b.bottom),
          })
        }
      })
      const first = f.querySelector('span')
      return {
        h: Math.round(fr.height),
        over: over.slice(0, 4),
        firstSpanH: first ? Math.round(first.scrollHeight) : null,
        text: (first?.innerText || '').replace(/\s+/g, ' ').slice(0, 40),
      }
    })
    check(
      '508-① 底栏高度 = 32 且无任何后代溢出',
      !!bar && bar.h === 32 && bar.over.length === 0,
      JSON.stringify(bar),
    )
    check(
      '508-② 状态串单行（scrollHeight ≤ 20，不换行）',
      !!bar && bar.firstSpanH !== null && bar.firstSpanH <= 20,
      `firstSpanH=${bar?.firstSpanH} text=${JSON.stringify(bar?.text)}`,
    )

    if (MUTATE) {
      await page.evaluate(() => {
        // a) 入口不在 root 标题
        const btn = document.querySelector('[data-testid="tg-monitor-menu"]')
        if (btn) btn.style.display = 'none'
        // b) 监控又变成左栏第三节
        const aside = document.querySelector('#tg-section-filter')?.closest('aside') ?? null
        if (aside) {
          const fake = document.createElement('section')
          fake.id = 'tg-section-monitor'
          aside.appendChild(fake)
        }
        // c) 状态串换行（无 nowrap + 窄容器）
        const f = document.querySelector('[data-testid="statusbar"]')
        const span = f ? f.querySelector('span') : null
        if (span) {
          span.style.whiteSpace = 'normal'
          span.style.width = '40px'
        }
      })
      await sleep(400)
      const after = await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="tg-monitor-menu"]')
        const r = btn ? btn.getBoundingClientRect() : { width: 0, height: 0 }
        const a = document.querySelector('#tg-section-filter')?.closest('aside') ?? null
        const secs = a ? Array.from(a.querySelectorAll('[id^="tg-section-"]')).map((s) => s.id) : []
        const f = document.querySelector('[data-testid="statusbar"]')
        const fr = f.getBoundingClientRect()
        const over = []
        f.querySelectorAll('*').forEach((n) => {
          const b = n.getBoundingClientRect()
          if (b.bottom > fr.bottom + 0.5) over.push(n.tagName)
        })
        return {
          btnVisible: r.width > 0 && r.height > 0,
          secs,
          overflow: over.length,
        }
      })
      const mutationKilled =
        after.btnVisible === false || after.secs.length !== 2 || after.overflow > 0
      check(
        '507-变异：藏掉入口 / 塞回左栏 / 强制换行后，至少一条断言必败',
        mutationKilled,
        JSON.stringify(after),
      )
    }

    const fatals = page.pageErrors ? page.pageErrors() : []
    check('无未捕获页面异常', fatals.length === 0, fatals.slice(0, 2).join(' | ') || 'none')

    const shot = path.join(
      os.tmpdir(),
      `bug507-rail-two-tabs-${MUTATE ? 'mutation' : 'fixed'}.png`,
    )
    await page.screenshot(shot)
    console.log(`  [shot] ${shot}`)
  } finally {
    await browser.close()
  }

  const pass = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${pass}，FAIL ${checks.length - pass}`)
  process.exit(pass === checks.length ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
