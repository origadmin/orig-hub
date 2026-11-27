#!/usr/bin/env node
/**
 * ★ BUG-1003 第四次裁定**真实运行态规格验收**（CDP live probe，零依赖，禁 playwright）。
 *
 * 对照 docs/rules/tg-card-standard.md §2–§5，在活库 DOM 上验证用户点名的四件事：
 *   ①「在浏览器打开禁止项仍然存在」→ 收集规则命中面板（用户截图那一列 ExternalLink）
 *      内 `a[target="_blank"]` 必须为 0，`tg-filter-origin-link` / `tg-filter-member-link`
 *      必须是 `BUTTON[data-card-action="openInApp"]`，不再是 `<a>`。
 *   ②「APP 内调整仍然不存在」→ 组行 / 成员行两处都必须有可点的 openInApp；
 *      点组行那颗必须真的触发 APP 内定位（命中面板退出、回到频道流）。
 *      2026-11-27 M4：成员行是展开终止层，不再有二级详情，故不再检查第三处。
 *   ③「视频点击效果仍然完全不一致」→ 两面缩略图点击都不得开外部导航、不得开灯箱；
 *      DOM 上 `data-thumb-size` 两面同为 row（折叠）/ detail（详情）。
 *   ④「卡片渲染效果小仍然完全不一致」→ 相册成员行收进唯一模板：72×72 缩略图、
 *      13px 标题、结构化 meta，与查询命中行 / 链接卡逐字一致；`tile` 绝迹。
 *
 * 截图落 verify/evidence/BUG-1003/4_*.png、5_*.png。
 * 运行：node verify/verify_bug1003_card_standard.cjs
 */
'use strict'
const path = require('path')
const fs = require('fs')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const OUT = path.join(__dirname, 'evidence', 'BUG-1003')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const SET_INPUT = (selector, value) => {
  const el = document.querySelector(selector)
  if (!el) return false
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  await page.goto('http://127.0.0.1:5180/', { waitUntil: 'domcontentloaded', timeoutMs: 60000 })
  await sleep(3200)
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  await sleep(5200)

  // 外部导航 / 灯箱监控（页面内 hook，点击前后比对）
  await page.evaluate(() => {
    window.__extNav = []
    const orig = window.open
    window.open = function (...a) { window.__extNav.push(String(a[0] ?? '')); return orig.apply(this, a) }
    document.addEventListener('click', (e) => {
      const a = e.target?.closest?.('a[target="_blank"]')
      if (a) window.__extNav.push(a.href)
    }, true)
  })

  /* ---------- 另一面：全局搜索命中行（查询命中 = 统一模板的第二个调用点） ---------- */
  await page.evaluate(SET_INPUT, '[data-testid="tg-global-search-input"]', 'huangguoAICR')
  let searchRows = 0
  for (let i = 0; i < 14 && !searchRows; i++) {
    await sleep(1800)
    searchRows = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-hit-row"]').length)
  }
  const searchFace = await page.evaluate(() => {
    // 取一条真正带缩略图的命中行做基准（纯文本/文件消息没有 TgThumb）。
    const rows = [...document.querySelectorAll('[data-testid="tg-hit-row"]')]
    const row = rows.find((r) => r.closest('[class*="rounded-md"]')?.querySelector('[data-testid="tg-thumb"]')) ?? rows[0]
    const shell = row?.closest('[class*="rounded-md"]')
    return {
      rows: rows.length,
      title: row?.querySelector('p')?.className ?? '',
      thumbSize: shell?.querySelector('[data-testid="tg-thumb"]')?.getAttribute('data-thumb-size') ?? '',
      shell: (shell?.className ?? '').split(/\s+/)
        .filter((c) => ['rounded-md', 'border', 'border-border-subtle', 'p-2.5'].includes(c)).sort().join(' '),
      meta: shell?.querySelector('[class*="gap-x-2"]')?.className ?? '',
    }
  })
  check('查询命中行存在（另一面基准）', searchRows > 0, `rows=${searchRows}`)

  // 采浏览面链接卡（另一面的折叠行）作为尺寸/展示的第二基准
  await page.evaluate(() => document.querySelector('[data-testid="tg-hit-row"]')?.click())
  let linkRows = 0
  for (let i = 0; i < 12 && !linkRows; i++) {
    await sleep(1800)
    linkRows = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-link-row"]').length)
  }
  const browseFace = await page.evaluate(() => {
    const r = document.querySelector('[data-testid="tg-link-row"]')
    const shell = r?.closest('[class*="rounded-md"]')
    return {
      rows: document.querySelectorAll('[data-testid="tg-link-row"]').length,
      title: r?.querySelector('p')?.className ?? '',
      thumbSize: shell?.querySelector('[data-testid="tg-thumb"]')?.getAttribute('data-thumb-size') ?? '',
      shell: (shell?.className ?? '').split(/\s+/)
        .filter((c) => ['rounded-md', 'border', 'border-border-subtle', 'p-2.5'].includes(c)).sort().join(' '),
      meta: shell?.querySelector('[class*="gap-x-2"]')?.className ?? '',
    }
  })
  check('浏览面链接卡折叠行存在（另一面尺寸基准）', linkRows > 0, `rows=${linkRows}`)

  /* ---------- 用户截图的界面：清空搜索 → 进入一条收集规则的命中面板 ---------- */
  await page.evaluate(SET_INPUT, '[data-testid="tg-global-search-input"]', '')
  await sleep(2200)
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
    // 优先点有命中计数的规则；没有就点第一条
    const withHits = rows.find((r) => /\d/.test(r.querySelector('[data-testid="tg-filter-hits-count"]')?.textContent ?? ''))
    ;(withHits ?? rows[0])?.querySelector('button')?.click()
  })
  let filterRows = 0
  for (let i = 0; i < 16 && !filterRows; i++) {
    await sleep(1800)
    filterRows = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-filter-origin-link"]').length)
  }
  check('收集规则命中面板已渲染（用户截图所在界面）', filterRows > 0, `rows=${filterRows}`)
  await page.screenshot(path.join(OUT, '4_standard_filter_panel.png'))

  /* ---------- ① 零网页外跳 / ② APP 内按钮真实存在 ---------- */
  const externals = await page.evaluate(() => {
    const all = (sel) => [...document.querySelectorAll(sel)]
    const origin = document.querySelector('[data-testid="tg-filter-origin-link"]')
    return {
      blankAnchors: all('a[target="_blank"]').length,
      externalIcons: all('svg[class*="external-link"]').length,
      originTag: origin?.tagName ?? '',
      originAction: origin?.getAttribute('data-card-action') ?? '',
      openInAppButtons: all('[data-card-action="openInApp"]').length,
      originText: origin?.textContent?.trim() ?? '',
    }
  })
  check('① TG 面板零 <a target="_blank">', externals.blankAnchors === 0, `blank=${externals.blankAnchors}`)
  check('① 零 ExternalLink 外链图标', externals.externalIcons === 0, `icons=${externals.externalIcons}`)
  check('① 组行右端不再是 <a>', externals.originTag === 'BUTTON', `tag=${externals.originTag}`)
  check('② 组行右端 = openInApp 按钮', externals.originAction === 'openInApp',
    `action=${externals.originAction} text="${externals.originText}"`)
  check('② 面板内 openInApp 按钮真实存在', externals.openInAppButtons >= 1, `n=${externals.openInAppButtons}`)

  /* ---------- ④ 相册成员行收进唯一模板：尺寸 / 标题 / meta 逐字一致 ---------- */
  // 只点命中行的展开按钮（模板文本区带 data-message-id），不碰侧栏折叠钮；
  // 逐条试到出现相册成员为止（纯单条命中展开的是 tg-filter-hit-detail）。
  let members = 0
  for (let i = 0; i < 20 && !members; i++) {
    const clicked = await page.evaluate((idx) => {
      const btns = [...document.querySelectorAll('button[data-message-id]')]
      if (idx >= btns.length) return -1
      btns[idx]?.click()
      return btns.length
    }, i)
    if (clicked < 0) break
    await sleep(650)
    members = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-filter-member"]').length)
  }
  check('相册展开出现成员行', members > 0, `members=${members}`)
  await page.screenshot(path.join(OUT, '5_member_rows_unified.png'))

  const memberFace = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="tg-filter-member-row"]')]
    const m = rows.find((r) => r.closest('[data-card-shell="row"]')?.querySelector('[data-testid="tg-thumb"]')) ?? rows[0]
    const container = m?.closest('[data-card-shell="row"]')
    const link = document.querySelector('[data-testid="tg-filter-member-link"]')
    return {
      exists: !!m,
      title: m?.querySelector('p')?.className ?? '',
      thumbSize: container?.querySelector('[data-testid="tg-thumb"]')?.getAttribute('data-thumb-size') ?? '',
      tileThumbs: document.querySelectorAll('[data-thumb-size="tile"]').length,
      variant: container?.getAttribute('data-card-variant') ?? '',
      border: container ? getComputedStyle(container).borderTopWidth : '',
      meta: container?.querySelector('[class*="gap-x-2"]')?.className ?? '',
      linkTag: link?.tagName ?? '',
      linkAction: link?.getAttribute('data-card-action') ?? '',
    }
  })
  const searchMeta = searchFace.meta
  /* ★ BUG-1148 M5：成员行在展开区内是 inline 预览行，不能再画第二张卡片外壳。
     标题/meta/缩略图仍与查询命中行逐字一致（下方断言不变）。 */
  check('④ 成员行是同卡片内 inline 预览行（无第二张卡片）',
    memberFace.variant === 'inline' && memberFace.border === '0px',
    `variant=${memberFace.variant} border=${memberFace.border}`)
  check('④ 成员行标题字号/字重与查询命中行逐字一致',
    memberFace.title !== '' && memberFace.title === searchFace.title,
    `member="${memberFace.title}" search="${searchFace.title}"`)
  check('④ 成员行 meta 行与查询命中行逐字一致',
    memberFace.meta !== '' && memberFace.meta === searchMeta,
    `member="${memberFace.meta}" search="${searchMeta}"`)
  check('④ 浏览面链接卡外壳/标题/meta 与入库面逐字一致',
    browseFace.shell !== '' && browseFace.shell === searchFace.shell &&
    browseFace.title === searchFace.title && browseFace.meta === searchFace.meta,
    `shell="${browseFace.shell}" title="${browseFace.title}" meta="${browseFace.meta}"`)
  check('④ 三面缩略图统一 72×72，tile 绝迹',
    memberFace.thumbSize === 'row' && browseFace.thumbSize === 'row' &&
    memberFace.tileThumbs === 0,
    `member=${memberFace.thumbSize} link=${browseFace.thumbSize} tile=${memberFace.tileThumbs}`)
  check('① 成员行右端同样是 openInApp 按钮',
    memberFace.linkTag === 'BUTTON' && memberFace.linkAction === 'openInApp',
    `tag=${memberFace.linkTag} action=${memberFace.linkAction}`)

  /* ---------- ★ 2026-11-24 M1 / 2026-11-27 M4：成员行 = 展开终止层 ----------
   * 旧脚本在这里断言「成员行具备展开详情 + 160×160」，正是用户判 NG 的二级展开。
   * 现行规格：展开到成员即止（expandable={false}），缩略图点开看图，行尾留定位出口。 */
  const memberLeaf = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="tg-filter-member-row"]')
    const shell = row?.closest('[data-card-shell="row"]')
    return {
      exists: !!row,
      clickable: !!shell?.querySelector('button[data-message-id], button[aria-expanded]'),
      detail: !!document.querySelector('[data-testid="tg-filter-member-detail"]'),
      openInApp: !!shell?.querySelector('[data-card-action="openInApp"]'),
      blank: document.querySelectorAll('a[target="_blank"]').length,
    }
  })
  check('成员行 = 展开终止层：无 chevron、无二级详情',
    memberLeaf.exists && !memberLeaf.clickable && !memberLeaf.detail,
    `exists=${memberLeaf.exists} clickable=${memberLeaf.clickable} detail=${memberLeaf.detail}`)
  check('成员行保留 APP 内定位出口且零网页外跳',
    memberLeaf.openInApp && memberLeaf.blank === 0,
    `open=${memberLeaf.openInApp} blank=${memberLeaf.blank}`)

  /* ---------- ③ 媒体点击：两面都不开外部导航、不开灯箱 ---------- */
  const before = await page.evaluate(() => ({
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    nav: window.__extNav.length,
  }))
  const thumbClicked = await page.evaluate(() => {
    const t = document.querySelector('[data-testid="tg-thumb"]')
    if (!t) return false
    t.click()
    return true
  })
  check('③ 活库存在可点击的媒体缩略图（非恒绿前提）', thumbClicked, `clicked=${thumbClicked}`)
  await sleep(1200)
  const afterClick = await page.evaluate(() => ({
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    nav: window.__extNav.length,
    navList: window.__extNav.slice(),
  }))
  check('③ 点击缩略图零外部导航', afterClick.nav === before.nav, `before=${before.nav} after=${afterClick.nav}`)
  /* ★ 2026-11-24 裁定推翻旧断言（旧：点图不许开灯箱，统一跳转）：
     点图片的第一语义 = 看图，故应开 Lightbox；只有"在 TG 中查看"文字链才跳转。 */
  check('③ 点击缩略图开灯箱看图（用户裁定 M1）',
    afterClick.dialogs > before.dialogs, `before=${before.dialogs} after=${afterClick.dialogs}`)

  /* ---------- ② 点组行 openInApp 真的触发 APP 内定位（命中面板退出） ---------- */
  await page.evaluate(() => document.querySelector('[data-testid="tg-filter-origin-link"]')?.click())
  await sleep(2200)
  const located = await page.evaluate(() => ({
    stillInFilter: !!document.querySelector('[data-testid="tg-filter-origin-link"]'),
    nav: window.__extNav.length,
  }))
  check('② openInApp 真实生效（切回频道流，非死按钮）',
    located.stillInFilter === false && located.nav === before.nav,
    `stillInFilter=${located.stillInFilter} extNav=${located.nav}`)
  await page.screenshot(path.join(OUT, '6_after_in_app_locate.png'))

  const errs = page.pageErrors()
  const warns = page.consoleErrors().filter((e) => /cannot be a descendant|hydrate/i.test(e))
  check('无 React 无效结构警告', warns.length === 0 && errs.length === 0,
    `warns=${warns.length} pageErrors=${errs.length}`)

  const failed = results.filter((r) => !r.ok)
  fs.writeFileSync(path.join(OUT, 'result_standard.json'), JSON.stringify({
    at: new Date().toISOString(), results,
  }, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`)
  await browser.close()
  if (failed.length) process.exit(1)
}

main().catch((e) => { console.error(e); process.exit(1) })
