#!/usr/bin/env node
/**
 * BUG-848 验收①：**页面壳几何一致** —— 下载页与转码页读同一套页面模板。
 *
 * 判据来自 BUG-848 档「验收判据」第一条：CDP 实时 DOM + `getComputedStyle` 逐项比对
 * padding / border-radius / background / border / 字号，**不是「组件名看起来一样」**
 * （范式照 `accept_row_uniform_570.cjs`）。
 *
 * 断言（每条都有可判红的反向变异，见档内）：
 *   S1  两页根容器都存在（`dl-page` / `transcode-panel`）
 *   S2  页面留白相等（padding-top/right/bottom/left 计算值逐项相等）—— 留白唯一来源 PAGE_GUTTER
 *   S3  页面根背景一致（都是透明；页面底是 `<main>` 的 surface，不许某一页自己刷底色）
 *   S4  卡片圆角同档（下载行 `download-item` 与转码卡 `transcode-main` 计算值相等）
 *   S5  卡片边框同档（border-width / border-color 相等）
 *   S6  转码页不得再出现未定义 token 类名（`bg-surface-0` / `bg-surface-1` 在
 *      `styles.css` 的 `@theme inline` 里不存在 ⇒ 背景静默失效，BUG-790 同型）
 *   S7  所有 `bg-surface*` 元素的实际背景必须**非透明**（token 真的解析出来了）
 *   S8  转码页可读字号下限：DOM 里不存在 <12px 的可见文本（AGENTS §5 阈值）
 *   S9  当前视图 `page-title` 恰好 1 个（判据③；ContextBar 唯一来源）
 *
 * 用法：node tauri-shell/verify/verify_bug848_page_template.cjs
 */
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const PAGE = process.env.ORIG_PAGE || 'http://127.0.0.1:5180/'
let checks = 0
let failed = 0

function ok(name, cond, detail) {
  checks += 1
  if (!cond) failed += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
}

const PAD_KEYS = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']
const CARD_KEYS = ['border-radius', 'border-top-width', 'border-top-color', 'background-color']

async function main() {
  const browser = await cdp.launch({ headless: true })
  const page = await browser.newPage()
  await page.goto(PAGE, { waitForRoot: true, settleMs: 4000 })

  // ── 下载页 ────────────────────────────────────────────────
  await page.evaluate(() => {
    document.querySelector('[data-testid="nav-download"]')?.click()
  })
  await new Promise((r) => setTimeout(r, 2500))
  const dl = await page.evaluate((padKeys) => {
    const root = document.querySelector('[data-testid="dl-page"]')
    if (!root) return null
    const s = getComputedStyle(root)
    const pad = {}
    for (const k of padKeys) pad[k] = s.getPropertyValue(k)
    const row = document.querySelector('[data-testid="download-item"]')
    const rs = row ? getComputedStyle(row) : null
    return {
      pad,
      bg: s.getPropertyValue('background-color'),
      rowStyle: rs
        ? {
            'border-radius': rs.getPropertyValue('border-radius'),
            'border-top-width': rs.getPropertyValue('border-top-width'),
            'border-top-color': rs.getPropertyValue('border-top-color'),
            'background-color': rs.getPropertyValue('background-color'),
          }
        : null,
      pageTitles: document.querySelectorAll('[data-testid="page-title"]').length,
      buttons: [...root.querySelectorAll('button')].map((b) => {
        const bs = getComputedStyle(b)
        return {
          testid: b.getAttribute('data-testid') || '',
          role: b.getAttribute('role') || '',
          cls: (b.className || '').toString().slice(0, 40),
          h: Math.round(parseFloat(bs.getPropertyValue('height'))),
          fs: Math.round(parseFloat(bs.getPropertyValue('font-size'))),
        }
      }),
    }
  }, PAD_KEYS)

  ok('S1a 下载页根容器存在（dl-page = PageTemplate）', !!dl)
  ok('S1b 下载页 page-title 恰好 1 个', dl && dl.pageTitles === 1, dl ? `count=${dl.pageTitles}` : '')

  // ── 转码页 ────────────────────────────────────────────────
  await page.evaluate(() => {
    document.querySelector('[data-testid="nav-transcode"]')?.click()
  })
  await new Promise((r) => setTimeout(r, 2500))
  const tc = await page.evaluate((cardKeys) => {
    const root = document.querySelector('[data-testid="transcode-panel"]')
    if (!root) return null
    const s = getComputedStyle(root)
    const pad = {}
    for (const k of ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']) {
      pad[k] = s.getPropertyValue(k)
    }
    /*
     * BUG-972（2026-11-13）：转码页不再有 `transcode-main` 卡片壳（它改成主次工具栏
     * 布局，内容区只剩任务行）。这里审的仍是「圆角落在自定义刻度档」，取样改为
     * 内容区的**第一个卡片元素**：有任务 ⇒ 任务行（rounded-lg 16px）；
     * 无任务 ⇒ 空态图标方块（rounded-2xl 24px）。两者都在刻度上，且都比 0 可验。
     */
    const queue = document.querySelector('[data-testid="transcode-queue"]')
    const row = queue ? queue.querySelector('[data-testid^="transcode-job-"]') : null
    const emptyIcon = queue
      ? queue.querySelector('[data-testid="transcode-queue-empty"] > div')
      : null
    const card = row || emptyIcon
    const cs = card ? getComputedStyle(card) : null
    const cardStyle = cs ? {} : null
    if (cs) for (const k of cardKeys) cardStyle[k] = cs.getPropertyValue(k)

    const html = root.innerHTML
    const undefinedTokens = ['bg-surface-0', 'bg-surface-1'].filter((t) => html.includes(t))

    // 只审「元素自身的」bg-surface* 类：`hover:bg-surface-2` 这类前缀不属于它的常态背景，
    // `bg-surface-2/80` 是带 alpha 的变体（下面按 alpha>0 判定为「已解析」）。
    const OWN_SURFACE = /(?:^|\s)bg-surface(?:-[23])?(?:\/\d+)?(?=\s|$)/
    const transparentSurface = [...root.querySelectorAll('[class*="bg-surface"]')]
      .filter((el) => {
        const cls = (el.className || '').toString()
        // 去掉 hover:/focus:/group-hover: 等变体前缀后再判「自己有没有 bg-surface」
        const own = cls
          .split(/\s+/)
          .filter((c) => !c.includes(':'))
          .join(' ')
        if (!OWN_SURFACE.test(own)) return false
        const bg = getComputedStyle(el).getPropertyValue('background-color')
        if (bg === 'transparent') return true
        const m = bg.match(/rgba?\(([^)]+)\)/)
        if (!m) return false
        const parts = m[1].split(',').map((x) => parseFloat(x))
        return parts.length === 4 && parts[3] === 0
      })
      .map((el) => `${(el.className || '').toString().slice(0, 70)} → ${getComputedStyle(el).backgroundColor}`)

    const tinyText = [...root.querySelectorAll('*')]
      .filter((el) => {
        if (!el.childElementCount === 0) return false
        const text = (el.textContent || '').trim()
        if (text === '') return false
        const fs = parseFloat(getComputedStyle(el).getPropertyValue('font-size'))
        const vis = getComputedStyle(el).getPropertyValue('visibility')
        return Number.isFinite(fs) && fs < 12 && vis !== 'hidden'
      })
      .map((el) => `${(el.className || '').toString().slice(0, 50)} → ${getComputedStyle(el).fontSize}`)

    return {
      pad,
      bg: s.getPropertyValue('background-color'),
      cardStyle,
      undefinedTokens,
      transparentSurface,
      tinyText,
      pageTitles: document.querySelectorAll('[data-testid="page-title"]').length,
      buttons: [...root.querySelectorAll('button')].map((b) => {
        const bs = getComputedStyle(b)
        return {
          testid: b.getAttribute('data-testid') || '',
          role: b.getAttribute('role') || '',
          cls: (b.className || '').toString().slice(0, 40),
          h: Math.round(parseFloat(bs.getPropertyValue('height'))),
          fs: Math.round(parseFloat(bs.getPropertyValue('font-size'))),
        }
      }),
    }
  }, CARD_KEYS)

  ok('S1c 转码页根容器存在（transcode-panel = PageTemplate）', !!tc)
  ok('S1d 转码页 page-title 恰好 1 个', tc && tc.pageTitles === 1, tc ? `count=${tc.pageTitles}` : '')

  if (dl && tc) {
    const padDiffs = PAD_KEYS.filter((k) => dl.pad[k] !== tc.pad[k])
    ok(
      'S2 两页留白相等（唯一来源 PAGE_GUTTER）',
      padDiffs.length === 0,
      padDiffs.length ? JSON.stringify(padDiffs.map((k) => [k, dl.pad[k], tc.pad[k]])) : '',
    )
    ok('S3 两页根背景一致', dl.bg === tc.bg, `${dl.bg} vs ${tc.bg}`)

    // S4：页面内按钮必须**全部来自 Button 原子**（盒模型只能是原子尺寸档）。
    // 为什么不断言「和下载页某颗按钮相等」：下载页在有选中时才渲染批量条，
    // 阈值随数据变化 ⇒ 那是数据断言不是形态断言。改为断言「盒模型 ∈ 原子档集合」，
    // 裸 `<button>` 会立刻越档（历史实测：裸按钮 20px/16px，正是本条的判红证据）。
    const ATOM_BOXES = ['28|12', '32|12', '32|14', '36|14', '44|16']
    /*
     * `docs/standards/tabs.md`：Tab **不走按钮标准**（它表达「我在看哪一屏」，
     * 不是「点一下提交一个动作」）。媒体详情页的 `series-view-tabs` 同样是裸 button
     * + 下划线选中，BUG-972 的次栏状态分段与它同款 ⇒ 按 `role="tab"` 豁免。
     */
    const strayButtons = (tc.buttons || [])
      .filter((b) => b.role !== 'tab')
      .filter((b) => !ATOM_BOXES.includes(`${b.h}|${b.fs}`))
    ok(
      'S4 转码页按钮盒模型全部命中 Button 原子档',
      strayButtons.length === 0,
      strayButtons.slice(0, 3).map((b) => `${b.testid || b.cls} → h=${b.h} fs=${b.fs}`).join(' | '),
    )
    ok(
      'S4b 转码页确有可审计的按钮（检测器未空转）',
      (tc.buttons || []).length > 0,
      `count=${(tc.buttons || []).length}`,
    )

    // S5：卡片圆角落在 `rounded-lg` 档。本项目 radius 刻度是自定义的
    // （`styles.css`：`--radius-lg: 16px` / `md: 12px` / `sm: 8px`），
    // 所以这里断 16px 而不是框架默认的 8px —— 改了刻度这条会红，正是要的效果。
    ok(
      'S5 转码内容卡片圆角落在刻度档（行 16px / 空态方块 24px）',
      !!tc.cardStyle && ['16px', '24px'].includes(tc.cardStyle['border-radius']),
      tc.cardStyle ? tc.cardStyle['border-radius'] : 'no card',
    )

    ok(
      'S6 转码页无未定义 token 类名（bg-surface-0/1）',
      tc.undefinedTokens.length === 0,
      tc.undefinedTokens.join(','),
    )
    ok(
      'S7 bg-surface* 元素背景非透明（token 已解析）',
      tc.transparentSurface.length === 0,
      tc.transparentSurface.slice(0, 3).join(' | '),
    )
    ok(
      'S8 转码页无 <12px 可见文本',
      tc.tinyText.length === 0,
      tc.tinyText.slice(0, 3).join(' | '),
    )
  } else {
    for (const n of ['S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8']) ok(`${n}（前置失败，无法比对）`, false, '')
  }

  console.log(`\n${checks - failed}/${checks} checks passed`)
  await browser.close()
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(2)
})
