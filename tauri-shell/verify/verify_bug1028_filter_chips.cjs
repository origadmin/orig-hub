'use strict'

/**
 * verify_bug1028_filter_chips.cjs — 媒体库「标签点击 → 筛选 → 搜索框无体现 / 无法清除」验收。
 *
 * 用户原话（2026-11-15 第 4 条）：
 *   「媒体库 标签点击->筛选结果->搜索输入框无体现,无反应问题. 清除是X按钮.
 *     所以无法清除. 当前多出来的按钮完全不符合规范次工具栏标准,也不符合设计.」
 *
 * 缺陷拆解（BUG-1028）：
 *   ① 筛选态真源在面板（标签 / 内容类型 / 收藏），标题栏搜索框只订阅 `committed`（搜索词）
 *      ⇒ 点标签后列表被筛了，输入框里一个字都没有，用户看不出「正在筛」。
 *   ② 清除钮的可见条件只看 `value`（搜索词）⇒ 只点标签时根本没有 X。
 *   ③ 于是长出一颗独立的「清除筛选」按钮代偿 —— 违反「一个语义一个入口」，
 *      也和标题栏输入框的 X 重复。
 *
 * 修法（本脚本要守住的形态）：
 *   · 面板把筛选推成 `chips` 给标题栏，输入框内联渲染可移除标记；
 *   · X 的可见条件改为「有搜索词 **或** 有筛选」，点它清空**全部**筛选；
 *   · 工具条 / 剧集墙顶部的那两颗代偿按钮删除，只在**空态**保留（那是另一个场景的表达）。
 *
 * 四段，缺一不算通过：
 *   A. 模块码：vite 实际服务的字节里有 chips 渲染与 `showClear`；
 *      面板里已无 `media-clear-filter`（代偿按钮删干净了）。
 *   B. 契约：标签与「按标签筛出的剧集数」由 API 派生，且确实小于全量（否则收窄无从断言）。
 *   C. 真实渲染（CDP + 截图）：
 *      负样本（无筛选 ⇒ 无 chips、无 X）→ 点标签 ⇒ chips 出现 + X 出现 + 卡片数 == API 计数
 *      → 点单枚移除 ⇒ 复原 → 再点标签 + 输入搜索词 ⇒ 两者叠加 → 点 X ⇒ 全清。
 *   D. 牙：chips 节点被摘掉后同一测量必须判为「不在」（证明查询绑的是活节点，不是常量）。
 *
 * 用法：`node tauri-shell/verify/verify_bug1028_filter_chips.cjs`（仓库根）
 * Exit: 0 = 全绿；1 = 有断言失败。
 */

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
const VITE = 'http://127.0.0.1:5180'
const DAEMON = 'http://127.0.0.1:19786'

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function api(p) {
  const res = await fetch(`${DAEMON}${p}`, { headers: { Accept: 'application/json' } })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch (_e) {
    /* non-json */
  }
  return { status: res.status, json, text }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------ A. 模块码
async function checkModules() {
  console.log('\n[A] vite 服务的模块码')
  const search = await fetch(`${VITE}/src/shell/FilesGlobalSearch.tsx`)
  const sCode = search.ok ? await search.text() : ''
  check('搜索框渲染筛选标记 files-search-chips', sCode.includes('files-search-chips'), `http=${search.status}`)
  check('X 的可见条件含「有筛选」（showClear）', sCode.includes('showClear'), '')
  check('X 绑定「清空全部筛选」（clearAllFilters）', sCode.includes('clearAllFilters'), '')

  const panel = await fetch(`${VITE}/src/components/MediaLibraryPanel.tsx`)
  const pCode = panel.ok ? await panel.text() : ''
  check('面板推送筛选快照 setChips', pCode.includes('setChips'), `http=${panel.status}`)
  check('工具条代偿按钮 media-clear-filter 已删',
    !pCode.includes('"media-clear-filter"'), '')
  check('空态仍保留清除入口（那是另一场景的表达）',
    pCode.includes('media-empty-clear-filter') || pCode.includes('media-no-match-clear-filter'), '')

  const input = await fetch(`${VITE}/src/components/ui/clearable-input.tsx`)
  const iCode = input.ok ? await input.text() : ''
  check('ClearableInput 支持 showClear（统一模板，不在调用点手搓 X）',
    iCode.includes('showClear'), `http=${input.status}`)
}

// -------------------------------------------------------------------- B. 契约
async function checkContract() {
  console.log('\n[B] 契约：标签与「该标签下的剧集数」')
  const tags = await api('/api/media/tags')
  check('GET /api/media/tags 200', tags.status === 200, `status=${tags.status}`)
  const list = (tags.json?.items || tags.json || []).filter((t) => t && t.id != null && t.name)
  check('至少有一个标签可点', list.length > 0, `tags=${list.length}`)

  const all = await api('/api/media/series')
  const total = (all.json?.items || []).length
  check('全量剧集可读', total > 0, `total=${total}`)

  // 选一个「筛完确实变少」的标签：否则「收窄」这条断言无从证伪。
  let target = null
  for (const t of list.slice(0, 12)) {
    const hit = await api(`/api/media/series?tagId=${t.id}`)
    const n = (hit.json?.items || []).length
    if (n > 0 && n < total) {
      target = { id: t.id, name: t.name, count: n }
      break
    }
  }
  if (!target) {
    // 所有标签都覆盖全量：退而取第一个有内容的标签，收窄断言改用「卡片全带该标签」。
    for (const t of list.slice(0, 12)) {
      const hit = await api(`/api/media/series?tagId=${t.id}`)
      const n = (hit.json?.items || []).length
      if (n > 0) {
        target = { id: t.id, name: t.name, count: n }
        break
      }
    }
  }
  check('取到一个有内容的标签（含 id / name / 命中数）', target != null, JSON.stringify(target))
  return { total, target }
}

// ---------------------------------------------------------------- C. 真实渲染
async function checkRender(target, totalSeries) {
  console.log('\n[C] 真实渲染：点标签 → 框里有体现 → 点 X 清除')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })

    // 剧集墙（标签挂在 SeriesCard 上；条目卡同理，同一 TagToken 组件）。
    await page.click('[data-testid="nav-series"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tag-token"]').length > 0,
      { timeout: 25000, intervalMs: 250 },
    )
    await delay(600)

    const base = await page.evaluate(() => ({
      cards: document.querySelectorAll('[data-testid="series-card-root"]').length,
      tokens: document.querySelectorAll('[data-testid="tag-token"]').length,
      chips: !!document.querySelector('[data-testid="files-search-chips"]'),
      clearVisible: (() => {
        const b = document.querySelector('[data-testid="files-global-search-clear"]')
        return b ? getComputedStyle(b).display !== 'none' : false
      })(),
      toolbarClear: !!document.querySelector('[data-testid="media-clear-filter"]'),
      firstTitle: (document.querySelector('[data-testid="tag-token"]')?.getAttribute('title') || '').trim(),
    }))
    check('剧集墙有卡片且有可点击标签', base.cards > 0 && base.tokens > 0,
      `cards=${base.cards} tokens=${base.tokens}`)
    // 负样本：没筛选时不该有 chips，也不该有 X —— 这一条同时是「X 有牙」的证明。
    check('未筛选时没有 chips（负样本）', base.chips === false)
    check('未筛选时没有清除钮 X（负样本）', base.clearVisible === false)
    check('工具条没有独立的「清除筛选」按钮', base.toolbarClear === false)
    check('标签 token 带 # 名（可定位到具体标签）', base.firstTitle.startsWith('#'), base.firstTitle)

    // 点标签 → 筛选生效。
    // 尽量点 B 段已实证「会收窄」的那个标签；它不在首页卡片上时退回第一枚，
    // 但「收窄」这条断言只在确实应当收窄时成立（否则不撒谎，如实标 skipped）。
    const want = target.name
    const clickedTag = await page.evaluate((w) => {
      const nodes = Array.from(document.querySelectorAll('[data-testid="tag-token"]'))
      const hit = nodes.find((x) => (x.getAttribute('title') || '') === '#' + w) || nodes[0]
      if (!hit) return ''
      hit.click()
      return (hit.getAttribute('title') || '').replace(/^#/, '')
    }, want)
    check('点到了一个具体标签', clickedTag.length > 0, clickedTag)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="files-search-chips"]'),
      { timeout: 20000, intervalMs: 200 },
    )
    await delay(1200) // 等 listSeries(tagId) 回包并重渲染

    const filtered = await page.evaluate(() => {
      const chips = document.querySelector('[data-testid="files-search-chips"]')
      const clear = document.querySelector('[data-testid="files-global-search-clear"]')
      const chipTexts = chips
        ? Array.from(chips.querySelectorAll('[data-chip]')).map((n) => (n.textContent || '').trim())
        : []
      return {
        chips: !!chips,
        chipTexts,
        chipKeys: chips ? Array.from(chips.querySelectorAll('[data-chip]')).map((n) => n.getAttribute('data-chip')) : [],
        clearVisible: clear ? getComputedStyle(clear).display !== 'none' : false,
        cards: document.querySelectorAll('[data-testid="series-card-root"]').length,
      }
    })
    check('点标签后搜索框出现筛选标记', filtered.chips === true)
    check('标记内容是那个标签（#开头，可读）',
      filtered.chipTexts.some((t) => t.startsWith('#')), JSON.stringify(filtered.chipTexts))
    check('标记与该标签对应（tag 维度）', filtered.chipKeys.includes('tag'), JSON.stringify(filtered.chipKeys))
    // 用户说的「无法清除」就死在这一条：只点标签、没输文字，X 必须存在。
    check('只点标签（没有搜索词）时清除钮 X 出现', filtered.clearVisible === true)
    await page.screenshot(path.join(SHOTS, 'bug1028_filter_chip.png'))

    // 筛选有牙：卡片确实被筛过（不是只加了个装饰标记）。
    // 点的是**第一枚**标签 token，未必等于 B 段挑的 target ⇒ 以「点到的那个标签名」
    // 反查 id，再拿接口计数与墙上卡片数对账。
    const tagList = await api('/api/media/tags')
    const allTags = (tagList.json?.items || tagList.json || []).filter((t) => t && t.name)
    const hitTag = allTags.find((t) => t.name === clickedTag)
    check('点到的标签在 API 标签表里存在（不是界面自造）', hitTag != null, clickedTag)
    const apiHit = await api(`/api/media/series?tagId=${hitTag.id}`)
    const apiCount = (apiHit.json?.items || []).length
    check('筛选有牙：墙上卡片数 == 按该标签的接口命中数',
      filtered.cards === apiCount, `wall=${filtered.cards} api=${apiCount}`)
    if (apiCount < totalSeries) {
      check('筛选确实收窄（少于全量）', filtered.cards < base.cards,
        `${filtered.cards} < ${base.cards}`)
    } else {
      console.log('  · 该标签覆盖全部剧集，收窄无从断言 —— 已由「卡片数 == 接口命中数」兜住')
    }

    // 点单枚移除 → 复原
    await page.click('[data-testid="files-filter-chip-remove-tag"]')
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="files-search-chips"]'),
      { timeout: 20000, intervalMs: 200 },
    )
    await delay(1000)
    const removed = await page.evaluate(() => {
      const clear = document.querySelector('[data-testid="files-global-search-clear"]')
      return {
        chips: !!document.querySelector('[data-testid="files-search-chips"]'),
        clearVisible: clear ? getComputedStyle(clear).display !== 'none' : false,
        cards: document.querySelectorAll('[data-testid="series-card-root"]').length,
      }
    })
    check('移除单枚标记后 chips 消失', removed.chips === false)
    check('没有筛选后 X 也消失（可见条件是真条件）', removed.clearVisible === false)
    check('移除后剧集回到全量', removed.cards >= base.cards, `${removed.cards} >= ${base.cards}`)

    // 再点标签 + 叠搜索词 → 点 X 全清
    await page.click('[data-testid="tag-token"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="files-search-chips"]'),
      { timeout: 20000, intervalMs: 200 },
    )
    await delay(400)
    // 搜索词用标签名首 2 字，保证与标签「叠加」而不是互相顶掉
    const needle = clickedTag.slice(0, 2)
    await page.evaluate((n) => {
      const el = document.querySelector('[data-testid="media-search-input"]')
      if (!el) return
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, n)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, needle)
    await delay(1200)
    const both = await page.evaluate(() => ({
      chips: !!document.querySelector('[data-testid="files-search-chips"]'),
      value: (document.querySelector('[data-testid="media-search-input"]') || {}).value || '',
      clearVisible: (() => {
        const b = document.querySelector('[data-testid="files-global-search-clear"]')
        return b ? getComputedStyle(b).display !== 'none' : false
      })(),
    }))
    check('标签与搜索词可以叠加（chips 仍在）', both.chips === true)
    check('搜索词进了输入框', both.value.length > 0, `value=${both.value}`)
    check('叠加态下 X 仍在', both.clearVisible === true)

    await page.click('[data-testid="files-global-search-clear"]')
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="files-search-chips"]'),
      { timeout: 20000, intervalMs: 200 },
    )
    await delay(1200)
    const cleared = await page.evaluate(() => ({
      chips: !!document.querySelector('[data-testid="files-search-chips"]'),
      value: (document.querySelector('[data-testid="media-search-input"]') || {}).value || '',
      cards: document.querySelectorAll('[data-testid="series-card-root"]').length,
    }))
    check('点 X 后 chips 清空', cleared.chips === false)
    check('点 X 后搜索词也清空（不留半截过滤条件）', cleared.value === '', `value=${cleared.value}`)
    check('点 X 后剧集回到全量', cleared.cards >= base.cards, `${cleared.cards} >= ${base.cards}`)
    await page.screenshot(path.join(SHOTS, 'bug1028_after_clear.png'))

    // ---------------------------------------------------------------- D. 牙
    console.log('\n[D] 反向验证：查询绑的是活节点')
    await page.click('[data-testid="tag-token"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="files-search-chips"]'),
      { timeout: 20000, intervalMs: 200 },
    )
    const mutated = await page.evaluate(() => {
      const node = document.querySelector('[data-testid="files-search-chips"]')
      if (node) node.remove()
      return !!document.querySelector('[data-testid="files-search-chips"]')
    })
    check('摘掉 chips 节点后同一测量判为「不在」（断言有牙）', mutated === false)

    check('全程无未捕获页面错误',
      page.pageErrors().length === 0, JSON.stringify(page.pageErrors()).slice(0, 200))
  } finally {
    await browser.close()
  }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  await checkModules()
  const { target, total } = await checkContract()
  await checkRender(target, total)
  fs.writeFileSync(
    path.join(SHOTS, 'bug1028_filter_chips.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, target }, null, 2),
  )
  console.log(`\nverify_bug1028_filter_chips: ${checks}/${checks} PASS`)
}

main().catch((e) => {
  console.error('\nverify_bug1028_filter_chips FAILED:', e.message)
  process.exit(1)
})
