'use strict'
// 真实渲染验收：BUG-500（下载面板按「来源」区分任务 + 分区标题栏错误设计已撤销）
// 零依赖 CDP（自动探测 Edge），不依赖 playwright。
const fs = require('fs')
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const API = process.env.API_BASE || 'http://127.0.0.1:19786'
const OUT = process.env.ORIG_SHOT_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'accept_500')
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const ROOT = path.resolve(__dirname, '..')
const ZH = fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json'), 'utf8')
const EN = fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'locales', 'en-US.json'), 'utf8')

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

/** 列表真实行：两种来源的行模型都已归纳为「任务行」（行键前缀只作内部 namespace）。 */
const ROW_SEL = '[data-testid="download-item"], [data-testid="ingest-group-row"]'
const SECTION_SEL = '[data-testid^="dl-section-"]'

;(async () => {
  // ── 前置：必须有「待处理」态任务，否则「没有分区标题」会因空列表而恒绿 ──
  const activity = await (await fetch(`${API}/api/downloads?scope=all`)).json()
  const tasks = activity.tasks || []
  const stalledCount = tasks.filter((x) => x.status === 'failed' || x.status === 'interrupted').length
  if (tasks.length < 2) throw new Error(`任务太少无法验收（tasks=${tasks.length}）`)
  if (stalledCount < 1) throw new Error(`没有待处理态任务，无法验收分区标题（stalled=${stalledCount}）`)
  console.log(`任务样本：total=${tasks.length} 其中待处理(failed/interrupted)=${stalledCount}`)

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    // 进下载域（默认档 = 全部）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-download"]')
      if (el) el.click()
    })
    // waitForFunction 的入参走 options.args（cdp.cjs 只认两个形参）
    await page.waitForFunction(
      (sel) => document.querySelectorAll(sel).length >= 2,
      { timeout: 20000, args: [ROW_SEL] },
    )
    await sleep(1200)
    await page.screenshot(path.join(OUT, '01_download_all.png'))
    check('⓪ 已进入下载域并渲染任务行', true, `tasks=${tasks.length}`)

    // ── BUG-500 ①：分区标题行整体不存在 ──
    const secCount = await page.evaluate((sel) => document.querySelectorAll(sel).length, SECTION_SEL)
    check('① 分区标题行已撤销（无 dl-section-* 节点）', secCount === 0, `sectionNodes=${secCount}`)

    const secRetry = await page.evaluate(
      () => document.querySelectorAll('[data-testid="dl-section-retry"]').length,
    )
    check('② 分区「重试 N」按钮不再存在', secRetry === 0, `retryButtons=${secRetry}`)

    const secInterrupted = await page.evaluate(
      () => document.querySelectorAll('[data-testid="dl-section-interrupted"]').length,
    )
    check('③ 分区「已中断 N」角标不再存在', secInterrupted === 0, `badges=${secInterrupted}`)

    const headerText = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="dl-group-list"]')
      return el ? el.innerText.replace(/\s+/g, ' ') : ''
    })
    check(
      '④ 列表内不再出现「待处理 · 可重试」分组标题文案',
      !headerText.includes('待处理 · 可重试') && !headerText.includes('Needs attention'),
      `listHasHeaderCopy=${headerText.includes('待处理 · 可重试')}`,
    )

    // ── BUG-500 ②：批量取消不再按来源归因 ──
    check(
      '⑤ zh-CN 不再有「选中的是入库任务」归因文案',
      !ZH.includes('选中的是入库任务') && !ZH.includes('请在 Telegram 面板取消'),
      'cancelNothing / cancelSkipped 已改为按状态陈述',
    )
    check(
      '⑥ en-US 不再有 "selection is ingest tasks" 归因文案',
      !EN.includes('selection is ingest tasks') && !EN.includes('cancel in Telegram panel'),
      '双语同键已同步',
    )

    // ── 能力未被误删：批量重试入口仍在（底部选中条） ──
    await page.evaluate(() => {
      const cb = document.querySelector('[data-testid="download-item-select"], [data-testid="ingest-group-select"]')
      if (cb) cb.click()
    })
    await sleep(700)
    const hasBar = await page.evaluate(
      () => !!document.querySelector('[data-testid="dl-batch-bar"]'),
    )
    const hasBatchRetry = await page.evaluate(
      () => !!document.querySelector('[data-testid="dl-batch-retry"]'),
    )
    check('⑦ 批量操作未被误删：选中后出现标准选择条', hasBar, 'dl-batch-bar')
    check('⑧ 批量重试入口仍在（选中条内）', hasBatchRetry, 'dl-batch-retry')
    await page.screenshot(path.join(OUT, '02_selection_bar.png'))

    // ── 验牙（反向变异）：证明「不存在」类断言真能命中，不是恒绿 ──
    await page.evaluate(() => {
      const host = document.querySelector('[data-testid="dl-group-list"]') || document.body
      const fake = document.createElement('div')
      fake.setAttribute('data-testid', 'dl-section-action')
      const retry = document.createElement('button')
      retry.setAttribute('data-testid', 'dl-section-retry')
      retry.textContent = '重试 26'
      fake.appendChild(retry)
      host.appendChild(fake)
    })
    const mutated = await page.evaluate((sel) => document.querySelectorAll(sel).length, SECTION_SEL)
    await page.screenshot(path.join(OUT, '03_mutation_canary.png'))
    check(
      '⑨ 反向变异：注入分区节点后断言必失败（检测器有效）',
      mutated >= 1,
      `mutatedSectionNodes=${mutated}（=0 则说明检测器是恒绿）`,
    )
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="dl-section-action"]')
      if (el) el.remove()
    })
    const cleaned = await page.evaluate((sel) => document.querySelectorAll(sel).length, SECTION_SEL)
    check('⑩ 变异节点移除后回到干净态', cleaned === 0, `sectionNodes=${cleaned}`)

    const passed = checks.filter((c) => c.ok).length
    console.log(`\n=== ${passed}/${checks.length} PASS ===`)
    if (passed !== checks.length) process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
})().catch((e) => {
  console.error('FATAL', e)
  process.exitCode = 1
})
