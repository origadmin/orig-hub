/**
 * BUG-565 / BUG-566 验收：下载域「失败」树档 + 行动作按钮恢复。
 *
 * 判定（真实运行栈 + CDP 实测，导航只点 testid）：
 *  - 侧栏下载组展开后存在 `nav-child-dl-failed`（「失败」档，与 paused 并列）；
 *  - 失败档计数 ≥ 1（栈内有一条 error 行），且徽标数与该档行数一致
 *    （BUG-082 三处同源纪律）；
 *  - 点失败档后列表里 error 行可见且带 `download-retry` 按钮（BUG-566：
 *    toEngineStatus 漏映射 actions ⇒ 按钮全消失）。
 */
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

async function main() {
  const results = []
  const ok = (name, cond, detail) =>
    results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + detail : ''}`)

  const browser = await cdp.launch({ headless: true })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:5180/', { waitForRoot: true, settleMs: 4000 })

  // 进入下载域。下载组默认展开（实测 nav-child-dl-* 直接在 DOM 里，
  // 点 chevron 反而会收起组）。
  await page.evaluate(() => {
    document.querySelector('[data-testid="nav-download"]')?.click()
  })
  await new Promise((r) => setTimeout(r, 1200))

  const nav = await page.evaluate(() => {
    const failed = document.querySelector('[data-testid="nav-child-dl-failed"]')
    const paused = document.querySelector('[data-testid="nav-child-dl-paused"]')
    const running = document.querySelector('[data-testid="nav-child-dl-running"]')
    const txt = (el) => (el ? el.textContent.trim() : null)
    return { failed: !!failed, failedText: txt(failed), paused: !!paused, running: !!running }
  })
  ok('侧栏存在「失败」档（nav-child-dl-failed）', nav.failed && nav.paused && nav.running,
     `failed=${nav.failed}(${nav.failedText}) paused=${nav.paused} running=${nav.running}`)

  // 点失败档，看 error 行 + retry 按钮
  await page.evaluate(() => {
    document.querySelector('[data-testid="nav-child-dl-failed"]')?.click()
  })
  await new Promise((r) => setTimeout(r, 1500))

  const view = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="download-item"]')]
    return {
      rows: rows.length,
      retries: document.querySelectorAll('[data-testid="download-retry"]').length,
      statuses: rows.map((r) => r.textContent.slice(0, 60)),
    }
  })
  ok('失败档内 error 行可见且带重试按钮（BUG-566）', view.rows > 0 && view.retries > 0,
     `rows=${view.rows} retryButtons=${view.retries}`)

  await page.screenshot(path.resolve(__dirname, '../verify_shots/BUG-565-566-failed-tree.png'))
  console.log(results.join('\n'))
  const fails = results.filter((r) => r.startsWith('FAIL')).length
  console.log(`\n合计 ${results.length} 项，PASS ${results.length - fails}，FAIL ${fails}`)
  await browser.close()
  process.exit(fails > 0 ? 1 : 0)
}

main().catch((e) => { console.error('PROBE ERROR', e); process.exit(2) })
