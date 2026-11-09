'use strict'

/**
 * verify_bug859_files_actions.cjs — 文件域不得挂媒体库动作（BUG-859 S1）。
 *
 * 用户 2026-11-10 第 1 条原话：
 *   「文件管理的错误功能仍在: 导出 标签管理,违反核心规则设计: 文件管理 不应该有任何
 *     其他模块信息,但是实际大量包含媒体库,严重错误.」
 *
 * S1 的判据（域间动作隔离，双向都验；2026-11-10 用户第二次裁定「完全清理」后收紧）：
 *   A. 文件域（`nav-files`）顶栏**一个动作都没有** —— 连「导入目录」也不许有：
 *      导入走 `/api/media/scan` + `POST /api/media/items`，产物是库内条目，
 *      受体属于媒体库（用户原话「导入是错误……任何涉及其他模块的都要清理」）。
 *      断言右槽子元素数 = 0，且五颗已知动作（含 `page-primary-action`）计数全 0。
 *   B. 媒体库域（`nav-series`）顶栏**必须有**五颗：导入目录（主）/ 新建剧集 /
 *      导出 / 标签管理 / 重复内容清理。
 *   C. 反恒绿：A 段的"没有"必须先证明顶栏**渲染过**（`page-title` = 全部、
 *      `context-bar` 在位）—— 否则上下文栏整体没渲染时所有负断言都会通过。
 *
 * S2（文件域换数据源 = 全部受管字节）与 S3（导航正名）**不在本脚本范围**：
 * 本脚本只证明"动作越权已摘除"，不证明"文件域内容区已不是媒体库面板"。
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

const LIB_ACTIONS = [
  'page-primary-action',
  'media-new-series',
  'media-export-preview',
  'media-tag-manage',
  'media-dedupe',
]

function countAll(testids) {
  const out = {}
  for (const id of testids) out[id] = document.querySelectorAll(`[data-testid="${id}"]`).length
  return out
}

async function main() {
  const ep = await endpoints.resolve()
  const app = String(ep.app).replace(/\/$/, '')

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(app + '/', { waitForRoot: true, settleMs: 1500 })

    console.log('\n[A] 文件域顶栏：一个动作都没有（完全清理）')
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="context-bar"]') &&
        !!document.querySelector('[data-testid="page-title"]'),
      { timeout: 25000, intervalMs: 250 },
    )
    const bar = await page.evaluate(() => {
      const t = document.querySelector('[data-testid="page-title"]')
      const bar = document.querySelector('[data-testid="context-bar"]')
      const slot = bar ? bar.children[bar.children.length - 1] : null
      return {
        title: t ? t.textContent.trim() : '',
        slotChildren: slot ? slot.children.length : -1,
        slotTestids: slot
          ? Array.from(slot.querySelectorAll('[data-testid]')).map((e) => e.getAttribute('data-testid'))
          : [],
      }
    })
    check('顶栏已渲染（标题在位，负断言才有意义）', bar.title.length > 0, bar.title)
    check('右槽子元素数 = 0（文件域不拿别的域的动作填空）', bar.slotChildren === 0,
      `children=${bar.slotChildren} testids=[${bar.slotTestids.join(',')}]`)
    const filesCounts = await page.evaluate(countAll, LIB_ACTIONS)
    for (const id of LIB_ACTIONS) {
      check(`文件域不得出现 ${id}`, filesCounts[id] === 0, `n=${filesCounts[id]}`)
    }

    fs.mkdirSync(SHOTS, { recursive: true })
    const shotFiles = path.join(SHOTS, 'bug859_files_toolbar.png')
    await page.screenshot(shotFiles)
    check('文件域截图已落盘', fs.existsSync(shotFiles) && fs.statSync(shotFiles).size > 1000)

    console.log('\n[B] 媒体库域顶栏：五颗动作都在这（含导入目录主操作）')
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="media-new-series"]'),
      { timeout: 25000, intervalMs: 250 },
    )
    const libCounts = await page.evaluate(countAll, LIB_ACTIONS)
    for (const id of LIB_ACTIONS) {
      check(`媒体库域必须有 ${id}`, libCounts[id] === 1, `n=${libCounts[id]}`)
    }

    // 标题必须是「媒体库」——否则"把动作搬到了剧集页"而不是"搬到了媒体库"。
    const title = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="page-title"]')
      return el ? el.textContent.trim() : ''
    })
    check('媒体库域标题 = 媒体库', /媒体库|Library/i.test(title), title || '(missing)')

    const shotLib = path.join(SHOTS, 'bug859_library_toolbar.png')
    await page.screenshot(shotLib)
    check('媒体库域截图已落盘', fs.existsSync(shotLib) && fs.statSync(shotLib).size > 1000)
  } finally {
    await browser.close()
  }

  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(
    path.join(SHOTS, 'bug859_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, results }, null, 2),
  )
  console.log(`\n[verify] PASS — BUG-859 S1 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
