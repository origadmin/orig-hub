'use strict'
/**
 * BUG-791 验收（2026-11-07 用户拍板选 B）：编辑器语义必须是**播放区间**，不是跳过区间。
 *
 * 判据（全部走 data-testid，不用模糊文本正则 —— BUG-394 教训）：
 *   C1 默认态 = 一行 `0 → 片尾` 且**全播**：绿色播放带覆盖整条标尺、预览「将跳过」为 `—`。
 *      （旧实现默认一行 `0 → 片尾` 却是「整集跳过」，C1 必红 —— 这是本脚本的牙齿。）
 *   C2 把播放起点改成 90 ⇒ 预览「将播放」从 1:30 起、「将跳过」从 0:00 起。
 *      旧语义下同样输入会让「将跳过」从 1:30 起 ⇒ 方向相反，C2 必红。
 *   C3 保存后重开面板，值仍然是 90（roundtrip），预览仍与 C2 一致。
 *   C4 还原成默认全播再保存，预览「将跳过」回到 `—`（证明「全选 = 全部播放」）。
 *
 * 数据安全：测试会写一次区间，测完**必须还原**为进入时的值。
 * 若进入时本就有非空区间，只跑只读断言（C1 适配为「进来自带的区间」），不写库。
 *
 * 用法：node tauri-shell/verify/verify_bug791_play_interval_semantics.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug791')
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
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

/** React 受控输入：必须走原型 setter + input 事件，否则 onChange 收不到。 */
async function setInput(page, testid, value) {
  return page.evaluate(
    (s, v) => {
      const el = document.querySelector(`[data-testid="${s}"]`)
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      ).set
      setter.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    testid,
    value,
  )
}

/** 读编辑器当前状态：行数、首行文本、预览两行、绿带宽度占比。 */
async function readState(page) {
  return page.evaluate(() => {
    const v = (s) => {
      const el = document.querySelector(`[data-testid="${s}"]`)
      return el ? el.value : null
    }
    const preview = document.querySelector('[data-testid="episode-skip-preview"]')
    const rows = preview ? preview.querySelectorAll('div > div') : []
    const lines = Array.from(rows).map((d) => d.textContent.replace(/\s+/g, ' ').trim())
    const track = document.querySelector('[data-testid="episode-skip-track"]')
    const band = document.querySelector('[data-testid="episode-play-band-0"]')
    let bandRatio = null
    if (track && band) {
      bandRatio = band.getBoundingClientRect().width / track.getBoundingClientRect().width
    }
    return {
      start: v('episode-skip-start-0'),
      end: v('episode-skip-end-0'),
      lines,
      semantics: preview ? preview.getAttribute('data-range-semantics') : null,
      bandRatio,
      hasEmptyWarning: !!document.querySelector('[data-testid="episode-play-empty-warning"]'),
      // 精确匹配输入框；不能用前缀匹配 `episode-skip-start-`（会把 `-clock-0` 时钟也数进去）
      rows: document.querySelectorAll('input[data-testid^="episode-skip-start-"]').length,
    }
  })
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  let original = null
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    await page.evaluate(() => document.readyState).catch(() => null)
    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('app mounted', navs > 0, `nav=${navs}`)

    check('open series domain', await clickTestId(page, 'nav-series'))
    await new Promise((r) => setTimeout(r, 1200))
    const cards = await waitFor(page, '[data-testid="series-card"]', 15000)
    check('series cards rendered', cards > 0, `cards=${cards}`)
    check('open series detail', await clickTestId(page, 'series-card'))

    const rows = await waitFor(page, '[data-testid="episode-edit"]', 20000)
    check('episode rows rendered', rows > 0, `rows=${rows}`)
    check('open episode edit panel', await clickTestId(page, 'episode-edit'))
    check('editor present', (await waitFor(page, '[data-testid="skip-segment-editor"]', 10000)) > 0)

    const first = await readState(page)
    original = { start: first.start, end: first.end }
    console.log(`INFO initial state = ${JSON.stringify(first)}`)
    await page.screenshot(path.join(SHOTS, '01-initial.png'))

    // C1：入口默认必须表达「全播」，且预览首行是「将播放」
    check('C1 preview is play-semantics', first.semantics === 'play', String(first.semantics))
    check(
      'C1 default is a single full-span play row',
      first.rows === 1 && first.start === '' && first.end === '',
      `rows=${first.rows} start=${JSON.stringify(first.start)} end=${JSON.stringify(first.end)}`,
    )
    check(
      'C1 first preview line is 将播放',
      (first.lines[0] || '').includes('将播放'),
      JSON.stringify(first.lines),
    )
    if (first.bandRatio != null) {
      check(
        'C1 green play band covers the whole ruler (nothing skipped)',
        first.bandRatio > 0.99,
        `ratio=${first.bandRatio.toFixed(3)}`,
      )
    } else {
      console.log('INFO no duration on this episode → ruler/band assertions skipped')
    }
    check('C1 not the zero-row danger state', !first.hasEmptyWarning)

    if (original.start !== '' || original.end !== '') {
      console.log('INFO episode already has intervals → read-only run, no write')
      console.log(`checks=${checks}`)
      return
    }

    // C2：把播放起点改成 90 —— 播放区间语义下「跳过 0:00–1:30」
    check('C2 set play start = 90', await setInput(page, 'episode-skip-start-0', '90'))
    await new Promise((r) => setTimeout(r, 400))
    const after = await readState(page)
    console.log(`INFO after start=90 = ${JSON.stringify(after.lines)}`)
    check(
      'C2 将播放 starts at 1:30',
      (after.lines[0] || '').includes('1:30'),
      JSON.stringify(after.lines),
    )
    check(
      'C2 将跳过 starts at 0:00 (intro skipped)',
      (after.lines[1] || '').includes('0:00'),
      JSON.stringify(after.lines),
    )
    await page.screenshot(path.join(SHOTS, '02-play-from-90s.png'))

    // C3：保存后 roundtrip
    check('C3 save', await clickTestId(page, 'episode-save'))
    await new Promise((r) => setTimeout(r, 2500))
    if ((await page.evaluate(() => !!document.querySelector('[data-testid="episode-edit-panel"]'))) === false) {
      await clickTestId(page, 'episode-edit')
      await waitFor(page, '[data-testid="episode-edit-panel"]', 10000)
    }
    await new Promise((r) => setTimeout(r, 800))
    const saved = await readState(page)
    check(
      'C3 value survives save (roundtrip 90)',
      saved.start === '90',
      `start=${JSON.stringify(saved.start)}`,
    )
    check(
      'C3 preview consistent after save',
      (saved.lines[0] || '').includes('1:30') && (saved.lines[1] || '').includes('0:00'),
      JSON.stringify(saved.lines),
    )
    await page.screenshot(path.join(SHOTS, '03-after-save.png'))

    // C4：还原成默认全播（全选 = 全部播放），并断言「将跳过」回到 —
    check('C4 restore default full play', await setInput(page, 'episode-skip-start-0', ''))
    await new Promise((r) => setTimeout(r, 400))
    const restored = await readState(page)
    check(
      'C4 no skipped intervals when everything plays',
      (restored.lines[1] || '').includes('—'),
      JSON.stringify(restored.lines),
    )
    check('C4 save restore', await clickTestId(page, 'episode-save'))
    await new Promise((r) => setTimeout(r, 2000))
    await page.screenshot(path.join(SHOTS, '04-restored.png'))

    console.log(`checks=${checks}`)
  } catch (e) {
    check('no exception', false, String(e && e.message))
  } finally {
    await browser.close().catch(() => {})
  }
})()
