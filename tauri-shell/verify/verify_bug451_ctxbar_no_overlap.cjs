'use strict'
/**
 * 验收脚本：上下文栏「搜索框 × 媒体库动作组」重叠回归（原 BUG-451，2026-11-10 起
 * 动作组已迁到 series/媒体库域，文件域右槽为空 ⇒ 重叠点随之迁到媒体库视图）。
 *
 * 判据（用户诉求：不重叠 + BUG-882 用户裁定「更多按钮违规」）：
 * 在多个视口宽度下进入媒体库视图（series/lib-series，挂
 * `media-search-input` / 其 w-80 容器）：
 *   - overlap = search.right - firstButton.left 必须 ≤ 0（不相交）；
 *   - spillRight = lastButton.right - bar.right 必须 ≤ 0（按钮不被挤出栏外）；
 *   - `media-more-actions` 计数必须为 0（折叠触发器已删除）；
 *   - 5 颗动作（导入 / 新建剧集 / 导出 / 标签管理 / 重复内容清理）必须全部
 *     在 DOM 中且有非零几何（常驻平铺，不是隐藏在收起的下拉里）。
 * 右槽按内容取宽（`grid-cols-[auto_minmax(0,1fr)_auto]`），搜索框以 min-w-0 收缩，
 * 故窄窗下也不再挤压搜索框。任一宽度不达标 ⇒ 退出码 1。
 *
 * 反向证伪：把 `ContextBarSeriesActions.tsx` 装回折叠版（`media-more-actions`），
 * 本脚本的 moreCount / visibleActions 断言必须判红。
 *
 * 运行：dev 栈（5180）在线时 `node verify_bug451_ctxbar_no_overlap.cjs`。
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const WIDTHS = [1440, 1366, 1300, 1200, 1100, 1000, 900]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const MEASURE = () => {
  const bar = document.querySelector('[data-testid="context-bar"]')
  if (!bar) return { absent: true }
  // `files-global-search` 不是产品里的 testid（ClearableInput 的 input 是
  // `media-search-input`，w-80 容器是它的父元素）。量容器才有「搜索框占多宽」的语义。
  const searchInput = document.querySelector('[data-testid="media-search-input"]')
  const search = searchInput ? searchInput.parentElement : null
  const first = document.querySelector('[data-testid="page-primary-action"]')
  // BUG-882：右槽最右元素 = 常驻平铺的最后一棵动作按钮，不再是折叠触发器。
  const last = document.querySelector('[data-testid="media-dedupe"]')
  const actions = [
    'page-primary-action',
    'media-new-series',
    'media-export-preview',
    'media-tag-manage',
    'media-dedupe',
  ]
  const visible = (id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)
    if (!el) return false
    const b = el.getBoundingClientRect()
    return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  }
  const r = (el) => (el ? (() => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), right: Math.round(b.right), w: Math.round(b.width) } })() : null)
  const barR = r(bar)
  const s = r(search)
  const f = r(first)
  const l = r(last)
  return {
    barW: barR ? barR.w : null,
    searchW: s ? s.w : null,
    overlap: s && f ? Math.round(s.right - f.x) : null,
    spillRight: l && barR ? Math.round(l.right - barR.right) : null,
    moreCount: document.querySelectorAll('[data-testid="media-more-actions"]').length,
    visibleActions: actions.filter(visible).length,
    actionCount: actions.length,
  }
}

async function main() {
  const browser = await cdp.launch()
  let failures = 0
  try {
    const page = await browser.newPage()
    for (const width of WIDTHS) {
      await page.setViewport({ width, height: 900 })
      // 页面挂载是前置条件，不能用固定 sleep 碰运气：没挂载就断言等于恒红。
      // vite 在模块变更后首次整页加载可能很慢 ⇒ 失败时打印 readyState 并重试一次导航。
      let ready = false
      for (let attempt = 0; attempt < 2 && !ready; attempt++) {
        await page.goto(APP, { waitUntil: 'domcontentloaded' })
        await sleep(600)
        try {
          await page.waitForFunction(
            () => Boolean(document.querySelector('[data-testid="nav-series"]')),
            { timeout: 25000, intervalMs: 250 },
          )
          await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
          await page.waitForFunction(
            () => Boolean(document.querySelector('[data-testid="media-search-input"]')) &&
              Boolean(document.querySelector('[data-testid="media-dedupe"]')),
            { timeout: 25000, intervalMs: 250 },
          )
          ready = true
        } catch (e) {
          const state = await page.evaluate(() => ({
            ready: document.readyState,
            hasRoot: Boolean(document.querySelector('#root')),
            hasBar: Boolean(document.querySelector('[data-testid="context-bar"]')),
          })).catch(() => ({ ready: 'evaluate-failed' }))
          console.log(`W${width} attempt ${attempt + 1} not ready: ${JSON.stringify(state)}`)
        }
      }
      if (!ready) {
        failures++
        console.log(`FAIL W${String(width).padEnd(4)} 媒体库工具条未挂载（前置条件不成立）`)
        continue
      }
      await sleep(400)
      const m = await page.evaluate(MEASURE)
      if (m.absent) {
        console.log(`W${width}: SKIP (context-bar absent)`)
        continue
      }
      const okOverlap = m.overlap !== null && m.overlap <= 0
      const okSpill = m.spillRight !== null && m.spillRight <= 0
      const okNoMore = m.moreCount === 0
      const okFlat = m.visibleActions === m.actionCount
      const ok = okOverlap && okSpill && okNoMore && okFlat
      if (!ok) failures++
      console.log(
        `${ok ? 'PASS' : 'FAIL'} W${String(width).padEnd(4)} ` +
          `overlap=${String(m.overlap).padStart(5)}px (≤0)  ` +
          `spillRight=${String(m.spillRight).padStart(5)}px (≤0)  ` +
          `more=${m.moreCount} (0)  flat=${m.visibleActions}/${m.actionCount}  ` +
          `searchW=${m.searchW} barW=${m.barW}`,
      )
    }
  } finally {
    await browser.close().catch(() => {})
  }
  if (failures > 0) {
    console.log(`\nverify_bug451: FAIL - ${failures} 宽度不达标 (退出码 1)`)
    process.exit(1)
  }
  console.log('\nverify_bug451: OK - 全宽度无重叠、无右溢出、无「更多」、动作全平铺 (退出码 0)')
}

main().catch((e) => {
  console.error('VERIFY CRASH:', e && e.message ? e.message : e)
  process.exit(1)
})
