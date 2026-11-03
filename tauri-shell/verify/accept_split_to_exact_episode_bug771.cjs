'use strict'
/**
 * BUG-771 切片 C 界面验收（真实栈 + 真实截图）：拆分对话框支持「拆到已有剧集的指定集」。
 *
 * 用户裁定（2026-11-04）的落位语义是判据本体：
 *   - 指定第 X 集 ⇒ 落第 X 集；**不累加集号、不后移原有集**；
 *   - 该集已有内容 ⇒ 并入其备用来源（不覆盖）。
 * 故本脚本断言的是「集号原样保留、文案不含『起点』」这类**语义级**事实，
 * 而不是「DOM 里有这个控件」——后者是恒绿断言，挡不住语义漂移。
 *
 * 判据（全走 data-testid，禁模糊文本定位）：
 *   C1 应用挂载（nav-* 存在）
 *   C2 进入剧集域并有剧集卡片
 *   C3 打开剧详情，存在「拆分」入口
 *   C4 拆分对话框打开
 *   C5 勾选一个分集条目后，出现「拆到已有剧集」开关
 *   C6 打开开关 ⇒ 出现目标剧集 select + 集号 input
 *   C7 文案为「指定集」，且**不含**「起点」（旧文案的错误暗示）
 *   C8 集号输入 3 ⇒ 值原样为 3（不累加、不被改写）
 *   C9 目标剧集下拉至少有一个可选剧集（排除占位项）
 *
 * 用法：node tauri-shell/verify/accept_split_to_exact_episode_bug771.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug771')
fs.mkdirSync(SHOTS, { recursive: true })

let checks = 0
function check(name, ok, extra = '') {
  checks += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
  if (!ok) process.exitCode = 1
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await new Promise((r) => setTimeout(r, 300))
  }
  return 0
}

async function clickTestId(page, id, { timeout = 10000, nth = 0 } = {}) {
  const sel = `[data-testid="${id}"]`
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate(
      (s, i) => {
        const els = document.querySelectorAll(s)
        const el = els[i]
        if (!el) return false
        el.scrollIntoView({ block: 'center' })
        el.click()
        return true
      },
      sel,
      nth,
    )
    if (hit) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    await page.evaluate(() => document.readyState).catch(() => null)

    // C1 挂载
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('C1 app mounted', navs > 0, `nav=${navs}`)

    // C2 剧集域
    check('C2 open series domain', await clickTestId(page, 'nav-series'))
    await new Promise((r) => setTimeout(r, 1200))
    const cards = await waitFor(page, '[data-testid="series-card"]', 15000)
    check('C2 series cards rendered', cards > 0, `cards=${cards}`)
    await page.screenshot(path.join(SHOTS, '01-series-list.png'))

    // C3 详情 + 拆分入口
    check('C3 open series detail', await clickTestId(page, 'series-card'))
    const splitBtn = await waitFor(page, '[data-testid="series-split"]', 20000)
    check('C3 split entry present', splitBtn > 0, `count=${splitBtn}`)

    // C4 对话框
    check('C4 open split dialog', await clickTestId(page, 'series-split'))
    const dialog = await waitFor(page, '[data-testid="series-split-dialog"]', 10000)
    check('C4 split dialog visible', dialog > 0)
    await page.screenshot(path.join(SHOTS, '02-split-dialog.png'))

    // C5 勾选一个分集 ⇒ 出现「拆到已有剧集」开关
    const opts = await page.evaluate(
      () => document.querySelectorAll('[data-testid="series-split-option"]').length,
    )
    check('C5 split options rendered', opts > 0, `options=${opts}`)
    check('C5 select one episode', await clickTestId(page, 'series-split-option'))
    await new Promise((r) => setTimeout(r, 600))
    const toExisting = await waitFor(page, '[data-testid="series-split-to-existing"]', 8000)
    check('C5 "into existing series" switch appears', toExisting > 0)

    // C6 打开开关 ⇒ 目标剧集 + 集号
    check('C6 toggle into-existing', await clickTestId(page, 'series-split-to-existing'))
    await new Promise((r) => setTimeout(r, 600))
    const targetSeries = await waitFor(page, '[data-testid="series-split-target-series"]', 8000)
    const targetEp = await waitFor(page, '[data-testid="series-split-target-episode"]', 8000)
    check('C6 target series select rendered', targetSeries > 0)
    check('C6 target episode input rendered', targetEp > 0)
    await page.screenshot(path.join(SHOTS, '03-into-existing.png'))

    // C7 文案语义：必须是「指定集」，不得再出现「起点」
    const wording = await page.evaluate(() => {
      const lbl = document.querySelector('[data-testid="series-split-to-existing"]')
      const box = lbl ? lbl.closest('label') || lbl.parentElement : null
      const labelText = box ? box.textContent || '' : ''
      const all = document.querySelector('[data-testid="series-split-dialog"]')
      return { labelText, dialogText: all ? all.textContent || '' : '' }
    })
    check(
      'C7 wording says 指定集',
      wording.dialogText.includes('指定集'),
      JSON.stringify(wording.labelText.trim()),
    )
    check(
      'C7 wording must NOT say 起点',
      !wording.dialogText.includes('起点'),
      '旧文案「指定起点/起点集号」会暗示累加，与用户裁定冲突',
    )

    // C8 集号原样保留：输入 3 必须还是 3（不累加 +1、不被改写）
    const setEp = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-split-target-episode"]')
      if (!el) return { ok: false, reason: 'missing' }
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      ).set
      setter.call(el, '3')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return { ok: true }
    })
    await new Promise((r) => setTimeout(r, 500))
    const epValue = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-split-target-episode"]')
      return el ? el.value : ''
    })
    check('C8 set target episode', setEp.ok, setEp.reason || '')
    check('C8 episode number stays exactly 3 (no +1, no accumulate)', epValue === '3', `value=${epValue}`)

    // C9 目标剧集下拉有真实选项（排除空占位）
    const optionCount = await page.evaluate(() => {
      const sel = document.querySelector('[data-testid="series-split-target-series"]')
      if (!sel) return -1
      return Array.from(sel.options).filter((o) => o.value !== '').length
    })
    check('C9 target series options available', optionCount > 0, `options=${optionCount}`)

    await page.screenshot(path.join(SHOTS, '04-final.png'))
  } finally {
    await page.screenshot(path.join(SHOTS, '99-last.png')).catch(() => null)
    await browser.close()
    console.log(`checks=${checks} failed=${process.exitCode ? 1 : 0}`)
  }
})().catch((e) => {
  console.error('SCRIPT ERROR:', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
