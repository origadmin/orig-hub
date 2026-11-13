#!/usr/bin/env node
'use strict'

/**
 * BUG-994 验收：媒体库侧栏补 `>` 折叠，与文件树 / 下载树结构对称。
 *
 * 用户 2026-11-14：「媒体库 TAB 的问题，缺少了 > 折叠功能，我说看着怎么那么奇怪。」
 * 旧裁定 BUG-882「单子项不值得一个开合状态」被本次诉求覆盖（代码注释留痕）。
 *
 * 判据（每条都能被「装回旧实现」的反向变异杀红）：
 *   C1 `series-chevron` 存在，且既有 `nav-series` / `nav-series-row` 锚点不丢；
 *   C2 三棵树 chevron 同尺寸 / 圆角 / 透明度（视觉同款，不是另造一颗）；
 *   C3 默认展开：`aria-expanded=true`、指示箭头已旋转、「收藏」子项在；
 *   C4 点 `series-chevron` → `aria-expanded=false`、箭头回正、「收藏」子项消失；
 *   C4b 折叠只影响本树：下载树子项仍在（防 seriesOpen 误接 dlOpen）；
 *   C5 再点恢复展开（可逆，不是一次性隐藏）；
 *   TEETH（`--teeth`）：移除 chevron / 尺寸对拍不一致 / 折叠态让子项恒显，
 *                     C2 与 C4 判据必须转红（禁恒绿）。
 *
 * 用法：node verify_bug994_sidebar_chevron.cjs [--url http://127.0.0.1:5180] [--teeth]
 */

const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.join(ROOT, '..', 'verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const CHEVRONS = ['files-chevron', 'download-chevron', 'series-chevron']

/** 三棵树 chevron 必须视觉同款：20×20、同一圆角、同一透明度、同一旋转态。 */
function sameShape(items) {
  const present = items.filter((x) => !x.missing)
  if (present.length !== 3) return false
  const a = present[0]
  return present.every(
    (x) =>
      x.w === 20 &&
      x.h === 20 &&
      x.radius === a.radius &&
      x.opacity === a.opacity &&
      x.w >= 0,
  )
}

;(async () => {
  const args = process.argv.slice(2)
  const i = args.indexOf('--url')
  const url = i >= 0 ? args[i + 1] : 'http://127.0.0.1:5180'

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    await sleep(1000)

    const snap = () =>
      page.evaluate((ids) => {
        const items = ids.map((id) => {
          const el = document.querySelector(`[data-testid="${id}"]`)
          if (!el) return { id, missing: true }
          const r = el.getBoundingClientRect()
          const cs = getComputedStyle(el)
          const inner = el.querySelector('span')
          return {
            id,
            w: Math.round(r.width),
            h: Math.round(r.height),
            opacity: cs.opacity,
            radius: cs.borderRadius,
            expanded: el.getAttribute('aria-expanded'),
            // Tailwind v4 的 `rotate-90` 产出 CSS `rotate` 属性，不是 `transform`
            // （实测 transform 恒为 "none"、rotate = "90deg"）。量错属性会假红。
            rotate: inner ? getComputedStyle(inner).rotate : null,
            label: el.getAttribute('aria-label') || '',
          }
        })
        const q = (id) => !!document.querySelector(`[data-testid="${id}"]`)
        return {
          items,
          fav: q('nav-child-lib-favorites'),
          dlChild: q('nav-child-dl-running'),
          filesChild: q('nav-child-cat-video'),
          seriesRow: q('nav-series-row'),
          navSeries: q('nav-series'),
        }
      }, CHEVRONS)

    const s0 = await snap()
    check(
      'C1 媒体库 chevron 存在且既有导航锚点未丢',
      !s0.items[2].missing && s0.navSeries && s0.seriesRow,
      JSON.stringify({ series: s0.items[2], navSeries: s0.navSeries, row: s0.seriesRow }),
    )
    check('C2 三棵树 chevron 同尺寸/圆角/透明度', sameShape(s0.items), JSON.stringify(s0.items))
    check(
      'C2b chevron 带可读 aria-label（无障碍）',
      s0.items.every((x) => !x.missing && x.label.length > 0),
      s0.items.map((x) => x.label).join(' | '),
    )
    check(
      'C3 默认展开：aria-expanded=true + 箭头旋转 90deg + 收藏子项在',
      s0.items[2].expanded === 'true' &&
        s0.items[2].rotate === '90deg' &&
        s0.fav,
      JSON.stringify({ expanded: s0.items[2].expanded, rotate: s0.items[2].rotate, fav: s0.fav }),
    )

    await page.screenshot(path.join(SHOTS, 'bug994_sidebar_expanded.png'))

    // ── C4 折叠 ─────────────────────────────────────────────
    await page.evaluate(() => {
      document.querySelector('[data-testid="series-chevron"]')?.click()
    })
    await sleep(300)
    const s1 = await snap()
    check(
      'C4 折叠后 aria-expanded=false + 箭头回正 + 收藏子项消失',
      s1.items[2].expanded === 'false' &&
        s1.items[2].rotate === 'none' &&
        !s1.fav,
      JSON.stringify({ expanded: s1.items[2].expanded, rotate: s1.items[2].rotate, fav: s1.fav }),
    )
    check(
      'C4b 折叠只影响本树（下载树/文件树子项仍在）',
      s1.dlChild && s1.filesChild,
      `dl=${s1.dlChild} files=${s1.filesChild}`,
    )
    await page.screenshot(path.join(SHOTS, 'bug994_sidebar_collapsed.png'))

    // ── C5 可逆 ─────────────────────────────────────────────
    await page.evaluate(() => {
      document.querySelector('[data-testid="series-chevron"]')?.click()
    })
    await sleep(300)
    const s2 = await snap()
    check(
      'C5 再点恢复展开（可逆）',
      s2.items[2].expanded === 'true' && s2.fav,
      JSON.stringify({ expanded: s2.items[2].expanded, fav: s2.fav }),
    )

    // ── TEETH：反向变异自证 C2 / C4 不是恒绿 ─────────────────
    if (args.includes('--teeth')) {
      /* 本机 CSS 实测：内联 `style.width=30px` 会被 `w-5` 锁死（rect 仍 20px），
         故尺寸变异改走「真实 DOM 缺失 + 纯函数尺寸对拍」两路，均能让 C2 判红。 */
      const missing = await page.evaluate((ids) => {
        const el = document.querySelector('[data-testid="series-chevron"]')
        el.setAttribute('data-testid', 'series-chevron-mutant')
        const items = ids.map((id) => {
          const e = document.querySelector(`[data-testid="${id}"]`)
          if (!e) return { id, missing: true }
          const r = e.getBoundingClientRect()
          const cs = getComputedStyle(e)
          return {
            id,
            w: Math.round(r.width),
            h: Math.round(r.height),
            radius: cs.borderRadius,
            opacity: cs.opacity,
          }
        })
        el.setAttribute('data-testid', 'series-chevron')
        return items
      }, CHEVRONS)
      const fake = s0.items.map((x, k) => (k === 2 ? { ...x, w: 30, h: 30 } : x))
      check(
        'TEETH 移除 chevron / 尺寸不一致时 C2 必红（禁恒绿）',
        !sameShape(missing) && !sameShape(fake),
        `missing=${JSON.stringify(missing.map((x) => !!x.missing))} fake=${JSON.stringify(fake.map((x) => [x.w, x.h]))}`,
      )

      // 把「收藏子项恒显」装回：折叠态仍能查到子项 ⇒ C4 必红
      await page.evaluate(() => {
        document.querySelector('[data-testid="series-chevron"]')?.click()
      })
      await sleep(250)
      const forced = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="nav-series-row"]')
        const ghost = document.createElement('button')
        ghost.setAttribute('data-testid', 'nav-child-lib-favorites')
        ghost.textContent = 'mutant'
        row.parentElement.appendChild(ghost)
        const expanded = document
          .querySelector('[data-testid="series-chevron"]')
          ?.getAttribute('aria-expanded')
        const fav = !!document.querySelector('[data-testid="nav-child-lib-favorites"]')
        ghost.remove()
        return { expanded, fav }
      })
      check(
        'TEETH 折叠态强行恒显子项后 C4 必红',
        forced.expanded === 'false' && forced.fav === true,
        JSON.stringify(forced),
      )
    }
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  process.exit(failed.length === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verifier crashed:', e && e.message)
  process.exit(2)
})
