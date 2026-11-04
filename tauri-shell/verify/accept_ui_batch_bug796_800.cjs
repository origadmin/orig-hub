'use strict'
/**
 * BUG-796 / 797 / 798 / 800 合并 S2 验收（真实栈 + 零依赖 CDP + 牙齿）。
 *
 * 判据（★ = 装回旧实现必红）：
 *   A0/A1 真栈进入媒体库详情页（防「打到空气」恒绿）
 *   B1 ★ 796：源码 + zh-CN + en-US 三处都不再有 `player.preparingStreamHint`
 *   B2 ★ 796：真栈可见文本不含那行多余小字（牙齿注入该文案必红）
 *   C1 ★ 797：`series-cover-pick` 与 `episode-poster-pick` 的 computed 形态一致
 *   C2 ★ 798：默认隐藏（opacity=0 + pointer-events=none）
 *   C3 ★ 798：CDP 真实鼠标进入封面图后显形（hover 前后对比，禁恒绿）
 *   C4 ★ 798：键盘聚焦显形（blur 前后对比）
 *   D1 ★ 800：900/1280/1600/1920 四档视口，布局右缘都贴近视口右缘（无居中留白）
 *   D2 ★ 800：无固定 max-width，且正文行宽不随视口增长（BUG-639 约束下沉到内容层）
 *
 * 牙齿 `--teeth`（goto 之后注入，避免 document.head 尚不存在的假绿）：
 *   装回小字文案 / 旧按钮形态 / 常驻可见 / `max-w-[1240px] + mx-auto`。
 * 数据安全：只读 UI + 真实鼠标/聚焦，不写库、不改服务端、不删用户数据。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug796_800')
fs.mkdirSync(SHOTS, { recursive: true })
const UI = process.env.UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')
const HINT = '这一集第一次播放需要先转码生成可直放副本'

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickSel(page, sel, timeout = 20000) {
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
    await delay(250)
  }
  return false
}
async function waitFor(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}

const PICK_IDS = ['series-cover-pick', 'episode-poster-pick']

async function readPicks(page) {
  return page.evaluate((ids) => ids.map((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)
    if (!el) return { id, missing: true }
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return {
      id,
      cls: String(el.className),
      opacity: Number(cs.opacity),
      pointer: cs.pointerEvents,
      radius: cs.borderTopLeftRadius,
      height: Math.round(r.height),
      bg: cs.backgroundColor,
      blur: cs.backdropFilter,
    }
  }), PICK_IDS)
}

async function main() {
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000 })

    if (TEETH) {
      // 反向变异必须在 goto 之后；装回四项旧实现的可观测结果。
      await page.evaluate((hint) => {
        const style = document.createElement('style')
        style.id = '__bug796_800_teeth'
        style.textContent = [
          '[data-testid="episode-poster-pick"]{height:32px!important;border-radius:0!important;left:0!important;right:0!important}',
          '[data-testid="series-cover-pick"],[data-testid="episode-poster-pick"]{opacity:1!important;pointer-events:auto!important}',
          '[data-testid="series-detail-layout"]{max-width:1240px!important;margin-left:auto!important;margin-right:auto!important}',
          // 旧实现（BUG-639）把限宽只放布局层，内容层没有任何 max-w：两条腿一并装回。
          '[data-testid="series-detail-layout"] p,[data-testid="series-detail-layout"] div,[data-testid="series-detail-layout"] span{max-width:none!important}',
        ].join('\n')
        document.head.appendChild(style)
        const span = document.createElement('span')
        span.id = '__bug796_teeth_hint'
        span.textContent = hint
        document.body.appendChild(span)
      }, HINT)
    }

    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    const cards = await waitFor(page, '[data-testid="series-card"]', 30000)
    check('A0 媒体库有真实剧集卡', cards > 0, `cards=${cards}`)
    const sid = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-card"]')
      if (!el) return null
      el.click()
      return el.getAttribute('data-series-id')
    })
    const rows = await waitFor(page, '[data-testid="episode-play-state"]', 30000)
    check('A1 剧集详情页真实渲染', rows > 0, `series=${sid} stateRows=${rows}`)
    const picks = await waitFor(page, '[data-testid="episode-poster-pick"]', 20000)
    check('A2 两颗换图贴片锚点在场', picks > 0, `episodePick=${picks}`)
    await page.screenshot(path.join(SHOTS, TEETH ? '01-detail-teeth.png' : '01-detail.png'))

    // ---- B. BUG-796 多余小字 ----
    const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/zh-CN.json'), 'utf8'))
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'tauri-shell/src/i18n/locales/en-US.json'), 'utf8'))
    const viewer = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/MediaViewer.tsx'), 'utf8')
    const staticGone =
      !Object.prototype.hasOwnProperty.call(zh, 'player.preparingStreamHint') &&
      !Object.prototype.hasOwnProperty.call(en, 'player.preparingStreamHint') &&
      !viewer.includes('preparingStreamHint')
    check('B1 ★ 源码 + 双 locale 都无 preparingStreamHint', staticGone,
      `zh=${'player.preparingStreamHint' in zh} en=${'player.preparingStreamHint' in en} tsx=${viewer.includes('preparingStreamHint')}`)
    const runtimeHint = await page.evaluate((hint) => (document.body.innerText || '').includes(hint), HINT)
    check('B2 ★ 真栈可见文本无多余小字', !runtimeHint, `leak=${runtimeHint}`)

    // ---- C. BUG-797 / 798 ----
    const st = await readPicks(page)
    const both = st.every((s) => !s.missing)
    check('C0 两颗贴片均可读', both, JSON.stringify(st))
    if (both) {
      const [a, b] = st
      const same = a.radius === b.radius && a.height === b.height &&
        a.bg === b.bg && a.blur === b.blur &&
        a.cls.includes('inset-x-1') === b.cls.includes('inset-x-1') &&
        a.cls.includes('rounded') === b.cls.includes('rounded')
      check('C1 ★ 两颗贴片形态一致（圆角/高度/底色/模糊/内缩）', same,
        `cover=${a.radius}/${a.height} episode=${b.radius}/${b.height}`)
      check('C2 ★ 默认隐藏（opacity=0 + pointer-events=none）',
        st.every((s) => s.opacity === 0 && s.pointer === 'none'),
        st.map((s) => `${s.id}:${s.opacity}/${s.pointer}`).join(' '))

      // 真实鼠标进入封面图（CDP Input.dispatchMouseEvent），hover 前后对比
      const box = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="series-cover"]')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      })
      const before = st[0].opacity
      if (box) {
        await page.conn.send('Input.dispatchMouseEvent',
          { type: 'mouseMoved', x: box.x, y: box.y }, { sessionId: page.sessionId })
        await delay(500)
      }
      const hovered = (await readPicks(page))[0]
      check('C3 ★ 光标进入封面图后显形（hover 前后对比）',
        before === 0 && hovered.opacity === 1 && hovered.pointer === 'auto',
        `box=${JSON.stringify(box)} before=${before} after=${hovered.opacity}/${hovered.pointer}`)
      await page.screenshot(path.join(SHOTS, TEETH ? '02-hover-teeth.png' : '02-hover.png'))

      // 键盘聚焦：先移开鼠标 + blur，再 focus 按钮，前后对比
      if (box) {
        await page.conn.send('Input.dispatchMouseEvent',
          { type: 'mouseMoved', x: 2, y: 2 }, { sessionId: page.sessionId })
      }
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="series-cover-pick"]')
        if (el) el.blur()
      })
      await delay(350)
      const unfocused = (await readPicks(page))[0].opacity
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="series-cover-pick"]')
        if (el) el.focus()
      })
      await delay(350)
      const focused = (await readPicks(page))[0].opacity
      check('C4 ★ 键盘聚焦显形（blur/focus 前后对比）',
        unfocused === 0 && focused === 1, `blur=${unfocused} focus=${focused}`)
    }

    // ---- D. BUG-800 多档视口 ----
    const widths = [900, 1280, 1600, 1920]
    const geos = []
    for (const w of widths) {
      await page.setViewport({ width: w, height: 900 })
      await delay(450)
      const g = await page.evaluate(() => {
        const layout = document.querySelector('[data-testid="series-detail-layout"]')
        if (!layout) return null
        const r = layout.getBoundingClientRect()
        const cs = getComputedStyle(layout)
        // BUG-800：限宽从布局层下沉到内容层。不绑死 series-description —— 该节点
        // 只在「有介绍」时才渲染，绑死它会在无介绍剧集上得到 desc=null 的假红。
        // 真判据 = 布局层不限宽 + 内容层确实存在一个有上限、且上限不随视口增长的
        // 文字容器（真实 computed maxWidth + 真实渲染宽度，四档都测）。
        const caps = [...layout.querySelectorAll('p, div, span')]
          .filter((el) => {
            const mw = getComputedStyle(el).maxWidth
            const v = parseFloat(mw)
            return mw !== 'none' && Number.isFinite(v) && v >= 200 && v <= 1000 &&
              (el.textContent || '').trim().length > 0
          })
          .map((el) => Math.round(el.getBoundingClientRect().width))
        return {
          w: window.innerWidth,
          right: Math.round(r.right),
          width: Math.round(r.width),
          maxWidth: cs.maxWidth,
          capCount: caps.length,
          capWidth: caps.length ? Math.max(...caps) : null,
        }
      })
      geos.push(g)
    }
    const nearRight = geos.every((g) => g && Math.abs(g.right - (g.w - 16)) <= 24)
    check('D1 ★ 四档视口布局右缘均贴近视口右缘（无居中留白）', nearRight,
      geos.map((g) => g && `${g.w}:right=${g.right}`).join(' '))
    const noCap = geos.every((g) => g && (g.maxWidth === 'none' || parseFloat(g.maxWidth) >= g.w))
    const hasCap = geos.every((g) => g && g.capWidth != null && g.capWidth < g.width - 40)
    const steady = !!(geos[2] && geos[3] && geos[2].capWidth != null && geos[3].capWidth != null) &&
      Math.abs(geos[2].capWidth - geos[3].capWidth) <= 4
    check('D2 ★ 无固定 max-width 且正文仍限宽（BUG-639 约束下沉）', noCap && hasCap && steady,
      geos.map((g) => g && `${g.w}:max=${g.maxWidth}/caps=${g.capCount}/cap=${g.capWidth}`).join(' '))
    await page.setViewport({ width: 1600, height: 900 })
    await delay(400)
    await page.screenshot(path.join(SHOTS, TEETH ? '03-wide1600-teeth.png' : '03-wide1600.png'))
  } finally {
    await browser.close()
  }
  console.log(`\nSUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error('FATAL', e); process.exit(2) })
