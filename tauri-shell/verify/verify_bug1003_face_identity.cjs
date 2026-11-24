#!/usr/bin/env node
/**
 * ★ BUG-1003 第五次裁定「要绝对一致,不能有任何区别」**真实运行态零差异验收**。
 *
 * 前四次都只验了 A 入库面 / B 链接卡，C 频道流（用户第二张截图）从未纳入比对。
 * 本脚本在活栈上同时取：
 *   · A 面 = 收集规则命中面板的折叠行（用户第一张截图）
 *   · C 面 = 频道内容流的单条卡 + 相册卡（用户第二张截图）
 * 逐字比对 §0 的全部字段：外壳 className、缩略图档位与实际像素、
 * 标题 className、标签芯片 className、meta 行 className、动作序列与外观、
 * chevron、折叠行内 caption 全文数。任何一项不同即 FAIL。
 *
 * 截图落 verify/evidence/BUG-1003/7_*.png - 9_*.png。
 * 运行：node verify/verify_bug1003_face_identity.cjs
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

function compare(name, x, y, fields) {
  for (const f of fields) {
    const a = JSON.stringify(x?.[f])
    const b = JSON.stringify(y?.[f])
    check(`${name} :: ${f} 逐字一致`, a === b && a !== 'undefined', `A=${a} C=${b}`)
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1100 })
  await page.goto('http://127.0.0.1:5180/', { waitUntil: 'domcontentloaded', timeoutMs: 60000 })
  await sleep(3200)
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  await sleep(5200)

  /* ---------- C 面：频道内容流（用户第二张截图所在界面） ---------- */
  let feedCount = await page.evaluate(() => document.querySelectorAll('[data-card-shell="row"]').length)
  if (!feedCount) {
    // 未选中频道时点中栏第一条，再等渲染（真实栈上频道流不是恒定挂载的）。
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid^="tg-channel-"], [data-testid^="tg-middle-channel"]')
      c?.click()
    })
    await sleep(4500)
    feedCount = await page.evaluate(() => document.querySelectorAll('[data-card-shell="row"]').length)
  }
  check('C 面频道流已渲染统一模板折叠行', feedCount > 0, `rows=${feedCount}`)
  const feed = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-card-shell="row"]')]
    const album = rows.find((r) => r.hasAttribute('data-album-count') || !!r.querySelector('[data-testid="tg-album-chip"]'))
    const single = rows.find((r) => r !== album)
    const snap = (el) => {
      if (!el) return null
      const norm = (s) => (s || '').replace(/hover:bg-surface-2\/60|bg-surface-2\/70|transition-colors/g, '').replace(/\s+/g, ' ').trim()
      const thumb = el.querySelector('[data-testid="tg-thumb"]')
      const rect = thumb ? thumb.getBoundingClientRect() : null
      const title = [...el.querySelectorAll('p')].find((p) => p.className.includes('text-[13px]'))
      const meta = el.querySelector('[class*="gap-x-2"]')
      const tag = el.querySelector('[data-tag]')
      return {
        shell: norm(el.className),
        thumbSize: thumb?.getAttribute('data-thumb-size') ?? '',
        thumbW: rect ? Math.round(rect.width) : 0,
        thumbH: rect ? Math.round(rect.height) : 0,
        titleClass: title?.className ?? '',
        tagClass: tag?.className ?? '',
        metaClass: meta?.className ?? '',
        actions: [...el.querySelectorAll('[data-card-action]')].map((a) => ({
          action: a.getAttribute('data-card-action'), cls: a.className,
        })),
        chevron: !!el.querySelector('button[aria-expanded]'),
        captionParagraphs: el.querySelectorAll('p[class*="whitespace-pre-wrap"]').length,
        wideCovers: el.querySelectorAll('[class*="w-40"], [class*="min-h-32"], [class*="aspect-square"]').length,
      }
    }
    return {
      total: rows.length,
      single: snap(single),
      album: snap(album),
      blankAnchors: document.querySelectorAll('a[target="_blank"]').length,
      externalIcons: document.querySelectorAll('svg[class*="external-link"]').length,
      legacyCovers: document.querySelectorAll('[data-testid="album-cover-count"]').length,
      legacyTiles: document.querySelectorAll('[data-testid^="tg-album-tile-"][class*="aspect-square"]').length,
      captionFullInRows: rows.reduce((n, r) => n + r.querySelectorAll('p[class*="whitespace-pre-wrap"]').length, 0),
    }
  })
  await page.screenshot(path.join(OUT, '8_face_C_feed.png'))

  check('C 面零网页外跳', feed.blankAnchors === 0 && feed.externalIcons === 0,
    `anchors=${feed.blankAnchors} icons=${feed.externalIcons}`)
  check('C 面旧大封面/数字角标/宫格方片已绝迹',
    feed.legacyCovers === 0 && feed.legacyTiles === 0 && (feed.single?.wideCovers ?? 0) === 0,
    `covers=${feed.legacyCovers} tiles=${feed.legacyTiles} wide=${feed.single?.wideCovers}`)
  check('C 面折叠行不再直出 caption 全文', feed.captionFullInRows === 0,
    `paragraphs=${feed.captionFullInRows}`)
  check('C 面单条与相册卡同壳同尺寸',
    !!feed.single && !!feed.album && feed.single.shell === feed.album.shell &&
    feed.single.thumbSize === feed.album.thumbSize,
    `single=${feed.single?.shell}/${feed.single?.thumbSize} album=${feed.album?.shell}/${feed.album?.thumbSize}`)

  /* ---------- A 面：收集规则命中面板（用户第一张截图所在界面） ---------- */
  await page.evaluate(SET_INPUT, '[data-testid="tg-global-search-input"]', '')
  await sleep(1200)
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
    const withHits = rows.find((r) => /\d/.test(r.querySelector('[data-testid="tg-filter-hits-count"]')?.textContent ?? ''))
    ;(withHits ?? rows[0])?.querySelector('button')?.click()
  })
  let filterRows = 0
  for (let i = 0; i < 16 && !filterRows; i++) {
    await sleep(1600)
    filterRows = await page.evaluate(() => document.querySelectorAll('[data-testid="tg-filter-origin-link"]').length)
  }
  check('A 面收集规则命中面板已渲染（用户第一张截图）', filterRows > 0, `rows=${filterRows}`)
  const ingest = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-card-shell="row"]')]
    const el = rows.find((r) => r.querySelector('[data-testid="tg-filter-origin-link"]')) ?? rows[0]
    if (!el) return null
    const norm = (s) => (s || '').replace(/hover:bg-surface-2\/60|bg-surface-2\/70|transition-colors/g, '').replace(/\s+/g, ' ').trim()
    const thumb = el.querySelector('[data-testid="tg-thumb"]')
    const rect = thumb ? thumb.getBoundingClientRect() : null
    const title = [...el.querySelectorAll('p')].find((p) => p.className.includes('text-[13px]'))
    const meta = el.querySelector('[class*="gap-x-2"]')
    const tag = el.querySelector('[data-tag]')
    return {
      total: rows.length,
      shell: norm(el.className),
      thumbSize: thumb?.getAttribute('data-thumb-size') ?? '',
      thumbW: rect ? Math.round(rect.width) : 0,
      thumbH: rect ? Math.round(rect.height) : 0,
      titleClass: title?.className ?? '',
      tagClass: tag?.className ?? '',
      metaClass: meta?.className ?? '',
      actions: [...el.querySelectorAll('[data-card-action]')].map((a) => ({
        action: a.getAttribute('data-card-action'), cls: a.className,
      })),
      chevron: !!el.querySelector('button[aria-expanded]'),
      captionParagraphs: el.querySelectorAll('p[class*="whitespace-pre-wrap"]').length,
      blankAnchors: document.querySelectorAll('a[target="_blank"]').length,
    }
  })
  await page.screenshot(path.join(OUT, '7_face_A_ingest.png'))

  check('A 面折叠行存在', !!ingest, `rows=${ingest?.total}`)
  check('A 面零网页外跳', (ingest?.blankAnchors ?? 1) === 0, `anchors=${ingest?.blankAnchors}`)

  /* ---------- §0 零差异：A 面 vs C 面逐字比对 ---------- */
  const C = feed.album ?? feed.single
  compare('A(收集规则) vs C(频道流)', ingest, C, [
    'shell', 'thumbSize', 'thumbW', 'thumbH', 'titleClass',
    'metaClass', 'actions', 'chevron', 'captionParagraphs',
  ])
  if (ingest?.tagClass && C?.tagClass) {
    check('A vs C :: tagClass 逐字一致', ingest.tagClass === C.tagClass,
      `A=${ingest.tagClass} C=${C.tagClass}`)
  }
  check('两面缩略图同为 72×72',
    ingest?.thumbW === 72 && ingest?.thumbH === 72 && C?.thumbW === 72 && C?.thumbH === 72,
    `A=${ingest?.thumbW}x${ingest?.thumbH} C=${C?.thumbW}x${C?.thumbH}`)
  /* ★ 2026-11-24 裁定：入库是核心动作，频道流（C 面）折叠行常驻 ingest 主位；
     入库面（A 面，筛选工作台）仍是"勾选 + 面板批量入库"，行内只 openInApp。
     旧断言要求两面都只有 [openInApp]，与新主次冲突，故改为分面判据。 */
  const ingestActions = (ingest?.actions ?? []).map((a) => a.action)
  const channelActions = (C?.actions ?? []).map((a) => a.action)
  check('入库面动作集 [openInApp]（勾选在行首、批量入库在面板）',
    JSON.stringify(ingestActions) === '["openInApp"]',
    `A=${JSON.stringify(ingest?.actions)}`)
  check('频道流折叠行含 ingest 核心动作主位（用户裁定 M3）',
    channelActions.includes('ingest') && channelActions.includes('openInApp'),
    `C=${JSON.stringify(C?.actions)}`)

  fs.writeFileSync(path.join(OUT, 'result_face_identity.json'), JSON.stringify({
    time: new Date().toISOString(), feed, ingest, results,
  }, null, 2))
  const fail = results.filter((r) => !r.ok)
  console.log(`\n${results.length - fail.length}/${results.length} checks passed.`)
  await browser.close()
  process.exit(fail.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(2) })
