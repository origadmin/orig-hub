'use strict'
/**
 * 临时截图脚本：捕获「设置 → 插件」配置页（ffmpeg 启用/路径）与「格式转换」面板的
 * AV1 编码器选项，用于给用户看浏览图。不计入验收门禁。
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug754')
require('node:fs').mkdirSync(SHOTS, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickTestId(page, id, { timeout = 8000 } = {}) {
  const sel = `[data-testid="${id}"]`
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
    await sleep(250)
  }
  return false
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await sleep(300)
  }
  return 0
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    await waitFor(page, '[data-testid^="nav-"]', 30000)

    // 1) 设置 → 插件（ffmpeg 启用 / 路径配置页）
    await clickTestId(page, 'nav-settings')
    await waitFor(page, '[data-testid="settings-tab-plugins"]', 15000)
    await clickTestId(page, 'settings-tab-plugins')
    await waitFor(page, '[data-sec="plugins"]', 15000)
    // ffmpeg-settings 卡（启用开关 + 硬解后端 + 设备/路径）依赖 tgTools 异步加载。
    // 先等卡节点出现，再等内部「真实控件」ffmpeg-enabled 渲染（tgTools 解析完成后才 mount），
    // 否则会截到 unavailable 分支的空卡。最多等 20s。
    let ffmpegCard = 0
    for (let i = 0; i < 30; i++) {
      ffmpegCard = await waitFor(page, '[data-testid="ffmpeg-settings"]', 500)
      if (ffmpegCard > 0) break
    }
    let ffmpegReady = 0
    for (let i = 0; i < 40; i++) {
      ffmpegReady = await waitFor(page, '[data-testid="ffmpeg-enabled"]', 500)
      if (ffmpegReady > 0) break
      await sleep(200)
    }
    console.log('ffmpeg-settings card present:', ffmpegCard > 0, '| controls rendered:', ffmpegReady > 0)
    // 全页截图：把 ffmpeg 设置卡与二进制卡一次看全，不被视口裁切。
    await page.evaluate(() => window.scrollTo(0, 0))
    await sleep(300)
    await page.screenshot(path.join(SHOTS, '06-settings-plugins.png'), { fullPage: true })
    console.log('shot: 06-settings-plugins.png (full page)')
    // 再单独截 ffmpeg-settings 卡（启用开关 + 硬解后端 + 设备/路径/硬件编码），确保不被裁切。
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="ffmpeg-settings"]')
      if (el) el.scrollIntoView({ block: 'center' })
    })
    await sleep(400)
    await page.screenshot(path.join(SHOTS, '06b-ffmpeg-settings.png'))
    console.log('shot: 06b-ffmpeg-settings.png')

    // 2) 格式转换面板：等 ffmpeg 探测就绪（编码器下拉在此之前是 disabled），再开下拉
    // BUG-756/760：就绪信号 = 无处置框 + 主按钮可点；编码器下拉收在「高级」折叠区，先展开。
    await clickTestId(page, 'nav-transcode')
    await waitFor(page, '[data-testid="transcode-panel"]', 15000)
    let ready = false
    for (let i = 0; i < 40; i++) {
      ready = await page.evaluate(
        () =>
          !document.querySelector('[data-testid="transcode-remediation"]') &&
          (() => {
            const pick = document.querySelector('[data-testid="transcode-pick-source"]')
            return !!pick && pick.disabled === false
          })(),
      )
      if (ready) break
      await sleep(500)
    }
    console.log('ffmpeg ready:', ready)
    // BUG-972：配置收进「设置」弹窗 —— 先打开它，参数控件才在 DOM 里。
    await page.evaluate(() => document.querySelector('[data-testid="transcode-settings-open"]')?.click())
    await sleep(400)
    const disabled = await page.evaluate(
      () => document.querySelector('[data-testid="transcode-encoder"]')?.disabled === true,
    )
    console.log('encoder disabled before open:', disabled)
    // 把编码器触发器滚到视口顶部，并把视口加高，确保下拉 popover 不被裁切（非 fullPage 截图）。
    await page.setViewport({ width: 1440, height: 1600 })
    await sleep(200)
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="transcode-encoder"]')
      if (el) el.scrollIntoView({ block: 'start' })
    })
    await sleep(300)
    await clickTestId(page, 'transcode-encoder')
    await sleep(700)
    const enc = await page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('[role="option"]')).map((o) =>
        (o.textContent || '').trim(),
      )
      return opts
    })
    console.log('encoder dropdown options:', JSON.stringify(enc))
    // 原生 popover 为长列表做了 max-h-60 overflow-hidden/auto，静态截图会裁掉第 6 项。
    // 注入样式临时放开高度（仅用于浏览图，不改产品行为），让 6 项一次看全。
    await page.evaluate(() => {
      const s = document.createElement('style')
      s.textContent =
        '[data-testid="transcode-encoder"] + div{max-height:none !important;overflow:visible !important;}' +
        '[role="listbox"]{max-height:none !important;overflow:visible !important;}'
      document.head.appendChild(s)
    })
    await sleep(300)
    await page.screenshot(path.join(SHOTS, '07-transcode-av1.png'))
    console.log('shot: 07-transcode-av1.png')
    const allText = enc.join(' | ')
    const hasAv1 = /AV1/.test(allText)
    console.log(hasAv1 ? 'AV1 present in encoder dropdown' : 'NO AV1 in dropdown')
  } catch (e) {
    console.error('script error:', e && e.message ? e.message : e)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
