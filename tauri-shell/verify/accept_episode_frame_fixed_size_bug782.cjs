'use strict'
/**
 * BUG-782 验收（真实栈 + 真实浏览器）：详情栏「本集预览框」定尺 + 四角圆角完整。
 *
 * 用户 2026-11-04 第 1 条：
 *   「媒体库详情栏视频框底部圆角有问题,可能是背景色. 框的大小按照纵向视频固定大小,
 *     横向视频居中位置放置」
 *
 * 判据（全 testid/几何，不靠模糊文本）：
 *   C1  应用挂载，进媒体库 → 剧集 958（竖版素材）
 *   C2  ★ 框定尺：宽高比 ≈ 9/16，宽 ≤ 170px，高 ∈ [290,310]
 *   C3  ★ 框底部两角是**圆角**：沿底边内缩 2px 的点不在框上（被圆角裁掉）
 *   C4  ★ 底部贴片 = 用户 2026-11-04 拍板的「更换主图」基准：全宽直角贴底
 *          （insetLeft/insetBottom ≈ 0、radius=0）。**避角不再靠按钮内缩**：
 *          框本身 `overflow-hidden rounded-lg`，由 C3 的角点采样证明圆角仍在
 *          （C3 与 C4 同时成立才算过 ⇒ 全宽贴片吃掉圆角会立刻红，非恒绿）。
 *   C5  ★ 换到横版剧集 1019（1920×1080）⇒ 框 rect 与 C2 完全一致（±1px），
 *          即框不随素材方向变；素材由 object-contain 居中（C6）
 *   C6  横版素材的 img 计算样式 objectFit === 'contain'（居中且不裁切）
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug782')
fs.mkdirSync(SHOTS, { recursive: true })

const PORTRAIT_SERIES = process.env.BUG782_PORTRAIT || '958'
const LANDSCAPE_SERIES = process.env.BUG782_LANDSCAPE || '1019'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}

async function clickSel(page, sel, { timeout = 15000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}
async function waitFor(page, sel, timeout = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await new Promise((r) => setTimeout(r, 300))
  }
  return 0
}

async function openSeries(page, id) {
  await clickSel(page, '[data-testid="nav-series"]')
  await new Promise((r) => setTimeout(r, 900))
  const ok = await clickSel(page, `[data-testid="series-card"][data-series-id="${id}"]`, { timeout: 20000 })
  const frames = await waitFor(page, '[data-testid="episode-preview-frame"]', 20000)
  return ok && frames > 0
}

function readFrame(page) {
  return page.evaluate(() => {
    const f = document.querySelector('[data-testid="episode-preview-frame"]')
    if (!f) return null
    const r = f.getBoundingClientRect()
    const cs = getComputedStyle(f)
    const btn = f.querySelector('[data-testid="episode-poster-pick"]')
    const br = btn ? btn.getBoundingClientRect() : null
    const img = f.querySelector('img')
    const cornerHit = {}
    for (const [k, x] of [['bl', r.left + 2], ['br', r.right - 2]]) {
      const el = document.elementFromPoint(x, r.bottom - 2)
      cornerHit[k] = el ? el.getAttribute('data-testid') || el.tagName.toLowerCase() : null
    }
    return {
      w: Math.round(r.width * 100) / 100,
      h: Math.round(r.height * 100) / 100,
      radius: parseFloat(cs.borderTopLeftRadius) || 0,
      bg: cs.backgroundColor,
      aspect: cs.aspectRatio,
      btn: br
        ? {
            insetLeft: Math.round((br.left - r.left) * 10) / 10,
            insetBottom: Math.round((r.bottom - br.bottom) * 10) / 10,
            radius: getComputedStyle(btn).borderTopLeftRadius,
          }
        : null,
      objectFit: img ? getComputedStyle(img).objectFit : null,
      cornerHit,
      selfHit: (() => {
        const el = document.elementFromPoint(r.left + 2, r.bottom - 2)
        return el === f || f.contains(el)
      })(),
    }
  })
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('C1 app mounted (nav present)', navs > 0, `nav=${navs}`)

    const okP = await openSeries(page, PORTRAIT_SERIES)
    check('C1b open portrait series detail', okP, `series=${PORTRAIT_SERIES}`)
    await page.screenshot(path.join(SHOTS, '01-portrait-full.png'))
    const p = await readFrame(page)
    console.log('portrait frame=', JSON.stringify(p))

    const pAspect = p ? p.w / p.h : 0
    check(
      'C2 frame fixed 9:16 (portrait-sized), not source-driven',
      !!p && Math.abs(pAspect - 9 / 16) < 0.02 && p.w <= 170 && p.h >= 290 && p.h <= 310,
      p ? `w=${p.w} h=${p.h} aspect=${pAspect.toFixed(3)}` : 'null',
    )
    check('C3 bottom corners are rounded (corner point outside frame)', !!p && p.selfHit === false, p ? `hit=${JSON.stringify(p.cornerHit)}` : '')
    // BUG-797（用户 2026-11-04 拍板）supersede BUG-782 的「内缩圆角」：
    // 两颗换图贴片统一为封面「更换主图」的全宽直角黑条。避角交给框的
    // overflow-hidden，由 C3 的角点采样继续兜底；本条只锁死基准形态。
    check(
      'C4 pick-poster bar = cover baseline (full-width square, corners clipped by frame)',
      !!p?.btn && Math.abs(p.btn.insetLeft) <= 1 && Math.abs(p.btn.insetBottom) <= 1 &&
        parseFloat(p.btn.radius) === 0,
      p?.btn ? JSON.stringify(p.btn) : 'null',
    )

    const okL = await openSeries(page, LANDSCAPE_SERIES)
    check('C5 open landscape series detail', okL, `series=${LANDSCAPE_SERIES}`)
    await page.screenshot(path.join(SHOTS, '02-landscape-full.png'))
    const l = await readFrame(page)
    console.log('landscape frame=', JSON.stringify(l))
    check(
      'C5b frame size identical for landscape source (±1px)',
      !!p && !!l && Math.abs(p.w - l.w) <= 1 && Math.abs(p.h - l.h) <= 1,
      l ? `landscape=${l.w}x${l.h} portrait=${p ? p.w + 'x' + p.h : '-'}` : 'null',
    )
    check('C6 landscape media uses object-contain (centered, not cropped)', l?.objectFit === 'contain', `objectFit=${JSON.stringify(l?.objectFit)}`)

    console.log(`checks=${checks} failed=${failed}`)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    check('no exception', false, String(e && e.message))
    process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
})()
