'use strict'
/**
 * BUG-956 链 B 截图证据（真实栈 + 真实浏览器，零依赖 CDP）。
 *
 * 缺陷（用户 2026-11-13 截图 + 原话「拆分后视频不见了」）：移动落位预览在目标=本剧时
 * 复用父层 detail.episodes（SeriesDetail.tsx 旧 `setMoveTargetEpisodes(detail.episodes)`
 * 分支）——后台入库/移动改库后面板不刷新，预览把已占槽位画成「该集当前为空」，
 * 用户按预览提交 ⇒ 后端并入备用来源 ⇒ 网格上不出现新集 ⇒ 视频就此「消失」。
 *
 * 修复：预览占用判定一律实时 `getSeries`（同剧不再走 detail 快照捷径）。
 *
 * 断言带牙口（装回旧实现必红）：
 *   - 静态门：源码不得再含 `setMoveTargetEpisodes(detail.episodes)` 复用分支；
 *   - live：打开弹窗（默认目标=本剧、集号=1 已被主条目占用），预览必须报
 *     「该集已有…」（moveSlotPreviewTaken），不得报「该集当前为空」/未知态。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug956')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG956_UI || 'http://127.0.0.1:5180/'
const DAEMON = process.env.BUG956_DAEMON || 'http://127.0.0.1:19786'
const SERIES_QUERY = process.env.BUG956_SERIES || encodeURIComponent('异世界竿师')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function assert(cond, msg) {
  if (!cond) throw new Error('BUG-956 shot assertion failed: ' + msg)
}

async function clickSel(page, sel, { timeout = 20000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const els = Array.from(document.querySelectorAll(s))
      const el = els.find((e) => e.offsetParent !== null) || els[0]
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await delay(250)
  }
  return false
}

async function waitFor(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}

/** 静态门：detail.episodes 复用捷径必须已从源码消失（装回旧实现必红）。 */
function staticGate() {
  const p = path.join(ROOT, 'tauri-shell/src/components/media/SeriesDetail.tsx')
  const src = fs.readFileSync(p, 'utf8')
  assert(!src.includes('setMoveTargetEpisodes(detail.episodes)'),
    'move preview still reuses the stale detail.episodes snapshot (BUG-956 chain B not fixed)')
}

;(async () => {
  staticGate()

  // 活库取一个真实存在、EP1 有主条目的剧集。
  const res = await fetch(`${DAEMON}/api/media/series?query=${SERIES_QUERY}`)
  assert(res.ok, 'daemon series query failed: ' + res.status)
  const data = await res.json()
  const sid = data?.items?.[0]?.id
  assert(Number.isFinite(sid), 'no series found for query ' + SERIES_QUERY)
  const live = await fetch(`${DAEMON}/api/media/series/${sid}`).then((r) => r.json())
  const ep1 = (live.episodes || []).find((e) => e.season === 1 && e.episodeNo === 1)
  assert(ep1 && ep1.itemId, 'live series has no occupied S1E1 to assert against')

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid="nav-files"]', 30000)
    await clickSel(page, '[data-testid="nav-files"]')
    let ready = false
    for (let i = 0; i < 40 && !ready; i++) {
      ready = await page.evaluate(() => !!(window).__origPanel?.openSeries)
      if (!ready) await delay(250)
    }
    assert(ready, 'dev hook window.__origPanel.openSeries not registered (is this the dev build?)')

    await page.evaluate((id) => (window).__origPanel.openSeries(id), sid)
    await waitFor(page, '[data-testid="series-multi-play"]', 25000)
    await clickSel(page, '[data-testid="series-multi-play"]')
    await clickSel(page, '[data-testid="series-move-selected"]')
    const opened = await waitFor(page, '[data-testid="series-move-dialog"]', 15000)
    assert(opened > 0, 'move dialog did not open')

    // 预览异步取数：等到 landing 行出现（unknown/loading 消失）再断言。
    let landing = ''
    for (let i = 0; i < 40; i++) {
      landing = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="series-move-preview-landing"]')
        return el ? el.textContent : ''
      })
      if (landing.length > 0) break
      await delay(250)
    }
    assert(landing.length > 0,
      'preview landing line never rendered (still loading/unknown after 10s)')
    assert(landing.includes('已有'),
      `occupied S1E1 preview must say 该集已有…（实时分集表）, got: "${landing}"`)
    assert(!landing.includes('该集当前为空'),
      `occupied S1E1 must NOT be drawn as free slot, got: "${landing}"`)

    await page.screenshot(path.join(SHOTS, '01-move-preview-live-occupied.png'))
    console.log('BUG-956 probe:', JSON.stringify({ ep1Item: ep1.itemId, landing }))
    console.log('BUG-956 screenshots written to', SHOTS)
  } finally {
    try { await browser.close() } catch { /* best effort */ }
  }
})().catch((e) => {
  console.error('BUG-956 verify FAILED:', e.message)
  process.exit(1)
})
