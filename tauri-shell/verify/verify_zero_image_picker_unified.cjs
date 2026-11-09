#!/usr/bin/env node
/**
 * 归零验收：图片选择对话框统一化（用户 2026-11-09 点名第 3 项）。
 *
 * 「更换主图」与「详情挂图」此前是两套自绘遮罩/标题/关闭/底部区。
 * 本探针在**真实运行栈**里分别打开两条路径，断言二者都渲染同一个
 * `image-picker-shell` 外壳，并各出一张真实截图（AGENTS.md §验收铁律）。
 *
 * 不依赖旧的 verify_episode_unified_edit.cjs（该脚本的导航等待已与现行
 * 实现漂移，见 BUG-559 / BUG-842）；本探针只用 data-testid 与真实 CDP。
 *
 * 用法：node tauri-shell/verify/verify_zero_image_picker_unified.cjs
 *       ORIG_VERIFY_OUT=<系统临时目录> 可改证据落点（默认系统临时目录）。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const OUT = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-zero-image-picker')
const APP = process.env.ORIG_APP_URL || 'http://127.0.0.1:5180/'
const ROOT = path.resolve(__dirname, '..', '..')

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  console.log(`[zero] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function poll(page, fn, timeout = 15000, interval = 250) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const v = await page.evaluate(fn)
    if (v) return v
    await delay(interval)
  }
  return null
}
async function click(page, tid) {
  return page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
}

async function main() {
  if (path.resolve(OUT).toLowerCase().includes(path.resolve(ROOT).toLowerCase())) {
    console.error('[zero] 证据不得写入仓库，请用 ORIG_VERIFY_OUT 指向系统临时目录')
    process.exit(2)
  }
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1500 })

    // 静态契约：两条路径必须 import 同一个外壳组件（不是「长得像」）。
    const cover = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/media/SeriesDetail.tsx'), 'utf8')
    const episode = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/media/EpisodeImagePickerDialog.tsx'), 'utf8')
    check('C0 两条路径复用同一 ImagePickerDialogShell',
      /import\s*\{[^}]*ImagePickerDialogShell[^}]*\}\s*from\s*'\.\/ImagePickerDialogShell'/.test(cover)
      && /ImagePickerDialogShell/.test(episode),
      `SeriesDetail=${/ImagePickerDialogShell/.test(cover)} EpisodeImagePickerDialog=${/ImagePickerDialogShell/.test(episode)}`)

    // 进入剧集域并打开第一部剧。
    await poll(page, () => !!document.querySelector('[data-testid="nav-series"]'), 30000)
    await click(page, 'nav-series')
    const cards = await poll(page, () => document.querySelectorAll('[data-testid="series-card"]').length, 20000)
    check('C1 剧集列表真实渲染', !!cards && cards > 0, `series-card=${cards || 0}`)
    if (!cards) throw new Error('no series-card; 后续断言无数据前提')
    await page.evaluate(() => document.querySelector('[data-testid="series-card"]').click())
    await poll(page, () => !!document.querySelector('[data-testid="series-cover-pick"]'), 20000)

    // 路径 A：更换主图。
    await click(page, 'series-cover-pick')
    const a = await poll(page, () => {
      const shell = document.querySelector('[data-testid="image-picker-shell"]')
      const inner = document.querySelector('[data-testid="series-cover-picker"]')
      return shell && inner ? { shell: 1, inner: 1, close: !!document.querySelector('[data-testid="image-picker-close"]') } : null
    }, 10000)
    check('C2 更换主图走统一外壳', !!a && a.shell === 1 && a.inner === 1 && a.close, JSON.stringify(a))
    await page.screenshot(path.join(OUT, 'zero-cover-picker.png'))
    console.log('[zero] shot zero-cover-picker.png')

    // 关掉主图选择器（统一外壳的可见关闭按钮）。
    await click(page, 'image-picker-close')
    await poll(page, () => !document.querySelector('[data-testid="series-cover-picker"]'), 5000)

    // 路径 B：详情挂图。入口在集编辑面板内（SeriesDetail:3162 `episode-edit`）。
    let opened = await click(page, 'episode-images-manage')
    if (!opened) {
      await click(page, 'episode-edit')
      const panel = await poll(page, () => !!document.querySelector('[data-testid="episode-edit-panel"]'), 10000)
      check('C3a 集编辑面板可打开', !!panel, panel ? 'episode-edit-panel=1' : '未挂载')
      if (panel) opened = await click(page, 'episode-images-manage')
    }
    const b = opened ? await poll(page, () => {
      const shell = document.querySelector('[data-testid="image-picker-shell"]')
      const inner = document.querySelector('[data-testid="episode-image-picker"]')
      return shell && inner ? { shell: 1, inner: 1, confirm: !!document.querySelector('[data-testid="episode-image-picker-confirm"]') } : null
    }, 10000) : null
    check('C3 详情挂图走同一外壳', !!b && b.shell === 1 && b.inner === 1 && b.confirm,
      b ? JSON.stringify(b) : '入口 episode-images-manage 未就绪（数据前提）')
    await page.screenshot(path.join(OUT, 'zero-episode-image-picker.png'))
    console.log('[zero] shot zero-episode-image-picker.png')

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
      ts: new Date().toISOString(), checks, shots: OUT,
      verdict: checks.every((c) => c.pass) ? 'PASS' : 'FAIL',
    }, null, 2))
    console.log('[zero] verdict =', checks.every((c) => c.pass) ? 'PASS' : 'FAIL', '| shots ->', OUT)
    process.exitCode = checks.every((c) => c.pass) ? 0 : 1
  } finally {
    await browser.close()
  }
}
main().catch((e) => { console.error('[zero] ERROR', e.message); process.exit(1) })
