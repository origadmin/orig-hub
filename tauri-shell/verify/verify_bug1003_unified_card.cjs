#!/usr/bin/env node
/**
 * BUG-1003 终局**真实运行态**验收（CDP live probe，零依赖，禁 playwright）。
 *
 * 用户 2026-11-15 三次裁定后的三条错误表现，全部在活库 DOM 上验证：
 *   ①「一个有展开具体，一个没有」→ 链接卡必须有 `tg-link-row`（可展开）与
 *      展开后的 `tg-link-detail`（caption 全文），不得再有 line-clamp 截断形态；
 *   ②「一个正常 APP 内跳，一个有禁止的网页外跳」→ 链接卡详情必须有
 *      `tg-link-open-app`（APP 内定位），且**零** `a[target="_blank"]`；
 *   ③「布局/展示/内容标准完全不一样」→ 入库行与链接卡的外壳 token、标题 class、
 *      meta 行 class 必须逐字一致（唯一允许差别是 primary/nested 底色）。
 *
 * 附带回归：React 不得报 `<button>` 嵌套警告（模板里缩略图与展开开关改为兄弟）。
 * 附带真缺陷：链接卡 preview 曾因 StrictMode + cancelled/asked 陷阱恒为空
 *      （7 个 200 响应全部被丢弃），本脚本断言 `tg-link-embed` 必须 > 0。
 *
 * 数据前提：活库内存在含 t.me 帖子链接的消息（`huangguoAICR/7374`），
 * 与现有 TG 验收脚本同属活库依赖。截图落 evidence/BUG-1003/。
 *
 * 运行：node verify/verify_bug1003_unified_card.cjs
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

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  await page.goto('http://127.0.0.1:5180/', { waitUntil: 'domcontentloaded', timeoutMs: 60000 })
  await sleep(3200)
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  await sleep(5200)

  // 触发全局搜索（入库面 / 图1）
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="tg-global-search-input"]')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, 'huangguoAICR')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  let hits = 0
  for (let i = 0; i < 14 && !hits; i++) {
    await sleep(1800)
    hits = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-hit-row"]').length)
  }
  check('入库面搜索命中行存在', hits > 0, `hits=${hits}`)
  await page.screenshot(path.join(OUT, '1_ingest_rows.png'))

  // 展开第一条 → 详情内嵌链接卡（图2 的链接卡与入库面同屏）
  await page.evaluate(() => document.querySelector('[data-testid="tg-hit-row"]')?.click())
  let embeds = 0
  for (let i = 0; i < 12 && !embeds; i++) {
    await sleep(2000)
    embeds = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-link-embed"]').length)
  }
  check('链接卡真实渲染（preview 不再被 StrictMode 丢弃）', embeds > 0, `embeds=${embeds}`)

  const cmp = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="tg-hit-row"]')
    const linkRow = document.querySelector('[data-testid="tg-link-row"]')
    const le = document.querySelector('[data-testid="tg-link-embed"]')
    const shellOf = (el) => (el ? el.closest('[class*="rounded-md"]')?.className ?? '' : '')
    const metaOf = (el) => (el ? el.closest('[class*="rounded-md"]')?.querySelector('[class*="gap-x-2"]')?.className ?? '' : '')
    // 外壳只比三件结构 token（圆角/边框/内距）；primary 实心 vs nested 次级底
    // 是唯一被允许的语义差别，hover/transition 也不属于卡片结构。
    const shellTokens = (s) => s.split(/\s+/)
      .filter((c) => ['rounded-md', 'border', 'border-border-subtle', 'p-2.5'].includes(c))
      .sort().join(' ')
    return {
      hitShell: shellTokens(shellOf(row)),
      linkShell: shellTokens(shellOf(linkRow)),
      hitTitle: row?.querySelector('p')?.className ?? '',
      linkTitle: linkRow?.querySelector('p')?.className ?? '',
      hitMeta: metaOf(row).trim(),
      linkMeta: metaOf(linkRow).trim(),
      ariaLink: linkRow?.getAttribute('aria-expanded'),
      blankInDetail: document.querySelectorAll('[data-testid="tg-hit-detail"] a[target="_blank"]').length,
      clamped: le ? !!le.querySelector('[class*="line-clamp"]') : false,
    }
  })
  check('③ 外壳 token 一致（仅底色语义可不同）', cmp.hitShell !== '' && cmp.hitShell === cmp.linkShell, `hit="${cmp.hitShell}" link="${cmp.linkShell}"`)
  check('③ 标题展示标准一致', cmp.hitTitle !== '' && cmp.hitTitle === cmp.linkTitle, `hit="${cmp.hitTitle}" link="${cmp.linkTitle}"`)
  check('③ meta 行展示标准一致', cmp.hitMeta !== '' && cmp.hitMeta === cmp.linkMeta, `hit="${cmp.hitMeta}" link="${cmp.linkMeta}"`)
  check('① 链接卡具备展开开关', cmp.ariaLink === 'false' || cmp.ariaLink === 'true', `aria-expanded=${cmp.ariaLink}`)
  check('② 入库详情零网页外跳', cmp.blankInDetail === 0, `blank=${cmp.blankInDetail}`)
  check('① 链接卡不再是截断正文形态', cmp.clamped === false, `line-clamp=${cmp.clamped}`)
  await page.screenshot(path.join(OUT, '2_ingest_detail_with_link_card.png'))

  // 展开链接卡 → 详情 + APP 内跳 + 入库动作，零外跳
  await page.evaluate(() => document.querySelector('[data-testid="tg-link-row"]')?.click())
  await sleep(1500)
  const after = await page.evaluate(() => {
    const d = document.querySelector('[data-testid="tg-link-detail"]')
    return {
      linkDetail: !!d,
      openApp: !!document.querySelector('[data-testid="tg-link-open-app"]'),
      ingest: !!document.querySelector('[data-testid="tg-link-ingest"]'),
      blank: document.querySelectorAll('[data-testid="tg-link-detail"] a[target="_blank"]').length,
      captionLen: (d?.innerText || '').length,
    }
  })
  check('① 链接卡展开后出现详情（caption 全文）', after.linkDetail && after.captionLen > 40, `len=${after.captionLen}`)
  check('② 唯一跳转出口 = APP 内定位', after.openApp && after.blank === 0, `openApp=${after.openApp} blank=${after.blank}`)
  check('链接卡保留入库动作', after.ingest, `ingest=${after.ingest}`)
  await page.screenshot(path.join(OUT, '3_link_card_expanded.png'))

  const errs = page.pageErrors()
  const warns = page.consoleErrors().filter((e) => /cannot be a descendant|hydrate/i.test(e))
  check('无 React 无效结构警告（button 未嵌套）', warns.length === 0 && errs.length === 0, `warns=${warns.length} pageErrors=${errs.length}`)

  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ results, cmp, after }, null, 2))
  const fail = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - fail}/${results.length} checks passed.`)
  await browser.close()
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('VERIFY FAILED', e); process.exit(1) })
