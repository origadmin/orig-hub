// BUG-571 验收截图：剧集 967 详情的标题净化形态（真实渲染，非代码断言）。
const path = require('path')
const fs = require('fs')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const outDir = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug571')
  fs.mkdirSync(outDir, { recursive: true })
  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:5180/', { waitForRoot: true, settleMs: 1800 })
  // 进入「剧集」页
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="nav-series"]')
    if (el) el.click()
  })
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 25000 },
  )
  await delay(800)
  // 打开 967
  await page.evaluate(() => {
    document.querySelector('[data-testid="series-card"][data-series-id="967"]').click()
  })
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="episode-source-quality"]'),
    { timeout: 25000 },
  )
  await delay(1500)
  const titles = await page.evaluate(() => {
    const eps = [...document.querySelectorAll('[data-testid="episode-source-quality"], [data-testid="episode-source-quality-alt"]')]
    return eps.map((e) => e.textContent.trim())
  })
  await page.screenshot(path.join(outDir, 'bug571_series967_clean_titles.png'), { fullPage: false })
  console.log(JSON.stringify({ shots: outDir, badges: titles.slice(0, 6) }))
  await browser.close()
})().catch((e) => {
  console.error('fatal:', e.message)
  process.exit(1)
})
