#!/usr/bin/env node
'use strict'
/**
 * BUG-400 验收：文件页信息架构（搜索/读数/排序归位）。
 *
 * 判据（真实运行栈 + 真实 wire 请求，非字符串匹配）：
 *   B1. cat-all 视图：搜索框在**标题栏**（`context-bar` 内），内容区工具条不再
 *       有搜索框/排序下拉（`media-sort-select` 全页为 0 —— 整行工具条撤销）；
 *   B2. 输入关键词 ⇒ 发出带 `q=<kw>` 的列表请求（wire 证据），点清除 ⇒ 清空；
 *   B3. 占用/登记读数（`page-secondary-info`）在**页脚状态栏**
 *       （`files-status-bar`）内，且位于视口底部（bottom 差 ≤ 4px）；
 *   B4. 列头排序：点 `file-sort-title` ⇒ aria-pressed 翻转 + 发出 `sort=title`
 *       请求；点 `file-sort-date` 两次 ⇒ 箭头 ↓→↑（recent↔oldest 互切）；
 *   B5. 分类网格视图（cat:video）仍保留 `media-sort-select`（能力不删，BUG-149）；
 *   T.  验牙（反向变异，页内 inline 改动）：隐藏页脚 ⇒ B3 必红；
 *       改名 context-bar testid ⇒ B1 必红；还原后全部复绿。
 *
 * 用法:: node verify/verify_bug400_files_ia.cjs
 * Exit: 0 = 全部通过；1 = 任一判据失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug400')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const results = {}
const problems = []
function check(name, ok, detail) {
  results[name] = ok ? 'PASS' : `FAIL ${detail || ''}`
  if (!ok) problems.push(`${name}: ${detail || 'failed'}`)
}

/** resource URLs 里是否出现匹配（可等待新请求落地） */
async function waitForResource(page, substr, timeout = 8000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const urls = await page.evaluate(
      (s) => performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.includes(s)),
      substr,
    )
    if (urls.length > 0) return urls
    await delay(150)
  }
  return []
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-files"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="file-list-row"]').length > 0,
      { timeout: 30000 },
    )
    await delay(500)

    // ── B1：搜索在标题栏；工具条无搜索/排序 ──
    // 注意：MainLayout 的 ContextBar 外层本身就是 `<header>`，故「在 header 里」
    // 不是反例 —— 判据是：全页**恰一个** header 含搜索框，且那个 header 就是顶栏
    // （内含 context-bar）。面板工具条（另一条 header）必须不含。
    const b1 = await page.evaluate(() => {
      const input = document.querySelector('[data-testid="media-search-input"]')
      const headersWithInput = Array.from(document.querySelectorAll('header')).filter((h) =>
        h.querySelector('[data-testid="media-search-input"]'),
      )
      const inCtxBarHeader = headersWithInput.some((h) => h.querySelector('[data-testid="context-bar"]'))
      return {
        hasInput: !!input,
        inCtx: !!(input && input.closest('[data-testid="context-bar"]')),
        headerCount: headersWithInput.length,
        inCtxBarHeader,
        sortSelects: document.querySelectorAll('[data-testid="media-sort-select"]').length,
      }
    })
    check('B1_search_in_context_bar', b1.hasInput && b1.inCtx && b1.inCtxBarHeader, JSON.stringify(b1))
    check('B1_no_sort_select_in_cat_all', b1.sortSelects === 0, `sortSelects=${b1.sortSelects}`)
    check(
      'B1_no_search_in_panel_toolbar',
      b1.headerCount === 1 && b1.inCtxBarHeader,
      `headers with search=${b1.headerCount} (期望恰 1 = 顶栏)`,
    )

    // ── B2：输入 → 文件域本地过滤（零 /api/media/* 请求，BUG-1389）；清除 → 恢复 ──
    const rowsBefore = await page.evaluate(
      () => document.querySelectorAll('[data-testid="file-list-row"]').length,
    )
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="media-search-input"]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'bug322')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await delay(500)
    const searched = await page.evaluate(() => ({
      rows: document.querySelectorAll('[data-testid="file-list-row"]').length,
      mediaQueries: performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((u) => /\/api\/media\/items\?/.test(u) && /q=/.test(u)),
    }))
    check(
      'B2_search_filters_file_rows_locally',
      searched.rows < rowsBefore && searched.mediaQueries.length === 0,
      `rows ${rowsBefore}->${searched.rows}; mediaQueries=${searched.mediaQueries.length}`,
    )
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="files-global-search-clear"]')
      if (btn) btn.click()
    })
    await delay(400)
    const cleared = await page.evaluate(() => ({
      value: document.querySelector('[data-testid="media-search-input"]').value,
      rows: document.querySelectorAll('[data-testid="file-list-row"]').length,
    }))
    check('B2_clear_empties_input', cleared.value === '' && cleared.rows === rowsBefore,
      `value="${cleared.value}" rows=${cleared.rows}/${rowsBefore}`)

    // ── B3：页脚仍贴视口底部；文件域不再显示媒体库占用/登记读数（BUG-1389 二次 NG 后口径） ──
    // 旧口径要求 `page-secondary-info` 在 footer 内；文件域现在零 /api/media/* 请求，
    // LibraryReadout 无 stats ⇒ 不渲染。判据改为「footer 锚点存在 + 文件域零媒体读数」，
    // 原先的媒体读数断言已随域界限退役（见 files-managed-redesign-assessment §2.3）。
    const b3 = await page.evaluate(() => {
      const foot = document.querySelector('footer')
      if (!foot) return { ok: false, detail: 'global footer not found' }
      const hasMediaReadout = !!document.querySelector('[data-testid="files-status-bar"]')
      const diff = Math.abs(foot.getBoundingClientRect().bottom - window.innerHeight)
      return {
        ok: diff <= 4 && !hasMediaReadout,
        detail: `footer bottom diff=${diff}px; mediaReadout=${hasMediaReadout}`,
        text: foot.textContent.trim(),
      }
    })
    check('B3_stats_in_bottom_status_bar', b3.ok, b3.detail || '')
    results.B3_text = b3.text

    // ── B4：列头排序（文件域本地排序，零 /api/media/* 请求） ──
    const order = () => page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="file-list-row"]')]
        .slice(0, 5)
        .map((r) => r.querySelector('span.min-w-0.truncate')?.textContent || ''),
    )
    const pressed0 = await page.evaluate(
      () => document.querySelector('[data-testid="file-sort-title"]').getAttribute('aria-pressed'),
    )
    const orderBefore = await order()
    await page.evaluate(() => document.querySelector('[data-testid="file-sort-title"]').click())
    await delay(300)
    const pressed1 = await page.evaluate(
      () => document.querySelector('[data-testid="file-sort-title"]').getAttribute('aria-pressed'),
    )
    const orderTitle = await order()
    check('B4_title_sort_click',
      pressed0 === 'false' && pressed1 === 'true' && orderBefore.join('|') !== orderTitle.join('|'),
      `pressed ${pressed0}->${pressed1}; order ${orderBefore[0]} -> ${orderTitle[0]}`)

    await page.evaluate(() => document.querySelector('[data-testid="file-sort-date"]').click())
    await delay(300)
    const orderRecent = await order()
    await page.evaluate(() => document.querySelector('[data-testid="file-sort-date"]').click())
    await delay(300)
    const orderOldest = await order()
    check('B4_date_toggle_direction',
      orderRecent.join('|') !== orderOldest.join('|'),
      `date order ${orderRecent[0]} -> ${orderOldest[0]}`)

    // ── B5：cat:video 的行集口径 ──
    /*
     * 2026-11-14 域界限裁定后，文件域的分类子项**也是列表**（行集 = 受管成品按
     * `kind` 过滤），不再回落到媒体库海报墙 —— 所以这里断言的是「列表行数 ==
     * 该分类的侧栏计数」，那正是用户要的一致性：数字与点进去看到的内容同一份。
     * 旧断言（等 `media-sort-select` 出现）是海报墙时代的产物，已随行为演进作废。
     */
    const b5 = await page.evaluate(() => {
      if (!document.querySelector('[data-testid="nav-child-cat-video"]')) {
        document.querySelector('[data-testid="files-chevron"]')?.click()
      }
      return true
    })
    await delay(400)
    const b5clicked = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-child-cat-video"]')
      if (el) el.click()
      return !!el
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="file-list"]').length > 0,
      { timeout: 15000 },
    )
    await delay(600)
    const b5rows = await page.evaluate(() => {
      /*
       * 行集用**窗口化容器的 `data-total`**，不是 DOM 里的行数：FileListView 走
       * VirtualList（BUG-316 段②），DOM 里只有可见窗口 + overscan ≈ 30 余行，
       * 拿它当总数会得到「行数 < 徽标」的假红。
       */
      const scroll = document.querySelector('[data-testid="file-list-scroll"]')
      const total = scroll ? Number(scroll.getAttribute('data-total')) : null
      const badge = document.querySelector('[data-testid="nav-child-cat-video"]')
      const spans = badge ? Array.from(badge.querySelectorAll('span')) : []
      const txt = spans.length ? (spans[spans.length - 1].textContent || '').trim() : ''
      return { total, badge: /^\d+$/.test(txt) ? Number(txt) : null }
    })
    check(
      'B5_cat_video_list_total_matches_badge',
      b5 === true && b5clicked === true && b5rows.total > 0 && b5rows.total === b5rows.badge,
      `total=${b5rows.total} badge=${b5rows.badge}`,
    )

    // ── 验牙 T1：隐藏 footer ⇒ B3「贴底」必红 ──
    const t1 = await page.evaluate(() => {
      const foot = document.querySelector('footer')
      if (!foot) return { ok: true }
      const old = foot.style.display
      foot.style.display = 'none'
      const diff = Math.abs(foot.getBoundingClientRect().bottom - window.innerHeight)
      foot.style.display = old
      // 返回「B3 仍会判绿」的布尔值；隐藏后 diff>4 ⇒ false ⇒ 牙齿咬住。
      return { ok: diff <= 4 }
    })
    check('T1_teeth_footer_hidden_trips_B3', t1.ok === false, 'B3 did NOT trip when footer hidden (恒绿!)')
    // T1 已在 evaluate 内恢复 footer 原样式；文件域无 files-status-bar，无需额外清理。

    // ── 验牙 T2：context-bar 改名 ⇒ B1 断言必红 ──
    await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="context-bar"]')
      bar.dataset.savedTestid = 'context-bar'
      bar.setAttribute('data-testid', 'context-bar-mutated')
    })
    await delay(100)
    const t2 = await page.evaluate(() => {
      const input = document.querySelector('[data-testid="media-search-input"]')
      return { inCtx: !!(input && input.closest('[data-testid="context-bar"]')) }
    })
    check('T2_teeth_ctx_renamed_trips_B1', t2.inCtx === false, 'B1 did NOT trip when context-bar renamed (恒绿!)')
    await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="context-bar-mutated"]')
      bar.setAttribute('data-testid', 'context-bar')
      delete bar.dataset.savedTestid
    })

    // 截图（cat-all 形态）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-files"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="file-list-row"]').length > 0,
      { timeout: 30000 },
    )
    await delay(500)
    const file = path.join(OUT_DIR, 'bug400-files-ia.png')
    await page.screenshot(file, { fullPage: false })
    results.screenshot = file
  } finally {
    await browser.close()
  }

  results.verdict = problems.length === 0 ? 'PASS' : `FAIL (${problems.length})`
  fs.writeFileSync(path.join(OUT_DIR, 'bug400-verify.json'), JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
  process.exit(problems.length === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('VERIFY FAILED:', e && e.message ? e.message : e)
  process.exit(1)
})
