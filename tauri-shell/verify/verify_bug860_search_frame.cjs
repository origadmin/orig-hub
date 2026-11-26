'use strict'

/**
 * verify_bug860_search_frame.cjs — 搜索框「叠影」（框里套框）回归验收（BUG-860）。
 *
 * 用户 2026-11-10 第 2 条原话：
 *   「搜索出现回退. 之前的搜索是标准的,现在出现叠影,显示效果出现样式退化.」
 *
 * 缺陷形态（修复前 CDP 实测）：容器画一层 `rounded-md border bg-surface-2/40 px-2`
 * （x=616 y=50 w=320 h=28），内层 `Input` 的模板又画一层 `rounded-md border bg-surface px-3`
 * （x=647 y=51 w=280 h=26）—— 上下各内缩 1px 的两条平行边 + 两层不通透底色 = 叠影。
 *
 * 判据（每个搜索框都要过，缺一不算通过）：
 *   A. 复合字段的唯一可见框归容器：内层 input 边框 = 0、圆角 = 0、底色全透明。
 *   B. 「可见框计数」= 1（input + 容器两层里只有一层有边），且那层就是容器。
 *   C. 反恒绿：临时把内层改成 1px 边 + 圆角，计数必须变成 2、圆角必须非 0
 *      （证明 A/B 的检测器不是空转），撤销后必须回到 1 / 0。
 *   D. 真实截图落盘（1440×900 视口，两个搜索框各一张）。
 *   E. （BUG-1189）两个搜索框的容器高度必须都是 32px，`sm` 按钮同高；
 *      把容器临时改回 28px 必须判红（反向证伪）。
 *
 * 覆盖两个搜索框：文件视图 `media-search-input`、TG 视图 `tg-global-search-input`
 * （同一个 `ClearableInput` 模板，但两处调用方各自传过 containerClassName —— 只测一处
 * 会出现「改了一处、另一处还叠着」）。
 */

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')
const endpoints = require('./_lib_endpoints.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail ?? null })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

/**
 * 页面内测量：内层 input 的边/圆角/底色 + 「可见框」计数（input 与容器两层）。
 * 只量两层 —— 再往上（工具栏、面板）的边框属于布局分区，不是同一个字段的叠影。
 */
const MEASURE = function (testid) {
  const el = document.querySelector(`[data-testid="${testid}"]`)
  if (!el) return { found: false }
  const sides = ['Top', 'Right', 'Bottom', 'Left']
  const box = (node) => {
    const s = getComputedStyle(node)
    const widths = sides.map((d) => parseFloat(s[`border${d}Width`]) || 0)
    const r = node.getBoundingClientRect()
    return {
      tag: node.tagName,
      widths,
      hasBorder: widths.some((w) => w > 0),
      radius: parseFloat(s.borderTopLeftRadius) || 0,
      bg: s.backgroundColor,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    }
  }
  const inner = box(el)
  const outer = el.parentElement ? box(el.parentElement) : null
  const frames = [inner, outer].filter((b) => b && b.hasBorder)
  return {
    found: true,
    visible: inner.rect.w > 0 && inner.rect.h > 0,
    inner,
    outer,
    frameCount: frames.length,
    frameTags: frames.map((f) => f.tag),
    outerIsOnlyFrame: Boolean(outer && outer.hasBorder && !inner.hasBorder),
  }
}

/** 反恒绿：把内层临时改成"又一层框"，测量后立刻撤销（见 runMutation）。 */

let pageRef = null

async function measureInPage(testid) {
  // CDP evaluate 会把函数体 stringify 后注入页面执行，因此可直接传函数 + 参数。
  return pageRef.evaluate(MEASURE, testid)
}

async function measureField(name, testid) {
  const m = await measureInPage(testid)
  check(`${name}：字段存在且可见`, m.found && m.visible, m.found ? JSON.stringify(m.inner.rect) : 'missing')
  check(`${name}：内层 input 边框 = 0（不再画第二层框）`, m.inner.widths.every((w) => w === 0),
    `widths=${m.inner.widths.join('/')}`)
  check(`${name}：内层 input 圆角 = 0（不叠第二圈圆角）`, m.inner.radius === 0, `radius=${m.inner.radius}`)
  check(`${name}：内层 input 底色全透明`, /rgba\([^)]*,\s*0\)|transparent/.test(m.inner.bg), m.inner.bg)
  check(`${name}：可见框计数 = 1`, m.frameCount === 1, `frames=[${m.frameTags.join(',')}]`)
  check(`${name}：那唯一一层框是容器（不是内层 input）`, m.outerIsOnlyFrame === true,
    `outerBorder=${m.outer ? m.outer.hasBorder : 'n/a'}`)
  check(`${name}：容器仍画框（1px + 圆角）`, Boolean(m.outer && m.outer.hasBorder && m.outer.radius > 0),
    m.outer ? `radius=${m.outer.radius}` : 'no-parent')
  /* BUG-1189：高度与 style.md §3 的 sm 按钮（h-8 = 32px）同源。 */
  check(`${name}：容器高度 = 32px（BUG-1189）`, Boolean(m.outer && m.outer.rect.h === 32),
    m.outer ? `h=${m.outer.rect.h}` : 'no-parent')
  return m
}

/** BUG-1189 反向证伪：把容器改回旧的 28px，判据必须读到 28（即原实现会判红）。 */
async function runHeightMutation(name, testid) {
  console.log(`  [${name}] 反向证伪：容器高度临时改回 28px`)
  const on = await pageRef.evaluate(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (!el || !el.parentElement) return false
      const parent = el.parentElement
      parent.dataset.prevHeight = parent.style.height || ''
      parent.style.height = '28px'
      return true
    },
    testid,
  )
  check(`${name}：高度变异注入成功`, on === true)
  const mutated = await measureInPage(testid)
  check(`${name}：变异后容器高度必须是 28px（检测器有牙）`,
    Boolean(mutated.outer && mutated.outer.rect.h === 28),
    mutated.outer ? `h=${mutated.outer.rect.h}` : 'no-parent')
  await pageRef.evaluate(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (!el || !el.parentElement) return false
      el.parentElement.style.height = el.parentElement.dataset.prevHeight || ''
      delete el.parentElement.dataset.prevHeight
      return true
    },
    testid,
  )
  const restored = await measureInPage(testid)
  check(`${name}：撤销变异后容器回到 32px`, Boolean(restored.outer && restored.outer.rect.h === 32),
    restored.outer ? `h=${restored.outer.rect.h}` : 'no-parent')
}

async function runMutation(name, testid) {
  console.log(`  [${name}] 反恒绿：注入 1px 边 + 12px 圆角`)
  const on = await pageRef.evaluate(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (!el) return false
      el.dataset.prevStyle = el.getAttribute('style') || ''
      el.style.border = '1px solid rgb(255, 0, 0)'
      el.style.borderRadius = '12px'
      return true
    },
    testid,
  )
  check(`${name}：注入成功`, on === true)
  const mutated = await measureInPage(testid)
  check(`${name}：变异后可见框计数必须变 2（检测器有牙）`, mutated.frameCount === 2,
    `frames=${mutated.frameCount}`)
  check(`${name}：变异后圆角必须非 0（圆角判据有牙）`, mutated.inner.radius > 0, `radius=${mutated.inner.radius}`)
  await pageRef.evaluate(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (!el) return false
      el.setAttribute('style', el.dataset.prevStyle || '')
      delete el.dataset.prevStyle
      return true
    },
    testid,
  )
  const restored = await measureInPage(testid)
  check(`${name}：撤销变异后回到 1 层框 / 0 圆角`, restored.frameCount === 1 && restored.inner.radius === 0,
    `frames=${restored.frameCount} radius=${restored.inner.radius}`)
}

async function shot(page, file) {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot(file)
  check(`截图已落盘 ${path.basename(file)}`, fs.existsSync(file) && fs.statSync(file).size > 1000, String(fs.statSync(file).size))
}

async function main() {
  const ep = await endpoints.resolve()
  const app = String(ep.app).replace(/\/$/, '')

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    pageRef = page
    await page.goto(app + '/', { waitForRoot: true, settleMs: 1500 })

    console.log('\n[A] 文件视图搜索框')
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="media-search-input"]'),
      { timeout: 20000, intervalMs: 250 },
    )
    const filesField = await measureField('文件搜索', 'media-search-input')
    await runHeightMutation('文件搜索', 'media-search-input')
    await runMutation('文件搜索', 'media-search-input')
    await shot(page, path.join(SHOTS, 'bug860_files_search.png'))

    console.log('\n[B] TG 视图搜索框')
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-global-search-input"]'),
      { timeout: 25000, intervalMs: 250 },
    )
    const tgField = await measureField('TG 搜索', 'tg-global-search-input')
    check('文件/TG 搜索框容器高度一致（BUG-1189）',
      filesField.outer.rect.h === tgField.outer.rect.h,
      `files=${filesField.outer.rect.h} tg=${tgField.outer.rect.h}`)
    await runHeightMutation('TG 搜索', 'tg-global-search-input')
    await runMutation('TG 搜索', 'tg-global-search-input')
    await shot(page, path.join(SHOTS, 'bug860_tg_search.png'))
  } finally {
    await browser.close()
  }

  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(
    path.join(SHOTS, 'bug860_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, results }, null, 2),
  )
  console.log(`\n[verify] PASS — BUG-860 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
