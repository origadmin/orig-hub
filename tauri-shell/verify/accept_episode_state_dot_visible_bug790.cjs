'use strict'
/**
 * BUG-790 验收（真实栈 + 真实浏览器 + 牙齿）。
 *
 * 用户 2026-11-04 原文：「为什么有一集没有状态点? 这是什么状态?」
 * 图1：选集 7 里第 4 集整行没有任何点，无法判断属于哪一档。
 *
 * 根因（真栈取证）：`episodePlayState.toneOf` 对 `error` 用 `bg-destructive`、
 * 对 `missing` 用 `bg-border`，而 `styles.css @theme inline` **从未定义**这两个
 * token ⇒ Tailwind 不产出规则 ⇒ 圆点无背景色（= transparent）= 视觉「没有点」。
 * 同类失效波及全项目 `text-destructive` / `border-destructive/40` / `border-border`。
 *
 * 判据（★ = 有牙，装回旧实现必红）：
 *   A0  真栈 series 可读、行数 > 0
 *   B1 ★ 五档当前 dot class 全部产出**非透明**背景色（Token 探针，真浏览器 computed）
 *      ★ BUG-979：`preparing`（待优化）档已删除，六档 → 五档
 *   B2 ★ 真实选集行：data-state 合法枚举 / 状态词非空 / 圆点非透明
 *   B3 ★ 旧 class `bg-destructive` / `bg-border` 也必须非透明（CSS 别名补齐的直证）
 *   C1 ★ 播放页右栏 `episode-list-play-state-*` 同样每档可见（第二个渲染面）
 *   C2 ★ 带词的行：状态词与圆点同色（wrap color === dot backgroundColor，
 *        旧实现 wrap 继承父级灰 ⇒ 必红）。详情行 `withLabel=false` 本就无词，
 *        故词色断言只落在播放页列表行上。
 *   牙齿 `--teeth`：goto 后注入 CSS 把真实圆点 + Token 探针背景压成 transparent，
 *       精确复现「token 未定义 ⇒ 无规则 ⇒ 无点」这一旧实现的可观测结果 ⇒ B1/B2/B3/C1/C2 必红。
 *
 * 数据安全：只读接口 + 播放；不写库、不删用户数据。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug790')
fs.mkdirSync(SHOTS, { recursive: true })

const SERIES = process.env.BUG790_SERIES || '958'
/**
 * ★ BUG-805：媒体库端点在 orig-daemon（19786），不在 orig-tg（19787）。
 * 旧默认值让 A0 恒定 404（`/api/media/series/<id>` 在 tg 上不存在），
 * 取样失败却只报一行红，掩盖了后面所有判据的可信度。
 */
const ENGINE = process.env.BUG790_ENGINE || 'http://127.0.0.1:19786'
const UI = process.env.BUG790_UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function httpJson(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${ENGINE}${pathname}`, { timeout: 15000 }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }) }
        catch { resolve({ status: res.statusCode, json: null, raw: buf }) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
  })
}

async function clickSel(page, sel, { timeout = 20000 } = {}) {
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

const isTransparent = (c) =>
  !c || c === 'transparent' || /^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(c) || /rgba\([^)]*,\s*0\s*\)$/.test(c)

/**
 * 各档当前 token + 两档旧 token（后者证明 CSS 别名生效）。
 *
 * ★ BUG-979：`preparing`（待优化）档已删除 —— 有字节就是已缓存，
 *   「代理是否落盘」不是用户状态。档位从六变五。
 */
const DOT_CLASSES = [
  ['playable', 'bg-emerald-500'],
  ['processing', 'bg-blue-400'],
  ['error', 'bg-danger'],
  ['cancelled', 'bg-amber-500'],
  ['missing', 'bg-muted'],
  ['legacy-error', 'bg-destructive'],
  ['legacy-missing', 'bg-border'],
]
const LEGAL = ['playable', 'processing', 'error', 'cancelled', 'missing']

/** 采集一个容器里所有状态灯的可见性事实（点色 / 词色 / 状态键 / 词） */
const collectRows = (page) => page.evaluate(() => {
  const out = []
  const els = document.querySelectorAll(
    '[data-testid^="episode-play-state"], [data-testid^="episode-list-play-state-"]',
  )
  for (const el of els) {
    const dot = el.querySelector('span')
    out.push({
      testid: el.getAttribute('data-testid'),
      state: el.getAttribute('data-state'),
      label: (el.getAttribute('aria-label') || '').trim(),
      text: (el.textContent || '').trim(),
      dotBg: dot ? getComputedStyle(dot).backgroundColor : null,
      wrapColor: getComputedStyle(el).color,
    })
  }
  return out
})

;(async () => {
  const r = await httpJson(`/api/media/series/${SERIES}`)
  const eps = (r.json && r.json.episodes) || []
  check('A0 series readable', eps.length > 0, `status=${r.status} episodes=${eps.length}`)

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })
    if (TEETH) {
      /* 反向变异必须在 goto 之后：新文档刚创建时 document.head 不存在，
         addScriptToEvaluateOnNewDocument 里的样式会静默失效（假绿）。 */
      await page.evaluate(() => {
        const s = document.createElement('style')
        s.textContent =
          '[data-testid^="episode-play-state"] > span:first-child,' +
          '[data-testid^="episode-list-play-state-"] > span:first-child,' +
          '.bug790-token-probe{background-color:transparent!important}'
        document.head.appendChild(s)
      })
    }

    await waitFor(page, '[data-testid^="nav-"]', 30000)
    await clickSel(page, '[data-testid="nav-series"]')
    await delay(900)
    await clickSel(page, `[data-testid="series-card"][data-series-id="${SERIES}"]`)
    const detailRows = await waitFor(page, '[data-testid="episode-play-state"]', 30000)
    check('A1 series detail renders episode state rows', detailRows > 0, `rows=${detailRows}`)

    /* Token 探针：直接在真浏览器里挂五档 + 两档旧 class，读 computed 背景色。
       这是「CSS 是否真的产出规则」的根因级证据，不依赖真栈恰好有 error/missing 集。 */
    const probe = await page.evaluate((classes) => {
      const out = []
      for (const [name, cls] of classes) {
        const s = document.createElement('span')
        s.className = `bug790-token-probe ${cls}`
        /* 必须是**有布局盒**的元素：inline 且无内容的 span 在 Chrome 里
           getComputedStyle().backgroundColor 会读成空串（假红）。 */
        s.style.cssText = 'display:inline-block;width:8px;height:8px'
        s.setAttribute('data-token', name)
        document.body.appendChild(s)
        void s.offsetWidth // 强制 reflow，确保样式已应用
        out.push({
          name,
          cls,
          bg: getComputedStyle(s).backgroundColor,
          display: getComputedStyle(s).display,
          w: s.getBoundingClientRect().width,
        })
        s.remove()
      }
      return out
    }, DOT_CLASSES)

    const current = probe.filter((p) => !p.name.startsWith('legacy-'))
    const legacy = probe.filter((p) => p.name.startsWith('legacy-'))
    /* ★ BUG-979：preparing（待优化）档已删除，六档 → 五档；数量随 DOT_CLASSES 走，
       不再写死 6（否则每删一档都要改一次判据）。 */
    const expectStates = DOT_CLASSES.filter(([n]) => !n.startsWith('legacy')).length
    check('B1 ★ all state dot tokens produce a visible background',
      current.length === expectStates && current.every((p) => !isTransparent(p.bg)),
      `n=${current.length}/${expectStates} ` + current.map((p) => `${p.name}=${p.bg}`).join(' '))
    check('B3 ★ legacy bg-destructive / bg-border are defined too (theme alias)',
      legacy.length === 2 && legacy.every((p) => !isTransparent(p.bg)),
      legacy.map((p) => `${p.name}=${p.bg}`).join(' '))

    const detail = await collectRows(page)
    check('B2 ★ every detail row has a legal state, a word and a visible dot',
      detail.length > 0 &&
        detail.every((x) => LEGAL.includes(x.state) && x.label.length > 0 && !isTransparent(x.dotBg)),
      `rows=${detail.length} bad=${JSON.stringify(detail.filter((x) => !LEGAL.includes(x.state) || !x.label || isTransparent(x.dotBg)).slice(0, 3))}`)
    await page.screenshot(path.join(SHOTS, TEETH ? '01-detail-teeth.png' : '01-detail-dots.png'))

    /* 第二个渲染面：播放页右栏列表（用户截图的「选集」面板）。 */
    const played = await clickSel(page, '[data-testid="episode-row-play"]')
    check('C0 entered the viewer from a detail row', played)
    if (played) {
      await waitFor(page, '[data-testid="media-viewer"]', 25000)
      await waitFor(page, '[data-testid^="episode-list-play-state-"]', 20000)
      const list = await collectRows(page)
      const listRows = list.filter((x) => x.testid.startsWith('episode-list-play-state-'))
      check('C1 ★ viewer episode list: every row has a visible dot + legal state',
        listRows.length > 0 &&
          listRows.every((x) => LEGAL.includes(x.state) && x.label.length > 0 && !isTransparent(x.dotBg)),
        `rows=${listRows.length} bad=${JSON.stringify(listRows.filter((x) => !LEGAL.includes(x.state) || !x.label || isTransparent(x.dotBg)).slice(0, 3))}`)
      const labeled = listRows.filter((x) => x.text.length > 0)
      check('C2 ★ state word shares the dot colour (no silent grey inheritance)',
        labeled.length > 0 && labeled.every((x) => x.wrapColor === x.dotBg),
        `labeled=${labeled.length} mismatches=${JSON.stringify(labeled.filter((x) => x.wrapColor !== x.dotBg).slice(0, 3))}`)
      await page.screenshot(path.join(SHOTS, TEETH ? '02-viewer-teeth.png' : '02-viewer-dots.png'))
    }
  } finally {
    await browser.close()
  }
  console.log(`SUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  if (failed > 0) process.exit(1)
})().catch((e) => { console.error('VERIFY ERROR', e); process.exit(1) })
